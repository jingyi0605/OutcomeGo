import { expect, test } from "bun:test";
import { createCalendarSyncApi } from "../src/renderer/client/calendar-sync-api";
import { isLocalServerUrl, syncAccountNotices } from "../src/renderer/components/outcomego/settings/calendar-sync-model";

test("the sync account panel stays hidden on a server that predates it", async () => {
  const missing = Object.assign(new Error("Not found"), { status: 404 });
  expect(await createCalendarSyncApi(async () => { throw missing; }).capabilities()).toBeNull();
  expect(await createCalendarSyncApi(async <T>() => ({ feeds: true, syncAccounts: false, writeBackKinds: [] }) as T).capabilities()).toBeNull();
  const offered = { feeds: true, syncAccounts: true, writeBackKinds: ["todo"] };
  expect(await createCalendarSyncApi(async <T>() => offered as T).capabilities()).toEqual(offered as never);
  // Anything other than "not found" is a real failure and must not look like an old server.
  await expect(createCalendarSyncApi(async () => { throw Object.assign(new Error("down"), { status: 500 }); }).capabilities()).rejects.toThrow("down");
});

test("sync account requests use the management routes", async () => {
  const calls: Array<[string, string | undefined, string | undefined]> = [];
  const api = createCalendarSyncApi(async <T>(path: string, init?: RequestInit) => {
    calls.push([path, init?.method, init?.body as string | undefined]);
    return {} as T;
  });
  await api.list();
  await api.create({ name: "Mac", kinds: ["todo"], writable: true });
  await api.update("a/b", { writable: false });
  await api.rotate("a/b");
  await api.revoke("a/b");
  expect(calls).toEqual([
    ["/api/calendar/sync-accounts", undefined, undefined],
    ["/api/calendar/sync-accounts", "POST", JSON.stringify({ name: "Mac", kinds: ["todo"], writable: true })],
    ["/api/calendar/sync-accounts/a%2Fb", "PATCH", JSON.stringify({ writable: false })],
    ["/api/calendar/sync-accounts/a%2Fb/rotate", "POST", undefined],
    ["/api/calendar/sync-accounts/a%2Fb", "DELETE", undefined],
  ]);
});

test("a created account warns about plain http and about an address other devices cannot reach", () => {
  expect(isLocalServerUrl("http://localhost:8787/caldav/")).toBe(true);
  expect(isLocalServerUrl("http://127.0.0.1:8787/caldav/")).toBe(true);
  expect(isLocalServerUrl("http://[::1]:8787/caldav/")).toBe(true);
  expect(isLocalServerUrl("https://calendar.example.test/caldav/")).toBe(false);
  expect(isLocalServerUrl("not a url")).toBe(false);
  expect(syncAccountNotices({ serverUrl: "https://calendar.example.test/caldav/", insecureTransport: false })).toEqual([]);
  expect(syncAccountNotices({ serverUrl: "http://calendar.example.test/caldav/", insecureTransport: true })).toEqual(["insecure"]);
  expect(syncAccountNotices({ serverUrl: "http://localhost:8787/caldav/", insecureTransport: false })).toEqual(["local"]);
});
