import { expect, test } from "bun:test";
import { IMAGE_GENERATION_MAX_BYTES } from "@outcomego/contracts/image-generation";
import { requestOpenAIImage } from "../../src/image-generation/openai-adapter";
import { requestOpenRouterImage } from "../../src/image-generation/openrouter-adapter";
import type { PreparedImageProvider } from "../../src/image-generation/providers";
import { imageMimeType, type ImageFetch, type ImageRequest } from "../../src/image-generation/response";
import { SAMPLE_IMAGE } from "../../src/image-generation/sample-image";

const secret = `fixture-${crypto.randomUUID()}`;
const headerValue = `header-${crypto.randomUUID()}`;
const api = {
  baseUrl: "https://provider.example/v1",
  headers: new Headers({ Authorization: `Bearer ${secret}`, "X-Provider-Access": headerValue }),
  secrets: [secret, headerValue],
};
const openai: PreparedImageProvider = { ...api, kind: "openai" };
const openrouter: PreparedImageProvider = { ...api, kind: "openrouter" };
const input: ImageRequest = { modelId: "model", prompt: "Edit this image", size: "01024x512", images: [] };
const signal = new AbortController().signal;
const success = () => Response.json({ data: [{ b64_json: SAMPLE_IMAGE.bytes.toString("base64") }] });

test("OpenAI generates with JSON and edits with ordered multipart uploads", async () => {
  const calls: { url: string; headers: Headers; body: RequestInit["body"] }[] = [];
  const request = (async (url, init) => {
    expect(init?.redirect).toBe("error");
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body });
    return success();
  }) satisfies ImageFetch;
  expect(await requestOpenAIImage(openai, input, request, signal)).toMatchObject({ mimeType: "image/png" });
  await requestOpenAIImage(openai, { ...input, images: [SAMPLE_IMAGE] }, request, signal);
  await requestOpenAIImage(openai, { ...input, images: [SAMPLE_IMAGE, { ...SAMPLE_IMAGE, fileName: "other.png" }] }, request, signal);
  expect(calls.map(({ url }) => url)).toEqual([
    `${api.baseUrl}/images/generations`, `${api.baseUrl}/images/edits`, `${api.baseUrl}/images/edits`,
  ]);
  expect(JSON.parse(calls[0]?.body as string)).toEqual({ model: "model", prompt: input.prompt, n: 1, size: input.size });
  for (const call of calls) {
    expect(call.headers.get("authorization")).toBe(`Bearer ${secret}`);
    expect(call.headers.get("x-provider-access")).toBe(headerValue);
  }
  expect(calls[1]?.headers.has("content-type")).toBe(false);
  expect((calls[1]?.body as FormData).get("image")).toBeInstanceOf(File);
  const form = calls[2]?.body as FormData;
  expect(form.get("size")).toBe(input.size!);
  expect(form.get("n")).toBe("1");
  expect(form.has("response_format")).toBe(false);
  expect(form.getAll("image[]").map((file) => (file as File).name)).toEqual(["square.png", "other.png"]);
});

test("ChatGPT subscription uses its Images routes and JSON image references", async () => {
  const provider: PreparedImageProvider = { ...api, kind: "codex", baseUrl: "https://chatgpt.com/backend-api/codex" };
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const request: ImageFetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${secret}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-codex-image-turn-id")).toMatch(/^[a-f0-9-]{36}$/);
    expect(init?.redirect).toBe("error");
    calls.push({ url: String(url), body: JSON.parse(init?.body as string) });
    return success();
  };
  await requestOpenAIImage(provider, { ...input, modelId: "gpt-image-2" }, request, signal);
  await requestOpenAIImage(provider, { ...input, modelId: "gpt-image-2", images: [SAMPLE_IMAGE] }, request, signal);
  const fields = { model: "gpt-image-2", prompt: input.prompt, n: 1, size: input.size };
  expect(calls).toEqual([
    { url: `${provider.baseUrl}/images/generations`, body: fields },
    { url: `${provider.baseUrl}/images/edits`, body: {
      ...fields, images: [{ image_url: `data:image/png;base64,${SAMPLE_IMAGE.bytes.toString("base64")}` }],
    } },
  ]);
});

test("OpenRouter sends only ordered requested references and downloads URL fallback without auth", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const request = (async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("download.example")) return new Response(SAMPLE_IMAGE.bytes);
    return Response.json({ data: [{ url: "https://download.example/generated" }] });
  }) satisfies ImageFetch;
  const result = await requestOpenRouterImage(openrouter, { ...input, images: [SAMPLE_IMAGE] }, request, signal);
  expect(result.bytes).toEqual(SAMPLE_IMAGE.bytes);
  expect(calls[0]?.url).toBe(`${api.baseUrl}/images`);
  expect(calls[0]?.init?.redirect).toBe("error");
  expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
    model: "model", prompt: input.prompt, size: input.size,
    input_references: [{ type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_IMAGE.bytes.toString("base64")}` } }],
  });
  expect(calls[1]).toEqual({ url: "https://download.example/generated", init: { signal, redirect: "follow" } });
  calls.length = 0;
  await requestOpenRouterImage(openrouter, { ...input, size: undefined }, request, signal);
  expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({ model: "model", prompt: input.prompt });
});

test("a refused edit reports redacted status and never falls back or retries", async () => {
  for (const [adapter, provider] of [[requestOpenAIImage, openai], [requestOpenRouterImage, openrouter]] as const) {
    let calls = 0;
    const request = (async () => {
      calls++;
      return Response.json({ error: { message: `Edit unavailable with ${secret} and ${headerValue}` } }, { status: 404 });
    }) satisfies ImageFetch;
    await expect(adapter(provider, { ...input, images: [SAMPLE_IMAGE] }, request, signal)).rejects.toThrow(
      "(HTTP 404): Check the model ID and whether the service supports image editing. Edit unavailable with [REDACTED] and [REDACTED]"
    );
    expect(calls).toBe(1);
  }
});

test("rejects unsupported format, oversized results, and oversized streaming body", async () => {
  expect(imageMimeType(Buffer.from([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
  expect(imageMimeType(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
  expect(imageMimeType(Buffer.from("GIF89a"))).toBeNull();
  for (const [reply, reason] of [
    [() => Response.json({ data: [{ b64_json: Buffer.from("GIF89a").toString("base64") }] }), "PNG, JPEG, or WEBP"],
    [() => Response.json({ data: [{ b64_json: Buffer.alloc(IMAGE_GENERATION_MAX_BYTES + 1).toString("base64") }] }), "20 MiB"],
    [() => Response.json({ data: [{ url: "file:///tmp/image.png" }] }), "invalid image download URL"],
  ] as const) {
    await expect(requestOpenAIImage(openai, input, async () => reply(), signal))
      .rejects.toThrow(reason);
  }

  let cancelled = false;
  const download = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(IMAGE_GENERATION_MAX_BYTES + 1)); },
    cancel() { cancelled = true; },
  });
  const request = (async (url) => String(url).startsWith(api.baseUrl)
    ? Response.json({ data: [{ url: "https://download.example/image" }] })
    : new Response(download)) satisfies ImageFetch;
  await expect(requestOpenAIImage(openai, input, request, signal)).rejects.toThrow("20 MiB");
  expect(cancelled).toBe(true);

  const oversized = (async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(30 * 1024 * 1024 + 1)); },
  }))) satisfies ImageFetch;
  await expect(requestOpenAIImage(openai, input, oversized, signal)).rejects.toThrow("response exceeds");
});

test("abort and timeout cancel a response stream without retry", async () => {
  for (const reason of [new DOMException("cancelled", "AbortError"), new DOMException("timed out", "TimeoutError")]) {
    let calls = 0;
    let cancelled = false;
    const abort = new AbortController();
    const request = (async () => {
      calls++;
      return new Response(new ReadableStream({
        pull() { abort.abort(reason); },
        cancel() { cancelled = true; },
      }));
    }) satisfies ImageFetch;
    await expect(requestOpenAIImage(openai, input, request, abort.signal)).rejects.toThrow(reason.message);
    expect(calls).toBe(1);
    expect(cancelled).toBe(true);
  }
});
