import { expect, test } from "bun:test";
import { createOutcomeGoClient } from "../src";

test("encodes repeated library tags and query values without losing commas or UTF-8", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({});
  }) as unknown as typeof globalThis.fetch;
  const client = createOutcomeGoClient({ baseUrl: "https://outcomego.test", fetch });

  await client.library.list({
    scope: "user_sent",
    tags: ["sys:doc", "季度,资料"],
    q: "100%_ready",
    outcomeId: "outcome/1",
    includeChildOutcomes: true,
    sort: "opened",
    cursor: "中文游标",
    limit: 40,
  });
  await client.library.recent({ limit: 15 });

  expect(calls.map(({ url }) => url)).toEqual([
    "https://outcomego.test/api/v0/library/entries?scope=user_sent&tag=sys%3Adoc&tag=%E5%AD%A3%E5%BA%A6%2C%E8%B5%84%E6%96%99&q=100%25_ready&outcomeId=outcome%2F1&includeChildOutcomes=true&sort=opened&cursor=%E4%B8%AD%E6%96%87%E6%B8%B8%E6%A0%87&limit=40",
    "https://outcomego.test/api/v0/library/entries/recent?limit=15",
  ]);
});

test("maps every library mutation to its endpoint and preserves request bodies", async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return Response.json({});
  }) as unknown as typeof globalThis.fetch;
  const client = createOutcomeGoClient({ baseUrl: "https://outcomego.test", fetch });
  const entryId = "entry/1";
  const outcomeId = "outcome/1";
  const mutation = { clientRequestId: "library-request-1" };

  await client.library.uploadFiles({ attachments: [], ...mutation } as never);
  await client.library.updateTags(entryId, { tags: ["review"], ...mutation });
  await client.library.materializeEntry(entryId);
  await client.library.setPinned(entryId, true);
  await client.library.markOpened(entryId);
  await client.library.trashEntry(entryId, mutation);
  await client.library.restoreEntry(entryId, mutation);
  await client.library.deletePermanently(entryId);
  await client.library.addLink(entryId, { outcomeId });
  await client.library.removeLink(entryId, outcomeId);
  await client.library.preferences();
  await client.library.updatePreferences({ hiddenBotIds: ["00000000-0000-4000-a000-000000000001"] });

  expect(calls.map(({ url, method, body }) => [url, method, body])).toEqual([
    ["https://outcomego.test/api/v0/library/files", "POST", { attachments: [], clientRequestId: mutation.clientRequestId }],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1", "PATCH", { tags: ["review"], ...mutation }],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/materialize", "POST", null],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/pin", "POST", { pinned: true }],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/open", "POST", null],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/trash", "POST", mutation],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/restore", "POST", mutation],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1", "DELETE", null],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/links", "POST", { outcomeId }],
    ["https://outcomego.test/api/v0/library/entries/entry%2F1/links/outcome%2F1", "DELETE", null],
    ["https://outcomego.test/api/v0/library/preferences", "GET", null],
    ["https://outcomego.test/api/v0/library/preferences", "PUT", { hiddenBotIds: ["00000000-0000-4000-a000-000000000001"] }],
  ]);
});

test("passes the auth token through library requests and builds output URLs", async () => {
  const authorization: Array<string | null> = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    authorization.push(new Headers(init?.headers).get("authorization"));
    return Response.json({});
  }) as unknown as typeof globalThis.fetch;
  const client = createOutcomeGoClient({
    baseUrl: "https://outcomego.test/",
    fetch,
    getAuthToken: () => "library-session",
  });

  await client.library.markOpened("entry/1");

  expect(authorization).toEqual(["Bearer library-session"]);
  expect(client.library.outcomeOutputFileUrl("outcome/1", "output/1")).toBe(
    "https://outcomego.test/api/v0/outcomes/outcome%2F1/outputs/output%2F1/file"
  );
  expect(client.library.outcomeOutputFileUrl("outcome/1", "output/1", true)).toBe(
    "https://outcomego.test/api/v0/outcomes/outcome%2F1/outputs/output%2F1/file?download=1"
  );
});
