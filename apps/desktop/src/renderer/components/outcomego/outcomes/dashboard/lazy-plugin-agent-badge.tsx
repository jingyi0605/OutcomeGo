import type { PluginWorkSyncStatus } from "@outcomego/contracts/task-overview";
import { createContext, lazy, Suspense, useContext } from "react";

const LazyPluginAgentBadge = lazy(() =>
  import("./plugin-agent-badge").then((mod) => ({ default: mod.PluginAgentBadge })),
);

const AgentIconSources = createContext<readonly PluginWorkSyncStatus[]>([]);

/** Supplies the logos plugins reported, so every session badge below can find its own. */
export const PluginAgentIconsProvider = AgentIconSources.Provider;

type BadgeSession = { plugin: string; account: string; agentType?: string | undefined };

/** Lazy wrapper keeping Agent icon assets out of static dashboard and execution-card closures. */
export function PluginAgentBadge({ item: { plugin, account, agentType } }: { item: BadgeSession }) {
  const sources = useContext(AgentIconSources);
  const label = agentType?.trim();
  if (!agentType || !label) return null;
  const icon = sources.find((status) => status.plugin === plugin && status.account === account &&
    status.agentIcons && Object.hasOwn(status.agentIcons, agentType))?.agentIcons?.[agentType];
  return (
    <Suspense
      fallback={
        <span className="outcome-activity-agent-pill" data-plugin-agent={label} title={label}>
          {label}
        </span>
      }
    >
      <LazyPluginAgentBadge agentType={label} icon={icon} />
    </Suspense>
  );
}
