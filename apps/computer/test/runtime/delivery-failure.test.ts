import { expect, test } from "bun:test";
import { ComputerRuntime, MAX_REPLY_NUDGES, REPLY_NUDGE_PROMPT, UNSENT_TEXT_NUDGE_PROMPT } from "../../src/runtime";
import { routeEvent } from "../../src/runtime/events";
import { RuntimeTools } from "../../src/runtime/tools";

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const call = (id: string, name: string, args: unknown = {}) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const result = (id: string, isError = false) => ({ role: "toolResult", toolCallId: id, isError, content: [] });
const ack = [call("ack", "SendToUser", { content: "On it." }), result("ack")];
const task = [call("task", "CallDynamicTool", { namespace: "cursor", toolName: "Task", arguments: { prompt: "x" } }), result("task")];
const memory = [call("memory", "UpdateMemory", { action: "write", fact: "x" }), result("memory")];
const closing = (text: string) => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] });

function fixture(options: { sent?: number; endTurn?: boolean; requestSource?: string; messages: any[]; onPrompt?: (prompt: string, active: any) => void }) {
  const runtime = new ComputerRuntime() as any;
  const events: any[] = [];
  const prompts: string[] = [];
  const active: any = {
    contextSessionId: "fixture", runId: "fixture", turnId: "fixture", botId: "fixture",
    runtimeProfile: "agent", subagentType: null, requestSource: options.requestSource ?? "turn",
    modelRef: { providerId: "fixture", modelId: "fixture" }, instructions: "fixture",
    sentMessageCount: options.sent ?? 0, endTurnRequested: options.endTurn, lastStopReason: "stop",
    attachmentTempDirectories: [], toolArgs: new Map(), pluginAbortController: new AbortController(),
    queue: { push: (event: any) => events.push(event), end() {} },
  };
  const messages = [user("<timestamp>now</timestamp>\n<user_query>do it</user_query>"), ...options.messages];
  active.session = {
    async prompt(prompt: string) {
      if (prompts.length || prompt !== "fixture") prompts.push(prompt);
      else prompts.push("turn");
      if (prompt !== "fixture") messages.push(user(prompt));
      options.onPrompt?.(prompt, active);
    },
    getContextUsage: () => undefined, getAllTools: () => [], getActiveToolNames: () => [], messages,
  };
  runtime.compaction = { beginUserQuery: async () => {}, settleAtTurnEnd: async () => null, parkBackground() {} };
  runtime.cleanup = async () => {};
  return { runtime, active, events, prompts, messages };
}

test("a rejected attachment after end_turn settles the turn without a nudge or a failure", async () => {
  const { runtime, active, events, prompts } = fixture({
    messages: [],
    onPrompt: (_prompt, active) => {
      active.sentMessageCount = 1;
      active.endTurnRequested = true;
      routeEvent(undefined, active, { type: "tool_execution_start", toolCallId: "zip", toolName: "SendToUser", args: { type: "attachment", url: "file:///workspace/result.zip" } } as any);
      routeEvent(undefined, active, { type: "tool_execution_end", toolCallId: "zip", toolName: "SendToUser", isError: true, result: { content: [{ type: "text", text: "The turn has ended after delivery; wait for the next user message." }] } } as any);
    },
  });
  await runtime.execute(active, "fixture", []);
  expect(events.find((event) => event.type === "turn.completed")).toMatchObject({ status: "completed" });
  expect(prompts).toEqual(["turn"]);
});

test("a turn that never sends is nudged up to three times and still settles as completed", async () => {
  const { runtime, active, events, prompts } = fixture({ messages: [] });
  await runtime.execute(active, "fixture", []);
  expect(MAX_REPLY_NUDGES).toBe(3);
  expect(prompts).toEqual(["turn", REPLY_NUDGE_PROMPT, REPLY_NUDGE_PROMPT, REPLY_NUDGE_PROMPT]);
  expect(events.find((event) => event.type === "turn.completed")).toMatchObject({ status: "completed" });
});

test("reply nudges stop once something is delivered", async () => {
  const { runtime, active, prompts } = fixture({
    messages: [],
    onPrompt: (prompt, active) => { if (prompt === REPLY_NUDGE_PROMPT) { active.sentMessageCount = 1; active.endTurnRequested = true; } },
  });
  await runtime.execute(active, "fixture", []);
  expect(prompts).toEqual(["turn", REPLY_NUDGE_PROMPT]);
});

test("an uncertain external receipt stops automatic text redelivery", async () => {
  const requests: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push(await request.json());
      return Response.json({ sent: false, delivery_failed: true, external: { status: "uncertain" } });
    },
  });
  try {
    const tools = new RuntimeTools({} as never, server.url.origin, "fixture-token", "/tmp", "/tmp");
    const { runtime, active, prompts } = fixture({
      messages: [],
      onPrompt: (_prompt, active) => {
        active.directTextDelivery = tools.deliverAssistantText(active, "text:assistant:fixture:1", "Reply", true);
      },
    });
    active.directTextReply = true;
    active.failedResponseSends = new Set<string>();
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn"]);
    expect(requests).toHaveLength(1);
    expect(active.sentMessageCount).toBe(0);
    expect(active.directTextDeliveryNotice).toContain("Do not send that reply again.");
  } finally {
    server.stop(true);
  }
});

// As in the reference, an acknowledged turn that ends on silent tool calls gets no closing nudge.
for (const [name, messages] of [
  ["a background dispatch", task],
  ["a memory save", memory],
] as const) {
  test(`an acknowledgement followed by ${name} settles without a nudge`, async () => {
    const { runtime, active, events, prompts } = fixture({ sent: 1, messages: [...ack, ...messages, { role: "assistant", content: [] }] });
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn"]);
    expect(events.find((event) => event.type === "turn.completed")).toMatchObject({ status: "completed" });
  });
}

// An acknowledgement made sentMessageCount 1, so a final answer written as plain text was lost without a nudge.
test("an acknowledged turn that ends on plain text is asked once whether to send it", async () => {
  const { runtime, active, events, prompts } = fixture({ sent: 1, messages: [...ack, ...task, closing("Invoice 44,750 yuan is required.")] });
  await runtime.execute(active, "fixture", []);
  expect(prompts).toEqual(["turn", UNSENT_TEXT_NUDGE_PROMPT]);
  expect(events.find((event) => event.type === "turn.completed")).toMatchObject({ status: "completed" });
});

test("a background result wake that ends on plain text is asked once, and one that ends silently is not", async () => {
  const spoken = fixture({ requestSource: "background-revival", messages: [closing("The contract names a 6% invoice.")] });
  await spoken.runtime.execute(spoken.active, "fixture", []);
  expect(spoken.prompts).toEqual(["turn", UNSENT_TEXT_NUDGE_PROMPT]);

  const silent = fixture({ requestSource: "background-revival", messages: [{ role: "assistant", stopReason: "stop", content: [] }] });
  await silent.runtime.execute(silent.active, "fixture", []);
  expect(silent.prompts).toEqual(["turn"]);

  for (const silentText of ["NO_REPLY", "（这条刚报过，不重复。）", "(no change.)"]) {
    const marker = fixture({ requestSource: "background-revival", messages: [closing(silentText)] });
    await marker.runtime.execute(marker.active, "fixture", []);
    expect(marker.prompts).toEqual(["turn"]);
  }
});

test("text that was already delivered or is the saved result gets no unsent-text nudge", async () => {
  for (const variant of ["end_turn", "direct text", "automation", "agent", "tool call", "thinking only"] as const) {
    const { runtime, active, prompts } = fixture({
      requestSource: variant === "automation" || variant === "agent" ? variant : "turn",
      sent: 1,
      endTurn: variant === "end_turn" ? true : undefined,
      messages: [
        ...ack,
        variant === "tool call"
          ? { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Sending." }, { type: "toolCall", id: "x", name: "SendToUser", arguments: {} }] }
          : variant === "thinking only"
            ? { role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: "Draft answer." }] }
            : closing("Done."),
      ],
    });
    if (variant === "direct text") active.directTextReply = true;
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn"]);
  }
});

test("closing text after a reply that already reported the work is not asked for again", async () => {
  const send = (id: string, args: unknown = { content: "Reminder set for 13:00." }, isError = false) =>
    [call(id, "SendToUser", args), result(id, isError)];
  const reminder = user("<system_reminder>\nSend a progress note.\n</system_reminder>");
  const reported = [
    [...ack, ...task, ...send("report"), closing("Done.")],
    [...ack, ...task, reminder, ...send("report"), closing("Done.")],
  ];
  for (const messages of reported) {
    const { runtime, active, prompts } = fixture({ sent: 2, messages });
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn"]);
  }

  const stillOwed = [
    // Only acknowledgements went out: the closing text may be the answer.
    [...ack, ...send("second"), closing("The answer is 42.")],
    // A refused call is not work.
    [call("gate", "Shell"), result("gate", true), ...ack, closing("The answer is 42.")],
    // An attachment can still be followed by a question.
    [...ack, ...task, ...send("file", { type: "attachment", url: "file:///workspace/a.xlsx" }), closing("Draft the email too?")],
    // The last send failed, so nothing reported the result.
    [...ack, ...task, ...send("failed", { content: "Done." }, true), closing("Done.")],
    // Work done for an earlier message does not count for the current one.
    [...ack, ...task, user("and the other one?"), ...send("next"), closing("It is 42.")],
  ];
  for (const messages of stillOwed) {
    const { runtime, active, prompts } = fixture({ sent: 1, messages });
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn", UNSENT_TEXT_NUDGE_PROMPT]);
  }
});

test("routine runs and cancelled turns get no nudge", async () => {
  for (const variant of ["automation", "cancelled"] as const) {
    const { runtime, active, events, prompts } = fixture({
      requestSource: variant === "automation" ? "automation" : "turn",
      messages: [...ack, ...task],
      sent: 1,
      onPrompt: (_prompt, active) => { if (variant === "cancelled") active.pluginAbortController.abort(); },
    });
    await runtime.execute(active, "fixture", []);
    expect(prompts).toEqual(["turn"]);
    expect(events.find((event) => event.type === "turn.completed").status).toBe(variant === "cancelled" ? "interrupted" : "completed");
  }
});

test("a provider failure still fails the turn", async () => {
  const { runtime, active, events } = fixture({ messages: [], onPrompt: () => { throw new Error("Provider unavailable"); } });
  await runtime.execute(active, "fixture", []);
  const completion = events.find((event) => event.type === "turn.completed");
  expect(completion.status).toBe("failed");
  expect(completion.error.message).toContain("Provider unavailable");
});
