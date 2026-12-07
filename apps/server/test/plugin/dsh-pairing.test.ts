import { expect, mock, test } from "bun:test";
import { dshHostBase, pairDshHost, pairingWebhookUrl } from "../../src/services/plugin/dsh-pairing";

const login = { hostUrl: "https://host.example/lan/mcp", username: "owner", password: crypto.randomUUID() };
const fixtureSecret = crypto.randomUUID();
const webhook = "https://outcome.example/proxy/api/plugin-webhooks/account";

test("pairing preserves path prefixes and uses public or private HTTPS/HTTP rules", async () => {
  expect(dshHostBase(login.hostUrl)).toBe("https://host.example/lan");
  expect(() => dshHostBase("http://public.example")).toThrow();
  expect(await pairingWebhookUrl("account", "https://outcome.example/proxy/", "http://localhost:8787", login.hostUrl)).toBe(webhook);
});

test("pairing logs in once, saves credentials before testing, and closes the login session after failed delivery", async () => {
  const order: string[] = [];
  const save = mock(async (url: string, token: string, secret: string) => {
    order.push("save");
    expect([url, token, secret]).toEqual([login.hostUrl, "fixture-token", fixtureSecret]);
  });
  await expect(pairDshHost(login, webhook, save, async (url, init) => {
    expect(init.redirect).toBe("manual");
    expect(url.startsWith("https://host.example/lan/")).toBe(true);
    const path = url.split("/").at(-1)!;
    order.push(path);
    if (path === "login") {
      expect((init.body as URLSearchParams).get("password")).toBe(login.password);
      return new Response(null, { status: 303, headers: { "set-cookie": "session=fixture; HttpOnly" } });
    }
    expect(new Headers(init.headers).get("cookie")).toBe("session=fixture");
    if (path === "logout") return new Response(null, { status: 303 });
    const rpc = JSON.parse(String(init.body));
    expect(rpc.payload).toEqual(path === "pair-outcomego" ? { webhookUrl: webhook } : { id: "destination" });
    const value = path === "pair-outcomego"
      ? { token: "fixture-token", webhookSecret: fixtureSecret, destinationId: "destination" }
      : { ok: false };
    return Response.json({ rpcId: rpc.rpcId, result: { ok: true, value } });
  })).rejects.toThrow("webhook receiving server URL");
  expect(order).toEqual(["login", "pair-outcomego", "save", "webhook-test", "logout"]);
});

test("an invalid login never reaches provisioning or local persistence", async () => {
  const save = mock(async () => {});
  const send = mock(async () => new Response(null, { status: 401 }));
  await expect(pairDshHost(login, webhook, save, send)).rejects.toThrow("LAN username");
  expect(send).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});
