CREATE TABLE "outcomego_activity_digest" (
  "itemId" TEXT NOT NULL,
  "sourceHash" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "brief" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_activity_digest_pkey" PRIMARY KEY ("itemId")
);
