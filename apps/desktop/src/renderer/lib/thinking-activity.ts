import type { RunItemView } from "@outcomego/contracts";
import { translateCurrent } from "./i18n-catalog";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function toolName(item: RunItemView): string {
  const tool = record(item.content)?.tool;
  return typeof tool === "string" ? tool : (item.title ?? "");
}

export function generatedImageFileName(item: RunItemView): string | undefined {
  if (item.kind !== "tool" || item.status !== "completed" || toolName(item) !== "GenerateImage") return;
  const path = record(record(record(item.content)?.result)?.details)?.path;
  if (typeof path === "string") return /\/generated-images\/([^/]+)$/.exec(path)?.[1];
}

export function pendingImageGeneration(
  items: readonly RunItemView[],
  delivered: ReadonlySet<string>
): "generating" | "delivering" | null {
  if (isGeneratingImage(items)) return "generating";
  return items.some((item) => {
    const name = generatedImageFileName(item);
    return name !== undefined && !delivered.has(name);
  }) ? "delivering" : null;
}

export function isGeneratingImage(items: readonly RunItemView[] = []): boolean {
  return items.some(
    (item) => item.kind === "tool" && item.status === "running" && toolName(item) === "GenerateImage"
  );
}

/** Project only active runtime items; never display tool arguments or reasoning text. */
export function thinkingActivity(items: readonly RunItemView[] = []): string {
  let latest: RunItemView | undefined;
  for (const item of items) {
    if (item.status !== "running" && item.status !== "pending") continue;
    if (
      !latest ||
      item.createdAt > latest.createdAt ||
      (item.createdAt === latest.createdAt && item.updatedAt >= latest.updatedAt)
    )
      latest = item;
  }
  if (!latest) return "Thinking";
  if (latest.kind === "reasoning") return "Thinking";
  if (latest.kind === "command") return translateCurrent("Running commands");
  if (latest.kind === "file_change") return translateCurrent("Drafting the file");
  if (latest.kind === "compaction") return translateCurrent("Organizing context");
  // Runtime agent text is internal, not necessarily a message being sent to the user.
  switch (toolName(latest)) {
    case "SendToUser":
      return "Typing";
    case "read":
    case "Read":
    case "ReadFile":
    case "BoxRead":
      return translateCurrent("Reading file");
    case "WebSearch":
    case "web_search":
      return translateCurrent("Searching the web");
    case "WebFetch":
    case "web_fetch":
      return translateCurrent("Reading the web");
    case "write":
    case "edit":
    case "Write":
    case "Edit":
      return translateCurrent("Drafting the file");
    case "Shell":
    case "ExternalShell":
    case "bash":
    case "BoxShell":
      return translateCurrent("Running commands");
    case "Await":
    case "AwaitProcess":
      return translateCurrent("Waiting on a command");
    case "Computer":
    case "Screenshot":
      return translateCurrent("On its computer");
    case "SendToAgent":
    case "UpdateAgent":
      return translateCurrent("Messaging another assistant");
    case "Task":
    case "CheckSubagent":
      return translateCurrent("Waiting on another Bot");
    case "GenerateImage":
      return translateCurrent("Generating a photo");
    default:
      return latest.kind === "agent_message" ? "Thinking" : "Working";
  }
}

export type HeldActivity = { text: string; since: number; previous: string | null };
/** Coalesce rapid updates to the newest caption, without restarting equal captions. */
export function advanceActivity(
  current: HeldActivity,
  text: string,
  now: number,
  hold: number
): HeldActivity {
  return text === current.text || now - current.since < hold
    ? current
    : { text, since: now, previous: current.text };
}
export function activityElapsedLabel(since: number, now: number): string | null {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
}
