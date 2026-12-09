import { HaError, type HaToolDefinition } from "./types";

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const ADMIN_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const HELPER_TYPES = [
  "input_boolean",
  "input_number",
  "input_text",
  "input_select",
  "input_datetime",
  "timer",
  "counter",
] as const;

function buildDashboardOutline(config: Record<string, unknown>): Record<string, unknown> {
  const views = Array.isArray(config.views) ? config.views : [];
  return {
    title: config.title ?? null,
    viewCount: views.length,
    views: views.map((view, index) => {
      const v = (view && typeof view === "object" ? view : {}) as Record<string, unknown>;
      const cards = Array.isArray(v.cards) ? v.cards : [];
      const sections = Array.isArray(v.sections) ? v.sections : [];
      const sectionCards = sections.reduce((sum, s) => {
        const sc = s && typeof s === "object" ? (s as Record<string, unknown>).cards : undefined;
        return sum + (Array.isArray(sc) ? sc.length : 0);
      }, 0);
      return {
        index,
        title: v.title ?? null,
        path: v.path ?? null,
        type: v.type ?? "masonry",
        cardCount: cards.length,
        sectionCount: sections.length,
        sectionCardCount: sectionCards,
      };
    }),
  };
}

export function createAdminTools(): HaToolDefinition[] {
  const haListAutomationsScriptsScenes: HaToolDefinition = {
    name: "ha_list_automations_scripts_scenes",
    description:
      "List Home Assistant automations, scripts, and scenes with their config IDs, state, and last triggered timestamp.",
    minProfile: "read_only",
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: {
          type: "string",
          enum: ["all", "automation", "script", "scene"],
          description: "Filter by type (default 'all').",
        },
        query: {
          type: "string",
          description: "Optional keyword matching entity_id, name, or config id.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum items to return (default 50).",
        },
      },
    },
    run: async (args, client, signal) => {
      const index = await client.ensureIndex({ signal });
      const kind = typeof args.kind === "string" ? args.kind : "all";
      const allowedDomains =
        kind === "all" ? new Set(["automation", "script", "scene"]) : new Set([kind]);
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const limit = Math.max(1, Math.min(200, Number(args.limit ?? 50) || 50));

      const items: Array<Record<string, unknown>> = [];
      for (const [entityId, st] of index.states) {
        const domain = entityId.split(".")[0] ?? "";
        if (!allowedDomains.has(domain)) continue;
        const name = String(st.attributes?.friendly_name ?? entityId);
        const configId = st.attributes?.id != null ? String(st.attributes.id) : entityId.split(".")[1] ?? "";
        if (query) {
          const hay = `${entityId} ${name} ${configId}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }
        items.push({
          kind: domain,
          entity_id: entityId,
          id: configId,
          name,
          state: st.state,
          last_triggered: st.attributes?.last_triggered ?? null,
          mode: st.attributes?.mode ?? null,
        });
      }

      items.sort((a, b) => String(a.entity_id).localeCompare(String(b.entity_id)));
      return {
        total: items.length,
        items: items.slice(0, limit),
      };
    },
  };

  const haGetConfigItem: HaToolDefinition = {
    name: "ha_get_config_item",
    description:
      "Read the full JSON configuration of a specific UI-managed automation, script, or scene by its config ID.",
    minProfile: "read_only",
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "id"],
      properties: {
        kind: {
          type: "string",
          enum: ["automation", "script", "scene"],
          description: "Configuration type.",
        },
        id: {
          type: "string",
          minLength: 1,
          description: "Config ID (from ha_list_automations_scripts_scenes).",
        },
      },
    },
    run: async (args, client, signal) => {
      const kind = args.kind as "automation" | "script" | "scene";
      const id = String(args.id).trim();
      const config = await client.restJson<Record<string, unknown>>(
        `/api/config/${kind}/config/${encodeURIComponent(id)}`,
        { signal }
      );
      return { kind, id, config };
    },
  };

  const makeConfigMutator = (
    kind: "automation" | "script" | "scene",
    toolName: string,
    description: string
  ): HaToolDefinition => ({
    name: toolName,
    description,
    minProfile: "admin",
    annotations: ADMIN_WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action", "id"],
      properties: {
        action: {
          type: "string",
          enum: ["save", "delete"],
          description: "'save' creates or updates the config; 'delete' removes it.",
        },
        id: {
          type: "string",
          minLength: 1,
          description: "Stable config ID (alphanumeric/underscores recommended).",
        },
        config: {
          type: "object",
          additionalProperties: true,
          description: "Full configuration object required when action='save'.",
        },
      },
    },
    run: async (args, client, signal) => {
      const action = String(args.action);
      const id = String(args.id).trim();
      if (!id) {
        throw new HaError("VALIDATION_ERROR", "id must not be empty.");
      }

      const previousConfig = await client.getConfigSnapshot(kind, id, signal);

      if (action === "delete") {
        await client.restJson<unknown>(`/api/config/${kind}/config/${encodeURIComponent(id)}`, {
          method: "DELETE",
          signal,
        });
        client.invalidateStates();
        client.invalidateRegistries();
        return { kind, action: "delete", id, deleted: true, previousConfig };
      }

      if (!args.config || typeof args.config !== "object" || Array.isArray(args.config)) {
        throw new HaError("VALIDATION_ERROR", 'Field "config" object is required when action="save".');
      }

      await client.restJson<unknown>(`/api/config/${kind}/config/${encodeURIComponent(id)}`, {
        method: "POST",
        body: args.config,
        signal,
      });

      const currentConfig = await client.getConfigSnapshot(kind, id, signal);
      client.invalidateStates();
      client.invalidateRegistries();

      return {
        kind,
        action: "save",
        id,
        saved: true,
        previousConfig,
        currentConfig,
      };
    },
  });

  const haSaveAutomation = makeConfigMutator(
    "automation",
    "ha_save_automation",
    "Create, update, or delete a Home Assistant automation (admin profile). Automatically captures a pre-write previousConfig snapshot for rollback."
  );

  const haSaveScript = makeConfigMutator(
    "script",
    "ha_save_script",
    "Create, update, or delete a Home Assistant script (admin profile). Automatically captures a pre-write previousConfig snapshot for rollback."
  );

  const haSaveScene = makeConfigMutator(
    "scene",
    "ha_save_scene",
    "Create, update, or delete a Home Assistant scene (admin profile). Automatically captures a pre-write previousConfig snapshot for rollback."
  );

  const haManageHelper: HaToolDefinition = {
    name: "ha_manage_helper",
    description:
      "List, create, update, or delete Home Assistant input/timer/counter helpers via WebSocket API (admin profile).",
    minProfile: "admin",
    annotations: ADMIN_WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["helperType", "action"],
      properties: {
        helperType: {
          type: "string",
          enum: [...HELPER_TYPES],
          description: "Helper domain type.",
        },
        action: {
          type: "string",
          enum: ["list", "create", "update", "delete"],
          description: "Operation to perform.",
        },
        id: {
          type: "string",
          description: "Helper ID (required for update and delete).",
        },
        data: {
          type: "object",
          additionalProperties: true,
          description: "Helper configuration fields (e.g. name, icon, min, max, options).",
        },
      },
    },
    run: async (args, client, signal) => {
      const helperType = String(args.helperType);
      const action = String(args.action);
      const id = typeof args.id === "string" ? args.id.trim() : "";
      const data =
        args.data && typeof args.data === "object" && !Array.isArray(args.data)
          ? (args.data as Record<string, unknown>)
          : {};

      const payload: Record<string, unknown> = {
        type: `${helperType}/${action}`,
      };

      if (action === "update" || action === "delete") {
        if (!id) {
          throw new HaError("VALIDATION_ERROR", `id is required for ${helperType}/${action}.`);
        }
        payload[`${helperType}_id`] = id;
      }

      if (action === "create" || action === "update") {
        Object.assign(payload, data);
      }

      const result = await client.wsCall<unknown>(payload, signal);
      if (action !== "list") {
        client.invalidateStates();
        client.invalidateRegistries();
      }
      return { helperType, action, id: id || null, result };
    },
  };

  const haManageOrganization: HaToolDefinition = {
    name: "ha_manage_organization",
    description:
      "Create, update, or delete Home Assistant areas, floors, labels, or update entity/device registry assignments (admin profile).",
    minProfile: "admin",
    annotations: ADMIN_WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target", "action"],
      properties: {
        target: {
          type: "string",
          enum: ["area", "floor", "label", "entity", "device"],
          description: "Registry target to modify.",
        },
        action: {
          type: "string",
          enum: ["create", "update", "delete"],
          description: "Registry action (entity/device only support 'update'; entity also supports 'delete').",
        },
        id: {
          type: "string",
          description: "Target identifier (area_id, floor_id, label_id, entity_id, or device_id) for update/delete.",
        },
        data: {
          type: "object",
          additionalProperties: true,
          description: "Registry fields to set (e.g. name, floor_id, area_id, labels, aliases, disabled_by).",
        },
      },
    },
    run: async (args, client, signal) => {
      const target = String(args.target);
      const action = String(args.action);
      const id = typeof args.id === "string" ? args.id.trim() : "";
      const data =
        args.data && typeof args.data === "object" && !Array.isArray(args.data)
          ? (args.data as Record<string, unknown>)
          : {};

      if ((target === "entity" || target === "device") && action === "create") {
        throw new HaError("VALIDATION_ERROR", `Registry "${target}" does not support action="create".`);
      }
      if (target === "device" && action === "delete") {
        throw new HaError("VALIDATION_ERROR", 'Registry "device" does not support action="delete".');
      }

      const idKeyMap: Record<string, string> = {
        area: "area_id",
        floor: "floor_id",
        label: "label_id",
        entity: "entity_id",
        device: "device_id",
      };
      const wsAction = target === "entity" && action === "delete" ? "remove" : action;
      const payload: Record<string, unknown> = {
        type: `config/${target}_registry/${wsAction}`,
        ...data,
      };

      if (action === "update" || action === "delete") {
        if (!id) {
          throw new HaError("VALIDATION_ERROR", `id is required for ${target} ${action}.`);
        }
        payload[idKeyMap[target]!] = id;
      }

      const result = await client.wsCall<unknown>(payload, signal);
      client.invalidateRegistries();
      return { target, action, id: id || null, result };
    },
  };

  const haGetDashboard: HaToolDefinition = {
    name: "ha_get_dashboard",
    description:
      "List Lovelace dashboards or fetch a dashboard's outline/full configuration via WebSocket.",
    minProfile: "read_only",
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          enum: ["list", "get"],
          description: "'list' enumerates dashboards; 'get' fetches one dashboard config (default 'get').",
        },
        urlPath: {
          type: "string",
          description: "Dashboard url_path (omit for the default Overview dashboard).",
        },
        mode: {
          type: "string",
          enum: ["outline", "full"],
          description: "'outline' returns compact view/card summary (default); 'full' returns complete config JSON.",
        },
      },
    },
    run: async (args, client, signal) => {
      const action = args.action === "list" ? "list" : "get";
      if (action === "list") {
        const dashboards = await client.wsCall<Array<Record<string, unknown>>>(
          { type: "lovelace/dashboards/list" },
          signal
        );
        return { dashboards: Array.isArray(dashboards) ? dashboards : [] };
      }

      const urlPath = typeof args.urlPath === "string" && args.urlPath.trim() ? args.urlPath.trim() : null;
      const mode = args.mode === "full" ? "full" : "outline";
      const payload: Record<string, unknown> = { type: "lovelace/config" };
      if (urlPath) payload.url_path = urlPath;
      const config = await client.wsCall<Record<string, unknown>>(payload, signal);

      if (mode === "outline") {
        return {
          urlPath,
          mode,
          outline: buildDashboardOutline(config ?? {}),
        };
      }
      return { urlPath, mode, config };
    },
  };

  const haSaveDashboard: HaToolDefinition = {
    name: "ha_save_dashboard",
    description:
      "Save a Storage-mode Lovelace dashboard configuration (admin profile). Rejects YAML-mode dashboards and returns a pre-write previousConfig snapshot.",
    minProfile: "admin",
    annotations: ADMIN_WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["config"],
      properties: {
        urlPath: {
          type: "string",
          description: "Dashboard url_path (omit for default Overview dashboard).",
        },
        config: {
          type: "object",
          additionalProperties: true,
          description: "Complete Lovelace dashboard config object (must contain views array).",
        },
      },
    },
    run: async (args, client, signal) => {
      const urlPath = typeof args.urlPath === "string" && args.urlPath.trim() ? args.urlPath.trim() : null;
      if (!args.config || typeof args.config !== "object" || Array.isArray(args.config)) {
        throw new HaError("VALIDATION_ERROR", 'Field "config" must be a Lovelace configuration object.');
      }

      if (urlPath) {
        try {
          const dashboards = await client.wsCall<Array<Record<string, unknown>>>(
            { type: "lovelace/dashboards/list" },
            signal
          );
          const match = (Array.isArray(dashboards) ? dashboards : []).find(
            (d) => String(d.url_path ?? "") === urlPath
          );
          if (match && String(match.mode ?? "").toLowerCase() === "yaml") {
            throw new HaError(
              "UNSUPPORTED",
              `Dashboard "${urlPath}" is configured in YAML mode and cannot be modified via the Storage API.`
            );
          }
        } catch (err) {
          if (err instanceof HaError && err.code === "UNSUPPORTED") throw err;
        }
      }

      const previousConfig = await client.getDashboardSnapshot(urlPath, signal);
      const payload: Record<string, unknown> = {
        type: "lovelace/config/save",
        config: args.config,
      };
      if (urlPath) payload.url_path = urlPath;

      await client.wsCall<unknown>(payload, signal);
      return {
        urlPath,
        saved: true,
        previousConfig,
      };
    },
  };

  return [
    haListAutomationsScriptsScenes,
    haGetConfigItem,
    haSaveAutomation,
    haSaveScript,
    haSaveScene,
    haManageHelper,
    haManageOrganization,
    haGetDashboard,
    haSaveDashboard,
  ];
}
