// Latency benchmark for the graphical tools. Run it in a disposable computer container:
// it starts its own private desktop under a temporary HOME and never touches a live bot's screen.
//
//   ITER=10 OUTCOMEGO_GRAPHICAL_TIMING=1 bun run scripts/bench-graphical-latency.ts
//
// It cannot measure model inference; the gap between two tool calls in production (logged as
// `gapMs` when OUTCOMEGO_GRAPHICAL_TIMING=1) is what model time looks like next to these numbers.
import { chown, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ScreenBroker } from "../src/screen-broker";
import { run } from "../src/screen/processes";
import { performComputerUseAction } from "../src/screen/actions";
import { captureDesktop } from "../src/screen/capture";
import { resizeImageForModel } from "../src/runtime/image-input";
import { BrowserUseSession } from "../src/browser/use";
import type { ComputerUseActionInput } from "@outcomego/contracts";

if (process.platform !== "linux") throw new Error("Run this benchmark inside the computer image");
process.env.OUTCOMEGO_GRAPHICAL_TIMING = "1";

const ITER = Number(process.env.ITER ?? 10);
const ONLY = process.env.ONLY?.split(",");
const want = (group: string) => !ONLY || ONLY.includes(group);

// ---- sample collection -------------------------------------------------------------------
const samples = new Map<string, number[]>();
const record = (name: string, ms: number) => {
  const list = samples.get(name) ?? [];
  list.push(ms);
  samples.set(name, list);
};

// The tracing helpers print one JSON line per call; fold those into the samples instead.
const realInfo = console.info.bind(console);
console.info = (...args: unknown[]) => {
  const line = typeof args[0] === "string" ? args[0] : "";
  if (line.startsWith('{"event":"graphical.timing"')) {
    const event = JSON.parse(line) as { kind: string; totalMs: number; phases?: Record<string, number>; actionMs?: number[]; actions?: string[] };
    record(`${event.kind} total`, event.totalMs);
    for (const [phase, ms] of Object.entries(event.phases ?? {})) record(`${event.kind} · ${phase}`, ms);
    event.actionMs?.forEach((ms, index) => record(`${event.kind} · action:${event.actions?.[index] ?? index}`, ms));
    return;
  }
  realInfo(...args);
};

const timeIt = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
  // Progress goes to stderr so a hung step is visible while the run is in flight.
  if (!samples.has(name)) console.error(`[bench] ${name}`);
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    record(name, performance.now() - startedAt);
  }
};

const repeat = async (times: number, operation: (index: number) => Promise<void>) => {
  for (let index = 0; index < times; index++) await operation(index);
};

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!;
const report = () => {
  const rows = [...samples.entries()].map(([name, values]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return { name, n: values.length, mean, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1)! };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const width = Math.max(...rows.map((row) => row.name.length));
  console.log(`${"metric".padEnd(width)}      n     mean      p50      p95      max   (ms)`);
  for (const row of rows) {
    console.log(`${row.name.padEnd(width)} ${String(row.n).padStart(6)} ${row.mean.toFixed(1).padStart(8)} ${row.p50.toFixed(1).padStart(8)} ${row.p95.toFixed(1).padStart(8)} ${row.max.toFixed(1).padStart(8)}`);
  }
  return rows;
};

// ---- scenarios ---------------------------------------------------------------------------
const home = await mkdtemp("/tmp/bench-graphical-");
// Desktop processes run as the ordinary agent account when the supervisor is root, as in production.
if (process.getuid?.() === 0) await chown(home, 1000, 1000);
const broker = new ScreenBroker(home);
const botId = "bench-bot";
let browser: BrowserUseSession | undefined;

const ASCII_SHORT = "hello world";
const ASCII_LONG = "The quick brown fox jumps over the lazy dog. ".repeat(3);
const CJK_SHORT = "你好世界";
const CJK_LONG = "今天的会议纪要已经整理完毕，请各位在下班前确认并反馈修改意见。";
const EMOJI = "测试😀";

try {
  // 1. Cold and warm session start.
  await timeIt("session · cold ensure (Xvfb+XFCE+VNC+noVNC)", () => broker.ensure(botId, "/workspace"));
  if (want("warm")) await repeat(ITER, () => timeIt("session · warm ensure (health probe)", () => broker.ensure(botId, "/workspace").then(() => undefined)));

  const env = await broker.commandEnvironment(botId, "/workspace");
  const display = Number(String(env.DISPLAY).replace(/^:/, ""));

  // 2. Process spawn overhead: what each xdotool call pays before it does any work.
  if (want("spawn")) {
    await repeat(ITER * 2, () => timeIt("spawn · xdotool getmouselocation", () => run("xdotool", ["getmouselocation"], { env }).then(() => undefined)));
    await repeat(ITER * 2, () => timeIt("spawn · /bin/true", () => run("/bin/true", [], { env }).then(() => undefined)));
  }

  // 3. Screenshot capture and the conversion the model boundary applies.
  if (want("capture")) {
    let png = Buffer.alloc(0);
    await repeat(ITER, async () => { png = await timeIt("capture · import png (full screen)", () => captureDesktop(display, env)); });
    record("capture · png bytes (empty desktop)", png.length);
    await repeat(ITER, async () => {
      const jpeg = await timeIt("capture · import jpg q80", () => run("import", ["-display", `:${display}`, "-window", "root", "-quality", "80", "jpg:-"], { env, captureStdout: true }));
      record("capture · jpg q80 bytes", jpeg.length);
    });
    await repeat(ITER, () => timeIt("image · resizeImageForModel(preserveDimensions)", () => resizeImageForModel(png, { webpWithoutCodec: "passthrough", preserveDimensions: true }).then(() => undefined)));
  }

  // 4. Desktop actions on a real text editor.
  if (want("desktop")) {
    await broker.act(botId, "/workspace", { action: "open_app", app: "editor" }, "agent");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const focus: ComputerUseActionInput = { action: "click", x: 600, y: 400 };
    await performComputerUseAction(focus, env);
    const single = async (label: string, action: ComputerUseActionInput) =>
      repeat(ITER, () => timeIt(`desktop · ${label}`, () => performComputerUseAction(action, env)));
    await single("click", { action: "click", x: 600, y: 400 });
    await single("move", { action: "move", x: 300, y: 300 });
    await single("key ctrl+a", { action: "key", key: "ctrl+a" });
    await single("scroll x3", { action: "scroll", x: 600, y: 400, direction: "down", amount: 3 });
    await single(`type ascii ${ASCII_SHORT.length} chars`, { action: "type", text: ASCII_SHORT });
    await single(`type ascii ${ASCII_LONG.length} chars`, { action: "type", text: ASCII_LONG });
    await single(`type cjk ${CJK_SHORT.length} chars`, { action: "type", text: CJK_SHORT });
    await single(`type cjk ${CJK_LONG.length} chars`, { action: "type", text: CJK_LONG });
    await single("type cjk+emoji (clipboard paste)", { action: "type", text: EMOJI });
    await single("type multiline ascii (3 lines)", { action: "type", text: "line one\nline two\nline three" });

    // Whole Computer-tool calls as the model sees them, including the settle wait and screenshot.
    const batches: Array<[string, ComputerUseActionInput[]]> = [
      ["click", [{ action: "click", x: 600, y: 400 }]],
      ["click+type+key", [{ action: "click", x: 600, y: 400 }, { action: "type", text: ASCII_SHORT }, { action: "key", key: "Return" }]],
      ["click+type cjk", [{ action: "click", x: 600, y: 400 }, { action: "type", text: CJK_LONG }]],
      ["screenshot only", [{ action: "screenshot" }]],
    ];
    for (const [label, actions] of batches) {
      await repeat(ITER, () => timeIt(`computer call · ${label}`, () => broker.actComputerUse(botId, "/workspace", actions).then(() => undefined)));
    }
    await repeat(ITER, () => timeIt("screenshot tool (broker.screenshot)", () => broker.screenshot(botId, "/workspace").then(() => undefined)));
  }

  // 5. Browser: launch, connect, then the usual observe/act cycle on a local page.
  if (want("browser")) {
    const page = `<!doctype html><title>bench</title><h1>Bench</h1>
      <input id=q aria-label="Query"><button onclick="document.getElementById('out').textContent=document.getElementById('q').value">Go</button>
      <p id=out></p>${"<p>filler paragraph for the accessibility tree</p>".repeat(60)}`;
    const url = `data:text/html;base64,${Buffer.from(page).toString("base64")}`;
    const artifacts = join(home, "screenshots");
    const endpoint = await timeIt("browser · launch chromium + CDP ready", () => broker.browserEndpointForAgent(botId, "/workspace"));
    browser = await timeIt("browser · connectOverCDP (BrowserUseSession.connect)", () => BrowserUseSession.connect(endpoint, artifacts));
    const exec = (name: string, args: Record<string, unknown>) => browser!.execute(name, args);
    await timeIt("browser · navigate", () => exec("browser_navigate", { url }));
    const refOf = (text: string, label: RegExp) => /\[ref=([^\]]+)\]/.exec(text.split("\n").find((line) => label.test(line)) ?? "")?.[1];
    const textOf = (result: Awaited<ReturnType<typeof exec>>) => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    const snapshot = await timeIt("browser · snapshot", () => exec("browser_snapshot", {}));
    const input = refOf(textOf(snapshot), /textbox/i);
    const button = refOf(textOf(snapshot), /button/i);
    if (!input || !button) throw new Error(`Could not find refs in snapshot:\n${textOf(snapshot).slice(0, 800)}`);
    await repeat(ITER, () => timeIt("browser · snapshot", () => exec("browser_snapshot", {}).then(() => undefined)));
    await repeat(ITER, () => timeIt("browser · type (fill)", () => exec("browser_type", { element: "Query", target: input, text: ASCII_SHORT }).then(() => undefined)));
    await repeat(ITER, () => timeIt("browser · type cjk (fill)", () => exec("browser_type", { element: "Query", target: input, text: CJK_LONG }).then(() => undefined)));
    await repeat(ITER, () => timeIt("browser · click", () => exec("browser_click", { element: "Go", target: button }).then(() => undefined)));
    await repeat(ITER, () => timeIt("browser · screenshot", () => exec("browser_take_screenshot", {}).then(() => undefined)));
    await repeat(ITER, () => timeIt("browser · navigate (data url)", () => exec("browser_navigate", { url }).then(() => undefined)));
  }
} finally {
  await broker.destroy(botId).catch(() => undefined);
  await rm(home, { recursive: true, force: true });
}

console.log(`\nLatency benchmark, ITER=${ITER}\n`);
const rows = report();
await writeFile("/tmp/bench-graphical-latency.json", JSON.stringify(rows, null, 2));
console.log("\nJSON written to /tmp/bench-graphical-latency.json");
// The Playwright driver child keeps the event loop alive after the browser group.
process.exit(0);
