import { describe, expect, test } from "bun:test";
import { CodexHostClient, CodexHostError, type Fetcher } from "../client";
import {
  botTools,
  DEFAULT_THREAD_LIST_LIMIT,
  DEFAULT_THREAD_LIST_SORT,
  DEFAULT_THREAD_WAIT_TIMEOUT_MS,
  DEFAULT_WATCH_TIMEOUT_MS,
  invokeBotToolForTest,
} from "../tools";

interface RecordedRequest {
  method: string;
  endpoint: string;
  body: Record<string, unknown>;
}

function createExternalMockClient(
  handler: (endpoint: string, body: Record<string, unknown>) => unknown = () => ({})
) {
  const requests: RecordedRequest[] = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    requests.push({ method: init?.method ?? "GET", endpoint: url.pathname, body });
    const result = await handler(url.pathname, body);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const client = new CodexHostClient({
    env: {
      CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
      CODEXHOST_CLIENT_TOKEN: "chc_test_tools_token",
    },
    fetcher,
  });
  return { client, requests };
}

describe("CodexHost 26 Bot tools catalog", () => {
  test("exposes exact 26 unique Bot tools without hostOnly metadata and with accurate annotations", () => {
    expect(botTools).toHaveLength(26);
    expect(new Set(botTools.map((t) => t.name)).size).toBe(26);

    const expectedNames = [
      "host_list",
      "host_info",
      "project_list",
      "harness_list",
      "harness_inspect",
      "delegate_start",
      "thread_list",
      "thread_read",
      "thread_wait",
      "thread_send",
      "thread_answer",
      "thread_cancel",
      "thread_file_read",
      "thread_export",
      "thread_watch",
      "thread_unwatch",
      "thread_watches",
      "events_poll",
      "group_list",
      "group_read",
      "group_post",
      "group_memory_read",
      "group_memory_update",
      "role_list",
      "workspace_files_list",
      "workspace_file_read",
    ].sort();
    expect(botTools.map((t) => t.name).sort()).toEqual(expectedNames);

    const destructiveNames = botTools
      .filter((t) => !t.annotations.readOnlyHint && t.annotations.destructiveHint)
      .map((t) => t.name);
    expect(destructiveNames).toEqual(["thread_cancel"]);

    for (const tool of botTools) {
      expect(tool._meta).toBeUndefined();
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  test("External Client mode maps aligned schemas to /v1/* and /v1/group/* endpoints", async () => {
    const { client, requests } = createExternalMockClient((endpoint, body) => {
      if (endpoint === "/v1/delegate/start") {
        return {
          threadId: "thr_created_1",
          hostId: body.hostId ?? "local",
          deepLink: "codex://threads/thr_created_1",
          worktree: { path: "/repo/.worktrees/feat-x", branch: "feat/x", base: "main" },
          watch: { watchId: "w_1" },
        };
      }
      return { ok: true };
    });

    await invokeBotToolForTest("host_list", {}, client);
    await invokeBotToolForTest("host_info", { refresh: true }, client);
    await invokeBotToolForTest("project_list", { query: "openteam", offset: 0, limit: 20, refresh: false }, client);
    await invokeBotToolForTest("harness_list", { hostId: "remote-peer:m1" }, client);
    await invokeBotToolForTest(
      "harness_inspect",
      { hostId: "local", harnessId: "codex", cwd: "/repo", refresh: true },
      client
    );

    const delegated = (await invokeBotToolForTest(
      "delegate_start",
      {
        harnessId: "codex",
        roleSlug: "reviewer",
        task: "Implement feature X",
        taskName: "Feature X",
        cwd: "/repo",
        parentThread: "codex://threads/thr_parent",
        model: "gpt-5.4",
        thinking: "high",
        worktree: "feat/x",
        base: "main",
        refs: ["https://github.com/org/repo/issues/1"],
        watch: true,
        watchTimeoutMs: 60_000,
        requestId: "req-1",
      },
      client
    )) as Record<string, unknown>;
    expect(delegated.threadId).toBe("thr_created_1");

    await invokeBotToolForTest(
      "thread_list",
      { cwdPrefix: "/repo", parent: "thread://thr_parent?hostId=remote-peer%3Am1", client: "outcomego", ref: "issue:1" },
      client
    );
    await invokeBotToolForTest("thread_read", { thread: "codex://threads/thr_1", view: "messages", from: 1, to: 10 }, client);
    await invokeBotToolForTest("thread_wait", { thread: "thread://thr_2?hostId=remote-peer%3Am2" }, client);
    await invokeBotToolForTest("thread_send", { thread: "thr_3", message: "Focus on tests", steer: true, watch: true }, client);
    await invokeBotToolForTest("thread_answer", { thread: "thr_4", interactionId: "int_1", result: { choice: "yes" } }, client);
    await invokeBotToolForTest("thread_cancel", { thread: "thr_5" }, client);
    await invokeBotToolForTest("thread_file_read", { thread: "thr_6", path: "README.md", offset: 0, limit: 50, revision: "head" }, client);
    await invokeBotToolForTest("thread_export", { thread: "thr_7", out: "/tmp/out.json" }, client);
    await invokeBotToolForTest("thread_watch", { thread: "thr_8" }, client);
    await invokeBotToolForTest("thread_unwatch", { thread: "thr_8" }, client);
    await invokeBotToolForTest("thread_watches", {}, client);
    await invokeBotToolForTest("events_poll", { after: 5, timeoutMs: 45_000, limit: 100 }, client);
    await invokeBotToolForTest("group_list", { thread: "codex://threads/thr_1" }, client);
    await invokeBotToolForTest("group_read", { roomId: "room-1", fromSeq: 1, toSeq: 20, limit: 20 }, client);
    await invokeBotToolForTest("group_post", { roomId: "room-1", content: "Hello team", handles: ["@Codex"] }, client);
    await invokeBotToolForTest("group_memory_read", { roomId: "room-1" }, client);
    await invokeBotToolForTest("group_memory_update", { roomId: "room-1", content: "Shared plan", expectedVersion: 2 }, client);

    expect(requests.map((r) => [r.endpoint, r.body])).toEqual([
      ["/v1/host/list", {}],
      ["/v1/host/info", { refresh: true }],
      ["/v1/project/list", { query: "openteam", offset: 0, limit: 20, refresh: false }],
      ["/v1/harness/list", { hostId: "remote-peer:m1" }],
      ["/v1/harness/inspect", { hostId: "local", harnessId: "codex", cwd: "/repo", refresh: true }],
      [
        "/v1/delegate/start",
        {
          harnessId: "codex",
          roleSlug: "reviewer",
          task: "Implement feature X",
          taskName: "Feature X",
          cwd: "/repo",
          model: { id: "gpt-5.4" },
          worktree: "feat/x",
          base: "main",
          refs: ["https://github.com/org/repo/issues/1"],
          watch: true,
          watchTimeoutMs: 60_000,
          requestId: "req-1",
          parentThreadId: "thr_parent",
          thinkingOptionId: "high",
        },
      ],
      [
        "/v1/thread/list",
        {
          cwdPrefix: "/repo",
          client: "outcomego",
          ref: "issue:1",
          limit: DEFAULT_THREAD_LIST_LIMIT,
          sort: DEFAULT_THREAD_LIST_SORT,
          parentThreadId: "thr_parent",
          hostId: "remote-peer:m1",
        },
      ],
      ["/v1/thread/read", { threadId: "thr_1", view: "messages", from: 1, to: 10 }],
      [
        "/v1/thread/wait",
        {
          threadId: "thr_2",
          hostId: "remote-peer:m2",
          view: "result",
          timeoutMs: DEFAULT_THREAD_WAIT_TIMEOUT_MS,
        },
      ],
      ["/v1/thread/send", { threadId: "thr_3", message: "Focus on tests", steer: true, watch: true }],
      ["/v1/thread/answer", { threadId: "thr_4", interactionId: "int_1", result: { choice: "yes" } }],
      ["/v1/thread/cancel", { threadId: "thr_5" }],
      ["/v1/thread/file", { threadId: "thr_6", path: "README.md", offset: 0, limit: 50, revision: "head" }],
      ["/v1/thread/export", { threadId: "thr_7", out: "/tmp/out.json" }],
      ["/v1/thread/watch", { threadId: "thr_8", timeoutMs: DEFAULT_WATCH_TIMEOUT_MS }],
      ["/v1/thread/unwatch", { threadId: "thr_8" }],
      ["/v1/thread/watches", {}],
      ["/v1/events/poll", { after: 5, timeoutMs: 45_000, limit: 100 }],
      ["/v1/group/list", { threadId: "thr_1" }],
      ["/v1/group/read", { roomId: "room-1", fromSeq: 1, toSeq: 20, limit: 20 }],
      ["/v1/group/post", { roomId: "room-1", content: "Hello team", handles: ["codex"] }],
      ["/v1/group/memory/read", { roomId: "room-1" }],
      ["/v1/group/memory/update", { roomId: "room-1", content: "Shared plan", expectedVersion: 2 }],
    ]);
  });

  test("Remote Web mode (CODEXHOST_LOGIN_LINK) routes to /api/peer/v1/* and /api/ch/v1/*", async () => {
    const seen: string[] = [];
    const client = new CodexHostClient({
      loginLink: "https://mac.relay.example/#token=web_tok_test_99",
      fetcher: async (input, init) => {
        const url = new URL(String(input));
        seen.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
        if (url.pathname === "/api/peer/v1/manifest") {
          return new Response(
            JSON.stringify({
              version: "1.2.3",
              epoch: "ep-1",
              hostname: "MacStudio",
              platform: "darwin",
              homeDir: "/Users/alice",
              capabilities: { delegation: 1, workspaceFiles: 1 },
              projects: [
                { id: "p1", name: "openteam", path: "/Users/alice/Code/openteam", threadIds: ["t1"] },
                { id: "p2", name: "other", path: "/Users/alice/Code/other", threadIds: [] },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (url.pathname === "/api/peer/v1/delegation") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { operation: string; input: Record<string, unknown> };
          if (body.operation === "start") {
            return new Response(JSON.stringify({ ok: true, value: { threadId: "thr_web_1", status: "running" } }), { status: 200 });
          }
          if (body.operation === "read") {
            return new Response(JSON.stringify({ ok: true, value: { threadId: body.input.threadId, status: "completed", result: "done" } }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true, value: { ok: true, op: body.operation } }), { status: 200 });
        }
        if (url.pathname === "/api/ch/v1/rpc") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { method: string };
          return new Response(JSON.stringify({ result: { method: body.method, ok: true } }), { status: 200 });
        }
        if (url.pathname === "/api/peer/v1/workspace-files/search") {
          return new Response(JSON.stringify({ items: [{ path: "src/index.ts" }] }), { status: 200 });
        }
        if (url.pathname === "/api/peer/v1/workspace-files/rpc") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { rpcId: string; method: string };
          return new Response(
            JSON.stringify({
              type: "server-response",
              rpcId: body.rpcId,
              result: { ok: true, value: { method: body.method, content: "line 1\nline 2" } },
            }),
            { status: 200 }
          );
        }
        if (url.pathname === "/api/peer/v1/workspace-files/download") {
          return new Response("hello-world", { status: 200, headers: { etag: "rev-1" } });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const hosts = (await invokeBotToolForTest("host_list", {}, client)) as { hosts: Array<{ displayName: string }> };
    expect(hosts.hosts[0]?.displayName).toBe("MacStudio");

    const projects = (await invokeBotToolForTest("project_list", { query: "open" }, client)) as {
      projects: Array<{ name: string }>;
      total: number;
    };
    expect(projects.total).toBe(1);
    expect(projects.projects[0]?.name).toBe("openteam");

    const started = (await invokeBotToolForTest(
      "delegate_start",
      { roleSlug: "architect", task: "Design API", cwd: "/Users/alice/Code/openteam", worktree: "feat/api" },
      client
    )) as { threadId: string };
    expect(started.threadId).toBe("thr_web_1");

    const waited = (await invokeBotToolForTest("thread_wait", { thread: "thr_web_1", timeoutMs: 5000 }, client)) as {
      timedOut: boolean;
      status: string;
    };
    expect(waited.timedOut).toBe(false);
    expect(waited.status).toBe("completed");

    const fileChunk = (await invokeBotToolForTest(
      "thread_file_read",
      { thread: "thr_web_1", path: "report.txt", offset: 0, limit: 5 },
      client
    )) as { data: string; eof: boolean; nextOffset: number; size: number };
    expect(Buffer.from(fileChunk.data, "base64").toString("utf8")).toBe("hello");
    expect(fileChunk.eof).toBe(false);
    expect(fileChunk.nextOffset).toBe(5);
    expect(fileChunk.size).toBe(11);

    await invokeBotToolForTest("role_list", {}, client);
    await invokeBotToolForTest("group_list", {}, client);
    await invokeBotToolForTest("workspace_files_list", { thread: "thr_web_1", query: "index" }, client);
    await invokeBotToolForTest("workspace_file_read", { thread: "thr_web_1", path: "src/index.ts", offset: 1, limit: 20 }, client);

    expect(seen).toContain("GET /api/peer/v1/manifest");
    expect(seen).toContain("POST /api/peer/v1/delegation");
    expect(seen).toContain("POST /api/ch/v1/rpc");
    expect(seen).toContain("GET /api/peer/v1/workspace-files/search?threadId=thr_web_1&q=index");
    expect(seen).toContain("POST /api/peer/v1/workspace-files/rpc");
  });

  test("rejects invalid and mutually exclusive arguments locally without sending HTTP requests", async () => {
    const { client, requests } = createExternalMockClient();

    const cases: Array<{ name: string; args: Record<string, unknown>; pattern: RegExp }> = [
      {
        name: "delegate_start",
        args: { task: "missing harness and role" },
        pattern: /harnessId or roleSlug/,
      },
      {
        name: "delegate_start",
        args: { harnessId: "codex", task: "x", watch: false, watchTimeoutMs: 5000 },
        pattern: /watchTimeoutMs/,
      },
      {
        name: "delegate_start",
        args: { harnessId: "codex", task: "x", base: "main" },
        pattern: /worktree/,
      },
      {
        name: "delegate_start",
        args: { harnessId: "codex", task: "x", worktree: true as unknown as string },
        pattern: /Invalid tool arguments/,
      },
      {
        name: "thread_send",
        args: { thread: "t1", message: "hi", steer: true, interrupt: true },
        pattern: /mutually exclusive/,
      },
      {
        name: "thread_send",
        args: { thread: "t1", message: "hi", mailbox: true, steer: true },
        pattern: /mailbox/,
      },
      {
        name: "thread_read",
        args: { thread: "t1", unknownField: true },
        pattern: /Invalid tool arguments/,
      },
      {
        name: "thread_read",
        args: { thread: "t1", from: 1 },
        pattern: /view='messages'/,
      },
      {
        name: "thread_read",
        args: { thread: "t1", view: "messages", from: 1, to: 55 },
        pattern: /at most 50/,
      },
      {
        name: "thread_wait",
        args: { thread: "t1", timeoutMs: 60_001 },
        pattern: /Invalid tool arguments/,
      },
      {
        name: "project_list",
        args: { limit: 101 },
        pattern: /Invalid tool arguments/,
      },
      {
        name: "events_poll",
        args: { limit: 101 },
        pattern: /Invalid tool arguments/,
      },
      {
        name: "group_post",
        args: { roomId: "r1", content: "hi", notice: true, handles: ["codex"] },
        pattern: /notice/,
      },
      {
        name: "thread_read",
        args: { thread: "thread://t1?hostId=h1", hostId: "h2" },
        pattern: /Conflicting hostId/,
      },
    ];

    for (const c of cases) {
      try {
        await invokeBotToolForTest(c.name, c.args, client);
        expect.unreachable(`Expected ${c.name} to fail`);
      } catch (error) {
        expect(error).toBeInstanceOf(CodexHostError);
        expect((error as CodexHostError).message).toMatch(c.pattern);
      }
    }

    expect(requests).toHaveLength(0);
  });
});
