import { createSocket } from "node:dgram";
import { EventEmitter } from "node:events";
import { isIP } from "node:net";
import { ApiError } from "@outcomego/contracts";
import { validateMcpUrl } from "@outcomego/plugin-sdk";
import { isLoopbackAddress } from "../../api-auth";
import { pluginWebhookBaseUrlView, workWebhookPath } from "./work-webhook-url";

type Login = { hostUrl: string; username: string; password: string };

export function dshHostBase(input: string) {
  try {
    const url = new URL(validateMcpUrl(input));
    if (url.search || url.hash) throw new Error();
    return url.href.replace(/\/+$/, "").replace(/\/mcp$/, "");
  } catch {
    throw new ApiError(400, "invalid_dsh_host", "Enter the LAN login address. Use HTTPS for public hosts.");
  }
}

/** Use the interface the OS would use to reach this Host. No datagram is sent. */
export async function pairingWebhookUrl(id: string, configured: string | null, publicUrl: string, host: string) {
  const base = pluginWebhookBaseUrlView(configured ?? publicUrl).baseUrl;
  if (!base) throw new ApiError(400, "missing_webhook_base", "Set the webhook receiving server URL first.");
  const url = new URL(base);
  const loopback = (name: string) => name === "localhost" || isLoopbackAddress(name.replace(/^\[|\]$/g, ""));
  const remote = new URL(host).hostname.replace(/^\[|\]$/g, "");
  if (!configured && loopback(url.hostname) && !loopback(remote)) {
    const socket = createSocket(isIP(remote) === 6 ? "udp6" : "udp4");
    try {
      const local = await new Promise<string>((resolve, reject) => {
        EventEmitter.prototype.once.call(socket, "error", reject);
        socket.connect(9, remote, () => resolve(socket.address().address));
      });
      url.hostname = isIP(local) === 6 ? `[${local}]` : local;
    } catch {
      throw new ApiError(400, "missing_webhook_base", "Set the webhook receiving server URL first.");
    } finally {
      socket.close();
    }
  }
  return url.href.replace(/\/+$/, "") + workWebhookPath(id);
}

export async function pairDshHost(
  login: Login, webhookUrl: string,
  saveAndConnect: (mcpUrl: string, token: string, secret: string) => Promise<void>,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const base = dshHostBase(login.hostUrl);
  const post = async (path: string, init: RequestInit) => {
    try {
      return await send(base + path, { ...init, method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ApiError(502, "dsh_unreachable", "Could not reach the DSH Host. Check its LAN address.");
    }
  };
  const response = await post("/__codingns/login", { body: new URLSearchParams({ username: login.username, password: login.password }) });
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  await response.body?.cancel();
  if (response.status === 429) throw new ApiError(429, "dsh_login_limited", "DSH login is rate limited. Try again later.");
  if (response.status !== 303 || !cookie)
    throw new ApiError(400, "dsh_login_failed", "Check the LAN username, password, and Host login protection.");
  const rpc = async (action: string, payload: Record<string, string>) => {
    const method = "workspaceMcp/" + action;
    const rpcId = crypto.randomUUID();
    const reply = await post("/codingns/" + method, {
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", method, rpcId, payload }),
    });
    const envelope = await reply.json().catch(() => null);
    if (!reply.ok || envelope?.rpcId !== rpcId || envelope?.result?.ok !== true) {
      if (reply.status === 404 || envelope?.result?.error?.code === "CODINGNS_RPC_NOT_FOUND")
        throw new ApiError(409, "dsh_pairing_unsupported", "Update the DSH Host to a version with OutcomeGo pairing, or use manual setup.");
      throw new ApiError(502, "dsh_pairing_failed", "Host setup failed. Check owner access and Workspace MCP settings.");
    }
    return envelope.result.value;
  };
  try {
    const pair = await rpc("pair-outcomego", { webhookUrl });
    if (![pair?.token, pair?.webhookSecret, pair?.destinationId].every(value => typeof value === "string" && value.length > 0))
      throw new ApiError(502, "invalid_dsh_pairing", "The DSH Host returned incomplete pairing settings.");
    await saveAndConnect(base + "/mcp", pair.token, pair.webhookSecret);
    const test = await rpc("webhook-test", { id: pair.destinationId });
    if (test?.ok !== true) throw new ApiError(502, "dsh_webhook_test_failed", "MCP connected. Check the webhook receiving server URL and run setup again.");
  } finally {
    await post("/__codingns/logout", { headers: { cookie } }).then(r => r.body?.cancel()).catch(() => {});
  }
}
