import type { BotMemoryCurationView } from "@outcomego/contracts";
import { MEMORY_CURATION_TIME_PATTERN } from "@outcomego/contracts/memory-curation-limits";
import { Play, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../client/outcomego-api";
import { useI18n } from "../../lib/i18n";
import { subscribeMemoryRefresh } from "../../lib/memory-events";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

const formatShortDateTime = (timestamp: number, timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString().slice(5, 16).replace("T", " ");
  }
};

export function MemoryCurationCard({ botId }: { botId: string }) {
  const { t } = useI18n();
  const [curation, setCuration] = useState<BotMemoryCurationView | null>(null);
  const [timeDraft, setTimeDraft] = useState("03:00");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"save" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const next = await api.botMemoryCuration(botId);
        if (!active) return;
        setCuration(next);
        setTimeDraft(next.time);
        setError(null);
      } catch {
        if (!active) return;
        setError(t("Could not load daily memory curation settings."));
      } finally {
        if (active) setLoading(false);
      }
    };
    setLoading(true);
    setCuration(null);
    setError(null);
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeMemoryRefresh((id) => {
      if (id !== null && id !== botId) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 50);
    });
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [botId, t]);

  const save = async (patch: { enabled?: boolean; time?: string }) => {
    if (busy) return;
    setBusy("save");
    setError(null);
    try {
      const updated = await api.updateBotMemoryCuration(botId, patch);
      setCuration(updated);
      setTimeDraft(updated.time);
    } catch {
      setError(t("Could not save daily memory curation settings."));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async () => {
    if (busy) return;
    setBusy("run");
    setError(null);
    try {
      const result = await api.runBotMemoryCuration(botId);
      setCuration(result.curation);
      setTimeDraft(result.curation.time);
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
      setError(
        status === 409
          ? t("Memory curation is already running.")
          : t("Could not start memory curation. Try again.")
      );
    } finally {
      setBusy(null);
    }
  };

  const handleTimeChange = (value: string) => {
    setTimeDraft(value);
    if (!curation || !MEMORY_CURATION_TIME_PATTERN.test(value) || value === curation.time) return;
    void save({ time: value });
  };

  const running =
    busy === "run" ||
    Boolean(curation?.activeRunId) ||
    curation?.lastStatus === "queued" ||
    curation?.lastStatus === "running";

  const statusText = (() => {
    if (loading) return t("Loading daily curation settings…");
    if (!curation) return null;
    if (running) return t("Memory curation is running…");
    if (curation.lastStatus === "completed" && curation.lastRunAt) {
      return t("Last run: {time} · Completed", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) });
    }
    if (curation.lastStatus === "partial" && curation.lastRunAt) {
      return t("Last run: {time} · Reached per-run limit (can continue)", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) });
    }
    if (curation.lastStatus === "skipped" && curation.lastRunAt) {
      return curation.lastSkipReason === "no_memory_changes"
        ? t("Last run: {time} · Skipped (no changes)", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) })
        : t("Last run: {time} · Skipped", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) });
    }
    if (curation.lastStatus === "failed" && curation.lastRunAt) {
      return t("Last run: {time} · Failed", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) });
    }
    if (curation.lastStatus === "cancelled" && curation.lastRunAt) {
      return t("Last run: {time} · Cancelled", { time: formatShortDateTime(curation.lastRunAt, curation.timeZone) });
    }
    if (curation.enabled) {
      return t("Runs daily at {time} ({timeZone})", { time: curation.time, timeZone: curation.timeZone });
    }
    return t("Daily memory curation is off.");
  })();

  return (
    <section
      aria-label={t("Daily memory curation")}
      className="flex shrink-0 flex-col gap-2 rounded-xl bg-subtle px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-foreground">
          <Sparkles className="size-3.5 shrink-0 text-foreground-secondary" />
          <span className="truncate">{t("Daily memory curation")}</span>
        </div>
        <Switch
          aria-label={t("Enable daily memory curation")}
          checked={curation?.enabled ?? true}
          disabled={loading || !curation || busy === "save"}
          onCheckedChange={(checked) => void save({ enabled: checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-[12px] text-foreground-secondary">
          <span>{t("Daily time")}</span>
          <input
            type="time"
            aria-label={t("Daily curation time")}
            value={timeDraft}
            disabled={loading || !curation || !curation.enabled || busy === "save"}
            onChange={(event) => handleTimeChange(event.target.value)}
            className="h-7 rounded-[7px] border border-foreground/10 bg-field px-2 text-[12px] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1 rounded-[7px] px-2.5 text-[12px] font-normal"
          disabled={loading || !curation || running || busy === "save"}
          onClick={() => void runNow()}
        >
          <Play className="size-3" />
          {running ? t("Curating…") : t("Curate now")}
        </Button>
      </div>
      {statusText && (
        <p className="truncate text-[11px] leading-4 text-foreground-secondary" title={statusText}>
          {statusText}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] leading-4 text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
