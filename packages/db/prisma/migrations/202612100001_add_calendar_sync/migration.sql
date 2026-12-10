CREATE TABLE "outcomego_calendar_sync_account" (
    "id" UUID NOT NULL,
    "userId" TEXT,
    "name" VARCHAR(80) NOT NULL,
    "username" TEXT NOT NULL,
    "secretHash" CHAR(64) NOT NULL,
    "kinds" TEXT[] NOT NULL,
    "includeTasks" BOOLEAN NOT NULL DEFAULT false,
    "writable" BOOLEAN NOT NULL DEFAULT false,
    "includeLinks" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    CONSTRAINT "outcomego_calendar_sync_account_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outcomego_calendar_sync_account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "outcomego_user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "outcomego_calendar_sync_account_username_key" ON "outcomego_calendar_sync_account"("username");
CREATE INDEX "outcomego_calendar_sync_account_owner_revoked_idx" ON "outcomego_calendar_sync_account"("userId", "revokedAt");

CREATE TABLE "outcomego_calendar_sync_resource" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "itemId" TEXT NOT NULL,
    "clientUid" TEXT,
    "clientExtras" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "outcomego_calendar_sync_resource_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outcomego_calendar_sync_resource_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "outcomego_calendar_sync_account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "outcomego_calendar_sync_resource_item_key" ON "outcomego_calendar_sync_resource"("accountId", "itemId");
CREATE UNIQUE INDEX "outcomego_calendar_sync_resource_uid_key" ON "outcomego_calendar_sync_resource"("accountId", "clientUid");
