/**
 * Optional latency tracing for the graphical tools (Computer, Screenshot, browser_*).
 *
 * Enabled with OUTCOMEGO_GRAPHICAL_TIMING=1. When disabled every helper is a cheap
 * pass-through, so call sites can stay unconditional. Each traced call emits one JSON
 * line on stdout: {"event":"graphical.timing","kind":...,"totalMs":...,"phases":{...}}.
 */

export const graphicalTimingEnabled = (): boolean => process.env.OUTCOMEGO_GRAPHICAL_TIMING === "1";

const round = (value: number): number => Math.round(value * 10) / 10;

export interface PhaseTimer {
  /** Run `operation` and add its wall time to the named phase (repeated names accumulate). */
  measure<T>(phase: string, operation: () => Promise<T>): Promise<T>;
  /** Add a note that is emitted with the event but is not a duration. */
  note(key: string, value: unknown): void;
  /** Emit the event once; later calls are ignored. */
  finish(extra?: Record<string, unknown>): void;
}

const NOOP_TIMER: PhaseTimer = {
  measure: (_phase, operation) => operation(),
  note: () => undefined,
  finish: () => undefined,
};

export const startPhaseTimer = (kind: string, fields: Record<string, unknown> = {}): PhaseTimer => {
  if (!graphicalTimingEnabled()) return NOOP_TIMER;
  const startedAt = performance.now();
  const phases: Record<string, number> = {};
  const notes: Record<string, unknown> = {};
  let finished = false;
  return {
    async measure(phase, operation) {
      const phaseStartedAt = performance.now();
      try {
        return await operation();
      } finally {
        phases[phase] = round((phases[phase] ?? 0) + performance.now() - phaseStartedAt);
      }
    },
    note(key, value) {
      notes[key] = value;
    },
    finish(extra = {}) {
      if (finished) return;
      finished = true;
      console.info(JSON.stringify({
        event: "graphical.timing",
        kind,
        ...fields,
        ...notes,
        ...extra,
        totalMs: round(performance.now() - startedAt),
        phases,
      }));
    },
  };
};

/** Wrap a whole operation: emits the event whether it resolves or throws. */
export async function tracePhases<T>(
  kind: string,
  fields: Record<string, unknown>,
  operation: (timer: PhaseTimer) => Promise<T>
): Promise<T> {
  const timer = startPhaseTimer(kind, fields);
  try {
    const result = await operation(timer);
    timer.finish();
    return result;
  } catch (error) {
    timer.finish({ failed: true });
    throw error;
  }
}

/**
 * Time between the end of one graphical call and the start of the next for the same run.
 * It is dominated by model inference plus uploading the previous screenshot, which is the
 * part no local optimisation can remove; logging it shows how big that share is.
 */
const lastGraphicalEnd = new Map<string, number>();

export const graphicalGapMs = (runId: string): number | undefined => {
  if (!graphicalTimingEnabled()) return undefined;
  const previous = lastGraphicalEnd.get(runId);
  return previous === undefined ? undefined : round(performance.now() - previous);
};

export const markGraphicalCallEnd = (runId: string): void => {
  if (!graphicalTimingEnabled()) return;
  lastGraphicalEnd.set(runId, performance.now());
  // Runs end without a hook here; keep the map from growing without bound.
  if (lastGraphicalEnd.size > 256) {
    const oldest = lastGraphicalEnd.keys().next().value;
    if (oldest !== undefined) lastGraphicalEnd.delete(oldest);
  }
};
