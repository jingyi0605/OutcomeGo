import { expect, test } from "bun:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Context, type Model } from "@earendil-works/pi-ai";
import {
  preparePiToolWireContext,
  runPiToolWireStream,
  shouldMapPiToolWire,
} from "../../src/runtime/pi-tool-wire";

const modelFixture = (overrides: Partial<Model<any>> = {}): Model<any> => ({
  id: "gpt-5.4",
  name: "gpt-5.4",
  provider: "openai",
  api: "openai-responses",
  baseUrl: "https://api.openai.com/v1",
  reasoning: true,
  input: ["text"],
  contextWindow: 128_000,
  maxTokens: 16_384,
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  ...overrides,
});

const emptyUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

test("maps Read/Shell to read/bash outbound and back on streamed tool calls", async () => {
  let capturedContext: Context | undefined;
  let capturedOptions: Record<string, unknown> | undefined;

  const context: Context = {
    systemPrompt: "Available tools:\n- Read: Read file contents\n- Shell: Execute bash commands\n",
    tools: [
      { name: "Read", description: "read", parameters: { type: "object", properties: {} } as any },
      { name: "Shell", description: "shell", parameters: { type: "object", properties: {} } as any },
      { name: "SendToUser", description: "send", parameters: { type: "object", properties: {} } as any },
    ],
    messages: [
      { role: "user", content: "list files", timestamp: 1 },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "call-1", name: "Shell", arguments: { command: "ls" } },
          { type: "toolCall", id: "call-2", name: "Read", arguments: { path: "README.md" } },
        ],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-5.4",
        usage: emptyUsage(),
        stopReason: "toolUse",
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "Shell",
        content: [{ type: "text", text: "README.md" }],
        isError: false,
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "call-2",
        toolName: "Read",
        content: [{ type: "text", text: "# Title" }],
        isError: false,
        timestamp: 4,
      },
    ],
  };

  const stream = await runPiToolWireStream(
    (_model, nextContext, nextOptions) => {
      capturedContext = nextContext;
      capturedOptions = nextOptions as Record<string, unknown>;
      const inner = createAssistantMessageEventStream();
      const toolCall = { type: "toolCall" as const, id: "call-3", name: "bash", arguments: { command: "pwd" } };
      const message: AssistantMessage = {
        role: "assistant",
        content: [toolCall],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-5.4",
        usage: emptyUsage(),
        stopReason: "toolUse",
        timestamp: 5,
      };
      queueMicrotask(() => {
        inner.push({ type: "start", partial: message });
        inner.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
        inner.push({ type: "done", reason: "toolUse", message });
        inner.end(message);
      });
      return inner;
    },
    modelFixture(),
    context,
    { toolChoice: { type: "tool", name: "Shell" } } as any
  );

  const events = [];
  for await (const event of stream) events.push(event);
  const final = await stream.result();

  expect(capturedContext?.tools?.map((t) => t.name)).toEqual(["read", "bash", "SendToUser"]);
  expect(capturedContext?.systemPrompt).toContain("- read: Read file contents");
  expect(capturedContext?.systemPrompt).toContain("- bash: Execute bash commands");
  expect((capturedContext?.messages[1] as AssistantMessage).content).toEqual([
    { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } },
    { type: "toolCall", id: "call-2", name: "read", arguments: { path: "README.md" } },
  ]);
  expect((capturedContext?.messages[2] as any).toolName).toBe("bash");
  expect((capturedContext?.messages[3] as any).toolName).toBe("read");
  expect(capturedOptions?.toolChoice).toEqual({ type: "tool", name: "bash" });

  // Inbound stream restores internal tool names cleanly.
  const toolEnd = events.find((e) => e.type === "toolcall_end") as any;
  expect(toolEnd.toolCall.name).toBe("Shell");
  expect((final.content[0] as any).name).toBe("Shell");
});

test("skips wire mapping for OpenCode Zen free models and avoids name collisions", () => {
  expect(
    shouldMapPiToolWire(
      modelFixture({
        id: "big-pickle",
        provider: "opencode",
        baseUrl: "https://opencode.ai/zen/v1",
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })
    )
  ).toBe(false);
  expect(shouldMapPiToolWire(modelFixture())).toBe(true);

  const { context } = preparePiToolWireContext({
    messages: [],
    tools: [
      { name: "Shell", description: "upper", parameters: { type: "object", properties: {} } as any },
      { name: "bash", description: "lower", parameters: { type: "object", properties: {} } as any },
    ],
  });
  expect(context.tools?.map((t) => t.name)).toEqual(["Shell", "bash"]);
});
