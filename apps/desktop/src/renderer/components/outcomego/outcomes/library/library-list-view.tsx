import type { LibraryEntryView } from "@outcomego/contracts/library";
import { Pin } from "lucide-react";
import type { AccountPresentation } from "../../../../lib/account";
import { useI18n } from "../../../../lib/i18n";
import { activityAge } from "../dashboard/activity-state";
import { ExecutionAvatar } from "../execution-avatar";
import type { OutcomeExecutionBot } from "../outcome-execution-card";
import { formatAttachmentSize } from "../../attachment-visuals";
import { LibraryEntryActions, type LibraryAction } from "./library-entry-actions";
import { LibraryFileIcon } from "./library-file-icon";
import { LibraryNoteIndexPopover } from "./library-note-index-popover";

export interface LibraryEntryViewProps {
  entries: readonly LibraryEntryView[];
  bots: readonly OutcomeExecutionBot[];
  account: Pick<AccountPresentation, "name" | "initials">;
  onOpen: (entry: LibraryEntryView) => void;
  onAction?: (entry: LibraryEntryView, action: LibraryAction) => void;
  onOpenOutcome?: (outcomeId: string) => void;
  onOpenEntry?: (entry: LibraryEntryView) => void;
}

export function LibraryEntryHeading({ entry }: { entry: LibraryEntryView }) {
  const { t, locale } = useI18n();
  const { tags } = entry;
  return (
    <span className="library-entry-heading">
      <strong className="truncate" title={entry.title}>{entry.title}</strong>
      <span className="library-entry-metadata">
        <span className="library-file-details">
          <time dateTime={entry.updatedAt}>{activityAge(entry.updatedAt, Date.now(), locale)}</time>
          {entry.file && <>
            <span aria-hidden="true">·</span>
            <span>{formatAttachmentSize(entry.file.byteSize)}</span>
          </>}
        </span>
        {entry.pinnedAt && <Pin className="size-3.5" aria-label={t("Pinned")} />}
        {tags.slice(0, 2).map((tag) => <span className="library-list-tag" key={tag} title={`#${tag}`}>#{tag}</span>)}
        {tags.length > 2 && <span className="library-list-tag" title={tags.slice(2).map((tag) => `#${tag}`).join(" · ")}>+{tags.length - 2}</span>}
      </span>
    </span>
  );
}

export function LibraryEntryControls({ entry, bots, account, onAction, onOpenOutcome, onOpenEntry }: {
  entry: LibraryEntryView;
} & Omit<LibraryEntryViewProps, "entries" | "onOpen">) {
  const { t } = useI18n();
  const bot = entry.origin === "bot" ? entry.bot : null;
  const snapshot = bot && bots.find((candidate) => candidate.id === bot.id);
  const owner = entry.origin === "user" ? account.name : (bot?.name ?? t("Bot"));
  const initials = entry.origin === "user" ? account.initials : owner.slice(0, 1);
  return (
    <div className="library-entry-controls">
      <LibraryNoteIndexPopover
        entry={entry}
        onOpenOutcome={onOpenOutcome}
        onOpenEntry={onOpenEntry}
        onDownload={onAction && ((item) => onAction(item, "download"))}
      />
      <span className="library-owner" title={owner}>
        <span className="truncate">{owner}</span>
        <span className="library-owner-avatar" aria-hidden="true">
          {bot ? <ExecutionAvatar bot={{ ...bot, color: snapshot?.color ?? bot.avatarColor, icon: snapshot?.icon ?? "bot" }} /> : (
            <span className="library-user-avatar">{initials}</span>
          )}
        </span>
      </span>
      {onAction && <LibraryEntryActions entry={entry} onAction={onAction} onOpenOutcome={onOpenOutcome} />}
    </div>
  );
}

export function LibraryListView({ entries, bots, account, onOpen, onAction, onOpenOutcome, onOpenEntry }: LibraryEntryViewProps) {
  return (
    <div className="library-list-view" role="list">
      {entries.map((entry) => (
        <div key={entry.id} className="library-list-row" role="listitem">
          <button type="button" className="library-list-open" onClick={() => onOpen(entry)}>
            <LibraryFileIcon entry={entry} />
            <LibraryEntryHeading entry={entry} />
          </button>
          <LibraryEntryControls entry={entry} bots={bots} account={account} onAction={onAction} onOpenOutcome={onOpenOutcome} onOpenEntry={onOpenEntry} />
        </div>
      ))}
    </div>
  );
}
