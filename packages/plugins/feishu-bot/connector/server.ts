import { EventDispatcher, WSClient } from "@larksuiteoapi/node-sdk";
import { sanitizeExternalLabel } from "@outcomego/plugin-sdk/messaging";
import { AppBotSendError, cachedToken, instant, object, post, string } from "../../_shared/app-bot/http";
import { runAppBot, type AppBotProvider } from "../../_shared/app-bot/server";
import { appBotResourceId, type IncomingMessage } from "../../_shared/app-bot/state";

const origin = "https://open.feishu.cn";
const ignore = () => {};
const logger = { info: ignore, warn: ignore, error: ignore, debug: ignore, trace: ignore };

function normalize(payload: unknown, botOpenId: string): IncomingMessage | null {
  const data = object(payload);
  const message = object(data.message);
  const sender = object(data.sender);
  const senderId = string(object(sender.sender_id).open_id);
  const id = string(message.message_id);
  const chatId = string(message.chat_id);
  const chatType = string(message.chat_type);
  if (sender.sender_type !== "user" || !id || !senderId || !chatId || !["p2p", "group"].includes(chatType))
    return null;

  let text: string | undefined;
  if (message.message_type === "text") {
    try {
      const value = object(JSON.parse(string(message.content))).text;
      if (typeof value === "string") text = value;
    } catch { /* Treat malformed text as unsupported media. */ }
  }
  const mention = !!botOpenId && Array.isArray(message.mentions) && message.mentions.some((entry) =>
    object(object(entry).id).open_id === botOpenId
  );
  return {
    id, chatId, senderId, senderName: string(sender.name) || undefined,
    direct: chatType === "p2p", text, mention, occurredAt: instant(message.create_time),
  };
}

function provider(appId: string, appSecret: string): AppBotProvider {
  const token = cachedToken(async (signal) => {
    const result = await post(`${origin}/open-apis/auth/v3/tenant_access_token/internal`, {
      app_id: appId, app_secret: appSecret,
    }, signal);
    if (result.code !== 0) throw new AppBotSendError("authentication_failed", false);
    return { value: string(result.tenant_access_token), lifetime: Number(result.expire) || 0 };
  });

  const get = async (url: URL, signal: AbortSignal) => {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${await token(signal)}` }, signal, redirect: "error",
    });
    if (!response.ok) throw new AppBotSendError("provider_rejected", false);
    const result = object(await response.json());
    if (result.code !== 0) throw new AppBotSendError("provider_rejected", false);
    return result;
  };

  let socket: WSClient | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let botOpenId = "";
  let botIdentity: Promise<void> | undefined;
  let retryIdentityAt = 0;
  const refreshBotId = () => {
    if (botOpenId || Date.now() < retryIdentityAt) return botIdentity;
    retryIdentityAt = Date.now() + 30_000;
    botIdentity = get(new URL("/open-apis/bot/v3/info", origin), AbortSignal.timeout(1_500))
      .then((result) => { botOpenId = string(object(result.bot).open_id); })
      .catch(ignore);
    return botIdentity;
  };
  return {
    status: () => socket?.getConnectionStatus().state ?? "idle",
    start(receive) {
      const dispatcher = new EventDispatcher({ logger }).register({
        "im.message.receive_v1": async (payload) => {
          const mentions = object(object(payload).message).mentions;
          if (!botOpenId && Array.isArray(mentions) && mentions.length) await refreshBotId();
          const message = normalize(payload, botOpenId);
          if (message) receive(message);
        },
      });
      const connect = () => {
        if (closed) return;
        const reconnect = () => {
          if (closed || retry) return;
          retry = setTimeout(() => {
            retry = undefined;
            socket?.close({ force: true });
            connect();
          }, 10_000);
        };
        socket = new WSClient({
          appId, appSecret, logger, autoReconnect: true, handshakeTimeoutMs: 10_000,
          onReady: () => { void refreshBotId(); },
          onReconnected: () => { void refreshBotId(); },
          onError: reconnect,
        });
        void socket.start({ eventDispatcher: dispatcher }).catch(reconnect);
      };
      connect();
    },
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close({ force: true });
    },
    async listGroups(after, limit, signal) {
      const url = new URL("/open-apis/im/v1/chats", origin);
      url.searchParams.set("page_size", String(Math.min(limit, 100)));
      if (after) url.searchParams.set("page_token", after);
      const data = object((await get(url, signal)).data);
      const items = Array.isArray(data.items) ? data.items : [];
      return {
        chats: items.flatMap((item) => {
          const chat = object(item);
          const chatId = string(chat.chat_id);
          if (!chatId) return [];
          const id = appBotResourceId(chatId);
          return [{ id, name: sanitizeExternalLabel(string(chat.name), 120) || id, kind: "group" as const }];
        }),
        nextPageToken: data.has_more ? string(data.page_token) || null : null,
      };
    },
    async send(userId, text, signal) {
      const result = await post(`${origin}/open-apis/im/v1/messages?receive_id_type=open_id`, {
        receive_id: userId, msg_type: "text", content: JSON.stringify({ text }),
      }, signal, { authorization: `Bearer ${await token(signal)}` }, true);
      if (result.code === 0) return;
      if (result.code === 99991400 || result.code === 230020) throw new AppBotSendError("rate_limited", true);
      if (result.code === 230001) throw new AppBotSendError("provider_unavailable", true, true);
      if (typeof result.code !== "number") throw new AppBotSendError("invalid_provider_response", true, true);
      throw new AppBotSendError("provider_rejected", false);
    },
  };
}

if (import.meta.main) {
  try {
    const { FEISHU_APP_ID, FEISHU_APP_SECRET } = process.env;
    if (!FEISHU_APP_ID || !FEISHU_APP_SECRET) throw new Error("Missing app credentials");
    await runAppBot("feishu-bot", provider(FEISHU_APP_ID, FEISHU_APP_SECRET));
  } catch {
    process.stderr.write("Feishu app bot could not start\n");
    process.exitCode = 1;
  }
}
