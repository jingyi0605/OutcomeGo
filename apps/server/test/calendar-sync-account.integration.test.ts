import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { outcomeThreadFixture } from "../../../packages/messaging/test/fixtures/outcome-thread";
import type { RouteContext } from "../src/routes/context";
import { createCalendarSyncAccountRoutes } from "../src/routes/calendar-sync-accounts";
import { CalendarFeedService } from "../src/services/calendar-feed-service";
import { CalendarSyncAccountService, isInsecureTransport } from "../src/services/calendar-sync-account-service";
import { ScheduleService } from "../src/services/schedule-service";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("only plain http to a public address is flagged as insecure", () => {
  for (const origin of ["https://calendar.example.test", "http://localhost:8787", "http://127.0.0.1:8787", "http://10.1.2.3", "http://172.16.0.9",
    "http://172.31.255.1", "http://192.168.1.5", "http://169.254.1.1", "http://nas.local", "http://[::1]:8787", "http://[fd12::1]"]) expect(isInsecureTransport(origin)).toBe(false);
  for (const origin of ["http://calendar.example.test", "http://8.8.8.8", "http://172.32.0.1", "http://192.169.1.1", "not a url"]) expect(isInsecureTransport(origin)).toBe(true);
});

async function setup() {
  const fixture = await outcomeThreadFixture();
  const { db } = fixture;
  const ownerId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const session = (id: string) => ({ id, token: id, expiresAt: new Date("2099-01-01T00:00:00Z") });
  await db.user.create({ data: { id: ownerId, name: "Fixture", email: `${ownerId}@example.test`, sessions: { create: session(ownerId) } } });
  await db.user.create({ data: { id: otherId, name: "Other", email: `${otherId}@example.test`, sessions: { create: session(otherId) } } });
  const accounts = new CalendarSyncAccountService(db);
  const route = createCalendarSyncAccountRoutes(accounts, new CalendarFeedService(db, new ScheduleService(db)));
  const call = (path: string, method: string, sessionId: string | null, body?: unknown, headers?: Record<string, string>) => {
    const url = new URL(path, "http://127.0.0.1:8787");
    const request = new Request(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return route({ path: url.pathname, url, request, authenticatedSessionId: sessionId, authMode: "required" } as RouteContext);
  };
  cleanups.push(fixture.cleanup, async () => {
    await db.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  });
  return { ...fixture, ownerId, otherId, accounts, call };
}

describe.skipIf(!process.env.OUTCOMEGO_TEST_DATABASE_URL)("calendar sync accounts", () => {
  test("creates once, keeps only a hash, scopes management to the owner and never lists the password", async () => {
    const { db, ownerId, otherId, call } = await setup();
    const root = "/api/calendar/sync-accounts";
    await expect(call(root, "GET", null)).rejects.toMatchObject({ status: 401 });
    for (const body of [{}, { name: "", kinds: ["todo"] }, { name: "x", kinds: [] }, { name: "x", kinds: ["external_event"] }, { name: "x", kinds: ["todo"], writable: "yes" }, { name: "x".repeat(81), kinds: ["todo"] }])
      await expect(call(root, "POST", ownerId, body)).rejects.toMatchObject({ status: 400 });

    const created = await call(root, "POST", ownerId, { name: " Phone ", kinds: ["todo", "todo", "goal_due"] }, { "x-forwarded-host": "cal.example.test", "x-forwarded-proto": "https" });
    expect(created?.status).toBe(201);
    expect(created?.headers.get("cache-control")).toBe("no-store");
    const body = await created!.json();
    expect(body).toMatchObject({ name: "Phone", kinds: ["todo", "goal_due"], includeTasks: false, writable: false, includeLinks: false,
      serverUrl: "https://cal.example.test/caldav/", insecureTransport: false });
    expect(body.username).toMatch(/^[\w-]{22}$/);
    expect(body.password).toMatch(/^[\w-]{43}$/);
    const stored = await db.calendarSyncAccount.findUniqueOrThrow({ where: { id: body.id } });
    expect(stored.secretHash).toBe(createHash("sha256").update(body.password).digest("hex"));
    expect(JSON.stringify(stored)).not.toContain(body.password);

    const listed = await (await call(root, "GET", ownerId))!.json();
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toMatch(/password|secret|username/);
    expect(await (await call(root, "GET", otherId))!.json()).toEqual({ items: [] });
    for (const attempt of [() => call(`${root}/${body.id}`, "DELETE", otherId), () => call(`${root}/${body.id}/rotate`, "POST", otherId), () => call(`${root}/${body.id}`, "PATCH", otherId, { writable: true })])
      await expect(attempt()).rejects.toMatchObject({ status: 404 });
    await expect(call(`${root}/not-a-uuid`, "DELETE", ownerId)).rejects.toMatchObject({ status: 400 });
    const http = await (await call(root, "POST", ownerId, { name: "Plain", kinds: ["todo"] }, { "x-forwarded-host": "calendar.example.test", "x-forwarded-proto": "http" }))!.json();
    expect(http.insecureTransport).toBe(true);
  });

  test("updates settings, rotates the password in place and revokes with the client's additions", async () => {
    const { db, ownerId, accounts, call } = await setup();
    const root = "/api/calendar/sync-accounts";
    const body = await (await call(root, "POST", ownerId, { name: "Mac", kinds: ["todo"] }))!.json();
    await expect(call(`${root}/${body.id}`, "PATCH", ownerId, {})).rejects.toMatchObject({ status: 400 });
    const patched = await (await call(`${root}/${body.id}`, "PATCH", ownerId, { writable: true, includeTasks: true, kinds: ["todo", "scheduled_once"], name: "Mac mini" }))!.json();
    expect(patched).toMatchObject({ name: "Mac mini", writable: true, includeTasks: true, kinds: ["todo", "scheduled_once"] });
    expect(patched.password).toBeUndefined();

    const now = new Date();
    expect((await accounts.authenticate(body.username, body.password, now))?.id).toBe(body.id);
    await db.calendarSyncResource.create({ data: { accountId: body.id, itemId: "todo:a", clientExtras: { alarms: [] } } });
    const rotated = await (await call(`${root}/${body.id}/rotate`, "POST", ownerId))!.json();
    expect(rotated).toMatchObject({ id: body.id, username: body.username, name: "Mac mini", writable: true });
    expect(rotated.password).not.toBe(body.password);
    expect(await accounts.authenticate(body.username, body.password, now)).toBeNull();
    expect((await accounts.authenticate(body.username, rotated.password, now))?.id).toBe(body.id);
    expect(await db.calendarSyncResource.count({ where: { accountId: body.id } })).toBe(1);

    expect((await call(`${root}/${body.id}`, "DELETE", ownerId))?.status).toBe(204);
    expect(await accounts.authenticate(body.username, rotated.password, now)).toBeNull();
    expect(await accounts.find(body.id)).toBeNull();
    expect(await db.calendarSyncResource.count({ where: { accountId: body.id } })).toBe(0);
    await expect(call(`${root}/${body.id}`, "DELETE", ownerId)).rejects.toMatchObject({ status: 404 });
    expect((await (await call(root, "GET", ownerId))!.json()).items).toEqual([]);
  });

  test("treats an unknown user, a wrong password and a revoked account the same", async () => {
    const { ownerId, accounts, call } = await setup();
    const body = await (await call("/api/calendar/sync-accounts", "POST", ownerId, { name: "Pad", kinds: ["todo"] }))!.json();
    const now = new Date();
    expect(await accounts.authenticate("nobody", body.password, now)).toBeNull();
    expect(await accounts.authenticate(body.username, "wrong", now)).toBeNull();
    expect(await accounts.authenticate("", "", now)).toBeNull();
    expect((await accounts.authenticate(body.username, body.password, now))?.lastUsedAt).toBeNull();
    const again = await accounts.authenticate(body.username, body.password, new Date(now.getTime() + 5_000));
    expect(again?.lastUsedAt?.getTime()).toBe(now.getTime());
  });

  test("allows at most twenty live accounts, counting only the unrevoked", async () => {
    const { ownerId, otherId, call } = await setup();
    const root = "/api/calendar/sync-accounts";
    const made = await Promise.all(Array.from({ length: 20 }, (_, index) => call(root, "POST", ownerId, { name: `A${index}`, kinds: ["todo"] })));
    expect(made.every((response) => response?.status === 201)).toBe(true);
    await expect(call(root, "POST", ownerId, { name: "Over", kinds: ["todo"] })).rejects.toMatchObject({ status: 409, code: "calendar_sync_account_limit" });
    expect((await call(root, "POST", otherId, { name: "Other", kinds: ["todo"] }))?.status).toBe(201);
    const first = (await made[0]!.json());
    await call(`${root}/${first.id}`, "DELETE", ownerId);
    expect((await call(root, "POST", ownerId, { name: "Again", kinds: ["todo"] }))?.status).toBe(201);
  });

  test("reports what this server can do", async () => {
    const { ownerId, call } = await setup();
    const body = await (await call("/api/calendar/capabilities", "GET", ownerId))!.json();
    expect(body).toEqual({ feeds: true, syncAccounts: true, writeBackKinds: ["goal_due", "work_item", "human_task", "todo", "scheduled_once"] });
    await expect(call("/api/calendar/capabilities", "GET", null)).rejects.toMatchObject({ status: 401 });
  });
});
