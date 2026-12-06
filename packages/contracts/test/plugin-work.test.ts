import { describe, expect, test } from "bun:test";
import * as events from "../src/event-protocol";
import { resolveTaskPolicy, type TaskPolicyUpdate } from "../src/task-policy";
import * as overview from "../src/task-overview";
import type { PluginWorkObservation, PluginWorkStateRow } from "../src/task-overview";

const { derivePluginWorkDisplay, reducePluginWork } = overview;
const observedAt = new Date("2026-12-06T12:00:00Z");
const occurredAt = new Date("2026-12-06T11:59:00Z");
const earlier = new Date("2026-12-06T11:58:00Z");
const stateSince = new Date("2026-12-06T11:57:00Z");

const row = (overrides: Partial<PluginWorkStateRow> = {}): PluginWorkStateRow => ({
  state: "working",
  attention: null,
  attentionRef: null,
  revision: 4,
  stateSince,
  edgeOccurredAt: null,
  listStatus: "running",
  listUpdatedAt: earlier,
  baselineUpdatedAt: null,
  idleStreak: 0,
  observedAt: earlier,
  goneAt: null,
  origin: "external",
  ackedRevision: null,
  ...overrides,
});

type Edge = Extract<PluginWorkObservation, { kind: "edge" }>;
type List = Extract<PluginWorkObservation, { kind: "list" }>;
const edge = (state: Edge["state"], overrides: Partial<Edge> = {}): Edge => ({
  kind: "edge", state, observedAt, occurredAt, ...overrides,
});
const list = (status: List["status"], overrides: Partial<List> = {}): List => ({
  kind: "list", status, observedAt, updatedAt: occurredAt, hasQuestionsTool: true, ...overrides,
});
const questions = (...openCallIds: string[]): PluginWorkObservation => ({ kind: "questions", observedAt, openCallIds });
const question = row({ state: "waiting_owner", attention: "question", attentionRef: "call-1" });
const permission = row({ state: "waiting_owner", attention: "permission", attentionRef: "request-1", baselineUpdatedAt: occurredAt });

describe("plugin work reducer", () => {
  test("R1 records a question and advances the revision at host observation time", () => {
    const original = Object.freeze({ ...row(), id: "mirror-id" });
    expect(reducePluginWork(original, edge("waiting_owner", { attention: "question", attentionRef: "call-1" })))
      .toEqual({ ...original, state: "waiting_owner", attention: "question", attentionRef: "call-1", revision: 5, stateSince: observedAt, edgeOccurredAt: occurredAt });
  });

  test("R2 captures the last observed turn immediately and fills a missing baseline from the list", () => {
    const requested = edge("waiting_owner", { attention: "permission", attentionRef: "request-1" });
    const waiting = reducePluginWork(row(), requested);
    expect(waiting).toMatchObject({ state: "waiting_owner", attention: "permission", attentionRef: "request-1", baselineUpdatedAt: earlier });
    const fromWebhook = reducePluginWork(row({ listStatus: null, listUpdatedAt: null, observedAt: null }), requested);
    expect(fromWebhook.baselineUpdatedAt).toBeNull();
    expect(reducePluginWork(fromWebhook, list("running"))).toMatchObject({
      state: "waiting_owner", baselineUpdatedAt: occurredAt, revision: fromWebhook.revision, stateSince: fromWebhook.stateSince,
    });
    expect(reducePluginWork(fromWebhook, list("unknown"))).toMatchObject({ state: "waiting_owner", baselineUpdatedAt: occurredAt });
  });

  test("R3 accepts an interruption mapped by the connection and clears attention", () => {
    expect(reducePluginWork(question, edge("interrupted", { attentionRef: "SESSION_ABORTED" })))
      .toMatchObject({ state: "interrupted", attention: null, attentionRef: null, revision: 5 });
  });

  test("R3' records a failed edge and keeps the error code as its reference", () => {
    expect(reducePluginWork(question, edge("failed", { attentionRef: "PROVIDER_FAILURE" })))
      .toMatchObject({ state: "failed", attention: "error", attentionRef: "PROVIDER_FAILURE", revision: 5 });
  });

  test("R4 completes without retaining waiting state or the idle streak", () => {
    expect(reducePluginWork({ ...permission, idleStreak: 1 }, edge("completed")))
      .toMatchObject({ state: "completed", attention: null, attentionRef: null, baselineUpdatedAt: null, idleStreak: 0, revision: 5 });
  });

  test("edge ordering ignores older and repeated edges while allowing a distinct equal-time edge", () => {
    const initial = edge("waiting_owner", { attention: "question", attentionRef: "call-1" });
    const waiting = reducePluginWork(row(), initial);
    expect(reducePluginWork(waiting, edge("completed", { occurredAt: earlier }))).toEqual(waiting);
    expect(reducePluginWork(waiting, { ...initial, observedAt: new Date("2026-12-06T12:01:00Z") })).toEqual(waiting);
    expect(reducePluginWork(waiting, { ...initial, attentionRef: "call-2" })).toMatchObject({ attentionRef: "call-2", revision: 6 });
  });

  test("a newer edge with the same waiting_owner reference advances edge time only", () => {
    const initial = edge("waiting_owner", { attention: "question", attentionRef: "call-1" });
    const waiting = reducePluginWork(row(), initial);
    expect(reducePluginWork(waiting, { ...initial, occurredAt: observedAt, observedAt: new Date("2026-12-06T12:01:00Z") }))
      .toEqual({ ...waiting, edgeOccurredAt: observedAt });
  });

  test("strictly newer terminal edges advance revision and re-arm F15 race protection across fast turns", () => {
    const round2Occurred = new Date("2026-12-06T12:00:30Z");
    const round2Observed = new Date("2026-12-06T12:00:31Z");
    const round2Start = new Date("2026-12-06T12:00:20Z");
    for (const [state, extra] of [
      ["completed", {}],
      ["interrupted", { attentionRef: "SESSION_ABORTED" }],
      ["failed", { attentionRef: "PROVIDER_FAILURE" }],
    ] as const) {
      const round1 = reducePluginWork(reducePluginWork(row(), edge(state, extra)), list("idle"));
      const acked = { ...round1, ackedRevision: round1.revision };
      const round2 = reducePluginWork(acked, edge(state, { ...extra, occurredAt: round2Occurred, observedAt: round2Observed }));
      expect(round2).toMatchObject({
        state,
        revision: round1.revision + 1,
        stateSince: round2Observed,
        edgeOccurredAt: round2Occurred,
        listStatus: null,
        ackedRevision: round1.revision,
      });
      // A lagging list poll from round 2's turn start must not overwrite round 2's terminal state.
      expect(reducePluginWork(round2, list("running", { updatedAt: round2Start })).state).toBe(state);
    }
  });

  test("R5 clears a permission wait only when a running list starts a newer turn", () => {
    for (const updatedAt of [null, earlier, occurredAt]) {
      expect(reducePluginWork(permission, list("running", { updatedAt })).state).toBe("waiting_owner");
    }
    expect(reducePluginWork(permission, list("running", { updatedAt: observedAt }))).toMatchObject({
      state: "working", attention: null, attentionRef: null, baselineUpdatedAt: null, revision: 5,
    });
  });

  test("R5' resumes ended, idle and post-idle terminal rows without comparing clocks", () => {
    for (const state of ["ended", "idle", "completed", "failed", "interrupted"] as const) {
      const initial = row({ state, listStatus: "idle", edgeOccurredAt: observedAt, stateSince: observedAt });
      expect(reducePluginWork(initial, list("running", { updatedAt: earlier }))).toMatchObject({ state: "working", revision: 5 });
    }
    for (const state of ["ended", "idle"] as const) {
      expect(reducePluginWork(row({ state, listStatus: "unknown" }), list("running", { updatedAt: null })).state).toBe("working");
    }
  });

  test("R5b keeps every terminal edge until the list observes idle or a strictly newer turn", () => {
    for (const state of ["completed", "failed", "interrupted"] as const) {
      const terminal = reducePluginWork(row(), edge(state));
      for (const listStatus of ["running", "unknown", null] as const) {
        const initial = { ...terminal, listStatus };
        for (const updatedAt of [earlier, occurredAt, null]) {
          expect(reducePluginWork(initial, list("running", { updatedAt, waiting: true, hasQuestionsTool: false })))
            .toMatchObject({ state, revision: terminal.revision, listStatus: "running", listUpdatedAt: updatedAt });
        }
        expect(reducePluginWork(initial, list("running", { updatedAt: observedAt }))).toMatchObject({ state: "working", revision: 6 });
      }
      const nowIdle = reducePluginWork(terminal, list("idle"));
      expect(nowIdle.state).toBe(state);
      expect(reducePluginWork(nowIdle, list("running", { updatedAt: earlier })).state).toBe("working");
    }
  });

  test("R5'' preserves a question for the questions tool and clears it only on a negative fallback marker", () => {
    expect(reducePluginWork(question, list("running", { waiting: false })).state).toBe("waiting_owner");
    expect(reducePluginWork(question, list("running", { hasQuestionsTool: false })).state).toBe("waiting_owner");
    expect(reducePluginWork(question, list("running", { waiting: true, hasQuestionsTool: false })).state).toBe("waiting_owner");
    expect(reducePluginWork(question, list("running", { waiting: false, hasQuestionsTool: false })))
      .toMatchObject({ state: "working", attention: null, attentionRef: null, revision: 5 });
  });

  test("R5w creates a synthetic waiting reference only when no questions tool exists", () => {
    expect(reducePluginWork(row(), list("running", { waiting: true })).state).toBe("working");
    expect(reducePluginWork(row(), list("running", { waiting: true, hasQuestionsTool: false })))
      .toMatchObject({ state: "waiting_owner", attention: "question", attentionRef: "list_waiting", revision: 5 });
    expect(reducePluginWork(permission, list("running", { waiting: true, hasQuestionsTool: false })).attention).toBe("permission");
  });

  test("R6 ends a working row on the second consecutive idle observation", () => {
    const first = reducePluginWork(row(), list("idle"));
    expect(first).toMatchObject({ state: "working", idleStreak: 1, revision: 4, stateSince });
    expect(reducePluginWork(first, list("idle"))).toMatchObject({ state: "ended", idleStreak: 2, revision: 5 });
    for (const status of ["running", "unknown"] as const) {
      const resumed = reducePluginWork(first, list(status));
      expect(reducePluginWork(resumed, list("idle"))).toMatchObject({ state: "working", idleStreak: 1, revision: 4 });
    }
    expect(reducePluginWork(reducePluginWork(first, edge("completed")), list("idle")).state).toBe("completed");
  });

  test("R6' clears permissions at idle and leaves questions to be checked", () => {
    expect(reducePluginWork(permission, list("idle"))).toMatchObject({ state: "idle", attention: null, attentionRef: null, revision: 5 });
    expect(reducePluginWork(question, list("idle"))).toMatchObject({ state: "waiting_owner", revision: 4 });
  });

  test("R7 clears an answered question to working if running, or idle otherwise", () => {
    expect(reducePluginWork(question, questions("call-1"))).toEqual(question);
    for (const listStatus of ["running", "idle", "unknown", null] as const) {
      expect(reducePluginWork({ ...question, listStatus }, questions())).toMatchObject({
        state: listStatus === "running" ? "working" : "idle", attention: null, attentionRef: null, revision: 5,
      });
    }
  });

  test("R7' repairs a missing webhook and advances to the next open call once the tracked call closes", () => {
    const recovered = reducePluginWork(row(), questions("call-1", "call-2"));
    expect(recovered).toMatchObject({ state: "waiting_owner", attention: "question", attentionRef: "call-1", revision: 5 });
    expect(reducePluginWork(recovered, questions("call-2", "call-1"))).toEqual(recovered);
    expect(reducePluginWork(recovered, questions("call-2"))).toMatchObject({ attentionRef: "call-2", revision: 6 });
  });

  test("R8 records first absence and clears it upon reappearance without making a new revision", () => {
    const missing = reducePluginWork(row(), { kind: "absent", observedAt });
    expect(missing).toMatchObject({ goneAt: observedAt, observedAt: earlier, revision: 4, stateSince });
    expect(reducePluginWork(missing, { kind: "absent", observedAt: new Date("2026-12-06T12:01:00Z") })).toEqual(missing);
    expect(reducePluginWork(missing, list("running"))).toMatchObject({ goneAt: null, observedAt, revision: 4, stateSince });
    expect(reducePluginWork(missing, edge("completed"))).toMatchObject({ goneAt: null, observedAt: earlier, state: "completed" });
  });

  test("a disappearance breaks the R6 consecutive-idle streak", () => {
    const firstIdle = reducePluginWork(row(), list("idle"));
    const missing = reducePluginWork(firstIdle, { kind: "absent", observedAt });
    expect(reducePluginWork(missing, list("idle"))).toMatchObject({ state: "working", idleStreak: 1, revision: 4 });
  });
});

const now = new Date("2026-12-06T12:00:00Z");
const defaults: Parameters<typeof derivePluginWorkDisplay>[0] = {
  row: row(), workSyncedAt: now, syncIntervalSeconds: 60, policy: resolveTaskPolicy(null), now, botSubscribed: false, requestInNeedsMe: false,
};
const display = (mirror: PluginWorkStateRow, options: Partial<typeof defaults> = {}, overrides?: TaskPolicyUpdate) =>
  derivePluginWorkDisplay({ ...defaults, policy: resolveTaskPolicy(overrides), ...options, row: mirror });
const attentionStates = [["waiting_owner", "question"], ["failed", "error"]] as const;

describe("plugin work display", () => {
  test("1. absence hides a row even when sync is stale", () => {
    expect(display(row({ goneAt: now }), { workSyncedAt: null })).toEqual({ display: "hidden", needsMe: null });
  });

  test("2. stale sync takes priority over every later rule and uses the greater threshold", () => {
    for (const state of ["idle", "working", "ended", "completed", "interrupted", "waiting_owner", "failed"] as const) {
      const mirror = row({ state });
      for (const workSyncedAt of [null, new Date(now.getTime() - 300_001)]) {
        expect(display(mirror, { workSyncedAt })).toEqual({ display: "unknown", needsMe: null });
      }
    }
    const workSyncedAt = new Date(now.getTime() - 600_000);
    expect(display(question, { workSyncedAt, syncIntervalSeconds: 300 }).display).toBe("waiting_owner");
    expect(display(question, { workSyncedAt, syncIntervalSeconds: 299 }).display).toBe("unknown");
  });

  test("3. idle is hidden", () => {
    expect(display(row({ state: "idle" }))).toEqual({ display: "hidden", needsMe: null });
  });

  test("4. working displays without owner attention", () => {
    expect(display(row())).toEqual({ display: "working", needsMe: null });
  });

  test("5. ended displays without owner attention", () => {
    expect(display(row({ state: "ended" }))).toEqual({ display: "ended", needsMe: null });
  });

  test("6. a bot completion displays without owner review", () => {
    expect(display(row({ state: "completed", origin: "bot" }))).toEqual({ display: "completed", needsMe: null });
  });

  test("7. an unacknowledged external completion inside the review window goes to review", () => {
    expect(display(row({ state: "completed", ackedRevision: 3 }), { botSubscribed: true, requestInNeedsMe: true }))
      .toEqual({ display: "completed", needsMe: { zone: "review", reason: "completed" } });
  });

  test("8. an acknowledged or expired completion stays out of review", () => {
    for (const mirror of [row({ state: "completed", ackedRevision: 4 }), row({ state: "completed", stateSince: new Date("2026-12-05T12:00:00Z") })]) {
      expect(display(mirror)).toEqual({ display: "completed", needsMe: null });
    }
  });

  test("9. an unacknowledged external interruption inside the review window uses the configured zone", () => {
    const mirror = row({ state: "interrupted" });
    expect(display(mirror)).toEqual({ display: "interrupted", needsMe: { zone: "review", reason: "interrupted" } });
    expect(display(mirror, {}, { "pluginWork.interruptedZone": "exception" }))
      .toEqual({ display: "interrupted", needsMe: { zone: "exception", reason: "interrupted" } });
  });

  test("10. other interruptions display without owner attention", () => {
    for (const mirror of [row({ state: "interrupted", origin: "bot" }), row({ state: "interrupted", ackedRevision: 4 }), row({ state: "interrupted", stateSince: new Date("2026-12-05T12:00:00Z") })]) {
      expect(display(mirror)).toEqual({ display: "interrupted", needsMe: null });
    }
    expect(display(row({ state: "interrupted" }), {}, { "pluginWork.interruptedZone": "ignore" }))
      .toEqual({ display: "interrupted", needsMe: null });
  });

  test("11. acknowledging the current question or error wins over handoff", () => {
    for (const [state, attention] of attentionStates) {
      expect(display(row({ state, attention, origin: "bot", ackedRevision: 4 }), { botSubscribed: true }))
        .toEqual({ display: state, needsMe: null });
    }
  });

  test("12. bot permission waits never enter the owner queue or handoff", () => {
    expect(display({ ...permission, origin: "bot" }, { botSubscribed: true })).toEqual({ display: "waiting_owner", needsMe: null });
    expect(display({ ...permission, origin: "bot" })).toEqual({ display: "waiting_owner", needsMe: null });
  });

  test("13. a subscribed bot has a bounded handoff window before owner attention", () => {
    const handoffUntil = new Date("2026-12-06T12:07:00Z");
    for (const [state, attention] of attentionStates) {
      const bot = row({ state, attention, origin: "bot" });
      expect(display(bot, { botSubscribed: true, requestInNeedsMe: true })).toEqual({ display: state, needsMe: null, handoffUntil });
      expect(display(bot, { botSubscribed: true, now: handoffUntil, workSyncedAt: handoffUntil }).needsMe).not.toBeNull();
      expect(display(bot, { botSubscribed: true }, { "pluginWork.botHandoffMinutes": 0 }).needsMe).not.toBeNull();
    }
  });

  test("14. a bot-origin wait or failure folds into its request when that request is in Needs Me", () => {
    for (const [state, attention] of attentionStates) {
      expect(display(row({ state, attention, origin: "bot" }), { requestInNeedsMe: true })).toEqual({ display: state, needsMe: null });
    }
  });

  test("15. a waiting question or external permission goes to blocked", () => {
    expect(display(question, { botSubscribed: true, requestInNeedsMe: true }))
      .toEqual({ display: "waiting_owner", needsMe: { zone: "blocked", reason: "question" } });
    expect(display(permission)).toEqual({ display: "waiting_owner", needsMe: { zone: "blocked", reason: "permission" } });
  });

  test("16. a failure goes to exception even if an earlier revision was acknowledged", () => {
    expect(display(row({ state: "failed", attention: "error", ackedRevision: 3 }), { botSubscribed: true, requestInNeedsMe: true }))
      .toEqual({ display: "failed", needsMe: { zone: "exception", reason: "error" } });
  });
});

test("plugin work has a dedicated refresh event topic", () => {
  expect(events.PLUGIN_WORK_CHANGED_TOPIC).toBe("plugin_work.changed");
});
