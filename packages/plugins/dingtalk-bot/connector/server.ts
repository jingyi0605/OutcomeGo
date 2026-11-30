import { DWClient, TOPIC_ROBOT } from "dingtalk-stream";
import { AppBotSendError, cachedToken, instant, object, post, string } from "../../_shared/app-bot/http";
import { runAppBot, type AppBotProvider } from "../../_shared/app-bot/server";
import type { IncomingMessage } from "../../_shared/app-bot/state";

const origin = "https://api.dingtalk.com";

function normalize(value: unknown, robotCode: string): IncomingMessage | null {
  const data = object(value);
  const id = string(data.msgId);
  const chatId = string(data.conversationId);
  const staffId = string(data.senderStaffId);
  const senderAlias = string(data.senderId);
  const senderId = staffId || senderAlias;
  const chatType = String(data.conversationType);
  if (!id || !chatId || !senderId || string(data.robotCode) !== robotCode || !["1", "2"].includes(chatType))
    return null;
  const content = object(data.text).content;
  return {
    id, chatId, senderId, senderAlias, canPair: !!staffId, chatName: string(data.conversationTitle) || undefined,
    senderName: string(data.senderNick) || undefined, direct: chatType === "1", mention: chatType === "2",
    text: data.msgtype === "text" && typeof content === "string" ? content : undefined,
    occurredAt: instant(data.createAt),
  };
}

function provider(clientId: string, clientSecret: string, robotCode: string): AppBotProvider {
  const token = cachedToken(async (signal) => {
    const result = await post(`${origin}/v1.0/oauth2/accessToken`, {
      appKey: clientId, appSecret: clientSecret,
    }, signal);
    return { value: string(result.accessToken), lifetime: Number(result.expireIn) || 0 };
  });
  const client = new DWClient({ clientId, clientSecret, keepAlive: true, debug: false });
  client.config.subscriptions = [];
  return {
    status: () => client.connected ? "connected" : client.reconnecting ? "reconnecting" : "connecting",
    start(receive) {
      client.registerCallbackListener(TOPIC_ROBOT, (packet) => {
        let payload: unknown;
        try {
          payload = JSON.parse(packet.data);
        } catch { /* A malformed packet cannot be processed on redelivery. */ }
        try {
          const message = normalize(payload, robotCode);
          if (message) receive(message);
          client.socketCallBackResponse(packet.headers.messageId, {});
        } catch {
          // If the durable write failed, leave the packet unacknowledged for redelivery.
        }
      });
      void client.connect().catch(() => {});
    },
    close: () => client.disconnect(),
    async send(userId, text, signal) {
      const result = await post(`${origin}/v1.0/robot/oToMessages/batchSend`, {
        robotCode, userIds: [userId], msgKey: "sampleText", msgParam: JSON.stringify({ content: text }),
      }, signal, { "x-acs-dingtalk-access-token": await token(signal) }, true);
      if (Array.isArray(result.flowControlledStaffIdList) && result.flowControlledStaffIdList.includes(userId))
        throw new AppBotSendError("rate_limited", true);
      if (Array.isArray(result.invalidStaffIdList) && result.invalidStaffIdList.includes(userId))
        throw new AppBotSendError("provider_rejected", false);
      if (!string(result.processQueryKey))
        throw new AppBotSendError("invalid_provider_response", true, true);
    },
  };
}

if (import.meta.main) {
  // The SDK writes connection diagnostics even with debug disabled. Stdout is reserved
  // for MCP frames, and raw SDK errors can contain authenticated connection details.
  const ignore = () => {};
  Object.assign(console, { log: ignore, info: ignore, warn: ignore, error: ignore, debug: ignore, trace: ignore });
  try {
    const { DINGTALK_CLIENT_ID, DINGTALK_CLIENT_SECRET, DINGTALK_ROBOT_CODE } = process.env;
    if (!DINGTALK_CLIENT_ID || !DINGTALK_CLIENT_SECRET || !DINGTALK_ROBOT_CODE)
      throw new Error("Missing app credentials");
    await runAppBot("dingtalk-bot", provider(DINGTALK_CLIENT_ID, DINGTALK_CLIENT_SECRET, DINGTALK_ROBOT_CODE));
  } catch {
    process.stderr.write("DingTalk app bot could not start\n");
    process.exitCode = 1;
  }
}
