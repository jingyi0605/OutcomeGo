import { Notification, type NotificationConstructorOptions } from "electron";
import { safeErrorMessage } from "@outcomego/product-core/redaction";
import { compactNotificationId } from "./notifications";

export interface NativeNotificationLike {
  show(): void;
  close?(): void;
}

export interface NativeNotificationFactory<T extends NativeNotificationLike = Notification> {
  isSupported?: () => boolean;
  create: (options: NotificationConstructorOptions) => T;
}

export interface ShowNativeNotificationOptions<T extends NativeNotificationLike = Notification> {
  context: string;
  options: NotificationConstructorOptions;
  configure?: (notification: T, normalizedOptions: NotificationConstructorOptions) => void;
  onError?: (
    error: unknown,
    notification: T | null,
    normalizedOptions: NotificationConstructorOptions
  ) => void;
  logger?: (message: string, ...args: unknown[]) => void;
  factory?: NativeNotificationFactory<T>;
}

const defaultFactory: NativeNotificationFactory<Notification> = {
  isSupported: () => Notification.isSupported(),
  create: (options) => new Notification(options),
};

export const normalizeNativeNotificationOptions = (
  options: NotificationConstructorOptions
): NotificationConstructorOptions => ({
  ...options,
  ...(options.id !== undefined ? { id: compactNotificationId(options.id) } : {}),
  ...(options.groupId !== undefined ? { groupId: compactNotificationId(options.groupId) } : {}),
});

/**
 * Safely constructs and shows a native Electron Notification.
 * Compacts `id`/`groupId` below Electron 43's 64 UTF-16 Windows limit and catches
 * any synchronous constructor/show error so a single bad notification is logged and
 * dropped instead of becoming an uncaught main-process exception.
 */
export function showNativeNotification<T extends NativeNotificationLike = Notification>({
  context,
  options,
  configure,
  onError,
  logger = console.error,
  factory = defaultFactory as unknown as NativeNotificationFactory<T>,
}: ShowNativeNotificationOptions<T>): T | null {
  const normalizedOptions = normalizeNativeNotificationOptions(options);
  let notification: T | null = null;
  try {
    if (factory.isSupported && !factory.isSupported()) return null;
    notification = factory.create(normalizedOptions);
    configure?.(notification, normalizedOptions);
    notification.show();
    return notification;
  } catch (error) {
    logger(`OutcomeGo native notification error (${context})`, safeErrorMessage(error));
    try {
      onError?.(error, notification, normalizedOptions);
    } catch (handlerError) {
      logger(
        `OutcomeGo native notification error handler failed (${context})`,
        safeErrorMessage(handlerError)
      );
    }
    return null;
  }
}
