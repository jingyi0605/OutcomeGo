import { describe, expect, test } from "bun:test";
import { classifyAutoAdviceTrigger, todoPreparationPrompt } from "../src/outcome-scheduler";

const now = new Date("2026-12-06T06:00:00.000Z");
const until = new Date("2026-12-07T06:00:00.000Z");

const baseOutcome = {
  kind: "todo",
  status: "open",
  scheduledAt: null as Date | null,
  prepareAt: null as Date | null,
  dueAt: null as Date | null,
  snoozeUntil: null as Date | null,
  autoClosedAt: null as Date | null,
  inspectionEnabled: true,
};

describe("classifyAutoAdviceTrigger", () => {
  test("triggers todo_prepare for open and waiting todos when prepareAt has arrived", () => {
    const dueLater = new Date("2026-12-07T02:00:00.000Z");
    const prepDue = new Date("2026-12-06T05:30:00.000Z");
    expect(classifyAutoAdviceTrigger({ ...baseOutcome, status: "open", prepareAt: prepDue, dueAt: dueLater }, now, false, until)).toBe("todo_prepare");
    expect(classifyAutoAdviceTrigger({ ...baseOutcome, status: "waiting", prepareAt: now, dueAt: null }, now, false, until)).toBe("todo_prepare");
  });

  test("excludes todos whose prepareAt is future, snoozed, already past dueAt, or non-active", () => {
    const prepDue = new Date("2026-12-06T05:30:00.000Z");
    const prepFuture = new Date("2026-12-06T08:00:00.000Z");
    expect(classifyAutoAdviceTrigger({ ...baseOutcome, prepareAt: prepFuture }, now, true, until)).toBeNull();
    expect(classifyAutoAdviceTrigger({ ...baseOutcome, prepareAt: prepDue, snoozeUntil: new Date("2026-12-06T09:00:00.000Z") }, now, true, until)).toBeNull();
    expect(classifyAutoAdviceTrigger({ ...baseOutcome, prepareAt: prepDue, dueAt: new Date("2026-12-06T05:59:00.000Z") }, now, true, until)).toBeNull();
    for (const status of ["suggested", "accepted", "cancelled", "archived"]) {
      expect(classifyAutoAdviceTrigger({ ...baseOutcome, status, prepareAt: prepDue }, now, true, until)).toBeNull();
    }
  });

  test("preserves scheduled_prepare and standard_inspection triggers", () => {
    expect(classifyAutoAdviceTrigger({
      ...baseOutcome,
      kind: "scheduled_once",
      status: "scheduled",
      prepareAt: new Date("2026-12-06T05:00:00.000Z"),
      scheduledAt: new Date("2026-12-06T10:00:00.000Z"),
    }, now, false, until)).toBe("scheduled_prepare");

    expect(classifyAutoAdviceTrigger({
      ...baseOutcome,
      kind: "standard",
      status: "running",
      dueAt: new Date("2026-12-06T18:00:00.000Z"),
      inspectionEnabled: true,
    }, now, true, until)).toBe("standard_inspection");

    expect(classifyAutoAdviceTrigger({
      ...baseOutcome,
      kind: "standard",
      status: "running",
      dueAt: new Date("2026-12-06T18:00:00.000Z"),
      inspectionEnabled: true,
    }, now, false, until)).toBeNull();
  });
});

describe("todoPreparationPrompt", () => {
  test("includes read-only guidance and appends optional prepareInstruction", () => {
    const plain = todoPreparationPrompt(null);
    expect(plain).toContain("read-only preparation brief");
    expect(plain).toContain("memory");

    const custom = todoPreparationPrompt("  Gather client history and renewal talking points. ");
    expect(custom).toContain("read-only preparation brief");
    expect(custom).toEndWith("\n\nGather client history and renewal talking points.");
  });
});
