import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pluginCatalog } from "../src";
import { pluginTranslations } from "../src/translations";

const ROOT = resolve(import.meta.dir, "..");
const HA_DIR = resolve(ROOT, "home-assistant");

describe("home-assistant packaged plugin", () => {
  test("is present in generated catalog with bundled connector, event poll config, and 3 skills", () => {
    const plugin = pluginCatalog.find((p) => p.key === "home-assistant");
    expect(plugin).toBeDefined();
    expect(plugin!.version).toBe("0.1.0");
    expect(plugin!.publisher).toBe("OutcomeGo");
    expect(plugin!.components).toEqual(["mcp", "skills"]);

    expect(plugin!.connections).toHaveLength(1);
    expect(plugin!.connections[0]!.transport).toBe("stdio");
    expect(plugin!.connections[0]!.events).toEqual({
      pollTool: "_host_events_poll",
      source: "plugin",
      longPoll: true,
    });

    expect(plugin!.skills.map((s) => s.name)).toEqual([
      "home-assistant-best-practices",
      "home-assistant-device-control",
      "home-assistant-events",
    ]);

    expect(plugin!.files?.["connector/server.mjs"]).toContain("outcomego-home-assistant");
    expect(plugin!.files?.["skills/home-assistant-best-practices/references/device-control.md"]).toBeTruthy();
    expect(plugin!.binaryFiles?.["assets/icon.png"]).toBeTruthy();
  });

  test("registers complete zh-CN translations for manifest strings", () => {
    const manifest = JSON.parse(readFileSync(resolve(HA_DIR, "plugin.json"), "utf8")) as {
      name: string;
      category: string;
      description: string;
      installationSteps: string[];
      usageTips: Array<{ title: string; prompt: string }>;
      setup: {
        title: string;
        description: string;
        steps: string[];
        fields: Array<{ label: string; helpText?: string }>;
      };
      skills: Array<{ description: string }>;
    };
    const zh = pluginTranslations["home-assistant"];
    expect(zh).toBeDefined();

    const expectedKeys = [
      manifest.name,
      manifest.category,
      manifest.description,
      ...manifest.installationSteps,
      ...manifest.usageTips.flatMap((t) => [t.title, t.prompt]),
      manifest.setup.title,
      manifest.setup.description,
      ...manifest.setup.steps,
      ...manifest.setup.fields.flatMap((f) => [f.label, ...(f.helpText ? [f.helpText] : [])]),
      ...manifest.skills.map((s) => s.description),
    ];

    for (const key of expectedKeys) {
      expect(typeof zh![key]).toBe("string");
      expect(zh![key]!.trim().length).toBeGreaterThan(0);
    }
  });
});
