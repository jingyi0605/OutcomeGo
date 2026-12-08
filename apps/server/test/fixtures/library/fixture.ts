import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { CreateOutcomeInput } from "@outcomego/contracts";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore, AgentMessaging, AssetStore, type ToolContext } from "@outcomego/messaging";
import { ChannelService } from "../../../src/services/channel-service";
import { OutcomeService } from "../../../src/services/outcome-service";
import { OutcomeThreadService } from "../../../src/services/outcome-thread-service";

export async function libraryFixture(databaseUrl: string) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "outcomego-library-service-"));
  const prisma = createPrismaClient(databaseUrl);
  const marker = `library-${crypto.randomUUID()}`;
  const ownerId = `${marker}-owner`;
  const foreignOwnerId = `${marker}-foreign`;
  const actor = `user:${ownerId}` as const;
  const mutation = () => ({ clientRequestId: `${marker}:${crypto.randomUUID()}` });
  const assetRoot = join(workspaceRoot, "assets");
  const assets = new AssetStore({ root: assetRoot, allowedFileRoots: [workspaceRoot] });
  const agentData = new AgentDataStore(prisma, { root: join(workspaceRoot, "agent-data"), workspaceRoot, assetRoot });
  const messaging = new AgentMessaging(prisma, {
    send: async () => crypto.randomUUID(),
    sendDebounced: async () => crypto.randomUUID(),
  } as never, agentData, assets);
  const outcomes = new OutcomeService(prisma, messaging);
  const threads = new OutcomeThreadService(prisma, messaging);
  const computerFetch = async () => Response.json({ ok: true });
  const channels = new ChannelService(prisma, messaging, workspaceRoot, computerFetch, agentData, assets, undefined,
    async (tx, input, caller) => {
      const outcome = await outcomes.createInTransaction(tx, input.outcome, caller);
      const turn = await threads.planInTransaction(tx, outcome.id, {
        mode: "contract_plan", prompt: input.prompt, expectedRevision: outcome.revision,
        clientRequestId: input.outcome.clientRequestId,
      }, caller);
      return { outcome, turn };
    },
  );
  const botIds: string[] = [];
  const channelIds: string[] = [];

  async function channel(kind: "bot_dm" | "group", botId: string) {
    const created = await prisma.channel.create({ data: {
      kind, name: `${marker} ${kind}`, ...(kind === "bot_dm" ? { directKey: `bot:${botId}` } : {}),
      members: { create: { botId, ordinal: 0 } },
    } });
    channelIds.push(created.id);
    return created;
  }

  return {
    prisma, workspaceRoot, marker, ownerId, foreignOwnerId, actor, mutation, assets, agentData, computerFetch, messaging, outcomes, channels, channel,
    asset: (fileName: string) => assets.ingestBytes({
      fileName, mimeType: "text/plain", bytes: Buffer.from(`${marker}/${fileName}`),
    }),
    createOutcome: async (input: Omit<CreateOutcomeInput, "clientRequestId">) =>
      (await Effect.runPromise(outcomes.create({ ...input, ...mutation() }, actor))).outcome,
    async bot(name = `${marker} Bot`) {
      const result = await prisma.bot.create({ data: {
        name, status: "active", onboardingStatus: "completed", defaultDirectory: workspaceRoot, conversation: { create: {} },
      }, include: { conversation: true } });
      botIds.push(result.id);
      const home = await channel("bot_dm", result.id);
      await agentData.initializeBot(result.id);
      return { id: result.id, name, channelId: home.id, conversationId: result.conversation!.id };
    },
    async context(bot: { id: string; channelId: string; conversationId: string }, outcomeWorkItemId?: string): Promise<ToolContext> {
      const message = await prisma.message.create({ data: {
        botId: bot.id, conversationId: bot.conversationId, role: "user", content: marker, status: "completed",
      } });
      const run = await prisma.run.create({ data: {
        botId: bot.id, conversationId: bot.conversationId, userMessageId: message.id, channelId: bot.channelId,
        status: outcomeWorkItemId ? "completed" : "running", origin: outcomeWorkItemId ? "outcome" : "user",
        outcomeWorkItemId, ...(outcomeWorkItemId ? { completedAt: new Date() } : {}),
      } });
      return {
        runId: run.id, botId: bot.id, conversationId: bot.conversationId, channelId: bot.channelId, origin: "user",
        callId: mutation().clientRequestId, replyToMessageId: null, deliveryId: null, isFork: false,
      };
    },
    async approveFixtureContract(outcomeId: string, botId: string) {
      const revision = await prisma.outcomeContractRevision.create({ data: {
        outcomeId, revision: 1, status: "approved", goal: ["Check a fixture"], boundaries: {},
        executionBotId: botId, contentHash: marker, createdBy: actor, approvedBy: actor, approvedAt: new Date(),
        criteria: { create: { ordinal: 1, statement: "Provide a fixture attachment", required: true } },
      } });
      await prisma.outcome.update({ where: { id: outcomeId }, data: { status: "approved", currentRevisionId: revision.id } });
      return revision;
    },
    async close() {
      try {
        const ownerIds = [ownerId, foreignOwnerId];
        const outcomeWhere = { OR: [{ ownerId: { in: ownerIds } }, { botId: { in: botIds } }, { title: { startsWith: marker } }] };
        const outcomeIds = (await prisma.outcome.findMany({ where: outcomeWhere, select: { id: true } })).map(({ id }) => id);
        const [messages, workItems, runs] = await Promise.all([
          prisma.channelMessage.findMany({ where: { channelId: { in: channelIds } }, select: { id: true } }),
          prisma.outcomeWorkItem.findMany({ where: { outcomeId: { in: outcomeIds } }, select: { id: true } }),
          prisma.run.findMany({ where: { botId: { in: botIds } }, select: { id: true } }),
        ]);
        const workItemIds = workItems.map(({ id }) => id);
        const eventEntityIds = [...botIds, ...channelIds, ...outcomeIds, ...workItemIds, ...messages.map(({ id }) => id), ...runs.map(({ id }) => id)];
        await prisma.$transaction([
          prisma.libraryPreferences.deleteMany({ where: { ownerId: { in: [...ownerIds, "local"] } } }),
          prisma.libraryEntry.deleteMany({ where: { OR: [
            { ownerId: { in: ownerIds } }, { title: { startsWith: marker } },
            { channelId: { in: channelIds } }, { outcomeId: { in: outcomeIds } },
            { outcomeLinks: { some: { outcomeId: { in: outcomeIds } } } },
          ] } }),
          prisma.memoryFact.deleteMany({ where: { sourceOutcomeId: { in: outcomeIds } } }),
          prisma.event.deleteMany({ where: { OR: [
            { entityId: { in: eventEntityIds } },
            ...channelIds.map(channelId => ({ payload: { path: ["channelId"], equals: channelId } })),
          ] } }),
          prisma.idempotencyRecord.deleteMany({ where: { OR: [
            { key: { startsWith: marker } }, { scope: { contains: marker } },
            ...workItemIds.map(id => ({ scope: { contains: id } })),
          ] } }),
          prisma.outcome.deleteMany({ where: outcomeWhere }),
          prisma.channel.deleteMany({ where: { id: { in: channelIds } } }),
          prisma.retiredAgent.deleteMany({ where: { id: { in: [...channelIds, ...botIds] } } }),
          prisma.bot.deleteMany({ where: { id: { in: botIds } } }),
        ]);
      } finally {
        await prisma.$disconnect();
        await rm(workspaceRoot, { recursive: true, force: true });
      }
    },
  };
}

export function expectApiError(operation: Promise<unknown>, status: number, code: string) {
  return expect(operation).rejects.toMatchObject({ status, code });
}
