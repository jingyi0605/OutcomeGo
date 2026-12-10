import type { CalendarFeedKind, CalendarSyncAccountView, CreatedCalendarSyncAccount } from "@outcomego/contracts/task-overview";
import { useEffect, useState } from "react";
import { api } from "../../../client/outcomego-api";
import { useI18n } from "../../../lib/i18n";
import { SYNC_KINDS, syncAccountNotices } from "./calendar-sync-model";
import { settingsInput, settingsSecondaryButton, SettingsGroup, SettingsRow } from "./ui";

const labels: Partial<Record<CalendarFeedKind, string>> = {
  goal_due: "Goal deadlines",
  human_task: "Human tasks",
  work_item: "Bot tasks",
  todo: "To-dos",
  scheduled_once: "Upcoming work",
};

function Secret({ label, value }: { label: string; value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-foreground-secondary">{t(label)}</span>
      <code className="min-w-0 flex-1 break-all rounded bg-background px-2 py-1">{value}</code>
      <button type="button" className={settingsSecondaryButton} onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => undefined)}>
        {copied ? t("Copied") : t("Copy")}
      </button>
    </div>
  );
}

/**
 * CalDAV sync accounts (specs/004.13 design §3.4). Shown only when the server offers them. A created account's password
 * lives in component state alone, so it is gone after the panel closes or the page reloads.
 */
export function CalendarSyncAccounts() {
  const { t } = useI18n();
  const [available, setAvailable] = useState(false);
  const [accounts, setAccounts] = useState<CalendarSyncAccountView[]>([]);
  const [created, setCreated] = useState<CreatedCalendarSyncAccount | null>(null);
  const [name, setName] = useState("");
  const [kinds, setKinds] = useState<CalendarFeedKind[]>([...SYNC_KINDS]);
  const [includeTasks, setIncludeTasks] = useState(false);
  const [writable, setWritable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api.calendarSync.capabilities().then(async (capabilities) => {
      if (!capabilities || !live) return;
      const list = await api.calendarSync.list();
      if (!live) return;
      setAccounts(list.items);
      setAvailable(true);
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  if (!available) return null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("The request failed. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const create = () => run(async () => {
    const value = await api.calendarSync.create({ name: name.trim(), kinds, includeTasks, writable });
    setCreated(value);
    setAccounts((current) => [...current, value]);
    setName("");
  });
  const rotate = (account: CalendarSyncAccountView) => {
    if (!window.confirm(t("Rotate this account? The old password will stop working."))) return Promise.resolve();
    return run(async () => {
      const value = await api.calendarSync.rotate(account.id);
      setCreated(value);
      setAccounts((current) => current.map((item) => item.id === account.id ? value : item));
    });
  };
  const revoke = (account: CalendarSyncAccountView) => {
    if (!window.confirm(t("Revoke this account? Calendar apps using it will stop syncing."))) return Promise.resolve();
    return run(async () => {
      await api.calendarSync.revoke(account.id);
      setAccounts((current) => current.filter((item) => item.id !== account.id));
      setCreated((current) => current?.id === account.id ? null : current);
    });
  };
  const toggleWritable = (account: CalendarSyncAccountView) => run(async () => {
    const value = await api.calendarSync.update(account.id, { writable: !account.writable });
    setAccounts((current) => current.map((item) => item.id === account.id ? value : item));
  });
  const toggleKind = (kind: CalendarFeedKind) => setKinds((current) => current.includes(kind) ? current.filter((value) => value !== kind) : [...current, kind]);
  const notices = created ? syncAccountNotices(created) : [];

  return (
    <SettingsGroup>
      <SettingsRow
        title={t("Calendar sync account (CalDAV)")}
        description={t("Add OutcomeGo to Apple Calendar, Thunderbird or DAVx5 as a CalDAV account. With write-back on, changes made there come back to OutcomeGo.")}
        control={<div className="flex gap-1.5"><input aria-label={t("Account name")} className={settingsInput} value={name} onChange={(event) => setName(event.target.value)} placeholder={t("Account name")} /><button type="button" className={settingsSecondaryButton} disabled={busy || !name.trim() || !kinds.length} onClick={() => void create()}>{t("Create")}</button></div>}
      />
      <div className="space-y-2 border-t border-black/[0.065] py-3 dark:border-white/[0.07]">
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-[12px]">{SYNC_KINDS.map((kind) => <label key={kind} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={kinds.includes(kind)} onChange={() => toggleKind(kind)} />{t(labels[kind] ?? kind)}</label>)}</div>
        <label className="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={includeTasks} onChange={(event) => setIncludeTasks(event.target.checked)} />{t("Also publish a task list, so a to-do can be ticked done")}</label>
        <label className="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={writable} onChange={(event) => setWritable(event.target.checked)} />{t("Allow changes from the calendar app")}</label>
        {writable && <p className="text-[12px] text-foreground-secondary">{t("The calendar app can move and rename your to-dos and upcoming work, move deadlines, create new to-dos, and delete or complete them. Bot tasks only move before they start. Repeating events and invitations are refused.")}</p>}
      </div>
      {error && <p role="alert" className="border-t border-black/[0.065] py-2 text-[12px] text-red-600 dark:border-white/[0.07]">{error}</p>}
      {created && (
        <div role="status" className="space-y-1.5 border-t border-black/[0.065] py-3 text-[12px] dark:border-white/[0.07]">
          <p className="font-medium">{t("Save these now. The password will not be shown again.")}</p>
          <Secret label="Server" value={created.serverUrl} />
          <Secret label="User" value={created.username} />
          <Secret label="Password" value={created.password} />
          {notices.includes("insecure") && <p className="text-amber-600">{t("This address uses plain http, so the password can be read on the network. Use https before adding it to a calendar app.")}</p>}
          {notices.includes("local") && <p className="text-amber-600">{t("This address only works on this computer. Set the public address of the server to use it from a phone.")}</p>}
          <p className="text-foreground-secondary">{t("Google Calendar cannot add a CalDAV account. Use an ICS subscription there.")}</p>
        </div>
      )}
      {accounts.map((account) => (
        <div key={account.id} className="flex items-center gap-2 border-t border-black/[0.065] py-2 text-[12px] dark:border-white/[0.07]">
          <span className="min-w-0 flex-1 truncate">{account.name}</span>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" aria-label={t("Allow changes from the calendar app")} checked={account.writable} disabled={busy} onChange={() => void toggleWritable(account)} />{t("Write-back")}</label>
          <button type="button" className={settingsSecondaryButton} disabled={busy} onClick={() => void rotate(account)}>{t("Rotate")}</button>
          <button type="button" className={settingsSecondaryButton} disabled={busy} onClick={() => void revoke(account)}>{t("Revoke")}</button>
        </div>
      ))}
    </SettingsGroup>
  );
}
