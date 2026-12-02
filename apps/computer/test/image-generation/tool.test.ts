import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENERATE_IMAGE_TOOL } from "@outcomego/contracts/image-generation";
import { CHECK_GROUP_TASK_WORK } from "@outcomego/contracts/group-tasks";
import { agentFileIO } from "../../src/agent-file-io";
import { SAMPLE_IMAGE } from "../../src/image-generation/sample-image";
import type { PreparedImageProvider } from "../../src/image-generation/providers";
import type { ImageRequest, ImageResult } from "../../src/image-generation/response";
import { generateImageTool } from "../../src/image-generation/tool";
import { toolItem } from "../../src/runtime/content";
import { RuntimeTools } from "../../src/runtime/tools";
import type { ActiveTurn } from "../../src/runtime/types";

const prepared: PreparedImageProvider = { kind: "openai", baseUrl: "https://provider.example", headers: new Headers(), secrets: [] };
const configuration = {
  generateModel: { providerId: "openai", modelId: "generator" },
  editModel: { providerId: "openrouter", modelId: "editor" },
  maxCallsPerTurn: null,
};
const activeTurn = (cwd: string, overrides: Partial<ActiveTurn> = {}) => ({
  runtimeProfile: "agent", subagentType: null, accessMode: "full", requestSource: "turn",
  imageGeneration: configuration, imageGenerationCalls: 0, botId: crypto.randomUUID(),
  contextSessionId: crypto.randomUUID(), pluginNamespaces: [], cwd, ...overrides,
} as ActiveTurn);
const workspace = async () => realpath(await mkdtemp(join(tmpdir(), "image-tool-")));

test("selects the correct model, saves unique files, and can edit the previous result", async () => {
  const root = await workspace();
  const providers: string[] = [];
  const requests: ImageRequest[] = [];
  const tool = generateImageTool({
    prepare: async (providerId) => { providers.push(providerId); return prepared; },
    request: async (_provider, input) => { requests.push(input); return SAMPLE_IMAGE; },
  }, root);
  const active = activeTurn(root);
  try {
    const [first, second] = await Promise.all([1, 2].map((number) => tool.execute(active, `call-${number}`, {
      prompt: "Draw a tree", filename: "../.-树 图.jpeg", size: "1024x512",
    })));
    const firstPath = first!.details.path as string;
    expect(firstPath).toMatch(/\/generated-images\/树-图-\d{8}-\d{6}-[0-9a-f]{8}\.png$/);
    expect(first!.details.path).not.toBe(second!.details.path);
    expect(first!.details).toEqual({
      providerId: "openai", modelId: "generator", mode: "generate", inputImageCount: 0,
      path: firstPath, mimeType: "image/png", bytes: SAMPLE_IMAGE.bytes.length, durationMs: expect.any(Number),
    });
    expect(requests[0]).toMatchObject({ modelId: "generator", size: "1024x512", images: [] });
    const edited = await tool.execute(active, "edit", { prompt: "Make it green", input_images: [firstPath] });
    expect(edited.details).toMatchObject({ modelId: "editor", mode: "edit", inputImageCount: 1 });
    expect(providers).toEqual(["openai", "openai", "openrouter"]);
    expect(requests[2]?.images.map(({ bytes }) => bytes)).toEqual([SAMPLE_IMAGE.bytes]);
    expect(await readFile(firstPath)).toEqual(SAMPLE_IMAGE.bytes);
    expect((await readdir(join(root, "generated-images"))).length).toBe(3);
    expect(tool.description).toBe(GENERATE_IMAGE_TOOL.description);
    await expect(agentFileIO("write", firstPath, undefined, Buffer.from("replacement"), { exclusiveRoot: root }))
      .rejects.toThrow("EEXIST");
    expect(await readFile(firstPath)).toEqual(SAMPLE_IMAGE.bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the returned file uses the delivery path available in each turn", async () => {
  const root = await workspace();
  const tool = generateImageTool({ prepare: async () => prepared, request: async () => SAMPLE_IMAGE }, root);
  const turns = [
    [{ runtimeProfile: "subagent", subagentType: "executor", requestSource: "automation" }, "final result", false],
    [{ requestSource: "automation" }, "WakeParent", false],
    [{ directTextReply: true }, "SendRichMessageToUser", true],
    [{}, "SendToUser", true],
  ] as const;
  try {
    for (const [overrides, instruction, attachment] of turns) {
      const result = await tool.execute(activeTurn(root, overrides), "call", { prompt: "Draw a tree" });
      const text = result.content.map((part) => part.type === "text" ? part.text : "").join("");
      expect(text).toContain(instruction);
      expect(text.includes("file://")).toBe(attachment);
      if (!attachment) expect(text).not.toContain("SendToUser");
    }
    const call = { namespace: "cursor", toolName: "GenerateImage" };
    expect(toolItem("call", "CallDynamicTool", call, "inProgress").tool).toBe("GenerateImage");
    expect(toolItem("call", "CallDynamicTool", { ...call, namespace: "plugin" }, "inProgress").tool).toBe("CallDynamicTool");
    expect(toolItem("call", "CallDynamicTool", { ...call, toolName: "Other" }, "completed").tool).toBe("CallDynamicTool");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid input and disconnected providers cost nothing, and parallel calls reserve synchronously", async () => {
  const root = await workspace();
  const active = activeTurn(root, { imageGeneration: { ...configuration, maxCallsPerTurn: 1 } });
  let connected = false;
  let calls = 0;
  const tool = generateImageTool({
    prepare: async () => {
      if (!connected) throw new Error("Disconnected");
      await Promise.resolve();
      return prepared;
    },
    request: async () => { calls++; throw new Error("(HTTP 429): Rate limit"); },
  }, root);
  try {
    await expect(tool.execute(active, "bad-file", { prompt: "Edit the image", input_images: ["missing.png"] }))
      .rejects.toThrow("Copy it to the workspace");
    await expect(tool.execute(active, "offline", { prompt: "Draw" })).rejects.toThrow("Disconnected");
    expect(active.imageGenerationCalls).toBe(0);
    connected = true;
    await writeFile(join(root, "edit.png"), SAMPLE_IMAGE.bytes);
    const results = await Promise.allSettled([
      tool.execute(active, "generate", { prompt: "Draw" }),
      tool.execute(active, "edit", { prompt: "Edit", input_images: ["edit.png"] }),
      tool.execute(active, "other", { prompt: "Draw" }),
    ]);
    const messages = results.map((result) => result.status === "rejected" ? result.reason.message : "");
    expect(messages.filter((message) => message.includes("limit of 1"))).toHaveLength(2);
    expect(messages.filter((message) => message.includes("HTTP 429"))).toHaveLength(1);
    expect(calls).toBe(1);
    expect(active.imageGenerationCalls).toBe(1);
    expect(await readdir(root)).toEqual(["edit.png"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("timeout and user interruption stop the tool before a file can be published", async () => {
  const root = await workspace();
  const timeout = AbortSignal.timeout;
  const timer = new AbortController();
  const turn = new AbortController();
  const active = activeTurn(root, { pluginAbortController: turn });
  const phases = [timer, turn];
  const tool = generateImageTool({
    prepare: async () => prepared,
    request: async (_provider, _input, signal) => {
      phases.shift()?.abort();
      expect(signal.aborted).toBe(true);
      return SAMPLE_IMAGE;
    },
  }, root);
  try {
    AbortSignal.timeout = (milliseconds) => {
      expect(milliseconds).toBe(300_000);
      return phases[0] === timer ? timer.signal : timeout(milliseconds);
    };
    await expect(tool.execute(active, "timeout", { prompt: "Draw" })).rejects.toThrow("timed out after 300 seconds");
    await expect(tool.execute(active, "interrupt", { prompt: "Draw" })).rejects.toThrow("cancelled");
    expect(await readdir(root)).toEqual([]);
  } finally {
    AbortSignal.timeout = timeout;
    await rm(root, { recursive: true, force: true });
  }
});

test("group generation waits for the existing task claim gate", async () => {
  const root = await workspace();
  let allowed = false;
  let calls = 0;
  const actions: string[] = [];
  const service = {
    prepare: async () => prepared,
    request: async (): Promise<ImageResult> => { calls++; return SAMPLE_IMAGE; },
  };
  const runtime = Object.assign(new RuntimeTools({} as never, "http://unused.invalid", "fixture", root, root, undefined, undefined, service), {
    privateControl: async (_active: ActiveTurn, _callId: string, tool: string) => {
      actions.push(tool);
      return { allowed };
    },
  }) as unknown as {
    callDynamicTool(turn: ActiveTurn, id: string, input: unknown): Promise<unknown>;
  };
  const active = activeTurn(root, { groupTurn: true, groupTasksEnabled: true, channelId: "room" });
  const run = () => runtime.callDynamicTool(active, "call", {
    namespace: "cursor", toolName: "GenerateImage", arguments: { prompt: "Draw a tree" },
  });
  try {
    await expect(run()).rejects.toThrow("verify the active group task claim");
    expect(calls).toBe(0);
    allowed = true;
    await run();
    expect(calls).toBe(1);
    expect(actions).toEqual([CHECK_GROUP_TASK_WORK, CHECK_GROUP_TASK_WORK]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
