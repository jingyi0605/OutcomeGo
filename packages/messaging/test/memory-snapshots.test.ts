import { expect, test } from "bun:test";
import { memorySnapshotSource, summarizeMemoryChanges } from "../src/memory-snapshots";

test("memory change sources and summary counts distinguish all operations", () => {
  expect((["tool", "extract", "curation", "owner", "template", "restore", "baseline"] as const).map(memorySnapshotSource))
    .toEqual(["bot", "extract", "curation", "owner", "template", "restore", "baseline"]);
  expect(summarizeMemoryChanges([
    { op: "add", logicalId: "first", tier: "log", fact: "First" },
    { op: "retire", logicalId: "first", tier: "log", fact: "First", reason: "Obsolete" },
    { op: "forget", logicalId: "first" },
  ])).toEqual({ add: 1, replace: 0, retire: 1, forget: 1 });
});
