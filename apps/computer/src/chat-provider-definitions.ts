import type { Api } from "@earendil-works/pi-ai";

/** The server owns supported built-ins; clients render the catalog it returns. */
export const CHAT_PROVIDER_DEFINITIONS: Readonly<
  Record<
    string,
    {
      name: string;
      api: Api;
      poweredBy?: "pi";
      /** Suggested defaults in preference order; the first one the account lists is recommended. */
      recommendedModels?: readonly string[];
    }
  >
> = {
  "openai-codex": { name: "Codex", api: "openai-codex-responses" },
  "claude-code": { name: "Claude Code", api: "anthropic-messages" },
  "google-ai-ultra": {
    name: "Google AI Ultra",
    api: "google-interactions",
    poweredBy: "pi",
    recommendedModels: [
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-3.5-flash-lite",
    ],
  },
  openai: { name: "OpenAI", api: "openai-responses" },
  anthropic: { name: "Anthropic", api: "anthropic-messages" },
  openrouter: {
    name: "OpenRouter",
    api: "openai-completions",
    // The Auto Router picks a model per request; the rolling "latest" aliases stay current.
    recommendedModels: [
      "openrouter/auto",
      "~anthropic/claude-sonnet-latest",
      "~openai/gpt-sol-latest",
      "~google/gemini-pro-latest",
    ],
  },
  opencode: {
    name: "OpenCode Zen",
    api: "openai-completions",
    recommendedModels: [
      "big-pickle",
      "mimo-v2.6-flash-free",
      "mimo-v2.5-free",
      "deepseek-v4.1-flash-free",
    ],
  },
};
