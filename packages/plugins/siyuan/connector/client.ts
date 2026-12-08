export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type SiYuanErrorCode =
  | "VALIDATION_ERROR"
  | "AUTH_ERROR"
  | "NETWORK_ERROR"
  | "SIYUAN_API_ERROR";

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

const UNSET_PLACEHOLDER_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

export class SiYuanError extends Error {
  constructor(
    readonly code: SiYuanErrorCode,
    message: string,
    readonly status?: number,
    readonly apiCode?: number,
    readonly endpoint?: string
  ) {
    super(message);
    this.name = "SiYuanError";
  }

  toToolText(): string {
    return `[${this.code}] ${this.message}`;
  }
}

export function isUnsetOrPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return !trimmed || UNSET_PLACEHOLDER_RE.test(trimmed);
}

/**
 * Redacts the configured API token (raw and URL-encoded forms) and any
 * `Authorization: Token ...` header fragments from error text or logs.
 */
export function sanitizeSecrets(text: string, token?: string): string {
  let out = text.replace(/(Authorization:\s*Token\s+)[^\s,;'"`]+/gi, "$1[REDACTED]");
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

/**
 * Validates and normalizes `SIYUAN_BASE_URL`.
 * Allows `https://` and `http://` (including localhost, LAN, Tailscale, Docker hosts),
 * while rejecting invalid URLs, non-http(s) schemes, embedded credentials, queries, and fragments.
 */
export function normalizeSiYuanBaseUrl(rawUrl: string | undefined): string {
  if (isUnsetOrPlaceholder(rawUrl)) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "SIYUAN_BASE_URL is not configured. Set the SiYuan base URL (e.g. http://127.0.0.1:6806 or https://siyuan.example.com) in this plugin's account settings."
    );
  }
  const trimmed = rawUrl!.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      `Invalid SIYUAN_BASE_URL: "${trimmed}". Provide a full http:// or https:// URL without credentials.`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      `Unsupported protocol "${parsed.protocol}" in SIYUAN_BASE_URL. Only http: and https: are allowed.`
    );
  }
  if (parsed.username || parsed.password) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "SIYUAN_BASE_URL must not contain embedded username or password credentials."
    );
  }
  if (parsed.search || parsed.hash || trimmed.includes("#")) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "SIYUAN_BASE_URL must not contain query parameters or URL fragments."
    );
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${normalizedPath}`;
}

export interface SiYuanConfig {
  baseUrl: string;
  token: string;
  defaultNotebook?: string;
}

export function resolveSiYuanConfig(
  env: Record<string, string | undefined> = process.env,
  overrides?: { baseUrl?: string; token?: string; defaultNotebook?: string }
): SiYuanConfig {
  const baseUrl = normalizeSiYuanBaseUrl(overrides?.baseUrl ?? env.SIYUAN_BASE_URL);
  const rawToken = overrides?.token ?? env.SIYUAN_API_TOKEN;
  if (isUnsetOrPlaceholder(rawToken)) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "SIYUAN_API_TOKEN is not configured. Copy your API token from SiYuan Note Settings -> About and add it in this plugin's account settings."
    );
  }
  const rawDefaultNotebook = overrides?.defaultNotebook ?? env.SIYUAN_DEFAULT_NOTEBOOK;
  const defaultNotebook = isUnsetOrPlaceholder(rawDefaultNotebook)
    ? undefined
    : rawDefaultNotebook!.trim();
  return {
    baseUrl,
    token: rawToken!.trim(),
    defaultNotebook,
  };
}

export interface SiYuanClientOptions {
  baseUrl?: string;
  token?: string;
  defaultNotebook?: string;
  fetcher?: Fetcher;
  env?: Record<string, string | undefined>;
  requestTimeoutMs?: number;
  uploadTimeoutMs?: number;
}

interface SiYuanEnvelope<T> {
  code: number;
  msg: string;
  data: T;
}

export class SiYuanClient {
  private readonly fetcher: Fetcher;
  private readonly env: Record<string, string | undefined>;
  private readonly overrides: { baseUrl?: string; token?: string; defaultNotebook?: string };
  private readonly requestTimeoutMs: number;
  private readonly uploadTimeoutMs: number;

  constructor(options: SiYuanClientOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.env = options.env ?? process.env;
    this.overrides = {
      baseUrl: options.baseUrl,
      token: options.token,
      defaultNotebook: options.defaultNotebook,
    };
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  }

  getConfig(): SiYuanConfig {
    return resolveSiYuanConfig(this.env, this.overrides);
  }

  getTokenForRedaction(): string | undefined {
    const raw = this.overrides.token ?? this.env.SIYUAN_API_TOKEN;
    return isUnsetOrPlaceholder(raw) ? undefined : raw!.trim();
  }

  getDefaultNotebook(): string | undefined {
    const raw = this.overrides.defaultNotebook ?? this.env.SIYUAN_DEFAULT_NOTEBOOK;
    return isUnsetOrPlaceholder(raw) ? undefined : raw!.trim();
  }

  resolveNotebook(explicitNotebook?: string): string {
    const candidate = explicitNotebook?.trim();
    if (candidate) return candidate;
    const fallback = this.getDefaultNotebook();
    if (fallback) return fallback;
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "notebook is required (or configure SIYUAN_DEFAULT_NOTEBOOK in this plugin's account settings)."
    );
  }

  async postJson<T = unknown>(
    endpoint: string,
    body: unknown = {},
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const config = this.getConfig();
    return this.executePost<T>(
      config,
      endpoint,
      {
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Token ${config.token}`,
        },
        body: JSON.stringify(body ?? {}),
      },
      options?.timeoutMs ?? this.requestTimeoutMs,
      options?.signal
    );
  }

  async postForm<T = unknown>(
    endpoint: string,
    formData: FormData,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const config = this.getConfig();
    return this.executePost<T>(
      config,
      endpoint,
      {
        headers: {
          Accept: "application/json",
          Authorization: `Token ${config.token}`,
        },
        body: formData,
      },
      options?.timeoutMs ?? this.uploadTimeoutMs,
      options?.signal
    );
  }

  private async executePost<T>(
    config: SiYuanConfig,
    endpoint: string,
    init: { headers: Record<string, string>; body: string | FormData },
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<T> {
    const normalizedEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
    const targetUrl = `${config.baseUrl}${normalizedEndpoint}`;

    if (externalSignal?.aborted) {
      throw new SiYuanError("NETWORK_ERROR", `Request to ${normalizedEndpoint} was cancelled.`, undefined, undefined, normalizedEndpoint);
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    let response: Response;
    try {
      response = await this.fetcher(targetUrl, {
        method: "POST",
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        throw new SiYuanError(
          "NETWORK_ERROR",
          sanitizeSecrets(
            `SiYuan request ${normalizedEndpoint} timed out after ${timeoutMs}ms. Verify SiYuan is running, Network Serving is enabled, and ${config.baseUrl} is reachable from the Bot Computer.`,
            config.token
          ),
          undefined,
          undefined,
          normalizedEndpoint
        );
      }
      if (externalSignal?.aborted) {
        throw new SiYuanError(
          "NETWORK_ERROR",
          `SiYuan request ${normalizedEndpoint} was aborted.`,
          undefined,
          undefined,
          normalizedEndpoint
        );
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new SiYuanError(
        "NETWORK_ERROR",
        sanitizeSecrets(
          `Cannot reach SiYuan at ${config.baseUrl}${normalizedEndpoint}: ${reason}. Ensure SiYuan is running, Network Serving is enabled if Bot Computer is on another host/container, and the URL is reachable.`,
          config.token
        ),
        undefined,
        undefined,
        normalizedEndpoint
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }

    const rawText = await response.text();
    const safeText = sanitizeSecrets(rawText, config.token);

    if (response.status === 401 || response.status === 403) {
      throw new SiYuanError(
        "AUTH_ERROR",
        `SiYuan API token was rejected (HTTP ${response.status}) on ${normalizedEndpoint}. Check SIYUAN_API_TOKEN in account settings.`,
        response.status,
        undefined,
        normalizedEndpoint
      );
    }

    let parsed: Partial<SiYuanEnvelope<T>> | null = null;
    try {
      parsed = JSON.parse(rawText) as Partial<SiYuanEnvelope<T>>;
    } catch {
      const snippet = safeText.slice(0, 300).replace(/\s+/g, " ").trim() || "(empty body)";
      throw new SiYuanError(
        "SIYUAN_API_ERROR",
        `SiYuan returned HTTP ${response.status} with non-JSON response on ${normalizedEndpoint}: ${snippet}`,
        response.status,
        undefined,
        normalizedEndpoint
      );
    }

    if (!parsed || typeof parsed !== "object" || typeof parsed.code !== "number") {
      if (!response.ok) {
        throw new SiYuanError(
          "SIYUAN_API_ERROR",
          `SiYuan returned HTTP ${response.status} on ${normalizedEndpoint}: ${safeText.slice(0, 300)}`,
          response.status,
          undefined,
          normalizedEndpoint
        );
      }
      throw new SiYuanError(
        "SIYUAN_API_ERROR",
        `SiYuan returned an unexpected response envelope on ${normalizedEndpoint}.`,
        response.status,
        undefined,
        normalizedEndpoint
      );
    }

    if (parsed.code === 401 || parsed.code === 403) {
      throw new SiYuanError(
        "AUTH_ERROR",
        `SiYuan API token was rejected (code ${parsed.code}) on ${normalizedEndpoint}. Check SIYUAN_API_TOKEN in account settings.`,
        response.status,
        parsed.code,
        normalizedEndpoint
      );
    }

    if (!response.ok || parsed.code !== 0) {
      const msg = sanitizeSecrets(typeof parsed.msg === "string" ? parsed.msg : "Unknown SiYuan error", config.token);
      throw new SiYuanError(
        "SIYUAN_API_ERROR",
        `SiYuan API error on ${normalizedEndpoint} (HTTP ${response.status}, code ${parsed.code}): ${msg}`,
        response.status,
        parsed.code,
        normalizedEndpoint
      );
    }

    return parsed.data as T;
  }
}

export function formatToolError(error: unknown, token?: string): string {
  if (error instanceof SiYuanError) {
    return sanitizeSecrets(error.toToolText(), token);
  }
  const message = error instanceof Error ? error.message : String(error || "SiYuan tool failed");
  return sanitizeSecrets(message, token);
}
