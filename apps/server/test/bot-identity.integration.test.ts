import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "@outcomego/messaging";
import { Effect } from "effect";
import { BotService } from "../src/services/bot-service";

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
