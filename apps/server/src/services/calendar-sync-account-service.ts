import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "@outcomego/contracts";
import {
  CALENDAR_FEED_KINDS, CALENDAR_SYNC_ACCOUNT_LIMIT, type CalendarFeedKind, type CalendarSyncAccountListResponse, type CalendarSyncAccountView,
  type CalendarSyncCapabilities, type CreatedCalendarSyncAccount, type CreateCalendarSyncAccountInput, type UpdateCalendarSyncAccountInput,
} from "@outcomego/contracts/task-overview";
import type { PrismaClient } from "@outcomego/db";

/** The item kinds a CalDAV client may change (specs/004.13 design §3.3.3). The mapping itself lives in `calendar-write-back.ts`. */
export const CALENDAR_WRITE_BACK_KINDS: readonly CalendarFeedKind[] = ["goal_due", "work_item", "human_task", "todo", "scheduled_once"];

export const calendarSyncCapabilities = (): CalendarSyncCapabilities => ({ feeds: true, syncAccounts: true, writeBackKinds: [...CALENDAR_WRITE_BACK_KINDS] });

const missing = () => new ApiError(404, "calendar_sync_account_not_found", "Calendar sync account not found");
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");
const feedKinds = CALENDAR_FEED_KINDS;
/** A hash no password has, compared against when the user name is unknown so that a miss costs the same as a wrong password. */
const unknownDigest = digest("outcomego-calendar-sync-no-such-account");
const lastUsedGranularityMs = 60_000;

type Row = {
  id: string; userId: string | null; name: string; kinds: string[]; includeTasks: boolean; writable: boolean; includeLinks: boolean;
  createdAt: Date; lastUsedAt: Date | null;
};

const view = (row: Row): CalendarSyncAccountView => ({
  id: row.id, name: row.name, kinds: row.kinds.filter((kind): kind is CalendarFeedKind => feedKinds.includes(kind as CalendarFeedKind)),
  includeTasks: row.includeTasks, writable: row.writable, includeLinks: row.includeLinks,
  createdAt: row.createdAt.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

/** `http` to anything but this machine or a private network sends the password where others on the path can read it. */
export function isInsecureTransport(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return true;
  }
  if (url.protocol === "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return false;
  if (/^fe80:|^f[cd][0-9a-f]{2}:/.test(host)) return false;
  const octets = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)?.slice(1).map(Number);
  if (!octets) return true;
  const [a, b] = octets as [number, number];
  return !(a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254));
}

export class CalendarSyncAccountService {
  constructor(private readonly db: PrismaClient) {}

  async list(userId: string | null): Promise<CalendarSyncAccountListResponse> {
    const rows = await this.db.calendarSyncAccount.findMany({ where: { userId, revokedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return { items: rows.map(view) };
  }

  async create(userId: string | null, input: CreateCalendarSyncAccountInput, origin: string): Promise<CreatedCalendarSyncAccount> {
    const username = randomBytes(16).toString("base64url");
    const password = randomBytes(32).toString("base64url");
    const row = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`calendar-sync:${userId ?? "local"}`}))`;
      const live = await tx.calendarSyncAccount.count({ where: { userId, revokedAt: null } });
      if (live >= CALENDAR_SYNC_ACCOUNT_LIMIT) {
        throw new ApiError(409, "calendar_sync_account_limit", `At most ${CALENDAR_SYNC_ACCOUNT_LIMIT} sync accounts are allowed`);
      }
      return tx.calendarSyncAccount.create({ data: {
        userId, name: input.name, username, secretHash: digest(password), kinds: input.kinds,
        includeTasks: input.includeTasks ?? false, writable: input.writable ?? false, includeLinks: input.includeLinks ?? false,
      } });
    });
    return this.created(row, username, password, origin);
  }

  async update(userId: string | null, id: string, input: UpdateCalendarSyncAccountInput): Promise<CalendarSyncAccountView> {
    const result = await this.db.calendarSyncAccount.updateManyAndReturn({
      where: { id, userId, revokedAt: null },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.kinds !== undefined ? { kinds: input.kinds } : {}),
        ...(input.includeTasks !== undefined ? { includeTasks: input.includeTasks } : {}),
        ...(input.writable !== undefined ? { writable: input.writable } : {}),
        ...(input.includeLinks !== undefined ? { includeLinks: input.includeLinks } : {}),
      },
    });
    if (!result[0]) throw missing();
    return view(result[0]);
  }

  /** The same account with a new password: the settings and what the client added to items are kept, the old password stops working. */
  async rotate(userId: string | null, id: string, origin: string): Promise<CreatedCalendarSyncAccount> {
    const password = randomBytes(32).toString("base64url");
    const result = await this.db.calendarSyncAccount.updateManyAndReturn({
      where: { id, userId, revokedAt: null }, data: { secretHash: digest(password) },
    });
    if (!result[0]) throw missing();
    return this.created(result[0], result[0].username, password, origin);
  }

  async revoke(userId: string | null, id: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const result = await tx.calendarSyncAccount.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!result.count) throw missing();
      await tx.calendarSyncResource.deleteMany({ where: { accountId: id } });
    });
  }

  /**
   * Forgets what clients added to items that no longer exist or were cancelled. Only rows untouched for `olderThanMs`
   * are looked at, so an item restored soon after a deletion keeps its reminders.
   */
  async pruneResources(now: Date, olderThanMs = 30 * 24 * 60 * 60_000): Promise<number> {
    const rows = await this.db.calendarSyncResource.findMany({ where: { updatedAt: { lt: new Date(now.getTime() - olderThanMs) } }, select: { id: true, itemId: true }, take: 500 });
    if (!rows.length) return 0;
    const idOf = (itemId: string) => itemId.split(":").find((part) => /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(part)) ?? null;
    const ids = [...new Set(rows.map((row) => idOf(row.itemId)).filter((id): id is string => id !== null))];
    const [outcomes, work] = await Promise.all([
      this.db.outcome.findMany({ where: { id: { in: ids }, status: { not: "cancelled" } }, select: { id: true } }),
      this.db.outcomeWorkItem.findMany({ where: { id: { in: ids } }, select: { id: true } }),
    ]);
    const alive = new Set([...outcomes, ...work].map((row) => row.id));
    const stale = rows.filter((row) => { const id = idOf(row.itemId); return !id || !alive.has(id); }).map((row) => row.id);
    if (!stale.length) return 0;
    return (await this.db.calendarSyncResource.deleteMany({ where: { id: { in: stale } } })).count;
  }

  /**
   * The account a CalDAV client logged in as, or null. A wrong password, an unknown user name and a revoked account
   * are indistinguishable to the caller and cost the same.
   */
  async authenticate(username: string, password: string, now: Date) {
    const row = username ? await this.db.calendarSyncAccount.findUnique({ where: { username } }) : null;
    const expected = Buffer.from(row?.secretHash ?? unknownDigest, "hex");
    const actual = Buffer.from(digest(password), "hex");
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!row || !matches || row.revokedAt) return null;
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= lastUsedGranularityMs) {
      await this.db.calendarSyncAccount.updateMany({ where: { id: row.id, revokedAt: null }, data: { lastUsedAt: now } });
    }
    return row;
  }

  /** The account for a path, only when it is still live. */
  async find(id: string) {
    const row = await this.db.calendarSyncAccount.findUnique({ where: { id } });
    return row && !row.revokedAt ? row : null;
  }

  private created(row: Row, username: string, password: string, origin: string): CreatedCalendarSyncAccount {
    return { ...view(row), serverUrl: new URL("/caldav/", origin).href, username, password, insecureTransport: isInsecureTransport(origin) };
  }
}
