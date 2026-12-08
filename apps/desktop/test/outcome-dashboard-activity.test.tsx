import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { ActivityItem, PluginWorkActivityItem } from "@outcomego/contracts/task-overview";
import type { OutcomeSummary } from "@outcomego/contracts/outcomes";
import type { OutcomeClient } from "../src/renderer/client/outcome-api";

// Specs/004.10 task 4.3 (requirements A1.5 to A1.8, A9): the activity area on the dashboard, beside the two goal lanes.
// The clients are replaced, so no request leaves the test. Fixtures are scenario-neutral placeholders.
const dom = parseHTML("<!doctype html><html><body></body></html>");
const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | undefined;
let host: HTMLElement;

beforeAll(async () => {
  for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "localStorage", "navigator"])
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const storage = new Map<string, string>();
  Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) } });
  Object.defineProperty(dom.window, "navigator", { configurable: true, value: { language: "en" } });
  Object.defineProperty(dom.window, "location", { configurable: true, value: { href: "http://127.0.0.1:5173/" } });
  Object.assign(dom.document, { oninput: null, visibilityState: "visible" });
  // The refresh button measures itself and reads the reduced-motion preference; this DOM stand-in has neither.
  Object.assign(dom.window.HTMLElement.prototype, { getClientRects: () => [] });
  Object.assign(dom.window, {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }),
  });
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
    Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
  })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  ({ createRoot } = await import("react-dom/client"));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});
afterAll(() => {
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

let counter = 0;
const activity = (overrides: Partial<ActivityItem> = {}): ActivityItem => {
  counter += 1;
  return {
    id: `request:${counter}`, type: "request", botId: "bot-a", title: `Activity ${counter}`, state: "in_progress", reason: null, doing: null,
    progress: null, lastActivityAt: new Date(2026, 10, 25, 12, counter).toISOString(), nextCheckAt: null, needsOwner: false,
    link: { type: "channel", id: `channel-${counter}` }, ...overrides,
  };
};
const goal = (status: OutcomeSummary["status"], title: string): OutcomeSummary =>
  ({ id: `goal-${title}`, title, status, botId: "bot-a", currentRevision: 1, updatedAt: "2026-11-25T10:00:00.000Z", prereviewStatus: null } as unknown as OutcomeSummary);

interface Options {
  items?: ActivityItem[];
  goals?: OutcomeSummary[];
  /** Replaces the activity call; omit it altogether to model a server that has no such call. */
  activity?: ((query?: { includeAll?: boolean }) => Promise<unknown>) | null;
  stopRequest?: (id: string) => Promise<{ stopped: true; requestRunId: string }>;
  foldedPluginWork?: OutcomeClient["foldedPluginWork"];
  cardMaxItems?: number;
}
async function mount(options: Options = {}) {
  const { OutcomeDashboard } = await import("../src/renderer/components/outcomego/outcomes/dashboard/outcome-dashboard");
  const { I18nProvider } = await import("../src/renderer/lib/i18n");
  const calls: Array<{ includeAll?: boolean } | undefined> = [];
  const opened = { outcome: [] as string[], channel: [] as string[], steps: 0, goals: 0 };
  const outcomes = {
    list: async () => ({ items: options.goals ?? [], nextCursor: null }),
    ...(options.activity === null
      ? {}
      : { activity: options.activity ?? (async (query?: { includeAll?: boolean }) => (calls.push(query), { items: options.items ?? [], truncated: false })) }),
    ...(options.stopRequest ? { stopRequest: options.stopRequest } : {}),
    ...(options.foldedPluginWork ? { foldedPluginWork: options.foldedPluginWork } : {}),
  };
  const inbox = { list: async () => ({ items: [], nextCursor: null }), decision: async () => null, resolve: async () => null };
  host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(I18nProvider, {
        children: createElement(OutcomeDashboard as never, {
          outcomes, inbox, bots: [{ id: "bot-a", name: "Alpha" }, { id: "bot-b", name: "Beta" }],
          onSelectOutcome: (id: string) => opened.outcome.push(id), onSelectStep: () => undefined,
          onShowSteps: () => { opened.steps += 1; },
          onShowGoals: () => { opened.goals += 1; }, onCreateGoal: () => undefined, onCreateIdea: () => undefined,
          onOpenChannel: (id: string) => opened.channel.push(id),
          ...(options.cardMaxItems !== undefined
            ? { activityPolicy: { cardMaxItems: options.cardMaxItems } }
            : {}),
        }),
      })
    )
  );
  // The dashboard loads its data after it mounts.
  await act(async () => void (await Promise.resolve()));
  return { calls, opened };
}
const text = () => host.textContent ?? "";
const section = (name: string) => host.querySelector(`section[aria-label="${name}"]`);
const click = (el: Element) => act(async () => void el.dispatchEvent(new dom.window.Event("click", { bubbles: true })));

const pluginSession = (id: string, overrides: Partial<PluginWorkActivityItem> = {}): PluginWorkActivityItem => ({
  id: `plugin_work:${id}`, plugin: "dsh-web", account: "local", workspaceId: "workspace", workspaceName: "Workbench",
  title: id, summary: null, display: "working", attention: null, origin: "external", needsOwner: false,
  lastActivityAt: "2026-11-25T10:00:00.000Z", syncedAt: "2026-11-25T11:00:00.000Z", ...overrides,
});

describe("plugin work in activity", () => {
  for (const cardMaxItems of [1, 10]) {
    test(`groups sessions by workspace and keeps needs-me sessions out (card limit ${cardMaxItems})`, async () => {
      const primary = pluginSession("<strong>Session title</strong>", { summary: "<img src=x> **Plain summary**" });
      await mount({ cardMaxItems, activity: async () => ({ items: [], pluginWork: [
        primary, pluginSession("Second session"), pluginSession("Separate workspace", { workspaceId: "other", workspaceName: "" }),
        pluginSession("Already in the queue", { needsOwner: true }), pluginSession("Done session", { display: "ended" }),
      ] }) });
      const active = section("In progress")!;
      const groups = [...active.querySelectorAll("[data-plugin-activity-group]")];
      expect(groups).toHaveLength(2);
      expect(groups[0]!.textContent).toContain("DSH-WEB · Workbench");
      expect(groups[0]!.textContent).toContain("Second session");
      expect(groups[0]!.textContent).toContain("<strong>Session title</strong>");
      expect(groups[0]!.textContent).toContain("<img src=x> **Plain summary**");
      expect(groups[0]!.textContent).toContain("From DSH-WEB");
      expect(groups[0]!.querySelector("img, strong")).toBeNull();
      expect([...groups[0]!.querySelectorAll("time")].map((node) => node.getAttribute("datetime") ?? node.getAttribute("dateTime"))).toContain(primary.syncedAt!);
      expect(groups[0]!.querySelector('[data-animated="true"]')).not.toBeNull();
      expect(groups[1]!.textContent).toContain("DSH-WEB · other");
      expect(active.textContent).not.toContain("Already in the queue");
      expect(active.textContent).not.toContain("Done session");
      const recent = section("Recently completed")!;
      await click(recent.querySelector('button[aria-expanded="false"]')!);
      expect(recent.textContent).toContain("Done session");
    });

    test(`shows agentType pill and summarized digest title in card and table modes (card limit ${cardMaxItems})`, async () => {
      await mount({
        cardMaxItems,
        activity: async () => ({
          items: [],
          pluginWork: [
            pluginSession("目前本项目的bot机器人对话都", {
              agentType: "Codex",
              digest: { title: "优化 DSH 会话标题与标签", brief: "正在修改工作流与卡片样式" },
            }),
            pluginSession("Second session", { agentType: "DSH" }),
          ],
        }),
      });
      const active = section("In progress")!;
      await import("../src/renderer/components/outcomego/outcomes/dashboard/plugin-agent-badge");
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
      const card = active.querySelector('[data-plugin-activity="plugin_work:目前本项目的bot机器人对话都"]')!;
      expect(card.textContent).toContain("Codex");
      expect(card.textContent).toContain("优化 DSH 会话标题与标签");
      expect(card.textContent).toContain("正在修改工作流与卡片样式");
      expect(card.querySelector('[data-plugin-agent="Codex"]')?.textContent).toBe("Codex");
      expect(card.querySelector('[data-agent-icon="codex"]')).not.toBeNull();
      expect(card.querySelector('[title*="目前本项目的bot机器人对话都"]')).not.toBeNull();

      const dshCard = active.querySelector('[data-plugin-activity="plugin_work:Second session"]')!;
      expect(dshCard.querySelector('[data-agent-icon="dsh"]')).not.toBeNull();
    });
  }

  test("resolves Kimi CLI display name to the kimi brand icon", async () => {
    await mount({
      activity: async () => ({
        items: [],
        pluginWork: [pluginSession("Kimi task", { agentType: "Kimi CLI" })],
      }),
    });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    const kimiCard = section("In progress")!.querySelector('[data-plugin-activity="plugin_work:Kimi task"]')!;
    expect(kimiCard.querySelector('[data-agent-icon="kimi"]')).not.toBeNull();
  });

  test("prefers the logo its own account reported and falls back to the bundled icon", async () => {
    const png = "data:image/png;base64,aWNvbg==";
    const svg = "data:image/svg+xml;base64,PHN2Zy8+";
    const summary = { total: 1, working: 1, waitingOwner: 0, failed: 0, completed: 0 };
    await mount({
      activity: async () => ({
        items: [activity({ id: "request:with-logo", title: "Request with sessions", foldedWork: summary })],
        pluginWork: [
          pluginSession("Custom", { agentType: "my-harness" }),
          pluginSession("Overridden", { agentType: "claude-code" }),
          pluginSession("Single colour", { agentType: "pi" }),
          pluginSession("Not reported", { agentType: "codex" }),
          pluginSession("Other account", { agentType: "my-harness", account: "other-account" }),
        ],
        pluginWorkSync: [{ plugin: "dsh-web", account: "local", syncedAt: null, stale: false, webhook: true,
          agentIcons: { "my-harness": { url: png }, "claude-code": { url: png }, pi: { url: svg, monochrome: true } } }],
      }),
      foldedPluginWork: async () => ({ items: [pluginSession("Folded", { agentType: "my-harness", origin: "bot" })] }),
    });
    await import("../src/renderer/components/outcomego/outcomes/dashboard/plugin-agent-badge");
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    const icon = (title: string) => section("In progress")!
      .querySelector(`[data-plugin-activity="plugin_work:${title}"] [data-agent-icon]`)!;

    expect(icon("Custom").getAttribute("src")).toBe(png);
    expect(icon("Overridden").getAttribute("src")).toBe(png);
    expect(icon("Single colour").tagName).toBe("SPAN");
    expect(icon("Single colour").getAttribute("data-agent-icon")).toBe("plugin");
    expect(icon("Not reported").getAttribute("data-agent-icon")).toBe("codex");
    expect(icon("Other account").getAttribute("data-agent-icon")).toBe("fallback");

    await click(section("In progress")!.querySelector('[data-folded-plugin-work="request:with-logo"] button')!);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    expect(icon("Folded").getAttribute("src")).toBe(png);
  });

  test("PluginAgentBadge collapses to icon-only when container width is insufficient", async () => {
    const { PluginAgentBadge } = await import("../src/renderer/components/outcomego/outcomes/dashboard/plugin-agent-badge");
    let resizeCallback: (() => void) | undefined;
    const originalResizeObserver = (globalThis as Record<string, unknown>).ResizeObserver;
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      constructor(cb: () => void) { resizeCallback = cb; }
      observe() {}
      disconnect() {}
    };
    try {
      host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      let clientWidth = 110;
      let scrollWidth = 175;
      Object.defineProperty(host, "clientWidth", { configurable: true, get: () => clientWidth });
      Object.defineProperty(host, "scrollWidth", { configurable: true, get: () => scrollWidth });
      root = createRoot(host);
      await act(async () => {
        root!.render(createElement(PluginAgentBadge, { agentType: "Claude Code" }));
      });
      const pill = host.querySelector('[data-plugin-agent="Claude Code"]')!;
      expect(pill.getAttribute("data-icon-only")).toBe("true");
      expect(pill.querySelector('[data-agent-icon="claude-code"]')).not.toBeNull();
      expect(pill.textContent).toBe("");

      clientWidth = 220;
      scrollWidth = 220;
      await act(async () => { resizeCallback?.(); });
      expect(pill.getAttribute("data-icon-only")).toBeNull();
      expect(pill.textContent).toBe("Claude Code");
    } finally {
      if (originalResizeObserver === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
      else (globalThis as Record<string, unknown>).ResizeObserver = originalResizeObserver;
    }
  });

  test("stale status is shown by the workspace name and matching account only", async () => {
    const syncedAt = new Date(Date.now() - 12.5 * 60_000).toISOString();
    await mount({ activity: async () => ({ items: [], pluginWork: [
      pluginSession("Stale work", { display: "unknown", syncedAt }),
      pluginSession("Fresh work", { account: "other-account", workspaceId: "fresh-workspace", workspaceName: "Fresh workspace" }),
    ], pluginWorkSync: [
      { plugin: "dsh-web", account: "local", syncedAt, stale: true, webhook: true },
      { plugin: "dsh-web", account: "other-account", syncedAt, stale: false, webhook: true },
      { plugin: "dsh-web", account: "never", syncedAt: null, stale: true, webhook: false },
    ] }) });
    const groups = [...section("In progress")!.querySelectorAll("[data-plugin-activity-group]")];
    expect(groups[0]!.querySelector("h3")!.textContent).toContain("Status unknown, last synced 12 minutes ago");
    expect(groups[1]!.textContent).not.toContain("Status unknown");
    expect(groups[2]!.textContent).toContain("Status unknown, never synced");
  });

  test("request and goal summaries expand independently and only fetch details when opened", async () => {
    const summary = { total: 2, working: 1, waitingOwner: 1, failed: 0, completed: 0 };
    const runningGoal = goal("running", "Goal with sessions");
    const calls: Array<Parameters<NonNullable<OutcomeClient["foldedPluginWork"]>>[0]> = [];
    const { opened } = await mount({ goals: [runningGoal], activity: async () => ({
      items: [activity({ id: "request:matching-run", title: "Request with sessions", foldedWork: summary })],
      outcomeFoldedWork: { [runningGoal.id]: summary },
    }), foldedPluginWork: async (target) => {
      calls.push(target);
      return { items: [pluginSession(target.requestRunId ? "Request child" : "Goal child", { origin: "bot" })] };
    } });
    const inProgress = section("In progress")!;
    const request = inProgress.querySelector('[data-folded-plugin-work="request:matching-run"]')!;
    const target = inProgress.querySelector(`[data-folded-plugin-work="outcome:${runningGoal.id}"]`)!;
    expect(request.textContent).toContain("Includes 2 DSH-WEB sessions: 1 working · 1 waiting for an answer");
    expect(target.textContent).toContain("Includes 2 DSH-WEB sessions");
    expect(calls).toEqual([]);
    await click(request.querySelector("button")!);
    expect(request.textContent).toContain("Request child");
    expect(target.textContent).not.toContain("Goal child");
    await click(target.querySelector("button")!);
    expect(target.textContent).toContain("Goal child");
    expect(calls).toEqual([{ requestRunId: "matching-run" }, { outcomeId: runningGoal.id }]);
    expect(opened.outcome).toEqual([]);
    expect(opened.channel).toEqual([]);
    expect(inProgress.querySelector("[data-plugin-activity-group]")).toBeNull();
  });
});

describe("the unified In progress area", () => {
  test("merges bot activity with active, paused and failed goals in one section and removes separate lanes", async () => {
    await mount({
      items: [activity({ title: "Something moving" })],
      goals: [goal("running", "A running goal"), goal("failed", "A failed goal"), goal("paused", "A paused goal")],
    });
    expect(section("Activity")).toBeNull();
    expect(host.querySelector(".outcome-dash-lanes")).toBeNull();
    const inProgress = section("In progress")!;
    expect(inProgress).not.toBeNull();
    expect(inProgress.textContent).toContain("Something moving");
    expect(inProgress.textContent).toContain("A running goal");
    expect(inProgress.textContent).toContain("A failed goal");
    expect(inProgress.textContent).toContain("A paused goal");
    expect(host.querySelector('input[aria-label="New to-do"]')).toBeNull();
  });

  test("deduplicates a running goal when its live goal_task is already shown in activity", async () => {
    const runningGoal = goal("running", "Duplicate goal");
    await mount({
      items: [activity({ id: "goal_task:1", type: "goal_task", state: "running", title: "Subtask — Duplicate goal", link: { type: "outcome", id: runningGoal.id } })],
      goals: [runningGoal],
    });
    const cards = [...section("In progress")!.querySelectorAll(".outcome-activity-card")];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.getAttribute("title")).toContain("Subtask — Duplicate goal");
  });

  test("an item that is already on the owner's list is not drawn in In progress", async () => {
    await mount({ items: [activity({ title: "Waiting on the owner", needsOwner: true, state: "needs_owner" }), activity({ title: "Just working" })] });
    expect(section("In progress")!.textContent).toContain("Just working");
    expect(section("In progress")!.textContent).not.toContain("Waiting on the owner");
  });

  test("top status pills are clickable and navigate to the matching section", async () => {
    const { opened } = await mount({ goals: [goal("accepted", "Done goal")] });
    const pills = [...host.querySelectorAll<HTMLButtonElement>(".outcome-dash-metric")];
    expect(pills).toHaveLength(4);
    await click(pills[0]!);
    expect(opened.steps).toBe(1);
    await click(pills[3]!);
    expect(opened.goals).toBe(1);
  });
});

describe("an older server", () => {
  test("with no activity call, or one that fails, there is no error and goals still show in In progress without Show all", async () => {
    await mount({ activity: null, goals: [goal("running", "Still here")] });
    expect(section("In progress")!.textContent).toContain("Still here");
    expect(section("In progress")!.textContent).not.toContain("Show all");
    expect(section("Recently completed")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => root!.unmount());
    host.remove();
    await mount({ activity: async () => { throw Object.assign(new Error("not found"), { status: 404 }); }, goals: [goal("running", "Still here too")] });
    expect(section("In progress")!.textContent).toContain("Still here too");
    expect(section("In progress")!.textContent).not.toContain("Show all");
    expect(section("Recently completed")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("showing everything, and opening an item", () => {
  test("'Show all' lives in Recently completed, asks for everything, and 'Recent only' goes back", async () => {
    const { calls } = await mount({ items: [activity()] });
    expect(calls).toEqual([{ includeAll: false }]);
    expect(section("In progress")!.textContent).not.toContain("Show all");
    const completed = () => section("Recently completed")!;
    expect(completed()).not.toBeNull();
    expect(completed().querySelector('button[aria-expanded]')).toBeNull();
    const toggle = () =>
      Array.from(completed().querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent === "Show all" || b.textContent === "Recent only",
      )!;
    await click(toggle());
    expect(calls.at(-1)).toEqual({ includeAll: true });
    expect(toggle().textContent).toBe("Recent only");
    expect(completed().textContent).toContain("No completed history yet.");
    await click(toggle());
    expect(calls.at(-1)).toEqual({ includeAll: false });
    expect(toggle().textContent).toBe("Show all");
  });

  test("a goal task opens its goal, a request or routine in a channel opens that channel, and one that leads nowhere is text", async () => {
    const { opened } = await mount({
      items: [
        activity({ title: "Goal task", type: "goal_task", id: "goal_task:1", link: { type: "outcome", id: "goal-7" } }),
        activity({ title: "Channel request", link: { type: "channel", id: "channel-9" } }),
        activity({ title: "No way in", type: "routine", id: "routine:1", state: "failed", link: { type: "routine", id: "r-1" } }),
      ],
    });
    const card = (title: string) => Array.from(host.querySelectorAll<HTMLElement>(".outcome-activity-card")).find((el) => el.textContent?.includes(title))!;
    await click(card("Goal task"));
    await click(card("Channel request"));
    expect(opened).toMatchObject({ outcome: ["goal-7"], channel: ["channel-9"] });
    expect(card("No way in").tagName).toBe("DIV");
  });
});

describe("the owner's limit for cards", () => {
  test("it is cards up to the limit the owner set and a table past it", async () => {
    await mount({ cardMaxItems: 2, items: [activity(), activity()] });
    expect(host.querySelector(".outcome-activity-cards")).not.toBeNull();
    await act(async () => root!.unmount());
    host.remove();
    await mount({ cardMaxItems: 2, items: [activity(), activity(), activity()] });
    expect(host.querySelector(".outcome-activity-table")).not.toBeNull();
  });
});

describe("removing unwanted request records", () => {
  test("clicking Remove on an activity request calls stopRequest and removes it from In progress", async () => {
    const req = activity({ id: "request:22222222-2222-4222-8222-222222222222", title: "Stale delegated search" });
    let items = [req];
    const stopped: string[] = [];
    await mount({
      activity: async () => ({ items, truncated: false }),
      stopRequest: async (id) => {
        stopped.push(id);
        items = [];
        return { stopped: true, requestRunId: id };
      },
    });
    const removeButton = host.querySelector<HTMLButtonElement>(`[data-activity-remove="${req.id}"]`)!;
    expect(removeButton).not.toBeNull();
    await click(removeButton);
    await act(async () => void (await Promise.resolve()));
    expect(stopped).toEqual(["22222222-2222-4222-8222-222222222222"]);
    expect(host.textContent).not.toContain("Stale delegated search");
  });
});

describe("recently completed section", () => {
  test("excludes completed items from In progress and its metric, showing them in a collapsed Recently completed section", async () => {
    const active = activity({ id: "request:active", state: "in_progress", title: "Still working" });
    const done = activity({ id: "request:done", state: "completed", title: "Already finished" });
    await mount({ items: [active, done] });

    const metrics = [...host.querySelectorAll<HTMLButtonElement>(".outcome-dash-metric")].map((pill) => pill.textContent);
    expect(metrics).toContain("1In progress");

    const inProgress = section("In progress")!;
    expect(inProgress.textContent).toContain("Still working");
    expect(inProgress.textContent).not.toContain("Already finished");

    const completed = section("Recently completed")!;
    expect(completed).not.toBeNull();
    expect(completed.textContent).toContain("Recently completed1");
    expect(completed.textContent).not.toContain("Already finished");

    const expandBtn = completed.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    expect(expandBtn).not.toBeNull();
    await click(expandBtn);
    expect(section("Recently completed")!.textContent).toContain("Already finished");

    const collapseBtn = section("Recently completed")!.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    await click(collapseBtn);
    expect(section("Recently completed")!.textContent).not.toContain("Already finished");
  });

  test("toggling Show all in Recently completed expands it with Recent only, and Recent only collapses it again", async () => {
    const done = activity({ id: "request:done-all", state: "completed", title: "Done yesterday" });
    const { calls } = await mount({ items: [done] });

    expect(section("In progress")!.textContent).toContain("No goals in progress.");
    expect(section("In progress")!.textContent).not.toContain("Show all");
    expect(section("Recently completed")!.textContent).not.toContain("Done yesterday");

    const toggle = () =>
      Array.from(section("Recently completed")!.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent === "Show all" || b.textContent === "Recent only",
      )!;
    await click(toggle());
    expect(calls.at(-1)).toEqual({ includeAll: true });
    expect(toggle().textContent).toBe("Recent only");
    expect(section("Recently completed")!.textContent).toContain("Done yesterday");
    expect(section("Recently completed")!.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.textContent).toBe("Collapse");

    await click(toggle());
    expect(calls.at(-1)).toEqual({ includeAll: false });
    expect(section("Recently completed")!.textContent).not.toContain("Done yesterday");
  });

  test("removing the last completed item clears it while keeping the Recently completed history entry", async () => {
    const done = activity({ id: "request:33333333-3333-4333-8333-333333333333", state: "completed", title: "Finished request" });
    let items = [done];
    const stopped: string[] = [];
    await mount({
      activity: async () => ({ items, truncated: false }),
      stopRequest: async (id) => {
        stopped.push(id);
        items = [];
        return { stopped: true, requestRunId: id };
      },
    });
    await click(section("Recently completed")!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!);
    const removeButton = section("Recently completed")!.querySelector<HTMLButtonElement>(`[data-activity-remove="${done.id}"]`)!;
    await click(removeButton);
    await act(async () => void (await Promise.resolve()));
    expect(stopped).toEqual(["33333333-3333-4333-8333-333333333333"]);
    const completed = section("Recently completed");
    expect(completed).not.toBeNull();
    expect(completed!.textContent).not.toContain("Finished request");
    expect(completed!.textContent).toContain("No recently completed items.");
    expect(completed!.textContent).toContain("Show all");
  });

  test("omits Next check column when Recently completed renders as a table", async () => {
    const items = [
      activity({ id: "request:done-1", state: "completed", title: "Finished 1" }),
      activity({ id: "request:done-2", state: "completed", title: "Finished 2" }),
      activity({ id: "request:done-3", state: "completed", title: "Finished 3" }),
    ];
    await mount({ cardMaxItems: 2, items });
    await click(section("Recently completed")!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!);
    const headers = [...section("Recently completed")!.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toEqual(["Title", "Status", "Last activity"]);
  });
});
