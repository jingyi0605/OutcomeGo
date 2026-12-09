import { expect, test } from "bun:test";
import type { PrismaClient } from "@outcomego/db";
import { Effect } from "effect";
import { PluginConfiguration } from "../../src/services/plugin/configuration";

function makeConfig(connection: Record<string, unknown>) {
  const prisma = {
    pluginConnection: {
      findUnique: async () => structuredClone(connection),
      updateMany: async () => ({ count: 1 }),
    },
  } as unknown as PrismaClient;
  return new PluginConfiguration(prisma, "http://127.0.0.1:8787", async () => {});
}

test("saving an invalid MCP URL setup value returns 400 plugin_setup_invalid instead of 500", async () => {
  const config = makeConfig({
    id: crypto.randomUUID(),
    connectorKey: "remote",
    transport: "http",
    authType: "token",
    endpoint: "${mcpUrl}",
    configuration: {},
    credentials: {},
    status: "disconnected",
    runtimeGeneration: 0,
    installation: {
      status: "installed",
      manifest: {
        schemaVersion: 1,
        key: "remote-test",
        version: "1.0.0",
        name: "Remote Test",
        description: "Test",
        publisher: "OutcomeGo",
        category: "Productivity",
        components: ["mcp"],
        setup: {
          kind: "token",
          connectionKey: "remote",
          title: "Connect",
          description: "Test",
          steps: [],
          fields: [
            { key: "mcpUrl", label: "MCP URL", format: "mcp-url", required: true, secret: false },
            { key: "token", label: "Access token", required: true, secret: true },
          ],
          requiredScopes: [],
        },
        connections: [
          { key: "remote", name: "Remote", transport: "http", auth: "token", endpoint: "${mcpUrl}", tools: [] },
        ],
      },
    },
  });

  const outcome = await Effect.runPromise(
    Effect.either(config.save("conn-1", { values: { mcpUrl: "ftp://example.com/mcp", token: "abc" } }))
  );
  expect(outcome._tag).toBe("Left");
  if (outcome._tag === "Left") {
    expect(outcome.left).toMatchObject({ status: 400, code: "plugin_setup_invalid" });
  }
});

test("saving a public plain-HTTP MCP URL still returns 400 plugin_setup_invalid (preserving HTTPS policy)", async () => {
  const config = makeConfig({
    id: crypto.randomUUID(),
    connectorKey: "remote",
    transport: "http",
    authType: "token",
    endpoint: "${mcpUrl}",
    configuration: {},
    credentials: {},
    status: "disconnected",
    runtimeGeneration: 0,
    installation: {
      status: "installed",
      manifest: {
        schemaVersion: 1,
        key: "remote-test",
        version: "1.0.0",
        name: "Remote Test",
        description: "Test",
        publisher: "OutcomeGo",
        category: "Productivity",
        components: ["mcp"],
        setup: {
          kind: "token",
          connectionKey: "remote",
          title: "Connect",
          description: "Test",
          steps: [],
          fields: [
            { key: "mcpUrl", label: "MCP URL", format: "mcp-url", required: true, secret: false },
          ],
          requiredScopes: [],
        },
        connections: [
          { key: "remote", name: "Remote", transport: "http", auth: "token", endpoint: "${mcpUrl}", tools: [] },
        ],
      },
    },
  });

  const outcome = await Effect.runPromise(
    Effect.either(config.save("conn-1", { values: { mcpUrl: "http://example.com/mcp" } }))
  );
  expect(outcome._tag).toBe("Left");
  if (outcome._tag === "Left") {
    expect(outcome.left).toMatchObject({ status: 400, code: "plugin_setup_invalid" });
  }
});
