import type { CalendarFeedKind, CreatedCalendarSyncAccount } from "@outcomego/contracts/task-overview";

/** Kinds a CalDAV client may change, in the order the owner reads them. Order matches the subscription form. */
export const SYNC_KINDS: readonly CalendarFeedKind[] = ["goal_due", "human_task", "work_item", "todo", "scheduled_once"];

/** The address is only reachable from this machine, so a phone or another computer cannot add the account. */
export function isLocalServerUrl(serverUrl: string): boolean {
  try {
    const host = new URL(serverUrl).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\./.test(host) || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

export type SyncAccountNotice = "insecure" | "local";

/** What to warn about next to a just-created account. The password is shown once, so the warning must be too. */
export function syncAccountNotices(created: Pick<CreatedCalendarSyncAccount, "serverUrl" | "insecureTransport">): SyncAccountNotice[] {
  return [...(created.insecureTransport ? ["insecure" as const] : []), ...(isLocalServerUrl(created.serverUrl) ? ["local" as const] : [])];
}
