import { expect, test } from "bun:test";
import type { PluginWorkTracking } from "@outcomego/plugin-sdk";
import { isUnsupportedPollTool, parsePollResult } from "../../src/services/plugin/events";
import {
  matchesWorkCondition,
  parseWorkAgentIcons,
  parseWorkExclusions,
  parseWorkHistory,
  parseWorkList,
  parseWorkQuestions,
  parseWorkScope,
  readWorkPath,
  readWorkSummary,
} from "../../src/services/plugin/work-mapping";

const tracking = {
  scope: {
    tool: "workspace_list", itemsPath: "workspaces", idPath: "workspaceId", namePath: "name",
    hiddenWhen: { path: "hidden", equals: true },
  },
  list: {
    tool: "session_list", itemsPath: "sessions", idPath: "sessionId", workspacePath: "workspaceId",
    titlePath: "title", updatedAtPath: "updatedAt", actorPath: "agentId", agentTypePath: "adapterName",
    running: { path: "status", equals: "running" }, idle: { path: "status", equals: "idle" },
    waitingWhen: { path: "waiting", equals: true },
    skipWhen: [{ path: "origin", equals: "subagent" }, { path: "blank", equals: true }],
  },
  questions: {
    tool: "session_questions", idArg: "sessionId", itemsPath: "questions", refPath: "callId",
    openWhen: { path: "state", equals: "open" },
  },
  history: {
    tool: "session_history", idArg: "sessionId", limitArg: "limit", limit: 8,
    itemsPath: "messages", rolePath: "role", textPath: "text",
  },
} satisfies PluginWorkTracking;

const textResult = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

test("dot paths read only own data properties and canonical array indices", () => {
  const object = Object.assign(Object.create({ inherited: { text: "private" } }), {
    data: { questions: [{ text: "first" }], "0": false },
  });
  Object.defineProperty(object, "computed", { get: () => { throw new Error("read an accessor"); } });
  expect(readWorkPath(object, "data.questions.0.text")).toBe("first");
  expect(readWorkPath(object, "data.0")).toBe(false);
  for (const path of [
    "", "missing", "inherited.text", "constructor.prototype", "__proto__.inherited",
    "computed", "data..questions", "data.questions.00.text", "data.questions.-1",
    "data.questions.1", "data.questions.length", "data.questions.0.text.0",
  ]) expect(readWorkPath(object, path)).toBeUndefined();
  expect(matchesWorkCondition({ state: 1 }, { path: "state", equals: 1 })).toBe(true);
  expect(matchesWorkCondition({ state: "1" }, { path: "state", equals: 1 })).toBe(false);
  expect(matchesWorkCondition({}, { path: "state", equals: false })).toBe(false);
});

test("account exclusions split on commas or whitespace, deduplicate, and signal dropped IDs", () => {
  expect(parseWorkExclusions(" alpha, beta\n gamma\talpha ,, ")).toEqual({
    ids: new Set(["alpha", "beta", "gamma"]), truncated: false,
  });
  expect(parseWorkExclusions(null)).toEqual({ ids: new Set(), truncated: false });
  const ids = Array.from({ length: 49 }, (_, index) => `scope-${index}`);
  const longest = "x".repeat(200);
  expect(parseWorkExclusions(["x".repeat(201), ...ids, longest, "overflow"].join(","))).toEqual({
    ids: new Set([...ids, longest]), truncated: true,
  });
  expect(parseWorkExclusions([...ids, longest, longest].join(" ")).truncated).toBe(false);
  expect(parseWorkExclusions("x".repeat(201)).truncated).toBe(true);
});

test("scope follows the declared hidden flag and accounts for legacy and excluded workspaces", () => {
  const result = textResult({ workspaces: [
    { workspaceId: "visible", name: "Visible", hidden: false, sessionCount: 3 },
    { workspaceId: "old", name: "Legacy" },
    { workspaceId: "hidden", name: "Private", hidden: true },
    { workspaceId: "hidden", name: "Duplicate" },
    { workspaceId: "excluded", name: "Excluded" },
    { workspaceId: "unnamed" },
    { workspaceId: "   ", name: "Invalid" },
  ] });
  expect(parseWorkScope(result, tracking.scope, new Set(["excluded"]))).toEqual({
    scopes: new Map<string, string | null>([["visible", "Visible"], ["old", "Legacy"], ["unnamed", null]]),
    invalidItems: 1,
  });
  const { hiddenWhen: _hiddenWhen, ...legacyScope } = tracking.scope;
  expect(parseWorkScope(result, legacyScope).scopes.has("hidden")).toBe(true);
});

test("session rows normalize timestamps and keep only permitted, non-skipped rows", () => {
  const title = `<b>${"t".repeat(210)}</b>`;
  const row = { workspaceId: "allowed", status: "idle", updatedAt: 1_768_435_200_000 };
  const result = { structuredContent: { sessions: [
    { ...row, sessionId: "active", title, status: "running", waiting: true, agentId: "agent", adapterName: "Codex" },
    { ...row, sessionId: "idle", waiting: "true" },
    { ...row, sessionId: "unknown", status: "unrecognized", updatedAt: "2026-01-15T08:00:00+08:00" },
    { ...row, sessionId: "bad-time", updatedAt: Number.MAX_VALUE },
    { ...row, sessionId: "legacy", updatedAt: undefined },
    { ...row, sessionId: "child", origin: "subagent" },
    { ...row, sessionId: "blank", blank: true },
    { ...row, sessionId: "outside", workspaceId: "outside", title: "Private title" },
    { ...row, sessionId: "missing-workspace", workspaceId: null },
    { ...row, sessionId: 5, title: "Invalid row" },
    null,
  ] }, content: [{ type: "text", text: "ignored because structured content wins" }] };
  expect(parseWorkList(result, tracking.list, new Set(["allowed"]))).toEqual({
    items: [
      { externalId: "active", scopeId: "allowed", status: "running", waiting: true,
        title: title.slice(0, 200), actorLabel: "agent", agentType: "Codex", updatedAt: "2026-01-15T00:00:00.000Z" },
      { externalId: "idle", scopeId: "allowed", status: "idle", waiting: false,
        title: null, actorLabel: null, agentType: null, updatedAt: "2026-01-15T00:00:00.000Z" },
      { externalId: "unknown", scopeId: "allowed", status: "unknown", waiting: false,
        title: null, actorLabel: null, agentType: null, updatedAt: "2026-01-15T00:00:00.000Z" },
      { externalId: "bad-time", scopeId: "allowed", status: "idle", waiting: false,
        title: null, actorLabel: null, agentType: null, updatedAt: null },
      { externalId: "legacy", scopeId: "allowed", status: "idle", waiting: false,
        title: null, actorLabel: null, agentType: null, updatedAt: null },
    ],
    invalidItems: 3,
  });
  const { waitingWhen: _waitingWhen, ...legacyList } = tracking.list;
  expect(parseWorkList(result, legacyList, new Set(["allowed"])).items[0]?.waiting).toBe(false);
});

test("nested list mappings work with JSON text and filter before reading private display fields", () => {
  const list = {
    ...tracking.list, itemsPath: "body.0.entries", idPath: "key", workspacePath: "namespace.id",
    titlePath: "label", updatedAtPath: "time", running: { path: "active", equals: true },
  };
  const permitted = { key: "one", namespace: { id: "allowed" }, label: "One", time: 0, active: true };
  const privateRow = {
    key: "two", namespace: { id: "private" },
    get label() { throw new Error("read a title outside the scope"); },
  };
  const allowed = new Set(["allowed"]);
  const mapped = parseWorkList(textResult({ body: [{ entries: [permitted] }] }), list, allowed);
  expect(mapped.items[0]).toMatchObject({ externalId: "one", status: "running", updatedAt: "1970-01-01T00:00:00.000Z" });
  expect(parseWorkList({ structuredContent: { body: [{ entries: [permitted, privateRow] }] } }, list, allowed))
    .toEqual(mapped);
  expect(readWorkSummary({ details: [`<p>${"s".repeat(350)}</p>`] }, "details.0"))
    .toBe(`<p>${"s".repeat(297)}`);
  expect(readWorkSummary({ details: { text: 123 } }, "details.text")).toBeNull();
});

test("question reconciliation returns only open refs and counts invalid rows", () => {
  expect(parseWorkQuestions({ structuredContent: { questions: [
    { state: "open", callId: "first" }, { state: "closed", callId: "closed" },
    { state: "open", callId: "first" }, { state: "open", callId: "second" },
    { state: "open", callId: " " }, 7,
  ] } }, tracking.questions)).toEqual({ openCallIds: ["first", "second"], invalidItems: 2 });
  expect(parseWorkQuestions(textResult({ questions: [] }), tracking.questions)).toEqual({
    openCallIds: [], invalidItems: 0,
  });
});

test("malformed work envelopes are distinct from empty arrays and never expose remote error text", () => {
  expect(() => parseWorkScope({ structuredContent: { workspaces: {} } }, tracking.scope))
    .toThrow("MCP work scope result did not contain a list");
  expect(() => parseWorkList({ content: [{ type: "text", text: "untrusted output" }] }, tracking.list, new Set()))
    .toThrow("The MCP tool returned unreadable output");
  const error = { isError: true, content: [{ type: "text", text: "remote diagnostic text" }] };
  expect(() => parseWorkQuestions(error, tracking.questions)).toThrow(/^The MCP tool failed$/);
  try {
    parseWorkScope({ ...error, content: [{ type: "text", text: "unknown tool with remote details" }] }, tracking.scope);
    throw new Error("expected an unsupported-tool error");
  } catch (failure) {
    expect(isUnsupportedPollTool(failure)).toBe(true);
    expect((failure as Error).message).toBe("Unknown tool");
  }
});

test("event polling still requires events and preserves its MCP error and cursor behavior", () => {
  expect(parsePollResult({ content: [
    { type: "text", text: '{"events": [1],' }, { type: "image", text: "ignored" },
    { type: "text", text: '"cursor": false}' },
  ] })).toEqual({ events: [1], cursor: false });
  expect(parsePollResult({ structuredContent: { events: [] }, ...textResult({ events: [1] }) }))
    .toEqual({ events: [], cursor: null });
  expect(() => parsePollResult({ structuredContent: null, ...textResult({ events: [] }) }))
    .toThrow("The event poll returned no events list");
  expect(() => parsePollResult({ isError: true, structuredContent: { events: [] } }))
    .toThrow("The event poll failed");
  expect(() => parsePollResult({ isError: true, content: [{ type: "text", text: "x".repeat(501) }] }))
    .toThrow(new RegExp(`^${"x".repeat(500)}$`));
  expect(() => parsePollResult({})).toThrow("The event poll returned unreadable output");
});

test("history parser extracts bounded plain-text conversation context and keeps opener when truncated", () => {
  expect(parseWorkHistory(textResult({
    messages: [
      { role: "user", text: "   \n  " },
      { role: "user", text: "Help me refactor the DSH-WEB sync pipeline.\nPlease keep tests green." },
      { role: "assistant", text: "I am updating work-sync.ts now." },
      7,
    ],
  }), tracking.history!)).toEqual({
    context: "user: Help me refactor the DSH-WEB sync pipeline. Please keep tests green.\nassistant: I am updating work-sync.ts now.",
    invalidItems: 1,
  });

  const longMessages = Array.from({ length: 10 }, (_, idx) => ({
    role: idx % 2 === 0 ? "user" : "assistant",
    text: `Turn ${idx}: ${"x".repeat(220)}`,
  }));
  const bounded = parseWorkHistory(textResult({ messages: longMessages }), tracking.history!);
  expect(bounded.context).toContain("user: Turn 0:");
  expect(bounded.context).toContain("assistant: Turn 9:");
  expect(bounded.context!.length).toBeLessThanOrEqual(1200);
  expect(parseWorkHistory(textResult({ messages: [] }), tracking.history!)).toEqual({ context: null, invalidItems: 0 });
});

test("agent logos keep only bounded base64 image data URLs", () => {
  const png = "data:image/png;base64,aWNvbg==";
  const icons = parseWorkAgentIcons({ nested: { icons: {
    custom: { url: png, monochrome: "yes", extra: true },
    mono: { url: "data:image/svg+xml;base64,PHN2Zy8+", monochrome: true },
    remote: { url: "https://example.com/logo.png" },
    html: { url: "data:text/html;base64,PGI+" },
    breakout: { url: `${png}") , url("https://example.com` },
    huge: { url: `data:image/png;base64,${"A".repeat(180_000)}` },
    bare: png,
    empty: null,
  } } }, "nested.icons");
  expect(Object.fromEntries(icons)).toEqual({
    custom: { url: png },
    mono: { url: "data:image/svg+xml;base64,PHN2Zy8+", monochrome: true },
  });
  for (const value of [undefined, {}, { nested: { icons: [] } }, { nested: { icons: "none" } }]) {
    expect(parseWorkAgentIcons(value, "nested.icons").size).toBe(0);
  }
});
