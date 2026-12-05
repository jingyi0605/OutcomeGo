import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "../src/agent-data";
import { followUserTimeZone, pinRoutinesToScheduledZone, RoutineService } from "../src/routines";
import type { Prisma } from "@outcomego/db";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!url)("managed curation preserves its slug and skips identical memory, but detects deletion", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-curation-routine-"));
  const botId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const store = new AgentDataStore(prisma, { root, workspaceRoot: root });
  const bot = await prisma.bot.create({ data: { id: botId, name: "Managed curation", status: "active", defaultDirectory: root, conversation: { create: {} } }, include: { conversation: true } });
  const host = {
    isTimelineSessionActive: async () => false,
    enqueueWake: async (tx: Prisma.TransactionClient, input: { content: string }) => {
      expect(input.content).toContain("[SAND_TRUSTED_AUTOMATION_PROMPT]");
      const run = await tx.run.create({ data: { botId, conversationId: bot.conversation!.id, userMessageId: crypto.randomUUID(), origin: "routine", status: "queued" } });
      return { run };
    },
  };
  const service = new RoutineService(prisma, host, store);
  try {
    await prisma.channel.create({ data: { id: channelId, kind: "bot_dm", name: bot.name, directKey: `bot:${botId}`, members: { create: { botId, ordinal: 0 } } } });
    await store.initializeBot(botId);
    await Promise.all([service.backfillMemoryCurationRoutines(), service.ensureMemoryCurationRoutine(botId)]);
    const routine = await prisma.routine.findFirstOrThrow({ where: { botId } });
    expect(routine).toMatchObject({ slug: "memory-curation", scheduleText: "0 3 * * *", timezoneMode: "installation", enabled: true, provenance: "user" });
    await prisma.$transaction(async (tx) => {
      await pinRoutinesToScheduledZone(tx, async () => {});
      await followUserTimeZone(tx, "Asia/Singapore");
    });
    const reZoned = await prisma.routine.findUniqueOrThrow({ where: { id: routine.id } });
    expect(reZoned).toMatchObject({ scheduleText: "0 3 * * *", timezoneMode: "installation", timezone: "Asia/Singapore" });
    expect(reZoned.nextRunAt?.getUTCHours()).toBe(19);
    await service.mutate(botId, crypto.randomUUID(), null, { action: "update", id: routine.id, name: "Renamed review", schedule: "0 4 * * *", source: "ui" });
    await store.reconcileBot(botId);
    expect(await service.detail(botId, routine.id)).toMatchObject({ folder: "memory-curation", name: "Renamed review", schedule: "0 4 * * *" });
    const runNow = () => service.runNow(botId, routine.id, crypto.randomUUID());
    expect(await runNow()).toMatchObject({ status: "skipped", skipReason: "no_memory_changes", runId: null });
    const added = await store.ownerAddMemory(botId, { content: "Old memory", kind: "log" });
    const complete = async (execution: Awaited<ReturnType<typeof runNow>>) => {
      expect(execution.status).toBe("queued");
      await prisma.run.update({ where: { id: execution.runId! }, data: { status: "completed", completedAt: new Date() } });
      await prisma.routineExecution.update({ where: { id: execution.id }, data: { status: "completed", completedAt: new Date() } });
    };
    await complete(await runNow());
    await prisma.routine.update({ where: { id: routine.id }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
    expect(await service.dispatchDue()).toBe(0);
    expect((await service.executions(botId, routine.id))[0]).toMatchObject({ status: "skipped", skipReason: "no_memory_changes", kind: "scheduled" });
    await store.deleteBotMemories(botId, added.savedId);
    await complete(await runNow());
    await store.ownerAddMemory(botId, { content: "Clear this memory", kind: "log" });
    await complete(await runNow());
    await store.deleteBotMemories(botId);
    await prisma.routine.update({ where: { id: routine.id }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
    expect(await service.dispatchDue()).toBe(1);
    expect(await store.listMemorySnapshots(botId)).toEqual([]);
    await service.mutate(botId, crypto.randomUUID(), null, { action: "delete", id: routine.id, source: "ui" });
    await service.ensureMemoryCurationRoutine(botId);
    expect(await service.list(botId)).toEqual([]);
    expect(await prisma.routine.count({ where: { botId } })).toBe(1);
    await prisma.bot.delete({ where: { id: botId } });
    expect(await prisma.routine.count({ where: { botId } })).toBe(0);
  } finally {
    await prisma.memoryRevision.deleteMany({ where: { scope: { in: [`curation-memory:${botId}`, `curation-dispatch:${botId}`] } } });
    await prisma.memoryFact.deleteMany({ where: { writtenByBotId: botId } });
    await prisma.bot.deleteMany({ where: { id: botId } });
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
