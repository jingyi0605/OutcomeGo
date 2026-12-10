import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { renderCalendarFeed } from "../src/services/icalendar";
import { parseCalendarObject } from "../src/services/icalendar-parse";
import { calendarFeedWindow } from "../src/services/icalendar";
import { caldavFixture, queryBody, responsesOf } from "./caldav-fixture";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
const wrap = (...body: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...body, "END:VCALENDAR"].join("\r\n") + "\r\n";
const event = (uid: string, ...lines: string[]) => wrap("BEGIN:VEVENT", `UID:${uid}`, ...lines, "END:VEVENT");
const todoObject = (uid: string, ...lines: string[]) => wrap("BEGIN:VTODO", `UID:${uid}`, ...lines, "END:VTODO");
const CAL = { "content-type": "text/calendar; charset=utf-8" };

/** Writes use OutcomeGo's own clock, so times are relative to the real one. Everything runs in UTC. */
async function setup() {
  const clock = new Date();
  const fixture = await caldavFixture({ clock });
  cleanups.push(fixture.cleanup);
  const day = (days: number, hour = 9) => new Date(Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate() + days, hour, 0, 0));
  const writable = await fixture.account(fixture.ownerId, { name: "Mac", writable: true, includeTasks: true });
  const events = `/caldav/calendars/${writable.id}/events/`;
  const tasks = `/caldav/calendars/${writable.id}/tasks/`;
  const path = (id: string, base = events) => `${base}${encodeURIComponent(id)}.ics`;
  // Tests also change rows directly, which the five-second collection cache cannot see.
  const get = (id: string, base = events) => { fixture.service.invalidate(); return fixture.dav("GET", path(id, base), { as: writable }); };
  /** The resource as served, with its ETag, edited by `edit` and sent back. */
  const edit = async (id: string, change: (ics: string) => string, init: { ifMatch?: string | null; base?: string; as?: typeof writable } = {}) => {
    const base = init.base ?? events;
    fixture.service.invalidate();
    const served = await fixture.dav("GET", path(id, base), { as: init.as ?? writable });
    expect(served.status).toBe(200);
    const etag = served.headers.get("etag")!;
    const ifMatch = init.ifMatch === undefined ? etag : init.ifMatch;
    const response = await fixture.dav("PUT", path(id, base), { as: init.as ?? writable, body: change(served.text), headers: { ...CAL, ...(ifMatch ? { "if-match": ifMatch } : {}) } });
    return { response, etag, served: served.text };
  };
  const eventsOf = (topic: string, outcomeId: string) => fixture.db.event.findMany({ where: { topic, entityId: outcomeId }, orderBy: { sequence: "asc" } });
  return { ...fixture, clock, day, writable, events, tasks, path, get, edit, eventsOf };
}

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV write-back: changing time and title", () => {
  test("moving and renaming a to-do changes the to-do, audits it, and answers with the new ETag", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString() });
    const id = `todo:${planned.id}`;
    const target = t.day(3, 14);
    const { response, etag } = await t.edit(id, (ics) => ics.replace(`DTSTART:${stamp(t.day(2))}`, `DTSTART:${stamp(target)}`).replace("SUMMARY:Plan", "SUMMARY:Plan B"));
    expect(response.status).toBe(204);
    const row = await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } });
    expect(row.title).toBe("Plan B");
    expect(row.scheduledAt!.toISOString()).toBe(target.toISOString());
    expect(row.revision).toBeGreaterThan(planned.revision);
    const after = await t.get(id);
    expect(response.headers.get("etag")).toBe(after.headers.get("etag")!);
    expect(response.headers.get("etag")).not.toBe(etag);

    const [schedule] = await t.eventsOf("outcome.schedule.changed", planned.id);
    expect(schedule!.payload).toMatchObject({ actorId: `user:${t.ownerId}`, payload: { target: "outcome", source: "calendar_sync", accountName: "Mac", scheduledAt: target.toISOString(), previous: { scheduledAt: t.day(2).toISOString() } } });
    const [audit] = await t.eventsOf("outcome.calendar_sync.write", planned.id);
    expect(audit!.payload).toMatchObject({ payload: { accountId: t.writable.id, accountName: "Mac", itemId: id, action: "update", fields: ["title", "scheduledAt"] } });
    expect(JSON.stringify(audit!.payload)).not.toContain(t.writable.password);
  });

  test("sending back exactly what was served changes nothing and keeps the ETag", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString() });
    const before = await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } });
    const { response, etag } = await t.edit(`todo:${planned.id}`, (ics) => ics);
    expect(response.status).toBe(204);
    expect(response.headers.get("etag")).toBe(etag);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).revision).toBe(before.revision);
    expect(await t.eventsOf("outcome.calendar_sync.write", planned.id)).toHaveLength(0);
    expect(await t.eventsOf("outcome.schedule.changed", planned.id)).toHaveLength(0);
  });

  test("a stale ETag is refused with nothing changed, and two edits on one ETag cannot both win", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString() });
    const id = `todo:${planned.id}`;
    const stale = await t.edit(id, (ics) => ics.replace("SUMMARY:Plan", "SUMMARY:Stale"), { ifMatch: '"0000"' });
    expect(stale.response.status).toBe(412);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).title).toBe("Plan");
    const served = await t.get(id);
    const send = (title: string) => t.dav("PUT", t.path(id), { as: t.writable, body: served.text.replace("SUMMARY:Plan", `SUMMARY:${title}`), headers: { ...CAL, "if-match": served.headers.get("etag")! } });
    const results = await Promise.all([send("First"), send("Second")]);
    expect(results.map((result) => result.status).sort()).toEqual([204, 412]);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).title).toBe(results[0]!.status === 204 ? "First" : "Second");
    expect((await t.dav("PUT", t.path(id), { as: t.writable, body: served.text, headers: { ...CAL, "if-none-match": "*" } })).status).toBe(412);
  });

  test("a goal's deadline moves but its title is not changed; a closed goal refuses", async () => {
    const t = await setup();
    await t.db.outcome.update({ where: { id: t.outcome.id }, data: { dueAt: t.day(5, 10) } });
    const id = `goal_due:${t.outcome.id}`;
    const target = t.day(6, 10);
    const { response } = await t.edit(id, (ics) => ics.replace(`DTSTART:${stamp(t.day(5, 10))}`, `DTSTART:${stamp(target)}`).replace(/SUMMARY:.*\r\n/, "SUMMARY:Renamed\r\n"));
    expect(response.status).toBe(204);
    expect(response.headers.get("etag")).toBeNull();
    const goal = await t.db.outcome.findUniqueOrThrow({ where: { id: t.outcome.id } });
    expect(goal.dueAt!.toISOString()).toBe(target.toISOString());
    expect(goal.title).toBe("Compare backup approaches");
    const [event] = await t.eventsOf("outcome.schedule.changed", t.outcome.id);
    expect(event!.payload).toMatchObject({ payload: { target: "outcome", source: "calendar_sync", accountName: "Mac", dueAt: target.toISOString() } });
    await t.db.outcome.update({ where: { id: t.outcome.id }, data: { acceptedAt: new Date(), status: "accepted" } });
    const refused = await t.edit(id, (ics) => ics.replace(`DTSTART:${stamp(target)}`, `DTSTART:${stamp(t.day(8, 10))}`));
    expect(refused.response.status).toBe(409);
  });

  test("a bot task moves only while it has not started; its length becomes its estimate", async () => {
    const t = await setup();
    const work = await t.item();
    await t.db.outcomeWorkItem.update({ where: { id: work.id }, data: { scheduledAt: t.day(2), estimateMinutes: 60, dueAt: t.day(4) } });
    const id = `work_item:${work.id}`;
    const target = t.day(3, 11);
    const moved = await t.edit(id, (ics) => ics.replace(`DTSTART:${stamp(t.day(2))}`, `DTSTART:${stamp(target)}`).replace(`DTEND:${stamp(t.day(2, 10))}`, `DTEND:${stamp(new Date(target.getTime() + 90 * 60_000))}`));
    expect(moved.response.status).toBe(204);
    const row = await t.db.outcomeWorkItem.findUniqueOrThrow({ where: { id: work.id } });
    expect([row.scheduledAt!.toISOString(), row.estimateMinutes]).toEqual([target.toISOString(), 90]);
    const [event] = await t.eventsOf("outcome.schedule.changed", t.outcome.id);
    expect(event!.payload).toMatchObject({ payload: { target: "work_item", workItemId: work.id, source: "calendar_sync", accountName: "Mac" } });

    // The bot task's deadline is not the owner's to move from here.
    const due = await t.edit(`${id}:due`, (ics) => ics.replace(/DTSTART:\d+T\d+Z/, `DTSTART:${stamp(t.day(9))}`));
    expect(due.response.status).toBe(409);
    expect((await t.db.outcomeWorkItem.findUniqueOrThrow({ where: { id: work.id } })).dueAt!.toISOString()).toBe(t.day(4).toISOString());

    await t.db.outcomeWorkItem.update({ where: { id: work.id }, data: { startedAt: new Date(), status: "running" } });
    const started = await t.edit(id, (ics) => ics.replace(`DTSTART:${stamp(target)}`, `DTSTART:${stamp(t.day(7))}`));
    expect([200, 204].includes(started.response.status)).toBe(false);
  });

  test("a deadline item takes a date as the local midnight, and a timed to-do made all-day is planned at midnight", async () => {
    const t = await setup();
    const deadline = await t.todo(t.ownerId, "Pay rent", { dueAt: t.day(4, 0).toISOString() });
    const date = (days: number) => stamp(t.day(days, 0)).slice(0, 8);
    const moved = await t.edit(`todo:${deadline.id}:due`, (ics) => ics.replace(`DTSTART;VALUE=DATE:${date(4)}`, `DTSTART;VALUE=DATE:${date(6)}`));
    expect(moved.response.status).toBe(204);
    expect(moved.response.headers.get("etag")).toBeTruthy();
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: deadline.id } })).dueAt!.toISOString()).toBe(t.day(6, 0).toISOString());

    const timed = await t.todo(t.ownerId, "Call", { scheduledAt: t.day(3).toISOString() });
    const dated = await t.edit(`todo:${timed.id}`, (ics) => ics.replace(`DTSTART:${stamp(t.day(3))}`, `DTSTART;VALUE=DATE:${date(3)}`));
    expect(dated.response.status).toBe(204);
    expect(dated.response.headers.get("etag")).toBeNull();
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: timed.id } })).scheduledAt!.toISOString()).toBe(t.day(3, 0).toISOString());
  });

  test("a single-time schedule is renamed and moved, and a finished to-do cannot be", async () => {
    const t = await setup();
    const once = await t.db.outcome.create({ data: { ownerId: t.ownerId, kind: "scheduled_once", botId: t.bot.id, title: "Backup", description: "Run the backup", status: "scheduled", createdBy: t.ownerId, scheduledAt: t.day(2) } });
    const target = t.day(3, 20);
    const renamed = await t.edit(`scheduled_once:${once.id}`, (ics) => ics.replace("SUMMARY:Backup", "SUMMARY:Backup now").replace(`DTSTART:${stamp(t.day(2))}`, `DTSTART:${stamp(target)}`));
    expect(renamed.response.status).toBe(204);
    const row = await t.db.outcome.findUniqueOrThrow({ where: { id: once.id } });
    expect([row.title, row.scheduledAt!.toISOString()]).toEqual(["Backup now", target.toISOString()]);
    const past = await t.edit(`scheduled_once:${once.id}`, (ics) => ics.replace(`DTSTART:${stamp(target)}`, "DTSTART:20200101T000000Z"));
    expect(past.response.status).toBe(403);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: once.id } })).scheduledAt!.toISOString()).toBe(target.toISOString());

    const done = await t.todo(t.ownerId, "Done", { scheduledAt: t.day(2).toISOString(), status: "accepted" });
    const tooLate = await t.edit(`todo:${done.id}`, (ics) => ics.replace("SUMMARY:Done", "SUMMARY:Undone"));
    expect(tooLate.response.status).toBe(409);
  });

  test("things that cannot be applied are refused in a way a calendar app understands", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString() });
    const id = `todo:${planned.id}`;
    const put = (body: string, headers: Record<string, string> = CAL, path = t.path(id)) => t.dav("PUT", path, { as: t.writable, body, headers });
    const served = (await t.get(id)).text;
    expect((await put(served, { "content-type": "text/plain" })).status).toBe(415);
    expect((await put("not a calendar")).status).toBe(403);
    expect((await put(served.replace("BEGIN:VEVENT", "BEGIN:VEVENT\r\nRRULE:FREQ=DAILY"))).text).toContain("valid-calendar-object-resource");
    expect((await put(todoObject("x", "SUMMARY:No"))).text).toContain("supported-calendar-component");
    expect((await put(served.replace(/UID:.*\r\n/, "UID:someone-else\r\n"))).text).toContain("no-uid-conflict");
    expect((await put(served.replace("SUMMARY:Plan", "SUMMARY:   "))).status).toBe(403);
    expect((await put(served.replace(`DTSTART:${stamp(t.day(2))}`, "DTSTART;TZID=Nowhere/Land:20260310T090000"))).status).toBe(403);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).title).toBe("Plan");
    expect((await t.dav("PUT", `${t.events}x.ics`, { as: t.writable, body: served, headers: { ...CAL, "if-match": '"nope"' } })).status).toBe(412);
  });
});

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV write-back: new events", () => {
  test("a new event becomes the owner's own to-do and keeps the UID the client chose", async () => {
    const t = await setup();
    const before = await t.db.outcome.count({ where: { ownerId: t.ownerId } });
    const turnsBefore = await t.db.run.count();
    const body = event("client-uid-1", `DTSTART:${stamp(t.day(2))}`, `DTEND:${stamp(t.day(2, 10))}`, "SUMMARY:Dentist", "LOCATION:Main street", "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "END:VALARM");
    const created = await t.dav("PUT", `${t.events}client-uid-1.ics`, { as: t.writable, body, headers: { ...CAL, "if-none-match": "*" } });
    expect(created.status).toBe(201);
    expect(created.headers.get("etag")).toBeNull();
    const rows = await t.db.outcome.findMany({ where: { ownerId: t.ownerId, title: "Dentist" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "todo", executor: "owner", status: "open", botId: null });
    expect(rows[0]!.scheduledAt!.toISOString()).toBe(t.day(2).toISOString());
    expect(await t.db.outcome.count({ where: { ownerId: t.ownerId } })).toBe(before + 1);
    expect(await t.db.run.count()).toBe(turnsBefore);
    expect(rows[0]!.description).toBe("");

    const served = await t.dav("GET", `${t.events}client-uid-1.ics`, { as: t.writable });
    expect(served.status).toBe(200);
    const parsed = parseCalendarObject(served.text, "UTC");
    expect(parsed).toMatchObject({ uid: "client-uid-1", summary: "Dentist" });
    expect(parsed.extras.properties).toEqual(["LOCATION:Main street"]);
    expect(parsed.extras.alarms).toHaveLength(1);
    const [audit] = await t.eventsOf("outcome.calendar_sync.write", rows[0]!.id);
    expect(audit!.payload).toMatchObject({ payload: { action: "create", itemId: `todo:${rows[0]!.id}`, accountName: "Mac" } });

    // A second attempt with the same UID does not make another to-do.
    expect((await t.dav("PUT", `${t.events}client-uid-1.ics`, { as: t.writable, body, headers: { ...CAL, "if-none-match": "*" } })).status).toBe(412);
    expect((await t.dav("PUT", `${t.events}client-uid-1.ics`, { as: t.writable, body: served.text, headers: CAL })).status).toBe(204);
    expect(await t.db.outcome.count({ where: { ownerId: t.ownerId, title: "Dentist" } })).toBe(1);
  });

  test("a whole-day event is a deadline, and what the client added stays with this account only", async () => {
    const t = await setup();
    const other = await t.account(t.ownerId, { name: "Phone", writable: true });
    const day = stamp(t.day(4, 0)).slice(0, 8);
    const created = await t.dav("PUT", `${t.events}allday.ics`, { as: t.writable, headers: CAL, body: event("allday", `DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${stamp(t.day(5, 0)).slice(0, 8)}`, "SUMMARY:Rent", "DESCRIPTION:secret note", "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT1H", "END:VALARM") });
    expect(created.status).toBe(201);
    const row = await t.db.outcome.findFirstOrThrow({ where: { ownerId: t.ownerId, title: "Rent" } });
    expect([row.dueAt!.toISOString(), row.scheduledAt]).toEqual([t.day(4, 0).toISOString(), null]);
    expect(row.description).toBe("");
    expect(JSON.stringify(row)).not.toMatch(/secret note|VALARM/);

    expect((await t.dav("GET", `${t.events}allday.ics`, { as: t.writable })).text).toContain("DESCRIPTION:secret note");
    const phone = `/caldav/calendars/${other.id}/events/${encodeURIComponent(`todo:${row.id}:due`)}.ics`;
    const seen = await t.dav("GET", phone, { as: other });
    expect(seen.status).toBe(200);
    expect(seen.text).not.toMatch(/secret note|VALARM/);
    const { from, to } = calendarFeedWindow(t.clock, "UTC");
    const feed = renderCalendarFeed("x", (await t.schedule.collect(t.ownerId, { from, to, kinds: ["todo"] }, t.clock, "UTC")).items, t.clock, false);
    expect(feed).toContain("SUMMARY:Rent");
    expect(feed).not.toMatch(/secret note|VALARM/);
    expect(JSON.stringify((await t.eventsOf("outcome.calendar_sync.write", row.id)).map((event) => event.payload))).not.toMatch(/secret note|VALARM/);

    // Revoking the account takes what it remembered with it.
    expect(await t.db.calendarSyncResource.count({ where: { accountId: t.writable.id } })).toBe(1);
    await t.accounts.revoke(t.ownerId, t.writable.id);
    expect(await t.db.calendarSyncResource.count({ where: { accountId: t.writable.id } })).toBe(0);
  });

  test("a new task in the task collection takes its dates and may arrive already done", async () => {
    const t = await setup();
    const created = await t.dav("PUT", `${t.tasks}reminder.ics`, { as: t.writable, headers: CAL, body: todoObject("reminder", "SUMMARY:Send report", `DTSTART:${stamp(t.day(2))}`, `DUE:${stamp(t.day(3))}`) });
    expect(created.status).toBe(201);
    const row = await t.db.outcome.findFirstOrThrow({ where: { ownerId: t.ownerId, title: "Send report" } });
    expect([row.scheduledAt!.toISOString(), row.dueAt!.toISOString()]).toEqual([t.day(2).toISOString(), t.day(3).toISOString()]);
    expect((await t.dav("GET", `${t.tasks}reminder.ics`, { as: t.writable })).status).toBe(200);
    await t.dav("PUT", `${t.tasks}finished.ics`, { as: t.writable, headers: CAL, body: todoObject("finished", "SUMMARY:Old task", `DUE:${stamp(t.day(1))}`, "STATUS:COMPLETED") });
    expect((await t.db.outcome.findFirstOrThrow({ where: { ownerId: t.ownerId, title: "Old task" } })).status).toBe("accepted");
  });

  test("anything that would start work or is not understood creates nothing", async () => {
    const t = await setup();
    const before = await t.db.outcome.count({ where: { ownerId: t.ownerId } });
    const put = (base: string, uid: string, ...lines: string[]) => t.dav("PUT", `${base}${uid}.ics`, { as: t.writable, headers: CAL, body: base === t.events ? event(uid, ...lines) : todoObject(uid, ...lines) });
    for (const response of [
      await put(t.events, "a", "SUMMARY:Weekly", `DTSTART:${stamp(t.day(2))}`, "RRULE:FREQ=WEEKLY"),
      await put(t.events, "b", "SUMMARY:Invite", `DTSTART:${stamp(t.day(2))}`, "ATTENDEE:mailto:a@example.test"),
      await put(t.events, "c", "SUMMARY:No start"),
      await put(t.events, "d", `DTSTART:${stamp(t.day(2))}`),
      await put(t.events, "e", "SUMMARY:x", `DTSTART;TZID=Mars/Base:${stamp(t.day(2)).replace(/Z$/, "")}`),
      await put(t.events, "f", `SUMMARY:${"y".repeat(5000)}`, `DTSTART:${stamp(t.day(2))}`),
    ].entries()) expect([response[0], response[1].status]).toEqual([response[0], 403]);
    expect(await t.db.outcome.count({ where: { ownerId: t.ownerId } })).toBe(before);

    const noTodos = await t.account(t.ownerId, { kinds: ["goal_due"], writable: true });
    const refused = await t.dav("PUT", `/caldav/calendars/${noTodos.id}/events/g.ics`, { as: noTodos, headers: CAL, body: event("g", "SUMMARY:Nope", `DTSTART:${stamp(t.day(2))}`) });
    expect(refused.status).toBe(403);
    expect(await t.db.outcome.count({ where: { ownerId: t.ownerId } })).toBe(before);
  });
});

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV write-back: deleting and completing", () => {
  test("deleting a to-do cancels it and it can be restored; a finished one is not removed", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString(), dueAt: t.day(3).toISOString() });
    const id = `todo:${planned.id}`;
    const served = await t.get(id);
    expect((await t.dav("DELETE", t.path(id), { as: t.writable, headers: { "if-match": '"stale"' } })).status).toBe(412);
    expect((await t.dav("DELETE", t.path(id), { as: t.writable, headers: { "if-match": served.headers.get("etag")! } })).status).toBe(204);
    const row = await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } });
    expect(row.status).toBe("cancelled");
    expect((await t.get(id)).status).toBe(404);
    expect((await t.get(`${id}:due`)).status).toBe(404);
    expect((await t.dav("DELETE", t.path(id), { as: t.writable })).status).toBe(404);
    const [audit] = await t.eventsOf("outcome.calendar_sync.write", planned.id);
    expect(audit!.payload).toMatchObject({ payload: { action: "delete", itemId: id } });
    await Effect.runPromise(t.outcomes.act(planned.id, { action: "restore", clientRequestId: `restore-${crypto.randomUUID()}` }, `user:${t.ownerId}`, { ownerId: t.ownerId }));
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).status).toBe("open");
    expect((await t.get(id)).status).toBe(200);

    const done = await t.todo(t.ownerId, "Done", { scheduledAt: t.day(2).toISOString(), status: "accepted" });
    expect((await t.dav("DELETE", t.path(`todo:${done.id}`), { as: t.writable })).status).toBe(403);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: done.id } })).status).toBe("accepted");
  });

  test("deleting a single-time schedule cancels it and deleting a goal deadline only clears the date", async () => {
    const t = await setup();
    const once = await t.db.outcome.create({ data: { ownerId: t.ownerId, kind: "scheduled_once", botId: t.bot.id, title: "Backup", description: "Run", status: "scheduled", createdBy: t.ownerId, scheduledAt: t.day(2) } });
    expect((await t.dav("DELETE", t.path(`scheduled_once:${once.id}`), { as: t.writable })).status).toBe(204);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: once.id } })).status).toBe("cancelled");

    await t.db.outcome.update({ where: { id: t.outcome.id }, data: { dueAt: t.day(5) } });
    expect((await t.dav("DELETE", t.path(`goal_due:${t.outcome.id}`), { as: t.writable })).status).toBe(204);
    const goal = await t.db.outcome.findUniqueOrThrow({ where: { id: t.outcome.id } });
    expect([goal.dueAt, goal.status]).toEqual([null, "approved"]);
  });

  test("tasks of a goal and read-only items cannot be removed from a calendar", async () => {
    const t = await setup();
    const work = await t.item();
    await t.db.outcomeWorkItem.update({ where: { id: work.id }, data: { scheduledAt: t.day(2), dueAt: t.day(3) } });
    for (const id of [`work_item:${work.id}`, `work_item:${work.id}:due`]) {
      expect((await t.dav("DELETE", t.path(id), { as: t.writable })).status).toBe(403);
    }
    const human = await t.db.outcomeWorkItem.create({ data: { outcomeId: t.outcome.id, contractRevisionId: t.revision.id, botId: t.bot.id, executorType: "human", title: "Visit", instructions: "Go", status: "ready", ordinal: 9, scheduledAt: t.day(2) } });
    expect((await t.dav("DELETE", t.path(`human_task:${human.id}`), { as: t.writable })).status).toBe(403);
    expect(await t.db.outcomeWorkItem.count({ where: { id: { in: [work.id, human.id] } } })).toBe(2);
    expect(await t.eventsOf("outcome.calendar_sync.write", t.outcome.id)).toHaveLength(0);
    const hidden = await t.dav("DELETE", `${t.events}missing.ics`, { as: t.writable });
    expect(hidden.status).toBe(404);
  });

  test("ticking a task done completes the to-do; unticking and ticking a bot task do nothing", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString() });
    const id = `todo:${planned.id}`;
    const done = await t.edit(id, (ics) => ics.replace("STATUS:NEEDS-ACTION", "STATUS:COMPLETED"), { base: t.tasks });
    expect(done.response.status).toBe(204);
    const row = await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } });
    expect([row.status, row.acceptedAt === null]).toEqual(["accepted", false]);
    const [audit] = await t.eventsOf("outcome.calendar_sync.write", planned.id);
    expect(audit!.payload).toMatchObject({ payload: { action: "complete", fields: ["complete"] } });

    const reopened = await t.edit(id, (ics) => ics.replace("STATUS:COMPLETED", "STATUS:NEEDS-ACTION").replace(/COMPLETED:.*\r\n/, "").replace(/PERCENT-COMPLETE:.*\r\n/, ""), { base: t.tasks });
    expect(reopened.response.status).toBe(204);
    expect(reopened.response.headers.get("etag")).toBeNull();
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } })).status).toBe("accepted");

    // Completion on a calendar event is only a status word and is not taken.
    const other = await t.todo(t.ownerId, "Other", { scheduledAt: t.day(2).toISOString() });
    const ticked = await t.edit(`todo:${other.id}`, (ics) => ics.replace("END:VEVENT", "STATUS:COMPLETED\r\nEND:VEVENT"));
    expect(ticked.response.status).toBe(204);
    expect((await t.db.outcome.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("open");
  });

  test("a task in the task collection moves, clears a date and renames", async () => {
    const t = await setup();
    const planned = await t.todo(t.ownerId, "Plan", { scheduledAt: t.day(2).toISOString(), dueAt: t.day(3).toISOString() });
    const edited = await t.edit(`todo:${planned.id}`, (ics) => ics.replace(`DUE:${stamp(t.day(3))}`, `DUE:${stamp(t.day(4))}`).replace(/DTSTART:.*\r\n/, "").replace("SUMMARY:Plan", "SUMMARY:Plan v2"), { base: t.tasks });
    expect(edited.response.status).toBe(204);
    const row = await t.db.outcome.findUniqueOrThrow({ where: { id: planned.id } });
    expect([row.title, row.scheduledAt, row.dueAt!.toISOString()]).toEqual(["Plan v2", null, t.day(4).toISOString()]);
    const listed = responsesOf((await t.dav("REPORT", t.tasks, { as: t.writable, body: queryBody('<C:comp-filter name="VTODO"/>') })).text);
    expect(listed).toHaveLength(1);
  });
});

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV write-back: leftovers", () => {
  test("what a client added to items that are gone is forgotten after a while, and what is still there is kept", async () => {
    const t = await setup();
    const kept = await t.todo(t.ownerId, "Kept", { scheduledAt: t.day(2).toISOString() });
    const cancelled = await t.todo(t.ownerId, "Cancelled", { scheduledAt: t.day(2).toISOString() });
    await t.db.outcome.update({ where: { id: cancelled.id }, data: { status: "cancelled" } });
    const old = new Date(t.clock.getTime() - 40 * 24 * 60 * 60_000);
    const row = (itemId: string, updatedAt: Date) => t.db.calendarSyncResource.create({ data: { accountId: t.writable.id, itemId, clientExtras: {}, updatedAt } });
    await row(`todo:${kept.id}`, old);
    await row(`todo:${cancelled.id}`, old);
    await row(`todo:${crypto.randomUUID()}`, old);
    await row(`todo:${cancelled.id}:due`, t.clock);
    expect(await t.accounts.pruneResources(t.clock)).toBe(2);
    const left = (await t.db.calendarSyncResource.findMany({ where: { accountId: t.writable.id } })).map((entry) => entry.itemId).sort();
    expect(left).toEqual([`todo:${cancelled.id}:due`, `todo:${kept.id}`].sort());
  });
});
