import type { PluginConnectionView } from "@outcomego/contracts";
import type { PluginConfigurationInput, PluginConfigurationView, PluginWorkWebhookView } from "@outcomego/contracts/plugin-management";
import { useEffect, useState } from "react";
import { api } from "../../../client/outcomego-api";
import { PLUGIN_WEBHOOK_BASE_URL_CHANGED } from "../../../client/plugin-webhook-settings-api";
import { useI18n } from "../../../lib/i18n";
import { SettingsLink, settingsPrimaryButton } from "../settings/ui";
import { inputClass, PluginButton, PluginField } from "./plugin-ui";
import { DshPairing } from "./dsh-pairing";

const secretKey = "webhookSecret";
const exclusionsKey = "excludedWorkspaceIds";
const pollMs = 3_000;

export const isDshWorkField = (key: string) => key === secretKey || key === exclusionsKey;
export const supportsDshWorkWebhook = (connection: Pick<PluginConnectionView, "pluginKey" | "supportsWorkWebhook">) =>
  connection.pluginKey === "dsh-web" && connection.supportsWorkWebhook === true;

export function DshWorkWebhookSettings({ connection, busy, onPaired }: { connection: PluginConnectionView; busy?: boolean; onPaired?: () => Promise<unknown> }) {
  const { locale, t } = useI18n();
  const id = connection.id;
  const [config, setConfig] = useState<PluginConfigurationView | null>(null);
  const [live, setLive] = useState<PluginWorkWebhookView | null>(null);
  const [secret, setSecret] = useState("");
  const [exclusionsDraft, setExclusionsDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let timeout: number | undefined;
    let pollVersion = 0;
    const poll = async () => {
      window.clearTimeout(timeout);
      const version = ++pollVersion;
      try {
        const result = await api.pluginConnectionStatuses([id]);
        const status = result.connections.find((row) => row.id === id);
        if (active && version === pollVersion && status?.supportsWorkWebhook) setLive(status);
      } catch {} finally {
        if (active && version === pollVersion) timeout = window.setTimeout(poll, pollMs);
      }
    };
    const refresh = () => void poll();
    void api.pluginConfiguration(id).then((next) => {
      if (active) setConfig(next);
    }).catch(() => {
      if (active) setError("Could not load webhook settings.");
    });
    refresh();
    window.addEventListener(PLUGIN_WEBHOOK_BASE_URL_CHANGED, refresh);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      window.removeEventListener(PLUGIN_WEBHOOK_BASE_URL_CHANGED, refresh);
    };
  }, [id]);

  const webhook = live ?? (config?.supportsWorkWebhook ? config : connection);
  const address = webhook.webhookUrl ?? webhook.webhookPath;
  const received = Date.parse(webhook.webhookReceivedAt ?? "");
  const minutes = Number.isFinite(received) ? Math.max(0, Math.floor((Date.now() - received) / 60_000)) : null;
  const hasSecret = config?.configuredSecrets.includes(secretKey);
  const savedExclusions = String(config?.values[exclusionsKey] ?? "");
  const exclusions = exclusionsDraft ?? savedExclusions;
  const changes: PluginConfigurationInput = {
    ...(exclusions.trim() !== savedExclusions ? { values: { [exclusionsKey]: exclusions.trim() } } : {}),
    ...(secret.trim() ? { secrets: { [secretKey]: { action: "replace", value: secret.trim() } } } : {}),
  };

  const save = async (input: PluginConfigurationInput) => {
    if (!config || busy || saving) return;
    setSaving(true);
    setError("");
    try {
      await api.savePluginConfiguration(id, input);
      if (input.secrets?.[secretKey]) setSecret("");
      if (input.values) setExclusionsDraft(null);
      setConfig((current) => current && {
        ...current,
        configuredSecrets: input.secrets?.[secretKey]
          ? [...current.configuredSecrets.filter((key) => key !== secretKey), ...(input.secrets[secretKey].action === "replace" ? [secretKey] : [])]
          : current.configuredSecrets,
        values: { ...current.values, ...input.values },
      });
    } catch {
      setError("Could not save account webhook settings. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      setError("Could not copy the webhook address.");
    }
  };

  return (
    <section className="grid gap-3 rounded-xl bg-black/5 p-3 text-[12px] dark:bg-white/5" aria-label={t("DSH-WEB webhooks")}>
      <h4 className="text-[13px] font-medium">{t("DSH-WEB webhooks")}</h4>
      <div className="grid gap-1">
        <span className="text-foreground-secondary">{t(webhook.webhookUrl ? "Webhook receiving address" : "Webhook receiving path")}</span>
        {address && <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 select-all break-all">{address}</code>
          <PluginButton onClick={() => void copy(address)}>{t(copied === address ? "Copied" : "Copy")}</PluginButton>
        </div>}
      </div>
      {!webhook.webhookUrl && <p className="text-foreground-secondary">
        {t("Set the webhook receiving server URL first.")} {" "}
        <SettingsLink anchor="plugin-webhook-base-url">{t("Open Server settings")}</SettingsLink>
      </p>}
      <ol className="list-decimal space-y-1 pl-5 text-foreground-secondary">
        <li>{t("In Server settings, save an address that DSH-WEB can reach.")}</li>
        <li>{t("In DSH-WEB, create a webhook destination with the full receiving address. Select these four events and copy the secret DSH-WEB generates:")}{" "}
          <code className="break-words">session.completed, session.failed, session.permission_requested, session.question_asked</code>
        </li>
        <li>{t("Paste the secret below and save it in OutcomeGo.")}</li>
        <li>{t("In DSH-WEB, select Send Test and check the receipt time below.")}</li>
      </ol>
      <div role="status" className="text-foreground-secondary">
        {minutes === null ? t("No webhook received yet.") : t("Last webhook received: {when}", {
          when: minutes === 0 ? t("Just now") : new Intl.RelativeTimeFormat(locale).format(-minutes, "minute"),
        })}
        {(!webhook.webhookUrl || (config && !hasSecret) || minutes === null) && <p>{t("Polling only until webhook delivery is confirmed. Completion, failure, and permission events may be missed.")}</p>}
      </div>
      <p className="text-foreground-secondary">{t("Permission requests can remain visible until the session turn ends. They only apply to sessions with approval prompts enabled.")}</p>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (changes.values || changes.secrets) void save(changes);
      }}>
        <fieldset className="grid gap-2" disabled={!config || busy || saving}>
          <PluginField label={t("Webhook secret")}>
            <input
              aria-label={t("Webhook secret")}
              autoComplete="off"
              className={inputClass}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={t(hasSecret ? "Enter a new value to replace it" : "Paste the secret generated by DSH-WEB")}
              type="password"
              value={secret}
            />
          </PluginField>
          <PluginField label={t("Excluded workspaces")} help={t("Enter comma-separated workspace IDs. Hidden workspaces are excluded automatically when DSH-WEB reports them.")}>
            <input type="text" aria-label={t("Excluded workspaces")} className={inputClass} onChange={(event) => setExclusionsDraft(event.target.value)} value={exclusions} />
          </PluginField>
          <div className="flex flex-wrap gap-2">
            <button className={settingsPrimaryButton} type="submit" disabled={!changes.values && !changes.secrets}>{t(saving ? "Saving…" : "Save webhook settings")}</button>
            {hasSecret && <PluginButton onClick={() => void save({ secrets: { [secretKey]: { action: "clear" } } })}>{t("Remove webhook secret")}</PluginButton>}
          </div>
        </fieldset>
      </form>
      {error && <p role="alert" className="text-destructive">{t(error)}</p>}
      <DshPairing key={id} id={id} busy={busy || saving} initialUrl={String(config?.values.mcpUrl ?? "")}
        onPaired={async () => {
          setConfig(await api.pluginConfiguration(id));
          window.dispatchEvent(new Event(PLUGIN_WEBHOOK_BASE_URL_CHANGED));
          await onPaired?.();
        }} />
    </section>
  );
}
