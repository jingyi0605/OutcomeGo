import { expect, test } from "bun:test";
import { Effect } from "effect";
import type { Prisma } from "@outcomego/db";
import type { PluginNotificationSubscriptionUpdate } from "@outcomego/contracts";
import { pluginWorkNotificationPayload } from "@outcomego/contracts/notification-content";
import type { AppService } from "../src/app-service";
import { pluginMutationRoutes } from "../src/routes/plugin-mutation";
import { pluginQueryRoutes } from "../src/routes/plugin-query";
import { HELD_NOT_FINAL, markSettlementMessage, PLUGIN_NOTIFICATION_TOPIC, publishMessageNotification, publishPluginWorkNotification } from "@outcomego/messaging";
import { PluginNotificationDispatcher } from "../src/services/plugin-notifications/dispatcher";
import type { NotificationHostCall } from "../src/services/plugin-notifications/send";
import { PluginNotificationSubscriptionService } from "../src/services/plugin-notifications/subscriptions";
import { PluginService } from "../src/services/plugin-service";
import { createHarness, databaseUrl, manifestFor, structured } from "./external-messaging/fixtures";

async function fixture(call: NotificationHostCall) {
  const h = await createHarness();
  const subscriptions = new PluginNotificationSubscriptionService(h.prisma, call);
  const dispatcher = new PluginNotificationDispatcher(h.prisma, call);
  const plugins = new PluginService(h.prisma, async () => Response.json({ state: "ready", tools: [] }));
  plugins.onConnectionDisconnected = (tx, id) => subscriptions.disconnected(tx, id);
  plugins.onConnectionReady = (tx, id) => subscriptions.ready(tx, id);
  plugins.beforeConnectionsRemoved = (tx, ids) => subscriptions.remove(tx, ids);
  const targets: string[] = [];
  const bot = await h.bot();
  const channelId = await h.home(bot.id);
  const connections = new Map<string, string>();

  async function connection(installId?: string, supported = true, platform = "chat") {
    if (!installId) {
      const created = await h.connection({ messaging: false });
      installId = created.installId;
      const manifest = manifestFor();
      const definition = { ...manifest.connections[0], persistentState: false, messaging: undefined };
      await h.prisma.pluginInstallation.update({
        where: { id: installId },
        data: { manifest: { ...manifest, connections: [{
          ...definition,
          ...(supported ? { notifications: { platform, deliverTool: "host_deliver", maxTextChars: 500 } } : {}),
        }] } },
      });
      connections.set(created.id, installId);
      return created.id;
    }
    const added = await h.prisma.pluginConnection.create({
      data: { installationId: installId, connectorKey: "chat", name: "Other", alias: "second",
        status: "ready", transport: "stdio", authType: "none" },
    });
    connections.set(added.id, installId);
    return added.id;
  }

  async function subscribe(id: string, level: "final_only" | "every_message" = "every_message") {
    const { subscription } = await subscriptions.put(id, { enabled: true, botMessageLevel: level });
    targets.push(subscription!.id);
    return subscription!.id;
  }

  async function queue(target: string, data: {
    status?: Prisma.OutboxDeliveryCreateInput["status"]; attempts?: number; createdAt?: Date; updatedAt?: Date;
  } = {}) {
    const message = await h.prisma.channelMessage.create({
      data: { channelId, sender: "agent", senderBotId: bot.id, content: "Notification fixture body" },
    });
    const now = new Date();
    const factKey = `message:${message.id}`;
    const activity = await h.prisma.channelNotification.create({
      data: { key: factKey, channelId, botId: bot.id, kind: "message", messageSequence: message.sequence, payload: {} },
    });
    const payload: Prisma.InputJsonObject = {
      notificationSequence: activity.sequence.toString(),
      schemaVersion: 1, category: "message", kind: "message", factKey, channelId,
      messageSequence: message.sequence.toString(), messageId: message.id, botId: bot.id, occurredAt: now.toISOString(),
    };
    return h.prisma.outboxDelivery.create({
      data: { target, topic: PLUGIN_NOTIFICATION_TOPIC, deliveryKey: `plugin:${factKey}:${target}`, payload, availableAt: now, ...data },
    });
  }

  const delivery = (id: string) => h.prisma.outboxDelivery.findUniqueOrThrow({ where: { id } });
  async function cleanup() {
    await dispatcher.stop();
    await plugins.close();
    await h.prisma.outboxDelivery.deleteMany({ where: { target: { in: targets } } });
    await h.cleanup();
  }
  return { ...h, homeBot: bot, channelId, subscriptions, dispatcher, plugins, connection, connections, subscribe, queue, delivery, cleanup };
}

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, maxMs = 5_000): Promise<T> {
  const deadline = performance.now() + maxMs;
  do {
    const value = await read();
    if (ready(value)) return value;
    await Bun.sleep(25);
  } while (performance.now() < deadline);
  throw new Error("Expected notification state did not arrive in time");
}

test.skipIf(!databaseUrl)("dispatches the same plain-text plugin work alert to DingTalk and Feishu and drops read facts", async () => {
  const calls: Array<{ connection: string; notification: unknown }> = [];
  const h = await fixture(async (connection, tool, args) => {
    expect(tool).toBe("host_deliver");
    calls.push({ connection: connection.id, notification: args.notification });
    return structured({ status: "sent" });
  });
  try {
    const connections = [await h.connection(undefined, true, "dingtalk"), await h.connection(undefined, true, "feishu")];
    const targets = await Promise.all(connections.map(connection => h.subscribe(connection)));
    const input = pluginWorkNotificationPayload({
      factKey: `plugin_work:${h.channelId}:unread`, botId: h.homeBot.id, channelId: h.channelId, plugin: "Example Work",
      items: [{ id: "session", state: "waiting_owner", attention: "question", title: "Review <draft>" }],
    });
    const earlier = { ...input, factKey: `plugin_work:${h.channelId}:read` };
    await h.prisma.$transaction(async (tx) => {
      await publishPluginWorkNotification(tx, earlier);
      await publishPluginWorkNotification(tx, input);
      const read = await tx.channelNotification.findUniqueOrThrow({ where: { key: earlier.factKey } });
      await tx.channelReadState.create({ data: { channelId: h.channelId, lastReadNotificationSequence: read.sequence } });
      await tx.outboxDelivery.updateMany({ where: { target: { in: targets } }, data: { availableAt: new Date() } });
    });

    h.dispatcher.start();
    const rows = await until(() => h.prisma.outboxDelivery.findMany({ where: { target: { in: targets } } }),
      deliveries => deliveries.length === 4 && deliveries.every(row => row.status === "delivered"), 8_000);
    expect(rows.filter(row => row.error !== null).map(row => row.error)).toEqual([
      { code: "fact_no_longer_current" }, { code: "fact_no_longer_current" },
    ]);
    expect(calls.map(call => call.connection).sort()).toEqual(connections.sort());
    for (const call of calls) expect(call.notification).toMatchObject({
      category: "action", title: "Example Work has 1 session that needs your attention", body: "Review <draft>\n请打开 OutcomeGo 处理",
    });
  } finally {
    await h.cleanup();
  }
}, 12_000);

test.skipIf(!databaseUrl)("notification dispatch recovers claims, applies retries, expires old rows and skips unready connections", async () => {
  let calls = 0;
  const h = await fixture(async (_, tool) => {
    expect(tool).toBe("host_deliver");
    calls++;
    if (calls === 1) return structured({ status: "failed", code: "limited", message: "稍后再试。", retryable: true, retryAfterSeconds: 20 });
    if (calls === 3) return structured({ status: "failed", code: "configuration", message: "请检查配置。", retryable: false });
    if (calls === 4) return structured({ unexpected: true });
    return structured({ status: "sent" });
  });
  try {
    const connection = await h.connection();
    const target = await h.subscribe(connection);
    const now = new Date();
    const row = await h.queue(target, { status: "delivering", attempts: 6, updatedAt: new Date(now.getTime() - 121_000) });
    h.dispatcher.start();
    const failed = await until(() => h.delivery(row.id), (value) => value.status === "failed");
    expect(calls).toBe(1);
    expect(failed.attempts).toBe(7);
    expect(failed.availableAt.getTime() - Date.now()).toBeGreaterThan(18_000);
    await h.prisma.outboxDelivery.update({ where: { id: row.id }, data: { availableAt: new Date() } });
    await until(() => h.delivery(row.id), (value) => value.status === "delivered");
    expect((await h.subscriptions.get(connection)).subscription).toMatchObject({ lastSucceededAt: expect.any(String), lastErrorCode: null });

    const permanent = await h.queue(target);
    await until(() => h.delivery(permanent.id), (value) => value.status === "delivered");
    expect((await h.delivery(permanent.id)).error).toEqual({ code: "configuration" });
    const unclear = await h.queue(target);
    expect((await until(() => h.delivery(unclear.id), (value) => value.status === "failed")).error).toEqual({ code: "invalid_connector_result" });

    await h.prisma.pluginConnection.update({ where: { id: connection }, data: { status: "error" } });
    const unready = await h.queue(target);
    expect((await until(() => h.delivery(unready.id), (value) => value.status === "failed")).error).toEqual({ code: "connection_not_ready" });
    const expired = await h.queue(target, { createdAt: new Date(now.getTime() - 25 * 60 * 60_000) });
    expect((await until(() => h.delivery(expired.id), (value) => value.status === "delivered")).error).toEqual({ code: "delivery_expired" });
    expect(calls).toBe(4);
  } finally {
    await h.cleanup();
  }
}, 25_000);

test.skipIf(!databaseUrl)("initial dispatch is timely and separate connections progress independently", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  let first = "";
  const h = await fixture(async (connection) => {
    calls.push(connection.id);
    if (connection.id === first && calls.filter((id) => id === first).length === 1) await blocked;
    return structured({ status: "sent" });
  });
  try {
    first = await h.connection();
    const second = await h.connection(h.connections.get(first)!);
    const firstTarget = await h.subscribe(first);
    const secondTarget = await h.subscribe(second);
    h.dispatcher.start();
    const due = performance.now();
    await h.queue(firstTarget);
    const next = await h.queue(firstTarget);
    const independent = await h.queue(secondTarget);
    await until(async () => calls.length, (count) => count === 2);
    expect(performance.now() - due).toBeLessThan(5_000);
    expect(calls.filter((id) => id === first)).toHaveLength(1);
    await until(() => h.delivery(independent.id), (value) => value.status === "delivered");
    expect((await h.delivery(next.id)).status).toBe("pending");
    release();
    await until(() => h.delivery(next.id), (value) => value.status === "delivered");
  } finally {
    release();
    await h.cleanup();
  }
}, 12_000);

test.skipIf(!databaseUrl)("final-only dispatch holds progress until settlement releases it", async () => {
  let calls = 0;
  const h = await fixture(async () => { calls++; return structured({ status: "sent" }); });
  try {
    const target = await h.subscribe(await h.connection(), "final_only");
    const row = await h.queue(target);
    h.dispatcher.start();
    const held = await until(() => h.delivery(row.id), (value) => value.status === "delivered");
    expect(held.error).toEqual({ held: HELD_NOT_FINAL });
    expect(calls).toBe(0);
    await h.prisma.$transaction((tx) => markSettlementMessage(tx, (row.payload as { messageId: string }).messageId));
    await until(() => h.delivery(row.id), (value) => value.status === "delivered" && value.error === null);
    expect(calls).toBe(1);
  } finally {
    await h.cleanup();
  }
}, 12_000);

test.skipIf(!databaseUrl)("test-send, disconnect, reconnect, account removal and uninstall keep subscription state consistent", async () => {
  const h = await fixture(async () => structured({ status: "sent" }));
  try {
    const first = await h.connection();
    const installId = h.connections.get(first)!;
    const second = await h.connection(installId);
    expect(await h.subscriptions.get(first)).toEqual({ supported: true, subscription: null });
    expect(await h.subscriptions.test(first)).toEqual({ status: "sent" });
    const unsupported = await h.connection(undefined, false);
    expect(await h.subscriptions.get(unsupported)).toEqual({ supported: false, subscription: null });

    const target = await h.subscribe(first);
    const secondTarget = await h.subscribe(second);
    const queued = await h.queue(target);
    await Effect.runPromise(h.plugins.disconnect(first));
    expect((await h.delivery(queued.id)).error).toEqual({ code: "owner_disconnected" });
    expect((await h.subscriptions.get(first)).subscription?.pausedByDisconnectAt).toEqual(expect.any(String));
    await expect(h.subscriptions.test(first)).rejects.toMatchObject({ code: "plugin_connection_not_ready" });

    const current = await h.prisma.pluginConnection.findUniqueOrThrow({ where: { id: first }, include: { installation: true } });
    const reconnect = h.plugins as unknown as { markReady(connection: typeof current, tools: []): Promise<unknown> };
    await reconnect.markReady(current, []);
    expect((await h.subscriptions.get(first)).subscription?.pausedByDisconnectAt).toBeNull();

    const secondQueued = await h.queue(secondTarget);
    expect(await Effect.runPromise(h.plugins.removeAccount(second))).toMatchObject({ removed: true });
    expect(await h.prisma.pluginConnection.findUnique({ where: { id: second } })).toBeNull();
    expect((await h.delivery(secondQueued.id)).error).toEqual({ code: "connection_removed" });
    const firstQueued = await h.queue(target);
    expect(await Effect.runPromise(h.plugins.removeAccount(first))).toMatchObject({ removed: true, reset: true });
    expect(await h.subscriptions.get(first)).toEqual({ supported: true, subscription: null });
    expect((await h.delivery(firstQueued.id)).error).toEqual({ code: "connection_removed" });

    const newTarget = await h.subscribe(first);
    const disabled = await h.queue(newTarget);
    await h.subscriptions.put(first, { enabled: false });
    expect((await h.delivery(disabled.id)).error).toEqual({ code: "subscription_disabled" });
    await h.subscriptions.put(first, { enabled: true });
    const uninstalled = await h.queue(newTarget);
    const { pluginKey } = await h.prisma.pluginInstallation.findUniqueOrThrow({ where: { id: installId } });
    await Effect.runPromise(h.plugins.uninstall(pluginKey));
    expect((await h.delivery(uninstalled.id)).error).toEqual({ code: "connection_removed" });
    expect(await h.prisma.pluginNotificationSubscription.findUnique({ where: { id: newTarget } })).toBeNull();
  } finally {
    await h.cleanup();
  }
}, 15_000);

test.skipIf(!databaseUrl)("notification routes validate subscriptions and keep connector text out of responses", async () => {
  let callCount = 0;
  const h = await fixture(async (_, _tool, args) => {
    callCount++;
    if (callCount > 1) return structured({ status: "sent" });
    const notification = args.notification as { body: string };
    return structured({ status: "failed", code: "provider_failure", message: notification.body, retryable: false });
  });
  try {
    const id = await h.connection();
    const app = {
      pluginNotifications: (id: string) => Effect.tryPromise(() => h.subscriptions.get(id)),
      putPluginNotifications: (id: string, input: PluginNotificationSubscriptionUpdate) => Effect.tryPromise(() => h.subscriptions.put(id, input)),
      testPluginNotification: (id: string) => Effect.tryPromise(() => h.subscriptions.test(id)),
    } as unknown as AppService;
    async function route(method: string, suffix = "", body?: unknown) {
      const path = `/api/plugin-connections/${id}/notifications${suffix}`;
      const url = new URL(path, "http://local.test");
      const request = new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      const context = { app, request, path, url, authMode: "disabled" as const, authenticatedSessionId: null };
      const response = await pluginMutationRoutes(context) ?? await pluginQueryRoutes(context);
      expect(response?.status).toBe(200);
      return response!.json();
    }
    expect(await route("GET")).toEqual({ supported: true, subscription: null });
    await expect(route("PUT", "", { enabled: true, categories: [] })).rejects.toMatchObject({ status: 400 });
    await h.subscribe(id);
    expect(await route("PUT", "", { enabled: false })).toMatchObject({ subscription: { enabled: false } });
    expect(await route("POST", "/test")).toMatchObject({
      status: "failed", retryable: true, code: "invalid_connector_result",
    });
    expect(await route("GET")).toMatchObject({ subscription: { lastErrorCode: "invalid_connector_result" } });
    expect(await route("POST", "/test")).toEqual({ status: "sent" });
    expect(await route("GET")).toMatchObject({
      subscription: { lastErrorCode: null, lastErrorMessage: null, lastSucceededAt: expect.any(String) },
    });
  } finally {
    await h.cleanup();
  }
});


test.skipIf(!databaseUrl)("external replies only fan out to eligible plugin platforms", async () => {
  const calls: string[] = [];
  const h = await fixture(async (connection) => {
    calls.push(connection.id);
    return structured({ status: "sent" });
  });
  try {
    const original = await h.connection();
    const originalInstall = h.connections.get(original)!;
    const manifest = manifestFor();
    const definition = manifest.connections[0]!;
    await h.prisma.pluginInstallation.update({
      where: { id: originalInstall },
      data: { manifest: { ...manifest, connections: [{
        ...definition, notifications: { platform: "chat", deliverTool: "host_deliver", maxTextChars: 500 },
      }] } },
    });
    const sameGroup = await h.connection();
    const other = await h.connection(undefined, true, "another");
    const targets = await Promise.all([original, sameGroup, other].map((id) => h.subscribe(id, "final_only")));
    h.dispatcher.start();
    for (const status of ["sent", "uncertain", "pending", "sending", "failed"] as const) {
      const deferred = status === "pending" || status === "sending";
      // Unfinished outbound deliveries must hold a lease.
      const lease = deferred
        ? { deliveryLeaseOwner: "fixture", deliveryLeaseExpiresAt: new Date(Date.now() + 60_000) }
        : {};
      const message = await h.prisma.$transaction(async (tx) => {
        const reply = await tx.channelMessage.create({
          data: { channelId: h.channelId, sender: "agent", senderBotId: h.homeBot.id, content: status },
        });
        const outbound = await tx.externalOutboundDelivery.create({
          data: { callId: reply.id, connectionId: original, botId: h.homeBot.id, channelMessageId: reply.id, status, ...lease },
        });
        const projected = await tx.channelMessage.update({
          where: { id: reply.id }, data: { metadata: { externalDelivery: { id: outbound.id, status }, settled: true } },
        });
        await publishMessageNotification(tx, projected);
        return projected;
      });
      const factKey = `message:${message.id}`;
      expect(await h.prisma.channelNotification.count({ where: { key: factKey } })).toBe(0);
      const records = await h.prisma.outboxDelivery.findMany({
        where: { topic: PLUGIN_NOTIFICATION_TOPIC, target: { in: targets }, payload: { path: ["factKey"], equals: factKey } },
      });
      expect(records).toHaveLength(3);
      const ids = records.map(({ id }) => id);
      const read = () => h.prisma.outboxDelivery.findMany({ where: { id: { in: ids } } });
      const previousCalls = calls.length;
      const result = await until(read, (rows) => rows.every((row) =>
        row.target === targets[2] || !deferred
          ? row.status === "delivered"
          : row.status === "pending" && row.attempts > 0 && row.availableAt.getTime() > row.createdAt.getTime(),
      ));
      for (const row of result.filter((row) => row.target !== targets[2])) {
        if (status === "sent" || status === "uncertain") expect(row.error).toEqual({ code: "delivered_by_conversation" });
      }
      const sent = calls.slice(previousCalls).sort();
      expect(sent).toEqual((status === "failed" ? [original, sameGroup, other] : [other]).sort());
    }
  } finally {
    await h.cleanup();
  }
}, 30_000);
