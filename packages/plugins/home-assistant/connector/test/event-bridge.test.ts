import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HaClient } from "../client";
import { loadHaConfig } from "../config";
import { HaEventBridge } from "../event-bridge";

function createTestClient(envOverrides: Record<string, string | undefined> = {}) {
  const config = loadHaConfig({
    HA_BASE_URL: "http://127.0.0.1:8123",
    HA_ACCESS_TOKEN: "test-token-12345678",
    ...envOverrides,
  });
  return new HaClient(config, {
    wsConnectionFactory: async () => ({
      connected: true,
      sendMessagePromise: async () => ({} as never),
      subscribeEvents: async () => () => {},
      close: () => {},
    }),
  });
}

describe("HaEventBridge", () => {
  test("establishes baseline cursor on cold boot and ignores attribute-only updates", async () => {
    const client = createTestClient({
      HA_WATCH_RULES: "binary_sensor.door_*=on",
    });
    const bridge = new HaEventBridge(client, { bootId: "boot1" });

    // Pre-existing event before first poll should not be replayed on baseline establishment.
    bridge.handleStateChanged({
      entity_id: "binary_sensor.door_front",
      old_state: { entity_id: "binary_sensor.door_front", state: "off", attributes: {} },
      new_state: { entity_id: "binary_sensor.door_front", state: "on", attributes: { friendly_name: "Front Door" } },
    });

    const baseline = await bridge.poll({ cursor: null, waitSeconds: 0 });
    expect(baseline.events).toEqual([]);
    expect(baseline.cursor).toBe("boot1:1");

    // Attribute-only update (state remains "on") must be ignored.
    bridge.handleStateChanged({
      entity_id: "binary_sensor.door_front",
      old_state: { entity_id: "binary_sensor.door_front", state: "on", attributes: { battery: 90 } },
      new_state: { entity_id: "binary_sensor.door_front", state: "on", attributes: { battery: 89 } },
    });

    const empty = await bridge.poll({ cursor: baseline.cursor, waitSeconds: 0 });
    expect(empty.events).toEqual([]);
    expect(empty.cursor).toBe("boot1:1");

    // Non-matching target state ("off") must be ignored.
    bridge.handleStateChanged({
      entity_id: "binary_sensor.door_front",
      old_state: { entity_id: "binary_sensor.door_front", state: "on", attributes: {} },
      new_state: { entity_id: "binary_sensor.door_front", state: "off", attributes: {} },
    });
    expect((await bridge.poll({ cursor: baseline.cursor, waitSeconds: 0 })).events).toEqual([]);

    // Matching transition after cooldown produces well-formed OutcomeGoPluginEvent.
    bridge.handleStateChanged(
      {
        entity_id: "binary_sensor.door_front",
        old_state: { entity_id: "binary_sensor.door_front", state: "off", attributes: {} },
        new_state: {
          entity_id: "binary_sensor.door_front",
          state: "on",
          attributes: { friendly_name: "Front Door" },
          last_changed: "2026-12-09T10:00:00Z",
        },
      },
      Date.now() + 10_000
    );

    const next = await bridge.poll({ cursor: baseline.cursor, waitSeconds: 0 });
    expect(next.events).toHaveLength(1);
    expect(next.events[0]!.kind).toBe("ha.state_changed");
    expect(next.events[0]!.resourceId).toBe("binary_sensor.door_front");
    expect(next.events[0]!.id.length).toBeLessThanOrEqual(150);
    expect(next.events[0]!.text).toContain("Front Door (binary_sensor.door_front) changed: off -> on");
    expect(next.cursor).toBe("boot1:2");

    bridge.dispose();
  });

  test("applies per-rule cooldown and supports long-poll immediate wake-up", async () => {
    const client = createTestClient();
    const bridge = new HaEventBridge(client, { bootId: "boot2" });
    bridge.addRuntimeRule({
      id: "motion",
      entityIds: ["binary_sensor.hall_motion"],
      toStates: ["on"],
      cooldownSeconds: 30,
      label: "Hallway Motion",
    });

    const baseline = await bridge.poll({ cursor: null });
    const t0 = Date.now();

    // Start long-poll waiting up to 5 seconds, then fire an event after 30ms.
    const pollPromise = bridge.poll({ cursor: baseline.cursor, waitSeconds: 5 });
    setTimeout(() => {
      bridge.handleStateChanged(
        {
          entity_id: "binary_sensor.hall_motion",
          old_state: { entity_id: "binary_sensor.hall_motion", state: "off", attributes: {} },
          new_state: { entity_id: "binary_sensor.hall_motion", state: "on", attributes: {} },
        },
        t0 + 100
      );
      // Immediate second event within 30s cooldown must be debounced.
      bridge.handleStateChanged(
        {
          entity_id: "binary_sensor.hall_motion",
          old_state: { entity_id: "binary_sensor.hall_motion", state: "off", attributes: {} },
          new_state: { entity_id: "binary_sensor.hall_motion", state: "on", attributes: {} },
        },
        t0 + 5_000
      );
    }, 30);

    const started = Date.now();
    const result = await pollPromise;
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(1500);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.text).toContain("[Hallway Motion]");
    expect(result.cursor).toBe("boot2:1");

    // Mismatched bootId cursor resets cleanly.
    const reset = await bridge.poll({ cursor: "oldboot:99" });
    expect(reset.events).toEqual([]);
    expect(reset.cursor).toBe("boot2:1");

    bridge.dispose();
  });

  test("persists runtime rules to stateFilePath and protects static config rules", () => {
    const dir = mkdtempSync(join(tmpdir(), "ha-plugin-test-"));
    try {
      const client1 = createTestClient({
        HA_WATCH_RULES: "binary_sensor.static_door=on",
        OUTCOMEGO_PLUGIN_STATE_DIR: dir,
      });
      const bridge1 = new HaEventBridge(client1, { bootId: "b1" });
      bridge1.addRuntimeRule({
        id: "runtime-auto",
        eventType: "automation_triggered",
        entityIds: ["automation.night_mode"],
      });
      expect(bridge1.listRules()).toHaveLength(2);
      expect(() => bridge1.removeRuntimeRule("config-1")).toThrow(/cannot be removed at runtime/);
      bridge1.dispose();

      // Reload from disk in a fresh bridge instance.
      const client2 = createTestClient({
        HA_WATCH_RULES: "binary_sensor.static_door=on",
        OUTCOMEGO_PLUGIN_STATE_DIR: dir,
      });
      const bridge2 = new HaEventBridge(client2, { bootId: "b2" });
      expect(bridge2.listRules().map((r) => `${r.source}:${r.rule.id}`)).toEqual([
        "config:config-1",
        "runtime:runtime-auto",
      ]);

      bridge2.handleAutomationTriggered({
        entity_id: "automation.night_mode",
        name: "Night Mode",
        source: "time pattern",
      });
      expect(bridge2.removeRuntimeRule("runtime-auto")).toBe(true);
      expect(bridge2.listRules()).toHaveLength(1);
      bridge2.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
