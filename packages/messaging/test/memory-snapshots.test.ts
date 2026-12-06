import { expect, test } from "bun:test";
import { defaultAddReason, defaultReplaceReason, memorySnapshotSource, normalizeMemoryReason, summarizeMemoryChanges } from "../src/memory-snapshots";

test("memory change sources and summary counts distinguish all operations", () => {
  expect((["tool", "extract", "curation", "owner", "template", "restore", "baseline"] as const).map(memorySnapshotSource))
    .toEqual(["bot", "extract", "curation", "owner", "template", "restore", "baseline"]);
  expect(summarizeMemoryChanges([
    { op: "add", logicalId: "first", tier: "log", fact: "First" },
    { op: "retire", logicalId: "first", tier: "log", fact: "First", reason: "Obsolete" },
    { op: "forget", logicalId: "first" },
  ])).toEqual({ add: 1, replace: 0, retire: 1, forget: 1 });
  expect(normalizeMemoryReason("  Merged   duplicates  ")).toBe("Merged duplicates");
  expect(normalizeMemoryReason("   ")).toBeUndefined();
  expect(normalizeMemoryReason("a".repeat(250))?.length).toBe(200);
  expect(defaultAddReason("curation")).toBe("Merged duplicate facts during curation");
  expect(defaultAddReason("owner")).toBe("Added by owner");
  expect(defaultReplaceReason("bot")).toBe("Corrected during conversation");
});
