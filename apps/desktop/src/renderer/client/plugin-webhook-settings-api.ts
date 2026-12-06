import type { PluginWebhookBaseUrlSettingsView } from "@outcomego/contracts/plugin-management";
import { request } from "./http";

const path = "/api/server-settings/plugin-webhook-base-url";

export const PLUGIN_WEBHOOK_BASE_URL_CHANGED = "outcomego:plugin-webhook-base-url-changed";

export const pluginWebhookSettingsApi = {
  get: () => request<PluginWebhookBaseUrlSettingsView>(path),
  save: (baseUrl: string | null) =>
    request<PluginWebhookBaseUrlSettingsView>(path, {
      method: "PUT",
      body: JSON.stringify({ baseUrl }),
    }),
};
