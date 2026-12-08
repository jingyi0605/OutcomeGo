import { describe, expect, test } from "bun:test";
import {
  CodexHostClient,
  CodexHostError,
  formatToolError,
  isPlainHttpAllowedHost,
  normalizeCodexHostBaseUrl,
  parseCodexHostLoginLink,
  parseDelimitedList,
  resolveCodexHostConfig,
  sanitizeSecrets,
} from "../client";
import { resolveThreadRef } from "../thread-ref";

describe("normalizeCodexHostBaseUrl", () => {
  test("accepts localhost, loopback, RFC1918, Tailscale HTTP, and HTTPS, and strips /mcp and trailing slashes", () => {
    expect(normalizeCodexHostBaseUrl("http://127.0.0.1:4398/")).toBe("http://127.0.0.1:4398");
    expect(normalizeCodexHostBaseUrl("  http://127.0.0.1:4398/mcp/  ")).toBe("http://127.0.0.1:4398");
    expect(normalizeCodexHostBaseUrl("http://localhost:4398/mcp")).toBe("http://localhost:4398");
    expect(normalizeCodexHostBaseUrl("http://[::1]:4398/mcp/")).toBe("http://[::1]:4398");
    expect(normalizeCodexHostBaseUrl("http://192.168.10.20:4398/mcp")).toBe("http://192.168.10.20:4398");
    expect(normalizeCodexHostBaseUrl("http://10.0.0.5:4398/")).toBe("http://10.0.0.5:4398");
    expect(normalizeCodexHostBaseUrl("http://172.16.5.4:4398")).toBe("http://172.16.5.4:4398");
    expect(normalizeCodexHostBaseUrl("http://100.64.0.12:4398/mcp/")).toBe("http://100.64.0.12:4398");
    expect(normalizeCodexHostBaseUrl("http://100.127.255.1:4398")).toBe("http://100.127.255.1:4398");
    expect(normalizeCodexHostBaseUrl("https://codexhost.example.ts.net/subpath/mcp/")).toBe(
      "https://codexhost.example.ts.net/subpath"
    );
  });

  test("rejects missing, placeholder, embedded credentials, query/hash, non-http schemes, and public plain HTTP", () => {
    expect(() => normalizeCodexHostBaseUrl(undefined)).toThrow(CodexHostError);
    expect(() => normalizeCodexHostBaseUrl("${CODEXHOST_BASE_URL}")).toThrow(CodexHostError);
    expect(() => normalizeCodexHostBaseUrl("ftp://127.0.0.1:4398")).toThrow(/Unsupported protocol/);
    expect(() => normalizeCodexHostBaseUrl("file:///tmp/codexhost")).toThrow(/Unsupported protocol/);
    expect(() => normalizeCodexHostBaseUrl("http://user:pass@127.0.0.1:4398")).toThrow(/embedded/);
    expect(() => normalizeCodexHostBaseUrl("http://127.0.0.1:4398/?token=1")).toThrow(/query parameters/);
    expect(() => normalizeCodexHostBaseUrl("http://127.0.0.1:4398/#frag")).toThrow(/fragments/);
    expect(() => normalizeCodexHostBaseUrl("not-a-url")).toThrow(/Invalid CODEXHOST_BASE_URL/);

    // Public hosts must use HTTPS
    expect(() => normalizeCodexHostBaseUrl("http://codexhost.example.com:4398")).toThrow(/https:\/\//);
    expect(() => normalizeCodexHostBaseUrl("http://8.8.8.8:4398")).toThrow(/https:\/\//);
    expect(() => normalizeCodexHostBaseUrl("http://100.128.0.1:4398")).toThrow(/https:\/\//);
    expect(() => normalizeCodexHostBaseUrl("http://172.32.0.1:4398")).toThrow(/https:\/\//);
    expect(isPlainHttpAllowedHost("172.31.255.255")).toBe(true);
    expect(isPlainHttpAllowedHost("172.32.0.1")).toBe(false);
  });
});

describe("resolveCodexHostConfig and parseDelimitedList", () => {
  test("defaults trackedPathPrefixes to ['/'] when empty or unset placeholder", () => {
    const cfg = resolveCodexHostConfig({
      CODEXHOST_BASE_URL: "http://127.0.0.1:4398/mcp",
      CODEXHOST_CLIENT_TOKEN: "chc_test_token_123",
      TRACKED_PATH_PREFIXES: "${TRACKED_PATH_PREFIXES}",
      EXCLUDED_WORKSPACES: "",
    });
    expect(cfg).toEqual({
      mode: "external-client",
      baseUrl: "http://127.0.0.1:4398",
      token: "chc_test_token_123",
      trackedPathPrefixes: ["/"],
      excludedWorkspaces: [],
    });
  });

  test("parses CODEXHOST_LOGIN_LINK into remote-web mode (LAN, Tailscale, Relay HTTPS)", () => {
    expect(parseCodexHostLoginLink("http://10.255.0.83:4400/#token=web_tok_lan")).toEqual({
      baseUrl: "http://10.255.0.83:4400",
      token: "web_tok_lan",
    });
    expect(parseCodexHostLoginLink("https://my-mac.relay.codexhost.ai/#foo=1&token=web_tok_relay")).toEqual({
      baseUrl: "https://my-mac.relay.codexhost.ai",
      token: "web_tok_relay",
    });

    const cfg = resolveCodexHostConfig({
      CODEXHOST_LOGIN_LINK: "https://my-mac.relay.codexhost.ai/#token=secret_access_123",
    });
    expect(cfg.mode).toBe("remote-web");
    expect(cfg.baseUrl).toBe("https://my-mac.relay.codexhost.ai");
    expect(cfg.token).toBe("secret_access_123");

    // External Client token inside CODEXHOST_LOGIN_LINK auto-switches to external-client mode
    const chcLinkCfg = resolveCodexHostConfig({
      CODEXHOST_LOGIN_LINK: "http://127.0.0.1:4398/mcp/#token=chc_ext_link_789",
    });
    expect(chcLinkCfg.mode).toBe("external-client");
    expect(chcLinkCfg.baseUrl).toBe("http://127.0.0.1:4398");
    expect(chcLinkCfg.token).toBe("chc_ext_link_789");

    // Forgiving fallback: pasting login link into CODEXHOST_BASE_URL directly
    const fallbackCfg = resolveCodexHostConfig({
      CODEXHOST_BASE_URL: "http://10.255.0.83:4400/#token=pasted_in_url_456",
    });
    expect(fallbackCfg.mode).toBe("remote-web");
    expect(fallbackCfg.baseUrl).toBe("http://10.255.0.83:4400");
    expect(fallbackCfg.token).toBe("pasted_in_url_456");

    // Separate base URL + non-chc_ token infers remote-web mode
    const separateWebCfg = resolveCodexHostConfig({
      CODEXHOST_BASE_URL: "https://my-mac.relay.codexhost.ai",
      CODEXHOST_CLIENT_TOKEN: "plain_web_access_token_xyz",
    });
    expect(separateWebCfg.mode).toBe("remote-web");

    expect(() => parseCodexHostLoginLink("http://public.example.com/#token=abc")).toThrow(/https:\/\//);
    expect(() => parseCodexHostLoginLink("https://my-mac.relay.codexhost.ai/")).toThrow(/#token=/);
    expect(() => parseCodexHostLoginLink("not-a-url")).toThrow(/Invalid CODEXHOST_LOGIN_LINK/);
  });

  test("splits TRACKED_PATH_PREFIXES and EXCLUDED_WORKSPACES by comma or newline preserving spaces inside paths", () => {
    expect(parseDelimitedList("/Users/a/My Repo, /Users/a/work\n/srv/code")).toEqual([
      "/Users/a/My Repo",
      "/Users/a/work",
      "/srv/code",
    ]);
  });

  test("rejects missing or un-substituted token", () => {
    expect(() =>
      resolveCodexHostConfig({
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
        CODEXHOST_CLIENT_TOKEN: "${CODEXHOST_CLIENT_TOKEN}",
      })
    ).toThrow(/CODEXHOST_CLIENT_TOKEN/);
  });
});

describe("CodexHostClient", () => {
  test("sends Bearer Authorization header and posts JSON to /v1/*", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    const client = new CodexHostClient({
      env: {
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398/mcp/",
        CODEXHOST_CLIENT_TOKEN: "chc_secret_abc",
      },
      fetcher: async (input, init) => {
        seenUrl = String(input);
        seenAuth = (init?.headers as Record<string, string>).Authorization ?? "";
        seenBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ hostId: "local", version: "1.0.0" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const info = await client.post<{ hostId: string }>("/v1/host/info", { refresh: true });
    expect(info.hostId).toBe("local");
    expect(seenUrl).toBe("http://127.0.0.1:4398/v1/host/info");
    expect(seenAuth).toBe("Bearer chc_secret_abc");
    expect(seenBody).toBe('{"refresh":true}');
  });

  test("preserves upstream error code, message, and details while redacting token everywhere", async () => {
    const token = "chc_super_secret+token/123";
    const client = new CodexHostClient({
      env: {
        CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
        CODEXHOST_CLIENT_TOKEN: token,
      },
      fetcher: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "THREAD_BUSY",
              message: `Busy with Authorization: Bearer ${token}`,
              details: { hint: `retry without ${encodeURIComponent(token)}` },
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        ),
    });

    try {
      await client.post("/v1/thread/send", { threadId: "t1", message: "hi" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CodexHostError);
      const err = error as CodexHostError;
      expect(err.code).toBe("THREAD_BUSY");
      const formatted = formatToolError(err, token);
      expect(formatted).not.toContain(token);
      expect(formatted).not.toContain(encodeURIComponent(token));
      const parsed = JSON.parse(formatted);
      expect(parsed.error.code).toBe("THREAD_BUSY");
      expect(parsed.error.message).toContain("[REDACTED]");
      expect(parsed.error.details.hint).toContain("[REDACTED]");
    }
  });

  test("maps 401 and 403 to UNAUTHORIZED and FORBIDDEN", async () => {
    for (const [status, expectedCode] of [
      [401, "UNAUTHORIZED"],
      [403, "FORBIDDEN"],
    ] as const) {
      const client = new CodexHostClient({
        env: {
          CODEXHOST_BASE_URL: "http://127.0.0.1:4398",
          CODEXHOST_CLIENT_TOKEN: "chc_tok",
        },
        fetcher: async () => new Response("Denied", { status }),
      });
      try {
        await client.post("/v1/host/list", {});
        expect.unreachable();
      } catch (error) {
        expect((error as CodexHostError).code).toBe(expectedCode);
      }
    }
  });

  test("handles timeout as TIMEOUT_ERROR and external AbortSignal as NETWORK_ERROR", async () => {
    const timeoutClient = new CodexHostClient({
      env: { CODEXHOST_BASE_URL: "http://127.0.0.1:4398", CODEXHOST_CLIENT_TOKEN: "chc_tok" },
      requestTimeoutMs: 20,
      fetcher: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });

    try {
      await timeoutClient.post("/v1/host/info", {});
      expect.unreachable();
    } catch (error) {
      expect((error as CodexHostError).code).toBe("TIMEOUT_ERROR");
    }

    const controller = new AbortController();
    controller.abort();
    try {
      await timeoutClient.post("/v1/host/info", {}, { signal: controller.signal });
      expect.unreachable();
    } catch (error) {
      expect((error as CodexHostError).code).toBe("NETWORK_ERROR");
      expect((error as CodexHostError).message).toContain("cancelled");
    }
  });

  test("sanitizeSecrets removes raw, URL-encoded, Bearer-header, and #token= fragment tokens", () => {
    const token = "chc_tok+special/val";
    const raw = `Authorization: Bearer ${token} url=${encodeURIComponent(token)} link=https://a.test/#token=frag_secret_99 raw=${token}`;
    const cleaned = sanitizeSecrets(raw, token);
    expect(cleaned).not.toContain(token);
    expect(cleaned).not.toContain(encodeURIComponent(token));
    expect(cleaned).not.toContain("frag_secret_99");
    expect(cleaned).toContain("[REDACTED]");
  });

  test("peerDelegation, chRpc, and workspaceFilesRpc unwrap results and redact secrets on error", async () => {
    const calls: Array<{ url: string; method: string; body: unknown; auth: string }> = [];
    const client = new CodexHostClient({
      loginLink: "https://mac.relay.example/#token=web_secret_tok_77",
      fetcher: async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({
          url,
          method: init?.method ?? "GET",
          body,
          auth: new Headers(init?.headers).get("Authorization") ?? "",
        });
        if (url.endsWith("/api/peer/v1/delegation")) {
          if ((body as { operation?: string }).operation === "cancel") {
            return new Response(
              JSON.stringify({
                ok: false,
                error: { code: "NOT_FOUND", message: "missing with web_secret_tok_77" },
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(JSON.stringify({ ok: true, value: { harnesses: [{ id: "codex" }] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/ch/v1/rpc")) {
          return new Response(JSON.stringify({ result: { rooms: [{ id: "r1" }] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/peer/v1/workspace-files/rpc")) {
          return new Response(
            JSON.stringify({
              type: "server-response",
              rpcId: (body as { rpcId?: string }).rpcId,
              result: { ok: true, value: { path: "README.md", text: "hello" } },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    expect(client.getMode()).toBe("remote-web");
    expect(await client.peerDelegation<Record<string, unknown>>("listHarnesses", {})).toEqual({
      harnesses: [{ id: "codex" }],
    });
    expect(await client.chRpc<Record<string, unknown>>("codexhost/groups/list", {})).toEqual({
      rooms: [{ id: "r1" }],
    });
    expect(
      await client.workspaceFilesRpc<Record<string, unknown>>("workspaceFiles/read", "thr_1", {
        path: "README.md",
      })
    ).toEqual({
      path: "README.md",
      text: "hello",
    });

    expect(calls[0]?.auth).toBe("Bearer web_secret_tok_77");
    expect((calls[0]?.body as { hopCount?: number }).hopCount).toBe(1);

    try {
      await client.peerDelegation("cancel", { threadId: "thr_missing" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CodexHostError);
      expect((error as CodexHostError).code).toBe("NOT_FOUND");
      expect((error as CodexHostError).message).not.toContain("web_secret_tok_77");
      expect((error as CodexHostError).message).toContain("[REDACTED]");
    }
  });
});

describe("resolveThreadRef", () => {
  test("parses raw threadId, codex://threads/<id>, and thread://<id>?hostId=...", () => {
    expect(resolveThreadRef("thr_123")).toEqual({ threadId: "thr_123" });
    expect(resolveThreadRef("thr_123", "remote-peer:mac")).toEqual({
      threadId: "thr_123",
      hostId: "remote-peer:mac",
    });
    expect(resolveThreadRef("codex://threads/thr_abc")).toEqual({ threadId: "thr_abc" });
    expect(resolveThreadRef("thread://thr_xyz?hostId=remote-peer%3Amac1")).toEqual({
      threadId: "thr_xyz",
      hostId: "remote-peer:mac1",
    });
    expect(resolveThreadRef("thread://thr_xyz?hostId=remote-peer%3Amac1", "remote-peer:mac1")).toEqual({
      threadId: "thr_xyz",
      hostId: "remote-peer:mac1",
    });
  });

  test("rejects conflicting hostId between URI and explicit parameter with INVALID_ARGUMENT", () => {
    try {
      resolveThreadRef("thread://thr_xyz?hostId=remote-peer%3Aa", "remote-peer:b");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CodexHostError);
      expect((error as CodexHostError).code).toBe("INVALID_ARGUMENT");
    }
  });

  test("rejects malformed thread URIs and empty input", () => {
    expect(() => resolveThreadRef("")).toThrow(CodexHostError);
    expect(() => resolveThreadRef("codex://other/thr_1")).toThrow(/INVALID_ARGUMENT|codex/);
    expect(() => resolveThreadRef("codex://threads/")).toThrow(CodexHostError);
    expect(() => resolveThreadRef("thread://?hostId=local")).toThrow(CodexHostError);
  });
});
