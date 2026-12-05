import { expect, test } from "bun:test";
import { Schema } from "effect";
import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import { LIST_MEMORY_TOOL, ListMemoryToolInput, RETIRE_MEMORY_TOOL, RetireMemoryToolInput } from "../src/memory-curation";
import { BotMemoryCreateInput, BotMemoryList, BotMemorySnapshotDetail, BotMemorySnapshotSummary, BotMemoryUpdateInput } from "../src/memory-management";
import { parentOnlyToolsFor } from "../src/subagent-dispatch";
import reference from "../src/tool-reference.json";

const id = "29fbea59-1255-455a-8897-9831332ddc5d";

test("memory tool descriptions distinguish paging, search and permanent removal", () => {
  for (const text of ["reason", "owner can restore", "permanently", "forget"])
    expect(RETIRE_MEMORY_TOOL.description).toContain(text);
  for (const text of ["offset", "limit", "next page", "keyword search", "RecallMemory"])
    expect(LIST_MEMORY_TOOL.description).toContain(text);
});

test("first-party dynamic memory tools match their model schemas at input boundaries", () => {
  const retire = createToolValidator(RETIRE_MEMORY_TOOL.inputSchema);
  const list = createToolValidator(LIST_MEMORY_TOOL.inputSchema);
  for (const [input, valid] of [[{ id, reason: "Obsolete" }, true], [{ id, reason: "a".repeat(200) }, true],
    [{ id, reason: "a".repeat(201) }, false], [{ id, reason: "" }, false], [{ id }, false], [{ id: "invalid", reason: "Obsolete" }, false]] as const) {
    expect(retire(input).valid).toBe(valid);
    expect(Schema.decodeUnknownEither(RetireMemoryToolInput)(input)._tag).toBe(valid ? "Right" : "Left");
  }
  for (const [input, valid] of [[{}, true], [{ offset: 0, limit: 50 }, true], [{ limit: 1 }, true],
    [{ offset: -1 }, false], [{ offset: 1.1 }, false], [{ limit: 0 }, false], [{ limit: 51 }, false]] as const) {
    expect(list(input).valid).toBe(valid);
    expect(Schema.decodeUnknownEither(ListMemoryToolInput)(input)._tag).toBe(valid ? "Right" : "Left");
  }
  for (const name of [LIST_MEMORY_TOOL.name, RETIRE_MEMORY_TOOL.name]) {
    expect(reference).not.toHaveProperty(name);
    expect(parentOnlyToolsFor(undefined).has(name)).toBe(true);
  }
});

test("memory contracts decode legacy entries and round-trip snapshot metadata and facts", () => {
  const entry = { id: "abcdef0123456789", content: "A fact", createdAt: 1, kind: "profile" } as const;
  const legacy = { botId: id, memories: [entry], total: 1, limit: 1_000 };
  expect(Schema.decodeUnknownSync(BotMemoryList)(legacy)).toEqual(legacy);
  const updated = { ...legacy, saved: true, savedId: entry.id, memories: [{ ...entry, origin: "owner" as const }] };
  expect(Schema.decodeUnknownSync(BotMemoryList)(updated)).toEqual(updated);
  expect(Schema.decodeUnknownSync(BotMemoryCreateInput)({ content: entry.content, kind: entry.kind })).toEqual({ content: entry.content, kind: entry.kind });
  expect(Schema.decodeUnknownSync(BotMemoryUpdateInput)({ kind: "log" })).toEqual({ kind: "log" });
  const summary = { id, seq: 1, kind: "pre_curation", source: "curation", createdAt: 1, expiresAt: 2,
    factCount: 1, counts: { add: 0, replace: 0, retire: 0, forget: 0 } } as const;
  const detail = { ...summary, facts: [{ logicalId: entry.id, fact: entry.content, tier: entry.kind, origin: "owner", createdAt: 1 }], changes: [] };
  expect(Schema.decodeUnknownSync(BotMemorySnapshotSummary)(detail)).toEqual(summary);
  expect(Schema.encodeSync(BotMemorySnapshotDetail)(Schema.decodeUnknownSync(BotMemorySnapshotDetail)(detail))).toEqual(detail);
  const compared = { ...detail, currentFacts: [...detail.facts, { ...detail.facts[0]!, tier: "note" as const }] };
  expect(Schema.decodeUnknownSync(BotMemorySnapshotDetail)(compared)).toEqual(compared);
});
