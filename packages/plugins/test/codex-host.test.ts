import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { skillIsForAgent, validateValues } from "@outcomego/plugin-sdk";
import { exportPackageArchive, importPackageArchive } from "@outcomego/plugin-sdk/archive";
import { parseSkillMarkdown } from "@outcomego/plugin-sdk/skill-markdown";
import { pluginCatalog } from "../src";
import { pluginTranslations } from "../src/translations";

const EXPECTED_BOT_TOOLS = [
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

const EXPECTED_HOST_ONLY_TOOLS = [
  "_host_events_poll",
  "_host_work_scopes",
  "_host_work_sessions",
  "_host_work_questions",
  "_host_work_history",
].sort();

test("codex-host manifest, setup fields, workTracking, skills, and zh-CN translations are valid", () => {
  const plugin = pluginCatalog.find((entry) => entry.key === "codex-host");
  expect(plugin).toBeDefined();

  const restored = importPackageArchive(exportPackageArchive(plugin!)).definition;
  expect(restored.category).toBe("Agent Orchestration");
  expect(restored.components).toEqual(["mcp", "skills"]);
  expect(restored.files?.["connector/server.mjs"]).toBeTruthy();

  const connector = restored.connections[0]!;
  expect(connector.transport).toBe("stdio");
  expect(connector.auth).toBe("none");
  expect(connector.events).toEqual({
    pollTool: "_host_events_poll",
    source: "plugin",
    longPoll: true,
  });
  expect(connector.events?.intervalSeconds).toBeUndefined();

  expect(connector.workTracking).toEqual({
    scope: {
      tool: "_host_work_scopes",
      itemsPath: "workspaces",
      idPath: "workspaceId",
      namePath: "name",
      excludeConfigKey: "EXCLUDED_WORKSPACES",
    },
    list: {
      tool: "_host_work_sessions",
      itemsPath: "sessions",
      idPath: "sessionId",
      workspacePath: "workspaceId",
      titlePath: "title",
      updatedAtPath: "updatedAt",
      agentTypePath: "agentType",
      agentIconsPath: "agentIcons",
      running: { path: "status", equals: "running" },
      idle: { path: "status", equals: "idle" },
      skipWhen: [{ path: "isSubagent", equals: true }],
      intervalSeconds: 60,
    },
    questions: {
      tool: "_host_work_questions",
      idArg: "threadId",
      itemsPath: "questions",
      refPath: "callId",
      openWhen: { path: "state", equals: "open" },
    },
    history: {
      tool: "_host_work_history",
      idArg: "threadId",
      limitArg: "limit",
      limit: 8,
      itemsPath: "messages",
      rolePath: "role",
      textPath: "text",
    },
    createdBy: {
      tool: "delegate_start",
      idPath: "threadId",
    },
  });

  // Simplified 2-field setup validation: required login link + optional excluded workspaces (no empty default)
  expect(restored.setup!.fields.map((f) => ({ key: f.key, required: f.required, secret: f.secret, default: f.default }))).toEqual([
    { key: "CODEXHOST_LOGIN_LINK", required: true, secret: true, default: undefined },
    { key: "EXCLUDED_WORKSPACES", required: false, secret: false, default: undefined },
  ]);

  // Fresh install without login link must fail validation so OutcomeGo never shows "connected" prematurely
  expect(() => validateValues(restored.setup!.fields, {})).toThrow(/required/i);

  const loginLinkValues = validateValues(restored.setup!.fields, {
    CODEXHOST_LOGIN_LINK: "https://my-mac.relay.codexhost.ai/#token=secret_access_tok",
  });
  expect(loginLinkValues).toEqual({
    CODEXHOST_LOGIN_LINK: "https://my-mac.relay.codexhost.ai/#token=secret_access_tok",
  });
  expect(
    validateValues(restored.setup!.fields, {
      CODEXHOST_LOGIN_LINK: "http://10.255.0.83:4400/#token=secret_lan_tok",
      EXCLUDED_WORKSPACES: "/Users/alice/Code/scratch",
    })
  ).toEqual({
    CODEXHOST_LOGIN_LINK: "http://10.255.0.83:4400/#token=secret_lan_tok",
    EXCLUDED_WORKSPACES: "/Users/alice/Code/scratch",
  });

  // Skills & agent scoping
  expect(restored.skills.map((s) => s.name)).toEqual([
    "codex-host",
    "codex-host-threads",
    "codex-host-setup",
  ]);
  for (const skill of restored.skills) {
    const rawMd = restored.files![`${skill.path}/SKILL.md`]!;
    expect(parseSkillMarkdown(rawMd, skill.name)).toEqual({
      name: skill.name,
      description: skill.description,
      body: skill.body,
    });
    expect(skill.body).not.toContain("_host_");
    expect(skillIsForAgent(skill, "main")).toBe(true);
    expect(skillIsForAgent(skill, "executor")).toBe(skill.name !== "codex-host-setup");
  }

  const allSkillBodies = restored.skills.map((s) => s.body).join("\n");
  for (const toolName of EXPECTED_BOT_TOOLS) {
    expect(allSkillBodies).toContain(toolName);
  }

  // Translations coverage
  const zh = pluginTranslations["codex-host"];
  expect(zh).toBeDefined();
  expect(zh![restored.name]).toBeTruthy();
  expect(zh![restored.category]).toBeTruthy();
  expect(zh![restored.description]).toBeTruthy();
  for (const step of restored.installationSteps ?? []) {
    expect(zh![step]).toBeTruthy();
  }
  for (const tip of restored.usageTips ?? []) {
    expect(zh![tip.title]).toBeTruthy();
    expect(zh![tip.prompt]).toBeTruthy();
  }
  for (const step of restored.setup?.steps ?? []) {
    expect(zh![step]).toBeTruthy();
  }
  for (const field of restored.setup?.fields ?? []) {
    expect(zh![field.label]).toBeTruthy();
    if (field.helpText) expect(zh![field.helpText]).toBeTruthy();
  }
  for (const skill of restored.skills) {
    expect(zh![skill.description]).toBeTruthy();
  }
});

test("bundled connector/server.mjs passes E2E stdio protocol and host parser compatibility against Mock CodexHost", async () => {
  const plugin = pluginCatalog.find((entry) => entry.key === "codex-host")!;
  const bundledSource = plugin.files!["connector/server.mjs"]!;

  const tempDir = await mkdtemp(join(tmpdir(), "codex-host-e2e-"));
  const serverMjsPath = join(tempDir, "server.mjs");
  await writeFile(serverMjsPath, bundledSource, "utf8");

  const token = "chc_e2e_secret_token_987";
  let questionAnswered = false;
  let nextEventId = 10;
  const eventsLog: Array<Record<string, unknown>> = [
    {
      id: 9,
      threadId: "thr_historical",
      outcome: "completed",
      time: "2026-12-08T08:00:00.000Z",
      harnessId: "codex",
    },
  ];
  const delegatedThreads: Array<Record<string, unknown>> = [
    {
      threadId: "thr_external_1",
      harnessId: "claude-code",
      status: "completed",
      cwd: "/Users/alice/Code/other-repo",
      title: "External work",
      updatedAt: "2026-12-08T09:00:00.000Z",
    },
    {
      threadId: "thr_excluded_1",
      harnessId: "codex",
      status: "running",
      cwd: "/Users/alice/Scratch Space",
      title: "Excluded work",
      updatedAt: "2026-12-08T09:30:00.000Z",
    },
    {
      threadId: "thr_subagent_1",
      harnessId: "codex",
      status: "running",
      cwd: "/Users/alice/Code/openteam",
      title: "Nested subagent",
      parentThreadId: "thr_bot_1",
      updatedAt: "2026-12-08T10:05:00.000Z",
    },
  ];

  const mockServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const auth = req.headers.get("authorization");
      if (auth !== `Bearer ${token}`) {
        return Response.json(
          { error: { code: "UNAUTHORIZED", message: `Invalid token` } },
          { status: 401 }
        );
      }
      const pathname = new URL(req.url).pathname;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

      switch (pathname) {
        case "/v1/host/info":
          return Response.json({ hostId: "local", version: "1.2.0" });
        case "/v1/project/list":
          // Intentionally empty to verify property 4 (scopes derived from thread/list when projectRoots unset)
          return Response.json({ projects: [] });
        case "/v1/harness/list":
          return Response.json({ harnesses: ["codex", "claude-code", "pi"] });
        case "/v1/delegate/start": {
          const created = {
            threadId: "thr_bot_1",
            harnessId: body.harnessId,
            status: "running",
            cwd: body.cwd ?? "/Users/alice/Code/openteam",
            title: body.taskName ?? "Bot delegation",
            parentThreadId: "client:outcomego",
            updatedAt: "2026-12-08T10:10:00.000Z",
          };
          delegatedThreads.unshift(created);
          return Response.json({
            delegationId: "del_1",
            threadId: "thr_bot_1",
            turnId: "turn_1",
            hostId: "local",
            harnessId: body.harnessId,
            deepLink: "codex://threads/thr_bot_1",
            status: "running",
            worktree: { path: "/Users/alice/Code/openteam/.worktrees/wt-1", branch: "wt/task" },
            watch: { watchId: "w_1", timeoutMs: 1_740_000 },
          });
        }
        case "/v1/thread/list":
          return Response.json({ threads: delegatedThreads, nextCursor: null });
        case "/v1/thread/read":
          if (body.view === "messages") {
            return Response.json({
              threadId: body.threadId,
              turns: [
                {
                  turnNumber: 1,
                  messages: [
                    { role: "user", text: "Implement CodexHost plugin" },
                    { role: "agent", text: "Need confirmation on base branch." },
                  ],
                },
              ],
            });
          }
          return Response.json({
            threadId: body.threadId,
            status: questionAnswered ? "completed" : "running",
            pendingQuestions: questionAnswered
              ? []
              : [{ interactionId: "int_q1", prompt: "Use main as base?" }],
            result: questionAnswered ? { availability: "available", text: "Done" } : { availability: "pending" },
          });
        case "/v1/thread/answer":
          questionAnswered = true;
          return Response.json({ ok: true, threadId: body.threadId, interactionId: body.interactionId });
        case "/v1/thread/send":
          return Response.json(
            { error: { code: "THREAD_BUSY", message: `Thread busy with Bearer ${token}` } },
            { status: 409 }
          );
        case "/v1/events/poll": {
          const after = typeof body.after === "number" ? body.after : 0;
          const fresh = eventsLog.filter((e) => Number(e.id) > after);
          const cursor = eventsLog.length ? Number(eventsLog[eventsLog.length - 1]!.id) : after;
          return Response.json({ events: fresh, cursor });
        }
        default:
          return Response.json({ error: { code: "NOT_FOUND", message: `Unknown route ${pathname}` } }, { status: 404 });
      }
    },
  });

  const transport = new StdioClientTransport({
    command: "bun",
    args: [serverMjsPath],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      CODEXHOST_LOGIN_LINK: `http://127.0.0.1:${mockServer.port}/mcp/#token=${token}`,
      EXCLUDED_WORKSPACES: "/Users/alice/Scratch Space",
    },
  });
  const mcpClient = new Client({ name: "codex-host-e2e-client", version: "0.1.0" });

  try {
    await mcpClient.connect(transport);

    // 1. Verify hostOnly filtering semantics (26 Bot tools + 5 hostOnly tools) and live /v1/host/info probe
    const listed = await mcpClient.listTools();
    expect(listed.tools).toHaveLength(31);
    const hostOnlyTools = listed.tools.filter(
      (t) => (t as { _meta?: Record<string, unknown> })._meta?.["outcomego/hostOnly"] === true
    );
    const botVisibleTools = listed.tools.filter(
      (t) => (t as { _meta?: Record<string, unknown> })._meta?.["outcomego/hostOnly"] !== true
    );
    expect(hostOnlyTools.map((t) => t.name).sort()).toEqual(EXPECTED_HOST_ONLY_TOOLS);
    expect(botVisibleTools.map((t) => t.name).sort()).toEqual(EXPECTED_BOT_TOOLS);

    // 2. Delegate start preserves top-level threadId for createdBy attribution
    const delegateRes = await mcpClient.callTool({
      name: "delegate_start",
      arguments: {
        harnessId: "codex",
        cwd: "/Users/alice/Code/openteam",
        task: "Implement feature",
        taskName: "Bot delegation",
        worktree: "wt/task",
        base: "main",
        watch: true,
      },
    });
    expect(delegateRes.isError).toBeUndefined();
    const delegated = JSON.parse((delegateRes.content as Array<{ text: string }>)[0]!.text);
    expect(delegated.threadId).toBe("thr_bot_1");
    expect(delegated.deepLink).toBe("codex://threads/thr_bot_1");

    // 3. Load real OutcomeGo host parsers dynamically (keeps packages/plugins tsc isolated)
    const workMappingMod = await import(
      new URL("../../../apps/server/src/services/plugin/work-mapping.ts", import.meta.url).href
    );
    const eventsMod = await import(
      new URL("../../../apps/server/src/services/plugin/events.ts", import.meta.url).href
    );
    const workTracking = plugin.connections[0]!.workTracking!;

    // 4. Event polling baseline (does not replay event id 9) & wakeup parsing
    const baselineRaw = await mcpClient.callTool({
      name: "_host_events_poll",
      arguments: { cursor: null, waitSeconds: 20 },
    });
    const baseline = eventsMod.parsePollResult(baselineRaw);
    expect(baseline).toEqual({ events: [], cursor: 9 });

    eventsLog.push({
      id: nextEventId++,
      threadId: "thr_bot_1",
      outcome: "needsInput",
      time: "2026-12-08T10:11:00.000Z",
      harnessId: "codex",
      deepLink: "codex://threads/thr_bot_1",
      interactionId: "int_q1",
      note: "Use main as base?",
    });

    const nextPollRaw = await mcpClient.callTool({
      name: "_host_events_poll",
      arguments: { cursor: baseline.cursor, waitSeconds: 20 },
    });
    const nextPoll = eventsMod.parsePollResult(nextPollRaw);
    expect(nextPoll.cursor).toBe(10);
    expect(nextPoll.events).toHaveLength(1);
    const stamped = eventsMod.hostFields(nextPoll.events[0] as Record<string, unknown>, "plugin", "conn_1", {
      pluginKey: "codex-host",
      alias: "mac-local",
    });
    expect(stamped).toMatchObject({
      id: "plugin:codex-host:conn_1:10",
      source: "plugin",
      plugin: "codex-host",
      account: "mac-local",
      kind: "thread.needsInput",
      resourceId: "thr_bot_1",
    });

    // 5. Work scopes, sessions, questions, and history through real host parsers
    const scopesRaw = await mcpClient.callTool({ name: "_host_work_scopes", arguments: {} });
    const parsedScopes = workMappingMod.parseWorkScope(scopesRaw, workTracking.scope);
    expect(parsedScopes.invalidItems).toBe(0);
    expect([...parsedScopes.scopes.entries()]).toEqual([
      ["/Users/alice/Code/openteam", "openteam"],
      ["/Users/alice/Code/other-repo", "other-repo"],
    ]);

    const sessionsRaw = await mcpClient.callTool({
      name: "_host_work_sessions",
      arguments: { limit: 100, offset: 0 },
    });
    const parsedList = workMappingMod.parseWorkList(sessionsRaw, workTracking.list, parsedScopes.scopes);
    expect(parsedList.invalidItems).toBe(0);
    // thr_excluded_1 excluded by scope; thr_subagent_1 skipped by skipWhen isSubagent === true
    expect(parsedList.items.map((i: { externalId: string }) => i.externalId)).toEqual([
      "thr_bot_1",
      "thr_external_1",
    ]);

    const openQuestionsRaw = await mcpClient.callTool({
      name: "_host_work_questions",
      arguments: { threadId: "thr_bot_1" },
    });
    const parsedQuestions = workMappingMod.parseWorkQuestions(openQuestionsRaw, workTracking.questions!);
    expect(parsedQuestions).toEqual({ openCallIds: ["int_q1"], invalidItems: 0 });

    // Answer question and confirm Needs-me queue clears
    await mcpClient.callTool({
      name: "thread_answer",
      arguments: { thread: "codex://threads/thr_bot_1", interactionId: "int_q1", result: { approved: true } },
    });
    const clearedQuestionsRaw = await mcpClient.callTool({
      name: "_host_work_questions",
      arguments: { threadId: "thr_bot_1" },
    });
    expect(workMappingMod.parseWorkQuestions(clearedQuestionsRaw, workTracking.questions!)).toEqual({
      openCallIds: [],
      invalidItems: 0,
    });

    const historyRaw = await mcpClient.callTool({
      name: "_host_work_history",
      arguments: { threadId: "thr_bot_1", limit: 8 },
    });
    const parsedHistory = workMappingMod.parseWorkHistory(historyRaw, workTracking.history!);
    expect(parsedHistory).toEqual({
      context: "user: Implement CodexHost plugin\nassistant: Need confirmation on base branch.",
      invalidItems: 0,
    });

    // 6. Error redaction over real stdio wire
    const busyRes = await mcpClient.callTool({
      name: "thread_send",
      arguments: { thread: "thr_bot_1", message: "ping" },
    });
    expect(busyRes.isError).toBe(true);
    const busyText = (busyRes.content as Array<{ text: string }>)[0]!.text;
    expect(busyText).not.toContain(token);
    expect(JSON.parse(busyText)).toMatchObject({
      error: { code: "THREAD_BUSY" },
    });
  } finally {
    await mcpClient.close();
    mockServer.stop(true);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("bundled connector/server.mjs passes E2E Remote Web login-link mode (Relay/LAN) with NDJSON events, groups, roles, workspace files, and host parsers", async () => {
  const plugin = pluginCatalog.find((entry) => entry.key === "codex-host")!;
  const bundledSource = plugin.files!["connector/server.mjs"]!;

  const tempDir = await mkdtemp(join(tmpdir(), "codex-host-remote-e2e-"));
  const serverMjsPath = join(tempDir, "server.mjs");
  await writeFile(serverMjsPath, bundledSource, "utf8");

  const webToken = "web_remote_e2e_secret_456";
  const epoch = "11111111-2222-4333-8444-555555555555";
  const encoder = new TextEncoder();

  const mockServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${webToken}`) {
        return Response.json({ error: { code: "UNAUTHORIZED", message: "Denied" } }, { status: 401 });
      }
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/api/peer/v1/manifest") {
        return Response.json({
          version: "1.9.0",
          epoch,
          platform: "darwin",
          hostname: "Jackson-Mac",
          homeDir: "/Users/jackson",
          capabilities: { delegation: 1, workspaceFiles: 1 },
          projects: [
            { id: "proj-1", name: "openteam", path: "/Users/jackson/Code/openteam", threadIds: ["thr_web_1"] },
          ],
        });
      }
      if (req.method === "POST" && url.pathname === "/api/peer/v1/delegation") {
        const body = (await req.json()) as { operation: string; hopCount: number; input: Record<string, unknown> };
        expect(body.hopCount).toBe(1);
        if (body.operation === "listHarnesses") {
          return Response.json({ ok: true, value: { harnesses: [{ id: "codex" }, { id: "claude-code" }] } });
        }
        if (body.operation === "start") {
          return Response.json({
            ok: true,
            value: {
              threadId: "thr_web_1",
              status: "running",
              worktree: { path: "/Users/jackson/Code/openteam/.worktrees/feat-login", branch: body.input.worktree },
            },
          });
        }
        if (body.operation === "list") {
          return Response.json({
            ok: true,
            value: {
              threads: [
                {
                  threadId: "thr_web_1",
                  harnessId: "codex",
                  status: "running",
                  cwd: "/Users/jackson/Code/openteam",
                  title: "Login link delegation",
                  parentThreadId: "peer:abcdef01",
                  updatedAt: "2026-12-08T12:00:00.000Z",
                },
                {
                  threadId: "thr_web_sub",
                  harnessId: "codex",
                  status: "running",
                  cwd: "/Users/jackson/Code/openteam",
                  title: "Child subagent",
                  parentThreadId: "thr_web_1",
                  updatedAt: "2026-12-08T12:01:00.000Z",
                },
              ],
              nextCursor: null,
            },
          });
        }
        if (body.operation === "read") {
          if (body.input.view === "messages") {
            return Response.json({
              ok: true,
              value: {
                turns: [
                  { turnNumber: 1, messages: [{ role: "user", text: "Check repo" }, { role: "agent", text: "Checked" }] },
                ],
              },
            });
          }
          return Response.json({
            ok: true,
            value: {
              threadId: body.input.threadId,
              status: "running",
              pendingQuestions: [{ interactionId: "int_web_1" }],
            },
          });
        }
        return Response.json({ ok: true, value: { ok: true } });
      }
      if (req.method === "POST" && url.pathname === "/api/ch/v1/rpc") {
        const body = (await req.json()) as { method: string };
        if (body.method === "codexhost/harness/plugins/list") {
          return Response.json({ result: { plugins: [{ id: "codex", icon: "data:image/png;base64,aWNvbg==" }] } });
        }
        if (body.method === "codexhost/roles/list") {
          return Response.json({ result: { roles: [{ slug: "reviewer", name: "Code Reviewer" }] } });
        }
        if (body.method === "codexhost/groups/list") {
          return Response.json({ result: { rooms: [{ id: "room-1", title: "Architecture War Room" }] } });
        }
        return Response.json({ result: { ok: true, method: body.method } });
      }
      if (req.method === "GET" && url.pathname === "/api/peer/v1/workspace-files/search") {
        return Response.json({ items: [{ path: "README.md" }] });
      }
      if (req.method === "POST" && url.pathname === "/api/peer/v1/workspace-files/rpc") {
        const body = (await req.json()) as { rpcId: string; method: string };
        return Response.json({
          type: "server-response",
          rpcId: body.rpcId,
          result: { ok: true, value: { path: "README.md", text: "# OutcomeGo\n" } },
        });
      }
      if (req.method === "GET" && url.pathname === "/api/ch/v1/events") {
        const hasEpoch = url.searchParams.has("epoch");
        const lines = hasEpoch
          ? [
              JSON.stringify({ type: "hello", version: 1, cursor: { epoch, sequence: 7 }, reset: false }),
              JSON.stringify({
                type: "changed",
                cursor: { epoch, sequence: 8 },
                threadId: "thr_web_1",
                method: "turn/completed",
              }),
            ]
          : [
              JSON.stringify({ type: "hello", version: 1, cursor: { epoch, sequence: 7 }, reset: false }),
            ];
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: `Unknown ${url.pathname}` } }, { status: 404 });
    },
  });

  const loginLink = `http://127.0.0.1:${mockServer.port}/#token=${webToken}`;
  const transport = new StdioClientTransport({
    command: "bun",
    args: [serverMjsPath],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      CODEXHOST_LOGIN_LINK: loginLink,
    },
  });
  const mcpClient = new Client({ name: "codex-host-remote-e2e-client", version: "0.2.0" });

  try {
    await mcpClient.connect(transport);
    // Initial listTools runs live /api/peer/v1/manifest connectivity probe
    const listed = await mcpClient.listTools();
    expect(listed.tools).toHaveLength(31);

    const hostsRaw = await mcpClient.callTool({ name: "host_list", arguments: {} });
    const hosts = JSON.parse((hostsRaw.content as Array<{ text: string }>)[0]!.text);
    expect(hosts.mode).toBe("remote-web");
    expect(hosts.hosts[0].displayName).toBe("Jackson-Mac");

    const delegateRaw = await mcpClient.callTool({
      name: "delegate_start",
      arguments: {
        roleSlug: "reviewer",
        cwd: "/Users/jackson/Code/openteam",
        task: "Review PR",
        worktree: "feat/review",
      },
    });
    expect(delegateRaw.isError).toBeUndefined();
    expect(JSON.parse((delegateRaw.content as Array<{ text: string }>)[0]!.text).threadId).toBe("thr_web_1");

    const rolesRaw = await mcpClient.callTool({ name: "role_list", arguments: {} });
    expect(JSON.parse((rolesRaw.content as Array<{ text: string }>)[0]!.text).roles[0].slug).toBe("reviewer");

    const groupsRaw = await mcpClient.callTool({ name: "group_list", arguments: {} });
    expect(JSON.parse((groupsRaw.content as Array<{ text: string }>)[0]!.text).rooms[0].id).toBe("room-1");

    const fileReadRaw = await mcpClient.callTool({
      name: "workspace_file_read",
      arguments: { thread: "thr_web_1", path: "README.md", offset: 1, limit: 20 },
    });
    expect(JSON.parse((fileReadRaw.content as Array<{ text: string }>)[0]!.text).text).toBe("# OutcomeGo\n");

    const workMappingMod = await import(
      new URL("../../../apps/server/src/services/plugin/work-mapping.ts", import.meta.url).href
    );
    const eventsMod = await import(
      new URL("../../../apps/server/src/services/plugin/events.ts", import.meta.url).href
    );
    const workTracking = plugin.connections[0]!.workTracking!;

    // Verify NDJSON events through real host parsePollResult
    const baselineRaw = await mcpClient.callTool({
      name: "_host_events_poll",
      arguments: { cursor: null, waitSeconds: 10 },
    });
    const baseline = eventsMod.parsePollResult(baselineRaw);
    expect(baseline).toEqual({ events: [], cursor: `ch:${epoch}:7` });

    const nextRaw = await mcpClient.callTool({
      name: "_host_events_poll",
      arguments: { cursor: baseline.cursor, waitSeconds: 2 },
    });
    const next = eventsMod.parsePollResult(nextRaw);
    expect(next.cursor).toBe(`ch:${epoch}:8`);
    expect(next.events).toHaveLength(1);
    expect(next.events[0]).toMatchObject({
      id: `${epoch}:8`,
      kind: "thread.turn.completed",
      resourceId: "thr_web_1",
    });

    // Verify workTracking scopes, sessions (peer: top-level kept, nested subagent skipped), questions, history
    const scopesRaw = await mcpClient.callTool({ name: "_host_work_scopes", arguments: {} });
    const parsedScopes = workMappingMod.parseWorkScope(scopesRaw, workTracking.scope);
    expect([...parsedScopes.scopes.entries()]).toEqual([["/Users/jackson/Code/openteam", "openteam"]]);

    const sessionsRaw = await mcpClient.callTool({
      name: "_host_work_sessions",
      arguments: { limit: 50, offset: 0 },
    });
    const parsedSessions = workMappingMod.parseWorkList(sessionsRaw, workTracking.list, parsedScopes.scopes);
    expect(parsedSessions.items.map((i: { externalId: string }) => i.externalId)).toEqual(["thr_web_1"]);
    const sessionsBody = JSON.parse((sessionsRaw.content as Array<{ text: string }>)[0]!.text) as unknown;
    expect([...workMappingMod.parseWorkAgentIcons(sessionsBody, workTracking.list.agentIconsPath!)]).toEqual([
      ["codex", { url: "data:image/png;base64,aWNvbg==" }],
    ]);

    const questionsRaw = await mcpClient.callTool({
      name: "_host_work_questions",
      arguments: { threadId: "thr_web_1" },
    });
    expect(workMappingMod.parseWorkQuestions(questionsRaw, workTracking.questions!)).toEqual({
      openCallIds: ["int_web_1"],
      invalidItems: 0,
    });

    const historyRaw = await mcpClient.callTool({
      name: "_host_work_history",
      arguments: { threadId: "thr_web_1", limit: 8 },
    });
    expect(workMappingMod.parseWorkHistory(historyRaw, workTracking.history!)).toEqual({
      context: "user: Check repo\nassistant: Checked",
      invalidItems: 0,
    });
  } finally {
    await mcpClient.close();
    mockServer.stop(true);
    await rm(tempDir, { recursive: true, force: true });
  }
});
