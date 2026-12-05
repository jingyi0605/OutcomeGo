import {
  MEMORY_CURATION_RETIRE_MAX,
  MEMORY_CURATION_RETIRE_MIN,
  MEMORY_CURATION_RETIRE_RATIO,
  MEMORY_CURATION_WRITE_LIMIT,
} from "@outcomego/contracts/memory-curation";
import type { Prisma } from "@outcomego/db";

const curationRevisionScope = (botId: string) => `curation-memory:${botId}`;
const dispatchRevisionScope = (botId: string) => `curation-dispatch:${botId}`;

export const advanceCurationMemoryRevision = (tx: Prisma.TransactionClient, botId: string) => {
  const scope = curationRevisionScope(botId);
  return tx.memoryRevision.upsert({ where: { scope }, create: { scope, revision: 1 }, update: { revision: { increment: 1 } } });
};

export async function curationDispatchRevision(tx: Prisma.TransactionClient, botId: string, routineId: string): Promise<number | null> {
  const current = await tx.memoryRevision.findUnique({ where: { scope: curationRevisionScope(botId) } });
  const checkpoint = await tx.memoryRevision.findUnique({ where: { scope: dispatchRevisionScope(botId) } });
  const revision = current?.revision ?? 0;
  if (!checkpoint) {
    const active = await tx.memoryFact.findFirst({ where: { namespace: `agent:${botId}`, supersededAt: null }, select: { id: true } });
    return active ? revision : null;
  }
  if (revision !== checkpoint.revision) return revision;
  const previous = await tx.routineExecution.findFirst({ where: { routineId, status: { not: "skipped" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { status: true } });
  return previous?.status === "completed" ? null : revision;
}

export const saveCurationDispatchRevision = (tx: Prisma.TransactionClient, botId: string, revision: number) => {
  const scope = dispatchRevisionScope(botId);
  return tx.memoryRevision.upsert({ where: { scope }, create: { scope, revision }, update: { revision } });
};

export const clearCurationRevisions = (tx: Prisma.TransactionClient, botId: string) =>
  tx.memoryRevision.deleteMany({ where: { scope: { in: [curationRevisionScope(botId), dispatchRevisionScope(botId)] } } });

export const memoryCurationRetireLimit = (count: number) => Math.min(
  MEMORY_CURATION_RETIRE_MAX,
  Math.max(MEMORY_CURATION_RETIRE_MIN, Math.ceil(count * MEMORY_CURATION_RETIRE_RATIO)),
);

type CurationBudget = { initial: number; write: number; retire: number };

export async function curationBudget(tx: Prisma.TransactionClient, botId: string, namespace: string, runId: string | undefined, action: "write" | "retire") {
  if (!runId) return { refused: "the memory curation run could not be verified." };
  const key = { scope: `state:${botId}`, key: `memory-curation:${runId}` };
  const record = await tx.idempotencyRecord.findUnique({ where: { scope_key: key }, select: { response: true } });
  const budget = record?.response as CurationBudget | undefined ?? {
    initial: await tx.memoryFact.count({ where: { namespace, supersededAt: null } }), write: 0, retire: 0,
  };
  const limit = action === "write" ? MEMORY_CURATION_WRITE_LIMIT : memoryCurationRetireLimit(budget.initial);
  if (budget[action] >= limit) return { refused: `the curation ${action} limit has been reached. Leave the rest for next time.` };
  return { consume: async () => {
    const response = { ...budget, [action]: budget[action] + 1 };
    await tx.idempotencyRecord.upsert({
      where: { scope_key: key }, update: { response },
      create: { ...key, requestHash: "memory-curation-budget", status: "completed", response, expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
  } };
}
