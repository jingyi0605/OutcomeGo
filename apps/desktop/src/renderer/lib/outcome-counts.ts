import type { TimeItem, TimeItemKind } from "@outcomego/contracts/task-overview";

/** Calendar item kinds counted in the sidebar's today & overdue badge. */
export const TODAY_CALENDAR_KINDS: readonly TimeItemKind[] = [
  "goal_due",
  "scheduled_once",
  "todo",
  "follow_up",
  "human_task",
  "work_item",
];

/** Fallback kinds when connected to a server that predates `scheduled_once` in `/api/schedule`. */
export const LEGACY_TODAY_CALENDAR_KINDS: readonly TimeItemKind[] = [
  "goal_due",
  "todo",
  "follow_up",
  "human_task",
  "work_item",
];

const TODAY_CALENDAR_KIND_SET: ReadonlySet<TimeItemKind> = new Set(TODAY_CALENDAR_KINDS);

const DONE_CALENDAR_STATES: ReadonlySet<string> = new Set([
  "completed",
  "accepted",
  "cancelled",
  "skipped",
  "archived",
]);

function calendarItemDedupKey(item: TimeItem): string {
  if (item.kind === "work_item" || item.kind === "human_task") {
    if (item.link.type === "work_item") return `work_item:${item.link.id}`;
    return item.id.replace(/:(due|actual)$/, "");
  }
  const outcomeId = item.outcomeId ?? item.relatedOutcomeId;
  return outcomeId ? `outcome:${outcomeId}` : item.id;
}

/** Counts unfinished today and historical overdue calendar items, deduplicated per entity. */
export function countTodayCalendarItems(items: readonly TimeItem[]): number {
  const seen = new Set<string>();
  for (const item of items) {
    if (!TODAY_CALENDAR_KIND_SET.has(item.kind)) continue;
    if (DONE_CALENDAR_STATES.has(item.state)) continue;
    seen.add(calendarItemDedupKey(item));
  }
  return seen.size;
}

/** Goals per Bot: the floating window's yellow badge. */
export function countByBot(items: ReadonlyArray<{ botId: string | null }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) if (item.botId) counts[item.botId] = (counts[item.botId] ?? 0) + 1;
  return counts;
}

export const sameCounts = (
  left: Readonly<Record<string, number>> = {},
  right: Readonly<Record<string, number>> = {}
) => {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
};
