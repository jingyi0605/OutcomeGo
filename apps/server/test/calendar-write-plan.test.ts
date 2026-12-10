import { describe, expect, test } from "bun:test";
import type { TimeItem } from "@outcomego/contracts/task-overview";
import { changedFields, hasChanges, parseItemId, planChanges, sameContent, WriteRefused, type ItemRef } from "../src/services/calendar-write-plan";
import { renderEventObject, renderTodoObject, type TodoObjectInput } from "../src/services/icalendar";
import { parseCalendarObject } from "../src/services/icalendar-parse";

const zone = "Asia/Shanghai";
const id = "11111111-1111-4111-8111-111111111111";
const item = (extra: Partial<TimeItem> & { id: string }): TimeItem => ({
  kind: "todo", title: "Plan", start: "2026-03-10T09:00:00.000Z", end: null, allDay: false, timeBasis: "scheduled", state: "open", overdue: false,
  owner: "me", link: { type: "outcome", id }, editable: true, updatedAt: "2026-03-08T13:00:00.000Z", ...extra,
});
const parse = (ics: string) => parseCalendarObject(ics, zone);
const served = (value: TimeItem) => parse(renderEventObject(value, { includeLinks: false })!);
/** The resource as served, with some lines replaced by what the client sent. */
const sent = (value: TimeItem, edit: (text: string) => string) => parse(edit(renderEventObject(value, { includeLinks: false })!));
const refused = (fn: () => unknown) => { try { fn(); } catch (error) { return error instanceof WriteRefused ? `${error.status}:${error.condition}` : String(error); } return "none"; };
const ref = (kind: ItemRef["kind"], due = false): ItemRef => ({ kind, id, due: due || kind === "goal_due" });

describe("parseItemId", () => {
  test("names the record behind a calendar item and refuses read-only ones", () => {
    expect(parseItemId(`todo:${id}`)).toEqual({ kind: "todo", id, due: false });
    expect(parseItemId(`todo:${id}:due`)).toEqual({ kind: "todo", id, due: true });
    expect(parseItemId(`work_item:${id}:due`)).toEqual({ kind: "work_item", id, due: true });
    expect(parseItemId(`goal_due:${id}`)).toEqual({ kind: "goal_due", id, due: true });
    expect(parseItemId(`scheduled_once:${id}`)).toEqual({ kind: "scheduled_once", id, due: false });
    for (const other of [`work_item:${id}:actual`, `follow_up:todo:${id}`, `routine_run:${id}:x`, `note:${id}`, `goal_due:${id}:due`, `scheduled_once:${id}:due`, "todo:not-a-uuid", `todo:${id}:other`, ""])
      expect(parseItemId(other)).toBeNull();
  });
});

describe("planChanges for events", () => {
  const todo = item({ id: `todo:${id}` });
  test("an untouched resource changes nothing", () => {
    const plan = planChanges(ref("todo"), "VEVENT", served(todo), served(todo), zone);
    expect(plan).toEqual({ ignored: [] });
    expect(hasChanges(plan)).toBe(false);
  });

  test("moving a to-do changes its start and renaming changes its title", () => {
    const plan = planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART:20260311T100000Z").replace("SUMMARY:Plan", "SUMMARY:Plan B")), zone);
    expect(plan).toEqual({ ignored: [], title: "Plan B", scheduledAt: new Date("2026-03-11T10:00:00Z") });
    expect(changedFields(plan)).toEqual(["title", "scheduledAt"]);
  });

  test("a deadline item moves the deadline, and a date is the local midnight", () => {
    const due = item({ id: `todo:${id}:due`, start: null, end: "2026-03-12", allDay: true, timeBasis: "due" });
    const plan = planChanges(ref("todo", true), "VEVENT", served(due), sent(due, (text) => text.replace("20260312", "20260314")), zone);
    expect(plan.dueAt).toEqual(new Date("2026-03-13T16:00:00Z"));
    expect(plan.scheduledAt).toBeUndefined();
    const timed = planChanges(ref("todo", true), "VEVENT", served(due), sent(due, (text) => text.replace("DTSTART;VALUE=DATE:20260312", "DTSTART:20260312T080000Z")), zone);
    expect(timed.dueAt).toEqual(new Date("2026-03-12T08:00:00Z"));
  });

  test("a goal deadline moves but its title is not the calendar's to change", () => {
    const goal = item({ id: `goal_due:${id}`, kind: "goal_due", start: null, end: "2026-03-15T09:00:00.000Z", timeBasis: "due" });
    const plan = planChanges(ref("goal_due"), "VEVENT", served(goal), sent(goal, (text) => text.replace("20260315T090000Z", "20260316T090000Z").replace("SUMMARY:Plan", "SUMMARY:Renamed")), zone);
    expect(plan).toEqual({ ignored: ["title"], dueAt: new Date("2026-03-16T09:00:00Z") });
  });

  test("a task's length becomes its estimate, and an all-day move leaves the estimate alone", () => {
    const work = item({ id: `work_item:${id}`, kind: "work_item", end: "2026-03-10T10:00:00.000Z", timeBasis: "estimated" });
    const longer = planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace("DTEND:20260310T100000Z", "DTEND:20260310T103000Z")), zone);
    expect(longer).toEqual({ ignored: [], estimateMinutes: 90 });
    const shifted = planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART:20260311T090000Z").replace("DTEND:20260310T100000Z", "DTEND:20260311T100000Z")), zone);
    expect(shifted).toEqual({ ignored: [], scheduledAt: new Date("2026-03-11T09:00:00Z") });
    const noEnd = planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace(/DTEND:.*\r\n/, "")), zone);
    expect(noEnd.estimateMinutes).toBeNull();
    const allDay = planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART;VALUE=DATE:20260310").replace("DTEND:20260310T100000Z", "DTEND;VALUE=DATE:20260311")), zone);
    expect(allDay.estimateMinutes).toBeUndefined();
    expect(allDay.scheduledAt).toEqual(new Date("2026-03-09T16:00:00Z"));
    expect(refused(() => planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace("DTEND:20260310T100000Z", "DTEND:20260310T080000Z")), zone))).toBe("403:valid-calendar-data");
    expect(refused(() => planChanges(ref("work_item"), "VEVENT", served(work), sent(work, (text) => text.replace("DTEND:20260310T100000Z", "DTEND:20260325T100000Z")), zone))).toBe("403:valid-calendar-data");
  });

  test("a to-do has no end to keep, so a new end is set aside", () => {
    const plan = planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART:20260310T090000Z\r\nDTEND:20260310T110000Z")), zone);
    expect(plan).toEqual({ ignored: ["duration"] });
    expect(hasChanges(plan)).toBe(false);
  });

  test("titles that cannot be kept are refused, and a missing title is no change", () => {
    expect(refused(() => planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace("SUMMARY:Plan", "SUMMARY:  ")), zone))).toBe("403:valid-calendar-data");
    expect(refused(() => planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace("SUMMARY:Plan", `SUMMARY:${"x".repeat(2000)}`)), zone))).toBe("403:valid-calendar-data");
    expect(planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace("SUMMARY:Plan\r\n", "")), zone)).toEqual({ ignored: [] });
    expect(refused(() => planChanges(ref("todo"), "VEVENT", served(todo), sent(todo, (text) => text.replace(/DTSTART:.*\r\n/, "")), zone))).toBe("403:valid-calendar-data");
  });
});

describe("planChanges for tasks", () => {
  const row: TodoObjectInput = { id, title: "Call", scheduledAt: new Date("2026-03-10T09:00:00Z"), dueAt: new Date("2026-03-10T17:00:00Z"), dueDate: null, status: "open", completedAt: null, updatedAt: new Date("2026-03-08T13:00:00Z") };
  const render = (value = row) => renderTodoObject(value, { includeLinks: false });

  test("dates, completion and removal of a date", () => {
    const base = parse(render());
    expect(planChanges(ref("todo"), "VTODO", base, base, zone)).toEqual({ ignored: [] });
    const done = parse(render().replace("STATUS:NEEDS-ACTION", "STATUS:COMPLETED"));
    expect(planChanges(ref("todo"), "VTODO", base, done, zone)).toEqual({ ignored: [], complete: true });
    const moved = parse(render().replace("DUE:20260310T170000Z", "DUE:20260311T170000Z"));
    expect(planChanges(ref("todo"), "VTODO", base, moved, zone).dueAt).toEqual(new Date("2026-03-11T17:00:00Z"));
    const cleared = parse(render().replace(/DTSTART:.*\r\n/, "").replace(/DUE:.*\r\n/, ""));
    expect(planChanges(ref("todo"), "VTODO", base, cleared, zone)).toEqual({ ignored: [], scheduledAt: null, dueAt: null });
  });

  test("a finished to-do cannot be reopened from a calendar", () => {
    const finished = parse(render({ ...row, status: "accepted", completedAt: new Date("2026-03-09T09:00:00Z") }));
    const reopened = parse(render({ ...row, status: "accepted", completedAt: new Date("2026-03-09T09:00:00Z") }).replace("STATUS:COMPLETED", "STATUS:NEEDS-ACTION").replace(/COMPLETED:.*\r\n/, "").replace(/PERCENT-COMPLETE:.*\r\n/, ""));
    expect(planChanges(ref("todo"), "VTODO", finished, reopened, zone)).toEqual({ ignored: ["reopen"] });
  });

  test("only to-dos are published as tasks", () => {
    const base = parse(render());
    expect(refused(() => planChanges(ref("work_item"), "VTODO", base, base, zone))).toBe("403:supported-calendar-component");
    expect(refused(() => planChanges(ref("todo", true), "VTODO", base, base, zone))).toBe("403:supported-calendar-component");
  });
});

describe("sameContent", () => {
  test("is true only when the served copy says what was sent", () => {
    const todo = item({ id: `todo:${id}` });
    const base = served(todo);
    expect(sameContent(base, base)).toBe(true);
    expect(sameContent(base, sent(todo, (text) => text.replace("SUMMARY:Plan", "SUMMARY:Other")))).toBe(false);
    expect(sameContent(base, sent(todo, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART:20260310T090000Z\r\nDTEND:20260310T110000Z")))).toBe(false);
    expect(sameContent(base, sent(todo, (text) => text.replace("DTSTART:20260310T090000Z", "DTSTART;VALUE=DATE:20260310")))).toBe(false);
    expect(sameContent(base, sent(todo, (text) => text.replace("SUMMARY:Plan\r\n", "")))).toBe(true);
  });
});
