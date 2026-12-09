import type { HaClient } from "./client";
import type { HaEventBridge } from "./event-bridge";
import { HaError, type HaStateObject, type HaToolDefinition } from "./types";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function downsample<T>(items: T[], maxPoints: number): T[] {
  if (items.length <= maxPoints || maxPoints < 2) return items.slice(0, Math.max(1, maxPoints));
  const out: T[] = [];
  const step = (items.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(items[Math.round(i * step)]!);
  }
  return out;
}

function summarizeState(state: HaStateObject, includeAttributes: boolean): Record<string, unknown> {
  if (includeAttributes) {
    return {
      entity_id: state.entity_id,
      state: state.state,
      attributes: state.attributes,
      last_changed: state.last_changed,
      last_updated: state.last_updated,
    };
  }
  return {
    entity_id: state.entity_id,
    state: state.state,
    friendly_name: state.attributes?.friendly_name,
    unit_of_measurement: state.attributes?.unit_of_measurement,
    device_class: state.attributes?.device_class,
    last_changed: state.last_changed,
  };
}

export function createReadTools(bridge: HaEventBridge): HaToolDefinition[] {
  const haSystemInfo: HaToolDefinition = {
    name: "ha_system_info",
    description:
      "Get Home Assistant instance metadata, version, detected capabilities, WebSocket health, access profile, and active watch rule count.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    run: async (_args, client, signal) => {
      const caps = client.getCapabilities() ?? (await client.verifyConnection(signal));
      return {
        version: caps.version,
        state: caps.state,
        locationName: caps.locationName,
        timeZone: caps.timeZone,
        componentCount: caps.components.size,
        capabilities: {
          recorder: caps.hasRecorder,
          lovelace: caps.hasLovelace,
          automation: caps.hasAutomation,
          script: caps.hasScript,
          scene: caps.hasScene,
          camera: caps.hasCamera,
          hassio: caps.hasHassio,
        },
        connector: {
          accessProfile: client.config.accessProfile,
          allowedHighRiskDomains: [...client.config.allowedHighRiskDomains],
          wsConnected: client.isWsConnected(),
          activeWatchRules: bridge.listRules().length,
        },
      };
    },
  };

  const haSearchEntities: HaToolDefinition = {
    name: "ha_search_entities",
    description:
      "Search Home Assistant entities using the in-memory indexed state and registry cache. Filter by keyword, domain, area, or current state without dumping the entire instance.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          description: "Optional keyword matching entity_id, friendly_name, device name, area name, or labels.",
        },
        domain: {
          type: "string",
          description: "Optional Home Assistant domain filter (e.g. light, climate, binary_sensor, switch).",
        },
        area: {
          type: "string",
          description: "Optional area_id or area display name substring filter.",
        },
        state: {
          type: "string",
          description: "Optional exact state value filter (e.g. on, off, unavailable, home).",
        },
        includeDisabled: {
          type: "boolean",
          description: "Include disabled registry entities (default false).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum items to return (default 30, max 100).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Pagination offset (default 0).",
        },
        forceRefresh: {
          type: "boolean",
          description: "Force refreshing cached states and registries from Home Assistant.",
        },
      },
    },
    run: async (args, client, signal) => {
      const index = await client.ensureIndex({
        forceRefresh: args.forceRefresh === true,
        signal,
      });

      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const domainFilter = typeof args.domain === "string" ? args.domain.trim().toLowerCase() : "";
      const areaFilter = typeof args.area === "string" ? args.area.trim().toLowerCase() : "";
      const stateFilter = typeof args.state === "string" ? args.state.trim().toLowerCase() : "";
      const includeDisabled = args.includeDisabled === true;
      const limit = Math.max(1, Math.min(100, Number(args.limit ?? 30) || 30));
      const offset = Math.max(0, Number(args.offset ?? 0) || 0);

      const matches: Array<Record<string, unknown>> = [];

      for (const [entityId, st] of index.states) {
        const reg = index.entities.get(entityId);
        if (!includeDisabled && reg?.disabled_by) continue;

        const domain = entityId.split(".")[0] ?? "";
        if (domainFilter && domain !== domainFilter) continue;
        if (stateFilter && st.state.toLowerCase() !== stateFilter) continue;

        const device = reg?.device_id ? index.devices.get(reg.device_id) : undefined;
        const areaId = reg?.area_id ?? device?.area_id ?? null;
        const areaObj = areaId ? index.areas.get(areaId) : undefined;
        const areaName = areaObj?.name ?? null;

        if (areaFilter) {
          const idHit = areaId?.toLowerCase() === areaFilter;
          const nameHit = areaName?.toLowerCase().includes(areaFilter) ?? false;
          if (!idHit && !nameHit) continue;
        }

        const friendlyName =
          typeof st.attributes?.friendly_name === "string" && st.attributes.friendly_name
            ? st.attributes.friendly_name
            : reg?.name ?? reg?.original_name ?? entityId;
        const deviceName = device?.name_by_user ?? device?.name ?? null;
        const labels = reg?.labels ?? [];

        if (query) {
          const haystack = [
            entityId,
            friendlyName,
            areaId ?? "",
            areaName ?? "",
            deviceName ?? "",
            ...labels,
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(query)) continue;
        }

        matches.push({
          entity_id: entityId,
          name: friendlyName,
          domain,
          state: st.state,
          unit: st.attributes?.unit_of_measurement ?? null,
          device_class: st.attributes?.device_class ?? null,
          area_id: areaId,
          area_name: areaName,
          device_name: deviceName,
          labels,
          last_changed: st.last_changed ?? null,
        });
      }

      matches.sort((a, b) => String(a.entity_id).localeCompare(String(b.entity_id)));
      const sliced = matches.slice(offset, offset + limit);
      return {
        total: matches.length,
        offset,
        limit,
        items: sliced,
      };
    },
  };

  const haListTopology: HaToolDefinition = {
    name: "ha_list_topology",
    description:
      "List Home Assistant floors, areas (with entity/device counts), and labels to understand home layout.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        forceRefresh: {
          type: "boolean",
          description: "Force refreshing cached registries from Home Assistant.",
        },
      },
    },
    run: async (args, client, signal) => {
      const index = await client.ensureIndex({
        forceRefresh: args.forceRefresh === true,
        signal,
      });

      const areaEntityCounts = new Map<string, number>();
      const areaDeviceCounts = new Map<string, number>();

      for (const device of index.devices.values()) {
        if (device.area_id) {
          areaDeviceCounts.set(device.area_id, (areaDeviceCounts.get(device.area_id) ?? 0) + 1);
        }
      }
      for (const [entityId] of index.states) {
        const reg = index.entities.get(entityId);
        const device = reg?.device_id ? index.devices.get(reg.device_id) : undefined;
        const areaId = reg?.area_id ?? device?.area_id;
        if (areaId) {
          areaEntityCounts.set(areaId, (areaEntityCounts.get(areaId) ?? 0) + 1);
        }
      }

      return {
        summary: {
          totalStates: index.states.size,
          totalEntities: index.entities.size,
          totalDevices: index.devices.size,
          totalAreas: index.areas.size,
          totalFloors: index.floors.size,
          totalLabels: index.labels.size,
        },
        floors: [...index.floors.values()].map((f) => ({
          floor_id: f.floor_id,
          name: f.name,
          level: f.level ?? null,
          aliases: f.aliases ?? [],
        })),
        areas: [...index.areas.values()].map((a) => ({
          area_id: a.area_id,
          name: a.name,
          floor_id: a.floor_id ?? null,
          aliases: a.aliases ?? [],
          labels: a.labels ?? [],
          entityCount: areaEntityCounts.get(a.area_id) ?? 0,
          deviceCount: areaDeviceCounts.get(a.area_id) ?? 0,
        })),
        labels: [...index.labels.values()].map((l) => ({
          label_id: l.label_id,
          name: l.name,
          color: l.color ?? null,
          description: l.description ?? null,
        })),
      };
    },
  };

  const haGetStates: HaToolDefinition = {
    name: "ha_get_states",
    description: "Fetch exact current state and attributes for 1 to 50 specific entity IDs.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["entity_ids"],
      properties: {
        entity_ids: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string", minLength: 3 },
          description: "Entity IDs to inspect (1-50).",
        },
        includeAttributes: {
          type: "boolean",
          description: "Include full attributes object (default true).",
        },
        fresh: {
          type: "boolean",
          description: "Bypass local state cache and fetch directly via REST (default false).",
        },
      },
    },
    run: async (args, client, signal) => {
      const ids = (args.entity_ids as string[]).map((s) => s.trim().toLowerCase()).filter(Boolean);
      const includeAttributes = args.includeAttributes !== false;
      const fresh = args.fresh === true;
      const states: Array<Record<string, unknown>> = [];
      const missing: string[] = [];

      const fetched = await Promise.all(
        ids.map(async (id) => ({ id, state: await client.getState(id, { fresh, signal }) }))
      );
      for (const item of fetched) {
        if (item.state) {
          states.push(summarizeState(item.state, includeAttributes));
        } else {
          missing.push(item.id);
        }
      }
      return { states, missing };
    },
  };

  const haListServices: HaToolDefinition = {
    name: "ha_list_services",
    description:
      "List available Home Assistant service domains and actions with field names, filtered by domain or keyword.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        domain: {
          type: "string",
          description: "Filter by exact domain (e.g. light, climate, media_player, notify).",
        },
        query: {
          type: "string",
          description: "Optional keyword matching domain, service name, or description.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum service entries to return (default 40).",
        },
      },
    },
    run: async (args, client, signal) => {
      interface RawServiceDomain {
        domain: string;
        services: Record<
          string,
          { name?: string; description?: string; fields?: Record<string, unknown> }
        >;
      }
      const list = await client.restJson<RawServiceDomain[]>("/api/services", { signal });
      const domainFilter = typeof args.domain === "string" ? args.domain.trim().toLowerCase() : "";
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const limit = Math.max(1, Math.min(100, Number(args.limit ?? 40) || 40));

      const items: Array<Record<string, unknown>> = [];
      for (const entry of Array.isArray(list) ? list : []) {
        if (domainFilter && entry.domain.toLowerCase() !== domainFilter) continue;
        for (const [serviceName, def] of Object.entries(entry.services ?? {})) {
          if (query) {
            const hay = `${entry.domain}.${serviceName} ${def?.name ?? ""} ${def?.description ?? ""}`.toLowerCase();
            if (!hay.includes(query)) continue;
          }
          items.push({
            domain: entry.domain,
            service: serviceName,
            name: def?.name ?? serviceName,
            description: def?.description ?? "",
            fields: Object.keys(def?.fields ?? {}),
          });
        }
      }
      return {
        total: items.length,
        items: items.slice(0, limit),
      };
    },
  };

  const haGetHistory: HaToolDefinition = {
    name: "ha_get_history",
    description:
      "Retrieve state change history for 1 to 10 entities over a time window, with automatic downsampling to keep output concise.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["entity_ids"],
      properties: {
        entity_ids: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: { type: "string", minLength: 3 },
          description: "Entity IDs to query history for (1-10).",
        },
        hours: {
          type: "number",
          minimum: 0.1,
          maximum: 168,
          description: "Lookback window in hours (default 24, max 168).",
        },
        endTime: {
          type: "string",
          description: "Optional ISO-8601 end timestamp (defaults to now).",
        },
        includeAttributes: {
          type: "boolean",
          description: "Include attributes on history points (default false for minimal payload).",
        },
        maxPointsPerEntity: {
          type: "integer",
          minimum: 2,
          maximum: 200,
          description: "Maximum data points returned per entity (default 60).",
        },
      },
    },
    run: async (args, client, signal) => {
      const entityIds = (args.entity_ids as string[]).map((s) => s.trim().toLowerCase());
      const hours = Math.max(0.1, Math.min(168, Number(args.hours ?? 24) || 24));
      const endMs =
        typeof args.endTime === "string" && args.endTime.trim()
          ? Date.parse(args.endTime)
          : Date.now();
      if (!Number.isFinite(endMs)) {
        throw new HaError("VALIDATION_ERROR", "endTime must be a valid ISO-8601 timestamp.");
      }
      const startIso = new Date(endMs - hours * 3600_000).toISOString();
      const endIso = new Date(endMs).toISOString();
      const includeAttributes = args.includeAttributes === true;
      const maxPoints = Math.max(2, Math.min(200, Number(args.maxPointsPerEntity ?? 60) || 60));

      const params = new URLSearchParams({
        filter_entity_id: entityIds.join(","),
        end_time: endIso,
      });
      if (!includeAttributes) {
        params.set("minimal_response", "1");
        params.set("no_attributes", "1");
      }

      const raw = await client.restJson<Array<Array<Record<string, unknown>>>>(
        `/api/history/period/${encodeURIComponent(startIso)}?${params.toString()}`,
        { signal, timeoutMs: 25_000 }
      );

      const series = (Array.isArray(raw) ? raw : []).map((points) => {
        const entityId = String(points[0]?.entity_id ?? "");
        const compact = points.map((p) =>
          includeAttributes
            ? { state: p.state, last_changed: p.last_changed, attributes: p.attributes }
            : { state: p.state, last_changed: p.last_changed }
        );
        return {
          entity_id: entityId,
          totalPoints: compact.length,
          points: downsample(compact, maxPoints),
        };
      });

      return { startTime: startIso, endTime: endIso, series };
    },
  };

  const haGetLogbook: HaToolDefinition = {
    name: "ha_get_logbook",
    description: "Fetch human-readable Home Assistant logbook entries for recent events and triggers.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        entity_id: {
          type: "string",
          description: "Optional entity_id to filter logbook entries.",
        },
        hours: {
          type: "number",
          minimum: 0.1,
          maximum: 168,
          description: "Lookback window in hours (default 12, max 168).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum entries to return (default 50).",
        },
      },
    },
    run: async (args, client, signal) => {
      const hours = Math.max(0.1, Math.min(168, Number(args.hours ?? 12) || 12));
      const limit = Math.max(1, Math.min(200, Number(args.limit ?? 50) || 50));
      const startIso = new Date(Date.now() - hours * 3600_000).toISOString();
      const params = new URLSearchParams();
      if (typeof args.entity_id === "string" && args.entity_id.trim()) {
        params.set("entity", args.entity_id.trim().toLowerCase());
      }
      const queryStr = params.toString();
      const entries = await client.restJson<Array<Record<string, unknown>>>(
        `/api/logbook/${encodeURIComponent(startIso)}${queryStr ? `?${queryStr}` : ""}`,
        { signal, timeoutMs: 25_000 }
      );
      const list = Array.isArray(entries) ? entries : [];
      return {
        startTime: startIso,
        total: list.length,
        entries: list.slice(-limit),
      };
    },
  };

  const haGetStatistics: HaToolDefinition = {
    name: "ha_get_statistics",
    description:
      "Query Home Assistant long-term recorder statistics (energy, temperature, humidity trends) or list available statistic IDs.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list_ids", "query"],
          description: "'list_ids' lists available statistic IDs; 'query' fetches aggregated periods (default 'query').",
        },
        statistic_ids: {
          type: "array",
          items: { type: "string" },
          description: "Statistic IDs (usually entity_ids) to query when action='query'.",
        },
        statistic_type: {
          type: "string",
          enum: ["mean", "sum", "state"],
          description: "Optional filter for action='list_ids'.",
        },
        hours: {
          type: "number",
          minimum: 1,
          maximum: 8760,
          description: "Lookback window in hours for action='query' (default 24).",
        },
        period: {
          type: "string",
          enum: ["5minute", "hour", "day", "week", "month"],
          description: "Aggregation period (default 'hour').",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Limit returned statistic IDs for action='list_ids' (default 50).",
        },
      },
    },
    run: async (args, client, signal) => {
      const action = args.action === "list_ids" ? "list_ids" : "query";
      if (action === "list_ids") {
        const msg: Record<string, unknown> = { type: "recorder/list_statistic_ids" };
        if (typeof args.statistic_type === "string") {
          msg.statistic_type = args.statistic_type;
        }
        const ids = await client.wsCall<Array<Record<string, unknown>>>(msg, signal);
        const list = Array.isArray(ids) ? ids : [];
        const limit = Math.max(1, Math.min(200, Number(args.limit ?? 50) || 50));
        return { total: list.length, items: list.slice(0, limit) };
      }

      const statisticIds = Array.isArray(args.statistic_ids)
        ? (args.statistic_ids as string[]).map((s) => s.trim()).filter(Boolean)
        : [];
      if (statisticIds.length === 0) {
        throw new HaError(
          "VALIDATION_ERROR",
          "statistic_ids is required when action='query'. Use action='list_ids' to discover available IDs."
        );
      }
      const hours = Math.max(1, Math.min(8760, Number(args.hours ?? 24) || 24));
      const period = typeof args.period === "string" ? args.period : "hour";
      const endTime = new Date().toISOString();
      const startTime = new Date(Date.now() - hours * 3600_000).toISOString();
      const data = await client.wsCall<Record<string, unknown>>(
        {
          type: "recorder/statistics_during_period",
          start_time: startTime,
          end_time: endTime,
          statistic_ids: statisticIds,
          period,
        },
        signal
      );
      return { startTime, endTime, period, statistics: data };
    },
  };

  const haGetTraces: HaToolDefinition = {
    name: "ha_get_traces",
    description:
      "List recent execution traces for automations or scripts, or inspect a specific trace run by item_id and run_id.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["automation", "script"],
          description: "Trace domain ('automation' or 'script').",
        },
        item_id: {
          type: "string",
          description: "Optional automation/script config ID.",
        },
        run_id: {
          type: "string",
          description: "Optional run_id (requires item_id) to fetch full step-by-step trace details.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum trace summaries to return when listing (default 20).",
        },
      },
    },
    run: async (args, client, signal) => {
      const domain = String(args.domain);
      const itemId = typeof args.item_id === "string" ? args.item_id.trim() : "";
      const runId = typeof args.run_id === "string" ? args.run_id.trim() : "";

      if (runId) {
        if (!itemId) {
          throw new HaError("VALIDATION_ERROR", "item_id is required when requesting a specific run_id.");
        }
        const trace = await client.wsCall<Record<string, unknown>>(
          { type: "trace/get", domain, item_id: itemId, run_id: runId },
          signal
        );
        return { domain, item_id: itemId, run_id: runId, trace };
      }

      const msg: Record<string, unknown> = { type: "trace/list", domain };
      if (itemId) msg.item_id = itemId;
      const traces = await client.wsCall<Array<Record<string, unknown>>>(msg, signal);
      const list = Array.isArray(traces) ? traces : [];
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 20) || 20));
      return { domain, item_id: itemId || null, total: list.length, traces: list.slice(0, limit) };
    },
  };

  const haGetErrorLog: HaToolDefinition = {
    name: "ha_get_error_log",
    description:
      "Inspect Home Assistant system error and warning logs. Uses WebSocket system_log/list as primary source (compatible with HA 2026+) with automatic fallback to REST /api/error_log on older setups.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        level: {
          type: "string",
          enum: ["WARNING", "ERROR", "CRITICAL"],
          description: "Optional log level filter.",
        },
        query: {
          type: "string",
          description: "Optional substring filter on logger name or message.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum log entries to return (default 30).",
        },
      },
    },
    run: async (args, client, signal) => {
      const level = typeof args.level === "string" ? args.level.toUpperCase() : "";
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const limit = Math.max(1, Math.min(100, Number(args.limit ?? 30) || 30));

      try {
        const entries = await client.wsCall<Array<Record<string, unknown>>>(
          { type: "system_log/list" },
          signal
        );
        let list = Array.isArray(entries) ? entries : [];
        if (level) {
          list = list.filter((e) => String(e.level ?? "").toUpperCase() === level);
        }
        if (query) {
          list = list.filter((e) => {
            const hay = `${e.name ?? ""} ${JSON.stringify(e.message ?? "")} ${e.exception ?? ""}`.toLowerCase();
            return hay.includes(query);
          });
        }
        return {
          source: "ws:system_log/list",
          total: list.length,
          entries: list.slice(0, limit).map((e) => ({
            level: e.level,
            name: e.name,
            message: Array.isArray(e.message) ? e.message.join("\n") : e.message,
            count: e.count,
            timestamp: e.timestamp,
            first_occurred: e.first_occurred,
            source: e.source,
            exception: typeof e.exception === "string" ? e.exception.slice(0, 1000) : undefined,
          })),
        };
      } catch (err) {
        if (
          !(
            err instanceof HaError &&
            (err.code === "UNSUPPORTED" || err.code === "NETWORK_ERROR")
          )
        ) {
          throw err;
        }
        const text = await client.restText("/api/error_log", { signal });
        let lines = text.split(/\r?\n/).filter(Boolean);
        if (level) {
          lines = lines.filter((line) => line.toUpperCase().includes(level));
        }
        if (query) {
          lines = lines.filter((line) => line.toLowerCase().includes(query));
        }
        return {
          source: "rest:/api/error_log",
          total: lines.length,
          lines: lines.slice(-limit),
        };
      }
    },
  };

  const haRenderTemplate: HaToolDefinition = {
    name: "ha_render_template",
    description:
      "Evaluate a Jinja2 template expression on Home Assistant (read-only) to test conditions or compute summaries.",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["template"],
      properties: {
        template: {
          type: "string",
          minLength: 1,
          description: "Jinja2 template string to evaluate.",
        },
      },
    },
    run: async (args, client, signal) => {
      const template = String(args.template);
      const rendered = await client.restText("/api/template", {
        method: "POST",
        body: { template },
        signal,
      });
      return { rendered };
    },
  };

  const haGetCameraSnapshot: HaToolDefinition = {
    name: "ha_get_camera_snapshot",
    description:
      "Fetch a live image snapshot from a Home Assistant camera entity (camera.*) and return it directly as an image content block (max 4MB).",
    minProfile: "read_only",
    annotations: READ_ONLY_ANNOTATIONS,
    rawContent: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["entity_id"],
      properties: {
        entity_id: {
          type: "string",
          pattern: "^camera\\.[a-z0-9_]+$",
          description: "Camera entity ID starting with 'camera.'.",
        },
      },
    },
    run: async (args, client, signal) => {
      const entityId = String(args.entity_id).trim().toLowerCase();
      const { buffer, contentType } = await client.restBinary(
        `/api/camera_proxy/${encodeURIComponent(entityId)}`,
        { maxBytes: 4 * 1024 * 1024, signal }
      );
      return [
        {
          type: "image",
          data: Buffer.from(buffer).toString("base64"),
          mimeType: contentType,
        },
        {
          type: "text",
          text: JSON.stringify({
            entity_id: entityId,
            mimeType: contentType,
            bytes: buffer.byteLength,
          }),
        },
      ];
    },
  };

  return [
    haSystemInfo,
    haSearchEntities,
    haListTopology,
    haGetStates,
    haListServices,
    haGetHistory,
    haGetLogbook,
    haGetStatistics,
    haGetTraces,
    haGetErrorLog,
    haRenderTemplate,
    haGetCameraSnapshot,
  ];
}
