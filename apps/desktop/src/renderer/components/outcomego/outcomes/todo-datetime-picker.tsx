import { useMemo, type ReactNode } from "react";
import { useI18n } from "../../../lib/i18n";

export type TodoDatePreset = "tomorrow" | "day_after_tomorrow" | "weekend" | "next_week" | "next_month";

export const TODO_DATE_PRESETS: ReadonlyArray<{ key: TodoDatePreset; label: string }> = [
  { key: "tomorrow", label: "Tomorrow" },
  { key: "day_after_tomorrow", label: "Day after tomorrow" },
  { key: "weekend", label: "This weekend" },
  { key: "next_week", label: "Next week" },
  { key: "next_month", label: "Next month" },
];

const pad2 = (value: number) => String(value).padStart(2, "0");

export function toLocalDateTimeValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function parseLocalDateTimeValue(value: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} | null {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const maxDay = daysInMonth(year, month);
  if (day > maxDay) return null;
  return { year, month, day, hour, minute };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * Computes a local `YYYY-MM-DDTHH:mm` value for common quick presets.
 * - tomorrow: +1 day at defaultHour:00
 * - day_after_tomorrow: +2 days at defaultHour:00
 * - weekend: upcoming Saturday (or Sunday if Saturday past defaultHour, or next Saturday if Sunday past defaultHour)
 * - next_week: next Monday at defaultHour:00
 * - next_month: 1st day of next month at defaultHour:00
 */
export function resolveTodoDatePreset(
  preset: TodoDatePreset,
  now = new Date(),
  defaultHour = 9,
): string {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), defaultHour, 0, 0, 0);
  switch (preset) {
    case "tomorrow":
      target.setDate(target.getDate() + 1);
      return toLocalDateTimeValue(target);
    case "day_after_tomorrow":
      target.setDate(target.getDate() + 2);
      return toLocalDateTimeValue(target);
    case "weekend": {
      const day = now.getDay(); // 0=Sun, 6=Sat
      if (day >= 1 && day <= 5) {
        target.setDate(target.getDate() + (6 - day));
      } else if (day === 6) {
        if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
      } else {
        if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 6);
      }
      return toLocalDateTimeValue(target);
    }
    case "next_week": {
      const day = now.getDay();
      const offset = ((8 - day) % 7) || 7;
      target.setDate(target.getDate() + offset);
      return toLocalDateTimeValue(target);
    }
    case "next_month":
      return toLocalDateTimeValue(new Date(now.getFullYear(), now.getMonth() + 1, 1, defaultHour, 0, 0, 0));
  }
}

/**
 * Formats an ISO timestamp or local `YYYY-MM-DDTHH:mm` string in Chinese 24-hour format (`YYYY年MM月DD日 HH:mm`)
 * when locale is Chinese, or clean 24-hour `YYYY-MM-DD HH:mm` in English.
 */
export function formatTodoDateTime(
  value: string,
  locale: string,
  options?: { compact?: boolean; dateOnly?: boolean; timeOnly?: boolean; now?: Date },
): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const zh = locale.toLowerCase().startsWith("zh");
  const now = options?.now ?? new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (options?.timeOnly) return time;

  if (zh) {
    const datePart = options?.compact || options?.dateOnly
      ? sameYear
        ? `${month}月${day}日`
        : `${year}年${month}月${day}日`
      : `${year}年${month}月${day}日`;
    return options?.dateOnly ? datePart : `${datePart} ${time}`;
  }
  const datePart = options?.compact || options?.dateOnly
    ? sameYear
      ? `${month}/${day}`
      : `${year}-${month}-${day}`
    : `${year}-${month}-${day}`;
  return options?.dateOnly ? datePart : `${datePart} ${time}`;
}

export function TodoDateTimePicker({
  label,
  ariaLabel,
  value,
  onChange,
  disabled = false,
  defaultHour = 9,
  clearable = true,
  showPresets = true,
  hideHeader = false,
  action,
}: {
  label: string;
  ariaLabel?: string;
  /** Local datetime string `YYYY-MM-DDTHH:mm` or empty string when unset. */
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  defaultHour?: number;
  clearable?: boolean;
  showPresets?: boolean;
  hideHeader?: boolean;
  action?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const zh = locale.toLowerCase().startsWith("zh");
  const now = new Date();
  const parsed = parseLocalDateTimeValue(value);

  // Default year and month to current year/month so the user only needs to adjust day & time.
  const year = parsed?.year ?? now.getFullYear();
  const month = parsed?.month ?? now.getMonth() + 1;
  const maxDay = daysInMonth(year, month);
  const day = parsed ? Math.min(parsed.day, maxDay) : Math.min(now.getDate(), maxDay);
  const hour = parsed?.hour ?? defaultHour;
  const minute = parsed?.minute ?? 0;

  const yearOptions = useMemo(() => {
    const currentYear = now.getFullYear();
    const years = new Set<number>();
    for (let y = currentYear - 1; y <= currentYear + 5; y += 1) years.add(y);
    years.add(year);
    return [...years].sort((a, b) => a - b);
  }, [year]);

  const monthOptions = useMemo(() => Array.from({ length: 12 }, (_, i) => i + 1), []);
  const dayOptions = useMemo(() => Array.from({ length: maxDay }, (_, i) => i + 1), [maxDay]);
  const hourOptions = useMemo(() => Array.from({ length: 24 }, (_, i) => i), []);
  const minuteOptions = useMemo(() => Array.from({ length: 60 }, (_, i) => i), []);

  function updatePart(patch: Partial<{ year: number; month: number; day: number; hour: number; minute: number }>) {
    const nextYear = patch.year ?? year;
    const nextMonth = patch.month ?? month;
    const nextMaxDay = daysInMonth(nextYear, nextMonth);
    const nextDay = Math.min(patch.day ?? day, nextMaxDay);
    const nextHour = patch.hour ?? hour;
    const nextMinute = patch.minute ?? minute;
    onChange(`${nextYear}-${pad2(nextMonth)}-${pad2(nextDay)}T${pad2(nextHour)}:${pad2(nextMinute)}`);
  }

  const presetValues = useMemo(
    () =>
      TODO_DATE_PRESETS.map((preset) => ({
        ...preset,
        value: resolveTodoDatePreset(preset.key, now, defaultHour),
      })),
    [defaultHour, now.getFullYear(), now.getMonth(), now.getDate(), now.getHours()],
  );

  const groupLabel = ariaLabel ?? label;

  return (
    <div className="outcome-dt-picker" role="group" aria-label={groupLabel}>
      {!hideHeader && (
        <div className="outcome-dt-head">
          <span className="outcome-dt-label">{label}</span>
          <span className="outcome-dt-preview" data-empty={!value || undefined}>
            {value ? formatTodoDateTime(value, locale) : t("Not set")}
          </span>
          {clearable && value && (
            <button
              type="button"
              data-dash=""
              className="outcome-dt-clear"
              disabled={disabled}
              onClick={() => onChange("")}
            >
              {t("Clear")}
            </button>
          )}
        </div>
      )}
      <div className="outcome-dt-controls">
        {showPresets && (
          <div className="outcome-dt-presets">
            {presetValues.map((preset) => (
              <button
                key={preset.key}
                type="button"
                data-dash=""
                data-preset={preset.key}
                className="outcome-dt-preset"
                aria-pressed={value === preset.value}
                title={formatTodoDateTime(preset.value, locale)}
                disabled={disabled}
                onClick={() => onChange(preset.value)}
              >
                {t(preset.label)}
              </button>
            ))}
          </div>
        )}
        <div className="outcome-dt-fields">
          <select
            aria-label={`${groupLabel} · ${t("Year")}`}
            className="outcome-control outcome-dt-select"
            value={String(year)}
            disabled={disabled}
            onChange={(event) => updatePart({ year: Number(event.target.value) })}
          >
            {yearOptions.map((y) => (
              <option key={y} value={String(y)}>{zh ? `${y}年` : String(y)}</option>
            ))}
          </select>
          <select
            aria-label={`${groupLabel} · ${t("Month")}`}
            className="outcome-control outcome-dt-select"
            value={String(month)}
            disabled={disabled}
            onChange={(event) => updatePart({ month: Number(event.target.value) })}
          >
            {monthOptions.map((m) => (
              <option key={m} value={String(m)}>{zh ? `${pad2(m)}月` : pad2(m)}</option>
            ))}
          </select>
          <select
            aria-label={`${groupLabel} · ${t("Day")}`}
            className="outcome-control outcome-dt-select"
            value={String(day)}
            disabled={disabled}
            onChange={(event) => updatePart({ day: Number(event.target.value) })}
          >
            {dayOptions.map((d) => (
              <option key={d} value={String(d)}>{zh ? `${pad2(d)}日` : pad2(d)}</option>
            ))}
          </select>
          <span className="outcome-dt-sep" aria-hidden="true" />
          <select
            aria-label={`${groupLabel} · ${t("Hour")}`}
            className="outcome-control outcome-dt-select"
            value={String(hour)}
            disabled={disabled}
            onChange={(event) => updatePart({ hour: Number(event.target.value) })}
          >
            {hourOptions.map((h) => (
              <option key={h} value={String(h)}>{zh ? `${pad2(h)}时` : pad2(h)}</option>
            ))}
          </select>
          <span className="outcome-dt-colon" aria-hidden="true">:</span>
          <select
            aria-label={`${groupLabel} · ${t("Minute")}`}
            className="outcome-control outcome-dt-select"
            value={String(minute)}
            disabled={disabled}
            onChange={(event) => updatePart({ minute: Number(event.target.value) })}
          >
            {minuteOptions.map((min) => (
              <option key={min} value={String(min)}>{zh ? `${pad2(min)}分` : pad2(min)}</option>
            ))}
          </select>
          {hideHeader && clearable && value && (
            <button
              type="button"
              data-dash=""
              className="outcome-dt-clear"
              disabled={disabled}
              onClick={() => onChange("")}
            >
              {t("Clear")}
            </button>
          )}
        </div>
        {action && <div className="outcome-dt-action">{action}</div>}
      </div>
    </div>
  );
}
