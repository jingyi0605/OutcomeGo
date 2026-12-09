import { describe, expect, test } from "bun:test";
import {
  formatToolError,
  loadHaConfig,
  normalizeHaBaseUrl,
  parseAccessProfile,
  parseWatchRules,
  sanitizeSecrets,
} from "../config";
import { assertServiceCallAllowed, assertToolAllowed, isToolAllowedForProfile } from "../policy";
import { HaError } from "../types";

describe("Home Assistant config", () => {
  test("normalizes HTTP LAN, Tailscale, and HTTPS URLs and derives wsUrl", () => {
    expect(normalizeHaBaseUrl("http://10.255.0.3:8123/")).toEqual({
      baseUrl: "http://10.255.0.3:8123",
      wsUrl: "ws://10.255.0.3:8123/api/websocket",
    });
    expect(normalizeHaBaseUrl("https://home.example.com/ha/")).toEqual({
      baseUrl: "https://home.example.com/ha",
      wsUrl: "wss://home.example.com/ha/api/websocket",
    });
  });

  test("rejects invalid schemes, embedded credentials, queries, and fragments", () => {
    expect(() => normalizeHaBaseUrl("")).toThrow(HaError);
    expect(() => normalizeHaBaseUrl("ftp://192.168.1.2")).toThrow(HaError);
    expect(() => normalizeHaBaseUrl("http://user:pass@192.168.1.2:8123")).toThrow(HaError);
    expect(() => normalizeHaBaseUrl("http://192.168.1.2:8123?foo=bar")).toThrow(HaError);
    expect(() => normalizeHaBaseUrl("http://192.168.1.2:8123#section")).toThrow(HaError);
  });

  test("parses access profile with device_control default", () => {
    expect(parseAccessProfile(undefined)).toBe("device_control");
    expect(parseAccessProfile("")).toBe("device_control");
    expect(parseAccessProfile("read_only")).toBe("read_only");
    expect(parseAccessProfile("ADMIN")).toBe("admin");
    expect(() => parseAccessProfile("superuser")).toThrow(HaError);
  });

  test("parses shorthand and JSON HA_WATCH_RULES", () => {
    const shorthand = parseWatchRules(
      "binary_sensor.front_door=on, lock.*=unlocked|jammed, climate, automation_triggered"
    );
    expect(shorthand).toHaveLength(4);
    expect(shorthand[0]).toMatchObject({
      entityIds: ["binary_sensor.front_door"],
      toStates: ["on"],
      eventType: "state_changed",
    });
    expect(shorthand[1]).toMatchObject({
      domains: ["lock"],
      toStates: ["unlocked", "jammed"],
    });
    expect(shorthand[2]).toMatchObject({
      domains: ["climate"],
    });
    expect(shorthand[3]).toMatchObject({
      eventType: "automation_triggered",
    });

    const fromJson = parseWatchRules(
      JSON.stringify([
        {
          id: "door-open",
          entityIds: ["binary_sensor.door_*"],
          toStates: ["on"],
          cooldownSeconds: 30,
          label: "Door opened",
        },
      ])
    );
    expect(fromJson).toEqual([
      {
        id: "door-open",
        entityIds: ["binary_sensor.door_*"],
        domains: undefined,
        toStates: ["on"],
        fromStates: undefined,
        eventType: "state_changed",
        cooldownSeconds: 30,
        label: "Door opened",
      },
    ]);
  });

  test("redacts tokens and formats UNAUTHORIZED errors cleanly", () => {
    const token = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret-payload.sig";
    expect(sanitizeSecrets(`Failed with Bearer ${token} and raw ${token}`, token)).toBe(
      "Failed with Bearer [REDACTED] and raw [REDACTED]"
    );
    const formatted = formatToolError(
      new HaError("UNAUTHORIZED", `Invalid token ${token}`, 401),
      token
    );
    expect(formatted).toBe("Authentication failed: Invalid token [REDACTED]");
  });
});

describe("Home Assistant policy", () => {
  const makeConfig = (overrides: Record<string, string | undefined> = {}) =>
    loadHaConfig({
      HA_BASE_URL: "http://127.0.0.1:8123",
      HA_ACCESS_TOKEN: "test-token-12345678",
      ...overrides,
    });

  test("enforces 3-tier profile visibility while always exposing hostOnly tools", () => {
    const readTool = { name: "r", minProfile: "read_only" as const };
    const controlTool = { name: "c", minProfile: "device_control" as const };
    const adminTool = { name: "a", minProfile: "admin" as const };
    const hostTool = {
      name: "_host_events_poll",
      minProfile: "admin" as const,
      _meta: { "outcomego/hostOnly": true },
    };

    expect(isToolAllowedForProfile(readTool, "read_only")).toBe(true);
    expect(isToolAllowedForProfile(controlTool, "read_only")).toBe(false);
    expect(isToolAllowedForProfile(adminTool, "device_control")).toBe(false);
    expect(isToolAllowedForProfile(controlTool, "device_control")).toBe(true);
    expect(isToolAllowedForProfile(adminTool, "admin")).toBe(true);
    expect(isToolAllowedForProfile(hostTool, "read_only")).toBe(true);

    expect(() => assertToolAllowed(adminTool, makeConfig({ HA_ACCESS_PROFILE: "device_control" }))).toThrow(
      HaError
    );
  });

  test("blocks high-risk domains by default even in admin profile and even via homeassistant.turn_on", () => {
    const adminConfig = makeConfig({ HA_ACCESS_PROFILE: "admin" });
    expect(() => assertServiceCallAllowed("lock", "unlock", ["lock.front_door"], adminConfig)).toThrow(
      /high-risk domain "lock"/i
    );
    expect(() =>
      assertServiceCallAllowed("homeassistant", "turn_on", ["siren.hallway"], adminConfig)
    ).toThrow(/high-risk domain "siren"/i);
    expect(() =>
      assertServiceCallAllowed(
        "alarm_control_panel",
        "alarm_disarm",
        ["alarm_control_panel.home"],
        adminConfig
      )
    ).toThrow(/high-risk domain "alarm_control_panel"/i);

    const optedIn = makeConfig({
      HA_ACCESS_PROFILE: "device_control",
      HA_ALLOWED_HIGH_RISK_DOMAINS: "lock, siren",
    });
    expect(() => assertServiceCallAllowed("lock", "lock", ["lock.front_door"], optedIn)).not.toThrow();
    expect(() =>
      assertServiceCallAllowed("alarm_control_panel", "alarm_disarm", [], optedIn)
    ).toThrow(/high-risk domain "alarm_control_panel"/i);
  });

  test("blocks system/admin domains under device_control while allowing safe homeassistant actions", () => {
    const devCtrl = makeConfig({ HA_ACCESS_PROFILE: "device_control" });
    expect(() => assertServiceCallAllowed("homeassistant", "restart", [], devCtrl)).toThrow(
      /requires HA_ACCESS_PROFILE="admin"/
    );
    expect(() => assertServiceCallAllowed("shell_command", "run_backup", [], devCtrl)).toThrow(
      /requires HA_ACCESS_PROFILE="admin"/
    );
    expect(() =>
      assertServiceCallAllowed("homeassistant", "turn_off", ["light.kitchen"], devCtrl)
    ).not.toThrow();

    const admin = makeConfig({ HA_ACCESS_PROFILE: "admin" });
    expect(() => assertServiceCallAllowed("homeassistant", "restart", [], admin)).not.toThrow();
  });
});
