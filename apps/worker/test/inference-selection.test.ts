import { expect, test } from "bun:test";
import {
  checkComputerModelAvailable,
  resolveRunInference,
  resolveUtilityInference,
} from "../src/inference-selection";

const globalInference = {
  providerId: "openai-codex",
  modelId: "gpt-5.6-terra",
  reasoning: "medium" as const,
};

test("resolveRunInference obeys priority: subagent parent > role turn > bot model > global", async () => {
  const available = async () => ({ available: true });

  // 1. Subagent inherits parent run model even when bot model or turn model differs
  const parentSelected = await resolveRunInference({
    parentRun: { inferenceProvider: "openrouter", inferenceModel: "anthropic/claude-opus-4", inferenceReasoning: "high" },
    turnModel: { providerId: "anthropic", modelId: "claude-sonnet-4", reasoning: "low" },
    botModel: { inferenceProvider: "openai", inferenceModel: "gpt-5", inferenceReasoning: "minimal" },
    globalInference,
    checkAvailability: available,
  });
  expect(parentSelected).toEqual({
    settings: { providerId: "openrouter", modelId: "anthropic/claude-opus-4", reasoning: "high" },
    fallback: null,
    source: "parent",
  });

  // 2. Role turn model overrides bot model and global
  const roleSelected = await resolveRunInference({
    turnModel: { providerId: "anthropic", modelId: "claude-sonnet-4", reasoning: "high" },
    botModel: { inferenceProvider: "openai", inferenceModel: "gpt-5", inferenceReasoning: "low" },
    globalInference,
    checkAvailability: available,
  });
  expect(roleSelected).toEqual({
    settings: { providerId: "anthropic", modelId: "claude-sonnet-4", reasoning: "high" },
    fallback: null,
    source: "role",
  });

  // 3. Bot model overrides global when no turn model is set
  const botSelected = await resolveRunInference({
    botModel: { inferenceProvider: "openai", inferenceModel: "gpt-5", inferenceReasoning: null },
    globalInference,
    checkAvailability: available,
  });
  expect(botSelected).toEqual({
    settings: { providerId: "openai", modelId: "gpt-5", reasoning: "medium" },
    fallback: null,
    source: "bot",
  });

  // 4. Global used when neither turn nor bot model is set
  const globalSelected = await resolveRunInference({
    botModel: { inferenceProvider: null, inferenceModel: null, inferenceReasoning: null },
    globalInference,
    checkAvailability: available,
  });
  expect(globalSelected).toEqual({
    settings: globalInference,
    fallback: null,
    source: "global",
  });
});

test("resolveRunInference falls back down the chain and annotates reason when a model is unavailable", async () => {
  // Role model unavailable -> falls back to bot model
  const roleToBot = await resolveRunInference({
    turnModel: { providerId: "anthropic", modelId: "missing-model", reasoning: "high" },
    botModel: { inferenceProvider: "openai", inferenceModel: "gpt-5", inferenceReasoning: "low" },
    globalInference,
    checkAvailability: async (candidate) =>
      candidate.modelId === "missing-model"
        ? { available: false, reason: "Provider anthropic is not connected" }
        : { available: true },
  });
  expect(roleToBot).toEqual({
    settings: { providerId: "openai", modelId: "gpt-5", reasoning: "low" },
    fallback: {
      fromLevel: "role",
      toLevel: "bot",
      requestedProviderId: "anthropic",
      requestedModelId: "missing-model",
      reason: "Provider anthropic is not connected",
    },
    source: "bot",
  });

  // Role model and bot model both unavailable -> falls back to global
  const roleToGlobal = await resolveRunInference({
    turnModel: { providerId: "anthropic", modelId: "missing-role", reasoning: "high" },
    botModel: { inferenceProvider: "openai", inferenceModel: "missing-bot", inferenceReasoning: "low" },
    globalInference,
    checkAvailability: async () => ({ available: false, reason: "Retired model" }),
  });
  expect(roleToGlobal).toEqual({
    settings: globalInference,
    fallback: {
      fromLevel: "role",
      toLevel: "global",
      requestedProviderId: "anthropic",
      requestedModelId: "missing-role",
      reason: "Retired model",
    },
    source: "global",
  });

  // Bot model unavailable -> falls back to global
  const botToGlobal = await resolveRunInference({
    botModel: { inferenceProvider: "openai", inferenceModel: "missing-bot", inferenceReasoning: "low" },
    globalInference,
    checkAvailability: async () => ({ available: false, reason: "Auth expired" }),
  });
  expect(botToGlobal).toEqual({
    settings: globalInference,
    fallback: {
      fromLevel: "bot",
      toLevel: "global",
      requestedProviderId: "openai",
      requestedModelId: "missing-bot",
      reason: "Auth expired",
    },
    source: "global",
  });
});

test("checkComputerModelAvailable detects unauthenticated or missing models from computer health", async () => {
  const unauth = await checkComputerModelAvailable(
    "http://localhost:8790",
    "tok",
    globalInference,
    (async () =>
      new Response(JSON.stringify({ inference: { ready: true, authenticated: false } }), {
        status: 200,
      })) as unknown as typeof fetch
  );
  expect(unauth.available).toBe(false);

  const missing = await checkComputerModelAvailable(
    "http://localhost:8790",
    "tok",
    globalInference,
    (async () =>
      new Response(JSON.stringify({ error: "Pi does not provide openai-codex/gpt-5.6-terra" }), {
        status: 500,
      })) as unknown as typeof fetch
  );
  expect(missing.available).toBe(false);
  expect(missing.reason).toContain("does not provide");

  const ready = await checkComputerModelAvailable(
    "http://localhost:8790",
    "tok",
    globalInference,
    (async () =>
      new Response(JSON.stringify({ inference: { ready: true, authenticated: true } }), {
        status: 200,
      })) as unknown as typeof fetch
  );
  expect(ready).toEqual({ available: true });
});

test("resolveRunInference prioritizes routine override > global routine default > bot > global with fallbacks", async () => {
  const available = async () => ({ available: true });

  // Per-routine override beats routine default and bot model.
  const perRoutine = await resolveRunInference({
    routineModel: {
      inferenceProvider: "anthropic",
      inferenceModel: "claude-sonnet-4",
      inferenceReasoning: "low",
    },
    routineDefaultModel: {
      providerId: "openai",
      modelId: "gpt-5-mini",
      reasoning: "minimal",
    },
    botModel: {
      inferenceProvider: "openrouter",
      inferenceModel: "google/gemini-2.5-pro",
      inferenceReasoning: "high",
    },
    globalInference,
    checkAvailability: available,
  });
  expect(perRoutine).toEqual({
    settings: { providerId: "anthropic", modelId: "claude-sonnet-4", reasoning: "low" },
    fallback: null,
    source: "routine",
  });

  // Global routine default beats bot model when routine itself has no override.
  const routineDefault = await resolveRunInference({
    routineDefaultModel: {
      providerId: "openai",
      modelId: "gpt-5-mini",
      reasoning: "low",
    },
    botModel: {
      inferenceProvider: "openrouter",
      inferenceModel: "google/gemini-2.5-pro",
      inferenceReasoning: "high",
    },
    globalInference,
    checkAvailability: available,
  });
  expect(routineDefault).toEqual({
    settings: { providerId: "openai", modelId: "gpt-5-mini", reasoning: "low" },
    fallback: null,
    source: "routine_default",
  });

  // Subagent spawned inside a routine inherits parentRun even if routineModel is passed.
  const subagentInRoutine = await resolveRunInference({
    parentRun: {
      inferenceProvider: "anthropic",
      inferenceModel: "claude-sonnet-4",
      inferenceReasoning: "low",
    },
    routineModel: {
      inferenceProvider: "openai",
      inferenceModel: "gpt-5",
      inferenceReasoning: "high",
    },
    globalInference,
    checkAvailability: available,
  });
  expect(subagentInRoutine.source).toBe("parent");
  expect(subagentInRoutine.settings.modelId).toBe("claude-sonnet-4");

  // Unavailable per-routine override falls back to global routine default.
  const routineToDefault = await resolveRunInference({
    routineModel: {
      inferenceProvider: "anthropic",
      inferenceModel: "retired-routine-model",
      inferenceReasoning: "high",
    },
    routineDefaultModel: {
      providerId: "openai",
      modelId: "gpt-5-mini",
      reasoning: "low",
    },
    globalInference,
    checkAvailability: async (candidate) =>
      candidate.modelId === "retired-routine-model"
        ? { available: false, reason: "Model retired" }
        : { available: true },
  });
  expect(routineToDefault).toEqual({
    settings: { providerId: "openai", modelId: "gpt-5-mini", reasoning: "low" },
    fallback: {
      fromLevel: "routine",
      toLevel: "routine_default",
      requestedProviderId: "anthropic",
      requestedModelId: "retired-routine-model",
      reason: "Model retired",
    },
    source: "routine_default",
  });

  // Unavailable routine default falls back to bot model.
  const defaultToBot = await resolveRunInference({
    routineDefaultModel: {
      providerId: "openai",
      modelId: "missing-default",
      reasoning: "low",
    },
    botModel: {
      inferenceProvider: "openrouter",
      inferenceModel: "google/gemini-2.5-pro",
      inferenceReasoning: "medium",
    },
    globalInference,
    checkAvailability: async (candidate) =>
      candidate.modelId === "missing-default"
        ? { available: false, reason: "Provider disconnected" }
        : { available: true },
  });
  expect(defaultToBot).toEqual({
    settings: { providerId: "openrouter", modelId: "google/gemini-2.5-pro", reasoning: "medium" },
    fallback: {
      fromLevel: "routine_default",
      toLevel: "bot",
      requestedProviderId: "openai",
      requestedModelId: "missing-default",
      reason: "Provider disconnected",
    },
    source: "bot",
  });
});

test("resolveUtilityInference uses configured utilityModel when available and falls back otherwise", async () => {
  const chosen = await resolveUtilityInference({
    utilityModel: { providerId: "openrouter", modelId: "openai/gpt-4.1-mini", reasoning: "off" },
    fallback: globalInference,
    checkAvailability: async () => ({ available: true }),
  });
  expect(chosen).toEqual({
    providerId: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    reasoning: "off",
  });

  const fallenBack = await resolveUtilityInference({
    utilityModel: { providerId: "openrouter", modelId: "openai/gpt-4.1-mini", reasoning: "off" },
    fallback: globalInference,
    checkAvailability: async () => ({ available: false, reason: "Key revoked" }),
  });
  expect(fallenBack).toEqual(globalInference);

  const unset = await resolveUtilityInference({
    utilityModel: null,
    fallback: globalInference,
    checkAvailability: async () => ({ available: true }),
  });
  expect(unset).toEqual(globalInference);
});
