import { RotateCcw, type LucideIcon } from "lucide-react";
import type { TimeItemKind } from "@outcomego/contracts/task-overview";
import { useI18n } from "../../../../lib/i18n";
import { defaultCalendarKinds } from "./calendar-dates";

type CalendarFiltersProps = {
  bots: ReadonlyArray<{ id: string; name: string }>;
  kindLabels: Record<TimeItemKind, string>;
  kindIcons: Record<TimeItemKind, LucideIcon>;
  selectedKinds: TimeItemKind[];
  selectedBot: string;
  mine: boolean;
  hasFilters: boolean;
  onToggleKind: (kind: TimeItemKind) => void;
  onSelectBot: (botId: string) => void;
  onSetMine: (mine: boolean) => void;
  onReset: () => void;
};

export default function CalendarFilters({
  bots, kindLabels, kindIcons, selectedKinds, selectedBot, mine, hasFilters,
  onToggleKind, onSelectBot, onSetMine, onReset,
}: CalendarFiltersProps) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">{t("Item types")}</span>
        {hasFilters && (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-[11px] text-foreground-secondary hover:text-foreground"
            onClick={onReset}
          >
            <RotateCcw className="size-3" />
            {t("Reset filters")}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {defaultCalendarKinds.map((kind) => {
          const Icon = kindIcons[kind];
          return (
            <button
              key={kind}
              type="button"
              className="outcome-calendar-filter-chip"
              data-cal-kind={kind}
              aria-pressed={selectedKinds.includes(kind)}
              onClick={() => onToggleKind(kind)}
            >
              <Icon aria-hidden="true" className="outcome-calendar-kind-icon size-3" strokeWidth={2} />
              <span>{t(kindLabels[kind])}</span>
            </button>
          );
        })}
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <label className="block space-y-1 text-[11px] font-medium text-foreground-secondary">
          <span>{t("Bot")}</span>
          <select
            aria-label={t("Bot")}
            className="outcome-control w-full"
            value={selectedBot}
            onChange={(event) => onSelectBot(event.target.value)}
          >
            <option value="">{t("All bots")}</option>
            {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-foreground">
          <input
            type="checkbox"
            className="accent-[var(--cal-accent)]"
            checked={mine}
            onChange={(event) => onSetMine(event.target.checked)}
          />
          <span>{t("Only mine")}</span>
        </label>
      </div>
    </>
  );
}
