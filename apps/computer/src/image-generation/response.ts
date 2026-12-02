import { IMAGE_GENERATION_MAX_BYTES } from "@outcomego/contracts/image-generation";
import { redactSecrets } from "@outcomego/shell-jobs";

const MAX_JSON_BYTES = 30 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export type ImageMimeType = "image/png" | "image/jpeg" | "image/webp";
export type ImageFetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
export interface ImageResult {
  bytes: Buffer<ArrayBuffer>;
  mimeType: ImageMimeType;
}
export interface InputImage extends ImageResult {
  fileName: string;
}
export interface ImageRequest {
  modelId: string;
  prompt: string;
  size?: string;
  images: readonly InputImage[];
}

export class ImageProviderError extends Error {
  constructor(readonly status: number, message: string) {
    super(`(HTTP ${status}): ${message}`);
  }
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function imageMimeType(bytes: Buffer): ImageMimeType | null {
  if (bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export function safeProviderMessage(message: string, secrets: readonly string[]): string {
  return redactSecrets(message, secrets).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 500);
}

async function readBytes(
  response: Response, limit: number, signal: AbortSignal, overflow: string, prefix = false
): Promise<Buffer<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) {
    signal.throwIfAborted();
    return Buffer.alloc(0);
  }
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    signal.throwIfAborted();
    if (!prefix && Number(response.headers.get("content-length")) > limit) throw new Error(overflow);
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return Buffer.concat(chunks, length);
      if (!prefix && value.byteLength > limit - length) throw new Error(overflow);
      const chunk = value.subarray(0, limit - length);
      chunks.push(chunk);
      length += chunk.byteLength;
      if (prefix && length === limit) return Buffer.concat(chunks, length);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function errorMessage(body: unknown): string | undefined {
  const response = record(body);
  const error = record(response?.error);
  const message = error?.message ?? response?.error ?? response?.message;
  return typeof message === "string" && message.trim() ? message : undefined;
}

export async function providerJson(
  response: Response,
  signal: AbortSignal,
  secrets: readonly string[],
  options: { maxBytes?: number; edit?: boolean } = {}
): Promise<unknown> {
  if (!response.ok) {
    const raw = (await readBytes(response, MAX_ERROR_BYTES, signal, "", true)).toString("utf8");
    let reason: string | undefined;
    try {
      reason = errorMessage(JSON.parse(raw));
    } catch {
      reason = raw;
    }
    if (response.status === 404) {
      const hint = options.edit
        ? "Check the model ID and whether the service supports image editing."
        : "Check the model ID and image endpoint.";
      reason = reason ? `${hint} ${reason}` : hint;
    }
    throw new ImageProviderError(response.status, safeProviderMessage(reason || "The provider rejected the request.", secrets));
  }
  const text = (await readBytes(
    response, options.maxBytes ?? MAX_JSON_BYTES, signal, "The provider response exceeds the byte limit."
  )).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new ImageProviderError(response.status, "The provider returned invalid JSON.");
  }
}

export async function imageResponse(
  response: Response, fetchImpl: ImageFetch, signal: AbortSignal, secrets: readonly string[], edit: boolean
): Promise<ImageResult> {
  const body = record(await providerJson(response, signal, secrets, { edit }));
  const image = Array.isArray(body?.data) ? record(body.data[0]) : undefined;
  const encoded = image?.b64_json;
  let bytes: Buffer<ArrayBuffer>;
  if (typeof encoded === "string" && encoded) {
    if (encoded.length > Math.ceil(IMAGE_GENERATION_MAX_BYTES / 3) * 4) {
      throw new Error("The generated image exceeds 20 MiB.");
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
      throw new ImageProviderError(response.status, "The provider returned invalid base64 image data.");
    }
    bytes = Buffer.from(encoded, "base64");
  } else if (typeof image?.url === "string") {
    const url = URL.parse(image.url);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("The provider returned an invalid image download URL.");
    }
    const download = await fetchImpl(url, { signal, redirect: "follow" }).catch(() => {
      signal.throwIfAborted();
      throw new Error("Could not download the generated image.");
    });
    if (!download.ok) {
      void download.body?.cancel().catch(() => {});
      throw new ImageProviderError(download.status, "Could not download the generated image.");
    }
    bytes = await readBytes(download, IMAGE_GENERATION_MAX_BYTES, signal, "The generated image exceeds 20 MiB.");
  } else {
    throw new ImageProviderError(response.status, safeProviderMessage(
      errorMessage(body) ?? "The provider did not return an image.", secrets
    ));
  }
  if (bytes.byteLength > IMAGE_GENERATION_MAX_BYTES) throw new Error("The generated image exceeds 20 MiB.");
  const mimeType = imageMimeType(bytes);
  if (!mimeType) throw new Error("The generated image must be PNG, JPEG, or WEBP.");
  signal.throwIfAborted();
  return { bytes, mimeType };
}
