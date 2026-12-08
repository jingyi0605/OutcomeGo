import { Boxes, Check, ChevronLeft, ChevronRight, Container, HardDrive, RefreshCw, Star } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n";
import type { EngineProbe, EngineProbes, WindowsStorageDrive } from "../../lib/local-deploy-contract";
import { driveHasEnoughSpace, formatStorageGb, type EngineKind, type EngineOption } from "../../lib/local-deploy-flow";
import "./setup/local-deploy.css";

const unknown: EngineProbe = { state: "unknown", reasons: [] };

/**
 * A read-only look at the container engines this computer could use, asked for on arrival and
 * again on request. A look that can't be made leaves both as "unknown" so the choice still works.
 */
export function useEngineProbes(enabled: boolean) {
  const [probes, setProbes] = useState<EngineProbes | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bridge = window.outcomego?.localDeploy;
    const failed: EngineProbes = { external: unknown, managed: unknown };
    if (!bridge?.engines) {
      setProbes(failed);
      return;
    }
    let live = true;
    setProbes(null);
    bridge.engines().then((next) => live && setProbes(next)).catch(() => live && setProbes(failed));
    return () => {
      live = false;
    };
  }, [enabled, round]);
  return { probes, recheck: useCallback(() => setRound((count) => count + 1), []) };
}

const TITLES: Record<EngineKind, string> = {
  external: "Existing engine",
  managed: "OutcomeGo engine",
};

/** Where to deploy: the engine already on this computer, or the one OutcomeGo sets up itself.
 *  Each tile says its name and state; the explanation shows on hover or keyboard focus. */
export function EnginePicker({
  options,
  selected,
  onSelect,
  onRecheck,
  disabled,
}: {
  options: readonly EngineOption[];
  selected: EngineKind | null;
  onSelect: (kind: EngineKind) => void;
  onRecheck: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const checking = options.some((option) => option.tone === "checking");
  const nothingToUse = !checking && options.every((option) => !option.selectable);
  return (
    <fieldset className="deploy-engines" disabled={disabled}>
      <legend className="sr-only">{t("Container engine")}</legend>
      <div className="deploy-engines-head">
        <span aria-hidden="true" className="setup-label">
          {t("Container engine")}
        </span>
        <button
          className="deploy-recheck"
          disabled={checking || disabled}
          onClick={onRecheck}
          title={t(checking ? "Checking…" : "Check again")}
          type="button"
        >
          <RefreshCw aria-hidden="true" className="size-3.5" data-spin={checking || undefined} />
          <span className="sr-only">{t(checking ? "Checking…" : "Check again")}</span>
        </button>
      </div>
      <div className="deploy-engine-list">
        {options.map((option, index) => (
          <label
            className="deploy-engine"
            data-disabled={!option.selectable || undefined}
            data-kind={option.kind}
            data-selected={selected === option.kind || undefined}
            data-tone={option.tone}
            key={option.kind}
            style={{ "--i": index } as CSSProperties}
          >
            <input
              aria-describedby={`${id}-${option.kind}`}
              checked={selected === option.kind}
              disabled={!option.selectable}
              name="deploy-engine"
              onChange={() => onSelect(option.kind)}
              type="radio"
              value={option.kind}
            />
            <span aria-hidden="true" className="deploy-engine-tile">
              {option.kind === "external" ? (
                <Container className="size-[18px]" strokeWidth={2} />
              ) : (
                <Boxes className="size-[18px]" strokeWidth={2} />
              )}
            </span>
            <span className="deploy-engine-body">
              <strong>{t(TITLES[option.kind])}</strong>
              <span className="deploy-engine-status" data-tone={option.tone} key={`${option.tone}:${option.status}`}>
                <i aria-hidden="true" />
                <b>{t(option.status)}</b>
              </span>
            </span>
            <span aria-hidden="true" className="deploy-engine-radio">
              <Check className="size-3" strokeWidth={3.2} />
            </span>
            {option.recommended ? (
              <span className="deploy-engine-star" title={t("Recommended")}>
                <Star aria-hidden="true" className="size-3" fill="currentColor" strokeWidth={0} />
                <span className="sr-only">{t("Recommended")}</span>
              </span>
            ) : null}
            <span className="deploy-tip" id={`${id}-${option.kind}`} role="tooltip">
              <b>
                {t(option.about)}
                {option.meta ? ` · ${option.meta}` : ""}
              </b>
              <span>{t(option.detail)}</span>
            </span>
          </label>
        ))}
      </div>
      {nothingToUse ? (
        <p className="setup-note" data-tone="error" role="alert">
          {t("Neither engine can run here. Install a Docker-compatible engine, or connect to an existing server.")}
        </p>
      ) : selected === null && !checking ? (
        <p className="setup-note">{t("OutcomeGo picks the engine for you when you deploy.")}</p>
      ) : null}
    </fieldset>
  );
}

/** Windows fixed disk partition picker for choosing where local server data and WSL2 storage live. */
export function WindowsDrivePicker({
  drives,
  selected,
  locked,
  disabled,
  onSelect,
}: {
  drives: readonly WindowsStorageDrive[];
  selected: WindowsStorageDrive | null;
  locked: boolean;
  disabled?: boolean;
  onSelect: (drive: WindowsStorageDrive) => void;
}) {
  const { t } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);
  const [canScroll, setCanScroll] = useState({ left: false, right: false });

  const updateScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const left = list.scrollLeft > 2;
    const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 2;
    setCanScroll((previous) =>
      previous.left === left && previous.right === right ? previous : { left, right }
    );
  }, []);

  useEffect(() => {
    updateScroll();
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => updateScroll());
    observer.observe(list);
    return () => observer.disconnect();
  }, [drives, updateScroll]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || !selected?.letter) return;
    const active = list.querySelector<HTMLElement>(`[data-drive="${selected.letter}"]`);
    if (active && list.scrollWidth > list.clientWidth) {
      const margin = 24;
      const leftEdge = active.offsetLeft;
      const rightEdge = leftEdge + active.offsetWidth;
      let target: number | null = null;
      if (leftEdge < list.scrollLeft + margin) {
        target = Math.max(0, leftEdge - margin);
      } else if (rightEdge > list.scrollLeft + list.clientWidth - margin) {
        target = Math.min(list.scrollWidth - list.clientWidth, rightEdge - list.clientWidth + margin);
      }
      if (target !== null) {
        if (typeof list.scrollTo === "function") list.scrollTo({ left: target, behavior: "smooth" });
        else list.scrollLeft = target;
      }
    }
    updateScroll();
  }, [selected?.letter, updateScroll]);

  const scrollByStep = (direction: -1 | 1) => {
    const list = listRef.current;
    if (!list) return;
    const delta = direction * 176;
    if (typeof list.scrollBy === "function") {
      list.scrollBy({ left: delta, behavior: "smooth" });
    } else {
      list.scrollLeft += delta;
      updateScroll();
    }
  };

  if (!drives.length) return null;
  const overflows = canScroll.left || canScroll.right;
  return (
    <fieldset className="deploy-drives" disabled={disabled}>
      <legend className="sr-only">{t("Storage partition")}</legend>
      <div className="deploy-drives-head">
        <span aria-hidden="true" className="setup-label">
          {t("Storage partition")}
        </span>
        {overflows ? (
          <div className="deploy-drive-nav">
            <button
              aria-label={t("Previous partitions")}
              className="deploy-drive-nav-btn"
              disabled={!canScroll.left}
              onClick={() => scrollByStep(-1)}
              type="button"
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
            </button>
            <button
              aria-label={t("Next partitions")}
              className="deploy-drive-nav-btn"
              disabled={!canScroll.right}
              onClick={() => scrollByStep(1)}
              type="button"
            >
              <ChevronRight aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
            </button>
          </div>
        ) : null}
      </div>
      <div
        className="deploy-drives-viewport"
        data-fade-left={canScroll.left || undefined}
        data-fade-right={canScroll.right || undefined}
      >
        <div className="deploy-drive-list" onScroll={updateScroll} ref={listRef}>
          {drives.map((drive) => {
            const isSelected = selected?.letter === drive.letter;
            const isDisabled = Boolean(disabled || locked || !drive.supported);
            const enough = driveHasEnoughSpace(drive);
            const subtitle = !drive.supported
              ? drive.driveFormat
                ? `${drive.driveFormat} · ${t("Requires NTFS")}`
                : t("Requires NTFS")
              : drive.availableBytes !== null
                ? t("{amount} free", { amount: formatStorageGb(drive.availableBytes) })
                : t("Checked on deploy");
            const tone = !drive.supported ? "blocked" : enough ? "ready" : "attention";
            const secondaryLabel = drive.label || (drive.isDefault ? t("Default") : "");
            return (
              <label
                className="deploy-drive"
                data-disabled={isDisabled || undefined}
                data-drive={drive.letter}
                data-selected={isSelected || undefined}
                key={drive.letter}
                title={drive.supported ? drive.directory : `${drive.directory} (${subtitle})`}
              >
                <input
                  checked={isSelected}
                  disabled={isDisabled}
                  name="deploy-drive"
                  onChange={() => onSelect(drive)}
                  type="radio"
                  value={drive.letter}
                />
                <span className="deploy-drive-head">
                  <HardDrive aria-hidden="true" className="size-3.5" strokeWidth={2.1} />
                  <strong>{drive.letter}:</strong>
                  {secondaryLabel ? <span className="deploy-drive-label">{secondaryLabel}</span> : null}
                </span>
                <span className="deploy-drive-meta" data-tone={tone}>
                  {subtitle}
                </span>
                <span aria-hidden="true" className="deploy-drive-radio">
                  <Check className="size-2.5" strokeWidth={3.2} />
                </span>
              </label>
            );
          })}
        </div>
      </div>
      {selected ? (
        <p className="deploy-drive-path" title={selected.directory}>
          {t("Data directory: {directory}", { directory: selected.directory })}
        </p>
      ) : null}
      {locked ? (
        <p className="setup-note">{t("Locked to the existing installation location.")}</p>
      ) : null}
    </fieldset>
  );
}
