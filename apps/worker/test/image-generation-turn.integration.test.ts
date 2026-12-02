import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerTurnRequest } from "@outcomego/contracts";
import { setTimeout as delay } from "node:timers/promises";
import { Effect } from "effect";
import { AppService } from "../../server/src/app-service";
import { WakeWorker } from "../src/worker";
import { turnResponse } from "./fixtures/turn-response";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!databaseUrl)("dispatches live image settings with ordinary, routine, and eligible child turns", async () => {
  const root = await mkdtemp(join(tmpdir(), "image-worker-"));
  const turns: ComputerTurnRequest[] = [];
  const fixtureErrors: unknown[] = [];
  const model = { providerId: "openai", modelId: "image" };
  const editor = { providerId: "openrouter", modelId: "editor" };
  const inherited = { generateModel: model, editModel: model, maxCallsPerTurn: 2 };
  const overridden = { ...inherited, editModel: editor };
  const keys = ["DATABASE_URL", "OUTCOMEGO_COMPUTER_URL", "OUTCOMEGO_CONTROL_TOKEN", "OUTCOMEGO_WORKSPACE_ROOT", "OUTCOMEGO_AGENT_DATA_ROOT"] as const;
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  let app: AppService | undefined;
  let worker: WakeWorker | undefined;
  let botId: string | undefined;

  const computer = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/health") return Response.json({ status: "ready", inference: { ready: true, authenticated: true } });
      if (path === "/v1/task-capabilities") return Response.json({ desktopAvailable: true, boxAvailable: true });
      if (path === "/v1/agent-stores" && request.method === "GET") return Response.json({ agents: [] });
      if (path === "/v1/infer") return Response.json({ text: "NONE" });
      if (path === "/v1/directories") {
        const { paths } = await request.json() as { paths: string[] };
        await Promise.all(paths.map((directory) => mkdir(directory, { recursive: true })));
        return Response.json({ directories: paths });
      }
      if (path.startsWith("/v1/context-sessions/") && request.method === "GET") {
        return Response.json({ type: "context.state", contextSessionId: path.split("/").at(-1), epoch: 0, archives: [] });
      }
      if (path !== "/v1/turns") return Response.json({ ok: true, quarantined: [] });
      const input = await request.json() as ComputerTurnRequest;
      turns.push(input);
      return turnResponse(async () => {
        if (input.content.includes("Start image workers") && !input.subagentType) {
          for (const type of ["executor", "knowledgeWork", "computerUse"]) {
            try {
              await Effect.runPromise(app!.handleDynamicTool({
                runId: input.runId, botId: input.botId, conversationId: input.conversationId,
                channelId: input.channelId, deliveryId: input.deliveryId, callId: crypto.randomUUID(),
                tool: "Task", arguments: {
                  subagent_type: type, description: `Check image settings for ${type}`,
                  prompt: `Image settings fixture worker: ${type}`,
                },
              }));
            } catch (error) {
              fixtureErrors.push(error);
              throw error;
            }
          }
        }
        return [
          {
            type: "session.attached", runtimeEngine: "pi", inferenceProvider: "openai-codex",
            contextSessionId: input.contextSessionId, sessionId: input.contextSessionId,
            sessionPath: input.sessionPath ?? `/var/lib/outcomego/pi/${input.contextSessionId}.jsonl`, model: "fake",
          },
          { type: "turn.started", turnId: input.runId },
          { type: "prompt.delivered", turnId: input.runId },
          { type: "turn.completed", turnId: input.runId, status: "completed" },
        ];
      });
    },
  });

  async function waitFor<T>(description: string, check: () => T | Promise<T>) {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (fixtureErrors.length) throw new Error("Computer fixture could not launch workers", { cause: fixtureErrors[0] });
      const value = await check();
      if (value) return value;
      await delay(50);
    }
    throw new Error(`Timed out waiting for ${description}.`);
  }

  try {
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl, OUTCOMEGO_COMPUTER_URL: computer.url.origin,
      OUTCOMEGO_CONTROL_TOKEN: `image-fixture-${crypto.randomUUID()}`,
      OUTCOMEGO_WORKSPACE_ROOT: root, OUTCOMEGO_AGENT_DATA_ROOT: join(root, "data"),
    });
    app = new AppService();
    await Effect.runPromise(app.boot());
    await app.agentData.writeInferenceSettings({ providerId: "openai-codex", modelId: "fake", reasoning: "medium" });
    worker = new WakeWorker();
    await worker.start();
    const bot = await Effect.runPromise(app.createBot({ clientRequestId: crypto.randomUUID(), name: "Image dispatch fixture" }));
    botId = bot.id;
    const prisma = app.prisma;
    await prisma.imageGenerationSettings.deleteMany();
    await prisma.imageGenerationSettings.create({
      data: { providerId: model.providerId, modelId: model.modelId, maxCallsPerTurn: 2 },
    });
    const nextTurn = async (content: string) => {
      const clientId = crypto.randomUUID();
      await Effect.runPromise(app!.sendMessage(bot.conversationId, { clientId, content }));
      const turn = await waitFor(content, () => turns.find((entry) => entry.clientMessageId === clientId));
      await waitFor("turn completion", async () =>
        (await prisma.run.findUnique({ where: { id: turn.runId }, select: { status: true } }))?.status === "completed");
      return turn;
    };
    expect(await nextTurn("Disabled robot")).not.toHaveProperty("imageGeneration");
    await Effect.runPromise(app.updateBot(bot.id, { imageGenerationEnabled: true }));
    expect((await nextTurn("Enabled robot")).imageGeneration).toEqual(inherited);
    await prisma.imageGenerationSettings.update({
      where: { id: "global" }, data: { editProviderId: editor.providerId, editModelId: editor.modelId },
    });
    const parent = await nextTurn("Start image workers");
    expect(parent.imageGeneration).toEqual(overridden);
    for (const type of ["executor", "knowledgeWork", "computerUse"]) {
      const child = await waitFor(type, () => turns.find((entry) => entry.subagentType === type && entry.attachmentOwnerBotId === bot.id));
      expect(child.runtimeProfile).toBe("subagent");
      if (type === "computerUse") expect(child).not.toHaveProperty("imageGeneration");
      else expect(child.imageGeneration).toEqual(overridden);
    }
    const routine = await app.routines.mutate(bot.id, crypto.randomUUID(), null, {
      action: "create", name: `Image ${bot.id}`, prompt: "Generate a routine image.", schedule: "@every 1h",
    }) as { id: string };
    await prisma.routine.update({ where: { id: routine.id }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
    await app.routines.dispatchDue();
    const automation = await waitFor("scheduled turn", () =>
      turns.find((entry) => entry.botId === bot.id && entry.requestSource === "automation" && entry.content.includes("Generate a routine image")));
    expect(automation.imageGeneration).toEqual(overridden);
    await waitFor("routine completion", async () =>
      (await prisma.run.findUnique({ where: { id: automation.runId }, select: { status: true } }))?.status === "completed");
    await prisma.imageGenerationSettings.update({
      where: { id: "global" }, data: { providerId: null, modelId: null, editProviderId: null, editModelId: null },
    });
    expect(await nextTurn("Cleared model")).not.toHaveProperty("imageGeneration");
  } finally {
    await worker?.stop();
    if (app) {
      await app.prisma.imageGenerationSettings.deleteMany();
      if (botId) {
        const children = await app.prisma.subagent.findMany({ where: { parentBotId: botId }, select: { childBotId: true } });
        await app.prisma.bot.deleteMany({ where: { id: { in: [botId, ...children.map(({ childBotId }) => childBotId)] } } });
        await app.prisma.channel.deleteMany({ where: { directKey: `bot:${botId}` } });
      }
      await Effect.runPromise(app.close());
    }
    computer.stop(true);
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
