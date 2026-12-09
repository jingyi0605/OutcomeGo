import {
  createConnection,
  createLongLivedTokenAuth,
  ERR_CANNOT_CONNECT,
  ERR_INVALID_AUTH,
  type Connection,
  type HassEvent,
} from "home-assistant-js-websocket";
import { sanitizeSecrets } from "./config";
import {
  HaError,
  type HaAreaRegistryEntry,
  type HaCapabilities,
  type HaConfig,
  type HaDeviceRegistryEntry,
  type HaEntityRegistryEntry,
  type HaFloorRegistryEntry,
  type HaLabelRegistryEntry,
  type HaStateObject,
} from "./types";

const DEFAULT_REST_TIMEOUT_MS = 15_000;
const DEFAULT_REGISTRY_TTL_MS = 5 * 60_000;
const DEFAULT_STATE_TTL_MS = 30_000;

export interface HaWsConnectionLike {
  readonly connected?: boolean;
  sendMessagePromise<T>(message: Record<string, unknown>): Promise<T>;
  subscribeEvents<T = HassEvent>(
    callback: (ev: T) => void,
    eventType?: string
  ): Promise<() => Promise<void> | void>;
  addEventListener?: (
    eventType: "ready" | "disconnected" | "reconnect-error",
    callback: () => void
  ) => void;
  close(): void;
}

export interface HaStateChangedData {
  entity_id: string;
  old_state: HaStateObject | null;
  new_state: HaStateObject | null;
}

export interface HaAutomationTriggeredData {
  name?: string;
  entity_id?: string;
  source?: string;
}

export interface HaClientOptions {
  fetchImpl?: typeof fetch;
  wsConnectionFactory?: (config: HaConfig) => Promise<HaWsConnectionLike>;
  restTimeoutMs?: number;
  registryTtlMs?: number;
  stateTtlMs?: number;
}

export interface HaIndexSnapshot {
  states: Map<string, HaStateObject>;
  entities: Map<string, HaEntityRegistryEntry>;
  devices: Map<string, HaDeviceRegistryEntry>;
  areas: Map<string, HaAreaRegistryEntry>;
  floors: Map<string, HaFloorRegistryEntry>;
  labels: Map<string, HaLabelRegistryEntry>;
}

interface HaApiConfigResponse {
  version?: string;
  state?: string;
  location_name?: string;
  time_zone?: string;
  components?: string[];
}

function mapWsError(err: unknown, fallbackMessage: string): HaError {
  if (err instanceof HaError) return err;
  if (err === ERR_INVALID_AUTH) {
    return new HaError(
      "UNAUTHORIZED",
      "Home Assistant WebSocket rejected the access token. Verify HA_ACCESS_TOKEN."
    );
  }
  if (err === ERR_CANNOT_CONNECT) {
    return new HaError(
      "NETWORK_ERROR",
      "Cannot establish WebSocket connection to Home Assistant (/api/websocket)."
    );
  }
  if (err && typeof err === "object") {
    const obj = err as { code?: unknown; message?: unknown };
    const code = typeof obj.code === "string" ? obj.code.toLowerCase() : "";
    const message = typeof obj.message === "string" && obj.message ? obj.message : fallbackMessage;
    if (code === "unauthorized" || code === "invalid_auth") {
      return new HaError("UNAUTHORIZED", message);
    }
    if (code === "not_found") {
      return new HaError("NOT_FOUND", message);
    }
    if (code === "unknown_command") {
      return new HaError("UNSUPPORTED", message);
    }
    if (code === "invalid_format" || code === "invalid_info") {
      return new HaError("VALIDATION_ERROR", message);
    }
    return new HaError("UPSTREAM_ERROR", message);
  }
  return new HaError("UPSTREAM_ERROR", err instanceof Error ? err.message : fallbackMessage);
}

function defaultWsConnectionFactory(config: HaConfig): Promise<HaWsConnectionLike> {
  const auth = createLongLivedTokenAuth(config.baseUrl, config.accessToken);
  return createConnection({ auth }) as Promise<Connection>;
}

export class HaClient {
  private readonly fetchImpl: typeof fetch;
  private readonly wsConnectionFactory: (config: HaConfig) => Promise<HaWsConnectionLike>;
  private readonly restTimeoutMs: number;
  private readonly registryTtlMs: number;
  private readonly stateTtlMs: number;

  private capabilities: HaCapabilities | null = null;
  private wsConn: HaWsConnectionLike | null = null;
  private wsConnectPromise: Promise<HaWsConnectionLike> | null = null;
  private wsSubscribed = false;

  private readonly states = new Map<string, HaStateObject>();
  private readonly entities = new Map<string, HaEntityRegistryEntry>();
  private readonly devices = new Map<string, HaDeviceRegistryEntry>();
  private readonly areas = new Map<string, HaAreaRegistryEntry>();
  private readonly floors = new Map<string, HaFloorRegistryEntry>();
  private readonly labels = new Map<string, HaLabelRegistryEntry>();

  private statesLoadedAt = 0;
  private registriesLoadedAt = 0;
  private statesRefreshPromise: Promise<void> | null = null;
  private registriesRefreshPromise: Promise<void> | null = null;

  private readonly stateChangedListeners = new Set<(data: HaStateChangedData) => void>();
  private readonly automationTriggeredListeners = new Set<(data: HaAutomationTriggeredData) => void>();

  constructor(
    public readonly config: HaConfig,
    options: HaClientOptions = {}
  ) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.wsConnectionFactory = options.wsConnectionFactory ?? defaultWsConnectionFactory;
    this.restTimeoutMs = options.restTimeoutMs ?? DEFAULT_REST_TIMEOUT_MS;
    this.registryTtlMs = options.registryTtlMs ?? DEFAULT_REGISTRY_TTL_MS;
    this.stateTtlMs = options.stateTtlMs ?? DEFAULT_STATE_TTL_MS;
  }

  getTokenForRedaction(): string {
    return this.config.accessToken;
  }

  getCapabilities(): HaCapabilities | null {
    return this.capabilities;
  }

  isWsConnected(): boolean {
    if (!this.wsConn) return false;
    return this.wsConn.connected !== false;
  }

  onStateChanged(listener: (data: HaStateChangedData) => void): () => void {
    this.stateChangedListeners.add(listener);
    return () => {
      this.stateChangedListeners.delete(listener);
    };
  }

  onAutomationTriggered(listener: (data: HaAutomationTriggeredData) => void): () => void {
    this.automationTriggeredListeners.add(listener);
    return () => {
      this.automationTriggeredListeners.delete(listener);
    };
  }

  async verifyConnection(signal?: AbortSignal): Promise<HaCapabilities> {
    const raw = await this.restJson<HaApiConfigResponse>("/api/config", { signal });
    const components = new Set<string>(Array.isArray(raw.components) ? raw.components : []);
    this.capabilities = {
      version: typeof raw.version === "string" ? raw.version : "unknown",
      state: typeof raw.state === "string" ? raw.state : "UNKNOWN",
      locationName: typeof raw.location_name === "string" ? raw.location_name : "Home",
      timeZone: typeof raw.time_zone === "string" ? raw.time_zone : "UTC",
      components,
      hasRecorder: components.has("recorder"),
      hasLovelace: components.has("lovelace"),
      hasAutomation: components.has("automation"),
      hasScript: components.has("script"),
      hasScene: components.has("scene"),
      hasCamera: components.has("camera"),
      hasHassio: components.has("hassio"),
    };

    // Establish WebSocket opportunistically so live state cache and event bridge warm up early.
    try {
      await this.ensureWsConnected();
    } catch (err) {
      if (err instanceof HaError && err.code === "UNAUTHORIZED") {
        throw err;
      }
      // REST works even if WebSocket is transiently unavailable; WS tools will retry lazily.
      process.stderr.write(
        `[home-assistant] WebSocket warm-up skipped: ${sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          this.config.accessToken
        )}\n`
      );
    }

    return this.capabilities;
  }

  async ensureWsConnected(): Promise<HaWsConnectionLike> {
    if (this.wsConn && this.wsConn.connected !== false) {
      return this.wsConn;
    }
    if (this.wsConnectPromise) {
      return this.wsConnectPromise;
    }

    this.wsConnectPromise = (async () => {
      try {
        const conn = await this.wsConnectionFactory(this.config);
        this.wsConn = conn;
        this.wsSubscribed = false;
        await this.attachWsSubscriptions(conn);
        return conn;
      } catch (err) {
        this.wsConn = null;
        throw mapWsError(err, "Failed to connect to Home Assistant WebSocket API.");
      } finally {
        this.wsConnectPromise = null;
      }
    })();

    return this.wsConnectPromise;
  }

  private async attachWsSubscriptions(conn: HaWsConnectionLike): Promise<void> {
    if (this.wsSubscribed) return;
    this.wsSubscribed = true;

    conn.addEventListener?.("ready", () => {
      // After a reconnect, force state map reconciliation on the next index lookup.
      this.statesLoadedAt = 0;
    });

    await conn.subscribeEvents<HassEvent>((ev) => {
      const data = ev?.data as HaStateChangedData | undefined;
      if (!data || typeof data.entity_id !== "string") return;
      if (data.new_state) {
        this.states.set(data.entity_id, data.new_state);
      } else {
        this.states.delete(data.entity_id);
      }
      for (const listener of this.stateChangedListeners) {
        try {
          listener(data);
        } catch {
          // Listener isolation
        }
      }
    }, "state_changed");

    await conn.subscribeEvents<HassEvent>((ev) => {
      const data = (ev?.data ?? {}) as HaAutomationTriggeredData;
      for (const listener of this.automationTriggeredListeners) {
        try {
          listener(data);
        } catch {
          // Listener isolation
        }
      }
    }, "automation_triggered");
  }

  private async fetchRaw(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {}
  ): Promise<Response> {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = `${this.config.baseUrl}${normalizedPath}`;
    const timeoutMs = options.timeoutMs ?? this.restTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Request timeout")), timeoutMs);

    const onParentAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new HaError("TIMEOUT", "Request aborted.");
      }
      options.signal.addEventListener("abort", onParentAbort, { once: true });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.accessToken}`,
      Accept: "application/json",
      ...options.headers,
    };

    let bodyStr: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyStr = JSON.stringify(options.body);
    }

    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? "GET",
        headers,
        body: bodyStr,
        signal: controller.signal,
      });

      if (response.status === 401) {
        throw new HaError(
          "UNAUTHORIZED",
          "Home Assistant rejected HA_ACCESS_TOKEN (HTTP 401). Re-check or regenerate your Long-Lived Access Token.",
          401
        );
      }
      if (response.status === 403) {
        throw new HaError(
          "FORBIDDEN",
          "Home Assistant denied access (HTTP 403). Ensure the token belongs to an authorized user.",
          403
        );
      }
      if (response.status === 404) {
        throw new HaError("NOT_FOUND", `Home Assistant endpoint not found: ${normalizedPath}`, 404);
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const detail = sanitizeSecrets(text.trim().slice(0, 300), this.config.accessToken);
        throw new HaError(
          "UPSTREAM_ERROR",
          `Home Assistant REST ${options.method ?? "GET"} ${normalizedPath} failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
          response.status
        );
      }
      return response;
    } catch (err) {
      if (err instanceof HaError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new HaError(
          "TIMEOUT",
          `Home Assistant request timed out after ${timeoutMs}ms (${normalizedPath}).`
        );
      }
      const detail = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        this.config.accessToken
      );
      throw new HaError("NETWORK_ERROR", `Failed to reach Home Assistant (${normalizedPath}): ${detail}`);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  async restJson<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {}
  ): Promise<T> {
    const response = await this.fetchRaw(path, options);
    const text = await response.text();
    if (!text.trim()) {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new HaError(
        "UPSTREAM_ERROR",
        `Home Assistant returned non-JSON response for ${path}: ${text.slice(0, 160)}`
      );
    }
  }

  async restText(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {}
  ): Promise<string> {
    const response = await this.fetchRaw(path, {
      ...options,
      headers: { Accept: "text/plain, */*" },
    });
    return response.text();
  }

  async restBinary(
    path: string,
    options: { maxBytes?: number; signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{ buffer: Uint8Array; contentType: string }> {
    const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
    const response = await this.fetchRaw(path, {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 20_000,
      headers: { Accept: "image/*, */*" },
    });
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > maxBytes) {
      throw new HaError(
        "VALIDATION_ERROR",
        `Binary payload (${contentLength} bytes) exceeds maximum allowed size of ${maxBytes} bytes.`
      );
    }
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) {
      throw new HaError(
        "VALIDATION_ERROR",
        `Binary payload (${arrayBuffer.byteLength} bytes) exceeds maximum allowed size of ${maxBytes} bytes.`
      );
    }
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
    return { buffer: new Uint8Array(arrayBuffer), contentType };
  }

  async wsCall<T>(message: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new HaError("TIMEOUT", "WebSocket call aborted.");
    }
    const conn = await this.ensureWsConnected();
    try {
      const promise = conn.sendMessagePromise<T>(message);
      if (!signal) {
        return await promise;
      }
      return await new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new HaError("TIMEOUT", "WebSocket call aborted."));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
          (value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          }
        );
      });
    } catch (err) {
      throw mapWsError(err, `Home Assistant WebSocket command "${String(message.type ?? "unknown")}" failed.`);
    }
  }

  invalidateRegistries(): void {
    this.registriesLoadedAt = 0;
  }

  invalidateStates(): void {
    this.statesLoadedAt = 0;
  }

  async ensureIndex(options: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<HaIndexSnapshot> {
    const now = Date.now();
    const needStates =
      options.forceRefresh ||
      this.statesLoadedAt === 0 ||
      (!this.isWsConnected() && now - this.statesLoadedAt > this.stateTtlMs);
    const needRegistries =
      options.forceRefresh ||
      this.registriesLoadedAt === 0 ||
      now - this.registriesLoadedAt > this.registryTtlMs;

    const tasks: Promise<void>[] = [];
    if (needStates) {
      tasks.push(this.refreshStates(options.signal));
    }
    if (needRegistries) {
      tasks.push(this.refreshRegistries(options.signal));
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }

    return {
      states: this.states,
      entities: this.entities,
      devices: this.devices,
      areas: this.areas,
      floors: this.floors,
      labels: this.labels,
    };
  }

  private async refreshStates(signal?: AbortSignal): Promise<void> {
    if (this.statesRefreshPromise) {
      return this.statesRefreshPromise;
    }
    this.statesRefreshPromise = (async () => {
      const list = await this.restJson<HaStateObject[]>("/api/states", { signal, timeoutMs: 25_000 });
      this.states.clear();
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item.entity_id === "string") {
            this.states.set(item.entity_id, item);
          }
        }
      }
      this.statesLoadedAt = Date.now();
    })().finally(() => {
      this.statesRefreshPromise = null;
    });
    return this.statesRefreshPromise;
  }

  private async refreshRegistries(signal?: AbortSignal): Promise<void> {
    if (this.registriesRefreshPromise) {
      return this.registriesRefreshPromise;
    }
    this.registriesRefreshPromise = (async () => {
      const safeWsList = async <T>(type: string): Promise<T[]> => {
        try {
          const result = await this.wsCall<T[]>({ type }, signal);
          return Array.isArray(result) ? result : [];
        } catch (err) {
          if (err instanceof HaError && (err.code === "UNSUPPORTED" || err.code === "NETWORK_ERROR")) {
            return [];
          }
          throw err;
        }
      };

      const [entityList, deviceList, areaList, floorList, labelList] = await Promise.all([
        safeWsList<HaEntityRegistryEntry>("config/entity_registry/list"),
        safeWsList<HaDeviceRegistryEntry>("config/device_registry/list"),
        safeWsList<HaAreaRegistryEntry>("config/area_registry/list"),
        safeWsList<HaFloorRegistryEntry>("config/floor_registry/list"),
        safeWsList<HaLabelRegistryEntry>("config/label_registry/list"),
      ]);

      this.entities.clear();
      for (const e of entityList) {
        if (e?.entity_id) this.entities.set(e.entity_id, e);
      }
      this.devices.clear();
      for (const d of deviceList) {
        if (d?.id) this.devices.set(d.id, d);
      }
      this.areas.clear();
      for (const a of areaList) {
        if (a?.area_id) this.areas.set(a.area_id, a);
      }
      this.floors.clear();
      for (const f of floorList) {
        if (f?.floor_id) this.floors.set(f.floor_id, f);
      }
      this.labels.clear();
      for (const l of labelList) {
        if (l?.label_id) this.labels.set(l.label_id, l);
      }

      this.registriesLoadedAt = Date.now();
    })().finally(() => {
      this.registriesRefreshPromise = null;
    });
    return this.registriesRefreshPromise;
  }

  async getState(entityId: string, options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<HaStateObject | null> {
    const normalized = entityId.trim().toLowerCase();
    if (!options.fresh && this.isWsConnected() && this.statesLoadedAt > 0) {
      const cached = this.states.get(normalized);
      if (cached) return cached;
    }
    try {
      const live = await this.restJson<HaStateObject>(
        `/api/states/${encodeURIComponent(normalized)}`,
        { signal: options.signal }
      );
      if (live && typeof live.entity_id === "string") {
        this.states.set(live.entity_id, live);
        return live;
      }
      return null;
    } catch (err) {
      if (err instanceof HaError && err.code === "NOT_FOUND") {
        return null;
      }
      throw err;
    }
  }

  async getConfigSnapshot(
    kind: "automation" | "script" | "scene",
    id: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | null> {
    try {
      return await this.restJson<Record<string, unknown>>(
        `/api/config/${kind}/config/${encodeURIComponent(id)}`,
        { signal }
      );
    } catch (err) {
      if (err instanceof HaError && err.code === "NOT_FOUND") {
        return null;
      }
      throw err;
    }
  }

  async getDashboardSnapshot(
    urlPath?: string | null,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | null> {
    try {
      const payload: Record<string, unknown> = { type: "lovelace/config" };
      if (urlPath) payload.url_path = urlPath;
      return await this.wsCall<Record<string, unknown>>(payload, signal);
    } catch (err) {
      if (err instanceof HaError && err.code === "NOT_FOUND") {
        return null;
      }
      throw err;
    }
  }

  close(): void {
    try {
      this.wsConn?.close();
    } catch {
      // Ignore close errors during shutdown
    }
    this.wsConn = null;
    this.wsSubscribed = false;
  }
}
