import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentDataStore, AgentMessaging } from "../src";

const captureLockKey = (strings: TemplateStringsArray, values: unknown[]): string => {
  const sql = strings.join("?");
  if (sql.includes("hashtext('user-time-zone')")) return "user-time-zone";
  return String(values[0] ?? sql);
};

describe("time zone and automation reconciliation lock ordering", () => {
  test("updateUserTimeZone locks agent-lifecycle (botId ASC) before routine (id ASC)", async () => {
    const locks: string[] = [];
    const seenOrderBys: Record<string, unknown> = {};
    const tx = {
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        locks.push(captureLockKey(strings, values));
        return 1;
      },
      userTimeZoneSettings: {
        findUnique: async () => ({ id: "global", detected: "Asia/Singapore", override: null }),
        upsert: async ({ update }: { update: { detected: string | null; override: string | null } }) => ({
          id: "global",
          ...update,
        }),
      },
      botMemoryCuration: {
        findMany: async (args: { orderBy?: unknown }) => {
          seenOrderBys.botMemoryCuration = args.orderBy;
          return [{ botId: "bot-a" }, { botId: "bot-b" }];
        },
        findUnique: async () => null,
      },
      routine: {
        findMany: async (args: { orderBy?: unknown }) => {
          seenOrderBys.routine = args.orderBy;
          return [{ id: "00000000-0000-4000-8000-000000000001" }, { id: "ffffffff-0000-4000-8000-000000000002" }];
        },
        findUnique: async () => null,
      },
    };
    const messaging = Object.create(AgentMessaging.prototype) as AgentMessaging;
    await messaging.updateUserTimeZone(tx as never, { detected: "Asia/Shanghai" });

    expect(seenOrderBys.botMemoryCuration).toEqual({ botId: "asc" });
    expect(seenOrderBys.routine).toEqual({ id: "asc" });
    expect(locks).toEqual([
      "user-time-zone",
      "agent-lifecycle:bot-a",
      "agent-lifecycle:bot-b",
      "routine:00000000-0000-4000-8000-000000000001",
      "routine:ffffffff-0000-4000-8000-000000000002",
    ]);
  });

  test("first-time pinRoutinesToScheduledZone acquires owner, agent-files, then routine locks by level in ASC order", async () => {
    const locks: string[] = [];
    const tx = {
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        locks.push(captureLockKey(strings, values));
        return 1;
      },
      userTimeZoneSettings: {
        findUnique: async () => null,
        upsert: async ({ create }: { create: { id: string; detected: string | null; override: string | null } }) => create,
      },
      botMemoryCuration: {
        findMany: async () => [{ botId: "bot-b" }],
        findUnique: async () => null,
      },
      channelMember: {
        findMany: async () => [{ botId: "bot-a" }, { botId: "bot-c" }],
      },
      routine: {
        findMany: async () => [
          { id: "00000000-0000-4000-8000-000000000001", botId: "bot-b", channelId: null },
          { id: "00000000-0000-4000-8000-000000000002", botId: null, channelId: "group-1" },
          { id: "00000000-0000-4000-8000-000000000003", botId: "bot-a", channelId: null },
        ],
        findUnique: async () => null,
      },
    };
    const messaging = Object.create(AgentMessaging.prototype) as AgentMessaging;
    Object.assign(messaging, { agentData: { writeRoutine: async () => undefined } });
    await messaging.updateUserTimeZone(tx as never, { detected: "Asia/Shanghai" });

    expect(locks).toEqual([
      "user-time-zone",
      "agent-lifecycle:bot-b",
      "agent-lifecycle:bot-a",
      "agent-lifecycle:bot-b",
      "bot-run-claim:bot-a",
      "bot-run-claim:bot-c",
      "group-execution:group-1",
      "agent-files:bot-a",
      "agent-files:bot-b",
      "routine:00000000-0000-4000-8000-000000000001",
      "routine:00000000-0000-4000-8000-000000000002",
      "routine:00000000-0000-4000-8000-000000000003",
      "routine:00000000-0000-4000-8000-000000000001",
      "routine:00000000-0000-4000-8000-000000000002",
      "routine:00000000-0000-4000-8000-000000000003",
    ]);
  });

  test("reconcileAutomationFilesBatch locks routines in id ASC order despite reverse slug order and skips no-op updates", async () => {
    const root = await mkdtemp(join(tmpdir(), "openteam-lock-order-"));
    const botId = "00000000-0000-4000-8000-000000000099";
    const lowId = "00000000-0000-4000-8000-000000000001";
    const highId = "ffffffff-0000-4000-8000-000000000002";
    const now = new Date("2026-12-09T10:00:00.000Z");
    const nextRunAt = new Date("2026-12-10T01:00:00.000Z");
    const locks: string[] = [];
    let routineUpdateCount = 0;

    try {
      const records = new Map<string, any>([
        [
          "alpha",
          {
            id: highId,
            botId,
            slug: "alpha",
            name: "Alpha",
            prompt: "Run alpha",
            trigger: { type: "cron", schedule: "0 9 * * *" },
            triggerPresentation: null,
            provenance: "user",
            scheduleText: "0 9 * * *",
            scheduleKind: "cron",
            cronExpression: "0 9 * * *",
            intervalSeconds: null,
            timezoneMode: "installation",
            timezone: "Asia/Shanghai",
            enabled: true,
            revision: 1,
            validationError: null,
            pausedAt: null,
            deletedAt: null,
            scheduleAnchorAt: now,
            nextRunAt,
            runLedger: [],
          },
        ],
        [
          "zeta",
          {
            id: lowId,
            botId,
            slug: "zeta",
            name: "Zeta",
            prompt: "Run zeta",
            trigger: { type: "cron", schedule: "0 9 * * *" },
            triggerPresentation: null,
            provenance: "user",
            scheduleText: "0 9 * * *",
            scheduleKind: "cron",
            cronExpression: "0 9 * * *",
            intervalSeconds: null,
            timezoneMode: "installation",
            timezone: "Asia/Shanghai",
            enabled: true,
            revision: 1,
            validationError: null,
            pausedAt: null,
            deletedAt: null,
            scheduleAnchorAt: now,
            nextRunAt,
            runLedger: [],
          },
        ],
      ]);
      const byId = new Map<string, any>([...records.values()].map((r) => [r.id, r]));

      for (const record of records.values()) {
        const dir = join(root, "agents", botId, "automations", record.slug);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "automation.json"),
          JSON.stringify({
            name: record.name,
            prompt: record.prompt,
            trigger: record.trigger,
            provenance: record.provenance,
            enabled: record.enabled,
          })
        );
      }

      const tx = {
        $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
          locks.push(captureLockKey(strings, values));
          return 1;
        },
        userTimeZoneSettings: {
          findUnique: async () => ({ id: "global", detected: "Asia/Shanghai", override: null }),
        },
        routine: {
          findMany: async (args: { where?: { slug?: unknown }; orderBy?: unknown }) => {
            if (args.where?.slug) return [];
            expect(args.orderBy).toEqual({ id: "asc" });
            return [{ id: lowId }, { id: highId }];
          },
          findUnique: async ({ where }: { where: { id?: string; botId_slug?: { slug: string } } }) =>
            where.id ? (byId.get(where.id) ?? null) : (records.get(where.botId_slug!.slug) ?? null),
          update: async () => {
            routineUpdateCount += 1;
            throw new Error("Unexpected no-op routine.update");
          },
        },
        routineExecution: {
          count: async () => 1,
          findFirst: async () => null,
        },
        routineRevision: {
          findUnique: async () => ({ callId: null, runId: null }),
        },
        agentFileState: {
          upsert: async () => ({}),
        },
      };
      const prisma = {
        bot: { findMany: async () => [{ id: botId }] },
        $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      };
      const store = new AgentDataStore(prisma as never, { root, workspaceRoot: root });
      const result = await store.reconcileAutomationFilesBatch(null, 10);

      expect(result.warnings).toEqual([]);
      expect(routineUpdateCount).toBe(0);
      expect(locks).toEqual([
        `agent-files:${botId}`,
        `routine:${lowId}`,
        `routine:${highId}`,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
