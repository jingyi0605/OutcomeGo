import type { PreparedImageProvider } from "./providers";
import { imageResponse, type ImageFetch, type ImageRequest } from "./response";

export async function requestOpenRouterImage(
  provider: PreparedImageProvider, input: ImageRequest, fetchImpl: ImageFetch, signal: AbortSignal
) {
  const headers = new Headers(provider.headers);
  headers.set("content-type", "application/json");
  const edit = input.images.length > 0;
  const response = await fetchImpl(`${provider.baseUrl}/images`, {
    method: "POST", headers, signal, redirect: "error",
    body: JSON.stringify({
      model: input.modelId,
      prompt: input.prompt,
      size: input.size,
      input_references: edit ? input.images.map(({ mimeType, bytes }) => ({
        type: "image_url", image_url: { url: `data:${mimeType};base64,${bytes.toString("base64")}` },
      })) : undefined,
    }),
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error("Could not reach the image provider.");
  });
  return imageResponse(response, fetchImpl, signal, provider.secrets, edit);
}
