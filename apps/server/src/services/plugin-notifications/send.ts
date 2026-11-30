import {
  parsePluginNotificationDeliveryResult,
  type PluginNotifications,
  type PluginNotificationDeliveryInput,
  type PluginNotificationDeliveryResult,
} from "@outcomego/plugin-sdk";
import { toolResultValue } from "../external-messaging/shared";
import type { PollableConnection } from "../plugin/events";
import { redactConnectionSecrets } from "../plugin/values";

export type NotificationHostCall = (
  connection: PollableConnection,
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal
) => Promise<unknown>;

export const temporaryNotificationFailure = (code: string, message: string) =>
  ({ status: "failed", code, message, retryable: true }) as const;

export async function sendNotification(
  callHostTool: NotificationHostCall,
  connection: PollableConnection,
  capability: PluginNotifications,
  input: PluginNotificationDeliveryInput,
): Promise<PluginNotificationDeliveryResult> {
  const signal = AbortSignal.timeout(15_000);
  let raw: unknown;
  try {
    raw = await callHostTool(connection, capability.deliverTool, { ...input }, signal);
  } catch {
    return signal.aborted
      ? temporaryNotificationFailure("connector_timeout", "连接器未在规定时间内返回结果。")
      : temporaryNotificationFailure("connector_unavailable", "暂时无法调用通知连接器。");
  }
  try {
    const value = toolResultValue(raw);
    const parsed = parsePluginNotificationDeliveryResult(redactConnectionSecrets(value, connection));
    if (parsed?.status === "sent") return parsed;
    if (parsed?.status === "failed") {
      const { title, body } = input.notification;
      const echoedContent = [title, ...body.split("\n")].some((line) =>
        line.trim().length >= 8 && (parsed.message.includes(line) || parsed.code.includes(line)));
      if (!echoedContent) return parsed;
    }
  } catch {
    // Error results may carry arbitrary connector text.
  }
  return temporaryNotificationFailure("invalid_connector_result", "无法确认连接器是否成功发送通知。");
}
