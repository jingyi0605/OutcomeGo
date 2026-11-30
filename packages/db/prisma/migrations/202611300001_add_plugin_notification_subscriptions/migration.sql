CREATE TABLE "outcomego_plugin_notification_subscription" (
  "id" UUID NOT NULL,
  "connectionId" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "categories" TEXT[] DEFAULT ARRAY['action', 'result', 'todo', 'message']::TEXT[],
  "botMessageLevel" TEXT NOT NULL DEFAULT 'final_only',
  "pausedByDisconnectAt" TIMESTAMP(3),
  "lastSucceededAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "lastErrorMessage" TEXT,
  "lastErrorAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_plugin_notification_subscription_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outcomego_plugin_notification_subscription_connection_id_fkey" FOREIGN KEY ("connectionId")
    REFERENCES "outcomego_plugin_connection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "outcomego_plugin_notification_subscription_connection_id_key"
  ON "outcomego_plugin_notification_subscription" ("connectionId");

ALTER TABLE "outcomego_plugin_notification_subscription" ADD CONSTRAINT "outcomego_plugin_notification_subscription_valid" CHECK (
  "categories" IS NOT NULL
  AND array_ndims("categories") = 1
  AND cardinality("categories") > 0
  AND "categories" <@ ARRAY['action', 'result', 'todo', 'message']
  AND cardinality("categories") = (
    ('action' = ANY("categories"))::int
    + ('result' = ANY("categories"))::int
    + ('todo' = ANY("categories"))::int
    + ('message' = ANY("categories"))::int
  )
  AND "botMessageLevel" IN ('final_only', 'every_message')
);
