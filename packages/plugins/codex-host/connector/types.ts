import type { CodexHostClient } from "./client";

export interface CodexHostToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface CodexHostToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: CodexHostToolAnnotations;
  _meta?: Record<string, unknown>;
  run: (
    args: Record<string, unknown>,
    client: CodexHostClient,
    signal?: AbortSignal
  ) => Promise<unknown>;
}
