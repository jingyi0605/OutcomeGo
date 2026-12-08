import type { SiYuanClient } from "./client";

export type JsonSchemaObject = {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties: false;
};

export type ToolAnnotations =
  | { readonly readOnlyHint: true; readonly destructiveHint: false; readonly openWorldHint: true }
  | { readonly readOnlyHint: false; readonly destructiveHint: false; readonly openWorldHint: true }
  | { readonly readOnlyHint: false; readonly destructiveHint: true; readonly openWorldHint: true };

export const READ_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
} as const;

export const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} as const;

export const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
} as const;

export interface SiYuanToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
  annotations: ToolAnnotations;
  run: (args: Record<string, any>, client: SiYuanClient, signal?: AbortSignal) => Promise<unknown>;
}

/** Extracts newly created or affected block IDs from SiYuan transaction responses. */
export function extractBlockIdsFromOperations(operations: unknown): string[] {
  if (!Array.isArray(operations)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const tx of operations) {
    if (!tx || typeof tx !== "object") continue;
    const doOps = (tx as Record<string, unknown>).doOperations;
    const candidates = Array.isArray(doOps) ? doOps : [tx];
    for (const op of candidates) {
      if (!op || typeof op !== "object") continue;
      const id = (op as Record<string, unknown>).id;
      if (typeof id === "string" && id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}
