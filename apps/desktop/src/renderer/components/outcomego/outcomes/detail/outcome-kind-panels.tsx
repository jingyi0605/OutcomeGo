import { useEffect, useState } from "react";
import "../outcome-dashboard-detail.css";
import { ChevronRight, Plus } from "lucide-react";
import type {
  ActOnOutcomeInput,
  OutcomeDetail as OutcomeDetailView,
  OutcomeKind,
  OutcomeSummary,
} from "@outcomego/contracts/outcomes";
import { OUTCOME_TERMINAL_STATUSES } from "@outcomego/contracts/outcomes";
import type { OutcomeClient } from "../planning/outcome-client";
import { outcomeErrorMessage } from "../planning/outcome-client";
import { useI18n } from "../../../../lib/i18n";
import { OutcomeButton } from "../outcome-ui";
import { outcomeStatusLabels } from "../outcome-status-labels";
import type { OutcomeExecutionBot } from "../outcome-execution-card";
import { toLocalInput } from "../timeline/schedule-edit";
import { buildTodoBriefTemplate, buildTodoDelegateTemplate } from "../outcome-relations";
import { formatTodoDateTime, TodoDateTimePicker } from "../todo-datetime-picker";
import { MessageResponse } from "../../../ai-elements/message";

type ConversionTarget = Exclude<OutcomeKind, "tracked">;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type TodoActionRequest = DistributiveOmit<ActOnOutcomeInput, "expectedRevision" | "clientRequestId">;

const EVOLUTION_TARGETS: Record<OutcomeKind, readonly ConversionTarget[]> = {
  note: [],
  todo: ["standard", "scheduled_once", "note"],
  explore_idea: ["standard", "todo", "note"],
  scheduled_once: ["standard", "todo"],
  tracked: ["standard"],
  standard: [],
};

export const KIND_LABELS: Record<OutcomeKind, string> = {
  standard: "Goal",
  tracked: "Bot-registered",
  scheduled_once: "Scheduled",
  todo: "To-do",
  explore_idea: "Idea",
  note: "Note",
};

const localToIso = (value: string): string | null => {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
};

/** Compact interactive header pill linking a child/subtask directly to its parent task or source note. */
export function OutcomeParentPill({
  outcome,
  onSelectOutcome,
}: {
  outcome: Pick<OutcomeDetailView, "parentOutcomeId" | "parentOutcome">;
  onSelectOutcome?: (outcomeId: string) => void;
}) {
  const { t } = useI18n();
  if (!outcome.parentOutcomeId) return null;
  const parentIsNote = !outcome.parentOutcome || outcome.parentOutcome.kind === "note";
  const parentTitle = outcome.parentOutcome?.title ?? null;
  const text = parentTitle
    ? t(parentIsNote ? "Source note: {title}" : "Parent task: {title}", { title: parentTitle })
    : t(parentIsNote ? "View source note" : "View parent task");
  if (!onSelectOutcome) {
    return (
      <span className="outcome-parent-pill" title={parentTitle ?? undefined}>
        <span className="truncate">{text}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      data-dash=""
      className="outcome-parent-pill"
      title={parentTitle ?? undefined}
      onClick={() => onSelectOutcome(outcome.parentOutcomeId!)}
    >
      <span className="truncate">{text}</span>
      <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
    </button>
  );
}

/** Links a split child back to its parent, lists interactive child items/subtasks, and lets owners add subtasks. */
export function OutcomeRelationsPanel({
  outcome,
  onSelectOutcome,
  client,
  busy = false,
  onRefresh,
  hideParent = false,
  addingOpen,
  onAddingOpenChange,
}: {
  outcome: OutcomeDetailView;
  onSelectOutcome?: (outcomeId: string) => void;
  client?: Pick<OutcomeClient, "create" | "act">;
  busy?: boolean;
  onRefresh?: () => Promise<void> | void;
  hideParent?: boolean;
  addingOpen?: boolean;
  onAddingOpenChange?: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const [localAdding, setLocalAdding] = useState(false);
  const adding = addingOpen ?? localAdding;
  const setAdding = (next: boolean) => {
    setLocalAdding(next);
    onAddingOpenChange?.(next);
  };
  const [newTitle, setNewTitle] = useState("");
  const [newDue, setNewDue] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasParent = Boolean(outcome.parentOutcomeId);
  const showParent = hasParent && !hideParent;
  const children = outcome.children ?? [];
  const canAddSubtask = Boolean(
    client && outcome.kind === "todo" && !OUTCOME_TERMINAL_STATUSES.includes(outcome.status)
  );
  if (!showParent && children.length === 0 && !(canAddSubtask && adding)) return null;
  const parentIsNote = !outcome.parentOutcome || outcome.parentOutcome.kind === "note";
  const parentLabel = parentIsNote ? "Created from source note" : "Parent task";
  const parentTitle = outcome.parentOutcome?.title ?? (parentIsNote ? t("View source note") : t("View parent task"));
  const childrenAreSubtasks = outcome.kind === "todo" || children.some((child) => child.kind === "todo");
  const shortDate = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  const heading = !showParent && childrenAreSubtasks
    ? t("Subtasks")
    : !showParent
      ? t("Split items")
      : t("Linked items");

  async function actOnChild(child: OutcomeSummary, action: "complete" | "restore") {
    if (!client) return;
    setSavingId(child.id);
    setError(null);
    try {
      await client.act(child.id, {
        action,
        expectedRevision: child.revision,
        clientRequestId: crypto.randomUUID(),
      });
      await onRefresh?.();
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
    } finally {
      setSavingId(null);
    }
  }

  async function addSubtask(event: React.FormEvent) {
    event.preventDefault();
    if (!client) return;
    const title = newTitle.trim();
    if (!title) return;
    const dueAt = newDue.trim() ? localToIso(newDue) : null;
    if (newDue.trim() && !dueAt) {
      setError(t("Check the dates and try again."));
      return;
    }
    setSavingId("__new__");
    setError(null);
    try {
      await client.create({
        kind: "todo",
        title,
        parentOutcomeId: outcome.id,
        ...(outcome.botId ? { botId: outcome.botId } : {}),
        ...(dueAt ? { dueAt } : {}),
        clientRequestId: crypto.randomUUID(),
      });
      setNewTitle("");
      setNewDue("");
      setAdding(false);
      await onRefresh?.();
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
    } finally {
      setSavingId(null);
    }
  }

  const saving = savingId !== null;

  return (
    <section aria-label={t("Linked items")} className="outcome-card space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-medium">
          {heading}
          {!showParent && children.length > 0 && (
            <span className="text-xs font-normal text-foreground-secondary">{children.length}</span>
          )}
        </h3>
        {canAddSubtask && (
          <OutcomeButton
            type="button"
            variant="ghost"
            disabled={busy || saving}
            onClick={() => {
              setAdding(!adding);
              setError(null);
            }}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            {t("Add subtask")}
          </OutcomeButton>
        )}
      </div>
      {showParent && outcome.parentOutcomeId && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-foreground-secondary">{t(parentLabel)}</span>
          {onSelectOutcome ? (
            <OutcomeButton type="button" variant="ghost" onClick={() => onSelectOutcome(outcome.parentOutcomeId!)}>
              <span className="truncate">{parentTitle}</span>
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-foreground-tertiary" />
            </OutcomeButton>
          ) : (
            <span className="text-xs text-foreground-secondary">{outcome.parentOutcome?.title ?? outcome.parentOutcomeId.slice(0, 8)}</span>
          )}
        </div>
      )}
      {adding && canAddSubtask && (
        <form className="flex flex-wrap items-end gap-2 rounded-md bg-subtle/60 p-2.5" onSubmit={(event) => void addSubtask(event)}>
          <label className="min-w-[180px] flex-1 text-xs">
            {t("Subtask title")}
            <input
              type="text"
              className="outcome-control mt-1 block w-full"
              value={newTitle}
              disabled={busy || saving}
              placeholder={t("Enter subtask title")}
              onChange={(event) => setNewTitle(event.target.value)}
            />
          </label>
          <TodoDateTimePicker
            label={t("Due")}
            value={newDue}
            onChange={setNewDue}
            disabled={busy || saving}
            defaultHour={18}
          />
          <div className="flex gap-1.5">
            <OutcomeButton type="submit" variant="default" disabled={busy || saving || !newTitle.trim()}>
              {t("Add")}
            </OutcomeButton>
            <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={() => setAdding(false)}>
              {t("Cancel")}
            </OutcomeButton>
          </div>
        </form>
      )}
      {children.length > 0 && (
        <div className="space-y-1.5">
          {showParent && (
            <div className="text-xs text-foreground-secondary">
              {childrenAreSubtasks ? t("{count} subtasks", { count: children.length }) : t("Split items")}
            </div>
          )}
          <ul className="space-y-1.5" aria-label={t(childrenAreSubtasks ? "Subtasks" : "Split items")}>
            {children.map((child) => {
              const rowContent = (
                <>
                  <span className="outcome-kind-badge" data-kind={child.kind}>
                    {t(KIND_LABELS[child.kind])}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{child.title}</span>
                  {child.dueAt && (
                    <time
                      className="shrink-0 text-[11px] text-foreground-tertiary"
                      dateTime={child.dueAt}
                      title={formatTodoDateTime(child.dueAt, locale)}
                    >
                      {t("Due")} {formatTodoDateTime(child.dueAt, locale, { dateOnly: true })}
                    </time>
                  )}
                  <span className="outcome-status" data-outcome-status={child.status}>
                    {t(outcomeStatusLabels[child.status])}
                  </span>
                  {onSelectOutcome && (
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-foreground-tertiary" />
                  )}
                </>
              );
              const canComplete = Boolean(client && child.kind === "todo" && (child.status === "open" || child.status === "waiting"));
              const canRestore = Boolean(client && child.kind === "todo" && (child.status === "accepted" || child.status === "cancelled"));
              return (
                <li key={child.id} className="outcome-relation-item">
                  {onSelectOutcome ? (
                    <button
                      type="button"
                      data-dash=""
                      className="outcome-relation-row"
                      onClick={() => onSelectOutcome(child.id)}
                    >
                      {rowContent}
                    </button>
                  ) : (
                    <div className="outcome-relation-row">{rowContent}</div>
                  )}
                  {canComplete && (
                    <OutcomeButton
                      type="button"
                      variant="secondary"
                      disabled={busy || saving}
                      onClick={() => void actOnChild(child, "complete")}
                    >
                      {t("Complete")}
                    </OutcomeButton>
                  )}
                  {canRestore && (
                    <OutcomeButton
                      type="button"
                      variant="ghost"
                      disabled={busy || saving}
                      onClick={() => void actOnChild(child, "restore")}
                    >
                      {t("Restore")}
                    </OutcomeButton>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}

/** Full to-do lifecycle controls directly inside the unified Outcome detail page. */
export function TodoDetailPanel({
  outcome,
  client,
  bots,
  busy,
  onUpdated,
  onAddSubtask,
  onRequestBrief,
  briefBusy = false,
}: {
  outcome: Extract<OutcomeDetailView, { kind: "todo" }>;
  client: OutcomeClient;
  bots: readonly OutcomeExecutionBot[];
  busy: boolean;
  onUpdated: (outcome: OutcomeDetailView) => void;
  onAddSubtask?: () => void;
  onRequestBrief?: (prompt?: string) => Promise<boolean>;
  briefBusy?: boolean;
}) {
  const { t, locale } = useI18n();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [timeOpen, setTimeOpen] = useState(false);
  const [timeTab, setTimeTab] = useState<"snooze" | "due" | "prepare" | "follow_up">("snooze");
  const [snoozeAt, setSnoozeAt] = useState("");
  const [dueInput, setDueInput] = useState(() => toLocalInput(outcome.dueAt));
  const [prepareInput, setPrepareInput] = useState(() => toLocalInput(outcome.prepareAt));
  const [prepareInstructionInput, setPrepareInstructionInput] = useState(() => outcome.prepareInstruction ?? "");
  const [followUpInput, setFollowUpInput] = useState(() => toLocalInput(outcome.followUpAt));
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [botMode, setBotMode] = useState<"brief" | "delegate">(() => (onRequestBrief ? "brief" : "delegate"));
  const [briefPrompt, setBriefPrompt] = useState(() => buildTodoBriefTemplate(outcome, locale));
  const [handoffBotId, setHandoffBotId] = useState(outcome.botId ?? bots[0]?.id ?? "");
  const [handoffInstruction, setHandoffInstruction] = useState(() => buildTodoDelegateTemplate(outcome, locale));

  useEffect(() => {
    setDueInput(toLocalInput(outcome.dueAt));
    setPrepareInput(toLocalInput(outcome.prepareAt));
    setPrepareInstructionInput(outcome.prepareInstruction ?? "");
    setBriefPrompt(buildTodoBriefTemplate(outcome, locale));
    setHandoffInstruction(buildTodoDelegateTemplate(outcome, locale));
    setFollowUpInput(toLocalInput(outcome.followUpAt));
  }, [outcome.id, outcome.revision, outcome.title, outcome.description, outcome.dueAt, outcome.prepareAt, outcome.prepareInstruction, outcome.parentOutcome?.title, outcome.followUpAt, locale]);

  const history = outcome.status === "accepted" || outcome.status === "cancelled";
  const suggested = outcome.status === "suggested";

  async function runAction(request: TodoActionRequest) {
    if (saving || busy) return false;
    setSaving(true);
    setError(null);
    try {
      const next = await client.act(outcome.id, {
        ...request,
        expectedRevision: outcome.revision,
        clientRequestId: crypto.randomUUID(),
      } as ActOnOutcomeInput);
      onUpdated(next);
      return true;
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function snooze() {
    const iso = localToIso(snoozeAt);
    if (!iso || Date.parse(iso) <= Date.now()) {
      setError(t("Choose a future time."));
      return;
    }
    if (await runAction({ action: "snooze", payload: { snoozeUntil: iso } })) {
      setSnoozeAt("");
      setTimeOpen(false);
    }
  }

  async function saveSchedule() {
    if (saving || busy) return;
    const dueAt = dueInput ? localToIso(dueInput) : null;
    const prepareAt = prepareInput ? localToIso(prepareInput) : null;
    const followUpAt = followUpInput ? localToIso(followUpInput) : null;
    if ((dueInput && !dueAt) || (prepareInput && !prepareAt) || (followUpInput && !followUpAt)) {
      setError(t("Check the dates and try again."));
      return;
    }
    if (prepareAt && dueAt && Date.parse(prepareAt) >= Date.parse(dueAt)) {
      setError(t("Preparation time must be before the due date."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await client.update(outcome.id, {
        dueAt,
        prepareAt,
        prepareInstruction: prepareInstructionInput.trim() || null,
        ...(suggested ? {} : { followUpAt }),
        expectedRevision: outcome.revision,
        clientRequestId: crypto.randomUUID(),
      });
      onUpdated(next);
      setTimeOpen(false);
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function requestBrief() {
    if (!onRequestBrief || briefBusy || saving || busy) return;
    setError(null);
    if (await onRequestBrief(briefPrompt)) {
      setHandoffOpen(false);
    }
  }

  async function handoff() {
    if (!handoffBotId || !handoffInstruction.trim()) return;
    if (await runAction({ action: "handoff_to_bot", payload: { botId: handoffBotId, instruction: handoffInstruction.trim() } })) {
      setHandoffOpen(false);
    }
  }

  const canDelegate = bots.length > 0;
  const canBrief = Boolean(onRequestBrief);
  const effectiveBotMode: "brief" | "delegate" =
    botMode === "brief" && canBrief ? "brief" : canDelegate ? "delegate" : "brief";

  const hasDates = Boolean(
    outcome.prepareAt || outcome.dueAt || outcome.scheduledAt || outcome.followUpAt || outcome.snoozeUntil
  );

  return (
    <section aria-label={t("To-do actions")} className="outcome-card space-y-3">
      {outcome.description && <div className="break-words text-sm"><MessageResponse textOnly>{outcome.description}</MessageResponse></div>}
      {hasDates && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-secondary">
          {outcome.prepareAt && <span>{t("Prepare")}: {formatTodoDateTime(outcome.prepareAt, locale)}</span>}
          {outcome.dueAt && <span>{t("Due")}: {formatTodoDateTime(outcome.dueAt, locale)}</span>}
          {outcome.scheduledAt && <span>{t("Scheduled")}: {formatTodoDateTime(outcome.scheduledAt, locale)}</span>}
          {outcome.followUpAt && <span>{t("Follow-up")}: {formatTodoDateTime(outcome.followUpAt, locale)}</span>}
          {outcome.snoozeUntil && <span>{t("Snoozed until")}: {formatTodoDateTime(outcome.snoozeUntil, locale)}</span>}
        </div>
      )}
      {outcome.prepareInstruction && (
        <p className="text-xs text-foreground-secondary">
          {t("Preparation")}: {outcome.prepareInstruction}
        </p>
      )}
      {history ? (
        <div className="flex flex-wrap items-center gap-2">
          <OutcomeButton type="button" variant="secondary" disabled={busy || saving} onClick={() => void runAction({ action: "restore" })}>
            {t("Restore")}
          </OutcomeButton>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {suggested && (
              <OutcomeButton type="button" variant="default" disabled={busy || saving} onClick={() => void runAction({ action: "accept_todo" })}>
                {t("Accept suggestion")}
              </OutcomeButton>
            )}
            {!suggested && (
              <OutcomeButton
                type="button"
                variant="default"
                disabled={busy || saving}
                onClick={() => void runAction({ action: "complete", ...(note.trim() ? { payload: { note: note.trim() } } : {}) })}
              >
                {t("Complete")}
              </OutcomeButton>
            )}
            {!suggested && (
              <OutcomeButton
                type="button"
                variant="secondary"
                disabled={busy || saving}
                onClick={() => {
                  setTimeOpen((v) => !v);
                  setHandoffOpen(false);
                }}
              >
                {t("Snooze & dates")}
              </OutcomeButton>
            )}
            {!suggested && (canDelegate || canBrief) && (
              <OutcomeButton
                type="button"
                variant="secondary"
                disabled={busy || saving}
                onClick={() => {
                  setHandoffOpen((v) => !v);
                  setTimeOpen(false);
                }}
              >
                {t("Hand to the bot")}
              </OutcomeButton>
            )}
            {!suggested && onAddSubtask && (
              <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={onAddSubtask}>
                <Plus aria-hidden="true" className="size-3.5" />
                {t("Add subtask")}
              </OutcomeButton>
            )}
            <OutcomeButton type="button" variant="ghost" className="text-destructive" disabled={busy || saving} onClick={() => void runAction({ action: "dismiss" })}>
              {t("Dismiss")}
            </OutcomeButton>
          </div>
          {!suggested && timeOpen && (
            <div className="space-y-2.5 rounded-md bg-subtle/60 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="outcome-mode-switch" role="tablist" aria-label={t("Snooze & dates")}>
                  {([
                    { key: "snooze", label: "Snooze until", value: snoozeAt },
                    { key: "due", label: "Due date", value: dueInput },
                    { key: "prepare", label: "Preparation time", value: prepareInput },
                    { key: "follow_up", label: "Follow-up time", value: followUpInput },
                  ] as const).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      data-dash=""
                      aria-selected={timeTab === tab.key}
                      onClick={() => setTimeTab(tab.key)}
                    >
                      {t(tab.label)}
                      {tab.value && <span className="outcome-tab-dot" aria-hidden="true" />}
                    </button>
                  ))}
                </div>
                <span className="outcome-dt-preview" data-empty={!(timeTab === "snooze" ? snoozeAt : timeTab === "due" ? dueInput : timeTab === "prepare" ? prepareInput : followUpInput) || undefined}>
                  {(() => {
                    const activeVal = timeTab === "snooze" ? snoozeAt : timeTab === "due" ? dueInput : timeTab === "prepare" ? prepareInput : followUpInput;
                    return activeVal ? formatTodoDateTime(activeVal, locale) : t("Not set");
                  })()}
                </span>
              </div>
              {timeTab === "snooze" ? (
                <>
                  <TodoDateTimePicker
                    label={t("Snooze until")}
                    value={snoozeAt}
                    onChange={setSnoozeAt}
                    disabled={busy || saving}
                    defaultHour={9}
                    clearable={false}
                    hideHeader
                    action={
                      <>
                        <OutcomeButton type="button" variant="default" disabled={busy || saving || !snoozeAt} onClick={() => void snooze()}>
                          {t("Snooze")}
                        </OutcomeButton>
                        <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={() => setTimeOpen(false)}>
                          {t("Cancel")}
                        </OutcomeButton>
                      </>
                    }
                  />
                  <input
                    type="text"
                    aria-label={t("Completion note")}
                    className="outcome-control block w-full"
                    value={note}
                    disabled={busy || saving}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder={t("Completion note (optional)")}
                  />
                </>
              ) : (
                <>
                  <TodoDateTimePicker
                    label={t(timeTab === "due" ? "Due date" : timeTab === "prepare" ? "Preparation time" : "Follow-up time")}
                    value={timeTab === "due" ? dueInput : timeTab === "prepare" ? prepareInput : followUpInput}
                    onChange={timeTab === "due" ? setDueInput : timeTab === "prepare" ? setPrepareInput : setFollowUpInput}
                    disabled={busy || saving}
                    defaultHour={timeTab === "due" ? 18 : 9}
                    hideHeader
                    action={
                      <>
                        <OutcomeButton type="button" variant="default" disabled={busy || saving} onClick={() => void saveSchedule()}>
                          {t("Save")}
                        </OutcomeButton>
                        <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={() => setTimeOpen(false)}>
                          {t("Cancel")}
                        </OutcomeButton>
                      </>
                    }
                  />
                  {timeTab === "prepare" && (
                    <input
                      type="text"
                      aria-label={t("Preparation note (optional)")}
                      className="outcome-control block w-full"
                      value={prepareInstructionInput}
                      disabled={busy || saving}
                      placeholder={t("e.g., Gather client background, project history, and talking points")}
                      onChange={(event) => setPrepareInstructionInput(event.target.value)}
                    />
                  )}
                </>
              )}
            </div>
          )}
          {handoffOpen && (canDelegate || canBrief) && (
            <div className="space-y-2.5 rounded-md bg-subtle/60 p-3">
              {canBrief && canDelegate && (
                <div className="outcome-mode-switch" role="tablist" aria-label={t("Hand to the bot")}>
                  <button
                    type="button"
                    role="tab"
                    data-dash=""
                    aria-selected={effectiveBotMode === "brief"}
                    onClick={() => setBotMode("brief")}
                  >
                    {t("Prepare brief")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-dash=""
                    aria-selected={effectiveBotMode === "delegate"}
                    onClick={() => setBotMode("delegate")}
                  >
                    {t("Delegate execution")}
                  </button>
                </div>
              )}
              {effectiveBotMode === "brief" && canBrief ? (
                <>
                  <p className="text-xs text-foreground-secondary">
                    {t("Read-only research across memory, workspace, and skills. The brief stays inside this to-do and you remain the owner.")}
                  </p>
                  <label className="block text-xs">
                    {t("Preparation focus (optional)")}
                    <textarea
                      className="outcome-control mt-1 block w-full"
                      rows={4}
                      value={briefPrompt}
                      disabled={busy || saving || briefBusy}
                      placeholder={t("e.g., Gather client background, project history, and talking points")}
                      onChange={(event) => setBriefPrompt(event.target.value)}
                    />
                  </label>
                  <div className="flex gap-2">
                    <OutcomeButton
                      type="button"
                      variant="default"
                      disabled={busy || saving || briefBusy}
                      onClick={() => void requestBrief()}
                    >
                      {briefBusy ? t("Generating brief…") : t("Generate preparation brief")}
                    </OutcomeButton>
                    <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={() => setHandoffOpen(false)}>
                      {t("Cancel")}
                    </OutcomeButton>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs text-foreground-secondary">
                    {t("Send this to-do to a bot's direct chat so it can execute and complete the work for you.")}
                  </p>
                  <label className="block text-xs">
                    {t("Execution Bot")}
                    <select
                      className="outcome-control mt-1 block"
                      value={handoffBotId}
                      disabled={busy || saving}
                      onChange={(event) => setHandoffBotId(event.target.value)}
                    >
                      {bots.map((bot) => (
                        <option key={bot.id} value={bot.id}>{bot.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs">
                    {t("Instructions for the bot")}
                    <textarea
                      className="outcome-control mt-1 block w-full"
                      rows={4}
                      value={handoffInstruction}
                      disabled={busy || saving}
                      onChange={(event) => setHandoffInstruction(event.target.value)}
                    />
                  </label>
                  <div className="flex gap-2">
                    <OutcomeButton type="button" variant="default" disabled={busy || saving || !handoffBotId || !handoffInstruction.trim()} onClick={() => void handoff()}>
                      {t("Send to bot")}
                    </OutcomeButton>
                    <OutcomeButton type="button" variant="ghost" disabled={busy || saving} onClick={() => setHandoffOpen(false)}>
                      {t("Cancel")}
                    </OutcomeButton>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}

/** In-place Outcome kind evolution / reclassification preserving ID, history, and thread context. */
export function OutcomeEvolutionPanel({
  outcome,
  client,
  bots,
  busy,
  onConverted,
  collapsible = false,
}: {
  outcome: OutcomeDetailView;
  client: OutcomeClient;
  bots: readonly OutcomeExecutionBot[];
  busy: boolean;
  onConverted: (outcome: OutcomeDetailView) => void;
  collapsible?: boolean;
}) {
  const { t } = useI18n();
  const targets = EVOLUTION_TARGETS[outcome.kind];
  const terminal = OUTCOME_TERMINAL_STATUSES.includes(outcome.status);
  const [targetKind, setTargetKind] = useState<ConversionTarget>(targets[0] ?? "standard");
  const [scheduledAt, setScheduledAt] = useState(() => toLocalInput(outcome.scheduledAt));
  const [selectedBot, setSelectedBot] = useState(outcome.botId ?? bots[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (targets.length > 0 && !targets.includes(targetKind)) {
      setTargetKind(targets[0]!);
    }
  }, [outcome.kind, targets, targetKind]);

  useEffect(() => {
    if (!selectedBot && (outcome.botId || bots[0]?.id)) {
      setSelectedBot(outcome.botId ?? bots[0]?.id ?? "");
    }
  }, [outcome.botId, bots, selectedBot]);

  if (terminal || targets.length === 0) return null;

  const needsBot = targetKind === "standard" || targetKind === "scheduled_once";
  const needsSchedule = targetKind === "scheduled_once";

  async function convert() {
    if (saving || (needsBot && !selectedBot) || (needsSchedule && !scheduledAt)) return;
    setSaving(true);
    setError(null);
    try {
      const input = {
        targetKind,
        expectedRevision: outcome.revision,
        ...(selectedBot ? { botId: selectedBot } : {}),
        ...(needsSchedule && scheduledAt ? { scheduledAt: new Date(scheduledAt).toISOString() } : {}),
        clientRequestId: crypto.randomUUID(),
      };
      onConverted((await client.convert(outcome.id, input)).outcome);
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  const controls = (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          {t("Turn into")}
          <select
            className="outcome-control mt-1 block"
            value={targetKind}
            onChange={(event) => setTargetKind(event.target.value as ConversionTarget)}
            disabled={saving || busy}
          >
            {targets.map((target) => (
              <option key={target} value={target}>
                {t(KIND_LABELS[target])}
              </option>
            ))}
          </select>
        </label>
        {needsBot && (
          <label className="text-xs">
            {t("Execution Bot")}
            <select
              className="outcome-control mt-1 block"
              value={selectedBot}
              onChange={(event) => setSelectedBot(event.target.value)}
              disabled={saving || busy}
            >
              <option value="">{t("Choose a Bot")}</option>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>{bot.name}</option>
              ))}
            </select>
          </label>
        )}
        {needsSchedule && (
          <label className="text-xs">
            {t("Scheduled time")}
            <input
              className="outcome-control mt-1 block"
              type="datetime-local"
              value={scheduledAt}
              onChange={(event) => setScheduledAt(event.target.value)}
              disabled={saving || busy}
            />
          </label>
        )}
        <OutcomeButton
          variant="secondary"
          disabled={saving || busy || (needsBot && !selectedBot) || (needsSchedule && !scheduledAt)}
          onClick={() => void convert()}
        >
          {t("Convert")}
        </OutcomeButton>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </>
  );

  if (collapsible) {
    return (
      <details className="outcome-disclosure" aria-label={t("Evolve Outcome")}>
        <summary>{t("Convert to another type")}</summary>
        <div className="mt-2.5 space-y-2">{controls}</div>
      </details>
    );
  }

  return (
    <section aria-label={t("Evolve Outcome")} className="outcome-card space-y-3">
      <h3 className="font-medium">{t("Evolve Outcome")}</h3>
      {controls}
    </section>
  );
}
