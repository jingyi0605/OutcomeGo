import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import { CodexHostClient, CodexHostError, formatToolError, sanitizeSecrets } from "./client";
import { hostEventsPollTool } from "./events-adapter";
import { botTools } from "./tools";
import type { CodexHostToolDefinition } from "./types";
import { hostWorkTools } from "./work-adapter";

export const tools: CodexHostToolDefinition[] = [
  ...botTools,
  hostEventsPollTool,
  ...hostWorkTools,
];

const toolsByName = new Map<string, CodexHostToolDefinition>(
  tools.map((tool) => [tool.name, tool])
);
const validators = new Map(
  tools.map((tool) => [tool.name, createToolValidator(tool.inputSchema)])
);

export function listToolDefinitions() {
  return tools.map(({ name, description, inputSchema, annotations, _meta }) => ({
    name,
    description,
    inputSchema,
    annotations,
    ...(_meta ? { _meta } : {}),
  }));
}

export async function callTool(
  name: string,
  args: unknown,
  client: CodexHostClient = new CodexHostClient(),
  signal?: AbortSignal
) {
  try {
    const tool = toolsByName.get(name);
    if (!tool) {
      throw new CodexHostError("VALIDATION_ERROR", `Unknown tool: ${name}`);
    }
    const payload = args === undefined || args === null ? {} : args;
    const validation = validators.get(name)!(payload);
    if (!validation.valid) {
      throw new CodexHostError(
        "VALIDATION_ERROR",
        `Invalid tool arguments for ${name}: ${validation.errorMessage}`
      );
    }
    const result = await tool.run(payload as Record<string, unknown>, client, signal);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: formatToolError(error, client.getTokenForRedaction()),
        },
      ],
    };
  }
}

export interface CreateCodexHostServerOptions {
  /** Verify config, reachability, and authentication during initial tool discovery. Defaults to true. */
  verifyOnConnect?: boolean;
}

export function createCodexHostServer(
  client: CodexHostClient = new CodexHostClient(),
  options: CreateCodexHostServerOptions = {}
): Server {
  const verifyOnConnect = options.verifyOnConnect ?? true;
  let connectionVerified = false;

  const server = new Server(
    { name: "openteam-codex-host", version: "0.3.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => {
    if (verifyOnConnect && !connectionVerified) {
      try {
        await client.verifyConnection({ signal: extra.signal });
        connectionVerified = true;
      } catch (error) {
        const token = client.getTokenForRedaction();
        const code = error instanceof CodexHostError ? error.code : "UPSTREAM_ERROR";
        const message = sanitizeSecrets(
          error instanceof Error ? error.message : String(error || "CodexHost connection failed"),
          token
        );
        const formatted = `[${code}] ${message}`;
        process.stderr.write(`[codex-host] connection probe failed: ${formatted}\n`);
        throw new Error(formatted);
      }
    }
    return {
      tools: listToolDefinitions(),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    callTool(request.params.name, request.params.arguments, client, extra.signal)
  );
  return server;
}

export async function serveCodexHost(client: CodexHostClient = new CodexHostClient()) {
  const server = createCodexHostServer(client);
  await server.connect(new StdioServerTransport());
}

if (import.meta.main) {
  await serveCodexHost();
}
