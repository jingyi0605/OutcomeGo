import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient, type PrismaClient } from "@outcomego/db";
import { AgentDataStore, AgentMessaging, RoutineService, type AutomationEvent } from "@outcomego/messaging";
import type { PluginWorkTracking } from "@outcomego/plugin-sdk";
import { PluginEventPoller } from "../../src/services/plugin/events";
import { PluginWebhookReceiver } from "../../src/services/plugin/work-webhook";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const secret = crypto.randomUUID();
const now = new Date("2026-12-06T12:00:00Z");
const signature = {
  scheme: "hmac-sha256-timestamp-dot-body",
  signatureHeader: "X-CodingNS-Signature",
  timestampHeader: "X-CodingNS-Timestamp",
} as const;
const tracking = {
  scope: { tool: "workspace_list", itemsPath: "workspaces", idPath: "id", namePath: "name", excludeConfigKey: "excluded" },
  list: {
    tool: "session_list", itemsPath: "sessions", idPath: "id", workspacePath: "scope", titlePath: "title",
    updatedAtPath: "time", running: { path: "status", equals: "running" }, idle: { path: "status", equals: "idle" },
  },
  webhook: {
    secretConfigKey: "webhookSecret", signature,
    eventIdPath: "eventId", typePath: "eventType", occurredAtPath: "occurredAt", sessionIdPath: "session.id",
    sessionTitlePath: "session.title", workspaceIdPath: "workspace.id", workspaceNamePath: "workspace.name", actorPath: "agentId",
    events: {
      "session.completed": { state: "completed", summaryPath: "data.lastMessage" },
      "session.question_asked": { state: "waiting_owner", attention: "question", refPath: "data.callId", summaryPath: "data.question" },
      "session.failed": {
        state: "failed", attention: "error", refPath: "data.errorCode", summaryPath: "data.errorMessage",
        stateWhenRef: { SESSION_ABORTED: "interrupted" },
      },
    },
  },
} satisfies PluginWorkTracking;

const payload = (fields: Record<string, unknown> = {}) => ({
  eventId: "event-1", eventType: "session.completed", occurredAt: now.toISOString(),
  workspace: { id: "visible", name: "Visible workspace" }, session: { id: "session-1", title: "Fixture session" },
  agentId: "fixture-agent", data: { lastMessage: "Work finished" },
  nextActions: [{ tool: "ignored-tool", arguments: { token: "ignored-value" } }], ...fields,
});

function signedHeaders(body: string | Uint8Array, signingSecret: string, timestamp: number) {
  const digest = createHmac("sha256", signingSecret).update(`${timestamp}.`).update(body).digest("hex");
  return { [signature.timestampHeader]: String(timestamp), [signature.signatureHeader]: `sha256=${digest}` };
}

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function fixture() {
  const prisma = createPrismaClient(databaseUrl!);
  cleanup.push(() => prisma.$disconnect());
  const pluginKey = `work-webhook-${crypto.randomUUID().slice(0, 8)}`;
  const installation = await prisma.pluginInstallation.create({ data: {
    pluginKey, name: "Work", publisher: "Test", version: "1.0.0", manifest: {
      key: pluginKey, name: "Work", skills: [], connections: [{
        key: "work", workTracking: tracking, events: { pollTool: "session_events", source: "plugin" },
      }],
    },
  } });
  cleanup.push(() => prisma.pluginInstallation.delete({ where: { id: installation.id } }));
  const connection = await prisma.pluginConnection.create({ data: {
    installationId: installation.id, connectorKey: "work", name: "Work", transport: "http", authType: "none", status: "ready",
    configuration: { values: { excluded: "excluded" } }, credentials: { values: { webhookSecret: secret } },
    workSyncedAt: now, workAllowedScopeIds: ["visible", "excluded"],
  } });
  const where = { id: connection.id };
  const receiptsWhere = { scope: "plugin-work-webhook", key: { startsWith: `${connection.id}:` } };
  cleanup.push(() => prisma.idempotencyRecord.deleteMany({ where: receiptsWhere }));
  const dispatched: AutomationEvent[] = [];
  const refreshes: Array<{ connectionId: string; delayMs?: number }> = [];
  const request = (body: object | string, signingSecret: string = secret, timestamp = now.getTime() / 1000) => {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return new Request("http://localhost/api/plugin-webhooks/fixture", { method: "POST", headers: signedHeaders(raw, signingSecret, timestamp), body: raw });
  };
  const receiver = (dispatch = async (event: AutomationEvent) => { dispatched.push(event); }, client = prisma) =>
    new PluginWebhookReceiver(client, dispatch, (connectionId, options) => refreshes.push({ connectionId, ...options }), () => now);
  return {
    prisma, installation, connection, pluginKey, dispatched, refreshes, request, receiver,
    read: () => prisma.pluginConnection.findUniqueOrThrow({ where }),
    update: (data: Parameters<typeof prisma.pluginConnection.update>[0]["data"]) => prisma.pluginConnection.update({ where, data }),
    items: () => prisma.pluginWorkItem.findMany({ where: { connectionId: connection.id } }),
    receipts: () => prisma.idempotencyRecord.findMany({ where: receiptsWhere }),
  };
}

test.skipIf(!databaseUrl)("rejects unavailable connections, oversized bodies, invalid signatures and invalid JSON", async () => {
  const db = await fixture();
  const receiver = db.receiver();
  const receive = (body: object | string, signingSecret?: string, timestamp?: number) =>
    receiver.receive(db.connection.id, db.request(body, signingSecret, timestamp));
  expect((await receiver.receive(crypto.randomUUID(), db.request(payload()))).status).toBe(404);
  await db.update({ status: "needs_auth" });
  expect((await receive(payload())).status).toBe(404);
  await db.update({ status: "ready", credentials: {} });
  expect((await receive(payload())).status).toBe(404);
  await db.update({ credentials: { values: { webhookSecret: secret } } });
  await db.prisma.pluginInstallation.update({ where: { id: db.installation.id }, data: { status: "error" } });
  expect((await receive(payload())).status).toBe(404);
  await db.prisma.pluginInstallation.update({ where: { id: db.installation.id }, data: { status: "installed" } });

  expect((await receive("x".repeat(65_537))).status).toBe(413);
  expect((await receive("invalid-json", "wrong-fixture-secret")).status).toBe(401);
  expect((await receive(payload(), secret, now.getTime() / 1000 - 301)).status).toBe(401);
  expect((await db.read()).webhookReceivedAt).toBeNull();
  const invalid = await receive("{invalid-json-private-contents");
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).not.toContain("invalid-json-private-contents");
  expect((await db.read()).webhookReceivedAt).toEqual(now);
  expect(await db.items()).toEqual([]);
  expect(await db.receipts()).toEqual([]);
  expect(db.dispatched).toEqual([]);
  expect(db.refreshes).toEqual([]);
});

test.skipIf(!databaseUrl)("signed test events only update delivery time, while cold and out-of-scope events are ignored", async () => {
  const db = await fixture();
  const receiver = db.receiver();
  const receive = (fields: Record<string, unknown>) => receiver.receive(db.connection.id, db.request(payload(fields)));
  expect((await receive({ eventType: "webhook.test", workspace: { id: "" }, session: null })).status).toBe(200);
  expect((await receive({ eventType: "constructor" })).status).toBe(200);
  expect((await db.read()).webhookReceivedAt).toEqual(now);
  expect(db.refreshes).toEqual([]);

  await db.update({ workSyncedAt: null });
  expect((await receive({})).status).toBe(200);
  expect(db.refreshes).toEqual([{ connectionId: db.connection.id, delayMs: 2000 }]);
  await db.update({ workSyncedAt: now });
  for (const id of ["hidden", "excluded"]) {
    expect((await receive({ workspace: { id, name: "Private workspace" }, session: { id, title: "Private session" } })).status).toBe(200);
  }
  expect(await db.items()).toEqual([]);
  expect(await db.receipts()).toEqual([]);
  expect(db.dispatched).toEqual([]);
  expect(db.refreshes).toHaveLength(1);
});

test.skipIf(!databaseUrl)("rechecks webhook credentials, runtime generation and exclusions after reading the body", async () => {
  const db = await fixture();
  const receiver = db.receiver();
  const body = new TextEncoder().encode(JSON.stringify(payload()));
  const receiveAfter = (update: () => Promise<unknown>) => receiver.receive(db.connection.id, new Request(
    "http://localhost/api/plugin-webhooks/fixture", {
      method: "POST", headers: signedHeaders(body, secret, now.getTime() / 1000),
      body: new ReadableStream({
        async pull(controller) {
          await update();
          controller.enqueue(body);
          controller.close();
        },
      }, { highWaterMark: 0 }),
    },
  ));
  expect((await receiveAfter(() => db.update({ credentials: { values: { webhookSecret: crypto.randomUUID() } } }))).status).toBe(401);
  expect((await db.read()).webhookReceivedAt).toBeNull();
  await db.update({ credentials: { values: { webhookSecret: secret } } });
  expect((await receiveAfter(() => db.update({ runtimeGeneration: { increment: 1 } }))).status).toBe(404);
  expect((await db.read()).webhookReceivedAt).toBeNull();
  expect((await receiveAfter(() => db.update({ configuration: { values: { excluded: "visible" } } }))).status).toBe(200);
  expect(await db.items()).toEqual([]);
  expect(await db.receipts()).toEqual([]);
  expect(db.dispatched).toEqual([]);
});

test.skipIf(!databaseUrl)("reduces edges once and bounds the text and fields in dispatched events", async () => {
  const db = await fixture();
  const receiver = db.receiver();
  const receive = (fields: Record<string, unknown>) => receiver.receive(db.connection.id, db.request(payload(fields)));
  const question = {
    eventType: "session.question_asked", session: { id: "session-1", title: "T".repeat(300) },
    data: { question: "Q".repeat(400), callId: "call-1" },
  };
  const responses = await Promise.all([receive(question), receive(question)]);
  expect(responses.map((response) => response.status)).toEqual([200, 200]);
  expect(await responses[0]!.text()).not.toContain("call-1");
  const [item] = await db.items();
  expect(item).toMatchObject({
    externalId: "session-1", scopeId: "visible", scopeName: "Visible workspace", state: "waiting_owner",
    attention: "question", attentionRef: "call-1", title: "T".repeat(200), summary: "Q".repeat(300), observedAt: null,
  });
  expect(db.dispatched).toEqual([{
    id: `plugin:${db.pluginKey}:${db.connection.id}:event-1`, source: "plugin", plugin: db.pluginKey,
    account: "default", actor: "fixture-agent", kind: "session.question_asked", resourceId: "session-1",
    occurredAt: now.toISOString(), text: `${"T".repeat(200)}\n${"Q".repeat(300)}`,
  }]);
  expect(await db.receipts()).toEqual([expect.objectContaining({ status: "completed" })]);
  expect(db.refreshes).toEqual([{ connectionId: db.connection.id, delayMs: 2000 }]);

  expect((await receive({
    eventId: "event-2", eventType: "session.failed", occurredAt: new Date(now.getTime() + 100).toISOString(),
    data: { errorCode: "SESSION_ABORTED", errorMessage: "Interrupted" },
  })).status).toBe(200);
  expect((await receive({ eventId: "late", data: { lastMessage: "Stale summary" } })).status).toBe(200);
  expect(await db.items()).toEqual([expect.objectContaining({ state: "interrupted", attention: null, summary: "Interrupted" })]);
});

test.skipIf(!databaseUrl)("a failed mirror write returns 503 and leaves no receipt", async () => {
  const db = await fixture();
  const failing = db.prisma.$extends({ query: { pluginWorkItem: { create() { throw new Error("synthetic persistence error"); } } } });
  const response = await db.receiver(undefined, failing as unknown as PrismaClient).receive(db.connection.id, db.request(payload()));
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("synthetic persistence error");
  expect(await db.items()).toEqual([]);
  expect(await db.receipts()).toEqual([]);
  expect(db.dispatched).toEqual([]);
});

test.skipIf(!databaseUrl)("prunes only expired webhook receipts", async () => {
  const db = await fixture();
  const receiver = db.receiver();
  const scope = "plugin-work-webhook";
  const key = `${db.connection.id}:expired`;
  const otherScope = `fixture-${db.connection.id}`;
  cleanup.push(() => db.prisma.idempotencyRecord.deleteMany({ where: { scope: otherScope } }));
  await db.prisma.idempotencyRecord.createMany({ data: [
    { scope, key, requestHash: "fixture", expiresAt: now },
    { scope: otherScope, key, requestHash: "fixture", expiresAt: now },
  ] });
  expect((await receiver.receive(db.connection.id, db.request(payload()))).status).toBe(200);
  await receiver.pruneReceipts();
  expect(await db.receipts()).toEqual([expect.objectContaining({ key: `${db.connection.id}:event-1` })]);
  expect(await db.prisma.idempotencyRecord.count({ where: { scope: otherScope, key } })).toBe(1);
});

test.skipIf(!databaseUrl)("resumes dispatch after 503 and wakes only the matching routine once", async () => {
  const db = await fixture();
  const root = await mkdtemp(join(tmpdir(), "work-webhook-fixture-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const botId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const data = new AgentDataStore(db.prisma, { root: join(root, "data"), workspaceRoot: root });
  const messaging = new AgentMessaging(db.prisma, { send: async () => crypto.randomUUID(), sendDebounced: async () => crypto.randomUUID() } as never, data);
  const routines = new RoutineService(db.prisma, messaging, data);
  await data.writeRootSettings({});
  await db.prisma.bot.create({ data: { id: botId, name: "Fixture", defaultDirectory: root, status: "active", onboardingStatus: "completed", conversation: { create: {} } } });
  cleanup.push(async () => {
    await db.prisma.bot.deleteMany({ where: { id: botId } });
    await db.prisma.channel.deleteMany({ where: { id: channelId } });
  });
  await db.prisma.channel.create({ data: { id: channelId, kind: "bot_dm", directKey: `bot:${botId}`, name: "Fixture", members: { create: { botId, ordinal: 0 } } } });
  await data.initializeBot(botId);
  const createRoutine = (name: string, resourceId: string) => routines.mutate(botId, crypto.randomUUID(), null, {
    action: "create", name, prompt: "Report the session result.", trigger: { type: "plugin", plugin: db.pluginKey, resourceIds: [resourceId] },
  }) as Promise<{ id: string }>;
  const matching = await createRoutine("Match", "session-1");
  const other = await createRoutine("Other", "other-session");
  const calls: string[] = [];
  const dispatch = async (event: AutomationEvent) => {
    calls.push(event.id);
    expect(await db.items()).toHaveLength(1);
    await routines.dispatchEventToAll(event);
    if (calls.length === 1) throw new Error("synthetic failure after partial dispatch");
  };
  expect((await db.receiver(dispatch).receive(db.connection.id, db.request(payload()))).status).toBe(503);
  expect(await db.receipts()).toEqual([expect.objectContaining({ status: "processing" })]);
  const written = await db.items();
  expect(db.refreshes).toEqual([]);

  const retry = db.receiver(dispatch);
  expect((await retry.receive(db.connection.id, db.request(payload()))).status).toBe(200);
  expect((await retry.receive(db.connection.id, db.request(payload()))).status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toBe(calls[0]);
  expect(await db.items()).toEqual(written);
  expect(await db.receipts()).toEqual([expect.objectContaining({ status: "completed" })]);
  expect(db.refreshes).toEqual([{ connectionId: db.connection.id, delayMs: 2000 }]);
  const executions = await db.prisma.routineExecution.findMany({ where: { routineId: { in: [matching.id, other.id] } } });
  expect(executions.map(({ routineId }) => routineId)).toEqual([matching.id]);
  const wake = await db.prisma.message.findFirstOrThrow({ where: { runId: executions[0]!.runId! } });
  expect(wake.content).toContain("<plugin_event>");
  expect(wake.content).toContain("Work finished");
  expect(wake.content).not.toContain("ignored-tool");
}, 30_000);

test.skipIf(!databaseUrl)("polls legacy event sources only when the connection has no webhook secret", async () => {
  const db = await fixture();
  const plain = await db.prisma.pluginConnection.create({ data: {
    installationId: db.installation.id, connectorKey: "work", alias: "poll-only", name: "Work", transport: "http",
    authType: "none", status: "ready", credentials: { values: { unrelatedSecret: "fixture" } },
  } });
  const calls: string[] = [];
  const poller = new PluginEventPoller(db.prisma, async (connection, tool) => {
    if (tool === "session_events") calls.push(connection.id);
    return { structuredContent: { events: [] } };
  }, async () => undefined, () => now);
  await poller.pollDue();
  expect(calls).toEqual([plain.id]);
  expect((await db.read()).eventsPolledAt).toBeNull();
});
