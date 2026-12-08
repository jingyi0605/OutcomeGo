import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import { formatToolError, SiYuanClient, SiYuanError } from "./client";
import { assetTools } from "./tools-assets";
import { avTools } from "./tools-av";
import { coreTools } from "./tools-core";
import type { SiYuanToolDefinition } from "./tools-types";

export const tools: SiYuanToolDefinition[] = [...coreTools, ...avTools, ...assetTools];

const toolsByName = new Map<string, SiYuanToolDefinition>(tools.map((tool) => [tool.name, tool]));
const validators = new Map(tools.map((tool) => [tool.name, createToolValidator(tool.inputSchema)]));

export function listToolDefinitions() {
  return tools.map(({ name, description, inputSchema, annotations }) => ({
    name,
    description,
    inputSchema,
    annotations,
  }));
}

export async function callTool(
  name: string,
  args: unknown,
  client: SiYuanClient = new SiYuanClient(),
  signal?: AbortSignal
) {
  try {
    const tool = toolsByName.get(name);
    if (!tool) {
      throw new SiYuanError("VALIDATION_ERROR", `Unknown tool: ${name}`);
    }
    const payload = args === undefined || args === null ? {} : args;
    const validation = validators.get(name)!(payload);
    if (!validation.valid) {
      throw new SiYuanError(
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
      content: [{ type: "text" as const, text: formatToolError(error, client.getTokenForRedaction()) }],
    };
  }
}

export function createSiYuanServer(client: SiYuanClient = new SiYuanClient()): Server {
  const server = new Server(
    { name: "openteam-siyuan", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listToolDefinitions(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    callTool(request.params.name, request.params.arguments, client, extra.signal)
  );
  return server;
}

export async function serveSiYuan(client: SiYuanClient = new SiYuanClient()) {
  const server = createSiYuanServer(client);
  await server.connect(new StdioServerTransport());
}

if (import.meta.main) {
  await serveSiYuan();
}
