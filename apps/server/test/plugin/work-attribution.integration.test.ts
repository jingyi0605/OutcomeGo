import { afterEach, expect, test } from "bun:test";
import { createPrismaClient, type Prisma } from "@outcomego/db";
import { resolvePluginWorkAttribution } from "../../src/services/plugin/work-attribution";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const databaseTest = test.skipIf(!databaseUrl);
const now = new Date("2026-12-06T12:00:00Z");
const createMapping = { tool: "session_create", idPath: "sessionId" };
const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const mcpResult = (sessionId: string) => ({ structuredContent: { sessionId } });
const later = (seconds: number) => new Date(now.getTime() + seconds * 1_000);

async function fixture() {
  const db = createPrismaClient(databaseUrl!);
  cleanup.push(() => db.$disconnect());
  const bot = await db.bot.create({
    data: { name: "Attribution test", status: "active", defaultDirectory: "/tmp", conversation: { create: {} } },
    include: { conversation: true },
  });
  cleanup.push(() => db.bot.delete({ where: { id: bot.id } }));
  const installation = await db.pluginInstallation.create({ data: {
    pluginKey: `work-attribution-${crypto.randomUUID()}`, name: "Attribution test", publisher: "Test", version: "1", manifest: {},
  } });
  cleanup.push(() => db.pluginInstallation.delete({ where: { id: installation.id } }));
  const account = (alias: string) => db.pluginConnection.create({ data: {
    installationId: installation.id, connectorKey: "work", alias, name: "Work", transport: "http", authType: "none", status: "ready",
  } });
  const connection = await account("default");
  const run = (fields: Partial<Prisma.RunUncheckedCreateInput> = {}) => db.run.create({ data: {
    botId: bot.id, conversationId: bot.conversation!.id, userMessageId: crypto.randomUUID(), ...fields,
  } });
  const receipt = (fields: Partial<Prisma.PluginInvocationCreateManyInput> = {}): Prisma.PluginInvocationCreateManyInput => ({
    connectionId: connection.id, botId: bot.id, callId: crypto.randomUUID(), toolName: createMapping.tool,
    status: "completed", startedAt: now, completedAt: now, ...fields,
  });
  const invoke = (fields: Partial<Prisma.PluginInvocationCreateManyInput>) => db.pluginInvocation.create({ data: receipt(fields) });
  async function observe(externalId: string, at = now, actorLabel = "display-only") {
    return db.$transaction(async (tx) => {
      const where = { connectionId_externalId: { connectionId: connection.id, externalId } };
      const existing = await tx.pluginWorkItem.findUnique({ where });
      const attribution = await resolvePluginWorkAttribution(tx, {
        connectionId: connection.id, createdBy: createMapping, items: [existing ?? { externalId }],
        now: at, syncIntervalSeconds: 60, notifyConfirmSeconds: 30,
      });
      const patch = attribution.get(externalId);
      return tx.pluginWorkItem.upsert({
        where,
        create: { connectionId: connection.id, externalId, actorLabel, scopeId: "scope", title: "Session", state: "working", createdAt: at, ...patch },
        update: { actorLabel, ...patch },
      });
    });
  }
  return { db, bot, account, run, receipt, invoke, observe };
}

databaseTest("attributes local creations to the direct or continued request root and the creating run's outcome", async () => {
  const { db, bot, run, invoke, observe } = await fixture();
  const outcome = await db.outcome.create({ data: { botId: bot.id, title: "Attribution test" } });
  const root = await run({ requestProgress: { state: "working" } });
  const continuation = await run({ outcomeId: outcome.id });
  await db.inboxEvent.create({ data: {
    runId: continuation.id, botId: bot.id, conversationId: continuation.conversationId,
    idempotencyKey: crypto.randomUUID(), type: "message.created", payload: { taskContextRunId: root.id },
  } });
  await invoke({ runId: root.id, result: mcpResult("direct") });
  await invoke({ runId: continuation.id, result: { content: [{ type: "text", text: '{"sessionId":"continued"}' }] } });

  expect(await observe("direct")).toMatchObject({ origin: "bot", botId: bot.id, runId: root.id, requestRunId: root.id, outcomeId: null });
  expect(await observe("continued")).toMatchObject({
    origin: "bot", botId: bot.id, runId: continuation.id, requestRunId: root.id, outcomeId: outcome.id, attributedAt: now,
  });
  expect(await observe("continued", later(1), "new-agent-label")).toMatchObject({
    origin: "bot", botId: bot.id, actorLabel: "new-agent-label", attributedAt: now,
  });
});

databaseTest("keeps local bot attribution when its request and outcome cannot be found", async () => {
  const { db, bot, run, invoke, observe } = await fixture();
  const orphan = await run({ outcomeId: crypto.randomUUID() });
  await db.inboxEvent.create({ data: {
    runId: orphan.id, botId: bot.id, conversationId: orphan.conversationId, idempotencyKey: crypto.randomUUID(),
    type: "message.created", payload: { taskContextRunId: crypto.randomUUID() },
  } });
  await invoke({ runId: orphan.id, result: mcpResult("orphan") });

  expect(await observe("orphan")).toMatchObject({ origin: "bot", botId: bot.id, runId: orphan.id, requestRunId: null, outcomeId: null });
});

databaseTest("waits for running creates and corrects an external result inside the origin window", async () => {
  const { db, invoke, observe } = await fixture();
  expect(await observe("delayed")).toMatchObject({ origin: "external", attributedAt: now });
  expect(await observe("expired")).toMatchObject({ origin: "external", attributedAt: now });
  const running = await invoke({ status: "running", completedAt: null });
  expect(await observe("pending", later(1))).toMatchObject({ origin: "external", attributedAt: null });
  await db.pluginInvocation.update({ where: { id: running.id }, data: {
    status: "completed", completedAt: later(90), result: mcpResult("pending"),
  } });
  await invoke({ result: mcpResult("delayed"), completedAt: later(90) });
  await invoke({ result: mcpResult("expired"), completedAt: later(91) });

  expect(await observe("delayed", later(90))).toMatchObject({ origin: "bot", attributedAt: later(90) });
  expect(await observe("expired", later(91))).toMatchObject({ origin: "external", attributedAt: now });
  expect(await observe("pending", later(92))).toMatchObject({ origin: "bot", attributedAt: later(92) });
});

databaseTest("limits lookup to the newest 200 completed creates for this connection and tool", async () => {
  const { db, account, invoke, receipt, observe } = await fixture();
  const other = await account("other");
  await invoke({ result: mcpResult("too-old"), startedAt: later(-1) });
  await db.pluginInvocation.createMany({ data: Array.from({ length: 200 }, (_, index) => receipt({
    result: index === 0 ? mcpResult("at-limit") : { content: [{ type: "text", text: "unreadable" }] },
    startedAt: new Date(now.getTime() + index),
  })) });
  await invoke({ connectionId: other.id, result: mcpResult("other-account") });
  await invoke({ toolName: "session_continue", result: mcpResult("other-tool") });
  await invoke({ status: "failed", result: mcpResult("failed") });

  expect(await observe("at-limit")).toMatchObject({ origin: "bot" });
  for (const id of ["too-old", "other-account", "other-tool", "failed", "unreadable"]) {
    expect(await observe(id, now, "known-bot-looking-agent")).toMatchObject({ origin: "external", botId: null, attributedAt: now });
  }
});
