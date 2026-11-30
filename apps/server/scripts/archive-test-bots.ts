// One-off cleanup of the fixture bots that database tests left in the debug database. They are
// retired through the product's own archive flow, so their runs, routines and computer-side files
// are handled as for any deleted bot. Without --apply nothing is changed.
//
// From the repository root. Before --apply, mount the share: bash scripts/dev/debug.sh mount
//   (set -a; . ./.env; set +a; bun apps/server/scripts/archive-test-bots.ts)
//   (set -a; . ./.env; set +a; bun apps/server/scripts/archive-test-bots.ts --apply)
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore } from "@outcomego/messaging";
import { Effect } from "effect";
import { BotService } from "../src/services/bot-service";

/** The rows found on 2026-11-30, each with the name its test gave it. */
const TARGETS = new Map([
  ["20ad956c-391e-4413-a43f-da3259e267b3", "Late settlement"],
  ["67539877-1788-4693-a134-e8bbf7e981f0", "Late settlement"],
  ["8b013c24-d18b-4f6c-af92-dc914f341357", "Product test test:55a227ac-9878-4870-b7a8-781ad12c2554"],
  ["c6f4f721-d782-4f8f-8998-865a363967a3", "Product test test:c55d6271-4796-48cb-9fb0-834ab73ea240"],
  ["6c035a93-463c-49d1-80c0-9a0faa3d19b1", "Product test test:105152e3-4d24-4fb8-b058-59b23c0315cb"],
  ["f39e6de4-365f-428f-a4f9-59571b481edf", "Product test test:4ab460d8-8a91-4550-97be-aea4bf1ed4d2"],
  ["885a7eb7-9742-4e4c-b46d-a93406ea5f6c", "Product test test:693d7b14-b984-407e-a3ec-d4a65198db8d"],
  ["d1a7fca2-83c5-49f1-9f7d-3ca569f2749d", "Lease fault fixture"],
  ["be382d23-c67c-4f00-95bc-94edecb44aa0", "Replacement 7"],
  ["e1f9eda8-cbfc-4e17-9aa8-0c9aa8321a4e", "Blocked child"],
]);

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; load the repository .env first`);
  return value;
};

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) throw new Error(`Unknown argument: ${args.join(" ")}`);
const apply = args.includes("--apply");

const databaseUrl = required("DATABASE_URL");
const prisma = createPrismaClient(databaseUrl);

/** Why a target is left alone, or null when it should be archived. */
async function reasonToSkip(id: string, name: string): Promise<string | null> {
  const bot = await prisma.bot.findUnique({
    where: { id },
    include: {
      subagentIdentity: { select: { id: true } },
      channelMemberships: { include: { channel: true } },
    },
  });
  if (!bot) return "not found";
  if (bot.name !== name) return `now named ${JSON.stringify(bot.name)}`;
  if (bot.subagentIdentity) return "is a subagent";
  if (bot.channelMemberships.some(({ channel }) => channel.kind === "bot_dm")) return "has a direct chat";
  // A row that was only marked archived by hand has no retirement record and still needs the flow.
  const retired = await prisma.retiredAgent.findUnique({ where: { id } });
  if (bot.status !== "archived" || !retired) return null;
  return retired.cleanupPending ? "already archived; the worker is still cleaning up" : "already archived";
}

async function archiveService(): Promise<BotService> {
  const computerUrl = required("OUTCOMEGO_COMPUTER_URL");
  const token = required("OUTCOMEGO_CONTROL_TOKEN");
  const workspaceRoot = required("OUTCOMEGO_WORKSPACE_ROOT");
  const agentData = new AgentDataStore(prisma, { root: required("OUTCOMEGO_AGENT_DATA_ROOT"), workspaceRoot });
  // Without the share, deleting an agent's files would "succeed" against a directory that is not there.
  const agents = join(agentData.root, "agents");
  if (!(await stat(agents).then((entry) => entry.isDirectory(), () => false))) {
    throw new Error(`${agents} does not exist; mount the share first: bash scripts/dev/debug.sh mount`);
  }
  const computerFetch = (path: string, init: RequestInit) =>
    fetch(`${computerUrl}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(10_000),
    });
  // Archiving never touches the job queue.
  return new BotService(prisma, undefined as never, workspaceRoot, computerFetch, agentData);
}

/** Read-only: other rows that look left behind by tests, and how far back the remaining data goes. */
async function report() {
  const ids = [...TARGETS.keys()];
  const others = await prisma.bot.findMany({
    where: {
      id: { notIn: ids },
      subagentIdentity: { is: null },
      OR: [
        { defaultDirectory: "/unused" },
        { defaultDirectory: { startsWith: "/tmp" } },
        { defaultDirectory: { startsWith: "/var/folders/" } },
        { status: { not: "archived" }, channelMemberships: { none: { channel: { kind: "bot_dm" } } } },
      ],
    },
    orderBy: { createdAt: "asc" },
  });
  console.log(`\nOther bots that look like test leftovers (not changed): ${others.length}`);
  for (const bot of others) {
    console.log(`  ${bot.id}  ${bot.status}  ${bot.createdAt.toISOString()}  ${bot.defaultDirectory}  ${bot.name}`);
  }
  // A truncating test removes everything older than itself, so old surviving rows narrow down any loss.
  const [bot, message] = await Promise.all([
    prisma.bot.findFirst({ where: { id: { notIn: ids } }, orderBy: { createdAt: "asc" } }),
    prisma.channelMessage.findFirst({ orderBy: { createdAt: "asc" } }),
  ]);
  console.log(`Oldest other bot: ${bot ? `${bot.createdAt.toISOString()}  ${bot.name}` : "none"}`);
  console.log(`Oldest chat message: ${message?.createdAt.toISOString() ?? "none"}`);
}

try {
  const { host, pathname } = new URL(databaseUrl);
  console.log(`Database ${host}${pathname}  (${apply ? "applying" : "dry run"})`);
  const service = apply ? await archiveService() : null;
  for (const [id, name] of TARGETS) {
    const skipped = await reasonToSkip(id, name);
    let outcome = skipped ? `skipped: ${skipped}` : "would archive";
    if (!skipped && service) {
      try {
        await Effect.runPromise(service.archive(id));
        const retired = await prisma.retiredAgent.findUnique({ where: { id } });
        outcome = retired?.cleanupPending ? "archived; cleanup pending, the worker retries it" : "archived and cleaned up";
      } catch (error) {
        outcome = `failed: ${String(error)}`;
        process.exitCode = 1;
      }
    }
    console.log(`  ${id}  ${name}  ->  ${outcome}`);
  }
  await report();
} finally {
  await prisma.$disconnect();
}
