import { describe, expect, test } from "bun:test";
import {
  ActivityDigestService,
  parseActivityDigests,
  type ActivityDigestSource,
  type StoredActivityDigest,
} from "../src/services/activity-digest-service";

// Specs/004.10 requirement A13: short card wording. Scenario-neutral placeholders only.
const source = (id: string, overrides: Partial<ActivityDigestSource> = {}): ActivityDigestSource => ({
  id, title: `A long request title that is far too wide for one line ${id}`, progress: "Working on it", waitingOn: null, state: "in_progress", ...overrides,
});

function setup(reply?: (records: Array<{ key: string }>) => string) {
  const rows = new Map<string, StoredActivityDigest>();
  const batches: Array<Array<{ key: string }>> = [];
  const clock = { now: 0 };
  const service = new ActivityDigestService(
    async ({ prompt }) => {
      const records = JSON.parse(prompt) as Array<{ key: string }>;
      batches.push(records);
      return { text: reply ? reply(records) : JSON.stringify({ items: records.map(({ key }) => ({ key, title: `Card ${key}`, brief: "Done" })) }) };
    },
    {
      find: async (ids) => ids.flatMap((id) => rows.get(id) ?? []),
      save: async (row) => void rows.set(row.itemId, row),
    },
    () => clock.now,
  );
  return { service, batches, clock };
}

describe("ActivityDigestService", () => {
  test("a read does not wait for inference; a later read has the card, generated once", async () => {
    const { service, batches } = setup();
    expect((await service.lookup([source("a"), source("b")])).size).toBe(0);
    await service.settled();
    const found = await service.lookup([source("a"), source("b")]);
    expect(found.get("a")).toEqual({ title: "Card 1", brief: "Done" });
    expect(found.get("b")).toEqual({ title: "Card 2", brief: "Done" });
    await service.settled();
    expect(batches).toHaveLength(1);
  });

  test("many sources are condensed ten to a call", async () => {
    const { service, batches } = setup();
    await service.lookup(Array.from({ length: 23 }, (_, index) => source(`item-${index}`)));
    await service.settled();
    expect(batches.map((batch) => batch.length)).toEqual([10, 10, 3]);
  });

  test("a changed source is not shown with its old wording and is condensed again", async () => {
    const { service, batches } = setup();
    await service.lookup([source("a")]);
    await service.settled();
    const moved = source("a", { progress: "Finished", state: "completed" });
    expect((await service.lookup([moved])).size).toBe(0);
    await service.settled();
    expect((await service.lookup([moved])).size).toBe(1);
    expect(batches).toHaveLength(2);
  });

  test("a source that fits one line of title and three of content is never sent", async () => {
    const { service, batches } = setup();
    await service.lookup([source("a", { title: "题".repeat(20), progress: "内".repeat(60) })]);
    await service.settled();
    expect(batches).toHaveLength(0);
    await service.lookup([source("b", { title: "题".repeat(21), progress: null }), source("c", { title: "Short", progress: "x".repeat(121) })]);
    await service.settled();
    expect(batches.map((batch) => batch.length)).toEqual([2]);
  });

  test("a failure is retried only after a pause", async () => {
    const { service, batches, clock } = setup(() => "not json");
    for (const expected of [1, 1]) {
      await service.lookup([source("a")]);
      await service.settled();
      expect(batches).toHaveLength(expected);
    }
    clock.now = 5 * 60_000;
    await service.lookup([source("a")]);
    await service.settled();
    expect(batches).toHaveLength(2);
  });
});

describe("parseActivityDigests", () => {
  test("a reply in a code fence is read, each field on one line and otherwise whole", () => {
    const brief = "内".repeat(90);
    const reply = "```json\n" + JSON.stringify({ items: [{ key: "1", title: " A\ntitle ", brief }] }) + "\n```";
    expect(parseActivityDigests(reply).get("1")).toEqual({ title: "A title", brief });
  });

  test("an entry without a title is left out; a reply without items is an error", () => {
    expect(parseActivityDigests(JSON.stringify({ items: [{ key: "1", title: " ", brief: "x" }, null] })).size).toBe(0);
    expect(() => parseActivityDigests("{}")).toThrow();
  });
});
