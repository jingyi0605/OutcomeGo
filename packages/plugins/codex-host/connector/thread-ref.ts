import { CodexHostError } from "./client";

export interface ResolvedThreadRef {
  threadId: string;
  hostId?: string;
}

/**
 * Resolves a thread reference in one of the three CodexHost forms:
 * - raw thread ID (e.g. `thr_123`)
 * - `codex://threads/<threadId>` (optionally with `?hostId=...`)
 * - `thread://<threadId>?hostId=<encoded>`
 *
 * Rejects conflicting explicit `hostId` and URI-embedded `hostId` with `INVALID_ARGUMENT`.
 */
export function resolveThreadRef(rawThread: unknown, explicitHostId?: unknown): ResolvedThreadRef {
  if (typeof rawThread !== "string" || !rawThread.trim()) {
    throw new CodexHostError("VALIDATION_ERROR", "thread must be a non-empty string.");
  }

  const trimmedThread = rawThread.trim();
  const normalizedExplicitHostId =
    typeof explicitHostId === "string" && explicitHostId.trim() ? explicitHostId.trim() : undefined;

  let threadId = trimmedThread;
  let parsedHostId: string | undefined;

  if (/^codex:\/\//i.test(trimmedThread)) {
    let url: URL;
    try {
      url = new URL(trimmedThread);
    } catch {
      throw new CodexHostError("INVALID_ARGUMENT", `Invalid codex:// thread URI: "${trimmedThread}".`);
    }
    if (url.hostname.toLowerCase() !== "threads") {
      throw new CodexHostError(
        "INVALID_ARGUMENT",
        `Invalid codex:// thread URI "${trimmedThread}": expected codex://threads/<threadId>.`
      );
    }
    const rawSegment = url.pathname.replace(/^\/+|\/+$/g, "");
    if (!rawSegment || rawSegment.includes("/")) {
      throw new CodexHostError(
        "INVALID_ARGUMENT",
        `Invalid codex:// thread URI "${trimmedThread}": missing or invalid threadId.`
      );
    }
    try {
      threadId = decodeURIComponent(rawSegment).trim();
    } catch {
      throw new CodexHostError("INVALID_ARGUMENT", `Invalid percent-encoding in thread URI "${trimmedThread}".`);
    }
    const queryHost = url.searchParams.get("hostId")?.trim();
    if (queryHost) parsedHostId = queryHost;
  } else if (/^thread:\/\//i.test(trimmedThread)) {
    let url: URL;
    try {
      url = new URL(trimmedThread);
    } catch {
      throw new CodexHostError("INVALID_ARGUMENT", `Invalid thread:// URI: "${trimmedThread}".`);
    }
    // Extract threadId from host (thread://<id>?hostId=...) or path (thread:///<id>?hostId=...)
    const hostSegment = url.hostname;
    const pathSegment = url.pathname.replace(/^\/+|\/+$/g, "");
    const candidate = hostSegment || pathSegment;
    if (!candidate || (hostSegment && pathSegment)) {
      throw new CodexHostError(
        "INVALID_ARGUMENT",
        `Invalid thread:// URI "${trimmedThread}": expected thread://<threadId>?hostId=...`
      );
    }
    try {
      threadId = decodeURIComponent(candidate).trim();
    } catch {
      throw new CodexHostError("INVALID_ARGUMENT", `Invalid percent-encoding in thread URI "${trimmedThread}".`);
    }
    const queryHost = url.searchParams.get("hostId")?.trim();
    if (queryHost) parsedHostId = queryHost;
  }

  if (!threadId) {
    throw new CodexHostError("INVALID_ARGUMENT", "Resolved threadId must not be empty.");
  }

  if (parsedHostId && normalizedExplicitHostId && parsedHostId !== normalizedExplicitHostId) {
    throw new CodexHostError(
      "INVALID_ARGUMENT",
      `Conflicting hostId: thread URI specifies "${parsedHostId}", but hostId argument specifies "${normalizedExplicitHostId}".`
    );
  }

  const finalHostId = normalizedExplicitHostId ?? parsedHostId;
  return finalHostId ? { threadId, hostId: finalHostId } : { threadId };
}
