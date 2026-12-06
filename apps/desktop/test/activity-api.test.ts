import { expect, test } from "bun:test";
import { createOutcomeApi } from "../src/renderer/client/outcome-api";

// Specs/004.10 task 4.3: the activity call is a plain GET with only the filters that were asked for.
const recorder = () => {
  const calls: string[] = [];
  const client = createOutcomeApi(async <T>(path: string) => (calls.push(path), { items: [], truncated: false } as T));
  return { calls, client };
};

test("with no filter it is one plain GET", async () => {
  const { calls, client } = recorder();
  await client.activity!();
  await client.activity!({});
  expect(calls).toEqual(["/api/activity", "/api/activity"]);
});

test("each filter is sent as asked, and 'show all' only when it is on", async () => {
  const { calls, client } = recorder();
  await client.activity!({ botId: "bot/one", includeAll: true, recentHours: 48 });
  await client.activity!({ includeAll: false });
  expect(calls).toEqual(["/api/activity?botId=bot%2Fone&includeAll=true&recentHours=48", "/api/activity"]);
});

test("stopRequest posts to /api/activity/requests/:id/stop", async () => {
  const requests: Array<{ path: string; method?: string }> = [];
  const client = createOutcomeApi(async <T>(path: string, init?: RequestInit) => {
    requests.push({ path, method: init?.method });
    return { stopped: true, requestRunId: "req-1", stoppedWorkers: 0 } as T;
  });
  await client.stopRequest!("req/1");
  expect(requests).toEqual([{ path: "/api/activity/requests/req%2F1/stop", method: "POST" }]);
});

test("folded plugin work reads one target; acknowledgment posts only the selected revision", async () => {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const client = createOutcomeApi(async <T>(path: string, init?: RequestInit) => {
    calls.push({ path, ...(init ? { init } : {}) });
    return (init ? { acknowledged: true, revision: 7 } : { items: [] }) as T;
  });
  expect(await client.foldedPluginWork!({ requestRunId: "request/1" }, { includeAll: true })).toEqual({ items: [] });
  await client.foldedPluginWork!({ outcomeId: "goal-1" });
  expect(await client.acknowledgePluginWork!("work/1", 7)).toEqual({ acknowledged: true, revision: 7 });
  expect(calls).toEqual([
    { path: "/api/plugin-work?requestRunId=request%2F1&includeAll=true" },
    { path: "/api/plugin-work?outcomeId=goal-1" },
    { path: "/api/plugin-work/work%2F1/acknowledge", init: { method: "POST", body: '{"revision":7}' } },
  ]);
});
