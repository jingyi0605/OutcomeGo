import type { AssetRef } from "@outcomego/contracts";
import { OutcomeGoClientError } from "@outcomego/client-core";
import type { LibraryEntryBotView, LibraryEntryView, LibraryListResponse, LibraryScope, LibrarySort } from "@outcomego/contracts/library";
import type { OutcomeExecutionBot } from "../outcome-execution-card";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../../client/outcomego-api";
import { useAuthSession } from "../../../../hooks/use-auth-session";
import { accountPresentation } from "../../../../lib/account";
import { subscribeOutcomeListRefresh } from "../../../../lib/outcome-events";
import { useI18n } from "../../../../lib/i18n";
import { formatAttachmentSize } from "../../attachment-visuals";
import { FileAttachmentPreview } from "../../file-attachment";
import { LibraryGridView } from "./library-grid-view";
import { LibraryListView } from "./library-list-view";
import { LibrarySidebar } from "./library-sidebar";
import { LibraryTagPopover } from "./library-tag-popover";
import { LibraryToolbar } from "./library-toolbar";
import { LibraryLinkDialog } from "./library-link-dialog";
import { Button } from "../../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../../ui/dialog";
import { downloadLibraryFile, isLibraryArchive, materializeLibraryAsset } from "./library-file-actions";
import type { LibraryAction } from "./library-entry-actions";
import "./library.css";

const readPreference = (key: string, fallback: string): string => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
};

const writePreference = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* Preferences are optional. */ }
};

type LoadMode = "first" | "refresh" | "more";

export interface LibraryWorkspaceProps {
  bots: readonly OutcomeExecutionBot[];
  initialScope?: LibraryScope;
  refreshVersion: number;
  onBusyChange?: (busy: boolean) => void;
  onOpenOutcome: (outcomeId: string) => void;
  onOpenChannel?: (channelId: string, messageId?: string) => void;
  onStartGo: (attachments?: readonly AssetRef[]) => void;
}

export function LibraryWorkspace({
  bots,
  initialScope = "all",
  refreshVersion,
  onBusyChange,
  onOpenOutcome,
  onOpenChannel,
  onStartGo,
}: LibraryWorkspaceProps) {
  const { t } = useI18n();
  const auth = useAuthSession();
  const account = accountPresentation(auth.user, auth.mode);
  const [scope, setScope] = useState<LibraryScope>(initialScope);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [botId, setBotId] = useState("");
  const [hiddenBotIds, setHiddenBotIds] = useState<string[]>([]);
  const [sort, setSort] = useState<LibrarySort>("recent");
  const [viewMode, setViewMode] = useState<"list" | "grid">(
    readPreference("outcomego.library.viewMode", "list") === "grid" ? "grid" : "list"
  );
  const [collapsed, setCollapsed] = useState(readPreference("outcomego.library.sidebarCollapsed", "0") === "1");
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 839px)").matches);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [recentItems, setRecentItems] = useState<LibraryEntryView[]>([]);
  const [page, setPage] = useState<LibraryListResponse | null>(null);
  const [scopeCounts, setScopeCounts] = useState<LibraryListResponse["scopeCounts"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedLoad, setFailedLoad] = useState<LoadMode | null>(null);
  const [previewAsset, setPreviewAsset] = useState<LibraryEntryView["assetRef"]>(null);
  const [downloadOnly, setDownloadOnly] = useState<LibraryEntryView | null>(null);
  const [deleting, setDeleting] = useState<LibraryEntryView | null>(null);
  const [actionError, setActionError] = useState(false);
  const [tagEntry, setTagEntry] = useState<LibraryEntryView | null>(null);
  const [linkEntry, setLinkEntry] = useState<LibraryEntryView | null>(null);
  const requestSequence = useRef(0);
  const recentSequence = useRef(0);
  const preferencesSequence = useRef(0);
  const preferencesInFlight = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const botIdRef = useRef(botId);
  botIdRef.current = botId;
  const hiddenBotIdsRef = useRef(hiddenBotIds);
  hiddenBotIdsRef.current = hiddenBotIds;
  const load = useCallback(async (mode: LoadMode = "refresh") => {
    if (!api.library) {
      setLoading(false);
      return;
    }
    const sequence = ++requestSequence.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const current = pageRef.current;
    let cursor = mode === "more" ? current?.nextCursor ?? undefined : undefined;
    setLoading(true);
    setFailedLoad(null);
    onBusyChange?.(true);
    try {
      const options = {
        scope,
        q: debouncedQuery || undefined,
        tags: selectedTags,
        botId: botId || undefined,
        sort,
        limit: mode === "refresh" ? Math.min(100, Math.max(40, current?.items.length ?? 0)) : 40,
        signal: controller.signal,
      };
      let result: LibraryListResponse;
      let append = mode === "more";
      try {
        result = await api.library.list({ ...options, cursor });
        while (mode === "refresh" && result.nextCursor && result.items.length < (current?.items.length ?? 0) && !controller.signal.aborted) {
          cursor = result.nextCursor;
          const next = await api.library.list({ ...options, cursor });
          result = { ...next, items: [...result.items, ...next.items] };
        }
      } catch (cause) {
        if (!cursor || !(cause instanceof OutcomeGoClientError) || cause.code !== "invalid_library_cursor") throw cause;
        result = await api.library.list(options);
        append = false;
      }
      if (sequence !== requestSequence.current) return;
      if (result.hiddenBotIds !== undefined && preferencesInFlight.current === 0) {
        setHiddenBotIds(result.hiddenBotIds);
      }
      setScopeCounts(result.scopeCounts);
      setPage(append && current ? {
        ...result, items: [...new Map([...current.items, ...result.items].map((item) => [item.id, item])).values()],
      } : result);
    } catch {
      if (sequence === requestSequence.current) setFailedLoad(mode);
    } finally {
      if (sequence === requestSequence.current) {
        setLoading(false);
        onBusyChange?.(false);
      }
    }
  }, [botId, debouncedQuery, onBusyChange, scope, selectedTags, sort]);

  const loadRecent = useCallback(async () => {
    if (!api.library) return;
    const sequence = ++recentSequence.current;
    try {
      const result = await api.library.recent({ limit: 15 });
      if (sequence === recentSequence.current) setRecentItems(result.items);
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    setPage(null);
    void load("first");
  }, [load]);
  const refresh = useRef(() => {});
  refresh.current = () => { void load(); void loadRecent(); };
  const lastRefreshVersion = useRef(refreshVersion);
  useEffect(() => {
    if (refreshVersion !== lastRefreshVersion.current) refresh.current();
    lastRefreshVersion.current = refreshVersion;
  }, [refreshVersion]);
  useEffect(() => setScope(initialScope), [initialScope]);
  useEffect(() => {
    const refreshVisible = () => { if (document.visibilityState !== "hidden") refresh.current(); };
    const unsubscribe = subscribeOutcomeListRefresh(() => refresh.current());
    window.addEventListener("focus", refreshVisible);
    const timer = window.setInterval(refreshVisible, 30_000);
    void loadRecent();
    return () => {
      ++requestSequence.current;
      ++recentSequence.current;
      inFlight.current?.abort();
      unsubscribe();
      window.removeEventListener("focus", refreshVisible);
      window.clearInterval(timer);
      onBusyChange?.(false);
    };
  }, [loadRecent, onBusyChange]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 839px)");
    const update = () => { setNarrow(media.matches); setDrawerOpen(false); };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const entryBots = useMemo(() => {
    const byId = new Map<string, LibraryEntryBotView>();
    for (const bot of bots)
      byId.set(bot.id, {
        id: bot.id,
        name: bot.name,
        avatarColor: bot.color ?? "",
        hasAvatar: bot.hasAvatar ?? false,
        updatedAt: bot.updatedAt ?? "",
      });
    for (const entry of page?.items ?? []) if (entry.bot) byId.set(entry.bot.id, entry.bot);
    return [...byId.values()];
  }, [bots, page?.items]);
  const clearFilters = () => { setSelectedTags([]); setQuery(""); setBotId(""); };
  const persistHiddenBots = useCallback(async (next: string[], unselectBotId?: string) => {
    if (!api.library?.updatePreferences) return;
    const previous = hiddenBotIdsRef.current;
    const sequence = ++preferencesSequence.current;
    preferencesInFlight.current++;
    setActionError(false);
    setHiddenBotIds(next);
    try {
      const saved = await api.library.updatePreferences({ hiddenBotIds: next });
      if (sequence !== preferencesSequence.current) return;
      setHiddenBotIds(saved.hiddenBotIds);
      if (unselectBotId && botIdRef.current === unselectBotId) {
        setBotId("");
      } else {
        refresh.current();
      }
    } catch {
      if (sequence !== preferencesSequence.current) return;
      setHiddenBotIds(previous);
      setActionError(true);
    } finally {
      preferencesInFlight.current--;
    }
  }, []);
  const toggleHiddenBot = useCallback((targetBotId: string) => {
    const current = hiddenBotIdsRef.current;
    const isHidden = current.includes(targetBotId);
    const next = isHidden
      ? current.filter((id) => id !== targetBotId)
      : [...current, targetBotId];
    void persistHiddenBots(next, isHidden ? undefined : targetBotId);
  }, [persistHiddenBots]);
  const showAllBots = useCallback(() => {
    if (hiddenBotIdsRef.current.length === 0) return;
    void persistHiddenBots([]);
  }, [persistHiddenBots]);
  const handleAction = async (
    entry: LibraryEntryView,
    action: LibraryAction
  ) => {
    setActionError(false);
    try {
      if (action === "preview") {
        if (isLibraryArchive(entry)) {
          await downloadLibraryFile(entry);
          return;
        }
        if (entry.kind === "note" && entry.outcomeId) {
          onOpenOutcome(entry.outcomeId);
        } else {
          const attachment = await materializeLibraryAsset(entry);
          if (!attachment) {
            if (entry.outputFileUrl) setDownloadOnly(entry);
            return;
          }
          setPreviewAsset(attachment);
        }
        if (!entry.trashedAt) {
          await api.library.markOpened(entry.id);
          void loadRecent();
          if (sort === "opened") void load();
        }
      } else if (action === "download") {
        await downloadLibraryFile(entry);
      } else if (action === "source") {
        if (entry.channelAvailable && entry.channelId) onOpenChannel?.(entry.channelId, entry.channelMessageId ?? undefined);
      } else if (action === "tags") {
        if (!entry.trashedAt) setTagEntry(entry);
      } else if (action === "link") {
        if (!entry.trashedAt) setLinkEntry(entry);
      } else if (action === "go") {
        const attachment = await materializeLibraryAsset(entry);
        if (attachment) onStartGo([attachment]);
      } else if (action === "pin") {
        await api.library.setPinned(entry.id, !entry.pinnedAt);
        void load();
      } else if (action === "trash") {
        await api.library.trashEntry(entry.id, { expectedRevision: entry.outcomeRevision ?? undefined, clientRequestId: crypto.randomUUID() });
        refresh.current();
      } else if (action === "restore") {
        await api.library.restoreEntry(entry.id, { expectedRevision: entry.outcomeRevision ?? undefined, clientRequestId: crypto.randomUUID() });
        refresh.current();
      } else if (action === "delete" && entry.canDeletePermanently) {
        setDeleting(entry);
      }
    } catch {
      setActionError(true);
    }
  };
  const openEntry = (entry: LibraryEntryView) => {
    void handleAction(entry, entry.kind === "note" || entry.assetRef || entry.canMaterialize || entry.outputFileUrl ? "preview" : "source");
  };
  const newNote = () => onStartGo();
  const changeScope = (next: LibraryScope) => {
    setDrawerOpen(false);
    if (next === scope) return;
    setScope(next);
    setSelectedTags([]);
  };
  const sidebarCollapsed = narrow ? !drawerOpen : collapsed;
  const hasFilters = Boolean(query || selectedTags.length || botId);
  const EntryView = viewMode === "list" ? LibraryListView : LibraryGridView;
  return (
    <div className="library-workspace" data-materials-workspace="">
      <LibrarySidebar scope={scope} scopeCounts={scopeCounts} recentItems={recentItems} recentExpanded={recentExpanded} collapsed={sidebarCollapsed} onNewNote={newNote} onScopeChange={changeScope} onRecentExpandedChange={setRecentExpanded} onOpenRecent={openEntry} onToggle={() => { if (narrow) { setDrawerOpen(!drawerOpen); return; } const next = !collapsed; setCollapsed(next); writePreference("outcomego.library.sidebarCollapsed", next ? "1" : "0"); }} />
      <main className="library-main">
        <LibraryToolbar scope={scope} query={query} facets={page?.facets ?? []} selectedTags={selectedTags} bots={entryBots} botId={botId} hiddenBotIds={hiddenBotIds} sort={sort} viewMode={viewMode} onQueryChange={setQuery} onTagToggle={(tag) => setSelectedTags((current) => current.includes(tag) ? current.filter((value) => value !== tag) : [...current, tag])} onClearFilters={() => setSelectedTags([])} onBotChange={setBotId} onToggleHiddenBot={toggleHiddenBot} onShowAllBots={showAllBots} onSortChange={setSort} onViewModeChange={(mode) => { setViewMode(mode); writePreference("outcomego.library.viewMode", mode); }} />
        <div className="library-results-scroll">
          {loading && !page && <p className="library-state" role="status">{t("Loading materials…")}</p>}
          {failedLoad && <div className="library-state" role="alert"><p>{t("Could not load materials.")}</p><button type="button" onClick={() => void load(failedLoad)}>{t("Retry")}</button></div>}
          {actionError && <p role="alert">{t("Could not update material.")}</p>}
          {!loading && !failedLoad && page?.items.length === 0 && <div className="library-state">
            <p>{hasFilters ? t("No matching materials") : scope === "trash" ? t("Recycle bin is empty.") : t("No materials yet.")}</p>
            {hasFilters && <button type="button" onClick={clearFilters}>{t("Clear filters")}</button>}
          </div>}
          {page && page.items.length > 0 && (
            <EntryView entries={page.items} bots={bots} account={account} onOpen={openEntry} onOpenOutcome={onOpenOutcome} onOpenEntry={openEntry} onAction={(entry, action) => void handleAction(entry, action)} />
          )}
          {page?.nextCursor && <button type="button" className="library-load-more" disabled={loading} onClick={() => void load("more")}>{t(loading ? "Loading…" : "Load more")}</button>}
        </div>
      </main>
      {tagEntry && !tagEntry.trashedAt && <LibraryTagPopover entry={tagEntry} onClose={() => setTagEntry(null)} onSave={async (tags) => { await api.library.updateTags(tagEntry.id, { tags, expectedRevision: tagEntry.outcomeRevision ?? undefined, clientRequestId: crypto.randomUUID() }); setTagEntry(null); void load(); }} />}
      <LibraryLinkDialog entry={linkEntry} open={linkEntry !== null} onOpenChange={(open) => { if (!open) setLinkEntry(null); }} onChanged={() => { setLinkEntry(null); void load(); }} />
      {previewAsset && <FileAttachmentPreview attachment={previewAsset} open onOpenChange={(open) => { if (!open) setPreviewAsset(null); }} />}
      <Dialog open={downloadOnly !== null} onOpenChange={(open) => { if (!open) setDownloadOnly(null); }}>
        <DialogContent>
          <DialogTitle>{downloadOnly?.title}</DialogTitle>
          <DialogDescription>{t("This file is too large to preview here. Download it to open it in full.")}</DialogDescription>
          {downloadOnly?.file && <p className="text-sm text-foreground-secondary">
            {formatAttachmentSize(downloadOnly.file.byteSize)} · {downloadOnly.file.mimeType}
          </p>}
          {downloadOnly && <Button onClick={() => void handleAction(downloadOnly, "download")}>{t("Download file")}</Button>}
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <DialogContent>
          <DialogTitle>{t("Delete permanently")}</DialogTitle>
          <DialogDescription>{t("Delete this uploaded material permanently?")}</DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleting(null)}>{t("Cancel")}</Button>
            <Button variant="destructive" onClick={() => {
              if (!deleting) return;
              void api.library.deletePermanently(deleting.id).then(() => {
                setDeleting(null);
                refresh.current();
              }).catch(() => { setDeleting(null); setActionError(true); });
            }}>{t("Delete permanently")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
