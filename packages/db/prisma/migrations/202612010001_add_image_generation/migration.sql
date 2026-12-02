ALTER TABLE "outcomego_bot" ADD COLUMN IF NOT EXISTS "imageGenerationEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "outcomego_image_generation_settings" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "providerId" TEXT,
  "modelId" TEXT,
  "editProviderId" TEXT,
  "editModelId" TEXT,
  "maxCallsPerTurn" INTEGER,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_image_generation_settings_pkey" PRIMARY KEY ("id")
);
