import { LIBRARY_SORTS, type LibraryEntryBotView, type LibrarySort, type LibraryScope, type LibraryTagFacetView, type LibrarySystemTagKey } from "@outcomego/contracts/library-view";
import { ArrowDownWideNarrow, Check, ChevronDown, Eye, EyeOff, Grid2X2, List, Search } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { useMemo, useState } from "react";
import { useI18n } from "../../../../lib/i18n";
import { Button } from "../../../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../../ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/popover";

export function libraryTagLabel(key: string, t: (source: string) => string) {
  const labels: Record<LibrarySystemTagKey, string> = {
    "sys:doc": t("Documents"),
    "sys:slides": t("Slides"),
    "sys:sheet": t("Spreadsheets"),
    "sys:image": t("Images"),
    "sys:site_code": t("Sites and code"),
    "sys:media": t("Audio and video"),
    "sys:archive": t("Archives"),
    "sys:deliverable": t("Deliverables"),
    "sys:linked": t("Linked outcomes"),
  };
  return labels[key as LibrarySystemTagKey] ?? `#${key}`;
}

export function LibraryToolbar({
  scope,
  query,
  facets,
  selectedTags,
  bots,
  botId,
  hiddenBotIds,
  sort,
  viewMode,
  onQueryChange,
  onTagToggle,
  onClearFilters,
  onBotChange,
  onToggleHiddenBot,
  onShowAllBots,
  onSortChange,
  onViewModeChange,
}: {
  scope: LibraryScope;
  query: string;
  facets: readonly LibraryTagFacetView[];
  selectedTags: readonly string[];
  bots: readonly LibraryEntryBotView[];
  botId: string;
  hiddenBotIds: readonly string[];
  sort: LibrarySort;
  viewMode: "list" | "grid";
  onQueryChange: (value: string) => void;
  onTagToggle: (tag: string) => void;
  onClearFilters: () => void;
  onBotChange: (botId: string) => void;
  onToggleHiddenBot: (botId: string) => void;
  onShowAllBots: () => void;
  onSortChange: (sort: LibrarySort) => void;
  onViewModeChange: (mode: "list" | "grid") => void;
}) {
  const { t } = useI18n();
  const [tagQuery, setTagQuery] = useState("");
  const [botMenuOpen, setBotMenuOpen] = useState(false);
  const hiddenSet = useMemo(() => new Set(hiddenBotIds), [hiddenBotIds]);
  const hiddenCount = hiddenBotIds.length;
  const activeBot = useMemo(() => bots.find((bot) => bot.id === botId), [bots, botId]);
  const botFilterLabel = activeBot ? activeBot.name : t("All Bots");
  const labels: Record<LibraryScope, string> = {
    all: t("All"),
    notes: t("Notes"),
    user_sent: t("My sent"),
    bot_sent: t("Bot sent"),
    trash: t("Trash"),
  };
  const sortLabels: Record<LibrarySort, string> = {
    recent: t("Recently updated"),
    created: t("Created"),
    opened: t("Recently opened"),
  };
  const visibleFacets = useMemo(() => {
    const selected = selectedTags.map((key) => facets.find((facet) => facet.key === key) ??
      { key, kind: key.startsWith("sys:") ? "system" : "custom", count: 0 });
    const available = facets.filter(
      (facet) => !selectedTags.includes(facet.key) && facet.count > 0
    );
    return [...selected, ...available.slice(0, Math.max(0, 8 - selected.length))];
  }, [facets, selectedTags]);
  const hiddenFacets = facets.filter((facet) => facet.count > 0 && !visibleFacets.some((visible) => visible.key === facet.key));
  return (
    <header className="library-toolbar">
      <div className="library-toolbar-main">
        <div className="library-toolbar-title">
          <h2>{labels[scope]}</h2>
          <span className="library-toolbar-count">{t("Document Library")}</span>
        </div>
        <label className="library-search">
          <Search className="size-4" />
          <span className="sr-only">{t("Search materials")}</span>
          <input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder={t("Search materials")} />
        </label>
      </div>
      <div className="library-filter-row">
        <button type="button" className={`library-tag-pill ${selectedTags.length === 0 ? "is-selected" : ""}`} aria-pressed={selectedTags.length === 0} onClick={onClearFilters}>
          {t("Any")}
        </button>
        {visibleFacets.map((facet) => (
          <button key={facet.key} type="button" className={`library-tag-pill ${selectedTags.includes(facet.key) ? "is-selected" : ""}`} aria-pressed={selectedTags.includes(facet.key)} onClick={() => onTagToggle(facet.key)}>
            {libraryTagLabel(facet.key, t)}
            <span>{facet.count}</span>
          </button>
        ))}
        {hiddenFacets.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="library-filter-more">{t("More tags")} <ChevronDown className="size-3.5" /></button>
            </PopoverTrigger>
            <PopoverContent align="start" className="library-more-tags">
              <input value={tagQuery} onChange={(event) => setTagQuery(event.target.value)} placeholder={t("Search tags")} />
              {hiddenFacets.filter((facet) => libraryTagLabel(facet.key, t).toLocaleLowerCase().includes(tagQuery.toLocaleLowerCase())).map((facet) => (
                <button key={facet.key} type="button" className="library-more-tag-item" onClick={() => onTagToggle(facet.key)}>
                  {selectedTags.includes(facet.key) && <Check className="size-3.5" />}
                  <span>{libraryTagLabel(facet.key, t)}</span>
                  <span>{facet.count}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
        <span className="library-filter-spacer" />
        <Popover open={botMenuOpen} onOpenChange={setBotMenuOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("Bot filter")}
              className={`library-bot-filter-trigger ${botId ? "is-active" : ""}`}
            >
              <span className="truncate">{botFilterLabel}</span>
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={12} className="library-bot-filter-popover">
            <div className="library-bot-filter-row">
              <button
                type="button"
                className={`library-bot-filter-option ${botId === "" ? "is-selected" : ""}`}
                onClick={() => {
                  onBotChange("");
                  setBotMenuOpen(false);
                }}
              >
                <span className="library-bot-filter-check" aria-hidden="true">
                  {botId === "" && <Check className="size-3.5" />}
                </span>
                <span className="truncate">{t("All Bots")}</span>
              </button>
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="library-bot-show-all"
                  onClick={onShowAllBots}
                >
                  {t("Show all bots")}
                </button>
              )}
            </div>
            {bots.length > 0 && <div className="library-bot-filter-divider" role="separator" />}
            <div className="library-bot-filter-list">
              {bots.map((bot) => {
                const isSelected = botId === bot.id;
                const isHidden = hiddenSet.has(bot.id);
                const toggleLabel = isHidden
                  ? t("Show {bot} attachments", { bot: bot.name })
                  : t("Hide {bot} attachments", { bot: bot.name });
                return (
                  <div key={bot.id} className={`library-bot-filter-row ${isHidden ? "is-hidden" : ""}`}>
                    <button
                      type="button"
                      className={`library-bot-filter-option ${isSelected ? "is-selected" : ""}`}
                      onClick={() => {
                        onBotChange(bot.id);
                        setBotMenuOpen(false);
                      }}
                    >
                      <span className="library-bot-filter-check" aria-hidden="true">
                        {isSelected && <Check className="size-3.5" />}
                      </span>
                      <span className="truncate">{bot.name}</span>
                    </button>
                    <button
                      type="button"
                      className={`library-bot-hide-toggle ${isHidden ? "is-hidden" : ""}`}
                      aria-pressed={isHidden}
                      aria-label={toggleLabel}
                      title={toggleLabel}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleHiddenBot(bot.id);
                      }}
                    >
                      {isHidden ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
                    </button>
                  </div>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("Sort by")} title={`${t("Sort by")} · ${sortLabels[sort]}`} className="shrink-0 data-[state=open]:bg-selected">
              <ArrowDownWideNarrow className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={12} className="min-w-44">
            <DropdownMenuPrimitive.Label className="px-2 py-1 text-xs text-foreground-secondary">{t("Sort by")}</DropdownMenuPrimitive.Label>
            <DropdownMenuPrimitive.RadioGroup value={sort} onValueChange={(value) => onSortChange(value as LibrarySort)}>
              {LIBRARY_SORTS.map((value) => (
                <DropdownMenuPrimitive.RadioItem
                  key={value}
                  value={value}
                  className="grid min-h-8 cursor-pointer select-none grid-cols-[1rem_1fr] items-center gap-2 rounded-md px-2 py-1 text-sm outline-none data-[highlighted]:bg-accent data-[state=checked]:font-medium"
                >
                  <span className="grid size-4 place-items-center" aria-hidden="true">
                    <DropdownMenuPrimitive.ItemIndicator><Check className="size-3.5" /></DropdownMenuPrimitive.ItemIndicator>
                  </span>
                  <span>{sortLabels[value]}</span>
                </DropdownMenuPrimitive.RadioItem>
              ))}
            </DropdownMenuPrimitive.RadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="library-view-toggle" role="group" aria-label={t("View mode")}>
          <button type="button" aria-label={t("List view")} aria-pressed={viewMode === "list"} onClick={() => onViewModeChange("list")}><List className="size-4" /></button>
          <button type="button" aria-label={t("Grid view")} aria-pressed={viewMode === "grid"} onClick={() => onViewModeChange("grid")}><Grid2X2 className="size-4" /></button>
        </div>
      </div>
    </header>
  );
}
