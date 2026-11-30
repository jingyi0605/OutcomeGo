export class AppBotSendError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly uncertain = false) {
    super(code);
  }
}

export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const string = (value: unknown): string => typeof value === "string" ? value : "";
export const instant = (value: unknown): string => {
  const timestamp = Number(value);
  const date = new Date(timestamp > 0 ? timestamp : Date.now());
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
};

export async function post(
  url: string, payload: object, signal: AbortSignal, headers: Record<string, string> = {}, sending = false,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload),
    });
  } catch {
    throw new AppBotSendError("network_error", true, sending);
  }
  if (response.status === 429) throw new AppBotSendError("rate_limited", true);
  if (!response.ok) {
    const serverError = response.status >= 500;
    throw new AppBotSendError(serverError ? "provider_unavailable" : "provider_rejected", serverError, sending && serverError);
  }
  try {
    return object(await response.json());
  } catch {
    throw new AppBotSendError("invalid_provider_response", true, sending);
  }
}

export function cachedToken(load: (signal: AbortSignal) => Promise<{ value: string; lifetime: number }>) {
  let cached: { value: string; expires: number } | undefined;
  return async (signal: AbortSignal) => {
    if (cached && cached.expires > Date.now()) return cached.value;
    const { value, lifetime } = await load(signal);
    if (!value) throw new AppBotSendError("authentication_failed", false);
    cached = { value, expires: Date.now() + Math.max(0, lifetime - 60) * 1000 };
    return value;
  };
}
