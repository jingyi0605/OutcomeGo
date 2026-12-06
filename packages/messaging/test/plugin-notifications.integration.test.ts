import { expect, test } from "bun:test";
import { outcomeNotificationPayload, pluginWorkNotificationPayload, requestNotificationPayload } from "@outcomego/contracts/notification-content";
import type { Prisma } from "@outcomego/db";
import {
  dispatchTodoDigest,
  enqueueUrgentTodoPush,
  HELD_NOT_FINAL,
  markSettlementMessage,
  notifyRequestsNeedingOwner,
  PLUGIN_NOTIFICATION_TOPIC,
  pluginNotificationIsDeliverable,
  publishChannelNotification,
  publishMessageNotification,
  publishOutcomeNotification,
  publishPluginWorkNotification,
  publishRequestNotification,
  type PluginNotificationPayload,
} from "../src";
import { outcomeThreadFixture } from "./fixtures/outcome-thread";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const scope = "plugin-request-needs-owner";

async function fixture() {
  const h = await outcomeThreadFixture();
  const { db, bot, channel } = h;
  const installation = await db.pluginInstallation.create({ data: {
    pluginKey: `notification-test-${crypto.randomUUID()}`, version: "1.0.0",
    name: "Notification test", publisher: "Test", manifest: {},
  } });
  const targets: string[] = [];
  async function subscribe(categories: string[], options: { enabled?: boolean; pausedByDisconnectAt?: Date } = {}) {
    const connection = await db.pluginConnection.create({ data: {
      installationId: installation.id, connectorKey: "webhook", name: "Webhook",
      alias: crypto.randomUUID(), transport: "stdio", authType: "none",
    } });
    const subscription = await db.pluginNotificationSubscription.create({ data: { connectionId: connection.id, categories, ...options } });
    targets.push(subscription.id);
    return subscription.id;
  }
  function message(metadata: Prisma.InputJsonValue = {}) {
    return db.channelMessage.create({ data: { channelId: channel.id, senderBotId: bot.id, sender: "agent", content: "Which option?", metadata } });
  }
  function request() {
    return db.run.create({ data: {
      botId: bot.id, conversationId: bot.conversation!.id, channelId: channel.id,
      userMessageId: crypto.randomUUID(), status: "completed", origin: "user",
      requestProgress: { state: "blocked", blockSource: "user" }, requestRevision: 1,
    } });
  }
  const deliveries = (target: string) => db.outboxDelivery.findMany({
    where: { target, topic: PLUGIN_NOTIFICATION_TOPIC }, orderBy: { createdAt: "asc" },
  });
  async function cleanup() {
    const runs = await db.run.findMany({ where: { botId: bot.id }, select: { id: true } });
    await db.idempotencyRecord.deleteMany({ where: { scope, key: { in: runs.flatMap(({ id }) => [`${id}:1`, `${id}:2`]) } } });
    await db.outboxDelivery.deleteMany({ where: { OR: [
      { target: { in: targets } }, { payload: { path: ["channelId"], equals: channel.id } },
    ] } });
    await db.event.deleteMany({ where: { entityId: channel.id } });
    await db.pluginInstallation.delete({ where: { id: installation.id } });
    await h.cleanup();
  }
  return { ...h, subscribe, message, request, deliveries, cleanup };
}

test.skipIf(!url)("plugin work persists its assigned sequence and fans out once to eligible devices and action subscriptions", async () => {
  const h = await fixture();
  const { db, bot, channel } = h;
  const local = process.env.OUTCOMEGO_AUTH_MODE?.trim().toLowerCase() === "disabled";
  const userId = crypto.randomUUID();
  const deviceIds: string[] = [];
  const targets = await Promise.all([h.subscribe(["action"]), h.subscribe(["message"])]);
  function publish(suffix: string) {
    const input = pluginWorkNotificationPayload({
      factKey: `plugin_work:${channel.id}:${suffix}`, channelId: channel.id, botId: bot.id, plugin: "Example Work",
      items: [{ id: "session", state: "waiting_owner", attention: "question", title: "Review" }],
    });
    return { input, send: () => db.$transaction(tx => publishPluginWorkNotification(tx, input)) };
  }
  try {
    const user = await db.user.create({ data: {
      id: userId, name: "Fixture", email: `${userId}@test.invalid`,
      sessions: { create: { id: userId, token: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60_000) } },
    } });
    const devices = await db.pushDevice.createManyAndReturn({ data: ["ios", "android"].map(platform => ({
      platform: platform === "ios" ? "ios" : "android", installationId: crypto.randomUUID(), pushToken: crypto.randomUUID(),
      authRequired: !local, ...(local ? {} : { authSessionId: user.id }),
    })) });
    deviceIds.push(...devices.map(({ id }) => id));

    const first = publish("first");
    expect((await Promise.all([first.send(), first.send()])).sort()).toEqual([false, true]);
    const stored = await db.channelNotification.findUniqueOrThrow({ where: { key: first.input.factKey } });
    const payload = { ...first.input, notificationSequence: stored.sequence.toString() };
    expect(stored.payload).toEqual(payload);
    expect(await db.event.findMany({ where: { entityId: channel.id, topic: "notification.created" } }))
      .toEqual([expect.objectContaining({ payload })]);
    const deliveryRows = (factKey: string) => db.outboxDelivery.findMany({ where: { payload: { path: ["factKey"], equals: factKey } } });
    const deliveries = await deliveryRows(first.input.factKey);
    expect(deliveries.map(({ topic, target }) => [topic, target]).sort()).toEqual([
      [PLUGIN_NOTIFICATION_TOPIC, targets[0]!], ...deviceIds.map(id => ["push.notification", id]),
    ].sort());
    for (const delivery of deliveries) expect(delivery.payload).toMatchObject(payload);

    await db.notificationPreferences.upsert({ where: { id: "global" }, create: { smartEnabled: false }, update: { smartEnabled: false } });
    const smartDisabled = publish("smart-disabled");
    expect(await smartDisabled.send()).toBe(true);
    expect((await deliveryRows(smartDisabled.input.factKey)).map(({ topic }) => topic)).toEqual([PLUGIN_NOTIFICATION_TOPIC]);

    await db.channel.update({ where: { id: channel.id }, data: { notificationsMuted: true } });
    const muted = publish("muted");
    expect(await muted.send()).toBe(true);
    expect(await deliveryRows(muted.input.factKey)).toHaveLength(0);
  } finally {
    await db.notificationPreferences.deleteMany({ where: { id: "global" } });
    await db.pushDevice.deleteMany({ where: { id: { in: deviceIds } } });
    await db.user.deleteMany({ where: { id: userId } });
    await h.cleanup();
  }
});

test.skipIf(!url)("all four categories enqueue atomically without devices or smart notifications, and the digest queues once", async () => {
  const h = await fixture();
  const { db, bot, channel, outcome } = h;
  const now = new Date("2040-12-01T10:00:00.000Z");
  const day = "2040-12-01";
  const target = await h.subscribe(["action", "result", "todo", "message"]);
  const actions = await h.subscribe(["action"]);
  const paused = await h.subscribe(["action"], { pausedByDisconnectAt: now });
  const disabled = await h.subscribe(["action"], { enabled: false });
  try {
    expect(await db.pushDevice.count()).toBe(0);
    await db.notificationPreferences.upsert({ where: { id: "global" }, create: { smartEnabled: false }, update: { smartEnabled: false } });
    await db.featureSettings.upsert({ where: { id: "global" },
      create: { outcomesEnabled: true, taskPolicy: { "todo.digest.enabled": true } },
      update: { outcomesEnabled: true, taskPolicy: { "todo.digest.enabled": true } },
    });
    await db.userTimeZoneSettings.upsert({ where: { id: "global" }, create: { override: "UTC" }, update: { override: "UTC" } });
    const todo = await db.outcome.create({ data: {
      ownerId: "local", kind: "todo", status: "open", executor: "owner", title: "Digest title",
      createdBy: "owner:local", dueAt: new Date("2040-12-01T11:00:00.000Z"),
    } });
    const chat = await h.message();
    const card = await h.message({ type: "widget" });
    const run = await h.request();
    const chatFact = () => db.$transaction(tx => publishMessageNotification(tx, chat));
    await Promise.all([chatFact(), chatFact()]);
    await db.$transaction(async tx => {
      await publishChannelNotification(tx, `reaction:${chat.id}`, {
        schemaVersion: 1, kind: "reaction", botId: bot.id, channelId: channel.id, runId: run.id,
        messageSequence: chat.sequence.toString(), title: "Reaction", body: "Reaction",
      });
      await publishMessageNotification(tx, card);
      await publishOutcomeNotification(tx, outcomeNotificationPayload({
        type: "outcome.failed", factKey: `failure:${outcome.id}`, outcomeId: outcome.id,
        botId: bot.id, channelId: channel.id, contractRevision: 1,
      }));
      await publishRequestNotification(tx, requestNotificationPayload({
        requestId: run.id, revision: 1, state: "needs_owner", botId: bot.id, channelId: channel.id,
      }));
      expect(await enqueueUrgentTodoPush(tx, "local", todo.id, now)).toBe(1);
    });
    const rolledBack = await h.message();
    await expect(db.$transaction(async tx => {
      await publishMessageNotification(tx, rolledBack);
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    expect(await db.channelNotification.count({ where: { key: `message:${rolledBack.id}` } })).toBe(0);
    expect((await Promise.all([dispatchTodoDigest(db, "disabled", now), dispatchTodoDigest(db, "disabled", now)])).filter(Boolean)).toHaveLength(1);
    const rows = await h.deliveries(target);
    expect(rows.map(row => (row.payload as PluginNotificationPayload).category).sort()).toEqual(["action", "action", "message", "result", "todo", "todo"]);
    expect(rows.map(row => row.payload)).toContainEqual(expect.objectContaining({ kind: "outcome", outcomeCategory: "failed", category: "result" }));
    const digest = rows.find(row => (row.payload as PluginNotificationPayload).factKey === `todo-digest:${day}`);
    expect(digest?.availableAt).toEqual(now);
    expect(digest?.payload).toMatchObject({ category: "todo", type: "digest", title: "待办晨报", body: expect.stringContaining("Digest title") });
    const chatDelivery = rows.find(row => (row.payload as PluginNotificationPayload).kind === "message" && (row.payload as PluginNotificationPayload & { messageId: string }).messageId === chat.id);
    expect(chatDelivery?.deliveryKey).toBe(`plugin:message:${chat.id}:${target}`);
    expect((await h.deliveries(actions)).map(row => (row.payload as PluginNotificationPayload).category)).toEqual(["action", "action"]);
    expect(await h.deliveries(paused)).toHaveLength(0);
    expect(await h.deliveries(disabled)).toHaveLength(0);
    expect(await db.$transaction(tx => pluginNotificationIsDeliverable(tx, digest!.payload as unknown as PluginNotificationPayload))).toBe(true);
  } finally {
    await db.outcome.deleteMany({ where: { kind: "todo", title: "Digest title", ownerId: "local" } });
    await db.idempotencyRecord.deleteMany({ where: { scope: "todo-digest", key: day } });
    await db.notificationPreferences.deleteMany({ where: { id: "global" } });
    await db.userTimeZoneSettings.deleteMany({ where: { id: "global" } });
    await db.featureSettings.deleteMany({ where: { id: "global" } });
    await h.cleanup();
  }
});

test.skipIf(!url)("plain-text owner prompts backfill one unread action per revision and only for action-only recipients", async () => {
  const h = await fixture();
  const { db, bot, channel } = h;
  const actions = await h.subscribe(["action"]);
  const messages = await h.subscribe(["action", "message"]);
  try {
    const run = await h.request();
    const prompt = await h.message();
    await db.$transaction(tx => publishMessageNotification(tx, prompt));
    await Promise.all([notifyRequestsNeedingOwner(db), notifyRequestsNeedingOwner(db)]);
    const [backfill] = await h.deliveries(actions);
    expect(await h.deliveries(actions)).toHaveLength(1);
    expect(backfill?.payload).toMatchObject({ kind: "request_backfill", requestId: run.id, revision: 1, messageId: prompt.id });
    expect((await h.deliveries(messages)).map(row => (row.payload as PluginNotificationPayload).category)).toEqual(["message"]);
    expect(await db.channelNotification.count({ where: { channelId: channel.id, kind: "request" } })).toBe(0);
    const isCurrent = () => db.$transaction(tx => pluginNotificationIsDeliverable(tx, backfill!.payload as unknown as PluginNotificationPayload));
    expect(await isCurrent()).toBe(true);
    await db.run.update({ where: { id: run.id }, data: { requestProgress: { state: "blocked", blockSource: "runtime" } } });
    expect(await isCurrent()).toBe(false);
    await db.run.update({ where: { id: run.id }, data: { requestProgress: { state: "blocked", blockSource: "user" } } });
    await db.channelReadState.create({ data: { channelId: channel.id, lastReadSequence: prompt.sequence } });
    expect(await isCurrent()).toBe(false);

    const read = await h.request();
    const readPrompt = await h.message();
    await db.channelReadState.update({ where: { channelId: channel.id }, data: { lastReadSequence: readPrompt.sequence } });
    await notifyRequestsNeedingOwner(db);
    const withCard = await h.request();
    const card = await h.message({ type: "external-draft" });
    await db.$transaction(tx => publishMessageNotification(tx, card));
    await h.message();
    await notifyRequestsNeedingOwner(db);

    const muted = await h.request();
    await h.message();
    await db.channel.update({ where: { id: channel.id }, data: { notificationsMuted: true } });
    await notifyRequestsNeedingOwner(db);
    const botDisabled = await h.request();
    await h.message();
    await db.channel.update({ where: { id: channel.id }, data: { notificationsMuted: false } });
    await db.bot.update({ where: { id: bot.id }, data: { notificationsEnabled: false } });
    await notifyRequestsNeedingOwner(db);
    const hidden = await h.request();
    await h.message();
    await db.bot.update({ where: { id: bot.id }, data: { notificationsEnabled: true } });
    await db.channel.update({ where: { id: channel.id }, data: { hiddenFromSidebar: true } });
    await notifyRequestsNeedingOwner(db);
    await db.channel.update({ where: { id: channel.id }, data: { hiddenFromSidebar: false } });
    await notifyRequestsNeedingOwner(db);

    expect(await db.idempotencyRecord.count({
      where: { scope, status: "completed", key: { in: [run, read, withCard, muted, botDisabled, hidden].map(({ id }) => `${id}:1`) } },
    })).toBe(6);
    expect((await h.deliveries(actions)).map(row => (row.payload as PluginNotificationPayload).kind)).toEqual(["request_backfill", "message"]);
  } finally {
    await h.cleanup();
  }
});

test.skipIf(!url)("low-priority outcomes merge per subscription and a settlement releases both held topics", async () => {
  const h = await fixture();
  const { db, bot, channel, outcome } = h;
  const target = await h.subscribe(["action", "message"]);
  try {
    const publish = (factKey: string, contractRevision = 1, type = "outcome.blocked" as const) => db.$transaction(tx =>
      publishOutcomeNotification(tx, outcomeNotificationPayload({
        type, factKey: `${outcome.id}:${factKey}`, outcomeId: outcome.id, contractRevision, botId: bot.id, channelId: channel.id,
      }))
    );
    await publish("first");
    const [first] = await h.deliveries(target);
    expect(first).toBeDefined();
    await publish("second");
    await publish("second");
    const [merged] = await h.deliveries(target);
    expect(await h.deliveries(target)).toHaveLength(1);
    expect(merged).toMatchObject({ id: first!.id, availableAt: first!.availableAt, payload: { factKey: `${outcome.id}:second` } });
    const payload = merged!.payload as unknown as PluginNotificationPayload;
    expect(merged!.availableAt.getTime() - new Date(payload.occurredAt).getTime()).toBeGreaterThan(0);
    expect(merged!.availableAt.getTime() - new Date(payload.occurredAt).getTime()).toBeLessThanOrEqual(60_000);
    await publish("different-revision", 2);
    expect(await h.deliveries(target)).toHaveLength(2);

    const message = await h.message();
    await db.$transaction(tx => publishMessageNotification(tx, message));
    const plugin = (await h.deliveries(target)).find(row => (row.payload as PluginNotificationPayload).factKey === `message:${message.id}`)!;
    const held = { status: "delivered" as const, deliveredAt: new Date(), error: { held: HELD_NOT_FINAL } };
    await db.outboxDelivery.update({ where: { id: plugin.id }, data: held });
    const push = await db.outboxDelivery.create({ data: {
      deliveryKey: `push-fixture:${message.id}`, target: "fixture", topic: "push.notification",
      payload: { channelId: channel.id, messageId: message.id }, ...held,
    } });
    await db.$transaction(tx => markSettlementMessage(tx, message.id));
    const released = await db.outboxDelivery.findMany({ where: { id: { in: [push.id, plugin.id] } } });
    expect(released).toHaveLength(2);
    for (const row of released) expect(row).toMatchObject({ status: "pending", deliveredAt: null, error: null });
  } finally {
    await h.cleanup();
  }
});

test.skipIf(!url)("pausing or removing a subscription waits for concurrent enqueue to commit", async () => {
  const h = await fixture();
  const { db } = h;
  const target = await h.subscribe(["message"]);
  const message = await h.message();
  const nextMessage = await h.message();
  const { promise: enqueued, resolve: signalEnqueued } = Promise.withResolvers<void>();
  const { promise: finish, resolve: signalFinish } = Promise.withResolvers<void>();
  const publisher = db.$transaction(async tx => {
    await publishMessageNotification(tx, message);
    signalEnqueued();
    await finish;
  });
  try {
    await Promise.race([enqueued, publisher]);
    const pause = () => db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
      await tx.pluginNotificationSubscription.update({
        where: { id: target }, data: { pausedByDisconnectAt: new Date() },
      });
      await tx.outboxDelivery.updateMany({
        where: { target, topic: PLUGIN_NOTIFICATION_TOPIC },
        data: { status: "delivered", error: { code: "owner_disconnected" } },
      });
    });
    await expect(pause()).rejects.toThrow(/lock timeout/);
    await expect(db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
      await tx.pluginNotificationSubscription.delete({ where: { id: target } });
    })).rejects.toThrow(/lock timeout/);

    signalFinish();
    await publisher;
    await pause();
    await db.$transaction(tx => publishMessageNotification(tx, nextMessage));
    const rows = await h.deliveries(target);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "delivered", payload: { messageId: message.id }, error: { code: "owner_disconnected" },
    });
  } finally {
    signalFinish();
    await publisher.catch(() => {});
    await h.cleanup();
  }
});
