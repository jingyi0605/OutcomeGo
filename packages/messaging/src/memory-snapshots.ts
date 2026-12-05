import type { BotMemorySnapshotSummary, MemoryChangeOp } from "@outcomego/contracts/memory-management";
import type { MemoryProvenance } from "./memory-facts";

type SnapshotSource = BotMemorySnapshotSummary["source"];

export const memorySnapshotSource = (source: MemoryProvenance["source"] | "restore" | "baseline"): SnapshotSource =>
  source === "tool" ? "bot" : source;

export function summarizeMemoryChanges(changes: readonly MemoryChangeOp[]): BotMemorySnapshotSummary["counts"] {
  const counts = { add: 0, replace: 0, retire: 0, forget: 0 };
  for (const change of changes) counts[change.op]++;
  return counts;
}
