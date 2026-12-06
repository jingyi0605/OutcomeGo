import { afterEach, expect, test } from "bun:test";
import { resolveTaskPolicy, type TaskPolicy } from "@outcomego/contracts/task-policy";
import { createPrismaClient, type Prisma } from "@outcomego/db";
import { PluginWorkNotifier } from "../../src/services/plugin/work-notify";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const databaseTest = test.skipIf(!databaseUrl);
const now = new Date("2026-12-06T12:00:00Z");
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function fixture() {
  const db = createPrismaClient(databaseUrl!);
  cleanup.push(() => db.$disconnect());
  const bot = await db.bot.create({ data: { name: "Work notifier", status: "active", defaultDirectory: "/tmp", conversation: { create: {} } }, include: { conversation: true } });
  cleanup.push(() => db.bot.delete({ where: { id: bot.id } }));
  const channel = await db.channel.create({ data: { kind: "bot_dm", name: "Originating channel" } });
  cleanup.push(() => db.channel.delete({ where: { id: channel.id } }));
  const run = await db.run.create({ data: { botId: bot.id, channelId: channel.id, conversationId: bot.conversation!.id, userMessageId: crypto.randomUUID() } });
  const pluginKey = `work-notify-${crypto.randomUUID()}`;
  const installation = await db.pluginInstallation.create({ data: {
    pluginKey, name: "Work fixture", publisher: "Test", version: "1", manifest: {
      key: pluginKey, name: "Work fixture", skills: [], connections: [{ key: "work", workTracking: {
        scope: { tool: "scope", itemsPath: "scopes", idPath: "id" },
        list: { tool: "list", itemsPath: "items", idPath: "id", workspacePath: "scope", running: { path: "running", equals: true }, idle: { path: "running", equals: false } },
      } }],
    },
  } });
  cleanup.push(() => db.pluginInstallation.delete({ where: { id: installation.id } }));
  const connection = await db.pluginConnection.create({ data: {
    installationId: installation.id, connectorKey: "work", name: "Work fixture", transport: "http", authType: "none", status: "ready",
    workSyncedAt: now,
  } });
  const item = (fields: Partial<Prisma.PluginWorkItemUncheckedCreateInput> = {}) => db.pluginWorkItem.create({ data: {
    connectionId: connection.id, externalId: crypto.randomUUID(), scopeId: "scope", title: "A bounded title",
    summary: "Private remote summary", state: "waiting_owner", attention: "question", origin: "bot", botId: bot.id,
    runId: run.id, attributedAt: now, observedAt: now, stateSince: new Date(now.getTime() - 90_000), ...fields,
  } });
  const notifier = (policy: Partial<TaskPolicy> = { "pluginWork.notifyEnabled": true }) => new PluginWorkNotifier(db, {
    now: () => now, readPolicy: async () => resolveTaskPolicy(policy),
  });
  const facts = () => db.channelNotification.findMany({ where: { channelId: channel.id, kind: "plugin_work" } });
  const confirmed = (...items: Array<{ id: string; revision: number }>) => ({ observedAt: now, revisions: new Map(items.map(({ id, revision }) => [id, revision])) });
  return { db, bot, channel, connection, run, pluginKey, item, notifier, facts, confirmed };
}

databaseTest("defaults off and requires a fresh poll outside the confirmation window", async () => {
  const fixtureData = await fixture();
  const waiting = await fixtureData.item();
  const young = await fixtureData.item({ stateSince: new Date(now.getTime() - 89_999) });
  const answered = await fixtureData.item({ state: "working", attention: null, revision: 2 });
  await fixtureData.notifier({}).evaluate(fixtureData.connection.id, fixtureData.confirmed(waiting));
  await fixtureData.notifier().evaluate(fixtureData.connection.id);
  await fixtureData.notifier().evaluate(fixtureData.connection.id, fixtureData.confirmed(young, { ...answered, revision: 1 }));
  expect(await fixtureData.facts()).toEqual([]);
  await fixtureData.notifier().evaluate(fixtureData.connection.id, fixtureData.confirmed(waiting));
  expect(await fixtureData.facts()).toHaveLength(1);
});

databaseTest("suppresses external, pending, terminal, permission and unchanneled work", async () => {
  const fixtureData = await fixture();
  const rows = await Promise.all([
    fixtureData.item({ origin: "external" }), fixtureData.item({ attributedAt: null }),
    fixtureData.item({ state: "completed" }), fixtureData.item({ state: "interrupted" }), fixtureData.item({ state: "ended" }),
    fixtureData.item({ attention: "permission" }), fixtureData.item({ runId: null }), fixtureData.item({ ackedRevision: 1 }),
  ]);
  await fixtureData.notifier().evaluate(fixtureData.connection.id, fixtureData.confirmed(...rows));
  expect(await fixtureData.facts()).toEqual([]);
});

databaseTest("respects handoff and suppresses a duplicate request alert", async () => {
  const fixtureData = await fixture();
  const { db, bot, run, pluginKey, connection, item, notifier, confirmed, facts } = fixtureData;
  const handoff = await item();
  await db.routine.create({ data: {
    botId: bot.id, name: "Handoff", prompt: "Handle the question", enabled: true,
    slug: "handoff", scheduleText: "Plugin", scheduleKind: "event", timezone: "UTC",
    trigger: { type: "plugin", plugin: pluginKey, events: ["question"], resourceIds: [handoff.externalId] },
  } });
  await db.run.update({ where: { id: run.id }, data: { requestProgress: { state: "blocked", blockSource: "user" } } });
  const escalated = await item({ requestRunId: run.id });
  await notifier().evaluate(connection.id, confirmed(handoff, escalated));
  expect(await facts()).toEqual([]);
  await notifier({ "pluginWork.notifyEnabled": true, "pluginWork.botHandoffMinutes": 0 }).evaluate(connection.id, confirmed(handoff, escalated));
  expect(await facts()).toHaveLength(1);
  expect((await db.pluginWorkItem.findUnique({ where: { id: escalated.id } }))?.notifiedRevision).toBeNull();
});

databaseTest("merges by originating channel and deduplicates simultaneous evaluation and restart", async () => {
  const fixtureData = await fixture();
  const { connection, db, item, notifier, confirmed, facts } = fixtureData;
  const question = await item();
  const error = await item({ state: "failed", attention: "error" });
  await Promise.all([notifier(), notifier()].map((instance) => instance.evaluate(connection.id, confirmed(question, error))));
  await notifier().evaluate(connection.id, confirmed(error, question));
  const notifications = await facts();
  expect(notifications).toHaveLength(1);
  expect(notifications[0]?.payload).toMatchObject({ count: 2, notificationSequence: notifications[0]!.sequence.toString() });
  expect(JSON.stringify(notifications[0]?.payload)).not.toContain(question.summary!);
  expect(await db.pluginWorkItem.count({ where: { connectionId: connection.id, notifiedRevision: 1, notifiedFactKey: notifications[0]!.key } })).toBe(2);
  const next = await db.pluginWorkItem.update({ where: { id: error.id }, data: { revision: 2 } });
  await notifier().evaluate(connection.id, confirmed(next));
  expect(await facts()).toHaveLength(2);
});

databaseTest("keeps a partially cleared batch, then revokes it and cancels both pending deliveries", async () => {
  const { connection, db, item, notifier, confirmed, facts } = await fixture();
  const answered = await item();
  const hidden = await item({ state: "failed", attention: "error" });
  await notifier().evaluate(connection.id, confirmed(answered, hidden));
  const [notice] = await facts();
  const topics = ["push.notification", "plugin.notification"];
  const keys = topics.map((topic) => `${notice!.key}:${topic}`);
  cleanup.push(() => db.outboxDelivery.deleteMany({ where: { deliveryKey: { in: keys } } }));
  await db.outboxDelivery.createMany({ data: topics.map((topic, index) => ({
    topic, deliveryKey: keys[index]!, target: crypto.randomUUID(), payload: { factKey: notice!.key }, status: index ? "failed" : "pending",
  })) });
  await db.pluginWorkItem.update({ where: { id: answered.id }, data: { state: "working", revision: 2 } });
  await notifier().evaluate(connection.id, confirmed());
  expect((await facts())[0]?.revoked).toBe(false);
  await db.pluginWorkItem.update({ where: { id: hidden.id }, data: { goneAt: now } });
  await notifier({}).evaluate(connection.id, confirmed());
  expect((await facts())[0]?.revoked).toBe(true);
  const deliveries = await db.outboxDelivery.findMany({ where: { deliveryKey: { in: keys } } });
  expect(deliveries.map(({ status }) => status)).toEqual(["delivered", "delivered"]);
});

databaseTest("leaves read facts unchanged and revokes an unread fact whose mirrored item was pruned", async () => {
  const { connection, db, channel, item, notifier, confirmed, facts } = await fixture();
  const readItem = await item();
  await notifier().evaluate(connection.id, confirmed(readItem));
  const [readNotice] = await facts();
  await db.channelReadState.create({ data: { channelId: channel.id, lastReadNotificationSequence: readNotice!.sequence } });
  const unreadItem = await item();
  await notifier().evaluate(connection.id, confirmed(unreadItem));
  await db.pluginWorkItem.deleteMany({ where: { connectionId: connection.id } });
  await notifier().evaluate(connection.id, confirmed());
  const remaining = await facts();
  expect(remaining.find(({ sequence }) => sequence === readNotice!.sequence)?.revoked).toBe(false);
  expect(remaining.find(({ sequence }) => sequence !== readNotice!.sequence)?.revoked).toBe(true);
});
