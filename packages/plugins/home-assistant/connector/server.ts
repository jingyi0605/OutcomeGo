import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import { HaClient } from "./client";
import { formatToolError, loadHaConfig, sanitizeSecrets } from "./config";
import { createHostEventsPollTool, HaEventBridge } from "./event-bridge";
import { assertToolAllowed, isToolAllowedForProfile } from "./policy";
import { createAdminTools } from "./tools-admin";
import { createControlTools } from "./tools-control";
import { createReadTools } from "./tools-read";
import { HaError, type HaToolDefinition } from "./types";

export interface HomeAssistantServerOptions {
  verifyOnConnect?: boolean;
  bootId?: string;
}

export interface HomeAssistantServerBundle {
  server: Server;
  bridge: HaEventBridge;
  tools: HaToolDefinition[];
  close: () => Promise<void>;
}

export function createHomeAssistantServer(
  client: HaClient,
  options: HomeAssistantServerOptions = {}
): HomeAssistantServerBundle {
  const verifyOnConnect = options.verifyOnConnect ?? true;
  const bridge = new HaEventBridge(client, { bootId: options.bootId });

  const allTools: HaToolDefinition[] = [
    ...createReadTools(bridge),
    ...createControlTools(bridge),
    ...createAdminTools(),
    createHostEventsPollTool(bridge),
  ];

  const toolsByName = new Map<string, HaToolDefinition>();
  const validatorsByName = new Map<string, ReturnType<typeof createToolValidator>>();
  for (const tool of allTools) {
    toolsByName.set(tool.name, tool);
    validatorsByName.set(tool.name, createToolValidator(tool.inputSchema));
  }

  const server = new Server(
    { name: "outcomego-home-assistant", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  let verified = false;
  let verifyPromise: Promise<void> | null = null;

  const ensureVerified = async (signal?: AbortSignal): Promise<void> => {
    if (!verifyOnConnect || verified) return;
    if (!verifyPromise) {
      verifyPromise = client
        .verifyConnection(signal)
        .then(() => {
          verified = true;
        })
        .catch((err) => {
          verifyPromise = null;
          throw err;
        });
    }
    await verifyPromise;
  };

  server.setRequestHandler(ListToolsRequestSchema, async (_req, extra) => {
    try {
      await ensureVerified(extra?.signal);
    } catch (err) {
      throw new Error(formatToolError(err, client.getTokenForRedaction()));
    }

    return {
      tools: allTools
        .filter((tool) => isToolAllowedForProfile(tool, client.config.accessProfile))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
          ...(tool._meta ? { _meta: tool._meta } : {}),
        })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = toolsByName.get(request.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text", text: `[NOT_FOUND] Unknown tool: ${request.params.name}` }],
      };
    }

    try {
      assertToolAllowed(tool, client.config);
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const validate = validatorsByName.get(tool.name)!;
      const validation = validate(args);
      if (!validation.valid) {
        throw new HaError("VALIDATION_ERROR", validation.errorMessage ?? "Invalid tool arguments.");
      }

      const result = await tool.run(args, client, extra?.signal);
      if (tool.rawContent && Array.isArray(result)) {
        return { content: result };
      }

      const serialized = sanitizeSecrets(
        JSON.stringify(result, null, 2),
        client.getTokenForRedaction()
      );
      return {
        content: [{ type: "text", text: serialized }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: formatToolError(err, client.getTokenForRedaction()) }],
      };
    }
  });

  const close = async () => {
    bridge.dispose();
    client.close();
    await server.close();
  };

  return { server, bridge, tools: allTools, close };
}

async function main(): Promise<void> {
  const config = loadHaConfig(process.env);
  const client = new HaClient(config);
  const { server, close } = createHomeAssistantServer(client, { verifyOnConnect: true });
  const transport = new StdioServerTransport();

  const shutdown = () => {
    void close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(transport);
}

if (import.meta.main) {
  main().catch((err) => {
    const token = process.env.HA_ACCESS_TOKEN;
    process.stderr.write(`${formatToolError(err, token)}\n`);
    process.exit(1);
  });
}
