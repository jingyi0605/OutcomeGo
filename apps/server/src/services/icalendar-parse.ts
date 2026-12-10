import { localDayBoundary, type CalendarExtras } from "./icalendar";

/**
 * Reads the one calendar object a CalDAV client sends (specs/004.13 design §3.3.4). It accepts a single `VEVENT` or
 * `VTODO` and says plainly why anything else is refused: recurrence, invitations, several components.
 */

export type ParsedTime = { type: "date"; date: string } | { type: "instant"; at: Date };

export interface ParsedCalendarObject {
  component: "VEVENT" | "VTODO";
  uid: string;
  /** Null when the client sent no title. A title is single-line text, trimmed and without control characters. */
  summary: string | null;
  start: ParsedTime | null;
  /** `DTEND` of an event. */
  end: ParsedTime | null;
  /** `DUE` of a to-do. */
  due: ParsedTime | null;
  durationMinutes: number | null;
  status: string | null;
  /** `STATUS:COMPLETED`, a `COMPLETED` time or `PERCENT-COMPLETE:100`. */
  completed: boolean;
  extras: CalendarExtras;
}

export type CalendarParseCode = "invalid_calendar_data" | "unsupported_content" | "unknown_timezone";

export class CalendarParseError extends Error {
  constructor(readonly code: CalendarParseCode, message: string) {
    super(message);
    this.name = "CalendarParseError";
  }
}

const MAX_OBJECT_BYTES = 128 * 1024;
const MAX_EXTRAS_BYTES = 16 * 1024;
const refused = new Set(["RRULE", "RDATE", "EXDATE", "EXRULE", "RECURRENCE-ID", "ATTENDEE", "ORGANIZER"]);
const kept = new Set(["LOCATION", "DESCRIPTION", "CATEGORIES", "TRANSP"]);

const invalid = (message: string) => new CalendarParseError("invalid_calendar_data", message);

interface ContentLine {
  name: string;
  params: Record<string, string>;
  value: string;
  raw: string;
}

/** `NAME;PARAM=a;PARAM="b:c":value`: the value starts after the first colon that is outside quotes. */
function parseContentLine(raw: string): ContentLine {
  let quoted = false;
  let colon = -1;
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (character === '"') quoted = !quoted;
    else if (character === ":" && !quoted) {
      colon = index;
      break;
    }
  }
  if (colon <= 0) throw invalid("A line has no property name or value");
  const head: string[] = [];
  let current = "";
  quoted = false;
  for (const character of raw.slice(0, colon)) {
    if (character === '"') quoted = !quoted;
    if (character === ";" && !quoted) {
      head.push(current);
      current = "";
    } else current += character;
  }
  head.push(current);
  const params: Record<string, string> = {};
  for (const part of head.slice(1)) {
    const equals = part.indexOf("=");
    if (equals > 0) params[part.slice(0, equals).toUpperCase()] = part.slice(equals + 1).replace(/^"|"$/g, "");
  }
  return { name: head[0]!.trim().toUpperCase(), params, value: raw.slice(colon + 1), raw };
}

export function unescapeCalendarText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_, character: string) => character === "n" || character === "N" ? "\n" : character);
}

/** A title: one line, no control characters. */
const titleOf = (value: string) => unescapeCalendarText(value).replace(/[\r\n]+/g, " ").replace(/[\u0000-\u001F\u007F]/g, "").trim();

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
      });
    } catch {
      throw new CalendarParseError("unknown_timezone", `Time zone ${JSON.stringify(timeZone)} is not recognised`);
    }
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function offsetMs(at: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(at));
  const value = (type: string) => Number(parts.find((part) => part.type === type)!.value);
  return Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second")) - Math.floor(at / 1000) * 1000;
}

/** The instant at which the wall clock of `timeZone` reads the given time. A time skipped by daylight saving moves forward. */
export function zonedTimeToInstant(year: number, month: number, day: number, hour: number, minute: number, second: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const first = guess - offsetMs(guess, timeZone);
  return new Date(guess - offsetMs(first, timeZone));
}

function parseTime(line: ContentLine, ownerTimeZone: string): ParsedTime {
  const date = line.value.match(/^(\d{4})(\d{2})(\d{2})$/);
  const stamp = line.value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  const parts = date ?? stamp;
  if (!parts || (line.params.VALUE === "DATE" && !date)) throw invalid(`${line.name} is not a valid date or date-time`);
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (month < 1 || month > 12 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) throw invalid(`${line.name} is not a real date`);
  if (date) return { type: "date", date: `${parts[1]}-${parts[2]}-${parts[3]}` };
  const [hour, minute, second] = [Number(stamp![4]), Number(stamp![5]), Number(stamp![6])];
  if (hour > 23 || minute > 59 || second > 60) throw invalid(`${line.name} is not a real time`);
  if (stamp![7] === "Z") return { type: "instant", at: new Date(Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59))) };
  return { type: "instant", at: zonedTimeToInstant(year, month, day, hour, minute, Math.min(second, 59), line.params.TZID ?? ownerTimeZone) };
}

function parseDurationMinutes(value: string): number {
  const match = value.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match || value === "P" || value.endsWith("T")) throw invalid("DURATION is not a positive duration");
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number];
  return Math.ceil((weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes + seconds / 60));
}

/** The instant an item's time stands for. A bare date is the start of that day in the owner's zone. */
export function timeToInstant(time: ParsedTime, ownerTimeZone: string): Date {
  return time.type === "instant" ? time.at : localDayBoundary(time.date, ownerTimeZone);
}

export function parseCalendarObject(text: string, ownerTimeZone: string): ParsedCalendarObject {
  if (Buffer.byteLength(text) > MAX_OBJECT_BYTES) throw invalid("The calendar object is too large");
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/).filter((line) => line.length > 0);
  if (lines[0]?.toUpperCase() !== "BEGIN:VCALENDAR" || lines.at(-1)?.toUpperCase() !== "END:VCALENDAR") throw invalid("Expected one VCALENDAR");

  let component: "VEVENT" | "VTODO" | null = null;
  let componentCount = 0;
  let depth = 0;
  let skipping = 0;
  let alarm: string[] | null = null;
  const properties: ContentLine[] = [];
  const extraProperties: string[] = [];
  const alarms: string[] = [];

  for (const raw of lines.slice(1, -1)) {
    const upper = raw.toUpperCase();
    if (skipping) {
      if (upper.startsWith("BEGIN:")) skipping++;
      else if (upper.startsWith("END:")) skipping--;
      continue;
    }
    if (upper.startsWith("BEGIN:")) {
      const name = upper.slice(6);
      if (depth === 0) {
        if (name === "VTIMEZONE") skipping = 1;
        else if (name === "VEVENT" || name === "VTODO") {
          if (++componentCount > 1) throw new CalendarParseError("unsupported_content", "Only one event or to-do per resource is supported");
          component = name;
          depth = 1;
        } else throw new CalendarParseError("unsupported_content", `${name} is not supported`);
      } else if (depth === 1 && name === "VALARM") {
        alarm = [raw];
        depth = 2;
      } else throw new CalendarParseError("unsupported_content", `${name} is not supported here`);
      continue;
    }
    if (upper.startsWith("END:")) {
      if (depth === 2) {
        alarm!.push(raw);
        alarms.push(alarm!.join("\r\n"));
        alarm = null;
        depth = 1;
      } else if (depth === 1) depth = 0;
      else throw invalid("Unexpected END line");
      continue;
    }
    if (depth === 2) {
      alarm!.push(raw);
      continue;
    }
    if (depth === 0) continue; // VERSION, PRODID, CALSCALE, METHOD and the like
    const line = parseContentLine(raw);
    if (refused.has(line.name)) throw new CalendarParseError("unsupported_content", `${line.name} is not supported`);
    if (kept.has(line.name) || line.name.startsWith("X-APPLE-")) extraProperties.push(raw);
    else properties.push(line);
  }
  if (!component || depth !== 0) throw invalid("Expected one VEVENT or VTODO");

  const find = (name: string) => properties.find((line) => line.name === name);
  const uid = find("UID")?.value.trim();
  if (!uid || uid.length > 255) throw invalid("UID is required");
  const summary = find("SUMMARY");
  const time = (name: string) => {
    const line = find(name);
    return line ? parseTime(line, ownerTimeZone) : null;
  };
  const duration = find("DURATION");
  const status = find("STATUS")?.value.trim().toUpperCase() ?? null;
  const percent = find("PERCENT-COMPLETE")?.value.trim();
  const extrasSize = Buffer.byteLength([...extraProperties, ...alarms].join("\r\n"));

  return {
    component, uid, summary: summary ? titleOf(summary.value) : null,
    start: time("DTSTART"), end: time("DTEND"), due: time("DUE"),
    durationMinutes: duration ? parseDurationMinutes(duration.value.trim()) : null,
    status, completed: status === "COMPLETED" || percent === "100" || find("COMPLETED") !== undefined,
    // Extras that do not fit are dropped: they are a convenience for the client, never a reason to refuse an edit.
    extras: extrasSize > MAX_EXTRAS_BYTES ? { alarms: [], properties: [] } : { alarms, properties: extraProperties },
  };
}
