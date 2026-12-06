import { expect, test } from "bun:test";
import { outcomeInference } from "../src/services/outcome-inference";

test("outcomeInference routes through configured utilityModel and falls back to global model on error", async () => {
  const calls: Array<{ model: string; reasoning: string }> = [];
  const agentData = {
    loadInferenceSettings: async () => ({
      providerId: "openai-codex",
      modelId: "gpt-5.4",
      reasoning: "medium" as const,
    }),
  };

  let failFirst = false;
  const computerJson = async <T>(_path: string, init: RequestInit): Promise<T> => {
    const body = JSON.parse(String(init.body)) as { model: string; reasoning: string };
    calls.push({ model: body.model, reasoning: body.reasoning });
    if (failFirst && calls.length === 1) {
      throw new Error("utility provider unavailable");
    }
    return { text: "ok" } as T;
  };

  const infer = outcomeInference(agentData, computerJson, async () => ({
    providerId: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    reasoning: "off",
  }));

  await infer({ kind: "extraction", instructions: "sys", prompt: "hi" });
  expect(calls).toEqual([{ model: "openrouter/openai/gpt-4.1-mini", reasoning: "off" }]);

  calls.length = 0;
  failFirst = true;
  await infer({ kind: "extraction", instructions: "sys", prompt: "hi" });
  expect(calls).toEqual([
    { model: "openrouter/openai/gpt-4.1-mini", reasoning: "off" },
    { model: "openai-codex/gpt-5.4", reasoning: "medium" },
  ]);
});
