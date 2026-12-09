import { HaError, type HaAccessProfile, type HaConfig, type HaToolDefinition } from "./types";

const PROFILE_RANK: Record<HaAccessProfile, number> = {
  read_only: 0,
  device_control: 1,
  admin: 2,
};

/** Domains blocked for write/control calls unless explicitly listed in HA_ALLOWED_HIGH_RISK_DOMAINS. */
export const DEFAULT_HIGH_RISK_DOMAINS: ReadonlySet<string> = new Set([
  "lock",
  "alarm_control_panel",
  "siren",
]);

/** System/admin service domains blocked under device_control (require admin profile). */
export const ADMIN_ONLY_SERVICE_DOMAINS: ReadonlySet<string> = new Set([
  "homeassistant",
  "hassio",
  "recorder",
  "logger",
  "system_log",
  "backup",
  "update",
  "config",
  "shell_command",
  "python_script",
  "rest_command",
]);

/** Safe read-like or device-friendly homeassistant services still allowed in device_control. */
const DEVICE_CONTROL_ALLOWED_HA_SERVICES: ReadonlySet<string> = new Set([
  "turn_on",
  "turn_off",
  "toggle",
  "update_entity",
]);

export function isProfileAtLeast(
  current: HaAccessProfile,
  required: HaAccessProfile
): boolean {
  return PROFILE_RANK[current] >= PROFILE_RANK[required];
}

export function isToolAllowedForProfile(
  tool: Pick<HaToolDefinition, "minProfile" | "_meta">,
  profile: HaAccessProfile
): boolean {
  if (tool._meta?.["outcomego/hostOnly"] === true) return true;
  return isProfileAtLeast(profile, tool.minProfile);
}

export function assertToolAllowed(
  tool: Pick<HaToolDefinition, "name" | "minProfile" | "_meta">,
  config: HaConfig
): void {
  if (!isToolAllowedForProfile(tool, config.accessProfile)) {
    throw new HaError(
      "POLICY_DENIED",
      `Tool "${tool.name}" requires HA_ACCESS_PROFILE="${tool.minProfile}", but this account is configured as "${config.accessProfile}". Update HA_ACCESS_PROFILE in account settings to enable it.`
    );
  }
}

export function assertServiceCallAllowed(
  domain: string,
  service: string,
  entityIds: readonly string[],
  config: HaConfig
): void {
  const normalizedDomain = domain.trim().toLowerCase();
  const normalizedService = service.trim().toLowerCase();

  if (config.accessProfile === "read_only") {
    throw new HaError(
      "POLICY_DENIED",
      `Service calls (${normalizedDomain}.${normalizedService}) are blocked in read_only profile.`
    );
  }

  if (
    config.accessProfile === "device_control" &&
    ADMIN_ONLY_SERVICE_DOMAINS.has(normalizedDomain) &&
    !(normalizedDomain === "homeassistant" && DEVICE_CONTROL_ALLOWED_HA_SERVICES.has(normalizedService))
  ) {
    throw new HaError(
      "POLICY_DENIED",
      `Service "${normalizedDomain}.${normalizedService}" requires HA_ACCESS_PROFILE="admin".`
    );
  }

  const domainsToCheck = new Set<string>([normalizedDomain]);
  for (const entityId of entityIds) {
    const entityDomain = entityId.trim().toLowerCase().split(".")[0];
    if (entityDomain) domainsToCheck.add(entityDomain);
  }

  for (const candidate of domainsToCheck) {
    if (
      DEFAULT_HIGH_RISK_DOMAINS.has(candidate) &&
      !config.allowedHighRiskDomains.has(candidate)
    ) {
      throw new HaError(
        "POLICY_DENIED",
        `Control of high-risk domain "${candidate}" is blocked by default. Add "${candidate}" to HA_ALLOWED_HIGH_RISK_DOMAINS in account settings to allow it.`
      );
    }
  }
}
