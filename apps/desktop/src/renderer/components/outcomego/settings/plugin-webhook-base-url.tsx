import type { PluginWebhookBaseUrlSettingsView } from "@outcomego/contracts/plugin-management";
import { useEffect, useState } from "react";
import { ClientError } from "../../../client/http";
import { PLUGIN_WEBHOOK_BASE_URL_CHANGED, pluginWebhookSettingsApi } from "../../../client/plugin-webhook-settings-api";
import { useI18n } from "../../../lib/i18n";
import { SectionLabel, SettingsGroup, SettingsRow, settingsInput, settingsPrimaryButton } from "./ui";

const title = "Webhook receiving server URL";

export function PluginWebhookBaseUrlSettings() {
  const { t } = useI18n();
  const [view, setView] = useState<PluginWebhookBaseUrlSettingsView | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | null>("load");
  const [error, setError] = useState("");
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    let active = true;
    void pluginWebhookSettingsApi.get().then((next) => {
      if (!active) return;
      setView(next);
      setDraft(next.baseUrl ?? "");
    }).catch((cause) => {
      if (!active) return;
      if (cause instanceof ClientError && cause.status === 404) setUnsupported(true);
      else setError("Could not load webhook settings.");
    }).finally(() => {
      if (active) setBusy(null);
    });
    return () => { active = false; };
  }, []);

  const save = async () => {
    if (!view || busy || draft.trim() === (view.baseUrl ?? "")) return;
    setBusy("save");
    setError("");
    try {
      const next = await pluginWebhookSettingsApi.save(draft.trim() || null);
      setView(next);
      setDraft(next.baseUrl ?? "");
      window.dispatchEvent(new Event(PLUGIN_WEBHOOK_BASE_URL_CHANGED));
    } catch (cause) {
      setError(cause instanceof ClientError && cause.code === "invalid_plugin_webhook_base_url"
        ? "Enter an HTTP or HTTPS URL without credentials, a query string, or a fragment."
        : "Could not save the webhook receiving server URL.");
    } finally {
      setBusy(null);
    }
  };

  if (unsupported) return null;
  return (
    <section className="my-7" aria-label={t("Plugin webhooks")}>
      <SectionLabel>{t("Plugin webhooks")}</SectionLabel>
      <SettingsGroup>
        <SettingsRow
          anchors={["plugin-webhook-base-url"]}
          title={title}
          description={t("Use an HTTP or HTTPS address that DSH-WEB can reach. A port or path prefix is allowed. Clear the field and save to remove the address.")}
          stackControl
          descriptionBelow
          control={
            <form className="flex min-w-0 flex-wrap items-center justify-end gap-2" onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}>
              <input
                aria-label={t(title)}
                className={`${settingsInput} min-w-[180px] flex-1 basis-[220px]`}
                disabled={busy !== null || !view}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError("");
                }}
                placeholder="https://hooks.example.com/outcomego"
                type="url"
                value={draft}
              />
              <button className={settingsPrimaryButton} disabled={busy !== null || !view || draft.trim() === (view.baseUrl ?? "")} type="submit">
                {busy === "save" ? t("Saving…") : t("Save")}
              </button>
            </form>
          }
        />
      </SettingsGroup>
      {busy === "load" && <p className="px-2 text-xs text-foreground-secondary" role="status">{t("Loading webhook settings…")}</p>}
      {view?.warning && <p className="mt-2 px-2 text-xs text-amber-700 dark:text-amber-400" role="status">
        {t("HTTP does not encrypt webhook payloads. Use HTTPS for public hosts.")}
      </p>}
      {error && <p className="mt-2 px-2 text-xs text-destructive" role="alert">{t(error)}</p>}
    </section>
  );
}
