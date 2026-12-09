import type { HaClient } from "./client";

export type JsonSchema = Readonly<Record<string, unknown>>;

export type HaAccessProfile = "read_only" | "device_control" | "admin";

export type HaErrorCode =
  | "CONFIG_ERROR"
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "POLICY_DENIED"
  | "NOT_FOUND"
  | "UNSUPPORTED"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "UPSTREAM_ERROR";

export class HaError extends Error {
  constructor(
    public readonly code: HaErrorCode,
    message: string,
    public readonly status?: number
  ) {
    super(message);
    this.name = "HaError";
  }
}

export interface HaWatchRule {
  id: string;
  /** Entity IDs (exact) or wildcard prefixes like "binary_sensor.door_*". */
  entityIds?: string[];
  /** Domain filter like "binary_sensor", "lock", "climate". */
  domains?: string[];
  /** Only trigger when new_state.state equals one of these values. */
  toStates?: string[];
  /** Only trigger when old_state.state equals one of these values. */
  fromStates?: string[];
  /** Event type to watch: "state_changed" (default) or "automation_triggered". */
  eventType?: "state_changed" | "automation_triggered";
  /** Minimum seconds between emissions for the same entity under this rule (default 5). */
  cooldownSeconds?: number;
  /** Optional human-readable label included in the event summary. */
  label?: string;
}

export interface HaConfig {
  baseUrl: string;
  wsUrl: string;
  accessToken: string;
  accessProfile: HaAccessProfile;
  allowedHighRiskDomains: ReadonlySet<string>;
  watchRules: HaWatchRule[];
  stateFilePath: string | null;
}

export interface HaToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface HaToolDefinition {
  name: string;
  description: string;
  /** Minimum profile required to expose and execute this tool. */
  minProfile: HaAccessProfile;
  inputSchema: JsonSchema;
  annotations: HaToolAnnotations;
  _meta?: Record<string, unknown>;
  /** Return either structured JSON payload or raw MCP content blocks (e.g. camera snapshot). */
  run: (
    args: Record<string, unknown>,
    client: HaClient,
    signal?: AbortSignal
  ) => Promise<unknown>;
  /** When true, run() returns raw MCP CallToolResult content array directly. */
  rawContent?: boolean;
}

export interface HaStateObject {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
  context?: Record<string, unknown>;
}

export interface HaEntityRegistryEntry {
  entity_id: string;
  name?: string | null;
  original_name?: string | null;
  device_id?: string | null;
  area_id?: string | null;
  platform?: string | null;
  disabled_by?: string | null;
  hidden_by?: string | null;
  labels?: string[];
}

export interface HaDeviceRegistryEntry {
  id: string;
  name?: string | null;
  name_by_user?: string | null;
  area_id?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  disabled_by?: string | null;
  labels?: string[];
}

export interface HaAreaRegistryEntry {
  area_id: string;
  name: string;
  floor_id?: string | null;
  labels?: string[];
  aliases?: string[];
}

export interface HaFloorRegistryEntry {
  floor_id: string;
  name: string;
  level?: number | null;
  aliases?: string[];
}

export interface HaLabelRegistryEntry {
  label_id: string;
  name: string;
  color?: string | null;
  description?: string | null;
}

export interface HaCapabilities {
  version: string;
  state: string;
  locationName: string;
  timeZone: string;
  components: Set<string>;
  hasRecorder: boolean;
  hasLovelace: boolean;
  hasAutomation: boolean;
  hasScript: boolean;
  hasScene: boolean;
  hasCamera: boolean;
  hasHassio: boolean;
}

export interface OutcomeGoPluginEvent {
  id: string;
  kind: string;
  resourceId: string;
  occurredAt: string;
  text: string;
}
