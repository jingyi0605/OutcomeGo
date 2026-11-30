import { useState } from "react";
import { PLAN_ADVICE_LIMITS } from "@outcomego/contracts/outcome-plan";
import type { OutcomeThreadTurnView } from "@outcomego/contracts/outcome-thread";
import { useI18n } from "../../../../lib/i18n";
import { MessageResponse } from "../../../ai-elements/message";
import { summarizeOutputContent } from "../outcome-text-preview";

export function OutcomeAnalysisResult({ turn, taskTitle }: {
  turn: OutcomeThreadTurnView;
  taskTitle?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const summary = turn.planMode === "advice" ? turn.result?.summary.trim() : undefined;
  const reply = turn.reply?.trim();
  const conciseSummary = summary && summary.length <= PLAN_ADVICE_LIMITS.summaryChars ? summary : undefined;
  const preview = conciseSummary ? undefined : summarizeOutputContent(summary || reply, PLAN_ADVICE_LIMITS.summaryChars).preview;
  const detailSummary = summary && !conciseSummary ? summary : undefined;
  const detailReply = reply && reply !== summary ? reply : undefined;

  return (
    <div className="outcome-card min-w-0 space-y-1 text-sm">
      <p className="text-xs text-foreground-secondary">
        {taskTitle && `${taskTitle} · `}
        {`${new Date(turn.createdAt).toLocaleString()} · ${t(turn.status)}`}
      </p>
      {conciseSummary && <MessageResponse textOnly>{conciseSummary}</MessageResponse>}
      {preview && <p>{preview}</p>}
      {turn.status === "failed" && <p className="text-xs">{turn.error?.message ?? t("Analysis did not finish.")}</p>}
      {(detailSummary || detailReply) && (
        <details className="outcome-technical" onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>{t("View details")}</summary>
          {open && (
            <div className="mt-2 min-w-0 space-y-2 text-foreground">
              {detailSummary && <MessageResponse textOnly>{detailSummary}</MessageResponse>}
              {detailReply && <MessageResponse>{detailReply}</MessageResponse>}
            </div>
          )}
        </details>
      )}
    </div>
  );
}
