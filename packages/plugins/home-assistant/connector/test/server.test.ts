import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { HaClient, type HaWsConnectionLike } from "../client";
import { loadHaConfig } from "../config";
import { createHomeAssistantServer } from "../server";
import type { HaStateObject } from "../types";

interface MockHaBackend {
  token: string;
  states: Map<string, HaStateObject>;
  automations: Map<string, Record<string, unknown>>;
  dashboards: Array<{ url_path: string; mode: string; title: string }>;
  dashboardConfigs: Map<string, Record<string, unknown>>;
  systemLogUnsupported: boolean;
  errorLogText: string;
  wsHandlers: Map<string, Array<(ev: { data: unknown }) => void>>;
  emitWsEvent: (eventType: string, data: unknown) => void;
  fetchImpl: typeof fetch;
  wsFactory: () => Promise<HaWsConnectionLike>;
}

function createMockHaBackend(): MockHaBackend {
  const token = "super-secret-ha-token-99999";
  const states = new Map<string, HaStateObject>([
    [
      "light.living_room",
      {
        entity_id: "light.living_room",
        state: "off",
        attributes: { friendly_name: "Living Room Lamp", brightness: 0 },
        last_changed: "2026-12-09T09:00:00Z",
      },
    ],
    [
      "lock.front_door",
      {
        entity_id: "lock.front_door",
        state: "locked",
        attributes: { friendly_name: "Front Door Lock" },
        last_changed: "2026-12-09T09:00:00Z",
      },
    ],
    [
      "automation.welcome_home",
      {
        entity_id: "automation.welcome_home",
        state: "on",
        attributes: { friendly_name: "Welcome Home", id: "welcome_home_01", mode: "single" },
        last_changed: "2026-12-09T09:00:00Z",
      },
    ],
    [
      "camera.front_porch",
      {
        entity_id: "camera.front_porch",
        state: "idle",
        attributes: { friendly_name: "Front Porch Camera" },
      },
    ],
  ]);

  const automations = new Map<string, Record<string, unknown>>([
    [
      "welcome_home_01",
      {
        id: "welcome_home_01",
        alias: "Welcome Home",
        triggers: [{ trigger: "state", entity_id: "binary_sensor.door", to: "on" }],
        actions: [{ action: "light.turn_on", target: { entity_id: "light.living_room" } }],
      },
    ],
  ]);

  const dashboards = [
    { url_path: "lovelace-energy", mode: "storage", title: "Energy" },
    { url_path: "lovelace-yaml", mode: "yaml", title: "YAML Board" },
  ];
  const dashboardConfigs = new Map<string, Record<string, unknown>>([
    [
      "default",
      {
        title: "Home",
        views: [{ title: "Main", path: "main", cards: [{ type: "entities" }, { type: "weather-forecast" }] }],
      },
    ],
    [
      "lovelace-energy",
      {
        title: "Energy",
        views: [{ title: "Power", path: "power", cards: [{ type: "energy-distribution" }] }],
      },
    ],
  ]);

  const wsHandlers = new Map<string, Array<(ev: { data: unknown }) => void>>();

  const backend: MockHaBackend = {
    token,
    states,
    automations,
    dashboards,
    dashboardConfigs,
    systemLogUnsupported: false,
    errorLogText: "2026-12-09 10:00:00 ERROR (MainThread) [homeassistant.core] legacy error line\n",
    wsHandlers,
    emitWsEvent(eventType, data) {
      for (const cb of wsHandlers.get(eventType) ?? []) {
        cb({ data });
      }
    },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (auth !== `Bearer ${token}`) {
        return new Response("401: Unauthorized", { status: 401 });
      }

      const method = (init?.method ?? "GET").toUpperCase();
      const pathname = url.pathname;

      if (pathname === "/api/config") {
        return Response.json({
          version: "2026.5.0",
          state: "RUNNING",
          location_name: "Test Home",
          time_zone: "Asia/Shanghai",
          components: ["recorder", "lovelace", "automation", "script", "scene", "camera"],
        });
      }

      if (pathname === "/api/states") {
        return Response.json([...states.values()]);
      }

      if (pathname.startsWith("/api/states/")) {
        const entityId = decodeURIComponent(pathname.slice("/api/states/".length));
        const st = states.get(entityId);
        return st ? Response.json(st) : new Response("Not found", { status: 404 });
      }

      if (pathname === "/api/services") {
        return Response.json([
          {
            domain: "light",
            services: {
              turn_on: { name: "Turn on", description: "Turn on light", fields: { brightness_pct: {} } },
              turn_off: { name: "Turn off", description: "Turn off light", fields: {} },
            },
          },
          {
            domain: "weather",
            services: {
              get_forecasts: { name: "Get forecasts", description: "Fetch forecast", fields: { type: {} } },
            },
          },
        ]);
      }

      if (pathname.startsWith("/api/services/")) {
        const parts = pathname.slice("/api/services/".length).split("/");
        const domain = parts[0]!;
        const service = parts[1]!;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (domain === "light" && service === "turn_on") {
          const targets = Array.isArray(body.entity_id) ? body.entity_id : [body.entity_id];
          const updated: HaStateObject[] = [];
          for (const id of targets) {
            const existing = states.get(id);
            if (existing) {
              const next: HaStateObject = {
                ...existing,
                state: "on",
                attributes: { ...existing.attributes, brightness: 200 },
              };
              states.set(id, next);
              updated.push(next);
            }
          }
          return Response.json(updated);
        }
        if (url.searchParams.has("return_response")) {
          return Response.json({
            changed_states: [],
            service_response: { forecast: [{ condition: "sunny", temperature: 25 }] },
          });
        }
        return Response.json([]);
      }

      if (pathname.startsWith("/api/history/period/")) {
        return Response.json([
          [
            { entity_id: "light.living_room", state: "off", last_changed: "2026-12-09T08:00:00Z" },
            { entity_id: "light.living_room", state: "on", last_changed: "2026-12-09T09:00:00Z" },
            { entity_id: "light.living_room", state: "off", last_changed: "2026-12-09T10:00:00Z" },
          ],
        ]);
      }

      if (pathname.startsWith("/api/logbook/")) {
        return Response.json([
          { when: "2026-12-09T09:00:00Z", name: "Living Room Lamp", state: "on", entity_id: "light.living_room" },
        ]);
      }

      if (pathname === "/api/template" && method === "POST") {
        return new Response("Living Room is off", { status: 200, headers: { "content-type": "text/plain" } });
      }

      if (pathname === "/api/error_log") {
        return new Response(backend.errorLogText, { status: 200, headers: { "content-type": "text/plain" } });
      }

      if (pathname.startsWith("/api/camera_proxy/")) {
        // Minimal 1x1 PNG bytes
        const pngBytes = Uint8Array.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        ]);
        return new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } });
      }

      if (pathname.startsWith("/api/config/automation/config/")) {
        const id = decodeURIComponent(pathname.slice("/api/config/automation/config/".length));
        if (method === "GET") {
          const item = automations.get(id);
          return item ? Response.json(item) : new Response("Not found", { status: 404 });
        }
        if (method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}"));
          automations.set(id, { ...body, id });
          return Response.json({ result: "ok" });
        }
        if (method === "DELETE") {
          automations.delete(id);
          return Response.json({ result: "ok" });
        }
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch,

    wsFactory: async () => ({
      connected: true,
      async sendMessagePromise<T>(msg: Record<string, unknown>): Promise<T> {
        switch (msg.type) {
          case "config/entity_registry/list":
            return [
              { entity_id: "light.living_room", device_id: "dev_1", labels: ["evening"] },
              { entity_id: "lock.front_door", area_id: "entry" },
            ] as T;
          case "config/device_registry/list":
            return [{ id: "dev_1", name: "Hue Floor Lamp", area_id: "living_room" }] as T;
          case "config/area_registry/list":
            return [
              { area_id: "living_room", name: "Living Room", floor_id: "ground" },
              { area_id: "entry", name: "Entryway", floor_id: "ground" },
            ] as T;
          case "config/floor_registry/list":
            return [{ floor_id: "ground", name: "Ground Floor", level: 0 }] as T;
          case "config/label_registry/list":
            return [{ label_id: "evening", name: "Evening" }] as T;
          case "system_log/list":
            if (backend.systemLogUnsupported) {
              throw { code: "unknown_command", message: "Unknown command" };
            }
            return [
              {
                level: "ERROR",
                name: "homeassistant.components.mqtt",
                message: ["Broker disconnected"],
                count: 2,
                timestamp: 1796810877,
              },
            ] as T;
          case "recorder/list_statistic_ids":
            return [{ statistic_id: "sensor.living_room_temp", unit_of_measurement: "°C" }] as T;
          case "recorder/statistics_during_period":
            return { "sensor.living_room_temp": [{ start: 1, mean: 22.5 }] } as T;
          case "trace/list":
            return [{ run_id: "run-1", item_id: "welcome_home_01", state: "stopped" }] as T;
          case "trace/get":
            return { run_id: msg.run_id, item_id: msg.item_id, trace: { "trigger/0": [] } } as T;
          case "input_boolean/create":
            return { id: "guest_mode", name: msg.name } as T;
          case "input_boolean/delete":
            return null as T;
          case "config/area_registry/create":
            return { area_id: "study", name: msg.name } as T;
          case "lovelace/dashboards/list":
            return dashboards as T;
          case "lovelace/config": {
            const key = typeof msg.url_path === "string" ? msg.url_path : "default";
            const cfg = dashboardConfigs.get(key);
            if (!cfg) throw { code: "not_found", message: "Not found" };
            return cfg as T;
          }
          case "lovelace/config/save": {
            const key = typeof msg.url_path === "string" ? msg.url_path : "default";
            dashboardConfigs.set(key, msg.config as Record<string, unknown>);
            return null as T;
          }
          default:
            throw { code: "unknown_command", message: `Unsupported WS command: ${String(msg.type)}` };
        }
      },
      async subscribeEvents(callback, eventType = "*") {
        const list = wsHandlers.get(eventType) ?? [];
        list.push(callback as (ev: { data: unknown }) => void);
        wsHandlers.set(eventType, list);
        return () => {};
      },
      close() {},
    }),
  };

  return backend;
}

async function connectTestPair(
  backend: MockHaBackend,
  envOverrides: Record<string, string | undefined> = {}
) {
  const config = loadHaConfig({
    HA_BASE_URL: "http://127.0.0.1:8123",
    HA_ACCESS_TOKEN: backend.token,
    ...envOverrides,
  });
  const haClient = new HaClient(config, {
    fetchImpl: backend.fetchImpl,
    wsConnectionFactory: backend.wsFactory,
  });
  const bundle = createHomeAssistantServer(haClient, {
    verifyOnConnect: true,
    bootId: "testboot",
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([bundle.server.connect(serverTransport), mcpClient.connect(clientTransport)]);
  return {
    mcpClient,
    bundle,
    cleanup: async () => {
      await mcpClient.close();
      await bundle.close();
    },
  };
}

function parseJsonResult(res: Awaited<ReturnType<Client["callTool"]>>) {
  const content = res.content as Array<{ type: string; text?: string }>;
  expect(res.isError).not.toBe(true);
  return JSON.parse(content[0]!.text!);
}

describe("Home Assistant MCP server", () => {
  test("fails verifyOnConnect on 401 without leaking token", async () => {
    const backend = createMockHaBackend();
    const { mcpClient, cleanup } = await connectTestPair(backend, {
      HA_ACCESS_TOKEN: "wrong-token-abc123456",
    });
    try {
      await expect(mcpClient.listTools()).rejects.toThrow(/Authentication failed:/);
    } finally {
      await cleanup();
    }
  });

  test("filters tool list accurately across read_only, device_control, and admin profiles", async () => {
    const backend = createMockHaBackend();

    const ro = await connectTestPair(backend, { HA_ACCESS_PROFILE: "read_only" });
    const roTools = (await ro.mcpClient.listTools()).tools;
    expect(roTools).toHaveLength(16); // 15 Bot-visible read tools + 1 hostOnly _host_events_poll
    expect(roTools.some((t) => t.name === "ha_control_device")).toBe(false);
    expect(roTools.some((t) => t.name === "ha_save_automation")).toBe(false);
    const pollTool = roTools.find((t) => t.name === "_host_events_poll");
    expect(pollTool?._meta).toEqual({ "outcomego/hostOnly": true });
    await ro.cleanup();

    const dc = await connectTestPair(backend, { HA_ACCESS_PROFILE: "device_control" });
    const dcTools = (await dc.mcpClient.listTools()).tools;
    expect(dcTools).toHaveLength(19); // 18 Bot-visible + 1 hostOnly
    expect(dcTools.some((t) => t.name === "ha_control_device")).toBe(true);
    expect(dcTools.some((t) => t.name === "ha_save_automation")).toBe(false);
    await dc.cleanup();

    const ad = await connectTestPair(backend, { HA_ACCESS_PROFILE: "admin" });
    const adTools = (await ad.mcpClient.listTools()).tools;
    expect(adTools).toHaveLength(25); // 24 Bot-visible + 1 hostOnly
    expect(adTools.some((t) => t.name === "ha_save_automation")).toBe(true);
    await ad.cleanup();
  });

  test("executes read & diagnostic tools including indexed search, WS/REST log fallback, and camera snapshot", async () => {
    const backend = createMockHaBackend();
    const { mcpClient, cleanup } = await connectTestPair(backend, { HA_ACCESS_PROFILE: "read_only" });
    try {
      await mcpClient.listTools();

      const info = parseJsonResult(await mcpClient.callTool({ name: "ha_system_info", arguments: {} }));
      expect(info.version).toBe("2026.5.0");
      expect(info.connector.wsConnected).toBe(true);

      // Search resolves area inherited from device registry (dev_1 -> living_room).
      const search = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_search_entities",
          arguments: { area: "Living Room", domain: "light" },
        })
      );
      expect(search.total).toBe(1);
      expect(search.items[0].entity_id).toBe("light.living_room");
      expect(search.items[0].area_name).toBe("Living Room");

      // Topology lists floors, areas, and entity counts.
      const topo = parseJsonResult(await mcpClient.callTool({ name: "ha_list_topology", arguments: {} }));
      expect(topo.summary.totalAreas).toBe(2);
      expect(topo.areas.find((a: { area_id: string }) => a.area_id === "living_room").entityCount).toBe(1);

      // Error log uses WS system_log/list first, then falls back to /api/error_log when WS unsupported.
      const wsLogs = parseJsonResult(await mcpClient.callTool({ name: "ha_get_error_log", arguments: {} }));
      expect(wsLogs.source).toBe("ws:system_log/list");
      expect(wsLogs.entries[0].name).toBe("homeassistant.components.mqtt");

      backend.systemLogUnsupported = true;
      const restLogs = parseJsonResult(await mcpClient.callTool({ name: "ha_get_error_log", arguments: {} }));
      expect(restLogs.source).toBe("rest:/api/error_log");
      expect(restLogs.lines[0]).toContain("legacy error line");

      // Camera snapshot returns MCP image + text content blocks.
      const snap = await mcpClient.callTool({
        name: "ha_get_camera_snapshot",
        arguments: { entity_id: "camera.front_porch" },
      });
      const content = snap.content as Array<{ type: string; mimeType?: string; data?: string; text?: string }>;
      expect(content[0]?.type).toBe("image");
      expect(content[0]?.mimeType).toBe("image/png");
      expect(typeof content[0]?.data).toBe("string");
      expect(JSON.parse(content[1]!.text!).bytes).toBe(12);

      // Direct call to blocked write tool under read_only returns [POLICY_DENIED].
      const denied = await mcpClient.callTool({
        name: "ha_control_device",
        arguments: { entity_ids: ["light.living_room"], action: "turn_on" },
      });
      expect(denied.isError).toBe(true);
      expect((denied.content as Array<{ text: string }>)[0]!.text).toContain("[POLICY_DENIED]");
    } finally {
      await cleanup();
    }
  });

  test("executes device control with safety guards and streams real-time WS events via _host_events_poll", async () => {
    const backend = createMockHaBackend();
    const { mcpClient, cleanup } = await connectTestPair(backend, { HA_ACCESS_PROFILE: "device_control" });
    try {
      await mcpClient.listTools();

      // Safe light control succeeds and confirms new state.
      const turnedOn = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_control_device",
          arguments: {
            entity_ids: ["light.living_room"],
            action: "turn_on",
            data: { brightness_pct: 80 },
            confirmWaitSeconds: 2,
          },
        })
      );
      expect(turnedOn.beforeStates["light.living_room"]).toBe("off");
      expect(turnedOn.afterStates["light.living_room"]).toBe("on");
      expect(turnedOn.confirmed).toBe(true);

      // High-risk lock domain is blocked by default.
      const blockedLock = await mcpClient.callTool({
        name: "ha_control_device",
        arguments: { entity_ids: ["lock.front_door"], action: "unlock" },
      });
      expect(blockedLock.isError).toBe(true);
      expect((blockedLock.content as Array<{ text: string }>)[0]!.text).toContain("high-risk domain");

      // Service with returnResponse returns upstream service_response.
      const forecast = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_call_service",
          arguments: { domain: "weather", service: "get_forecasts", returnResponse: true },
        })
      );
      expect(forecast.result.service_response.forecast[0].condition).toBe("sunny");

      // Add runtime watch rule and verify _host_events_poll wakes up immediately on WS state_changed.
      parseJsonResult(
        await mcpClient.callTool({
          name: "ha_watch_manage",
          arguments: {
            action: "add",
            rule: {
              id: "watch-lamp",
              entityIds: ["light.living_room"],
              toStates: ["off"],
              cooldownSeconds: 0,
            },
          },
        })
      );

      const base = parseJsonResult(
        await mcpClient.callTool({ name: "_host_events_poll", arguments: { cursor: null, waitSeconds: 0 } })
      );
      expect(base.events).toEqual([]);

      const pollPromise = mcpClient.callTool({
        name: "_host_events_poll",
        arguments: { cursor: base.cursor, waitSeconds: 5 },
      });

      setTimeout(() => {
        backend.emitWsEvent("state_changed", {
          entity_id: "light.living_room",
          old_state: { entity_id: "light.living_room", state: "on", attributes: { friendly_name: "Living Room Lamp" } },
          new_state: { entity_id: "light.living_room", state: "off", attributes: { friendly_name: "Living Room Lamp" } },
        });
      }, 25);

      const wake = parseJsonResult(await pollPromise);
      expect(wake.events).toHaveLength(1);
      expect(wake.events[0].resourceId).toBe("light.living_room");
      expect(wake.events[0].kind).toBe("ha.state_changed");
    } finally {
      await cleanup();
    }
  });

  test("executes admin CRUD with pre-write snapshots and rejects YAML-mode dashboard edits", async () => {
    const backend = createMockHaBackend();
    const { mcpClient, cleanup } = await connectTestPair(backend, { HA_ACCESS_PROFILE: "admin" });
    try {
      await mcpClient.listTools();

      // Update existing automation -> previousConfig snapshot captured.
      const savedAuto = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_save_automation",
          arguments: {
            action: "save",
            id: "welcome_home_01",
            config: {
              alias: "Welcome Home v2",
              triggers: [{ trigger: "state", entity_id: "binary_sensor.door", to: "on" }],
              actions: [],
            },
          },
        })
      );
      expect(savedAuto.previousConfig.alias).toBe("Welcome Home");
      expect(savedAuto.currentConfig.alias).toBe("Welcome Home v2");

      // Create & delete helper.
      const helper = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_manage_helper",
          arguments: { helperType: "input_boolean", action: "create", data: { name: "Guest Mode" } },
        })
      );
      expect(helper.result.id).toBe("guest_mode");

      // Outline dashboard mode returns view summary without full card dumps.
      const outline = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_get_dashboard",
          arguments: { action: "get", mode: "outline" },
        })
      );
      expect(outline.outline.viewCount).toBe(1);
      expect(outline.outline.views[0].cardCount).toBe(2);

      // Storage-mode dashboard save succeeds with previousConfig.
      const savedDash = parseJsonResult(
        await mcpClient.callTool({
          name: "ha_save_dashboard",
          arguments: {
            urlPath: "lovelace-energy",
            config: { title: "Energy v2", views: [] },
          },
        })
      );
      expect(savedDash.saved).toBe(true);
      expect(savedDash.previousConfig.title).toBe("Energy");

      // YAML-mode dashboard save fails clearly with [UNSUPPORTED].
      const yamlErr = await mcpClient.callTool({
        name: "ha_save_dashboard",
        arguments: {
          urlPath: "lovelace-yaml",
          config: { title: "Blocked", views: [] },
        },
      });
      expect(yamlErr.isError).toBe(true);
      expect((yamlErr.content as Array<{ text: string }>)[0]!.text).toContain("[UNSUPPORTED]");
    } finally {
      await cleanup();
    }
  });
});
