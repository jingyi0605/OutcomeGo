import type { PluginAgentIcon, PluginWorkListStatus } from "@outcomego/contracts/task-overview";
import type { PluginWorkTracking, PluginWorkTrackingCondition } from "@outcomego/plugin-sdk";
import { isUnsupportedPollTool, unpackMcpResult } from "./mcp-result";

const MAX_EXCLUDED_SCOPES = 50;
const MAX_SCOPE_ID_LENGTH = 200;
const MAX_TITLE_LENGTH = 200;
const MAX_AGENT_TYPE_LENGTH = 80;
// A 128 KiB image as a base64 data URL.
const MAX_AGENT_ICON_URL_LENGTH = 180_000;
const AGENT_ICON_URL = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_SUMMARY_LENGTH = 300;
const MAX_HISTORY_MESSAGE_LENGTH = 280;
const MAX_HISTORY_CONTEXT_LENGTH = 1200;

export const readWorkPath = (value: unknown, path: string): unknown => {
  for (const segment of path.split(".")) {
    if (!segment || value === null || typeof value !== "object") return undefined;
    if (Array.isArray(value) && (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= value.length)) {
      return undefined;
    }
    const property = Object.getOwnPropertyDescriptor(value, segment);
    if (!property || !Object.hasOwn(property, "value")) return undefined;
    value = property.value;
  }
  return value;
};

export const matchesWorkCondition = (value: unknown, condition?: PluginWorkTrackingCondition): boolean =>
  condition !== undefined && readWorkPath(value, condition.path) === condition.equals;

const nonblankString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const readWorkText = (value: unknown, path: string | undefined, limit: number): string | null => {
  if (path === undefined) return null;
  const text = nonblankString(readWorkPath(value, path));
  return text?.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "") || null;
};

export const readWorkSummary = (value: unknown, path?: string): string | null =>
  readWorkText(value, path, MAX_SUMMARY_LENGTH);

const readWorkTimestamp = (value: unknown): string | null => {
  const timestamp = typeof value === "number" ? value
    : typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
      ? Date.parse(value)
      : NaN;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const workItems = (raw: unknown, path: string, source: "scope" | "session" | "question" | "history"): unknown[] => {
  const result = unpackMcpResult(raw);
  if (result.kind === "tool_error") {
    throw new Error(isUnsupportedPollTool(result.message) ? "Unknown tool" : "The MCP tool failed");
  }
  if (result.kind === "unreadable") throw new Error("The MCP tool returned unreadable output");
  const items = readWorkPath(result.value, path);
  if (!Array.isArray(items)) throw new Error(`MCP work ${source} result did not contain a list`);
  return items;
};

export const parseWorkExclusions = (value: unknown): { ids: Set<string>; truncated: boolean } => {
  const ids = new Set<string>();
  let truncated = false;
  if (typeof value !== "string") return { ids, truncated };
  for (const id of value.split(/[,\s]+/u)) {
    if (!id || ids.has(id)) continue;
    if (id.length > MAX_SCOPE_ID_LENGTH || ids.size >= MAX_EXCLUDED_SCOPES) {
      truncated = true;
    } else {
      ids.add(id);
    }
  }
  return { ids, truncated };
};

export const parseWorkScope = (
  raw: unknown,
  mapping: PluginWorkTracking["scope"],
  excludedIds: ReadonlySet<string> = new Set<string>()
): { scopes: Map<string, string | null>; invalidItems: number } => {
  const scopes = new Map<string, string | null>();
  const blocked = new Set(excludedIds);
  let invalidItems = 0;
  for (const row of workItems(raw, mapping.itemsPath, "scope")) {
    const id = nonblankString(readWorkPath(row, mapping.idPath));
    if (id === null) {
      invalidItems++;
      continue;
    }
    if (matchesWorkCondition(row, mapping.hiddenWhen)) {
      blocked.add(id);
      scopes.delete(id);
    }
    if (blocked.has(id)) continue;
    scopes.set(id, readWorkText(row, mapping.namePath, MAX_TITLE_LENGTH));
  }
  return { scopes, invalidItems };
};

export interface PluginWorkListItem {
  externalId: string;
  scopeId: string;
  status: PluginWorkListStatus;
  waiting: boolean;
  title: string | null;
  actorLabel: string | null;
  agentType: string | null;
  updatedAt: string | null;
}

export const parseWorkList = (
  raw: unknown,
  mapping: PluginWorkTracking["list"],
  allowedScopeIds: Pick<ReadonlySet<string>, "has">
): { items: PluginWorkListItem[]; invalidItems: number } => {
  const items: PluginWorkListItem[] = [];
  let invalidItems = 0;
  for (const row of workItems(raw, mapping.itemsPath, "session")) {
    const scopeId = nonblankString(readWorkPath(row, mapping.workspacePath));
    const externalId = nonblankString(readWorkPath(row, mapping.idPath));
    if (scopeId === null || externalId === null) {
      invalidItems++;
      continue;
    }
    if (!allowedScopeIds.has(scopeId) || mapping.skipWhen?.some((condition) => matchesWorkCondition(row, condition))) continue;
    const status = matchesWorkCondition(row, mapping.running) ? "running"
      : matchesWorkCondition(row, mapping.idle) ? "idle" : "unknown";
    items.push({
      externalId,
      scopeId,
      status,
      waiting: matchesWorkCondition(row, mapping.waitingWhen),
      title: readWorkText(row, mapping.titlePath, MAX_TITLE_LENGTH),
      actorLabel: readWorkText(row, mapping.actorPath, MAX_TITLE_LENGTH),
      agentType: readWorkText(row, mapping.agentTypePath, MAX_AGENT_TYPE_LENGTH),
      updatedAt: readWorkTimestamp(readWorkPath(row, mapping.updatedAtPath)),
    });
  }
  return { items, invalidItems };
};

/** Logos are decoration: an unusable entry is dropped, and the client draws its own icon. */
export const parseWorkAgentIcons = (value: unknown, path: string): Map<string, PluginAgentIcon> => {
  const icons = new Map<string, PluginAgentIcon>();
  const entries = readWorkPath(value, path);
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return icons;
  for (const [agentType, entry] of Object.entries(entries)) {
    const url = readWorkPath(entry, "url");
    if (typeof url !== "string" || url.length > MAX_AGENT_ICON_URL_LENGTH || !AGENT_ICON_URL.test(url)) continue;
    icons.set(agentType, readWorkPath(entry, "monochrome") === true ? { url, monochrome: true } : { url });
  }
  return icons;
};

export const parseWorkQuestions = (
  raw: unknown,
  mapping: NonNullable<PluginWorkTracking["questions"]>
): { openCallIds: string[]; invalidItems: number } => {
  const openCallIds = new Set<string>();
  let invalidItems = 0;
  for (const row of workItems(raw, mapping.itemsPath, "question")) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      invalidItems++;
      continue;
    }
    if (!matchesWorkCondition(row, mapping.openWhen)) continue;
    const ref = nonblankString(readWorkPath(row, mapping.refPath));
    if (ref === null) invalidItems++;
    else openCallIds.add(ref);
  }
  return { openCallIds: [...openCallIds], invalidItems };
};

const clipText = (text: string, limit: number): string =>
  text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");

const formatHistoryContext = (lines: readonly string[]): string | null => {
  if (!lines.length) return null;
  const join = (entries: readonly string[]) => entries.join("\n");
  const takeTail = (entries: readonly string[], budget: number): string[] => {
    const picked: string[] = [];
    let used = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const line = entries[i]!;
      const cost = line.length + (picked.length ? 1 : 0);
      if (used + cost > budget) {
        if (!picked.length) picked.unshift(clipText(line, budget));
        break;
      }
      picked.unshift(line);
      used += cost;
    }
    return picked;
  };

  const full = takeTail(lines, MAX_HISTORY_CONTEXT_LENGTH);
  if (full.length === lines.length) return join(full);
  // Keep the earliest message in the fetched page alongside recent turns when space permits.
  const opener = clipText(lines[0]!, Math.min(240, MAX_HISTORY_CONTEXT_LENGTH));
  const reserved = opener.length + 5; // "\n...\n"
  const tailBudget = MAX_HISTORY_CONTEXT_LENGTH - reserved;
  if (tailBudget >= 240) {
    const tail = takeTail(lines.slice(1), tailBudget);
    if (tail.length > 0) return `${opener}\n...\n${join(tail)}`;
  }
  return join(full);
};

export const parseWorkHistory = (
  raw: unknown,
  mapping: NonNullable<PluginWorkTracking["history"]>,
): { context: string | null; invalidItems: number } => {
  const lines: string[] = [];
  let invalidItems = 0;
  for (const row of workItems(raw, mapping.itemsPath, "history")) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      invalidItems++;
      continue;
    }
    const rawText = readWorkText(row, mapping.textPath, 1000);
    if (!rawText) continue;
    const normalized = rawText.replaceAll("\0", "").replace(/\s+/g, " ").trim();
    if (!normalized) continue;
    const role = readWorkText(row, mapping.rolePath, 32)?.replaceAll("\0", "").trim() || "message";
    lines.push(`${role}: ${clipText(normalized, MAX_HISTORY_MESSAGE_LENGTH)}`);
  }
  return { context: formatHistoryContext(lines), invalidItems };
};
