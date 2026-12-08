import type { PluginAgentIcon } from "@outcomego/contracts/task-overview";
import { Bot } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { AGENT_ICON_ASSETS } from "./agent-icon-assets";
import "./plugin-agent-badge.css";

const AGENT_KEY_ALIASES: Readonly<Record<string, string>> = {
  dsh: "dsh",
  "deepseek harness": "dsh",
  "deepseek-harness": "dsh",
  codingns4dsh: "dsh",
  "claude-code": "claude-code",
  "claude code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  openai: "codex",
  gemini: "gemini",
  "gemini cli": "gemini",
  "gemini-cli": "gemini",
  "google gemini": "gemini",
  antigravity: "antigravity",
  agy: "antigravity",
  opencode: "opencode",
  pi: "pi",
  "pi agent": "pi",
  "pi-agent": "pi",
  grok: "grok",
  "grok build": "grok",
  "grok-build": "grok",
  supergrok: "grok",
  doubao: "doubao",
  "doubao app": "doubao",
  "豆包 app": "doubao",
  豆包: "doubao",
  mcode: "mcode",
  "minimax code": "mcode",
  "minimax-code": "mcode",
  minimax: "mcode",
  zcode: "zcode",
  qoder: "qoder",
  "qoder cn": "qoder",
  "qoder-cn": "qoder",
  codebuddy: "codebuddy",
  "codebuddy-cn": "codebuddy",
  workbuddy: "workbuddy",
  "workbuddy-ai": "workbuddy",
  "command-code": "command-code",
  "command code": "command-code",
  commandcode: "command-code",
  "cursor-cli": "cursor-cli",
  "cursor cli": "cursor-cli",
  cursor: "cursor-cli",
  "kiro-cli": "kiro-cli",
  "kiro cli": "kiro-cli",
  kiro: "kiro-cli",
  kimi: "kimi",
  "kimi cli": "kimi",
  "kimi-cli": "kimi",
};

/** Resolve the canonical icon key for a plugin session's agent type or adapter ID. */
export function resolveAgentIconKey(agentType: string | undefined): string | null {
  const normalized = agentType?.trim().toLowerCase();
  if (!normalized) return null;
  return AGENT_KEY_ALIASES[normalized] ?? null;
}

function AgentLogo({ iconKey, icon }: { iconKey: string | null; icon?: PluginAgentIcon | undefined }) {
  // The plugin's own logo wins; the bundled one covers whatever it did not report.
  const asset: { url: string; monochrome?: boolean; circular?: boolean } | undefined =
    icon ?? (iconKey ? AGENT_ICON_ASSETS[iconKey] : undefined);
  const source = icon ? "plugin" : (iconKey ?? undefined);
  if (!asset) {
    return (
      <Bot
        aria-hidden="true"
        className="outcome-activity-agent-icon"
        data-agent-icon="fallback"
        size={12}
        strokeWidth={1.8}
      />
    );
  }
  if (asset.monochrome) {
    const maskStyle: CSSProperties = {
      backgroundColor: "currentColor",
      mask: `url("${asset.url}") center / contain no-repeat`,
      WebkitMask: `url("${asset.url}") center / contain no-repeat`,
    };
    return (
      <span
        aria-hidden="true"
        className="outcome-activity-agent-icon"
        data-agent-icon={source}
        style={maskStyle}
      />
    );
  }
  return (
    <img
      alt=""
      aria-hidden="true"
      className="outcome-activity-agent-icon"
      data-agent-icon={source}
      data-circular={asset.circular ? "true" : undefined}
      draggable={false}
      height={13}
      src={asset.url}
      width={13}
    />
  );
}

/**
 * Capsule tag showing an Agent's icon and name, collapsing automatically to icon-only
 * when the surrounding row does not have enough horizontal space.
 */
export function PluginAgentBadge({ agentType, icon }: { agentType?: string; icon?: PluginAgentIcon | undefined }) {
  const label = agentType?.trim();
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const neededWidthRef = useRef(0);
  const [iconOnly, setIconOnly] = useState(false);

  useLayoutEffect(() => {
    setIconOnly(false);
    neededWidthRef.current = 0;
  }, [label]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const container = pill?.parentElement;
    if (!pill || !container || !label) return;

    const evaluate = () => {
      const containerWidth = container.clientWidth ?? 0;
      const containerScroll = container.scrollWidth ?? containerWidth;
      if (!iconOnly) {
        const labelEl = labelRef.current;
        const labelWidth = labelEl?.clientWidth ?? 0;
        const labelScroll = labelEl?.scrollWidth ?? labelWidth;
        const containerOverflow = containerScroll > containerWidth + 1;
        const labelOverflow = Boolean(labelEl && labelScroll > labelWidth + 1);
        if (containerOverflow || labelOverflow) {
          const extra = Math.max(0, labelScroll - labelWidth);
          neededWidthRef.current = Math.max(containerScroll, containerWidth + extra) + 2;
          setIconOnly(true);
        }
        return;
      }
      if (neededWidthRef.current > 0 && containerWidth >= neededWidthRef.current) {
        setIconOnly(false);
      }
    };

    evaluate();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(evaluate);
    observer.observe(container);
    return () => observer.disconnect();
  }, [iconOnly, label]);

  if (!label) return null;
  const iconKey = resolveAgentIconKey(label);
  return (
    <span
      ref={pillRef}
      className="outcome-activity-agent-pill"
      data-plugin-agent={label}
      data-icon-only={iconOnly ? "true" : undefined}
      aria-label={label}
      title={label}
    >
      <AgentLogo iconKey={iconKey} icon={icon} />
      {!iconOnly && (
        <span ref={labelRef} className="outcome-activity-agent-label">
          {label}
        </span>
      )}
    </span>
  );
}
