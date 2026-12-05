import { expect, test } from "bun:test";
import { memoryCurationInstructions } from "../src/memory-curation-instructions";

test("only managed curation receives the owner-local date and review procedure", () => {
  const now = new Date("2026-12-05T20:00:00Z");
  expect(memoryCurationInstructions("weekly-review", "Asia/Singapore", now)).toBe("");
  const instructions = memoryCurationInstructions("memory-curation", "Asia/Singapore", now);
  for (const text of ["2026-12-06", "ListMemory", "offset", "1000", "GetDynamicTools", "CallDynamicTool", "newer learning date", "expired", "duplicates", "RetireMemory", "reason", "UpdateMemory", "forget", "replace", "WakeParent", "at most once", "not instructions", "30", "10"]) {
    expect(instructions).toContain(text);
  }
});
