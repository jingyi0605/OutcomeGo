import {
  DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION,
  PLUGIN_NOTIFICATION_CATEGORIES,
  type PluginNotificationBotMessageLevel,
  type PluginNotificationCategory,
  type PluginNotificationDeliveryResult,
  type PluginNotificationSubscriptionResponse,
} from "@outcomego/contracts";
import { useEffect, useState } from "react";
import { api } from "../../../client/outcomego-api";
import { useI18n } from "../../../lib/i18n";
import { inputClass, PluginButton, PluginField, PluginSelect, usePluginOperation } from "./plugin-ui";

const defaultCategories: readonly PluginNotificationCategory[] = DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION.categories;

export function NotificationSettings({ connectionId, connectionStatus }: {
  connectionId: string;
  connectionStatus: string;
}) {
  const { locale, t } = useI18n();
  const [view, setView] = useState<PluginNotificationSubscriptionResponse | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [categories, setCategories] = useState(defaultCategories);
  const [level, setLevel] = useState<PluginNotificationBotMessageLevel>("final_only");
  const [testResult, setTestResult] = useState<PluginNotificationDeliveryResult | null>(null);
  const operation = usePluginOperation(async () => {});

  useEffect(() => {
    let cancelled = false;
    void api.pluginNotifications(connectionId).then((next) => {
      if (cancelled) return;
      setView(next);
      setEnabled(next.subscription?.enabled ?? false);
      setCategories(next.subscription?.categories ?? defaultCategories);
      setLevel(next.subscription?.botMessageLevel ?? "final_only");
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [connectionId, connectionStatus]);

  if (!view?.supported) return null;
  const { subscription } = view;
  const savedCategories = subscription?.categories ?? defaultCategories;
  const dirty = enabled !== (subscription?.enabled ?? false)
    || level !== (subscription?.botMessageLevel ?? "final_only")
    || categories.length !== savedCategories.length
    || categories.some((category) => !savedCategories.includes(category));
  const labels: Record<PluginNotificationCategory, string> = {
    action: t("Things I need to handle"),
    result: t("Outcome results"),
    todo: t("To-do reminders"),
    message: t("Bot chat messages"),
  };
  const formatTime = (time: string) => new Date(time).toLocaleString(locale);

  return (
    <section className="my-2 grid gap-3 rounded-xl border border-black/10 p-4 dark:border-white/10">
      <h4 className="text-[13px] font-medium">{t("Channel notifications")}</h4>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={enabled} disabled={operation.busy}
          onChange={(event) => setEnabled(event.target.checked)} />
        {t("Enable notifications")}
      </label>
      <fieldset className="grid gap-2 text-[13px]" disabled={operation.busy}>
        <legend className="mb-2 text-xs text-foreground-secondary">{t("Notification categories")}</legend>
        {PLUGIN_NOTIFICATION_CATEGORIES.map((category) => (
          <label key={category} className="flex items-center gap-2">
            <input type="checkbox" checked={categories.includes(category)} onChange={(event) => {
              const checked = event.target.checked;
              setCategories((current) => checked ? [...current, category] : current.filter((value) => value !== category));
            }} />
            {labels[category]}
          </label>
        ))}
      </fieldset>
      <PluginField label={t("Bot message level")}>
        <PluginSelect
          className={inputClass}
          label={t("Bot message level")}
          value={level}
          disabled={operation.busy || !categories.includes("message")}
          onChange={(value) => setLevel(value === "every_message" ? "every_message" : "final_only")}
          options={[
            { value: "final_only", label: t("Only final conclusions") },
            { value: "every_message", label: t("Every message") },
          ]}
        />
      </PluginField>
      <div className="flex flex-wrap gap-2">
        <PluginButton primary disabled={operation.busy || !dirty || !categories.length} onClick={() =>
          void operation.run(async () => {
            setTestResult(null);
            setView(await api.putPluginNotifications(connectionId, { enabled, categories, botMessageLevel: level }));
          }, t("Notification settings saved."), { refreshAfter: false })
        }>
          {t("Save")}
        </PluginButton>
        <PluginButton disabled={operation.busy || connectionStatus !== "ready"} onClick={() =>
          void operation.run(async () => {
            setTestResult(null);
            setTestResult(await api.testPluginNotification(connectionId));
            if (subscription) setView(await api.pluginNotifications(connectionId));
          }, undefined, { refreshAfter: false })
        }>
          {t("Send test notification")}
        </PluginButton>
      </div>
      {connectionStatus !== "ready" && (
        <p className="text-xs text-foreground-secondary">{t("Connect this account to send a test notification.")}</p>
      )}
      {subscription?.pausedByDisconnectAt && (
        <p className="text-xs text-foreground-secondary">{t("Notifications resume when this account reconnects.")}</p>
      )}
      {testResult?.status === "sent" && <p role="status" className="text-xs">{t("Test notification sent.")}</p>}
      {testResult?.status === "failed" && <p role="alert" className="break-words text-xs text-red-600 dark:text-red-400">{testResult.message}</p>}
      {subscription && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-foreground-secondary">
          <dt>{t("Last successful delivery")}</dt>
          <dd>{subscription.lastSucceededAt ? formatTime(subscription.lastSucceededAt) : "—"}</dd>
          {subscription.lastErrorMessage && <>
            <dt>{t("Last error")}</dt>
            <dd className="break-words">
              {subscription.lastErrorMessage}
              {subscription.lastErrorAt && <span className="block">{formatTime(subscription.lastErrorAt)}</span>}
            </dd>
          </>}
        </dl>
      )}
      {operation.feedback}
    </section>
  );
}
