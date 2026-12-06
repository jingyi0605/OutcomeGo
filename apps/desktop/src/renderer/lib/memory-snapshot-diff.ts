import type { SnapshotFact } from "@outcomego/contracts";

export function diffMemorySnapshot(snapshot: readonly SnapshotFact[], current: readonly SnapshotFact[]) {
  const key = (fact: SnapshotFact) => `${fact.logicalId}:${fact.tier}`;
  const previousKeys = new Set(snapshot.map(key));
  const currentKeys = new Set(current.map(key));
  return {
    unchanged: snapshot.filter((fact) => currentKeys.has(key(fact))),
    removed: snapshot.filter((fact) => !currentKeys.has(key(fact))),
    added: current.filter((fact) => !previousKeys.has(key(fact))),
  };
}
