import type { ActiveTurn } from "./types";

/**
 * Why a turn ended. A computerUse worker that "stops by itself" is otherwise indistinguishable from one
 * that was cancelled, interrupted by a disconnect, cut off by a model error or stopped by a breaker.
 */
export type TurnEndReason =
  | "no_progress_breaker"
  | "tool_failure_breaker"
  | "client_disconnected"
  | "setup_aborted"
  | "user_stop"
  | "user_message"
  | "parent_message"
  | "cancelled"
  | "interrupted"
  | "model_error"
  | "turn_error"
  | "ended_by_tool"
  | "completed";

/** Where a cancel request came from: the cancel API's reason, or one of the runtime's own paths. */
export type CancelSource = "stop" | "user_message" | "parent_message" | "client_disconnected" | "setup_aborted" | "unspecified";

const CANCEL_REASONS: Record<CancelSource, TurnEndReason> = {
  stop: "user_stop",
  user_message: "user_message",
  parent_message: "parent_message",
  client_disconnected: "client_disconnected",
  setup_aborted: "setup_aborted",
  unspecified: "cancelled",
};

export function classifyTurnEnd(
  active: Pick<ActiveTurn, "noProgressBreakerTripped" | "toolFailureBreakerTripped" | "cancelSource" | "lastStopReason" | "endTurnRequested">,
  status: string
): TurnEndReason {
  // A breaker ends the turn itself, so it explains the stop even though the turn settles as completed.
  if (active.noProgressBreakerTripped) return "no_progress_breaker";
  if (active.toolFailureBreakerTripped) return "tool_failure_breaker";
  if (active.cancelSource) return CANCEL_REASONS[active.cancelSource];
  if (status === "failed") return active.lastStopReason === "error" ? "model_error" : "turn_error";
  if (status === "interrupted" || status === "cancelled") return "interrupted";
  return active.endTurnRequested ? "ended_by_tool" : "completed";
}

/** One line per finished turn; grep `"event":"turn.end"` to see why a worker stopped. */
export function logTurnEnd(active: ActiveTurn, status: string, error: { message?: string } | undefined): void {
  console.info(JSON.stringify({
    event: "turn.end",
    runId: active.runId,
    botId: active.botId,
    subagentType: active.subagentType,
    requestSource: active.requestSource,
    status,
    reason: classifyTurnEnd(active, status),
    lastStopReason: active.lastStopReason,
    elapsedMs: active.turnStartedAt === undefined ? undefined : Date.now() - active.turnStartedAt,
    ...(error?.message ? { error: error.message.slice(0, 240) } : {}),
    ...(active.noProgressBreakerTripped ? { stuckAction: active.noProgressBreakerTripped.action, repeatCount: active.noProgressBreakerTripped.count } : {}),
  }));
}
