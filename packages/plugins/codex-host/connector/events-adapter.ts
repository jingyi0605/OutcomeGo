import {
  CodexHostError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  sanitizeSecrets,
  type CodexHostClient,
} from "./client";
import type { CodexHostToolDefinition } from "./types";

export const MAX_LONG_POLL_MS = 25_000;
export const DEFAULT_LONG_POLL_SECONDS = 20;
export const EVENTS_POLL_LIMIT = 50;
export const BASELINE_PAGE_LIMIT = 100;
export const MAX_BASELINE_PAGES = 20;
const STREAM_COALESCE_MS = 40;

export interface CodexHostClientEvent {
  id: number | string;
  threadId: string;
  outcome: string;
  time?: string;
  harnessId?: string;
  hostId?: string;
  deepLink?: string;
  note?: string;
  interactionId?: string;
}

export interface CodexHostEventsPollResponse {
  events?: CodexHostClientEvent[];
  cursor?: number;
}

export interface ClientChannelCursor {
  epoch: string;
  sequence: number;
}

export interface ClientChannelWireEvent {
  type: string;
  cursor?: ClientChannelCursor;
  reset?: boolean;
  threadId?: string;
  method?: string;
  roomId?: string;
  turnId?: string;
  silent?: boolean;
  failed?: boolean;
  harnessId?: string;
  cwd?: string;
}

export interface OutcomeGoPluginEvent {
  id: string;
  kind: string;
  resourceId: string;
  occurredAt: string;
  text: string;
}

const CH_CURSOR_PREFIX = "ch:";

export function formatChCursor(cursor: ClientChannelCursor): string {
  return `${CH_CURSOR_PREFIX}${cursor.epoch}:${cursor.sequence}`;
}

export function parseChCursor(raw: unknown): ClientChannelCursor | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(CH_CURSOR_PREFIX)) return null;
  const rest = trimmed.slice(CH_CURSOR_PREFIX.length);
  const sep = rest.lastIndexOf(":");
  if (sep <= 0) return null;
  const epoch = rest.slice(0, sep).trim();
  const seqStr = rest.slice(sep + 1).trim();
  if (!epoch || !/^\d+$/.test(seqStr)) return null;
  const sequence = Number(seqStr);
  if (!Number.isSafeInteger(sequence) || sequence < 0) return null;
  return { epoch, sequence };
}

function clampPollTimeoutMs(waitSeconds: unknown): number {
  const seconds =
    typeof waitSeconds === "number" && Number.isFinite(waitSeconds)
      ? waitSeconds
      : DEFAULT_LONG_POLL_SECONDS;
  return Math.max(0, Math.min(Math.floor(seconds * 1000), MAX_LONG_POLL_MS));
}

function parseNonNegativeCursor(cursor: unknown): number | null {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor === "number") {
    return Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : null;
  }
  if (typeof cursor === "string") {
    const trimmed = cursor.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function readOldestEventId(details: unknown): number | null {
  if (!details || typeof details !== "object") return null;
  const raw = (details as Record<string, unknown>).oldestEventId;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

function nextCursorFromPage(
  page: CodexHostEventsPollResponse,
  fallbackCursor: number
): number {
  if (typeof page.cursor === "number" && Number.isFinite(page.cursor)) {
    return Math.floor(page.cursor);
  }
  const events = Array.isArray(page.events) ? page.events : [];
  let maxId = fallbackCursor;
  for (const event of events) {
    const num = Number(event.id);
    if (Number.isFinite(num) && num > maxId) {
      maxId = Math.floor(num);
    }
  }
  return maxId;
}

export function mapClientEventToPluginEvent(
  event: CodexHostClientEvent,
  tokenForRedaction?: string
): OutcomeGoPluginEvent | null {
  const id = String(event.id ?? "").trim();
  const threadId = typeof event.threadId === "string" ? event.threadId.trim() : "";
  const outcome = typeof event.outcome === "string" && event.outcome.trim() ? event.outcome.trim() : "unknown";
  if (!id || !threadId) return null;

  const occurredAt =
    typeof event.time === "string" && Number.isFinite(Date.parse(event.time))
      ? event.time
      : new Date().toISOString();

  const headerParts = [`Thread ${outcome}`];
  if (event.harnessId?.trim()) headerParts.push(`(${event.harnessId.trim()})`);
  if (event.hostId?.trim()) headerParts.push(`[${event.hostId.trim()}]`);
  if (event.deepLink?.trim()) headerParts.push(event.deepLink.trim());
  if (event.interactionId?.trim()) headerParts.push(`interaction=${event.interactionId.trim()}`);

  let summary = headerParts.join(" ");
  if (event.note?.trim()) {
    summary = `${summary} — ${event.note.trim()}`;
  }

  return {
    id: id.slice(0, 150),
    kind: `thread.${outcome}`.slice(0, 80),
    resourceId: threadId.slice(0, 512),
    occurredAt,
    text: sanitizeSecrets(summary, tokenForRedaction).slice(0, 4000),
  };
}

export function mapChannelEventToPluginEvent(
  event: ClientChannelWireEvent,
  tokenForRedaction?: string
): OutcomeGoPluginEvent | null {
  const cursor = event.cursor;
  if (!cursor?.epoch || typeof cursor.sequence !== "number") return null;
  const id = `${cursor.epoch}:${cursor.sequence}`.slice(0, 150);
  const occurredAt = new Date().toISOString();

  if (event.type === "changed" && typeof event.threadId === "string" && event.threadId.trim()) {
    const method = typeof event.method === "string" && event.method.trim() ? event.method.trim() : "changed";
    const threadId = event.threadId.trim();
    const kind = `thread.${method.replace(/[^a-zA-Z0-9._-]/g, ".")}`.slice(0, 80);
    const text = sanitizeSecrets(`Thread ${method} (${threadId})`, tokenForRedaction).slice(0, 4000);
    return { id, kind, resourceId: threadId.slice(0, 512), occurredAt, text };
  }

  if (event.type === "group-turn-notification" && typeof event.threadId === "string" && event.threadId.trim()) {
    if (event.silent) return null;
    const resourceId = (event.roomId?.trim() || event.threadId.trim()).slice(0, 512);
    const status = event.failed ? "failed" : "completed";
    const text = sanitizeSecrets(
      `Group turn ${status} in ${event.roomId ? `room ${event.roomId}` : "group"} (thread ${event.threadId})`,
      tokenForRedaction
    ).slice(0, 4000);
    return { id, kind: `group.turn.${status}`, resourceId, occurredAt, text };
  }

  if (event.type === "groups-changed") {
    const resourceId = (event.roomId?.trim() || "groups").slice(0, 512);
    return {
      id,
      kind: "group.changed",
      resourceId,
      occurredAt,
      text: sanitizeSecrets(
        event.roomId ? `Group room ${event.roomId} updated` : "Group rooms updated",
        tokenForRedaction
      ),
    };
  }

  return null;
}

export function buildChannelEventsPath(after: ClientChannelCursor | null): string {
  const params = new URLSearchParams({
    groupRoomsV1: "1",
    agentRolesV1: "1",
    groupTurnNotificationsV1: "1",
  });
  if (after) {
    params.set("epoch", after.epoch);
    params.set("after", String(after.sequence));
  }
  return `/api/ch/v1/events?${params.toString()}`;
}

/**
 * Reads NDJSON events from CodexHost Remote Web Server `GET /api/ch/v1/events`.
 * In `baselineOnly` mode, reads until the initial `hello` event arrives and closes immediately.
 * In normal mode, waits up to `timeoutMs` and returns as soon as actionable events arrive.
 */
export async function pollRemoteWebEvents(
  client: CodexHostClient,
  options: {
    after: ClientChannelCursor | null;
    timeoutMs: number;
    limit: number;
    baselineOnly?: boolean;
    signal?: AbortSignal;
    stopOnWireEvent?: (event: ClientChannelWireEvent) => boolean;
  }
): Promise<{
  events: OutcomeGoPluginEvent[];
  wireEvents: ClientChannelWireEvent[];
  cursor: string;
}> {
  const path = buildChannelEventsPath(options.after);
  const streamController = new AbortController();
  const externalSignal = options.signal;
  let stoppedLocally = false;

  const stopStream = () => {
    if (!stoppedLocally) {
      stoppedLocally = true;
      streamController.abort(new Error("poll window complete"));
    }
  };

  const onExternalAbort = () => {
    streamController.abort(externalSignal?.reason);
  };
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const deadlineMs = options.baselineOnly
    ? Math.max(5_000, Math.min(options.timeoutMs || 10_000, DEFAULT_REQUEST_TIMEOUT_MS))
    : Math.max(50, options.timeoutMs);

  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let coalesceTimer: ReturnType<typeof setTimeout> | undefined;

  const token = client.getTokenForRedaction();
  let latestCursor = options.after ? formatChCursor(options.after) : "";
  const collected: OutcomeGoPluginEvent[] = [];
  const wireEvents: ClientChannelWireEvent[] = [];

  try {
    deadlineTimer = setTimeout(stopStream, deadlineMs);

    const { response } = await client.fetchRaw(
      path,
      {
        method: "GET",
        headers: { Accept: "application/x-ndjson" },
      },
      {
        signal: streamController.signal,
        timeoutMs: 0,
      }
    );

    if (!response.ok) {
      const rawText = await response.text().catch(() => "");
      const safeText = sanitizeSecrets(rawText, token);
      const code =
        response.status === 401 ? "UNAUTHORIZED" : response.status === 403 ? "FORBIDDEN" : "UPSTREAM_ERROR";
      throw new CodexHostError(
        code,
        `CodexHost event stream returned HTTP ${response.status}: ${safeText.slice(0, 300).trim() || "error"}`,
        response.status,
        undefined,
        "/api/ch/v1/events"
      );
    }

    const body = response.body;
    if (!body) {
      return { events: [], wireEvents: [], cursor: latestCursor };
    }

    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const processLine = (rawLine: string): boolean => {
      const trimmed = rawLine.trim();
      if (!trimmed) return false;
      let parsed: ClientChannelWireEvent;
      try {
        parsed = JSON.parse(trimmed) as ClientChannelWireEvent;
      } catch {
        return false;
      }
      if (!parsed || typeof parsed !== "object") return false;

      if (parsed.cursor?.epoch && typeof parsed.cursor.sequence === "number") {
        latestCursor = formatChCursor(parsed.cursor);
      }

      wireEvents.push(parsed);

      if (options.baselineOnly) {
        if (parsed.type === "hello" || latestCursor) {
          stopStream();
          return true;
        }
        return false;
      }

      if (options.stopOnWireEvent?.(parsed)) {
        stopStream();
        return true;
      }

      const mapped = mapChannelEventToPluginEvent(parsed, token);
      if (mapped) {
        collected.push(mapped);
        if (collected.length >= options.limit) {
          stopStream();
          return true;
        }
        if (!coalesceTimer) {
          coalesceTimer = setTimeout(stopStream, STREAM_COALESCE_MS);
        }
      }
      return false;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          let newlineIndex = buffer.indexOf("\n");
          while (newlineIndex !== -1) {
            const line = buffer.slice(0, newlineIndex);
            buffer = buffer.slice(newlineIndex + 1);
            if (processLine(line)) break;
            newlineIndex = buffer.indexOf("\n");
          }
          if (stoppedLocally) break;
        }
      }
      if (!stoppedLocally && buffer.trim()) {
        processLine(buffer);
      }
    } catch (readError) {
      if (externalSignal?.aborted && !stoppedLocally) {
        throw new CodexHostError("NETWORK_ERROR", "CodexHost event stream was aborted.", undefined, undefined, "/api/ch/v1/events");
      }
      if (!stoppedLocally) {
        throw readError;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }

    return { events: collected, wireEvents, cursor: latestCursor };
  } catch (error) {
    if (stoppedLocally && !externalSignal?.aborted) {
      return { events: collected, wireEvents, cursor: latestCursor };
    }
    throw error;
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (coalesceTimer) clearTimeout(coalesceTimer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

async function pollPageWithRecovery(
  client: CodexHostClient,
  after: number,
  timeoutMs: number,
  limit: number,
  signal?: AbortSignal
): Promise<CodexHostEventsPollResponse> {
  return client.post<CodexHostEventsPollResponse>(
    "/v1/events/poll",
    { after, timeoutMs, limit },
    {
      signal,
      timeoutMs: Math.max(DEFAULT_REQUEST_TIMEOUT_MS, timeoutMs + 4_000),
    }
  );
}

async function establishBaselineCursor(
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<number> {
  let after = 0;
  let latestCursor = 0;

  for (let pageIndex = 0; pageIndex < MAX_BASELINE_PAGES; pageIndex++) {
    let page: CodexHostEventsPollResponse;
    try {
      page = await pollPageWithRecovery(client, after, 0, BASELINE_PAGE_LIMIT, signal);
    } catch (error) {
      if (error instanceof CodexHostError && error.code === "CURSOR_EXPIRED") {
        const oldest = readOldestEventId(error.details);
        if (oldest !== null) {
          const recoveredAfter = Math.max(0, oldest - 1);
          if (recoveredAfter > after) {
            after = recoveredAfter;
            latestCursor = recoveredAfter;
            continue;
          }
        }
      }
      throw error;
    }

    const events = Array.isArray(page.events) ? page.events : [];
    const nextCursor = nextCursorFromPage(page, latestCursor);
    latestCursor = nextCursor;

    if (events.length === 0 || events.length < BASELINE_PAGE_LIMIT || nextCursor <= after) {
      break;
    }
    after = nextCursor;
  }

  return latestCursor;
}

export async function runHostEventsPoll(
  args: Record<string, unknown>,
  client: CodexHostClient,
  signal?: AbortSignal
): Promise<{ events: OutcomeGoPluginEvent[]; cursor: number | string }> {
  if (client.getMode() === "remote-web") {
    const chCursor = parseChCursor(args.cursor);
    if (chCursor === null) {
      const baseline = await pollRemoteWebEvents(client, {
        after: null,
        timeoutMs: 10_000,
        limit: EVENTS_POLL_LIMIT,
        baselineOnly: true,
        signal,
      });
      return { events: [], cursor: baseline.cursor };
    }

    const timeoutMs = clampPollTimeoutMs(args.waitSeconds);
    const result = await pollRemoteWebEvents(client, {
      after: chCursor,
      timeoutMs,
      limit: EVENTS_POLL_LIMIT,
      signal,
    });
    return {
      events: result.events,
      cursor: result.cursor || formatChCursor(chCursor),
    };
  }

  const after = parseNonNegativeCursor(args.cursor);
  if (after === null) {
    const baselineCursor = await establishBaselineCursor(client, signal);
    return { events: [], cursor: baselineCursor };
  }

  const timeoutMs = clampPollTimeoutMs(args.waitSeconds);
  const token = client.getTokenForRedaction();

  let page: CodexHostEventsPollResponse;
  try {
    page = await pollPageWithRecovery(client, after, timeoutMs, EVENTS_POLL_LIMIT, signal);
  } catch (error) {
    if (error instanceof CodexHostError && error.code === "CURSOR_EXPIRED") {
      const oldest = readOldestEventId(error.details);
      if (oldest !== null) {
        const recoveredAfter = Math.max(0, oldest - 1);
        try {
          const recoveredPage = await pollPageWithRecovery(
            client,
            recoveredAfter,
            0,
            EVENTS_POLL_LIMIT,
            signal
          );
          const recoveredEvents = (Array.isArray(recoveredPage.events) ? recoveredPage.events : [])
            .map((e) => mapClientEventToPluginEvent(e, token))
            .filter((e): e is OutcomeGoPluginEvent => e !== null);
          return {
            events: recoveredEvents,
            cursor: nextCursorFromPage(recoveredPage, recoveredAfter),
          };
        } catch (retryError) {
          if (!(retryError instanceof CodexHostError && retryError.code === "CURSOR_EXPIRED")) {
            throw retryError;
          }
        }
      }
      const baselineCursor = await establishBaselineCursor(client, signal);
      return { events: [], cursor: baselineCursor };
    }
    throw error;
  }

  const mapped = (Array.isArray(page.events) ? page.events : [])
    .map((e) => mapClientEventToPluginEvent(e, token))
    .filter((e): e is OutcomeGoPluginEvent => e !== null);

  return {
    events: mapped,
    cursor: nextCursorFromPage(page, after),
  };
}

export const hostEventsPollTool: CodexHostToolDefinition = {
  name: "_host_events_poll",
  description:
    "Host-only long-poll adapter for CodexHost events (/api/ch/v1/events in Remote Web mode, /v1/events/poll in External Client mode).",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      cursor: { type: ["number", "string", "null"] },
      waitSeconds: { type: "number", minimum: 0 },
    },
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  _meta: {
    "outcomego/hostOnly": true,
  },
  run: runHostEventsPoll,
};
