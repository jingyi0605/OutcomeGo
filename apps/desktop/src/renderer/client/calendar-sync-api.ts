import type {
  CalendarSyncAccountListResponse,
  CalendarSyncAccountView,
  CalendarSyncCapabilities,
  CreatedCalendarSyncAccount,
  CreateCalendarSyncAccountInput,
  UpdateCalendarSyncAccountInput,
} from "@outcomego/contracts/task-overview";

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

const ROOT = "/api/calendar/sync-accounts";
const account = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;

/**
 * CalDAV sync accounts (specs/004.13). `capabilities` answers null when the server predates them, so the panel can stay
 * hidden instead of showing an error: an old server has no `/api/calendar/capabilities` and answers 404.
 */
export function createCalendarSyncApi(request: Request) {
  return {
    capabilities: async (): Promise<CalendarSyncCapabilities | null> => {
      try {
        const value = await request<CalendarSyncCapabilities>("/api/calendar/capabilities");
        return value.syncAccounts ? value : null;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
    list: () => request<CalendarSyncAccountListResponse>(ROOT),
    create: (input: CreateCalendarSyncAccountInput) => request<CreatedCalendarSyncAccount>(ROOT, { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: UpdateCalendarSyncAccountInput) => request<CalendarSyncAccountView>(account(id), { method: "PATCH", body: JSON.stringify(input) }),
    rotate: (id: string) => request<CreatedCalendarSyncAccount>(`${account(id)}/rotate`, { method: "POST" }),
    revoke: (id: string) => request(account(id), { method: "DELETE" }),
  };
}
