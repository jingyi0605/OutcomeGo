import { describe, expect, test } from "bun:test";
import { CalDavAuth, parseBasic } from "../src/services/caldav-auth";

const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
const request = (authorization?: string) => new Request("https://calendar.example.test/caldav/", { method: "PROPFIND", headers: authorization ? { authorization } : {} });
const account = { id: "account-1", lastUsedAt: null } as never;
const accounts = (calls: string[] = []) => ({
  authenticate: async (username: string, password: string) => {
    calls.push(`${username}:${password}`);
    return username === "user" && password === "secret:with:colons" ? account : null;
  },
});
const start = new Date("2026-03-08T16:00:00Z");
const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);

describe("parseBasic", () => {
  test("splits at the first colon and rejects anything else", () => {
    expect(parseBasic(basic("user", "secret:with:colons"))).toEqual({ username: "user", password: "secret:with:colons" });
    expect(parseBasic(basic("", ""))).toEqual({ username: "", password: "" });
    expect(parseBasic(`basic ${Buffer.from("a:b").toString("base64")}`)).toEqual({ username: "a", password: "b" });
    for (const header of [null, "", "Bearer abc", "Basic", `Basic ${Buffer.from("nocolon").toString("base64")}`, "Basic !!!"]) expect(parseBasic(header)).toBeNull();
  });
});

describe("CalDavAuth", () => {
  test("asks for credentials without counting a missing header against anyone", async () => {
    const calls: string[] = [];
    const auth = new CalDavAuth(accounts(calls), { perAccount: 5, failuresPerAddress: 2, failuresPerUser: 2, windowMs: 60_000 });
    for (let index = 0; index < 5; index++) {
      const result = await auth.authenticate(request(), "1.1.1.1", start);
      expect("response" in result && result.response.status).toBe(401);
      expect("response" in result && result.response.headers.get("www-authenticate")).toContain("Basic");
    }
    expect(calls).toEqual([]);
    expect("account" in await auth.authenticate(request(basic("user", "secret:with:colons")), "1.1.1.1", start)).toBe(true);
  });

  test("answers an unknown user and a wrong password identically, then limits repeated failures", async () => {
    const auth = new CalDavAuth(accounts(), { perAccount: 5, failuresPerAddress: 3, failuresPerUser: 10, windowMs: 60_000 });
    const statuses: number[] = [];
    for (const credentials of [["nobody", "x"], ["user", "wrong"], ["user", "wrong"], ["user", "wrong"]]) {
      const result = await auth.authenticate(request(basic(credentials[0]!, credentials[1]!)), "2.2.2.2", start);
      statuses.push("response" in result ? result.response.status : 200);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    // Even the right password waits while the address is blocked, and a different address is unaffected.
    const blocked = await auth.authenticate(request(basic("user", "secret:with:colons")), "2.2.2.2", later(10));
    expect("response" in blocked && blocked.response.status).toBe(429);
    expect("response" in blocked && Number(blocked.response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect("account" in await auth.authenticate(request(basic("user", "secret:with:colons")), "3.3.3.3", later(10))).toBe(true);
    expect("account" in await auth.authenticate(request(basic("user", "secret:with:colons")), "2.2.2.2", later(61))).toBe(true);
  });

  test("limits failures per user name across addresses", async () => {
    const auth = new CalDavAuth(accounts(), { perAccount: 5, failuresPerAddress: 100, failuresPerUser: 2, windowMs: 60_000 });
    for (const address of ["a", "b"]) await auth.authenticate(request(basic("user", "bad")), address, start);
    const result = await auth.authenticate(request(basic("user", "secret:with:colons")), "c", start);
    expect("response" in result && result.response.status).toBe(429);
  });

  test("limits a logged-in account per window and frees it afterwards", async () => {
    const auth = new CalDavAuth(accounts(), { perAccount: 3, failuresPerAddress: 20, failuresPerUser: 10, windowMs: 60_000 });
    const get = (when: Date) => auth.authenticate(request(basic("user", "secret:with:colons")), "4.4.4.4", when);
    for (let index = 0; index < 3; index++) expect("account" in await get(start)).toBe(true);
    const over = await get(later(30));
    expect("response" in over && over.response.status).toBe(429);
    expect("response" in over && over.response.headers.get("retry-after")).toBe("30");
    expect("account" in await get(later(61))).toBe(true);
  });
});
