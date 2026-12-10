import { expect, spyOn, test } from "bun:test";
import { classifyTurnEnd, logTurnEnd } from "../../src/runtime/turn-end";
import type { ActiveTurn } from "../../src/runtime/types";

const turn = (fields: Partial<ActiveTurn> = {}) => ({ lastStopReason: "stop", ...fields }) as ActiveTurn;

test("a breaker explains the stop even though the turn settles as completed", () => {
  expect(classifyTurnEnd(turn({ noProgressBreakerTripped: { count: 8, action: "click" }, endTurnRequested: true }), "completed")).toBe("no_progress_breaker");
  expect(classifyTurnEnd(turn({ toolFailureBreakerTripped: true, endTurnRequested: true }), "completed")).toBe("tool_failure_breaker");
});

test("cancel sources are told apart", () => {
  const reasonFor = (cancelSource: ActiveTurn["cancelSource"], status = "cancelled") => classifyTurnEnd(turn({ cancelSource }), status);
  expect(reasonFor("stop")).toBe("user_stop");
  expect(reasonFor("user_message", "interrupted")).toBe("user_message");
  expect(reasonFor("parent_message", "interrupted")).toBe("parent_message");
  expect(reasonFor("client_disconnected", "interrupted")).toBe("client_disconnected");
  expect(reasonFor("setup_aborted", "interrupted")).toBe("setup_aborted");
  expect(reasonFor("unspecified", "interrupted")).toBe("cancelled");
});

test("errors, interruptions and normal endings are classified", () => {
  expect(classifyTurnEnd(turn({ lastStopReason: "error" }), "failed")).toBe("model_error");
  expect(classifyTurnEnd(turn({ lastStopReason: "stop" }), "failed")).toBe("turn_error");
  expect(classifyTurnEnd(turn({ lastStopReason: "aborted" }), "interrupted")).toBe("interrupted");
  expect(classifyTurnEnd(turn({ endTurnRequested: true }), "completed")).toBe("ended_by_tool");
  expect(classifyTurnEnd(turn(), "completed")).toBe("completed");
});

test("each finished turn logs one line with its reason", () => {
  const info = spyOn(console, "info").mockImplementation(() => {});
  try {
    logTurnEnd(
      turn({ runId: "run-9", botId: "bot", subagentType: "computerUse", requestSource: "agent", cancelSource: "stop", turnStartedAt: Date.now() - 1500 }),
      "cancelled",
      { message: "x".repeat(500) }
    );
    const event = JSON.parse(info.mock.calls[0]![0] as string);
    expect(event).toMatchObject({ event: "turn.end", runId: "run-9", subagentType: "computerUse", status: "cancelled", reason: "user_stop" });
    expect(event.elapsedMs).toBeGreaterThanOrEqual(1500);
    expect(event.error.length).toBe(240);
  } finally {
    info.mockRestore();
  }
});

test("cancel records where the request came from and keeps the first source", async () => {
  const { ComputerRuntime } = await import("../../src/runtime");
  const runtime = new ComputerRuntime() as any;
  const active: any = { runId: "r", session: { abort: async () => {} }, pluginAbortController: new AbortController() };
  runtime.activeByRun.set("r", active);
  await runtime.cancel("r", "parent_message");
  await runtime.cancel("r", "stop");
  expect(active.cancelSource).toBe("parent_message");
  const dropped: any = { runId: "d", session: { abort: async () => {} }, pluginAbortController: new AbortController() };
  runtime.activeByRun.set("d", dropped);
  await runtime.cancel("d", undefined, { source: "client_disconnected" });
  expect(dropped.cancelSource).toBe("client_disconnected");
});
