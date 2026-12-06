import { expect, mock, test } from "bun:test";
import type { Prisma } from "@outcomego/db";
import { resolvePluginWorkAttribution } from "../../src/services/plugin/work-attribution";

const now = new Date("2026-12-06T12:02:00Z");
const requestRootId = "49b9f3be-4c04-48db-b069-78030d15e5c4";
const input = {
  connectionId: "connection",
  createdBy: { tool: "session_create", idPath: "sessionId" },
  now,
  syncIntervalSeconds: 60,
  notifyConfirmSeconds: 30,
};

function client(
  results: unknown[] = [],
  running = false,
  runs: Array<{ botId: string; runId: string; outcomeId: string | null; taskContextRunId?: string }> = [],
) {
  const findMany = mock(async (_args: Prisma.PluginInvocationFindManyArgs) =>
    results.map((result, index) => ({
      result,
      botId: "bot",
      runId: runs[index]?.runId ?? null,
      run: runs[index]
        ? {
            id: runs[index].runId,
            botId: runs[index].botId,
            channelId: null,
            outcomeId: runs[index].outcomeId,
            requestProgress: null,
            inboxEvents: runs[index].taskContextRunId
              ? [{ payload: { taskContextRunId: runs[index].taskContextRunId } }]
              : [],
          }
        : null,
    })),
  );
  const findFirst = mock(async (_args: Prisma.PluginInvocationFindFirstArgs) =>
    running ? { id: "pending" } : null,
  );
  const db = {
    pluginInvocation: { findMany, findFirst },
    run: { findMany: async () => [{ id: requestRootId, botId: "bot", channelId: null, requestProgress: {} }] },
    outcome: { findMany: async () => [{ id: "outcome" }] },
  } as unknown as Parameters<typeof resolvePluginWorkAttribution>[0];
  return { db, findMany, findFirst };
}

test("uses the newest 200 completed local creates and accepts MCP result forms", async () => {
  const { db, findMany, findFirst } = client([
    { isError: true, structuredContent: { sessionId: "error" } },
    { structuredContent: { sessionId: "structured" } },
    { content: [{ type: "text", text: '{"sessionId":"text"}' }] },
    { content: [{ type: "text", text: "not JSON" }] },
  ]);

  const result = await resolvePluginWorkAttribution(db, {
    ...input,
    items: ["structured", "text", "error", "missing"].map((externalId) => ({ externalId })),
  });

  expect(findMany).toHaveBeenCalledTimes(1);
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { connectionId: "connection", toolName: "session_create", status: "completed" },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: 200,
  }));
  expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { connectionId: "connection", toolName: "session_create", status: "running" },
  }));
  for (const id of ["structured", "text"]) {
    expect(result.get(id)).toEqual({
      origin: "bot",
      botId: "bot",
      runId: null,
      requestRunId: null,
      outcomeId: null,
      attributedAt: now,
    });
  }
  for (const id of ["error", "missing"]) {
    expect(result.get(id)).toMatchObject({ origin: "external", attributedAt: now });
  }
});

test("associates the matching run, request root, and outcome", async () => {
  const { db } = client(
    [{ structuredContent: { sessionId: "session" } }],
    false,
    [{ botId: "bot", runId: "run", outcomeId: "outcome", taskContextRunId: requestRootId }],
  );

  const result = await resolvePluginWorkAttribution(db, {
    ...input,
    items: [{ externalId: "session" }],
  });

  expect(result.get("session")).toEqual({
    origin: "bot",
    botId: "bot",
    runId: "run",
    requestRunId: requestRootId,
    outcomeId: "outcome",
    attributedAt: now,
  });
});

test("keeps bot attribution when the creating run references a missing outcome", async () => {
  const { db } = client(
    [{ structuredContent: { sessionId: "session" } }],
    false,
    [{ botId: "bot", runId: "run", outcomeId: "missing-outcome" }],
  );

  const result = await resolvePluginWorkAttribution(db, { ...input, items: [{ externalId: "session" }] });

  expect(result.get("session")).toMatchObject({ origin: "bot", runId: "run", requestRunId: null, outcomeId: null });
});

test("keeps unmatched work pending during a running create", async () => {
  const { db } = client([{ structuredContent: { sessionId: "known" } }], true);

  const result = await resolvePluginWorkAttribution(db, {
    ...input,
    items: [
      { externalId: "fresh" }, { externalId: "known" },
      { externalId: "provisional", origin: "external", createdAt: now, attributedAt: now },
    ],
  });

  expect(result.has("fresh")).toBe(false);
  expect(result.get("provisional")).toMatchObject({ origin: "external", attributedAt: null });
  expect(result.get("known")).toMatchObject({ origin: "bot", attributedAt: now });
});

test("re-evaluates external rows only inside the attribution window", async () => {
  const { db, findMany, findFirst } = client();
  const createdAt = new Date(now.getTime() - 90_001);

  const result = await resolvePluginWorkAttribution(db, {
    ...input,
    items: [
      { externalId: "bot", origin: "bot", createdAt, attributedAt: now },
      { externalId: "expired", origin: "external", createdAt, attributedAt: now },
    ],
  });

  expect(result.size).toBe(0);
  expect(findMany).not.toHaveBeenCalled();
  expect(findFirst).not.toHaveBeenCalled();
});

test("uses external attribution when the manifest has no creator mapping", async () => {
  const { db, findMany, findFirst } = client([], true);

  const result = await resolvePluginWorkAttribution(db, {
    ...input,
    createdBy: undefined,
    items: [{ externalId: "fresh" }],
  });

  expect(result.get("fresh")).toMatchObject({ origin: "external", attributedAt: now });
  expect(findMany).not.toHaveBeenCalled();
  expect(findFirst).not.toHaveBeenCalled();
});
