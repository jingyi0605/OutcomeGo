import { createHash } from "node:crypto";
import { ApiError } from "@outcomego/contracts";
import { OUTCOME_LIMITS } from "@outcomego/contracts/outcome-view";
import type { PrismaClient } from "@outcomego/db";
import { appendOutcomeEvent, readUserTimeZone, type ActorRef } from "@outcomego/messaging";
import { corsHeaders } from "../http";
import { run } from "../routes/context";
import type { CalDavWriter } from "../routes/caldav";
import { type CalDavAccount, type CalDavCollectionName, type CalDavResource, type CalDavService, resourceKey, toExtras } from "./caldav-service";
import {
  changedFields, hasChanges, parseItemId, planChanges, sameContent, WriteRefused, type ItemRef, type WritePlan,
} from "./calendar-write-plan";
import { localDayBoundary } from "./icalendar";
import { CalendarParseError, parseCalendarObject, timeToInstant, type ParsedCalendarObject } from "./icalendar-parse";
import type { OutcomeScheduleService } from "./outcome-schedule-service";
import type { OutcomeService } from "./outcome-service";
import { mapOutcomeError } from "./outcome-write";

/**
 * Turns what a CalDAV client sends into OutcomeGo's own writes (specs/004.13 design §2.3, §3.3.3). Every change goes
 * through the service the app itself uses, so state rules, side effects and events are the app's, not ours.
 */

const MAX_BODY_BYTES = 128 * 1024;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const iso = (date: Date | null) => date?.toISOString() ?? null;

/** Runs jobs with the same key one after another, so two edits to one item never interleave. */
class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();
  async run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(job);
    this.tails.set(key, next);
    try {
      return await next;
    } finally {
      if (this.tails.get(key) === next) this.tails.delete(key);
    }
  }
}

const conditionNamespace = (condition: string) => condition === "valid-calendar-data" || condition === "valid-calendar-object-resource" ||
  condition === "supported-calendar-component" || condition === "no-uid-conflict" ? "C" : "D";

function refusal(status: number, condition: string, message: string): Response {
  const namespace = conditionNamespace(condition);
  const body = `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><${namespace}:${condition}/>` +
    `<D:responsedescription>${message.replace(/[<>&]/g, "")}</D:responsedescription></D:error>`;
  return new Response(body, { status, headers: { ...corsHeaders, dav: "1, calendar-access", "cache-control": "no-store", "content-type": "application/xml; charset=utf-8" } });
}

const reply = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { ...corsHeaders, dav: "1, calendar-access", "cache-control": "no-store", ...headers } });

/** A failure of a service the app already uses, as the nearest answer a calendar app understands. */
function answerFor(error: unknown): Response | null {
  const mapped = mapOutcomeError(error);
  if (error instanceof WriteRefused) return refusal(error.status, error.condition, error.message);
  if (!(mapped instanceof ApiError)) return null;
  if (mapped.code === "outcome_revision_conflict") return refusal(412, "no-uid-conflict", "This item changed elsewhere. Reload before retrying");
  if (mapped.status === 404) return reply(404);
  if (mapped.status === 409) return refusal(409, "valid-calendar-object-resource", mapped.message);
  if (mapped.status >= 400 && mapped.status < 500) return refusal(403, "valid-calendar-data", mapped.message);
  return null;
}

const etagMatches = (header: string, etag: string) => header.split(",").some((entry) => entry.trim() === "*" || entry.trim().replace(/^W\//, "") === etag);

export class CalendarWriteBack implements CalDavWriter {
  private readonly locks = new KeyedMutex();

  constructor(
    private readonly db: PrismaClient,
    private readonly caldav: Pick<CalDavService, "resource" | "invalidate">,
    private readonly outcomes: Pick<OutcomeService, "create" | "update" | "act">,
    private readonly schedule: Pick<OutcomeScheduleService, "setOutcomeDue" | "setWorkItemSchedule">,
  ) {}

  async put(account: CalDavAccount, collection: CalDavCollectionName, name: string, request: Request, now: Date): Promise<Response> {
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("text/calendar")) return reply(415);
    const text = await request.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return refusal(403, "valid-calendar-data", "The calendar object is too large");
    const timeZone = await readUserTimeZone(this.db);
    let incoming: ParsedCalendarObject;
    try {
      incoming = parseCalendarObject(text, timeZone);
    } catch (error) {
      if (!(error instanceof CalendarParseError)) throw error;
      return refusal(403, error.code === "unsupported_content" ? "valid-calendar-object-resource" : "valid-calendar-data", error.message);
    }
    if (incoming.component !== (collection === "events" ? "VEVENT" : "VTODO")) return refusal(403, "supported-calendar-component", "This calendar holds only " + (collection === "events" ? "events" : "tasks"));

    return this.locks.run(`${account.id}:${name}`, async () => {
      try {
        this.caldav.invalidate();
        const existing = await this.caldav.resource(account, collection, name, now);
        const match = request.headers.get("if-match");
        if (existing ? request.headers.get("if-none-match") === "*" || (match !== null && !etagMatches(match, existing.etag)) : match !== null)
          return reply(412);
        return existing ? await this.update(account, collection, existing, incoming, timeZone, now) : await this.create(account, collection, name, incoming, timeZone, now);
      } catch (error) {
        const answer = answerFor(error);
        if (answer) return answer;
        throw error;
      }
    });
  }

  async delete(account: CalDavAccount, collection: CalDavCollectionName, name: string, request: Request, now: Date): Promise<Response> {
    return this.locks.run(`${account.id}:${name}`, async () => {
      try {
        this.caldav.invalidate();
        const existing = await this.caldav.resource(account, collection, name, now);
        if (!existing) return reply(404);
        const match = request.headers.get("if-match");
        if (match !== null && !etagMatches(match, existing.etag)) return reply(412);
        const ref = parseItemId(existing.itemId);
        if (!ref) return refusal(403, "need-privileges", "This item cannot be removed from a calendar");
        const ownerId = account.userId ?? "local";
        const actor = actorOf(account);
        const requestId = `caldav:${account.id}:${digest(`${existing.itemId}:${existing.etag}:delete`).slice(0, 32)}`;
        let outcomeId = ref.id;
        if (ref.kind === "goal_due") {
          await this.schedule.setOutcomeDue(ref.id, { dueAt: null, clientRequestId: requestId }, actor, { source: "calendar_sync", accountName: account.name });
        } else if (ref.kind === "todo" || ref.kind === "scheduled_once") {
          const row = await this.row(ref.id, ownerId);
          if (ref.kind === "todo" && row.status === "accepted") return refusal(403, "need-privileges", "A finished to-do cannot be removed from a calendar");
          await run(this.outcomes.act(ref.id, { action: "cancel", clientRequestId: requestId, expectedRevision: row.revision }, actor, { ownerId }));
        } else return refusal(403, "need-privileges", "Tasks of a goal cannot be removed from a calendar");
        await this.db.calendarSyncResource.deleteMany({ where: { accountId: account.id, itemId: existing.itemId } });
        await this.audit(account, outcomeId, existing.itemId, "delete", []);
        this.caldav.invalidate();
        return reply(204);
      } catch (error) {
        const answer = answerFor(error);
        if (answer) return answer;
        throw error;
      }
    });
  }

  // --- changing something that is already published ---------------------------------------------------------

  private async update(
    account: CalDavAccount, collection: CalDavCollectionName, existing: CalDavResource, incoming: ParsedCalendarObject, timeZone: string, now: Date,
  ): Promise<Response> {
    const ref = parseItemId(existing.itemId);
    const current = parseCalendarObject(existing.ics, timeZone);
    if (incoming.uid !== current.uid) return refusal(403, "no-uid-conflict", "The UID of an existing item cannot change");
    const plan = ref ? planChanges(ref, incoming.component, current, incoming, timeZone) : null;
    if (plan && hasChanges(plan) && !existing.editable) {
      return refusal(409, "valid-calendar-object-resource", "This item can no longer be changed");
    }
    // Something we do not take (a read-only item, a changed title on a goal) is not an error: the client just gets the real data back.
    if (!ref || !plan) return this.finish(account, collection, existing.name, existing.itemId, incoming, timeZone, now);

    const requestId = `caldav:${account.id}:${digest(`${existing.itemId}:${existing.etag}:${existing.ics.length}:${JSON.stringify(plan)}`).slice(0, 32)}`;
    if (hasChanges(plan)) {
      const outcomeId = await this.apply(account, ref, plan, requestId);
      await this.audit(account, outcomeId, existing.itemId, plan.complete ? "complete" : "update", changedFields(plan));
    }
    return this.finish(account, collection, existing.name, existing.itemId, incoming, timeZone, now);
  }

  /** The Outcome the change belongs to. */
  private async apply(account: CalDavAccount, ref: ItemRef, plan: WritePlan, requestId: string): Promise<string> {
    const ownerId = account.userId ?? "local";
    const actor = actorOf(account);
    const origin = { source: "calendar_sync" as const, accountName: account.name };

    if (ref.kind === "goal_due") {
      if (plan.dueAt !== undefined) await this.schedule.setOutcomeDue(ref.id, { dueAt: iso(plan.dueAt), clientRequestId: requestId }, actor, origin);
      return ref.id;
    }
    if (ref.kind === "work_item" || ref.kind === "human_task") {
      const item = await this.db.outcomeWorkItem.findFirst({ where: { id: ref.id, outcome: { ownerId } }, select: { outcomeId: true } });
      if (!item) throw new ApiError(404, "outcome_not_found", "Task not found");
      await this.schedule.setWorkItemSchedule(item.outcomeId, ref.id, {
        ...(plan.scheduledAt !== undefined ? { scheduledAt: iso(plan.scheduledAt) } : {}),
        ...(plan.dueAt !== undefined ? { dueAt: iso(plan.dueAt) } : {}),
        ...(plan.estimateMinutes !== undefined ? { estimateMinutes: plan.estimateMinutes } : {}),
        clientRequestId: requestId,
      }, actor, origin);
      return item.outcomeId;
    }

    const row = await this.row(ref.id, ownerId);
    let revision = row.revision;
    if (plan.title !== undefined || plan.scheduledAt !== undefined || plan.dueAt !== undefined) {
      await run(this.outcomes.update(ref.id, {
        ...(plan.title !== undefined ? { title: plan.title } : {}),
        ...(plan.scheduledAt !== undefined ? { scheduledAt: iso(plan.scheduledAt) } : {}),
        ...(plan.dueAt !== undefined ? { dueAt: iso(plan.dueAt) } : {}),
        expectedRevision: revision, clientRequestId: requestId,
      }, actor, { ownerId }));
      if (plan.scheduledAt !== undefined || plan.dueAt !== undefined) {
        await this.db.$transaction((tx) => appendOutcomeEvent(tx, "outcome.schedule.changed", ref.id, {
          actor, idempotencyKey: `${requestId}:schedule`,
          payload: {
            target: "outcome",
            ...(plan.scheduledAt !== undefined ? { scheduledAt: iso(plan.scheduledAt) } : {}),
            ...(plan.dueAt !== undefined ? { dueAt: iso(plan.dueAt) } : {}),
            previous: { scheduledAt: iso(row.scheduledAt), dueAt: iso(row.dueAt) }, ...origin,
          },
        }));
      }
      revision = (await this.row(ref.id, ownerId)).revision;
    }
    if (plan.complete) await run(this.outcomes.act(ref.id, { action: "complete", clientRequestId: `${requestId}:complete`, expectedRevision: revision }, actor, { ownerId }));
    return ref.id;
  }

  // --- adding something new ---------------------------------------------------------------------------------

  /** A new calendar object always becomes the owner's own to-do: nothing a calendar sends can start work. */
  private async create(
    account: CalDavAccount, collection: CalDavCollectionName, name: string, incoming: ParsedCalendarObject, timeZone: string, now: Date,
  ): Promise<Response> {
    if (!account.kinds.includes("todo")) return refusal(403, "valid-calendar-object-resource", "This account does not carry to-dos, so it cannot add them");
    if (!incoming.summary) return refusal(403, "valid-calendar-data", "A title is required");
    if (incoming.summary.length > OUTCOME_LIMITS.titleChars) return refusal(403, "valid-calendar-data", `A title is at most ${OUTCOME_LIMITS.titleChars} characters`);
    const at = (time: ParsedCalendarObject["start"]) => time ? timeToInstant(time, timeZone) : null;
    let scheduledAt: Date | null = null;
    let dueAt: Date | null = null;
    if (incoming.component === "VEVENT") {
      if (!incoming.start) return refusal(403, "valid-calendar-data", "An event needs a start");
      // A whole day is a deadline; a time is when it is planned.
      if (incoming.start.type === "date") dueAt = localDayBoundary(incoming.start.date, timeZone);
      else scheduledAt = incoming.start.at;
    } else {
      scheduledAt = at(incoming.start);
      dueAt = at(incoming.due);
    }
    if (scheduledAt && dueAt && scheduledAt.getTime() > dueAt.getTime() && incoming.component === "VTODO") dueAt = scheduledAt;

    const ownerId = account.userId ?? "local";
    const actor = actorOf(account);
    const requestId = `caldav:${account.id}:${digest(`${incoming.uid}:${incoming.summary}:${iso(scheduledAt)}:${iso(dueAt)}`).slice(0, 32)}`;
    const { outcome } = await run(this.outcomes.create({
      kind: "todo", title: incoming.summary, clientRequestId: requestId,
      ...(scheduledAt ? { scheduledAt: scheduledAt.toISOString() } : {}), ...(dueAt ? { dueAt: dueAt.toISOString() } : {}),
    } as never, actor, { ownerId }));
    const itemId = incoming.component === "VEVENT" && !scheduledAt ? `todo:${outcome.id}:due` : `todo:${outcome.id}`;
    // The client keeps the UID it chose, so the item is still the same item to it after the first sync.
    await this.db.$transaction(async (tx) => {
      await tx.calendarSyncResource.deleteMany({ where: { accountId: account.id, clientUid: incoming.uid, NOT: { itemId } } });
      await tx.calendarSyncResource.upsert({
        where: { accountId_itemId: { accountId: account.id, itemId } },
        create: { accountId: account.id, itemId, clientUid: incoming.uid, clientExtras: incoming.extras as never },
        update: { clientUid: incoming.uid, clientExtras: incoming.extras as never },
      });
    });
    if (incoming.completed) await this.completeNew(account, outcome.id, requestId);
    await this.audit(account, outcome.id, itemId, "create", ["title", ...(scheduledAt ? ["scheduledAt"] : []), ...(dueAt ? ["dueAt"] : [])]);
    this.caldav.invalidate();
    const fresh = await this.caldav.resource(account, collection, name, now);
    return fresh && sameContent(parseCalendarObject(fresh.ics, timeZone), incoming) ? reply(201, { etag: fresh.etag }) : reply(201);
  }

  private async completeNew(account: CalDavAccount, outcomeId: string, requestId: string) {
    const ownerId = account.userId ?? "local";
    const row = await this.row(outcomeId, ownerId);
    await run(this.outcomes.act(outcomeId, { action: "complete", clientRequestId: `${requestId}:complete`, expectedRevision: row.revision }, actorOf(account), { ownerId }));
  }

  // --- the common ending ------------------------------------------------------------------------------------

  /** Keeps what the client added, then answers with the ETag only if the client's copy is exactly what is now served. */
  private async finish(
    account: CalDavAccount, collection: CalDavCollectionName, name: string, itemId: string, incoming: ParsedCalendarObject, timeZone: string, now: Date,
  ): Promise<Response> {
    const known = await this.db.calendarSyncResource.findUnique({ where: { accountId_itemId: { accountId: account.id, itemId } } });
    const extras = incoming.extras;
    const had = known ? toExtras(known.clientExtras) : { alarms: [], properties: [] };
    if (JSON.stringify(extras) !== JSON.stringify(had)) {
      if (known) await this.db.calendarSyncResource.update({ where: { id: known.id }, data: { clientExtras: extras as never } });
      else await this.db.calendarSyncResource.create({ data: { accountId: account.id, itemId, clientExtras: extras as never } });
    }
    this.caldav.invalidate();
    const fresh = await this.caldav.resource(account, collection, name, now);
    return fresh && sameContent(parseCalendarObject(fresh.ics, timeZone), incoming) ? reply(204, { etag: fresh.etag }) : reply(204);
  }

  private async row(id: string, ownerId: string) {
    const row = await this.db.outcome.findFirst({ where: { id, ownerId }, select: { revision: true, status: true, scheduledAt: true, dueAt: true } });
    if (!row) throw new ApiError(404, "outcome_not_found", "Outcome not found");
    return row;
  }

  private async audit(account: CalDavAccount, outcomeId: string, itemId: string, action: "create" | "update" | "delete" | "complete", fields: string[]) {
    await this.db.$transaction((tx) => appendOutcomeEvent(tx, "outcome.calendar_sync.write", outcomeId, {
      actor: actorOf(account), payload: { accountId: account.id, accountName: account.name, itemId, action, fields },
    }));
  }
}

const actorOf = (account: CalDavAccount): ActorRef => account.userId ? `user:${account.userId}` : "owner:local";

export { resourceKey };
