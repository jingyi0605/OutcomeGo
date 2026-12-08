import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import {
  COMPOSE_FILENAME,
  LOCAL_COMPOSE_FILENAME,
  PROXY_CONFIG_FILENAME,
  BACKUP_DIRECTORY,
  DEFAULT_IMAGE_PREFIX,
  DEFAULT_REPOSITORY,
  ENV_FILENAME,
  INSTALLATION_FILENAME,
  INSTALLATION_LOCATION_FILENAME,
  UPDATE_EVENTS_FILENAME,
  UPDATE_LOCK_DIRECTORY,
  UPDATE_LOG_FILENAME,
  UPDATE_STATE_FILENAME,
} from "./constants";
import { CliError } from "./errors";
import { cliTranslate } from "./localization";
import { windowsLocalPath } from "./engine/managed-host";
import type { EngineKind } from "./engine/types";

interface InstallationEngine {
  kind: EngineKind;
  name?: string;
  version?: string;
  assetVersion?: string;
  createdAt?: string;
}

export interface InstallationManifest {
  schemaVersion: 1;
  repository: string;
  version: string;
  composeUrl: string;
  installedAt: string;
  updatedAt: string;
  uninstalledAt?: string;
  projectName?: string;
  ownerUsername?: string;
  engine?: InstallationEngine;
  autostart?: { enabled: boolean };
}

export interface InstallationPaths {
  directory: string;
  compose: string;
  localCompose: string;
  proxyConfig: string;
  environment: string;
  manifest: string;
  updateState: string;
  updateEvents: string;
  updateLog: string;
  updateLock: string;
  backups: string;
}

export const defaultInstallDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string => {
  if (environment.OUTCOMEGO_HOME?.trim()) return resolve(environment.OUTCOMEGO_HOME.trim());
  if (platform === "win32") {
    return resolve(environment.LOCALAPPDATA?.trim() || join(home, "AppData", "Local"), "outcomeGo");
  }
  if (environment.XDG_CONFIG_HOME?.trim()) {
    return resolve(environment.XDG_CONFIG_HOME.trim(), "outcomego");
  }
  return resolve(home, ".outcomego");
};

const windowsDefaultDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string => {
  if (environment.OUTCOMEGO_HOME?.trim()) return win32.resolve(environment.OUTCOMEGO_HOME.trim());
  return win32.resolve(
    environment.LOCALAPPDATA?.trim() || win32.join(home, "AppData", "Local"),
    "OutcomeGo"
  );
};

export const windowsDriveLetter = (directory: string): string | null => {
  const match = /^([A-Za-z]):[\\/]/.exec(win32.normalize(directory.replace(/^\\\\\?\\/, "")));
  return match ? match[1]!.toUpperCase() : null;
};

export const canonicalWindowsPartitionDirectory = (letter: string): string =>
  `${letter.toUpperCase()}:\\OutcomeGo`;

export const isAllowedWindowsDesktopDirectory = (
  directory: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): boolean => {
  if (!directory || /[\r\n\0]/.test(directory) || directory.includes("..")) return false;
  const defaultDir = windowsDefaultDirectory(environment, home);
  const normalizedTarget = windowsLocalPath(directory);
  if (normalizedTarget === windowsLocalPath(defaultDir)) return true;
  if (environment.OUTCOMEGO_HOME?.trim()) return false;
  const match = /^([a-z]):\\outcomego$/.exec(normalizedTarget);
  if (!match) return false;
  const defaultDrive = windowsDriveLetter(defaultDir);
  return !defaultDrive || match[1]!.toUpperCase() !== defaultDrive;
};

export const readWindowsInstallLocation = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string | null => {
  if (platform !== "win32" || environment.OUTCOMEGO_HOME?.trim()) return null;
  const pointerPath = join(defaultInstallDirectory(environment, platform, home), INSTALLATION_LOCATION_FILENAME);
  if (!existsSync(pointerPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pointerPath, "utf8")) as {
      schemaVersion?: unknown;
      directory?: unknown;
    };
    if (parsed?.schemaVersion !== 1 || typeof parsed.directory !== "string") return null;
    if (!isAllowedWindowsDesktopDirectory(parsed.directory, environment, home)) return null;
    const normalized = win32.normalize(parsed.directory.replace(/^\\\\\?\\/, "")).replace(/[\\/]$/, "");
    const match = /^([A-Za-z]):\\OutcomeGo$/i.exec(normalized);
    return match ? canonicalWindowsPartitionDirectory(match[1]!) : normalized;
  } catch {
    return null;
  }
};

export const clearWindowsInstallLocationIfMatches = (
  directory: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): void => {
  if (platform !== "win32" || environment.OUTCOMEGO_HOME?.trim()) return;
  const stored = readWindowsInstallLocation(environment, platform, home);
  if (!stored || windowsLocalPath(stored) !== windowsLocalPath(directory)) return;
  const pointerPath = join(defaultInstallDirectory(environment, platform, home), INSTALLATION_LOCATION_FILENAME);
  try {
    rmSync(pointerPath, { force: true });
  } catch {}
};

export const resolveInstallDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string =>
  readWindowsInstallLocation(environment, platform, home) ??
  defaultInstallDirectory(environment, platform, home);

export const installationPaths = (directory: string): InstallationPaths => ({
  directory: resolve(directory),
  compose: join(resolve(directory), COMPOSE_FILENAME),
  localCompose: join(resolve(directory), LOCAL_COMPOSE_FILENAME),
  proxyConfig: join(resolve(directory), PROXY_CONFIG_FILENAME),
  environment: join(resolve(directory), ENV_FILENAME),
  manifest: join(resolve(directory), INSTALLATION_FILENAME),
  updateState: join(resolve(directory), UPDATE_STATE_FILENAME),
  updateEvents: join(resolve(directory), UPDATE_EVENTS_FILENAME),
  updateLog: join(resolve(directory), UPDATE_LOG_FILENAME),
  updateLock: join(resolve(directory), UPDATE_LOCK_DIRECTORY),
  backups: join(resolve(directory), BACKUP_DIRECTORY),
});

const assertSingleLine = (name: string, value: string): string => {
  if (!value || /[\r\n\0]/.test(value)) throw new CliError(`${name} is invalid`);
  return value;
};

export const normalizeVersion = (value: string): string => {
  const version = value.trim().replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new CliError(`Invalid OutcomeGo version: ${value}`);
  }
  return version;
};

export const normalizeRepository = (value = DEFAULT_REPOSITORY): string => {
  const repository = value
    .trim()
    .replace(/^https?:\/\/github\.com\//, "")
    .replace(/\.git$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new CliError(`Invalid GitHub repository: ${value}`);
  }
  return repository;
};

export const detectWorkerConcurrency = (parallelism = availableParallelism()): string =>
  String(Math.max(1, Math.min(8, Math.floor(parallelism))));

export const resourceLimits = (guestMemoryBytes: number | null | undefined) => {
  if (!guestMemoryBytes || guestMemoryBytes <= 0 || !Number.isSafeInteger(guestMemoryBytes)) return null;
  const gib = 1024 ** 3;
  const computerLimit = Math.min(12 * gib, Math.floor(guestMemoryBytes * 0.75));
  if (computerLimit === 12 * gib) return null;
  return { computerLimit, desktopLimit: Math.max(gib, computerLimit - gib) };
};

export const createEnvironment = (options: {
  version: string;
  imagePrefix?: string;
  workerConcurrency?: string;
  guestMemoryBytes?: number | null;
}): string => {
  const version = normalizeVersion(options.version);
  const imagePrefix = assertSingleLine(
    "image prefix",
    options.imagePrefix?.trim() || DEFAULT_IMAGE_PREFIX
  );
  const workerConcurrency = assertSingleLine(
    "worker concurrency",
    options.workerConcurrency?.trim() || detectWorkerConcurrency()
  );
  if (
    !/^\d+$/.test(workerConcurrency) ||
    Number(workerConcurrency) < 1 ||
    Number(workerConcurrency) > 64
  ) {
    throw new CliError("worker concurrency must be between 1 and 64");
  }
  const limits = resourceLimits(options.guestMemoryBytes);
  return [
    `OUTCOMEGO_VERSION=${version}`,
    `OUTCOMEGO_IMAGE_PREFIX=${imagePrefix}`,
    `OUTCOMEGO_POSTGRES_PASSWORD=${randomBytes(32).toString("hex")}`,
    `OUTCOMEGO_CONTROL_TOKEN=${randomBytes(32).toString("hex")}`,
    `OUTCOMEGO_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
    `OUTCOMEGO_PROXY_SECRET=${randomBytes(32).toString("hex")}`,
    "OUTCOMEGO_AUTH_MODE=required",
    "OUTCOMEGO_ACCESS_MODE=local",
    "OUTCOMEGO_BIND_HOST=127.0.0.1",
    "OUTCOMEGO_VIEWER_BIND_HOST=127.0.0.1",
    "OUTCOMEGO_PUBLIC_HOST=127.0.0.1",
    "OUTCOMEGO_PUBLIC_URL=http://127.0.0.1:8787",
    "OUTCOMEGO_AUTH_URL=http://127.0.0.1:8787",
    "OUTCOMEGO_API_PORT=8787",
    `OUTCOMEGO_UPDATE_CHANNEL=${version.includes("-") ? "beta" : "stable"}`,
    "COMPOSE_PROFILES=direct",
    `OUTCOMEGO_WORKER_CONCURRENCY=${workerConcurrency}`,
    ...(limits ? [
      `OUTCOMEGO_COMPUTER_MEMORY_LIMIT=${limits.computerLimit}`,
      `OUTCOMEGO_DESKTOP_MEMORY_LIMIT=${limits.desktopLimit}`,
    ] : []),
    "",
  ].join("\n");
};

export const parseEnvironment = (contents: string): ReadonlyMap<string, string> => {
  const values = new Map<string, string>();
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    const raw = trimmed.slice(separator + 1).trim();
    values.set(key, raw.replace(/^(['"])(.*)\1$/, "$2"));
  }
  return values;
};

export const replaceEnvironmentValue = (contents: string, key: string, value: string): string => {
  assertSingleLine(key, value);
  const lines = contents.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`${key}=`));
  if (index >= 0) lines[index] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  return `${lines.filter((line, lineIndex) => line || lineIndex < lines.length - 1).join("\n")}\n`;
};

export const setOrClearEnvironmentValue = (
  contents: string,
  key: string,
  value: string | null | undefined
): string => {
  if (value === null || value === undefined || value === "") {
    const lines = contents
      .split(/\r?\n/)
      .filter((line) => !line.startsWith(`${key}=`));
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.length ? `${lines.join("\n")}\n` : "";
  }
  return replaceEnvironmentValue(contents, key, value);
};

export const ensureAuthenticationSecret = (contents: string): string => {
  let updated = contents;
  const current = parseEnvironment(updated);
  if ((current.get("OUTCOMEGO_AUTH_SECRET")?.length ?? 0) < 32) {
    updated = replaceEnvironmentValue(
      updated,
      "OUTCOMEGO_AUTH_SECRET",
      randomBytes(32).toString("hex")
    );
  }
  if ((current.get("OUTCOMEGO_PROXY_SECRET")?.length ?? 0) < 32) {
    updated = replaceEnvironmentValue(
      updated,
      "OUTCOMEGO_PROXY_SECRET",
      randomBytes(32).toString("hex")
    );
  }
  return updated;
};

export const ensureDirectory = (path: string): void => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(path, 0o700);
};

export const writeFileAtomic = (path: string, contents: string, mode = 0o600): void => {
  ensureDirectory(dirname(path));
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(temporary, contents, { encoding: "utf8", mode });
    if (process.platform !== "win32") chmodSync(temporary, mode);
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
};

const validEngine = (value: unknown): value is InstallationEngine => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const engine = value as Partial<InstallationEngine>;
  return (
    (engine.kind === "external" || engine.kind === "managed-wsl" || engine.kind === "managed-lima") &&
    [engine.name, engine.version, engine.assetVersion, engine.createdAt].every(
      (field) => field === undefined || typeof field === "string"
    )
  );
};

export const readManifest = (
  paths: InstallationPaths
): (InstallationManifest & { engine: InstallationEngine }) | null => {
  if (!existsSync(paths.manifest)) return null;
  try {
    const value = JSON.parse(readFileSync(paths.manifest, "utf8")) as InstallationManifest;
    if (
      value.schemaVersion !== 1 ||
      typeof value.repository !== "string" ||
      typeof value.version !== "string" ||
      typeof value.composeUrl !== "string" ||
      (value.projectName !== undefined && typeof value.projectName !== "string") ||
      (value.ownerUsername !== undefined && typeof value.ownerUsername !== "string") ||
      (value.engine !== undefined && !validEngine(value.engine)) ||
      (value.autostart !== undefined &&
        (!value.autostart ||
          typeof value.autostart !== "object" ||
          Array.isArray(value.autostart) ||
          typeof value.autostart.enabled !== "boolean"))
    ) {
      throw new Error("unsupported manifest shape");
    }
    return { ...value, engine: value.engine ?? { kind: "external" } };
  } catch (error) {
    throw new CliError(
      `Could not read ${paths.manifest}: ${error instanceof Error ? error.message : error}`
    );
  }
};

export const writeManifest = (paths: InstallationPaths, manifest: InstallationManifest): void => {
  const previous = readManifest(paths)?.engine;
  const engine = manifest.engine ?? previous ?? { kind: "external", createdAt: manifest.installedAt };
  if (!validEngine(engine)) throw new CliError("Invalid installation engine record.");
  if (previous && previous.kind !== engine.kind) {
    throw new CliError(`ENGINE_UNAVAILABLE: ${cliTranslate("The recorded engine of an existing installation cannot be changed.")}`, 2);
  }
  writeFileAtomic(paths.manifest, `${JSON.stringify({ ...manifest, engine }, null, 2)}\n`, 0o600);
};

export const installationExists = (paths: InstallationPaths): boolean =>
  existsSync(paths.compose) && existsSync(paths.environment) && existsSync(paths.manifest);

export const environmentModeIsPrivate = (paths: InstallationPaths): boolean => {
  if (process.platform === "win32" || !existsSync(paths.environment)) return true;
  return (statSync(paths.environment).mode & 0o077) === 0;
};

export const normalizeProjectName = (value: string): string => {
  const projectName = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(projectName)) {
    throw new CliError(
      "Compose project name must start with a letter or number and contain only lowercase letters, numbers, underscores, or hyphens"
    );
  }
  return projectName;
};
