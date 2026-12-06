import { createHash } from "node:crypto";
import { pluginWorkNotificationPayload } from "@outcomego/contracts/notification-content";
import { resolveTaskPolicy, type TaskPolicy } from "@outcomego/contracts/task-policy";
import {
  derivePluginWorkDisplay, deriveRequestDisplayState, needsMeZone,
  type PluginWorkStateRow, type RequestBlockSource, type RequestProgressState,
} from "@outcomego/contracts/task-overview";
import type { Prisma, PrismaClient } from "@outcomego/db";
import { activeRequestRunWhere, hasPluginWorkSubscription, publishPluginWorkNotification, readFeatureSettings } from "@outcomego/messaging";
import { PLUGIN_WORK_POLL_DEFAULT_SECONDS } from "@outcomego/plugin-sdk";
import { definitionFromManifest } from "./values";

export type PluginWorkConfirmation = { observedAt: Date; revisions: ReadonlyMap<string, number> };
type Options = { now?: () => Date; readPolicy?: (tx: Prisma.TransactionClient) => Promise<TaskPolicy> };

const attentionStates = ["waiting_owner", "failed"];

function batchKey(connectionId: string, rows: Array<{ externalId: string; revision: number }>) {
  const revisions = rows.map(({ externalId, revision }) => `${externalId}:${revision}`).sort();
  return `plugin_work:${connectionId}:${createHash("sha256").update(JSON.stringify(revisions)).digest("hex")}`;
}

export class PluginWorkNotifier {
  constructor(private readonly prisma: PrismaClient, private readonly options: Options = {}) {}

  async evaluate(connectionId: string, confirmation?: PluginWorkConfirmation): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const policy = await (this.options.readPolicy?.(tx) ?? readFeatureSettings(tx).then(({ taskPolicy }) => resolveTaskPolicy(taskPolicy)));
      await tx.$queryRaw`SELECT id FROM "outcomego_plugin_connection" WHERE id = ${connectionId}::uuid FOR UPDATE`;
      const connection = await tx.pluginConnection.findUnique({ where: { id: connectionId }, include: { installation: true } });
      if (connection?.status !== "ready" || connection.installation.status !== "installed") return;
      const tracking = definitionFromManifest(connection.installation.manifest)?.connections.find(
        ({ key }) => key === connection.connectorKey,
      )?.workTracking;
      if (!tracking) return;

      const confirmed = policy["pluginWork.notifyEnabled"] && confirmation &&
        connection.workSyncedAt?.getTime() === confirmation.observedAt.getTime() ? confirmation : undefined;
      const ids = confirmed ? [...confirmed.revisions.keys()] : [];
      await tx.$queryRaw`SELECT id FROM "outcomego_plugin_work_item" WHERE "connectionId" = ${connectionId}::uuid
        AND "goneAt" IS NULL AND state IN ('waiting_owner', 'failed') ORDER BY id FOR UPDATE`;
      const rows = await tx.pluginWorkItem.findMany({
        where: {
          connectionId, origin: "bot", attributedAt: { not: null }, goneAt: null, state: { in: attentionStates },
          OR: [{ id: { in: ids } }, { notifiedFactKey: { not: null } }],
        },
        include: { run: { select: { botId: true, channelId: true } } },
        orderBy: { externalId: "asc" },
      });
      const botIds = [...new Set(rows.flatMap((row) => row.botId ? [row.botId] : []))];
      const [routines, requests] = await Promise.all([
        tx.routine.findMany({ where: { botId: { in: botIds }, enabled: true, deletedAt: null, pausedAt: null },
          select: { botId: true, trigger: true, enabled: true, pausedAt: true, deletedAt: true } }),
        tx.run.findMany({ where: activeRequestRunWhere({ id: { in: rows.flatMap((row) => row.requestRunId ? [row.requestRunId] : []) } }),
          select: { id: true, requestProgress: true, requestReconciliations: true, requestNextCheckAt: true } }),
      ]);
      const now = this.options.now?.() ?? new Date();
      const requestKeys = new Set(requests.flatMap((row) => {
        const progress = row.requestProgress as { state?: RequestProgressState; blockSource?: RequestBlockSource } | null;
        if (!progress?.state) return [];
        const display = deriveRequestDisplayState({ ...progress, state: progress.state, reconciliations: row.requestReconciliations,
          nextCheckAt: row.requestNextCheckAt }, now, { checkOverdueMinutes: Number(policy["activity.checkOverdueMinutes"]) });
        return needsMeZone(display) ? [row.id] : [];
      }));
      const plugin = connection.installation.pluginKey;
      const syncIntervalSeconds = Math.min(tracking.list.intervalSeconds ?? PLUGIN_WORK_POLL_DEFAULT_SECONDS, Number(policy["pluginWork.attentionSyncSeconds"]));
      const batches = new Map<string, typeof rows>();
      const retained = new Set<string>();
      for (const row of rows) {
        const display = derivePluginWorkDisplay({
          row: row as typeof row & PluginWorkStateRow, now, policy, workSyncedAt: connection.workSyncedAt, syncIntervalSeconds,
          botSubscribed: hasPluginWorkSubscription(routines, {
            botId: row.botId, plugin, accountKey: connection.alias, resourceId: row.externalId, actor: row.actorLabel,
          }),
          requestInNeedsMe: row.requestRunId !== null && requestKeys.has(row.requestRunId),
        });
        if (!display.needsMe) continue;
        if (row.notifiedFactKey && row.notifiedRevision === row.revision) retained.add(row.notifiedFactKey);
        if (!confirmed || !row.run?.channelId || row.botId !== row.run.botId || row.notifiedRevision === row.revision ||
            row.revision !== confirmed.revisions.get(row.id) || row.observedAt?.getTime() !== confirmed.observedAt.getTime() ||
            confirmed.observedAt.getTime() - row.stateSince.getTime() < Number(policy["pluginWork.notifyConfirmSeconds"]) * 1_000) continue;
        const channelId = row.run.channelId;
        const batch = batches.get(channelId) ?? [];
        batch.push(row);
        batches.set(channelId, batch);
      }
      const cleared = (await unreadWorkNotifications(tx, connectionId)).filter(({ key }) => !retained.has(key));
      for (const channelId of [...new Set([...batches.keys(), ...cleared.map((notice) => notice.channelId)])].sort()) {
        await tx.$executeRaw`SELECT 1 FROM "outcomego_channel" WHERE id = ${channelId}::uuid FOR NO KEY UPDATE`;
      }
      await revokeClearedWorkNotifications(tx, cleared, now);
      for (const channelId of [...batches.keys()].sort()) {
        const batch = batches.get(channelId)!;
        const factKey = batchKey(connectionId, batch);
        const payload = pluginWorkNotificationPayload({
          factKey, botId: batch[0]!.botId!, channelId, plugin: connection.installation.name,
          items: batch.map((row) => ({ id: row.id, state: row.state as "waiting_owner" | "failed",
            attention: row.attention as PluginWorkStateRow["attention"], title: row.title })),
        });
        await publishPluginWorkNotification(tx, payload);
        for (const row of batch) await tx.pluginWorkItem.update({ where: { id: row.id }, data: { notifiedRevision: row.revision, notifiedFactKey: factKey } });
      }
    });
  }
}

type WorkNotice = { key: string; channelId: string; sequence: bigint };

function unreadWorkNotifications(tx: Prisma.TransactionClient, connectionId: string) {
  return tx.$queryRaw<WorkNotice[]>`
    SELECT notice.key, notice."channelId", notice.sequence FROM "outcomego_channel_notification" notice
      LEFT JOIN "outcomego_channel_read_state" state ON state."channelId" = notice."channelId"
    WHERE notice.kind = 'plugin_work' AND starts_with(notice.key, ${`plugin_work:${connectionId}:`}) AND NOT notice.revoked
      AND notice.sequence > COALESCE(state."lastReadNotificationSequence", 0)
    ORDER BY notice."channelId", notice.sequence`;
}

async function revokeClearedWorkNotifications(tx: Prisma.TransactionClient, notices: WorkNotice[], now: Date) {
  for (const notice of notices) {
    const state = await tx.channelReadState.findUnique({ where: { channelId: notice.channelId } });
    if (notice.sequence <= (state?.lastReadNotificationSequence ?? 0n)) continue;
    const revoked = await tx.channelNotification.updateMany({ where: { key: notice.key, revoked: false }, data: { revoked: true } });
    if (!revoked.count) continue;
    await tx.outboxDelivery.updateMany({
      where: { topic: { in: ["push.notification", "plugin.notification"] }, status: { in: ["pending", "failed"] },
        payload: { path: ["factKey"], equals: notice.key } },
      data: { status: "delivered", deliveredAt: now },
    });
  }
}
