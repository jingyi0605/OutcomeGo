import { ApiError } from "@outcomego/contracts";
import {
  CALENDAR_FEED_KINDS, type CalendarFeedKind, type CreateCalendarSyncAccountInput, type UpdateCalendarSyncAccountInput,
} from "@outcomego/contracts/task-overview";
import { corsHeaders, json } from "../http";
import type { CalendarFeedService } from "../services/calendar-feed-service";
import { calendarSyncCapabilities, type CalendarSyncAccountService } from "../services/calendar-sync-account-service";
import { publicOrigin } from "./calendar-feed";
import type { RouteContext } from "./context";

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const invalid = () => new ApiError(400, "invalid_request", "Use a name and select at least one supported calendar item kind");
const flags = ["includeTasks", "writable", "includeLinks"] as const;

function parseFields(value: unknown, partial: boolean): UpdateCalendarSyncAccountInput {
  const input = (value && typeof value === "object" ? value : null) as Record<string, unknown> | null;
  if (!input) throw invalid();
  const result: UpdateCalendarSyncAccountInput = {};
  if (input.name !== undefined || !partial) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80) throw invalid();
    result.name = name;
  }
  if (input.kinds !== undefined || !partial) {
    const kinds = input.kinds;
    if (!Array.isArray(kinds) || !kinds.length || kinds.length > CALENDAR_FEED_KINDS.length ||
        !kinds.every((kind) => CALENDAR_FEED_KINDS.includes(kind))) throw invalid();
    result.kinds = [...new Set<CalendarFeedKind>(kinds)];
  }
  for (const flag of flags) {
    if (input[flag] === undefined) continue;
    if (typeof input[flag] !== "boolean") throw invalid();
    result[flag] = input[flag];
  }
  if (partial && !Object.keys(result).length) throw invalid();
  return result;
}

/** Management of CalDAV sync accounts (specs/004.13 design §3.3.1). The CalDAV protocol itself is in `caldav.ts`. */
export const createCalendarSyncAccountRoutes = (accounts: CalendarSyncAccountService, owners: Pick<CalendarFeedService, "ownerForSession">) =>
  async (context: RouteContext): Promise<Response | undefined> => {
    const { path, request, url, authMode, authenticatedSessionId } = context;
    const root = path === "/api/calendar/sync-accounts";
    const match = path.match(/^\/api\/calendar\/sync-accounts\/([^/]+)(\/rotate)?$/);
    const capabilities = path === "/api/calendar/capabilities";
    if (!root && !match && !capabilities) return undefined;
    const owner = await owners.ownerForSession(authMode, authenticatedSessionId);
    if (capabilities) return request.method === "GET" ? json(calendarSyncCapabilities(), 200, { "cache-control": "no-store" }) : undefined;
    if (root && request.method === "GET") return json(await accounts.list(owner), 200, { "cache-control": "no-store" });
    if (root && request.method === "POST") {
      const body = parseFields(await request.json().catch(() => null), false) as CreateCalendarSyncAccountInput;
      return json(await accounts.create(owner, body, publicOrigin(request, url)), 201, { "cache-control": "no-store" });
    }
    const id = match?.[1];
    if (!id) return undefined;
    if (!uuid.test(id)) throw new ApiError(400, "invalid_request", "Expected a UUID");
    if (!match?.[2] && request.method === "PATCH") return json(await accounts.update(owner, id, parseFields(await request.json().catch(() => null), true)));
    if (!match?.[2] && request.method === "DELETE") {
      await accounts.revoke(owner, id);
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (match?.[2] && request.method === "POST") return json(await accounts.rotate(owner, id, publicOrigin(request, url)), 201, { "cache-control": "no-store" });
    return undefined;
  };
