ALTER TABLE "outcomego_plugin_work_item"
  ADD COLUMN IF NOT EXISTS "agentType" TEXT,
  ADD COLUMN IF NOT EXISTS "historyContext" TEXT;
