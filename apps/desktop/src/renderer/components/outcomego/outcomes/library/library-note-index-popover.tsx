import type { LibraryEntryView, LibraryLinkedOutcomeView } from "@outcomego/contracts/library";
import { ChevronRight, Link2, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../../../client/outcomego-api";
import { useI18n } from "../../../../lib/i18n";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/popover";
import { OutcomeButton } from "../outcome-ui";
import { outcomeStatusLabels } from "../outcome-status-labels";

type RelatedMaterials = Map<string, LibraryEntryView[]>;

const KIND_LABELS: Record<LibraryLinkedOutcomeView["kind"], string> = {
  standard: "Goal",
  tracked: "Bot-registered",
  scheduled_once: "Scheduled",
  todo: "To-do",
  explore_idea: "Idea",
  note: "Note",
};

export function LibraryNoteIndexPopover({
  entry,
  onOpenOutcome,
  onOpenEntry,
  onDownload,
}: {
  entry: LibraryEntryView;
  onOpenOutcome?: (outcomeId: string) => void;
  onOpenEntry?: (entry: LibraryEntryView) => void;
  onDownload?: (entry: LibraryEntryView) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [materials, setMaterials] = useState<RelatedMaterials>(new Map());
  const [error, setError] = useState(false);
  const links = useMemo(
    () => entry.linkedOutcomes.filter((link) => link.relation !== "self"),
    [entry.linkedOutcomes]
  );

  useEffect(() => {
    if (!open || entry.kind !== "note" || links.length === 0) return;
    let active = true;
    setLoading(true);
    setError(false);
    void Promise.all(
      links.map(async (link) => {
        const result = await api.library.list({ outcomeId: link.id, limit: 100 });
        return [link.id, result.items.filter((item) => item.kind === "file" && item.sourceKind === "outcome_output" && item.outcomeId === link.id)] as const;
      })
    ).then((results) => {
      if (active) setMaterials(new Map(results));
    }).catch(() => {
      if (active) {
        setMaterials(new Map());
        setError(true);
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [entry.id, entry.kind, links, open]);

  if (links.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="library-linked-badge" aria-label={t("View linked outcomes")}>
          <Link2 className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {entry.noteChildSummary
              ? t("{outcomes} linked · {files} files", { outcomes: links.length, files: entry.noteChildSummary.deliverableCount })
              : new Set(links.map((link) => link.id)).size}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[360px] max-w-[calc(100vw-32px)] space-y-3">
        <div>
          <h3 className="text-sm font-medium">{t("Linked outcomes")}</h3>
          <p className="text-xs text-foreground-secondary">{t("Open linked Outcomes and their related materials.")}</p>
        </div>
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {links.map((link) => {
            const related = materials.get(link.id) ?? [];
            return (
              <section key={`${link.relation}:${link.id}`} className="rounded-md border border-border p-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{link.title}</p>
                    <p className="text-xs text-foreground-secondary">{t(KIND_LABELS[link.kind])} · {t(outcomeStatusLabels[link.status])}</p>
                  </div>
                  {onOpenOutcome && (
                    <OutcomeButton type="button" variant="ghost" onClick={() => onOpenOutcome(link.id)}>
                      {t("Open item")}
                    </OutcomeButton>
                  )}
                </div>
                {entry.kind === "note" && (
                  <div className="mt-2 space-y-1 border-t border-border pt-2">
                    <p className="text-xs text-foreground-secondary">{t("Related materials")}</p>
                    {loading && !materials.has(link.id) && <p className="flex items-center gap-1 text-xs text-foreground-secondary"><LoaderCircle className="size-3 animate-spin" />{t("Loading materials…")}</p>}
                    {error && !materials.has(link.id) && <p className="text-xs text-destructive">{t("Could not load related materials.")}</p>}
                    {!loading && !error && related.length === 0 && <p className="text-xs text-foreground-secondary">{t("No related materials.")}</p>}
                    {related.map((material) => (
                      <div key={material.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex w-full items-center gap-1 rounded px-1 py-1 text-left text-xs hover:bg-hover"
                        onClick={() => onOpenEntry?.(material)}
                      >
                        <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{material.title}</span>
                      </button>
                      {onDownload && <OutcomeButton type="button" variant="ghost" onClick={() => onDownload(material)}>{t("Download file")}</OutcomeButton>}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
