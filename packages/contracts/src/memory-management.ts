import { Schema } from "effect";

const MemoryKind = Schema.Literal("profile", "log");
const MemoryOrigin = Schema.Literal("tool", "extract", "template", "owner", "curation");

export const BotMemoryEntry = Schema.Struct({
  id: Schema.String,
  content: Schema.String,
  createdAt: Schema.Number,
  kind: MemoryKind,
  origin: Schema.optional(MemoryOrigin),
});
export type BotMemoryEntry = typeof BotMemoryEntry.Type;

export const BotMemoryList = Schema.Struct({
  botId: Schema.String,
  memories: Schema.mutable(Schema.Array(BotMemoryEntry)),
  total: Schema.NonNegativeInt,
  limit: Schema.NonNegativeInt,
  savedId: Schema.optional(Schema.String),
  saved: Schema.optional(Schema.Boolean),
});
export type BotMemoryList = typeof BotMemoryList.Type;

export const BotMemoryCreateInput = Schema.Struct({
  content: Schema.String,
  kind: MemoryKind,
  reason: Schema.optional(Schema.String.pipe(Schema.maxLength(200))),
});
export type BotMemoryCreateInput = typeof BotMemoryCreateInput.Type;

export const BotMemoryUpdateInput = Schema.Struct({
  content: Schema.optional(Schema.String),
  kind: Schema.optional(MemoryKind),
  reason: Schema.optional(Schema.String.pipe(Schema.maxLength(200))),
}).pipe(Schema.filter(
  (input) => input.content !== undefined || input.kind !== undefined
));
export type BotMemoryUpdateInput = typeof BotMemoryUpdateInput.Type;

export const SnapshotFact = Schema.Struct({
  logicalId: Schema.String,
  fact: Schema.String,
  tier: Schema.Literal("profile", "log", "note"),
  origin: Schema.String,
  createdAt: Schema.Number,
});
export type SnapshotFact = typeof SnapshotFact.Type;

const ChangeFact = Schema.Struct({
  logicalId: Schema.String,
  fact: Schema.NullOr(Schema.String),
  erased: Schema.optional(Schema.Literal(true)),
});
export const MemoryChangeOp = Schema.Union(
  Schema.Struct({ ...ChangeFact.fields, op: Schema.Literal("add"), tier: Schema.String, reason: Schema.optional(Schema.String) }),
  Schema.Struct({ ...ChangeFact.fields, op: Schema.Literal("replace"), tier: Schema.String, reason: Schema.optional(Schema.String), from: ChangeFact }),
  Schema.Struct({ ...ChangeFact.fields, op: Schema.Literal("retire"), tier: Schema.String, reason: Schema.String }),
  Schema.Struct({ op: Schema.Literal("forget"), logicalId: Schema.String }),
);
export type MemoryChangeOp = typeof MemoryChangeOp.Type;

export const BotMemorySnapshotSummary = Schema.Struct({
  id: Schema.UUID,
  seq: Schema.Int,
  createdAt: Schema.Number,
  kind: Schema.Literal("rolling", "pre_curation"),
  expiresAt: Schema.optional(Schema.Number),
  source: Schema.Literal("bot", "extract", "curation", "owner", "template", "restore", "baseline"),
  restoredFromSeq: Schema.optional(Schema.Int),
  factCount: Schema.NonNegativeInt,
  counts: Schema.Struct({
    add: Schema.NonNegativeInt, replace: Schema.NonNegativeInt,
    retire: Schema.NonNegativeInt, forget: Schema.NonNegativeInt,
  }),
});
export type BotMemorySnapshotSummary = typeof BotMemorySnapshotSummary.Type;

export const BotMemorySnapshotDetail = Schema.Struct({
  ...BotMemorySnapshotSummary.fields,
  facts: Schema.Array(SnapshotFact),
  currentFacts: Schema.optional(Schema.Array(SnapshotFact)),
  changes: Schema.Array(MemoryChangeOp),
});
export type BotMemorySnapshotDetail = typeof BotMemorySnapshotDetail.Type;

export const BOT_MEMORY_LIST_LIMIT = 1_000;
