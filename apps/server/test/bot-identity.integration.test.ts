import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "@outcomego/messaging";
import { Effect } from "effect";
import { BotService } from "../src/services/bot-service";
import { clientRoutes } from "../src/routes/client";
import { errorResponse } from "../src/http";
import { createOutcomeGoClient } from "../../../packages/client-core/src/client";
import { CURSOR_TOOL_NAMES, NATIVE_TOOL_NAMES } from "@outcomego/contracts";
import { DurableStateService } from "../src/update-state";
import { preparePromptSections } from "../../../packages/messaging/src/prompt-sections";
import { renderAgentIdentity } from "../../../packages/messaging/src/platform-system-prompt";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!url)("owner identity updates preserve the baseline and empty revisions, deduplicate and retain 50", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-identity-"));
  const botId = crypto.randomUUID();
  const initial = "Original identity";
  const changed = "Updated identity";
  try {
    await prisma.bot.create({ data: {
      id: botId, name: "Identity fixture", instructions: initial,
      defaultDirectory: root, status: "active", conversation: { create: {} },
    } });
    await prisma.channel.create({ data: {
      kind: "bot_dm", name: "Identity fixture", directKey: `bot:${botId}`,
      members: { create: { botId, ordinal: 0 } },
    } });
    const agentData = new AgentDataStore(prisma, { root: join(root, "data"), workspaceRoot: root });
    const bots = new BotService(prisma, {} as never, root, async () => Response.json({}), agentData);
    const update = (content: string) => Effect.runPromise(bots.update(botId, { identityRecognition: content }));
    const history = () => prisma.botIdentityRevision.findMany({ where: { botId }, orderBy: { createdAt: "asc" } });

    expect((await update(changed)).instructions).toBe(changed);
    await update(changed);
    expect((await update("")).instructions).toBe("");
    expect(await history()).toMatchObject([
      { content: initial, source: "baseline", runId: null },
      { content: changed, source: "owner", runId: null },
      { content: "", source: "owner", runId: null },
    ]);

    const events = await prisma.event.findMany({ where: { entityId: botId, topic: "bot.updated" } });
    const identityEvents = events.filter((event) => JSON.stringify(event.payload).includes('"identityChanged":true'));
    expect(identityEvents).toHaveLength(2);
    expect(JSON.stringify(events.map((event) => event.payload))).not.toContain(changed);

    for (let revisionNumber = 1; revisionNumber <= 50; revisionNumber++) {
      await update(`Owner revision ${revisionNumber}`);
    }
    const revisions = await history();
    expect(revisions).toHaveLength(50);
    expect(revisions[0]?.content).toBe("Owner revision 1");
    expect(revisions.at(-1)?.content).toBe("Owner revision 50");
  } finally {
    await prisma.channel.deleteMany({ where: { directKey: `bot:${botId}` } });
    await prisma.bot.deleteMany({ where: { id: botId } });
    await prisma.event.deleteMany({ where: { entityId: botId } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!url)("only the owner client can list and restore revisions belonging to its selected bot", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-identity-api-"));
  const botId = crypto.randomUUID();
  const otherBotId = crypto.randomUUID();
  try {
    for (const id of [botId, otherBotId]) {
      await prisma.bot.create({ data: { id, name: "Fixture", instructions: "Initial", defaultDirectory: root, status: "active", conversation: { create: {} } } });
      await prisma.channel.create({ data: { kind: "bot_dm", name: "Fixture", directKey: `bot:${id}`, members: { create: { botId: id, ordinal: 0 } } } });
    }
    const agentData = new AgentDataStore(prisma, { root: join(root, "data"), workspaceRoot: root });
    const bots = new BotService(prisma, {} as never, root, async () => Response.json({}), agentData);
    const fetchRevision = async (input: RequestInfo | URL, init?: RequestInit, authMode: "required" | "disabled" = "disabled") => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const context = { app: { bots } as never, request, url, path: url.pathname.replace("/api/v0/", "/api/"), authMode, authenticatedSessionId: null };
      try { return await clientRoutes(context) ?? new Response(null, { status: 404 }); }
      catch (error) { return errorResponse(error); }
    };
    const baseUrl = "http://identity-test.invalid";
    const revisionPath = `${baseUrl}/api/v0/bots/${botId}/identity/revisions`;
    await Effect.runPromise(bots.update(botId, { identityRecognition: "" }));
    expect((await fetchRevision(revisionPath, undefined, "required")).status).toBe(401);
    const client = createOutcomeGoClient({ baseUrl, fetch: fetchRevision });
    const [empty, initial] = await client.botIdentityRevisions(botId);
    expect(empty).toMatchObject({ source: "owner", length: 0 });
    expect(initial).toMatchObject({ source: "baseline", length: 7 });
    expect(initial).not.toHaveProperty("content");
    expect(await client.botIdentityRevision(botId, initial!.id)).toMatchObject({ content: "Initial" });
    await expect(client.botIdentityRevision(otherBotId, initial!.id)).rejects.toMatchObject({ code: "identity_revision_not_found" });
    expect((await client.restoreBotIdentityRevision(botId, initial!.id)).instructions).toBe("Initial");
    expect((await client.restoreBotIdentityRevision(botId, empty!.id)).instructions).toBe("");
    expect(await client.botIdentityRevisions(botId)).toMatchObject([
      { source: "owner", restoredFromId: empty!.id, length: 0 },
      { source: "owner", restoredFromId: initial!.id, length: 7 },
      empty!, initial!,
    ]);
    const channel = await prisma.channel.findUniqueOrThrow({ where: { directKey: `bot:${botId}` } });
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { botId } });
    const run = await prisma.run.create({ data: { botId, conversationId: conversation.id, channelId: channel.id, userMessageId: crypto.randomUUID() } });
    const state = new DurableStateService(prisma, {} as never, agentData, {} as never);
    const saved = await state.executeTool(botId, "history-flow", "UpdateProfile", { identity: "Bot role" }, run.id);
    expect(await prisma.channelMessage.findFirst({ where: { channelId: channel.id } })).toMatchObject({
      metadata: { event: { type: "identity-changed", revisionId: saved.identity_revision_id } },
    });
    const [botRevision] = await client.botIdentityRevisions(botId);
    expect(botRevision).toMatchObject({ id: saved.identity_revision_id, source: "bot" });
    const pinned = preparePromptSections(null, 0, { agent_instructions: renderAgentIdentity("Bot role") });
    const restored = await client.restoreBotIdentityRevision(botId, initial!.id);
    expect(preparePromptSections(pinned.snapshots, 0, { agent_instructions: renderAgentIdentity(restored.instructions) }).update)
      .toContain("<instructions_update>");
    expect([...CURSOR_TOOL_NAMES, ...NATIVE_TOOL_NAMES].filter((name) => /identity|revision/i.test(name))).toEqual([]);
  } finally {
    await prisma.idempotencyRecord.deleteMany({ where: { scope: `state:${botId}` } });
    await prisma.channel.deleteMany({ where: { directKey: { in: [`bot:${botId}`, `bot:${otherBotId}`] } } });
    await prisma.bot.deleteMany({ where: { id: { in: [botId, otherBotId] } } });
    await prisma.event.deleteMany({ where: { entityId: { in: [botId, otherBotId] } } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
