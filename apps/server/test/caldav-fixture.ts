import { outcomeThreadFixture } from "../../../packages/messaging/test/fixtures/outcome-thread";
import { caldavResponse } from "../src/routes/caldav";
import { CalDavAuth } from "../src/services/caldav-auth";
import { CalDavService } from "../src/services/caldav-service";
import { child, parseXml, type XmlElement } from "../src/services/caldav-xml";
import { CalendarSyncAccountService } from "../src/services/calendar-sync-account-service";
import { CalendarWriteBack } from "../src/services/calendar-write-back";
import { OutcomeScheduleService } from "../src/services/outcome-schedule-service";
import { OutcomeService } from "../src/services/outcome-service";
import { ScheduleService } from "../src/services/schedule-service";

export const now = new Date("2026-03-08T16:00:00Z");
export const DAV = "DAV:";
export const CALDAV = "urn:ietf:params:xml:ns:caldav";
const NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/"';

export const propfindBody = (...props: string[]) => `<?xml version="1.0"?><D:propfind ${NS}><D:prop>${props.map((prop) => `<${prop}/>`).join("")}</D:prop></D:propfind>`;
export const queryBody = (inner = "", props = "<D:getetag/><C:calendar-data/>") =>
  `<?xml version="1.0"?><C:calendar-query ${NS}><D:prop>${props}</D:prop><C:filter><C:comp-filter name="VCALENDAR">${inner}</C:comp-filter></C:filter></C:calendar-query>`;
export const multigetBody = (hrefs: string[], props = "<D:getetag/><C:calendar-data/>") =>
  `<?xml version="1.0"?><C:calendar-multiget ${NS}><D:prop>${props}</D:prop>${hrefs.map((href) => `<D:href>${href}</D:href>`).join("")}</C:calendar-multiget>`;

export interface DavResponse { href: string; status: string | null; found: Map<string, XmlElement>; missing: string[] }

/** The `D:response` entries of a multistatus body, with found properties by local name. */
export function responsesOf(xml: string): DavResponse[] {
  const root = parseXml(xml, 16 * 1024 * 1024);
  return root.name !== "multistatus" ? [] : root.children.filter((entry) => entry.name === "response").map((entry) => {
    const found = new Map<string, XmlElement>();
    const missing: string[] = [];
    for (const stat of entry.children.filter((node) => node.name === "propstat")) {
      const ok = child(stat, DAV, "status")?.text.includes("200");
      for (const prop of child(stat, DAV, "prop")?.children ?? []) (ok ? found.set(prop.name, prop) : missing.push(prop.name));
    }
    return { href: child(entry, DAV, "href")!.text, status: child(entry, DAV, "status")?.text ?? null, found, missing };
  });
}

/** `clock` is the time every request is made at. Writes use the real clock inside OutcomeGo, so tests that write pass a real one. */
export async function caldavFixture(options: { clock?: Date } = {}) {
  const clock = options.clock ?? now;
  const fixture = await outcomeThreadFixture();
  const { db } = fixture;
  const ownerId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const session = (id: string) => ({ id, token: id, expiresAt: new Date("2099-01-01T00:00:00Z") });
  await db.user.create({ data: { id: ownerId, name: "Fixture", email: `${ownerId}@example.test`, sessions: { create: session(ownerId) } } });
  await db.user.create({ data: { id: otherId, name: "Other", email: `${otherId}@example.test`, sessions: { create: session(otherId) } } });
  await db.outcome.update({ where: { id: fixture.outcome.id }, data: { ownerId } });
  const settings = await db.userTimeZoneSettings.findUnique({ where: { id: "global" } });
  await db.userTimeZoneSettings.upsert({ where: { id: "global" }, create: { override: "UTC" }, update: { override: "UTC" } });

  const schedule = new ScheduleService(db);
  const accounts = new CalendarSyncAccountService(db);
  const service = new CalDavService(db, schedule);
  const auth = new CalDavAuth(accounts);
  const outcomes = new OutcomeService(db, fixture.messaging);
  const writer = new CalendarWriteBack(db, service, outcomes, new OutcomeScheduleService(db, outcomes, fixture.messaging));
  const origin = "https://calendar.example.test";

  async function account(owner: string | null, input: { name?: string; kinds?: string[]; includeTasks?: boolean; writable?: boolean; includeLinks?: boolean } = {}) {
    const created = await accounts.create(owner, { ...input, name: input.name ?? "Mac", kinds: input.kinds ?? ["todo", "goal_due", "work_item", "human_task", "scheduled_once"] } as never, origin);
    return { ...created, authorization: `Basic ${Buffer.from(`${created.username}:${created.password}`).toString("base64")}` };
  }
  type Account = Awaited<ReturnType<typeof account>>;

  /** One CalDAV request. `at` moves the clock, which also decides whether the five-second cache is still warm. */
  async function dav(method: string, path: string, init: { as?: Account | null; body?: string; headers?: Record<string, string>; at?: Date; address?: string } = {}) {
    const url = new URL(path, origin);
    const headers: Record<string, string> = { ...init.headers };
    if (init.as) headers.authorization = init.as.authorization;
    const request = new Request(url, { method, headers, ...(init.body !== undefined ? { body: init.body } : {}) });
    const response = await caldavResponse({ service, auth, find: (id) => accounts.find(id), writer }, request, url, init.address ?? "10.0.0.1", init.at ?? clock);
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
  }

  const cleanup = async () => {
    await db.outcome.deleteMany({ where: { ownerId: { in: [ownerId, otherId] }, id: { not: fixture.outcome.id } } });
    await db.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
    if (settings) await db.userTimeZoneSettings.update({ where: { id: "global" }, data: { override: settings.override } });
    else await db.userTimeZoneSettings.delete({ where: { id: "global" } });
    await fixture.cleanup();
  };
  const todo = (owner: string, title: string, fields: { scheduledAt?: string; dueAt?: string; status?: "open" | "waiting" | "accepted" } = {}) =>
    db.outcome.create({ data: { ownerId: owner, kind: "todo", title, executor: "owner", status: fields.status ?? "open", createdBy: owner,
      ...(fields.scheduledAt ? { scheduledAt: new Date(fields.scheduledAt) } : {}), ...(fields.dueAt ? { dueAt: new Date(fields.dueAt) } : {}) } });
  return { ...fixture, ownerId, otherId, schedule, accounts, service, auth, account, dav, todo, cleanup, origin, outcomes, clock };
}
