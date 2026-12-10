import type { CalendarSyncAccountService } from "./calendar-sync-account-service";

type Account = NonNullable<Awaited<ReturnType<CalendarSyncAccountService["authenticate"]>>>;

export interface CalDavAuthLimits {
  /** Requests per account per window once logged in: calendar apps fetch several collections at once. */
  perAccount: number;
  /** Failed logins per source address and per user name per window. */
  failuresPerAddress: number;
  failuresPerUser: number;
  windowMs: number;
}

export type CalDavAuthResult = { account: Account } | { response: Response };

const defaults: CalDavAuthLimits = { perAccount: 600, failuresPerAddress: 20, failuresPerUser: 10, windowMs: 60_000 };

/** HTTP Basic login for CalDAV (specs/004.13 design §3.3.6). Never logs or returns anything taken from the Authorization header. */
export class CalDavAuth {
  private readonly buckets = new Map<string, { until: number; count: number }>();
  private cleanupAfter = 0;

  constructor(private readonly accounts: Pick<CalendarSyncAccountService, "authenticate">, private readonly limits: CalDavAuthLimits = defaults) {}

  async authenticate(request: Request, address: string, now: Date): Promise<CalDavAuthResult> {
    const credentials = parseBasic(request.headers.get("authorization"));
    // A client always asks once without credentials to learn the scheme; that costs the caller nothing.
    if (!credentials) return { response: unauthorized() };
    const time = now.getTime();
    this.sweep(time);
    const addressKey = `address:${address}`;
    const userKey = `user:${credentials.username}`;
    const blocked = Math.max(this.retryAfter(addressKey, this.limits.failuresPerAddress, time), this.retryAfter(userKey, this.limits.failuresPerUser, time));
    if (blocked > 0) return { response: tooMany(blocked) };
    const account = await this.accounts.authenticate(credentials.username, credentials.password, now);
    if (!account) {
      this.count(addressKey, time);
      this.count(userKey, time);
      return { response: unauthorized() };
    }
    const accountKey = `account:${account.id}`;
    const wait = this.retryAfter(accountKey, this.limits.perAccount, time);
    if (wait > 0) return { response: tooMany(wait) };
    this.count(accountKey, time);
    return { account };
  }

  /** Seconds until the bucket has room again, or 0 when it has. Peeks without counting. */
  private retryAfter(key: string, max: number, time: number): number {
    const entry = this.buckets.get(key);
    if (!entry || entry.until <= time || entry.count < max) return 0;
    return Math.max(1, Math.ceil((entry.until - time) / 1000));
  }

  private count(key: string, time: number) {
    const entry = this.buckets.get(key);
    if (!entry || entry.until <= time) this.buckets.set(key, { until: time + this.limits.windowMs, count: 1 });
    else entry.count++;
  }

  private sweep(time: number) {
    if (this.cleanupAfter > time) return;
    for (const [key, entry] of this.buckets) if (entry.until <= time) this.buckets.delete(key);
    this.cleanupAfter = time + this.limits.windowMs;
  }
}

export function parseBasic(header: string | null): { username: string; password: string } | null {
  const match = header?.match(/^Basic\s+([A-Za-z0-9+/=_-]+)\s*$/i);
  if (!match) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  } catch {
    return null;
  }
  const colon = decoded.indexOf(":");
  return colon < 0 ? null : { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export const unauthorized = () => new Response(null, { status: 401, headers: { "www-authenticate": 'Basic realm="OutcomeGo", charset="UTF-8"', "cache-control": "no-store" } });
const tooMany = (seconds: number) => new Response(null, { status: 429, headers: { "retry-after": String(seconds), "cache-control": "no-store" } });
