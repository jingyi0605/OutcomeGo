import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "../src/agent-data";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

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
    expect(retired.filter((result) => result.retired)).toHaveLength(3);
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
