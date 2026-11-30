import { useEffect, useState } from "react";
import type { AssetRef } from "@outcomego/contracts";
import { deriveLibrarySystemTags, type LibraryEntryView } from "@outcomego/contracts/library-view";
import { attachmentLimitForName } from "@outcomego/contracts/media-input";
import type { OutcomeDetail, OutcomeOutputView } from "@outcomego/contracts/outcomes";
import { api } from "../../../../client/outcomego-api";
import { useI18n } from "../../../../lib/i18n";
import { subscribeOutcomeListRefresh } from "../../../../lib/outcome-events";
import { FileAttachmentPreview } from "../../file-attachment";
import { OutcomeButton } from "../outcome-ui";
import { downloadLibraryFile, isLibraryArchive, materializeLibraryAsset } from "./library-file-actions";
import { LibraryFileIcon } from "./library-file-icon";

export function OutcomeMaterialsPanel({ outcome, onSelectOutcome }: {
  outcome: OutcomeDetail;
  onSelectOutcome?: (outcomeId: string) => void;
}) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<LibraryEntryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState<AssetRef | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((value) => value + 1);
  useEffect(() => subscribeOutcomeListRefresh(refresh), []);

  useEffect(() => {
    const controller = new AbortController();
    setEntries([]);
    setLoading(true);
    setError(false);
    async function load() {
      const materials: LibraryEntryView[] = [];
      let cursor: string | undefined;
      do {
        const result = await api.library.list({
          outcomeId: outcome.id,
          includeChildOutcomes: outcome.kind === "note",
          limit: 100,
          cursor,
          signal: controller.signal,
        });
        materials.push(...result.items);
        cursor = result.nextCursor ?? undefined;
      } while (cursor && !controller.signal.aborted);
      if (!controller.signal.aborted) setEntries(materials);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [outcome.id, outcome.kind, outcome.revision, outcome.outputs.length, version]);

  const childIds = new Set(outcome.children?.map((child) => child.id));
  const grouped = new Map<string, LibraryEntryView[]>();
  const direct: LibraryEntryView[] = [];
  for (const entry of entries) {
    if (entry.outcomeId === outcome.id && entry.kind === "note") continue;
    if (outcome.kind === "note" && entry.sourceKind === "outcome_output" && entry.outcomeId &&
      (childIds.has(entry.outcomeId) || entry.linkedOutcomes.some((link) => link.id === outcome.id && link.relation === "parent_note"))) {
      const group = grouped.get(entry.outcomeId) ?? [];
      group.push(entry);
      grouped.set(entry.outcomeId, group);
    } else {
      direct.push(entry);
    }
  }

  const row = (entry: LibraryEntryView) => {
    const sourceNote = entry.linkedOutcomes.find((item) => item.relation === "parent_note" && item.id !== outcome.id);
    const canPreview = !isLibraryArchive(entry) && (entry.assetRef || entry.canMaterialize);
    return (
      <li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
        <LibraryFileIcon entry={entry} size="sm" />
        <span className="min-w-0 flex-1 truncate text-sm" title={entry.title}>{entry.title}</span>
        {canPreview && <OutcomeButton variant="ghost" onClick={() => {
          void materializeLibraryAsset(entry).then(async (asset) => {
            if (!asset) return;
            setPreview(asset);
            await api.library.markOpened(entry.id);
          }).catch(() => setError(true));
        }}>{t("Preview material")}</OutcomeButton>}
        {(entry.assetRef || entry.outputFileUrl) && <OutcomeButton variant="ghost" onClick={() => {
          void downloadLibraryFile(entry).catch(() => setError(true));
        }}>{t("Download file")}</OutcomeButton>}
        {entry.kind === "note" && entry.outcomeId && onSelectOutcome &&
          <OutcomeButton variant="ghost" onClick={() => onSelectOutcome(entry.outcomeId!)}>{t("Open item")}</OutcomeButton>}
        {sourceNote && onSelectOutcome && <OutcomeButton variant="ghost" onClick={() => onSelectOutcome(sourceNote.id)}>{sourceNote.title}</OutcomeButton>}
      </li>
    );
  };
  return (
    <section className="outcome-card space-y-3" aria-label={t("Outcome materials")}>
      <h3 className="font-medium">{t("Outcome materials")}</h3>
      {loading && <p role="status">{t("Loading materials…")}</p>}
      {error && <p role="alert">{t("Could not load materials.")} <OutcomeButton variant="ghost" onClick={refresh}>{t("Retry")}</OutcomeButton></p>}
      {!loading && !error && direct.length === 0 && grouped.size === 0 && <p className="text-sm text-foreground-secondary">{t("No linked materials.")}</p>}
      {direct.length > 0 && <ul className="grid gap-1">{direct.map(row)}</ul>}
      {[...grouped].map(([childId, materials]) => {
        const childTitle = outcome.children?.find((child) => child.id === childId)?.title ??
          materials[0]?.linkedOutcomes.find((link) => link.id === childId)?.title ?? t("Deliverables");
        return <section key={childId} className="space-y-1">
          {onSelectOutcome ? <OutcomeButton variant="ghost" onClick={() => onSelectOutcome(childId)}>{childTitle}</OutcomeButton> : <h4>{childTitle}</h4>}
          <ul className="grid gap-1">{materials.map(row)}</ul>
        </section>;
      })}
      {preview && <FileAttachmentPreview attachment={preview} open onOpenChange={(open) => { if (!open) setPreview(null); }} />}
    </section>
  );
}

export function OutcomeOutputFileActions({ outcomeId, output }: { outcomeId: string; output: OutcomeOutputView }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<AssetRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const file = output.fileMeta ?? output.assetRef ?? null;
  const archive = deriveLibrarySystemTags({ fileName: file?.fileName ?? output.title, mimeType: file?.mimeType }).includes("sys:archive");
  const canPreview = !archive && (output.assetRef || (file && file.byteSize <= attachmentLimitForName(file.fileName)));
  const download = () => downloadLibraryFile({
    assetRef: preview ?? output.assetRef ?? null,
    file: file ?? { fileName: output.title, mimeType: "application/octet-stream", byteSize: 0 },
    outputFileUrl: `/api/v0/outcomes/${encodeURIComponent(outcomeId)}/outputs/${encodeURIComponent(output.id)}/file`,
  });
  const open = async () => {
    setBusy(true);
    setError(false);
    try {
      setPreview(output.assetRef ?? (await api.library.materializeOutput(outcomeId, output.id)).assetRef);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canPreview && <OutcomeButton variant="ghost" disabled={busy} onClick={() => void open()}>{t("Preview material")}</OutcomeButton>}
      <OutcomeButton variant="ghost" onClick={() => { setError(false); void download().catch(() => setError(true)); }}>{t("Download file")}</OutcomeButton>
      {error && <p role="alert">{t("Could not open material.")}</p>}
      {preview && <FileAttachmentPreview attachment={preview} open onOpenChange={(next) => { if (!next) setPreview(null); }} />}
    </div>
  );
}
