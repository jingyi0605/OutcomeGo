import { expect, test } from "bun:test";
import { pluginWorkNotificationPayload } from "@outcomego/contracts";
import type { Prisma } from "@outcomego/db";
import { pluginNotificationIsDeliverable, pushNotificationFactIsCurrent } from "../src/notification-delivery";

const payload = {
  ...pluginWorkNotificationPayload({
    factKey: "plugin_work:connection:batch", botId: "bot", channelId: "channel", plugin: "Example Work",
    items: [{ id: "session", state: "failed", attention: "error", title: "Check review" }],
  }),
  notificationSequence: "42",
};
const activity = { kind: "plugin_work", channelId: "channel", botId: "bot", sequence: 42n, revoked: false };
const channel = { archivedAt: null, hiddenFromSidebar: false, notificationsMuted: false, mutedThroughNotificationSequence: 0n };
const bot = { notificationsEnabled: true, hiddenFromSidebar: false };
const readState = { lastReadSequence: 100n, lastReadNotificationSequence: 41n };

const cases = [
  { name: "unread", expected: true },
  { name: "no read marker", readState: null, expected: true },
  { name: "missing fact", activity: null, expected: false },
  { name: "different kind", activity: { ...activity, kind: "request" }, expected: false },
  { name: "different channel", activity: { ...activity, channelId: "another-channel" }, expected: false },
  { name: "different bot", activity: { ...activity, botId: "another-bot" }, expected: false },
  { name: "different sequence", activity: { ...activity, sequence: 43n }, expected: false },
  { name: "revoked", activity: { ...activity, revoked: true }, expected: false },
  { name: "read through fact", readState: { ...readState, lastReadNotificationSequence: 42n }, expected: false },
  { name: "muted through fact", channel: { ...channel, mutedThroughNotificationSequence: 42n }, expected: false },
  { name: "currently muted", channel: { ...channel, notificationsMuted: true }, expected: false },
  { name: "hidden bot", bot: { ...bot, hiddenFromSidebar: true }, expected: false },
];

test.each(cases)("checks the $name fact for both push and plugin delivery", async (entry) => {
  const tx = {
    bot: { findUnique: async () => entry.bot ?? bot },
    channel: { findUnique: async () => entry.channel ?? channel },
    channelReadState: { findUnique: async () => entry.readState === undefined ? readState : entry.readState },
    channelNotification: { findUnique: async ({ where }: { where: { key?: string } }) => {
      expect(where).toEqual({ key: payload.factKey });
      return entry.activity === undefined ? activity : entry.activity;
    } },
  } as unknown as Prisma.TransactionClient;
  expect(await pushNotificationFactIsCurrent(tx, payload)).toBe(entry.expected);
  expect(await pluginNotificationIsDeliverable(tx, { ...payload, occurredAt: "2026-12-06T01:00:00Z" })).toBe(entry.expected);
});
