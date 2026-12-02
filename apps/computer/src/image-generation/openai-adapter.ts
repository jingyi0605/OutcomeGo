import type { PreparedImageProvider } from "./providers";
import { imageResponse, type ImageFetch, type ImageRequest } from "./response";

export async function requestOpenAIImage(
  provider: PreparedImageProvider, input: ImageRequest, fetchImpl: ImageFetch, signal: AbortSignal
) {
  const edit = input.images.length > 0;
  const headers = new Headers(provider.headers);
  const fields = { model: input.modelId, prompt: input.prompt, n: 1, size: input.size };
  let body: string | FormData;
  if (provider.kind === "codex") {
    headers.set("content-type", "application/json");
    headers.set("x-codex-image-turn-id", crypto.randomUUID());
    body = JSON.stringify({
      ...fields,
      ...(edit && { images: input.images.map(({ bytes, mimeType }) => ({
        image_url: `data:${mimeType};base64,${bytes.toString("base64")}`,
      })) }),
    });
  } else if (edit) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      if (value !== undefined) form.append(name, String(value));
    }
    for (const { bytes, mimeType, fileName } of input.images) {
      form.append(input.images.length === 1 ? "image" : "image[]", new Blob([bytes], { type: mimeType }), fileName);
    }
    headers.delete("content-type");
    body = form;
  } else {
    headers.set("content-type", "application/json");
    body = JSON.stringify(fields);
  }
  const response = await fetchImpl(`${provider.baseUrl}/images/${edit ? "edits" : "generations"}`, {
    method: "POST", headers, body, signal, redirect: "error",
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error("Could not reach the image provider.");
  });
  return imageResponse(response, fetchImpl, signal, provider.secrets, edit);
}
