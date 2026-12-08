import { ApiError } from "@outcomego/contracts";
import { PLUGIN_WORK_CHANGED_TOPIC } from "@outcomego/contracts/event-protocol";
import type { TaskPolicy } from "@outcomego/contracts/task-policy";
import {
  compareNeedsMe, derivePluginWorkDisplay, isPluginWorkSyncStale,
  type FoldedPluginWorkSummary, type PluginWorkActivityItem, type PluginWorkNeedsMeItem, type PluginWorkStateRow,
  type ActivityItem, type PluginWorkSyncStatus,
} from "@outcomego/contracts/task-overview";
import type { Prisma, PrismaClient } from "@outcomego/db";
import { hasPluginWorkSubscription } from "@outcomego/messaging";
import { PLUGIN_WORK_POLL_DEFAULT_SECONDS } from "@outcomego/plugin-sdk";
import { readWorkWebhookSecret } from "./events";
import type { PluginWorkSyncer } from "./work-sync";
import { definitionFromManifest } from "./values";

const trackedConnection = {
  status: { not: "disconnected" }, installation: { status: "installed" },
} satisfies Prisma.PluginConnectionWhereInput;

type WorkProjection = {
  activity: PluginWorkActivityItem;
  needsMe: PluginWorkNeedsMeItem | null;
  historyContext: string | null;
  stateSince: Date;
  requestRunId: string | null;
  outcomeId: string | null;
};

export type PluginWorkReadSyncer = Pick<PluginWorkSyncer, "refreshIfStale"> & Partial<Pick<PluginWorkSyncer, "agentIcons">>;

export type PluginWorkFold = { requestRunId: string; outcomeId?: never } | { outcomeId: string; requestRunId?: never };

export class PluginWorkReadModel {
  constructor(private readonly prisma: PrismaClient, private readonly syncer?: PluginWorkReadSyncer) {}

  async read(options: {
    ownerId: string;
    botId?: string;
    includeAll?: boolean;
    now: Date;
    policy: TaskPolicy;
    refresh?: boolean;
    requestKeys: () => Promise<ReadonlySet<string>>;
  }): Promise<{ work: WorkProjection[]; sync: PluginWorkSyncStatus[] }> {
    const { ownerId, botId, includeAll, now, policy, refresh, requestKeys } = options;
    const connections = await this.prisma.pluginConnection.findMany({
      where: { ...trackedConnection, transport: { in: ["stdio", "http"] } },
      orderBy: [{ installation: { pluginKey: "asc" } }, { alias: "asc" }, { id: "asc" }],
      select: {
        id: true, connectorKey: true, alias: true, status: true, credentials: true, workSyncedAt: true,
        installation: { select: { pluginKey: true, manifest: true } },
        workItems: {
          where: { goneAt: null },
          select: {
            id: true, externalId: true, botId: true, origin: true, requestRunId: true, outcomeId: true, scopeId: true, scopeName: true,
            title: true, summary: true, actorLabel: true, agentType: true, historyContext: true, attention: true, state: true, stateSince: true, revision: true,
            ackedRevision: true, goneAt: true, listUpdatedAt: true, edgeOccurredAt: true, attentionRef: true,
            outcome: { select: { ownerId: true } },
          },
        },
      },
    });
    const tracked = connections.flatMap((connection) => {
      const tracking = definitionFromManifest(connection.installation.manifest)?.connections.find(
        (connector) => connector.key === connection.connectorKey,
      )?.workTracking;
      return tracking ? [{ connection, tracking }] : [];
    });
    const waiting = (state: string) => state === "waiting_owner" || state === "failed";
    const relevant = tracked.flatMap(({ connection }) => connection.workItems.filter((row) =>
      row.origin === "bot" && waiting(row.state) && (!botId || row.botId === botId) &&
      (!row.outcome || row.outcome.ownerId === ownerId),
    ));
    const botIds = [...new Set(relevant.flatMap((row) => row.botId ? [row.botId] : []))];
    const [routines, requests] = await Promise.all([
      botIds.length ? this.prisma.routine.findMany({
        where: { botId: { in: botIds }, enabled: true, deletedAt: null, pausedAt: null },
        select: { botId: true, enabled: true, deletedAt: true, pausedAt: true, trigger: true },
      }) : [],
      relevant.some((row) => row.requestRunId) ? requestKeys() : new Set<string>(),
    ]);

    const work: WorkProjection[] = [];
    const sync: PluginWorkSyncStatus[] = [];
    for (const { connection, tracking } of tracked) {
      const { workSyncedAt, alias: account, installation: { pluginKey: plugin } } = connection;
      const normalInterval = tracking.list.intervalSeconds ?? PLUGIN_WORK_POLL_DEFAULT_SECONDS;
      const syncIntervalSeconds = connection.workItems.some((row) => waiting(row.state))
        ? Math.min(normalInterval, Number(policy["pluginWork.attentionSyncSeconds"])) : normalInterval;
      const input = { workSyncedAt, syncIntervalSeconds, policy, now };
      const syncedAt = workSyncedAt?.toISOString() ?? null;
      const agentIcons = this.syncer?.agentIcons?.(connection.id);
      sync.push({ plugin, account, syncedAt, stale: isPluginWorkSyncStale(input),
        webhook: Boolean(readWorkWebhookSecret(connection.credentials, tracking.webhook?.secretConfigKey)),
        ...(agentIcons ? { agentIcons } : {}) });
      if (refresh && connection.status === "ready") {
        this.syncer?.refreshIfStale(connection.id, workSyncedAt, Number(policy["pluginWork.readRefreshSeconds"]));
      }
      for (const stored of connection.workItems) {
        if ((botId && stored.botId !== botId) || (stored.outcome && stored.outcome.ownerId !== ownerId)) continue;
        const row = stored as typeof stored & Pick<PluginWorkStateRow, "origin" | "state" | "attention">;
        const { display, needsMe, handoffUntil } = derivePluginWorkDisplay({
          ...input, row,
          botSubscribed: row.origin === "bot" && waiting(row.state) && hasPluginWorkSubscription(routines, {
            botId: row.botId, plugin, resourceId: row.externalId, accountKey: account, actor: row.actorLabel,
          }),
          requestInNeedsMe: row.requestRunId !== null && requests.has(`request:${row.requestRunId}`),
        });
        if (display === "hidden" && (!includeAll || row.state !== "idle")) continue;
        const id = `plugin_work:${row.id}`;
        const common = {
          plugin, account, workspaceId: row.scopeId, title: row.title, attention: row.attention, origin: row.origin,
          ...(row.agentType ? { agentType: row.agentType } : {}),
          ...(row.scopeName ? { workspaceName: row.scopeName } : {}),
          ...(row.botId ? { botId: row.botId } : {}),
        };
        const lastActivityAt = new Date(Math.max(row.stateSince.getTime(),
          row.listUpdatedAt?.getTime() ?? -Infinity, row.edgeOccurredAt?.getTime() ?? -Infinity)).toISOString();
        const activity: PluginWorkActivityItem = {
          ...common, id, display: display === "hidden" ? "idle" : display, summary: row.summary,
          lastActivityAt, syncedAt, needsOwner: Boolean(needsMe),
          ...(handoffUntil ? { handoffUntil: handoffUntil.toISOString() } : {}),
        };
        const queueItem: PluginWorkNeedsMeItem | null = needsMe && (
          row.state === "waiting_owner" || row.state === "failed" || row.state === "completed" || row.state === "interrupted"
        ) ? {
          ...common, key: id, source: "plugin_work", zone: needsMe.zone, state: row.state,
          reason: row.state === "failed" && row.attentionRef
            ? [row.attentionRef, row.summary].filter(Boolean).join(": ") : row.summary,
          since: row.stateSince.toISOString(), revision: row.revision,
        } : null;
        work.push({ activity, needsMe: queueItem, historyContext: row.historyContext, stateSince: row.stateSince, requestRunId: row.requestRunId, outcomeId: row.outcomeId });
      }
    }
    return { work, sync };
  }

  async acknowledge(id: string, revision: number, ownerId: string): Promise<{ acknowledged: true; revision: number }> {
    return this.prisma.$transaction(async (tx) => {
      const where = { id, goneAt: null, connection: trackedConnection, OR: [{ outcomeId: null }, { outcome: { ownerId } }] };
      const updated = await tx.pluginWorkItem.updateMany({
        where: { AND: [where, { revision, OR: [{ ackedRevision: null }, { ackedRevision: { not: revision } }] }] },
        data: { ackedRevision: revision },
      });
      const row = await tx.pluginWorkItem.findFirst({ where, select: { revision: true, ackedRevision: true, connectionId: true } });
      if (!row) throw new ApiError(404, "plugin_work_not_found", "No plugin session has this ID");
      if (row.revision !== revision || row.ackedRevision !== revision) {
        throw new ApiError(409, "revision_changed", "The plugin session revision has changed");
      }
      if (updated.count) await tx.event.create({ data: {
        topic: PLUGIN_WORK_CHANGED_TOPIC, entityId: row.connectionId, payload: { connectionId: row.connectionId },
      } });
      return { acknowledged: true, revision };
    });
  }
}

export function pluginWorkQueue(work: WorkProjection[]): PluginWorkNeedsMeItem[] {
  return work.flatMap((row) => row.needsMe ? [row.needsMe] : []).sort(compareNeedsMe);
}

export function activityPluginWork(work: WorkProjection[], requestStates: ReadonlyMap<string, ActivityItem["state"]>, cutoff: Date | null) {
  const requestSummaries = new Map<string, FoldedPluginWorkSummary>();
  const outcomeSummaries = new Map<string, FoldedPluginWorkSummary>();
  const standalone: PluginWorkActivityItem[] = [];
  const folded: Array<{ target: PluginWorkFold; activity: PluginWorkActivityItem }> = [];
  const rows = work.slice().sort((left, right) => right.activity.lastActivityAt.localeCompare(left.activity.lastActivityAt) ||
    left.activity.id.localeCompare(right.activity.id));
  for (const { activity, stateSince, requestRunId, outcomeId } of rows) {
    const { display } = activity;
    const terminal = display === "completed" || display === "interrupted" || display === "ended";
    if (terminal && cutoff && stateSince < cutoff) continue;
    const requestState = requestRunId ? requestStates.get(requestRunId) : undefined;
    const target: PluginWorkFold | undefined = activity.origin === "bot"
      ? (requestRunId && requestState && (requestState !== "completed" || terminal) ? { requestRunId } : outcomeId ? { outcomeId } : undefined)
      : undefined;
    if (!target) {
      standalone.push(activity);
      continue;
    }
    folded.push({ target, activity });
    const summaries = target.requestRunId ? requestSummaries : outcomeSummaries;
    const id = target.requestRunId ?? target.outcomeId!;
    const summary = summaries.get(id) ?? { total: 0, working: 0, waitingOwner: 0, failed: 0, completed: 0 };
    summary.total++;
    if (display === "working") summary.working++;
    if (display === "waiting_owner") summary.waitingOwner++;
    if (display === "failed") summary.failed++;
    if (terminal) summary.completed++;
    summaries.set(id, summary);
  }
  return { standalone, folded, requestSummaries, outcomeSummaries };
}
