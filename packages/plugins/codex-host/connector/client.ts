import { randomUUID } from "node:crypto";

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type CodexHostMode = "remote-web" | "external-client";

export type CodexHostErrorCode =
  | "CONFIG_ERROR"
  | "VALIDATION_ERROR"
  | "INVALID_ARGUMENT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "UNSUPPORTED"
  | "UPSTREAM_ERROR"
  | "NETWORK_ERROR"
  | "TIMEOUT_ERROR"
  | (string & {});

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

const UNSET_PLACEHOLDER_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

export interface CodexHostErrorPayload {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class CodexHostError extends Error {
  constructor(
    readonly code: CodexHostErrorCode,
    message: string,
    readonly status?: number,
    readonly details?: unknown,
    readonly endpoint?: string
  ) {
    super(message);
    this.name = "CodexHostError";
  }

  toPayload(token?: string): CodexHostErrorPayload {
    const errorObj: CodexHostErrorPayload["error"] = {
      code: this.code,
      message: sanitizeSecrets(this.message, token),
    };
    if (this.details !== undefined) {
      errorObj.details = sanitizeUnknownSecrets(this.details, token);
    }
    return { error: errorObj };
  }

  toToolText(token?: string): string {
    return sanitizeSecrets(JSON.stringify(this.toPayload(token)), token);
  }
}

export function isUnsetOrPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return !trimmed || UNSET_PLACEHOLDER_RE.test(trimmed);
}

/**
 * Redacts the configured token (raw and URL-encoded forms), any `#token=...` /
 * `&token=...` login-link fragments, and any `Authorization: Bearer ...` headers
 * from error text or logs.
 */
export function sanitizeSecrets(text: string, token?: string): string {
  let out = text
    .replace(/(Authorization:\s*Bearer\s+)[^\s,;'"`]+/gi, "$1[REDACTED]")
    .replace(/([#&?]token=)[^\s&#,'"`]+/gi, "$1[REDACTED]");
  if (!token) return out;
  const trimmed = token.trim();
  if (!trimmed) return out;
  out = out.split(trimmed).join("[REDACTED]");
  const encoded = encodeURIComponent(trimmed);
  if (encoded && encoded !== trimmed) {
    out = out.split(encoded).join("[REDACTED]");
  }
  return out;
}

export function sanitizeUnknownSecrets(value: unknown, token?: string): unknown {
  if (typeof value === "string") {
    return sanitizeSecrets(value, token);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUnknownSecrets(item, token));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeUnknownSecrets(entry, token);
    }
    return out;
  }
  return value;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets as [number, number, number, number];
}

function isAllowedPlainHttpIpv4([a, b]: [number, number, number, number]): boolean {
  // 127.0.0.0/8 loopback
  if (a === 127) return true;
  // RFC1918 private ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // Tailscale CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Checks whether plain HTTP is permitted for the given hostname.
 * Allowed: localhost, *.localhost, 127.0.0.0/8, ::1, RFC1918 private IPv4, Tailscale 100.64.0.0/10.
 */
export function isPlainHttpAllowedHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1") return true;

  // Handle IPv4-mapped IPv6 forms normalized by WHATWG URL parser (e.g. ::ffff:7f00:1 or ::ffff:127.0.0.1)
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice(7);
    const dotted = parseIpv4(mapped);
    if (dotted) return isAllowedPlainHttpIpv4(dotted);
    const hexParts = mapped.split(":");
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]!) && /^[0-9a-f]{1,4}$/.test(hexParts[1]!)) {
      const hi = Number.parseInt(hexParts[0]!, 16);
      const lo = Number.parseInt(hexParts[1]!, 16);
      return isAllowedPlainHttpIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
  }

  const ipv4 = parseIpv4(host);
  if (ipv4) return isAllowedPlainHttpIpv4(ipv4);
  return false;
}

function validateHttpUrlSecurity(parsed: URL, fieldName: string): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CodexHostError(
      "CONFIG_ERROR",
      `Unsupported protocol "${parsed.protocol}" in ${fieldName}. Only http: and https: are allowed.`
    );
  }
  if (parsed.username || parsed.password) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      `${fieldName} must not contain embedded username or password credentials.`
    );
  }
  if (parsed.protocol === "http:" && !isPlainHttpAllowedHost(parsed.hostname)) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      `Plain HTTP is only allowed for localhost, loopback, RFC1918 private networks, or Tailscale (100.64.0.0/10). Use https:// for "${parsed.hostname}".`
    );
  }
}

/**
 * Parses a CodexHost remote access login link copied from
 * CodexHost Settings -> Remote Access ("Copy login link"), e.g.
 * `https://<relay-host>/#token=<secret>` or `http://10.255.0.83:4400/#token=<secret>`.
 */
export function parseCodexHostLoginLink(rawLink: string): { baseUrl: string; token: string } {
  const trimmed = rawLink.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "Invalid CODEXHOST_LOGIN_LINK. Paste the full login link copied from CodexHost Remote Access (e.g. https://<host>/#token=... or http://<lan-ip>:<port>/#token=...)."
    );
  }

  validateHttpUrlSecurity(parsed, "CODEXHOST_LOGIN_LINK");

  const fragment = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : "";
  const fragmentParams = new URLSearchParams(fragment);
  const rawToken = fragmentParams.get("token")?.trim() ?? "";
  if (!rawToken) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "CODEXHOST_LOGIN_LINK is missing the `#token=...` fragment. Use 'Copy login link' in CodexHost Remote Access."
    );
  }

  let normalizedPath = parsed.pathname.replace(/\/+$/, "");
  if (rawToken.startsWith("chc_") && (normalizedPath === "/mcp" || normalizedPath.endsWith("/mcp"))) {
    normalizedPath = normalizedPath.slice(0, -4).replace(/\/+$/, "");
  }
  const baseUrl = `${parsed.origin}${normalizedPath}`;
  return { baseUrl, token: rawToken };
}

/**
 * Validates and normalizes `CODEXHOST_BASE_URL`.
 * Strips trailing slashes and an optional trailing `/mcp` suffix, rejects embedded credentials,
 * query/hash components, non-HTTP(S) protocols, and plain HTTP to non-private/non-Tailscale hosts.
 */
export function normalizeCodexHostBaseUrl(rawUrl: string | undefined): string {
  if (isUnsetOrPlaceholder(rawUrl)) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "CODEXHOST_BASE_URL is not configured. Paste CODEXHOST_LOGIN_LINK from CodexHost Remote Access, or set CODEXHOST_BASE_URL and CODEXHOST_CLIENT_TOKEN."
    );
  }
  const trimmed = rawUrl!.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CodexHostError(
      "CONFIG_ERROR",
      `Invalid CODEXHOST_BASE_URL: "${sanitizeSecrets(trimmed)}". Provide a full http:// or https:// URL without credentials.`
    );
  }
  validateHttpUrlSecurity(parsed, "CODEXHOST_BASE_URL");
  if (parsed.search || parsed.hash || trimmed.includes("#")) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "CODEXHOST_BASE_URL must not contain query parameters or URL fragments."
    );
  }

  let normalizedPath = parsed.pathname.replace(/\/+$/, "");
  if (normalizedPath === "/mcp" || normalizedPath.endsWith("/mcp")) {
    normalizedPath = normalizedPath.slice(0, -4).replace(/\/+$/, "");
  }
  return `${parsed.origin}${normalizedPath}`;
}

export function parseDelimitedList(raw: string | undefined): string[] {
  if (isUnsetOrPlaceholder(raw)) return [];
  const items: string[] = [];
  const seen = new Set<string>();
  for (const part of raw!.split(/[,\r\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    items.push(trimmed);
  }
  return items;
}

export interface CodexHostConfig {
  mode: CodexHostMode;
  baseUrl: string;
  token: string;
  trackedPathPrefixes: string[];
  excludedWorkspaces: string[];
}

export interface CodexHostConfigOverrides {
  mode?: CodexHostMode;
  loginLink?: string;
  baseUrl?: string;
  token?: string;
  trackedPathPrefixes?: string[];
  excludedWorkspaces?: string[];
}

export function resolveCodexHostConfig(
  env: Record<string, string | undefined> = process.env,
  overrides?: CodexHostConfigOverrides
): CodexHostConfig {
  const trackedPathPrefixes = overrides?.trackedPathPrefixes ?? parseDelimitedList(env.TRACKED_PATH_PREFIXES);
  const excludedWorkspaces = overrides?.excludedWorkspaces ?? parseDelimitedList(env.EXCLUDED_WORKSPACES);

  const rawLoginLink = overrides?.loginLink ?? env.CODEXHOST_LOGIN_LINK;
  if (!isUnsetOrPlaceholder(rawLoginLink)) {
    const parsed = parseCodexHostLoginLink(rawLoginLink!);
    const inferredMode: CodexHostMode = parsed.token.startsWith("chc_") ? "external-client" : "remote-web";
    return {
      mode: overrides?.mode ?? inferredMode,
      baseUrl: parsed.baseUrl,
      token: parsed.token,
      trackedPathPrefixes: trackedPathPrefixes.length > 0 ? trackedPathPrefixes : ["/"],
      excludedWorkspaces,
    };
  }

  const rawBaseUrl = overrides?.baseUrl ?? env.CODEXHOST_BASE_URL;
  const rawToken = overrides?.token ?? env.CODEXHOST_CLIENT_TOKEN;

  // Forgiving fallback: if user pasted a `#token=...` login link into CODEXHOST_BASE_URL directly
  if (
    !isUnsetOrPlaceholder(rawBaseUrl) &&
    isUnsetOrPlaceholder(rawToken) &&
    /#[^#]*\btoken=/i.test(rawBaseUrl!)
  ) {
    const parsed = parseCodexHostLoginLink(rawBaseUrl!);
    const inferredMode: CodexHostMode = parsed.token.startsWith("chc_") ? "external-client" : "remote-web";
    return {
      mode: overrides?.mode ?? inferredMode,
      baseUrl: parsed.baseUrl,
      token: parsed.token,
      trackedPathPrefixes: trackedPathPrefixes.length > 0 ? trackedPathPrefixes : ["/"],
      excludedWorkspaces,
    };
  }

  if (isUnsetOrPlaceholder(rawBaseUrl) && isUnsetOrPlaceholder(rawToken)) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "CodexHost is not configured. Paste the login link from CodexHost Settings -> Remote Access ('Copy login link') into CODEXHOST_LOGIN_LINK, or configure CODEXHOST_BASE_URL and CODEXHOST_CLIENT_TOKEN."
    );
  }

  const baseUrl = normalizeCodexHostBaseUrl(rawBaseUrl);
  if (isUnsetOrPlaceholder(rawToken)) {
    throw new CodexHostError(
      "CONFIG_ERROR",
      "CODEXHOST_CLIENT_TOKEN is not configured. Paste a CodexHost login link into CODEXHOST_LOGIN_LINK, or run `codexhost client add <name>` and provide CODEXHOST_CLIENT_TOKEN."
    );
  }

  const token = rawToken!.trim();
  const inferredMode: CodexHostMode = token.startsWith("chc_") ? "external-client" : "remote-web";

  return {
    mode: overrides?.mode ?? inferredMode,
    baseUrl,
    token,
    trackedPathPrefixes: trackedPathPrefixes.length > 0 ? trackedPathPrefixes : ["/"],
    excludedWorkspaces,
  };
}

export interface CodexHostClientOptions extends CodexHostConfigOverrides {
  fetcher?: Fetcher;
  env?: Record<string, string | undefined>;
  requestTimeoutMs?: number;
}

interface CodexHostErrorEnvelope {
  error?: {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
}

export type PeerDelegationOperation =
  | "listHarnesses"
  | "inspect"
  | "start"
  | "send"
  | "cancel"
  | "read"
  | "answer"
  | "list";

export class CodexHostClient {
  private readonly fetcher: Fetcher;
  private readonly env: Record<string, string | undefined>;
  private readonly overrides: CodexHostConfigOverrides;
  private readonly requestTimeoutMs: number;

  constructor(options: CodexHostClientOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.env = options.env ?? process.env;
    this.overrides = {
      mode: options.mode,
      loginLink: options.loginLink,
      baseUrl: options.baseUrl,
      token: options.token,
      trackedPathPrefixes: options.trackedPathPrefixes,
      excludedWorkspaces: options.excludedWorkspaces,
    };
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  getConfig(): CodexHostConfig {
    return resolveCodexHostConfig(this.env, this.overrides);
  }

  getMode(): CodexHostMode {
    return this.getConfig().mode;
  }

  /**
   * Verifies that the configured login link / credentials are valid and that the
   * target CodexHost endpoint is reachable and accepts the Bearer token.
   */
  async verifyConnection(options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<{ mode: CodexHostMode; baseUrl: string }> {
    const config = this.getConfig();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    if (config.mode === "remote-web") {
      await this.get("/api/peer/v1/manifest", { signal: options?.signal, timeoutMs });
    } else {
      await this.post("/v1/host/info", {}, { signal: options?.signal, timeoutMs });
    }
    return { mode: config.mode, baseUrl: config.baseUrl };
  }

  getTokenForRedaction(): string | undefined {
    const rawLoginLink = this.overrides.loginLink ?? this.env.CODEXHOST_LOGIN_LINK;
    if (!isUnsetOrPlaceholder(rawLoginLink)) {
      try {
        return parseCodexHostLoginLink(rawLoginLink!).token;
      } catch {
        const match = rawLoginLink!.match(/[#&]token=([^&#\s]+)/i);
        if (match?.[1]) return match[1].trim();
      }
    }
    const raw = this.overrides.token ?? this.env.CODEXHOST_CLIENT_TOKEN;
    if (!isUnsetOrPlaceholder(raw)) return raw!.trim();
    const rawUrl = this.overrides.baseUrl ?? this.env.CODEXHOST_BASE_URL;
    if (!isUnsetOrPlaceholder(rawUrl)) {
      const match = rawUrl!.match(/[#&]token=([^&#\s]+)/i);
      if (match?.[1]) return match[1].trim();
    }
    return undefined;
  }

  getTrackedPathPrefixes(): string[] {
    if (this.overrides.trackedPathPrefixes) {
      return this.overrides.trackedPathPrefixes.length > 0 ? this.overrides.trackedPathPrefixes : ["/"];
    }
    const parsed = parseDelimitedList(this.env.TRACKED_PATH_PREFIXES);
    return parsed.length > 0 ? parsed : ["/"];
  }

  getExcludedWorkspaces(): string[] {
    if (this.overrides.excludedWorkspaces) {
      return this.overrides.excludedWorkspaces;
    }
    return parseDelimitedList(this.env.EXCLUDED_WORKSPACES);
  }

  async fetchRaw(
    endpoint: string,
    init: {
      method?: "GET" | "POST" | "PATCH" | "DELETE" | "HEAD";
      headers?: Record<string, string>;
      body?: string;
    } = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<{ response: Response; config: CodexHostConfig; endpoint: string }> {
    const config = this.getConfig();
    const normalizedEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
    const targetUrl = `${config.baseUrl}${normalizedEndpoint}`;
    const timeoutMs = options?.timeoutMs ?? this.requestTimeoutMs;
    const externalSignal = options?.signal;

    if (externalSignal?.aborted) {
      throw new CodexHostError(
        "NETWORK_ERROR",
        `Request to ${normalizedEndpoint} was cancelled.`,
        undefined,
        undefined,
        normalizedEndpoint
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(new Error(`Timeout after ${timeoutMs}ms`));
          }, timeoutMs)
        : undefined;

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const response = await this.fetcher(targetUrl, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${config.token}`,
          ...(init.headers ?? {}),
        },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: controller.signal,
      });
      return { response, config, endpoint: normalizedEndpoint };
    } catch (error) {
      if (timedOut) {
        throw new CodexHostError(
          "TIMEOUT_ERROR",
          sanitizeSecrets(
            `CodexHost request ${normalizedEndpoint} timed out after ${timeoutMs}ms at ${config.baseUrl}.`,
            config.token
          ),
          undefined,
          undefined,
          normalizedEndpoint
        );
      }
      if (externalSignal?.aborted) {
        throw new CodexHostError(
          "NETWORK_ERROR",
          `CodexHost request ${normalizedEndpoint} was aborted.`,
          undefined,
          undefined,
          normalizedEndpoint
        );
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new CodexHostError(
        "NETWORK_ERROR",
        sanitizeSecrets(
          `Cannot reach CodexHost at ${config.baseUrl}${normalizedEndpoint}: ${reason}. Ensure CodexHost is running and reachable from the Bot Computer.`,
          config.token
        ),
        undefined,
        undefined,
        normalizedEndpoint
      );
    } finally {
      if (timer) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    endpoint: string,
    body: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const { response, config, endpoint: normalizedEndpoint } = await this.fetchRaw(
      endpoint,
      {
        method,
        headers: {
          Accept: "application/json",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      },
      options
    );

    const rawText = await response.text();
    const safeText = sanitizeSecrets(rawText, config.token);

    let parsed: unknown = null;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const snippet = safeText.slice(0, 300).replace(/\s+/g, " ").trim() || "(empty body)";
        const code =
          response.status === 401 ? "UNAUTHORIZED" : response.status === 403 ? "FORBIDDEN" : "UPSTREAM_ERROR";
        throw new CodexHostError(
          code,
          `CodexHost returned HTTP ${response.status} with non-JSON response on ${normalizedEndpoint}: ${snippet}`,
          response.status,
          undefined,
          normalizedEndpoint
        );
      }
    }

    const envelope = parsed && typeof parsed === "object" ? (parsed as CodexHostErrorEnvelope) : null;
    const upstreamError = envelope?.error && typeof envelope.error === "object" ? envelope.error : null;

    if (!response.ok || upstreamError) {
      const fallbackCode =
        response.status === 401 ? "UNAUTHORIZED" : response.status === 403 ? "FORBIDDEN" : "UPSTREAM_ERROR";
      const code =
        typeof upstreamError?.code === "string" && upstreamError.code.trim()
          ? upstreamError.code.trim()
          : typeof upstreamError?.code === "number"
            ? String(upstreamError.code)
            : fallbackCode;
      const rawMessage =
        typeof upstreamError?.message === "string" && upstreamError.message.trim()
          ? upstreamError.message.trim()
          : safeText.slice(0, 300).replace(/\s+/g, " ").trim() ||
            `CodexHost returned HTTP ${response.status} on ${normalizedEndpoint}`;
      const message = sanitizeSecrets(rawMessage, config.token);
      const details =
        upstreamError?.details !== undefined ? sanitizeUnknownSecrets(upstreamError.details, config.token) : undefined;

      throw new CodexHostError(code, message, response.status, details, normalizedEndpoint);
    }

    return parsed as T;
  }

  async get<T = unknown>(
    endpoint: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    return this.requestJson<T>("GET", endpoint, undefined, options);
  }

  async post<T = unknown>(
    endpoint: string,
    body: unknown = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    return this.requestJson<T>("POST", endpoint, body, options);
  }

  /**
   * Calls CodexHost Remote Web Server's `/api/peer/v1/delegation` endpoint (`hopCount: 1`).
   */
  async peerDelegation<T = unknown>(
    operation: PeerDelegationOperation,
    input: Record<string, unknown> = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const reply = await this.post<{
      ok?: boolean;
      value?: T;
      error?: { code?: string; message?: string; details?: unknown };
    }>(
      "/api/peer/v1/delegation",
      {
        operation,
        hopCount: 1,
        input,
      },
      options
    );

    if (reply?.ok === true) {
      return reply.value as T;
    }

    const token = this.getTokenForRedaction();
    const errCode = typeof reply?.error?.code === "string" && reply.error.code.trim()
      ? reply.error.code.trim()
      : "UPSTREAM_ERROR";
    const errMsg = sanitizeSecrets(
      typeof reply?.error?.message === "string" && reply.error.message.trim()
        ? reply.error.message.trim()
        : `CodexHost peer delegation '${operation}' failed.`,
      token
    );
    const details =
      reply?.error?.details !== undefined ? sanitizeUnknownSecrets(reply.error.details, token) : undefined;
    throw new CodexHostError(errCode, errMsg, undefined, details, "/api/peer/v1/delegation");
  }

  /**
   * Calls CodexHost Remote Web Server's `/api/ch/v1/rpc` Client Channel gateway.
   */
  async chRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const reply = await this.post<{ result?: T }>("/api/ch/v1/rpc", { method, params }, options);
    return reply?.result as T;
  }

  /**
   * Calls CodexHost Remote Web Server's `/api/peer/v1/workspace-files/rpc` endpoint.
   */
  async workspaceFilesRpc<T = unknown>(
    method: "workspaceFiles/read" | "workspaceFiles/stat" | "workspaceFiles/list",
    workspaceFileScopeId: string,
    args: Record<string, unknown> = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const reply = await this.post<{
      type?: string;
      rpcId?: string;
      result?: {
        ok?: boolean;
        value?: T;
        error?: { code?: string; message?: string; details?: unknown };
      };
    }>(
      "/api/peer/v1/workspace-files/rpc",
      {
        type: "client-request",
        method,
        rpcId: randomUUID(),
        payload: {
          args: {
            workspaceFileScopeId,
            ...args,
          },
        },
      },
      options
    );

    if (reply?.result?.ok === true) {
      return reply.result.value as T;
    }

    const token = this.getTokenForRedaction();
    const errCode = typeof reply?.result?.error?.code === "string" && reply.result.error.code.trim()
      ? reply.result.error.code.trim()
      : "UPSTREAM_ERROR";
    const errMsg = sanitizeSecrets(
      typeof reply?.result?.error?.message === "string" && reply.result.error.message.trim()
        ? reply.result.error.message.trim()
        : `CodexHost workspace files RPC '${method}' failed.`,
      token
    );
    const details =
      reply?.result?.error?.details !== undefined
        ? sanitizeUnknownSecrets(reply.result.error.details, token)
        : undefined;
    throw new CodexHostError(errCode, errMsg, undefined, details, "/api/peer/v1/workspace-files/rpc");
  }
}

export function formatToolError(error: unknown, token?: string): string {
  if (error instanceof CodexHostError) {
    return error.toToolText(token);
  }
  const message = sanitizeSecrets(
    error instanceof Error ? error.message : String(error || "CodexHost tool failed"),
    token
  );
  return JSON.stringify({
    error: {
      code: "UPSTREAM_ERROR",
      message,
    },
  });
}
