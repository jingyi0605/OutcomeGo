import { expect, test } from "bun:test";
import { Schema } from "effect";
import { BotIdentityRevisionDetail, BotIdentityRevisionSummary, IdentityChangedEvent } from "../src/identity-revisions";

test("identity contracts expose summary and event metadata without the identity text", () => {
  const id = "29fbea59-1255-455a-8897-9831332ddc5d";
  const summary = { id, source: "bot", length: 13, createdAt: 1 } as const;
  const detail = { ...summary, content: "Example text." };
  expect(Schema.decodeUnknownSync(BotIdentityRevisionSummary)(detail)).toEqual(summary);
  expect(Schema.encodeSync(BotIdentityRevisionDetail)(Schema.decodeUnknownSync(BotIdentityRevisionDetail)(detail))).toEqual(detail);
  const event = { type: "identity-changed", revisionId: id, previousRevisionId: null, source: "bot", length: 13 } as const;
  expect(Schema.encodeSync(IdentityChangedEvent)(Schema.decodeUnknownSync(IdentityChangedEvent)({ ...event, content: detail.content }))).toEqual(event);
});
