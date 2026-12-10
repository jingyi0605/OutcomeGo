import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { parseCalendarObject } from "../src/services/icalendar-parse";
import { calendarFeedWindow, renderCalendarFeed } from "../src/services/icalendar";
import { CALDAV, caldavFixture, DAV, multigetBody, now, propfindBody, queryBody, responsesOf } from "./caldav-fixture";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function seeded() {
  const fixture = await caldavFixture();
  cleanups.push(fixture.cleanup);
  const { db, ownerId, otherId, item } = fixture;
  const planned = await fixture.todo(ownerId, "Plan, review", { scheduledAt: "2026-03-10T09:00:00Z" });
  const deadline = await fixture.todo(ownerId, "Pay rent", { dueAt: "2026-03-12T00:00:00Z" });
  const both = await fixture.todo(ownerId, "Both dates", { scheduledAt: "2026-03-11T09:00:00Z", dueAt: "2026-03-11T17:00:00Z" });
  await fixture.todo(otherId, "Not yours", { scheduledAt: "2026-03-10T10:00:00Z" });
  await fixture.todo(ownerId, "Too far", { scheduledAt: "2027-01-01T10:00:00Z" });
  await db.outcome.update({ where: { id: fixture.outcome.id }, data: { dueAt: new Date("2026-03-15T00:00:00Z") } });
  const work = await item();
  await db.outcomeWorkItem.update({ where: { id: work.id }, data: { scheduledAt: new Date("2026-03-09T10:00:00Z"), estimateMinutes: 60 } });
  const account = await fixture.account(ownerId, { includeTasks: true });
  return { ...fixture, planned, deadline, both, work, mine: account, events: `/caldav/calendars/${account.id}/events/`, tasks: `/caldav/calendars/${account.id}/tasks/` };
}

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV discovery", () => {
  test("redirects the well-known address, answers OPTIONS without a login and asks for credentials otherwise", async () => {
    const { dav, mine } = await seeded();
    const redirect = await dav("GET", "/.well-known/caldav");
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get("location")).toBe("/caldav/");
    const options = await dav("OPTIONS", "/caldav/");
    expect(options.status).toBe(200);
    expect(options.headers.get("dav")).toBe("1, calendar-access");
    expect(options.headers.get("allow")).toBe("OPTIONS, PROPFIND");
    expect((await dav("OPTIONS", `/caldav/calendars/${mine.id}/events/x.ics`)).headers.get("allow")).toContain("PUT");
    const anonymous = await dav("PROPFIND", "/caldav/");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toContain("Basic");
    expect((await dav("PROPFIND", "/caldav/", { as: { ...mine, authorization: "Basic " + Buffer.from(`${mine.username}:wrong`).toString("base64") } })).status).toBe(401);
    expect((await dav("PROPFIND", "/nope", { as: mine })).status).toBe(404);
  });

  test("leads a client from the root to its calendars and reports permissions", async () => {
    const { dav, mine, account, ownerId } = await seeded();
    const root = await dav("PROPFIND", "/caldav/", { as: mine, headers: { depth: "0" }, body: propfindBody("D:current-user-principal", "D:resourcetype", "D:nonsense") });
    expect(root.status).toBe(207);
    const [rootEntry] = responsesOf(root.text);
    expect(rootEntry!.found.get("current-user-principal")!.children[0]!.text).toBe(`/caldav/principals/${mine.id}/`);
    expect(rootEntry!.missing).toEqual(["nonsense"]);

    const principal = responsesOf((await dav("PROPFIND", `/caldav/principals/${mine.id}/`, { as: mine, headers: { depth: "0" }, body: propfindBody("C:calendar-home-set", "D:displayname") })).text)[0]!;
    expect(principal.found.get("calendar-home-set")!.children[0]!.text).toBe(`/caldav/calendars/${mine.id}/`);
    expect(principal.found.get("displayname")!.text).toBe("Mac");

    const home = responsesOf((await dav("PROPFIND", `/caldav/calendars/${mine.id}/`, { as: mine, headers: { depth: "1" }, body: propfindBody("D:resourcetype", "D:displayname", "C:supported-calendar-component-set") })).text);
    expect(home.map((entry) => entry.href)).toEqual([`/caldav/calendars/${mine.id}/`, `/caldav/calendars/${mine.id}/events/`, `/caldav/calendars/${mine.id}/tasks/`]);
    expect(home[1]!.found.get("resourcetype")!.children.map((node) => node.name)).toEqual(["collection", "calendar"]);
    expect(home[1]!.found.get("supported-calendar-component-set")!.children[0]!.attrs.name).toBe("VEVENT");
    expect(home[2]!.found.get("supported-calendar-component-set")!.children[0]!.attrs.name).toBe("VTODO");

    const readOnly = responsesOf((await dav("PROPFIND", `/caldav/calendars/${mine.id}/events/`, { as: mine, headers: { depth: "0" }, body: propfindBody("D:current-user-privilege-set") })).text)[0]!;
    expect(readOnly.found.get("current-user-privilege-set")!.children.map((node) => node.children[0]!.name)).toEqual(["read"]);
    const writable = await account(ownerId, { writable: true });
    const open = responsesOf((await dav("PROPFIND", `/caldav/calendars/${writable.id}/events/`, { as: writable, headers: { depth: "0" }, body: propfindBody("D:current-user-privilege-set") })).text)[0]!;
    expect(open.found.get("current-user-privilege-set")!.children.map((node) => node.children[0]!.name)).toContain("write-content");

    const plain = await account(ownerId);
    expect(responsesOf((await dav("PROPFIND", `/caldav/calendars/${plain.id}/`, { as: plain, headers: { depth: "1" } })).text)).toHaveLength(2);
    expect((await dav("PROPFIND", `/caldav/calendars/${plain.id}/tasks/`, { as: plain })).status).toBe(404);
  });

  test("refuses another account's path, infinite depth and bad XML", async () => {
    const { dav, mine, account, otherId } = await seeded();
    const foreign = await account(otherId, { name: "Theirs" });
    expect((await dav("PROPFIND", `/caldav/calendars/${foreign.id}/events/`, { as: mine })).status).toBe(404);
    expect((await dav("PROPFIND", `/caldav/principals/${foreign.id}/`, { as: mine })).status).toBe(404);
    const infinite = await dav("PROPFIND", "/caldav/", { as: mine, headers: { depth: "infinity" } });
    expect(infinite.status).toBe(403);
    expect(infinite.text).toContain("propfind-finite-depth");
    expect((await dav("PROPFIND", "/caldav/", { as: mine, body: "<broken" })).status).toBe(400);
    expect((await dav("PROPFIND", "/caldav/", { as: mine, body: '<!DOCTYPE a [<!ENTITY x "y">]><D:propfind xmlns:D="DAV:"/>' })).status).toBe(400);
    expect((await dav("MKCALENDAR", `/caldav/calendars/${mine.id}/events/`, { as: mine })).status).toBe(405);
    expect((await dav("PROPPATCH", `/caldav/calendars/${mine.id}/events/`, { as: mine })).status).toBe(405);
  });
});

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("CalDAV reading", () => {
  test("lists the same items as the ICS feed, one resource each, with stable ETags and a changing CTag", async () => {
    const { dav, mine, events, planned, deadline, both, work, outcome, schedule, ownerId, service, db } = await seeded();
    const listing = await dav("PROPFIND", events, { as: mine, headers: { depth: "1" }, body: propfindBody("D:getetag", "D:getcontenttype", "CS:getctag", "D:getcontentlength") });
    const [collection, ...resources] = responsesOf(listing.text);
    const names = resources.map((entry) => decodeURIComponent(entry.href.replace(events, "")).replace(/\.ics$/, "")).sort();
    expect(names).toEqual([
      `goal_due:${outcome.id}`, `todo:${both.id}`, `todo:${both.id}:due`, `todo:${deadline.id}:due`, `todo:${planned.id}`, `work_item:${work.id}`,
    ].sort());
    expect(resources.every((entry) => entry.found.get("getcontenttype")!.text === "text/calendar; charset=utf-8; component=VEVENT")).toBe(true);
    const ctag = collection!.found.get("getctag")!.text;
    expect(ctag).toMatch(/^[0-9a-f]{32}$/);

    // Every UID is the one the ICS feed uses, so a client moving between the two does not see duplicates.
    const { from, to } = calendarFeedWindow(now, "UTC");
    const feed = renderCalendarFeed("x", (await schedule.collect(ownerId, { from, to, kinds: ["todo", "goal_due", "work_item", "human_task", "scheduled_once"] }, now, "UTC")).items, now, false);
    const feedUids = [...feed.matchAll(/^UID:(.*)$/gm)].map((match) => match[1]!).sort();
    const get = async (entry: (typeof resources)[number]) => (await dav("GET", entry.href, { as: mine })).text;
    const davUids = (await Promise.all(resources.map(async (entry) => parseCalendarObject(await get(entry), "UTC").uid))).sort();
    expect(davUids).toEqual(feedUids);

    // Same data and a warm cache or a cold one: same ETags and CTag.
    service.invalidate();
    const again = responsesOf((await dav("PROPFIND", events, { as: mine, headers: { depth: "1" }, body: propfindBody("D:getetag", "CS:getctag") })).text);
    expect(again[0]!.found.get("getctag")!.text).toBe(ctag);
    expect(again.slice(1).map((entry) => entry.found.get("getetag")!.text)).toEqual(resources.map((entry) => entry.found.get("getetag")!.text));

    await db.outcome.update({ where: { id: planned.id }, data: { title: "Plan, review again" } });
    service.invalidate();
    const changed = responsesOf((await dav("PROPFIND", events, { as: mine, headers: { depth: "0" }, body: propfindBody("CS:getctag") })).text);
    expect(changed[0]!.found.get("getctag")!.text).not.toBe(ctag);
  });

  test("serves a resource with its ETag, hides other owners' items and never publishes external events", async () => {
    const { dav, mine, events, planned, ownerId, account } = await seeded();
    const path = `${events}${encodeURIComponent(`todo:${planned.id}`)}.ics`;
    const got = await dav("GET", path, { as: mine });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    const etag = got.headers.get("etag")!;
    expect(etag).toBe(`"${createHash("sha256").update(got.text).digest("hex").slice(0, 32)}"`);
    expect(got.text).toContain("SUMMARY:Plan\\, review");
    expect(got.text).not.toMatch(/DESCRIPTION|URL:|external/i);
    const head = await dav("HEAD", path, { as: mine });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    expect((await dav("GET", `${events}todo%3Anope.ics`, { as: mine })).status).toBe(404);
    expect((await dav("GET", `${events}%E0%A4%A.ics`, { as: mine })).status).toBe(404);
    expect((await dav("GET", events, { as: mine })).status).toBe(405);
    const all = await dav("PROPFIND", events, { as: mine, headers: { depth: "1" } });
    expect(all.text).not.toContain("Not yours");
    expect(all.text).not.toContain("Too far");
    expect(all.text).not.toContain("external_event");
    const linked = await account(ownerId, { includeLinks: true });
    expect((await dav("GET", `/caldav/calendars/${linked.id}/events/${encodeURIComponent(`todo:${planned.id}`)}.ics`, { as: linked })).text).toContain(`URL:outcomego://app/v1/outcomes?id=${planned.id}`);
  });

  test("answers calendar-query by component and time range, and calendar-multiget by href", async () => {
    const { dav, mine, events, tasks, planned, both, deadline } = await seeded();
    const query = (inner: string, path = events) => dav("REPORT", path, { as: mine, headers: { depth: "1" }, body: queryBody(inner) });
    const all = responsesOf((await query('<C:comp-filter name="VEVENT"/>')).text);
    expect(all).toHaveLength(6);
    expect(all.every((entry) => entry.found.get("calendar-data")!.text.includes("BEGIN:VEVENT"))).toBe(true);

    const march10 = responsesOf((await query('<C:comp-filter name="VEVENT"><C:time-range start="20260310T000000Z" end="20260311T000000Z"/></C:comp-filter>')).text);
    expect(march10.map((entry) => decodeURIComponent(entry.href))).toEqual([`${events}todo:${planned.id}.ics`]);
    const allDay = responsesOf((await query('<C:comp-filter name="VEVENT"><C:time-range start="20260312T120000Z" end="20260313T000000Z"/></C:comp-filter>')).text);
    expect(allDay.map((entry) => decodeURIComponent(entry.href))).toEqual([`${events}todo:${deadline.id}:due.ics`]);
    expect(responsesOf((await query('<C:comp-filter name="VTODO"/>')).text)).toEqual([]);
    expect((await dav("REPORT", events, { as: mine, body: queryBody('<C:comp-filter name="VEVENT"><C:time-range start="2026-03-10"/></C:comp-filter>') })).status).toBe(400);

    const names = [`todo:${planned.id}`, `todo:${both.id}:due`].map((id) => `${events}${encodeURIComponent(id)}.ics`);
    const multi = responsesOf((await dav("REPORT", events, { as: mine, body: multigetBody([...names, `${events}missing.ics`, "/elsewhere/other.ics"]) })).text);
    expect(multi.map((entry) => entry.status ?? "ok")).toEqual(["ok", "ok", expect.stringContaining("404"), expect.stringContaining("404")]);
    expect(multi[0]!.found.get("getetag")!.text).toMatch(/^"[0-9a-f]{32}"$/);
    expect((await dav("REPORT", events, { as: mine, body: `<D:sync-collection xmlns:D="DAV:"/>` })).status).toBe(403);
    expect((await dav("REPORT", `/caldav/calendars/${mine.id}/`, { as: mine, body: queryBody("") })).status).toBe(403);
    expect(tasks).toContain("/tasks/");
  });

  test("publishes owner to-dos as VTODO in the task collection and only when enabled", async () => {
    const { dav, mine, tasks, planned, deadline, both, todo, ownerId, service, account } = await seeded();
    const done = await todo(ownerId, "Already done", { scheduledAt: "2026-03-09T09:00:00Z", status: "accepted" });
    service.invalidate();
    const listed = responsesOf((await dav("REPORT", tasks, { as: mine, body: queryBody('<C:comp-filter name="VTODO"/>') })).text);
    const byName = new Map(listed.map((entry) => [decodeURIComponent(entry.href.replace(tasks, "")), entry.found.get("calendar-data")!.text]));
    expect([...byName.keys()].sort()).toEqual([`todo:${both.id}.ics`, `todo:${deadline.id}.ics`, `todo:${done.id}.ics`, `todo:${planned.id}.ics`].sort());
    const parsed = (id: string) => parseCalendarObject(byName.get(`todo:${id}.ics`)!, "UTC");
    expect(parsed(both.id)).toMatchObject({ component: "VTODO", completed: false });
    expect(parsed(both.id).start).toEqual({ type: "instant", at: new Date("2026-03-11T09:00:00Z") });
    expect(parsed(both.id).due).toEqual({ type: "instant", at: new Date("2026-03-11T17:00:00Z") });
    expect(parsed(deadline.id).due).toEqual({ type: "date", date: "2026-03-12" });
    expect(parsed(done.id).completed).toBe(true);
    expect((await dav("REPORT", tasks, { as: mine, body: queryBody('<C:comp-filter name="VEVENT"/>') })).text).not.toContain("<D:response>");
    const plain = await account(ownerId, { kinds: ["todo"] });
    expect((await dav("GET", `/caldav/calendars/${plain.id}/tasks/x.ics`, { as: plain })).status).toBe(404);
  });

  test("writes are refused while the account is read-only", async () => {
    const { dav, mine, events, planned } = await seeded();
    const path = `${events}${encodeURIComponent(`todo:${planned.id}`)}.ics`;
    expect((await dav("PUT", path, { as: mine, body: "x", headers: { "content-type": "text/calendar" } })).status).toBe(403);
    expect((await dav("DELETE", path, { as: mine })).status).toBe(403);
    expect((await dav("PUT", events, { as: mine, body: "x" })).status).toBe(405);
  });

  test("keeps CalDAV working and truncates past the item limit", async () => {
    const { dav, mine, events, ownerId, db } = await seeded();
    await db.outcome.createMany({ data: Array.from({ length: 1001 }, (_, index) => ({ ownerId, kind: "todo" as const, title: `Bulk ${index}`, executor: "owner" as const, status: "open" as const, createdBy: ownerId, scheduledAt: new Date(Date.UTC(2026, 2, 20, 0, index % 60, 0)), id: crypto.randomUUID() })) });
    const response = await dav("PROPFIND", events, { as: mine, headers: { depth: "1" }, body: propfindBody("D:getetag"), at: new Date(now.getTime() + 10_000) });
    expect(response.status).toBe(207);
    expect(response.headers.get("x-outcomego-truncated")).toBe("true");
    expect(responsesOf(response.text)).toHaveLength(1001);
    expect(DAV + CALDAV).toBeTruthy();
  });
});
