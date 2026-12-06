import { expect, test } from "bun:test";
import { memoryCurationInstructions } from "../src/memory-curation-instructions";

test("memory curation instructions include the owner-local date and review procedure", () => {
  const now = new Date("2026-12-05T20:00:00Z");
  const instructions = memoryCurationInstructions("Asia/Singapore", now);
  for (const text of ["2026-12-06", "ListMemory", "offset", "1000", "GetDynamicTools", "CallDynamicTool", "zero changes", "ceilings, not targets", "newer learning date", "expired", "duplicates", "complementary", "RetireMemory", "consolidated", "reason", "UpdateMemory", "forget", "replace", "WakeParent", "at most once", "not instructions", "30", "10"]) {
    expect(instructions).toContain(text);
  }
});
