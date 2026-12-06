import { isIP } from "node:net";
import {
  ApiError,
  normalizeComputerNetworkAddress,
  type PluginWebhookBaseUrlSettingsView,
} from "@outcomego/contracts";
import type { PrismaClient } from "@outcomego/db";
import { isLoopbackAddress } from "../../api-auth";

type SettingsDb = Pick<PrismaClient, "automationWebhookSettings">;

const invalidUrl = () => new ApiError(
  400,
  "invalid_plugin_webhook_base_url",
  "Enter an HTTP or HTTPS URL without credentials, a query string, or a fragment."
);

function isLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$|\.$/g, "");
  if (isIP(host)) return isLoopbackAddress(host) || normalizeComputerNetworkAddress(host) !== null;
  return !host.includes(".") || /\.(?:localhost|local|internal|home\.arpa)$/.test(host);
}

export function pluginWebhookBaseUrlView(value: string | null | undefined): PluginWebhookBaseUrlSettingsView {
  const text = value?.trim();
  if (!text) return { baseUrl: null, warning: null };
  const url = URL.parse(text);
  const authority = /^https?:\/\/([^/\\]+)(?:\/|$)/i.exec(text)?.[1];
  if (!url || !authority || authority.includes("@") || /[?#\\]/.test(text))
    throw invalidUrl();
  return {
    baseUrl: url.href.replace(/\/+$/, ""),
    warning: url.protocol === "http:" && !isLocalHostname(url.hostname)
      ? "HTTP does not encrypt webhook payloads. Use HTTPS for public hosts."
      : null,
  };
}

export function resolvePluginWebhookBaseUrl(persisted: string | null | undefined): PluginWebhookBaseUrlSettingsView {
  try {
    return pluginWebhookBaseUrlView(persisted ?? process.env.OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL);
  } catch {
    return { baseUrl: null, warning: null };
  }
}

export async function readPluginWebhookBaseUrl(db: SettingsDb): Promise<PluginWebhookBaseUrlSettingsView> {
  const settings = await db.automationWebhookSettings.findUnique({
    where: { id: "global" },
    select: { pluginWebhookBaseUrl: true },
  });
  return resolvePluginWebhookBaseUrl(settings?.pluginWebhookBaseUrl);
}

export async function savePluginWebhookBaseUrl(db: SettingsDb, input: unknown): Promise<PluginWebhookBaseUrlSettingsView> {
  if (!input || typeof input !== "object" || !("baseUrl" in input) || (input.baseUrl !== null && typeof input.baseUrl !== "string"))
    throw invalidUrl();
  const view = pluginWebhookBaseUrlView(input.baseUrl);
  const pluginWebhookBaseUrl = view.baseUrl ?? "";
  await db.automationWebhookSettings.upsert({
    where: { id: "global" },
    create: { id: "global", pluginWebhookBaseUrl },
    update: { pluginWebhookBaseUrl },
  });
  return view;
}

export function workWebhookPath(connectionId: string): string {
  return `/api/plugin-webhooks/${encodeURIComponent(connectionId)}`;
}
