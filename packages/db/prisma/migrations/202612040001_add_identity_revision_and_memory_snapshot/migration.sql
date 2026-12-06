CREATE TABLE IF NOT EXISTS "outcomego_bot_identity_revision" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "content" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "runId" UUID,
  "restoredFromId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outcomego_bot_identity_revision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outcomego_bot_identity_revision_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "outcomego_bot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "outcomego_bot_identity_revision_bot_id_created_at_idx"
  ON "outcomego_bot_identity_revision" ("botId", "createdAt");

CREATE TABLE IF NOT EXISTS "outcomego_bot_memory_snapshot" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'rolling',
  "source" TEXT NOT NULL,
  "runId" UUID,
  "restoredFromSeq" INTEGER,
  "factCount" INTEGER NOT NULL,
  "facts" JSONB NOT NULL,
  "changes" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_bot_memory_snapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outcomego_bot_memory_snapshot_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "outcomego_bot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "outcomego_bot_memory_snapshot_bot_id_seq_key"
  ON "outcomego_bot_memory_snapshot" ("botId", "seq");

CREATE INDEX IF NOT EXISTS "outcomego_bot_memory_snapshot_bot_id_kind_created_at_idx"
  ON "outcomego_bot_memory_snapshot" ("botId", "kind", "createdAt");
