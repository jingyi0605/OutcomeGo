import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { OUTCOME_LIMITS, type OutcomeDetail } from "@outcomego/contracts/outcomes";
import { useI18n } from "../../../../lib/i18n";
import { refreshOutcomeViews } from "../../../../lib/outcome-events";
import { OutcomeButton } from "../outcome-ui";
import type { OutcomeExecutionBot } from "../outcome-execution-card";
import { OutcomeRequestIds, outcomeErrorMessage, type OutcomeClient } from "../planning/outcome-client";

type Note = Extract<OutcomeDetail, { kind: "note" }>;
type NoteDraft = Partial<Pick<Note, "title" | "description">>;

export function NotePanel({ outcome, client, bots, onSaved }: {
  outcome: Note;
  client: Pick<OutcomeClient, "update" | "convert">;
  bots: readonly OutcomeExecutionBot[];
  onSaved: (outcome: OutcomeDetail) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<NoteDraft>({});
  const [saving, setSaving] = useState(false);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<NoteDraft>({});
  const saved = useRef<OutcomeDetail>(outcome);
  const savingRequest = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  const ids = useRef(new OutcomeRequestIds());
  if (outcome.revision > saved.current.revision) saved.current = outcome;

  const active = outcome.status === "active";
  const availableBots = bots.filter((bot) => bot.status === undefined || bot.status === "active");
  const executionBot = availableBots.find((bot) => bot.id === outcome.botId) ?? availableBots[0];
  const title = draft.title ?? outcome.title;

  function edit(field: keyof NoteDraft, value: string) {
    pending.current = { ...pending.current, [field]: value };
    setDraft(pending.current);
    setError("");
  }

  function reportError(message: string) {
    if (mounted.current) setError(message);
    else toast.error(message);
  }

  function saveDraft(): Promise<boolean> {
    if (savingRequest.current) return savingRequest.current;
    if (Object.keys(pending.current).length === 0) return Promise.resolve(true);
    if (mounted.current) {
      setSaving(true);
      setError("");
    }
    const write = async () => {
      while (Object.keys(pending.current).length > 0) {
        const base = saved.current;
        if (base.kind !== "note" || base.status !== "active") return false;
        const draftToSave = pending.current;
        const title = draftToSave.title?.trim();
        if (title === "") {
          reportError(t("Enter a note title."));
          return false;
        }
        const changes = {
          title: title === base.title ? undefined : title,
          description: draftToSave.description === base.description ? undefined : draftToSave.description,
        };
        if (changes.title !== undefined || changes.description !== undefined) {
          const input = { ...changes, expectedRevision: base.revision };
          const next = await client.update(outcome.id, {
            ...input,
            clientRequestId: ids.current.for("note-edit", input),
          });
          ids.current.complete("note-edit");
          if (next.revision >= saved.current.revision) {
            saved.current = next;
            if (mounted.current) onSaved(next);
          }
        }
        const remaining = { ...pending.current };
        if (remaining.title === draftToSave.title) delete remaining.title;
        if (remaining.description === draftToSave.description) delete remaining.description;
        pending.current = remaining;
        if (mounted.current) setDraft(remaining);
      }
      return true;
    };
    savingRequest.current = write().catch((cause) => {
      reportError(outcomeErrorMessage(cause));
      return false;
    }).finally(() => {
      savingRequest.current = null;
      if (mounted.current) setSaving(false);
      else refreshOutcomeViews();
    });
    return savingRequest.current;
  }

  const flush = useEffectEvent(() => { void saveDraft(); });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush();
    };
  }, []);
  useEffect(() => {
    if (!active || Object.keys(draft).length === 0) return;
    const timeout = setTimeout(flush, 500);
    return () => clearTimeout(timeout);
  }, [active, draft]);

  async function convert() {
    if (!active || converting || !executionBot) return;
    setConverting(true);
    setError("");
    try {
      if (!await saveDraft()) return;
      const latest = saved.current;
      if (latest.kind !== "note" || latest.status !== "active") return;
      const input = { targetKind: "standard" as const, botId: executionBot.id, expectedRevision: latest.revision };
      const { outcome: next } = await client.convert(outcome.id, {
        ...input,
        clientRequestId: ids.current.for("note-convert", input),
      });
      ids.current.complete("note-convert");
      if (mounted.current) onSaved(next);
      refreshOutcomeViews();
    } catch (cause) {
      reportError(outcomeErrorMessage(cause));
    } finally {
      if (mounted.current) setConverting(false);
    }
  }

  return (
    <section
      aria-label={t("Note")}
      className="space-y-4"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) void saveDraft();
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          void saveDraft();
        }
      }}
    >
      <input
        aria-label={t("Note title")}
        className="outcome-control w-full font-semibold"
        maxLength={OUTCOME_LIMITS.titleChars}
        value={title}
        readOnly={!active || converting}
        onChange={(event) => edit("title", event.target.value)}
      />
      <textarea
        aria-label={t("Note body")}
        className="outcome-control min-h-64 w-full resize-y font-mono leading-relaxed"
        placeholder={t("Write in Markdown…")}
        value={draft.description ?? outcome.description}
        readOnly={!active || converting}
        onChange={(event) => edit("description", event.target.value)}
      />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {active && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="status" className="text-xs text-foreground-secondary">
            {saving ? t("Saving…") : !executionBot && t("An active Bot is required to convert this note.")}
          </span>
          <OutcomeButton disabled={!executionBot || !title.trim() || converting} onClick={() => void convert()}>
            {t("Convert to outcome goal")}
          </OutcomeButton>
        </div>
      )}
    </section>
  );
}
