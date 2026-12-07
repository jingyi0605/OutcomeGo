import { useContext, useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import "../outcome-dashboard-detail.css";
import type {
  OutcomeDetail as OutcomeDetailView,
  ContractRevisionView,
} from "@outcomego/contracts/outcomes";
import { OUTCOME_TERMINAL_STATUSES, workThreadIsFinished } from "@outcomego/contracts/outcomes";
import { ContractConfirmation } from "../planning/contract-confirmation";
import type { ScheduleChange } from "../timeline/schedule-edit";
import { GoalDue } from "./goal-due";
import { ScheduledOutcomeDetail } from "./scheduled-outcome-detail";
import { KIND_LABELS, OutcomeEvolutionPanel, OutcomeParentPill, OutcomeRelationsPanel, TodoDetailPanel } from "./outcome-kind-panels";
import { NotePanel } from "./note-panel";
import { OutcomeMaterialsPanel, OutcomeOutputFileActions } from "../library/outcome-materials-panel";
import {
  type OutcomeClient,
  OutcomeRequestIds,
  outcomeErrorMessage,
} from "../planning/outcome-client";
import { Info, MoreHorizontal } from "lucide-react";
import { OutcomeThreadPanel } from "../thread/outcome-thread-panel";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../ui/dropdown-menu";
import { OutcomeSourceInfo } from "../outcome-source-info";
import { OutcomeTimeline } from "../timeline/outcome-timeline";
import { ContractEditor } from "./contract-editor";
import { ReviewPanel } from "./review-panel";
import { RevisionHistory, revisionMaterialLabel } from "./revision-history";
import { RecoveryDiagnostics } from "../inbox/recovery-diagnostics";
import { responseStatus } from "../inbox/decision-state";
import { useI18n } from "../../../../lib/i18n";
import { subscribeOutcomeRefresh } from "../../../../lib/outcome-events";
import { useOutcomeThread } from "../../../../lib/outcome-thread";
import { OutcomeAsset } from "../outcome-asset";
import { MessageFileAttachments } from "../../file-attachment";
import { OutcomeButton, OutcomeRefresh } from "../outcome-ui";
import { UnifiedPlanPanel } from "../planning/unified-plan-panel";
import { outcomeCardStage } from "@outcomego/contracts/outcome-chat-card";
import { outcomeStatusLabels } from "../outcome-status-labels";
import { outcomeNextSteps } from "../outcome-presentation";
import { OutcomeActionItems, OutcomeApprovalScope, OutcomeBriefView } from "../outcome-brief";
import { DecisionCard } from "../inbox/decision-card";
import type { InboxClient } from "../inbox/inbox-api";
import type { OutcomeInboxItemView } from "@outcomego/contracts/outcome-inbox";
import type { OutcomeExecutionBot } from "../outcome-execution-card";
import { WorkThreadNavigation } from "../../../../lib/work-thread-navigation";
import { MessageResponse } from "../../../ai-elements/message";
import { OutcomeAnalysisResult } from "./outcome-analysis-result";

export const evidenceCredibilityLabels = {
  deterministic_check: "Deterministic check",
  human_confirmed: "Human confirmed",
  external_record: "External record",
  agent_report: "Agent report · advisory",
  ai_prereview: "AI prereview · advisory",
} as const;
/** A deadline is worth the top of the page only once it is this close, or already missed. */
const DUE_NOTICE_MS = 24 * 60 * 60 * 1000;
export function OutcomeDetail({
  outcomeId,
  client,
  initialOutcome,
  reviewRevision,
  actionItems = [],
  actionsError = false,
  actionsLoading = false,
  onAction,
  inboxClient,
  bots = [],
  onReplanStarted,
  onActionSubmitted,
  onReady,
  useCache = false,
  inChat = false,
  onOpenDetails,
  onSelectOutcome,
}: {
  bots?: OutcomeExecutionBot[];
  /** Called right after a Modify request is handed to the background, so the host can close its modal. */
  onReplanStarted?: () => void;
  /** Called after an inline choice, approval, or acceptance submission completes. */
  onActionSubmitted?: () => void;
  /** Called once initial goal actions and any inline decision/report have finished loading. */
  onReady?: () => void;
  useCache?: boolean;
  outcomeId: string;
  client: OutcomeClient;
  inboxClient?: InboxClient;
  initialOutcome?: OutcomeDetailView;
  reviewRevision?: number;
  actionItems?: OutcomeInboxItemView[];
  actionsError?: boolean;
  actionsLoading?: boolean;
  onAction?: (item: OutcomeInboxItemView) => void;
  inChat?: boolean;
  onOpenDetails?: () => void;
  onSelectOutcome?: (outcomeId: string) => void;
}) {
  const { t: translateCurrent } = useI18n();
  const sectionId = useId();
  const openWorkThread = useContext(WorkThreadNavigation);
  const [outcome, setOutcome] = useState(initialOutcome ?? null);
  const outcomeRef = useRef<OutcomeDetailView | null>(initialOutcome ?? null);
  useEffect(() => {
    if (!outcomeRef.current && initialOutcome && initialOutcome.id === outcomeId) {
      outcomeRef.current = initialOutcome;
      setOutcome(initialOutcome);
    }
  }, [initialOutcome, outcomeId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [stopping, setStopping] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [sentApprovalTurnIds, setSentApprovalTurnIds] = useState<string[]>([]);
  const [inspectionBusy, setInspectionBusy] = useState<string | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [evolveOpen, setEvolveOpen] = useState(false);
  const { view: threadView, reload: reloadThread } = useOutcomeThread(outcomeId, client);
  const requestIds = useRef(new OutcomeRequestIds());
  const generation = useRef(0);
  const readyDecisionsRef = useRef<Set<string>>(new Set());
  const reviewReadyRef = useRef(false);
  const readyNotifiedRef = useRef(false);
  useEffect(() => {
    readyDecisionsRef.current.clear();
    reviewReadyRef.current = false;
    readyNotifiedRef.current = false;
  }, [outcomeId]);
  const decisionIdsKey = inboxClient
    ? actionItems
        .filter((item) => item.requiresAction && item.outcomeId === outcomeId && item.decisionId)
        .map((item) => item.decisionId!)
        .join(",")
    : "";
  const [reviewView, setReviewView] = useState<ContractRevisionView | null>(null);
  const [reviewError, setReviewError] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewReload, setReviewReload] = useState(0);
  // A visited entry stays mounted when closed, preserving unsaved form state.
  const [sections, setSections] = useState<Map<string, boolean>>(() => new Map());
  useEffect(() => {
    // New revisions cannot inherit comments or generated choices from the previous plan.
    setSections(new Map());
    setComment("");
    setSentApprovalTurnIds([]);
  }, [outcomeId, outcome?.currentRevisionView?.id]);
  const disclosure = (name: string) => ({
    open: sections.get(name) === true,
    onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => {
      const open = event.currentTarget.open;
      setSections((previous) => {
        if (previous.get(name) === open || (!open && !previous.has(name))) return previous;
        return new Map(previous).set(name, open);
      });
    },
  });
  function reveal(name: string) {
    setSections((previous) => {
      const next = new Map(previous).set(name, true);
      if (name === "review") next.set("goal-details", false);
      else next.set("records", true);
      return next;
    });
    window.requestAnimationFrame?.(() =>
      document.getElementById(name === "review" ? `${sectionId}-review` : `outcome-${name}`)?.scrollIntoView?.({ block: "nearest" })
    );
  }
  const historicalReview =
    reviewRevision !== undefined && outcome?.currentRevision !== reviewRevision;
  const currentReviewRevision = outcome?.currentRevisionView;
  const currentSelectedReview = historicalReview
    ? reviewView?.revision === reviewRevision
      ? reviewView
      : null
    : currentReviewRevision;
  const canRenderCurrentReview = Boolean(
    outcome &&
      currentSelectedReview &&
      (historicalReview ||
        (currentSelectedReview.status === "approved" && outcome.workItems.length > 0))
  );
  const currentReviewOpen = Boolean(
    outcome &&
      (sections.get("review") ??
        (reviewRevision !== undefined ||
          (outcome.status === "review_pending" && canRenderCurrentReview)))
  );
  const currentPrereview =
    outcome && currentSelectedReview && outcome.prereview?.revision === currentSelectedReview.revision
      ? outcome.prereview
      : undefined;
  const currentReviewStatus =
    outcome && currentSelectedReview?.revision === outcome.currentRevision
      ? outcome.prereviewStatus
      : undefined;
  const needsReviewReportReady = Boolean(
    outcome &&
      currentReviewOpen &&
      canRenderCurrentReview &&
      currentSelectedReview &&
      client.resultSummary &&
      !currentPrereview &&
      currentReviewStatus !== "pending"
  );
  useEffect(() => {
    if (!onReady || readyNotifiedRef.current || !outcome || actionsLoading) return;
    if (needsReviewReportReady && !reviewReadyRef.current) return;
    const ids = decisionIdsKey ? decisionIdsKey.split(",") : [];
    if (ids.every((id) => readyDecisionsRef.current.has(id))) {
      readyNotifiedRef.current = true;
      onReady();
    }
  }, [onReady, outcome, actionsLoading, decisionIdsKey, needsReviewReportReady]);
  useEffect(() => {
    if (!historicalReview || reviewRevision === undefined) return;
    let active = true;
    setReviewView(null);
    setReviewLoading(true);
    setReviewError(false);
    if (!client.getRevision) {
      setReviewLoading(false);
      setReviewError(true);
      return;
    }
    void client
      .getRevision(outcomeId, reviewRevision)
      .then(
        (value) => {
          if (active) {
            if (value.revision === reviewRevision) setReviewView(value);
            else setReviewError(true);
          }
        },
        () => {
          if (active) setReviewError(true);
        }
      )
      .finally(() => {
        if (active) setReviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, outcomeId, reviewRevision, historicalReview, refreshVersion, reviewReload]);
  useEffect(() => {
    const request = ++generation.current;
    void client.get(outcomeId).then(
      (result) => {
        if (generation.current === request) {
          const previous = outcomeRef.current;
          outcomeRef.current = result;
          setOutcome(result);
          if (
            previous &&
            (previous.currentRevision !== result.currentRevision ||
              previous.status !== result.status)
          ) {
            setRefreshVersion((v) => v + 1);
          }
        }
      },
      (e) => {
        if (generation.current === request) setError(outcomeErrorMessage(e));
      }
    );
    return () => {
      generation.current++;
    };
  }, [outcomeId, client]);
  useEffect(() => {
    return subscribeOutcomeRefresh(outcomeId, () => {
      const request = ++generation.current;
      void client.get(outcomeId).then(
        (result) => {
          if (generation.current === request) {
            const previous = outcomeRef.current;
            outcomeRef.current = result;
            setOutcome(result);
            if (
              previous &&
              (previous.currentRevision !== result.currentRevision ||
                previous.status !== result.status)
            ) {
              setRefreshVersion((v) => v + 1);
            }
          }
        },
        () => {
          /* Keep current view until manual refresh or next event succeeds. */
        }
      );
    });
  }, [outcomeId, client]);
  // Approval starts execution on the server. A goal approved before that rule (or whose start failed) is
  // started once when opened; the request is idempotent, so a repeat cannot create a second run.
  const autoStarted = useRef<string | null>(null);
  useEffect(() => {
    const approved = outcome?.currentRevisionView;
    if (!outcome || !approved || historicalReview || busy) return;
    const waiting =
      outcome.status === "approved" &&
      approved.status === "approved" &&
      !outcome.workItems.some((item) => item.contractRevision === approved.revision);
    const key = `${outcomeId}:${approved.revision}`;
    if (!waiting || autoStarted.current === key) return;
    autoStarted.current = key;
    const input = { expectedRevision: approved.revision };
    void mutate("start", input, (clientRequestId) =>
      client.start(outcomeId, { ...input, clientRequestId })
    );
  }, [outcome, busy, outcomeId, client, historicalReview]);
  async function mutate(
    action: string,
    input: unknown,
    operation: (key: string) => Promise<OutcomeDetailView>
  ) {
    if (busy) return;
    generation.current++;
    setBusy(true);
    setError(null);
    try {
      const result = await operation(requestIds.current.for(`${action}:${outcomeId}`, input));
      outcomeRef.current = result;
      setOutcome(result);
      setRefreshVersion((v) => v + 1);
      requestIds.current.complete(`${action}:${outcomeId}`);
      if (["approve", "acceptance", "review", "rework", "adopt-prereview", "cancel"].includes(action)) {
        onActionSubmitted?.();
      }
    } catch (e) {
      setError(outcomeErrorMessage(e));
      if (responseStatus(e) === 409) {
        try {
          setOutcome(await client.get(outcomeId));
          setRefreshVersion((value) => value + 1);
        } catch {
          /* Retain the conflict until an authenticated refresh succeeds. */
        }
      }
    } finally {
      setBusy(false);
    }
  }
  // The owner's date changes (specs/004.10). Unlike `mutate`, a refusal is handed back to the form that asked, so the
  // reason shows next to what was typed; the page keeps working and a conflict refreshes the goal.
  async function changeDates(
    action: string,
    input: unknown,
    operation: (key: string) => Promise<OutcomeDetailView>
  ): Promise<void> {
    generation.current++;
    const key = `${action}:${outcomeId}`;
    try {
      const result = await operation(requestIds.current.for(key, input));
      outcomeRef.current = result;
      setOutcome(result);
      requestIds.current.complete(key);
    } catch (e) {
      if (responseStatus(e) === 409) {
        try {
          setOutcome(await client.get(outcomeId));
        } catch {
          /* The refusal is still shown; the next event or refresh brings the goal up to date. */
        }
      }
      throw e;
    }
  }
  // The owner's words go to the goal's thread as written. The bot decides what to do with them (change the
  // plan, cancel, ask back), so the host modal can close at once; its answer is in the goal's thread.
  async function requestChanges(text: string) {
    const send = client.sendThreadMessage;
    if (!send || busy || !outcome) return;
    setBusy(true);
    setError(null);
    try {
      await send.call(client, outcomeId, {
        text,
        clientRequestId: requestIds.current.for(`message:${outcomeId}`, { text }),
      });
      requestIds.current.complete(`message:${outcomeId}`);
      setComment("");
      reloadThread();
      setRefreshVersion((v) => v + 1);
      onReplanStarted?.();
      onActionSubmitted?.();
    } catch (e) {
      setError(outcomeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function sendApprovalMessage(text: string): Promise<boolean> {
    const send = client.sendThreadMessage;
    if (!send || busy || !outcome) return false;
    setBusy(true);
    setError(null);
    try {
      const turn = await send.call(client, outcomeId, {
        text,
        clientRequestId: requestIds.current.for(`acceptance-message:${outcomeId}`, { text }),
      });
      requestIds.current.complete(`acceptance-message:${outcomeId}`);
      if (turn?.id) setSentApprovalTurnIds((prev) => (prev.includes(turn.id) ? prev : [...prev, turn.id]));
      reloadThread();
      onActionSubmitted?.();
      return true;
    } catch (e) {
      setError(outcomeErrorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (!outcome)
    return (
      <section>
        {error ? <p role="alert">{error}</p> : <p role="status">Loading Outcome…</p>}
        <button onClick={() => void mutate("refresh", {}, () => client.get(outcomeId))}>
          Retry
        </button>
      </section>
    );
  if (outcome.kind === "note")
    return (
      <NotePanel
        key={outcome.id}
        outcome={outcome}
        client={client}
        bots={bots}
        onSaved={(next) => {
          generation.current++;
          outcomeRef.current = next;
          setOutcome(next);
        }}
      />
    );
  // A one-time scheduled goal has no contract or review: it has a time, run advice and a result.
  if (outcome.kind === "scheduled_once")
    return (
      <ScheduledOutcomeDetail
        key={outcome.id}
        outcome={outcome}
        client={client}
        bots={bots}
        thread={{ view: threadView, reload: reloadThread }}
        onSelectOutcome={onSelectOutcome}
        onChange={(next) => {
          generation.current++;
          outcomeRef.current = next;
          setOutcome(next);
        }}
      />
    );
  const revision = outcome.currentRevisionView;
  const selectedReview = historicalReview
    ? reviewView?.revision === reviewRevision
      ? reviewView
      : null
    : revision;
  const terminal = ["accepted", "cancelled"].includes(outcome.status);
  const stage = outcomeCardStage(outcome.status);
  const canStart =
    outcome.status === "approved" &&
    revision?.status === "approved" &&
    !terminal &&
    !outcome.workItems.some((i) => i.contractRevision === revision.revision);
  const currentWorkItems = outcome.workItems.filter(
    (item) => item.contractRevision === outcome.currentRevision
  );
  const activeProgress =
    currentWorkItems.find((item) => item.status === "running" && item.progress)?.progress ??
    [...currentWorkItems].reverse().find((item) => item.progress)?.progress ??
    null;
  const prereviewPending = !historicalReview && outcome.status === "review_pending" && outcome.prereviewStatus === "pending";
  const canRenderReview = Boolean(
    selectedReview &&
      !prereviewPending &&
      (historicalReview || (selectedReview.status === "approved" && outcome.workItems.length > 0))
  );
  const reviewOpen = !prereviewPending && (sections.get("review") ??
    (reviewRevision !== undefined || (outcome.status === "review_pending" && canRenderReview)));
  const goalDetailsOpen = !reviewOpen || sections.get("goal-details") === true;
  // Acceptance shows the results and the owner's decision; controls that belong to earlier stages stay away.
  const accepting = reviewOpen || outcome.status === "review_pending";
  const dueTime = outcome.dueAt ? Date.parse(outcome.dueAt) : Number.NaN;
  // A to-do is organised around its date and shows it itself. Other goals only mention a close or missed one.
  const dueNotice = outcome.kind !== "todo" && !terminal && dueTime - Date.now() <= DUE_NOTICE_MS;
  const receiptReview = outcome.workItems.some(
    (item) =>
      item.executorType === "human" &&
      item.contractRevision === selectedReview?.revision &&
      ["submitted", "review_pending"].includes(item.status)
  );
  const plannerTurns = threadView?.turns ?? [];
  // Progress analysis runs on the planner's thread too, but it does not hold up the owner's own actions.
  const inspectionTurns = plannerTurns.filter((turn) => turn.planMode === "advice" && turn.purpose === "plan");
  const plannerWaiting = plannerTurns.some(
    (turn) => !inspectionTurns.includes(turn) && (turn.status === "queued" || turn.status === "running")
  );
  const latestFinishedWorkUpdatedAt = currentWorkItems
    .filter((item) => item.status === "completed" || item.status === "accepted")
    .map((item) => Date.parse(item.updatedAt))
    .filter((ts) => Number.isFinite(ts))
    .reduce((max, ts) => Math.max(max, ts), 0);
  const latestReviewPlannerTurn =
    [...plannerTurns]
      .reverse()
      .find(
        (turn) =>
          turn.purpose === "owner_message" &&
          (turn.status === "queued" ||
            turn.status === "running" ||
            sentApprovalTurnIds.includes(turn.id) ||
            (latestFinishedWorkUpdatedAt > 0 && Date.parse(turn.createdAt) >= latestFinishedWorkUpdatedAt))
      ) ?? null;
  function decideAcceptance(decision: "approve" | "reject", reason = "") {
    const decide = client.decideAcceptance;
    if (!selectedReview || !decide) return;
    const expectedRevision = selectedReview.revision;
    const input = decision === "approve"
      ? { decision, expectedRevision }
      : { decision, expectedRevision, reason };
    if (decision === "approve") {
      setSections((previous) => new Map(previous).set("review", true));
    }
    void mutate("acceptance", input, (clientRequestId) =>
      decide(outcomeId, { ...input, clientRequestId })
    );
  }
  const requestInspection = async (workItemId?: string) => {
    if (inspectionBusy) return;
    const key = `inspection:${outcomeId}:${workItemId ?? "goal"}`;
    const input = { mode: "advice" as const, ...(workItemId && { workItemId }) };
    const clientRequestId = requestIds.current.for(key, input);
    setInspectionBusy(key);
    setError(null);
    try {
      await client.plan?.(outcomeId, { ...input, clientRequestId });
      requestIds.current.complete(key);
      reloadThread();
    } catch (inspectionError) {
      setError(outcomeErrorMessage(inspectionError));
    } finally {
      setInspectionBusy(null);
    }
  };
  const inspectionPending = (workItemId?: string) => inspectionTurns.some((turn) =>
    (turn.workItemId ?? undefined) === workItemId && (turn.status === "queued" || turn.status === "running"));
  const canInspect = !terminal && !historicalReview && revision?.status === "approved";
  const adviceTurns = plannerTurns.filter((turn) => turn.planMode === "advice" && turn.purpose === "plan");
  const planPending = adviceTurns.some((turn) => turn.status === "queued" || turn.status === "running");
  const requestUnifiedPlan = async (prompt?: string): Promise<boolean> => {
    if (!client.plan || planBusy || terminal || historicalReview) return false;
    setPlanBusy(true);
    setError(null);
    const trimmed = prompt?.trim();
    const input = {
      mode: "advice" as const,
      expectedRevision: outcome.revision,
      ...(trimmed ? { prompt: trimmed } : {}),
    };
    const key = `plan:${outcomeId}`;
    try {
      await client.plan(outcomeId, { ...input, clientRequestId: requestIds.current.for(key, input) });
      requestIds.current.complete(key);
      reloadThread();
      return true;
    } catch (cause) {
      setError(outcomeErrorMessage(cause));
      return false;
    } finally {
      setPlanBusy(false);
    }
  };
  const isContractGoal =
    outcome.kind === "standard" ||
    Boolean(outcome.currentRevisionView) ||
    outcome.workItems.length > 0 ||
    outcome.outputs.length > 0 ||
    outcome.evidence.length > 0;
  const hasAdvice = adviceTurns.length > 0 || Boolean(outcome.latestAdvice);
  const showUnifiedPlan = !inChat && !accepting && (isContractGoal || outcome.kind === "explore_idea" || hasAdvice || planPending || planBusy);
  const latestAdviceTurnId = [...adviceTurns].reverse().find((turn) => Boolean(turn.result))?.id ?? null;
  // Avoid duplicating Outcome-level advice turns already rendered by UnifiedPlanPanel.
  const visibleInspectionTurns = inChat
    ? inspectionTurns.slice(-1)
    : showUnifiedPlan
      ? [...inspectionTurns]
          .filter((turn) =>
            outcome.kind === "todo"
              ? Boolean(turn.workItemId)
              : Boolean(turn.workItemId) || turn.id !== latestAdviceTurnId
          )
          .reverse()
      : [...inspectionTurns].reverse();
  const hasOwnerConversation = plannerTurns.some((turn) => turn.purpose === "owner_message");
  const showPlannerThread = !historicalReview && !inChat && (isContractGoal || outcome.kind === "explore_idea" || hasOwnerConversation);
  const canEvolveTodo = !inChat && outcome.kind === "todo" && !terminal;
  const goalDue = typeof client.setDue === "function" ? (
    <GoalDue
      title={outcome.title}
      dueAt={outcome.dueAt}
      editable={!terminal}
      onSave={(change) =>
        changeDates("due", change, (clientRequestId) =>
          client.setDue!(outcomeId, { dueAt: change.dueAt ?? null, clientRequestId })
        )
      }
    />
  ) : null;
  return (
    <article aria-label="Outcome details" aria-busy={busy} className={inChat ? "outcome-detail space-y-2.5" : "outcome-detail space-y-4"}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={inChat ? "sr-only" : "text-[15px] font-medium tracking-[-0.015em]"}>{outcome.title}</h2>
          <div className={inChat ? "outcome-detail-meta" : "outcome-detail-meta mt-2"}>
            <span className="outcome-status" data-outcome-status={outcome.status}>
              {translateCurrent(
                prereviewPending ? "Preliminary review in progress" : outcomeStatusLabels[outcome.status]
              )}
            </span>
            {!inChat && outcome.kind !== "standard" && (
              <span className="outcome-kind-badge" data-kind={outcome.kind}>
                {translateCurrent(KIND_LABELS[outcome.kind])}
              </span>
            )}
            {!inChat && outcome.kind === "todo" && outcome.urgency !== "normal" && (
              <span className="outcome-todo-pill" data-urgency={outcome.urgency}>
                {translateCurrent(outcome.urgency === "high" ? "High urgency" : "Low urgency")}
              </span>
            )}
            {!inChat && <OutcomeParentPill outcome={outcome} onSelectOutcome={onSelectOutcome} />}
            {!inChat && outcome.tags.map((tag) => (
              <span key={tag} className="outcome-todo-tag">#{tag}</span>
            ))}
          </div>
          {outcome.kind === "tracked" ? (
            <div className="mt-1.5 text-[12px] opacity-70" data-outcome-tracked={outcome.autoClosedAt ? "closed" : "open"}>
              {translateCurrent(
                outcome.autoClosedAt ? "Closed automatically by its Bot" : "Tracked by its Bot"
              )}
              {outcome.closeSummary && <> · <MessageResponse textOnly>{outcome.closeSummary}</MessageResponse></>}
            </div>
          ) : null}
          {!inChat && dueNotice && (
            <p className="mt-2 text-[12px] text-foreground-secondary" data-goal-due-notice>
              {translateCurrent(dueTime < Date.now() ? "Overdue" : "Due")}: {new Date(dueTime).toLocaleString()}
            </p>
          )}
          {prereviewPending && (
            <p role="status" className="mt-2 text-[12px] text-foreground-secondary">
              {translateCurrent("The reviewer is checking the latest results. Acceptance will open after the preliminary review finishes.")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <OutcomeRefresh
            busy={busy}
            onRefresh={() => void mutate("refresh", {}, () => client.get(outcomeId))}
          />
          {canInspect && !accepting && outcome.inspectionEnabled === true && typeof client.plan === "function" && (
            <OutcomeButton
              variant="secondary"
              disabled={inspectionBusy !== null || inspectionPending()}
              onClick={() => void requestInspection()}
            >
              {inspectionPending() ? translateCurrent("Analyzing…") : translateCurrent("Analyze now")}
            </OutcomeButton>
          )}
          {isContractGoal && (
            <OutcomeButton
              variant="ghost"
              iconOnly
              aria-label={translateCurrent(onOpenDetails ? "View goal details" : "More details")}
              aria-expanded={onOpenDetails ? undefined : sections.get("records") === true}
              aria-haspopup={onOpenDetails ? "dialog" : undefined}
              title={translateCurrent(onOpenDetails ? "View goal details" : "More details")}
              onClick={() => {
                if (onOpenDetails) {
                  onOpenDetails();
                  return;
                }
                setSections((previous) =>
                  new Map(previous).set("goal-details", true).set("records", previous.get("records") !== true)
                );
              }}
            >
              <Info size={16} aria-hidden="true" />
            </OutcomeButton>
          )}
          {((isContractGoal && outcome.status !== "accepted" && typeof client.cancel === "function") || canEvolveTodo) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="outcome-control" aria-label={translateCurrent("Goal actions")}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canEvolveTodo && (
                  <DropdownMenuItem disabled={busy} onSelect={() => setEvolveOpen((value) => !value)}>
                    {translateCurrent("Change type")}
                  </DropdownMenuItem>
                )}
                {isContractGoal && outcome.status !== "accepted" && typeof client.cancel === "function" && (
                  <DropdownMenuItem disabled={busy} className="text-destructive" onSelect={() => setStopping(true)}>
                    {translateCurrent(outcome.status === "cancelled" ? "Retry stopping goal" : "End goal")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>
      {stopping && (
        <section className="space-y-2 border-b border-border pb-3" aria-label={translateCurrent("End goal")}>
          <p>{translateCurrent("Stop this goal and its active tasks? Saved results will be kept.")}</p>
          <div className="flex gap-2">
            <OutcomeButton variant="secondary" disabled={busy} onClick={() => setStopping(false)}>{translateCurrent("Cancel")}</OutcomeButton>
            <OutcomeButton disabled={busy} onClick={() => void mutate("cancel", {}, async (clientRequestId) => {
              const result = await client.cancel(outcomeId, { clientRequestId });
              setStopping(false);
              return result;
            })}>{translateCurrent("End goal")}</OutcomeButton>
          </div>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {outcome.kind === "todo" && (
        <TodoDetailPanel
          outcome={outcome}
          client={client}
          bots={bots}
          busy={busy}
          onUpdated={(next) => {
            outcomeRef.current = next;
            setOutcome(next);
          }}
          onAddSubtask={
            !inChat && !terminal && (outcome.children?.length ?? 0) === 0 && !addingSubtask
              ? () => setAddingSubtask(true)
              : undefined
          }
          onRequestBrief={
            !inChat && !terminal && !historicalReview && Boolean(client.plan)
              ? requestUnifiedPlan
              : undefined
          }
          briefBusy={planBusy || planPending}
        />
      )}
      {!isContractGoal && outcome.kind !== "todo" && outcome.description && (
        <section className="outcome-card">
          <div className="break-words text-sm"><MessageResponse textOnly>{outcome.description}</MessageResponse></div>
        </section>
      )}
      {!inChat && (
        <OutcomeRelationsPanel
          outcome={outcome}
          onSelectOutcome={onSelectOutcome}
          client={client}
          busy={busy}
          hideParent
          addingOpen={addingSubtask}
          onAddingOpenChange={setAddingSubtask}
          onRefresh={async () => {
            const latest = await client.get(outcomeId);
            outcomeRef.current = latest;
            setOutcome(latest);
          }}
        />
      )}
      {!inChat && <OutcomeMaterialsPanel outcome={outcome} onSelectOutcome={onSelectOutcome} />}
      {outcome.attachments.length > 0 && (
        <MessageFileAttachments attachments={outcome.attachments} />
      )}
      {/* Planning belongs to earlier stages; only show on todos/goals when advice exists, or on ideas. */}
      {showUnifiedPlan && (
        <UnifiedPlanPanel
          turns={adviceTurns}
          advice={outcome.latestAdvice}
          pending={planPending}
          busy={planBusy}
          canPlan={Boolean(client.plan) && !terminal && !historicalReview}
          todo={outcome.kind === "todo"}
          onPlan={() => void requestUnifiedPlan()}
        />
      )}
      {(reviewOpen || sections.has("review")) && (historicalReview || canRenderReview) && (
        <section
          data-outcome-section="review"
          id={`${sectionId}-review`}
          hidden={!reviewOpen}
          aria-label={translateCurrent("Acceptance review")}
          className="space-y-4"
        >
          {historicalReview && (
            <section
              aria-label={translateCurrent("Receipt Contract revision")}
              className="space-y-2 outcome-card"
            >
              <p>
                {translateCurrent(
                  "Receipt review uses Contract revision {revision}. The current Contract stays at revision {current}.",
                  { revision: reviewRevision, current: outcome.currentRevision }
                )}
              </p>
              {reviewLoading && (
                <p role="status">{translateCurrent("Loading the receipt's original Contract…")}</p>
              )}
              {reviewError && (
                <p role="alert">
                  {translateCurrent(
                    "Could not load the receipt's Contract. Review is disabled until its actual criteria are available."
                  )}
                </p>
              )}
              <button
                className="outcome-control"
                disabled={reviewLoading}
                onClick={() => setReviewReload((value) => value + 1)}
              >
                {translateCurrent("Reload receipt Contract")}
              </button>
            </section>
          )}
          {canRenderReview && selectedReview && (
            <ReviewPanel
              key={`${selectedReview.id}:${refreshVersion}`}
              outcome={outcome}
              reviewRevisionView={selectedReview}
              receiptReview={receiptReview}
              loadResultSummary={client.resultSummary}
              useCache={useCache}
              onReady={() => {
                reviewReadyRef.current = true;
                if (!onReady || readyNotifiedRef.current || !outcome || actionsLoading) return;
                const ids = decisionIdsKey ? decisionIdsKey.split(",") : [];
                if (ids.every((id) => readyDecisionsRef.current.has(id))) {
                  readyNotifiedRef.current = true;
                  onReady();
                }
              }}
              busy={busy || reviewLoading}
              onClose={() => setSections((previous) => new Map(previous).set("review", false))}
              onApprove={client.decideAcceptance ? () => decideAcceptance("approve") : undefined}
              onSendApprovalText={client.sendThreadMessage ? (text) => sendApprovalMessage(text) : undefined}
              onReject={!client.sendThreadMessage && client.decideAcceptance ? (reason) => decideAcceptance("reject", reason) : undefined}
              plannerWaiting={plannerWaiting}
              latestPlannerTurn={latestReviewPlannerTurn}
              onAdoptPrereview={
                client.adoptPrereview
                  ? (turnId) => {
                      const input = { expectedRevision: selectedReview.revision, turnId };
                      void mutate("adopt-prereview", input, (clientRequestId) =>
                        client.adoptPrereview!(outcomeId, { ...input, clientRequestId })
                      );
                    }
                  : undefined
              }
              onSubmit={(input) =>
                void mutate("review", input, (clientRequestId) =>
                  client.review(outcomeId, { ...input, clientRequestId })
                )
              }
              onRework={(criterionIds, comment) => {
                const input = {
                  criterionIds,
                  comment,
                  expectedRevision: selectedReview.revision,
                };
                void mutate("rework", input, (clientRequestId) =>
                  client.rework(outcomeId, { ...input, clientRequestId })
                );
              }}
            />
          )}
        </section>
      )}
      {reviewOpen && !inChat && (
        <OutcomeButton
          variant="secondary"
          aria-expanded={goalDetailsOpen}
          aria-controls={`${sectionId}-goal-details`}
          onClick={() =>
            setSections((previous) => new Map(previous).set("goal-details", !goalDetailsOpen))
          }
        >
          {translateCurrent("Goal details")}
        </OutcomeButton>
      )}
      {isContractGoal && (
      <div data-outcome-section="goal-details" id={`${sectionId}-goal-details`} hidden={!goalDetailsOpen} className="space-y-5">
        <OutcomeBriefView outcome={outcome} client={client} hideFacts={inChat}>
          {(brief) => {
            const decisionItems = inboxClient
              ? actionItems.filter(
                  (item) => item.requiresAction && item.outcomeId === outcomeId && item.decisionId
                )
              : [];
            const visibleActionItems = actionItems.filter((item) => {
              if (item.outcomeId !== outcomeId || (inboxClient && item.decisionId)) return false;
              if (inChat && (item.category === "acceptance_pending" || decisionItems.length > 0)) {
                return false;
              }
              return true;
            });
            return (
              <section className="outcome-now" aria-label={translateCurrent("What needs you now")}>
                {!inChat && (
                  <p className="outcome-now-eyebrow" data-tone="action">{translateCurrent("What needs you now")}</p>
                )}
                {onAction && visibleActionItems.length > 0 && (
                  <OutcomeActionItems
                    items={visibleActionItems}
                    onSelect={(item) =>
                      item.category === "acceptance_pending" &&
                      selectedReview?.revision === item.contractRevision
                        ? reveal("review")
                        : onAction(item)
                    }
                  />
                )}
                {decisionItems.map((item) => (
                  <div className="outcome-now-item" key={item.decisionId}>
                    <DecisionCard
                      decisionId={item.decisionId!}
                      client={inboxClient!}
                      outcomes={client}
                      useCache={useCache}
                      inline
                      onOutcome={() => reveal("records")}
                      onReady={() => {
                        readyDecisionsRef.current.add(item.decisionId!);
                        if (!onReady || readyNotifiedRef.current || !outcome || actionsLoading) return;
                        const ids = decisionIdsKey ? decisionIdsKey.split(",") : [];
                        if (ids.every((id) => readyDecisionsRef.current.has(id))) {
                          readyNotifiedRef.current = true;
                          onReady();
                        }
                      }}
                      onResolved={() => {
                        void mutate("refresh", {}, () => client.get(outcomeId));
                        onActionSubmitted?.();
                      }}
                    />
                  </div>
                ))}
              {revision?.status === "pending_approval" && !historicalReview && (
                <div className="outcome-now-item">
                  <h3>{translateCurrent("Approve this plan?")}</h3>
                  <OutcomeApprovalScope intent={brief?.intent} revision={revision} />
                  <ContractConfirmation
                    key={revision.id}
                    revision={revision}
                    busy={busy}
                    waiting={outcome.status === "planning"}
                    comment={comment}
                    onComment={setComment}
                    onRequestChanges={(text) => void requestChanges(text)}
                    onApprove={() => {
                      const confirmationText = [
                        translateCurrent("I approve the saved goals, acceptance criteria and scope."),
                        comment.trim(),
                      ]
                        .filter(Boolean)
                        .join("\n\n");
                      const input = { expectedRevision: revision.revision, confirmationText };
                      void mutate("approve", input, (clientRequestId) =>
                        client.approve(outcomeId, revision.revision, { ...input, clientRequestId })
                      );
                    }}
                  />
                </div>
              )}
              {(historicalReview ||
                (outcome.status === "review_pending" &&
                  !prereviewPending &&
                  !actionItems.some(
                    (item) =>
                      item.requiresAction &&
                      item.category === "acceptance_pending" &&
                      item.contractRevision === selectedReview?.revision
                  ))) && (
                <div className="outcome-now-line">
                  <div>
                    <h3>{translateCurrent("Do these results meet your requirements?")}</h3>
                  </div>
                  <OutcomeButton variant="default" onClick={() => reveal("review")}>
                    {translateCurrent("Review results")}
                  </OutcomeButton>
                </div>
              )}
              {canStart && <p role="status">{translateCurrent("Starting execution…")}</p>}
              {!historicalReview &&
                !canStart &&
                !actionsLoading &&
                revision?.status !== "pending_approval" &&
                outcome.status !== "review_pending" &&
                !actionItems.some((item) => item.requiresAction) && (
                  <>
                    {activeProgress && (
                      <div className="outcome-now-phase">
                        <p className="font-medium">
                          {translateCurrent("Current phase")}: {activeProgress.phase}
                        </p>
                        {activeProgress.summary && <MessageResponse textOnly>{activeProgress.summary}</MessageResponse>}
                      </div>
                    )}
                    <p role="status">{translateCurrent(outcomeNextSteps[stage])}</p>
                  </>
                )}
              {actionsLoading && (
                <p role="status">{translateCurrent("Checking current decisions…")}</p>
              )}
              {actionsError && (
                <p role="alert">
                  {translateCurrent(
                    "Current decisions could not be loaded. Open Needs attention to retry."
                  )}
                </p>
              )}
            </section>
            );
          }}
        </OutcomeBriefView>
        {!inChat && sections.get("records") === true && outcome.plan && (
          <details
            className="outcome-disclosure"
            {...disclosure("plan")}
            open={sections.get("plan") ?? revision?.status === "pending_approval"}
          >
            <summary>
              {translateCurrent("Task plan")}{" "}
              <span>
                {translateCurrent("{count} tasks", { count: outcome.plan.tasks.length })}
              </span>
            </summary>
            <div className="mt-2 space-y-2">
              {outcome.plan.notes && (
                <div className="rounded-md bg-subtle px-2.5 py-2 text-xs">
                  <MessageResponse textOnly>{outcome.plan.notes}</MessageResponse>
                </div>
              )}
              {outcome.plan.tasks.map((task) => {
                const assignedBot = bots.find((b) => b.id === task.botId);
                const linkedItem = outcome.workItems.find(
                  (w) => w.contractRevision === revision?.revision && w.planKey === task.key
                );
                return (
                  <div key={task.key} className="outcome-card space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{task.title}</span>
                      <span className="rounded bg-subtle px-1.5 py-0.5 text-[11px]">
                        {translateCurrent(task.nature === "deliverable" ? "Deliverable" : "Action")}
                      </span>
                      <span className="text-foreground-secondary">
                        · {assignedBot?.name ?? task.botId}
                      </span>
                      {linkedItem && (
                        <span className="text-foreground-secondary">· {translateCurrent(linkedItem.status)}</span>
                      )}
                      {linkedItem?.review?.state === "rejected_once" && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                          {translateCurrent("Rejected once by review")}
                        </span>
                      )}
                      {linkedItem?.review?.state === "unreviewed" && (
                        <span className="rounded bg-subtle px-1.5 py-0.5 text-[11px] text-foreground-secondary">
                          {translateCurrent("Unreviewed")}
                        </span>
                      )}
                      {linkedItem?.review?.state === "passed" && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                          {translateCurrent("Passed task review")}
                        </span>
                      )}
                    </div>
                    {task.dependsOn && task.dependsOn.length > 0 && (
                      <p className="text-foreground-secondary">
                        {translateCurrent("Depends on")}: {task.dependsOn.join(", ")}
                      </p>
                    )}
                    {linkedItem?.review && linkedItem.review.findings.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-foreground-secondary">
                        {linkedItem.review.findings.map((finding, idx) => (
                          <li key={idx}>
                            [{finding.kind}] {finding.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </details>
        )}
        {!inChat && !outcome.plan && revision && ["draft", "pending_approval"].includes(revision.status) && outcome.status !== "planning" && (
          <p className="text-xs text-foreground-secondary">
            {translateCurrent("The planner role did not save a task plan; approving will fall back to default execution.")}
          </p>
        )}
        {!inChat && sections.has("records") && (
          <section
            hidden={sections.get("records") !== true}
            aria-label={translateCurrent("Supporting records")}
            className="space-y-5"
          >
            {outcome.kind !== "todo" && goalDue}
            {revision && (
              <div className="outcome-saved-plan">
                <span>{translateCurrent("Saved plan")}</span>
                <OutcomeSourceInfo
                  text={JSON.stringify(revision, null, 2)}
                  name={translateCurrent("Saved plan")}
                />
                {!terminal && (
                  <ContractEditor
                    key={revision.id}
                    revision={revision}
                    busy={busy}
                    onSave={(input) =>
                      void mutate("revision", input, (clientRequestId) =>
                        client.revise(outcomeId, { ...input, clientRequestId })
                      )
                    }
                  />
                )}
              </div>
            )}
            {outcome.workItems.length > 0 && (
              <OutcomeTimeline
                workItems={outcome.workItems}
                currentRevision={outcome.currentRevision}
                botName={(botId) => (botId ? bots.find((b) => b.id === botId)?.name : undefined)}
                goal={{ dueAt: outcome.dueAt, finished: OUTCOME_TERMINAL_STATUSES.includes(outcome.status) }}
                onChangeSchedule={
                  !terminal && typeof client.setWorkItemSchedule === "function"
                    ? (workItemId: string, change: ScheduleChange) =>
                        changeDates("schedule", { workItemId, ...change }, (clientRequestId) =>
                          client.setWorkItemSchedule!(outcomeId, workItemId, { ...change, clientRequestId })
                        )
                    : undefined
                }
              />
            )}
            {outcome.workItems.length > 0 && (
              <details className="outcome-disclosure" {...disclosure("execution")}>
                <summary>
                  {translateCurrent("Execution progress")}{" "}
                  <span>
                    {translateCurrent("{count} work items", { count: outcome.workItems.length })}
                  </span>
                </summary>
                {sections.has("execution") && (
                  <section className="space-y-2">
                    {outcome.workItems.map((item) => {
                      const assignedBot = item.botId ? bots.find((b) => b.id === item.botId) : undefined;
                      return (
                        <div key={item.id} className="outcome-card">
                          <div className="flex flex-wrap items-center gap-2">
                            <p>
                              {item.title} · {translateCurrent(item.status)}
                            </p>
                            {item.nature && (
                              <span className="rounded bg-subtle px-1.5 py-0.5 text-[11px]">
                                {translateCurrent(item.nature === "deliverable" ? "Deliverable" : "Action")}
                              </span>
                            )}
                            {assignedBot && (
                              <span className="text-xs text-foreground-secondary">· {assignedBot.name}</span>
                            )}
                            {item.review?.state === "rejected_once" && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                                {translateCurrent("Rejected once by review")}
                              </span>
                            )}
                            {item.review?.state === "unreviewed" && (
                              <span className="rounded bg-subtle px-1.5 py-0.5 text-[11px] text-foreground-secondary">
                                {translateCurrent("Unreviewed")}
                              </span>
                            )}
                            {item.review?.state === "passed" && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                                {translateCurrent("Passed task review")}
                              </span>
                            )}
                          </div>
                          {item.statusReason && <p>{item.statusReason}</p>}
                          {item.review && item.review.findings.length > 0 && (
                            <details className="outcome-technical">
                              <summary>{translateCurrent("Task review findings ({count})", { count: item.review.findings.length })}</summary>
                              <ul className="list-disc space-y-1 pl-4 text-xs">
                                {item.review.findings.map((finding, idx) => (
                                  <li key={idx}>
                                    [{finding.kind}] {finding.reason}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {canInspect && item.inspectionEnabled === true && item.contractRevision === outcome.currentRevision &&
                            typeof client.plan === "function" &&
                            !workThreadIsFinished(item.status) && (
                              <OutcomeButton
                                variant="ghost"
                                disabled={inspectionBusy !== null || inspectionPending(item.id)}
                                onClick={() => void requestInspection(item.id)}
                              >
                                {inspectionPending(item.id) ? translateCurrent("Analyzing…") : translateCurrent("Analyze task")}
                              </OutcomeButton>
                            )}
                        <details className="outcome-technical">
                          <summary>{translateCurrent("Execution IDs and provenance")}</summary>
                          <p>
                            {item.executorType} · {item.kind} ·{" "}
                            {revisionMaterialLabel(item.contractRevision, outcome.currentRevision)}
                          </p>
                          <p className="break-all text-xs">
                            WorkItem {item.id}
                            {item.rootRunId && ` · Root Run ${item.rootRunId}`}
                          </p>
                          {item.runIds.length > 0 && (
                            <p className="break-all text-xs">Runs: {item.runIds.join(", ")}</p>
                          )}
                          {item.reworkOfWorkItemId && (
                            <p className="break-all text-xs">Rework of {item.reworkOfWorkItemId}</p>
                          )}
                        </details>
                        {item.executorType === "agent" && item.botId && openWorkThread && (
                          <OutcomeButton variant="ghost" onClick={() => openWorkThread({
                            id: item.id, outcomeId, outcomeTitle: outcome.title, botId: item.botId!,
                            title: item.title, status: item.status, completedAt: null,
                          })}>
                            {translateCurrent("Open in bot chat")}
                          </OutcomeButton>
                        )}
                      </div>
                      );
                    })}
                  </section>
                )}
              </details>
            )}
            {outcome.outputs.length > 0 && (
              <details id="outcome-outputs" className="outcome-disclosure" {...disclosure("outputs")}>
                <summary>
                  {translateCurrent("Results")}{" "}
                  <span>
                    {translateCurrent("{count} outputs", { count: outcome.outputs.length })}
                  </span>
                </summary>
                {sections.has("outputs") && (
                  <section className="space-y-2">
                    {outcome.outputs.map((output) => (
                      <div key={output.id} className="outcome-card">
                        <h4>{output.title}</h4>
                        <p className="text-xs">
                          {revisionMaterialLabel(
                            outcome.workItems.find((item) => item.id === output.workItemId)
                              ?.contractRevision ?? null,
                            outcome.currentRevision
                          )}
                        </p>
                        {output.kind === "file" && <OutcomeOutputFileActions outcomeId={outcome.id} output={output} />}
                        {output.content && (
                          <details>
                            <summary>{translateCurrent("Read result")}</summary>
                            <MessageResponse>{output.content}</MessageResponse>
                          </details>
                        )}
                        <details className="outcome-technical">
                          <summary>{translateCurrent("Source and execution records")}</summary>
                          <p>{output.kind}</p>
                          {output.contentRef && (
                            <p className="break-all">Source: {output.contentRef}</p>
                          )}
                          <p className="break-all text-xs">
                            WorkItem {output.workItemId}
                            {output.runId && ` · Run ${output.runId}`}
                          </p>
                        </details>
                      </div>
                    ))}
                  </section>
                )}
              </details>
            )}
            {outcome.evidence.length > 0 && (
              <details className="outcome-disclosure" {...disclosure("evidence")}>
                <summary>
                  {translateCurrent("Review evidence")}{" "}
                  <span>
                    {translateCurrent("{count} evidence records", { count: outcome.evidence.length })}
                  </span>
                </summary>
                {sections.has("evidence") && (
                  <section className="space-y-2">
                    {outcome.evidence.map((e) => (
                      <div key={e.id} className="outcome-card">
                        <span className="rounded-md bg-subtle px-2 py-0.5 text-[11px] text-foreground-secondary">
                          {translateCurrent(evidenceCredibilityLabels[e.credibility])}
                        </span>
                        <div className="mt-2"><MessageResponse textOnly>{e.contentSummary}</MessageResponse></div>
                        <p className="text-xs">
                          {revisionMaterialLabel(e.contractRevision, outcome.currentRevision)}
                        </p>
                        <details className="outcome-technical">
                          <summary>{translateCurrent("Evidence source and capture details")}</summary>
                          <p className="break-all text-xs">
                            {e.sourceType}: {e.sourceRef} · revision {e.contractRevision} ·{" "}
                            {e.capturedBy} · {e.capturedAt}
                          </p>
                        </details>
                        {e.sourceType === "asset" && <OutcomeAsset sourceRef={e.sourceRef} />}
                      </div>
                    ))}
                  </section>
                )}
              </details>
            )}
            {(historicalReview || canRenderReview) && !reviewOpen && !prereviewPending && (
              <div className="outcome-disclosure flex items-center justify-between gap-3">
                <div>
                  <span className="text-[13px] font-medium">
                    {translateCurrent("Review and rework")}
                  </span>
                  <span className="ml-2 text-[11px] text-foreground-secondary">
                    {outcome.status === "review_pending"
                      ? translateCurrent("Waiting for your confirmation")
                      : translateCurrent("Check against the acceptance criteria")}
                  </span>
                </div>
                <OutcomeButton variant="secondary" onClick={() => reveal("review")}>
                  {translateCurrent("Open acceptance review")}
                </OutcomeButton>
              </div>
            )}
            {(outcome.revisions.length > 1 || outcome.reviews.length > 0) && (
              <details className="outcome-disclosure" {...disclosure("history")}>
                <summary>{translateCurrent("History and revisions")}</summary>
                {sections.has("history") && (
                  <>
                    <RevisionHistory outcome={outcome} />
                    <h3>{translateCurrent("Review history")}</h3>
                    {outcome.reviews.map((r) => (
                      <p key={r.id}>
                        {revisionMaterialLabel(r.contractRevision, outcome.currentRevision)} ·{" "}
                        {r.criterionId} · #{r.sequence} · {r.result} · {r.comment} · {r.reviewedBy}
                      </p>
                    ))}
                  </>
                )}
              </details>
            )}
            <details className="outcome-disclosure" {...disclosure("advanced")}>
              <summary>{translateCurrent("More actions and diagnostics")}</summary>
              {sections.has("advanced") && (
                <>
                  <RecoveryDiagnostics outcomeId={outcomeId} />
                </>
              )}
            </details>
          </section>
        )}
      </div>
      )}
      {outcome.kind !== "standard" && !terminal && (outcome.kind !== "todo" || evolveOpen) && (
        <OutcomeEvolutionPanel
          outcome={outcome}
          client={client}
          bots={bots}
          busy={busy}
          collapsible={outcome.kind !== "todo"}
          onConverted={(next) => {
            setEvolveOpen(false);
            outcomeRef.current = next;
            setOutcome(next);
            setRefreshVersion((value) => value + 1);
          }}
        />
      )}
      {!historicalReview && visibleInspectionTurns.length > 0 && (
        <section aria-label={translateCurrent("Analysis results")} className="space-y-2">
          <h3 className="text-sm font-medium">{translateCurrent("Analysis results")}</h3>
          {visibleInspectionTurns.map((turn) => (
            <OutcomeAnalysisResult
              key={turn.id}
              turn={turn}
              taskTitle={turn.workItemId ? outcome.workItems.find((item) => item.id === turn.workItemId)?.title ?? turn.workItemId : undefined}
            />
          ))}
        </section>
      )}
      {showPlannerThread && (
        <OutcomeThreadPanel key={outcomeId} outcomeId={outcomeId} client={client} closed={terminal} compact />
      )}
    </article>
  );
}
