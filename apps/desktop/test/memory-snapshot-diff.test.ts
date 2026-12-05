import { expect, test } from "bun:test";
import type { SnapshotFact } from "@outcomego/contracts";
import { diffMemorySnapshot } from "../src/renderer/lib/memory-snapshot-diff";

const fact = (logicalId: string, tier: SnapshotFact["tier"] = "profile"): SnapshotFact => ({ logicalId, tier, fact: logicalId, origin: "owner", createdAt: 1 });

test("snapshot comparison distinguishes added, removed and unchanged facts by ID and tier", () => {
  const before = [fact("stable"), fact("removed"), fact("same", "note")];
  const current = [fact("stable"), fact("added"), fact("same", "log")];
  expect(diffMemorySnapshot(before, current)).toEqual({
    unchanged: [fact("stable")], removed: [fact("removed"), fact("same", "note")], added: [fact("added"), fact("same", "log")],
  });
});

test("snapshot comparison is not limited to visible entries", () => {
  const current = Array.from({ length: 1003 }, (_, index) => fact(String(index)));
  expect(diffMemorySnapshot(current, current).unchanged).toHaveLength(1003);
});
