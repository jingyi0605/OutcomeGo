import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateAgentInput, parseBotRecipe, UpdateAgentInput, UpdateProfileToolInput } from "@outcomego/contracts";
import { COMPUTER_API_PATHS } from "@outcomego/contracts/service-protocol";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "@outcomego/messaging";
import { Effect, Schema } from "effect";
import { errorResponse } from "../src/http";
import type { RouteContext } from "../src/routes/context";
import { conversationRoutes } from "../src/routes/conversation";
import { settingsRoutes } from "../src/routes/settings";
import { BotService } from "../src/services/bot-service";
import { ImageGenerationSettingsService } from "../src/services/image-generation-settings";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const path = "/api/server-settings/image-generation";
const clean = { model: null, editModel: null, maxCallsPerTurn: null };
const openai = { providerId: "openai", modelId: "gpt-image" };
const openrouter = { providerId: "openrouter", modelId: "vendor/image" };

function requestContext(app: Partial<RouteContext["app"]>, method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost${path}`);
  return {
    app, path: url.pathname, url,
    request: new Request(url, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
  } as RouteContext;
}

test.skipIf(!databaseUrl)("image settings preserve values, validate only changes, and proxy tests with a dedicated timeout", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const calls: { path: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
  const providers = [
    { providerId: "openai", name: "OpenAI", models: [{ modelId: openai.modelId, name: "Image", editing: null, textToImage: null, maxInputImages: null }] },
  ];
  const secret = `fixture-credential-${crypto.randomUUID()}`;
  let connection: "ready" | "old" | "offline" = "ready";
  const service = new ImageGenerationSettingsService(prisma, async (path, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ path, body, signal: init.signal });
    if (connection === "old") return Response.json({ error: "not_found" }, { status: 404 });
    if (connection === "offline") throw new Error(secret);
    if (path === COMPUTER_API_PATHS.imageGenerationProviders) return Response.json({ providers });
    if (path === COMPUTER_API_PATHS.imageGenerationVerify) {
      return body.providerId === "disabled"
        ? Response.json({ error: "Provider is disconnected" }, { status: 400 })
        : Response.json({ ok: true });
    }
    return Response.json({
      ok: body.mode === "generate",
      message: body.mode === "generate" ? "Generated" : "Model does not support editing",
      durationMs: 100,
      internalCredential: secret,
    });
  });
  const request = async (method: string, suffix = "", input?: unknown) => {
    const response = await settingsRoutes(requestContext({ imageGeneration: service }, method, path + suffix, input))
      .catch(errorResponse);
    const text = await response!.text();
    expect(text).not.toContain(secret);
    return { status: response!.status, body: JSON.parse(text) };
  };
  const save = (input: unknown) => request("PUT", "", input);
  const generateTest = { ...openai, mode: "generate" };
  const bot = await prisma.bot.create({ data: {
    name: "Enabled for image generation", defaultDirectory: "/workspace", imageGenerationEnabled: true,
  } });

  try {
    await prisma.imageGenerationSettings.deleteMany();
    expect((await request("GET", "?catalog=false")).body).toEqual({
      ...clean, effectiveEditModel: null, providers: [], catalogError: null,
    });
    expect(calls).toHaveLength(0);
    expect((await request("GET")).body.providers).toEqual(providers);
    calls.length = 0;
    expect((await save({ model: openai, editModel: openai, maxCallsPerTurn: 3 })).body).toMatchObject({
      model: openai, editModel: openai, effectiveEditModel: openai, maxCallsPerTurn: 3,
    });
    expect(calls.map(({ body }) => body)).toEqual([{ providerId: "openai" }]);
    calls.length = 0;
    expect((await save({ model: openai, editModel: openrouter, maxCallsPerTurn: 3 })).body.effectiveEditModel).toEqual(openrouter);
    expect(calls.map(({ body }) => body)).toEqual([{ providerId: "openrouter" }]);
    calls.length = 0;
    expect((await save({ ...clean, editModel: openai })).body.error.code).toBe("invalid_image_generation_settings");
    expect((await save({ ...clean, maxCallsPerTurn: 101 })).body.error.code).toBe("invalid_image_generation_settings");
    expect((await save({ model: null, editModel: null })).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect((await save({ ...clean, model: { ...openai, providerId: "disabled" } })).body.error)
      .toMatchObject({ code: "image_provider_unavailable", message: "Provider is disconnected" });
    expect((await request("GET", "?catalog=false")).body.editModel).toEqual(openrouter);

    for (const state of ["old", "offline"] as const) {
      connection = state;
      expect((await request("GET")).body).toMatchObject({ model: openai, providers: [], catalogError: expect.any(String) });
      expect((await request("POST", "/test", generateTest)).body.error.code).toBe("image_catalog_unavailable");
      expect((await save({ ...clean, model: openrouter })).status).toBe(503);
      calls.length = 0;
      const saved = { model: openai, editModel: openrouter, maxCallsPerTurn: 7 };
      expect((await save(saved)).body).toMatchObject(saved);
      expect((await save(saved)).status).toBe(200);
      expect(calls).toHaveLength(0);
    }
    expect((await save({ model: openai, editModel: null, maxCallsPerTurn: 7 })).body.effectiveEditModel).toEqual(openai);
    expect((await save({ ...clean, maxCallsPerTurn: 7 })).body).toMatchObject({
      ...clean, effectiveEditModel: null, maxCallsPerTurn: 7,
    });
    expect(calls).toHaveLength(0);
    expect((await prisma.bot.findUniqueOrThrow({ where: { id: bot.id } })).imageGenerationEnabled).toBe(true);
    connection = "ready";
    const timeout = AbortSignal.timeout;
    const testTimeouts: number[] = [];
    AbortSignal.timeout = (milliseconds) => {
      testTimeouts.push(milliseconds);
      return timeout(milliseconds);
    };
    try {
      expect((await request("POST", "/test", generateTest)).body).toEqual({ ok: true, message: "Generated", durationMs: 100 });
      expect((await request("POST", "/test", { ...openrouter, mode: "edit" })).body)
        .toEqual({ ok: false, message: "Model does not support editing", durationMs: 100 });
      expect(testTimeouts).toEqual([130_000, 130_000]);
    } finally {
      AbortSignal.timeout = timeout;
    }
    expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: COMPUTER_API_PATHS.imageGenerationTest, body: generateTest },
      { path: COMPUTER_API_PATHS.imageGenerationTest, body: { ...openrouter, mode: "edit" } },
    ]);
    expect(prisma.imageGenerationSettings.fields).not.toHaveProperty("apiKey");
  } finally {
    await prisma.imageGenerationSettings.deleteMany();
    await prisma.bot.delete({ where: { id: bot.id } });
    await prisma.$disconnect();
  }
});

test.skipIf(!databaseUrl)("owner PATCH changes the robot toggle, while new and imported robots default to disabled", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const root = await mkdtemp(join(tmpdir(), "image-robot-"));
  const data = new AgentDataStore(prisma, { root: join(root, "data"), workspaceRoot: root });
  const bots = new BotService(prisma, { send: async () => crypto.randomUUID() } as never, root, async () => Response.json({ ok: true }), data);
  const requestIds = [crypto.randomUUID(), crypto.randomUUID()];
  const botIds: string[] = [];
  try {
    const recipe = parseBotRecipe({
      profile: { name: "Imported robot", description: "Fixture", imageGenerationEnabled: true },
      memory: [], skills: [], routines: [], plugins: [],
    });
    const created = await Effect.runPromise(bots.create({ clientRequestId: requestIds[0]! }));
    botIds.push(created.id);
    const imported = await Effect.runPromise(bots.create({ clientRequestId: requestIds[1]! }, recipe));
    botIds.push(imported.id);
    expect(created.imageGenerationEnabled).toBe(false);
    expect(imported.imageGenerationEnabled).toBe(false);
    const patch = (enabled: boolean) => conversationRoutes(requestContext(
      { updateBot: bots.update }, "PATCH", `/api/bots/${created.id}`, { imageGenerationEnabled: enabled }
    )).catch(errorResponse);
    const enabled = await patch(true);
    expect(enabled?.status).toBe(200);
    expect(await enabled?.json()).toMatchObject({ imageGenerationEnabled: true });
    const event = await prisma.event.findFirstOrThrow({ where: { topic: "bot.updated", entityId: created.id }, orderBy: { sequence: "desc" } });
    expect(event.payload).toMatchObject({ settingsChanged: true, profileChanged: false });
    expect(await (await patch(false))?.json()).toMatchObject({ imageGenerationEnabled: false });
  } finally {
    await prisma.bot.deleteMany({ where: { id: { in: botIds } } });
    await prisma.channel.deleteMany({ where: { directKey: { in: botIds.map((id) => `bot:${id}`) } } });
    await prisma.idempotencyRecord.deleteMany({ where: { scope: "bot:create", key: { in: requestIds } } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
});

test("robot management tool schemas strip the owner-only toggle", () => {
  const injected = { name: "Robot", agent_id: "any", imageGenerationEnabled: true, image_generation_enabled: true };
  for (const decode of [
    Schema.decodeUnknownSync(CreateAgentInput),
    Schema.decodeUnknownSync(UpdateAgentInput),
    Schema.decodeUnknownSync(UpdateProfileToolInput),
  ]) {
    const tool = decode(injected);
    expect(tool).not.toHaveProperty("imageGenerationEnabled");
    expect(tool).not.toHaveProperty("image_generation_enabled");
  }
});
