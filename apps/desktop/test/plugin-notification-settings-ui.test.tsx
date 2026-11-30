import { expect, mock, test } from "bun:test";
import type { PluginNotificationSubscriptionView } from "@outcomego/contracts";
import { parseHTML } from "linkedom";
import { act } from "react";

const now = "2026-11-30T08:00:00.000Z";
const secondAccount: PluginNotificationSubscriptionView = {
  id: "subscription-2", connectionId: "second", enabled: true, categories: ["action"], botMessageLevel: "final_only",
  pausedByDisconnectAt: null, lastSucceededAt: now, lastErrorCode: null, lastErrorMessage: null,
  lastErrorAt: null, createdAt: now, updatedAt: now,
};
const read = mock(async (id: string) => ({
  supported: id !== "unsupported", subscription: id === "second" ? secondAccount : null,
}));
const send = mock(async (_id: string) => ({
  status: "failed", code: "signature", message: "请检查签名。", retryable: false,
}));
mock.module("../src/renderer/client/outcomego-api", () => ({
  api: { pluginNotifications: read, testPluginNotification: send },
}));

test("notification settings are per account and test-send works before subscribing", async () => {
  const { window, document } = parseHTML("<html><body><main></main></body></html>");
  const storage = { getItem: () => "en" };
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window, document, navigator: window.navigator, localStorage: storage,
    DocumentFragment: function () { return document.createDocumentFragment(); },
    matchMedia: () => ({ matches: true }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  Object.defineProperty(window.HTMLElement.prototype, "getClientRects", { configurable: true, value: () => [] });
  const { createRoot } = await import("react-dom/client");
  const { I18nProvider } = await import("../src/renderer/lib/i18n");
  const { NotificationSettings } = await import("../src/renderer/components/outcomego/plugins/notification-settings");
  const root = createRoot(document.querySelector("main")!);
  try {
    await act(async () => root.render(
      <I18nProvider>
        <div id="first"><NotificationSettings connectionId="first" connectionStatus="ready" /></div>
        <div id="second"><NotificationSettings connectionId="second" connectionStatus="ready" /></div>
        <div id="unsupported"><NotificationSettings connectionId="unsupported" connectionStatus="ready" /></div>
      </I18nProvider>
    ));
    expect(read.mock.calls.map(([id]) => id)).toEqual(["first", "second", "unsupported"]);
    expect(document.querySelector("#unsupported section")).toBeNull();
    expect(document.querySelector("#first dl")).toBeNull();
    expect(document.querySelector("#second dl")?.textContent).toContain("Last successful delivery");
    const button = [...document.querySelectorAll<HTMLButtonElement>("#first button")]
      .find((element) => element.textContent === "Send test notification");
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
    expect(send).toHaveBeenCalledWith("first");
    expect(document.querySelector("#first [role=alert]")?.textContent).toBe("请检查签名。");
    expect(document.querySelector("#second [role=alert]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window.HTMLElement.prototype, "getClientRects");
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
