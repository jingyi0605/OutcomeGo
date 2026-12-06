ALTER TABLE "outcomego_feature_settings"
  ADD COLUMN IF NOT EXISTS "utilityModel" JSONB,
  ADD COLUMN IF NOT EXISTS "routineModel" JSONB;

ALTER TABLE "outcomego_routine"
  ADD COLUMN IF NOT EXISTS "inferenceProvider" TEXT,
  ADD COLUMN IF NOT EXISTS "inferenceModel" TEXT,
  ADD COLUMN IF NOT EXISTS "inferenceReasoning" TEXT;
