import { describe, expect, test } from "bun:test";
import {
  formatToolError,
  normalizeSiYuanBaseUrl,
  resolveSiYuanConfig,
  sanitizeSecrets,
  SiYuanClient,
  SiYuanError,
} from "../client";

describe("normalizeSiYuanBaseUrl", () => {
  test("accepts HTTPS, localhost, LAN, Tailscale HTTP and strips trailing slashes", () => {
    expect(normalizeSiYuanBaseUrl("https://siyuan.example.com/")).toBe("https://siyuan.example.com");
    expect(normalizeSiYuanBaseUrl("  http://127.0.0.1:6806/  ")).toBe("http://127.0.0.1:6806");
    expect(normalizeSiYuanBaseUrl("http://100.64.0.12:6806///")).toBe("http://100.64.0.12:6806");
    expect(normalizeSiYuanBaseUrl("https://host.example/siyuan/")).toBe("https://host.example/siyuan");
  });

  test("rejects missing, placeholder, embedded credentials, query/hash, and non-http schemes", () => {
    expect(() => normalizeSiYuanBaseUrl(undefined)).toThrow(SiYuanError);
    expect(() => normalizeSiYuanBaseUrl("${SIYUAN_BASE_URL}")).toThrow(SiYuanError);
    expect(() => normalizeSiYuanBaseUrl("ftp://127.0.0.1:6806")).toThrow(/Unsupported protocol/);
    expect(() => normalizeSiYuanBaseUrl("file:///tmp/siyuan")).toThrow(/Unsupported protocol/);
    expect(() => normalizeSiYuanBaseUrl("http://user:pass@127.0.0.1:6806")).toThrow(/embedded/);
    expect(() => normalizeSiYuanBaseUrl("http://127.0.0.1:6806/?token=1")).toThrow(/query parameters/);
    expect(() => normalizeSiYuanBaseUrl("not-a-url")).toThrow(/Invalid SIYUAN_BASE_URL/);
  });
});

describe("resolveSiYuanConfig", () => {
  test("resolves required fields and ignores unset placeholder default notebook", () => {
    const cfg = resolveSiYuanConfig({
      SIYUAN_BASE_URL: "http://192.168.1.10:6806/",
      SIYUAN_API_TOKEN: "secret-tok-123",
      SIYUAN_DEFAULT_NOTEBOOK: "${SIYUAN_DEFAULT_NOTEBOOK}",
    });
    expect(cfg).toEqual({
      baseUrl: "http://192.168.1.10:6806",
      token: "secret-tok-123",
      defaultNotebook: undefined,
    });
  });

  test("rejects missing or un-substituted API token", () => {
    expect(() =>
      resolveSiYuanConfig({
        SIYUAN_BASE_URL: "http://127.0.0.1:6806",
        SIYUAN_API_TOKEN: "${SIYUAN_API_TOKEN}",
      })
    ).toThrow(/SIYUAN_API_TOKEN/);
  });
});

describe("SiYuanClient", () => {
  test("injects Authorization: Token header and unwraps standard envelope", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    const client = new SiYuanClient({
      env: {
        SIYUAN_BASE_URL: "http://127.0.0.1:6806/",
        SIYUAN_API_TOKEN: "my-secret-token-xyz",
      },
      fetcher: async (input, init) => {
        seenUrl = String(input);
        seenAuth = (init?.headers as Record<string, string>).Authorization ?? "";
        seenBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ code: 0, msg: "", data: "3.1.12" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const version = await client.postJson<string>("/api/system/version");
    expect(version).toBe("3.1.12");
    expect(seenUrl).toBe("http://127.0.0.1:6806/api/system/version");
    expect(seenAuth).toBe("Token my-secret-token-xyz");
    expect(seenBody).toBe("{}");
  });

  test("posts multipart FormData without overwriting boundary content-type", async () => {
    let seenAuth = "";
    let seenBody: unknown;
    let hasContentTypeHeader = false;
    const client = new SiYuanClient({
      env: {
        SIYUAN_BASE_URL: "http://127.0.0.1:6806",
        SIYUAN_API_TOKEN: "tok-upload",
      },
      fetcher: async (_input, init) => {
        const headers = init?.headers as Record<string, string>;
        seenAuth = headers.Authorization ?? "";
        hasContentTypeHeader = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
        seenBody = init?.body;
        return new Response(
          JSON.stringify({ code: 0, msg: "", data: { errFiles: [], succMap: { "a.png": "assets/a.png" } } }),
          { status: 200 }
        );
      },
    });

    const form = new FormData();
    form.append("assetsDirPath", "/assets/");
    form.append("file[]", new Blob(["hello"], { type: "text/plain" }), "a.txt");
    const result = await client.postForm<{ succMap: Record<string, string> }>("/api/asset/upload", form);
    expect(seenAuth).toBe("Token tok-upload");
    expect(hasContentTypeHeader).toBe(false);
    expect(seenBody).toBeInstanceOf(FormData);
    expect(result.succMap["a.png"]).toBe("assets/a.png");
  });

  test("classifies 401/403 as AUTH_ERROR and redacts token everywhere", async () => {
    const token = "super-secret-token-999";
    const client = new SiYuanClient({
      env: {
        SIYUAN_BASE_URL: "http://127.0.0.1:6806",
        SIYUAN_API_TOKEN: token,
      },
      fetcher: async () =>
        new Response(JSON.stringify({ code: 401, msg: `Bad token ${token}` }), { status: 401 }),
    });

    try {
      await client.postJson("/api/system/version");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SiYuanError);
      const err = error as SiYuanError;
      expect(err.code).toBe("AUTH_ERROR");
      expect(err.toToolText()).toStartWith("[AUTH_ERROR]");
      expect(err.toToolText()).not.toContain(token);
    }
  });

  test("classifies code !== 0 and non-JSON responses as SIYUAN_API_ERROR and redacts token", async () => {
    const token = "secret-abc-789";
    const apiFailClient = new SiYuanClient({
      env: { SIYUAN_BASE_URL: "http://127.0.0.1:6806", SIYUAN_API_TOKEN: token },
      fetcher: async () =>
        new Response(
          JSON.stringify({ code: -1, msg: `Notebook closed (header Authorization: Token ${token})` }),
          { status: 200 }
        ),
    });

    await expect(apiFailClient.postJson("/api/notebook/getNotebookConf", { notebook: "box1" })).rejects.toThrow(
      /Notebook closed/
    );
    try {
      await apiFailClient.postJson("/api/notebook/getNotebookConf", { notebook: "box1" });
    } catch (error) {
      const text = formatToolError(error, token);
      expect(text).toStartWith("[SIYUAN_API_ERROR]");
      expect(text).not.toContain(token);
    }

    const htmlFailClient = new SiYuanClient({
      env: { SIYUAN_BASE_URL: "http://127.0.0.1:6806", SIYUAN_API_TOKEN: token },
      fetcher: async () => new Response("<html>Bad Gateway</html>", { status: 502 }),
    });
    try {
      await htmlFailClient.postJson("/api/system/version");
      expect.unreachable();
    } catch (error) {
      expect((error as SiYuanError).code).toBe("SIYUAN_API_ERROR");
      expect((error as SiYuanError).message).toContain("HTTP 502");
    }
  });

  test("handles timeout and AbortSignal cancellation as NETWORK_ERROR", async () => {
    const timeoutClient = new SiYuanClient({
      env: { SIYUAN_BASE_URL: "http://127.0.0.1:6806", SIYUAN_API_TOKEN: "tok" },
      requestTimeoutMs: 20,
      fetcher: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });

    try {
      await timeoutClient.postJson("/api/system/version");
      expect.unreachable();
    } catch (error) {
      expect((error as SiYuanError).code).toBe("NETWORK_ERROR");
      expect((error as SiYuanError).message).toContain("timed out");
    }

    const controller = new AbortController();
    controller.abort();
    try {
      await timeoutClient.postJson("/api/system/version", {}, { signal: controller.signal });
      expect.unreachable();
    } catch (error) {
      expect((error as SiYuanError).code).toBe("NETWORK_ERROR");
      expect((error as SiYuanError).message).toContain("cancelled");
    }
  });

  test("sanitizeSecrets removes raw and URL-encoded tokens", () => {
    const token = "abc+/123=";
    const raw = `Error calling http://x?t=${encodeURIComponent(token)} with Token ${token}`;
    const cleaned = sanitizeSecrets(raw, token);
    expect(cleaned).not.toContain(token);
    expect(cleaned).not.toContain(encodeURIComponent(token));
    expect(cleaned).toContain("[REDACTED]");
  });
});
