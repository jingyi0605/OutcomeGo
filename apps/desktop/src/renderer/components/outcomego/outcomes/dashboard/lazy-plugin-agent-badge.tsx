import { lazy, Suspense } from "react";

const LazyPluginAgentBadge = lazy(() =>
  import("./plugin-agent-badge").then((mod) => ({ default: mod.PluginAgentBadge })),
);

/** Lazy wrapper keeping Agent icon assets out of static dashboard and execution-card closures. */
export function PluginAgentBadge({ agentType }: { agentType?: string }) {
  const label = agentType?.trim();
  if (!label) return null;
  return (
    <Suspense
      fallback={
        <span className="outcome-activity-agent-pill" data-plugin-agent={label} title={label}>
          {label}
        </span>
      }
    >
      <LazyPluginAgentBadge agentType={label} />
    </Suspense>
  );
}
