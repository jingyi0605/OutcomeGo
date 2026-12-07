CREATE TABLE IF NOT EXISTS "outcomego_library_preferences" (
    "ownerId" TEXT NOT NULL,
    "hiddenBotIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outcomego_library_preferences_pkey" PRIMARY KEY ("ownerId")
);
