import { expect, test } from "bun:test";
import type { BotMessage } from "../../src/bot-compaction";
import { routeEvent } from "../../src/runtime/events";
import type { ActiveTurn } from "../../src/runtime/types";

test("failed tool events keep the error flag in the persisted result", () => {
  const events: any[] = [];
  const active = {
    turnId: "turn",
    toolArgs: new Map(),
    queue: { push: (event: any) => events.push(event) },
  } as unknown as ActiveTurn;
  routeEvent(undefined, active, {
    type: "tool_execution_end",
    toolCallId: "task",
    toolName: "Task",
    isError: true,
    result: { content: [{ type: "text", text: "Review rejected the request" }], details: {} },
  } as any);
  expect(events[0].item.status).toBe("failed");
  expect(events[0].item.result.isError).toBe(true);
});

test("a computerUse turn ends when the model ends it, with no extra verification prompt", async () => {
  const { ComputerRuntime } = await import("../../src/runtime");
  const runtime = new ComputerRuntime() as any;
  runtime.compaction = { beginUserQuery: async () => {}, settleAtTurnEnd: async () => null, parkBackground() {} };
  runtime.cleanup = async () => {};
  const prompts: string[] = [];
  const events: any[] = [];
  const active = {
    subagentType: "computerUse", requestSource: "subagent", lastStopReason: "stop", turnId: "turn", runId: "run",
    contextSessionId: "context", instructions: "Open the fixture page.", attachmentTempDirectories: [], sentMessageCount: 0,
    session: { prompt: async (text: string) => { prompts.push(text); }, messages: [], getContextUsage: () => undefined, getAllTools: () => [], getActiveToolNames: () => [] },
    queue: { push: (event: any) => events.push(event), end() {} },
  } as any;
  await runtime.execute(active, "Open the fixture page.", []);
  expect(prompts).toEqual(["Open the fixture page."]);
  expect(events.at(-1)).toMatchObject({ type: "turn.completed", status: "completed" });
});

test("the computerUse breaker counts only real consecutive failures", async () => {
  const { observeGraphicalToolResult, COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES } = await import("../../src/runtime/graphical-completion");
  const active = { subagentType: "computerUse" } as ActiveTurn;
  for (let i = 0; i < COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES - 1; i++) observeGraphicalToolResult(active, true, "net::ERR_CONNECTION_REFUSED");
  observeGraphicalToolResult(active, true, "Operation aborted");
  expect(active.toolFailureBreakerTripped).toBeUndefined();
  observeGraphicalToolResult(active, false, "Clicked");
  expect(active.toolFailureStreak).toEqual([]);
  for (let i = 0; i < COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES; i++) observeGraphicalToolResult(active, true, "net::ERR_CONNECTION_REFUSED");
  expect(active.toolFailureBreakerTripped).toBe(true);
  expect(active.endTurnRequested).toBe(true);
  const executor = { subagentType: "executor" } as ActiveTurn;
  for (let i = 0; i < 30; i++) observeGraphicalToolResult(executor, true, "failed");
  expect(executor.toolFailureBreakerTripped).toBeUndefined();
});

test("a computerUse report with leaked tool-call markup becomes a blocked report", async () => {
  const { blockedReportForRawToolCall } = await import("../../src/runtime/graphical-completion");
  expect(blockedReportForRawToolCall("Status: done\nI opened the page.\n<function=browser_click>{\"ref\":\"e1\"}</function>")).toBe(
    "Status: blocked\n\nI tried to call browser_click, which I do not have here, so that step was not done.\n\nI opened the page."
  );
  expect(blockedReportForRawToolCall("<tool_call>{}</tool_call>")).toBe(
    "Status: blocked\n\nI tried to call a tool, which I do not have here, so that step was not done."
  );
  expect(blockedReportForRawToolCall("Status: done\nAll set.")).toBeUndefined();
  const { graphicalFinalReport } = await import("../../src/runtime/graphical-completion");
  const active = { subagentType: "computerUse", runId: "r", lastAgentMessage: { id: "assistant:r:3", text: "Done.\n<tool_call>{}</tool_call>" } } as any;
  // The relayed report replaces the leaked text in place.
  expect(graphicalFinalReport(active, [])).toEqual({ id: "assistant:r:3", text: "Status: blocked\n\nI tried to call a tool, which I do not have here, so that step was not done.\n\nDone." });
  expect(graphicalFinalReport({ ...active, subagentType: "executor" }, [])).toBeNull();
});

test("a computer that fails 20 calls in a row ends the worker with the blocked report", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { InMemoryCredentialStore, normalizeContext } = await import("@earendil-works/pi-ai");
  const { streamSimple } = await import("@earendil-works/pi-ai/api/openai-completions");
  const { ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { BotCompactionArchiveStore, BotCompactionCoordinator } = await import("../../src/bot-compaction");
  const { ComputerRuntime } = await import("../../src/runtime");
  const root = await mkdtemp(join(tmpdir(), "graphical-breaker-"));
  const model: any = {
    id: "breaker-fixture", name: "Breaker fixture", provider: "openai", api: "openai-completions",
    baseUrl: "https://offline.invalid/v1", reasoning: false, input: ["text", "image"], contextWindow: 100_000,
    maxTokens: 4_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  let requests = 0;
  try {
    const provider = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
    provider.checkAuth = async () => ({ type: "api_key" });
    provider.streamSimple = (_model, context, options) => streamSimple(model, normalizeContext(context), {
      ...options, apiKey: "fixture", maxRetries: 0,
      fetch: (async () => {
        requests++;
        const content = requests === 1 ? "Opening the booking page now." : null;
        const delta = { role: "assistant", ...(content ? { content } : {}), tool_calls: [{ index: 0, id: `click-${requests}`, type: "function", function: { name: "Lookup", arguments: "{}" } }] };
        const chunks = [
          { choices: [{ index: 0, delta, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } },
        ];
        return new Response(chunks.map(chunk => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: model.id, ...chunk })}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      }) as unknown as typeof fetch,
    });
    const runtime = new ComputerRuntime() as any;
    runtime.agentDir = root;
    runtime.modelRuntime = provider;
    runtime.resolveModel = () => model;
    runtime.compaction = new BotCompactionCoordinator(new BotCompactionArchiveStore(join(root, "archives")), 0);
    runtime.cleanup = async (active: any) => active.session?.dispose();
    runtime.tools = {
      customTools: () => [{ name: "Lookup", label: "Lookup", description: "Read the desktop", parameters: { type: "object", properties: {} },
        execute: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:9222"); } }],
      acknowledgeToolOutcomes: async () => {},
    };
    const events: any[] = [];
    const active: any = {
      contextSessionId: crypto.randomUUID(), runId: "breaker-run", turnId: "breaker-turn",
      modelRef: { providerId: model.provider, modelId: model.id }, reasoning: "off", cwd: root,
      instructions: "Operate the desktop.", subagentType: "computerUse", requestSource: "subagent",
      userInfoMessage: null, pluginAbortController: new AbortController(),
      queue: { push: (event: any) => events.push(event), end() {} }, toolArgs: new Map(), startedItems: new Set(),
      assistantOrdinal: 0, attachmentTempDirectories: [], sentMessageCount: 0,
    };
    const manager = SessionManager.create(root, join(root, "sessions"), { id: active.contextSessionId });
    const session = await runtime.createStandaloneSession(root, active.instructions, manager, active, active.modelRef);
    active.session = session;
    runtime.bindTurnStop(active, session);
    session.subscribe((event: any) => runtime.routeEvent(active, event));
    await runtime.execute(active, "Book the table.", []);
    expect(requests).toBe(20);
    const reports = events.filter((event) => event.type === "item.completed" && event.item.type === "agentMessage");
    expect(reports.at(-1).item.text).toBe([
      "Status: blocked",
      "The computer is unreachable: the last 20 tool calls all failed with no success in between, so the helper stopped. Last errors: tool_error (20).",
      "Its last update:\n\nOpening the booking page now.",
    ].join("\n\n"));
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", status: "completed" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the no-progress counter counts identical pointer actions and ignores everything else", async () => {
  const { observeRepeatedPointerAction, resetNoProgress, NO_PROGRESS_HINT_AT, NO_PROGRESS_ABORT_AT } = await import("../../src/runtime/graphical-completion");
  const active = { subagentType: "computerUse" } as ActiveTurn;
  const click = { action: "click", x: 1046, y: 141 };
  const levels: string[] = [];
  for (let i = 1; i <= NO_PROGRESS_ABORT_AT; i++) {
    // The description is free text and changes between calls; it must not count as a different action.
    const observed = observeRepeatedPointerAction(active, [{ ...click, description: `attempt ${i}` }]);
    expect(observed.count).toBe(i);
    levels.push(observed.level);
  }
  expect(levels.slice(0, NO_PROGRESS_HINT_AT - 1).every((level) => level === "none")).toBe(true);
  expect(levels.slice(NO_PROGRESS_HINT_AT - 1, NO_PROGRESS_ABORT_AT - 1).every((level) => level === "hint")).toBe(true);
  expect(levels.at(-1)).toBe("abort");
  expect(observeRepeatedPointerAction(active, [click]).action).toBe("click at (1046, 141)");

  // Screenshots and waits neither count nor break the streak.
  const quiet = { subagentType: "computerUse" } as ActiveTurn;
  observeRepeatedPointerAction(quiet, [click]);
  observeRepeatedPointerAction(quiet, [{ action: "screenshot" }]);
  observeRepeatedPointerAction(quiet, [{ action: "wait", durationMs: 500 }]);
  expect(observeRepeatedPointerAction(quiet, [click]).count).toBe(2);

  // A different coordinate, typing, a key press, a scroll or a browser call starts over.
  for (const other of [[{ action: "click", x: 1046, y: 142 }], [{ action: "type", text: "a" }], [{ action: "key", key: "Return" }], [{ action: "scroll", direction: "down", amount: 3 }]]) {
    const fresh = { subagentType: "computerUse" } as ActiveTurn;
    for (let i = 0; i < NO_PROGRESS_ABORT_AT - 1; i++) observeRepeatedPointerAction(fresh, [click]);
    observeRepeatedPointerAction(fresh, other as any);
    expect(observeRepeatedPointerAction(fresh, [click]).count).toBeLessThanOrEqual(1);
  }
  const browsed = { subagentType: "computerUse" } as ActiveTurn;
  for (let i = 0; i < 5; i++) observeRepeatedPointerAction(browsed, [click]);
  resetNoProgress(browsed);
  expect(observeRepeatedPointerAction(browsed, [click]).count).toBe(1);

  // Repeated scrolling or typing is ordinary use, and only a computerUse worker is watched.
  const scrolling = { subagentType: "computerUse" } as ActiveTurn;
  for (let i = 0; i < 20; i++) expect(observeRepeatedPointerAction(scrolling, [{ action: "scroll", direction: "down", amount: 3 }]).level).toBe("none");
  const executor = { subagentType: "executor" } as ActiveTurn;
  for (let i = 0; i < 20; i++) expect(observeRepeatedPointerAction(executor, [click]).level).toBe("none");
});

test("a stuck worker's report names the action and the last screenshot", async () => {
  const { graphicalFinalReport, tripNoProgressBreaker, observeRepeatedPointerAction, NO_PROGRESS_ABORT_AT } = await import("../../src/runtime/graphical-completion");
  const active = { subagentType: "computerUse", runId: "run-1", lastComputerScreenshotPath: "/workspace/shared/screenshots/bot-computer-1.png" } as ActiveTurn;
  let observed = observeRepeatedPointerAction(active, [{ action: "click", x: 5, y: 6 }]);
  for (let i = 1; i < NO_PROGRESS_ABORT_AT; i++) observed = observeRepeatedPointerAction(active, [{ action: "click", x: 5, y: 6 }]);
  expect(observed.level).toBe("abort");
  tripNoProgressBreaker(active, observed);
  expect(active.endTurnRequested).toBe(true);
  const messages = [{ role: "assistant", content: [{ type: "text", text: "Pressing Search again." }] }] as unknown as BotMessage[];
  expect(graphicalFinalReport(active, messages)).toEqual({
    id: "assistant:run-1:no-progress",
    text: [
      "Status: blocked",
      "The helper is stuck: it repeated the same action (click at (5, 6)) 8 times in a row and the screen did not change as expected, so it was stopped.",
      "Last screenshot: file:///workspace/shared/screenshots/bot-computer-1.png",
      "Its last update:\n\nPressing Search again.",
    ].join("\n\n"),
  });
});

test("Computer warns on the 4th identical click and stops on the 8th without running it", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { RuntimeTools } = await import("../../src/runtime/tools");
  const root = await mkdtemp(join(tmpdir(), "no-progress-"));
  try {
    const png = Buffer.alloc(32);
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(800, 20);
    const executed: string[] = [];
    const screens = { actComputerUse: async (_bot: string, _cwd: string, actions: Array<{ action: string }>) => { executed.push(actions[0]!.action); return png; } };
    const tools = new RuntimeTools(screens as never, "http://unused.invalid", "test", root, root) as any;
    const active = { subagentType: "computerUse", runId: "run", botId: "bot", screenBotId: "bot", cwd: root, lastGraphicalSurface: "computer" } as ActiveTurn;
    const click = { action: "click", x: 1046, y: 141, description: "Click Search" };
    const texts: string[] = [];
    for (let i = 1; i < 8; i++) {
      const result = await tools.callComputerUse(active, click);
      texts.push(result.content[0].text);
      expect(result.terminate).toBeUndefined();
    }
    expect(texts.slice(0, 3).some((text) => text.includes("No-progress warning"))).toBe(false);
    for (const text of texts.slice(3)) expect(text).toContain("No-progress warning");
    expect(texts[3]).toContain("repeated this exact action 4 times");
    expect(texts[6]).toContain("repeated this exact action 7 times");
    expect(active.lastComputerScreenshotPath).toContain("bot-computer-");

    const stopped = await tools.callComputerUse(active, click);
    expect(stopped.terminate).toBe(true);
    expect(stopped.content[0].text).toContain("the same action (click at (1046, 141)) was requested 8 times in a row");
    expect(executed.length).toBe(7);
    expect(active.endTurnRequested).toBe(true);
    expect(active.noProgressBreakerTripped).toMatchObject({ count: 8, action: "click at (1046, 141)", screenshotPath: active.lastComputerScreenshotPath });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a worker that keeps clicking the same spot is stopped after 8 clicks with the stuck report", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { InMemoryCredentialStore, normalizeContext } = await import("@earendil-works/pi-ai");
  const { streamSimple } = await import("@earendil-works/pi-ai/api/openai-completions");
  const { ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { BotCompactionArchiveStore, BotCompactionCoordinator } = await import("../../src/bot-compaction");
  const { ComputerRuntime } = await import("../../src/runtime");
  const { RuntimeTools } = await import("../../src/runtime/tools");
  const root = await mkdtemp(join(tmpdir(), "no-progress-loop-"));
  const model: any = {
    id: "loop-fixture", name: "Loop fixture", provider: "openai", api: "openai-completions",
    baseUrl: "https://offline.invalid/v1", reasoning: false, input: ["text", "image"], contextWindow: 100_000,
    maxTokens: 4_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  let requests = 0;
  try {
    const provider = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
    provider.checkAuth = async () => ({ type: "api_key" });
    provider.streamSimple = (_model, context, options) => streamSimple(model, normalizeContext(context), {
      ...options, apiKey: "fixture", maxRetries: 0,
      fetch: (async () => {
        requests++;
        const content = requests === 1 ? "Pressing the Search button." : null;
        const args = JSON.stringify({ action: "click", x: 1046, y: 141, description: `Click Search (${requests})` });
        const delta = { role: "assistant", ...(content ? { content } : {}), tool_calls: [{ index: 0, id: `click-${requests}`, type: "function", function: { name: "Computer", arguments: args } }] };
        const chunks = [
          { choices: [{ index: 0, delta, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } },
        ];
        return new Response(chunks.map(chunk => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: model.id, ...chunk })}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      }) as unknown as typeof fetch,
    });
    const png = Buffer.alloc(32);
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(800, 20);
    let clicksRun = 0;
    const screens = { actComputerUse: async () => { clicksRun++; return png; } };
    const realTools = new RuntimeTools(screens as never, "http://unused.invalid", "test", root, root) as any;
    const runtime = new ComputerRuntime() as any;
    runtime.agentDir = root;
    runtime.modelRuntime = provider;
    runtime.resolveModel = () => model;
    runtime.compaction = new BotCompactionCoordinator(new BotCompactionArchiveStore(join(root, "archives")), 0);
    runtime.cleanup = async (active: any) => active.session?.dispose();
    const events: any[] = [];
    const active: any = {
      contextSessionId: crypto.randomUUID(), runId: "loop-run", turnId: "loop-turn", botId: "bot", screenBotId: "bot",
      modelRef: { providerId: model.provider, modelId: model.id }, reasoning: "off", cwd: root, lastGraphicalSurface: "computer",
      instructions: "Operate the desktop.", subagentType: "computerUse", requestSource: "subagent",
      userInfoMessage: null, pluginAbortController: new AbortController(),
      queue: { push: (event: any) => events.push(event), end() {} }, toolArgs: new Map(), startedItems: new Set(),
      assistantOrdinal: 0, attachmentTempDirectories: [], sentMessageCount: 0,
    };
    runtime.tools = {
      customTools: () => [{
        name: "Computer", label: "Computer", description: "Control the desktop", parameters: { type: "object", additionalProperties: true },
        execute: (_callId: string, args: unknown) => realTools.callComputerUse(active, args),
      }],
      acknowledgeToolOutcomes: async () => {},
    };
    const manager = SessionManager.create(root, join(root, "sessions"), { id: active.contextSessionId });
    const session = await runtime.createStandaloneSession(root, active.instructions, manager, active, active.modelRef);
    active.session = session;
    runtime.bindTurnStop(active, session);
    session.subscribe((event: any) => runtime.routeEvent(active, event));
    await runtime.execute(active, "Search for a power supply.", []);
    // Seven clicks ran; the eighth request was refused and ended the turn.
    expect(clicksRun).toBe(7);
    expect(requests).toBe(8);
    const reports = events.filter((event) => event.type === "item.completed" && event.item.type === "agentMessage");
    expect(reports.at(-1).item.text).toContain("Status: blocked");
    expect(reports.at(-1).item.text).toContain("repeated the same action (click at (1046, 141)) 8 times in a row");
    expect(reports.at(-1).item.text).toContain("Last screenshot: file://");
    expect(reports.at(-1).item.text).toContain("Pressing the Search button.");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", status: "completed" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
