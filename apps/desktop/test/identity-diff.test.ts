import { expect, test } from "bun:test";
import { diffIdentity, identityDraftConflict } from "../src/renderer/lib/identity-diff";

test("identity comparison retains unchanged lines and marks additions and deletions", () => {
  expect(diffIdentity("First\nOld\nLast", "First\nNew\nLast")).toEqual([
    { kind: "unchanged", text: "First" }, { kind: "removed", text: "Old" },
    { kind: "added", text: "New" }, { kind: "unchanged", text: "Last" },
  ]);
  expect(diffIdentity("", "New")).toEqual([{ kind: "added", text: "New" }]);
  expect(diffIdentity("Old", "")).toEqual([{ kind: "removed", text: "Old" }]);
});

test("a dirty identity draft conflicts only if its base is no longer current", () => {
  expect(identityDraftConflict(null, "old", "new")).toBe(false);
  expect(identityDraftConflict("draft", "old", "old")).toBe(false);
  expect(identityDraftConflict("draft", "old", "new")).toBe(true);
  expect(identityDraftConflict("new", "old", "new")).toBe(false);
});
