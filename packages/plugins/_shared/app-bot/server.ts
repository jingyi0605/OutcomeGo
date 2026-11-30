import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createToolValidator } from "@outcomego/plugin-sdk/json-schema";
import {
  EXTERNAL_DELIVER_TIMEOUT_MS, EXTERNAL_ID_MAX_CHARS, EXTERNAL_LIST_PEERS_INPUT_SCHEMA, EXTERNAL_POLL_BATCH_LIMIT,
  normalizeExternalListPeersInput, type ExternalDeliverResult, type ExternalMessage, type ExternalPollResult,
} from "@outcomego/plugin-sdk/messaging";
import { PLUGIN_NOTIFICATION_CATEGORIES, type PluginNotificationDeliveryResult } from "@outcomego/plugin-sdk";
import { AppBotSendError, object } from "./http";
import { AppBotState, type AppBotChat, type IncomingMessage } from "./state";
import { createHash } from "node:crypto";

export interface AppBotProvider {
  status(): string;
  start(receive: (message: IncomingMessage) => void): void;
  close(): void;
  send(userId: string, text: string, signal: AbortSignal): Promise<void>;
  listGroups?(after: string | null, limit: number, signal: AbortSignal): Promise<{
    chats: AppBotChat[];
    nextPageToken: string | null;
  }>;
}

export const APP_BOT_TEXT_LIMIT = 600;
const input = (properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });
const text = { type: "string" };
const cursor = { type: ["string", "null"] };
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const errorMessages: Record<string, string> = {
  rate_limited: "平台限频，请稍后重试。",
  network_error: "连接平台失败或返回超时。",
  provider_unavailable: "平台服务暂不可用。",
  provider_rejected: "平台拒绝发送，请检查应用权限和收件人范围。",
  authentication_failed: "应用授权失败，请检查应用凭据。",
  invalid_provider_response: "平台返回的投递结果无法确认。",
};

function toolsFor(state: AppBotState, provider: AppBotProvider) {
  return [
    {
      name: "connection_status", description: "Check app bot connection and owner pairing.",
      inputSchema: input(),
      run: () => {
        const owner = state.owner();
        return owner
          ? { status: provider.status(), paired: true, displayName: owner.name }
          : { status: provider.status(), paired: false, pairingCode: state.pairingCode() };
      },
    },
    {
      name: "list_peers", description: "List the paired account this connection can reply to.",
      inputSchema: EXTERNAL_LIST_PEERS_INPUT_SCHEMA,
      run: (args: Record<string, unknown>) => {
        const { afterPeerId } = normalizeExternalListPeersInput(args);
        const owner = state.owner();
        const peerId = owner && routingId(owner.id);
        return {
          peers: owner && peerId && (!afterPeerId || peerId > afterPeerId) ? [{
            peerId, displayName: owner.name, lastObservedAt: owner.lastObservedAt, isAccountOwner: true, canReply: true,
          }] : [],
          nextAfterPeerId: null,
        };
      },
    },
    {
      name: "list_chats", description: "List chats for routine subscriptions. Pass nextAfterId back as afterId to continue.",
      inputSchema: input({ afterId: text, limit: integer(1, 100) }),
      run: async (args: Record<string, unknown>, signal: AbortSignal) => {
        const after = typeof args.afterId === "string" ? args.afterId : "";
        const limit = Number(args.limit ?? 20);
        if (!provider.listGroups) return state.listChats(after, limit);
        if (after.startsWith("observed:") || after.startsWith("direct:")) {
          const split = after.indexOf(":");
          const prefix = after.slice(0, split + 1);
          const page = state.listChats(after.slice(split + 1), limit, prefix === "direct:");
          return { ...page, nextAfterId: page.nextAfterId && prefix + page.nextAfterId };
        }
        try {
          const token = after.startsWith("groups:") ? after.slice("groups:".length) : null;
          const page = await provider.listGroups(token, limit, AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
          return {
            chats: page.chats,
            nextAfterId: page.nextPageToken ? `groups:${page.nextPageToken}` : "direct:",
          };
        } catch (error) {
          if (after || signal.aborted) throw error;
          const page = state.listChats(null, limit);
          return { ...page, nextAfterId: page.nextAfterId && `observed:${page.nextAfterId}` };
        }
      },
    },
    {
      name: "poll_inbound", description: "Poll the acknowledged owner conversation queue.",
      inputSchema: input({ cursor, limit: integer(1, EXTERNAL_POLL_BATCH_LIMIT), waitMs: integer(0, 25_000) }, ["cursor", "limit", "waitMs"]),
      run: async (args: Record<string, unknown>, signal: AbortSignal): Promise<ExternalPollResult> => {
        const { rows, reset } = await state.poll("inbound", args.cursor, Number(args.limit), Number(args.waitMs), signal);
        // The host clears an obsolete cursor and polls again before acknowledging the new queue.
        return {
          ...(reset ? { resetCursor: true } : {}),
          messages: reset ? [] : rows.map((row) => ({
            ackCursor: state.cursor(row.seq), message: JSON.parse(row.payload) as ExternalMessage,
          })),
        };
      },
    },
    {
      name: "poll_events", description: "Poll the acknowledged routine event queue.",
      inputSchema: input({ cursor, waitSeconds: integer(0, 25) }, ["cursor"]),
      run: async (args: Record<string, unknown>, signal: AbortSignal) => {
        const { rows, reset } = await state.poll("event", args.cursor, 20, Number(args.waitSeconds ?? 0) * 1000, signal);
        const last = rows.at(-1);
        return { events: rows.map((row) => JSON.parse(row.payload)), cursor: last ? state.cursor(last.seq) : reset ? null : args.cursor ?? null };
      },
    },
    {
      name: "deliver_message", description: "Deliver a conversation reply to the paired account.",
      inputSchema: input({ deliveryId: text, peerId: text, text, media: { type: "array" } }, ["deliveryId", "peerId"]),
      run: async (args: Record<string, unknown>, signal: AbortSignal): Promise<ExternalDeliverResult> => {
        const owner = state.owner();
        if (!owner || args.peerId !== routingId(owner.id))
          return { status: "failed", code: "not_paired", message: "请先完成配对。" };
        if (Array.isArray(args.media) && args.media.length)
          return { status: "failed", code: "unsupported_media", message: "应用机器人只支持文本回复。" };
        const content = typeof args.text === "string" ? args.text : "";
        if (!content.trim()) return { status: "failed", code: "empty_message", message: "回复内容为空。" };
        let sent = 0;
        try {
          const chars = Array.from(content);
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(EXTERNAL_DELIVER_TIMEOUT_MS - 2_000)]);
          // Spec 009 treats an incomplete multi-part send as uncertain and never retries it.
          for (let offset = 0; offset < chars.length; offset += APP_BOT_TEXT_LIMIT) {
            await provider.send(owner.id, chars.slice(offset, offset + APP_BOT_TEXT_LIMIT).join(""),
              AbortSignal.any([deadline, AbortSignal.timeout(10_000)]));
            sent++;
          }
          return { status: "sent" };
        } catch (error) {
          const failure = normalizeFailure(error);
          return { status: sent || failure.uncertain ? "uncertain" : "failed", code: failure.code, message: failure.message };
        }
      },
    },
    {
      name: "deliver_notification", description: "Deliver a notification to the paired account.",
      inputSchema: input({
        deliveryId: text,
        notification: input({
          category: { enum: [...PLUGIN_NOTIFICATION_CATEGORIES, "test"] },
          title: text, body: text, occurredAt: text,
        }, ["category", "title", "body", "occurredAt"]),
      }, ["deliveryId", "notification"]),
      run: async (args: Record<string, unknown>, signal: AbortSignal): Promise<PluginNotificationDeliveryResult> => {
        const owner = state.owner();
        if (!owner) return { status: "failed", code: "not_paired", message: "请先完成配对。", retryable: false };
        const notification = object(args.notification);
        const content = `${notification.title}\n${notification.body}`;
        try {
          await provider.send(owner.id, content, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
          return { status: "sent" };
        } catch (error) {
          const { code, message, retryable } = normalizeFailure(error);
          return { status: "failed", code, message, retryable, ...(code === "rate_limited" ? { retryAfterSeconds: 60 } : {}) };
        }
      },
    },
  ];
}

function routingId(id: string): string {
  return id.length <= EXTERNAL_ID_MAX_CHARS ? id : createHash("sha256").update(id).digest("hex");
}

function normalizeFailure(error: unknown) {
  const failure = error instanceof AppBotSendError ? error : new AppBotSendError("network_error", true, true);
  return {
    code: failure.code, retryable: failure.retryable, uncertain: failure.uncertain,
    message: errorMessages[failure.code] ?? "暂时无法发送消息。",
  };
}

export async function runAppBot(name: string, provider: AppBotProvider) {
  const directory = process.env.OPENTEAM_PLUGIN_STATE_DIR;
  if (!directory) throw new Error("App bot state directory is missing");
  process.umask(0o077);
  const lifecycle = new AbortController();
  const state = new AppBotState(directory);
  const tools = toolsFor(state, provider);
  const validators = new Map(tools.map((tool) => [tool.name, createToolValidator(tool.inputSchema)]));
  const server = new Server({ name, version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = tools.find(({ name }) => name === params.name);
    const args = params.arguments ?? {};
    if (!tool || !validators.get(tool.name)?.(args).valid)
      return { isError: true, content: [{ type: "text", text: "Unknown tool or invalid arguments" }] };
    try {
      const result = await tool.run(args, AbortSignal.any([signal, lifecycle.signal]));
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch {
      return { isError: true, content: [{ type: "text", text: "App bot tool failed" }] };
    }
  });
  const close = () => {
    if (lifecycle.signal.aborted) return;
    lifecycle.abort();
    provider.close();
    state.close();
  };
  server.onclose = close;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => { close(); process.exit(0); });
  await server.connect(new StdioServerTransport());
  provider.start((message) => {
    if (lifecycle.signal.aborted) return;
    const owner = state.observe(message);
    if (owner) void provider.send(owner.id, "配对成功。", AbortSignal.timeout(10_000)).catch(() => {});
  });
}
