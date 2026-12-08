import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CodexHostClient } from "../client";
import { callTool, listToolDefinitions } from "../server";

describe("CodexHost MCP server registry", () => {
  test("lists 31 total tools with exact 26 Bot-visible tools and 5 hostOnly tools", () => {
    const all = listToolDefinitions();
    expect(all).toHaveLength(31);
    expect(new Set(all.map((t) => t.name)).size).toBe(31);

    const hostOnly = all.filter(
      (t) => (t as { _meta?: Record<string, unknown> })._meta?.["outcomego/hostOnly"] === true
    );
    const botVisible = all.filter(
      (t) => (t as { _meta?: Record<string, unknown> })._meta?.["outcomego/hostOnly"] !== true
    );

    expect(hostOnly.map((t) => t.name).sort()).toEqual([
      "_host_events_poll",
      "_host_work_history",
      "_host_work_questions",
      "_host_work_scopes",
      "_host_work_sessions",
    ]);
    expect(botVisible).toHaveLength(26);
  });

  test("formats structured redacted JSON error for unknown tool and schema violations", async () => {
    const token = "chc_secret_server_tok";
    const client = new CodexHostClient({
      env: {
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
        CODEXHOST_CLIENT_TOKEN: token,
      },
      fetcher: async () => new Response("{}", { status: 200 }),
    });

    const unknown = await callTool("no_such_tool", {}, client);
    expect(unknown.isError).toBe(true);
    expect(JSON.parse(unknown.content[0]!.text)).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });

    const invalid = await callTool("thread_read", { thread: "t1", badKey: 1 }, client);
    expect(invalid.isError).toBe(true);
    const parsedInvalid = JSON.parse(invalid.content[0]!.text);
    expect(parsedInvalid.error.code).toBe("VALIDATION_ERROR");
    expect(invalid.content[0]!.text).not.toContain(token);
  });
});

describe("MCP stdio startup probe prevents false connected state", () => {
  test("rejects listTools with CONFIG_ERROR when env vars are unset", async () => {
    const serverPath = resolve(import.meta.dir, "../server.ts");
    const transport = new StdioClientTransport({
      command: "bun",
      args: [serverPath],
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
      },
    });
    const mcpClient = new Client({ name: "codex-host-test-client", version: "0.2.1" });

    try {
      await mcpClient.connect(transport);
      await expect(mcpClient.listTools()).rejects.toThrow(/CONFIG_ERROR/);
    } finally {
      await mcpClient.close();
    }
  });

  test("rejects listTools with redacted UNAUTHORIZED when CodexHost rejects the token", async () => {
    const badToken = "web_bad_secret_probe_999";
    const mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return Response.json(
          { error: { code: "UNAUTHORIZED", message: `Invalid token ${badToken}` } },
          { status: 401 }
        );
      },
    });

    const serverPath = resolve(import.meta.dir, "../server.ts");
    const transport = new StdioClientTransport({
      command: "bun",
      args: [serverPath],
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        CODEXHOST_LOGIN_LINK: `http://127.0.0.1:${mockServer.port}/#token=${badToken}`,
      },
    });
    const mcpClient = new Client({ name: "codex-host-test-probe-client", version: "0.2.1" });

    try {
      await mcpClient.connect(transport);
      try {
        await mcpClient.listTools();
        expect.unreachable();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain("UNAUTHORIZED");
        expect(message).not.toContain(badToken);
      }
    } finally {
      await mcpClient.close();
      mockServer.stop(true);
    }
  });
});
