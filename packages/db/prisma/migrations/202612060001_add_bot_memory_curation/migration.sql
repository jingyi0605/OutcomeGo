CREATE TABLE IF NOT EXISTS "outcomego_bot_memory_curation" (
  "botId" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "time" TEXT NOT NULL DEFAULT '03:00',
  "nextRunAt" TIMESTAMP(3),
  "activeRunId" UUID,
  "lastRunId" UUID,
  "lastRunAt" TIMESTAMP(3),
  "lastStatus" TEXT,
  "lastSkipReason" TEXT,
  "lastError" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_bot_memory_curation_pkey" PRIMARY KEY ("botId"),
  CONSTRAINT "outcomego_bot_memory_curation_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "outcomego_bot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "outcomego_bot_memory_curation_activeRunId_key"
  ON "outcomego_bot_memory_curation" ("activeRunId");

CREATE INDEX IF NOT EXISTS "outcomego_bot_memory_curation_enabled_next_run_at_idx"
  ON "outcomego_bot_memory_curation" ("enabled", "nextRunAt");
