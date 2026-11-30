import { Prisma, type PrismaClient } from "@outcomego/db";
import {
  HELD_NOT_FINAL,
  PLUGIN_NOTIFICATION_TOPIC,
  notificationMessageIsSettlement,
  pluginNotificationIsDeliverable,
  type PluginNotificationPayload,
} from "@outcomego/messaging";
import type { PluginNotificationDeliveryResult } from "@outcomego/plugin-sdk";
import { definitionFromManifest } from "../plugin/values";
import { renderPluginNotification } from "./render";
import { type NotificationHostCall, sendNotification, temporaryNotificationFailure } from "./send";
import { notificationConnectionIsReady, notificationsOf, subscriptionDeliveryUpdate } from "./subscriptions";

const SCAN_MS = 2_000;
const CLAIM_TIMEOUT_MS = 120_000;
const EXPIRY_MS = 24 * 60 * 60_000;
const CONVERSATION_RECHECK_MS = 5_000;
const READY_TO_CLAIM = ["pending", "failed"] as const;

type Delivery = Prisma.OutboxDeliveryGetPayload<object>;
type Tx = Prisma.TransactionClient;

const expireFailure = {
  status: "failed",
  code: "delivery_expired",
  message: "通知在 24 小时内未能送达，已停止重试。",
  retryable: false,
} as const;

function nextAttempt(delivery: Delivery, result: Extract<PluginNotificationDeliveryResult, { status: "failed" }>, now: Date) {
  const delay = result.retryAfterSeconds === undefined
    ? Math.min(300, 5 * 2 ** Math.max(0, delivery.attempts - 1))
    : result.retryAfterSeconds;
  return new Date(Math.min(now.getTime() + delay * 1000, delivery.createdAt.getTime() + EXPIRY_MS));
}

async function lockSubscription(tx: Tx, target: string) {
  // Enqueue and lifecycle changes use the same lock before writing this subscription's deliveries.
  await tx.$queryRaw`SELECT id FROM "outcomego_plugin_notification_subscription"
    WHERE id::text = ${target} FOR UPDATE`;
}

export class PluginNotificationDispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private scan?: Promise<void>;
  private readonly delivering = new Map<string, Promise<void>>();

  constructor(private readonly prisma: PrismaClient, private readonly callHostTool: NotificationHostCall) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), SCAN_MS);
    this.timer.unref?.();
    this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.scan;
    await Promise.allSettled([...this.delivering.values()]);
  }

  private tick(): void {
    if (this.scan) return;
    this.scan = this.scanDue().catch(() => {
      console.warn("Plugin notification scan failed");
    }).finally(() => { this.scan = undefined; });
  }

  private async scanDue(): Promise<void> {
    const now = new Date();
    await this.prisma.outboxDelivery.updateMany({
      where: {
        topic: PLUGIN_NOTIFICATION_TOPIC,
        status: "delivering",
        updatedAt: { lte: new Date(now.getTime() - CLAIM_TIMEOUT_MS) },
      },
      data: { status: "pending", availableAt: now },
    });
    const targets = await this.prisma.$queryRaw<Array<{ target: string }>>`
      SELECT due.target FROM "outcomego_outbox_delivery" due
      WHERE due.topic = ${PLUGIN_NOTIFICATION_TOPIC}
        AND due.status IN ('pending', 'failed') AND due."availableAt" <= ${now}
        AND NOT EXISTS (
          SELECT 1 FROM "outcomego_outbox_delivery" active
          WHERE active.topic = due.topic AND active.target = due.target AND active.status = 'delivering'
        )
      GROUP BY due.target ORDER BY min(due."availableAt"), due.target
      LIMIT 100
    `;
    for (const { target } of targets) {
      if (this.delivering.has(target)) continue;
      const sending = this.deliverNext(target, now).catch(() => {
        console.warn("Plugin notification dispatch failed", { subscriptionId: target });
      }).finally(() => this.delivering.delete(target));
      this.delivering.set(target, sending);
    }
  }

  private async claim(target: string, now: Date): Promise<Delivery | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockSubscription(tx, target);
      if (await tx.outboxDelivery.findFirst({
        where: { topic: PLUGIN_NOTIFICATION_TOPIC, target, status: "delivering" },
        select: { id: true },
      })) return null;
      const candidate = await tx.outboxDelivery.findFirst({
        where: {
          topic: PLUGIN_NOTIFICATION_TOPIC,
          target,
          status: { in: [...READY_TO_CLAIM] },
          availableAt: { lte: now },
        },
        orderBy: [{ availableAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      if (!candidate) return null;
      const [claimed] = await tx.outboxDelivery.updateManyAndReturn({
        where: { id: candidate.id, status: { in: [...READY_TO_CLAIM] }, availableAt: { lte: now } },
        data: { status: "delivering", attempts: { increment: 1 } },
      });
      return claimed ?? null;
    });
  }

  private async deliverNext(target: string, now: Date): Promise<void> {
    const delivery = await this.claim(target, now);
    if (!delivery) return;
    const payload = delivery.payload as unknown as PluginNotificationPayload;
    try {
      const subscription = await this.prisma.pluginNotificationSubscription.findUnique({
        where: { id: target },
        include: { connection: { include: { installation: true } } },
      });
      if (!subscription) return await this.finish(delivery, { code: "connection_removed" });
      if (!subscription.enabled) return await this.finish(delivery, { code: "subscription_disabled" });
      if (subscription.pausedByDisconnectAt) return await this.finish(delivery, { code: "owner_disconnected" });
      if (!subscription.categories.includes(payload.category) ||
          (payload.kind === "request_backfill" && subscription.categories.includes("message"))) {
        return await this.finish(delivery, { code: "category_disabled" });
      }
      if (now.getTime() - delivery.createdAt.getTime() >= EXPIRY_MS)
        return await this.finish(delivery, { code: expireFailure.code }, expireFailure);

      const { connection } = subscription;
      if (!notificationConnectionIsReady(connection)) {
        const result = temporaryNotificationFailure("connection_not_ready", "通知连接暂未就绪。");
        return await this.finish(delivery, { code: result.code }, result);
      }
      const capability = notificationsOf(connection);
      if (!capability) return await this.finish(delivery, { code: "notifications_unsupported" });
      const prepared = await this.prisma.$transaction(async (tx) => {
        if (!await pluginNotificationIsDeliverable(tx, payload, now)) return { code: "fact_no_longer_current" };
        if (payload.kind === "message" && payload.category === "message") {
          const outgoing = await tx.externalOutboundDelivery.findUnique({
            where: { channelMessageId: payload.messageId },
            select: { status: true, connection: { select: {
              connectorKey: true, installation: { select: { manifest: true } },
            } } },
          });
          const platform = outgoing && definitionFromManifest(outgoing.connection.installation.manifest)?.connections.find(
            (connector) => connector.key === outgoing.connection.connectorKey
          )?.messaging?.platform;
          if (outgoing && platform === capability.platform) {
            if (outgoing.status === "sent" || outgoing.status === "uncertain") return { code: "delivered_by_conversation" };
            if (outgoing.status === "pending" || outgoing.status === "sending") return { waitForConversation: true };
          }
        }
        if (payload.kind === "message" && payload.category === "message" &&
            subscription.botMessageLevel === "final_only" && payload.messageSequence &&
            !await notificationMessageIsSettlement(tx, payload.channelId, payload.messageSequence)) {
          return { code: HELD_NOT_FINAL };
        }
        const notification = await renderPluginNotification(tx, payload, capability.maxTextChars);
        return notification ? { notification } : { code: "fact_no_longer_current" };
      });
      if ("waitForConversation" in prepared && prepared.waitForConversation) {
        await this.prisma.outboxDelivery.updateMany({
          where: { id: delivery.id, attempts: delivery.attempts, status: "delivering" },
          data: {
            status: "pending",
            availableAt: new Date(Math.min(Date.now() + CONVERSATION_RECHECK_MS, delivery.createdAt.getTime() + EXPIRY_MS)),
            error: Prisma.DbNull,
          },
        });
        return;
      }
      if ("code" in prepared && prepared.code) {
        if (prepared.code === HELD_NOT_FINAL) {
          await this.hold(delivery, payload);
          return;
        }
        return await this.finish(delivery, { code: prepared.code });
      }

      if (!prepared.notification) return;

      // A concurrent lifecycle change can finish the claim while the facts are being read.
      const active = await this.prisma.outboxDelivery.findFirst({
        where: { id: delivery.id, attempts: delivery.attempts, status: "delivering" },
        select: { id: true },
      });
      if (!active) return;
      const result = await sendNotification(this.callHostTool, connection, capability, {
        deliveryId: delivery.id,
        notification: prepared.notification,
      });
      await this.finish(delivery, result.status === "failed" ? { code: result.code } : null, result);
    } catch {
      const result = temporaryNotificationFailure("notification_processing_failed", "暂时无法处理这条通知。");
      await this.finish(delivery, { code: result.code }, result);
    }
  }

  private async hold(delivery: Delivery, payload: PluginNotificationPayload): Promise<void> {
    if (payload.kind !== "message" || !payload.messageSequence) return;
    await this.prisma.$transaction(async (tx) => {
      // Match projection lock order: settlement precedes enqueue and locks the message first.
      await tx.$queryRaw`SELECT id FROM "outcomego_channel_message" WHERE id = ${payload.messageId}::uuid FOR UPDATE`;
      await lockSubscription(tx, delivery.target);
      const settled = await notificationMessageIsSettlement(tx, payload.channelId, payload.messageSequence!);
      await tx.outboxDelivery.updateMany({
        where: { id: delivery.id, attempts: delivery.attempts, status: "delivering" },
        data: settled
          ? { status: "pending", availableAt: new Date(), error: Prisma.DbNull }
          : { status: "delivered", deliveredAt: new Date(), error: { held: HELD_NOT_FINAL } },
      });
    });
  }

  private async finish(
    delivery: Delivery,
    error: { code: string } | null,
    result?: PluginNotificationDeliveryResult,
  ): Promise<void> {
    const now = new Date();
    const retry = result?.status === "failed" && result.retryable;
    const count = await this.prisma.$transaction(async (tx) => {
      if (result) await lockSubscription(tx, delivery.target);
      const updated = await tx.outboxDelivery.updateMany({
        where: { id: delivery.id, attempts: delivery.attempts, status: "delivering" },
        data: {
          status: retry ? "failed" : "delivered",
          deliveredAt: retry ? null : now,
          ...(retry ? { availableAt: nextAttempt(delivery, result, now) } : {}),
          error: error ?? Prisma.DbNull,
        },
      });
      if (updated.count && result) await tx.pluginNotificationSubscription.updateMany({
        where: { id: delivery.target },
        data: subscriptionDeliveryUpdate(result, now),
      });
      return updated.count;
    });
    if (count && result?.status === "failed") {
      const payload = delivery.payload as { factKey?: string };
      console.warn("Plugin notification delivery failed", {
        subscriptionId: delivery.target,
        factKey: payload.factKey,
        code: result.code,
      });
    }
  }
}
