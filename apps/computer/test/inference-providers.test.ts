import { describe, expect, test } from "bun:test";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InferenceProviderService } from "../src/inference-providers";

const eventually = async <T>(read: () => T, matches: (value: T) => boolean): Promise<T> => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const value = read();
    if (matches(value)) return value;
    await Bun.sleep(5);
  }
  throw new Error("Expected provider session state was not reached");
};

describe("inference provider service", () => {
  test("exposes catalogs and keeps submitted secrets out of session views", async () => {
    let connected = false;
    let submittedSecret = "";
    const runtime = {
      getProviders: () => [
        {
          id: "anthropic",
          name: "Test Provider",
          auth: {
            apiKey: {
              name: "Test API key",
              login: async (interaction: AuthInteraction) => {
                submittedSecret = await interaction.prompt({
                  type: "secret",
                  message: "API key",
                });
                connected = true;
                return { type: "api_key", key: submittedSecret };
              },
            },
          },
        },
      ],
      getProvider: (id: string) =>
        id === "anthropic"
          ? {
              id,
              name: "Test Provider",
              auth: { apiKey: { name: "Test API key", login: () => undefined } },
            }
          : undefined,
      getModels: (providerId?: string) =>
        !providerId || providerId === "anthropic"
          ? [
              {
                provider: "anthropic",
                id: "test-model",
                name: "Test Model",
                reasoning: true,
                contextWindow: 128_000,
                maxTokens: 8_192,
              },
            ]
          : [],
      getModel: (providerId: string, modelId: string) =>
        providerId === "anthropic" && modelId === "test-model" ? {} : undefined,
      checkAuth: async () =>
        connected ? { type: "api_key" as const, source: "stored credential" } : undefined,
      login: async (_providerId: string, _type: string, interaction: AuthInteraction) => {
        submittedSecret = await interaction.prompt({ type: "secret", message: "API key" });
        connected = true;
        return { type: "api_key", key: submittedSecret };
      },
      refresh: async () => ({ aborted: false, errors: new Map() }),
      logout: async () => {
        connected = false;
      },
    } as unknown as ModelRuntime;
    const service = new InferenceProviderService(() => runtime, "/does/not/exist/models.json");

    const catalog = await service.catalog("anthropic");
    expect(catalog.providers[0]).toMatchObject({
      id: "anthropic",
      connected: false,
      modelCount: 0,
    });
    expect(catalog.models).toEqual([]);

    const started = service.startAuthSession("anthropic", "api_key");
    const waiting = await eventually(
      () => service.authSession(started.id),
      (session) => session.status === "waiting"
    );
    expect(waiting.prompt).toMatchObject({ type: "secret", message: "API key" });
    const promptId = waiting.prompt?.id;
    expect(promptId).toBeString();
    service.respond(started.id, promptId as string, "super-secret-value");
    const complete = await eventually(
      () => service.authSession(started.id),
      (session) => session.status === "connected"
    );
    expect(submittedSecret).toBe("super-secret-value");
    expect(JSON.stringify(complete)).not.toContain("super-secret-value");

    const expiring = service.startAuthSession("anthropic", "api_key");
    await eventually(
      () => service.authSession(expiring.id),
      (session) => session.status === "waiting"
    );
    const internals = service as unknown as {
      sessions: Map<string, { createdAt: number }>;
    };
    const state = internals.sessions.get(expiring.id);
    if (!state) throw new Error("Expected provider session state");
    state.createdAt = Date.now() - 16 * 60_000;
    expect(service.authSession(expiring.id).status).toBe("cancelled");
  });

  test("tells the apps which OpenRouter model to preselect", async () => {
    const openrouter = {
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "https://openrouter.test/api/v1",
      auth: { apiKey: { name: "OpenRouter API key", login: () => undefined } },
    };
    const runtime = {
      getProviders: () => [openrouter],
      getProvider: (id: string) => (id === "openrouter" ? openrouter : undefined),
      getModels: () => [],
      getModel: () => undefined,
      refresh: async () => ({ aborted: false, errors: new Map() }),
      checkAuth: async () => ({ type: "api_key" as const, source: "stored credential" }),
      getAuth: async () => ({ auth: { apiKey: "synthetic-openrouter-key" } }),
    } as unknown as ModelRuntime;
    const entry = (id: string) => ({
      id,
      name: id,
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["tools"],
    });
    const fetcher = (async () =>
      Response.json({
        data: [entry("author/newest"), entry("openrouter/auto")],
      })) as unknown as typeof fetch;
    const service = new InferenceProviderService(
      () => runtime,
      "/does/not/exist/models.json",
      fetcher
    );
    const catalog = await service.catalog("openrouter");
    expect(catalog.models.map((model) => [model.modelId, model.recommended])).toEqual([
      ["openrouter/auto", true],
      ["author/newest", undefined],
    ]);
    expect(catalog.models[1]).not.toHaveProperty("recommended");
  });

  test("does not invent effort controls when OpenRouter omits supported efforts", async () => {
    const openrouter = {
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "https://openrouter.test/api/v1",
      auth: { apiKey: { name: "OpenRouter API key", login: () => undefined } },
    };
    const runtime = {
      getProviders: () => [openrouter],
      getProvider: (id: string) => (id === "openrouter" ? openrouter : undefined),
      getModels: () => [],
      getModel: () => undefined,
      refresh: async () => ({ aborted: false, errors: new Map() }),
      checkAuth: async () => ({ type: "api_key" as const, source: "stored credential" }),
      getAuth: async () => ({ auth: { apiKey: "synthetic-openrouter-key" } }),
    } as unknown as ModelRuntime;
    const entry = (id: string, parameters: string[], reasoning?: unknown) => ({
      id,
      name: id,
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["tools", ...parameters],
      ...(reasoning ? { reasoning } : {}),
    });
    const fetcher = (async () =>
      Response.json({
        data: [
          entry("openrouter/auto", ["reasoning"]),
          entry("anthropic/claude-sonnet-5.5", ["reasoning"], { mandatory: true }),
          entry("anthropic/claude-haiku-5.5", ["reasoning"], { mandatory: false }),
          entry("author/no-reasoning", []),
        ],
      })) as unknown as typeof fetch;
    const service = new InferenceProviderService(
      () => runtime,
      "/does/not/exist/models.json",
      fetcher
    );
    const catalog = await service.catalog("openrouter");
    expect(
      catalog.models.map((model) => [
        model.modelId,
        model.reasoningLevels,
        model.defaultReasoningLevel,
      ])
    ).toEqual([
      ["openrouter/auto", [], "off"],
      ["anthropic/claude-sonnet-5.5", [], "off"],
      ["anthropic/claude-haiku-5.5", [], "off"],
      ["author/no-reasoning", ["off"], "off"],
    ]);
  });

  test("forwards structured info notices and safe https links from Pi OAuth events", async () => {
    const provider = {
      id: "google-ai-ultra",
      name: "Google AI Ultra plan",
      auth: { oauth: { name: "Google AI Ultra plan", isSubscription: true } },
    };
    const runtime = {
      getProviders: () => [provider],
      getProvider: (id: string) => (id === "google-ai-ultra" ? provider : undefined),
      getModels: () => [],
      getModel: () => undefined,
      refresh: async () => ({ aborted: false, errors: new Map() }),
      checkAuth: async () => undefined,
      login: async (_providerId: string, _type: string, interaction: AuthInteraction) => {
        interaction.notify({
          type: "auth_url",
          url: "https://accounts.google.com/o/oauth2/v2/auth?state=test",
        });
        interaction.notify({
          type: "info",
          message:
            "Requests on the Google AI Ultra plan follow Google's Unpaid Services terms.",
          links: [
            {
              label: "Unpaid Services terms",
              url: "https://ai.google.dev/gemini-api/terms#unpaid-services",
            },
            {
              label: "Unsafe link",
              url: "javascript:alert(1)",
            },
          ],
        });
        await interaction.prompt({
          type: "manual_code",
          message: "Paste redirect URL",
          placeholder: "http://127.0.0.1:43210/oauth2callback",
        });
        return { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 1000 };
      },
      logout: async () => undefined,
    } as unknown as ModelRuntime;

    const service = new InferenceProviderService(() => runtime, "/does/not/exist/models.json");
    const started = service.startAuthSession("google-ai-ultra", "oauth");
    const waiting = await eventually(
      () => service.authSession(started.id),
      (session) => session.status === "waiting"
    );
    expect(waiting.authorizationUrl).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=test");
    expect(waiting.notices).toEqual([
      {
        message:
          "Requests on the Google AI Ultra plan follow Google's Unpaid Services terms.",
        links: [
          {
            label: "Unpaid Services terms",
            url: "https://ai.google.dev/gemini-api/terms#unpaid-services",
          },
        ],
      },
    ]);
    expect(waiting.messages).toContain(
      "https://ai.google.dev/gemini-api/terms#unpaid-services"
    );
    service.cancel(started.id);
  });
});
