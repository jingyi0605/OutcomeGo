import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "../src/agent-data";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!url)("memory mutations snapshot the baseline, merge a run, and retain 30 rolling snapshots plus the curation pin", async () => {
  const prisma = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-memory-snapshot-"));
  const botId = crypto.randomUUID();
  const store = new AgentDataStore(prisma, { root, workspaceRoot: root });
  const write = (fact: string, provenance?: Parameters<AgentDataStore["writeMemory"]>[2]) =>
    store.writeMemory(botId, { scope: "agent", tier: "profile", fact }, provenance);
  const snapshots = () => prisma.botMemorySnapshot.findMany({ where: { botId }, orderBy: { seq: "asc" } });
  try {
    await prisma.bot.create({ data: { id: botId, name: "Snapshot test", defaultDirectory: root, status: "active" } });
    const first = await write("Original memory");
    await prisma.botMemorySnapshot.deleteMany({ where: { botId } });
    const runId = crypto.randomUUID();
    await write("New memory", { source: "tool", turnId: runId });
    await write("New memory", { source: "tool", turnId: runId });
    await write("Intervening memory", { source: "owner" });
    await store.replaceMemory(botId, { scope: "agent", tier: "profile", id: first.id!, fact: "Changed memory" }, { source: "tool", turnId: runId });
    expect(await snapshots()).toMatchObject([
      { source: "baseline", factCount: 1, changes: [] },
      { source: "owner", factCount: 3 },
      { source: "bot", runId, factCount: 3, changes: [{ op: "add", fact: "New memory" }, { op: "replace", fact: "Changed memory", from: { fact: "Original memory" } }] },
    ]);
    const curation = { source: "curation", turnId: crypto.randomUUID() } as const;
    await write("Changed memory", curation);
    expect(await snapshots()).toHaveLength(3);
    await write("Curated memory", curation);
    await write("Other curated memory", curation);
    const pin = (await snapshots()).find((snapshot) => snapshot.kind === "pre_curation");
    expect(pin).toMatchObject({ source: "curation", factCount: 3, changes: [] });
    await Promise.all(Array.from({ length: 32 }, (_, index) => write(`Memory ${index}`)));
    const retained = await snapshots();
    expect(retained.filter((snapshot) => snapshot.kind === "rolling")).toHaveLength(30);
    expect(retained.filter((snapshot) => snapshot.kind === "pre_curation")).toEqual(pin ? [pin] : []);
    expect(new Set(retained.map((snapshot) => snapshot.seq)).size).toBe(31);
    await prisma.botMemorySnapshot.update({ where: { id: pin!.id }, data: { createdAt: new Date(0) } });
    await write("Another change");
    expect((await snapshots()).every((snapshot) => snapshot.kind === "rolling")).toBe(true);
    const active = await prisma.memoryFact.count({ where: { namespace: `agent:${botId}`, supersededAt: null } });
    await prisma.memoryFact.createMany({ data: Array.from({ length: 1_000 - active }, (_, index) => ({
      namespace: `agent:${botId}`, scope: "agent" as const, tier: "log" as const, fact: `Legacy ${index}`,
      factHash: `example-${index}`, logicalId: index.toString(16).padStart(16, "0"), writtenByBotId: botId,
    })) });
    await write("Change at capacity");
    expect((await snapshots()).at(-1)?.factCount).toBe(1_001);
  } finally {
    await prisma.memoryFact.deleteMany({ where: { writtenByBotId: botId } });
    await prisma.event.deleteMany({ where: { entityId: botId } });
    await prisma.bot.deleteMany({ where: { id: botId } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
