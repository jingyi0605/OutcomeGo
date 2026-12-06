import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import type { Prisma } from "@outcomego/db";
import { AgentDataStore } from "../src/agent-data";
import {
  followMemoryCurationTimeZone,
  markMemoryCurationRunning,
  MemoryCurationService,
  reconcileMemoryCurationRun,
} from "../src/memory-curation";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!url)("dedicated memory curation runs without routines, migrates legacy routines, follows timezone, and detects deletions", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-curation-service-"));
  const botId = crypto.randomUUID();
  const legacyBotId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const store = new AgentDataStore(prisma, { root, workspaceRoot: root });
  const bot = await prisma.bot.create({
    data: { id: botId, name: "Managed curation", status: "active", defaultDirectory: root, conversation: { create: {} } },
    include: { conversation: true },
  });
  await prisma.bot.create({
    data: { id: legacyBotId, name: "Legacy curation", status: "active", defaultDirectory: root, conversation: { create: {} } },
  });
  const host = {
    enqueueWake: async (tx: Prisma.TransactionClient, input: { botId: string; type: string; content: string; clientId: string; priority: number }) => {
      expect(input.content).toContain("[SAND_TRUSTED_AUTOMATION_PROMPT]");
      const run = await tx.run.create({
        data: { botId: input.botId, conversationId: bot.conversation!.id, channelId, userMessageId: crypto.randomUUID(), origin: "routine", status: "queued" },
      });
      await tx.inboxEvent.create({
        data: {
          botId: input.botId,
          conversationId: bot.conversation!.id,
          runId: run.id,
          type: input.type,
          idempotencyKey: input.clientId,
          priority: input.priority,
          payload: { content: input.content },
          status: "pending",
        },
      });
      return { run };
    },
  };
  const service = new MemoryCurationService(prisma, host, store);
  try {
    await prisma.channel.create({
      data: { id: channelId, kind: "bot_dm", name: bot.name, directKey: `bot:${botId}`, members: { create: { botId, ordinal: 0 } } },
    });
    await store.initializeBot(botId);
    await store.initializeBot(legacyBotId);

    // Seed a legacy memory-curation routine with custom schedule 04:30 & paused state.
    const legacy = await prisma.routine.create({
      data: {
        botId: legacyBotId,
        slug: "memory-curation",
        name: "Memory curation",
        prompt: "legacy",
        enabled: false,
        pausedAt: new Date(),
        scheduleText: "30 4 * * *",
        scheduleKind: "cron",
        cronExpression: "30 4 * * *",
        timezone: "UTC",
        timezoneMode: "installation",
        provenance: "user",
      },
    });
    await store.writeRoutine(legacyBotId, legacy.id, undefined, { authored: true });

    await service.backfillAndMigrate();

    // Legacy routine is removed from DB and migrated into BotMemoryCuration.
    expect(await prisma.routine.count({ where: { botId: { in: [botId, legacyBotId] } } })).toBe(0);
    expect(await service.getSettings(legacyBotId)).toMatchObject({ enabled: false, time: "04:30", nextRunAt: null });

    // Fresh bot gets default enabled=true, time=03:00 without any Routine row.
    const initial = await service.getSettings(botId);
    expect(initial).toMatchObject({ botId, enabled: true, time: "03:00", timeZone: "UTC", lastStatus: null });

    // Owner timezone updates move nextRunAt to the new zone's 03:00.
    await prisma.$transaction((tx) => followMemoryCurationTimeZone(tx, "Asia/Singapore"));
    const reZoned = await prisma.botMemoryCuration.findUniqueOrThrow({ where: { botId } });
    expect(reZoned.nextRunAt?.getUTCHours()).toBe(19);

    // Update daily time to 04:15 in owner zone.
    const updated = await service.updateSettings(botId, { time: "04:15" });
    expect(updated).toMatchObject({ enabled: true, time: "04:15" });

    // Without active memories, manual run skips cleanly with no_memory_changes.
    const firstSkip = await service.runNow(botId);
    expect(firstSkip).toMatchObject({ status: "skipped", skipReason: "no_memory_changes", runId: null });
    expect(firstSkip.curation).toMatchObject({ lastStatus: "skipped", lastSkipReason: "no_memory_changes" });

    // Adding a memory allows manual curation to queue, transition to running, and settle.
    const added = await store.ownerAddMemory(botId, { content: "Old memory", kind: "log" });
    const completeRun = async (runId: string, expectedStatus: "completed" | "partial" = "completed") => {
      await prisma.$transaction((tx) => markMemoryCurationRunning(tx, runId));
      expect((await service.getSettings(botId)).lastStatus).toBe("running");
      await prisma.run.update({ where: { id: runId }, data: { status: "completed", completedAt: new Date() } });
      await prisma.$transaction((tx) => reconcileMemoryCurationRun(tx, runId));
      expect((await service.getSettings(botId))).toMatchObject({ activeRunId: null, lastStatus: expectedStatus });
    };

    const firstRun = await service.runNow(botId);
    expect(firstRun.status).toBe("queued");
    await completeRun(firstRun.runId!);

    // Curation's own edits below the limit do not re-arm the next curation run.
    const autoFact = await store.writeMemory(botId, { scope: "agent", tier: "log", fact: "Temporary note" });
    const belowCapRun = await service.runNow(botId);
    expect(belowCapRun.status).toBe("queued");
    expect(await store.retireMemory(botId, autoFact.id!, "Expired", { source: "curation", turnId: belowCapRun.runId! })).toMatchObject({ retired: true });
    await completeRun(belowCapRun.runId!, "completed");
    expect(await service.runNow(botId)).toMatchObject({ status: "skipped", skipReason: "no_memory_changes" });

    // Hitting the per-run retirement limit settles as "partial" so the next run can continue.
    const batchFacts = [];
    for (let index = 0; index < 4; index++) {
      batchFacts.push(await store.writeMemory(botId, { scope: "agent", tier: "log", fact: `Backlog item ${index}` }));
    }
    const cappedRun = await service.runNow(botId);
    expect(cappedRun.status).toBe("queued");
    for (const fact of batchFacts.slice(0, 3)) {
      expect(await store.retireMemory(botId, fact.id!, "Expired backlog", { source: "curation", turnId: cappedRun.runId! })).toMatchObject({ retired: true });
    }
    await completeRun(cappedRun.runId!, "partial");
    const followUpRun = await service.runNow(botId);
    expect(followUpRun.status).toBe("queued");
    await completeRun(followUpRun.runId!, "completed");
    expect(await service.runNow(botId)).toMatchObject({ status: "skipped", skipReason: "no_memory_changes" });

    // Scheduled dispatch with no memory changes skips and advances nextRunAt.
    await prisma.botMemoryCuration.update({ where: { botId }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
    expect(await service.dispatchDue()).toBe(0);
    expect(await service.getSettings(botId)).toMatchObject({ lastStatus: "skipped", lastSkipReason: "no_memory_changes" });

    // Deleting a single memory triggers curation again.
    await store.deleteBotMemories(botId, added.savedId);
    const afterDelete = await service.runNow(botId);
    expect(afterDelete.status).toBe("queued");
    await completeRun(afterDelete.runId!);

    // Clearing all memories also triggers scheduled curation.
    await store.ownerAddMemory(botId, { content: "Clear this memory", kind: "log" });
    const beforeClear = await service.runNow(botId);
    expect(beforeClear.status).toBe("queued");
    await completeRun(beforeClear.runId!);
    await store.deleteBotMemories(botId);
    await prisma.botMemoryCuration.update({ where: { botId }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
    expect(await service.dispatchDue()).toBe(1);
    expect(await store.listMemorySnapshots(botId)).toEqual([]);

    // Disabling curation clears nextRunAt and prevents scheduled dispatch.
    const running = (await service.getSettings(botId)).activeRunId!;
    await completeRun(running);
    const disabled = await service.updateSettings(botId, { enabled: false });
    expect(disabled).toMatchObject({ enabled: false, nextRunAt: null });

    // Cascade delete cleans up BotMemoryCuration when bot is deleted.
    await prisma.bot.delete({ where: { id: botId } });
    expect(await prisma.botMemoryCuration.count({ where: { botId } })).toBe(0);
  } finally {
    await prisma.memoryRevision.deleteMany({ where: { scope: { in: [`curation-memory:${botId}`, `curation-dispatch:${botId}`] } } });
    await prisma.memoryFact.deleteMany({ where: { writtenByBotId: { in: [botId, legacyBotId] } } });
    await prisma.bot.deleteMany({ where: { id: { in: [botId, legacyBotId] } } });
    await prisma.channel.deleteMany({ where: { id: channelId } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!url)("curation reserves its retirement and write allowances inside the fact transaction", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-curation-"));
  const botId = crypto.randomUUID();
  const turnId = crypto.randomUUID();
  const store = new AgentDataStore(prisma, { root, workspaceRoot: root });
  const provenance = { source: "curation", turnId } as const;
  const write = (fact: string) => store.writeMemory(botId, { scope: "agent", tier: "log", fact }, provenance);
  try {
    await prisma.bot.create({ data: { id: botId, name: "Curation test", status: "active", defaultDirectory: root } });
    const facts = [];
    for (let index = 0; index < 5; index++) {
      facts.push(await store.writeMemory(botId, { scope: "agent", tier: "log", fact: `Original fact ${index}` }));
    }
    const owner = await store.ownerAddMemory(botId, { content: "Owner fact", kind: "log" });
    const ownerRow = await prisma.memoryFact.findFirstOrThrow({ where: { writtenByBotId: botId, logicalId: owner.savedId } });
    expect(await store.retireMemory(botId, ownerRow.id, "Owner test", provenance)).toMatchObject({ refused: expect.any(String) });
    const retired = await Promise.all(facts.map((fact) => store.retireMemory(botId, fact.id!, "Obsolete", provenance)));
    expect(retired.filter((result) => "retired" in result && result.retired)).toHaveLength(3);
    const writes = await Promise.all(Array.from({ length: 12 }, (_, index) => write(`Merged fact ${index}`)));
    expect(writes.filter((result) => result.saved)).toHaveLength(10);
    expect(writes.filter((result) => result.refused)).toHaveLength(2);
    const snapshots = await store.listMemorySnapshots(botId);
    const curation = snapshots.filter((snapshot) => snapshot.source === "curation");
    expect(curation).toMatchObject([{ kind: "rolling", counts: { add: 10, retire: 3 } }, { kind: "pre_curation", factCount: 6 }]);
    await store.restoreMemorySnapshot(botId, curation[1]!.id);
    expect((await store.listBotMemories(botId)).total).toBe(6);
    expect((await write("Would exceed allowance")).refused).toContain("next");
  } finally {
    await prisma.idempotencyRecord.deleteMany({ where: { scope: `state:${botId}` } });
    await prisma.memoryFact.deleteMany({ where: { writtenByBotId: botId } });
    await prisma.event.deleteMany({ where: { entityId: botId } });
    await prisma.bot.deleteMany({ where: { id: botId } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
