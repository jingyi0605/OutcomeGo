import { jsonObject } from "./values";

export const isUnsupportedPollTool = (error: unknown): boolean => {
  if ((error as { code?: unknown } | null)?.code === -32601) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b(unknown tool|tool not found|no such tool|method not found)\b/i.test(message);
};

type McpResultBody =
  | { kind: "value"; value: unknown }
  | { kind: "tool_error"; message: string }
  | { kind: "unreadable" };

export const unpackMcpResult = (raw: unknown): McpResultBody => {
  const result = jsonObject(raw);
  const text = Array.isArray(result.content)
    ? result.content
        .map((part) => jsonObject(part))
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => String(part.text))
        .join("\n")
    : "";
  if (result.isError === true) return { kind: "tool_error", message: text };
  if (result.structuredContent !== undefined) return { kind: "value", value: result.structuredContent };
  try {
    return { kind: "value", value: JSON.parse(text) };
  } catch {
    return { kind: "unreadable" };
  }
};
