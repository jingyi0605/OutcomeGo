import { createHmac } from "node:crypto";
import {
  createNotificationWebhook,
  notificationFailure,
  parseWebhookUrl,
  serveNotificationWebhook,
} from "../../_shared/notification-webhook";

const WEBHOOK_HOSTS = new Set(["open.feishu.cn", "open.larksuite.com"]);
const REJECTION_MESSAGES: Readonly<Record<number, string>> = {
  19021: "飞书机器人签名校验失败，请检查签名密钥。",
  19022: "飞书机器人拒绝了当前出口 IP，请检查 IP 白名单。",
  19024: "飞书机器人要求关键词，请使用 OutcomeGo 或关闭关键词限制。",
  9499: "飞书机器人拒绝了消息格式。",
};

export const createFeishuWebhook = (options: Parameters<typeof createNotificationWebhook>[1]) =>
  createNotificationWebhook({
    parseUrl(value) {
      const url = parseWebhookUrl(value);
      if (url && WEBHOOK_HOSTS.has(url.hostname) &&
          /^\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(url.pathname) &&
          !value.includes("?")) return url;
      return null;
    },
    invalidUrlMessage: "请填写飞书或 Lark 群自定义机器人的官方 HTTPS Webhook 地址。",
    limits: [{ count: 5, windowMs: 1_000 }, { count: 100, windowMs: 60_000 }],
    rateLimitDelaySeconds: 60,
    request(_url, secret, { title, body }, timestampMs) {
      const timestamp = String(Math.floor(timestampMs / 1000));
      const sign = createHmac("sha256", timestamp + "\n" + secret).digest("base64");
      return {
        timestamp,
        sign,
        msg_type: "post",
        content: {
          post: {
            zh_cn: { title, content: [[{ tag: "text", text: body }]] },
          },
        },
      };
    },
    responseCode(body) {
      return typeof body.code === "number" ? body.code : undefined;
    },
    responseFailure(code) {
      const message = REJECTION_MESSAGES[code];
      if (message) return notificationFailure(String(code), message);
    },
    isRateLimited: (code) => code === 11232,
  }, options);

if (import.meta.main) {
  await serveNotificationWebhook("outcomego-feishu-notify", createFeishuWebhook({
    url: process.env.FEISHU_WEBHOOK_URL ?? "",
    secret: process.env.FEISHU_WEBHOOK_SECRET ?? "",
  }));
}
