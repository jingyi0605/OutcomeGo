import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_TEST_UPSTREAM_TIMEOUT_MS,
  type ImageGenerationTestInput,
  type ImageGenerationTestResult,
  type ImageProviderView,
} from "@outcomego/contracts/image-generation";
import { configFile } from "../chat-provider-registry";
import { requestOpenAIImage } from "./openai-adapter";
import { requestOpenRouterImage } from "./openrouter-adapter";
import { adapterFor, listImageModels, prepareProvider, type PreparedImageProvider } from "./providers";
import type { ImageFetch, ImageRequest } from "./response";
import { IMAGE_TEST_PROMPTS, SAMPLE_IMAGE } from "./sample-image";

const adapters = { openai: requestOpenAIImage, openrouter: requestOpenRouterImage, codex: requestOpenAIImage };

export class ImageGenerationService {
  constructor(
    private readonly modelRuntime: () => ModelRuntime,
    private readonly modelsPath: string,
    private readonly fetchImpl: ImageFetch = fetch
  ) {}

  async providers(requestSignal: AbortSignal): Promise<ImageProviderView[]> {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(12_000)]);
    const { runtime, custom } = await this.configuredProviders(signal);
    const supported = runtime.getProviders().filter(({ id }) => adapterFor(id, custom));
    const catalog = await Promise.all(supported.map(async (provider): Promise<ImageProviderView | null> => {
      const prepared = await prepareProvider(runtime, provider, custom, signal).catch(() => null);
      if (!prepared) return null;
      const row = { providerId: provider.id, name: custom[provider.id]?.name ?? provider.name };
      try {
        const models = await listImageModels(prepared, this.fetchImpl, signal);
        return models.length
          ? { ...row, models }
          : { ...row, models, message: "No image models were listed. Enter a model ID manually." };
      } catch (error) {
        return {
          ...row, models: [],
          message: signal.aborted ? "Loading the provider's image models timed out." : (error as Error).message,
        };
      }
    }));
    return catalog.filter((provider) => provider !== null);
  }

  async verify(providerId: string, signal: AbortSignal) {
    await this.prepare(providerId, signal);
  }

  async prepare(providerId: string, signal: AbortSignal): Promise<PreparedImageProvider> {
    const { runtime, custom } = await this.configuredProviders(signal);
    const provider = runtime.getProvider(providerId);
    if (!provider) throw new Error("The selected image provider does not exist.");
    return prepareProvider(runtime, provider, custom, signal);
  }

  request(prepared: PreparedImageProvider, input: ImageRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    return adapters[prepared.kind](prepared, input, this.fetchImpl, signal);
  }

  async test(input: ImageGenerationTestInput, requestSignal: AbortSignal): Promise<ImageGenerationTestResult> {
    const start = performance.now();
    const timeout = AbortSignal.timeout(IMAGE_TEST_UPSTREAM_TIMEOUT_MS);
    const signal = AbortSignal.any([requestSignal, timeout]);
    try {
      const provider = await this.prepare(input.providerId, signal);
      await this.request(provider, {
        modelId: input.modelId,
        prompt: IMAGE_TEST_PROMPTS[input.mode],
        images: input.mode === "edit" ? [SAMPLE_IMAGE] : [],
      }, signal);
      return { ok: true, message: "The provider returned a valid image.", durationMs: Math.round(performance.now() - start) };
    } catch (error) {
      const message = timeout.aborted ? "The image test timed out after 120 seconds." :
        requestSignal.aborted ? "The image test was cancelled." : (error as Error).message;
      return { ok: false, message, durationMs: Math.round(performance.now() - start) };
    }
  }

  private async configuredProviders(signal: AbortSignal) {
    const runtime = this.modelRuntime();
    await runtime.refresh({ allowNetwork: false, signal }).catch(() => {
      signal.throwIfAborted();
      throw new Error("Could not load image provider connections.");
    });
    const config = await configFile(this.modelsPath);
    return { runtime, custom: config.providers ?? {} };
  }
}
