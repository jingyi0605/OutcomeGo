import { OUTCOME_LIMITS } from "@outcomego/contracts/outcome-view";
import { timeToInstant, type ParsedCalendarObject, type ParsedTime } from "./icalendar-parse";

/**
 * What a CalDAV client's edit means for OutcomeGo (specs/004.13 design §3.3.3). Pure: it only compares the resource
 * as served with the resource as sent, so every rule can be tested without a database.
 */

export type WriteKind = "goal_due" | "work_item" | "human_task" | "todo" | "scheduled_once";

export interface ItemRef {
  kind: WriteKind;
  /** The Outcome or work item ID. */
  id: string;
  /** A `:due` item: its time is the deadline, not the start. */
  due: boolean;
}

export interface WritePlan {
  title?: string;
  scheduledAt?: Date | null;
  dueAt?: Date | null;
  estimateMinutes?: number | null;
  complete?: boolean;
  /** What the client changed that OutcomeGo does not take. The edit still goes through. */
  ignored: string[];
}

/** An edit that is turned down as a whole. `status` is the HTTP status, `condition` the CalDAV precondition element. */
export class WriteRefused extends Error {
  constructor(readonly status: 403 | 409 | 412, readonly condition: string, message: string) {
    super(message);
    this.name = "WriteRefused";
  }
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const itemPattern = new RegExp(`^(goal_due|work_item|human_task|todo|scheduled_once):(${uuid})(:due)?$`, "i");

/** The record behind a `TimeItem.id`, or null for anything that is read-only (`:actual`, follow-ups, routines, notes). */
export function parseItemId(itemId: string): ItemRef | null {
  const match = itemId.match(itemPattern);
  if (!match) return null;
  const kind = match[1]!.toLowerCase() as WriteKind;
  const due = match[3] !== undefined;
  // A goal's only item is its deadline, and a single-time schedule has no deadline item.
  if ((kind === "goal_due" || kind === "scheduled_once") && due) return null;
  return { kind, id: match[2]!.toLowerCase(), due: kind === "goal_due" || due };
}

const MIN_ESTIMATE = 1;
const MAX_ESTIMATE = 10_080;

export function planChanges(ref: ItemRef, component: "VEVENT" | "VTODO", current: ParsedCalendarObject, incoming: ParsedCalendarObject, timeZone: string): WritePlan {
  const plan: WritePlan = { ignored: [] };
  const at = (time: ParsedTime | null) => time ? timeToInstant(time, timeZone).getTime() : null;

  if (incoming.summary !== null && incoming.summary !== current.summary) {
    if (ref.kind === "todo" || ref.kind === "scheduled_once") {
      if (!incoming.summary) throw new WriteRefused(403, "valid-calendar-data", "A title is required");
      if (incoming.summary.length > OUTCOME_LIMITS.titleChars) throw new WriteRefused(403, "valid-calendar-data", `A title is at most ${OUTCOME_LIMITS.titleChars} characters`);
      plan.title = incoming.summary;
    } else plan.ignored.push("title");
  }

  if (component === "VTODO") {
    if (ref.kind !== "todo" || ref.due) throw new WriteRefused(403, "supported-calendar-component", "Only to-dos are published as tasks");
    const [start, due] = [at(incoming.start), at(incoming.due)];
    if (start !== at(current.start)) plan.scheduledAt = start === null ? null : new Date(start);
    if (due !== at(current.due)) plan.dueAt = due === null ? null : new Date(due);
    if (incoming.completed && !current.completed) plan.complete = true;
    else if (!incoming.completed && current.completed) plan.ignored.push("reopen");
    return plan;
  }

  if (!incoming.start) throw new WriteRefused(403, "valid-calendar-data", "An event needs a start");
  const [was, now] = [at(current.start), at(incoming.start)!];
  if (ref.due) {
    if (now !== was) plan.dueAt = new Date(now);
    return plan;
  }
  if (now !== was) plan.scheduledAt = new Date(now);
  if (ref.kind === "work_item" || ref.kind === "human_task") {
    // Turning a task into an all-day event says nothing about how long it takes.
    if (incoming.start.type === "instant") {
      if (incoming.end && at(incoming.end)! < now) throw new WriteRefused(403, "valid-calendar-data", "An event cannot end before it starts");
      const minutes = (item: ParsedCalendarObject) => item.end ? Math.round((at(item.end)! - at(item.start)!) / 60_000) : item.durationMinutes;
      const [before, after] = [minutes(current) ?? null, minutes(incoming) ?? null];
      if (before !== after) {
        if (after !== null && (after < MIN_ESTIMATE || after > MAX_ESTIMATE)) throw new WriteRefused(403, "valid-calendar-data", `A duration is between ${MIN_ESTIMATE} and ${MAX_ESTIMATE} minutes`);
        plan.estimateMinutes = after;
      }
    }
  } else if (at(incoming.end) !== at(current.end)) plan.ignored.push("duration");
  return plan;
}

export const hasChanges = (plan: WritePlan) =>
  plan.title !== undefined || plan.scheduledAt !== undefined || plan.dueAt !== undefined || plan.estimateMinutes !== undefined || plan.complete === true;

/** Names of what the plan changes, for the audit event. */
export const changedFields = (plan: WritePlan) => (["title", "scheduledAt", "dueAt", "estimateMinutes", "complete"] as const).filter((field) => plan[field] !== undefined);

/** True when a resource, as OutcomeGo now serves it, says what the client sent. Then the client may keep its copy and its ETag. */
export function sameContent(served: ParsedCalendarObject, sent: ParsedCalendarObject): boolean {
  const time = (value: ParsedTime | null) => value === null ? null : value.type === "date" ? `d${value.date}` : `t${value.at.getTime()}`;
  return (sent.summary === null || served.summary === sent.summary) && time(served.start) === time(sent.start) && time(served.end) === time(sent.end) &&
    time(served.due) === time(sent.due) && (served.component === "VEVENT" || served.completed === sent.completed);
}
