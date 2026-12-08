import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import { CodexHostError, DEFAULT_REQUEST_TIMEOUT_MS, sanitizeSecrets, type CodexHostClient } from "./client";
import { parseChCursor, pollRemoteWebEvents } from "./events-adapter";
import { resolveThreadRef } from "./thread-ref";
import type { CodexHostToolAnnotations, CodexHostToolDefinition } from "./types";

const READ_ANNOTATIONS: CodexHostToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const WRITE_ANNOTATIONS: CodexHostToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const DESTRUCTIVE_ANNOTATIONS: CodexHostToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

export const DEFAULT_THREAD_LIST_LIMIT = 25;
export const DEFAULT_THREAD_LIST_SORT = "created-desc";
export const DEFAULT_THREAD_WAIT_TIMEOUT_MS = 30_000;
export const MAX_THREAD_WAIT_TIMEOUT_MS = 60_000;
export const DEFAULT_WATCH_TIMEOUT_MS = 29 * 60_000;
export const DEFAULT_FILE_CHUNK_LIMIT = 262_144;
export const MAX_FILE_CHUNK_LIMIT = 1_048_576;
export const MAX_READ_TURNS_RANGE = 50;

interface RemotePeerManifest {
  version?: string;
  epoch?: string;
  platform?: string;
  hostname?: string;
  homeDir?: string;
  nodeId?: string;
  peerNodes?: Record<string, string>;
  shareOrigins?: Array<{ origin: string; kind: string }>;
  projects?: Array<{ id?: string; name?: string; path?: string; threadIds?: string[] }>;
  capabilities?: Record<string, number>;
}

function pickDefined(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out;
}

function validateWatchCombination(watch: unknown, watchTimeoutMs: unknown): void {
  if (watch === false && watchTimeoutMs !== undefined) {
    throw new CodexHostError(
      "VALIDATION_ERROR",
      "watchTimeoutMs cannot be specified when watch is false."
    );
  }
}

function validateTurnRangeOptions(view: unknown, from: unknown, to: unknown): void {
  const effectiveView = view ?? "result";
  if ((from !== undefined || to !== undefined) && effectiveView !== "messages") {
    throw new CodexHostError(
      "VALIDATION_ERROR",
      "from and to require view='messages'."
    );
  }
  if (typeof from === "number" && typeof to === "number") {
    if (to < from) {
      throw new CodexHostError("VALIDATION_ERROR", "to must be greater than or equal to from.");
    }
    if (to - from + 1 > MAX_READ_TURNS_RANGE) {
      throw new CodexHostError(
        "VALIDATION_ERROR",
        `Turn range (to - from + 1) must be at most ${MAX_READ_TURNS_RANGE}.`
      );
    }
  }
}

function assertLocalHostInRemoteWeb(hostId: string | undefined): void {
  if (hostId && hostId !== "local") {
    throw new CodexHostError(
      "FORBIDDEN",
      `Nested remote peer delegation to '${hostId}' is not allowed in Remote Web mode (hop limit 1). Connect directly to that host's login link or use External Client mode.`
    );
  }
}

function isSettledThreadSnapshot(snapshot: unknown): boolean {
  if (!snapshot || typeof snapshot !== "object") return true;
  const obj = snapshot as Record<string, unknown>;
  const pending = Array.isArray(obj.pendingQuestions) ? obj.pendingQuestions : [];
  if (pending.length > 0) return true;
  const status = typeof obj.status === "string" ? obj.status : "";
  return status !== "creating" && status !== "running";
}

async function waitRemoteThread(
  client: CodexHostClient,
  readPayload: Record<string, unknown>,
  threadId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<unknown> {
  const initial = await client.peerDelegation<Record<string, unknown>>("read", readPayload, { signal });
  if (isSettledThreadSnapshot(initial)) {
    return { ...initial, timedOut: false };
  }

  const deadline = Date.now() + timeoutMs;
  let baselineCursor = (
    await pollRemoteWebEvents(client, {
      after: null,
      timeoutMs: Math.min(5_000, timeoutMs),
      limit: 1,
      baselineOnly: true,
      signal,
    })
  ).cursor;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    const currentCursor = parseChCursor(baselineCursor);
    const pollRes = await pollRemoteWebEvents(client, {
      after: currentCursor,
      timeoutMs: Math.min(remaining, 15_000),
      limit: 50,
      signal,
      stopOnWireEvent: (ev) => ev.type === "changed" && ev.threadId === threadId,
    });
    if (pollRes.cursor) {
      baselineCursor = pollRes.cursor;
    }

    const latest = await client.peerDelegation<Record<string, unknown>>("read", readPayload, { signal });
    if (isSettledThreadSnapshot(latest)) {
      return { ...latest, timedOut: false };
    }
  }

  const finalSnapshot = await client.peerDelegation<Record<string, unknown>>("read", readPayload, { signal });
  return { ...finalSnapshot, timedOut: !isSettledThreadSnapshot(finalSnapshot) };
}

async function readRemoteThreadBinaryChunk(
  client: CodexHostClient,
  threadId: string,
  filePath: string,
  offset: number,
  limit: number,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ threadId, path: filePath });
  const endpoint = `/api/peer/v1/workspace-files/download?${params.toString()}`;
  const { response, config } = await client.fetchRaw(
    endpoint,
    {
      method: "GET",
      headers: {
        Accept: "application/octet-stream",
      },
    },
    { signal }
  );

  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    const safe = sanitizeSecrets(raw, config.token).slice(0, 300).trim();
    const code =
      response.status === 404
        ? "NOT_FOUND"
        : response.status === 401
          ? "UNAUTHORIZED"
          : response.status === 403
            ? "FORBIDDEN"
            : "UPSTREAM_ERROR";
    throw new CodexHostError(
      code,
      safe || `Failed to download workspace file '${filePath}' (HTTP ${response.status}).`,
      response.status,
      undefined,
      endpoint
    );
  }

  const full = new Uint8Array(await response.arrayBuffer());
  const totalSize = full.byteLength;
  const start = Math.min(offset, totalSize);
  const end = Math.min(start + limit, totalSize);
  const chunk = full.subarray(start, end);
  const eof = end >= totalSize;
  const revision = response.headers.get("etag") ?? `size:${totalSize}`;

  return {
    path: filePath,
    offset: start,
    nextOffset: end,
    eof,
    size: totalSize,
    bytes: chunk.byteLength,
    encoding: "base64",
    data: Buffer.from(chunk).toString("base64"),
    revision,
  };
}

export const botTools: CodexHostToolDefinition[] = [
  {
    name: "host_list",
    description:
      "List available CodexHost hosts (connected host and paired remote peers) with online status, delegation capability, and workspace paths.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: READ_ANNOTATIONS,
    run: async (_args, client, signal) => {
      if (client.getMode() === "remote-web") {
        const manifest = await client.get<RemotePeerManifest>("/api/peer/v1/manifest", { signal });
        return {
          mode: "remote-web",
          hosts: [
            {
              hostId: "local",
              ...(manifest.nodeId ? { nodeId: manifest.nodeId } : {}),
              displayName: manifest.hostname ?? "CodexHost",
              online: true,
              state: "online",
              delegation: manifest.capabilities?.delegation === 1,
              projects: (manifest.projects ?? []).map((p) => ({
                id: p.id ?? p.path ?? "",
                name: p.name ?? p.path ?? "",
                path: p.path ?? "",
              })),
              ...(manifest.platform ? { platform: manifest.platform } : {}),
              ...(manifest.hostname ? { hostname: manifest.hostname } : {}),
              ...(manifest.homeDir ? { homeDir: manifest.homeDir } : {}),
            },
          ],
          ...(manifest.peerNodes ? { peerNodes: manifest.peerNodes } : {}),
          ...(manifest.shareOrigins ? { shareOrigins: manifest.shareOrigins } : {}),
        };
      }
      return client.post("/v1/host/list", {}, { signal });
    },
  },
  {
    name: "host_info",
    description: "Inspect CodexHost host identity, platform, capabilities, and status.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        refresh: { type: "boolean", description: "Refresh cached host capabilities." },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        const manifest = await client.get<RemotePeerManifest>("/api/peer/v1/manifest", { signal });
        return {
          mode: "remote-web",
          ...manifest,
        };
      }
      return client.post("/v1/host/info", pickDefined(args, ["refresh"]), { signal });
    },
  },
  {
    name: "project_list",
    description: "List projects/repositories registered or discovered on CodexHost.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Filter projects by name or path substring." },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        refresh: { type: "boolean" },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        const manifest = await client.get<RemotePeerManifest>("/api/peer/v1/manifest", { signal });
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const offset = typeof args.offset === "number" ? args.offset : 0;
        const limit = typeof args.limit === "number" ? args.limit : 50;
        const allProjects = (manifest.projects ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          path: p.path,
          cwd: p.path,
          threadCount: Array.isArray(p.threadIds) ? p.threadIds.length : 0,
        }));
        const filtered = query
          ? allProjects.filter(
              (p) =>
                (p.name ?? "").toLowerCase().includes(query) ||
                (p.path ?? "").toLowerCase().includes(query)
            )
          : allProjects;
        const page = filtered.slice(offset, offset + limit);
        return {
          projects: page,
          total: filtered.length,
          offset,
          limit,
          hasMore: offset + page.length < filtered.length,
        };
      }
      return client.post("/v1/project/list", pickDefined(args, ["query", "offset", "limit", "refresh"]), { signal });
    },
  },
  {
    name: "harness_list",
    description: "List coding harnesses (e.g. codex, claude-code, antigravity, grok, pi, opencode) available on a host.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        hostId: { type: "string", minLength: 1 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(typeof args.hostId === "string" ? args.hostId : undefined);
        return client.peerDelegation("listHarnesses", {}, { signal });
      }
      return client.post("/v1/harness/list", pickDefined(args, ["hostId"]), { signal });
    },
  },
  {
    name: "harness_inspect",
    description: "Inspect a specific harness's models, thinking options, and capabilities.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["harnessId"],
      properties: {
        hostId: { type: "string", minLength: 1 },
        harnessId: { type: "string", minLength: 1 },
        cwd: { type: "string", minLength: 1 },
        refresh: { type: "boolean" },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(typeof args.hostId === "string" ? args.hostId : undefined);
        return client.peerDelegation("inspect", pickDefined(args, ["harnessId", "cwd", "refresh"]), { signal });
      }
      return client.post("/v1/harness/inspect", pickDefined(args, ["hostId", "harnessId", "cwd", "refresh"]), {
        signal,
      });
    },
  },
  {
    name: "delegate_start",
    description:
      "Start a new delegated coding thread on CodexHost. Supply harnessId and/or roleSlug plus task. Pass worktree as a new Git branch name to create an isolated checkout.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task"],
      properties: {
        hostId: { type: "string", minLength: 1 },
        harnessId: { type: "string", minLength: 1 },
        roleSlug: { type: "string", minLength: 1, description: "Optional custom Agent Role slug (may omit harnessId)." },
        task: { type: "string", minLength: 1 },
        taskName: { type: "string", minLength: 1 },
        cwd: { type: "string", minLength: 1, description: "Absolute workspace path (required in Remote Web mode or with worktree/remote hostId)." },
        parentThread: { type: "string", minLength: 1 },
        model: { type: ["string", "object"], description: "Model id string (from harness_inspect) or model object." },
        thinking: { type: "string", minLength: 1 },
        worktree: { type: "string", minLength: 1, description: "New Git branch name to create an isolated worktree checkout." },
        base: { type: "string", minLength: 1, description: "Git base ref for worktree (requires worktree)." },
        refs: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "Absolute URIs referencing where the work originated.",
        },
        watch: { type: "boolean" },
        watchTimeoutMs: { type: "integer", minimum: 1, maximum: 86_400_000 },
        requestId: { type: "string", minLength: 1 },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (args.harnessId === undefined && args.roleSlug === undefined) {
        throw new CodexHostError(
          "VALIDATION_ERROR",
          "Either harnessId or roleSlug must be provided to delegate_start."
        );
      }
      validateWatchCombination(args.watch, args.watchTimeoutMs);
      if (args.base !== undefined && args.worktree === undefined) {
        throw new CodexHostError(
          "VALIDATION_ERROR",
          "base cannot be specified without a worktree branch name."
        );
      }

      const normalizedModel =
        typeof args.model === "string" && args.model.trim()
          ? { id: args.model.trim() }
          : args.model;

      const payload: Record<string, unknown> = pickDefined(args, [
        "hostId",
        "harnessId",
        "roleSlug",
        "task",
        "taskName",
        "cwd",
        "worktree",
        "base",
        "refs",
        "requestId",
      ]);

      if (normalizedModel !== undefined) {
        payload.model = normalizedModel;
      }
      if (args.thinking !== undefined) {
        payload.thinkingOptionId = args.thinking;
      }

      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(typeof payload.hostId === "string" ? payload.hostId : undefined);
        delete payload.hostId;
        if (typeof payload.cwd !== "string" || !payload.cwd.trim()) {
          throw new CodexHostError(
            "VALIDATION_ERROR",
            "cwd (absolute workspace path) is required for delegate_start in Remote Web mode. Call project_list first to discover workspace paths."
          );
        }
        return client.peerDelegation("start", payload, { signal });
      }

      if (args.watch !== undefined) payload.watch = args.watch;
      if (args.watchTimeoutMs !== undefined) payload.watchTimeoutMs = args.watchTimeoutMs;
      if (args.parentThread !== undefined) {
        const parentRef = resolveThreadRef(args.parentThread, args.hostId);
        payload.parentThreadId = parentRef.threadId;
        if (parentRef.hostId && payload.hostId === undefined) {
          payload.hostId = parentRef.hostId;
        }
      }

      return client.post("/v1/delegate/start", payload, { signal });
    },
  },
  {
    name: "thread_list",
    description: "List CodexHost threads filtered by host, cwd, cwdPrefix, parent, client, or ref.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        hostId: { type: "string", minLength: 1 },
        cwd: { type: "string", minLength: 1 },
        cwdPrefix: { type: "string", minLength: 1 },
        parent: { type: "string", minLength: 1 },
        client: { type: "string", minLength: 1, description: "Filter by initiating client name." },
        ref: { type: "string", minLength: 1, description: "Filter by reference URI." },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        cursor: { type: "string" },
        sort: {
          type: "string",
          enum: [
            "created-asc",
            "created-desc",
            "updated-asc",
            "updated-desc",
            "recency-asc",
            "recency-desc",
          ],
        },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const payload: Record<string, unknown> = pickDefined(args, [
        "hostId",
        "cwd",
        "cwdPrefix",
        "client",
        "ref",
        "cursor",
      ]);
      payload.limit = args.limit ?? DEFAULT_THREAD_LIST_LIMIT;
      payload.sort = args.sort ?? DEFAULT_THREAD_LIST_SORT;
      if (args.parent !== undefined) {
        const parentRef = resolveThreadRef(args.parent, args.hostId);
        payload.parentThreadId = parentRef.threadId;
        if (parentRef.hostId && payload.hostId === undefined) {
          payload.hostId = parentRef.hostId;
        }
      }

      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(typeof payload.hostId === "string" ? payload.hostId : undefined);
        delete payload.hostId;
        return client.peerDelegation("list", payload, { signal });
      }
      return client.post("/v1/thread/list", payload, { signal });
    },
  },
  {
    name: "thread_read",
    description:
      "Read a CodexHost thread snapshot (view='result' for status/summary/pendingQuestions or view='messages' with optional inclusive 1-based from/to turn range, max 50 turns).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        view: { type: "string", enum: ["result", "messages"] },
        from: { type: "integer", minimum: 1, description: "First absolute turn number, inclusive (requires view='messages')." },
        to: { type: "integer", minimum: 1, description: "Last absolute turn number, inclusive (requires view='messages')." },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      validateTurnRangeOptions(args.view, args.from, args.to);
      const ref = resolveThreadRef(args.thread, args.hostId);
      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        view: args.view ?? "result",
        ...pickDefined(args, ["from", "to"]),
      };

      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        return client.peerDelegation("read", payload, { signal });
      }
      if (ref.hostId) payload.hostId = ref.hostId;
      return client.post("/v1/thread/read", payload, { signal });
    },
  },
  {
    name: "thread_wait",
    description: "Wait briefly (up to 60s) for a CodexHost thread to settle or pause for input.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        timeoutMs: { type: "integer", minimum: 1, maximum: MAX_THREAD_WAIT_TIMEOUT_MS },
        view: { type: "string", enum: ["result", "messages"] },
        from: { type: "integer", minimum: 1 },
        to: { type: "integer", minimum: 1 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      validateTurnRangeOptions(args.view, args.from, args.to);
      const ref = resolveThreadRef(args.thread, args.hostId);
      const timeoutMs =
        typeof args.timeoutMs === "number" ? args.timeoutMs : DEFAULT_THREAD_WAIT_TIMEOUT_MS;

      const basePayload: Record<string, unknown> = {
        threadId: ref.threadId,
        view: args.view ?? "result",
        ...pickDefined(args, ["from", "to"]),
      };

      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        return waitRemoteThread(client, basePayload, ref.threadId, timeoutMs, signal);
      }

      const payload: Record<string, unknown> = {
        ...basePayload,
        ...(ref.hostId ? { hostId: ref.hostId } : {}),
        timeoutMs,
      };
      return client.post("/v1/thread/wait", payload, {
        signal,
        timeoutMs: Math.max(DEFAULT_REQUEST_TIMEOUT_MS, timeoutMs + 5_000),
      });
    },
  },
  {
    name: "thread_send",
    description:
      "Send a follow-up message to a CodexHost thread (optionally with mutually exclusive steer, interrupt, or mailbox).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread", "message"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        message: { type: "string", minLength: 1 },
        steer: { type: "boolean" },
        interrupt: { type: "boolean" },
        mailbox: { type: "boolean" },
        watch: { type: "boolean" },
        watchTimeoutMs: { type: "integer", minimum: 1, maximum: 86_400_000 },
        requestId: { type: "string", minLength: 1 },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      validateWatchCombination(args.watch, args.watchTimeoutMs);
      const modeFlags = [args.steer === true, args.interrupt === true, args.mailbox === true].filter(Boolean);
      if (modeFlags.length > 1) {
        throw new CodexHostError(
          "VALIDATION_ERROR",
          "steer, interrupt, and mailbox are mutually exclusive; specify at most one."
        );
      }

      const ref = resolveThreadRef(args.thread, args.hostId);
      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        ...pickDefined(args, ["message", "steer", "interrupt", "mailbox", "requestId"]),
      };

      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        return client.peerDelegation("send", payload, { signal });
      }

      if (ref.hostId) payload.hostId = ref.hostId;
      if (args.watch !== undefined) payload.watch = args.watch;
      if (args.watchTimeoutMs !== undefined) payload.watchTimeoutMs = args.watchTimeoutMs;
      return client.post("/v1/thread/send", payload, { signal });
    },
  },
  {
    name: "thread_answer",
    description: "Submit an answer to a pending user interaction / question on a CodexHost thread.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread", "interactionId", "result"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        interactionId: { type: "string", minLength: 1 },
        result: {},
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const ref = resolveThreadRef(args.thread, args.hostId);
      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        interactionId: args.interactionId,
        result: args.result,
      };
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        return client.peerDelegation("answer", payload, { signal });
      }
      if (ref.hostId) payload.hostId = ref.hostId;
      return client.post("/v1/thread/answer", payload, { signal });
    },
  },
  {
    name: "thread_cancel",
    description: "Cancel an active turn on a CodexHost thread.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
      },
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const ref = resolveThreadRef(args.thread, args.hostId);
      const payload: Record<string, unknown> = { threadId: ref.threadId };
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        return client.peerDelegation("cancel", payload, { signal });
      }
      if (ref.hostId) payload.hostId = ref.hostId;
      return client.post("/v1/thread/cancel", payload, { signal });
    },
  },
  {
    name: "thread_file_read",
    description:
      "Read a binary/result file inside a CodexHost thread's workspace in base64 chunks (up to 1 MiB per chunk).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread", "path"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        path: { type: "string", minLength: 1 },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: MAX_FILE_CHUNK_LIMIT },
        revision: { type: "string", minLength: 1 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const ref = resolveThreadRef(args.thread, args.hostId);
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        const offset = typeof args.offset === "number" ? args.offset : 0;
        const limit = typeof args.limit === "number" ? args.limit : DEFAULT_FILE_CHUNK_LIMIT;
        return readRemoteThreadBinaryChunk(client, ref.threadId, String(args.path), offset, limit, signal);
      }

      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        ...(ref.hostId ? { hostId: ref.hostId } : {}),
        ...pickDefined(args, ["path", "offset", "limit", "revision"]),
      };
      return client.post("/v1/thread/file", payload, { signal });
    },
  },
  {
    name: "thread_export",
    description:
      "Export a CodexHost thread transcript JSON to an output path on the CodexHost machine (External Client mode only).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        out: { type: "string", minLength: 1 },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        throw new CodexHostError(
          "UNSUPPORTED",
          "thread_export is only available in External Client mode. In Remote Web mode, use thread_read(view='messages') to inspect transcript turns."
        );
      }
      const ref = resolveThreadRef(args.thread, args.hostId);
      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        ...(ref.hostId ? { hostId: ref.hostId } : {}),
        ...pickDefined(args, ["out"]),
      };
      return client.post("/v1/thread/export", payload, { signal });
    },
  },
  {
    name: "thread_watch",
    description:
      "Watch a CodexHost thread for completion/question events (in Remote Web mode, events already stream automatically via /api/ch/v1/events).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        hostId: { type: "string", minLength: 1 },
        timeoutMs: { type: "integer", minimum: 1, maximum: 86_400_000 },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const ref = resolveThreadRef(args.thread, args.hostId);
      if (client.getMode() === "remote-web") {
        assertLocalHostInRemoteWeb(ref.hostId);
        await client.peerDelegation("read", { threadId: ref.threadId, view: "result" }, { signal });
        return {
          watched: true,
          mode: "remote-web",
          threadId: ref.threadId,
          note: "Remote Web mode automatically streams thread events via /api/ch/v1/events without per-thread watch registration.",
        };
      }
      const payload: Record<string, unknown> = {
        threadId: ref.threadId,
        ...(ref.hostId ? { hostId: ref.hostId } : {}),
        timeoutMs: args.timeoutMs ?? DEFAULT_WATCH_TIMEOUT_MS,
      };
      return client.post("/v1/thread/watch", payload, { signal });
    },
  },
  {
    name: "thread_unwatch",
    description: "Remove this client's watches, or only the watch for the given thread.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        thread: { type: "string", minLength: 1 },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        return { removed: 0, inFlight: [], mode: "remote-web" };
      }
      const payload: Record<string, unknown> = {};
      if (args.thread !== undefined) {
        const ref = resolveThreadRef(args.thread);
        payload.threadId = ref.threadId;
        if (ref.hostId) payload.hostId = ref.hostId;
      }
      return client.post("/v1/thread/unwatch", payload, { signal });
    },
  },
  {
    name: "thread_watches",
    description: "List active thread watches registered for this client.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: READ_ANNOTATIONS,
    run: async (_args, client, signal) => {
      if (client.getMode() === "remote-web") {
        return { watches: [], mode: "remote-web" };
      }
      return client.post("/v1/thread/watches", {}, { signal });
    },
  },
  {
    name: "events_poll",
    description: "Poll CodexHost events manually for diagnostics or direct inspection.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        after: { type: ["integer", "string"], description: "Numeric cursor (External Client) or 'ch:<epoch>:<seq>' cursor (Remote Web)." },
        timeoutMs: { type: "integer", minimum: 0, maximum: 60_000 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : 0;
      const limit = typeof args.limit === "number" ? args.limit : 50;

      if (client.getMode() === "remote-web") {
        const chCursor = parseChCursor(args.after);
        const res = await pollRemoteWebEvents(client, {
          after: chCursor,
          timeoutMs,
          limit,
          baselineOnly: chCursor === null && timeoutMs === 0,
          signal,
        });
        return {
          mode: "remote-web",
          events: res.events,
          cursor: res.cursor,
        };
      }

      if (args.after !== undefined && (typeof args.after !== "number" || !Number.isInteger(args.after) || args.after < 0)) {
        throw new CodexHostError("VALIDATION_ERROR", "after must be a non-negative integer in External Client mode.");
      }

      return client.post(
        "/v1/events/poll",
        pickDefined(args, ["after", "timeoutMs", "limit"]),
        {
          signal,
          ...(timeoutMs > 0
            ? { timeoutMs: Math.max(DEFAULT_REQUEST_TIMEOUT_MS, timeoutMs + 5_000) }
            : {}),
        }
      );
    },
  },

  // --- New tools aligned with latest BytePioneer-AI/codex-host (Group Chat, Roles, Workspace Files) ---

  {
    name: "group_list",
    description: "List multi-harness Group Chat rooms configured in CodexHost.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        thread: { type: "string", minLength: 1, description: "Optional thread id filter (External Client mode)." },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        return client.chRpc("codexhost/groups/list", {}, { signal });
      }
      const payload: Record<string, unknown> = {};
      if (args.thread !== undefined) {
        payload.threadId = resolveThreadRef(args.thread).threadId;
      }
      return client.post("/v1/group/list", payload, { signal });
    },
  },
  {
    name: "group_read",
    description: "Read messages from a CodexHost Group Chat room.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["roomId"],
      properties: {
        roomId: { type: "string", minLength: 1 },
        fromSeq: { type: "integer", minimum: 1 },
        toSeq: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const payload = pickDefined(args, ["roomId", "fromSeq", "toSeq", "limit"]);
      if (client.getMode() === "remote-web") {
        return client.chRpc("codexhost/groups/messages/read", payload, { signal });
      }
      return client.post("/v1/group/read", payload, { signal });
    },
  },
  {
    name: "group_post",
    description: "Post a message to a CodexHost Group Chat room (optionally targeting specific members or posting a notice).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["roomId", "content"],
      properties: {
        roomId: { type: "string", minLength: 1 },
        content: { type: "string", minLength: 1, maxLength: 64_000 },
        handles: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "Target member handles without leading '@' (External Client mode).",
        },
        targetMemberIds: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "Target member IDs (Remote Web mode).",
        },
        mentionAll: { type: "boolean", description: "Mention all members (Remote Web mode)." },
        replyToSeq: { type: "integer", minimum: 1, description: "Optional sequence number to reply to (Remote Web mode)." },
        notice: { type: "boolean", description: "Post as a room notice (cannot be combined with targets)." },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const hasTargets =
        (Array.isArray(args.handles) && args.handles.length > 0) ||
        (Array.isArray(args.targetMemberIds) && args.targetMemberIds.length > 0) ||
        args.mentionAll === true;
      if (args.notice === true && hasTargets) {
        throw new CodexHostError(
          "VALIDATION_ERROR",
          "notice cannot be combined with handles, targetMemberIds, or mentionAll."
        );
      }

      if (client.getMode() === "remote-web") {
        return client.chRpc(
          "codexhost/groups/messages/post",
          pickDefined(args, ["roomId", "content", "targetMemberIds", "mentionAll", "replyToSeq", "notice"]),
          { signal }
        );
      }
      const handles = Array.isArray(args.handles)
        ? args.handles.map((h) => String(h).replace(/^@/, "").toLowerCase())
        : [];
      return client.post(
        "/v1/group/post",
        {
          roomId: args.roomId,
          content: args.content,
          handles,
          ...(args.notice === true ? { notice: true } : {}),
        },
        { signal }
      );
    },
  },
  {
    name: "group_memory_read",
    description: "Read the shared memory document of a CodexHost Group Chat room.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["roomId"],
      properties: {
        roomId: { type: "string", minLength: 1 },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() === "remote-web") {
        return client.chRpc("codexhost/groups/memory/read", { roomId: args.roomId }, { signal });
      }
      return client.post("/v1/group/memory/read", { roomId: args.roomId }, { signal });
    },
  },
  {
    name: "group_memory_update",
    description: "Update (or clear with empty string) the shared memory document of a CodexHost Group Chat room.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["roomId", "content"],
      properties: {
        roomId: { type: "string", minLength: 1 },
        content: { type: "string", description: "New shared memory content; pass empty string to clear." },
        expectedVersion: { type: "integer", minimum: 0, description: "Optional optimistic concurrency version." },
      },
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const payload = pickDefined(args, ["roomId", "content", "expectedVersion"]);
      if (client.getMode() === "remote-web") {
        return client.chRpc("codexhost/groups/memory/update", payload, { signal });
      }
      return client.post("/v1/group/memory/update", payload, { signal });
    },
  },
  {
    name: "role_list",
    description: "List custom Agent Roles configured on CodexHost (Remote Web login-link mode).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: READ_ANNOTATIONS,
    run: async (_args, client, signal) => {
      if (client.getMode() !== "remote-web") {
        throw new CodexHostError(
          "UNSUPPORTED",
          "role_list requires Remote Web mode (configure CODEXHOST_LOGIN_LINK from CodexHost Settings -> Remote Access)."
        );
      }
      return client.chRpc("codexhost/roles/list", {}, { signal });
    },
  },
  {
    name: "workspace_files_list",
    description:
      "List a directory or search files inside a CodexHost thread's workspace (Remote Web login-link mode).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread"],
      properties: {
        thread: { type: "string", minLength: 1 },
        path: { type: "string", description: "Relative directory path inside the workspace (default '.')." },
        query: { type: "string", maxLength: 512, description: "Optional filename search query across the workspace." },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() !== "remote-web") {
        throw new CodexHostError(
          "UNSUPPORTED",
          "workspace_files_list requires Remote Web mode (configure CODEXHOST_LOGIN_LINK from CodexHost Settings -> Remote Access)."
        );
      }
      const ref = resolveThreadRef(args.thread);
      assertLocalHostInRemoteWeb(ref.hostId);
      if (typeof args.query === "string" && args.query.trim()) {
        const params = new URLSearchParams({ threadId: ref.threadId, q: args.query.trim() });
        return client.get(`/api/peer/v1/workspace-files/search?${params.toString()}`, { signal });
      }
      return client.workspaceFilesRpc(
        "workspaceFiles/list",
        ref.threadId,
        { path: typeof args.path === "string" && args.path.trim() ? args.path.trim() : "." },
        { signal }
      );
    },
  },
  {
    name: "workspace_file_read",
    description:
      "Read UTF-8 text lines from any file inside a CodexHost thread's workspace (Remote Web login-link mode).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["thread", "path"],
      properties: {
        thread: { type: "string", minLength: 1 },
        path: { type: "string", minLength: 1, description: "Relative path to the file inside the workspace." },
        offset: { type: "integer", minimum: 1, description: "1-based starting line number (default 1)." },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Maximum number of lines to return." },
      },
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (client.getMode() !== "remote-web") {
        throw new CodexHostError(
          "UNSUPPORTED",
          "workspace_file_read requires Remote Web mode (configure CODEXHOST_LOGIN_LINK). In External Client mode, use thread_file_read."
        );
      }
      const ref = resolveThreadRef(args.thread);
      assertLocalHostInRemoteWeb(ref.hostId);
      const range = pickDefined(args, ["offset", "limit"]);
      return client.workspaceFilesRpc(
        "workspaceFiles/read",
        ref.threadId,
        {
          path: args.path,
          ...(Object.keys(range).length > 0 ? { range } : {}),
        },
        { signal }
      );
    },
  },
];

const botToolValidators = new Map(
  botTools.map((tool) => [tool.name, createToolValidator(tool.inputSchema)])
);
const botToolsByName = new Map(botTools.map((tool) => [tool.name, tool]));

export async function invokeBotToolForTest(
  name: string,
  args: unknown,
  client: Parameters<CodexHostToolDefinition["run"]>[1],
  signal?: AbortSignal
): Promise<unknown> {
  const tool = botToolsByName.get(name);
  if (!tool) {
    throw new CodexHostError("VALIDATION_ERROR", `Unknown tool: ${name}`);
  }
  const payload = args === undefined || args === null ? {} : args;
  const validation = botToolValidators.get(name)!(payload);
  if (!validation.valid) {
    throw new CodexHostError(
      "VALIDATION_ERROR",
      `Invalid tool arguments for ${name}: ${validation.errorMessage}`
    );
  }
  return tool.run(payload as Record<string, unknown>, client, signal);
}
