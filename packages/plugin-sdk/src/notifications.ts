export const PLUGIN_NOTIFICATION_CATEGORIES = ["action", "result", "todo", "message"] as const;

export type PluginNotificationCategory = (typeof PLUGIN_NOTIFICATION_CATEGORIES)[number];

export interface PluginNotificationDeliveryInput {
  deliveryId: string;
  notification: {
    category: PluginNotificationCategory | "test";
    title: string;
    body: string;
    occurredAt: string;
  };
}

export type PluginNotificationDeliveryResult =
  | { status: "sent" }
  | {
      status: "failed";
      code: string;
      message: string;
      retryable: boolean;
      retryAfterSeconds?: number;
    };

export function parsePluginNotificationDeliveryResult(value: unknown): PluginNotificationDeliveryResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { status, code, message, retryable, retryAfterSeconds } = value as Record<string, unknown>;
  if (status === "sent") return { status };
  if (
    status !== "failed" ||
    typeof code !== "string" || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(code) ||
    typeof message !== "string" || !message.trim() || message.length > 500 ||
    typeof retryable !== "boolean"
  ) return undefined;
  if (retryAfterSeconds === undefined) return { status, code, message, retryable };
  if (typeof retryAfterSeconds !== "number" || !Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1)
    return undefined;
  return { status, code, message, retryable, retryAfterSeconds };
}
