import type { BotMemoryList, BotMemorySnapshotDetail, BotMemorySnapshotSummary, SnapshotFact } from "@outcomego/contracts";
import { useEffect, useState } from "react";
import { api } from "../../client/outcomego-api";
import { useI18n } from "../../lib/i18n";
import { diffMemorySnapshot } from "../../lib/memory-snapshot-diff";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";

const sourceLabels = { bot: "Bot conversation", extract: "Background extraction", curation: "Daily curation", owner: "Memory owner", template: "Template", restore: "Restore", baseline: "Initial state" };
const operationLabels = { add: "Added", replace: "Replaced", retire: "Retired", forget: "Deleted" };
const builtInReasonLabels: Record<string, string> = {
  merge: "Merged duplicate facts during curation",
  restore: "Restored from snapshot",
  extraction: "Removed during background extraction",
  "Merged duplicate facts during curation": "Merged duplicate facts during curation",
  "Added by owner": "Added by owner",
  "Updated by owner": "Updated by owner",
  "Added during conversation": "Added during conversation",
  "Corrected during conversation": "Corrected during conversation",
  "Learned from conversation": "Learned from conversation",
  "Corrected from conversation": "Corrected from conversation",
  "Removed during background extraction": "Removed during background extraction",
  "Imported from template": "Imported from template",
};
const dayMs = 86_400_000;

export function MemorySnapshotHistory({ botId, current, pending, restore }: {
  botId: string;
  current: BotMemoryList | null;
  pending: boolean;
  restore: (id: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [history, setHistory] = useState<BotMemorySnapshotSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<BotMemorySnapshotDetail | null>(null);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [compare, setCompare] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let cancelled = false;
    setError(false);
    void api.botMemorySnapshots(botId).then((result) => {
      if (!cancelled) setHistory(result);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [botId, current, refresh]);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setDetail(null);
    void api.botMemorySnapshot(botId, selected).then((result) => {
      if (!cancelled) setDetail(result);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [botId, selected, current, refresh]);
  useEffect(() => {
    const next = history?.flatMap((entry) => entry.expiresAt && entry.expiresAt > now ? [entry.expiresAt] : []).sort((left, right) => left - right)[0];
    if (!next) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(next - Date.now(), dayMs)));
    return () => clearTimeout(timer);
  }, [history, now]);
  const visible = history?.filter((entry) => !entry.expiresAt || entry.expiresAt > now);
  const active = visible?.find((entry) => entry.id === selected);
  const snapshot = active && detail?.id === active.id ? detail : null;
  const diff = snapshot?.currentFacts && diffMemorySnapshot(snapshot.facts, snapshot.currentFacts);
  const renderFacts = (label: string, facts: readonly SnapshotFact[]) => (
    <section className="space-y-1">
      <h4 className="text-xs font-medium">{t(label)} ({facts.length})</h4>
      {facts.map((fact) => <p key={`${fact.logicalId}:${fact.tier}`} className="break-words rounded bg-subtle p-2 text-xs">{fact.fact} <span className="text-foreground-secondary">· {t(fact.tier === "profile" ? "Profile" : fact.tier === "note" ? "Note" : "Journal")}</span></p>)}
    </section>
  );
  return (
    <div className="bot-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto">
      {error && <p role="alert" className="text-sm text-destructive">{t("Could not load memory history. Try again.")} <Button variant="ghost" size="sm" onClick={() => setRefresh((value) => value + 1)}>{t("Refresh")}</Button></p>}
      {active ? <>
        <Button variant="ghost" size="sm" onClick={() => { setSelected(null); setCompare(false); }}>{t("Change history")}</Button>
        {snapshot && <>
          <p className="text-sm">{t(sourceLabels[snapshot.source])} · {new Date(snapshot.createdAt).toLocaleString()}</p>
          {snapshot.changes.map((change, index) => {
            const rawReason = "reason" in change && change.reason ? change.reason : null;
            const displayReason = rawReason
              ? (builtInReasonLabels[rawReason] ? t(builtInReasonLabels[rawReason]) : rawReason)
              : null;
            return (
              <div key={index} className="space-y-1 rounded-lg bg-subtle p-2 text-xs break-words">
                <strong>{t(operationLabels[change.op])}</strong>
                <p>{change.op === "forget" || change.erased ? t("Permanently deleted") : change.fact}</p>
                {change.op === "replace" && <p>{t("Previous memory")}: {change.from.erased ? t("Permanently deleted") : change.from.fact}</p>}
                {displayReason && (
                  <p className="text-foreground-secondary">
                    {t("Reason: {reason}", { reason: displayReason })}
                  </p>
                )}
              </div>
            );
          })}
          <Button variant="outline" size="sm" onClick={() => setCompare((value) => !value)}>{t("View snapshot")}</Button>
          {compare && (diff ? <>
            {renderFacts("Removed since snapshot", diff.removed)}
            {renderFacts("Added since snapshot", diff.added)}
            {renderFacts("Unchanged", diff.unchanged)}
          </> : <>{renderFacts("Snapshot facts", snapshot.facts)}<p className="text-xs">{t("Current facts unavailable for comparison.")}</p></>)}
          <Button disabled={pending} onClick={() => setConfirm(true)}>{t("Restore this snapshot")}</Button>
          <AlertDialog open={confirm} onOpenChange={(open) => { if (!pending) setConfirm(open); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Restore this snapshot?")}</AlertDialogTitle>
                <AlertDialogDescription>{t(snapshot.kind === "pre_curation" ? "Memories added after curation will also be retired, not deleted." : "Memories unique to the current state will be retired, not deleted.")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>{t("Cancel")}</AlertDialogCancel>
                <Button disabled={pending} onClick={async () => { if (await restore(snapshot.id)) { setConfirm(false); setSelected(null); setCompare(false); setRefresh((value) => value + 1); } }}>{t("Restore")}</Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>}
      </> : <>
        {visible?.map((entry) => <button key={entry.id} type="button" className="block w-full space-y-1 rounded-lg bg-subtle p-3 text-left text-xs hover:bg-hover" onClick={() => { setSelected(entry.id); setCompare(false); setConfirm(false); }}>
          <span className="block text-foreground-secondary">{new Date(entry.createdAt).toLocaleString()} · {t(sourceLabels[entry.source])}</span>
          {entry.kind === "pre_curation" ? <span><strong className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">{t("Before curation")}</strong> · {t("{count} facts", { count: entry.factCount })} · {t("{count} days remaining", { count: Math.ceil(((entry.expiresAt ?? now) - now) / dayMs) })}</span> : <span>{Object.entries(entry.counts).map(([key, count]) => `${t(operationLabels[key as keyof typeof operationLabels])} ${count}`).join(" · ")}</span>}
        </button>)}
        {visible?.length === 0 && <p className="text-sm text-foreground-secondary">{t("No memory history yet.")}</p>}
      </>}
    </div>
  );
}
