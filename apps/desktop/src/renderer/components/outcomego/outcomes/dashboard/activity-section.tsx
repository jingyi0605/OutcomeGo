import type { ActivityItem } from "@outcomego/contracts/task-overview";
import { Bot, ChevronDown, ChevronRight, ChevronUp, Sparkles, Target, Trash2 } from "lucide-react";
import { Fragment, type ReactNode, type RefObject } from "react";
import { useI18n } from "../../../../lib/i18n";
import {
  activityAge,
  activityCardText,
  activityPresentation,
  groupActivityByBot,
  styleForActivity,
  visibleActivity,
  type ActivityGroup,
} from "./activity-state";

/**
 * Unified "In progress" / bot activity view. Cards while the list is short, one table past the owner's limit;
 * grouped by bot with a count of what is working, waiting and blocked. Bot groups sit side by side and wrap.
 * Cards carry short wording only. Anything a bot wrote is shown as plain text and marked as the bot's: React
 * escapes it, and nothing here parses markup or links.
 */
export interface ActivitySectionProps {
  items: readonly ActivityItem[];
  botName: (botId: string) => string;
  /** The picture shown before a bot's name. Nothing for work that has no bot. */
  botAvatar?: (botId: string) => ReactNode;
  /** The owner's limit for cards; past it the area is a table. */
  cardMaxItems: number;
  showAll: boolean;
  onToggleAll: () => void;
  onOpen: (item: ActivityItem) => void;
  /** Whether an item leads anywhere in this window. One that does not is shown as text only. */
  canOpen: (item: ActivityItem) => boolean;
  /** Optional owner action to stop/remove an item that no longer needs to be kept. */
  onRemove?: (item: ActivityItem) => void;
  /** Whether an item can be manually stopped/removed by the owner. */
  canRemove?: (item: ActivityItem) => boolean;
  /** Item IDs currently being removed. */
  removingIds?: ReadonlySet<string>;
  /** Optional section title key (defaults to "Activity"). */
  title?: string;
  /** Optional subtitle key; pass null to hide. */
  description?: string | null;
  /** Optional empty state message key (defaults to "No bot is working right now."). */
  emptyLabel?: string;
  /** Optional action shown inside the quiet empty row. */
  emptyAction?: ReactNode;
  /** Whether to show the Show all / Recent only toggle (defaults to true). */
  showAllToggle?: boolean;
  /** Whether to show the Next check column/line (defaults to true; disabled for completed history). */
  showNextCheck?: boolean;
  /** Optional secondary heading action (e.g. "View all >"). */
  viewAllAction?: { label: string; onClick: () => void };
  /** When defined, renders an Expand/Collapse toggle in the heading and hides the body while collapsed. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  sectionRef?: RefObject<HTMLElement | null>;
}

function StateBadge({ state }: { state: string }) {
  const { t } = useI18n();
  const style = styleForActivity(state);
  return (
    <span className="outcome-activity-status" data-tone={style.tone} data-animated={style.animated || undefined}>
      <span className="outcome-activity-icon" aria-hidden="true">{style.icon}</span>
      {t(style.label)}
    </span>
  );
}

/** When it last moved, as an age; the exact time is in the hover tip. */
function Age({ at }: { at: string }) {
  const { t, locale } = useI18n();
  return (
    <time className="outcome-activity-time" dateTime={at} title={`${t("Last activity")}: ${new Date(at).toLocaleString()}`}>
      {activityAge(at, Date.now(), locale) ?? t("Just now")}
    </time>
  );
}

/** A date and time short enough for a card. */
function useShortTime() {
  const { locale } = useI18n();
  const format = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (value: string) => format.format(new Date(value));
}

/** An icon in place of a line of text; its words are for the hover tip and assistive technology. */
function Origin({ item }: { item: ActivityItem }) {
  const { t } = useI18n();
  const botWritten = item.type !== "routine" && Boolean(item.doing || item.reason);
  if (!botWritten && !item.digest) return null;
  const label = t(!item.digest ? "Written by the bot" : botWritten ? "Written by the bot, condensed by AI" : "Condensed by AI");
  const Icon = item.digest ? Sparkles : Bot;
  return (
    <span className="outcome-activity-by" title={label}>
      <Icon aria-hidden="true" className="size-3" strokeWidth={1.6} />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Progress and helpers; nothing when the item has neither (and no upcoming time, on a card). */
function Extras({ item, next }: { item: ActivityItem; next?: string | null }) {
  const { t } = useI18n();
  if (!item.progress && !item.workerCount && !next) return null;
  return (
    <span className="outcome-activity-extras">
      {item.progress && (
        <span className="outcome-activity-progress">
          {t("{done} of {total} parts done", { done: item.progress.done, total: item.progress.total })}
          {item.progress.phase ? ` · ${item.progress.phase}` : ""}
        </span>
      )}
      {item.workerCount ? <span className="outcome-activity-workers">{t("{count} helpers working", { count: item.workerCount })}</span> : null}
      {next && <span className="outcome-activity-next">{next}</span>}
    </span>
  );
}

function Summary({ group }: { group: ActivityGroup }) {
  const { t } = useI18n();
  const parts = [
    group.summary.working > 0 && t("{working} working", { working: group.summary.working }),
    group.summary.waiting > 0 && t("{waiting} waiting", { waiting: group.summary.waiting }),
    group.summary.blocked > 0 && t("{blocked} blocked", { blocked: group.summary.blocked }),
  ].filter(Boolean);
  return parts.length ? <span className="outcome-activity-summary">{parts.join(" · ")}</span> : null;
}

export function ActivitySection({
  items,
  botName,
  botAvatar,
  cardMaxItems,
  showAll,
  onToggleAll,
  onOpen,
  canOpen,
  onRemove,
  canRemove,
  removingIds,
  title = "Activity",
  description = "What your bots are doing right now.",
  emptyLabel = "No bot is working right now.",
  emptyAction,
  showAllToggle = true,
  showNextCheck = true,
  viewAllAction,
  collapsed,
  onToggleCollapsed,
  sectionRef,
}: ActivitySectionProps) {
  const { t } = useI18n();
  const shortTime = useShortTime();
  const nextLine = (item: ActivityItem) => {
    if (!item.nextCheckAt) return null;
    const time = shortTime(item.nextCheckAt);
    return item.state === "scheduled" || item.state === "deferred" ? t("Starts {time}", { time }) : `${t("Next check")}: ${time}`;
  };
  const removeButton = (item: ActivityItem, inline?: boolean) => (
    <button
      type="button"
      data-dash=""
      className={inline ? "outcome-activity-remove outcome-activity-remove-inline" : "outcome-activity-remove"}
      data-activity-remove={item.id}
      disabled={Boolean(removingIds?.has(item.id))}
      aria-label={removeTitle(item)}
      title={removeTitle(item)}
      onClick={() => onRemove?.(item)}
    >
      <Trash2 aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
    </button>
  );
  const visible = visibleActivity(items);
  const groups = groupActivityByBot(visible, botName);
  const presentation = activityPresentation(visible.length, cardMaxItems);
  const removable = (item: ActivityItem) => Boolean(onRemove && (canRemove ? canRemove(item) : item.type === "request"));
  const hasRemovable = visible.some(removable);
  const columnCount = 3 + (showNextCheck ? 1 : 0) + (hasRemovable ? 1 : 0);
  const removeTitle = (item: ActivityItem) =>
    t(item.state === "completed" ? "Remove this record" : "Stop and remove this record");
  const collapsible = collapsed !== undefined && onToggleCollapsed !== undefined;
  const isCollapsed = Boolean(collapsed);
  const CollapseChevron = isCollapsed ? ChevronDown : ChevronUp;

  return (
    <section ref={sectionRef} aria-label={t(title)} className="outcome-dash-section outcome-activity">
      <div className="outcome-dash-heading">
        <h2>
          {t(title)}
          {visible.length > 0 && <span>{visible.length}</span>}
        </h2>
        {(showAllToggle || viewAllAction || collapsible) && (
          <div className="outcome-dash-heading-actions">
            {showAllToggle && (
              <button
                type="button"
                data-dash=""
                aria-pressed={showAll}
                title={t(showAll ? "Hide paused and older activity" : "Include paused and older activity")}
                onClick={onToggleAll}
              >
                {t(showAll ? "Recent only" : "Show all")}
              </button>
            )}
            {viewAllAction && (
              <button type="button" data-dash="" onClick={viewAllAction.onClick}>
                {viewAllAction.label}
                <ChevronRight aria-hidden="true" className="size-3" />
              </button>
            )}
            {collapsible && (
              <button type="button" data-dash="" aria-expanded={!isCollapsed} onClick={onToggleCollapsed}>
                {t(isCollapsed ? "Expand" : "Collapse")}
                <CollapseChevron aria-hidden="true" className="size-3" />
              </button>
            )}
          </div>
        )}
      </div>
      {!isCollapsed && description && <p className="outcome-activity-description">{t(description)}</p>}
      {!isCollapsed && groups.length === 0 && (
        <div className="outcome-dash-empty" role="status">
          <Target aria-hidden="true" className="size-4" strokeWidth={1.6} />
          {t(emptyLabel)}
          {emptyAction}
        </div>
      )}

      {!isCollapsed && presentation === "cards" && groups.length > 0 && (
        <div className="outcome-activity-groups">
          {groups.map((group) => (
            <div key={group.botId} className="outcome-activity-group">
              <h3>
                {group.botId && botAvatar?.(group.botId)}
                {group.name}
                <Summary group={group} />
              </h3>
              <ul className="outcome-activity-cards">
                {group.items.map((item) => {
                  const showRemove = removable(item);
                  const text = activityCardText(item);
                  const body = (
                    <>
                      <span className="outcome-activity-head">
                        <StateBadge state={item.state} />
                        <Age at={item.lastActivityAt} />
                        <Origin item={item} />
                      </span>
                      <span className="outcome-activity-title">{text.title}</span>
                      {text.brief && <span className="outcome-activity-brief">{text.brief}</span>}
                      <Extras item={item} next={showNextCheck ? nextLine(item) : null} />
                    </>
                  );
                  return (
                    <li key={item.id} className="outcome-activity-card-item" data-removable={showRemove || undefined}>
                      {canOpen(item) ? (
                        <button type="button" data-dash="" className="outcome-activity-card" title={text.full} onClick={() => onOpen(item)}>
                          {body}
                        </button>
                      ) : (
                        <div className="outcome-activity-card" title={text.full}>{body}</div>
                      )}
                      {showRemove && removeButton(item)}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      {!isCollapsed && presentation === "table" && (
        <table className="outcome-activity-table">
          <thead>
            <tr>
              <th scope="col">{t("Title")}</th>
              <th scope="col">{t("Status")}</th>
              <th scope="col">{t("Last activity")}</th>
              {showNextCheck && <th scope="col">{t("Next check")}</th>}
              {hasRemovable && <th scope="col" aria-label={t("Actions")} />}
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.botId}>
              <tr className="outcome-activity-grouprow">
                <th scope="rowgroup" colSpan={columnCount}>
                  <span className="outcome-activity-bot">
                    {group.botId && botAvatar?.(group.botId)}
                    {group.name}
                    <Summary group={group} />
                  </span>
                </th>
              </tr>
              {group.items.map((item) => {
                const text = activityCardText(item);
                const facts = (
                  <>
                    <span className="outcome-activity-head">
                      <span className="outcome-activity-title">{text.title}</span>
                      <Origin item={item} />
                    </span>
                    {text.brief && <span className="outcome-activity-brief">{text.brief}</span>}
                    <Extras item={item} />
                  </>
                );
                return (
                  <Fragment key={item.id}>
                    <tr>
                      <td title={text.full}>
                        {canOpen(item) ? (
                          <button type="button" data-dash="" className="outcome-activity-link" onClick={() => onOpen(item)}>
                            {facts}
                          </button>
                        ) : (
                          facts
                        )}
                      </td>
                      <td><StateBadge state={item.state} /></td>
                      <td><Age at={item.lastActivityAt} /></td>
                      {showNextCheck && <td>{item.nextCheckAt ? shortTime(item.nextCheckAt) : "—"}</td>}
                      {hasRemovable && (
                        <td className="outcome-activity-table-act">{removable(item) && removeButton(item, true)}</td>
                      )}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          ))}
        </table>
      )}
    </section>
  );
}
