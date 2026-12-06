import { createHmac, timingSafeEqual } from "node:crypto";
import type { PluginWorkTracking } from "@outcomego/plugin-sdk";

type Signature = NonNullable<PluginWorkTracking["webhook"]>["signature"];
const MAX_BODY_BYTES = 64 * 1024;
const TIMESTAMP_TOLERANCE_SECONDS = 300;

export async function readWorkWebhookBody(request: Request): Promise<Buffer | null> {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export function verifyWorkWebhookSignature(headers: Headers, body: Uint8Array, secret: string, signature: Signature, now = Date.now()): boolean {
  const timestamp = headers.get(signature.timestampHeader) ?? "";
  const supplied = headers.get(signature.signatureHeader) ?? "";
  if (!secret || signature.scheme !== "hmac-sha256-timestamp-dot-body" || !/^\d+$/.test(timestamp) ||
      Math.abs(now / 1000 - Number(timestamp)) > TIMESTAMP_TOLERANCE_SECONDS || !/^sha256=[0-9a-f]{64}$/i.test(supplied)) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(supplied.slice(7), "hex"));
}
