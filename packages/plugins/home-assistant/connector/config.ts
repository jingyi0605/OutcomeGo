import { join } from "node:path";
import { HaError, type HaAccessProfile, type HaConfig, type HaWatchRule } from "./types";

const VALID_PROFILES: ReadonlySet<HaAccessProfile> = new Set([
  "read_only",
  "device_control",
  "admin",
]);

export function sanitizeSecrets(text: string, token?: string): string {
  let clean = text;
  if (token && token.length >= 4) {
    clean = clean.split(token).join("[REDACTED]");
  }
  return clean.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
}

export function formatToolError(error: unknown, token?: string): string {
  if (error instanceof HaError) {
    const safe = sanitizeSecrets(error.message, token);
    if (error.code === "UNAUTHORIZED") {
      return `Authentication failed: ${safe}`;
    }
    return `[${error.code}] ${safe}`;
  }
  const message = error instanceof Error ? error.message : String(error || "Home Assistant request failed");
  return `[UPSTREAM_ERROR] ${sanitizeSecrets(message, token)}`;
}

/**
 * Validates HA_BASE_URL. Supports HTTPS as well as LAN, localhost, Tailscale (100.64.0.0/10),
 * and local mDNS HTTP URLs reachable from the Bot Computer, while rejecting non-web schemes,
 * embedded credentials, query strings, and URL fragments.
 */
export function normalizeHaBaseUrl(raw: string): { baseUrl: string; wsUrl: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new HaError("CONFIG_ERROR", "HA_BASE_URL is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HaError(
      "CONFIG_ERROR",
      "HA_BASE_URL must be a valid HTTP or HTTPS URL (for example http://192.168.1.50:8123)."
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HaError("CONFIG_ERROR", "HA_BASE_URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new HaError("CONFIG_ERROR", "HA_BASE_URL must not contain embedded credentials.");
  }
  if (parsed.hash || parsed.search) {
    throw new HaError("CONFIG_ERROR", "HA_BASE_URL must not contain query parameters or fragments.");
  }
  const baseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${wsProtocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}/api/websocket`;
  return { baseUrl, wsUrl };
}

export function parseAccessProfile(raw: string | undefined): HaAccessProfile {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized) return "device_control";
  if (VALID_PROFILES.has(normalized as HaAccessProfile)) {
    return normalized as HaAccessProfile;
  }
  throw new HaError(
    "CONFIG_ERROR",
    `Invalid HA_ACCESS_PROFILE "${raw}". Expected one of: read_only, device_control, admin.`
  );
}

export function parseDomainList(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  for (const part of (raw ?? "").split(/[\s,;]+/)) {
    const domain = part.trim().toLowerCase().replace(/\.$/, "");
    if (domain && /^[a-z0-9_]+$/.test(domain)) {
      result.add(domain);
    }
  }
  return result;
}

/**
 * Parses HA_WATCH_RULES from either:
 * 1) A JSON array of HaWatchRule objects, or
 * 2) Comma/newline-separated shorthand items:
 *    - "binary_sensor.front_door" (exact entity)
 *    - "binary_sensor.front_door=on" (entity + target state)
 *    - "binary_sensor.*" or "lock" (domain wildcard)
 *    - "automation_triggered" (watch automation triggers)
 */
export function parseWatchRules(raw: string | undefined): HaWatchRule[] {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new HaError("CONFIG_ERROR", "HA_WATCH_RULES JSON is malformed.");
    }
    if (!Array.isArray(parsed)) {
      throw new HaError("CONFIG_ERROR", "HA_WATCH_RULES JSON must be an array of watch rules.");
    }
    return parsed.map((entry, idx) => normalizeWatchRule(entry, `config-${idx + 1}`));
  }

  const rules: HaWatchRule[] = [];
  const entries = trimmed
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const [idx, item] of entries.entries()) {
    if (item === "automation_triggered") {
      rules.push({
        id: `config-${idx + 1}`,
        eventType: "automation_triggered",
        cooldownSeconds: 5,
      });
      continue;
    }
    const eqIndex = item.indexOf("=");
    const target = (eqIndex >= 0 ? item.slice(0, eqIndex) : item).trim().toLowerCase();
    const stateFilter = eqIndex >= 0 ? item.slice(eqIndex + 1).trim() : "";
    const toStates = stateFilter
      ? stateFilter.split("|").map((s) => s.trim()).filter(Boolean)
      : undefined;

    if (!target) continue;
    if (target.endsWith(".*")) {
      rules.push({
        id: `config-${idx + 1}`,
        domains: [target.slice(0, -2)],
        toStates,
        eventType: "state_changed",
        cooldownSeconds: 5,
      });
    } else if (!target.includes(".")) {
      rules.push({
        id: `config-${idx + 1}`,
        domains: [target],
        toStates,
        eventType: "state_changed",
        cooldownSeconds: 5,
      });
    } else {
      rules.push({
        id: `config-${idx + 1}`,
        entityIds: [target],
        toStates,
        eventType: "state_changed",
        cooldownSeconds: 5,
      });
    }
  }
  return rules;
}

export function normalizeWatchRule(raw: unknown, fallbackId: string): HaWatchRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HaError("VALIDATION_ERROR", "Each watch rule must be an object.");
  }
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === "string" && obj.id.trim()
      ? obj.id.trim().slice(0, 64)
      : fallbackId;
  const eventType =
    obj.eventType === "automation_triggered" ? "automation_triggered" : "state_changed";
  const stringList = (value: unknown, lower = false): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const cleaned = value
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => (lower ? v.trim().toLowerCase() : v.trim()));
    return cleaned.length ? cleaned : undefined;
  };
  const entityIds = stringList(obj.entityIds, true);
  const domains = stringList(obj.domains, true);
  const toStates = stringList(obj.toStates, false);
  const fromStates = stringList(obj.fromStates, false);
  if (eventType === "state_changed" && !entityIds?.length && !domains?.length) {
    throw new HaError(
      "VALIDATION_ERROR",
      `Watch rule "${id}" for state_changed must specify at least one entityIds or domains filter.`
    );
  }
  const rawCooldown =
    typeof obj.cooldownSeconds === "number" && Number.isFinite(obj.cooldownSeconds)
      ? obj.cooldownSeconds
      : 5;
  const cooldownSeconds = Math.max(0, Math.min(3600, Math.floor(rawCooldown)));
  const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim().slice(0, 120) : undefined;
  return { id, entityIds, domains, toStates, fromStates, eventType, cooldownSeconds, label };
}

export function loadHaConfig(env: NodeJS.ProcessEnv = process.env): HaConfig {
  const { baseUrl, wsUrl } = normalizeHaBaseUrl(env.HA_BASE_URL ?? "");
  const accessToken = (env.HA_ACCESS_TOKEN ?? "").trim();
  if (!accessToken) {
    throw new HaError("CONFIG_ERROR", "HA_ACCESS_TOKEN is required.");
  }
  const accessProfile = parseAccessProfile(env.HA_ACCESS_PROFILE);
  const allowedHighRiskDomains = parseDomainList(env.HA_ALLOWED_HIGH_RISK_DOMAINS);
  const watchRules = parseWatchRules(env.HA_WATCH_RULES);
  const stateDir =
    env.OUTCOMEGO_PLUGIN_STATE_DIR?.trim() ||
    env.OPENTEAM_PLUGIN_STATE_DIR?.trim() ||
    "";
  const stateFilePath = stateDir ? join(stateDir, "ha-watch-rules.json") : null;
  return {
    baseUrl,
    wsUrl,
    accessToken,
    accessProfile,
    allowedHighRiskDomains,
    watchRules,
    stateFilePath,
  };
}
