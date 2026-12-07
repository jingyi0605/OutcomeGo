import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { NotificationConstructorOptions } from "electron";
import { outcomeNotificationPayload } from "@outcomego/contracts/notification-content";
import {
  compactNotificationId,
  DesktopNotificationManager,
  DesktopOutcomeNotificationManager,
  NOTIFICATION_ID_MAX_LENGTH,
  outcomeNotificationGroupId,
  outcomeNotificationId,
  parseNotificationTarget,
  parseOutcomeNotifications,
  WINDOWS_NOTIFICATION_ID_LIMIT,
  type DesktopNotificationEvent,
} from "../src/main/notifications";
import { fixtureIds } from "./outcome-client-fixtures";

class WindowsStrictNotificationFixture {
  shown = false;
  closed = false;
  static isSupported(): boolean {
    return true;
  }
  constructor(
    readonly options: NotificationConstructorOptions,
    private readonly failOnShow?: () => Error | null
  ) {
    if (options.id !== undefined && options.id.length > WINDOWS_NOTIFICATION_ID_LIMIT) {
      throw new RangeError(
        `Notification id exceeds Windows ${WINDOWS_NOTIFICATION_ID_LIMIT} UTF-16 character limit (${options.id.length})`
      );
    }
    if (options.groupId !== undefined && options.groupId.length > WINDOWS_NOTIFICATION_ID_LIMIT) {
      throw new RangeError(
        `Notification groupId exceeds Windows ${WINDOWS_NOTIFICATION_ID_LIMIT} UTF-16 character limit (${options.groupId.length})`
      );
    }
  }
  show(): void {
    const err = this.failOnShow?.();
    if (err) throw err;
    this.shown = true;
  }
  close(): void {
    this.closed = true;
  }
}

const defaultCreated: WindowsStrictNotificationFixture[] = [];
class DefaultElectronNotificationMock extends WindowsStrictNotificationFixture {
  constructor(options: NotificationConstructorOptions) {
    super(options);
    defaultCreated.push(this);
  }
}

mock.module("electron", () => ({
  Notification: DefaultElectronNotificationMock,
}));

const {
  showNativeNotification,
} = await import("../src/main/native-notification");
type NativeNotificationFactory<T extends { show(): void; close?(): void }> =
  import("../src/main/native-notification").NativeNotificationFactory<T>;
type NativeNotificationLike =
  import("../src/main/native-notification").NativeNotificationLike;

const createStrictFactory = (
  created: WindowsStrictNotificationFixture[],
  failOnShow?: (options: NotificationConstructorOptions) => Error | null
): NativeNotificationFactory<WindowsStrictNotificationFixture> => ({
  isSupported: () => true,
  create: (options) => {
    const notice = new WindowsStrictNotificationFixture(
      options,
      failOnShow ? () => failOnShow(options) : undefined
    );
    created.push(notice);
    return notice;
  },
});

describe("compactNotificationId", () => {
  test("preserves short values unchanged up to 50 UTF-16 code units", () => {
    expect(compactNotificationId("")).toBe("");
    expect(compactNotificationId("chat:1")).toBe("chat:1");
    const exact50 = "a".repeat(NOTIFICATION_ID_MAX_LENGTH);
    expect(compactNotificationId(exact50)).toBe(exact50);
    expect(compactNotificationId(exact50).length).toBe(50);
  });

  test("deterministically compacts over-limit values to <= 50 UTF-16 chars and avoids collisions", () => {
    const base = "x".repeat(80);
    const first = compactNotificationId(`${base}A`);
    const second = compactNotificationId(`${base}B`);
    expect(first.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
    expect(first.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
    expect(second.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
    expect(second.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
    // Deterministic & idempotent
    expect(compactNotificationId(`${base}A`)).toBe(first);
    expect(compactNotificationId(first)).toBe(first);
    // Distinct suffix produces distinct compacted id
    expect(first).not.toBe(second);
  });

  test("never splits UTF-16 surrogate pairs when compacting", () => {
    // 28 ASCII chars + emoji (2 UTF-16 code units -> crosses index 29 boundary) + long tail
    const withSurrogateAtBoundary = `${"p".repeat(28)}🚀${"z".repeat(40)}`;
    const compacted = compactNotificationId(withSurrogateAtBoundary);
    expect(compacted.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
    expect(compacted.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
    // No lone high surrogate anywhere in the compacted string
    for (let i = 0; i < compacted.length; i++) {
      const code = compacted.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = compacted.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
      }
    }
  });

  test("notifications.ts has zero node:* imports (safe for sandboxed preload) and main only instantiates Notification in native-notification.ts", () => {
    const notificationsSource = readFileSync(
      new URL("../src/main/notifications.ts", import.meta.url),
      "utf8"
    );
    expect(notificationsSource).not.toMatch(/from\s+["']node:/);
    expect(notificationsSource).not.toMatch(/require\(\s*["']node:/);
    expect(notificationsSource).not.toMatch(/from\s+["']crypto["']/);

    for (const file of ["../src/main/index.ts", "../src/main/tray.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toMatch(/\bnew\s+Notification\s*\(/);
    }
  });
});

describe("6 Outcome factKey families under Windows 64-char limit", () => {
  const md5A = "0123456789abcdef0123456789abcdef";
  const md5B = "fedcba9876543210fedcba9876543210";
  const workItemId = "11111111-2222-4333-8444-555555555555";

  const cases = [
    {
      label: "review.required (95+ chars raw)",
      type: "outcome.review.required" as const,
      factKey: `review.required:${fixtureIds.outcome}:1:${md5A}`,
      contractRevision: 1,
    },
    {
      label: "failed (94+ chars raw)",
      type: "outcome.failed" as const,
      factKey: `outcome.failed:${fixtureIds.outcome}:1:${md5A}`,
      contractRevision: 1,
    },
    {
      label: "blocked (93 chars raw)",
      type: "outcome.blocked" as const,
      factKey: `outcome.blocked:${workItemId}:${md5A}`,
      contractRevision: 1,
    },
    {
      label: "human_action.required (66 chars raw)",
      type: "outcome.human_action.required" as const,
      factKey: `human_action.required:${workItemId}`,
      contractRevision: 1,
    },
    {
      label: "accepted revision>=10 (65+ chars raw)",
      type: "outcome.accepted" as const,
      factKey: `outcome.completed:${fixtureIds.outcome}:12`,
      contractRevision: 12,
    },
    {
      label: "accepted revision=1 (64 chars raw)",
      type: "outcome.accepted" as const,
      factKey: `outcome.completed:${fixtureIds.outcome}:1`,
      contractRevision: 1,
    },
    {
      label: "decision.required (62 chars raw)",
      type: "outcome.decision.required" as const,
      factKey: `decision.required:${fixtureIds.decision}`,
      decisionId: fixtureIds.decision,
      contractRevision: 1,
    },
  ];

  test("all 6 Outcome factKey families compact id and groupId within <= 50 and <= 64 UTF-16 chars and deduplicate stably", () => {
    const created: WindowsStrictNotificationFixture[] = [];
    const logged: unknown[][] = [];
    const active = new Map<string, WindowsStrictNotificationFixture>();
    const factory = createStrictFactory(created);

    const manager = new DesktopOutcomeNotificationManager({
      isFocused: () => false,
      isSupported: () => true,
      deliver: (id, target) => {
        const notificationId = outcomeNotificationId(id);
        const groupId = outcomeNotificationGroupId(target.outcomeId);
        showNativeNotification({
          context: "outcome",
          options: {
            id: notificationId,
            groupId,
            title: "Outcome",
            body: "Attention needed",
            silent: true,
          },
          configure: (notice) => {
            active.set(notificationId, notice);
          },
          logger: (...args) => logged.push(args),
          factory,
        });
      },
      dismiss: (id) => {
        const notificationId = outcomeNotificationId(id);
        active.get(notificationId)?.close();
        active.delete(notificationId);
      },
    });

    // Prime initial snapshot
    manager.sync([]);

    const batch = parseOutcomeNotifications(
      cases.map((item, idx) => ({
        ...outcomeNotificationPayload({
          type: item.type,
          factKey: item.factKey,
          outcomeId: fixtureIds.outcome,
          ...(item.decisionId ? { decisionId: item.decisionId } : {}),
          botId: fixtureIds.bot,
          channelId: fixtureIds.channel,
          contractRevision: item.contractRevision,
        }),
        notificationSequence: String(idx + 1),
      }))
    )!;

    expect(batch).toHaveLength(cases.length);
    manager.sync(batch);

    expect(logged).toEqual([]);
    expect(created).toHaveLength(cases.length);
    const seenIds = new Set<string>();
    for (const notice of created) {
      expect(notice.shown).toBe(true);
      expect(notice.options.id).toBeDefined();
      expect(notice.options.groupId).toBeDefined();
      expect(notice.options.id!.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
      expect(notice.options.id!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
      expect(notice.options.groupId!.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
      expect(notice.options.groupId!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
      seenIds.add(notice.options.id!);
    }
    expect(seenIds.size).toBe(cases.length);

    // Distinct md5 on same review.required outcome produces a distinct compacted id
    expect(
      outcomeNotificationId(`review.required:${fixtureIds.outcome}:1:${md5A}`)
    ).not.toBe(
      outcomeNotificationId(`review.required:${fixtureIds.outcome}:1:${md5B}`)
    );

    // Re-syncing the same batch is deduplicated
    manager.sync(batch);
    expect(created).toHaveLength(cases.length);

    // Clearing the batch dismisses every delivered notification cleanly via matching compacted id
    manager.sync([]);
    expect(active.size).toBe(0);
    expect(created.every((notice) => notice.closed)).toBe(true);
  });
});

describe("overlong channelId in DesktopNotificationManager", () => {
  test("compacts notificationId and groupId to <= 50 (<= 64) while preserving full channelId for click target", () => {
    const longChannelA = `channel-${"a".repeat(119)}1`; // 128 chars (parseNotificationTarget max)
    const longChannelB = `channel-${"a".repeat(119)}2`; // 128 chars, differs only at last char
    expect(longChannelA.length).toBe(128);

    const created: WindowsStrictNotificationFixture[] = [];
    const deliveredEvents: DesktopNotificationEvent[] = [];
    const dismissedIds: string[] = [];
    const logged: unknown[][] = [];
    const pendingTimers: Array<() => void> = [];
    const factory = createStrictFactory(created);

    const manager = new DesktopNotificationManager(
      {
        isFocused: () => false,
        isSupported: () => true,
        setBadge: () => {},
        dismiss: (id) => {
          dismissedIds.push(id);
        },
        deliver: (event) => {
          deliveredEvents.push(event);
          showNativeNotification({
            context: "chat",
            options: {
              id: event.notificationId,
              groupId: event.groupId,
              title: event.title,
              body: event.body,
              silent: true,
            },
            logger: (...args) => logged.push(args),
            factory,
          });
        },
      },
      () => 1_000,
      (cb) => {
        pendingTimers.push(cb);
        return () => {};
      }
    );

    const makeChannel = (channelId: string, seq: string) => ({
      channelId,
      lastReadSequence: "0",
      lastReadNotificationSequence: "0",
      notificationCursor: seq,
      unreadCount: seq === "0" ? 0 : 1,
      notifications:
        seq === "0"
          ? []
          : [
              {
                channelId,
                botId: "bot-1",
                kind: "message" as const,
                notificationSequence: seq,
                messageSequence: seq,
                messageId: `msg-${seq}`,
                title: "Bot",
                body: "Hello from a very long channel id",
              },
            ],
    });

    // Initial baseline
    manager.sync({
      cursor: "1",
      channels: [makeChannel(longChannelA, "0"), makeChannel(longChannelB, "0")],
    });

    // New messages arrive on both 128-char channels
    manager.sync({
      cursor: "2",
      channels: [
        makeChannel(longChannelA, "999999999999999999"),
        makeChannel(longChannelB, "999999999999999999"),
      ],
    });
    while (pendingTimers.length > 0) pendingTimers.shift()!();

    expect(logged).toEqual([]);
    expect(deliveredEvents).toHaveLength(2);
    expect(created).toHaveLength(2);

    for (const event of deliveredEvents) {
      expect(event.notificationId.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
      expect(event.notificationId.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
      expect(event.groupId.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
      expect(event.groupId.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
      // Original channelId is untouched so click navigation still resolves
      expect(parseNotificationTarget(event)?.channelId).toBe(event.channelId);
    }
    expect(deliveredEvents[0]!.notificationId).not.toBe(deliveredEvents[1]!.notificationId);
    expect(deliveredEvents[0]!.groupId).not.toBe(deliveredEvents[1]!.groupId);

    for (const notice of created) {
      expect(notice.shown).toBe(true);
      expect(notice.options.id!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
      expect(notice.options.groupId!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
    }

    // Dismissing via clear() passes back the exact compacted notificationIds
    manager.clear();
    expect(dismissedIds).toEqual(deliveredEvents.map((e) => e.notificationId));
  });
});

describe("safe native notification wrapper isolates errors without breaking sync loops", () => {
  test("catches constructor and show() synchronous errors, logs them, runs cleanup, and never throws", () => {
    const logged: unknown[][] = [];
    let onErrorCalls = 0;

    // 1. Constructor throws
    const ctorResult = showNativeNotification({
      context: "test-ctor",
      options: { id: "short", groupId: "grp", title: "T", body: "B" },
      logger: (...args) => logged.push(args),
      onError: (_err, notice) => {
        onErrorCalls++;
        expect(notice).toBeNull();
      },
      factory: {
        isSupported: () => true,
        create: () => {
          throw new Error("Simulated WinRT constructor failure");
        },
      },
    });
    expect(ctorResult).toBeNull();
    expect(onErrorCalls).toBe(1);
    expect(logged).toHaveLength(1);
    expect(String(logged[0]?.[0])).toContain("test-ctor");

    // 2. show() throws after configure() registered the notification
    let cleanedUp: NativeNotificationLike | null = null;
    const showResult = showNativeNotification({
      context: "test-show",
      options: { id: "short-2", groupId: "grp-2", title: "T", body: "B" },
      logger: (...args) => logged.push(args),
      onError: (_err, notice) => {
        cleanedUp = notice;
      },
      factory: {
        isSupported: () => true,
        create: (opts) =>
          new WindowsStrictNotificationFixture(opts, () => new Error("Simulated show() failure")),
      },
    });
    expect(showResult).toBeNull();
    expect(cleanedUp).not.toBeNull();
    expect(logged).toHaveLength(2);
    expect(String(logged[1]?.[0])).toContain("test-show");

    // 3. Default Electron Notification path automatically compacts overlong id & groupId
    defaultCreated.length = 0;
    const defaultNotice = showNativeNotification({
      context: "default-electron-path",
      options: {
        id: `outcome:review.required:${fixtureIds.outcome}:1:${"f".repeat(32)}`,
        groupId: `channel-${"g".repeat(120)}`,
        title: "Default path",
        body: "Compacted automatically",
        silent: true,
      },
      logger: (...args) => logged.push(args),
    });
    expect(defaultNotice).not.toBeNull();
    expect(defaultCreated).toHaveLength(1);
    expect(defaultCreated[0]!.shown).toBe(true);
    expect(defaultCreated[0]!.options.id!.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
    expect(defaultCreated[0]!.options.id!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
    expect(defaultCreated[0]!.options.groupId!.length).toBeLessThanOrEqual(NOTIFICATION_ID_MAX_LENGTH);
    expect(defaultCreated[0]!.options.groupId!.length).toBeLessThanOrEqual(WINDOWS_NOTIFICATION_ID_LIMIT);
  });

  test("a single failing notification never aborts Outcome sync or causes repeated popups", () => {
    const created: WindowsStrictNotificationFixture[] = [];
    const logged: unknown[][] = [];
    let callCount = 0;

    const factory = createStrictFactory(created, () => {
      callCount++;
      return callCount === 1 ? new Error("First toast failed") : null;
    });

    const manager = new DesktopOutcomeNotificationManager({
      isFocused: () => false,
      isSupported: () => true,
      dismiss: () => {},
      deliver: (id, target) => {
        showNativeNotification({
          context: "outcome",
          options: {
            id: outcomeNotificationId(id),
            groupId: outcomeNotificationGroupId(target.outcomeId),
            title: "Outcome",
            body: "Update",
            silent: true,
          },
          logger: (...args) => logged.push(args),
          factory,
        });
      },
    });

    manager.sync([]);

    const batch = parseOutcomeNotifications([
      {
        ...outcomeNotificationPayload({
          type: "outcome.review.required",
          factKey: `review.required:${fixtureIds.outcome}:1:${"a".repeat(32)}`,
          outcomeId: fixtureIds.outcome,
          botId: fixtureIds.bot,
          channelId: fixtureIds.channel,
          contractRevision: 1,
        }),
        notificationSequence: "1",
      },
      {
        ...outcomeNotificationPayload({
          type: "outcome.failed",
          factKey: `outcome.failed:${fixtureIds.outcome}:1:${"b".repeat(32)}`,
          outcomeId: fixtureIds.outcome,
          botId: fixtureIds.bot,
          channelId: fixtureIds.channel,
          contractRevision: 1,
        }),
        notificationSequence: "2",
      },
      {
        ...outcomeNotificationPayload({
          type: "outcome.human_action.required",
          factKey: `human_action.required:11111111-2222-4333-8444-555555555555`,
          outcomeId: fixtureIds.outcome,
          botId: fixtureIds.bot,
          channelId: fixtureIds.channel,
          contractRevision: 1,
        }),
        notificationSequence: "3",
      },
    ])!;

    // First sync: item #1 fails in show(), items #2 and #3 still succeed, and all 3 enter seen
    expect(() => manager.sync(batch)).not.toThrow();
    expect(logged).toHaveLength(1);
    expect(created).toHaveLength(3);
    expect(created[0]!.shown).toBe(false);
    expect(created[1]!.shown).toBe(true);
    expect(created[2]!.shown).toBe(true);

    // Second sync with same batch: zero additional delivery attempts (no repeated popups)
    manager.sync(batch);
    expect(created).toHaveLength(3);
    expect(logged).toHaveLength(1);
  });
});
