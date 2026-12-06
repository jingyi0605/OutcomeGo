import type { PluginWorkItem, Prisma } from "@outcomego/db";
import type { PluginWorkTracking } from "@outcomego/plugin-sdk";
import { unpackMcpResult } from "./mcp-result";
import { readWorkPath } from "./work-mapping";

const RECENT_CREATE_LIMIT = 200;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export type PluginWorkAttribution = Pick<PluginWorkItem, "botId" | "runId" | "requestRunId" | "outcomeId" | "attributedAt"> & {
  origin: "bot" | "external";
};

type AttributionInput = {
  connectionId: string;
  createdBy: PluginWorkTracking["createdBy"];
  items: Iterable<Pick<PluginWorkItem, "externalId"> & Partial<Pick<PluginWorkItem, "origin" | "attributedAt" | "createdAt">>>;
  now: Date;
  syncIntervalSeconds: number;
  notifyConfirmSeconds: number;
};

const externalAttribution = (attributedAt: Date | null): PluginWorkAttribution => ({
  origin: "external", botId: null, runId: null, requestRunId: null, outcomeId: null, attributedAt,
});

export async function resolvePluginWorkAttribution(
  db: Pick<Prisma.TransactionClient, "pluginInvocation" | "run" | "outcome">,
  { connectionId, createdBy, items, now, syncIntervalSeconds, notifyConfirmSeconds }: AttributionInput,
): Promise<Map<string, PluginWorkAttribution>> {
  const cutoff = new Date(now.getTime() - (syncIntervalSeconds + notifyConfirmSeconds) * 1_000);
  const candidates = new Map([...items]
    .filter((item) => !item.attributedAt || (item.origin === "external" && item.createdAt && item.createdAt >= cutoff))
    .map((item) => [item.externalId, item]));
  const patches = new Map<string, PluginWorkAttribution>();
  if (!candidates.size) return patches;
  if (!createdBy) {
    for (const id of candidates.keys()) patches.set(id, externalAttribution(now));
    return patches;
  }

  const where = { connectionId, toolName: createdBy.tool };
  const running = await db.pluginInvocation.findFirst({ where: { ...where, status: "running" }, select: { id: true } });
  const completed = await db.pluginInvocation.findMany({
    where: { ...where, status: "completed" },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: RECENT_CREATE_LIMIT,
    select: {
      result: true, botId: true, runId: true,
      run: { select: {
        id: true, botId: true, channelId: true, outcomeId: true, requestProgress: true,
        inboxEvents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { payload: true } },
      } },
    },
  });
  const creators = new Map<string, typeof completed[number]>();
  for (const invocation of completed) {
    const result = unpackMcpResult(invocation.result);
    if (result.kind !== "value") continue;
    const id = readWorkPath(result.value, createdBy.idPath);
    if (typeof id === "string" && candidates.has(id) && !creators.has(id)) creators.set(id, invocation);
  }

  const rootIdsBySession = new Map<string, string>();
  const outcomeIds = new Set<string>();
  for (const [id, { botId, run }] of creators) {
    if (!run) continue;
    if (run.outcomeId) outcomeIds.add(run.outcomeId);
    if (run.botId !== botId || run.requestProgress !== null) continue;
    const context = readWorkPath(run.inboxEvents[0]?.payload, "taskContextRunId");
    if (typeof context === "string" && UUID.test(context)) rootIdsBySession.set(id, context.toLowerCase());
  }
  const rootIds = [...new Set(rootIdsBySession.values())];
  const [roots, outcomes] = await Promise.all([
    rootIds.length ? db.run.findMany({
      where: { id: { in: rootIds } }, select: { id: true, botId: true, channelId: true, requestProgress: true },
    }) : [],
    outcomeIds.size ? db.outcome.findMany({ where: { id: { in: [...outcomeIds] } }, select: { id: true } }) : [],
  ]);
  const rootsById = new Map(roots.map((root) => [root.id, root]));
  const existingOutcomeIds = new Set(outcomes.map((outcome) => outcome.id));

  for (const [id, item] of candidates) {
    const invocation = creators.get(id);
    if (!invocation) {
      if (!running) patches.set(id, externalAttribution(now));
      else if (item.attributedAt) patches.set(id, externalAttribution(null));
      continue;
    }
    const { botId, runId, run } = invocation;
    const contextId = rootIdsBySession.get(id);
    const root = run?.requestProgress != null ? run : contextId ? rootsById.get(contextId) : undefined;
    const outcomeId = run?.outcomeId && existingOutcomeIds.has(run.outcomeId) ? run.outcomeId : null;
    patches.set(id, {
      origin: "bot", attributedAt: now, botId, runId, outcomeId,
      requestRunId: root?.requestProgress != null && root.botId === botId && root.channelId === run?.channelId ? root.id : null,
    });
  }
  return patches;
}
