import { expect, test } from "bun:test";
import { Client } from "pg";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const migration = await Bun.file(new URL("../prisma/migrations/202612100001_add_calendar_sync/migration.sql", import.meta.url)).text();

test.skipIf(!url)("calendar sync SQL keeps owner rows, enforces unique logins and per-account resources, and cascades", async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(`BEGIN;
      CREATE SCHEMA calendar_sync_migration_test;
      SET LOCAL search_path TO calendar_sync_migration_test;
      CREATE TABLE "outcomego_user" (LIKE public."outcomego_user" INCLUDING ALL);
      INSERT INTO "outcomego_user" (id, name, email, "updatedAt") VALUES ('fixture', 'Original', 'fixture@example.test', now());`);
    const before = await db.query('SELECT * FROM "outcomego_user"');
    await db.query(migration);
    expect((await db.query('SELECT * FROM "outcomego_user"')).rows).toEqual(before.rows);

    const account = (owner: string | null, username: string) => db.query(`INSERT INTO "outcomego_calendar_sync_account"
      (id, "userId", name, username, "secretHash", kinds) VALUES ($1, $2, 'Fixture', $3, 'digest', ARRAY['todo'])
      RETURNING id, "includeTasks", writable, "includeLinks", "revokedAt"`, [crypto.randomUUID(), owner, username]);
    const created = (await account("fixture", "fixture-login")).rows[0]!;
    expect(created).toMatchObject({ includeTasks: false, writable: false, includeLinks: false, revokedAt: null });
    await account(null, "local-login");
    await db.query("SAVEPOINT login");
    await expect(account("fixture", "fixture-login")).rejects.toMatchObject({ code: "23505" });
    await db.query("ROLLBACK TO SAVEPOINT login");
    await expect(account("missing", "other-login")).rejects.toMatchObject({ code: "23503" });
    await db.query("ROLLBACK TO SAVEPOINT login");

    const resource = (itemId: string, clientUid: string | null) => db.query(`INSERT INTO "outcomego_calendar_sync_resource"
      (id, "accountId", "itemId", "clientUid") VALUES ($1, $2, $3, $4)`, [crypto.randomUUID(), created.id, itemId, clientUid]);
    await resource("todo:a", "client-1");
    await resource("todo:b", null);
    await resource("todo:c", null);
    await db.query("SAVEPOINT item");
    await expect(resource("todo:a", null)).rejects.toMatchObject({ code: "23505" });
    await db.query("ROLLBACK TO SAVEPOINT item");
    await expect(resource("todo:d", "client-1")).rejects.toMatchObject({ code: "23505" });
    await db.query("ROLLBACK TO SAVEPOINT item");
    expect((await db.query('SELECT "clientExtras" FROM "outcomego_calendar_sync_resource" LIMIT 1')).rows[0]).toEqual({ clientExtras: {} });

    await db.query('DELETE FROM "outcomego_calendar_sync_account" WHERE id = $1', [created.id]);
    expect((await db.query('SELECT 1 FROM "outcomego_calendar_sync_resource"')).rowCount).toBe(0);
    await db.query('DELETE FROM "outcomego_user" WHERE id = $1', ["fixture"]);
    expect((await db.query('SELECT 1 FROM "outcomego_calendar_sync_account" WHERE username = $1', ["local-login"])).rowCount).toBe(1);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
