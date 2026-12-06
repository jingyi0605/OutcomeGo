import type { InferenceModelSelection } from "./inference";

/** Public routine owner represented by the API. */
export type RoutineOwnerKind = "bot" | "group";

export interface RoutineExecutionView {
  id: string;
  routineId: string;
  runId: string | null;
  kind: "scheduled" | "test";
  status:
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "skipped";
  scheduledFor: string;
  enqueuedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  skipReason: string | null;
  error: unknown;
  createdAt: string;
  revision?: number;
  result?: { summary: string | null; delivered: boolean };
}

/** Portable API projection. Scheduling and persistence behavior remain server-side. */
export interface RoutineView {
  id: string;
  folder: string;
  ownerId: string;
  ownerKind: RoutineOwnerKind;
  botId: string | null;
  channelId: string | null;
  name: string;
  prompt: string;
  schedule: string;
  schedules: string[];
  scheduleKind: "cron" | "interval" | "event";
  cronExpression: string | null;
  intervalSeconds: number | null;
  timezone: string;
  timezoneMode: string;
  enabled: boolean;
  validationError?: string | null;
  revision: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  latestExecution: RoutineExecutionView | null;
  model?: InferenceModelSelection | null;
  trigger?: unknown;
  triggerPresentation: unknown;
}

export interface CreateRoutineInput {
  name: string;
  prompt: string;
  schedule?: string;
  trigger?: unknown;
  presentation?: unknown;
  enabled: boolean;
  model?: InferenceModelSelection | null;
}

export interface UpdateRoutineInput {
  name?: string;
  prompt?: string;
  schedule?: string;
  trigger?: unknown;
  presentation?: unknown;
  enabled?: boolean;
  model?: InferenceModelSelection | null;
  expectedRevision: number;
}
