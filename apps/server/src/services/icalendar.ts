import { outcomeDeepLink } from "@outcomego/contracts/app-deep-links";
import { localDateOf, type TimeItem } from "@outcomego/contracts/task-overview";

const dayMs = 86_400_000;

/** The first instant of the owner's local date `date` (YYYY-MM-DD). Finds the boundary even where midnight does not exist. */
export function localDayBoundary(date: string, zone: string): Date {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  let left = midnight - dayMs;
  let right = midnight + dayMs;
  while (left < right) {
    const midpoint = Math.floor((left + right) / 2);
    if (localDateOf(new Date(midpoint), zone) < date) left = midpoint + 1;
    else right = midpoint;
  }
  return new Date(left);
}

export function calendarFeedWindow(now: Date, timeZone: string) {
  const today = Date.parse(`${localDateOf(now, timeZone)}T00:00:00Z`);
  const boundary = (days: number) => localDayBoundary(new Date(today + days * dayMs).toISOString().slice(0, 10), timeZone);
  return { from: boundary(-30), to: boundary(181) };
}

/** RFC 5545 TEXT escaping. The parser in `icalendar-parse.ts` undoes exactly this. */
export const escapeCalendarText = (value: string) => value.replaceAll("\\", "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[;,]/g, "\\$&")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
const stamp = (value: string | Date) => new Date(value).toISOString().replace(/[-:]|\.\d{3}/g, "");
const dateValue = (value: string) => value.replaceAll("-", "");

/** Lines of 75 bytes at most, continued with a leading space (RFC 5545 §3.1). */
export function foldCalendarLine(line: string): string {
  if (Buffer.byteLength(line) <= 75) return line;
  const lines: string[] = [];
  let chunk = "";
  let size = 0;
  for (const character of line) {
    const bytes = Buffer.byteLength(character);
    if (size + bytes > 75) {
      lines.push(chunk);
      chunk = " ";
      size = 1;
    }
    chunk += character;
    size += bytes;
  }
  return [...lines, chunk].join("\r\n");
}

/**
 * What a calendar app added to an item that OutcomeGo does not model (alarms, a location). Kept per sync account and
 * written back to that account only (specs/004.13 requirement 7.7). `properties` are whole unfolded content lines.
 */
export interface CalendarExtras {
  alarms: string[];
  properties: string[];
}

export const NO_EXTRAS: CalendarExtras = { alarms: [], properties: [] };

const extraLines = (extras: CalendarExtras | undefined) => [
  ...(extras?.properties ?? []),
  ...(extras?.alarms ?? []).flatMap((alarm) => alarm.split(/\r?\n/)),
];

/** The `VEVENT` of one time item, or null when it has nothing to place on a calendar. */
function eventLines(
  item: TimeItem, stampedAt: string, includeLinks: boolean, uid: string | undefined, extras: CalendarExtras | undefined,
): string[] | null {
  const start = item.start ?? item.end;
  if (!start || item.kind === "external_event") return null;
  const time = item.allDay ? dateValue : stamp;
  const parameter = item.allDay ? ";VALUE=DATE" : "";
  const lines = ["BEGIN:VEVENT", `UID:${uid ?? `${escapeCalendarText(item.id)}@calendar.outcomego.local`}`, `DTSTAMP:${stampedAt}`,
    `LAST-MODIFIED:${stamp(item.updatedAt)}`, `DTSTART${parameter}:${time(start)}`];
  if (item.start && item.end && item.end > item.start) lines.push(`DTEND${parameter}:${time(item.end)}`);
  lines.push(`SUMMARY:${escapeCalendarText(item.title)}`);
  if (includeLinks && item.outcomeId) lines.push(`URL:${outcomeDeepLink(item.outcomeId)}`);
  lines.push(...extraLines(extras), "END:VEVENT");
  return lines;
}

export function renderCalendarFeed(name: string, items: readonly TimeItem[], now: Date, includeLinks: boolean): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//OutcomeGo//Calendar Feed//EN", "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeCalendarText(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  const generatedAt = stamp(now.toISOString());
  for (const item of items) lines.push(...eventLines(item, generatedAt, includeLinks, undefined, undefined) ?? []);
  return [...lines.map(foldCalendarLine), "END:VCALENDAR", ""].join("\r\n");
}

const calendarObject = (component: string[]) => [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//OutcomeGo//CalDAV//EN", "CALSCALE:GREGORIAN", ...component, "END:VCALENDAR",
].map(foldCalendarLine).join("\r\n") + "\r\n";

export interface CalendarObjectOptions {
  includeLinks: boolean;
  /** A UID the client chose when it created the item. Otherwise derived from the item. */
  uid?: string;
  extras?: CalendarExtras;
}

/** The stable UID of a time item, shared by the ICS feed and CalDAV. */
export const calendarUid = (itemId: string) => `${escapeCalendarText(itemId)}@calendar.outcomego.local`;

/**
 * One CalDAV resource. `DTSTAMP` is the item's own update time, not the clock, so the same data always renders the
 * same bytes and the ETag only changes when the data does.
 */
export function renderEventObject(item: TimeItem, options: CalendarObjectOptions): string | null {
  const lines = eventLines(item, stamp(item.updatedAt), options.includeLinks, options.uid ? escapeCalendarText(options.uid) : undefined, options.extras);
  return lines ? calendarObject(lines) : null;
}

/** An owner to-do as published in the task collection. Dates come from the row itself, not from calendar items. */
export interface TodoObjectInput {
  /** The Outcome ID. */
  id: string;
  title: string;
  scheduledAt: Date | null;
  dueAt: Date | null;
  /** The owner's local date when `dueAt` is exactly local midnight: published as a date, like the calendar item. */
  dueDate: string | null;
  status: "open" | "waiting" | "accepted";
  completedAt: Date | null;
  updatedAt: Date;
}

export const todoItemId = (outcomeId: string) => `todo:${outcomeId}`;

export function renderTodoObject(todo: TodoObjectInput, options: CalendarObjectOptions): string {
  const done = todo.status === "accepted";
  const lines = ["BEGIN:VTODO", `UID:${options.uid ? escapeCalendarText(options.uid) : calendarUid(todoItemId(todo.id))}`,
    `DTSTAMP:${stamp(todo.updatedAt)}`, `LAST-MODIFIED:${stamp(todo.updatedAt)}`];
  if (todo.scheduledAt) lines.push(`DTSTART:${stamp(todo.scheduledAt)}`);
  // DUE has to be the same value type as DTSTART, so a date is only used when there is no start.
  if (todo.dueAt) lines.push(!todo.scheduledAt && todo.dueDate ? `DUE;VALUE=DATE:${dateValue(todo.dueDate)}` : `DUE:${stamp(todo.dueAt)}`);
  lines.push(`SUMMARY:${escapeCalendarText(todo.title)}`, `STATUS:${done ? "COMPLETED" : "NEEDS-ACTION"}`);
  if (done) lines.push(`COMPLETED:${stamp(todo.completedAt ?? todo.updatedAt)}`, "PERCENT-COMPLETE:100");
  if (options.includeLinks) lines.push(`URL:${outcomeDeepLink(todo.id)}`);
  lines.push(...extraLines(options.extras), "END:VTODO");
  return calendarObject(lines);
}
