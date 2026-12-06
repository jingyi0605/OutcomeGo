import { notificationIsRead, type PushNotificationPayload } from "@outcomego/contracts";
import { deriveRequestDisplayState, type RequestBlockSource, type RequestProgressState } from "@outcomego/contracts/task-overview";
import { resolveTaskPolicy } from "@outcomego/contracts/task-policy";
import type { Prisma } from "@outcomego/db";
import { readFeatureSettings } from "./feature-settings";
import { outcomeNotificationIsCurrent } from "./outcome-inbox-notifications";
import type { PluginNotificationPayload } from "./plugin-notifications";

type NotificationBot = { notificationsEnabled: boolean; hiddenFromSidebar: boolean };
type NotificationChannel = { archivedAt: Date | null; hiddenFromSidebar: boolean; notificationsMuted: boolean };

export const notificationChannelAllows = (bot: NotificationBot | null, channel: NotificationChannel | null) =>
  !!bot?.notificationsEnabled && !bot.hiddenFromSidebar && !!channel &&
  !channel.archivedAt && !channel.hiddenFromSidebar && !channel.notificationsMuted;

export async function pushNotificationFactIsCurrent(tx: Prisma.TransactionClient, payload: PushNotificationPayload): Promise<boolean> {
  if (payload.kind === "badge-sync") return true;
  return notificationFactIsCurrent(tx, payload);
}

export function pluginNotificationIsDeliverable(tx: Prisma.TransactionClient, payload: PluginNotificationPayload, now = new Date()): Promise<boolean> {
  return notificationFactIsCurrent(tx, payload, now);
}

async function notificationFactIsCurrent(
  tx: Prisma.TransactionClient,
  payload: Exclude<PushNotificationPayload, { kind: "badge-sync" }> | PluginNotificationPayload,
  pluginNow?: Date,
): Promise<boolean> {
  if (payload.kind === "todo") {
    const settings = await readFeatureSettings(tx);
    const policy = resolveTaskPolicy(settings.taskPolicy);
    return settings.outcomesEnabled && Boolean(policy[payload.type === "urgent" ? "todo.highUrgencyNotify" : "todo.digest.enabled"]);
  }
  const [bot, state] = await Promise.all([
    tx.bot.findUnique({ where: { id: payload.botId } }),
    tx.channelReadState.findUnique({ where: { channelId: payload.channelId } }),
  ]);
  if (!bot?.notificationsEnabled) return false;
  const needsChannel = pluginNow || payload.kind === "message" || payload.kind === "reaction" || payload.kind === "plugin_work";
  const channel = needsChannel
    ? await tx.channel.findUnique({ where: { id: payload.channelId } }) : null;
  if (needsChannel && !notificationChannelAllows(bot, channel)) return false;

  if (payload.kind === "plugin_work") {
    const activity = await tx.channelNotification.findUnique({ where: { key: payload.factKey } });
    return !!channel && !!activity && activity.kind === payload.kind && !activity.revoked &&
      activity.channelId === payload.channelId && activity.botId === payload.botId &&
      activity.sequence.toString() === payload.notificationSequence &&
      activity.sequence > (state?.lastReadNotificationSequence ?? 0n) &&
      activity.sequence > channel.mutedThroughNotificationSequence;
  }

  if (payload.kind === "request_backfill") {
    const message = await tx.channelMessage.findUnique({
      where: { id: payload.messageId },
      select: { channelId: true, senderBotId: true, sequence: true },
    });
    if (!message || message.channelId !== payload.channelId || message.senderBotId !== payload.botId ||
      message.sequence.toString() !== payload.messageSequence || message.sequence <= (state?.lastReadSequence ?? 0n)) return false;
    return requestIsCurrent(tx, payload, pluginNow);
  }

  if (payload.kind === "outcome" || payload.kind === "request") {
    const activity = await tx.channelNotification.findUnique({ where: { key: payload.factKey } });
    if (!activity || activity.revoked || activity.sequence.toString() !== payload.notificationSequence ||
      (state && activity.sequence <= state.lastReadNotificationSequence) ||
      (channel && activity.sequence <= channel.mutedThroughNotificationSequence)) return false;
    if (payload.kind === "request") return requestIsCurrent(tx, payload, pluginNow);

    if (payload.decisionId) {
      const decision = await tx.outcomeDecision.findUnique({
        where: { id: payload.decisionId },
        include: { outcome: { select: { cancelledAt: true, acceptedAt: true } } },
      });
      if (!decision || !["open", "presented"].includes(decision.status) || decision.outcome.cancelledAt ||
        decision.outcome.acceptedAt || (decision.expiresAt && decision.expiresAt <= (pluginNow ?? new Date()))) return false;
    }
    const outcome = "outcomeCategory" in payload ? { ...payload, category: payload.outcomeCategory } : payload;
    return outcomeNotificationIsCurrent(tx, outcome);
  }

  if (pluginNow && payload.kind === "message" &&
      "messageId" in payload && !payload.notificationSequence) {
    const message = await tx.channelMessage.findUnique({
      where: { id: payload.messageId },
      select: { channelId: true, senderBotId: true, sequence: true },
    });
    return !!message && message.channelId === payload.channelId && message.senderBotId === payload.botId &&
      message.sequence.toString() === payload.messageSequence && message.sequence > (state?.lastReadSequence ?? 0n);
  }
  if (!channel || !payload.notificationSequence) return false;
  const activity = await tx.channelNotification.findUnique({ where: { sequence: BigInt(payload.notificationSequence) } });
  if (!activity || activity.revoked || activity.sequence <= channel.mutedThroughNotificationSequence) return false;
  return !state || !notificationIsRead({ ...payload, notificationSequence: payload.notificationSequence }, {
    lastReadSequence: state.lastReadSequence.toString(),
    lastReadNotificationSequence: state.lastReadNotificationSequence.toString(),
  });
}

async function requestIsCurrent(
  tx: Prisma.TransactionClient,
  payload: { requestId: string; revision: number; state: string },
  pluginNow?: Date,
): Promise<boolean> {
  const run = await tx.run.findUnique({
    where: { id: payload.requestId },
    select: {
      requestStoppedAt: true,
      requestRevision: true,
      requestProgress: true,
      requestReconciliations: true,
      requestNextCheckAt: true,
    },
  });
  const progress = run?.requestProgress as { state?: RequestProgressState; blockSource?: RequestBlockSource } | null | undefined;
  if (!run || run.requestStoppedAt || run.requestRevision !== payload.revision ||
    (progress?.state !== "blocked" && progress?.state !== "waiting")) return false;
  if (!pluginNow) return true;

  const policy = resolveTaskPolicy((await readFeatureSettings(tx)).taskPolicy);
  return deriveRequestDisplayState({
    state: progress.state,
    blockSource: progress.blockSource,
    reconciliations: run.requestReconciliations,
    nextCheckAt: run.requestNextCheckAt,
  }, pluginNow, { checkOverdueMinutes: Number(policy["activity.checkOverdueMinutes"]) }) === payload.state;
}
