import { expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { BotService } from "../src/services/bot-service";

const row = (id: string, { conversation = true, directChat = true } = {}) => {
  const createdAt = new Date("2026-01-01T00:00:00Z");
  return {
    id,
    name: id,
    title: "",
    description: "",
    instructions: "",
    voice: "",
    icon: "",
    color: "",
    avatarPath: null,
    notificationsEnabled: true,
    draftingDisabled: false,
    draftAllowedRecipients: [],
    defaultDirectory: "/unused",
    status: "active",
    onboardingStatus: "completed",
    onboardingVersion: 1,
    onboardingCompletedAt: null,
    provisioningError: null,
    inferenceProvider: null,
    inferenceModel: null,
    inferenceReasoning: null,
    createdAt,
    updatedAt: createdAt,
    conversation: conversation ? { id: `${id}-conversation` } : null,
    channelMemberships: directChat ? [{ channelId: `${id}-chat`, channel: { kind: "bot_dm" } }] : [],
  };
};

test("incomplete bots are skipped and reported once instead of failing the whole list", async () => {
  const rows = [row("no-chat", { directChat: false }), row("complete"), row("no-conversation", { conversation: false })];
  const prisma = { bot: { findMany: async () => rows } };
  const service = new BotService(prisma as never, {} as never, "/unused", async () => Response.json({}), {} as never);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (let request = 0; request < 2; request += 1) {
      const bots = await Effect.runPromise(service.list());
      expect(bots.map(({ id, dmChannelId }) => ({ id, dmChannelId }))).toEqual([
        { id: "complete", dmChannelId: "complete-chat" },
      ]);
    }
    expect(warn.mock.calls).toEqual([
      ["bot list: skipped bot no-chat, which has no conversation or direct chat"],
      ["bot list: skipped bot no-conversation, which has no conversation or direct chat"],
    ]);
  } finally {
    warn.mockRestore();
  }
});
