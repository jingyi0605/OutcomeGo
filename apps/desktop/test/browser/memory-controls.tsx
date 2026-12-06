import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BotMemoryEntry, BotView } from "@outcomego/contracts";
import "../../src/renderer/styles.css";
import { refreshMemoryViews } from "../../src/renderer/lib/memory-events";

if (window.outcomego) throw new Error("Use an isolated synthetic fixture window");
let offline = false;
let delayReadsUntil = 0;
let failNextDelete = false;
const facts: Record<string, BotMemoryEntry[]> = {
  a: [
    {
      id: "0000000000000001",
      content: "For LANTERN, use metric units and start reports with the next action.",
      createdAt: Date.UTC(2026, 8, 14),
      kind: "profile",
    },
    {
      id: "0000000000000002",
      content: "[episode] The LANTERN rehearsal moved to Tuesday. Mira owns the release checklist.",
      createdAt: Date.UTC(2026, 8, 14),
      kind: "log",
    },
  ],
  b: [],
};
const curationState: Record<string, { enabled: boolean; time: string; lastStatus: string | null; lastRunAt: number | null; lastSkipReason: string | null }> = {
  a: { enabled: true, time: "03:00", lastStatus: null, lastRunAt: null, lastSkipReason: null },
  b: { enabled: true, time: "03:00", lastStatus: null, lastRunAt: null, lastSkipReason: null },
};
window.fetch = async (input, init) => {
  if (offline) throw new Error("Synthetic offline state");
  const path = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  ).pathname;
  const curationMatch = path.match(/^\/api\/v0\/bots\/(a|b)\/memory-curation(\/run)?$/);
  if (curationMatch) {
    const id = curationMatch[1]!;
    const current = curationState[id]!;
    if (curationMatch[2] && init?.method === "POST") {
      current.lastRunAt = Date.now();
      current.lastStatus = "skipped";
      current.lastSkipReason = "no_memory_changes";
      return Response.json({
        status: "skipped",
        runId: null,
        skipReason: "no_memory_changes",
        curation: { botId: id, ...current, timeZone: "UTC", nextRunAt: null, activeRunId: null, lastError: null },
      });
    }
    if (init?.method === "PATCH" && typeof init.body === "string") {
      const patch = JSON.parse(init.body) as { enabled?: boolean; time?: string };
      if (patch.enabled !== undefined) current.enabled = patch.enabled;
      if (patch.time !== undefined) current.time = patch.time;
    }
    return Response.json({ botId: id, ...current, timeZone: "UTC", nextRunAt: null, activeRunId: null, lastError: null });
  }
  const match = path.match(/^\/api\/v0\/bots\/(a|b)\/memories(?:\/([^/]+))?$/);
  if (!match) throw new Error("No external requests allowed in this fixture");
  const id = match[1]!;
  if (init?.method !== "DELETE" && delayReadsUntil > Date.now()) {
    await new Promise((resolve) => setTimeout(resolve, delayReadsUntil - Date.now()));
  }
  if (init?.method === "DELETE" && failNextDelete) {
    failNextDelete = false;
    throw new Error("Synthetic delete failed. Saved memories are unchanged.");
  }
  if (init?.method === "DELETE")
    facts[id] = match[2] ? facts[id]!.filter((fact) => fact.id !== match[2]) : [];
  return Response.json({ botId: id, memories: facts[id], total: facts[id]!.length, limit: 1000 });
};
const { BotMemoryButton } = await import("../../src/renderer/components/outcomego/bot-memory");

function Fixture() {
  const [id, setId] = useState("a");
  const [disconnected, setDisconnected] = useState(false);
  const [dark, setDark] = useState(false);
  const add = () => {
    facts[id]!.push({
      id: String(Date.now()).padStart(16, "0"),
      content: "A background turn saved the calibration key: JADE-4628.",
      createdAt: Date.UTC(2026, 8, 14),
      kind: "log",
    });
    refreshMemoryViews({
      sequence: "1",
      topic: "memory.changed",
      entityId: id,
      payload: { botId: id },
      createdAt: new Date().toISOString(),
    });
  };
  return (
    <main className="min-h-screen bg-background p-8 text-foreground">
      <div className="mx-auto max-w-xl space-y-4">
        <h1 className="text-xl font-semibold">Synthetic memory controls</h1>
        <p className="text-sm text-muted-foreground">
          Isolated UI fixture. No real bots or network data.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          <button onClick={() => setTimeout(add, 3000)}>Save in background in 3 seconds</button>
          <button
            onClick={() => {
              delayReadsUntil = Date.now() + 3000;
            }}
          >
            Delay next read
          </button>
          <button
            onClick={() => {
              failNextDelete = true;
            }}
          >
            Fail next delete
          </button>
          <button
            onClick={() => {
              offline = !offline;
              setDisconnected(offline);
            }}
          >
            Network: {disconnected ? "offline" : "online"}
          </button>
          <button onClick={() => refreshMemoryViews()}>Reconnect</button>
          <button onClick={() => setId(id === "a" ? "b" : "a")}>Switch bot</button>
          <button
            onClick={() => {
              setDark(!dark);
              document.documentElement.dataset.theme = dark ? "light" : "dark";
            }}
          >
            Theme
          </button>
        </div>
        <BotMemoryButton
          key={id}
          bot={{ id, name: id === "a" ? "LANTERN" : "Clean bot", status: "active" } as BotView}
          active
        />
      </div>
    </main>
  );
}
const root = createRoot(document.getElementById("root")!);
import.meta.hot?.dispose(() => root.unmount());
root.render(
  <StrictMode>
    <Fixture />
  </StrictMode>
);
