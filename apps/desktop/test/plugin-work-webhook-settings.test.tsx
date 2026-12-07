import { expect, mock, test } from "bun:test";
import { OutcomeGoClientError } from "@outcomego/client-core";
import type { PluginConnectionView } from "@outcomego/contracts";
import type { PluginConfigurationInput } from "@outcomego/contracts/plugin-management";
import { parseHTML } from "linkedom";
import { act } from "react";

const id = "dsh-account";
const webhookPath = `/api/plugin-webhooks/${id}`;
const routePath = "/api/server-settings/plugin-webhook-base-url";
const serverWarning = "HTTP does not encrypt webhook payloads. Use HTTPS for public hosts.";
let receiverUrl: string | null = null;
let receivedAt: string | null = null;
const configuration = mock(async (_id: string) => ({
  supportsWorkWebhook: true, webhookPath, webhookUrl: null, webhookReceivedAt: null,
  values: { excludedWorkspaceIds: "old-id" }, configuredSecrets: [],
}));
const statuses = mock(async (ids: readonly string[]) => ({
  connections: [{
    id: ids[0], supportsWorkWebhook: true, webhookPath,
    webhookUrl: receiverUrl ? receiverUrl + webhookPath : null, webhookReceivedAt: receivedAt,
  }],
}));
const saveConfiguration = mock(async (_id: string, _input: PluginConfigurationInput) => ({}));
const connect = mock(async () => ({}));
const pair = mock(async (_id: string, _input: { hostUrl: string; username: string; password: string }) => ({ ok: true }));
const request = mock(async (_path: string, options?: RequestInit) => {
  if (options?.method === "PUT") receiverUrl = JSON.parse(String(options.body)).baseUrl?.replace(/\/$/, "") ?? null;
  return { baseUrl: receiverUrl, warning: receiverUrl?.startsWith("http://public.") ? serverWarning : null };
});

mock.module("../src/renderer/client/http", () => ({ request, ClientError: OutcomeGoClientError }));
mock.module("../src/renderer/client/outcomego-api", () => ({
  api: {
    pluginConfiguration: configuration,
    pluginConnectionStatuses: statuses,
    savePluginConfiguration: saveConfiguration,
    connectPlugin: connect,
    pairDshAccount: pair,
  },
}));

test("an expanded DSH-WEB account copies the receiving address, saves only work fields and polls for the test receipt", async () => {
  const { window, document } = parseHTML("<!doctype html><html><body><main></main></body></html>");
  const clipboard = mock(async (_text: string) => {});
  const storage = { getItem: () => "en" };
  const navigation = { language: "en", clipboard: { writeText: clipboard } };
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(window, "navigator", { configurable: true, value: navigation });
  Object.defineProperty(window.HTMLElement.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.assign(document, { oninput: null });
  const { Event: DomEvent, CustomEvent: DomCustomEvent } = window;
  for (const [key, value] of Object.entries({
    window, document, navigator: navigation, localStorage: storage,
    HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement,
    Event: DomEvent, CustomEvent: DomCustomEvent,
    matchMedia: () => ({ matches: true }), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const { I18nProvider } = await import("../src/renderer/lib/i18n");
  const { PluginAccountRow } = await import("../src/renderer/components/outcomego/plugins/plugin-accounts");
  const { PluginWebhookBaseUrlSettings } = await import("../src/renderer/components/outcomego/settings/plugin-webhook-base-url");
  const { OUTCOMEGO_DEEP_LINK_EVENT } = await import("../src/renderer/lib/app-deep-links");
  const root = createRoot(document.querySelector("main")!);
  const connection: PluginConnectionView = {
    id, webhookPath, supportsWorkWebhook: true, webhookUrl: null, webhookReceivedAt: null,
    pluginKey: "dsh-web", connectorKey: "dsh-web", name: "DSH-WEB", alias: "work",
    revision: new Date(0).toISOString(), status: "ready", statusMessage: null, configured: true,
    transport: "http", auth: "token", instructions: "", authorizationUrl: null, oauthRedirectUrl: null,
    canAuthenticate: false, command: null, tools: [],
  };
  const open = (alias: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${alias} account settings"]`)!.click();
  const type = (label: string, value: string) => act(async () => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  const submit = (selector: string) => act(async () => {
    document.querySelector(selector)!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  });
  const accountSelector = '[aria-label="DSH-WEB webhooks"]';
  const statusText = () => document.querySelector(`${accountSelector} [role="status"]`)?.textContent;
  const serverForm = '[data-settings-anchor="plugin-webhook-base-url"] form';
  const testUrl = "http://public.example.com/outcomego";
  try {
    const account = (value: PluginConnectionView) => (
      <PluginAccountRow connection={value} busy={false} onRename={async () => true} onConnect={connect} onRemove={() => {}} onCancelAuthentication={() => {}}>
        <span>Other account settings</span>
      </PluginAccountRow>
    );
    await act(async () => root.render(
      <I18nProvider>
        <PluginWebhookBaseUrlSettings />
        {account(connection)}
        {account({ ...connection, id: "unrelated", alias: "other", supportsWorkWebhook: undefined })}
      </I18nProvider>
    ));
    expect(request).toHaveBeenCalledWith(routePath);
    expect(statuses).not.toHaveBeenCalled();
    await act(async () => open("other"));
    expect(document.querySelector(accountSelector)).toBeNull();
    await act(async () => open("work"));
    const panel = document.querySelector(accountSelector)!;
    expect(panel.querySelector("code")?.textContent).toBe(webhookPath);
    const wizard = 'form[aria-label="One-time LAN setup"]';
    const password = crypto.randomUUID();
    await type("LAN username", "owner");
    await type("LAN password", password);
    await submit(wizard);
    expect(pair).toHaveBeenCalledWith(id, { hostUrl: "http://127.0.0.1:13080", username: "owner", password });
    expect(document.querySelector<HTMLInputElement>('input[aria-label="LAN password"]')?.value).toBe("");
    expect(document.querySelector(wizard)?.textContent).toContain("webhook delivery verified");
    expect(statusText()).toContain("No webhook received yet.");
    expect(statusText()).toContain("Polling only");
    const navigate = mock((_event: Event) => {});
    window.addEventListener(OUTCOMEGO_DEEP_LINK_EVENT, navigate);
    await act(async () => panel.querySelector("a")!.click());
    expect((navigate.mock.calls[0]![0] as CustomEvent).detail.url).toBe("outcomego://app/v1/settings?id=plugin-webhook-base-url");
    expect([...panel.querySelectorAll("li")].map((step) => step.textContent)).toEqual([
      expect.stringContaining("save an address"),
      expect.stringContaining("session.completed, session.failed, session.permission_requested, session.question_asked"),
      expect.stringContaining("Paste the secret"), expect.stringContaining("Send Test"),
    ]);

    await type("Webhook receiving server URL", `${testUrl}/`);
    await submit(serverForm);
    expect(request).toHaveBeenLastCalledWith(routePath, { method: "PUT", body: JSON.stringify({ baseUrl: `${testUrl}/` }) });
    expect(document.querySelector('[aria-label="Plugin webhooks"] [role="status"]')?.textContent).toBe(serverWarning);
    expect(panel.querySelector("code")?.textContent).toBe(testUrl + webhookPath);
    expect(panel.querySelector("a")).toBeNull();
    await act(async () => panel.querySelector("button")!.click());
    expect(clipboard).toHaveBeenCalledWith(testUrl + webhookPath);

    await type("Webhook secret", "fixture-secret");
    await type("Excluded workspaces", "workspace-1, workspace-2");
    await submit(`${accountSelector} form`);
    expect(saveConfiguration).toHaveBeenLastCalledWith(id, {
      values: { excludedWorkspaceIds: "workspace-1, workspace-2" },
      secrets: { webhookSecret: { action: "replace", value: "fixture-secret" } },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Webhook secret"]')?.value).toBe("");
    expect(statusText()).toContain("Polling only");
    receivedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    await act(async () => {
      await Bun.sleep(3_050);
    });
    expect(statusText()).toBe("Last webhook received: 2 minutes ago");
    await type("Excluded workspaces", "");
    await submit(`${accountSelector} form`);
    expect(saveConfiguration).toHaveBeenLastCalledWith(id, { values: { excludedWorkspaceIds: "" } });
    await type("Webhook receiving server URL", "");
    await submit(serverForm);
    expect(request).toHaveBeenLastCalledWith(routePath, { method: "PUT", body: JSON.stringify({ baseUrl: null }) });
    expect(panel.querySelector("code")?.textContent).toBe(webhookPath);
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window.HTMLElement.prototype, "getClientRects");
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 10_000);
