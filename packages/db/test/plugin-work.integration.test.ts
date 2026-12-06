import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client } from "pg";
import { createPrismaClient } from "../src";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;

let prisma: ReturnType<typeof createPrismaClient>;
let database: Client;
let installationId: string;

beforeAll(async () => {
  if (!url) return;
  prisma = createPrismaClient(url);
  database = new Client({ connectionString: url });
  await database.connect();
  installationId = (await prisma.pluginInstallation.create({ data: {
    pluginKey: `work-test-${crypto.randomUUID()}`, version: "1.0.0", name: "Work Test", publisher: "Test", manifest: {},
  } })).id;
});

afterAll(async () => {
  if (installationId) await prisma.pluginInstallation.deleteMany({ where: { id: installationId } });
  await prisma?.$disconnect();
  await database?.end();
});

test.skipIf(!url)("mirrors isolate connections, permit unobserved edges, and cascade on connection deletion", async () => {
  const connectionData = { installationId, connectorKey: "work", name: "Work", transport: "stdio", authType: "none" };
  const first = await prisma.pluginConnection.create({ data: connectionData });
  const second = await prisma.pluginConnection.create({ data: { ...connectionData, alias: "other" } });
  expect(first).toMatchObject({ workPolledAt: null, workSyncedAt: null, webhookReceivedAt: null, workAllowedScopeIds: null });
  const itemData = { connectionId: first.id, externalId: "item", scopeId: "scope", title: "Example", state: "working" };
  const item = await prisma.pluginWorkItem.create({ data: itemData });
  expect(item).toMatchObject({ observedAt: null, revision: 1, origin: "external", goneAt: null });
  await expect(Promise.resolve(prisma.pluginWorkItem.create({ data: itemData }))).rejects.toMatchObject({ code: "P2002" });
  const other = await prisma.pluginWorkItem.create({ data: { ...itemData, connectionId: second.id } });
  await prisma.pluginConnection.delete({ where: { id: first.id } });
  expect(await prisma.pluginWorkItem.findUnique({ where: { id: item.id } })).toBeNull();
  expect(await prisma.pluginWorkItem.findUnique({ where: { id: other.id } })).toEqual(other);
});

test.skipIf(!url)("mirror indexes and nullable settings are present", async () => {
  const indexes = await database.query<{ indexname: string }>(
    "SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'outcomego_plugin_work_item'",
  );
  expect(indexes.rows.map((row) => row.indexname)).toEqual(expect.arrayContaining([
    "outcomego_plugin_work_item_identity_key",
    "outcomego_plugin_work_item_connection_gone_state_idx",
    "outcomego_plugin_work_item_bot_idx",
    "outcomego_plugin_work_item_request_idx",
    "outcomego_plugin_work_item_outcome_idx",
  ]));
  const columns = await database.query<{ is_nullable: string }>(
    "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'outcomego_automation_webhook_settings' AND column_name = 'pluginWebhookBaseUrl'",
  );
  expect(columns.rows).toEqual([{ is_nullable: "YES" }]);
});

test.skipIf(!url)("the migration applies and can be reapplied over the preceding columns", async () => {
  const migration = await Bun.file(new URL("../prisma/migrations/202612060003_add_plugin_work_tracking/migration.sql", import.meta.url)).text();
  await database.query("BEGIN");
  try {
    await database.query(`DROP TABLE "outcomego_plugin_work_item";
      ALTER TABLE "outcomego_plugin_connection" DROP COLUMN "workPolledAt", DROP COLUMN "workSyncedAt",
        DROP COLUMN "webhookReceivedAt", DROP COLUMN "workAllowedScopeIds";
      ALTER TABLE "outcomego_automation_webhook_settings" DROP COLUMN "pluginWebhookBaseUrl";`);
    await database.query(migration);
    await database.query(migration);
    const result = await database.query(`SELECT indexname FROM pg_indexes
      WHERE tablename = 'outcomego_plugin_work_item' AND schemaname = current_schema()`);
    expect(result.rowCount).toBe(6);
  } finally {
    await database.query("ROLLBACK");
  }
});
