import { expect, test } from "bun:test";
import { createPrismaClient, type Prisma, type PrismaClient } from "@outcomego/db";
import { Effect } from "effect";
import { errorResponse } from "../../src/http";
import type { RouteContext } from "../../src/routes/context";
import { settingsRoutes } from "../../src/routes/settings";
import { AutomationWebhooksService } from "../../src/services/automation-webhooks";
import { PluginConfiguration } from "../../src/services/plugin/configuration";
import { PluginQueries } from "../../src/services/plugin/queries";
import { pluginWebhookBaseUrlView, workWebhookPath } from "../../src/services/plugin/work-webhook-url";

const routePath = "/api/server-settings/plugin-webhook-base-url";
const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

function requestSettings(prisma: PrismaClient, method: "GET" | "PUT", body?: unknown) {
  const url = new URL(routePath, "http://localhost");
  return settingsRoutes({
    app: { prisma }, path: routePath, url,
    request: new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
  } as RouteContext).catch(errorResponse);
}

test("webhook base URL accepts local and public HTTP(S) addresses with ports and prefixes", () => {
  for (const baseUrl of [
    "http://192.168.1.20:8787/proxy",
    "http://127.0.0.1:8787",
    "http://[fd00::1]:8787",
    "http://[::1]:8787",
    "http://internal-host:8787",
    "http://internal.local:8787",
    "https://bot.example.com:9443/outcomego",
  ]) expect(pluginWebhookBaseUrlView(` ${baseUrl}/ `)).toEqual({ baseUrl, warning: null });
  expect(pluginWebhookBaseUrlView("http://bot.example.com")).toEqual({
    baseUrl: "http://bot.example.com", warning: expect.any(String),
  });
  expect(pluginWebhookBaseUrlView("http://203.0.113.1").warning).toEqual(expect.any(String));
  expect(workWebhookPath("account/one")).toBe("/api/plugin-webhooks/account%2Fone");
});

test("webhook base URL rejects credentials, query strings, fragments and other schemes", () => {
  const credentials = "fixture-user:fixture-value";
  for (const value of [
    `http://${credentials}@host`, "http://host/path?q=1", "http://host/path?",
    "http://host#fragment", "http://host#", "ftp://host", "host:8787", "https:/host",
  ]) expect(() => pluginWebhookBaseUrlView(value)).toThrow();
});

test("the owner route validates, saves, and clears the receiver without exposing the public URL", async () => {
  const saved = {
    id: "global",
    publicUrl: "https://public.example.test" as string | null,
    pluginWebhookBaseUrl: "",
  };
  const prisma = { automationWebhookSettings: {
    findUnique: async () => saved,
    upsert: async ({ update }: { update: { pluginWebhookBaseUrl: string } }) => Object.assign(saved, update),
    updateMany: async ({ data }: { data: { publicUrl: string | null } }) => Object.assign(saved, data),
  } } as unknown as PrismaClient;
  const call = (method: "GET" | "PUT", input?: unknown) => requestSettings(prisma, method, input);
  expect(await (await call("GET"))!.json()).toEqual({ baseUrl: null, warning: null });
  expect(await (await call("PUT", { baseUrl: "http://bot.example.test/prefix/" }))!.json()).toEqual({
    baseUrl: "http://bot.example.test/prefix", warning: expect.any(String),
  });
  expect((await call("PUT", { baseUrl: "ftp://bot.example.test" }))!.status).toBe(400);
  expect(saved.pluginWebhookBaseUrl).toBe("http://bot.example.test/prefix");
  expect(saved.publicUrl).toBe("https://public.example.test");
  await new AutomationWebhooksService(prisma, async () => undefined, fetch, "").updatePublicUrl({ publicUrl: "" });
  expect(await (await call("GET"))!.json()).toMatchObject({ baseUrl: "http://bot.example.test/prefix" });
  expect(await (await call("PUT", { baseUrl: null }))!.json()).toEqual({ baseUrl: null, warning: null });
  expect(saved).toEqual({ id: "global", publicUrl: null, pluginWebhookBaseUrl: "" });
});

test.skipIf(!databaseUrl)("owner settings persist, override the initial environment, and isolate the public URL", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const previous = process.env.OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL;
  const publicUrl = "https://public.example.test";
  process.env.OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL = "https://initial.example.test";
  const call = async (method: "GET" | "PUT", body?: unknown) => {
    const response = await requestSettings(prisma, method, body);
    return { status: response!.status, body: await response!.json() };
  };
  try {
    await prisma.automationWebhookSettings.upsert({
      where: { id: "global" }, create: { id: "global", publicUrl }, update: { publicUrl, pluginWebhookBaseUrl: null },
    });
    expect((await call("GET")).body).toEqual({ baseUrl: "https://initial.example.test", warning: null });
    expect(await call("PUT", { baseUrl: "http://bot.example.com/proxy" })).toEqual({
      status: 200, body: { baseUrl: "http://bot.example.com/proxy", warning: expect.any(String) },
    });
    expect((await call("PUT", { baseUrl: "http://192.168.1.20:8787/prefix/" })).status).toBe(200);
    expect((await call("PUT", { baseUrl: "https://host?" })).status).toBe(400);
    expect((await call("PUT", {})).status).toBe(400);
    expect((await call("GET")).body).toEqual({ baseUrl: "http://192.168.1.20:8787/prefix", warning: null });
    expect(await prisma.automationWebhookSettings.findUnique({ where: { id: "global" }, select: { publicUrl: true } })).toEqual({ publicUrl });
    await new AutomationWebhooksService(prisma, async () => undefined, fetch, "").updatePublicUrl({ publicUrl: "" });
    expect((await call("GET")).body).toEqual({ baseUrl: "http://192.168.1.20:8787/prefix", warning: null });
    expect((await call("PUT", { baseUrl: null })).body).toEqual({ baseUrl: null, warning: null });
    expect((await call("GET")).body).toEqual({ baseUrl: null, warning: null });
  } finally {
    if (previous === undefined) delete process.env.OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL;
    else process.env.OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL = previous;
    await prisma.automationWebhookSettings.deleteMany({ where: { id: "global" } });
    await prisma.$disconnect();
  }
});

const connector = {
  key: "fixture",
  name: "Fixture",
  tools: [],
  setup: { fields: [
    { key: "webhookSecret", label: "Webhook Secret", secret: true },
    { key: "excludedWorkspaceIds", label: "Excluded workspaces", secret: false },
    { key: "apiKey", label: "API key", secret: true },
  ] },
  workTracking: {
    scope: { excludeConfigKey: "excludedWorkspaceIds" },
    webhook: { secretConfigKey: "webhookSecret" },
  },
};

test("work-only saves preserve legacy API credentials, OAuth state, and runtime generation", async () => {
  const receivedAt = new Date("2026-12-01T00:00:00.000Z");
  const legacyCredentials = { bearerToken: crypto.randomUUID(), oauth: { tokens: { expires_in: 3600 } } };
  const workValue = "fixture-work-value";
  const row = {
    id: "fixture-connection", name: connector.name, alias: "default", createdAt: receivedAt,
    connectorKey: connector.key, transport: "http", status: "ready", authType: "token",
    endpoint: "https://mcp.example.test/rpc", connectedAt: receivedAt, webhookReceivedAt: receivedAt,
    runtimeGeneration: 4, configuration: {}, credentials: legacyCredentials,
    installation: { manifest: { key: "fixture", name: "Fixture", skills: [], connections: [connector] } },
  };
  const updates: Array<Prisma.PluginConnectionUpdateManyArgs> = [];
  const prisma = {
    pluginConnection: {
      findUnique: async () => row,
      findMany: async () => [row],
      updateMany: async (input: Prisma.PluginConnectionUpdateManyArgs) => {
        updates.push(input);
        Object.assign(row, input.data);
        return { count: 1 };
      },
    },
    automationWebhookSettings: {
      findUnique: async () => ({ pluginWebhookBaseUrl: "https://proxy.example.test/prefix" }),
    },
  } as unknown as PrismaClient;
  const stops: string[] = [];
  const configuration = new PluginConfiguration(prisma, "https://app.example.test", async (id) => { stops.push(id); });
  const save = (input: Parameters<typeof configuration.save>[1]) => Effect.runPromise(configuration.save(row.id, input));
  await save({ secrets: { webhookSecret: { action: "replace", value: workValue } } });
  await save({
    values: { excludedWorkspaceIds: "workspace-1" },
    secrets: { webhookSecret: { action: "keep" } },
    endpoint: row.endpoint,
  });
  expect(row).toMatchObject({
    status: "ready", connectedAt: receivedAt, runtimeGeneration: 4,
    credentials: { ...legacyCredentials, values: { webhookSecret: workValue } },
    configuration: { values: { excludedWorkspaceIds: "workspace-1" } },
  });
  const details = await Effect.runPromise(configuration.get(row.id));
  expect(details).toMatchObject({
    supportsWorkWebhook: true,
    webhookUrl: "https://proxy.example.test/prefix/api/plugin-webhooks/fixture-connection",
    webhookReceivedAt: receivedAt.toISOString(), configuredSecrets: ["webhookSecret", "token"],
  });
  expect(JSON.stringify(details)).not.toContain(workValue);
  expect(updates[0]?.where).toMatchObject({ status: "ready", runtimeGeneration: 4, credentials: { equals: legacyCredentials } });
  expect(stops).toEqual([]);

  await save({ secrets: { apiKey: { action: "replace", value: "fixture-new-api-key" } } });
  expect(updates.at(-1)?.data).toMatchObject({ status: "disconnected", runtimeGeneration: { increment: 1 } });
  expect(stops).toEqual([row.id]);
});

test.skipIf(!databaseUrl)("both account views expose current receiver details while work edits preserve readiness", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const pluginKey = `work-webhook-${crypto.randomUUID()}`;
  const install = await prisma.pluginInstallation.create({ data: {
    pluginKey, version: "1.0.0", name: "Fixture", publisher: "Tests",
    manifest: { key: pluginKey, name: "Fixture", connections: [connector], skills: [], components: ["mcp"] },
  } });
  const receivedAt = new Date("2026-12-01T00:00:00.000Z");
  const stops: string[] = [];
  const configuration = new PluginConfiguration(prisma, "http://127.0.0.1:8787", async (id) => { stops.push(id); });
  const queries = new PluginQueries(prisma, async () => [], async () => undefined, "http://127.0.0.1:8787");
  try {
    const connection = await prisma.pluginConnection.create({ data: {
      installationId: install.id, connectorKey: connector.key, name: connector.name, status: "ready",
      transport: "http", authType: "token", endpoint: "https://mcp.example.test/rpc",
      configuration: {}, credentials: { bearerToken: crypto.randomUUID(), values: { apiKey: crypto.randomUUID() } },
      connectedAt: receivedAt, webhookReceivedAt: receivedAt, runtimeGeneration: 4,
    } });
    const webhookPath = `/api/plugin-webhooks/${connection.id}`;
    const settings = async () => (await Effect.runPromise(queries.settings())).installs.find(({ id }) => id === install.id)!.connections[0]!;
    const details = async () => Effect.runPromise(configuration.get(connection.id));
    const save = async (input: Parameters<typeof configuration.save>[1]) => Effect.runPromise(configuration.save(connection.id, input));
    const row = async () => prisma.pluginConnection.findUniqueOrThrow({ where: { id: connection.id } });
    const setBaseUrl = async (pluginWebhookBaseUrl: string) => prisma.automationWebhookSettings.upsert({
      where: { id: "global" }, create: { id: "global", pluginWebhookBaseUrl }, update: { pluginWebhookBaseUrl },
    });
    await setBaseUrl("");
    const view = { supportsWorkWebhook: true, webhookPath, webhookUrl: null, webhookReceivedAt: receivedAt.toISOString() };
    expect(await details()).toMatchObject(view);
    expect(await settings()).toMatchObject(view);
    const baseUrl = "https://proxy.example.test/outcomego";
    await setBaseUrl(baseUrl);
    const configuredView = { ...view, webhookUrl: `${baseUrl}${webhookPath}` };
    expect(await details()).toMatchObject(configuredView);
    expect(await settings()).toMatchObject(configuredView);
    expect((await Effect.runPromise(queries.pollConnectionStatuses([connection.id]))).connections[0]).toMatchObject(configuredView);

    await save({ secrets: { webhookSecret: { action: "replace", value: "fixture-work-secret" } } });
    expect(await row()).toMatchObject({ status: "ready", runtimeGeneration: 4, connectedAt: receivedAt });
    expect(await details()).toMatchObject({ configuredSecrets: expect.arrayContaining(["webhookSecret"]) });
    expect(JSON.stringify(await details())).not.toContain("fixture-work-secret");
    await save({ values: { excludedWorkspaceIds: "workspace-1" } });
    expect(await row()).toMatchObject({ status: "ready", runtimeGeneration: 4, connectedAt: receivedAt });
    expect(stops).toEqual([]);

    await save({ endpoint: "https://different.example.test/rpc" });
    expect(await row()).toMatchObject({ status: "disconnected", runtimeGeneration: 5, connectedAt: null });
    await prisma.pluginConnection.update({ where: { id: connection.id }, data: { status: "ready" } });
    await save({ secrets: { apiKey: { action: "replace", value: "replacement-fixture-api-key" } } });
    expect(await row()).toMatchObject({ status: "disconnected", runtimeGeneration: 6 });
    expect(stops).toEqual([connection.id, connection.id]);
  } finally {
    await prisma.pluginInstallation.delete({ where: { id: install.id } });
    await prisma.automationWebhookSettings.deleteMany({ where: { id: "global" } });
    await prisma.$disconnect();
  }
});
