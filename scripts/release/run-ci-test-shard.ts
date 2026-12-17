import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { SQL } from "bun";

export interface WorkspaceTestTask {
  pkg: string;
  directory: string;
}

export interface TestWorkUnit {
  id: string;
  pkg: string;
  directory: string;
  command: string[];
  files?: string[];
  priority: number;
  order?: number;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "dist-electron",
  "build",
  "_generated",
  ".turbo",
  "release",
  "coverage",
  ".git",
]);

const BUN_TEST_FILE = /(?:\.(?:test|spec)|_(?:test|spec))\.(?:[cm]?[jt]sx?)$/;
const SLOW_TEST_HINT =
  /\.(?:integration|chaos|stress)\.test\.|browser-network|mcp|lifecycle|socks|countdown|lease|outage|recovery|routing|voice|review-worker|runtime-dispatch/i;

const SHARDABLE_SCRIPTS = new Set([
  "bun test",
  "bun test --pass-with-no-tests",
  "bun ../../packages/plugins/scripts/generate.ts && bun test --pass-with-no-tests",
  "bun run generate && bun test --pass-with-no-tests",
]);

export function discoverWorkspaceTestFiles(workspaceRoot: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
        continue;
      }
      if (entry.isFile() && BUN_TEST_FILE.test(entry.name)) {
        files.push(relative(workspaceRoot, join(dir, entry.name)).replaceAll("\\", "/"));
      }
    }
  };
  if (existsSync(workspaceRoot)) walk(workspaceRoot);
  return files.sort();
}

export function planWorkUnits(root: string, workspaces: WorkspaceTestTask[]): TestWorkUnit[] {
  const units: TestWorkUnit[] = [];
  for (const ws of workspaces) {
    const wsRoot = join(root, ws.directory);
    const manifestPath = join(wsRoot, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { scripts?: Record<string, string> };
    const testScript = manifest.scripts?.test?.trim() ?? "";
    if (!testScript) continue;

    if (!SHARDABLE_SCRIPTS.has(testScript)) {
      units.push({
        id: `${ws.pkg} (workspace)`,
        pkg: ws.pkg,
        directory: ws.directory,
        command: ["bun", "run", "test"],
        priority: 0,
      });
      continue;
    }

    const allFiles = discoverWorkspaceTestFiles(wsRoot);
    if (allFiles.length === 0) continue;

    const bySizeDesc = (a: string, b: string) =>
      statSync(join(wsRoot, b)).size - statSync(join(wsRoot, a)).size || a.localeCompare(b);
    const slowFiles = allFiles.filter((f) => SLOW_TEST_HINT.test(f)).sort(bySizeDesc);
    const fastFiles = allFiles.filter((f) => !SLOW_TEST_HINT.test(f)).sort(bySizeDesc);

    // Run the largest heavy files solo at T=0 so long tests never create a tail straggler,
    // then batch remaining files into larger chunks to minimize Bun/Prisma startup overhead.
    const soloLimit = ws.pkg === "@outcomego/worker" ? 16 : 8;
    const soloHeavy = slowFiles.slice(0, soloLimit);
    const batchHeavy = slowFiles.slice(soloLimit);

    let seq = 0;
    const pushChunks = (list: string[], size: number, priority: number, kind: string) => {
      for (let i = 0; i < list.length; i += size) {
        const chunk = list.slice(i, i + size);
        const index = Math.floor(i / size) + 1;
        units.push({
          id: `${ws.pkg} [${kind}#${index}, ${chunk.length}f]`,
          pkg: ws.pkg,
          directory: ws.directory,
          command: ["bun", "test", "--pass-with-no-tests", "--bail=1", ...chunk],
          files: chunk,
          priority,
          order: seq++,
        });
      }
    };

    const soloPriority = ws.pkg === "@outcomego/worker" ? 0 : 1;
    pushChunks(soloHeavy, 1, soloPriority, "solo");
    pushChunks(batchHeavy, 6, soloPriority + 1, "heavy");
    pushChunks(fastFiles, 25, 3, "unit");
  }

  return units.sort((a, b) => a.priority - b.priority || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

export function buildWorkerDatabaseUrls(baseUrl: string, workerCount: number): string[] {
  if (workerCount <= 1) return [baseUrl];
  const parsed = new URL(baseUrl);
  const baseDb = parsed.pathname.replace(/^\//, "");
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(baseDb)) {
    throw new Error(`Unsafe database name in OUTCOMEGO_TEST_DATABASE_URL: ${baseDb}`);
  }
  const urls: string[] = [];
  for (let i = 0; i < workerCount; i++) {
    const clone = new URL(baseUrl);
    clone.pathname = `/${baseDb}_w${i}`;
    urls.push(clone.toString());
  }
  return urls;
}

async function cloneTemplateDatabases(baseUrl: string, workerUrls: string[]): Promise<void> {
  if (workerUrls.length <= 1) return;
  const parsed = new URL(baseUrl);
  const baseDb = parsed.pathname.replace(/^\//, "");
  const adminUrl = new URL(baseUrl);
  adminUrl.pathname = "/postgres";

  const sql = new SQL({ url: adminUrl.toString(), max: 1 });
  try {
    await sql.unsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${baseDb}' AND pid <> pg_backend_pid()`,
    );
    for (const workerUrl of workerUrls) {
      const dbName = new URL(workerUrl).pathname.replace(/^\//, "");
      await sql.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`);
      await sql.unsafe(`CREATE DATABASE "${dbName}" WITH TEMPLATE "${baseDb}"`);
    }
  } finally {
    await sql.close();
  }
}

export interface RunResult {
  passed: number;
  failedUnit?: { id: string; code: number; output: string };
}

export async function executeUnits(options: {
  root: string;
  units: TestWorkUnit[];
  workerDbUrls: (string | undefined)[];
  baseEnv?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}): Promise<RunResult> {
  const { root, units, workerDbUrls, baseEnv = process.env, log = console.log } = options;
  const queue = [...units];
  const active = new Set<ChildProcess>();
  let aborted = false;
  let passed = 0;
  let failedUnit: RunResult["failedUnit"];

  const abortAll = () => {
    if (aborted) return;
    aborted = true;
    for (const child of active) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited child processes.
      }
      setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        } catch {
          // Ignore already-exited child processes.
        }
      }, 1500).unref();
    }
  };

  const runOne = (unit: TestWorkUnit, workerIndex: number, dbUrl: string | undefined) =>
    new Promise<void>((resolveUnit) => {
      const started = Date.now();
      const env: NodeJS.ProcessEnv = { ...baseEnv };
      if (dbUrl) env.OUTCOMEGO_TEST_DATABASE_URL = dbUrl;

      const child = spawn(unit.command[0]!, unit.command.slice(1), {
        cwd: join(root, unit.directory),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      active.add(child);

      let output = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });

      child.on("close", (code, signal) => {
        active.delete(child);
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        if (code === 0) {
          passed += 1;
          log(`[w${workerIndex}] PASS ${unit.id} (${seconds}s)`);
        } else if (!aborted) {
          failedUnit = {
            id: unit.id,
            code: code ?? 1,
            output: output || `Exited via signal ${signal ?? "unknown"}`,
          };
          log(`[w${workerIndex}] FAIL ${unit.id} (code=${code}, signal=${signal}, ${seconds}s)`);
          abortAll();
        }
        resolveUnit();
      });
    });

  const concurrency = Math.max(1, Math.min(workerDbUrls.length, queue.length));
  await Promise.all(
    Array.from({ length: concurrency }, async (_, workerIndex) => {
      const dbUrl = workerDbUrls[workerIndex];
      while (!aborted) {
        const unit = queue.shift();
        if (!unit) break;
        await runOne(unit, workerIndex, dbUrl);
      }
    }),
  );

  return { passed, failedUnit };
}

function parseArgs(argv: string[]) {
  let workers = 4;
  const filters: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--workers=")) {
      workers = Number.parseInt(arg.slice("--workers=".length), 10);
    } else if (arg === "--workers" && argv[i + 1]) {
      workers = Number.parseInt(argv[++i]!, 10);
    } else if (arg.startsWith("--filters=")) {
      filters.push(...arg.slice("--filters=".length).split(/\s+/).filter(Boolean));
    } else if (arg.startsWith("--filter=")) {
      filters.push(arg);
    } else if (arg === "--filter" && argv[i + 1]) {
      filters.push("--filter", argv[++i]!);
    }
  }
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`Invalid --workers value: ${workers}`);
  }
  return { workers, filters };
}

async function main() {
  const started = Date.now();
  const root = resolve(import.meta.dir, "../..");
  const { workers, filters } = parseArgs(process.argv.slice(2));

  console.log(`Planning CI test shard (workers=${workers}, filters=${filters.join(" ") || "(all)"})`);
  execFileSync("bun", ["run", "prepare:plugins"], { cwd: root, stdio: "inherit" });

  const planRaw = execFileSync(join(root, "node_modules/.bin/turbo"), ["run", "test", "--dry=json", ...filters], {
    cwd: root,
    encoding: "utf8",
  });
  const plan = JSON.parse(planRaw) as { tasks: { task: string; package: string; directory: string }[] };
  const buildPackages = [...new Set(plan.tasks.filter((t) => t.task === "build").map((t) => t.package))];
  const testWorkspaces: WorkspaceTestTask[] = plan.tasks
    .filter((t) => t.task === "test")
    .map((t) => ({ pkg: t.package, directory: t.directory }));

  if (buildPackages.length > 0) {
    const buildFilters = buildPackages.map((pkg) => `--filter=${pkg}`);
    console.log(`Building ${buildPackages.length} prerequisite workspace(s): ${buildPackages.join(", ")}`);
    execFileSync(join(root, "node_modules/.bin/turbo"), ["run", "build", "--continue=never", ...buildFilters], {
      cwd: root,
      stdio: "inherit",
    });
  }

  const units = planWorkUnits(root, testWorkspaces);
  console.log(`Scheduled ${units.length} test unit(s) across ${testWorkspaces.length} workspace(s)`);

  const effectiveWorkers = Math.min(workers, Math.max(1, units.length));
  const baseDbUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
  let workerDbUrls: (string | undefined)[];
  if (baseDbUrl) {
    workerDbUrls = buildWorkerDatabaseUrls(baseDbUrl, effectiveWorkers);
    if (effectiveWorkers > 1) {
      const cloneStart = Date.now();
      await cloneTemplateDatabases(baseDbUrl, workerDbUrls as string[]);
      console.log(`Cloned ${effectiveWorkers} isolated PostgreSQL databases in ${Date.now() - cloneStart}ms`);
    }
  } else {
    workerDbUrls = Array.from({ length: effectiveWorkers }, () => undefined);
  }

  const result = await executeUnits({ root, units, workerDbUrls });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (result.failedUnit) {
    console.error(`\n=== FAILED UNIT: ${result.failedUnit.id} (exit ${result.failedUnit.code}) ===`);
    console.error(result.failedUnit.output);
    console.error(`Aborted shard after ${elapsed}s (${result.passed}/${units.length} units passed before failure).`);
    process.exit(result.failedUnit.code || 1);
  }
  console.log(`All ${result.passed}/${units.length} test units passed in ${elapsed}s.`);
}

if (import.meta.main) {
  await main();
}
