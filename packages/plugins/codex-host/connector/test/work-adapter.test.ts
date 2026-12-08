import { describe, expect, test } from "bun:test";
import { CodexHostClient, type Fetcher } from "../client";
import {
  AGENT_ICON_RETRY_MS,
  clearWorkSnapshotCache,
  hostWorkTools,
  runHostWorkHistory,
  runHostWorkQuestions,
  runHostWorkScopes,
  runHostWorkSessions,
} from "../work-adapter";

describe("CodexHost _host_work_* adapters", () => {
  test("all 4 work tools declare outcomego/hostOnly metadata", () => {
    expect(hostWorkTools.map((t) => t.name)).toEqual([
      "_host_work_scopes",
      "_host_work_sessions",
      "_host_work_questions",
      "_host_work_history",
    ]);
    for (const tool of hostWorkTools) {
      expect(tool._meta).toEqual({ "outcomego/hostOnly": true });
    }
  });

  test("derives workspaces from thread_list when project_list is empty and excludes paths with spaces", async () => {
    const fetcher: Fetcher = async (input) => {
      const endpoint = new URL(String(input)).pathname;
      if (endpoint === "/v1/project/list") {
        return new Response(JSON.stringify({ projects: [] }), { status: 200 });
      }
      if (endpoint === "/v1/thread/list") {
        return new Response(
          JSON.stringify({
            threads: [
              {
                threadId: "thr_1",
                harnessId: "codex",
                status: "running",
                cwd: "/Users/alice/Code/openteam",
                title: "Build plugin",
                updatedAt: "2026-12-08T10:00:00.000Z",
              },
              {
                threadId: "thr_2",
                harnessId: "claude-code",
                status: "completed",
                cwd: "/Users/alice/My Scratch Repo/",
                updatedAt: "2026-12-08T09:00:00.000Z",
              },
              {
                threadId: "thr_no_cwd",
                harnessId: "codex",
                status: "running",
              },
            ],
            nextCursor: null,
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected endpoint ${endpoint}`);
    };

    const client = new CodexHostClient({
      env: {
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
        CODEXHOST_CLIENT_TOKEN: "chc_tok",
        EXCLUDED_WORKSPACES: "/Users/alice/My Scratch Repo",
      },
      fetcher,
    });

    const scopes = await runHostWorkScopes({}, client);
    expect(scopes.workspaces).toEqual([
      { workspaceId: "/Users/alice/Code/openteam", name: "openteam" },
    ]);

    const sessions = await runHostWorkSessions({ limit: 100, offset: 0 }, client);
    expect(sessions.hasMore).toBe(false);
    expect(sessions.sessions).toEqual([
      {
        sessionId: "thr_1",
        workspaceId: "/Users/alice/Code/openteam",
        title: "Build plugin",
        updatedAt: "2026-12-08T10:00:00.000Z",
        status: "running",
        agentType: "codex",
        isSubagent: false,
      },
    ]);
  });

  test("supports multiple TRACKED_PATH_PREFIXES, nextCursor pagination, snapshot reuse, and subagent detection", async () => {
    const threadListCalls: Array<Record<string, unknown>> = [];
    const fetcher: Fetcher = async (input, init) => {
      const endpoint = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (endpoint === "/v1/project/list") {
        return new Response(
          JSON.stringify({ projects: [{ cwd: "/repo-a", name: "Repo A" }] }),
          { status: 200 }
        );
      }
      if (endpoint === "/v1/thread/list") {
        threadListCalls.push(body);
        if (body.cwdPrefix === "/repo-a" && !body.cursor) {
          return new Response(
            JSON.stringify({
              threads: [
                {
                  threadId: "thr_a1",
                  harnessId: "codex",
                  status: "creating",
                  cwd: "/repo-a",
                  parentThreadId: "client:outcomego",
                  recencyAt: "2026-12-08T12:00:00.000Z",
                },
              ],
              nextCursor: "cur-a-2",
            }),
            { status: 200 }
          );
        }
        if (body.cwdPrefix === "/repo-a" && body.cursor === "cur-a-2") {
          return new Response(
            JSON.stringify({
              threads: [
                {
                  threadId: "thr_a_sub",
                  harnessId: "codex",
                  status: "running",
                  cwd: "/repo-a",
                  parentThreadId: "thr_a1",
                  title: "Subagent task",
                  updatedAt: "2026-12-08T11:30:00.000Z",
                },
              ],
              nextCursor: null,
            }),
            { status: 200 }
          );
        }
        if (body.cwdPrefix === "/repo-b") {
          return new Response(
            JSON.stringify({
              threads: [
                {
                  threadId: "thr_b1",
                  harnessId: "pi",
                  status: "interrupted",
                  cwd: "/repo-b",
                  title: "Fix lint",
                  createdAt: "2026-12-08T11:00:00.000Z",
                },
                // Duplicate threadId across overlapping prefixes should deduplicate
                {
                  threadId: "thr_a1",
                  harnessId: "codex",
                  status: "creating",
                  cwd: "/repo-a",
                  recencyAt: "2026-12-08T12:00:00.000Z",
                },
              ],
              nextCursor: null,
            }),
            { status: 200 }
          );
        }
      }
      throw new Error(`Unexpected ${endpoint}`);
    };

    const client = new CodexHostClient({
      env: {
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
        CODEXHOST_CLIENT_TOKEN: "chc_tok",
        TRACKED_PATH_PREFIXES: "/repo-a\n/repo-b",
      },
      fetcher,
    });

    const scopes = await runHostWorkScopes({}, client);
    expect(scopes.workspaces).toEqual([
      { workspaceId: "/repo-a", name: "Repo A" },
      { workspaceId: "/repo-b", name: "repo-b" },
    ]);
    expect(threadListCalls).toHaveLength(3);

    // First page reuses the snapshot populated by _host_work_scopes (no extra HTTP calls)
    const page1 = await runHostWorkSessions({ limit: 2, offset: 0 }, client);
    expect(threadListCalls).toHaveLength(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.sessions.map((s) => s.sessionId)).toEqual(["thr_a1", "thr_a_sub"]);
    expect(page1.sessions[0]).toMatchObject({
      status: "running",
      title: "codex · thr_a1",
      isSubagent: false,
    });
    expect(page1.sessions[1]).toMatchObject({
      status: "running",
      isSubagent: true,
    });

    // Second page reuses the same snapshot
    const page2 = await runHostWorkSessions({ limit: 2, offset: 2 }, client);
    expect(threadListCalls).toHaveLength(3);
    expect(page2.hasMore).toBe(false);
    expect(page2.sessions).toEqual([
      {
        sessionId: "thr_b1",
        workspaceId: "/repo-b",
        title: "Fix lint",
        updatedAt: "2026-12-08T11:00:00.000Z",
        status: "idle",
        agentType: "pi",
        isSubagent: false,
      },
    ]);

    clearWorkSnapshotCache(client);
    await runHostWorkSessions({ limit: 10, offset: 0 }, client);
    expect(threadListCalls).toHaveLength(6);
  });

  test("reports one logo per agent type from the remote harness catalog and tolerates its failure", async () => {
    const png = "data:image/png;base64,aWNvbg==";
    const svg = "data:image/svg+xml;base64,PHN2Zy8+";
    let catalogCalls = 0;
    let catalogFails = true;
    const fetcher: Fetcher = async (input, init) => {
      const endpoint = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
      if (endpoint === "/api/ch/v1/rpc") {
        expect(body.method).toBe("codexhost/harness/plugins/list");
        catalogCalls += 1;
        if (catalogFails) return new Response("unavailable", { status: 502 });
        return Response.json({
          result: {
            plugins: [
              { id: "my-harness", icon: png },
              { id: "pi", icon: svg, iconStyle: { vector: { color: "currentColor", paths: [{ d: "M0 0" }] } } },
              {
                id: "grok",
                icon: svg,
                iconStyle: { vector: { color: "#FFFFFF", paths: [{ d: "M0 0", fill: "#050505" }] } },
              },
              { id: "unused", icon: png },
              { id: "no-icon" },
            ],
          },
        });
      }
      const threads = ["my-harness", "pi", "pi", "grok", "no-icon", "codex"].map((harnessId, index) => ({
        threadId: `thr_${index}`,
        harnessId,
        status: "idle",
        cwd: "/repo",
        updatedAt: `2026-12-08T10:0${9 - index}:00.000Z`,
      }));
      return Response.json({ ok: true, value: { threads, nextCursor: null } });
    };
    const client = new CodexHostClient({
      env: { CODEXHOST_LOGIN_LINK: "http://127.0.0.1:4400/#token=web_tok" },
      fetcher,
    });

    const realNow = Date.now;
    try {
      const failed = await runHostWorkSessions({}, client);
      expect(failed.sessions).toHaveLength(6);
      expect(failed.agentIcons).toBeUndefined();

      // The failure is remembered for a while instead of being retried on every page.
      catalogFails = false;
      await runHostWorkSessions({}, client);
      expect(catalogCalls).toBe(1);

      const later = realNow() + AGENT_ICON_RETRY_MS + 1;
      Date.now = () => later;
      const loaded = await runHostWorkSessions({}, client);
      expect(loaded.agentIcons).toEqual({
        "my-harness": { url: png },
        pi: { url: svg, monochrome: true },
        grok: { url: svg },
      });
      await runHostWorkSessions({}, client);
      expect(catalogCalls).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });

  test("maps pendingQuestions and clears when resolved, and flattens turn messages in chronological order", async () => {
    let answered = false;
    const fetcher: Fetcher = async (input, init) => {
      const endpoint = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (endpoint === "/v1/thread/read" && body.view === "result") {
        return new Response(
          JSON.stringify({
            threadId: body.threadId,
            pendingQuestions: answered ? [] : [{ interactionId: "int_1" }, { interactionId: "int_2" }],
          }),
          { status: 200 }
        );
      }
      if (endpoint === "/v1/thread/read" && body.view === "messages") {
        return new Response(
          JSON.stringify({
            threadId: body.threadId,
            turns: [
              {
                turnNumber: 2,
                messages: [
                  { role: "user", text: "Second question" },
                  { role: "agent", text: "Second answer" },
                ],
              },
              {
                turnNumber: 1,
                messages: [
                  { role: "user", text: "First question" },
                  { role: "agent", text: "   " },
                  { role: "agent", text: "First answer" },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected ${endpoint}`);
    };

    const client = new CodexHostClient({
      env: { CODEXHOST_BASE_URL: "http://127.0.0.1:4398", CODEXHOST_CLIENT_TOKEN: "chc_tok" },
      fetcher,
    });

    const openQuestions = await runHostWorkQuestions({ threadId: "thr_q" }, client);
    expect(openQuestions).toEqual({
      questions: [
        { callId: "int_1", state: "open" },
        { callId: "int_2", state: "open" },
      ],
    });

    answered = true;
    const clearedQuestions = await runHostWorkQuestions({ threadId: "thr_q" }, client);
    expect(clearedQuestions).toEqual({ questions: [] });

    const history = await runHostWorkHistory({ threadId: "thr_q", limit: 3 }, client);
    expect(history).toEqual({
      messages: [
        { role: "assistant", text: "First answer" },
        { role: "user", text: "Second question" },
        { role: "assistant", text: "Second answer" },
      ],
    });
  });

  test("Remote Web mode reads scopes from /api/peer/v1/manifest and sessions/questions/history from /api/peer/v1/delegation", async () => {
    const client = new CodexHostClient({
      loginLink: "http://10.255.0.83:4400/#token=web_work_tok",
      fetcher: async (input, init) => {
        const endpoint = new URL(String(input)).pathname;
        if (endpoint === "/api/peer/v1/manifest") {
          return new Response(
            JSON.stringify({
              projects: [{ id: "p1", name: "OutcomeGo", path: "/Users/alice/Code/openteam" }],
            }),
            { status: 200 }
          );
        }
        if (endpoint === "/api/peer/v1/delegation") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { operation: string; input: Record<string, unknown> };
          if (body.operation === "list") {
            return new Response(
              JSON.stringify({
                ok: true,
                value: {
                  threads: [
                    {
                      threadId: "thr_peer_top",
                      harnessId: "codex",
                      status: "running",
                      cwd: "/Users/alice/Code/openteam",
                      title: "Remote delegated task",
                      parentThreadId: "peer:abcd1234",
                      updatedAt: "2026-12-08T15:00:00.000Z",
                    },
                    {
                      threadId: "thr_nested_sub",
                      harnessId: "codex",
                      status: "running",
                      cwd: "/Users/alice/Code/openteam",
                      parentThreadId: "thr_peer_top",
                      updatedAt: "2026-12-08T14:59:00.000Z",
                    },
                  ],
                  nextCursor: null,
                },
              }),
              { status: 200 }
            );
          }
          if (body.operation === "read" && body.input.view === "result") {
            return new Response(
              JSON.stringify({ ok: true, value: { pendingQuestions: [{ interactionId: "q_remote_1" }] } }),
              { status: 200 }
            );
          }
          if (body.operation === "read" && body.input.view === "messages") {
            return new Response(
              JSON.stringify({
                ok: true,
                value: {
                  turns: [{ turnNumber: 1, messages: [{ role: "user", text: "Hi" }, { role: "agent", text: "Hello" }] }],
                },
              }),
              { status: 200 }
            );
          }
        }
        throw new Error(`Unexpected endpoint ${endpoint}`);
      },
    });

    const scopes = await runHostWorkScopes({}, client);
    expect(scopes.workspaces).toEqual([
      { workspaceId: "/Users/alice/Code/openteam", name: "OutcomeGo" },
    ]);

    const sessions = await runHostWorkSessions({ limit: 50, offset: 0 }, client);
    expect(sessions.sessions).toHaveLength(2);
    expect(sessions.sessions[0]).toMatchObject({ sessionId: "thr_peer_top", isSubagent: false });
    expect(sessions.sessions[1]).toMatchObject({ sessionId: "thr_nested_sub", isSubagent: true });

    expect(await runHostWorkQuestions({ threadId: "thr_peer_top" }, client)).toEqual({
      questions: [{ callId: "q_remote_1", state: "open" }],
    });
    expect(await runHostWorkHistory({ threadId: "thr_peer_top", limit: 5 }, client)).toEqual({
      messages: [
        { role: "user", text: "Hi" },
        { role: "assistant", text: "Hello" },
      ],
    });
  });
});
