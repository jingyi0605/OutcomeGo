import type { LibraryEntryView } from "@outcomego/contracts/library";
import { MoreHorizontal } from "lucide-react";
import { useI18n } from "../../../../lib/i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../../ui/dropdown-menu";
import { isLibraryArchive } from "./library-file-actions";

export type LibraryAction = "preview" | "download" | "pin" | "trash" | "restore" | "delete" | "tags" | "go" | "link" | "source";

export function LibraryEntryActions({ entry, onAction, onOpenOutcome }: {
  entry: LibraryEntryView;
  onAction: (entry: LibraryEntryView, action: LibraryAction) => void;
  onOpenOutcome?: (outcomeId: string) => void;
}) {
  const { t } = useI18n();
  const canDownload = Boolean(entry.assetRef || entry.outputFileUrl);
  const outcomes = [...new Map(entry.linkedOutcomes.filter((link) => link.relation !== "self" && link.relation !== "parent_note").map((link) => [link.id, link])).values()];
  const sourceNotes = [...new Map(entry.linkedOutcomes.filter((link) => link.relation === "parent_note").map((link) => [link.id, link])).values()];
  const linkedItems = (links: typeof outcomes, label: string) => {
    if (entry.kind !== "file" || !onOpenOutcome || links.length === 0) return null;
    const [first] = links;
    if (links.length === 1 && first)
      return <DropdownMenuItem onSelect={() => onOpenOutcome(first.id)}>{label}</DropdownMenuItem>;
    return <DropdownMenuSub>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {links.map((link) => <DropdownMenuItem key={link.id} onSelect={() => onOpenOutcome(link.id)}>{link.title}</DropdownMenuItem>)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>;
  };
  const item = (action: LibraryAction, label: string) =>
    <DropdownMenuItem onSelect={() => onAction(entry, action)}>{label}</DropdownMenuItem>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="library-row-menu" aria-label={t("More actions")}><MoreHorizontal className="size-4" /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {entry.kind === "note" && item("preview", t("Open material"))}
        {canDownload && !isLibraryArchive(entry) && item("preview", t("Preview material"))}
        {canDownload && item("download", t("Download file"))}
        {entry.channelAvailable && entry.channelId && item("source", t("Open source conversation"))}
        {linkedItems(outcomes, t("View linked outcomes"))}
        {linkedItems(sourceNotes, t("View source note"))}
        {entry.trashedAt ? (
          <>
            {entry.canRestore && item("restore", t("Restore"))}
            {entry.canDeletePermanently && item("delete", t("Delete permanently"))}
            {!entry.canDeletePermanently && <p className="max-w-60 px-2 py-1 text-xs text-foreground-secondary">{t("The original record is preserved.")}</p>}
          </>
        ) : (
          <>
            {(entry.assetRef || entry.canMaterialize) && item("go", t("Start Go"))}
            {item("link", t("Link material"))}
            {item("tags", t("Edit tags"))}
            {item("pin", entry.pinnedAt ? t("Unpin") : t("Pin"))}
            {item("trash", t("Move to trash"))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
