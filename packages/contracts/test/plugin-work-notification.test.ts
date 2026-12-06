import { expect, test } from "bun:test";
import { pluginWorkNotificationPayload, type PushNotificationPayload } from "../src";

const scope = { factKey: "plugin_work:connection:batch", botId: "bot", channelId: "channel", plugin: "Example Work" };
const item = { id: "session", state: "waiting_owner", attention: "question", title: "  Draft\n <review> ", summary: "private summary" } as const;

test("builds a versioned action fact from one session using only plain text and title data", () => {
  const payload: PushNotificationPayload = pluginWorkNotificationPayload({ ...scope, items: [item] });
  expect(payload).toEqual({
    ...scope, schemaVersion: 1, kind: "plugin_work", category: "action", notificationSequence: "0", badgeCount: 0,
    count: 1, items: [{ id: item.id, state: item.state, attention: item.attention }], titles: ["Draft <review>"],
    title: "Example Work has 1 session that needs your attention", body: "Draft <review>",
  });
});

test("limits the number and length of title previews without dropping any item identities", () => {
  const longTitle = "a".repeat(200);
  const titles = [null, "   ", longTitle, "Review", "Write", "Never shown"];
  const payload = pluginWorkNotificationPayload({ ...scope, items: titles.map((title, index) => ({ ...item, id: `session-${index}`, title })) });
  expect(payload.title).toBe("Example Work has 6 sessions that need your attention");
  expect(payload.count).toBe(6);
  expect(payload.items.map(({ id }) => id)).toEqual(titles.map((_, index) => `session-${index}`));
  expect(payload.titles).toEqual([`${"a".repeat(31)}…`, "Review", "Write"]);
  expect(payload.body).toBe(`${"a".repeat(31)}… · Review · Write`);
  expect(JSON.stringify(payload)).not.toContain(item.summary);
  expect(pluginWorkNotificationPayload({ ...scope, items: [{ ...item, title: null }] }).body)
    .toBe("Open OutcomeGo to view the session.");
});
