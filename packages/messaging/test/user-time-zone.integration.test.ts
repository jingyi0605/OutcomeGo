import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore, AgentMessaging } from "../src";
import { nextRoutineRun, RoutineService } from "../src/routines";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

/** The wall-clock hour and minute of an instant in a zone, as "HH:MM". */
const wallClock = (at: Date | null, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at!);

test.skipIf(!databaseUrl)("routines follow the user's zone; ones scheduled before it was known keep their moments", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const channelId = randomUUID();
  const botId = randomUUID();
  const owner = { kind: "group" as const, id: channelId };
  const routines = new RoutineService(prisma, { enqueueWake: async () => ({ run: { id: randomUUID() } }) });
  const messaging = Object.create(AgentMessaging.prototype) as AgentMessaging;
  const written: string[] = [];
  Object.assign(messaging, { prisma, agentData: { writeRoutine: async (_bot: string, id: string) => void written.push(id) } });
  const setZone = (update: { detected?: string; override?: string | null }) =>
    prisma.$transaction((tx) => messaging.updateUserTimeZone(tx, update));
  const create = async (name: string) =>
    String((await routines.mutateOwner(owner, randomUUID(), null, {
      action: "create", name, prompt: "Post the standup.", schedule: "15 9 * * 1-5",
    })).id);
  const previousZone = await prisma.userTimeZoneSettings.findUnique({ where: { id: "global" } });
  try {
    await prisma.userTimeZoneSettings.deleteMany({ where: { id: "global" } });
    await prisma.channel.create({ data: { id: channelId, kind: "group", name: "Time zone test" } });
    await prisma.bot.create({ data: { id: botId, name: "Time zone fixture", defaultDirectory: "/tmp/tz-test", status: "active",
      conversation: { create: { id: randomUUID() } }, channelMemberships: { create: { channelId, ordinal: 0 } } } });

    // Before any app reports a zone, routines run on UTC.
    expect(await messaging.userTimeZone()).toBe("UTC");
    const early = await create("Before the app connected");
    const scheduledEarly = await prisma.routine.findUniqueOrThrow({ where: { id: early } });
    expect(scheduledEarly).toMatchObject({ timezone: "UTC", timezoneMode: "installation" });
    expect(wallClock(scheduledEarly.nextRunAt, "UTC")).toBe("09:15");

    // The first report pins it to UTC, so it keeps firing at the same moment.
    expect(await setZone({ detected: "america/new_york" })).toEqual({
      detectedTimeZone: "America/New_York", overrideTimeZone: null, timeZone: "America/New_York",
    });
    const pinned = await prisma.routine.findUniqueOrThrow({ where: { id: early } });
    expect(pinned).toMatchObject({ scheduleText: "CRON_TZ=UTC 15 9 * * 1-5", timezoneMode: "pinned", timezone: "UTC" });
    expect(pinned.trigger).toEqual({ type: "cron", schedule: "CRON_TZ=UTC 15 9 * * 1-5" });
    expect(pinned.triggerPresentation).toEqual({ version: 1, trigger: { type: "cron", schedule: "CRON_TZ=UTC 15 9 * * 1-5" } });
    expect(pinned.nextRunAt).toEqual(scheduledEarly.nextRunAt);

    // New routines run on the user's clock, and the UpdateRoutine result says so.
    const standup = await create("Standup");
    const created = await prisma.routine.findUniqueOrThrow({ where: { id: standup } });
    expect(created).toMatchObject({ timezone: "America/New_York", timezoneMode: "installation" });
    expect(wallClock(created.nextRunAt, "America/New_York")).toBe("09:15");

    // Repeats are no-ops; a trip moves the routine to the new zone's 9:15.
    await setZone({ detected: "America/New_York" });
    await setZone({ detected: "Europe/London" });
    const travelled = await prisma.routine.findUniqueOrThrow({ where: { id: standup } });
    expect(travelled.timezone).toBe("Europe/London");
    expect(wallClock(travelled.nextRunAt, "Europe/London")).toBe("09:15");
    expect(travelled.nextRunAt).toEqual(nextRoutineRun({ ...travelled, timezone: "Europe/London" }, new Date()));
    expect((await prisma.routine.findUniqueOrThrow({ where: { id: early } })).nextRunAt).toEqual(scheduledEarly.nextRunAt);

    // The Settings override wins over whatever the devices detect, until it is cleared.
    expect((await setZone({ override: "Asia/Tokyo" })).timeZone).toBe("Asia/Tokyo");
    expect((await setZone({ detected: "America/Chicago" })).timeZone).toBe("Asia/Tokyo");
    expect((await prisma.routine.findUniqueOrThrow({ where: { id: standup } })).timezone).toBe("Asia/Tokyo");
    expect(await setZone({ override: null })).toEqual({
      detectedTimeZone: "America/Chicago", overrideTimeZone: null, timeZone: "America/Chicago",
    });
    expect(wallClock((await prisma.routine.findUniqueOrThrow({ where: { id: standup } })).nextRunAt, "America/Chicago")).toBe("09:15");

    // Unknown zones: a device's is ignored, an override is refused.
    expect((await setZone({ detected: "Not/AZone" })).timeZone).toBe("America/Chicago");
    await expect(setZone({ override: "Not/AZone" })).rejects.toThrow("Unknown time zone: Not/AZone");
    expect(written).toEqual([]);
  } finally {
    await prisma.bot.deleteMany({ where: { id: botId } });
    await prisma.channel.deleteMany({ where: { id: channelId } });
    await prisma.userTimeZoneSettings.deleteMany({ where: { id: "global" } });
    if (previousZone) await prisma.userTimeZoneSettings.create({ data: previousZone });
    await prisma.$disconnect();
  }
});

test.skipIf(!databaseUrl)("concurrent timezone changes and automation file reconciliation do not deadlock", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const root = await mkdtemp(join(tmpdir(), "openteam-tz-deadlock-"));
  const botId = randomUUID();
  const channelId = randomUUID();
  const conversationId = randomUUID();
  const store = new AgentDataStore(prisma, { root, workspaceRoot: root });
  const routines = new RoutineService(
    prisma,
    {
      enqueueWake: async (tx) => ({
        run: await tx.run.create({
          data: { botId, conversationId, channelId, userMessageId: randomUUID(), origin: "routine" },
        }),
      }),
    },
    store
  );
  const messaging = Object.create(AgentMessaging.prototype) as AgentMessaging;
  Object.assign(messaging, { prisma, agentData: store });
  const previousZone = await prisma.userTimeZoneSettings.findUnique({ where: { id: "global" } });

  // Pick two UUIDs whose ascending ID order is opposite to alphabetical slug order ("alpha" < "zeta").
  const [lowId, highId] = [randomUUID(), randomUUID()].sort() as [string, string];
  const now = new Date();
  const futureRun = new Date(now.getTime() + 60 * 60_000);
  try {
    await prisma.userTimeZoneSettings.upsert({
      where: { id: "global" },
      create: { id: "global", detected: "Asia/Singapore", override: null },
      update: { detected: "Asia/Singapore", override: null },
    });
    await prisma.bot.create({
      data: {
        id: botId,
        name: "Time zone deadlock fixture",
        defaultDirectory: root,
        status: "active",
        conversation: { create: { id: conversationId } },
      },
    });
    await prisma.channel.create({
      data: {
        id: channelId,
        kind: "bot_dm",
        name: "Time zone deadlock fixture",
        directKey: `bot:${botId}`,
        members: { create: { botId, ordinal: 0 } },
      },
    });
    await prisma.botMemoryCuration.create({
      data: { botId, enabled: true, time: "03:00", nextRunAt: futureRun },
    });
    for (const [id, slug, name] of [
      [highId, "alpha", "Alpha routine"],
      [lowId, "zeta", "Zeta routine"],
    ] as const) {
      await prisma.routine.create({
        data: {
          id,
          botId,
          slug,
          name,
          prompt: "Check status.",
          trigger: { type: "cron", schedule: "0 9 * * *" },
          scheduleText: "0 9 * * *",
          scheduleKind: "cron",
          cronExpression: "0 9 * * *",
          timezoneMode: "installation",
          timezone: "Asia/Singapore",
          enabled: true,
          revision: 1,
          scheduleAnchorAt: now,
          nextRunAt: futureRun,
        },
      });
      await prisma.routineRevision.create({
        data: {
          routineId: id,
          revision: 1,
          name,
          prompt: "Check status.",
          scheduleText: "0 9 * * *",
          scheduleKind: "cron",
          cronExpression: "0 9 * * *",
          timezoneMode: "installation",
          timezone: "Asia/Singapore",
          enabled: true,
          source: "api",
        },
      });
      await store.writeRoutine(botId, id);
    }

    // Reconcile once so tracked files match; a second no-op reconcile should not bump updatedAt.
    await store.reconcileAutomationFilesBatch(null, 100);
    const before = await prisma.routine.findMany({
      where: { botId },
      select: { id: true, updatedAt: true },
      orderBy: { id: "asc" },
    });
    await Bun.sleep(20);
    await store.reconcileAutomationFilesBatch(null, 100);
    const after = await prisma.routine.findMany({
      where: { botId },
      select: { id: true, updatedAt: true },
      orderBy: { id: "asc" },
    });
    expect(after).toEqual(before);

    // Race timezone flips against file reconciliation and scheduler dispatch across 20 waves.
    for (let i = 0; i < 20; i++) {
      const targetZone = i % 2 === 0 ? "Asia/Shanghai" : "Asia/Singapore";
      await Promise.all([
        prisma.$transaction((tx) => messaging.updateUserTimeZone(tx, { detected: targetZone })),
        store.reconcileAutomationFilesBatch(null, 100),
        store.reconcileAutomationFilesBatch(null, 100),
        routines.dispatchDue(now),
      ]);
    }

    const finalRoutines = await prisma.routine.findMany({ where: { botId }, orderBy: { id: "asc" } });
    expect(finalRoutines.map((r) => r.timezone)).toEqual(["Asia/Singapore", "Asia/Singapore"]);
  } finally {
    await store.stopWatching();
    await prisma.botMemoryCuration.deleteMany({ where: { botId } });
    await prisma.routineExecution.deleteMany({ where: { routine: { botId } } });
    await prisma.routineRevision.deleteMany({ where: { routine: { botId } } });
    await prisma.routine.deleteMany({ where: { botId } });
    await prisma.bot.deleteMany({ where: { id: botId } });
    await prisma.channel.deleteMany({ where: { id: channelId } });
    await prisma.userTimeZoneSettings.deleteMany({ where: { id: "global" } });
    if (previousZone) await prisma.userTimeZoneSettings.create({ data: previousZone });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
});
