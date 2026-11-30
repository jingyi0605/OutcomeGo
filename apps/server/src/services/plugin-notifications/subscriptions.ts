import {
  ApiError,
  DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION,
  type PluginNotificationSubscriptionResponse,
  type PluginNotificationSubscriptionUpdate,
  type PluginNotificationSubscriptionView,
} from "@outcomego/contracts";
import { Prisma, type PrismaClient } from "@outcomego/db";
import { HELD_NOT_FINAL, PLUGIN_NOTIFICATION_TOPIC } from "@outcomego/messaging";
import type { PluginNotificationDeliveryResult } from "@outcomego/plugin-sdk";
import { definitionFromManifest, jsonObject } from "../plugin/values";
import { type NotificationHostCall, sendNotification } from "./send";
import { renderPluginNotificationTest } from "./render";

export const notificationsOf = (connection: { connectorKey: string; installation: { manifest: unknown } }) =>
  definitionFromManifest(connection.installation.manifest)?.connections.find(
    (connector) => connector.key === connection.connectorKey
  )?.notifications;

export const notificationConnectionIsReady = (connection: { status: string; installation: { status: string } }) =>
  connection.status === "ready" && connection.installation.status === "installed";

type Subscription = Prisma.PluginNotificationSubscriptionGetPayload<object>;
type Tx = Prisma.TransactionClient;

function subscriptionView(row: Subscription): PluginNotificationSubscriptionView {
  return {
    id: row.id,
    connectionId: row.connectionId,
    enabled: row.enabled,
    categories: row.categories as PluginNotificationSubscriptionView["categories"],
    botMessageLevel: row.botMessageLevel as PluginNotificationSubscriptionView["botMessageLevel"],
    pausedByDisconnectAt: row.pausedByDisconnectAt?.toISOString() ?? null,
    lastSucceededAt: row.lastSucceededAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function subscriptionDeliveryUpdate(result: PluginNotificationDeliveryResult, now: Date) {
  return result.status === "sent"
    ? { lastSucceededAt: now, lastErrorAt: null, lastErrorCode: null, lastErrorMessage: null }
    : { lastErrorAt: now, lastErrorCode: result.code, lastErrorMessage: result.message };
}

async function connectionOrThrow(db: Tx, id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw new ApiError(404, "connection_not_found", "Connection not found");
  const connection = await db.pluginConnection.findUnique({
    where: { id },
    include: { installation: true, notificationSubscription: true },
  });
  if (!connection) throw new ApiError(404, "connection_not_found", "Connection not found");
  return connection;
}

async function finishUnsent(tx: Tx, subscriptionIds: string[], code: string, now: Date) {
  if (!subscriptionIds.length) return;
  await tx.outboxDelivery.updateMany({
    where: {
      topic: PLUGIN_NOTIFICATION_TOPIC,
      target: { in: subscriptionIds },
      OR: [
        { status: { in: ["pending", "failed", "delivering"] } },
        { status: "delivered", error: { path: ["held"], equals: HELD_NOT_FINAL } },
      ],
    },
    data: { status: "delivered", deliveredAt: now, error: { code } },
  });
}

export class PluginNotificationSubscriptionService {
  constructor(private readonly prisma: PrismaClient, private readonly callHostTool: NotificationHostCall) {}

  async get(id: string): Promise<PluginNotificationSubscriptionResponse> {
    const connection = await connectionOrThrow(this.prisma, id);
    const subscription = connection.notificationSubscription;
    return { supported: !!notificationsOf(connection), subscription: subscription ? subscriptionView(subscription) : null };
  }

  async put(id: string, input: PluginNotificationSubscriptionUpdate): Promise<PluginNotificationSubscriptionResponse> {
    return this.prisma.$transaction(async (tx) => {
      await connectionOrThrow(tx, id);
      await tx.$queryRaw`SELECT id FROM "outcomego_plugin_connection" WHERE id = ${id}::uuid FOR UPDATE`;
      const connection = await connectionOrThrow(tx, id);
      if (!notificationsOf(connection))
        throw new ApiError(409, "plugin_notifications_unsupported", "This connection does not support notifications");
      if (jsonObject(connection.credentials).stateRemovalPending === true)
        throw new ApiError(409, "plugin_account_removal_pending", "Account removal is still pending");
      const now = new Date();
      const update = {
        enabled: input.enabled,
        ...(input.categories === undefined ? {} : { categories: [...input.categories] }),
        ...(input.botMessageLevel === undefined ? {} : { botMessageLevel: input.botMessageLevel }),
      };
      const subscription = await tx.pluginNotificationSubscription.upsert({
        where: { connectionId: id },
        create: {
          ...DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION,
          categories: [...DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION.categories],
          ...update,
          connectionId: id,
          pausedByDisconnectAt: connection.status === "disconnected" ? now : null,
        },
        update,
      });
      if (!input.enabled) await finishUnsent(tx, [subscription.id], "subscription_disabled", now);
      return { supported: true, subscription: subscriptionView(subscription) };
    });
  }

  async test(id: string): Promise<PluginNotificationDeliveryResult> {
    const connection = await connectionOrThrow(this.prisma, id);
    const capability = notificationsOf(connection);
    if (!capability)
      throw new ApiError(409, "plugin_notifications_unsupported", "This connection does not support notifications");
    if (!notificationConnectionIsReady(connection))
      throw new ApiError(409, "plugin_connection_not_ready", "Connect the account before sending a test notification");
    const result = await sendNotification(this.callHostTool, connection, capability, {
      deliveryId: crypto.randomUUID(),
      notification: renderPluginNotificationTest(new Date(), capability.maxTextChars),
    });
    const subscription = connection.notificationSubscription;
    if (subscription) {
      await this.prisma.pluginNotificationSubscription.updateMany({
        where: {
          id: subscription.id,
          pausedByDisconnectAt: null,
          connection: { runtimeGeneration: connection.runtimeGeneration },
        },
        data: subscriptionDeliveryUpdate(result, new Date()),
      });
    }
    return result;
  }

  async disconnected(tx: Tx, connectionId: string): Promise<void> {
    const now = new Date();
    const subscriptions = await tx.pluginNotificationSubscription.updateManyAndReturn({
      where: { connectionId },
      data: { pausedByDisconnectAt: now },
      select: { id: true },
    });
    await finishUnsent(tx, subscriptions.map(({ id }) => id), "owner_disconnected", now);
  }

  async ready(tx: Tx, connectionId: string): Promise<void> {
    await tx.pluginNotificationSubscription.updateMany({
      where: { connectionId, pausedByDisconnectAt: { not: null } },
      data: { pausedByDisconnectAt: null },
    });
  }

  async remove(tx: Tx, connectionIds: string[]): Promise<void> {
    if (!connectionIds.length) return;
    // Delete first to serialize with enqueue's shared lock before draining the outbox.
    const subscriptions = await tx.$queryRaw<Array<{ id: string }>>`
      DELETE FROM "outcomego_plugin_notification_subscription"
      WHERE "connectionId" IN (${Prisma.join(connectionIds.map((id) => Prisma.sql`${id}::uuid`))})
      RETURNING id
    `;
    await finishUnsent(tx, subscriptions.map(({ id }) => id), "connection_removed", new Date());
  }
}
