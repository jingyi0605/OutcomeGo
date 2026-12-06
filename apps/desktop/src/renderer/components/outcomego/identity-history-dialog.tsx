import type { BotIdentityRevisionDetail, BotIdentityRevisionSummary, BotView } from "@outcomego/contracts";
import type { IdentityChangedEvent } from "@outcomego/contracts/identity-revisions";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../client/outcomego-api";
import { useI18n } from "../../lib/i18n";
import { diffIdentity } from "../../lib/identity-diff";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

const sourceLabels = { owner: "Memory owner", bot: "Bot", baseline: "Initial version" };

export function IdentityHistoryDialog({ bot, open, onOpenChange, onRestored, event }: {
  bot: Pick<BotView, "id" | "instructions">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestored?: (bot: BotView) => void;
  event?: IdentityChangedEvent;
}) {
  const { t } = useI18n();
  const [revisions, setRevisions] = useState<BotIdentityRevisionSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(event?.revisionId ?? null);
  const [previous, setPrevious] = useState<string | null>(event && event.previousRevisionId === null ? "" : null);
  const [detail, setDetail] = useState<BotIdentityRevisionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [restored, setRestored] = useState<{ base: string; content: string } | null>(null);
  const current = restored?.base === bot.instructions ? restored.content : bot.instructions;
  const eventSelected = Boolean(event && selected === event.revisionId);
  const lines = useMemo(() => detail?.id === selected
    ? eventSelected ? previous === null ? [] : diffIdentity(previous, detail.content) : diffIdentity(detail.content, current)
    : [], [detail, selected, current, eventSelected, previous]);
  useEffect(() => {
    setRestored((previous) => previous && previous.base !== bot.instructions ? null : previous);
  }, [bot.instructions]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    void api.botIdentityRevisions(bot.id).then((result) => {
      if (cancelled) return;
      setRevisions(result);
      setSelected((id) => id === event?.revisionId || result.some((revision) => revision.id === id) ? id : result[0]?.id ?? null);
    }).catch(() => { if (!cancelled) setError("Could not load identity history. Try again."); });
    return () => { cancelled = true; };
  }, [open, bot.id, bot.instructions, refresh, event?.revisionId]);
  useEffect(() => {
    if (!open || !event?.previousRevisionId) return;
    let cancelled = false;
    void api.botIdentityRevision(bot.id, event.previousRevisionId).then((result) => {
      if (!cancelled) setPrevious(result.content);
    }).catch(() => { if (!cancelled) setError("Previous identity version is no longer available."); });
    return () => { cancelled = true; };
  }, [open, bot.id, event?.previousRevisionId, refresh]);
  useEffect(() => {
    if (!open || !selected) return;
    let cancelled = false;
    setDetail(null);
    void api.botIdentityRevision(bot.id, selected).then((result) => {
      if (!cancelled) setDetail(result);
    }).catch(() => { if (!cancelled) setError("Could not load identity history. Try again."); });
    return () => { cancelled = true; };
  }, [open, bot.id, selected, refresh]);
  const restore = async (id: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = id === null ? await api.updateBot(bot.id, { identityRecognition: "" }) : await api.restoreBotIdentityRevision(bot.id, id);
      setRestored({ base: bot.instructions, content: updated.instructions });
      onRestored?.(updated);
      setRefresh((value) => value + 1);
    } catch {
      setError("Could not restore identity. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open={open} onOpenChange={(value) => { if (!busy) onOpenChange(value); }}>
    <DialogContent className="flex max-h-[80vh] w-[min(740px,calc(100vw-32px))] max-w-none flex-col">
      <DialogHeader><DialogTitle>{t("Identity history")}</DialogTitle><DialogDescription>{t(eventSelected ? "Compare this identity change with the preceding version." : "Compare a previous identity with the current version.")}</DialogDescription></DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{t(error)} <Button variant="ghost" size="sm" onClick={() => setRefresh((value) => value + 1)}>{t("Refresh")}</Button></p>}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(120px,1fr)_minmax(0,2fr)] gap-3 overflow-hidden">
        <div className="space-y-1 overflow-y-auto">
          {revisions.map((revision) => <button type="button" key={revision.id} disabled={busy} onClick={() => setSelected(revision.id)} className={`block w-full rounded-lg p-2 text-left text-xs ${selected === revision.id ? "bg-accent" : "hover:bg-subtle"}`}>
            <span className="block font-medium">{t(sourceLabels[revision.source])}</span>
            <span className="block text-foreground-secondary">{new Date(revision.createdAt).toLocaleString()}</span>
            <span className="block text-foreground-secondary">{t("{count} characters", { count: revision.length })}</span>
          </button>)}
          {!revisions.length && !error && <p className="text-xs text-foreground-secondary">{t("No identity history yet.")}</p>}
        </div>
        <div className="min-h-0 overflow-y-auto rounded-lg bg-subtle p-2">
          {lines.map((line, index) => <div key={index} className={`whitespace-pre-wrap break-words text-xs ${line.kind === "added" ? "bg-green-500/10 text-green-700 dark:text-green-300" : line.kind === "removed" ? "bg-red-500/10 text-red-700 dark:text-red-300" : ""}`}><span className="mr-2 select-none">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</span>{line.text || "\u00a0"}</div>)}
        </div>
      </div>
      <div className="flex justify-end gap-2">
        {eventSelected && <Button disabled={busy || !detail || previous === null || previous === current} onClick={() => { if (event) void restore(event.previousRevisionId); }}>{t("Restore before change")}</Button>}
        <Button variant={eventSelected ? "outline" : "default"} disabled={busy || !detail || detail.id !== selected || detail.content === current} onClick={() => { if (detail) void restore(detail.id); }}>{t("Restore this version")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
