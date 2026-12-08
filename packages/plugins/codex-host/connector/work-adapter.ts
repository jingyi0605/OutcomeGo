import { posix } from "node:path";
import type { CodexHostClient } from "./client";
import type { CodexHostToolAnnotations, CodexHostToolDefinition } from "./types";

export const WORK_SNAPSHOT_TTL_MS = 5_000;
export const MAX_PROJECT_PAGES = 2;
export const PROJECT_PAGE_LIMIT = 100;
export const MAX_THREAD_PAGES_PER_PREFIX = 3;
export const THREAD_PAGE_LIMIT = 100;
export const MAX_TOTAL_WORK_SESSIONS = 300;
export const DEFAULT_HISTORY_LIMIT = 8;
export const MAX_HISTORY_LIMIT = 50;
export const AGENT_ICON_TTL_MS = 10 * 60_000;
export const AGENT_ICON_RETRY_MS = 60_000;
const AGENT_ICON_TIMEOUT_MS = 8_000;

const HOST_READ_ANNOTATIONS: CodexHostToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const HOST_ONLY_META = {
  "outcomego/hostOnly": true,
};

export interface CodexHostProjectItem {
  cwd?: string;
  path?: string;
  root?: string;
  name?: string;
  title?: string;
}

export interface CodexHostThreadListItem {
  threadId: string;
  harnessId?: string;
  status?: string;
  cwd?: string;
  title?: string;
  parentThreadId?: string | null;
  recencyAt?: string;
  updatedAt?: string;
  createdAt?: string;
}

export interface CodexHostPendingQuestion {
  interactionId?: string;
}

export interface CodexHostTurnMessage {
  role?: string;
  text?: string;
}

export interface CodexHostTurn {
  turnNumber?: number;
  messages?: CodexHostTurnMessage[];
}

export interface WorkScopeItem {
  workspaceId: string;
  name: string;
}

export interface WorkSessionItem {
  sessionId: string;
  workspaceId: string;
  title: string;
  updatedAt: string;
  status: "running" | "idle";
  agentType?: string;
  isSubagent: boolean;
}

export interface WorkAgentIcon {
  url: string;
  monochrome?: true;
}

export interface CodexHostHarnessPlugin {
  id?: unknown;
  icon?: unknown;
  iconStyle?: { vector?: { color?: unknown; paths?: Array<{ fill?: unknown }> } };
}

export interface WorkQuestionItem {
  callId: string;
  state: "open";
}

export interface WorkHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

interface CachedWorkSnapshot {
  fetchedAt: number;
  sessions: WorkSessionItem[];
  discoveredWorkspaces: Set<string>;
}

const snapshotCacheByClient = new WeakMap<CodexHostClient, CachedWorkSnapshot>();

const agentIconCacheByClient = new WeakMap<CodexHostClient, { expiresAt: number; icons: Map<string, WorkAgentIcon> }>();

export function clearWorkSnapshotCache(client: CodexHostClient): void {
  snapshotCacheByClient.delete(client);
  agentIconCacheByClient.delete(client);
}

/** A single-colour vector logo; the colour stored in its file would vanish on a dark theme. */
function isMonochrome(style: CodexHostHarnessPlugin["iconStyle"]): boolean {
  const vector = style?.vector;
  return (
    vector?.color === "currentColor" &&
    Array.isArray(vector.paths) &&
    vector.paths.every((path) => path.fill === undefined || path.fill === "currentColor")
  );
}

/**
 * Harness logos by harness ID. Only the Remote Web channel serves the catalog, and the official
 * `codex` harness is not in it; OutcomeGo draws its own icon for anything missing.
 */
async function getAgentIcons(client: CodexHostClient, signal?: AbortSignal): Promise<Map<string, WorkAgentIcon>> {
  const cached = agentIconCacheByClient.get(client);
  if (cached && Date.now() < cached.expiresAt) return cached.icons;

  let icons = cached?.icons ?? new Map<string, WorkAgentIcon>();
  let ttl = AGENT_ICON_RETRY_MS;
  try {
    if (client.getMode() === "remote-web") {
      const res = await client.chRpc<{ plugins?: CodexHostHarnessPlugin[] }>(
        "codexhost/harness/plugins/list",
        {},
        { signal, timeoutMs: AGENT_ICON_TIMEOUT_MS }
      );
      if (Array.isArray(res?.plugins)) {
        icons = new Map();
        for (const plugin of res.plugins) {
          if (typeof plugin?.id !== "string" || typeof plugin.icon !== "string") continue;
          icons.set(plugin.id, {
            url: plugin.icon,
            ...(isMonochrome(plugin.iconStyle) ? { monochrome: true as const } : {}),
          });
        }
        ttl = AGENT_ICON_TTL_MS;
      }
    }
  } catch {
    // Logos are decoration: sessions still sync without them.
  }
  agentIconCacheByClient.set(client, { expiresAt: Date.now() + ttl, icons });
  return icons;
}

export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "") || "/";
}

function workspaceBasename(workspaceId: string): string {
  if (workspaceId === "/") return "/";
  const base = posix.basename(workspaceId);
  return base || workspaceId;
}

function mapThreadListItem(item: CodexHostThreadListItem): WorkSessionItem | null {
  const threadId = typeof item.threadId === "string" ? item.threadId.trim() : "";
  const rawCwd = typeof item.cwd === "string" ? item.cwd.trim() : "";
  if (!threadId || !rawCwd) return null;

  const workspaceId = normalizeWorkspacePath(rawCwd);
  const harnessId = typeof item.harnessId === "string" && item.harnessId.trim() ? item.harnessId.trim() : undefined;
  const title = item.title?.trim() || `${harnessId ?? "codex"} · ${threadId.slice(0, 8)}`;
  const updatedAt =
    item.recencyAt ?? item.updatedAt ?? item.createdAt ?? new Date(0).toISOString();
  const status: "running" | "idle" =
    item.status === "creating" || item.status === "running" ? "running" : "idle";
  const parentThreadId = typeof item.parentThreadId === "string" ? item.parentThreadId.trim() : "";
  const isSubagent = Boolean(
    parentThreadId &&
      !parentThreadId.startsWith("client:") &&
      !parentThreadId.startsWith("peer:")
  );

  return {
    sessionId: threadId,
    workspaceId,
    title,
    updatedAt,
    status,
    ...(harnessId ? { agentType: harnessId } : {}),
    isSubagent,
  };
}

async function fetchProjectNames(
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    if (client.getMode() === "remote-web") {
      const manifest = await client.get<{ projects?: CodexHostProjectItem[] }>("/api/peer/v1/manifest", {
        signal,
      });
      const projects = Array.isArray(manifest?.projects) ? manifest.projects : [];
      for (const project of projects) {
        const rawPath = project.cwd ?? project.path ?? project.root;
        if (typeof rawPath !== "string" || !rawPath.trim()) continue;
        const workspaceId = normalizeWorkspacePath(rawPath);
        const name = (project.name ?? project.title)?.trim() || workspaceBasename(workspaceId);
        if (!names.has(workspaceId)) {
          names.set(workspaceId, name);
        }
      }
      return names;
    }

    for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
      const offset = page * PROJECT_PAGE_LIMIT;
      const res = await client.post<{
        projects?: CodexHostProjectItem[];
        hasMore?: boolean;
        total?: number;
      }>(
        "/v1/project/list",
        { offset, limit: PROJECT_PAGE_LIMIT },
        { signal }
      );
      const projects = Array.isArray(res?.projects) ? res.projects : [];
      for (const project of projects) {
        const rawPath = project.cwd ?? project.path ?? project.root;
        if (typeof rawPath !== "string" || !rawPath.trim()) continue;
        const workspaceId = normalizeWorkspacePath(rawPath);
        const name = (project.name ?? project.title)?.trim() || workspaceBasename(workspaceId);
        if (!names.has(workspaceId)) {
          names.set(workspaceId, name);
        }
      }
      if (projects.length < PROJECT_PAGE_LIMIT || res?.hasMore === false) {
        break;
      }
    }
  } catch {
    // Degrade gracefully when project discovery is unavailable or unconfigured; active threads still populate scopes.
  }
  return names;
}

async function listThreadsForSync(
  client: CodexHostClient,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ threads?: CodexHostThreadListItem[]; nextCursor?: string | null }> {
  if (client.getMode() === "remote-web") {
    return client.peerDelegation<{ threads?: CodexHostThreadListItem[]; nextCursor?: string | null }>(
      "list",
      payload,
      { signal }
    );
  }
  return client.post<{ threads?: CodexHostThreadListItem[]; nextCursor?: string | null }>(
    "/v1/thread/list",
    payload,
    { signal }
  );
}

async function readThreadForSync<T>(
  client: CodexHostClient,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  if (client.getMode() === "remote-web") {
    return client.peerDelegation<T>("read", payload, { signal });
  }
  return client.post<T>("/v1/thread/read", payload, { signal });
}

async function fetchAndCacheThreadSnapshot(
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<CachedWorkSnapshot> {
  const prefixes = client.getTrackedPathPrefixes();
  const byThreadId = new Map<string, WorkSessionItem>();
  const discoveredWorkspaces = new Set<string>();

  for (const cwdPrefix of prefixes) {
    let cursor: string | undefined;
    for (let pageIndex = 0; pageIndex < MAX_THREAD_PAGES_PER_PREFIX; pageIndex++) {
      const res = await listThreadsForSync(
        client,
        {
          cwdPrefix,
          sort: "recency-desc",
          limit: THREAD_PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
        },
        signal
      );

      const threads = Array.isArray(res?.threads) ? res.threads : [];
      for (const rawThread of threads) {
        const mapped = mapThreadListItem(rawThread);
        if (!mapped) continue;
        discoveredWorkspaces.add(mapped.workspaceId);
        if (!byThreadId.has(mapped.sessionId)) {
          byThreadId.set(mapped.sessionId, mapped);
        }
      }

      if (!res?.nextCursor || threads.length === 0 || byThreadId.size >= MAX_TOTAL_WORK_SESSIONS) {
        break;
      }
      cursor = res.nextCursor;
    }

    if (byThreadId.size >= MAX_TOTAL_WORK_SESSIONS) {
      break;
    }
  }

  const sessions = [...byThreadId.values()]
    .sort((a, b) => {
      const ta = Date.parse(a.updatedAt);
      const tb = Date.parse(b.updatedAt);
      const diff = (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
      return diff !== 0 ? diff : a.sessionId.localeCompare(b.sessionId);
    })
    .slice(0, MAX_TOTAL_WORK_SESSIONS);

  const snapshot: CachedWorkSnapshot = {
    fetchedAt: Date.now(),
    sessions,
    discoveredWorkspaces,
  };
  snapshotCacheByClient.set(client, snapshot);
  return snapshot;
}

async function getSnapshotForSync(
  client: CodexHostClient,
  options: { allowCachedOnZeroOffset: boolean; offset: number; signal?: AbortSignal }
): Promise<CachedWorkSnapshot> {
  const existing = snapshotCacheByClient.get(client);
  const isFresh = existing !== undefined && Date.now() - existing.fetchedAt < WORK_SNAPSHOT_TTL_MS;

  if (options.offset > 0 && existing) {
    return existing;
  }
  if (options.allowCachedOnZeroOffset && isFresh) {
    return existing;
  }
  return fetchAndCacheThreadSnapshot(client, options.signal);
}

export async function runHostWorkScopes(
  _args: Record<string, unknown>,
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<{ workspaces: WorkScopeItem[] }> {
  const excluded = new Set(client.getExcludedWorkspaces().map(normalizeWorkspacePath));

  const [projectNames, snapshot] = await Promise.all([
    fetchProjectNames(client, signal),
    fetchAndCacheThreadSnapshot(client, signal),
  ]);

  const workspaceIds = new Set<string>([
    ...projectNames.keys(),
    ...snapshot.discoveredWorkspaces,
  ]);

  const workspaces: WorkScopeItem[] = [];
  for (const workspaceId of workspaceIds) {
    if (excluded.has(workspaceId)) continue;
    workspaces.push({
      workspaceId,
      name: projectNames.get(workspaceId) ?? workspaceBasename(workspaceId),
    });
  }

  workspaces.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
  return { workspaces };
}

export async function runHostWorkSessions(
  args: Record<string, unknown>,
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<{ sessions: WorkSessionItem[]; hasMore: boolean; agentIcons?: Record<string, WorkAgentIcon> }> {
  const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : 100;
  const limit = Math.max(1, Math.min(Math.floor(rawLimit), 100));
  const rawOffset = typeof args.offset === "number" && Number.isFinite(args.offset) ? args.offset : 0;
  const offset = Math.max(0, Math.floor(rawOffset));

  const snapshot = await getSnapshotForSync(client, {
    allowCachedOnZeroOffset: true,
    offset,
    signal,
  });

  const excluded = new Set(client.getExcludedWorkspaces().map(normalizeWorkspacePath));
  const eligible = excluded.size > 0
    ? snapshot.sessions.filter((s) => !excluded.has(s.workspaceId))
    : snapshot.sessions;

  const slice = eligible.slice(offset, offset + limit);
  // One entry per agent type on this page, so a logo is never repeated per session.
  const catalog = slice.some((s) => s.agentType) ? await getAgentIcons(client, signal) : undefined;
  const agentIcons = Object.fromEntries(
    slice.flatMap((s) => {
      const icon = s.agentType ? catalog?.get(s.agentType) : undefined;
      return icon ? [[s.agentType!, icon] as const] : [];
    })
  );
  return {
    sessions: slice,
    hasMore: offset + limit < eligible.length,
    ...(Object.keys(agentIcons).length > 0 ? { agentIcons } : {}),
  };
}

export async function runHostWorkQuestions(
  args: Record<string, unknown>,
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<{ questions: WorkQuestionItem[] }> {
  const threadId = String(args.threadId ?? "").trim();
  const res = await readThreadForSync<{ pendingQuestions?: CodexHostPendingQuestion[] }>(
    client,
    { threadId, view: "result" },
    signal
  );

  const pending = Array.isArray(res?.pendingQuestions) ? res.pendingQuestions : [];
  const questions: WorkQuestionItem[] = [];
  const seen = new Set<string>();
  for (const item of pending) {
    const callId = typeof item?.interactionId === "string" ? item.interactionId.trim() : "";
    if (!callId || seen.has(callId)) continue;
    seen.add(callId);
    questions.push({ callId, state: "open" });
  }
  return { questions };
}

function normalizeMessageRole(role: unknown): "user" | "assistant" | null {
  if (role === "user") return "user";
  if (role === "agent" || role === "assistant") return "assistant";
  return null;
}

export async function runHostWorkHistory(
  args: Record<string, unknown>,
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<{ messages: WorkHistoryMessage[] }> {
  const threadId = String(args.threadId ?? "").trim();
  const rawLimit =
    typeof args.limit === "number" && Number.isFinite(args.limit)
      ? args.limit
      : DEFAULT_HISTORY_LIMIT;
  const limit = Math.max(1, Math.min(Math.floor(rawLimit), MAX_HISTORY_LIMIT));

  const res = await readThreadForSync<{
    turns?: CodexHostTurn[];
    messages?: CodexHostTurnMessage[];
  }>(client, { threadId, view: "messages" }, signal);

  const flattened: WorkHistoryMessage[] = [];
  if (Array.isArray(res?.turns)) {
    const indexedTurns = res.turns.map((turn, index) => ({ turn, index }));
    indexedTurns.sort((a, b) => {
      const na = typeof a.turn.turnNumber === "number" ? a.turn.turnNumber : a.index;
      const nb = typeof b.turn.turnNumber === "number" ? b.turn.turnNumber : b.index;
      return na !== nb ? na - nb : a.index - b.index;
    });
    for (const { turn } of indexedTurns) {
      const msgs = Array.isArray(turn?.messages) ? turn.messages : [];
      for (const msg of msgs) {
        const role = normalizeMessageRole(msg?.role);
        const text = typeof msg?.text === "string" ? msg.text.trim() : "";
        if (role && text) {
          flattened.push({ role, text });
        }
      }
    }
  } else if (Array.isArray(res?.messages)) {
    for (const msg of res.messages) {
      const role = normalizeMessageRole(msg?.role);
      const text = typeof msg?.text === "string" ? msg.text.trim() : "";
      if (role && text) {
        flattened.push({ role, text });
      }
    }
  }

  return {
    messages: flattened.slice(-limit),
  };
}

export const hostWorkTools: CodexHostToolDefinition[] = [
  {
    name: "_host_work_scopes",
    description: "Host-only adapter returning tracked CodexHost workspace scopes.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: HOST_READ_ANNOTATIONS,
    _meta: HOST_ONLY_META,
    run: runHostWorkScopes,
  },
  {
    name: "_host_work_sessions",
    description: "Host-only adapter returning paginated CodexHost thread sessions.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: HOST_READ_ANNOTATIONS,
    _meta: HOST_ONLY_META,
    run: runHostWorkSessions,
  },
  {
    name: "_host_work_questions",
    description: "Host-only adapter returning open pending questions for a CodexHost thread.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["threadId"],
      properties: {
        threadId: { type: "string", minLength: 1 },
      },
    },
    annotations: HOST_READ_ANNOTATIONS,
    _meta: HOST_ONLY_META,
    run: runHostWorkQuestions,
  },
  {
    name: "_host_work_history",
    description: "Host-only adapter returning flattened recent turn messages for a CodexHost thread.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["threadId"],
      properties: {
        threadId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
    annotations: HOST_READ_ANNOTATIONS,
    _meta: HOST_ONLY_META,
    run: runHostWorkHistory,
  },
];
