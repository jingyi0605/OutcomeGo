import { createHmac } from "node:crypto";
import {
  createNotificationWebhook,
  notificationFailure,
  parseWebhookUrl,
  serveNotificationWebhook,
} from "../../_shared/notification-webhook";

export const createDingTalkWebhook = (options: Parameters<typeof createNotificationWebhook>[1]) =>
  createNotificationWebhook({
    parseUrl(value) {
      const url = parseWebhookUrl(value);
      if (url && url.hostname === "oapi.dingtalk.com" && url.pathname === "/robot/send" &&
          /^\?access_token=[a-zA-Z0-9_-]+$/.test(url.search)) return url;
      return null;
    },
    invalidUrlMessage: "请填写钉钉群自定义机器人的官方 HTTPS Webhook 地址，地址需包含 access_token。",
    limits: [{ count: 20, windowMs: 60_000 }],
    rateLimitDelaySeconds: 600,
    request(url, secret, { title, body }, timestampMs) {
      const timestamp = String(timestampMs);
      const sign = createHmac("sha256", secret).update(timestamp + "\n" + secret).digest("base64");
      url.searchParams.set("timestamp", timestamp);
      url.searchParams.set("sign", sign);
      return { msgtype: "text", text: { content: body ? title + "\n\n" + body : title } };
    },
    responseCode(body) {
      return typeof body.errcode === "number" ? body.errcode : undefined;
    },
    responseFailure(code, body) {
      if (code === 40035) return notificationFailure(String(code), "钉钉机器人 Webhook 地址中的访问令牌无效。");
      if (code !== 310000) return;
      const detail = typeof body.errmsg === "string" ? body.errmsg : "";
      if (/\bsign\b|签名|加签|\btimestamp\b/i.test(detail)) {
        return notificationFailure(String(code), "钉钉机器人签名校验失败，请检查签名密钥和系统时间。");
      }
      if (/\bkeywords?\b|关键词/i.test(detail)) {
        return notificationFailure(String(code), "钉钉机器人要求关键词，请使用 OutcomeGo 或关闭关键词限制。");
      }
      if (/\bip\b|白名单/i.test(detail)) {
        return notificationFailure(String(code), "钉钉机器人拒绝了当前出口 IP，请检查 IP 白名单。");
      }
    },
    isRateLimited: (code) => code === 45009,
  }, options);

if (import.meta.main) {
  await serveNotificationWebhook("outcomego-dingtalk-notify", createDingTalkWebhook({
    url: process.env.DINGTALK_WEBHOOK_URL ?? "",
    secret: process.env.DINGTALK_WEBHOOK_SECRET ?? "",
  }));
}
