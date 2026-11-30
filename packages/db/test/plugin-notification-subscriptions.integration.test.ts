import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "pg";
import { createPrismaClient } from "../src";

const url = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const constraint = "outcomego_plugin_notification_subscription_valid";

describe.skipIf(!url)("plugin notification subscriptions", () => {
  let db: Client;
  let prisma: ReturnType<typeof createPrismaClient>;
  let installationId: string;
  let connectionId: string;
  let otherConnectionId: string;

  beforeAll(async () => {
    db = new Client({ connectionString: url! });
    await db.connect();
    prisma = createPrismaClient(url!);

    const installation = await prisma.pluginInstallation.create({
      data: {
        pluginKey: `notification-test-${crypto.randomUUID()}`,
        version: "1.0.0",
        name: "Notification Test",
        publisher: "Test",
        manifest: {},
      },
    });
    installationId = installation.id;

    const connectionData = {
      installationId,
      connectorKey: "webhook",
      name: "Webhook",
      transport: "stdio",
      authType: "none",
    };
    connectionId = (await prisma.pluginConnection.create({ data: connectionData })).id;
    otherConnectionId = (await prisma.pluginConnection.create({
      data: { ...connectionData, alias: "other" },
    })).id;
  });

  afterAll(async () => {
    try {
      if (installationId) await prisma.pluginInstallation.deleteMany({ where: { id: installationId } });
    } finally {
      await prisma?.$disconnect();
      await db?.end();
    }
  });

  test("enforces category and message level constraints for raw writes", async () => {
    const insert = (categories: unknown, level: string) => db.query(
      `INSERT INTO "outcomego_plugin_notification_subscription"
        ("id", "connectionId", "categories", "botMessageLevel", "updatedAt")
        VALUES ($1, $2, $3::text[], $4, now())`,
      [crypto.randomUUID(), connectionId, categories, level]
    );

    for (const categories of [null, [], ["unknown"], ["action", "test"], ["todo", "todo"], ["todo", null], [["action"], ["todo"]]]) {
      await expect(insert(categories, "final_only")).rejects.toMatchObject({ code: "23514", constraint });
    }
    await expect(insert(["message"], "all")).rejects.toMatchObject({ code: "23514", constraint });
  });

  test("applies defaults and enforces unique connections with cascading deletion", async () => {
    const first = await prisma.pluginNotificationSubscription.create({ data: { connectionId } });
    expect(first).toMatchObject({
      enabled: true,
      categories: ["action", "result", "todo", "message"],
      botMessageLevel: "final_only",
      pausedByDisconnectAt: null,
      lastSucceededAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      lastErrorAt: null,
    });
    expect(first.createdAt).toBeInstanceOf(Date);
    expect(first.updatedAt).toBeInstanceOf(Date);
    await expect(Promise.resolve(prisma.pluginNotificationSubscription.create({ data: { connectionId } })))
      .rejects.toMatchObject({ code: "P2002" });
    await expect(Promise.resolve(prisma.pluginNotificationSubscription.create({
      data: { connectionId: crypto.randomUUID() },
    })))
      .rejects.toMatchObject({ code: "P2003" });

    const other = await prisma.pluginNotificationSubscription.create({
      data: {
        connectionId: otherConnectionId,
        enabled: false,
        categories: ["message", "action"],
        botMessageLevel: "every_message",
      },
    });
    await prisma.pluginConnection.delete({ where: { id: connectionId } });
    expect(await prisma.pluginNotificationSubscription.findUnique({ where: { id: first.id } })).toBeNull();
    expect(await prisma.pluginNotificationSubscription.findUnique({ where: { connectionId: otherConnectionId } }))
      .toEqual(other);

    await prisma.pluginInstallation.delete({ where: { id: installationId } });
    expect(await prisma.pluginNotificationSubscription.findUnique({ where: { id: other.id } })).toBeNull();
  });
});
