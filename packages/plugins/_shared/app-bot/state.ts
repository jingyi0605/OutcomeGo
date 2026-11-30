import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  EXTERNAL_ID_MAX_CHARS,
  EXTERNAL_TEXT_MAX_CHARS,
  sanitizeExternalLabel,
  stripControlCharacters,
  type ExternalMessage,
} from "@outcomego/plugin-sdk/messaging";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SEEN = 10_000;

export interface IncomingMessage {
  id: string;
  chatId: string;
  chatName?: string;
  direct: boolean;
  senderId: string;
  canPair?: boolean;
  senderAlias?: string;
  senderName?: string;
  text?: string;
  mention: boolean;
  occurredAt: string;
}

export interface Owner {
  id: string;
  name: string;
  lastObservedAt: string;
  alias?: string;
}

type Queue = "inbound" | "event";
interface QueueRow { seq: number; payload: string }

export interface AppBotChat {
  id: string;
  name: string;
  kind: "direct" | "group";
  lastObservedAt?: string;
}

const cursorPattern = /^([a-f0-9]{32}):(\d{1,15})$/;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const boundedId = (value: string, max: number) => value.length <= max ? value : digest(value);
export const appBotResourceId = (id: string) => boundedId(id, 200);

export class AppBotState {
  private readonly db: Database;
  private readonly generation: string;
  private readonly waiters = { inbound: new Set<() => void>(), event: new Set<() => void>() };

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new Database(join(directory, "app-bot.sqlite"), { strict: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 750;
      CREATE TABLE IF NOT EXISTS account (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation TEXT NOT NULL, pairing_code TEXT, owner TEXT
      );
      CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS seen_received_at ON seen(received_at);
      CREATE TABLE IF NOT EXISTS queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS queue_kind_seq ON queue(kind, seq);
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, observed_at TEXT NOT NULL
      );
    `);
    this.db.query("INSERT OR IGNORE INTO account(id, generation, pairing_code) VALUES (1, ?, ?)")
      .run(randomBytes(16).toString("hex"), randomBytes(16).toString("hex"));
    this.generation = this.account().generation;
  }

  private account() {
    return this.db.query<{ generation: string; pairing_code: string | null; owner: string | null }, []>(
      "SELECT generation, pairing_code, owner FROM account WHERE id = 1"
    ).get()!;
  }

  owner(): Owner | null {
    const { owner } = this.account();
    return owner ? JSON.parse(owner) as Owner : null;
  }

  pairingCode(): string | null {
    return this.account().pairing_code;
  }

  observe(message: IncomingMessage): Owner | null {
    let queue: Queue | undefined;
    const paired = this.db.transaction(() => {
      const now = Date.now();
      this.db.query("DELETE FROM seen WHERE received_at <= ?").run(now - RETENTION_MS);
      if (!this.db.query("INSERT OR IGNORE INTO seen(id, received_at) VALUES (?, ?)")
        .run(digest(message.id), now).changes) return null;
      this.db.query("DELETE FROM seen WHERE rowid IN (SELECT rowid FROM seen ORDER BY received_at DESC, rowid DESC LIMIT -1 OFFSET ?)")
        .run(MAX_SEEN);

      const { pairing_code: pairingCode, owner: saved } = this.account();
      const owner = saved ? JSON.parse(saved) as Owner : null;
      const displayName = message.senderName && sanitizeExternalLabel(message.senderName, 120) || message.senderId;
      if (!owner && message.direct && pairingCode && message.text?.trim() === pairingCode) {
        if (message.canPair === false) return null;
        const next: Owner = {
          id: message.senderId,
          name: displayName,
          lastObservedAt: message.occurredAt,
          ...(message.senderAlias ? { alias: message.senderAlias } : {}),
        };
        this.db.query("UPDATE account SET owner = ?, pairing_code = NULL WHERE id = 1").run(JSON.stringify(next));
        // This direct chat is now owner-only and no longer eligible for routine subscriptions.
        this.db.query("DELETE FROM chats WHERE id = ?").run(appBotResourceId(message.chatId));
        return next;
      }

      if (message.direct && owner && (message.canPair === false
        ? owner.alias === message.senderId
        : owner.id === message.senderId)) {
        const envelope: ExternalMessage = {
          providerMessageId: boundedId(message.id, EXTERNAL_ID_MAX_CHARS),
          peer: { id: boundedId(owner.id, EXTERNAL_ID_MAX_CHARS), type: "direct", displayName: displayName.slice(0, 120) },
          sender: { id: boundedId(owner.id, EXTERNAL_ID_MAX_CHARS), displayName: displayName.slice(0, 120), isAccountOwner: true },
          text: Array.from(stripControlCharacters(message.text ?? "")).slice(0, EXTERNAL_TEXT_MAX_CHARS).join(""),
          occurredAt: message.occurredAt,
          ...(message.text === undefined ? { mediaFailures: [{ code: "unsupported_media" }] } : {}),
        };
        this.db.query("UPDATE account SET owner = ? WHERE id = 1")
          .run(JSON.stringify({ ...owner, name: message.senderName ? displayName : owner.name, lastObservedAt: message.occurredAt }));
        this.enqueue("inbound", envelope);
        queue = "inbound";
        return null;
      }

      const resourceId = appBotResourceId(message.chatId);
      const actor = boundedId(message.senderId, 200);
      const chatName = message.chatName && sanitizeExternalLabel(message.chatName, 120)
        || (message.direct ? displayName : resourceId);
      this.db.query(`INSERT INTO chats(id, name, kind, observed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, observed_at = excluded.observed_at
        WHERE excluded.observed_at >= chats.observed_at`)
        .run(resourceId, chatName, message.direct ? "direct" : "group", message.occurredAt);
      this.enqueue("event", {
        id: boundedId(message.id, 150),
        kind: message.mention ? "message.mention" : "message.received",
        resourceId,
        actor,
        text: stripControlCharacters(`${displayName}: ${message.text ?? "（非文本消息）"}`).slice(0, 32_000),
        occurredAt: message.occurredAt,
      });
      queue = "event";
      return null;
    }).immediate();
    if (queue) for (const wake of this.waiters[queue]) wake();
    return paired;
  }

  private enqueue(kind: Queue, payload: object) {
    this.db.query("INSERT INTO queue(kind, payload) VALUES (?, ?)").run(kind, JSON.stringify(payload));
  }

  cursor(seq: number): string {
    return `${this.generation}:${seq}`;
  }

  async poll(kind: Queue, cursor: unknown, limit: number, waitMs: number, signal: AbortSignal) {
    const parsed = typeof cursor === "string" ? cursorPattern.exec(cursor) : null;
    const reset = cursor != null && parsed?.[1] !== this.generation;
    const seq = parsed?.[1] === this.generation ? Number(parsed[2]) : 0;
    if (seq) this.db.query("DELETE FROM queue WHERE kind = ? AND seq <= ?").run(kind, seq);
    const read = () => this.db.query<QueueRow, [string, number, number]>(
      "SELECT seq, payload FROM queue WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?"
    ).all(kind, seq, limit);
    let rows = read();
    if (!rows.length && !reset && waitMs > 0 && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const waiters = this.waiters[kind];
        const wake = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", wake);
          waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, waitMs);
        waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
      if (!signal.aborted) rows = read();
    }
    return { reset, rows };
  }

  listChats(after: string | null, limit: number, directOnly = false) {
    const rows = this.db.query<AppBotChat, [string, number, number]>(`
      SELECT id, name, kind, observed_at AS lastObservedAt FROM chats
      WHERE id > ? AND (NOT ? OR kind = 'direct') ORDER BY id LIMIT ?`
    ).all(after ?? "", Number(directOnly), limit + 1);
    const chats = rows.slice(0, limit);
    return { chats, nextAfterId: rows.length > limit ? chats.at(-1)?.id ?? null : null };
  }

  close() {
    for (const waiters of Object.values(this.waiters)) for (const wake of waiters) wake();
    this.db.close();
  }
}
