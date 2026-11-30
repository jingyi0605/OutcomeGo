import { LibraryEntryControls, LibraryEntryHeading, type LibraryEntryViewProps } from "./library-list-view";
import { LibraryFileIcon } from "./library-file-icon";

export function LibraryGridView({ entries, bots, account, onOpen, onAction, onOpenOutcome, onOpenEntry }: LibraryEntryViewProps) {
  return (
    <div className="library-grid-view" role="list">
      {entries.map((entry) => (
        <div key={entry.id} className="library-grid-card" role="listitem">
          <button type="button" className="library-grid-open" onClick={() => onOpen(entry)}>
            <LibraryFileIcon entry={entry} size="lg" />
            <LibraryEntryHeading entry={entry} />
          </button>
          <LibraryEntryControls entry={entry} bots={bots} account={account} onAction={onAction} onOpenOutcome={onOpenOutcome} onOpenEntry={onOpenEntry} />
        </div>
      ))}
    </div>
  );
}
