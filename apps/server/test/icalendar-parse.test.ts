import { describe, expect, test } from "bun:test";
import type { TimeItem } from "@outcomego/contracts/task-overview";
import { localDayBoundary, renderEventObject, renderTodoObject } from "../src/services/icalendar";
import { CalendarParseError, parseCalendarObject, timeToInstant, zonedTimeToInstant } from "../src/services/icalendar-parse";

const zone = "Asia/Shanghai";
const wrap = (...body: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...body, "END:VCALENDAR"].join("\r\n") + "\r\n";
const event = (...lines: string[]) => wrap("BEGIN:VEVENT", "UID:abc", ...lines, "END:VEVENT");
const code = (fn: () => unknown) => { try { fn(); } catch (error) { return error instanceof CalendarParseError ? error.code : String(error); } return "none"; };

describe("parseCalendarObject", () => {
  test("reads UTC, zoned, floating and all-day times", () => {
    const parsed = parseCalendarObject(event("SUMMARY:Plan\\, review", "DTSTART:20260308T140000Z", "DTEND;TZID=America/New_York:20260308T120000"), zone);
    expect(parsed).toMatchObject({ component: "VEVENT", uid: "abc", summary: "Plan, review" });
    expect(parsed.start).toEqual({ type: "instant", at: new Date("2026-03-08T14:00:00Z") });
    expect(parsed.end).toEqual({ type: "instant", at: new Date("2026-03-08T16:00:00Z") });
    const floating = parseCalendarObject(event("DTSTART:20260308T090000"), zone);
    expect(floating.start).toEqual({ type: "instant", at: new Date("2026-03-08T01:00:00Z") });
    const allDay = parseCalendarObject(event("DTSTART;VALUE=DATE:20260308", "DTEND;VALUE=DATE:20260309"), zone);
    expect(allDay.start).toEqual({ type: "date", date: "2026-03-08" });
    expect(parseCalendarObject(event("DTSTART:20260308"), zone).start).toEqual({ type: "date", date: "2026-03-08" });
  });

  test("converts across a daylight-saving change without drifting", () => {
    // New York moves clocks forward at 02:00 on 2026-03-08.
    expect(zonedTimeToInstant(2026, 3, 8, 1, 30, 0, "America/New_York").toISOString()).toBe("2026-03-08T06:30:00.000Z");
    expect(zonedTimeToInstant(2026, 3, 8, 3, 30, 0, "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(zonedTimeToInstant(2026, 3, 9, 0, 0, 0, "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(timeToInstant({ type: "date", date: "2026-03-08" }, "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });

  test("reads durations, status and a title without control characters", () => {
    const parsed = parseCalendarObject(event("SUMMARY:A\\nB\u0007", "DTSTART:20260308T140000Z", "DURATION:PT1H30M", "STATUS:cancelled"), zone);
    expect(parsed).toMatchObject({ summary: "A B", durationMinutes: 90, status: "CANCELLED", completed: false });
    expect(parseCalendarObject(event("DURATION:P1DT2H"), zone).durationMinutes).toBe(26 * 60);
    expect(parseCalendarObject(event("DTSTART:20260308T140000Z"), zone).summary).toBeNull();
  });

  test("unfolds long lines and keeps quoted parameters intact", () => {
    const parsed = parseCalendarObject(event("SUMMARY:中文标题中文标题中文标题中文标题中文标题中文标题中文标", " 题结尾", 'DESCRIPTION;ALTREP="cid:a:b":hello'), zone);
    expect(parsed.summary).toBe("中文标题中文标题中文标题中文标题中文标题中文标题中文标题结尾");
    expect(parsed.extras.properties).toEqual(['DESCRIPTION;ALTREP="cid:a:b":hello']);
  });

  test("marks completion from status, a completed time or 100 percent", () => {
    const todo = (...lines: string[]) => wrap("BEGIN:VTODO", "UID:t", ...lines, "END:VTODO");
    expect(parseCalendarObject(todo("STATUS:COMPLETED"), zone)).toMatchObject({ component: "VTODO", completed: true });
    expect(parseCalendarObject(todo("COMPLETED:20260308T140000Z"), zone).completed).toBe(true);
    expect(parseCalendarObject(todo("PERCENT-COMPLETE:100"), zone).completed).toBe(true);
    expect(parseCalendarObject(todo("STATUS:NEEDS-ACTION", "DUE;VALUE=DATE:20260308"), zone)).toMatchObject({ completed: false, due: { type: "date", date: "2026-03-08" } });
  });

  test("keeps alarms and client properties as extras and ignores time zone definitions", () => {
    const text = wrap(
      "BEGIN:VTIMEZONE", "TZID:Asia/Shanghai", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0800", "TZOFFSETTO:+0800", "END:STANDARD", "END:VTIMEZONE",
      "BEGIN:VEVENT", "UID:x", "DTSTART;TZID=Asia/Shanghai:20260308T090000", "LOCATION:Room 1", "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC", "X-OTHER:drop",
      "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "END:VALARM", "END:VEVENT");
    const parsed = parseCalendarObject(text, "UTC");
    expect(parsed.start).toEqual({ type: "instant", at: new Date("2026-03-08T01:00:00Z") });
    expect(parsed.extras.properties).toEqual(["LOCATION:Room 1", "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC"]);
    expect(parsed.extras.alarms).toEqual(["BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM"]);
  });

  test("refuses recurrence, invitations and several components with a reason", () => {
    for (const line of ["RRULE:FREQ=DAILY", "RDATE:20260310T000000Z", "EXDATE:20260310T000000Z", "ATTENDEE:mailto:a@example.test", "ORGANIZER:mailto:a@example.test", "RECURRENCE-ID:20260310T000000Z"])
      expect(code(() => parseCalendarObject(event("DTSTART:20260308T140000Z", line), zone))).toBe("unsupported_content");
    expect(code(() => parseCalendarObject(wrap("BEGIN:VEVENT", "UID:a", "END:VEVENT", "BEGIN:VEVENT", "UID:a", "END:VEVENT"), zone))).toBe("unsupported_content");
    expect(code(() => parseCalendarObject(wrap("BEGIN:VJOURNAL", "UID:a", "END:VJOURNAL"), zone))).toBe("unsupported_content");
    expect(code(() => parseCalendarObject(wrap("BEGIN:VEVENT", "UID:a", "BEGIN:VEVENT", "END:VEVENT", "END:VEVENT"), zone))).toBe("unsupported_content");
  });

  test("refuses malformed or unrecognised input", () => {
    expect(code(() => parseCalendarObject("hello", zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(wrap("BEGIN:VEVENT", "DTSTART:20260308T140000Z", "END:VEVENT"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("DTSTART:20260230T140000Z"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("DTSTART:20260308T250000Z"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("DTSTART;VALUE=DATE:20260308T140000Z"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("DURATION:P"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("DTSTART;TZID=China Standard Time:20260308T090000"), zone))).toBe("unknown_timezone");
    expect(code(() => parseCalendarObject(wrap("BEGIN:VEVENT", "UID:a"), zone))).toBe("invalid_calendar_data");
    expect(code(() => parseCalendarObject(event("X".repeat(200_000)), zone))).toBe("invalid_calendar_data");
  });

  test("drops extras that are too large instead of refusing the edit", () => {
    const parsed = parseCalendarObject(event("DTSTART:20260308T140000Z", `DESCRIPTION:${"a".repeat(20_000)}`), zone);
    expect(parsed.extras).toEqual({ alarms: [], properties: [] });
  });
});

const base: TimeItem = {
  id: "todo:11111111-1111-4111-8111-111111111111", kind: "todo", title: "Plan; review, now", start: "2026-03-08T14:00:00.000Z", end: null, allDay: false,
  timeBasis: "scheduled", state: "open", overdue: false, owner: "me", link: { type: "outcome", id: "x" }, editable: true, updatedAt: "2026-03-08T13:15:00.000Z",
};

describe("render then parse", () => {
  test("a rendered event reads back to the same title and time", () => {
    const text = renderEventObject(base, { includeLinks: false })!;
    expect(text).toContain("PRODID:-//OutcomeGo//CalDAV//EN");
    expect(text).toContain("DTSTAMP:20260308T131500Z");
    const parsed = parseCalendarObject(text, zone);
    expect(parsed).toMatchObject({ component: "VEVENT", summary: base.title, uid: `${base.id}@calendar.outcomego.local` });
    expect(parsed.start).toEqual({ type: "instant", at: new Date(base.start!) });
    expect(renderEventObject(base, { includeLinks: false })).toBe(text);
  });

  test("an all-day deadline renders as a date and reads back as the same local day", () => {
    const due: TimeItem = { ...base, id: `${base.id}:due`, start: null, end: "2026-03-08", allDay: true, timeBasis: "due" };
    const parsed = parseCalendarObject(renderEventObject(due, { includeLinks: false })!, zone);
    expect(parsed.start).toEqual({ type: "date", date: "2026-03-08" });
    expect(timeToInstant(parsed.start!, zone).toISOString()).toBe(localDayBoundary("2026-03-08", zone).toISOString());
  });

  test("a timed item with an end keeps its duration, and a title keeps unicode through folding", () => {
    const item: TimeItem = { ...base, title: "中🙂".repeat(60), end: "2026-03-08T15:30:00.000Z" };
    const parsed = parseCalendarObject(renderEventObject(item, { includeLinks: false })!, zone);
    expect(parsed.summary).toBe(item.title);
    expect(parsed.end).toEqual({ type: "instant", at: new Date(item.end!) });
  });

  test("extras are written back and a client uid replaces the derived one", () => {
    const extras = { alarms: ["BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM"], properties: ["LOCATION:Room 1"] };
    const text = renderEventObject(base, { includeLinks: false, uid: "client-1", extras })!;
    expect(text).toContain("UID:client-1\r\n");
    expect(parseCalendarObject(text, zone).extras).toEqual(extras);
    expect(renderEventObject({ ...base, kind: "external_event" }, { includeLinks: false })).toBeNull();
    expect(renderEventObject({ ...base, start: null, end: null }, { includeLinks: false })).toBeNull();
  });

  test("a to-do renders its dates, status and completion", () => {
    const todo = { id: "22222222-2222-4222-8222-222222222222", title: "Call", scheduledAt: new Date("2026-03-08T14:00:00Z"), dueAt: new Date("2026-03-08T16:00:00Z"),
      dueDate: null, status: "open" as const, completedAt: null, updatedAt: new Date("2026-03-08T13:00:00Z") };
    const open = parseCalendarObject(renderTodoObject(todo, { includeLinks: false }), zone);
    expect(open).toMatchObject({ component: "VTODO", completed: false, uid: `todo:${todo.id}@calendar.outcomego.local` });
    expect(open.start).toEqual({ type: "instant", at: todo.scheduledAt });
    expect(open.due).toEqual({ type: "instant", at: todo.dueAt });
    const dateOnly = renderTodoObject({ ...todo, scheduledAt: null, dueAt: localDayBoundary("2026-03-09", zone), dueDate: "2026-03-09" }, { includeLinks: false });
    expect(dateOnly).toContain("DUE;VALUE=DATE:20260309");
    expect(renderTodoObject({ ...todo, dueDate: "2026-03-09" }, { includeLinks: false })).not.toContain("VALUE=DATE");
    const done = renderTodoObject({ ...todo, status: "accepted", completedAt: new Date("2026-03-08T15:00:00Z") }, { includeLinks: false });
    expect(done).toContain("STATUS:COMPLETED");
    expect(done).toContain("COMPLETED:20260308T150000Z");
    expect(parseCalendarObject(done, zone).completed).toBe(true);
  });
});
