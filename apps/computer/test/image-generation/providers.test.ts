import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { KEYLESS_API_KEY } from "../../src/chat-provider-registry";
import { SAMPLE_IMAGE } from "../../src/image-generation/sample-image";
import { ImageGenerationService } from "../../src/image-generation/service";

test("catalog shows only connected supported providers and parses OpenRouter capabilities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "image-providers-"));
  const modelsPath = join(directory, "models.json");
  const ids = ["openai", "openrouter", "custom", "keyless", "offline", "google", "openai-codex"];
  const providers = ids.map((id) => ({ id, name: id, baseUrl: `https://${id}.example/api/v1` }));
  const token = `fixture-${crypto.randomUUID()}`;
  const accountId = "fixture-account";
  const codexToken = `fixture.${Buffer.from(JSON.stringify({
    "https://api.openai.com/auth": { chatgpt_account_id: accountId },
  })).toString("base64url")}.fixture`;
  const signedIn = new Set(["openrouter", "openai-codex"]);
  const runtime = {
    refresh: async () => {},
    getProviders: () => providers,
    getProvider: (id: string) => providers.find((provider) => provider.id === id),
    checkAuth: async (id: string) => id === "offline" ? undefined
      : { type: signedIn.has(id) ? "oauth" : "api_key" },
    getAuth: async (id: string) => ({ auth: {
      apiKey: id === "openai-codex" ? codexToken : token,
      headers: { "X-Access": token }, baseUrl: undefined,
    } }),
  } as unknown as ModelRuntime;
  const calls: { url: URL; headers: Headers }[] = [];
  const signal = new AbortController().signal;
  const service = new ImageGenerationService(() => runtime, modelsPath, (async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.host === "custom-config.example") return new Response("provider unavailable", { status: 503 });
    if (url.host === "keyless.example" && url.search) return new Response(null, { status: 400 });
    if (url.host === "openrouter.example") return Response.json({ data: [
      { id: "gen", supported_parameters: {} },
      { id: "both", supported_parameters: { input_references: { min: 0, max: 4 } } },
      { id: "edit", supported_parameters: { input_references: { min: 1, max: 16 } } },
      { id: "unknown" },
      { id: "svg", supported_parameters: { output_format: { values: ["svg"] } } },
    ] });
    return Response.json({ data: [{ id: "gpt-image", name: `Image (${token})` }, { id: "chat" }] });
  }));
  try {
    await writeFile(modelsPath, JSON.stringify({ providers: {
      custom: { api: "openai-responses", baseUrl: "https://custom-config.example/" },
      keyless: { api: "openai-completions", apiKey: KEYLESS_API_KEY },
      offline: { api: "openai-completions" },
      google: { api: "google-generative-ai" },
    } }));
    await service.verify("openai", signal);
    await service.verify("openrouter", signal);
    signedIn.add("openai");
    await expect(service.verify("openai", signal)).rejects.toThrow("Connect this image provider");
    signedIn.delete("openai");
    await expect(service.verify("missing", signal)).rejects.toThrow("does not exist");
    await expect(service.verify("offline", signal)).rejects.toThrow("Connect this image provider");
    const codex = await service.prepare("openai-codex", signal);
    expect(codex.baseUrl).toBe("https://chatgpt.com/backend-api/codex");
    expect(codex.headers.get("chatgpt-account-id")).toBe(accountId);
    expect(codex.headers.get("authorization")).toBe(`Bearer ${codexToken}`);
    expect(codex.headers.has("x-access")).toBe(false);
    signedIn.delete("openai-codex");
    await expect(service.verify("openai-codex", signal)).rejects.toThrow("Sign in to ChatGPT");
    signedIn.add("openai-codex");
    await expect(service.verify("google", signal)).rejects.toThrow("does not support");
    expect(calls).toHaveLength(0);
    const catalog = await service.providers(signal);
    expect(catalog.map(({ providerId }) => providerId)).toEqual(["openai", "openrouter", "custom", "keyless", "openai-codex"]);
    expect(catalog[0]?.models).toEqual([
      { modelId: "gpt-image", name: "Image ([REDACTED])", editing: null, textToImage: null, maxInputImages: null },
    ]);
    expect(catalog[1]?.models).toMatchObject([
      { modelId: "gen", editing: false, textToImage: true, maxInputImages: 0 },
      { modelId: "both", editing: true, textToImage: true, maxInputImages: 4 },
      { modelId: "edit", editing: true, textToImage: false, maxInputImages: 16 },
      { modelId: "unknown", editing: null, textToImage: null, maxInputImages: null },
    ]);
    expect(catalog[2]).toMatchObject({ models: [], message: expect.stringContaining("HTTP 503") });
    expect(catalog[3]?.models[0]?.modelId).toBe("gpt-image");
    expect(catalog[4]?.models).toEqual([
      { modelId: "gpt-image-2", name: "GPT Image", textToImage: true, editing: true, maxInputImages: null },
    ]);
    expect(calls.find(({ url }) => url.host === "custom-config.example")?.url.pathname).toBe("/v1/models");
    const openrouter = calls.find(({ url }) => url.host === "openrouter.example");
    expect(openrouter?.url.pathname).toBe("/api/v1/images/models");
    expect(openrouter?.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(openrouter?.headers.get("x-access")).toBe(token);
    const keyless = calls.find(({ url }) => url.host === "keyless.example");
    expect(keyless?.headers.has("authorization")).toBe(false);
    expect(keyless?.headers.has("x-access")).toBe(false);
    expect(calls.filter(({ url }) => url.host === "keyless.example").map(({ url }) => url.search))
      .toEqual(["?kind=image", ""]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("compatible gateways use Magpie's image catalog and keep unadvertised editing unknown", async () => {
  const providerId = "magpie";
  const provider = { id: providerId, name: "Magpie", baseUrl: "https://magpie.example/v1" };
  const directory = await mkdtemp(join(tmpdir(), "magpie-models-"));
  const modelsPath = join(directory, "models.json");
  const access = `fixture-${crypto.randomUUID()}`;
  const runtime = {
    refresh: async () => {},
    getProviders: () => [provider],
    checkAuth: async () => ({ type: "api_key" }),
    getAuth: async () => ({ auth: { apiKey: access } }),
  } as unknown as ModelRuntime;
  try {
    await writeFile(modelsPath, JSON.stringify({ providers: { [providerId]: { api: "openai-responses" } } }));
    const calls: string[] = [];
    const service = new ImageGenerationService(() => runtime, modelsPath, async (input, init) => {
      calls.push(String(input));
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
      return Response.json({ data: [
        { id: "codex/gpt-image-2", kind: "image", display_name: "GPT Image",
          modalities: { input: ["text"], output: ["image"] }, supported_endpoint_types: ["image-generation"] },
        { id: "gateway/drawer", magpie_label: "Drawer · Gateway", kind: "image",
          modalities: { input: ["text", "image"], output: ["image"] }, supported_endpoint_types: ["image-generation", "image-edit"] },
        { id: "chat", kind: "chat", modalities: { input: ["text", "image"], output: ["text"] } },
      ] });
    });
    const [row] = await service.providers(new AbortController().signal);
    expect(calls).toEqual(["https://magpie.example/v1/models?kind=image"]);
    expect(row?.models).toMatchObject([
      { modelId: "codex/gpt-image-2", name: "GPT Image", textToImage: true, editing: null },
      { modelId: "gateway/drawer", name: "Drawer · Gateway", textToImage: true, editing: true },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("both settings test modes perform one request with the 120-second upstream deadline", async () => {
  const provider = { id: "openai", name: "OpenAI", baseUrl: "https://openai.example" };
  const runtime = {
    refresh: async () => {},
    getProvider: () => provider,
    checkAuth: async () => ({ type: "api_key" }),
    getAuth: async () => ({ auth: { apiKey: "fixture-key" } }),
  } as unknown as ModelRuntime;
  const calls: { url: string; body: RequestInit["body"] }[] = [];
  const service = new ImageGenerationService(() => runtime, join(tmpdir(), crypto.randomUUID()), (async (url, init) => {
    calls.push({ url: String(url), body: init?.body });
    return Response.json({ data: [{ b64_json: SAMPLE_IMAGE.bytes.toString("base64") }] });
  }));
  const timeout = AbortSignal.timeout;
  const timeouts: number[] = [];
  AbortSignal.timeout = (milliseconds) => {
    timeouts.push(milliseconds);
    return timeout(milliseconds);
  };
  try {
    for (const mode of ["generate", "edit"] as const) {
      expect(await service.test({ providerId: "openai", modelId: "image", mode }, new AbortController().signal))
        .toMatchObject({ ok: true, durationMs: expect.any(Number) });
    }
    expect(timeouts).toEqual([120_000, 120_000]);
    expect(calls.map(({ url }) => url)).toEqual([
      "https://openai.example/v1/images/generations", "https://openai.example/v1/images/edits",
    ]);
    const input = (calls[1]?.body as FormData).get("image") as File;
    expect(input.type).toBe("image/png");
    expect(Buffer.from(await input.arrayBuffer())).toEqual(SAMPLE_IMAGE.bytes);
    expect(SAMPLE_IMAGE.bytes.readUInt32BE(16)).toBe(256);
    expect(SAMPLE_IMAGE.bytes.readUInt32BE(20)).toBe(256);
  } finally {
    AbortSignal.timeout = timeout;
  }
});
