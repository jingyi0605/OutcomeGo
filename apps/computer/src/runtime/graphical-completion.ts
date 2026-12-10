import type { ActiveTurn } from "./types";
import type { BotMessage } from "../bot-compaction";
import { textFromContent } from "./content";

export const COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES = 20;
const REFUSED_OR_CANCELLED = /The turn has ended|Operation aborted|operation was aborted|AbortError|The user currently holds the graphical input lease|Agent graphical input interrupted by a control change|Graphical control changed|Agent graphical input is paused/;

/** Refused and cancelled calls don't count; any success resets the streak. */
export function observeGraphicalToolResult(active: ActiveTurn, failed: boolean, text: string): void {
  if (active.subagentType !== "computerUse" || active.toolFailureBreakerTripped) return;
  if (!failed) {
    active.toolFailureStreak = [];
    return;
  }
  if (active.pluginAbortController?.signal.aborted || REFUSED_OR_CANCELLED.test(text)) return;
  (active.toolFailureStreak ??= []).push("tool_error");
  if (active.toolFailureStreak.length < COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES) return;
  active.toolFailureBreakerTripped = true;
  active.endTurnRequested = true;
}

/** The Nth identical pointer action in a row gets a warning appended to its result. */
export const NO_PROGRESS_HINT_AT = 4;
/** The Nth identical pointer action in a row is not run; the worker is stopped instead. */
export const NO_PROGRESS_ABORT_AT = 8;

/** Actions whose repetition means the worker is stuck. Typing, keys and scrolling legitimately repeat. */
const POINTER_ACTIONS = new Set(["click", "move", "drag"]);
/** Looking at or waiting on the screen neither makes progress nor breaks a streak. */
const NEUTRAL_ACTIONS = new Set(["screenshot", "wait"]);

type RepeatableAction = { action: string; description?: unknown; then?: unknown; [key: string]: unknown };

const pointerSignature = (actions: readonly RepeatableAction[]): string => JSON.stringify(
  actions.map(({ description: _description, then: _then, ...rest }) =>
    Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))))
);

const describePointerAction = (action: RepeatableAction): string => {
  const at = (x: unknown, y: unknown) => typeof x === "number" && typeof y === "number" ? `(${x}, ${y})` : "the cursor position";
  return action.action === "drag"
    ? `drag from ${at(action.x, action.y)} to ${at(action.x2, action.y2)}`
    : `${action.action} at ${at(action.x, action.y)}`;
};

export type NoProgressObservation = { level: "none" | "hint" | "abort"; count: number; action: string };

/**
 * Counts how many times in a row a computerUse worker issued the exact same pointer action
 * (same type and coordinates). A different pointer action, or any typing, key press or scroll,
 * starts over; screenshots and waits are ignored. Call once per Computer call, before it runs.
 */
export function observeRepeatedPointerAction(active: ActiveTurn, actions: readonly RepeatableAction[]): NoProgressObservation {
  const none = { level: "none" as const, count: 0, action: "" };
  if (active.subagentType !== "computerUse") return none;
  const meaningful = actions.filter((action) => !NEUTRAL_ACTIONS.has(action.action));
  if (!meaningful.length) return none;
  if (!meaningful.every((action) => POINTER_ACTIONS.has(action.action))) {
    active.noProgressStreak = undefined;
    return none;
  }
  const signature = pointerSignature(meaningful);
  const count = active.noProgressStreak?.signature === signature ? active.noProgressStreak.count + 1 : 1;
  active.noProgressStreak = { signature, count };
  const action = describePointerAction(meaningful[0]!);
  const level = count >= NO_PROGRESS_ABORT_AT ? "abort" : count >= NO_PROGRESS_HINT_AT ? "hint" : "none";
  return { level, count, action };
}

/** Another tool (a browser call) means the worker changed approach. */
export function resetNoProgress(active: ActiveTurn): void {
  active.noProgressStreak = undefined;
}

export const noProgressHint = (count: number): string =>
  `No-progress warning: you have repeated this exact action ${count} times in a row and the screen did not change as expected. ` +
  `Do not repeat it again. Try a different approach: another target, the browser_* tools, or report that you are blocked.`;

/** Stops the worker: the action is not run, the turn ends, and graphicalFinalReport relays the blocked report. */
export function tripNoProgressBreaker(active: ActiveTurn, observation: NoProgressObservation): string {
  active.noProgressBreakerTripped = { count: observation.count, action: observation.action, screenshotPath: active.lastComputerScreenshotPath };
  active.endTurnRequested = true;
  console.info(JSON.stringify({ event: "computer_use.no_progress_stop", runId: active.runId, count: observation.count, action: observation.action }));
  return `Stopped: the same action (${observation.action}) was requested ${observation.count} times in a row without the screen changing as expected. It was not run again, and this task is ending with a blocked report.`;
}

export function noProgressReport(
  messages: readonly BotMessage[],
  tripped: NonNullable<ActiveTurn["noProgressBreakerTripped"]>
): string {
  const update = latestHelperUpdate(messages);
  return [
    "Status: blocked",
    `The helper is stuck: it repeated the same action (${tripped.action}) ${tripped.count} times in a row and the screen did not change as expected, so it was stopped.`,
    ...(tripped.screenshotPath ? [`Last screenshot: file://${tripped.screenshotPath}`] : []),
    ...(update === undefined ? [] : [`Its last update:\n\n${update}`]),
  ].join("\n\n");
}

const messageText = (message: BotMessage) =>
  typeof message.content === "string" ? message.content : textFromContent(message.content);
const isReminderOnly = (message: BotMessage) =>
  /^<system_reminder>[\s\S]*<\/system_reminder>$/.test(messageText(message).trim());

/** The helper's latest prose since its task message, or the summary that replaced it. */
export function latestHelperUpdate(messages: readonly BotMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "toolResult" || isReminderOnly(message)) continue;
    const summary = /<summary_content>([\s\S]*?)<\/summary_content>/.exec(
      message.role === "compactionSummary" ? String(message.summary ?? "") : messageText(message)
    )?.[1]?.trim();
    if (summary !== undefined) return summary;
    // Host notes are custom messages; only a real user message starts the task.
    if (message.role === "user") return undefined;
    if (message.role !== "assistant") continue;
    const text = textFromContent(message.content).trim();
    if (text) return text;
  }
  return undefined;
}

export function toolFailureReport(messages: readonly BotMessage[], streak: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const failure of [...streak].reverse()) counts.set(failure, (counts.get(failure) ?? 0) + 1);
  const update = latestHelperUpdate(messages);
  return [
    "Status: blocked",
    `The computer is unreachable: the last ${COMPUTER_USE_MAX_CONSECUTIVE_TOOL_FAILURES} tool calls all failed with no success in between, so the helper stopped. Last errors: ${[...counts].map(([failure, count]) => `${failure} (${count})`).join(", ")}.`,
    ...(update === undefined ? [] : [`Its last update:\n\n${update}`]),
  ].join("\n\n");
}

const RAW_TOOL_CALL_MARKUP = /<tool_call>|<function=/;
const RAW_FUNCTION_NAME = /<function=([A-Za-z0-9_.-]{1,64})>/g;

/** A report that leaks tool-call markup did not do that step; say so instead of relaying the markup. */
export function blockedReportForRawToolCall(text: string): string | undefined {
  const markupAt = text.search(RAW_TOOL_CALL_MARKUP);
  if (markupAt < 0) return undefined;
  const tools = [...new Set([...text.matchAll(RAW_FUNCTION_NAME)].map((match) => match[1]))];
  const before = text.slice(0, markupAt).replace(/^Status:\s*\w+\s*$/im, "").trim();
  return [
    "Status: blocked",
    `I tried to call ${tools.length === 0 ? "a tool" : tools.join(", ")}, which I do not have here, so that step was not done.`,
    ...(before.length === 0 ? [] : [before]),
  ].join("\n\n");
}

/** The computerUse report the parent receives: the breaker's report, or the final text with leaked markup replaced. */
export function graphicalFinalReport(active: ActiveTurn, messages: readonly BotMessage[]): { id: string; text: string } | null {
  if (active.subagentType !== "computerUse" || active.pluginAbortController?.signal.aborted || active.lastStopReason === "aborted") return null;
  if (active.toolFailureBreakerTripped)
    return { id: `assistant:${active.runId}:tool-failures`, text: toolFailureReport(messages, active.toolFailureStreak ?? []) };
  if (active.noProgressBreakerTripped)
    return { id: `assistant:${active.runId}:no-progress`, text: noProgressReport(messages, active.noProgressBreakerTripped) };
  const last = active.lastAgentMessage;
  const replaced = last ? blockedReportForRawToolCall(last.text) : undefined;
  return last && replaced ? { id: last.id, text: replaced } : null;
}
