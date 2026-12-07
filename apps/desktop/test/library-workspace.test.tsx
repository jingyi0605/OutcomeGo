import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { act, useState, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { AssetRef, OutcomeIntakeInput } from "@outcomego/contracts";
import type { LibraryEntryView, LibraryListResponse } from "@outcomego/contracts/library";
import type { ConvertOutcomeInput, OutcomeDetail, UpdateOutcomeInput } from "@outcomego/contracts/outcomes";
import { createOutcomeApi } from "../src/renderer/client/outcome-api";
import { outcomeFixture } from "./outcome-fixture";
import { I18nProvider } from "../src/renderer/lib/i18n";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const descriptors = new Map<string, PropertyDescriptor | undefined>();
const calls = {
  list: [] as Array<Record<string, unknown>>,
  recent: 0,
  startGo: [] as AssetRef[][],
  outcomes: [] as string[],
  linked: [] as string[],
  removed: [] as string[],
  materialize: [] as string[],
  downloads: [] as { url: string; fileName: string }[][],
  restore: [] as string[],
  delete: [] as string[],
  upload: [] as File[],
  tags: [] as string[][],
  hiddenBotIds: [] as string[][],
};
let entries: LibraryEntryView[] = [];
let serverHiddenBotIds: string[] = [];
let listMaterials: (input: Record<string, unknown>) => Promise<LibraryListResponse>;
let viewportWidth = 1100;
let materializedAsset: AssetRef;
let createRoot: typeof import("react-dom/client").createRoot;
let LibraryWorkspace: typeof import("../src/renderer/components/outcomego/outcomes/library/library-workspace").LibraryWorkspace;
let LibraryLinkDialog: typeof import("../src/renderer/components/outcomego/outcomes/library/library-link-dialog").LibraryLinkDialog;
let LibraryFileIcon: typeof import("../src/renderer/components/outcomego/outcomes/library/library-file-icon").LibraryFileIcon;
let GoIntakeForm: typeof import("../src/renderer/components/outcomego/outcomes/inbox/go-intake-form").GoIntakeForm;
let NotePanel: typeof import("../src/renderer/components/outcomego/outcomes/detail/note-panel").NotePanel;
let restoreApi: () => void;
let root: Root | undefined;
let host: HTMLElement;
const storage = new Map<string, string>();
const visible = new Set<() => void>();

const asset: AssetRef = {
  assetId: "a".repeat(64),
  fileName: "brief.pdf",
  mimeType: "application/pdf",
  byteSize: 128,
  kind: "pdf",
};

const fileEntry = (overrides: Partial<LibraryEntryView> = {}): LibraryEntryView => ({
  id: "file-1",
  kind: "file",
  sourceKind: "direct_upload",
  origin: "user",
  title: "Brief.pdf",
  searchSnippet: "",
  assetRef: asset,
  file: { fileName: "brief.pdf", mimeType: "application/pdf", byteSize: 128 },
  outputFileUrl: null,
  canMaterialize: false,
  outcomeId: null,
  outcomeRevision: null,
  outcomeStatus: null,
  canRestore: false,
  canDeletePermanently: false,
  channelId: null,
  channelMessageId: null,
  channelAvailable: false,
  bot: null,
  systemTags: ["sys:doc"],
  tags: ["research"],
  linkedOutcomes: [],
  noteChildSummary: null,
  pinnedAt: null,
  lastOpenedAt: null,
  trashedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const noteEntry = (overrides: Partial<LibraryEntryView> = {}): LibraryEntryView => ({
  ...fileEntry({
    id: "note-1",
    kind: "note",
    sourceKind: "outcome_note",
    title: "Launch notes",
    assetRef: null,
    file: null,
    systemTags: [],
    tags: [],
  }),
  ...overrides,
});

const materialPage = (items = entries): LibraryListResponse => ({
  items,
  nextCursor: null,
  facets: [{ key: "research", kind: "custom", count: 1 }, { key: "sys:doc", kind: "system", count: 1 }],
  scopeCounts: { all: items.length, notes: 1, user_sent: 1, bot_sent: 0, trash: 0 },
  hiddenBotIds: [...serverHiddenBotIds],
});

const fixtureApi = {
  library: {
    list: async (input: Record<string, unknown> = {}) => {
      calls.list.push(input);
      return listMaterials(input);
    },
    recent: async () => {
      calls.recent++;
      return { items: entries, total: entries.length };
    },
    preferences: async () => ({ hiddenBotIds: [...serverHiddenBotIds] }),
    updatePreferences: async (input: { hiddenBotIds: string[] }) => {
      serverHiddenBotIds = [...new Set(input.hiddenBotIds)];
      calls.hiddenBotIds.push([...serverHiddenBotIds]);
      return { hiddenBotIds: [...serverHiddenBotIds] };
    },
    markOpened: async () => ({ ok: true, lastOpenedAt: "2026-01-02T00:00:00.000Z" }),
    materializeEntry: async (id: string) => {
      calls.materialize.push(id);
      return fileEntry({ id, assetRef: materializedAsset });
    },
    setPinned: async () => fileEntry(),
    trashEntry: async () => fileEntry({ trashedAt: "2026-01-02T00:00:00.000Z" }),
    restoreEntry: async (id: string) => {
      calls.restore.push(id);
      return fileEntry({ id });
    },
    deletePermanently: async (id: string) => {
      calls.delete.push(id);
      return { deleted: true };
    },
    updateTags: async (_id: string, input: { tags: string[] }) => {
      calls.tags.push(input.tags);
      return fileEntry({ tags: input.tags });
    },
    outcomeOutputFileUrl: (outcomeId: string, outputId: string, download = false) =>
      `http://127.0.0.1:5173/api/v0/outcomes/${outcomeId}/outputs/${outputId}/file${download ? "?download=1" : ""}`,
    addLink: async (_id: string, input: { outcomeId: string }) => {
      calls.linked.push(input.outcomeId);
      return fileEntry({
        linkedOutcomes: [{
          id: input.outcomeId,
          title: "Linked goal",
          kind: "standard",
          status: "running",
          relation: "manual",
          removable: true,
        }],
      });
    },
    removeLink: async (_id: string, outcomeId: string) => {
      calls.removed.push(outcomeId);
      return { removed: true, entry: fileEntry() };
    },
  },
  outcomes: {
    list: async (query: string) => {
      calls.outcomes.push(query);
      return {
        items: [{
          id: "outcome-1",
          title: "Linked goal",
          kind: "standard",
          status: "running",
          revision: 1,
          currentRevision: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
          parentOutcomeId: null,
          attachments: [],
          tags: [],
          urgency: "normal",
          executor: "owner",
          dueAt: null,
          followUpAt: null,
          snoozeUntil: null,
          scheduledAt: null,
          botId: null,
          kindMeta: {},
        }],
        nextCursor: null,
      };
    },
  },
  assetUrl: (value: AssetRef, download = false) => `http://127.0.0.1:5173/assets/${value.assetId}${download ? "?download=1" : ""}`,
  uploadAsset: async (file: File) => {
    calls.upload.push(file);
    return asset;
  },
};

beforeAll(async () => {
  Object.defineProperty(dom.window, "location", {
    configurable: true,
    value: { href: "http://127.0.0.1:5173/" },
  });
  Object.defineProperty(dom.window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  Object.defineProperty(dom.window, "navigator", { configurable: true, value: { language: "en" } });
  Object.assign(dom.document, { oninput: null, hasFocus: () => true });
  Object.defineProperty(dom.window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: viewportWidth <= Number(query.match(/max-width:\s*(\d+)/)?.[1] ?? 0),
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  const computedStyle = () => ({
    display: "block",
    visibility: "visible",
    position: "static",
    overflow: "visible",
    overflowX: "visible",
    overflowY: "visible",
    direction: "ltr",
    animationName: "none",
    getPropertyValue: () => "",
  });
  Object.defineProperty(dom.window, "getComputedStyle", {
    configurable: true,
    value: computedStyle,
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    IntersectionObserver: class {
      constructor(private callback: IntersectionObserverCallback) {}
      reveal = () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      observe() { visible.add(this.reveal); }
      disconnect() { visible.delete(this.reveal); }
    },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    getComputedStyle: computedStyle,
    fetch: Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  const { api: realApi } = await import("../src/renderer/client/outcomego-api");
  const { library, outcomes, assetUrl, uploadAsset } = realApi;
  restoreApi = () => Object.assign(realApi, { library, outcomes, assetUrl, uploadAsset });
  Object.assign(realApi, fixtureApi);
  ({ LibraryWorkspace } = await import("../src/renderer/components/outcomego/outcomes/library/library-workspace"));
  ({ LibraryLinkDialog } = await import("../src/renderer/components/outcomego/outcomes/library/library-link-dialog"));
  ({ LibraryFileIcon } = await import("../src/renderer/components/outcomego/outcomes/library/library-file-icon"));
  ({ GoIntakeForm } = await import("../src/renderer/components/outcomego/outcomes/inbox/go-intake-form"));
  ({ NotePanel } = await import("../src/renderer/components/outcomego/outcomes/detail/note-panel"));
});

beforeEach(() => {
  storage.clear();
  entries = [noteEntry({ outcomeId: "note-1" }), fileEntry()];
  serverHiddenBotIds = [];
  listMaterials = async () => materialPage();
  materializedAsset = asset;
  for (const values of Object.values(calls)) if (Array.isArray(values)) values.length = 0;
  calls.recent = 0;
  viewportWidth = 1100;
  Object.defineProperty(dom.window, "outcomego", { configurable: true, value: {
    files: { downloadAll: async (requests: { url: string; fileName: string }[]) => {
      calls.downloads.push(requests);
      return { ok: true, downloaded: requests.length };
    } },
  } });
});

afterEach(async () => {
  if (root) await unmount();
  root = undefined;
  host?.remove();
});

afterAll(() => {
  restoreApi?.();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function unmount() {
  await act(async () => root!.unmount());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function mount(node: ReactNode) {
  if (root) {
    await unmount();
    host.remove();
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<I18nProvider>{node}</I18nProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  });
}

async function clickText(text: string, scope: ParentNode = document.body) {
  const elements = [...scope.querySelectorAll('button,[role="menuitem"]')];
  const element = elements.find((control) => control.textContent === text)
    ?? elements.find((control) => control.textContent?.startsWith(text));
  if (!element) throw new Error(`Missing control: ${text}`);
  await click(element);
}

async function openMenu(scope: ParentNode = host, selector = 'button[aria-label="More actions"]') {
  const trigger = scope.querySelector(selector);
  if (!trigger) throw new Error("Missing material actions");
  await act(async () => {
    const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "key", { value: "ArrowDown" });
    trigger.dispatchEvent(event);
  });
  const menu = document.querySelector('[role="menu"]');
  if (!menu) throw new Error("Material actions did not open");
  return menu;
}

async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  if (element.localName === "input" && !element.getAttribute("type")) element.setAttribute("type", "text");
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
  await act(async () => {
    element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => { resolve = done; });
  return { promise, resolve };
}

const workspace = (onOpenOutcome: (id: string) => void = () => {}, onStartGo = (value: readonly AssetRef[] = []) => {
  calls.startGo.push([...value]);
}) => (
  <LibraryWorkspace
    bots={[{ id: "bot-1", name: "Research Bot" }]}
    refreshVersion={0}
    onOpenOutcome={onOpenOutcome}
    onStartGo={onStartGo}
  />
);

describe("Materials workspace interactions", () => {
  test("switches scopes, searches, and persists list/grid preferences", async () => {
    entries.push(fileEntry({
      id: "bot-file",
      origin: "bot",
      title: "Bot report",
      bot: { id: "bot-1", name: "Research Bot", avatarColor: "", hasAvatar: false, updatedAt: "2026-01-01T00:00:00.000Z" },
    }));
    await mount(workspace());
    expect(host.querySelector('[data-materials-workspace]')).not.toBeNull();
    expect(calls.recent).toBeGreaterThan(0);

    expect(host.querySelector(".library-list-view")?.textContent).toContain("Research Bot");
    expect(host.querySelector(".library-list-view")?.textContent).toContain("Account");
    for (const [label, scope] of [["Notes", "notes"], ["My sent", "user_sent"], ["Bot sent", "bot_sent"], ["All", "all"]]) {
      await clickText(label!, host.querySelector("nav")!);
      expect(calls.list.at(-1)?.scope).toBe(scope);
    }

    const search = host.querySelector<HTMLInputElement>('input[placeholder="Search materials"]')!;
    await input(search, "brief");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(calls.list.some((input) => input.q === "brief")).toBe(true);

    const grid = host.querySelector('button[aria-label="Grid view"]');
    expect(grid).toBeDefined();
    await click(grid!);
    expect(dom.window.localStorage.getItem("outcomego.library.viewMode")).toBe("grid");
    await mount(workspace());
    expect(host.querySelector(".library-grid-view")).not.toBeNull();

    await clickText("Trash");
    expect(calls.list.at(-1)?.scope).toBe("trash");
  });

  test("combines tag filters, keeps zero-count selections, and searches overflow tags", async () => {
    listMaterials = async (input) => ({
      ...materialPage(),
      facets: [
        { key: "research", kind: "custom", count: (input.tags as string[]).length ? 0 : 1 },
        { key: "sys:doc", kind: "system", count: 1 },
        ...Array.from({ length: 8 }, (_, index) => ({ key: `team-${index}`, kind: "custom" as const, count: 1 })),
      ],
    });
    await mount(workspace());
    await clickText("#research", host);
    expect(host.querySelector(".library-tag-pill[aria-pressed='true']")?.textContent).toBe("#research0");
    await clickText("Documents", host);
    expect(calls.list.at(-1)?.tags).toEqual(["research", "sys:doc"]);
    await clickText("More tags", host);
    const popover = document.querySelector('[role="dialog"]')!;
    await input(popover.querySelector("input")!, "team-7");
    expect(popover.querySelectorAll("button")).toHaveLength(1);
    await clickText("#team-7", popover);
    expect(calls.list.at(-1)?.tags).toEqual(["research", "sys:doc", "team-7"]);
    await clickText("Any", host);
    expect(calls.list.at(-1)?.tags).toEqual([]);
  });

  test("collapses the narrow sidebar and closes the drawer after selecting a scope", async () => {
    viewportWidth = 600;
    await mount(workspace());
    expect(host.querySelector(".library-sidebar.is-collapsed")).not.toBeNull();
    const toggle = host.querySelector('.library-sidebar-footer button[aria-label="Expand sidebar"]')!;
    expect(toggle.nextElementSibling?.classList.contains("library-trash-item")).toBe(true);
    expect(toggle.querySelector(".lucide-panel-left-open")).not.toBeNull();
    await click(toggle);
    expect(host.querySelector(".library-sidebar.is-collapsed")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Collapse");
    expect(toggle.querySelector(".lucide-panel-left-close")).not.toBeNull();
    await clickText("Notes", host.querySelector("nav")!);
    expect(calls.list.at(-1)?.scope).toBe("notes");
    expect(host.querySelector(".library-sidebar.is-collapsed")).not.toBeNull();
  });

  test("localizes the sort menu and applies the selected sort to the list request", async () => {
    await mount(workspace());
    await act(async () => {
      window.dispatchEvent(new dom.window.CustomEvent("outcomego-locale-change", { detail: "zh-CN" }));
    });
    const trigger = 'button[aria-label="排序"]';
    let menu = await openMenu(host, trigger);
    const choices = menu.querySelectorAll('[role="menuitemradio"]');
    expect([...choices].map((item) => item.textContent)).toEqual(["最近更新", "创建时间", "最近访问"]);
    expect(choices[0]?.getAttribute("aria-checked")).toBe("true");
    await click(choices[1]!);
    expect(calls.list.at(-1)?.sort).toBe("created");
    menu = await openMenu(host, trigger);
    expect(menu.querySelector('[aria-checked="true"]')?.textContent).toBe("创建时间");
    await click(menu.querySelectorAll('[role="menuitemradio"]')[2]!);
    expect(calls.list.at(-1)?.sort).toBe("opened");
  });

  test("hides and restores bot attachments via the bot filter popover and syncs with the server", async () => {
    serverHiddenBotIds = [];
    await mount(workspace());
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Bot filter"]')!;
    expect(trigger.textContent).toBe("All Bots");

    await click(trigger);
    const popover = document.querySelector('[role="dialog"]')!;
    const hideToggle = popover.querySelector<HTMLButtonElement>('button[aria-label="Hide Research Bot attachments"]')!;
    expect(hideToggle.getAttribute("aria-pressed")).toBe("false");

    await click(hideToggle);
    expect(calls.hiddenBotIds).toEqual([["bot-1"]]);
    expect(trigger.textContent).toBe("All Bots");
    expect(popover.querySelector<HTMLButtonElement>('button[aria-label="Show Research Bot attachments"]')?.getAttribute("aria-pressed")).toBe("true");

    await clickText("Research Bot", popover);
    expect(calls.list.at(-1)?.botId).toBe("bot-1");
    expect(trigger.textContent).toBe("Research Bot");

    await click(trigger);
    const reopened = document.querySelector('[role="dialog"]')!;
    await clickText("Show all bots", reopened);
    expect(calls.hiddenBotIds.at(-1)).toEqual([]);
    await clickText("All Bots", reopened);
    expect(calls.list.at(-1)?.botId).toBeUndefined();
    expect(trigger.textContent).toBe("All Bots");
  });

  test("discards an older page that resolves after the selected scope", async () => {
    const obsolete = deferred<LibraryListResponse>();
    listMaterials = async (input) =>
      input.scope === "all" ? obsolete.promise : materialPage([noteEntry({ title: "Current note" })]);
    await mount(workspace());
    await clickText("Notes", host.querySelector("nav")!);
    expect(host.querySelector(".library-list-view")?.textContent).toContain("Current note");
    await act(async () => { obsolete.resolve(materialPage([fileEntry({ title: "Obsolete file" })])); });
    expect(host.querySelector(".library-list-view")?.textContent).toContain("Current note");
    expect(host.querySelector(".library-list-view")?.textContent).not.toContain("Obsolete file");
  });

  test("keeps sidebar counts during a scope switch and skips requests for the selected scope", async () => {
    const nextPage = deferred<LibraryListResponse>();
    listMaterials = async (input) => input.scope === "notes" ? nextPage.promise : materialPage();
    await mount(workspace());
    const sidebar = host.querySelector(".library-scope-list")!;
    const counts = () => [...sidebar.querySelectorAll(".library-scope-count")].map((count) => count.textContent);
    expect(counts()).toEqual(["2", "1", "1", "0"]);
    await clickText("Notes", sidebar);
    expect(sidebar.querySelector('[aria-current="page"]')?.textContent).toBe("Notes1");
    expect(counts()).toEqual(["2", "1", "1", "0"]);
    const requestCount = calls.list.length;
    await clickText("Notes", sidebar);
    expect(calls.list).toHaveLength(requestCount);
    await act(async () => {
      nextPage.resolve({ ...materialPage([noteEntry()]), scopeCounts: { all: 3, notes: 2, user_sent: 1, bot_sent: 0, trash: 0 } });
    });
    expect(counts()).toEqual(["3", "2", "1", "0"]);
  });

  test("exposes Go for an existing AssetRef and hides tag editing in trash", async () => {
    entries = [fileEntry()];
    await mount(workspace());
    const menu = await openMenu();
    expect(menu.textContent).toContain("Start Go");
    expect(menu.textContent).toContain("Edit tags");
    await clickText("Start Go", menu);
    expect(calls.startGo).toEqual([[asset]]);

    entries = [fileEntry({ trashedAt: "2026-01-02T00:00:00.000Z" })];
    await mount(workspace());
    await clickText("Trash", host);
    expect((await openMenu()).textContent).not.toContain("Edit tags");
  });

  test("the sidebar is the only New Note entry and opens Go capture", async () => {
    const opened: string[] = [];
    await mount(workspace((id) => opened.push(id)));
    expect([...host.querySelectorAll("button")].filter((button) => button.textContent === "New Note")).toHaveLength(1);
    await clickText("New Note", host.querySelector(".library-sidebar")!);
    expect(calls.startGo).toEqual([[]]);
    expect(opened).toEqual([]);
    expect(document.body.textContent).not.toContain("Upload files");
    expect(document.body.textContent).not.toContain("Start from a template");
  });

  test("shows the signed-in account and right-aligned file actions in both views", async () => {
    entries = [
      fileEntry({
        linkedOutcomes: [{ id: "goal-1", title: "Linked goal", kind: "standard", status: "running", relation: "manual", removable: true }],
      }),
      fileEntry({
        id: "bot-file",
        origin: "bot",
        bot: { id: "bot-1", name: "Research Bot", avatarColor: "", hasAvatar: false, updatedAt: "2026-01-01T00:00:00.000Z" },
      }),
    ];
    const { refreshAuthSession, clearAuthToken } = await import("../src/renderer/client/auth");
    const previousFetch = globalThis.fetch;
    const bridge = dom.window.outcomego;
    const user = { id: "fixture-user", username: "jackson", name: "Jackson", email: "", image: null };
    Object.assign(bridge, { auth: { readToken: async () => ({ token: "fixture-materials-session" }), clearToken: async () => {} } });
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.pathname.endsWith("/auth/config")) return Response.json({ mode: "required" });
      if (url.pathname.endsWith("/auth/get-session")) return Response.json({ session: {}, user });
      return previousFetch(input, init);
    }, { preconnect: previousFetch.preconnect });
    try {
      expect((await refreshAuthSession()).user?.name).toBe("Jackson");
      await mount(workspace());
      for (const view of [".library-list-view", ".library-grid-view"]) {
        if (view === ".library-grid-view") await click(host.querySelector('button[aria-label="Grid view"]')!);
        const [mine, bot] = host.querySelectorAll(`${view} [role="listitem"]`);
        const heading = mine!.querySelector(".library-entry-heading")!;
        const metadata = heading.querySelector("strong")!.nextElementSibling;
        const time = metadata?.querySelector("time");
        expect(time?.getAttribute("datetime") ?? time?.getAttribute("dateTime")).toBe(entries[0]!.updatedAt);
        expect(metadata?.textContent).toContain("128B");
        expect([...heading.querySelectorAll(".library-list-tag")].map((tag) => tag.textContent)).toEqual(["#research"]);
        expect(mine!.textContent).not.toContain("Documents");
        const owner = mine!.querySelector(".library-owner")!;
        expect(owner.firstElementChild?.textContent).toBe("Jackson");
        expect(owner.querySelector(".library-user-avatar")?.textContent).toBe("JA");
        expect(owner.previousElementSibling?.getAttribute("aria-label")).toBe("View linked outcomes");
        expect(owner.nextElementSibling?.getAttribute("aria-label")).toBe("More actions");
        expect(owner.nextElementSibling).toBe(mine!.querySelector(".library-entry-controls")!.lastElementChild);
        const botOwner = bot!.querySelector(".library-owner")!;
        expect(botOwner.textContent).toContain("Research Bot");
        expect(botOwner.lastElementChild?.classList.contains("library-owner-avatar")).toBe(true);
      }
    } finally {
      await act(async () => { clearAuthToken(); });
      Reflect.deleteProperty(bridge, "auth");
      globalThis.fetch = previousFetch;
    }
  });

  test("materializes a previewable output and downloads large outputs and ZIPs through Electron", async () => {
    const outputPath = "/api/v0/outcomes/00000000-0000-4000-8000-000000000001/outputs/00000000-0000-4000-8000-000000000002/file";
    const zip = { ...asset, fileName: "archive.zip", mimeType: "application/zip", kind: "file" } as const;
    materializedAsset = { ...asset, fileName: "materialized.png", mimeType: "image/png", kind: "image" };
    entries = [
      fileEntry({ id: "pending", title: "Pending output", assetRef: null, canMaterialize: true, outputFileUrl: outputPath }),
      fileEntry({ id: "large", title: "Oversize output", assetRef: null, outputFileUrl: outputPath }),
      fileEntry({ id: "zip", title: "ZIP output", assetRef: zip, systemTags: ["sys:archive"] }),
    ];
    await mount(workspace());
    const results = host.querySelector(".library-list-view")!;
    await clickText("Pending output", results);
    expect(calls.materialize).toEqual(["pending"]);
    const preview = document.querySelector('[role="dialog"]')!;
    expect(preview.querySelector("h2")?.textContent).toBe(materializedAsset.fileName);
    await click(preview.querySelector('button[aria-label="Close materialized.png"]')!);

    await clickText("Oversize output", results);
    await clickText("Download file", document.querySelector('[role="dialog"]')!);
    expect(calls.downloads[0]?.[0]?.url).toEndWith(`${outputPath}?download=1`);
    expect(calls.materialize).toEqual(["pending"]);
    await clickText("Close", document.querySelector('[role="dialog"]')!);

    await clickText("ZIP output", results);
    expect(calls.downloads[1]?.[0]?.fileName).toBe(zip.fileName);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  test("saves edited custom tags and shows system tags as read-only", async () => {
    entries = [fileEntry()];
    await mount(workspace());
    await clickText("Edit tags", await openMenu());
    const editor = document.querySelector(".library-tag-editor")!;
    expect(editor.querySelector(".library-system-tags")?.textContent).toBe("Documents");
    await input(editor.querySelector('textarea[aria-label="Tags"]')!, "planned\nresearch, methods");
    await clickText("Save tags", editor);
    expect(calls.tags).toEqual([["planned", "research, methods"]]);
  });

  test("restores archived and cancelled notes and confirms permanent deletion separately", async () => {
    const trashedAt = "2026-01-02T00:00:00.000Z";
    entries = [
      noteEntry({ id: "archived", outcomeStatus: "archived", trashedAt, canRestore: true }),
      noteEntry({ id: "cancelled", outcomeStatus: "cancelled", trashedAt, canRestore: true }),
      fileEntry({ id: "upload", trashedAt, canRestore: true, canDeletePermanently: true }),
    ];
    await mount(workspace());
    await clickText("Trash", host);
    const rows = host.querySelectorAll(".library-list-view [role='listitem']");
    for (const row of [...rows].slice(0, 2)) await clickText("Restore", await openMenu(row));
    expect(calls.restore).toEqual(["archived", "cancelled"]);

    await clickText("Delete permanently", await openMenu(rows[2]!));
    expect(calls.delete).toEqual([]);
    const dialog = document.querySelector('[role="dialog"]')!;
    await clickText("Cancel", dialog);
    expect(calls.delete).toEqual([]);
    await clickText("Delete permanently", await openMenu(rows[2]!));
    await clickText("Delete permanently", document.querySelector('[role="dialog"]')!);
    expect(calls.delete).toEqual(["upload"]);
  });
});

test("loads visible image thumbnails six at a time and uses an icon for large images", async () => {
  const originalFetch = globalThis.fetch;
  const requests: ReturnType<typeof deferred<Response>>[] = [];
  globalThis.fetch = Object.assign(
    () => {
      const request = deferred<Response>();
      requests.push(request);
      return request.promise;
    },
    { preconnect: originalFetch.preconnect }
  );
  const image = (index: number, byteSize: number) => fileEntry({
    id: `image-${index}`,
    assetRef: { ...asset, kind: "image", fileName: `${index}.png`, mimeType: "image/png", byteSize },
    file: { fileName: `${index}.png`, mimeType: "image/png", byteSize },
    systemTags: ["sys:image"],
  });
  try {
    await mount(<>{Array.from({ length: 8 }, (_, index) =>
      <LibraryFileIcon key={index} entry={image(index, index === 7 ? 11 * 1024 * 1024 : 128)} />
    )}</>);
    expect(requests).toHaveLength(0);
    await act(async () => { for (const reveal of [...visible]) reveal(); });
    expect(requests).toHaveLength(6);
    await act(async () => { requests[0]!.resolve(new Response("image")); });
    expect(requests).toHaveLength(7);
    await act(async () => { for (const request of requests.slice(1)) request.resolve(new Response("image")); });
    expect(host.querySelectorAll("img")).toHaveLength(7);
    expect(host.lastElementChild?.querySelector("img")).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Go submits a prefilled AssetRef without uploading local bytes and allows removal", async () => {
  const submissions: OutcomeIntakeInput[] = [];
  const client = { intake: async (input: OutcomeIntakeInput) => {
    submissions.push(input);
    return { outcome: outcomeFixture, turn: null };
  } };
  const form = () => <GoIntakeForm bots={[]} client={client} initialAttachments={[asset]} />;
  await mount(form());
  expect(host.querySelector('[aria-label="Attachments"]')?.textContent).toContain(asset.fileName);
  await act(async () => { host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  expect(submissions[0]?.attachments).toEqual([asset]);
  expect(calls.upload).toEqual([]);

  await mount(form());
  await click(host.querySelector('[aria-label="Remove attachment"]')!);
  expect(host.querySelector('[aria-label="Attachments"]')).toBeNull();
  expect(host.querySelector('button[type="submit"]')?.hasAttribute("disabled")).toBe(true);
});

test("autosaves note edits and waits for the latest Markdown before converting the note", async () => {
  const note: Extract<OutcomeDetail, { kind: "note" }> = {
    ...outcomeFixture, id: "note-1", kind: "note", status: "active", title: "Original title", kindMeta: {},
  };
  const updates: UpdateOutcomeInput[] = [];
  const conversions: ConvertOutcomeInput[] = [];
  const firstSave = deferred<OutcomeDetail>();
  const client = createOutcomeApi(async <Value,>(path: string, init?: RequestInit): Promise<Value> => {
    const payload = JSON.parse(String(init?.body));
    if (path.endsWith("/convert")) {
      conversions.push(payload);
      return { outcome: { ...outcomeFixture, id: note.id }, turn: null } as Value;
    }
    const update = payload as UpdateOutcomeInput;
    updates.push(update);
    if (updates.length === 1) return await firstSave.promise as Value;
    return { ...note, title: "Updated title", description: update.description, revision: update.expectedRevision + 1 } as Value;
  });
  await mount(<NotePanel outcome={note} client={client} bots={[{ id: "bot-1", name: "Research Bot" }]} onSaved={() => {}} />);
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Convert to outcome goal"]);
  await input(host.querySelector('input[aria-label="Note title"]')!, "Updated title");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); });
  expect(updates[0]).toMatchObject({ title: "Updated title", expectedRevision: note.revision });
  await input(host.querySelector('textarea[aria-label="Note body"]')!, "# Updated Markdown");
  await clickText("Convert to outcome goal");
  expect(conversions).toEqual([]);
  await act(async () => { firstSave.resolve({ ...note, title: "Updated title", revision: note.revision + 1 }); });
  expect(updates[1]).toMatchObject({ description: "# Updated Markdown", expectedRevision: note.revision + 1 });
  expect(updates[1]).not.toHaveProperty("title");
  expect(conversions[0]).toMatchObject({ targetKind: "standard", botId: "bot-1", expectedRevision: note.revision + 2 });
});

test("saves Markdown when the note editor closes before the autosave delay", async () => {
  const note: Extract<OutcomeDetail, { kind: "note" }> = {
    ...outcomeFixture, id: "note-1", kind: "note", status: "active", kindMeta: {},
  };
  const updates: UpdateOutcomeInput[] = [];
  const client = createOutcomeApi(async <Value,>(_path: string, init?: RequestInit): Promise<Value> => {
    const update = JSON.parse(String(init?.body)) as UpdateOutcomeInput;
    updates.push(update);
    return { ...note, description: update.description, revision: note.revision + 1 } as Value;
  });
  await mount(<NotePanel outcome={note} client={client} bots={[]} onSaved={() => {}} />);
  await input(host.querySelector('textarea[aria-label="Note body"]')!, "# Saved on close");
  expect(updates).toEqual([]);
  await unmount();
  root = undefined;
  expect(updates[0]).toMatchObject({ description: "# Saved on close", expectedRevision: note.revision });
});

test("link dialog searches outcomes and supports manual add/remove", async () => {
  function LinkHarness() {
    const [entry, setEntry] = useState(fileEntry);
    return <LibraryLinkDialog open entry={entry} onOpenChange={() => {}} onChanged={setEntry} />;
  }
  await mount(<LinkHarness />);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Search outcomes");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(calls.outcomes.at(-1)).toContain("limit=20");
  await clickText("Add link", dialog);
  expect(calls.linked).toEqual(["outcome-1"]);
  await clickText("Remove link", dialog);
  expect(calls.removed).toEqual(["outcome-1"]);
});

test("note index opens linked outcomes and loads child materials", async () => {
  const output = fileEntry({ sourceKind: "outcome_output", outcomeId: "outcome-1" });
  const entry = noteEntry({
    outcomeId: "note-1",
    linkedOutcomes: [{
      id: "outcome-1",
      title: "Linked goal",
      kind: "standard",
      status: "running",
      relation: "child",
      removable: false,
    }],
  });
  entries = [entry];
  listMaterials = async (query) => materialPage(query.outcomeId === "outcome-1" ? [output, fileEntry({ id: "unrelated", title: "Ordinary attachment" })] : entries);
  const opened: string[] = [];
  await mount(workspace((id) => opened.push(id)));
  await click(host.querySelector('button[aria-label="View linked outcomes"]')!);
  const popover = document.querySelector('[role="dialog"]')!;
  expect(opened).toEqual([]);
  expect(popover.textContent).toContain("Linked goal");
  expect(popover.textContent).toContain(output.title);
  expect(popover.textContent).not.toContain("Ordinary attachment");
  await clickText("Download file", popover);
  expect(calls.downloads[0]?.[0]?.fileName).toBe(asset.fileName);
  await clickText("Open item", popover);
  expect(opened).toEqual(["outcome-1"]);
  expect(calls.list.some((input) => input.outcomeId === "outcome-1")).toBe(true);
});
