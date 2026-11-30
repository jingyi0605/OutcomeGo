import { Schema } from "effect";
import { PLUGIN_NOTIFICATION_CATEGORIES, type PluginNotificationCategory } from "@outcomego/plugin-sdk";

export { PLUGIN_NOTIFICATION_CATEGORIES, type PluginNotificationCategory };
export type { PluginNotificationDeliveryResult } from "@outcomego/plugin-sdk";

export const PLUGIN_NOTIFICATION_BOT_MESSAGE_LEVELS = ["final_only", "every_message"] as const;
export type PluginNotificationBotMessageLevel = (typeof PLUGIN_NOTIFICATION_BOT_MESSAGE_LEVELS)[number];

export const DEFAULT_PLUGIN_NOTIFICATION_SUBSCRIPTION = {
  enabled: true,
  categories: PLUGIN_NOTIFICATION_CATEGORIES,
  botMessageLevel: "final_only",
} as const;

export const PluginNotificationSubscriptionUpdate = Schema.Struct({
  enabled: Schema.Boolean,
  categories: Schema.optional(
    Schema.Array(Schema.Literal(...PLUGIN_NOTIFICATION_CATEGORIES)).pipe(
      Schema.minItems(1),
      Schema.filter((categories) => new Set(categories).size === categories.length, {
        message: () => "Notification categories must be unique",
      })
    )
  ),
  botMessageLevel: Schema.optional(Schema.Literal(...PLUGIN_NOTIFICATION_BOT_MESSAGE_LEVELS)),
});
export type PluginNotificationSubscriptionUpdate = typeof PluginNotificationSubscriptionUpdate.Type;

export interface PluginNotificationSubscriptionView {
  id: string;
  connectionId: string;
  enabled: boolean;
  categories: PluginNotificationCategory[];
  botMessageLevel: PluginNotificationBotMessageLevel;
  pausedByDisconnectAt: string | null;
  lastSucceededAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastErrorAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginNotificationSubscriptionResponse {
  supported: boolean;
  subscription: PluginNotificationSubscriptionView | null;
}
