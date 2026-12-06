import { describe, expect, test } from "bun:test";
import type { ChannelMessageView } from "@outcomego/contracts";
import {
  channelMessageSummary,
  channelIdentityChangedEventFor,
  channelNameChangedEventFor,
  routineChangedEventFor,
  turnInterruptedEventFor,
} from "../src/renderer/lib/channel-events";

const message = (metadata: unknown): ChannelMessageView => ({
  id: "event-1",
  sequence: "1",
  channelId: "channel-1",
  sender: "system",
  senderBotId: null,
  sourceRunId: null,
  content: "",
  metadata,
  createdAt: "2026-08-27T18:12:00.000Z",
});

describe("channel timeline events", () => {
  test("identity changes preserve their revision references and fallback label", () => {
    const event = { type: "identity-changed", revisionId: "b68e1c5b-6537-4640-9a40-5d8abc09a2aa", previousRevisionId: "b68e1c5b-6537-4640-9a40-5d8abc09a2ab", source: "bot", length: 8 };
    const value = { ...message({ type: "event", event }), content: "Identity updated" };
    expect(channelIdentityChangedEventFor(value)).toEqual(event);
    expect(channelMessageSummary(value)).toBe("Identity updated");
    expect(channelIdentityChangedEventFor({ ...value, sender: "agent" })).toBeNull();
    expect(channelIdentityChangedEventFor(message({ type: "event", event: { ...event, revisionId: "bad" } }))).toBeNull();
  });
  test("projects a structured name change into the exact visible label", () => {
    const value = message({
      type: "event",
      event: { type: "name-changed", from: "New Bot", to: "a2a" },
    });

    expect(channelNameChangedEventFor(value)).toEqual({
      type: "name-changed",
      from: "New Bot",
      to: "a2a",
    });
    expect(channelMessageSummary(value)).toBe("Renamed to a2a");
  });

  test("does not treat arbitrary system metadata as a rename", () => {
    expect(channelNameChangedEventFor(message({ type: "status" }))).toBeNull();
  });

  test("projects durable OutcomeGo-compatible routine lifecycle events", () => {
    const value = message({
      type: "event",
      event: {
        type: "automation-changed",
        action: "disabled",
        automationId: "routine-1",
        automationName: "Daily digest",
      },
    });

    expect(routineChangedEventFor(value)).toEqual({
      type: "automation-changed",
      action: "disabled",
      automationId: "routine-1",
      automationName: "Daily digest",
    });
    expect(channelMessageSummary(value)).toBe("Disabled routine Daily digest");
  });

  test("shows a restart notice as its own text, only for system messages", () => {
    const notice = "This reply was interrupted by a restart. Send your message again to continue.";
    const value = {
      ...message({ type: "event", event: { type: "turn-interrupted", reason: "restart", runId: "run-1" } }),
      content: notice,
    };

    expect(turnInterruptedEventFor(value)).toEqual({ type: "turn-interrupted", reason: "restart" });
    expect(channelMessageSummary(value)).toBe(notice);
    expect(turnInterruptedEventFor({ ...value, sender: "agent" })).toBeNull();
    expect(turnInterruptedEventFor(message({ type: "event", event: { type: "name-changed" } }))).toBeNull();
  });
});
