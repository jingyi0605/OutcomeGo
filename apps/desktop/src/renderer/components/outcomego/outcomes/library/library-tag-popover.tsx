import type { LibraryEntryView } from "@outcomego/contracts/library";
import { useState } from "react";
import { useI18n } from "../../../../lib/i18n";
import { Button } from "../../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/popover";
import { libraryTagLabel } from "./library-toolbar";

export function LibraryTagPopover({
  entry,
  onSave,
  onClose,
}: {
  entry: LibraryEntryView;
  onSave: (tags: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(entry.tags.join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(false);
    try {
      const tags = [...new Set(value.split("\n").map((tag) => tag.trim()).filter(Boolean))];
      if (tags.length > 50 || tags.some((tag) => tag.length > 40 || /^sys:/i.test(tag))) {
        setError(true);
        return;
      }
      await onSave(tags);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverTrigger asChild><button type="button" className="library-action-button">{t("Edit tags")}</button></PopoverTrigger>
      <PopoverContent align="end" className="library-tag-editor">
        <p className="text-xs text-foreground-secondary">{t("System tags are managed automatically.")}</p>
        {entry.systemTags.length > 0 && <div className="library-system-tags">{entry.systemTags.map((tag) => <span key={tag}>{libraryTagLabel(tag, t)}</span>)}</div>}
        <textarea aria-label={t("Tags")} value={value} onChange={(event) => setValue(event.target.value)} placeholder={t("One tag per line")} />
        {error && <p role="alert">{t("Could not update material tags.")}</p>}
        <Button size="sm" disabled={busy} onClick={() => void save()}>{t(busy ? "Saving…" : "Save tags")}</Button>
      </PopoverContent>
    </Popover>
  );
}
