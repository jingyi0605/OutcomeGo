import { requestNotificationPayload, type RequestNotificationPayload } from "@outcomego/contracts/notification-content";
import { deriveRequestDisplayState, needsMeZone, type RequestProgressState, type RequestBlockSource } from "@outcomego/contracts/task-overview";
import { resolveTaskPolicy } from "@outcomego/contracts/task-policy";
import { Prisma, type PrismaClient } from "@outcomego/db";
import { readFeatureSettings } from "./feature-settings";
import { notificationChannelAllows } from "./notification-delivery";
import { actionNotificationCardSql } from "./notifications";
import { enqueuePluginNotification, NOTIFICATION_DELAY_MS } from "./plugin-notifications";
import { INDEPENDENT_RUN_ORIGINS } from "./request-progress";

/** Upper bound on requests looked at in one pass; the rest are picked up by the next pass. */
const SCAN_LIMIT = 200;

/**
 * Announces a request that waits on the owner: once per request, revision and state (design 3.4). Only these
 * interrupt; progress, waiting and completion stay silent. Every field comes from the stored request progress;
 * nothing the bot wrote reaches the alert text.
 */
export async function publishRequestNotification(tx: Prisma.TransactionClient, input: RequestNotificationPayload): Promise<boolean> {
  // Same channel lock as read markers and outcome notifications.
  await tx.$executeRaw`SELECT 1 FROM "outcomego_channel" WHERE id = ${input.channelId}::uuid FOR NO KEY UPDATE`;
  const created = await tx.channelNotification.createMany({
    data: { key: input.factKey, channelId: input.channelId, botId: input.botId, kind: "request", payload: input as unknown as Prisma.InputJsonValue },
    skipDuplicates: true,
  });
  if (!created.count) return false;
  const activity = await tx.channelNotification.findUniqueOrThrow({ where: { key: input.factKey } });
  const payload = { ...input, notificationSequence: activity.sequence.toString() };
  await tx.event.create({ data: { topic: "notification.created", entityId: input.channelId, payload: payload as unknown as Prisma.InputJsonValue } });
  const disabledAuth = process.env.OUTCOMEGO_AUTH_MODE?.trim().toLowerCase() === "disabled";
  const { notificationRouting } = await import("./notification-presence");
  const bot = await tx.bot.findUnique({ where: { id: input.botId } });
  // The durable fact stays even when the owner's preferences suppress alerts.
  if (!bot?.notificationsEnabled) return true;
  const channel = await tx.channel.findUnique({ where: { id: input.channelId } });
  if (notificationChannelAllows(bot, channel)) {
    await enqueuePluginNotification(tx, { ...payload, category: "action" }, activity.createdAt);
  }
  if (!(await notificationRouting(tx, disabledAuth ? "disabled" : "required")).smartEnabled) return true;
  const devices = await tx.pushDevice.findMany({
    where: disabledAuth ? { enabled: true, authRequired: false } : { enabled: true, authRequired: true, authSession: { is: { expiresAt: { gt: new Date() } } } },
    select: { id: true },
  });
  if (devices.length)
    await tx.outboxDelivery.createMany({
      data: devices.map((device) => ({
        deliveryKey: `notification:request:${activity.sequence}:${device.id}`, topic: "push.notification", target: device.id,
        payload: payload as unknown as Prisma.InputJsonValue, availableAt: new Date(Date.now() + NOTIFICATION_DELAY_MS),
      })),
      skipDuplicates: true,
    });
  return true;
}

const backfillScope = "plugin-request-needs-owner";

async function backfillRequestNotification(
  tx: Prisma.TransactionClient, payload: RequestNotificationPayload, requestStartedAt: Date, now: Date,
): Promise<boolean> {
  if (!(await tx.pluginNotificationSubscription.findFirst({ where: { enabled: true }, select: { id: true } }))) return false;

  // Use the same lock as publication and read markers so every revision is evaluated once.
  await tx.$executeRaw`SELECT 1 FROM "outcomego_channel" WHERE id = ${payload.channelId}::uuid FOR NO KEY UPDATE`;
  const key = `${payload.requestId}:${payload.revision}`;
  const receipt = await tx.idempotencyRecord.createMany({
    data: {
      scope: backfillScope, key, requestHash: key, status: "completed",
      // Request revisions are never reused.
      expiresAt: new Date("9999-12-31T00:00:00Z"),
    },
    skipDuplicates: true,
  });
  if (!receipt.count) return false;

  const [bot, channel, activity] = await Promise.all([
    tx.bot.findUnique({ where: { id: payload.botId } }),
    tx.channel.findUnique({ where: { id: payload.channelId }, include: { readState: true } }),
    tx.channelNotification.findUnique({ where: { key: payload.factKey }, select: { key: true } }),
  ]);
  if (!channel || !notificationChannelAllows(bot, channel) || activity) return false;

  const [message, cards] = await Promise.all([
    tx.channelMessage.findFirst({
      where: { channelId: channel.id, senderBotId: payload.botId, createdAt: { gte: requestStartedAt } },
      orderBy: { sequence: "desc" },
      select: { id: true, sequence: true },
    }),
    tx.$queryRaw<Array<{ found: boolean }>>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1 FROM "outcomego_channel_message" m
        WHERE m."channelId" = ${channel.id}::uuid AND m."senderBotId" = ${payload.botId}::uuid
          AND m."createdAt" >= ${requestStartedAt} AND ${actionNotificationCardSql}
      ) AS found
    `),
  ]);
  if (!message || cards[0]?.found || message.sequence <= (channel.readState?.lastReadSequence ?? 0n)) return false;

  const { requestId, revision, factKey, botId, channelId, title, body } = payload;
  return (await enqueuePluginNotification(tx, {
    schemaVersion: 1, kind: "request_backfill", category: "action", state: "needs_owner",
    requestId, revision, factKey, botId, channelId, title, body,
    messageId: message.id, messageSequence: message.sequence.toString(),
  }, now)) > 0;
}

interface StoredProgress { state: RequestProgressState; blockSource?: RequestBlockSource }

/** Scans tracked requests and announces those that newly wait on the owner. Returns how many were announced. */
export async function notifyRequestsNeedingOwner(prisma: PrismaClient, now = new Date()): Promise<number> {
  const policy = resolveTaskPolicy((await readFeatureSettings(prisma)).taskPolicy);
  const checkOverdueMinutes = policy["activity.checkOverdueMinutes"] as number;
  const rows = await prisma.run.findMany({
    where: {
      requestProgress: { not: Prisma.DbNull }, requestStoppedAt: null, channelId: { not: null },
      origin: { notIn: [...INDEPENDENT_RUN_ORIGINS] }, bot: { status: "active" },
      OR: [{ requestProgress: { path: ["state"], equals: "blocked" } }, { requestProgress: { path: ["state"], equals: "waiting" } }],
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: SCAN_LIMIT,
    select: { id: true, botId: true, channelId: true, createdAt: true, requestProgress: true, requestRevision: true, requestReconciliations: true, requestNextCheckAt: true },
  });
  let announced = 0;
  for (const row of rows) {
    const progress = row.requestProgress as unknown as StoredProgress;
    const state = deriveRequestDisplayState(
      { state: progress.state, blockSource: progress.blockSource, reconciliations: row.requestReconciliations, nextCheckAt: row.requestNextCheckAt },
      now, { checkOverdueMinutes }
    );
    if (!needsMeZone(state) || !row.channelId) continue;
    const kind = state as RequestNotificationPayload["state"];
    const payload = requestNotificationPayload({ requestId: row.id, state: kind, revision: row.requestRevision, botId: row.botId, channelId: row.channelId });
    // A bot message already covered the owner prompt for mobile and message subscribers.
    const hasBotMessage = kind === "needs_owner" && !!(await prisma.channelMessage.findFirst({
      where: { channelId: row.channelId, senderBotId: row.botId, createdAt: { gte: row.createdAt } },
      select: { id: true },
    }));
    const done = await prisma.$transaction((tx) => hasBotMessage
      ? backfillRequestNotification(tx, payload, row.createdAt, now)
      : publishRequestNotification(tx, payload));
    if (done) announced += 1;
  }
  return announced;
}
