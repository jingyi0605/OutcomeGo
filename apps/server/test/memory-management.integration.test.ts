import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOutcomeGoClient } from "../../../packages/client-core/src/client";
import { AgentDataStore } from "@outcomego/messaging";
import { memoryLogicalId } from "../../../packages/messaging/src/memory-facts";
import { AppService } from "../src/app-service";
import { clientRoutes } from "../src/routes/client";
import { eventRoutes } from "../src/routes/event";
import { errorResponse } from "../src/http";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const dbTest = databaseUrl ? test : test.skip;

dbTest("owners can create, deduplicate, edit, and restore their own memories", () =>
  fixture(async ({ app, botId, client }) => {
    await expect(client.createBotMemory(botId, { content: "   ", kind: "log" })).rejects.toMatchObject({ code: "empty_memory_fact" });
    const created = await client.createBotMemory(botId, { content: "  A   memory  ", kind: "profile" });
    expect(created).toMatchObject({ saved: true, memories: [{ content: "A memory", origin: "owner" }] });
    const history = await client.botMemorySnapshots(botId);
    expect(await client.createBotMemory(botId, { content: "A memory", kind: "log" })).toMatchObject({ saved: false, total: 1 });
    expect(await client.botMemorySnapshots(botId)).toEqual(history);
    expect(created.savedId).toMatch(/^[a-f0-9]{16}$/);
    const changed = await client.updateBotMemory(botId, created.savedId!, { content: "B".repeat(501), kind: "log" });
    expect(changed).toMatchObject({ saved: true, memories: [{ origin: "owner", kind: "log", content: "B".repeat(500) }] });
    await expect(client.updateBotMemory(botId, created.savedId!, { content: "Stale" })).rejects.toMatchObject({ code: "memory_fact_changed", status: 409 });
    expect(await app.prisma.memoryFact.findFirst({ where: { namespace: `agent:${botId}`, logicalId: created.savedId } })).toMatchObject({ supersededAt: expect.any(Date) });
    expect((await client.botMemorySnapshots(botId))[0]).toMatchObject({ source: "owner", counts: { replace: 1 } });
    expect((await client.restoreBotMemorySnapshot(botId, history[0]!.id)).memories).toMatchObject([{ content: "A memory", origin: "owner" }]);
    await client.deleteBotMemory(botId, changed.savedId!);
    const snapshots = await client.botMemorySnapshots(botId);
    for (const snapshot of snapshots) {
      expect(JSON.stringify(await client.botMemorySnapshot(botId, snapshot.id))).not.toContain("B".repeat(500));
    }
  })
);

dbTest("snapshot routes restore a retained curation pin and reject expired or foreign snapshots", () =>
  fixture(async ({ app, store, botId, peerId, client }) => {
    const first = await store.writeMemory(botId, { scope: "agent", tier: "profile", fact: "Prior memory", at: new Date(1234) });
    await store.writeMemory(botId, { scope: "agent", tier: "log", fact: "Later memory" }, { source: "curation", turnId: crypto.randomUUID() });
    const history = await client.botMemorySnapshots(botId);
    expect(history).toHaveLength(3);
    const pin = history.find((snapshot) => snapshot.kind === "pre_curation")!;
    expect(pin).toMatchObject({ source: "curation", factCount: 1, expiresAt: expect.any(Number) });
    expect(pin).not.toHaveProperty("facts");
    expect(await client.botMemorySnapshot(botId, pin.id)).toMatchObject({ facts: [{ logicalId: first.logicalId, fact: first.content }], currentFacts: expect.arrayContaining([{ logicalId: first.logicalId, fact: first.content, tier: "profile", origin: "tool", createdAt: 1234 }]) });
    expect((await client.botMemorySnapshot(botId, pin.id)).currentFacts).toHaveLength(2);
    await expect(client.botMemorySnapshot(peerId, pin.id)).rejects.toMatchObject({ code: "memory_snapshot_not_found" });
    await store.replaceMemory(botId, { scope: "agent", tier: "profile", id: first.id!, fact: "Changed memory" });
    expect((await client.restoreBotMemorySnapshot(botId, pin.id)).memories).toMatchObject([{ content: first.content, createdAt: 1234 }]);
    expect(await app.prisma.memoryFact.findFirst({ where: { namespace: `agent:${botId}`, supersededAt: null } })).toMatchObject({ origin: "tool", createdAt: new Date(1234) });
    expect((await client.botMemorySnapshots(botId))[0]).toMatchObject({ source: "restore", restoredFromSeq: pin.seq, counts: { add: 1, retire: 2 } });
    await app.prisma.botMemorySnapshot.update({ where: { id: pin.id }, data: { createdAt: new Date(0) } });
    expect((await client.botMemorySnapshots(botId)).some((snapshot) => snapshot.id === pin.id)).toBe(false);
    await expect(client.botMemorySnapshot(botId, pin.id)).rejects.toMatchObject({ status: 404 });
    await expect(client.restoreBotMemorySnapshot(botId, pin.id)).rejects.toMatchObject({ status: 404 });
  })
);

async function fixture(
  run: (f: {
    app: AppService;
    store: AgentDataStore;
    botId: string;
    peerId: string;
    root: string;
    client: ReturnType<typeof createOutcomeGoClient>;
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), "memory-controls-"));
  const env = {
    DATABASE_URL: databaseUrl!,
    OUTCOMEGO_WORKSPACE_ROOT: root,
    OUTCOMEGO_AGENT_DATA_ROOT: join(root, "data"),
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  let app: AppService;
  try {
    app = new AppService("disabled");
    app.boss.send = async () => "test-job";
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const store = app.agentData;
  const botId = crypto.randomUUID();
  const peerId = crypto.randomUUID();
  const client = createOutcomeGoClient({
    baseUrl: "http://memory-test.invalid",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const context = {
        app,
        request,
        url,
        path: url.pathname.replace("/api/v0/", "/api/"),
        authMode: "disabled" as const,
        authenticatedSessionId: null,
      };
      try {
        return (
          (await clientRoutes(context)) ??
          (await eventRoutes(context)) ??
          new Response("Not found", { status: 404 })
        );
      } catch (error) {
        return errorResponse(error);
      }
    },
  });
  try {
    for (const id of [botId, peerId]) {
      await app.prisma.bot.create({
        data: {
          id,
          name: "Memory controls fixture",
          status: "active",
          defaultDirectory: root,
          onboardingStatus: "completed",
          conversation: { create: {} },
        },
      });
      await app.prisma.channel.create({
        data: {
          kind: "bot_dm",
          name: "Memory controls fixture",
          directKey: `bot:${id}`,
          members: { create: { botId: id, ordinal: 0 } },
        },
      });
      await store.initializeBot(id);
    }
    await run({ app, store, botId, peerId, root, client });
  } finally {
    await store.stopWatching();
    await app.eventWakeup.stop();
    await app.plugins.close();
    await app.prisma.memoryFact.deleteMany({ where: { writtenByBotId: { in: [botId, peerId] } } });
    await app.prisma.event.deleteMany({ where: { entityId: { in: [botId, peerId] } } });
    await app.prisma.channel.deleteMany({ where: { directKey: { in: [botId, peerId].map((id) => `bot:${id}`) } } });
    await app.prisma.bot.deleteMany({ where: { id: { in: [botId, peerId] } } });
    await app.prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}

dbTest(
  "client → routes → real AppService uses the same memory as tool save and RecallMemory",
  async () =>
    fixture(async ({ app, store, botId, peerId, client }) => {
      const fact = "CONTROL914 calibration is TOPAZ-6281.";
      expect((await client.botMemories(botId)).memories).toEqual([]);
      await store.writeMemory(botId, { scope: "agent", tier: "profile", fact });
      const saved = await client.botMemories(botId);
      expect(saved.total).toBe(1);
      expect(saved.memories[0]?.content).toBe(fact);
      expect(await store.recallMemory(botId, { query: "CONTROL914" })).toContain(`[profile] ${fact}`);
      expect((await client.deleteBotMemory(peerId, saved.memories[0]!.id)).total).toBe(0);
      expect((await client.botMemories(botId)).total).toBe(1);
      expect((await client.deleteBotMemory(botId, saved.memories[0]!.id)).total).toBe(0);
      expect((await client.botMemories(botId)).total).toBe(0);
      expect((await client.deleteBotMemory(botId, saved.memories[0]!.id)).total).toBe(0);
      await expect(client.botMemories("..%2F")).rejects.toMatchObject({ status: 404 });
      await expect(client.deleteBotMemory(botId, "../profile.md")).rejects.toMatchObject({
        status: 400,
      });
      await app.prisma.bot.update({ where: { id: peerId }, data: { status: "archived" } });
      await expect(client.clearBotMemories(peerId)).rejects.toMatchObject({ status: 404 });
    })
);

dbTest(
  "clear invalidates populated main/fork caches, retains the conversation, excludes shared and peer stores",
  async () =>
    fixture(async ({ app, store, botId, peerId, client }) => {
      const conversation = await app.prisma.conversation.findUniqueOrThrow({ where: { botId } });
      await store.writeMemory(botId, {
        scope: "agent",
        tier: "profile",
        fact: "CONTROL914 own saved fact.",
      });
      await store.writeMemory(botId, {
        scope: "user",
        tier: "profile",
        fact: "CONTROL914 shared user fact.",
      });
      await store.writeMemory(peerId, {
        scope: "agent",
        tier: "profile",
        fact: "CONTROL914 peer fact.",
      });
      const context = await app.prisma.contextSession.create({
        data: { botId, scope: "fork", scopeId: crypto.randomUUID() },
      });
      const cached = {
        profileSection: "preserve profile",
        promptSections: {
          memory: { render: "stale saved fact", compactionEpoch: 3 },
          automations: { render: "preserve routines", compactionEpoch: 3 },
        },
      };
      await app.prisma.contextPromptSnapshot.create({
        data: { contextSessionId: context.id, ...cached },
      });
      expect((await client.clearBotMemories(botId)).total).toBe(0);
      // The pinned memory facts are dropped everywhere, so the next turn shows the deletion.
      const unpinned = { profileSection: "preserve profile", promptSections: { automations: { render: "preserve routines", compactionEpoch: 3 } } };
      expect(
        await app.prisma.contextPromptSnapshot.findUnique({
          where: { contextSessionId: context.id },
        })
      ).toMatchObject(unpinned);
      expect(await app.prisma.conversation.findUnique({ where: { botId } })).toEqual(conversation);
      expect(await store.recallMemory(botId, { query: "CONTROL914" })).not.toContain("own saved fact");
      expect(await store.recallMemory(botId, { query: "CONTROL914" })).toContain(
        "[shared_profile via Memory controls fixture] CONTROL914 shared user fact."
      );
      expect((await client.botMemories(peerId)).total).toBe(1);
    })
);

dbTest(
  "list shows one entry per fact, and deleting it removes every copy",
  async () =>
    fixture(async ({ app, store, botId, client }) => {
      const fact = "CONTROL914 historical duplicate.";
      await store.writeMemory(botId, { scope: "agent", tier: "profile", fact });
      await store.writeMemory(botId, { scope: "agent", tier: "log", fact: "CONTROL914 log-only fact." });
      // Deleting a fact removes every row that records it.
      const copy = await app.prisma.memoryFact.findFirstOrThrow({ where: { namespace: `agent:${botId}`, fact } });
      const { id: _id, ...duplicate } = copy;
      await app.prisma.memoryFact.create({ data: { ...duplicate, sourceOrdinal: duplicate.sourceOrdinal + 1, tier: "log" } });
      const listed = await client.botMemories(botId);
      expect(listed.total).toBe(2);
      expect(listed.memories.find((memory) => memory.content === fact)?.kind).toBe("profile");
      expect((await client.deleteBotMemory(botId, memoryLogicalId(fact))).total).toBe(1);
      expect(await app.prisma.memoryFact.count({ where: { namespace: `agent:${botId}`, fact } })).toBe(0);
      expect((await client.clearBotMemories(botId)).total).toBe(0);
      expect((await client.botMemories(botId)).total).toBe(0);
    })
);

dbTest(
  "clear covers more than the visible list limit",
  async () =>
    fixture(async ({ app, store, botId, client }) => {
      const contents = Array.from({ length: 1003 }, (_, i) => `CONTROL914 record ${i}.`);
      await app.prisma.memoryFact.createMany({
        data: contents.map((fact, sourceOrdinal) => ({
          namespace: `agent:${botId}`, scope: "agent", tier: "profile", fact, factHash: fact,
          logicalId: memoryLogicalId(fact), sourceOrdinal, origin: "tool", writtenByBotId: botId,
          createdAt: new Date("2026-09-14"),
        })),
      });
      const snapshot = await client.botMemories(botId);
      expect(snapshot.total).toBe(1003);
      expect(snapshot.memories.length).toBe(1000);
      await store.writeMemory(botId, { scope: "agent", tier: "log", fact: "[note] A note" });
      const latest = (await client.botMemorySnapshots(botId))[0]!;
      const detail = await client.botMemorySnapshot(botId, latest.id);
      expect(detail.currentFacts).toHaveLength(1004);
      expect(detail.currentFacts).toContainEqual(expect.objectContaining({ fact: "[note] A note", tier: "note" }));
      expect((await client.clearBotMemories(botId)).total).toBe(0);
      expect((await client.botMemories(botId)).total).toBe(0);
    }),
  30_000
);

dbTest(
  "changes produce content-free events across stores; no-op reads and empty clear stay silent",
  async () =>
    fixture(async ({ app, store, botId, client }) => {
      const events = () =>
        app.prisma.event.findMany({
          where: { topic: "memory.changed", entityId: botId },
          orderBy: { sequence: "asc" },
        });
      await store.reconcileBot(botId);
      expect(await events()).toHaveLength(0);
      const workerStore = new AgentDataStore(app.prisma, {
        root: store.root,
        workspaceRoot: store.workspaceRoot,
      });
      await workerStore.writeMemory(botId, {
        scope: "agent",
        tier: "log",
        fact: "CONTROL914 background save.",
      });
      expect(await events()).toHaveLength(1);
      expect((await events())[0]?.payload).toEqual({ botId });
      await store.reconcileBot(botId);
      await client.botMemories(botId);
      expect(await events()).toHaveLength(1);
      await client.clearBotMemories(botId);
      expect(await events()).toHaveLength(2);
      await client.clearBotMemories(botId);
      expect(await events()).toHaveLength(2);
    })
);

dbTest("automatic learning becomes visible only after inference and commit finish", async () =>
  fixture(async ({ app, store, botId, client }) => {
    let entered!: () => void;
    let release!: (text: string) => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const inference = new Promise<string>((resolve) => (release = resolve));
    const learner = new AgentDataStore(app.prisma, {
      root: store.root,
      workspaceRoot: store.workspaceRoot,
      memoryInference: async () => {
        entered();
        return inference;
      },
    });
    const turn = learner.recordTurnMemory(botId, {
      user: "CONTROL914 has a lasting calibration setting worth retaining.",
      assistant: "ACK",
    });
    try {
      await started;
      expect((await client.botMemories(botId)).total).toBe(0);
      release("log: CONTROL914 calibration is JADE-8241.");
      await turn;
      expect((await client.botMemories(botId)).memories[0]?.content).toBe(
        "CONTROL914 calibration is JADE-8241."
      );
      expect(await store.recallMemory(botId, { query: "JADE-8241" })).toContain("[journal]");
    } finally {
      release("NONE");
      await turn;
    }
  })
);

dbTest(
  "a real PostgreSQL commit reaches the portable client over the product SSE stream",
  async () =>
    fixture(async ({ app, store, botId, client }) => {
      await store.reconcileBot(botId);
      await app.eventWakeup.start();
      const cursor =
        (
          await app.prisma.event.findFirst({
            orderBy: { sequence: "desc" },
            select: { sequence: true },
          })
        )?.sequence.toString() ?? "0";
      const controller = new AbortController();
      let opened!: () => void;
      let received!: (value: string | null) => void;
      const open = new Promise<void>((resolve) => (opened = resolve));
      const event = new Promise<string | null>((resolve) => (received = resolve));
      const listen = client.listenForEvents(
        cursor,
        {
          onOpen: opened,
          onEvent: (event) => {
            if (event.topic === "memory.changed") received(event.entityId);
          },
        },
        controller.signal
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await open;
        await store.writeMemory(botId, {
          scope: "agent",
          tier: "profile",
          fact: "CONTROL914 streamed fact.",
        });
        expect(
          await Promise.race([
            event,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error("No live memory event")), 3000);
            }),
          ])
        ).toBe(botId);
        expect((await client.botMemories(botId)).memories[0]?.content).toBe(
          "CONTROL914 streamed fact."
        );
      } finally {
        if (timer) clearTimeout(timer);
        controller.abort();
        await listen;
      }
    })
);

dbTest(
  "memory curation HTTP routes configure daily schedule and trigger manual curation without routines",
  async () =>
    fixture(async ({ app, store, botId, peerId, client }) => {
      const initial = await client.botMemoryCuration(botId);
      expect(initial).toMatchObject({ botId, enabled: true, time: "03:00", lastStatus: null, activeRunId: null });
      expect(await app.prisma.routine.count({ where: { botId } })).toBe(0);

      const updated = await client.updateBotMemoryCuration(botId, { time: "05:30" });
      expect(updated).toMatchObject({ botId, enabled: true, time: "05:30" });
      expect(updated.nextRunAt).toBeGreaterThan(Date.now() - 1_000);

      const disabled = await client.updateBotMemoryCuration(botId, { enabled: false });
      expect(disabled).toMatchObject({ botId, enabled: false, time: "05:30", nextRunAt: null });

      await expect(client.updateBotMemoryCuration(botId, { time: "25:00" })).rejects.toMatchObject({ status: 400 });

      const skipped = await client.runBotMemoryCuration(botId);
      expect(skipped).toMatchObject({ status: "skipped", runId: null, skipReason: "no_memory_changes" });
      expect(skipped.curation).toMatchObject({ lastStatus: "skipped", lastSkipReason: "no_memory_changes" });

      await store.ownerAddMemory(botId, { content: "Remember quarterly review on Friday.", kind: "log" });
      const queued = await client.runBotMemoryCuration(botId);
      expect(queued.status).toBe("queued");
      expect(queued.runId).toBeTruthy();
      expect(queued.curation).toMatchObject({ activeRunId: queued.runId, lastStatus: "queued" });
      await expect(client.runBotMemoryCuration(botId)).rejects.toMatchObject({ status: 409 });
      expect(await app.prisma.routine.count({ where: { botId } })).toBe(0);

      await app.prisma.bot.update({ where: { id: peerId }, data: { status: "archived" } });
      await expect(client.botMemoryCuration(peerId)).rejects.toMatchObject({ status: 404 });
    })
);
