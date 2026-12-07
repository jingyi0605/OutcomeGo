import { useEffect, useState } from "react";
import { api } from "../../../client/outcomego-api";
import { useI18n } from "../../../lib/i18n";
import { settingsPrimaryButton } from "../settings/ui";
import { inputClass, PluginField } from "./plugin-ui";

export function DshPairing({ id, initialUrl, busy, onPaired }: {
  id: string; initialUrl?: string; busy?: boolean; onPaired?: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [address, setAddress] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [savedUrl, setSavedUrl] = useState("");
  useEffect(() => {
    if (initialUrl !== undefined) return;
    let active = true;
    void api.pluginConfiguration(id).then(config => {
      if (active && typeof config.values.mcpUrl === "string") setSavedUrl(config.values.mcpUrl);
    }).catch(() => {});
    return () => { active = false; };
  }, [id, initialUrl]);
  const hostUrl = address ?? ((initialUrl ?? savedUrl).replace(/\/mcp\/?$/, "") || "http://127.0.0.1:13080");
  return <form aria-label={t("One-time LAN setup")} className="grid gap-2 rounded-xl bg-black/5 p-3 dark:bg-white/5" onSubmit={async event => {
    event.preventDefault();
    if (pending || busy || !username.trim() || !password || !hostUrl.trim()) return;
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = api.pairDshAccount(id, { hostUrl, username: username.trim(), password });
      setPassword("");
      await result;
      setMessage("MCP connected and webhook delivery verified.");
      await onPaired?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Host setup failed. Check owner access and Workspace MCP settings.");
    } finally { setPending(false); }
  }}>
    <h4 className="text-[13px] font-medium">{t("One-time LAN setup")}</h4>
    <fieldset disabled={busy || pending} className="grid gap-2">
      <PluginField label={t("DSH LAN address")}>
        <input aria-label={t("DSH LAN address")} className={inputClass} type="url" required value={hostUrl} onChange={e => setAddress(e.target.value)} />
      </PluginField>
      <PluginField label={t("LAN username")}>
        <input aria-label={t("LAN username")} type="text" className={inputClass} required autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} />
      </PluginField>
      <PluginField label={t("LAN password")} help={t("Used once to connect MCP and register this account’s webhook.")}>
        <input aria-label={t("LAN password")} className={inputClass} type="password" required autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} />
      </PluginField>
      <button className={settingsPrimaryButton} type="submit">{t(pending ? "Pairing and testing…" : "Pair and test connection")}</button>
    </fieldset>
    {message && <p role="status">{t(message)}</p>}
    {error && <p role="alert" className="text-destructive">{t(error)}</p>}
  </form>;
}
