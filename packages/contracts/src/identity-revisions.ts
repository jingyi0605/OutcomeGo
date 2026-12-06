import { Schema } from "effect";
import {
  BOT_IDENTITY_MAX_LENGTH,
  IDENTITY_UPDATED_FALLBACK,
  parseIdentityChangedEvent,
} from "./identity-events";

export { BOT_IDENTITY_MAX_LENGTH, IDENTITY_UPDATED_FALLBACK, parseIdentityChangedEvent };

export const BotIdentityRevisionSummary = Schema.Struct({
  id: Schema.UUID,
  source: Schema.Literal("owner", "bot", "baseline"),
  createdAt: Schema.Number,
  length: Schema.NonNegativeInt,
  restoredFromId: Schema.optional(Schema.UUID),
});
export type BotIdentityRevisionSummary = typeof BotIdentityRevisionSummary.Type;

export const BotIdentityRevisionDetail = BotIdentityRevisionSummary.pipe(Schema.extend(Schema.Struct({
  content: Schema.String.pipe(Schema.maxLength(BOT_IDENTITY_MAX_LENGTH)),
})));
export type BotIdentityRevisionDetail = typeof BotIdentityRevisionDetail.Type;

export const IdentityChangedEvent = Schema.Struct({
  type: Schema.Literal("identity-changed"),
  revisionId: Schema.UUID,
  previousRevisionId: Schema.NullOr(Schema.UUID),
  source: Schema.Literal("bot"),
  length: Schema.NonNegativeInt,
});
export type IdentityChangedEvent = typeof IdentityChangedEvent.Type;
