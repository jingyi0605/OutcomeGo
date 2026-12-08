import { describe, expect, test } from "bun:test";
import { CodexHostClient, type Fetcher } from "../client";
import {
  hostEventsPollTool,
  MAX_LONG_POLL_MS,
  runHostEventsPoll,
} from "../events-adapter";

describe("_host_events_poll adapter", () => {
  test("declares outcomego/hostOnly metadata", () => {
    expect(hostEventsPollTool.name).toBe("_host_events_poll");
    expect(hostEventsPollTool._meta).toEqual({ "outcomego/hostOnly": true });
  });

  test("establishes baseline cursor on initial null cursor without replaying historical events", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fetcher: Fetcher = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push(body);
      if (body.after === 0) {
        return new Response(
          JSON.stringify({
            events: Array.from({ length: 100 }, (_, i) => ({
              id: i + 1,
              threadId: `thr_old_${i + 1}`,
              outcome: "completed",
              time: "2026-12-08T10:00:00.000Z",
            })),
            cursor: 100,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          events: [
            { id: 101, threadId: "thr_old_101", outcome: "completed", time: "2026-12-08T10:01:00.000Z" },
            { id: 102, threadId: "thr_old_102", outcome: "failed", time: "2026-12-08T10:02:00.000Z" },
          ],
          cursor: 102,
        }),
        { status: 200 }
      );
    };

    const client = new CodexHostClient({
      env: { CODEXHOST_BASE_URL: "http://127.0.0.1:4398", CODEXHOST_CLIENT_TOKEN: "chc_tok" },
      fetcher,
    });

    const result = await runHostEventsPoll({ cursor: null, waitSeconds: 20 }, client);
    expect(result).toEqual({ events: [], cursor: 102 });
    expect(calls).toEqual([
      { after: 0, timeoutMs: 0, limit: 100 },
      { after: 100, timeoutMs: 0, limit: 100 },
    ]);
  });

  test("clamps waitSeconds to 25000ms and maps ClientEvent fields to OutcomeGo PluginEvent", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const token = "chc_secret_in_note";
    const fetcher: Fetcher = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(body);
      return new Response(
        JSON.stringify({
          events: [
            {
              id: 42,
              threadId: "thr_abc",
              outcome: "needsInput",
              time: "2026-12-08T11:30:00.000Z",
              harnessId: "codex",
              hostId: "remote-peer:mac",
              deepLink: "codex://threads/thr_abc",
              interactionId: "int_9",
              note: `Needs decision (Authorization: Bearer ${token})`,
            },
          ],
          cursor: 42,
        }),
        { status: 200 }
      );
    };

    const client = new CodexHostClient({
      env: { CODEXHOST_BASE_URL: "http://127.0.0.1:4398", CODEXHOST_CLIENT_TOKEN: token },
      fetcher,
    });

    const res = await runHostEventsPoll({ cursor: 41, waitSeconds: 45 }, client);
    expect(seenBodies).toEqual([{ after: 41, timeoutMs: MAX_LONG_POLL_MS, limit: 50 }]);
    expect(res.cursor).toBe(42);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({
      id: "42",
      kind: "thread.needsInput",
      resourceId: "thr_abc",
      occurredAt: "2026-12-08T11:30:00.000Z",
    });
    expect(res.events[0]!.text).toContain("Thread needsInput (codex) [remote-peer:mac]");
    expect(res.events[0]!.text).toContain("codex://threads/thr_abc");
    expect(res.events[0]!.text).toContain("interaction=int_9");
    expect(res.events[0]!.text).not.toContain(token);
  });

  test("recovers gracefully when CodexHost returns CURSOR_EXPIRED", async () => {
    const seenAfter: number[] = [];
    const fetcher: Fetcher = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenAfter.push(Number(body.after));
      if (body.after === 5) {
        return new Response(
          JSON.stringify({
            error: {
              code: "CURSOR_EXPIRED",
              message: "Event cursor 5 is older than oldest retained event 50",
              details: { oldestEventId: 50 },
            },
          }),
          { status: 410 }
        );
      }
      return new Response(
        JSON.stringify({
          events: [
            {
              id: 50,
              threadId: "thr_retained",
              outcome: "completed",
              time: "2026-12-08T12:00:00.000Z",
              harnessId: "claude-code",
            },
          ],
          cursor: 50,
        }),
        { status: 200 }
      );
    };

    const client = new CodexHostClient({
      env: { CODEXHOST_BASE_URL: "http://127.0.0.1:4398", CODEXHOST_CLIENT_TOKEN: "chc_tok" },
      fetcher,
    });

    const recovered = await runHostEventsPoll({ cursor: 5, waitSeconds: 20 }, client);
    expect(seenAfter).toEqual([5, 49]);
    expect(recovered.cursor).toBe(50);
    expect(recovered.events).toHaveLength(1);
    expect(recovered.events[0]!.id).toBe("50");
    expect(recovered.events[0]!.kind).toBe("thread.completed");
  });

  test("Remote Web mode establishes NDJSON hello baseline without replaying events and streams actionable updates", async () => {
    const requestedUrls: string[] = [];
    const encoder = new TextEncoder();

    const makeNdjsonStream = (lines: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const line of lines) {
            controller.enqueue(encoder.encode(`${line}\n`));
          }
          controller.close();
        },
      });

    const client = new CodexHostClient({
      loginLink: "https://mac.relay.example/#token=web_ev_secret_55",
      fetcher: async (input) => {
        const url = new URL(String(input));
        requestedUrls.push(`${url.pathname}${url.search}`);
        if (!url.searchParams.has("epoch")) {
          return new Response(
            makeNdjsonStream([
              JSON.stringify({
                type: "hello",
                version: 1,
                cursor: { epoch: "ep-uuid-1", sequence: 12 },
                reset: false,
              }),
              JSON.stringify({
                type: "changed",
                cursor: { epoch: "ep-uuid-1", sequence: 13 },
                threadId: "thr_should_not_replay_on_baseline",
                method: "turn/completed",
              }),
            ]),
            { status: 200, headers: { "content-type": "application/x-ndjson" } }
          );
        }
        return new Response(
          makeNdjsonStream([
            JSON.stringify({
              type: "hello",
              version: 1,
              cursor: { epoch: "ep-uuid-1", sequence: 12 },
              reset: false,
            }),
            "",
            JSON.stringify({
              type: "changed",
              cursor: { epoch: "ep-uuid-1", sequence: 14 },
              threadId: "thr_live_1",
              method: "turn/completed",
            }),
            JSON.stringify({
              type: "group-turn-notification",
              cursor: { epoch: "ep-uuid-1", sequence: 15 },
              threadId: "thr_grp_1",
              turnId: "turn_1",
              roomId: "room_abc",
              silent: false,
            }),
          ]),
          { status: 200, headers: { "content-type": "application/x-ndjson" } }
        );
      },
    });

    // Initial baseline must emit zero events and record ch:<epoch>:<seq>
    const baseline = await runHostEventsPoll({ cursor: null, waitSeconds: 20 }, client);
    expect(baseline).toEqual({ events: [], cursor: "ch:ep-uuid-1:12" });

    // Next poll uses epoch & after query params and delivers actionable events
    const next = await runHostEventsPoll({ cursor: baseline.cursor, waitSeconds: 1 }, client);
    expect(next.cursor).toBe("ch:ep-uuid-1:15");
    expect(next.events).toHaveLength(2);
    expect(next.events[0]).toMatchObject({
      id: "ep-uuid-1:14",
      kind: "thread.turn.completed",
      resourceId: "thr_live_1",
    });
    expect(next.events[1]).toMatchObject({
      id: "ep-uuid-1:15",
      kind: "group.turn.completed",
      resourceId: "room_abc",
    });
    expect(requestedUrls[1]).toContain("epoch=ep-uuid-1");
    expect(requestedUrls[1]).toContain("after=12");
  });
});
