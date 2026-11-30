import type { LibraryEntryView } from "@outcomego/contracts/library";
import type { LibraryScope } from "@outcomego/contracts/library";
import { Archive, FileText, FolderOpen, PanelLeftClose, PanelLeftOpen, Plus, Send, Trash2 } from "lucide-react";
import { useI18n } from "../../../../lib/i18n";
import { Button } from "../../../ui/button";
import { LibraryFileIcon } from "./library-file-icon";

export function LibrarySidebar({
  scope,
  scopeCounts,
  recentItems,
  recentExpanded,
  collapsed,
  onNewNote,
  onScopeChange,
  onRecentExpandedChange,
  onOpenRecent,
  onToggle,
}: {
  scope: LibraryScope;
  scopeCounts: Record<LibraryScope, number> | null;
  recentItems: readonly LibraryEntryView[];
  recentExpanded: boolean;
  collapsed: boolean;
  onNewNote: () => void;
  onScopeChange: (scope: LibraryScope) => void;
  onRecentExpandedChange: (expanded: boolean) => void;
  onOpenRecent: (entry: LibraryEntryView) => void;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const scopes: Array<{ id: LibraryScope; label: string; icon: typeof FolderOpen }> = [
    { id: "all", label: t("All"), icon: FolderOpen },
    { id: "notes", label: t("Notes"), icon: FileText },
    { id: "user_sent", label: t("My sent"), icon: Send },
    { id: "bot_sent", label: t("Bot sent"), icon: Archive },
  ];
  const visibleRecent = recentExpanded ? recentItems : recentItems.slice(0, 5);
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = collapsed ? t("Expand sidebar") : t("Collapse sidebar");
  return (
    <aside className={`library-sidebar ${collapsed ? "is-collapsed" : ""}`} aria-label={t("Document Library navigation")}>
      <Button className="library-new-note-button" size={collapsed ? "icon-sm" : "sm"} aria-label={t("New Note")} onClick={onNewNote}>
        <Plus className="size-4" aria-hidden="true" />
        {!collapsed && t("New Note")}
      </Button>
      <nav className="library-scope-list" aria-label={t("Material categories")}>
        {scopes.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className="library-scope-item"
            aria-current={scope === id ? "page" : undefined}
            title={collapsed ? label : undefined}
            onClick={() => onScopeChange(id)}
          >
            <Icon className="size-4" strokeWidth={1.7} />
            {!collapsed && <span>{label}</span>}
            {!collapsed && <span className="library-scope-count">{scopeCounts?.[id]}</span>}
          </button>
        ))}
      </nav>
      {!collapsed && (
        <section className="library-recent-section" aria-label={t("Recent")}>
          <div className="library-section-heading">
            <span>{t("Recent")}</span>
            {recentItems.length > 5 && (
              <button type="button" onClick={() => onRecentExpandedChange(!recentExpanded)}>
                {t(recentExpanded ? "Collapse" : "Expand")}
              </button>
            )}
          </div>
          {visibleRecent.length === 0 ? (
            <p className="library-sidebar-empty">{t("No recent materials")}</p>
          ) : (
            <div className="library-recent-list">
              {visibleRecent.map((entry) => (
                <button key={entry.id} type="button" className="library-recent-item" onClick={() => onOpenRecent(entry)}>
                  <LibraryFileIcon entry={entry} size="sm" />
                  <span className="truncate">{entry.title}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      <div className="library-sidebar-footer">
        <button type="button" className="library-sidebar-toggle" onClick={onToggle} aria-expanded={!collapsed} aria-label={toggleLabel} title={toggleLabel}>
          <ToggleIcon className="size-4" strokeWidth={1.7} aria-hidden="true" />
          {!collapsed && <span>{t("Collapse")}</span>}
        </button>
        <button
          type="button"
          className={`library-trash-item ${scope === "trash" ? "is-selected" : ""}`}
          aria-current={scope === "trash" ? "page" : undefined}
          title={collapsed ? t("Trash") : undefined}
          onClick={() => onScopeChange("trash")}
        >
          <Trash2 className="size-4" strokeWidth={1.7} />
          {!collapsed && <span>{t("Trash")}</span>}
        </button>
      </div>
    </aside>
  );
}
