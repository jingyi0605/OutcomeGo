import { PLUGIN_WORK_CHANGED_TOPIC } from "@outcomego/contracts/event-protocol";
import { resolveTaskPolicy, type TaskPolicy } from "@outcomego/contracts/task-policy";
import { reducePluginWork, type PluginAgentIcon, type PluginWorkStateRow } from "@outcomego/contracts/task-overview";
import { Prisma, type PluginWorkItem, type PrismaClient } from "@outcomego/db";
import { readFeatureSettings } from "@outcomego/messaging";
import { PLUGIN_WORK_POLL_DEFAULT_SECONDS, type PluginWorkTracking } from "@outcomego/plugin-sdk";
import type { PollableConnection } from "./events";
import { isUnsupportedPollTool, unpackMcpResult } from "./mcp-result";
import { definitionFromManifest, jsonObject } from "./values";
import { resolvePluginWorkAttribution } from "./work-attribution";
import { parseWorkAgentIcons, parseWorkExclusions, parseWorkHistory, parseWorkList, parseWorkQuestions, parseWorkScope, readWorkPath, type PluginWorkListItem } from "./work-mapping";
import type { PluginWorkConfirmation } from "./work-notify";

const TICK_MS = 15_000;
const REMOTE_TIMEOUT_MS = 30_000;
const FAILURE_LOG_INTERVAL_MS = 10 * 60_000;
const UNSUPPORTED_RETRY_MS = 15 * 60_000;
const REFRESH_COOLDOWN_MS = 2_000;
const LIST_PAGE_SIZE = 100;
const MAX_LIST_PAGES = 3;
const MAX_QUESTION_CALLS = 12;
const MAX_HISTORY_CALLS = 8;
const HISTORY_DEFAULT_LIMIT = 8;
// Bounds what one account's logos add to every activity response.
const MAX_AGENT_ICONS_LENGTH = 512_000;

const eligibleConnection = { status: "ready", transport: { in: ["stdio", "http"] }, installation: { status: "installed" } } satisfies Prisma.PluginConnectionWhereInput;
const connectionSelect = {
  id: true, transport: true, endpoint: true, authType: true, connectorKey: true,
  configuration: true, credentials: true, runtimeGeneration: true,
  workPolledAt: true, workSyncedAt: true, installation: { select: { manifest: true } },
  workItems: { where: { goneAt: null, state: { in: ["waiting_owner", "failed"] } }, select: { id: true }, take: 1 },
} satisfies Prisma.PluginConnectionSelect;
type Connection = Prisma.PluginConnectionGetPayload<{ select: typeof connectionSelect }>;
type CallHostTool = (connection: PollableConnection, tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
type WorkPolicy = Pick<TaskPolicy, "pluginWork.attentionSyncSeconds" | "pluginWork.completedReviewHours" | "activity.recentCompletedHours"> & Partial<Pick<TaskPolicy, "pluginWork.notifyConfirmSeconds">>;
type Options = {
  now?: () => Date;
  remoteTimeoutMs?: number;
  readPolicy?: () => Promise<WorkPolicy>;
  onSynced?: (connectionId: string, confirmation: PluginWorkConfirmation) => void | Promise<void>;
};

const trackingFor = (connection: Connection) => definitionFromManifest(connection.installation.manifest)?.connections.find(
  (connector) => connector.key === connection.connectorKey
)?.workTracking;

const writableFields = ({ state, attention, attentionRef, revision, stateSince, edgeOccurredAt, listStatus,
  listUpdatedAt, baselineUpdatedAt, idleStreak, observedAt, goneAt }: PluginWorkStateRow) => ({
  state, attention, attentionRef, revision, stateSince, edgeOccurredAt, listStatus,
  listUpdatedAt, baselineUpdatedAt, idleStreak, observedAt, goneAt,
});

const initialState = (item: PluginWorkListItem, now: Date): PluginWorkStateRow => ({
  state: item.status === "running" ? "working" : "idle",
  attention: null, attentionRef: null, revision: 1, stateSince: now, edgeOccurredAt: null,
  listStatus: null, listUpdatedAt: null, baselineUpdatedAt: null, idleStreak: 0,
  observedAt: null, goneAt: null, origin: "external", ackedRevision: null,
});

const questionPriority = (item: PluginWorkListItem, previous: Pick<PluginWorkItem, "state" | "attention"> | undefined) => {
  if (item.waiting || previous?.attention === "question") return 0;
  if (item.status === "running" || previous?.state === "waiting_owner" || previous?.state === "failed") return 1;
  return 2;
};

type HistorySnapshot = Pick<PluginWorkItem, "state" | "historyContext" | "listUpdatedAt">;
const historyPriority = (item: PluginWorkListItem, previous: HistorySnapshot | undefined) => {
  const active = item.status === "running" || item.waiting || previous?.state === "working" ||
    previous?.state === "waiting_owner" || previous?.state === "failed";
  if (active) {
    const updatedChanged = item.updatedAt !== null && new Date(item.updatedAt).getTime() !== previous?.listUpdatedAt?.getTime();
    if (!previous?.historyContext || item.status === "running" || updatedChanged) return 0;
  }
  if (!previous?.historyContext && (previous?.state === "completed" || previous?.state === "interrupted" || previous?.state === "ended")) {
    return 1;
  }
  return 2;
};

const dateTime = (date: Date | null | undefined) => date?.getTime() ?? null;
type EdgeVersion = Pick<PluginWorkItem, "edgeOccurredAt" | "revision">;

const sameEdge = (row: EdgeVersion, before: EdgeVersion | undefined) =>
  !row.edgeOccurredAt || (dateTime(row.edgeOccurredAt) === dateTime(before?.edgeOccurredAt) && row.revision === before?.revision);

export class PluginWorkSyncer {
  private timer: ReturnType<typeof setInterval> | null = null;
  private scanning: Promise<void> | null = null;
  private abort = new AbortController();
  private readonly active = new Map<string, Promise<void>>();
  private readonly queued = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly failureLoggedAt = new Map<string, number>();
  private readonly unsupportedLogged = new Set<string>();
  private readonly questionsRetryAt = new Map<string, number>();
  private readonly questionCursors = new Map<string, string>();
  private readonly historyRetryAt = new Map<string, number>();
  private readonly historyCursors = new Map<string, string>();
  // Kept in memory only: the first sync after a restart fills it again.
  private readonly agentIconCache = new Map<string, Map<string, PluginAgentIcon>>();
  private readonly now: () => Date;
  private readonly readPolicy: () => Promise<WorkPolicy>;
  private readonly remoteTimeoutMs: number;

  constructor(private readonly prisma: PrismaClient, private readonly callHostTool: CallHostTool, private readonly options: Options = {}) {
    this.now = options.now ?? (() => new Date());
    this.readPolicy = options.readPolicy ?? (async () => resolveTaskPolicy((await readFeatureSettings(prisma)).taskPolicy));
    this.remoteTimeoutMs = options.remoteTimeoutMs ?? REMOTE_TIMEOUT_MS;
  }

  start() {
    if (this.timer) return;
    if (this.abort.signal.aborted) this.abort = new AbortController();
    this.timer = setInterval(() => void this.pollDue(), TICK_MS);
    this.timer.unref?.();
    void this.pollDue();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
    for (const timer of this.queued.values()) clearTimeout(timer);
    this.queued.clear();
    await Promise.allSettled([this.scanning, ...this.active.values()]);
  }

  pollDue(): Promise<void> {
    if (this.abort.signal.aborted) return Promise.resolve();
    this.scanning ??= this.scan().catch(() => this.logFailure("scan")).finally(() => { this.scanning = null; });
    return this.scanning;
  }

  requestRefresh(connectionId: string, { delayMs = 0 }: { delayMs?: number } = {}): void {
    if (this.abort.signal.aborted || this.queued.has(connectionId)) return;
    if (delayMs === 0 && this.active.has(connectionId)) return;
    const requestedAt = this.now();
    const timer = setTimeout(() => {
      this.queued.delete(connectionId);
      void this.run(connectionId, async () => {
        const [connection] = await this.connections(connectionId);
        const tracking = connection && trackingFor(connection);
        if (connection && tracking) await this.pollConnection(connection, tracking, await this.readPolicy(), requestedAt);
      });
    }, delayMs);
    timer.unref?.();
    this.queued.set(connectionId, timer);
  }

  refreshIfStale(connectionId: string, workSyncedAt: Date | null, readRefreshSeconds: number): void {
    if (!workSyncedAt || this.now().getTime() - workSyncedAt.getTime() > readRefreshSeconds * 1_000) {
      this.requestRefresh(connectionId);
    }
  }

  agentIcons(connectionId: string): Record<string, PluginAgentIcon> | undefined {
    const icons = this.agentIconCache.get(connectionId);
    return icons && Object.fromEntries(icons);
  }

  /** Keeps logos only for the listed agent types; one the plugin left out this time keeps its previous logo. */
  private cacheAgentIcons(connectionId: string, items: Map<string, PluginWorkListItem>, reported: Map<string, PluginAgentIcon>) {
    const previous = this.agentIconCache.get(connectionId);
    const next = new Map<string, PluginAgentIcon>();
    let length = 0;
    for (const { agentType } of items.values()) {
      if (!agentType || next.has(agentType)) continue;
      const icon = reported.get(agentType) ?? previous?.get(agentType);
      if (!icon || length + icon.url.length > MAX_AGENT_ICONS_LENGTH) continue;
      next.set(agentType, icon);
      length += icon.url.length;
    }
    if (next.size) this.agentIconCache.set(connectionId, next);
    else this.agentIconCache.delete(connectionId);
  }

  private connections(connectionId?: string) {
    return this.prisma.pluginConnection.findMany({ where: { ...eligibleConnection, id: connectionId }, select: connectionSelect });
  }

  private async scan() {
    const tracked = (await this.connections()).flatMap((connection) => {
      const tracking = trackingFor(connection);
      return tracking ? [{ connection, tracking }] : [];
    });
    if (!tracked.length || this.abort.signal.aborted) return;
    const policy = await this.readPolicy();
    await Promise.all(tracked.map(({ connection, tracking }) => this.run(connection.id, () => this.pollConnection(connection, tracking, policy))));
  }

  private run(connectionId: string, sync: () => Promise<void>): Promise<void> {
    if (this.abort.signal.aborted) return Promise.resolve();
    const existing = this.active.get(connectionId);
    if (existing) return existing;
    const active = sync().catch(() => {
      if (!this.abort.signal.aborted) this.logFailure(connectionId);
    }).finally(() => { this.active.delete(connectionId); });
    this.active.set(connectionId, active);
    return active;
  }

  private logFailure(connectionId: string, event = "plugin.work.sync_failed") {
    const now = this.now().getTime();
    if (now - (this.failureLoggedAt.get(connectionId) ?? -Infinity) < FAILURE_LOG_INTERVAL_MS) return;
    this.failureLoggedAt.set(connectionId, now);
    console.warn(event, { connectionId });
  }

  private logUnsupported(connectionId: string, kind: "work" | "questions" | "history") {
    const key = `${connectionId}:${kind}`;
    if (this.unsupportedLogged.has(key)) return;
    this.unsupportedLogged.add(key);
    console.info("plugin.work.tool_unavailable", { connectionId, kind });
  }

  private async pollConnection(connection: Connection, tracking: PluginWorkTracking, policy: WorkPolicy, requestedAt?: Date) {
    const now = this.now();
    const normalSeconds = tracking.list.intervalSeconds ?? PLUGIN_WORK_POLL_DEFAULT_SECONDS;
    const intervalMs = (connection.workItems.length ? Math.min(Number(policy["pluginWork.attentionSyncSeconds"]), normalSeconds) : normalSeconds) * 1_000;
    const last = connection.workPolledAt?.getTime();
    const syncedAt = connection.workSyncedAt?.getTime() ?? -Infinity;
    const unfinished = last !== undefined && syncedAt < last;
    const failureIntervalMs = Math.max(intervalMs, this.remoteTimeoutMs);
    const dueInMs = unfinished ? failureIntervalMs : requestedAt ? REFRESH_COOLDOWN_MS : intervalMs;
    if (requestedAt && syncedAt > requestedAt.getTime()) return;
    if (last !== undefined && now.getTime() - last < dueInMs) return;

    const current = {
      ...eligibleConnection,
      id: connection.id,
      runtimeGeneration: connection.runtimeGeneration,
      configuration: { equals: connection.configuration ?? Prisma.JsonNull },
      installation: { status: "installed", manifest: { equals: connection.installation.manifest ?? Prisma.JsonNull } },
    } satisfies Prisma.PluginConnectionWhereInput;
    const claimed = await this.prisma.pluginConnection.updateMany({
      where: { ...current, workPolledAt: connection.workPolledAt }, data: { workPolledAt: now },
    });
    if (!claimed.count || this.abort.signal.aborted) return;

    const owned = { ...current, workPolledAt: now };
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.remoteTimeoutMs)]);
    const snapshot = await this.prisma.pluginWorkItem.findMany({
      where: { connectionId: connection.id },
      select: { externalId: true, state: true, attention: true, edgeOccurredAt: true, revision: true, historyContext: true, listUpdatedAt: true },
    });
    const previous = new Map(snapshot.map((row) => [row.externalId, row]));
    const fetch = (tool: string, args: Record<string, unknown>) => this.callBounded(connection, tool, args, signal);
    let observation: Awaited<ReturnType<PluginWorkSyncer["observe"]>>;
    try {
      observation = await this.observe(connection, tracking, previous, fetch);
    } catch (error) {
      if (!isUnsupportedPollTool(error) || signal.aborted) throw error;
      await this.prisma.pluginConnection.updateMany({
        where: owned, data: { workPolledAt: new Date(this.now().getTime() + Math.max(0, UNSUPPORTED_RETRY_MS - failureIntervalMs)) },
      });
      this.logUnsupported(connection.id, "work");
      return;
    }
    signal.throwIfAborted();

    const observedAt = this.now();
    const committed = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.pluginConnection.updateMany({
        where: owned,
        data: { workSyncedAt: observedAt, workAllowedScopeIds: [...observation.scopes.keys()] },
      });
      if (!locked.count) return null;
      // Before the change event commits, so the read it triggers already has the logos.
      this.cacheAgentIcons(connection.id, observation.items, observation.agentIcons);
      const revisions = new Map<string, number>();
      const rows = await tx.pluginWorkItem.findMany({ where: { connectionId: connection.id } });
      const byId = new Map(rows.map((row) => [row.externalId, row]));
      const attribution = await resolvePluginWorkAttribution(tx, {
        connectionId: connection.id, createdBy: tracking.createdBy, now: observedAt,
        items: [...observation.items.keys()].map((externalId) => byId.get(externalId) ?? { externalId }),
        syncIntervalSeconds: intervalMs / 1000,
        notifyConfirmSeconds: Number(policy["pluginWork.notifyConfirmSeconds"] ?? resolveTaskPolicy(undefined)["pluginWork.notifyConfirmSeconds"]),
      });
      for (const item of observation.items.values()) {
        const existing = byId.get(item.externalId);
        if (existing && !sameEdge(existing, previous.get(item.externalId))) continue;
        const baseline = existing ? existing as PluginWorkItem & PluginWorkStateRow : initialState(item, observedAt);
        let state = reducePluginWork(baseline, {
          kind: "list", status: item.status, updatedAt: item.updatedAt ? new Date(item.updatedAt) : null,
          waiting: tracking.list.waitingWhen ? item.waiting : undefined,
          hasQuestionsTool: observation.hasQuestionsTool, observedAt,
        });
        const answers = observation.questions.get(item.externalId);
        if (answers) {
          state = reducePluginWork(state, { kind: "questions", openCallIds: answers, observedAt });
        }
        const display = {
          scopeId: item.scopeId, scopeName: observation.scopes.get(item.scopeId) ?? null,
          title: item.title ?? existing?.title ?? "Untitled session", actorLabel: item.actorLabel ?? existing?.actorLabel ?? null,
          agentType: item.agentType ?? existing?.agentType ?? null,
          historyContext: observation.history.get(item.externalId) ?? existing?.historyContext ?? null,
        };
        const fields = { ...writableFields(state), ...attribution.get(item.externalId) };
        const saved = existing
          ? await tx.pluginWorkItem.update({ where: { id: existing.id }, data: {
            ...display, ...fields, summary: state.revision === existing.revision ? existing.summary : null,
          }, select: { id: true } })
          : await tx.pluginWorkItem.create({
            data: { connectionId: connection.id, externalId: item.externalId, ...display, ...fields }, select: { id: true },
          });
        if (state.state === "failed" || (state.state === "waiting_owner" && state.attention === "question" &&
            (answers || (!observation.hasQuestionsTool && item.waiting)))) {
          revisions.set(saved.id, state.revision);
        }
      }
      const missing = rows.filter((row) => !row.goneAt && !observation.items.has(row.externalId) &&
        (!observation.scopes.has(row.scopeId) || sameEdge(row, previous.get(row.externalId))));
      if (missing.length) await tx.pluginWorkItem.updateMany({
        where: { id: { in: missing.map((row) => row.id) } }, data: { goneAt: observedAt, idleStreak: 0 },
      });
      const retainHours = Math.max(Number(policy["activity.recentCompletedHours"]), Number(policy["pluginWork.completedReviewHours"]));
      const cutoff = new Date(observedAt.getTime() - retainHours * 3_600_000);
      await tx.pluginWorkItem.deleteMany({ where: { connectionId: connection.id, OR: [
        { goneAt: { lt: cutoff } }, { stateSince: { lt: cutoff }, state: { in: ["completed", "interrupted", "ended", "idle"] } },
      ] } });
      await tx.event.create({ data: { topic: PLUGIN_WORK_CHANGED_TOPIC, entityId: connection.id, payload: { connectionId: connection.id } } });
      return { observedAt, revisions };
    }, { timeout: 15_000 });
    if (committed) await this.options.onSynced?.(connection.id, committed);
  }

  private async observe(
    connection: Connection,
    tracking: PluginWorkTracking,
    previous: Map<string, Pick<PluginWorkItem, "state" | "attention" | "historyContext" | "listUpdatedAt">>,
    fetch: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
  ) {
    const config = jsonObject(jsonObject(connection.configuration).values);
    const exclusions = parseWorkExclusions(tracking.scope.excludeConfigKey ? config[tracking.scope.excludeConfigKey] : undefined);
    const scope = parseWorkScope(await fetch(tracking.scope.tool, {}), tracking.scope, exclusions.ids);
    const items = new Map<string, PluginWorkListItem>();
    const agentIcons = new Map<string, PluginAgentIcon>();
    let invalidItems = scope.invalidItems;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const raw = await fetch(tracking.list.tool, { limit: LIST_PAGE_SIZE, offset: page * LIST_PAGE_SIZE });
      const list = parseWorkList(raw, tracking.list, scope.scopes);
      invalidItems += list.invalidItems;
      for (const item of list.items) if (!items.has(item.externalId)) items.set(item.externalId, item);
      const body = unpackMcpResult(raw);
      if (body.kind !== "value") break;
      if (tracking.list.agentIconsPath) {
        for (const [agentType, icon] of parseWorkAgentIcons(body.value, tracking.list.agentIconsPath)) agentIcons.set(agentType, icon);
      }
      if (readWorkPath(body.value, "hasMore") !== true) break;
    }

    const questions = new Map<string, string[]>();
    const mapping = tracking.questions;
    const questionKey = JSON.stringify([connection.id, connection.runtimeGeneration, mapping?.tool]);
    let hasQuestionsTool = mapping !== undefined && this.now().getTime() >= (this.questionsRetryAt.get(questionKey) ?? 0);
    if (mapping && hasQuestionsTool) {
      try {
        for (const item of this.pickTargets(connection.id, items, previous, this.questionCursors, questionPriority, MAX_QUESTION_CALLS)) {
          const checked = parseWorkQuestions(await fetch(mapping.tool, { [mapping.idArg]: item.externalId }), mapping);
          if (checked.invalidItems) {
            invalidItems += checked.invalidItems;
          } else {
            questions.set(item.externalId, checked.openCallIds);
          }
        }
        this.questionsRetryAt.delete(questionKey);
      } catch (error) {
        if (!isUnsupportedPollTool(error)) throw error;
        hasQuestionsTool = false;
        questions.clear();
        this.questionsRetryAt.set(questionKey, this.now().getTime() + UNSUPPORTED_RETRY_MS);
        this.logUnsupported(connection.id, "questions");
      }
    }

    const history = new Map<string, string>();
    const historyMapping = tracking.history;
    const historyKey = JSON.stringify([connection.id, connection.runtimeGeneration, historyMapping?.tool]);
    if (historyMapping && this.now().getTime() >= (this.historyRetryAt.get(historyKey) ?? 0)) {
      for (const item of this.pickTargets(connection.id, items, previous, this.historyCursors, historyPriority, MAX_HISTORY_CALLS)) {
        try {
          const args: Record<string, unknown> = { [historyMapping.idArg]: item.externalId };
          if (historyMapping.limitArg) args[historyMapping.limitArg] = historyMapping.limit ?? HISTORY_DEFAULT_LIMIT;
          const checked = parseWorkHistory(await fetch(historyMapping.tool, args), historyMapping);
          invalidItems += checked.invalidItems;
          if (checked.context !== null) history.set(item.externalId, checked.context);
          this.historyRetryAt.delete(historyKey);
        } catch (error) {
          if (isUnsupportedPollTool(error)) {
            this.historyRetryAt.set(historyKey, this.now().getTime() + UNSUPPORTED_RETRY_MS);
            this.logUnsupported(connection.id, "history");
            break;
          }
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          if (error instanceof Error && error.name === "AbortError") throw error;
          // History enrichment is best-effort; a single session history error must not fail list synchronization.
        }
      }
    }

    if (invalidItems) this.logFailure(connection.id, "plugin.work.invalid_items");
    return { scopes: scope.scopes, items, agentIcons, questions, hasQuestionsTool, history };
  }

  private pickTargets<Snapshot>(
    connectionId: string,
    items: Map<string, PluginWorkListItem>,
    previous: Map<string, Snapshot>,
    cursors: Map<string, string>,
    priorityOf: (item: PluginWorkListItem, snapshot: Snapshot | undefined) => number,
    maxCalls: number,
  ) {
    const result: PluginWorkListItem[] = [];
    for (const priority of [0, 1]) {
      const key = `${connectionId}:${priority}`;
      const candidates = [...items.values()].filter((item) => priorityOf(item, previous.get(item.externalId)) === priority);
      const cursor = candidates.findIndex((item) => item.externalId === cursors.get(key)) + 1;
      const batch = [...candidates.slice(cursor), ...candidates.slice(0, cursor)].slice(0, maxCalls - result.length);
      result.push(...batch);
      const last = batch.at(-1);
      if (last) cursors.set(key, last.externalId);
      if (result.length === maxCalls) break;
    }
    return result;
  }

  private async callBounded(connection: Connection, tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    let abort: () => void;
    const deadline = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([this.callHostTool(connection, tool, args, signal), deadline]);
    } finally {
      signal.removeEventListener("abort", abort!);
    }
  }
}
