import type { OutcomeSummary } from "@outcomego/contracts/outcomes";
import type { ActivityCardText, ActivityItem, PluginWorkActivityItem, PluginWorkSyncStatus } from "@outcomego/contracts/task-overview";
import type { TimelineTone } from "../timeline/timeline-status";
import { BOT_OUTCOME_STATUSES, STUCK_OUTCOME_STATUSES, type AttentionRow } from "./dashboard-state";

/**
 * What the activity area of the dashboard shows and how (specs/004.10 design §3.3). Pure: no number is defined here.
 * The card limit and the layout choice come from the owner's policy as arguments.
 */

export interface ActivityStateStyle {
  /** English source string for the i18n catalog. */
  label: string;
  icon: string;
  tone: TimelineTone;
  /** Only work that is moving animates, and the stylesheet turns that off for reduced motion. */
  animated: boolean;
}

/** The states an activity or in-progress goal item can be in. */
export const ACTIVITY_STATE_STYLE: Record<string, ActivityStateStyle> = {
  in_progress: { label: "In progress", icon: "▶", tone: "review", animated: true },
  verifying: { label: "Verifying", icon: "◎", tone: "review", animated: false },
  waiting: { label: "Waiting", icon: "⧗", tone: "plan", animated: false },
  check_not_fired: { label: "Check did not fire", icon: "!", tone: "action", animated: false },
  needs_owner: { label: "Needs you", icon: "?", tone: "action", animated: false },
  blocked: { label: "Blocked", icon: "✕", tone: "fail", animated: false },
  no_follow_up: { label: "No one is following up", icon: "!", tone: "action", animated: false },
  completed: { label: "Completed", icon: "✓", tone: "pass", animated: false },
  accepted: { label: "Accepted", icon: "✓", tone: "pass", animated: false },
  queued: { label: "Queued", icon: "⧗", tone: "plan", animated: false },
  cancelled: { label: "Cancelled", icon: "–", tone: "muted", animated: false },
  running: { label: "Running", icon: "▶", tone: "review", animated: true },
  planning: { label: "Planning", icon: "◎", tone: "plan", animated: false },
  approved: { label: "Starting execution", icon: "◷", tone: "plan", animated: false },
  failed: { label: "Failed", icon: "✕", tone: "fail", animated: false },
  skipped: { label: "Skipped", icon: "–", tone: "muted", animated: false },
  paused: { label: "Paused", icon: "⏸", tone: "muted", animated: false },
  idle: { label: "Idle", icon: "◌", tone: "muted", animated: false },
  scheduled: { label: "Scheduled", icon: "◷", tone: "plan", animated: false },
  preparing: { label: "Preparing", icon: "◷", tone: "plan", animated: false },
  deferred: { label: "Deferred", icon: "⏸", tone: "plan", animated: false },
  waiting_owner: { label: "Needs you", icon: "?", tone: "action", animated: false },
  interrupted: { label: "Session was interrupted", icon: "–", tone: "muted", animated: false },
  ended: { label: "Session ended", icon: "–", tone: "muted", animated: false },
  unknown: { label: "Status unknown", icon: "·", tone: "muted", animated: false },
};

/** A state this version does not know (a newer server) still shows, as itself, without pretending to mean anything. */
export const styleForActivity = (state: string): ActivityStateStyle =>
  ACTIVITY_STATE_STYLE[state] ?? { label: state, icon: "·", tone: "muted", animated: false };

export type ActivityBucket = "working" | "waiting" | "blocked" | "other";

const BUCKETS: Record<string, ActivityBucket> = {
  in_progress: "working", verifying: "working", running: "working", planning: "working", approved: "working",
  waiting: "waiting", scheduled: "waiting", deferred: "waiting", paused: "waiting", idle: "waiting",
  blocked: "blocked", failed: "blocked", check_not_fired: "blocked", no_follow_up: "blocked", needs_owner: "blocked",
};

/** Which of the three counts a state belongs to in a group's summary. Finished and skipped work is counted in none. */
export const activityBucket = (state: string): ActivityBucket => BUCKETS[state] ?? "other";

/** What is drawn here: everything not already on the owner's "needs me" list, so nothing shows twice. */
export const visibleActivity = <T extends { needsOwner: boolean }>(items: readonly T[]): T[] => items.filter((item) => !item.needsOwner);

/** Finished work that belongs in "Recently completed" rather than "In progress". */
export const isCompletedActivity = (item: ActivityItem): boolean => item.state === "completed" || item.state === "accepted";
export const isCompletedPluginWork = ({ display }: PluginWorkActivityItem): boolean =>
  display === "completed" || display === "interrupted" || display === "ended";

const compareActivityByRecency = (a: ActivityItem, b: ActivityItem): number =>
  a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : a.id < b.id ? -1 : 1;

export interface ActivityGroup {
  botId: string;
  name: string;
  items: ActivityItem[];
  summary: { working: number; waiting: number; blocked: number };
}

export interface PluginActivityGroup {
  key: string;
  plugin: string;
  account: string;
  workspace?: string;
  items: PluginWorkActivityItem[];
  stale?: PluginWorkSyncStatus | undefined;
}

export const pluginWorkName = (plugin: string): string => plugin === "dsh-web" ? "DSH-WEB" : plugin;
export const pluginWorkWorkspace = (item: Pick<PluginWorkActivityItem, "workspaceName" | "workspaceId">): string =>
  item.workspaceName?.trim() || item.workspaceId;

export function groupActivityByPlugin(
  items: readonly PluginWorkActivityItem[], statuses: readonly PluginWorkSyncStatus[] = [],
): PluginActivityGroup[] {
  const accountKey = ({ plugin, account }: { plugin: string; account: string }) => JSON.stringify([plugin, account]);
  const stale = new Map(statuses.filter((status) => status.stale).map((status) => [accountKey(status), status]));
  const represented = new Set<string>();
  const groups = new Map<string, PluginActivityGroup>();
  for (const item of visibleActivity(items)) {
    const { plugin, account, workspaceId } = item;
    const key = JSON.stringify([plugin, account, workspaceId]);
    const accountId = accountKey(item);
    represented.add(accountId);
    let group = groups.get(key);
    if (!group) {
      group = { key, plugin, account, workspace: pluginWorkWorkspace(item), items: [], stale: stale.get(accountId) };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  for (const [key, status] of stale) {
    if (!represented.has(key)) groups.set(key, { key, plugin: status.plugin, account: status.account, items: [], stale: status });
  }
  return [...groups.values()];
}

/**
 * One group per bot, in the order of each bot's most recent item; the items keep the order they came in (the server
 * sends the most recently active first). The summary counts what is working, waiting and blocked.
 */
export function groupActivityByBot(items: readonly ActivityItem[], botName: (botId: string) => string): ActivityGroup[] {
  const groups = new Map<string, ActivityGroup>();
  for (const item of items) {
    let group = groups.get(item.botId);
    if (!group) {
      group = { botId: item.botId, name: botName(item.botId), items: [], summary: { working: 0, waiting: 0, blocked: 0 } };
      groups.set(item.botId, group);
    }
    group.items.push(item);
    const bucket = activityBucket(item.state);
    if (bucket !== "other") group.summary[bucket] += 1;
  }
  return [...groups.values()].sort((a, b) => {
    const latest = (group: ActivityGroup) => group.items.reduce((max, entry) => (entry.lastActivityAt > max ? entry.lastActivityAt : max), "");
    return latest(a) < latest(b) ? 1 : latest(a) > latest(b) ? -1 : 0;
  });
}

/** Cards while the list is short enough to read at a glance, a table past the owner's limit. */
export const activityPresentation = (count: number, cardMaxItems: number): "cards" | "table" => (count <= cardMaxItems ? "cards" : "table");

/**
 * The words on one card: the condensed wording when the server has it, otherwise the item's own text. The stylesheet
 * cuts them to one line of title and three of content; `full` is everything, for the hover tip.
 */
export function activityCardText(item: ActivityItem): ActivityCardText & { full: string } {
  return {
    title: item.digest?.title ?? item.title,
    brief: item.digest?.brief || (item.reason ?? item.doing ?? ""),
    full: [...new Set([item.title, item.doing, item.reason].filter(Boolean))].join("\n"),
  };
}

/** The words on one plugin session card: summarized digest when available, otherwise raw title and summary. */
export function pluginWorkCardText(item: PluginWorkActivityItem): ActivityCardText & { full: string } {
  const summary = item.display === "interrupted" ? null : item.summary;
  return {
    title: item.digest?.title ?? item.title,
    brief: item.digest?.brief || summary || "",
    full: [...new Set([item.title, item.digest?.title, item.digest?.brief, summary].filter(Boolean))].join("\n"),
  };
}

const AGE_UNITS = [["day", 86_400], ["hour", 3_600], ["minute", 60]] as const;

/** How long ago, in whole minutes, hours or days. Null under a minute (including a slightly fast server clock). */
export function activityAge(at: string, now: number, locale: string): string | null {
  const seconds = (now - Date.parse(at)) / 1000;
  const unit = AGE_UNITS.find(([, size]) => seconds >= size);
  if (!unit) return null;
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(-Math.floor(seconds / unit[1]), unit[0]);
}

/**
 * Merges active/waiting/blocked bot activity items with active/paused/failed outcomes into one deduplicated
 * "In progress" stream:
 * - Items already on the owner's "Needs your action" list stay out of this stream.
 * - Completed activity items stay out of "In progress" and are shown in "Recently completed" instead.
 * - Outcomes in planning/approved/running that are already represented by a live goal_task activity row are skipped
 *   so the same goal never shows twice.
 * - Paused and failed outcomes are always included (unless already on the owner's list) so stalled work is never hidden.
 */
export function mergeInProgressItems(
  activity: readonly ActivityItem[] | null | undefined,
  outcomes: readonly OutcomeSummary[],
  attention: readonly AttentionRow[],
  outcomeDigests: Readonly<Record<string, ActivityCardText>> = {},
): ActivityItem[] {
  const base = visibleActivity(activity ?? []).filter((item) => !isCompletedActivity(item));
  const attentionIds = new Set(attention.map((row) => row.outcomeId));
  const coveredOutcomeIds = new Set(
    base
      .filter((item) => (item.type === "goal_task" || item.type === "scheduled_once") && item.link.type === "outcome")
      .map((item) => item.link.id),
  );
  const synthesized: ActivityItem[] = [];
  for (const outcome of outcomes) {
    if (attentionIds.has(outcome.id)) continue;
    const isWorking = BOT_OUTCOME_STATUSES.includes(outcome.status);
    const isStuck = STUCK_OUTCOME_STATUSES.includes(outcome.status);
    if (!isWorking && !isStuck) continue;
    if (isWorking && coveredOutcomeIds.has(outcome.id)) continue;
    synthesized.push({
      id: `outcome:${outcome.id}`,
      type: "goal_task",
      botId: outcome.botId ?? "",
      title: outcome.title,
      state: outcome.status as ActivityItem["state"],
      reason: null,
      doing: null,
      progress: null,
      lastActivityAt: outcome.updatedAt,
      nextCheckAt: null,
      needsOwner: false,
      link: { type: "outcome", id: outcome.id },
      ...(outcomeDigests[outcome.id] ? { digest: outcomeDigests[outcome.id] } : {}),
    });
  }
  return [...base, ...synthesized].sort(compareActivityByRecency);
}

/** Completed bot activity items for the collapsible "Recently completed" section. */
export function completedActivityItems(activity: readonly ActivityItem[] | null | undefined): ActivityItem[] {
  return visibleActivity(activity ?? []).filter(isCompletedActivity).sort(compareActivityByRecency);
}

/**
 * Estimates vertical rows occupied by "In progress" at the baseline 5:5 split
 * (2 cards per row within each group in card mode, or 1 row per item in table mode).
 */
export function estimateInProgressRows(
  items: readonly ActivityItem[],
  cardMaxItems: number,
  extraGroupSizes: readonly number[] = [],
  cardsPerRow = 2,
): number {
  const visible = visibleActivity(items);
  const extraCount = extraGroupSizes.reduce((total, size) => total + size, 0);
  const count = visible.length + extraCount;
  if (count === 0 && extraGroupSizes.length === 0) return 0;
  if (activityPresentation(count, cardMaxItems) === "table") return count;
  const botCounts = new Map<string, number>();
  for (const item of visible) {
    botCounts.set(item.botId, (botCounts.get(item.botId) ?? 0) + 1);
  }
  let rows = 0;
  for (const groupCount of botCounts.values()) {
    rows += Math.ceil(groupCount / cardsPerRow);
  }
  for (const size of extraGroupSizes) {
    rows += size > 0 ? Math.ceil(size / cardsPerRow) : 1;
  }
  return rows;
}
