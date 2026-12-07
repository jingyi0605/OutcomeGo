import {
  type AgentNotificationKind,
  truncateNotificationText,
  notificationIsRead,
  type ChannelNotificationState,
  type ChannelNotificationView,
  type NotificationSender,
  isAgentNotificationKind,
  type DesktopNotificationTarget,
  type NotificationReadState,
} from "@outcomego/contracts/notification-content";
import { parseDesktopOutcomeTarget, type DesktopOutcomeTarget } from "../renderer/lib/outcome-target";
import { OUTCOME_NOTIFICATION_TYPES } from "@outcomego/contracts/notification-content";

/** Electron 43 enforces a 64 UTF-16 code-unit hard limit on Windows Toast Tag/Group (`id`/`groupId`). */
export const WINDOWS_NOTIFICATION_ID_LIMIT = 64;
export const NOTIFICATION_ID_MAX_LENGTH = 50;
const COMPACT_NOTIFICATION_HASH_LENGTH = 20;

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const encodeUtf8 = (input: string): number[] => {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let codePoint = input.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((codePoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return bytes;
};

/** Pure-JS SHA-256 (zero node:* imports so sandboxed preload can import this module safely). */
const sha256Hex = (input: string): string => {
  const bytes = encodeUtf8(input);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const highBits = Math.floor(bitLength / 0x1_0000_0000);
  const lowBits = bitLength >>> 0;
  bytes.push(
    (highBits >>> 24) & 0xff,
    (highBits >>> 16) & 0xff,
    (highBits >>> 8) & 0xff,
    highBits & 0xff,
    (lowBits >>> 24) & 0xff,
    (lowBits >>> 16) & 0xff,
    (lowBits >>> 8) & 0xff,
    lowBits & 0xff
  );

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Int32Array(64);
  const rotr = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = (bytes[idx]! << 24) | (bytes[idx + 1]! << 16) | (bytes[idx + 2]! << 8) | bytes[idx + 3]!;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => (word >>> 0).toString(16).padStart(8, "0"))
    .join("");
};

const sliceUtf16Safe = (value: string, maxUnits: number): string => {
  if (maxUnits <= 0) return "";
  if (value.length <= maxUnits) return value;
  const lastCodeUnit = value.charCodeAt(maxUnits - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    return value.slice(0, maxUnits - 1);
  }
  return value.slice(0, maxUnits);
};

/**
 * Deterministically compacts a notification id or groupId to at most `maxLength`
 * UTF-16 code units (default 50, safely under Electron 43's 64-unit Windows limit).
 * Values already within `maxLength` are returned unchanged.
 */
export const compactNotificationId = (
  raw: string,
  maxLength = NOTIFICATION_ID_MAX_LENGTH
): string => {
  if (maxLength <= 0) return "";
  if (raw.length <= maxLength) return raw;
  const digest = sha256Hex(raw);
  if (maxLength <= COMPACT_NOTIFICATION_HASH_LENGTH + 1) {
    return digest.slice(0, maxLength);
  }
  const prefixBudget = maxLength - COMPACT_NOTIFICATION_HASH_LENGTH - 1;
  const prefix = sliceUtf16Safe(raw, prefixBudget);
  return `${prefix}:${digest.slice(0, COMPACT_NOTIFICATION_HASH_LENGTH)}`;
};

export const outcomeNotificationId = (factKey: string): string =>
  compactNotificationId(`outcome:${factKey}`);

export const outcomeNotificationGroupId = (outcomeId: string | undefined): string =>
  compactNotificationId(outcomeId ? `outcome:${outcomeId}` : "outcome");

export const parseNotificationTarget = (value: unknown): DesktopNotificationTarget | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const target = value as Record<string, unknown>;
  const validId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 128;
  if (!validId(target.channelId)) return null;
  for (const key of ["messageId", "threadMessageId"] as const) {
    if (target[key] !== undefined && !validId(target[key])) return null;
  }
  if (target.messageSequence !== undefined &&
    (typeof target.messageSequence !== "string" || !/^\d{1,20}$/.test(target.messageSequence))) return null;
  return {
    channelId: target.channelId as string,
    ...(typeof target.messageId === "string" ? { messageId: target.messageId } : {}),
    ...(typeof target.messageSequence === "string" ? { messageSequence: target.messageSequence } : {}),
    ...(typeof target.threadMessageId === "string" ? { threadMessageId: target.threadMessageId } : {}),
  };
};

export type DesktopNotificationKind = AgentNotificationKind;

export const parseNotificationReadState = (value: unknown): NotificationReadState | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = value as Record<string, unknown>;
  if (typeof state.channelId !== "string" || !state.channelId.trim() || state.channelId.length > 128)
    return null;
  for (const key of ["lastReadSequence", "lastReadNotificationSequence"] as const) {
    if (typeof state[key] !== "string" || !/^\d{1,20}$/.test(state[key])) return null;
  }
  return {
    channelId: state.channelId,
    lastReadSequence: state.lastReadSequence as string,
    lastReadNotificationSequence: state.lastReadNotificationSequence as string,
  };
};

export interface DesktopNotificationSnapshot {
  cursor?: string;
  channels: Array<ChannelNotificationState & { unreadCount: number }>;
}

export const parseNotificationChannels = (
  value: unknown
): NonNullable<DesktopNotificationSnapshot["channels"]> | null => {
  if (!Array.isArray(value) || value.length > 10_000) return null;
  const numeric = (field: unknown) => typeof field === "string" && /^\d{1,20}$/.test(field);
  for (const channel of value) {
    if (
      !channel ||
      typeof channel !== "object" ||
      typeof channel.channelId !== "string" ||
      !numeric(channel.lastReadSequence) ||
      !numeric(channel.lastReadNotificationSequence) ||
      !numeric(channel.notificationCursor) ||
      typeof channel.unreadCount !== "number" ||
      !Number.isFinite(channel.unreadCount) ||
      channel.unreadCount < 0 ||
      !Array.isArray(channel.notifications) ||
      channel.notifications.length > 100
    )
      return null;
    if (
      channel.botMessageLevel !== undefined &&
      channel.botMessageLevel !== "every_message" &&
      channel.botMessageLevel !== "final_only"
    )
      return null;
    const dock = channel.botDock;
    if (
      dock !== undefined &&
      (!dock || typeof dock !== "object" ||
        !Number.isSafeInteger(dock.unreadCount) || dock.unreadCount < 0 ||
        (dock.latest !== null &&
          (!dock.latest || !numeric(dock.latest.notificationSequence) ||
            !numeric(dock.latest.messageSequence) || typeof dock.latest.createdAt !== "string")))
    )
      return null;
    for (const notification of channel.notifications) {
      if (
        !notification ||
        notification.channelId !== channel.channelId ||
        typeof notification.botId !== "string" ||
        !isAgentNotificationKind(notification.kind) ||
        !numeric(notification.notificationSequence) ||
        !numeric(notification.messageSequence) ||
        (notification.messageId !== undefined &&
          (typeof notification.messageId !== "string" || notification.messageId.length > 128 || !notification.messageId)) ||
        (notification.threadMessageId !== undefined &&
          (typeof notification.threadMessageId !== "string" ||
            notification.threadMessageId.length > 64)) ||
        typeof notification.title !== "string" ||
        typeof notification.body !== "string" ||
        notification.title.length > 1000 ||
        notification.body.length > 4000 ||
        (notification.sender !== undefined &&
          (!notification.sender ||
            typeof notification.sender !== "object" ||
            typeof notification.sender.name !== "string" ||
            notification.sender.name.length > 1000 ||
            typeof notification.sender.icon !== "string" ||
            notification.sender.icon.length > 64 ||
            typeof notification.sender.color !== "string" ||
            !/^#[0-9a-f]{6}$/i.test(notification.sender.color) ||
            (notification.sender.avatarDataUrl !== undefined &&
              (typeof notification.sender.avatarDataUrl !== "string" ||
                notification.sender.avatarDataUrl.length > 100_000 ||
                !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(
                  notification.sender.avatarDataUrl
                )))))
      )
        return null;
    }
  }
  return value;
};

export interface DesktopNotificationEvent extends DesktopNotificationTarget {
  notificationId: string;
  groupId: string;
  sender?: NotificationSender;
  botId: string;
  kind: DesktopNotificationKind;
  title: string;
  body: string;
}

export interface DesktopNotificationAdapter {
  isFocused: () => boolean;
  isSupported: () => boolean;
  /** Banners are silent. */
  deliver: (event: DesktopNotificationEvent) => void;
  /** Closes a delivered banner once its message is read on any device. */
  dismiss?: (notificationId: string) => void;
  onMessagesArrived?: () => void;
  setBadge: (label: string) => void;
}

export { truncateNotificationText };

/**
 * Each conversation gets one banner in this window (a DM is its Bot, a group is
 * the whole room). Messages that land inside it are consumed, not replayed, so a
 * burst of replies produces a single banner.
 */
export const NOTIFICATION_THROTTLE_MS = 5_000;
/** Let an arriving read receipt or window-focus transition settle before showing a banner. */
export const NOTIFICATION_DELIVERY_DELAY_MS = 300;

const scheduleNotification = (callback: () => void, delay: number): (() => void) => {
  const timer = setTimeout(callback, delay);
  timer.unref?.();
  return () => clearTimeout(timer);
};

export class DesktopNotificationManager {
  private readonly unreadByChannel = new Map<string, number>();
  private readonly lastAlertAt = new Map<string, number>();
  private lastCursor: bigint | null = null;
  private totalUnread = 0;
  private visibleChannelId: string | null = null;
  private lastBadge = "";
  private activityCursors = new Map<string, bigint>();
  /** Newest floating-window message already seen per conversation. A reply that settles later can
   * carry an older notification sequence than the activity cursor, so it needs its own marker. */
  private dockSequences = new Map<string, bigint>();
  private deliveredActivity = new Map<string, ChannelNotificationView>();
  private readonly localReads = new Map<string, NotificationReadState>();
  private readonly channelStates = new Map<string, DesktopNotificationSnapshot["channels"][number]>();
  private readonly pendingActivity = new Map<
    string,
    { notification: ChannelNotificationView; cancel: () => void }
  >();

  constructor(
    private readonly adapter: DesktopNotificationAdapter,
    private readonly now: () => number = Date.now,
    private readonly schedule: typeof scheduleNotification = scheduleNotification
  ) {}

  private updateBadge(): void {
    const visibleUnread = this.visibleChannelId
      ? (this.unreadByChannel.get(this.visibleChannelId) ?? 0)
      : 0;
    const badge = Math.max(0, this.totalUnread - visibleUnread);
    const label = badge > 0 ? String(badge) : "";
    if (label === this.lastBadge) return;
    this.lastBadge = label;
    this.adapter.setBadge(label);
  }

  setVisibleChannel(channelId: string | null): void {
    // Even a brief return to the app consumes pending banners, without replay on blur.
    if (channelId !== null) {
      for (const id of this.pendingActivity.keys()) this.cancelPending(id);
    }
    if (channelId === this.visibleChannelId) return;
    this.visibleChannelId = channelId;
    this.updateBadge();
  }

  private cancelPending(channelId: string): void {
    this.pendingActivity.get(channelId)?.cancel();
    this.pendingActivity.delete(channelId);
  }

  private isLocallyRead(notification: ChannelNotificationView): boolean {
    const state = this.localReads.get(notification.channelId);
    return Boolean(state && notificationIsRead(notification, state));
  }

  private unreadCount(channel: DesktopNotificationSnapshot["channels"][number]): number {
    const read = this.localReads.get(channel.channelId);
    if (!read) return channel.unreadCount;
    // A click on an older message must not consume newer messages or activity.
    if (channel.notifications.length > 0 &&
      BigInt(read.lastReadNotificationSequence) >= BigInt(channel.notificationCursor) &&
      channel.notifications.every((notification) => notificationIsRead(notification, read))) return 0;
    const readMessages = new Set(channel.notifications.filter((notification) =>
      notification.kind === "message" &&
      BigInt(notification.messageSequence) > BigInt(channel.lastReadSequence) &&
      BigInt(notification.messageSequence) <= BigInt(read.lastReadSequence)
    ).map((notification) => notification.messageSequence));
    return Math.max(0, channel.unreadCount - readMessages.size);
  }

  /** The user has viewed these messages, even if persisting the read is slow or fails. */
  markRead(state: NotificationReadState): void {
    const previous = this.localReads.get(state.channelId);
    const max = (a: string, b: string) => (BigInt(a) > BigInt(b) ? a : b);
    this.localReads.set(state.channelId, {
      channelId: state.channelId,
      lastReadSequence: max(previous?.lastReadSequence ?? "0", state.lastReadSequence),
      lastReadNotificationSequence: max(
        previous?.lastReadNotificationSequence ?? "0",
        state.lastReadNotificationSequence
      ),
    });
    const pending = this.pendingActivity.get(state.channelId);
    if (pending && this.isLocallyRead(pending.notification)) this.cancelPending(state.channelId);
    for (const [id, notification] of this.deliveredActivity) {
      if (this.isLocallyRead(notification)) {
        this.adapter.dismiss?.(id);
        this.deliveredActivity.delete(id);
      }
    }
    const channel = this.channelStates.get(state.channelId);
    if (channel) {
      const unread = this.unreadCount(channel);
      this.totalUnread += unread - (this.unreadByChannel.get(state.channelId) ?? 0);
      this.unreadByChannel.set(state.channelId, unread);
      this.updateBadge();
    }
  }

  sync(snapshot: DesktopNotificationSnapshot): void {
    const cursor =
      snapshot.cursor && /^\d+$/.test(snapshot.cursor) ? BigInt(snapshot.cursor) : null;
    if (cursor !== null && this.lastCursor !== null && cursor < this.lastCursor) return;
    if (cursor !== null) this.lastCursor = cursor;
    const channels = snapshot.channels;
    const byChannel = new Map(channels.map((channel) => [channel.channelId, channel]));
    this.channelStates.clear();
    for (const channel of channels) this.channelStates.set(channel.channelId, channel);
    for (const [channelId, { notification }] of this.pendingActivity) {
      const state = byChannel.get(channelId);
      if (!state || notificationIsRead(notification, state) || this.isLocallyRead(notification))
        this.cancelPending(channelId);
    }
    // Read on this Mac or on the iPhone: either way the banner has done its job.
    for (const [id, notification] of this.deliveredActivity) {
      const state = byChannel.get(notification.channelId);
      if (!state || notificationIsRead(notification, state)) {
        this.adapter.dismiss?.(id);
        this.deliveredActivity.delete(id);
      }
    }
    this.unreadByChannel.clear();
    this.totalUnread = 0;
    // Newest unread message per conversation; older ones in this sync are superseded.
    const pending = new Map<string, { sequence: bigint; notification: ChannelNotificationView }>();
    let dockMessageArrived = false;
    for (const channel of channels) {
      const unread = this.unreadCount(channel);
      this.unreadByChannel.set(channel.channelId, unread);
      this.totalUnread += unread;
      const previousCursor = this.activityCursors.get(channel.channelId);
      const channelCursor = BigInt(channel.notificationCursor);
      if (previousCursor !== undefined && channelCursor < previousCursor) continue;
      this.activityCursors.set(channel.channelId, channelCursor);
      const dockMessage = channel.botDock?.latest;
      const previousDock = this.dockSequences.get(channel.channelId);
      if (channel.botDock)
        this.dockSequences.set(
          channel.channelId,
          dockMessage ? BigInt(dockMessage.notificationSequence) : 0n
        );
      if (previousCursor === undefined) continue;
      const settledArrived = Boolean(
        dockMessage &&
        BigInt(dockMessage.notificationSequence) > (previousDock ?? previousCursor) &&
        BigInt(dockMessage.messageSequence) > BigInt(
          this.localReads.get(channel.channelId)?.lastReadSequence ?? channel.lastReadSequence
        )
      );
      if (settledArrived) dockMessageArrived = true;
      // "Final summary only": a banner is the floating window's newest settled reply, nothing
      // earlier. That reply may carry a sequence below the activity cursor (it settled after
      // it was sent), so it follows the same marker as the window's arrival cue.
      if (channel.botMessageLevel === "final_only" && channel.botDock) {
        const settled = settledArrived
          ? channel.notifications.find(
              (notification) => notification.notificationSequence === dockMessage!.notificationSequence
            )
          : undefined;
        if (
          settled &&
          !notificationIsRead(settled, channel) &&
          !this.isLocallyRead(settled)
        )
          pending.set(channel.channelId, {
            sequence: BigInt(settled.notificationSequence),
            notification: settled,
          });
        continue;
      }
      for (const notification of channel.notifications) {
        const sequence = BigInt(notification.notificationSequence);
        if (
          sequence <= previousCursor ||
          notification.kind === "reaction" ||
          notificationIsRead(notification, channel) ||
          this.isLocallyRead(notification)
        )
          continue;
        if ((pending.get(channel.channelId)?.sequence ?? -1n) > sequence) continue;
        pending.set(channel.channelId, { sequence, notification });
        // Older servers only send the general notification projection.
        if (!channel.botDock) dockMessageArrived = true;
      }
    }
    for (const channelId of this.activityCursors.keys()) {
      if (!byChannel.has(channelId)) {
        this.activityCursors.delete(channelId);
        this.dockSequences.delete(channelId);
      }
    }
    for (const channelId of this.localReads.keys()) {
      if (!byChannel.has(channelId)) this.localReads.delete(channelId);
    }
    const now = this.now();
    for (const [channelId, at] of this.lastAlertAt) {
      if (now - at >= NOTIFICATION_THROTTLE_MS) this.lastAlertAt.delete(channelId);
    }
    if (dockMessageArrived) this.adapter.onMessagesArrived?.();
    // While the window has focus, replies show in the app instead of as banners.
    if (this.adapter.isFocused()) {
      // Native focus can overtake the renderer's separate visible-channel IPC.
      for (const channelId of this.pendingActivity.keys()) this.cancelPending(channelId);
    } else if (this.adapter.isSupported()) {
      for (const [channelId, { notification }] of pending) {
        if (this.lastAlertAt.has(channelId)) continue;
        const existing = this.pendingActivity.get(channelId);
        if (existing) {
          // Coalesce a burst without extending the original delivery deadline.
          existing.notification = notification;
          continue;
        }
        const entry = { notification, cancel: () => {} };
        this.pendingActivity.set(channelId, entry);
        entry.cancel = this.schedule(() => {
          if (this.pendingActivity.get(channelId) !== entry) return;
          this.pendingActivity.delete(channelId);
          if (
            this.adapter.isFocused() ||
            !this.adapter.isSupported() ||
            this.isLocallyRead(entry.notification)
          )
            return;
          this.lastAlertAt.set(channelId, this.now());
          const event = alertEvent(entry.notification);
          this.deliveredActivity.set(event.notificationId, entry.notification);
          this.adapter.deliver(event);
        }, NOTIFICATION_DELIVERY_DELAY_MS);
      }
    }
    this.updateBadge();
  }

  clear(): void {
    for (const channelId of this.pendingActivity.keys()) this.cancelPending(channelId);
    this.localReads.clear();
    this.channelStates.clear();
    for (const id of this.deliveredActivity.keys()) this.adapter.dismiss?.(id);
    this.deliveredActivity.clear();
    this.activityCursors.clear();
    this.dockSequences.clear();
    this.lastAlertAt.clear();
    this.unreadByChannel.clear();
    this.lastCursor = null;
    this.totalUnread = 0;
    this.visibleChannelId = null;
    if (this.lastBadge) {
      this.lastBadge = "";
      this.adapter.setBadge("");
    }
  }
}

const alertEvent = (notification: ChannelNotificationView): DesktopNotificationEvent => ({
  ...notification,
  notificationId: compactNotificationId(
    `${notification.channelId}:${notification.notificationSequence}`
  ),
  groupId: compactNotificationId(notification.channelId),
  // The server has already formatted the title and plain-text body.
  title: notification.title,
  body: truncateNotificationText(notification.body),
});

export interface DesktopOutcomeNotification extends DesktopOutcomeTarget { factKey: string }
export function parseOutcomeNotifications(value: unknown): DesktopOutcomeNotification[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const result: DesktopOutcomeNotification[] = [];
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object") continue;
    const input = candidate as Record<string, unknown>;
    // Future payload versions and event kinds cannot break the existing chat projection.
    if (input.schemaVersion !== 1 || input.kind !== "outcome" || !(OUTCOME_NOTIFICATION_TYPES as readonly unknown[]).includes(input.type)) continue;
    const target = parseDesktopOutcomeTarget(input);
    if (!target?.outcomeId || !target.category || !target.channelId || !target.notificationSequence ||
      typeof input.factKey !== "string" || !input.factKey || input.factKey.length > 300) continue;
    result.push({ ...target, factKey: input.factKey });
  }
  return result;
}
/** Separate channel from chat: only redacted identities from authenticated notification-state. */
export class DesktopOutcomeNotificationManager {
  private seen = new Set<string>();
  private delivered = new Set<string>();
  private initialized = false;
  constructor(private adapter: {
    isFocused: () => boolean; isSupported: () => boolean;
    deliver: (id: string, target: DesktopOutcomeTarget) => void;
    dismiss: (id: string) => void;
  }) {}
  sync(notifications: DesktopOutcomeNotification[]) {
    const current = new Set(notifications.map(notification => notification.factKey));
    for (const id of this.delivered) if (!current.has(id)) { this.adapter.dismiss(id); this.delivered.delete(id); }
    for (const notification of notifications) {
      if (this.seen.has(notification.factKey)) continue;
      this.seen.add(notification.factKey);
      if (this.initialized && !this.adapter.isFocused() && this.adapter.isSupported()) {
        const { factKey, ...target } = notification;
        this.adapter.deliver(factKey, target); this.delivered.add(factKey);
      }
    }
    this.initialized = true;
    while (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!);
  }
  clear() {
    this.delivered.forEach(id => this.adapter.dismiss(id));
    this.delivered.clear(); this.seen.clear(); this.initialized = false;
  }
}
