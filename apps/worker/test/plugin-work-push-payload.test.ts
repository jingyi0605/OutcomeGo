import { expect, test } from "bun:test";
import { pluginWorkNotificationPayload } from "@outcomego/contracts";
import { apnsPayload } from "../src/apns";
import { fcmPayload } from "../src/fcm";

const payload = {
  ...pluginWorkNotificationPayload({
    factKey: "plugin_work:connection:batch", botId: "bot", channelId: "channel", plugin: "Example Work",
    items: [
      { id: "session-1", state: "waiting_owner", attention: "question", title: "Draft <review>" },
      { id: "session-2", state: "failed", attention: "error", title: "x".repeat(200) },
    ],
  }),
  notificationSequence: "42",
};

const identity = { kind: "plugin_work", category: "action", botId: "bot", channelId: "channel", notificationSequence: "42", notificationScope: "scope" };
const presentation = { title: "Example Work has 2 sessions that need your attention", body: `Draft <review> · ${"x".repeat(31)}…` };

test("APNs sends plugin work as a plain-text alert with its channel and sequence", () => {
  const result = apnsPayload({ pushToken: "a".repeat(64), apnsTopic: "topic", apnsEnvironment: "development", notificationScope: "scope" }, payload, 4);
  expect(result.aps).toMatchObject({ alert: presentation, "thread-id": "channel", badge: 4 });
  expect(result.data).toMatchObject({ ...identity, schemaVersion: 1, badgeCount: 4 });
  expect(result.data).not.toHaveProperty("items");
});

test("FCM sends the same plain text with the plugin work identity", () => {
  const { message } = fcmPayload({ pushToken: "token_" + "A".repeat(40), notificationScope: "scope" }, payload, 4, "key");
  expect(message.data).toMatchObject({ ...identity, ...presentation, schemaVersion: "1", badgeCount: "4" });
  expect(message.data).not.toHaveProperty("items");
});
