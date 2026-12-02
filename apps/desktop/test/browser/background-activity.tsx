import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type {
  BotView,
  ChannelMessageView,
  ChannelView,
  RunItemView,
  RunView,
  SubagentActivityView,
} from "@outcomego/contracts";
import { CLIENT_CAPABILITIES } from "@outcomego/contracts/capabilities";
import { ChatPane } from "../../src/renderer/components/outcomego/chat-pane";
import { TooltipProvider } from "../../src/renderer/components/ui/tooltip";
import { I18nProvider } from "../../src/renderer/lib/i18n";
import { translateCurrent } from "../../src/renderer/lib/i18n-catalog";
import "../../src/renderer/styles.css";

const imageBytes = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII="),
  (byte) => byte.charCodeAt(0)
);
let imageTransfer: Promise<void> | null = null;
window.fetch = async (input) => {
  if (imageTransfer && /\/api\/v0\/assets\/[ab]{64}\?/.test(String(input))) {
    await imageTransfer;
    return new Response(imageBytes, { headers: { "content-type": "image/png" } });
  }
  throw new Error("Network disabled in background activity test");
};
const bot = {
  id: "research",
  name: "Research",
  icon: "helmet",
  color: "orange",
  status: "active",
  onboardingStatus: "completed",
} as BotView;
const channel = {
  id: "research-chat",
  kind: "bot_dm",
  name: bot.name,
  members: [{ botId: bot.id, ordinal: 0 }],
  createdAt: new Date().toISOString(),
  unreadCount: 0,
} as ChannelView;
const run = {
  id: "parent-run",
  channelId: channel.id,
  botId: bot.id,
  status: "running",
  createdAt: channel.createdAt,
} as RunView;
const task: SubagentActivityView = {
  id: "attempt",
  subagentId: "child",
  parentBotId: bot.id,
  parentRunId: run.id,
  parentChannelId: channel.id,
  parentToolCallId: "task-call",
  currentRunId: "child-run",
  description: "Refresh the contacts",
  subagentType: "executor",
  status: "running",
  summary: null,
  errorMessage: null,
  startedAt: channel.createdAt,
  completedAt: null,
  stoppedAt: null,
  createdAt: channel.createdAt,
  updatedAt: channel.createdAt,
};
let messages = [
  {
    id: "ack",
    sequence: "1",
    channelId: channel.id,
    sender: "agent",
    senderBotId: bot.id,
    sourceRunId: run.id,
    content: "The latest UPS verification is complete; the reply was delivered.",
    metadata: {},
    createdAt: channel.createdAt,
  },
] as ChannelMessageView[];
const botById = new Map([[bot.id, bot]]);
const names = new Map([[bot.id, bot.name]]);
const items = new Map<string, RunItemView[]>([
  [
    run.id,
    [
      {
        id: "search",
        runId: run.id,
        kind: "tool",
        status: "running",
        title: null,
        content: { tool: "WebSearch" },
        createdAt: channel.createdAt,
        updatedAt: channel.createdAt,
      },
    ],
  ],
]);
const imageItem: RunItemView = {
  id: "image",
  runId: run.id,
  kind: "tool",
  status: "running",
  title: null,
  content: { tool: "GenerateImage" },
  createdAt: channel.createdAt,
  updatedAt: channel.createdAt,
};
const root = createRoot(document.getElementById("root")!);
let activeRun: RunView | undefined;
let parkedRuns: RunView[] = [];
let tasks = [task];
let transcriptBehind = false;
const draw = () =>
  root.render(
    <StrictMode>
      <I18nProvider>
        <TooltipProvider>
          <main style={{ width: "min(100%, 800px)", height: "100vh", margin: "auto" }}>
            <ChatPane
              channel={channel}
              selectedBot={bot}
              botById={botById}
              agentNameById={names}
              capabilities={CLIENT_CAPABILITIES}
              messages={messages}
              runs={activeRun ? [...parkedRuns, activeRun] : parkedRuns}
              activeRun={activeRun}
              transcriptBehind={transcriptBehind}
              subagents={[...tasks]}
              itemsByRun={items}
              runtime={{
                server: "ready",
                database: "ready",
                queue: "ready",
                computer: "ready",
                inference: "ready",
              }}
              mutate={async (operation) => operation()}
              focusMessage={null}
            />
          </main>
        </TooltipProvider>
      </I18nProvider>
    </StrictMode>
  );
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const caption = () =>
  document.querySelector('[data-bot-thinking-slot][data-phase="visible"] [role="status"]')
    ?.textContent ?? null;
const reports: string[] = [];
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
async function expectVisible(selector: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const element = document.querySelector(selector);
    if (element && getComputedStyle(element).visibility === "visible") return;
    await pause(50);
  }
  throw new Error(`Expected visible ${selector}`);
}
async function expectCaption(expected: string | null, scenario: string) {
  draw();
  await pause(50);
  const expectedText = expected === null ? null : translateCurrent(expected);
  let shimmerState: string | undefined;
  for (let i = 0; i < 60; i++) {
    const label = document.querySelector("[data-bot-thinking] .bot-thinking-label");
    const shimmer = label?.querySelector(".bot-activity-shimmer");
    shimmerState = shimmer
      ? reducedMotion
        ? getComputedStyle(shimmer).animationName
        : getComputedStyle(shimmer).animationPlayState
      : undefined;
    // The caption is always shown, so it must be readable and animating without hover.
    const readable =
      expected === null ||
      (label &&
        Number(getComputedStyle(label).opacity) === 1 &&
        shimmerState === (reducedMotion ? "none" : "running"));
    const idle = expected !== null || !document.querySelector("[data-bot-thinking]");
    if (caption() === expectedText && readable && idle) {
      if (expected === null && /Waiting for a result|Follow-up scheduled|Follow-up pending/.test(document.body.innerText)) {
        throw new Error(`${scenario}: parked work must have no status`);
      }
      reports.push(scenario);
      return;
    }
    await pause(50);
  }
  throw new Error(
    `${scenario}: expected ${JSON.stringify(expectedText)}, received ${JSON.stringify(caption())}` +
      (shimmerState ? ` with shimmer ${shimmerState}` : "")
  );
}

const query = new URLSearchParams(location.search);
if (query.has("manual")) {
  if (query.get("manual") === "image") {
    activeRun = run;
    items.set(run.id, [imageItem]);
    document.documentElement.dataset.theme = query.has("dark") ? "dark" : "light";
    document.documentElement.classList.toggle("dark", query.has("dark"));
    messages[0] = { ...messages[0]!, content: "I’ll generate the sunset now." };
  }
  draw();
} else {
  (async () => {
    parkedRuns = [
      { ...run, id: "old-follow-up", status: "completed", requestState: "waiting", requestNextCheckAt: "2099-11-04T08:00:00Z" },
      { ...run, id: "latest-result", status: "completed", requestState: "complete" },
    ];
    tasks = Array.from({ length: 8 }, (_, i) => ({ ...task, id: `parked-${i}`, subagentId: `parked-${i}`, status: "waiting" as const }));
    if (new URLSearchParams(location.search).has("baseline")) {
      await expectCaption("Waiting for a result", "main reproduction: delivered latest reply plus old wait and eight parked children falsely shows activity");
    } else {
      await expectCaption(null, "patched reproduction: delivered latest reply plus old wait and eight parked children is idle");
      activeRun = run;
      await expectCaption("Searching the web", "patched reproduction: actual wake restores activity");
      activeRun = undefined;
      await expectCaption(null, "patched reproduction: wake completes and old follow-up stays silent");
    }
    if (new URLSearchParams(location.search).has("baseline")) {
      console.log("BACKGROUND_ACTIVITY_RESULT " + JSON.stringify({ passed: reports.length, reports }));
      return;
    }
    parkedRuns = [];
    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
      tasks = [task];
      activeRun = run;
      await expectCaption("Searching the web", `${theme}: foreground caption takes priority`);
      const searchItems = items.get(run.id)!;
      items.set(run.id, [...searchItems, imageItem]);
      await expectCaption("Generating a photo", `${theme}: active image tool has a dedicated caption`);
      const canvas = document.querySelector(".image-generation-activity");
      const light = canvas?.querySelector(".image-generation-activity-light");
      if (!canvas || !light || canvas.getBoundingClientRect().height < 80 ||
        getComputedStyle(light).animationName !== (reducedMotion ? "none" : "image-generation-light")) {
        throw new Error(`${theme}: image canvas must be visible and respect motion preferences`);
      }
      for (const status of ["completed", "failed", "cancelled"]) {
        items.set(run.id, [imageItem]);
        await expectCaption("Generating a photo", `${theme}: active image canvas before ${status}`);
        items.set(run.id, [...searchItems, { ...imageItem, status }]);
        await expectCaption("Searching the web", `${theme}: image ${status} restores the caption`);
        if (document.querySelector(".image-generation-activity")) {
          throw new Error(`${theme}: image canvas persisted after ${status}`);
        }
      }
      const fileName = "sunset.png";
      items.set(run.id, [imageItem]);
      await expectCaption("Generating a photo", `${theme}: generation starts the handoff`);
      items.set(run.id, [{
        ...imageItem,
        status: "completed",
        content: { tool: "GenerateImage", result: { details: { path: `/workspace/generated-images/${fileName}` } } },
      }]);
      await expectCaption("Preparing the image", `${theme}: canvas remains after tool completion`);
      parkedRuns = [{ ...run, status: "completed" }];
      activeRun = undefined;
      transcriptBehind = true;
      await expectCaption("Preparing the image", `${theme}: canvas remains while transcript catches up`);
      await expectVisible(".image-generation-activity:not([data-overlay])");
      let releaseImage!: () => void;
      imageTransfer = new Promise((resolve) => { releaseImage = resolve; });
      const earlierMessages = messages;
      messages = [...messages, {
        ...messages[0]!,
        id: "generated-image-message",
        sequence: "2",
        content: "",
        metadata: { attachments: [{
          assetId: (theme === "light" ? "a" : "b").repeat(64),
          fileName, kind: "image", mimeType: "image/png", byteSize: imageBytes.byteLength,
          width: 1200, height: 900,
        }] },
      }];
      transcriptBehind = false;
      draw();
      await expectVisible("[data-image-tile] .image-generation-activity[data-overlay]:not([data-ready])");
      if (document.querySelectorAll(".image-generation-activity").length !== 1) {
        throw new Error(`${theme}: expected a single canvas during attachment loading`);
      }
      releaseImage();
      await expectVisible("[data-image-tile]:has(.image-generation-activity[data-ready]) img");
      reports.push(`${theme}: the attachment replaces the canvas once the image loads`);
      imageTransfer = null;
      messages = earlierMessages;
      parkedRuns = [];
      items.set(run.id, searchItems);
      activeRun = undefined;
      await expectCaption(
        "Working in the background",
        `${theme}: work remains visible after the main reply`
      );
      for (const status of ["provisioning", "queued", "running"] as const) {
        tasks = [{ ...task, status }];
        await expectCaption(
          "Working in the background",
          `${theme}: ${status} task remains visible`
        );
      }
      tasks = [
        { ...task, status: "completed" },
        { ...task, id: "second", subagentId: "second" },
      ];
      await expectCaption(
        "Working in the background",
        `${theme}: another child keeps the indicator alive`
      );
      for (const status of ["completed", "failed", "stopped"] as const) {
        tasks = [task];
        await expectCaption(
          "Working in the background",
          `${theme}: restarted task becomes visible`
        );
        tasks = [{ ...task, status }];
        await expectCaption(null, `${theme}: ${status} clears the indicator`);
      }
      for (const patch of [
        { parentChannelId: "another-chat" },
        { parentBotId: "another-bot" },
      ]) {
        tasks = [{ ...task, ...patch }];
        await expectCaption(null, `${theme}: unrelated child stays excluded`);
      }
      tasks = [];
      await expectCaption(null, `${theme}: idle conversation stays idle`);
      tasks = Array.from({ length: 8 }, (_, i) => ({ ...task, id: `parked-${i}`, subagentId: `parked-${i}`, status: "waiting" as const }));
      await expectCaption(null, `${theme}: waiting-only children stay silent without a parent request`);
      tasks = [];
      const parked = { ...run, status: "completed", requestState: "waiting" } as RunView;
      for (const requestNextCheckAt of ["2099-11-04T08:00:00Z", "2020-01-01T00:00:00Z", null, "invalid"]) {
        parkedRuns = [{ ...parked, requestNextCheckAt }];
        await expectCaption(null, `${theme}: parked request with check ${requestNextCheckAt} stays silent`);
      }
      parkedRuns = [
        { ...parked, requestNextCheckAt: "2099-11-04T08:00:00Z" },
        { ...parked, id: "second-wait", requestNextCheckAt: "2099-11-05T08:00:00Z" },
        { ...run, id: "latest-reply", status: "completed", requestState: "complete" },
        { ...run, id: "blocked", status: "completed", requestState: "blocked" },
      ];
      tasks = Array.from({ length: 8 }, (_, i) => ({ ...task, id: `parked-${i}`, subagentId: `parked-${i}`, status: "waiting" as const }));
      await expectCaption(null, `${theme}: latest reply complete with older waits and eight parked children stays idle`);
      const parkedTasks = tasks;
      for (const status of ["queued", "running"] as const) {
        // A stale waiting request projection must not hide a genuinely active turn.
        activeRun = { ...parked, status };
        await expectCaption("Searching the web", `${theme}: ${status} wake restores foreground activity`);
        activeRun = undefined;
        await expectCaption(null, `${theme}: completed wake returns to idle with older waits`);
      }
      for (const status of ["provisioning", "queued", "running"] as const) {
        tasks = [...parkedTasks, { ...task, status }];
        await expectCaption("Working in the background", `${theme}: ${status} child takes priority over parked work`);
        tasks = parkedTasks;
        await expectCaption(null, `${theme}: parked children stay silent after ${status} child finishes`);
      }
      parkedRuns = [];
      tasks = [];
    }
    console.log(
      "BACKGROUND_ACTIVITY_RESULT " + JSON.stringify({ passed: reports.length, reports })
    );
  })().catch((error) =>
    console.log(
      "BACKGROUND_ACTIVITY_RESULT " +
        JSON.stringify({ error: String(error), stack: error.stack, reports })
    )
  );
}
