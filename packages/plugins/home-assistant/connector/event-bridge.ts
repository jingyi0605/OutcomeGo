import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { HaAutomationTriggeredData, HaClient, HaStateChangedData } from "./client";
import { normalizeWatchRule } from "./config";
import {
  HaError,
  type HaToolDefinition,
  type HaWatchRule,
  type OutcomeGoPluginEvent,
} from "./types";

const MAX_BUFFER_SIZE = 500;
const MAX_WAIT_SECONDS = 25;
const MAX_POLL_LIMIT = 50;

interface BufferedEvent {
  seq: number;
  event: OutcomeGoPluginEvent;
}

export interface WatchRuleEntry {
  rule: HaWatchRule;
  source: "config" | "runtime";
}

function matchesPattern(value: string, pattern: string): boolean {
  const lowerVal = value.toLowerCase();
  const lowerPat = pattern.toLowerCase();
  if (!lowerPat.includes("*")) {
    return lowerVal === lowerPat;
  }
  const escaped = lowerPat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(lowerVal);
}

function matchesEntityOrDomain(entityId: string, rule: HaWatchRule): boolean {
  const normalized = entityId.toLowerCase();
  const domain = normalized.split(".")[0] ?? "";

  const hasEntityFilter = Boolean(rule.entityIds?.length);
  const hasDomainFilter = Boolean(rule.domains?.length);

  if (!hasEntityFilter && !hasDomainFilter) {
    return rule.eventType === "automation_triggered";
  }

  const entityMatched = hasEntityFilter
    ? rule.entityIds!.some((pat) => matchesPattern(normalized, pat))
    : false;
  const domainMatched = hasDomainFilter
    ? rule.domains!.some((d) => d.toLowerCase() === domain)
    : false;

  return entityMatched || domainMatched;
}

function includesCaseInsensitive(list: readonly string[] | undefined, value: string | undefined): boolean {
  if (!list || list.length === 0) return true;
  if (value === undefined) return false;
  const lower = value.toLowerCase();
  return list.some((candidate) => candidate.toLowerCase() === lower);
}

function makeEventId(prefix: string, bootId: string, seq: number, entityId: string): string {
  const raw = `ha:${prefix}:${bootId}:${seq}:${entityId}`;
  return raw.length <= 150 ? raw : raw.slice(0, 150);
}

export class HaEventBridge {
  private readonly bootId: string;
  private readonly staticRules: HaWatchRule[];
  private runtimeRules: HaWatchRule[] = [];
  private readonly stateFilePath: string | null;

  private seq = 0;
  private readonly buffer: BufferedEvent[] = [];
  private readonly cooldowns = new Map<string, number>();
  private readonly waiters = new Set<() => void>();
  private unsubscribers: Array<() => void> = [];

  constructor(
    private readonly client: HaClient,
    options: { bootId?: string } = {}
  ) {
    this.bootId =
      options.bootId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.staticRules = [...client.config.watchRules];
    this.stateFilePath = client.config.stateFilePath;
    this.loadRuntimeRules();

    this.unsubscribers.push(
      client.onStateChanged((data) => this.handleStateChanged(data)),
      client.onAutomationTriggered((data) => this.handleAutomationTriggered(data))
    );
  }

  private loadRuntimeRules(): void {
    if (!this.stateFilePath || !existsSync(this.stateFilePath)) return;
    try {
      const content = readFileSync(this.stateFilePath, "utf8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        const loaded: HaWatchRule[] = [];
        for (const [idx, entry] of parsed.entries()) {
          try {
            loaded.push(normalizeWatchRule(entry, `runtime-${idx + 1}`));
          } catch {
            // Skip malformed persisted entries without breaking startup
          }
        }
        this.runtimeRules = loaded;
      }
    } catch {
      this.runtimeRules = [];
    }
  }

  private saveRuntimeRules(): void {
    if (!this.stateFilePath) return;
    try {
      mkdirSync(dirname(this.stateFilePath), { recursive: true });
      const tmpPath = `${this.stateFilePath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmpPath, JSON.stringify(this.runtimeRules, null, 2), "utf8");
      renameSync(tmpPath, this.stateFilePath);
    } catch {
      // Non-fatal: rules remain active in memory even if state dir is read-only
    }
  }

  listRules(): WatchRuleEntry[] {
    return [
      ...this.staticRules.map((rule) => ({ rule, source: "config" as const })),
      ...this.runtimeRules.map((rule) => ({ rule, source: "runtime" as const })),
    ];
  }

  addRuntimeRule(rawRule: unknown): HaWatchRule {
    const fallbackId = `watch-${Date.now().toString(36)}`;
    const normalized = normalizeWatchRule(rawRule, fallbackId);
    if (this.staticRules.some((r) => r.id === normalized.id)) {
      throw new HaError(
        "VALIDATION_ERROR",
        `Rule id "${normalized.id}" conflicts with a static rule from HA_WATCH_RULES.`
      );
    }
    const existingIdx = this.runtimeRules.findIndex((r) => r.id === normalized.id);
    if (existingIdx >= 0) {
      this.runtimeRules[existingIdx] = normalized;
    } else {
      this.runtimeRules.push(normalized);
    }
    this.saveRuntimeRules();
    return normalized;
  }

  removeRuntimeRule(id: string): boolean {
    const trimmed = id.trim();
    if (this.staticRules.some((r) => r.id === trimmed)) {
      throw new HaError(
        "VALIDATION_ERROR",
        `Rule "${trimmed}" is defined in HA_WATCH_RULES and cannot be removed at runtime. Update account settings to change it.`
      );
    }
    const before = this.runtimeRules.length;
    this.runtimeRules = this.runtimeRules.filter((r) => r.id !== trimmed);
    if (this.runtimeRules.length !== before) {
      this.saveRuntimeRules();
      return true;
    }
    return false;
  }

  private getActiveRules(): HaWatchRule[] {
    return [...this.staticRules, ...this.runtimeRules];
  }

  private checkAndRecordCooldown(rule: HaWatchRule, entityId: string, nowMs: number): boolean {
    const cooldownMs = (rule.cooldownSeconds ?? 5) * 1000;
    if (cooldownMs <= 0) return true;
    const key = `${rule.id}::${entityId.toLowerCase()}`;
    const last = this.cooldowns.get(key);
    if (last !== undefined && nowMs - last < cooldownMs) {
      return false;
    }
    this.cooldowns.set(key, nowMs);
    if (this.cooldowns.size > 2000) {
      const cutoff = nowMs - 3600_000;
      for (const [k, ts] of this.cooldowns) {
        if (ts < cutoff) this.cooldowns.delete(k);
      }
    }
    return true;
  }

  private enqueueEvent(event: OutcomeGoPluginEvent): void {
    this.seq += 1;
    const finalEvent: OutcomeGoPluginEvent = {
      ...event,
      id: event.id.replace("__SEQ__", String(this.seq)).slice(0, 150),
    };
    this.buffer.push({ seq: this.seq, event: finalEvent });
    if (this.buffer.length > MAX_BUFFER_SIZE) {
      this.buffer.splice(0, this.buffer.length - MAX_BUFFER_SIZE);
    }
    for (const wake of this.waiters) {
      wake();
    }
    this.waiters.clear();
  }

  handleStateChanged(data: HaStateChangedData, nowMs = Date.now()): void {
    const { entity_id: entityId, old_state: oldState, new_state: newState } = data;
    if (!entityId || !newState) return;

    // Ignore pure attribute updates where state value itself did not change.
    const prevValue = oldState?.state;
    const nextValue = newState.state;
    if (prevValue !== undefined && prevValue === nextValue) {
      return;
    }

    for (const rule of this.getActiveRules()) {
      if ((rule.eventType ?? "state_changed") !== "state_changed") continue;
      if (!matchesEntityOrDomain(entityId, rule)) continue;
      if (!includesCaseInsensitive(rule.toStates, nextValue)) continue;
      if (!includesCaseInsensitive(rule.fromStates, prevValue)) continue;
      if (!this.checkAndRecordCooldown(rule, entityId, nowMs)) continue;

      const friendlyName =
        typeof newState.attributes?.friendly_name === "string" && newState.attributes.friendly_name
          ? newState.attributes.friendly_name
          : entityId;
      const fromText = prevValue ?? "unknown";
      const labelSuffix = rule.label ? ` [${rule.label}]` : "";

      this.enqueueEvent({
        id: makeEventId("state", this.bootId, 0, entityId).replace(":0:", ":__SEQ__:"),
        kind: "ha.state_changed",
        resourceId: entityId,
        occurredAt: newState.last_changed || new Date(nowMs).toISOString(),
        text: `[Home Assistant] ${friendlyName} (${entityId}) changed: ${fromText} -> ${nextValue}${labelSuffix}`,
      });
      return;
    }
  }

  handleAutomationTriggered(data: HaAutomationTriggeredData, nowMs = Date.now()): void {
    const entityId = typeof data.entity_id === "string" && data.entity_id ? data.entity_id : "automation.unknown";
    const name = typeof data.name === "string" && data.name ? data.name : entityId;
    const source = typeof data.source === "string" && data.source ? data.source : "";

    for (const rule of this.getActiveRules()) {
      if (rule.eventType !== "automation_triggered") continue;
      if (rule.entityIds?.length && !matchesEntityOrDomain(entityId, rule)) continue;
      if (!this.checkAndRecordCooldown(rule, entityId, nowMs)) continue;

      const labelSuffix = rule.label ? ` [${rule.label}]` : "";
      const sourceSuffix = source ? ` via ${source}` : "";

      this.enqueueEvent({
        id: makeEventId("auto", this.bootId, 0, entityId).replace(":0:", ":__SEQ__:"),
        kind: "ha.automation_triggered",
        resourceId: entityId,
        occurredAt: new Date(nowMs).toISOString(),
        text: `[Home Assistant] Automation triggered: ${name} (${entityId})${sourceSuffix}${labelSuffix}`,
      });
      return;
    }
  }

  private parseCursor(rawCursor: unknown): { bootId: string; seq: number } | null {
    if (typeof rawCursor !== "string" || !rawCursor.trim()) return null;
    const sep = rawCursor.lastIndexOf(":");
    if (sep <= 0) return null;
    const bootId = rawCursor.slice(0, sep);
    const seqNum = Number.parseInt(rawCursor.slice(sep + 1), 10);
    if (!Number.isFinite(seqNum) || seqNum < 0) return null;
    return { bootId, seq: seqNum };
  }

  private readAfter(afterSeq: number, limit: number): { events: OutcomeGoPluginEvent[]; lastSeq: number } {
    const matched = this.buffer.filter((entry) => entry.seq > afterSeq).slice(0, limit);
    if (matched.length === 0) {
      return { events: [], lastSeq: afterSeq };
    }
    return {
      events: matched.map((m) => m.event),
      lastSeq: matched[matched.length - 1]!.seq,
    };
  }

  async poll(
    args: { cursor?: string | number | null; waitSeconds?: number; limit?: number },
    signal?: AbortSignal
  ): Promise<{ events: OutcomeGoPluginEvent[]; cursor: string }> {
    // Ensure WebSocket subscription is active whenever OutcomeGo host starts polling.
    if (this.getActiveRules().length > 0 || !this.client.isWsConnected()) {
      void this.client.ensureWsConnected().catch(() => {
        // Retry on next poll window if HA is temporarily offline
      });
    }

    const parsed = this.parseCursor(args.cursor);
    if (!parsed || parsed.bootId !== this.bootId) {
      // Cold boot or connector restart: establish baseline cursor without replaying stale history.
      return {
        events: [],
        cursor: `${this.bootId}:${this.seq}`,
      };
    }

    const limit = Math.max(1, Math.min(MAX_POLL_LIMIT, Math.floor(args.limit ?? MAX_POLL_LIMIT)));
    const immediate = this.readAfter(parsed.seq, limit);
    if (immediate.events.length > 0) {
      return {
        events: immediate.events,
        cursor: `${this.bootId}:${immediate.lastSeq}`,
      };
    }

    const waitSeconds = Math.max(0, Math.min(MAX_WAIT_SECONDS, Number(args.waitSeconds ?? 0) || 0));
    if (waitSeconds > 0 && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.waiters.delete(finish);
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, waitSeconds * 1000);
        this.waiters.add(finish);
        signal?.addEventListener("abort", finish, { once: true });
      });
    }

    const afterWait = this.readAfter(parsed.seq, limit);
    return {
      events: afterWait.events,
      cursor: `${this.bootId}:${afterWait.lastSeq}`,
    };
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
    for (const wake of this.waiters) {
      wake();
    }
    this.waiters.clear();
  }
}

export function createHostEventsPollTool(bridge: HaEventBridge): HaToolDefinition {
  return {
    name: "_host_events_poll",
    description:
      "Internal OutcomeGo host event poller for Home Assistant real-time watch rules. Hidden from model tool lists.",
    minProfile: "read_only",
    _meta: {
      "outcomego/hostOnly": true,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cursor: {
          type: ["string", "number", "null"],
          description: "Opaque poll cursor returned by the previous _host_events_poll call.",
        },
        waitSeconds: {
          type: "number",
          minimum: 0,
          maximum: 25,
          description: "Long-poll wait window in seconds (0-25).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum number of events to return in this batch.",
        },
      },
    },
    run: async (args, _client, signal) => {
      return bridge.poll(
        {
          cursor: args.cursor as string | number | null | undefined,
          waitSeconds: typeof args.waitSeconds === "number" ? args.waitSeconds : undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
        },
        signal
      );
    },
  };
}
