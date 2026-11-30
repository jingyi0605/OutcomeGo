import type { Prisma } from "./generated/prisma/client";

const ASSET_REFERENCE = /^(?:asset:|file:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]+:asset:)([a-f0-9]{64})$/;

export const assetIdFromReference = (reference: string): string | null => ASSET_REFERENCE.exec(reference)?.[1] ?? null;

export async function lockAssetReferences(tx: Prisma.TransactionClient, references: readonly string[]): Promise<string[]> {
  const ids = [...new Set(references.flatMap(reference => {
    const id = assetIdFromReference(reference);
    return id ? [id] : [];
  }))].sort();
  for (const id of ids) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`human-receipt-asset:asset:${id}`}))`;
  return ids;
}
