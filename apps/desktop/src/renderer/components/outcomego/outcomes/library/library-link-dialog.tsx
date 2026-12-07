import type { LibraryEntryView } from "@outcomego/contracts/library";
import type { OutcomeSummary } from "@outcomego/contracts/outcomes";
import { Link2, LoaderCircle, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../../../client/outcomego-api";
import { useI18n } from "../../../../lib/i18n";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../ui/dialog";
import { OutcomeButton } from "../outcome-ui";
import { outcomeStatusLabels } from "../outcome-status-labels";

const OUTCOME_KIND_LABELS: Record<OutcomeSummary["kind"], string> = {
  standard: "Goal",
  tracked: "Bot-registered",
  scheduled_once: "Scheduled",
  todo: "To-do",
  explore_idea: "Idea",
  note: "Note",
};

export function LibraryLinkDialog({
  open,
  onOpenChange,
  entry,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: LibraryEntryView | null;
  onChanged?: (entry: LibraryEntryView) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<OutcomeSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    setError(false);
  }, [entry?.id, open]);

  useEffect(() => {
    if (!open || !entry) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: "20" });
      const value = query.trim();
      if (value) params.set("query", value);
      setLoading(true);
      setError(false);
      void api.outcomes.list(params.toString()).then((page) => {
        if (active) setResults(page.items);
      }).catch(() => {
        if (active) {
          setResults([]);
          setError(true);
        }
      }).finally(() => {
        if (active) setLoading(false);
      });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [entry, open, query]);

  const linkedById = useMemo(
    () => new Map((entry?.linkedOutcomes ?? []).map((linked) => [linked.id, linked])),
    [entry?.linkedOutcomes]
  );

  const changeLink = async (outcome: OutcomeSummary) => {
    if (!entry || busyId) return;
    const linked = linkedById.get(outcome.id);
    if (linked && !linked.removable) return;
    setBusyId(outcome.id);
    setError(false);
    try {
      if (linked) {
        const result = await api.library.removeLink(entry.id, outcome.id);
        onChanged?.(result.entry);
      } else {
        const result = await api.library.addLink(entry.id, { outcomeId: outcome.id });
        onChanged?.(result);
      }
    } catch {
      setError(true);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[560px] max-w-[calc(100vw-32px)]">
        <DialogHeader>
          <DialogTitle>{t("Link material")}</DialogTitle>
          <DialogDescription>
            {entry ? t("Link this material to an Outcome or Note.") : t("Select a material to manage its links.")}
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 rounded-md border border-border bg-field px-2.5 py-2">
          <Search className="size-4 text-foreground-secondary" aria-hidden="true" />
          <span className="sr-only">{t("Search outcomes")}</span>
          <input
            autoFocus
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search outcomes")}
          />
        </label>
        {loading && <p className="flex items-center gap-2 text-sm text-foreground-secondary" role="status"><LoaderCircle className="size-4 animate-spin" />{t("Loading outcomes…")}</p>}
        {error && <p className="text-sm text-destructive" role="alert">{t("Could not update material links.")}</p>}
        {!loading && !error && results.length === 0 && <p className="text-sm text-foreground-secondary">{t("No outcomes found.")}</p>}
        {results.length > 0 && (
          <div className="max-h-72 space-y-1 overflow-y-auto" role="list">
            {results.map((outcome) => {
              const linked = linkedById.get(outcome.id);
              const busy = busyId === outcome.id;
              return (
                <div key={outcome.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2" role="listitem">
                  <Link2 className="size-4 shrink-0 text-foreground-secondary" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{outcome.title}</p>
                    <p className="text-xs text-foreground-secondary">
                      {t(OUTCOME_KIND_LABELS[outcome.kind])} · {t(outcomeStatusLabels[outcome.status])}
                    </p>
                  </div>
                  <OutcomeButton
                    type="button"
                    variant={linked ? "ghost" : "secondary"}
                    disabled={busy || Boolean(linked && !linked.removable)}
                    onClick={() => void changeLink(outcome)}
                  >
                    {busy ? t(linked ? "Removing…" : "Linking…") : linked ? (linked.removable ? t("Remove link") : t("System link")) : t("Add link")}
                  </OutcomeButton>
                </div>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <OutcomeButton type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t("Close")}</OutcomeButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
