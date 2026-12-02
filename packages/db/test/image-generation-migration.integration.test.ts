import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "pg";
import { createPrismaClient } from "../src/client";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const migrationDirectory = join(import.meta.dir, "../prisma/migrations/202612010001_add_image_generation");
const previousSchemaMarker = "OutcomeGo schema ready: outcomego-v1:d44e07e10243142bc713c67226510711548a8005c2b2c605ac2c9f7503894adc";

async function deploy(databaseUrl: string) {
  const process = Bun.spawn(["bun", "scripts/deploy-schema.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...Bun.env, DATABASE_URL: databaseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  expect(status, `${stdout}\n${stderr}`).toBe(0);
}

const publicColumns = (client: Client) =>
  client.query(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' ORDER BY table_name, column_name`).then((result) => result.rows);

test.skipIf(!url)("image generation upgrades and rolls back without changing existing robot data", async () => {
  const name = `outcomego_image_${crypto.randomUUID().slice(0, 8)}`;
  const admin = new Client({ connectionString: url! });
  await admin.connect();
  const target = new URL(url!);
  target.pathname = `/${name}`;
  const database = new Client({ connectionString: target.toString() });
  const prisma = createPrismaClient(target.toString());
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    await deploy(target.toString());
    await database.connect();
    const bot = await prisma.bot.create({ data: { name: "Existing robot", defaultDirectory: "/workspace" } });
    expect(bot.imageGenerationEnabled).toBe(false);
    const initialColumns = await publicColumns(database);
    const initialRobot = { id: bot.id, name: bot.name, defaultDirectory: bot.defaultDirectory };
    const rollback = await Bun.file(join(migrationDirectory, "rollback.sql")).text();
    await database.query(rollback);
    await database.query(`COMMENT ON SCHEMA public IS '${previousSchemaMarker}'`);
    const previousColumns = await publicColumns(database);
    expect(initialColumns.filter((column) =>
      column.table_name !== "outcomego_image_generation_settings" &&
      !(column.table_name === "outcomego_bot" && column.column_name === "imageGenerationEnabled")
    )).toEqual(previousColumns);

    const migrate = await Bun.file(join(migrationDirectory, "migration.sql")).text();
    await database.query(migrate);
    await database.query(migrate);
    await deploy(target.toString());
    await deploy(target.toString());
    expect(await publicColumns(database)).toEqual(initialColumns);
    expect(await prisma.bot.findUniqueOrThrow({ where: { id: bot.id } })).toMatchObject({
      ...initialRobot, imageGenerationEnabled: false,
    });
    await prisma.bot.update({ where: { id: bot.id }, data: { imageGenerationEnabled: true } });
    await prisma.imageGenerationSettings.create({
      data: { providerId: "openai", modelId: "image", maxCallsPerTurn: 2 },
    });
    expect(await prisma.imageGenerationSettings.findUniqueOrThrow({ where: { id: "global" } }))
      .toMatchObject({ providerId: "openai", modelId: "image", maxCallsPerTurn: 2 });

    await database.query(rollback);
    expect(await publicColumns(database)).toEqual(previousColumns);
    expect((await database.query(
      'SELECT id, name, "defaultDirectory" FROM "outcomego_bot" WHERE id = $1', [bot.id]
    )).rows).toEqual([initialRobot]);
    await database.query(migrate);
    await deploy(target.toString());
    expect(await publicColumns(database)).toEqual(initialColumns);
    expect(await prisma.imageGenerationSettings.count()).toBe(0);
  } finally {
    await prisma.$disconnect();
    await database.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
}, 120_000);
