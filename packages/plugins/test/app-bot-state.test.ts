import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppBotState, type IncomingMessage } from "../_shared/app-bot/state";

const incoming = (id: string, fields: Partial<IncomingMessage> = {}): IncomingMessage => ({
  id,
  chatId: "owner-chat",
  direct: true,
  senderId: "owner",
  senderName: "Owner",
  text: "Hello",
  mention: false,
  occurredAt: new Date().toISOString(),
  ...fields,
});

test("pairs once and keeps separate acknowledged queues and deduplication across restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "app-bot-"));
  let state = new AppBotState(directory);
  const signal = new AbortController().signal;
  try {
    const code = state.pairingCode()!;
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    expect(state.observe(incoming("wrong-code"))).toBeNull();
    expect(state.owner()).toBeNull();
    expect(state.observe(incoming("no-staff-id", { text: code, canPair: false }))).toBeNull();
    expect(state.observe(incoming("pair", { text: code, senderAlias: "owner-alias" }))).toMatchObject({ id: "owner" });
    expect(state.pairingCode()).toBeNull();

    const longId = "long-message-".repeat(20);
    const group = incoming(longId, { chatId: "group", direct: false, mention: true });
    state.observe(group);
    state.observe(incoming("guest", { senderId: "guest", chatId: "guest-chat" }));
    state.observe(incoming("reply", { senderId: "owner-alias", canPair: false, text: "Owner conversation" }));
    state.close();
    state = new AppBotState(directory);

    expect(state.owner()).toMatchObject({ id: "owner" });
    state.observe(group);
    state.observe(incoming("reply", { text: "Duplicate" }));
    const inbox = await state.poll("inbound", null, 20, 0, signal);
    expect(inbox.rows).toHaveLength(1);
    expect(JSON.parse(inbox.rows[0]!.payload)).toMatchObject({
      providerMessageId: "reply", sender: { id: "owner", isAccountOwner: true }, text: "Owner conversation",
    });
    const inboundCursor = state.cursor(inbox.rows[0]!.seq);
    expect((await state.poll("inbound", inboundCursor, 20, 0, signal)).rows).toEqual([]);

    const events = await state.poll("event", null, 20, 0, signal);
    const normalized = events.rows.map((row) => JSON.parse(row.payload));
    expect(normalized.map((event) => event.id)).toEqual([
      "wrong-code", createHash("sha256").update(longId).digest("hex"), "guest",
    ]);
    expect(normalized[1]).toMatchObject({ kind: "message.mention", resourceId: "group", actor: "owner" });
    expect(normalized[2]).toMatchObject({ kind: "message.received", resourceId: "guest-chat", actor: "guest" });
    expect(events.rows.map(({ payload }) => payload).join(" ")).not.toContain(code);
    expect(state.listChats(null, 20).chats.map(({ id }) => id)).toEqual(["group", "guest-chat"]);
  } finally {
    state.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a replaced account rejects the old cursor and keeps its new messages", async () => {
  const firstDirectory = mkdtempSync(join(tmpdir(), "app-bot-"));
  const secondDirectory = mkdtempSync(join(tmpdir(), "app-bot-"));
  const first = new AppBotState(firstDirectory);
  const second = new AppBotState(secondDirectory);
  const signal = new AbortController().signal;
  try {
    second.observe(incoming("group-message", { chatId: "group", direct: false }));
    expect((await second.poll("event", first.cursor(10), 20, 0, signal)).reset).toBe(true);
    const waiting = await second.poll("event", null, 20, 0, signal);
    expect(waiting.rows).toHaveLength(1);
    const cursor = second.cursor(waiting.rows[0]!.seq);
    expect((await second.poll("event", cursor, 20, 0, signal)).rows).toEqual([]);
    const controller = new AbortController();
    const poll = second.poll("event", cursor, 20, 20_000, controller.signal);
    controller.abort();
    expect((await poll).rows).toEqual([]);
  } finally {
    first.close();
    second.close();
    rmSync(firstDirectory, { recursive: true, force: true });
    rmSync(secondDirectory, { recursive: true, force: true });
  }
});
