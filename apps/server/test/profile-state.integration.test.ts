import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Schema } from "effect";
import { createPrismaClient } from "@outcomego/db";
import { UpdateProfileToolInput } from "@outcomego/contracts";
import { AgentDataStore } from "@outcomego/messaging";
import { DurableStateService } from "../src/update-state";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!url)("identity writes require the bot's foreground direct chat and preserve valid mixed updates", async () => {
  const db = createPrismaClient(url!);
  const root = await mkdtemp(join(tmpdir(), "outcomego-profile-identity-"));
  const botId = crypto.randomUUID();
  const parentBotId = crypto.randomUUID();
  const channelIds: string[] = [];
  try {
    const bot = await db.bot.create({
      data: { id: botId, name: "Identity fixture", instructions: "Original", defaultDirectory: root, status: "active", conversation: { create: {} } },
      include: { conversation: true },
    });
    const dm = await db.channel.create({ data: { kind: "bot_dm", name: "Direct", directKey: `bot:${botId}` } });
    const group = await db.channel.create({ data: { kind: "group", name: "Group" } });
    channelIds.push(dm.id, group.id);
    const run = await db.run.create({ data: { botId, conversationId: bot.conversation!.id, channelId: dm.id, userMessageId: crypto.randomUUID() } });
    const files = new AgentDataStore(db, { root: join(root, "data"), workspaceRoot: root });
    const state = new DurableStateService(db, {} as never, files, { isTimelineSessionActive: async () => false } as never);
    const call = (args: unknown, runId: string | null = run.id, callId = crypto.randomUUID() as string) =>
      state.executeTool(botId, callId, "UpdateProfile", args, runId);
    expect(await call({ identity: "New identity" })).toMatchObject({
      identity_updated: true, identity_revision_id: expect.any(String), identity_previous_length: 8, identity_length: 12,
    });
    const append = { identity_append: "New paragraph" };
    const saved = await call(append, run.id, "append");
    expect(await call(append, run.id, "append")).toEqual(saved);
    expect(await call({ identity: "New identity\n\nNew paragraph" })).toMatchObject({ identity_updated: false });
    const invalidInputs = [
      { identity: "", name: "Updated name" },
      { identity: "  ", title: "Updated title" },
      { identity: "One", identity_append: "Two", description: "Updated description" },
      { identity: "x".repeat(20_001), notify_on_updates: false },
    ];
    for (const args of invalidInputs) expect(await call(args)).toMatchObject({ identity_refused: expect.any(String) });
    expect(await call({ identity_append: "x".repeat(20_000) })).toMatchObject({ refused: expect.stringContaining("20000") });
    for (const origin of ["routine", "outcome", "outcome_thread", "event", "connector", "agent", "group", "bootstrap", "background_revival", "handoff_resume", "broadcast"] as const) {
      await db.run.update({ where: { id: run.id }, data: { origin } });
      expect(await call({ identity: "Refused" })).toMatchObject({ refused: expect.stringContaining("direct conversation with the owner") });
    }
    // A 1:1 teammate SendToAgent DM (origin="agent" with inboxEvent type="agent.message" on bot_dm) is allowed.
    const peerRun = await db.run.create({
      data: { botId, conversationId: bot.conversation!.id, channelId: dm.id, userMessageId: crypto.randomUUID(), origin: "agent" },
    });
    await db.inboxEvent.create({
      data: { botId, conversationId: bot.conversation!.id, runId: peerRun.id, idempotencyKey: `peer:${peerRun.id}`, type: "agent.message", payload: {} },
    });
    expect(await call({ identity_append: "Peer-relayed note" }, peerRun.id)).toMatchObject({
      identity_updated: true, identity_revision_id: expect.any(String),
    });
    // Non-peer agent wakes (e.g. subagent.continue) and group-channel agent.message runs remain refused.
    const nonPeerAgentRun = await db.run.create({
      data: { botId, conversationId: bot.conversation!.id, channelId: dm.id, userMessageId: crypto.randomUUID(), origin: "agent" },
    });
    await db.inboxEvent.create({
      data: { botId, conversationId: bot.conversation!.id, runId: nonPeerAgentRun.id, idempotencyKey: `sub:${nonPeerAgentRun.id}`, type: "subagent.continue", payload: {} },
    });
    expect(await call({ identity: "Refused" }, nonPeerAgentRun.id)).toMatchObject({ refused: expect.stringContaining("direct conversation with the owner") });
    const groupPeerRun = await db.run.create({
      data: { botId, conversationId: bot.conversation!.id, channelId: group.id, userMessageId: crypto.randomUUID(), origin: "agent" },
    });
    await db.inboxEvent.create({
      data: { botId, conversationId: bot.conversation!.id, runId: groupPeerRun.id, idempotencyKey: `gpeer:${groupPeerRun.id}`, type: "agent.message", payload: {} },
    });
    expect(await call({ identity: "Refused" }, groupPeerRun.id)).toMatchObject({ refused: expect.any(String) });

    await db.run.update({ where: { id: run.id }, data: { origin: "user", channelId: group.id } });
    expect(await call({ identity: "Refused" })).toMatchObject({ refused: expect.any(String) });
    expect(await call({ identity: "Refused" }, null)).toMatchObject({ refused: expect.any(String) });
    expect(await db.bot.findUniqueOrThrow({ where: { id: botId } })).toMatchObject({
      name: "Updated name", title: "Updated title", description: "Updated description", notificationsEnabled: false,
      instructions: "New identity\n\nNew paragraph\n\nPeer-relayed note",
    });
    const revisions = await db.botIdentityRevision.findMany({ where: { botId, source: "bot" }, orderBy: { createdAt: "asc" } });
    expect(revisions.map(({ content, runId }) => ({ content, runId }))).toEqual([
      { content: "New identity", runId: run.id },
      { content: "New identity\n\nNew paragraph", runId: run.id },
      { content: "New identity\n\nNew paragraph\n\nPeer-relayed note", runId: peerRun.id },
    ]);
    const profilePath = join(files.botDirectory(botId), "profile.json");
    const profile = await Bun.file(profilePath).json();
    expect(Object.keys(profile).sort()).toEqual(["avatarColor", "avatarShape", "description", "name", "namedBy", "title"]);
    await writeFile(profilePath, JSON.stringify({ ...profile, identity: "Edited file" }));
    await files.reconcileBot(botId);
    expect((await db.bot.findUniqueOrThrow({ where: { id: botId } })).instructions).toBe("New identity\n\nNew paragraph\n\nPeer-relayed note");

    await db.bot.create({ data: { id: parentBotId, name: "Parent", defaultDirectory: root } });
    await db.subagent.create({ data: {
      parentBotId, childBotId: botId, parentRunId: run.id, parentChannelId: dm.id,
      launchCallId: "identity-child", description: "Fixture", prompt: "Fixture", subagentType: "executor", outputPath: root,
    } });
    await db.run.update({ where: { id: run.id }, data: { channelId: dm.id } });
    expect(await call({ identity: "Refused in a subagent" })).toMatchObject({ refused: expect.any(String) });
    expect(await db.botIdentityRevision.count({ where: { botId, source: "bot" } })).toBe(3);
  } finally {
    await db.idempotencyRecord.deleteMany({ where: { scope: `state:${botId}` } });
    await db.bot.deleteMany({ where: { id: botId } });
    await db.bot.deleteMany({ where: { id: parentBotId } });
    await db.channel.deleteMany({ where: { id: { in: channelIds } } });
    await db.event.deleteMany({ where: { entityId: botId } });
    await db.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
test.skipIf(!url)(
  "captured named colors and long profile titles survive file reconciliation",
  async () => {
    const db = createPrismaClient(url!);
    const root = await mkdtemp(join(tmpdir(), "outcomego-profile-state-"));
    const botId = crypto.randomUUID();
    try {
      await db.bot.create({
        data: {
          id: botId,
          name: "Profile fixture",
          defaultDirectory: root,
          status: "active",
          conversation: { create: {} },
        },
      });
      const files = new AgentDataStore(db, { root: join(root, "data"), workspaceRoot: root });
      const state = new DurableStateService(
        db,
        {} as never,
        files,
        {} as never
      );
      const title = "Shared profile title ".repeat(15).trim();
      expect(await state.executeTool(botId, "profile-call", "UpdateProfile", { title, avatar_color: "cyan" })).toMatchObject({
        title,
        avatar_color: "#27baae",
        updated: true,
      });
      await files.reconcileBot(botId);
      expect(await db.bot.findUniqueOrThrow({ where: { id: botId } })).toMatchObject({
        title,
        color: "#27baae",
      });
      expect(() => Schema.decodeUnknownSync(UpdateProfileToolInput)({ avatar_color: "unknown-color" })).toThrow();
    } finally {
      await db.idempotencyRecord.deleteMany({ where: { scope: `state:${botId}` } });
      await db.bot.deleteMany({ where: { id: botId } });
      await db.$disconnect();
      await rm(root, { recursive: true, force: true });
    }
  }
);
