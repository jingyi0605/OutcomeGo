import { afterEach, expect, test } from "bun:test";
import { resolveTaskPolicy } from "@outcomego/contracts/task-policy";
import { createPrismaClient } from "@outcomego/db";
import type { PluginWorkTracking } from "@outcomego/plugin-sdk";
import { PluginWorkReadModel } from "../../src/services/plugin/work-read-model";
import { PluginWorkSyncer } from "../../src/services/plugin/work-sync";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const tracking = {
  scope: {
    tool: "scope", itemsPath: "scopes", idPath: "id", namePath: "name",
    hiddenWhen: { path: "hidden", equals: true }, excludeConfigKey: "excluded",
  },
  list: {
    tool: "list", itemsPath: "sessions", idPath: "id", workspacePath: "scope", titlePath: "title",
    updatedAtPath: "time", agentTypePath: "adapterName", agentIconsPath: "icons",
    running: { path: "status", equals: "running" }, idle: { path: "status", equals: "idle" },
    waitingWhen: { path: "waiting", equals: true },
    skipWhen: [{ path: "child", equals: true }, { path: "blank", equals: true }],
  },
  questions: { tool: "questions", idArg: "id", itemsPath: "items", refPath: "ref", openWhen: { path: "open", equals: true } },
  history: { tool: "history", idArg: "id", limitArg: "limit", limit: 8, itemsPath: "messages", rolePath: "role", textPath: "text" },
} satisfies PluginWorkTracking;

const result = (structuredContent: object) => ({ structuredContent });
const session = (id: string, fields: Record<string, unknown> = {}) => ({ id, scope: "visible", title: id, status: "running", ...fields });
const unsupported = { isError: true, content: [{ type: "text", text: "Unknown tool" }] };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const policy = async () => resolveTaskPolicy({ "pluginWork.attentionSyncSeconds": 20, "pluginWork.readRefreshSeconds": 30 });

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function fixture() {
  const prisma = createPrismaClient(databaseUrl!);
  const pluginKey = `work-sync-${crypto.randomUUID()}`;
  const installation = await prisma.pluginInstallation.create({ data: {
    pluginKey, name: "Work", publisher: "Test", version: "1.0.0", manifest: {
      key: pluginKey, name: "Work", skills: [], connections: [{ key: "work", workTracking: { ...tracking } }],
    },
  } });
  cleanup.push(async () => {
    await prisma.pluginInstallation.delete({ where: { id: installation.id } });
    await prisma.$disconnect();
  });
  const connection = await prisma.pluginConnection.create({ data: {
    installationId: installation.id, connectorKey: "work", name: "Work", transport: "http", authType: "none",
    configuration: { values: { excluded: "excluded" } }, status: "ready",
  } });
  let now = new Date("2026-12-06T12:00:00Z");
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let handle = async (tool: string, _args: Record<string, unknown>, _signal?: AbortSignal): Promise<unknown> => {
    if (tool === "list") return result({ sessions: [session("item")] });
    return result({ items: [] });
  };
  function syncer(options: Partial<NonNullable<ConstructorParameters<typeof PluginWorkSyncer>[2]>> = {}, db = prisma) {
    const sync = new PluginWorkSyncer(db, async (_connection, tool, args, signal) => {
      calls.push({ tool, args });
      if (tool === "scope") return result({ scopes: [
        { id: "visible", name: "Visible" }, { id: "hidden", hidden: true }, { id: "excluded" },
      ] });
      return handle(tool, args, signal);
    }, { now: () => now, readPolicy: policy, ...options });
    cleanup.push(() => sync.stop());
    return sync;
  }
  return {
    prisma, connection, pluginKey, calls, syncer, at: () => now,
    advance: (seconds: number) => { now = new Date(now.getTime() + seconds * 1_000); },
    respond: (response: typeof handle) => { handle = response; },
    read: () => prisma.pluginConnection.findUniqueOrThrow({ where: { id: connection.id } }),
    items: () => prisma.pluginWorkItem.findMany({ where: { connectionId: connection.id }, orderBy: { externalId: "asc" } }),
  };
}

test.skipIf(!databaseUrl)("mirrors paginated visible work, prioritizes questions, and reconciles disappearance", async () => {
  const db = await fixture();
  const sync = db.syncer();
  let phase = 1;
  db.respond(async (tool, args) => {
    if (tool === "questions") return result({ items: phase === 1 && args.id === "waiting" ? [{ ref: "call", open: true }] : [] });
    if (phase === 1 && args.offset === 0) return result({ hasMore: true, sessions: [
      ...Array.from({ length: 30 }, (_, index) => session(`regular-${index}`)),
      session("hidden", { scope: "hidden" }), session("excluded", { scope: "excluded" }),
      session("empty", { blank: true }), session("child", { child: true }),
    ] });
    if (phase === 1) return result({ sessions: [session("working"), session("waiting", { waiting: true })] });
    return result({ sessions: [session("working", { status: phase === 4 ? "running" : "idle" }), ...(phase === 4 ? [session("waiting")] : [])] });
  });
  await sync.pollDue();
  expect((await db.read()).workAllowedScopeIds).toEqual(["visible"]);
  expect((await db.items()).map((item) => item.externalId)).toHaveLength(32);
  expect(db.calls.filter(({ tool }) => tool === "list").map(({ args }) => args.offset)).toEqual([0, 100]);
  expect(db.calls.find(({ tool }) => tool === "questions")?.args).toEqual({ id: "waiting" });
  expect(db.calls.filter(({ tool }) => tool === "questions").length).toBeLessThan(30);
  expect((await db.items()).find((item) => item.externalId === "waiting")).toMatchObject({ state: "waiting_owner", attentionRef: "call", scopeName: "Visible" });
  phase = 2;
  db.advance(19);
  await sync.pollDue();
  expect((await db.read()).workSyncedAt).not.toEqual(db.at());
  db.advance(1);
  await sync.pollDue();
  expect((await db.read()).workSyncedAt).toEqual(db.at());
  expect((await db.items()).find((item) => item.externalId === "waiting")?.goneAt).toEqual(db.at());
  expect((await db.items()).find((item) => item.externalId === "working")).toMatchObject({ state: "working", idleStreak: 1 });
  phase = 3;
  db.advance(60);
  await sync.pollDue();
  const ended = (await db.items()).find((item) => item.externalId === "working");
  expect(ended).toMatchObject({ state: "ended", stateSince: db.at(), idleStreak: 2 });
  phase = 4;
  db.advance(60);
  await sync.pollDue();
  expect((await db.items()).find((item) => item.externalId === "working")).toMatchObject({ state: "working", revision: ended!.revision + 1 });
  expect((await db.items()).find((item) => item.externalId === "waiting")).toMatchObject({ state: "working", attention: null, goneAt: null });
});

test.skipIf(!databaseUrl)("only one process claims a round and an unavailable list advances the retry by 15 minutes", async () => {
  const db = await fixture();
  const otherPrisma = createPrismaClient(databaseUrl!);
  cleanup.push(() => otherPrisma.$disconnect());
  const first = db.syncer();
  const second = db.syncer({}, otherPrisma);
  await Promise.all([first.pollDue(), second.pollDue()]);
  expect(db.calls.filter(({ tool }) => tool === "scope")).toHaveLength(1);
  const previous = await db.items();
  const syncedAt = (await db.read()).workSyncedAt;
  db.advance(60);
  db.respond(async () => unsupported);
  await first.pollDue();
  expect(await db.items()).toEqual(previous);
  expect((await db.read()).workSyncedAt).toEqual(syncedAt);
  db.advance(899);
  await second.pollDue();
  expect(db.calls.filter(({ tool }) => tool === "list")).toHaveLength(2);
  db.advance(1);
  await second.pollDue();
  expect(db.calls.filter(({ tool }) => tool === "list")).toHaveLength(3);
});

test.skipIf(!databaseUrl)("a bad list and a timeout preserve the mirror while unsupported questions degrade to waiting flags", async () => {
  const db = await fixture();
  const sync = db.syncer({ remoteTimeoutMs: 50 });
  await sync.pollDue();
  const previous = await db.items();
  const syncedAt = (await db.read()).workSyncedAt;
  db.advance(60);
  db.respond(async () => result({ invalidList: [] }));
  await sync.pollDue();
  db.advance(60);
  db.respond(async () => new Promise(() => undefined));
  await sync.pollDue();
  expect(await db.items()).toEqual(previous);
  expect((await db.read()).workSyncedAt).toEqual(syncedAt);
  db.advance(60);
  db.respond(async (tool) => tool === "questions" ? unsupported : result({ sessions: [session("item", { waiting: true })] }));
  await sync.pollDue();
  expect((await db.items())[0]).toMatchObject({ state: "waiting_owner", attentionRef: "list_waiting" });
});

test.skipIf(!databaseUrl)("a question snapshot cannot clear an edge committed during the round", async () => {
  const db = await fixture();
  const sync = db.syncer();
  await sync.pollDue();
  const previousObservation = db.at();
  db.advance(60);
  const reachedQuestions = Promise.withResolvers<void>();
  const releaseQuestions = Promise.withResolvers<void>();
  db.respond(async (tool) => {
    if (tool === "list") return result({ sessions: [session("item")] });
    reachedQuestions.resolve();
    await releaseQuestions.promise;
    return result({ items: [] });
  });
  const round = sync.pollDue();
  await Promise.race([round, reachedQuestions.promise]);
  try {
    await db.prisma.$transaction(async (tx) => {
      await tx.pluginConnection.update({ where: { id: db.connection.id }, data: { webhookReceivedAt: db.at() } });
      await tx.pluginWorkItem.updateMany({ where: { connectionId: db.connection.id }, data: {
        state: "waiting_owner", attention: "question", attentionRef: "new-call", revision: { increment: 1 },
        edgeOccurredAt: db.at(), stateSince: db.at(), summary: "New webhook question",
      } });
    });
  } finally {
    releaseQuestions.resolve();
    await round;
  }
  expect((await db.items())[0]).toMatchObject({
    state: "waiting_owner", attentionRef: "new-call", edgeOccurredAt: db.at(),
    summary: "New webhook question", observedAt: previousObservation,
  });
});

test.skipIf(!databaseUrl)("caches logos for listed agent types and serves them with the sync status", async () => {
  const db = await fixture();
  const sync = db.syncer();
  const icon = (name: string) => ({ url: `data:image/png;base64,${name}` });
  let sessions = [session("first", { adapterName: "alpha" }), session("second", { adapterName: "beta" })];
  let icons: Record<string, unknown> = { alpha: icon("YWxwaGE="), beta: icon("YmV0YQ=="), unused: icon("dW51c2Vk") };
  db.respond(async (tool) => tool === "list" ? result({ sessions, icons }) : result({ items: [] }));
  const served = async () => (await new PluginWorkReadModel(db.prisma, sync).read({
    ownerId: "local", now: db.at(), policy: await policy(), requestKeys: async () => new Set<string>(),
  })).sync.find((status) => status.plugin === db.pluginKey);

  expect(await served()).not.toHaveProperty("agentIcons");
  await sync.pollDue();
  expect((await served())?.agentIcons).toEqual({ alpha: icon("YWxwaGE="), beta: icon("YmV0YQ==") });

  // A round without logos keeps the cached ones, and an agent type that left the list loses its logo.
  sessions = [session("first", { adapterName: "alpha" })];
  icons = {};
  db.advance(60);
  await sync.pollDue();
  expect((await served())?.agentIcons).toEqual({ alpha: icon("YWxwaGE=") });

  sessions = [];
  db.advance(60);
  await sync.pollDue();
  expect(sync.agentIcons(db.connection.id)).toBeUndefined();
});

test.skipIf(!databaseUrl)("a stale read refreshes ahead of the regular interval once", async () => {
  const db = await fixture();
  const refreshed = Promise.withResolvers<void>();
  let commits = 0;
  const sync = db.syncer({ onSynced: () => { if (++commits === 2) refreshed.resolve(); } });
  await sync.pollDue();
  const syncedAt = (await db.read()).workSyncedAt;
  db.advance(31);
  await sync.pollDue();
  expect(commits).toBe(1);
  sync.refreshIfStale(db.connection.id, syncedAt, 30);
  sync.refreshIfStale(db.connection.id, syncedAt, 30);
  expect(commits).toBe(1);
  await refreshed.promise;
  expect((await db.read()).workSyncedAt).toEqual(db.at());
  expect(db.calls.filter(({ tool }) => tool === "list")).toHaveLength(2);
});

test("refresh requests coalesce, run in the background, and contain rejected reads", async () => {
  const id = crypto.randomUUID();
  let queries = 0;
  const now = new Date("2026-12-06T12:00:00Z");
  const prisma = { pluginConnection: { findMany: async () => { queries++; throw new Error("private diagnostic"); } } } as unknown as ReturnType<typeof createPrismaClient>;
  const sync = new PluginWorkSyncer(prisma, async () => { throw new Error("Unexpected MCP call"); }, { now: () => now, readPolicy: policy });
  cleanup.push(() => sync.stop());
  sync.refreshIfStale(id, now, 30);
  await sleep(5);
  expect(queries).toBe(0);
  expect(sync.refreshIfStale(id, null, 30)).toBeUndefined();
  sync.requestRefresh(id, { delayMs: 20 });
  sync.requestRefresh(id);
  expect(queries).toBe(0);
  await sleep(20);
  expect(queries).toBe(1);
});

test.skipIf(!databaseUrl)("syncs agentType and history context for active sessions and isolates history failures", async () => {
  const db = await fixture();
  const sync = db.syncer();
  db.respond(async (tool, args) => {
    if (tool === "list") {
      return result({
        sessions: [
          session("active-codex", { adapterName: "Codex", status: "running" }),
          session("active-dsh", { adapterName: "DSH", status: "running" }),
          session("dormant", { adapterName: "Claude Code", status: "idle" }),
        ],
      });
    }
    if (tool === "history") {
      if (args.id === "active-dsh") return { isError: true, content: [{ type: "text", text: "history unavailable for session" }] };
      return result({
        messages: [
          { role: "user", text: "Investigate why plugin work cards show truncated default titles." },
          { role: "assistant", text: "Adding session_history context and digest summarization." },
        ],
      });
    }
    return result({ items: [] });
  });
  await sync.pollDue();
  const rows = new Map((await db.items()).map((row) => [row.externalId, row]));
  expect(rows.get("active-codex")).toMatchObject({
    agentType: "Codex",
    historyContext: "user: Investigate why plugin work cards show truncated default titles.\nassistant: Adding session_history context and digest summarization.",
  });
  expect(rows.get("active-dsh")).toMatchObject({
    agentType: "DSH",
    historyContext: null,
  });
  expect(rows.get("dormant")).toMatchObject({
    agentType: "Claude Code",
    historyContext: null,
  });
  expect(db.calls.filter((c) => c.tool === "history").map((c) => c.args.id).sort()).toEqual(["active-codex", "active-dsh"]);
});
