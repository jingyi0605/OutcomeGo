ALTER TABLE "outcomego_plugin_connection"
  ADD COLUMN IF NOT EXISTS "workPolledAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "workSyncedAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "webhookReceivedAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "workAllowedScopeIds" JSONB;

ALTER TABLE "outcomego_automation_webhook_settings"
  ADD COLUMN IF NOT EXISTS "pluginWebhookBaseUrl" TEXT;

CREATE TABLE IF NOT EXISTS "outcomego_plugin_work_item" (
  "id" UUID NOT NULL,
  "connectionId" UUID NOT NULL,
  "externalId" TEXT NOT NULL,
  "scopeId" TEXT NOT NULL,
  "scopeName" TEXT,
  "title" TEXT NOT NULL,
  "summary" TEXT,
  "actorLabel" TEXT,
  "state" TEXT NOT NULL,
  "attention" TEXT,
  "attentionRef" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "stateSince" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "edgeOccurredAt" TIMESTAMPTZ(6),
  "listStatus" TEXT,
  "listUpdatedAt" TIMESTAMPTZ(6),
  "baselineUpdatedAt" TIMESTAMPTZ(6),
  "idleStreak" INTEGER NOT NULL DEFAULT 0,
  "observedAt" TIMESTAMPTZ(6),
  "goneAt" TIMESTAMPTZ(6),
  "origin" TEXT NOT NULL DEFAULT 'external',
  "botId" UUID,
  "runId" UUID,
  "requestRunId" UUID,
  "outcomeId" UUID,
  "attributedAt" TIMESTAMPTZ(6),
  "ackedRevision" INTEGER,
  "notifiedRevision" INTEGER,
  "notifiedFactKey" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "outcomego_plugin_work_item_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outcomego_plugin_work_item_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "outcomego_plugin_connection" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "outcomego_plugin_work_item_botId_fkey" FOREIGN KEY ("botId") REFERENCES "outcomego_bot" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "outcomego_plugin_work_item_runId_fkey" FOREIGN KEY ("runId") REFERENCES "outcomego_run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "outcomego_plugin_work_item_requestRunId_fkey" FOREIGN KEY ("requestRunId") REFERENCES "outcomego_run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "outcomego_plugin_work_item_outcomeId_fkey" FOREIGN KEY ("outcomeId") REFERENCES "outcomego_outcome" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "outcomego_plugin_work_item_identity_key" ON "outcomego_plugin_work_item" ("connectionId", "externalId");
CREATE INDEX IF NOT EXISTS "outcomego_plugin_work_item_connection_gone_state_idx" ON "outcomego_plugin_work_item" ("connectionId", "goneAt", "state");
CREATE INDEX IF NOT EXISTS "outcomego_plugin_work_item_bot_idx" ON "outcomego_plugin_work_item" ("botId");
CREATE INDEX IF NOT EXISTS "outcomego_plugin_work_item_request_idx" ON "outcomego_plugin_work_item" ("requestRunId");
CREATE INDEX IF NOT EXISTS "outcomego_plugin_work_item_outcome_idx" ON "outcomego_plugin_work_item" ("outcomeId");
