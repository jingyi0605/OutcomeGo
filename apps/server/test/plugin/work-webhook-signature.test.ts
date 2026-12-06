import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readWorkWebhookBody, verifyWorkWebhookSignature } from "../../src/services/plugin/work-webhook-signature";

const clock = Date.parse("2026-12-06T12:00:00Z");
const secret = crypto.randomUUID();
const signature = {
  scheme: "hmac-sha256-timestamp-dot-body",
  signatureHeader: "X-Example-Signature",
  timestampHeader: "X-Example-Timestamp",
} as const;
const body = Buffer.from('{ "text" : "字" }\n');
const signed = (timestamp = String(clock / 1000)) => new Headers({
  [signature.timestampHeader]: timestamp,
  [signature.signatureHeader]: `sha256=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`,
});

test("verifies exact raw bytes, not parsed JSON", () => {
  const headers = signed();
  expect(verifyWorkWebhookSignature(headers, body, secret, signature, clock)).toBe(true);
  expect(verifyWorkWebhookSignature(headers, Buffer.from('{"text":"字"}'), secret, signature, clock)).toBe(false);
  expect(verifyWorkWebhookSignature(headers, body, "different-key", signature, clock)).toBe(false);
});

test("rejects missing, malformed and stale signatures", () => {
  for (const headers of [new Headers(), signed("NaN"), signed(String(clock / 1000 - 301)), signed(String(clock / 1000 + 301))]) {
    expect(verifyWorkWebhookSignature(headers, body, secret, signature, clock)).toBe(false);
  }
  const headers = signed();
  headers.set(signature.signatureHeader, "sha256=" + "g".repeat(64));
  expect(verifyWorkWebhookSignature(headers, body, secret, signature, clock)).toBe(false);
});

test("bounds streamed bytes regardless of content-length", async () => {
  const request = (bytes: number) => new Request("http://example.test/plugin-webhooks/example", {
    method: "POST", headers: { "content-length": "1" }, body: new Uint8Array(bytes),
  });
  expect((await readWorkWebhookBody(request(65536)))?.byteLength).toBe(65536);
  expect(await readWorkWebhookBody(request(65537))).toBeNull();
});
