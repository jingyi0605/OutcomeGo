import type { HaEventBridge } from "./event-bridge";
import { assertServiceCallAllowed } from "./policy";
import { HaError, type HaToolDefinition } from "./types";

const CONTROL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const GENERIC_HA_ACTIONS = new Set(["turn_on", "turn_off", "toggle", "update_entity"]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createControlTools(bridge: HaEventBridge): HaToolDefinition[] {
  const haControlDevice: HaToolDefinition = {
    name: "ha_control_device",
    description:
      "Control one or more Home Assistant devices/entities (e.g. turn_on, turn_off, set_temperature, open_cover) with built-in high-risk domain safety guards and optional async state confirmation.",
    minProfile: "device_control",
    annotations: CONTROL_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["entity_ids", "action"],
      properties: {
        entity_ids: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: { type: "string", minLength: 3 },
          description: "Target entity IDs (1-30).",
        },
        action: {
          type: "string",
          minLength: 1,
          description: "Service action name (e.g. turn_on, turn_off, toggle, set_temperature, set_cover_position).",
        },
        domain: {
          type: "string",
          description: "Optional service domain; automatically inferred from entity_ids when omitted.",
        },
        data: {
          type: "object",
          additionalProperties: true,
          description: "Optional service parameters (e.g. { brightness_pct: 60, temperature: 24 }).",
        },
        confirmWaitSeconds: {
          type: "number",
          minimum: 0,
          maximum: 15,
          description: "Optional seconds (0-15) to wait and confirm entity state updates after the call.",
        },
      },
    },
    run: async (args, client, signal) => {
      const entityIds = (args.entity_ids as string[]).map((e) => e.trim().toLowerCase()).filter(Boolean);
      const action = String(args.action).trim().toLowerCase();
      let domain = typeof args.domain === "string" && args.domain.trim() ? args.domain.trim().toLowerCase() : "";

      if (!domain) {
        const domains = new Set(entityIds.map((e) => e.split(".")[0]).filter(Boolean));
        if (domains.size === 1) {
          domain = [...domains][0]!;
        } else if (GENERIC_HA_ACTIONS.has(action)) {
          domain = "homeassistant";
        } else {
          throw new HaError(
            "VALIDATION_ERROR",
            `Cannot infer a single domain for mixed entity_ids (${[...domains].join(", ")}) with action "${action}". Specify "domain" explicitly or call per domain.`
          );
        }
      }

      assertServiceCallAllowed(domain, action, entityIds, client.config);

      const beforeEntries = await Promise.all(
        entityIds.map(async (id) => [id, (await client.getState(id, { signal }))?.state ?? null] as const)
      );
      const beforeStates = Object.fromEntries(beforeEntries);

      const payload: Record<string, unknown> = {
        ...(args.data && typeof args.data === "object" ? (args.data as Record<string, unknown>) : {}),
        entity_id: entityIds.length === 1 ? entityIds[0] : entityIds,
      };

      const changed = await client.restJson<Array<Record<string, unknown>>>(
        `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(action)}`,
        { method: "POST", body: payload, signal }
      );

      const confirmWaitSeconds = Math.max(0, Math.min(15, Number(args.confirmWaitSeconds ?? 0) || 0));
      let afterStates: Record<string, string | null> = {};
      let confirmed = false;

      if (confirmWaitSeconds > 0) {
        const deadline = Date.now() + confirmWaitSeconds * 1000;
        while (true) {
          const current = await Promise.all(
            entityIds.map(async (id) => [id, (await client.getState(id, { fresh: true, signal }))?.state ?? null] as const)
          );
          afterStates = Object.fromEntries(current);
          const allChanged = entityIds.every((id) => afterStates[id] !== beforeStates[id]);
          if (allChanged) {
            confirmed = true;
            break;
          }
          if (Date.now() >= deadline || signal?.aborted) {
            break;
          }
          await sleep(500, signal);
        }
      } else {
        const immediate = await Promise.all(
          entityIds.map(async (id) => [id, (await client.getState(id, { signal }))?.state ?? null] as const)
        );
        afterStates = Object.fromEntries(immediate);
        confirmed = Array.isArray(changed) && changed.length > 0;
      }

      return {
        domain,
        service: action,
        entity_ids: entityIds,
        beforeStates,
        afterStates,
        confirmed,
      };
    },
  };

  const haCallService: HaToolDefinition = {
    name: "ha_call_service",
    description:
      "Call any allowed Home Assistant service (domain.service) targeting entities, areas, or devices, with optional returnResponse support.",
    minProfile: "device_control",
    annotations: CONTROL_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["domain", "service"],
      properties: {
        domain: {
          type: "string",
          pattern: "^[a-z0-9_]+$",
          description: "Service domain (e.g. notify, climate, light, script).",
        },
        service: {
          type: "string",
          pattern: "^[a-z0-9_]+$",
          description: "Service name (e.g. mobile_app_phone, set_preset_mode).",
        },
        entity_ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional target entity_ids.",
        },
        area_ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional target area_ids.",
        },
        device_ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional target device_ids.",
        },
        data: {
          type: "object",
          additionalProperties: true,
          description: "Optional additional service data payload.",
        },
        returnResponse: {
          type: "boolean",
          description: "Request service response data (?return_response) for services that return payloads (e.g. weather.get_forecasts).",
        },
      },
    },
    run: async (args, client, signal) => {
      const domain = String(args.domain).trim().toLowerCase();
      const service = String(args.service).trim().toLowerCase();
      const entityIds = Array.isArray(args.entity_ids)
        ? (args.entity_ids as string[]).map((e) => e.trim().toLowerCase()).filter(Boolean)
        : [];
      const areaIds = Array.isArray(args.area_ids)
        ? (args.area_ids as string[]).map((a) => a.trim()).filter(Boolean)
        : [];
      const deviceIds = Array.isArray(args.device_ids)
        ? (args.device_ids as string[]).map((d) => d.trim()).filter(Boolean)
        : [];

      assertServiceCallAllowed(domain, service, entityIds, client.config);

      const body: Record<string, unknown> = {
        ...(args.data && typeof args.data === "object" ? (args.data as Record<string, unknown>) : {}),
      };
      if (entityIds.length > 0) body.entity_id = entityIds.length === 1 ? entityIds[0] : entityIds;
      if (areaIds.length > 0) body.area_id = areaIds.length === 1 ? areaIds[0] : areaIds;
      if (deviceIds.length > 0) body.device_id = deviceIds.length === 1 ? deviceIds[0] : deviceIds;

      const returnResponse = args.returnResponse === true;
      const result = await client.restJson<unknown>(
        `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}${returnResponse ? "?return_response" : ""}`,
        { method: "POST", body, signal }
      );

      return {
        domain,
        service,
        returnResponse,
        result,
      };
    },
  };

  const haWatchManage: HaToolDefinition = {
    name: "ha_watch_manage",
    description:
      "Manage Home Assistant real-time event watch rules that wake up OutcomeGo Routines when watched entities change state or automations trigger.",
    minProfile: "device_control",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "remove"],
          description: "Watch rule operation: list, add, or remove.",
        },
        ruleId: {
          type: "string",
          description: "Rule ID to remove when action='remove'.",
        },
        rule: {
          type: "object",
          additionalProperties: false,
          description: "Rule definition when action='add'.",
          properties: {
            id: { type: "string", description: "Optional stable rule identifier." },
            entityIds: {
              type: "array",
              items: { type: "string" },
              description: "Exact entity IDs or wildcard patterns like 'binary_sensor.door_*'.",
            },
            domains: {
              type: "array",
              items: { type: "string" },
              description: "Home Assistant domains to watch (e.g. lock, binary_sensor).",
            },
            toStates: {
              type: "array",
              items: { type: "string" },
              description: "Only fire when new state matches one of these values (e.g. ['on', 'unlocked']).",
            },
            fromStates: {
              type: "array",
              items: { type: "string" },
              description: "Only fire when previous state matches one of these values.",
            },
            eventType: {
              type: "string",
              enum: ["state_changed", "automation_triggered"],
              description: "Event type to monitor (default 'state_changed').",
            },
            cooldownSeconds: {
              type: "integer",
              minimum: 0,
              maximum: 3600,
              description: "Minimum seconds between repeated notifications per entity (default 5).",
            },
            label: {
              type: "string",
              description: "Optional human-readable label included in wake-up event text.",
            },
          },
        },
      },
    },
    run: async (args, client) => {
      const action = String(args.action);
      if (action === "list") {
        return {
          wsConnected: client.isWsConnected(),
          rules: bridge.listRules(),
        };
      }
      if (action === "add") {
        if (!args.rule || typeof args.rule !== "object") {
          throw new HaError("VALIDATION_ERROR", 'Field "rule" is required when action="add".');
        }
        const added = bridge.addRuntimeRule(args.rule);
        void client.ensureWsConnected().catch(() => {});
        return {
          added,
          totalRules: bridge.listRules().length,
        };
      }
      if (action === "remove") {
        const ruleId = typeof args.ruleId === "string" ? args.ruleId.trim() : "";
        if (!ruleId) {
          throw new HaError("VALIDATION_ERROR", 'Field "ruleId" is required when action="remove".');
        }
        const removed = bridge.removeRuntimeRule(ruleId);
        return {
          ruleId,
          removed,
          totalRules: bridge.listRules().length,
        };
      }
      throw new HaError("VALIDATION_ERROR", `Unknown action "${action}".`);
    },
  };

  return [haControlDevice, haCallService, haWatchManage];
}
