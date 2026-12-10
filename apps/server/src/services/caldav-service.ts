import { createHash } from "node:crypto";
import type { CalendarFeedKind, TimeItem } from "@outcomego/contracts/task-overview";
import type { PrismaClient } from "@outcomego/db";
import { readUserTimeZone } from "@outcomego/messaging";
import type { CalendarSyncAccountService } from "./calendar-sync-account-service";
import { calendarFeedWindow, localDayBoundary, renderEventObject, renderTodoObject, todoItemId, type CalendarExtras } from "./icalendar";
import { deadlineFormatter, type ScheduleService } from "./schedule-service";

export type CalDavAccount = NonNullable<Awaited<ReturnType<CalendarSyncAccountService["find"]>>>;
export type CalDavCollectionName = "events" | "tasks";

/** One calendar object as the client sees it. */
export interface CalDavResource {
  /** The path segment: an encoded UID or item ID plus `.ics`. */
  name: string;
  /** `TimeItem.id`, or `todo:<Outcome ID>` in the task collection. */
  itemId: string;
  component: "VEVENT" | "VTODO";
  ics: string;
  etag: string;
  lastModified: Date;
  bytes: number;
  /** The item can still be changed in OutcomeGo; false once it is done, started or otherwise closed. */
  editable: boolean;
  /** The time span it covers, for `time-range` filters. */
  range: { start: number; end: number };
}

export interface CalDavCollection {
  resources: CalDavResource[];
  ctag: string;
  truncated: boolean;
}

const ITEM_LIMIT = 1000;
const cacheMs = 5_000;
const dayMs = 86_400_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export const resourceName = (uid: string) => `${encodeURIComponent(uid)}.ics`;
/** The UID or item ID a resource path stands for, or null when the path is not one of ours. */
export function resourceKey(name: string): string | null {
  if (!name.endsWith(".ics") || name.length === 4) return null;
  try {
    return decodeURIComponent(name.slice(0, -4));
  } catch {
    return null;
  }
}

/**
 * What a sync account sees (specs/004.13 design §2.1): the same items as an ICS feed, rendered one resource per item,
 * with ETags that move only when the data does. Writing is in `calendar-write-back.ts`.
 */
export class CalDavService {
  private readonly cache = new Map<string, { until: number; value: Promise<CalDavCollection> }>();

  constructor(private readonly db: PrismaClient, private readonly schedule: Pick<ScheduleService, "collect">) {}

  /** Any write may change what any account sees. */
  invalidate() {
    this.cache.clear();
  }

  collection(account: CalDavAccount, name: CalDavCollectionName, now: Date): Promise<CalDavCollection> {
    const key = `${account.id}:${name}:${account.kinds.join(",")}:${account.includeLinks}:${account.includeTasks}`;
    const hit = this.cache.get(key);
    if (hit && hit.until > now.getTime()) return hit.value;
    const value = (name === "events" ? this.events(account, now) : this.tasks(account, now)).catch((error) => {
      this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, { until: now.getTime() + cacheMs, value });
    return value;
  }

  async resource(account: CalDavAccount, name: CalDavCollectionName, path: string, now: Date): Promise<CalDavResource | null> {
    return (await this.collection(account, name, now)).resources.find((resource) => resource.name === path) ?? null;
  }

  private async events(account: CalDavAccount, now: Date): Promise<CalDavCollection> {
    const timeZone = await readUserTimeZone(this.db);
    const { from, to } = calendarFeedWindow(now, timeZone);
    const { items, truncated } = await this.schedule.collect(
      account.userId ?? "local", { from, to, kinds: account.kinds as CalendarFeedKind[] }, now, timeZone, ITEM_LIMIT,
    );
    const known = await this.known(account.id);
    const resources: CalDavResource[] = [];
    for (const item of items) {
      const binding = known.get(item.id);
      const ics = renderEventObject(item, { includeLinks: account.includeLinks, ...(binding?.clientUid ? { uid: binding.clientUid } : {}), ...(binding ? { extras: binding.extras } : {}) });
      if (!ics) continue;
      resources.push(build(binding?.clientUid ? resourceName(binding.clientUid) : resourceName(item.id), item.id, "VEVENT", ics, new Date(item.updatedAt), eventRange(item, timeZone), item.editable));
    }
    return finish(resources, truncated);
  }

  private async tasks(account: CalDavAccount, now: Date): Promise<CalDavCollection> {
    if (!account.includeTasks) return finish([], false);
    const timeZone = await readUserTimeZone(this.db);
    const { from, to } = calendarFeedWindow(now, timeZone);
    const range = { gte: from, lt: to };
    const rows = await this.db.outcome.findMany({
      where: { ownerId: account.userId ?? "local", kind: "todo", executor: "owner", status: { in: ["open", "waiting", "accepted"] }, OR: [{ dueAt: range }, { scheduledAt: range }] },
      select: { id: true, title: true, status: true, dueAt: true, scheduledAt: true, acceptedAt: true, updatedAt: true },
      orderBy: [{ id: "asc" }], take: ITEM_LIMIT + 1,
    });
    const known = await this.known(account.id);
    const deadline = deadlineFormatter(timeZone);
    const resources = rows.slice(0, ITEM_LIMIT).map((row) => {
      const itemId = todoItemId(row.id);
      const binding = known.get(itemId);
      const due = row.dueAt ? deadline(row.dueAt) : null;
      const ics = renderTodoObject({
        id: row.id, title: row.title, scheduledAt: row.scheduledAt, dueAt: row.dueAt, dueDate: due?.allDay ? due.end : null,
        status: row.status as "open" | "waiting" | "accepted", completedAt: row.acceptedAt, updatedAt: row.updatedAt,
      }, { includeLinks: account.includeLinks, ...(binding?.clientUid ? { uid: binding.clientUid } : {}), ...(binding ? { extras: binding.extras } : {}) });
      const start = (row.scheduledAt ?? row.dueAt)!.getTime();
      return build(binding?.clientUid ? resourceName(binding.clientUid) : resourceName(itemId), itemId, "VTODO", ics, row.updatedAt, { start, end: Math.max(start, (row.dueAt ?? row.scheduledAt)!.getTime()) }, row.status !== "accepted");
    });
    return finish(resources, rows.length > ITEM_LIMIT);
  }

  /** What this account remembers about items: the UID a client chose and what it added. */
  private async known(accountId: string) {
    const rows = await this.db.calendarSyncResource.findMany({ where: { accountId } });
    return new Map(rows.map((row) => [row.itemId, { clientUid: row.clientUid, extras: toExtras(row.clientExtras) }]));
  }
}

export function toExtras(value: unknown): CalendarExtras {
  const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const strings = (entry: unknown) => Array.isArray(entry) ? entry.filter((line): line is string => typeof line === "string") : [];
  return { alarms: strings(record.alarms), properties: strings(record.properties) };
}

function eventRange(item: TimeItem, timeZone: string): { start: number; end: number } {
  if (item.allDay) {
    const start = localDayBoundary((item.start ?? item.end)!, timeZone).getTime();
    return { start, end: start + dayMs };
  }
  const start = Date.parse((item.start ?? item.end)!);
  return { start, end: item.start && item.end ? Math.max(start, Date.parse(item.end)) : start };
}

function build(name: string, itemId: string, component: "VEVENT" | "VTODO", ics: string, lastModified: Date, range: { start: number; end: number }, editable: boolean): CalDavResource {
  return { name, itemId, component, ics, etag: `"${digest(ics).slice(0, 32)}"`, lastModified, bytes: Buffer.byteLength(ics), editable, range };
}

function finish(resources: CalDavResource[], truncated: boolean): CalDavCollection {
  resources.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  return { resources, truncated, ctag: digest(resources.map((resource) => `${resource.name} ${resource.etag}`).join("\n")).slice(0, 32) };
}
