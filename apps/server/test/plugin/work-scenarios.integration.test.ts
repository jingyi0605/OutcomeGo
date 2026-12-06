import { afterEach, describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseListOutcomesQuery } from "@outcomego/contracts/outcomes";
import type { RequestProgressState } from "@outcomego/contracts/task-overview";
import { createPrismaClient, Prisma } from "@outcomego/db";
import { AgentDataStore, AgentMessaging, notifyRequestsNeedingOwner, RoutineService, updateFeatureSettings, type AutomationEvent } from "@outcomego/messaging";
import { Effect } from "effect";
import manifest from "../../../../packages/plugins/dsh-web/plugin.json";
import { ActivityService } from "../../src/services/activity-service";
import { OutcomeService } from "../../src/services/outcome-service";
import { PluginService } from "../../src/services/plugin-service";
import { PluginWorkNotifier } from "../../src/services/plugin/work-notify";
import { PluginWorkSyncer } from "../../src/services/plugin/work-sync";
import { PluginWebhookReceiver } from "../../src/services/plugin/work-webhook";
import { savePluginWebhookBaseUrl } from "../../src/services/plugin/work-webhook-url";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const cleanups: Array<() => unknown | Promise<unknown>> = [];
const tools = ["workspace_list", "session_list", "session_questions", "session_create", "session_answer", "message_cancel", "message_prioritize"];
const workspaceId = "visible";
const webhookTypes = {
  question: "session.question_asked", permission: "session.permission_requested", completed: "session.completed", failed: "session.failed",
} as const;
const questionData = { callId: "call-1", questions: [{ text: "Which environment?" }] };
const permissionData = { requestId: "approval-1", reason: "Permission to continue" };
const failureData = { errorCode: "TURN_FAILED", errorMessage: "The turn failed" };
const abortedData = { errorCode: "SESSION_ABORTED", errorMessage: "The session was interrupted." };
const completedData = { lastMessage: "The turn finished" };

afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

type Session = {
  sessionId: string;
  workspaceId: string;
  title: string;
  updatedAt: number;
  status: "running" | "idle";
  waiting?: boolean;
  agentId?: string;
  origin?: string;
  blank?: boolean;
};

function mockDshWeb(now: () => Date) {
  const token = crypto.randomUUID();
  const workspaces: Array<{ workspaceId: string; name: string; hidden?: boolean }> = [{ workspaceId, name: "Visible workspace" }];
  const sessions = new Map<string, Session>();
  const questions = new Map<string, string>();
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const state: {
    reachable: boolean;
    hasList: boolean;
    beforeList?: Promise<void>;
    beforeCreateResult?: (sessionId: string) => Promise<void>;
  } = { reachable: true, hasList: true };
  function session(sessionId: string, fields: Partial<Session> = {}) {
    const value: Session = { sessionId, workspaceId, title: sessionId, updatedAt: now().getTime(), status: "running", ...fields };
    sessions.set(sessionId, value);
    return value;
  }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
    if (!state.reachable) return new Response(null, { status: 503 });
    if (request.method === "GET") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const message = await request.json() as { id?: number | string; method: string; params?: { name: string; arguments: Record<string, unknown> } };
    const reply = (result: object) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock-dsh-web", version: "1.0.0" } });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "tools/list") return reply({ tools: tools.filter((tool) => state.hasList || tool !== "session_list").map((name) => ({ name, inputSchema: { type: "object" } })) });
    if (message.method !== "tools/call" || !message.params) return new Response(null, { status: 400 });
    const { name: tool, arguments: args } = message.params;
    calls.push({ tool, args });
    const sessionId = String(args.sessionId);
    const result = (payload: object) => reply({ content: [{ type: "text", text: JSON.stringify(payload) }] });
    switch (tool) {
      case "workspace_list": return result({ workspaces });
      case "session_list": {
        await state.beforeList;
        if (!state.hasList) return reply({ isError: true, content: [{ type: "text", text: "Unknown tool" }] });
        const offset = Number(args.offset);
        const limit = Number(args.limit);
        const ordered = [...sessions.values()].sort((left, right) => right.updatedAt - left.updatedAt);
        return result({ sessions: ordered.slice(offset, offset + limit), hasMore: offset + limit < ordered.length });
      }
      case "session_questions": {
        const callId = questions.get(sessionId);
        return result({ questions: callId ? [{ callId, state: "open" }] : [] });
      }
      case "session_create": {
        const created = session(String(args.prompt), { workspaceId: String(args.workspaceId), agentId: String(args.agentId) });
        await state.beforeCreateResult?.(created.sessionId);
        return result({ sessionId: created.sessionId });
      }
      case "session_answer": {
        if (questions.get(sessionId) !== args.callId) return reply({ isError: true, content: [{ type: "text", text: "Unknown question" }] });
        questions.delete(sessionId);
        return result({ success: true });
      }
      case "message_cancel": return result({ status: "cancelled", messageId: args.messageId });
      case "message_prioritize": return result({ status: "queued", messageId: args.messageId });
      default: return reply({ isError: true, content: [{ type: "text", text: "Unknown tool" }] });
    }
  } });
  cleanups.push(() => server.stop(true));
  return { token, endpoint: `${server.url.origin}/mcp`, workspaces, sessions, questions, calls, state, session };
}

async function fixture(options: { notify?: boolean; webhook?: boolean } = {}) {
  const db = createPrismaClient(databaseUrl!);
  cleanups.push(() => db.$disconnect());
  const policy = await db.featureSettings.findUnique({ where: { id: "global" } });
  cleanups.push(() => policy
    ? db.featureSettings.update({ where: { id: "global" }, data: { taskPolicy: policy.taskPolicy ?? Prisma.DbNull } })
    : db.featureSettings.deleteMany({ where: { id: "global" } }));
  const setPolicy = (taskPolicy: Parameters<typeof updateFeatureSettings>[1]["taskPolicy"]) => updateFeatureSettings(db, { taskPolicy });
  if (options.notify !== undefined) await setPolicy({ "pluginWork.notifyEnabled": options.notify });
  let clock = new Date(Date.now());
  const now = () => clock;
  const advance = (seconds: number) => { clock = new Date(clock.getTime() + seconds * 1_000); };
  const plugin = new PluginService(db);
  cleanups.push(plugin.close);
  const installation = await db.pluginInstallation.create({ data: {
    pluginKey: manifest.key, name: manifest.name, publisher: manifest.publisher, version: manifest.version, manifest,
  } });
  cleanups.push(() => db.pluginInstallation.deleteMany({ where: { id: installation.id } }));
  async function account(alias = "default", webhook = options.webhook ?? true) {
    const remote = mockDshWeb(now);
    const secret = randomBytes(32).toString("base64url");
    const connection = await db.pluginConnection.create({ data: {
      installationId: installation.id, connectorKey: manifest.connections[0]!.key, alias, name: manifest.name,
      transport: "http", authType: "token", status: "needs_auth", endpoint: manifest.connections[0]!.endpoint,
    } });
    const receiptsWhere = { scope: "plugin-work-webhook", key: { startsWith: `${connection.id}:` } };
    cleanups.push(async () => {
      await db.event.deleteMany({ where: { entityId: connection.id } });
      await db.idempotencyRecord.deleteMany({ where: receiptsWhere });
    });
    await Effect.runPromise(plugin.configuration.save(connection.id, { values: { mcpUrl: remote.endpoint, token: remote.token, ...(webhook ? { webhookSecret: secret } : {}) } }));
    expect(await Effect.runPromise(plugin.connect(connection.id))).toMatchObject({ status: "ready" });
    return {
      id: connection.id, alias, secret, remote,
      configuration: () => Effect.runPromise(plugin.configuration.get(connection.id)),
      connection: () => db.pluginConnection.findUniqueOrThrow({ where: { id: connection.id } }),
      receipts: () => db.idempotencyRecord.findMany({ where: receiptsWhere }),
      row: (externalId: string) => db.pluginWorkItem.findUniqueOrThrow({ where: { connectionId_externalId: { connectionId: connection.id, externalId } } }),
    };
  }
  const primary = await account();
  const channelIds: string[] = [];
  const dispatched: AutomationEvent[] = [];
  const refreshes: Array<{ connectionId: string; delayMs: number }> = [];
  const accepted: Promise<void>[] = [];
  let dispatch = async (_event: AutomationEvent) => {};
  let didSync = (_connectionId: string) => {};
  let syncer: PluginWorkSyncer;
  let receiver: PluginWebhookReceiver;
  let activity: ActivityService;
  function startServices() {
    const notifier = new PluginWorkNotifier(db, { now });
    syncer = new PluginWorkSyncer(db, plugin.callHostTool, { now, remoteTimeoutMs: 3_000, onSynced: async (id, confirmation) => {
      await notifier.evaluate(id, confirmation);
      didSync(id);
    } });
    activity = new ActivityService(db, undefined, undefined, undefined, syncer);
    receiver = new PluginWebhookReceiver(db, async (event) => {
      dispatched.push(event);
      await dispatch(event);
    }, (connectionId, { delayMs }) => refreshes.push({ connectionId, delayMs }), now, (connectionId) => {
      const task = notifier.evaluate(connectionId);
      accepted.push(task);
      return task;
    });
  }
  startServices();
  cleanups.push(async () => {
    await syncer.stop();
    await Promise.all(accepted);
  });

  function payload(eventType: string, id: string, data: object, fields: object = {}) {
    const listed = primary.remote.sessions.get(id);
    return { eventId: crypto.randomUUID(), eventType, occurredAt: now().toISOString(), agentId: "remote-agent",
      workspace: { id: listed?.workspaceId ?? workspaceId, name: "Visible workspace" }, session: { id, title: id }, data, ...fields };
  }
  type Account = Awaited<ReturnType<typeof account>>;
  async function send(body: object | string, target: Pick<Account, "id" | "secret"> = primary, timestamp = Math.floor(now().getTime() / 1000)) {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    const digest = createHmac("sha256", target.secret).update(`${timestamp}.`).update(raw).digest("hex");
    const envelope = typeof body === "string" ? {} : body as { eventId?: unknown; eventType?: unknown };
    const eventId = typeof envelope.eventId === "string" ? envelope.eventId : crypto.randomUUID();
    const eventType = typeof envelope.eventType === "string" ? envelope.eventType : "webhook.test";
    const response = await receiver.receive(target.id, new Request(`http://localhost/api/plugin-webhooks/${target.id}`, {
      method: "POST", body: raw, headers: {
        "Content-Type": "application/json",
        "X-CodingNS-Event-Id": eventId,
        "X-CodingNS-Delivery-Id": `${target.id}:${eventId}`,
        "X-CodingNS-Event-Type": eventType,
        "X-CodingNS-Timestamp": String(timestamp),
        "X-CodingNS-Signature": `sha256=${digest}`,
      },
    }));
    await Promise.all(accepted.splice(0));
    return response.status;
  }
  async function edge(type: keyof typeof webhookTypes, id: string, data: object, fields?: object, target?: Account) {
    expect(await send(payload(webhookTypes[type], id, data, fields), target)).toBe(200);
  }
  async function question(id: string, target = primary) {
    target.remote.questions.set(id, questionData.callId);
    await edge("question", id, questionData, undefined, target);
  }
  async function bot() {
    const root = await mkdtemp(join(tmpdir(), "work-scenarios-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const stored = await db.bot.create({ data: { name: "Fixture Bot", defaultDirectory: root, status: "active", onboardingStatus: "completed", conversation: { create: {} } }, include: { conversation: true } });
    cleanups.push(() => db.bot.delete({ where: { id: stored.id } }));
    const channel = await db.channel.create({ data: { kind: "bot_dm", directKey: `bot:${stored.id}`, name: "Originating channel", members: { create: { botId: stored.id, ordinal: 0 } } } });
    channelIds.push(channel.id);
    cleanups.push(async () => {
      await db.event.deleteMany({ where: { entityId: channel.id } });
      await db.channel.delete({ where: { id: channel.id } });
    });
    const progress = (state: RequestProgressState) => ({ state, summary: "Fixture request", ...(state === "blocked" ? { blockSource: "user" } : {}) });
    async function run(state?: RequestProgressState, outcomeId?: string) {
      const message = await db.message.create({ data: { conversationId: stored.conversation!.id, botId: stored.id, role: "user", content: "Do the fixture work", status: "completed" } });
      return db.run.create({ data: { botId: stored.id, channelId: channel.id, conversationId: stored.conversation!.id, userMessageId: message.id, status: "completed",
        ...(state ? { requestProgress: progress(state), requestRevision: 1 } : {}), outcomeId,
      } });
    }
    const invoke = (runId: string, toolName: string, args: object, target = primary, callId = crypto.randomUUID()) =>
      plugin.invoke({ botId: stored.id, connectionId: target.id, runId, callId, toolName, arguments: args });
    const create = (runId: string, id: string, target = primary) => invoke(runId, "session_create", { workspaceId, prompt: id, agentId: "bot-display-label" }, target);
    async function subscribe(id: string, target = primary) {
      const data = new AgentDataStore(db, { root: join(root, "data"), workspaceRoot: root });
      await data.writeRootSettings({});
      await data.initializeBot(stored.id);
      const messaging = new AgentMessaging(db, { send: async () => crypto.randomUUID(), sendDebounced: async () => crypto.randomUUID() } as never, data);
      const routines = new RoutineService(db, messaging, data);
      dispatch = (event) => routines.dispatchEventToAll(event).then(() => undefined);
      return routines.mutate(stored.id, crypto.randomUUID(), null, {
        action: "create", name: `Watch ${id}`, prompt: "Respond to DSH-WEB events",
        trigger: { type: "plugin", plugin: manifest.key, resourceIds: [id], accountKeys: [target.alias] },
      }) as Promise<{ id: string }>;
    }
    return { id: stored.id, channel, run, create, invoke, subscribe,
      setProgress: (id: string, state: RequestProgressState) => db.run.update({ where: { id }, data: { requestProgress: progress(state), requestRevision: { increment: 1 } } }),
    };
  }

  const activityList = (query: Parameters<ActivityService["list"]>[0] = {}) => activity.list(query, now());
  const queue = () => activity.needsMe(now());
  const standalone = async () => (await activityList()).pluginWork ?? [];
  const needs = async () => (await queue()).pluginWork ?? [];
  const facts = () => db.channelNotification.findMany({ where: { OR: [
    { channelId: { in: channelIds } }, { key: { startsWith: "plugin_work:" } },
  ] }, orderBy: { sequence: "asc" } });
  return {
    db, plugin, account, now, advance, primary, remote: primary.remote, bot, payload, send, edge, question, dispatched, refreshes,
    setPolicy, facts, queue, needs, standalone, activity: activityList,
    folded: (requestRunId: string) => activity.foldedPluginWork({ requestRunId }, {}, now()),
    outcomeWork: (outcomeId: string) => activity.foldedPluginWork({ outcomeId }, {}, now()),
    ack: (id: string, revision: number) => activity.acknowledgePluginWork(id, revision),
    stopRequest: (id: string) => activity.stopRequest(id),
    poll: async (seconds = 0) => { advance(seconds); await syncer.pollDue(); },
    runWebhookRefresh: (index: number) => syncer.requestRefresh(refreshes[index]!.connectionId),
    nextSync: () => { const next = Promise.withResolvers<string>(); didSync = next.resolve; return next.promise; },
    restart: async () => { await syncer.stop(); startServices(); },
  };
}

describe.skipIf(!databaseUrl)("DSH-WEB Spec 005.7 scene matrix", () => {
  test("A1 running external work is grouped by DSH-WEB workspace", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("external", { agentId: "bot-display-label" });
    await scene.poll();
    expect(await scene.standalone()).toEqual([expect.objectContaining({
      plugin: manifest.key, workspaceId, workspaceName: "Visible workspace", display: "working", origin: "external",
    })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A2 A4 external question shows one mirrored row, then polling clears it after the owner answers", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("question");
    await scene.poll();
    const [running] = await scene.standalone();
    await scene.question("question");
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "waiting_owner" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ key: running!.id, zone: "blocked", attention: "question", reason: questionData.questions[0]!.text })]);
    await scene.poll(90);
    expect(await scene.needs()).toHaveLength(1);
    scene.remote.questions.delete("question");
    await scene.poll(19);
    expect(await scene.needs()).toHaveLength(1);
    await scene.poll(1);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "working" })]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A3 A6 external permission remains blocked mid-turn, clears on idle or a new turn", async () => {
    const scene = await fixture({ notify: true });
    const original = scene.remote.session("permission");
    await scene.poll();
    const [running] = await scene.standalone();
    await scene.edge("permission", "permission", permissionData);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "waiting_owner" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ key: running!.id, zone: "blocked", attention: "permission" })]);
    await scene.poll(90);
    expect(await scene.needs()).toHaveLength(1);
    scene.remote.session("permission", { status: "idle", updatedAt: original.updatedAt });
    await scene.poll(20);
    expect(await scene.needs()).toEqual([]);
    expect((await scene.activity({ includeAll: true })).pluginWork).toEqual([expect.objectContaining({ id: running!.id, display: "idle" })]);
    scene.remote.session("permission");
    await scene.poll(60);
    await scene.edge("permission", "permission", { ...permissionData, requestId: "approval-2" });
    scene.advance(1);
    scene.remote.session("permission");
    await scene.poll(19);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "working" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A5 A7 external failure shows its code once and a newer turn clears the exception", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("retry");
    await scene.poll();
    const [running] = await scene.standalone();
    await scene.edge("failed", "retry", failureData);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "failed" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ key: running!.id, zone: "exception", attention: "error", reason: "TURN_FAILED: The turn failed" })]);
    await scene.poll(90);
    expect(await scene.needs()).toHaveLength(1);
    scene.advance(1);
    scene.remote.session("retry");
    await scene.poll(19);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ id: running!.id, display: "working" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A8 A9 A10 each completed round enters review and the next round reuses the activity row", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("multi-turn");
    scene.remote.session("question");
    scene.remote.session("failure");
    await scene.poll();
    await scene.question("question");
    await scene.edge("failed", "failure", failureData);
    const original = (await scene.standalone()).find(({ title }) => title === "multi-turn")!;
    let previousRevision = 0;
    for (const round of [1, 2, 3]) {
      scene.advance(1);
      await scene.edge("completed", "multi-turn", { lastMessage: `Finished round ${round}` });
      const visible = (await scene.standalone()).filter(({ title }) => title === "multi-turn");
      expect(visible).toEqual([expect.objectContaining({ id: original.id, display: "completed", summary: `Finished round ${round}` })]);
      const needs = await scene.needs();
      expect(needs.map(({ zone }) => zone)).toEqual(["exception", "blocked", "review"]);
      expect(needs.at(-1)).toMatchObject({ key: original.id, state: "completed", reason: `Finished round ${round}` });
      expect(needs.at(-1)!.revision).toBeGreaterThan(previousRevision);
      previousRevision = needs.at(-1)!.revision;
      scene.advance(1);
      scene.remote.session("multi-turn");
      await scene.poll(18);
      expect((await scene.standalone()).filter(({ title }) => title === "multi-turn")).toEqual([expect.objectContaining({ id: original.id, display: "working" })]);
      expect((await scene.needs()).map(({ zone }) => zone)).toEqual(["exception", "blocked"]);
    }
    expect(await scene.facts()).toEqual([]);
  });

  test("A11 A12 acknowledgement is local and applies only to that revision", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("reopened");
    await scene.poll();
    await scene.question("reopened");
    const row = await scene.primary.row("reopened");
    const calls = scene.remote.calls.length;
    await expect(scene.ack(row.id, row.revision - 1)).rejects.toMatchObject({ status: 409 });
    expect(await scene.ack(row.id, row.revision)).toEqual({ acknowledged: true, revision: row.revision });
    expect(await scene.ack(row.id, row.revision)).toEqual({ acknowledged: true, revision: row.revision });
    expect(await scene.needs()).toEqual([]);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "waiting_owner", needsOwner: false })]);
    expect(scene.remote.calls).toHaveLength(calls);
    expect(scene.remote.questions.get("reopened")).toBe(questionData.callId);
    scene.advance(1);
    await scene.edge("failed", "reopened", failureData);
    expect(await scene.needs()).toEqual([expect.objectContaining({ key: `plugin_work:${row.id}`, revision: row.revision + 1, zone: "exception" })]);
    await scene.ack(row.id, row.revision + 1);
    scene.advance(1);
    await scene.edge("question", "reopened", { ...questionData, callId: "call-new" });
    expect(await scene.needs()).toEqual([expect.objectContaining({ key: `plugin_work:${row.id}`, revision: row.revision + 2, zone: "blocked" })]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A13 A15 missing and hidden work disappears, while blank and subagent sessions never enter the mirror", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.workspaces.push({ workspaceId: "hide-later", name: "Hide later" });
    scene.remote.session("archived");
    scene.remote.session("deleted");
    scene.remote.session("hidden", { workspaceId: "hide-later" });
    scene.remote.session("blank", { blank: true });
    scene.remote.session("child", { origin: "subagent" });
    await scene.poll();
    expect((await scene.standalone()).map(({ title }) => title).sort()).toEqual(["archived", "deleted", "hidden"]);
    expect(await scene.db.pluginWorkItem.count({ where: { connectionId: scene.primary.id } })).toBe(3);
    for (const id of ["archived", "deleted", "hidden"]) await scene.question(id);
    expect(await scene.needs()).toHaveLength(3);
    scene.remote.sessions.delete("archived");
    scene.remote.sessions.delete("deleted");
    scene.remote.workspaces[1]!.hidden = true;
    await scene.poll(20);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("A14 completion ages out of both 24-hour windows", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("old");
    await scene.poll();
    await scene.edge("completed", "old", completedData);
    scene.remote.session("old", { status: "idle" });
    await scene.poll(86_399);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "completed" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ zone: "review" })]);
    await scene.poll(60);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B1 B2 plugin creation folds under the existing request and creates no owner work", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    const before = await Promise.all([scene.db.outcome.count(), scene.db.groupTask.count(), scene.db.run.count(), scene.db.run.count({ where: { requestRevision: { gt: 0 } } })]);
    await bot.create(run.id, "bot-created");
    scene.remote.sessions.get("bot-created")!.agentId = "unrelated-remote-agent";
    await scene.poll();
    const row = await scene.primary.row("bot-created");
    expect(row).toMatchObject({ origin: "bot", botId: bot.id, requestRunId: run.id, actorLabel: "unrelated-remote-agent" });
    expect(await scene.standalone()).toEqual([]);
    expect((await scene.activity()).items).toEqual([expect.objectContaining({ id: `request:${run.id}`, foldedWork: { total: 1, working: 1, waitingOwner: 0, failed: 0, completed: 0 } })]);
    expect((await scene.folded(run.id)).items).toEqual([expect.objectContaining({ id: `plugin_work:${row.id}`, display: "working" })]);
    expect((await scene.queue()).items).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    expect(await Promise.all([scene.db.outcome.count(), scene.db.groupTask.count(), scene.db.run.count(), scene.db.run.count({ where: { requestRevision: { gt: 0 } } })])).toEqual(before);
  });

  test("B1 B5 a goal-only session stays in its goal summary after handoff", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const goal = await scene.db.outcome.create({ data: { botId: bot.id, ownerId: "local", title: "Original goal" } });
    const run = await bot.run(undefined, goal.id);
    await bot.create(run.id, "goal-session");
    await bot.subscribe("goal-session");
    await scene.poll();
    expect(await scene.primary.row("goal-session")).toMatchObject({ origin: "bot", runId: run.id, requestRunId: null, outcomeId: goal.id });
    expect((await scene.activity()).outcomeFoldedWork).toEqual({ [goal.id]: { total: 1, working: 1, waitingOwner: 0, failed: 0, completed: 0 } });
    expect((await scene.outcomeWork(goal.id)).items).toEqual([expect.objectContaining({ title: "goal-session", display: "working" })]);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    await scene.question("goal-session");
    await scene.poll(90);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    await scene.poll(510);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "goal-session", zone: "blocked", botId: bot.id })]);
    expect((await scene.activity()).outcomeFoldedWork?.[goal.id]).toMatchObject({ total: 1, waitingOwner: 1 });
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.facts()).toEqual([expect.objectContaining({ channelId: bot.channel.id, kind: "plugin_work" })]);
  });

  test("B3 B4 subscribed Bot wakes from the webhook, then answers within the handoff window", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "bot-answer");
    const routine = await bot.subscribe("bot-answer");
    await scene.poll();
    const syncedAt = scene.now();
    await scene.question("bot-answer");
    const [execution] = await scene.db.routineExecution.findMany({ where: { routineId: routine.id } });
    expect(execution?.runId).toBeTruthy();
    expect((await scene.primary.connection()).workSyncedAt).toEqual(syncedAt);
    expect((await scene.folded(run.id)).items).toEqual([expect.objectContaining({
      display: "waiting_owner", needsOwner: false, handoffUntil: new Date(scene.now().getTime() + 600_000).toISOString(),
    })]);
    await scene.poll(90);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    await bot.invoke(execution!.runId!, "session_answer", { sessionId: "bot-answer", callId: questionData.callId, answer: { environment: "test" } });
    expect(await scene.needs()).toEqual([]);
    await scene.poll(20);
    expect((await scene.folded(run.id)).items).toEqual([expect.objectContaining({ display: "working" })]);
    expect(scene.remote.questions.has("bot-answer")).toBe(false);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B5 handoff expiry appears under the request and alerts in the originating channel", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "handoff");
    await bot.subscribe("handoff");
    await scene.poll();
    await scene.question("handoff");
    await scene.poll(599);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    await scene.poll(20);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "handoff", zone: "blocked", origin: "bot", botId: bot.id })]);
    expect(await scene.facts()).toEqual([expect.objectContaining({ channelId: bot.channel.id, kind: "plugin_work" })]);
    expect((await scene.activity()).items.find(({ id }) => id === `request:${run.id}`)?.foldedWork).toMatchObject({ total: 1, waitingOwner: 1 });
    expect(await scene.standalone()).toEqual([]);
  });

  test("B6 unsubscribed Bot question enters the queue immediately and alerts only after fresh confirmation", async () => {
    const scene = await fixture();
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "unsubscribed");
    await scene.poll();
    await scene.question("unsubscribed");
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "unsubscribed", zone: "blocked", origin: "bot", botId: bot.id })]);
    await scene.poll(90);
    expect(await scene.facts()).toEqual([]);
    await scene.setPolicy({ "pluginWork.notifyEnabled": true });
    await bot.invoke(run.id, "session_answer", { sessionId: "unsubscribed", callId: questionData.callId, answer: {} });
    await scene.poll(20);
    scene.remote.questions.set("unsubscribed", "next-call");
    await scene.edge("question", "unsubscribed", { ...questionData, callId: "next-call" });
    expect(await scene.facts()).toEqual([]);
    await scene.poll(89);
    expect(await scene.facts()).toEqual([]);
    await scene.poll(20);
    expect(await scene.facts()).toEqual([expect.objectContaining({ kind: "plugin_work", channelId: bot.channel.id })]);
    expect((await scene.activity()).items[0]?.foldedWork).toMatchObject({ total: 1, waitingOwner: 1 });
    expect(await scene.standalone()).toEqual([]);
  });

  test("B7 escalated request absorbs the folded session and owns the only notification", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "escalated");
    await scene.poll();
    await scene.question("escalated");
    await bot.setProgress(run.id, "blocked");
    expect(await notifyRequestsNeedingOwner(scene.db, scene.now())).toBe(1);
    await scene.poll(90);
    expect((await scene.queue()).items).toEqual([expect.objectContaining({ key: `request:${run.id}`, source: "request", zone: "blocked" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.standalone()).toEqual([]);
    expect((await scene.folded(run.id)).items).toEqual([expect.objectContaining({ display: "waiting_owner" })]);
    expect((await scene.activity()).items[0]?.foldedWork).toMatchObject({ total: 1, waitingOwner: 1 });
    expect(await scene.facts()).toEqual([expect.objectContaining({ kind: "request", channelId: bot.channel.id })]);
  });

  test("B8 B9 B14 completed, interrupted, and auto-rejected permission sessions stay out of the queue", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    for (const id of ["completed", "interrupted", "permission"]) await bot.create(run.id, id);
    await scene.poll();
    await scene.edge("completed", "completed", completedData);
    await scene.edge("failed", "interrupted", abortedData);
    await scene.edge("permission", "permission", permissionData);
    await scene.poll(90);
    expect((await scene.folded(run.id)).items.map(({ title, display, needsOwner }) => [title, display, needsOwner]).sort()).toEqual([
      ["completed", "completed", false], ["interrupted", "interrupted", false], ["permission", "waiting_owner", false],
    ]);
    expect((await scene.activity()).items[0]?.foldedWork).toMatchObject({ total: 3, completed: 2, waitingOwner: 1 });
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B10 stopped request leaves its session standalone with Bot handoff, permission, completion, and channel rules", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "orphan");
    await bot.subscribe("orphan");
    await scene.poll();
    expect(await scene.standalone()).toEqual([]);
    await scene.stopRequest(run.id);
    expect((await scene.activity()).items).toEqual([]);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: "orphan", display: "working", origin: "bot", botId: bot.id })]);
    await scene.edge("permission", "orphan", permissionData);
    expect(await scene.needs()).toEqual([]);
    await scene.question("orphan");
    await scene.poll(90);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    await scene.poll(510);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "orphan", zone: "blocked", origin: "bot" })]);
    expect(await scene.facts()).toEqual([expect.objectContaining({ channelId: bot.channel.id, kind: "plugin_work" })]);
    scene.remote.questions.delete("orphan");
    scene.advance(1);
    await scene.edge("completed", "orphan", completedData);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: "orphan", display: "completed", origin: "bot" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toHaveLength(1);
  });

  test("B10 completed request leaves its still-running session standalone", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "still-running");
    await scene.poll();
    expect((await scene.folded(run.id)).items).toHaveLength(1);
    await bot.setProgress(run.id, "complete");
    expect((await scene.activity()).items).toEqual([expect.objectContaining({ id: `request:${run.id}`, state: "completed" })]);
    expect((await scene.folded(run.id)).items).toEqual([]);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: "still-running", display: "working", origin: "bot", botId: bot.id })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B11 a list observed before the create receipt is treated as external until attribution catches up", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    const remoteCreated = Promise.withResolvers<string>();
    const releaseReceipt = Promise.withResolvers<void>();
    scene.remote.state.beforeCreateResult = async (id) => {
      remoteCreated.resolve(id);
      await releaseReceipt.promise;
    };
    const creating = bot.create(run.id, "receipt-late");
    try {
      await Promise.race([remoteCreated.promise, creating]);
      await scene.poll();
      await scene.question("receipt-late");
      expect(await scene.primary.row("receipt-late")).toMatchObject({ origin: "external", attributedAt: null });
      expect(await scene.needs()).toEqual([expect.objectContaining({ origin: "external", title: "receipt-late" })]);
      expect(await scene.standalone()).toHaveLength(1);
      await scene.poll(60);
      expect(await scene.facts()).toEqual([]);
    } finally {
      releaseReceipt.resolve();
      await creating;
    }
    await scene.poll(20);
    expect(await scene.primary.row("receipt-late")).toMatchObject({ origin: "bot", runId: run.id, botId: bot.id });
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ origin: "bot", botId: bot.id })]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B12 D3 queued cancel and prioritize leave the current turn untouched, and the mock tool snapshot offers no interrupt", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "queued-message");
    await scene.poll();
    const before = await scene.folded(run.id);
    const callId = crypto.randomUUID();
    await bot.invoke(run.id, "message_cancel", { sessionId: "queued-message", messageId: "queued-only" }, scene.primary, callId);
    await bot.invoke(run.id, "message_prioritize", { sessionId: "queued-message", messageId: "different-queued", priority: 10 });
    expect(await scene.db.pluginInvocation.findUnique({ where: { callId } })).toMatchObject({ toolName: "message_cancel", botId: bot.id, status: "completed" });
    await expect(bot.invoke(run.id, "session_interrupt", { sessionId: "queued-message" })).rejects.toMatchObject({ status: 404, code: "plugin_tool_not_found" });
    await scene.poll(60);
    expect(await scene.folded(run.id)).toEqual({ items: [expect.objectContaining({ id: before.items[0]!.id, display: "working" })] });
    expect(await scene.primary.row("queued-message")).toMatchObject({ state: "working", revision: 1 });
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("B13 separately created goal and Bot session are both represented", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run("working");
    const goal = await scene.db.outcome.create({ data: { botId: bot.id, ownerId: "local", title: "Separately created goal", kind: "standard" } });
    await bot.create(run.id, "same-work-as-goal");
    await scene.poll();
    const goals = await Effect.runPromise(new OutcomeService(scene.db).list(parseListOutcomesQuery(new URLSearchParams({ botId: bot.id }))));
    expect(goals.items).toEqual([expect.objectContaining({ id: goal.id, title: "Separately created goal" })]);
    expect((await scene.activity()).items[0]?.foldedWork?.total).toBe(1);
    expect((await scene.folded(run.id)).items).toEqual([expect.objectContaining({ title: "same-work-as-goal" })]);
    expect(await scene.primary.row("same-work-as-goal")).toMatchObject({ outcomeId: null, requestRunId: run.id });
  });

  test("C1 C2 C3 outage hides the queue, recovery removes handled work and restores outstanding revisions", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run();
    await bot.create(run.id, "already-notified");
    await bot.create(run.id, "not-notified");
    scene.remote.session("owner-resolved");
    scene.remote.session("external-still-open");
    await scene.poll();
    await scene.question("already-notified");
    await scene.poll(90);
    const original = await scene.facts();
    expect(original).toHaveLength(1);
    await scene.question("not-notified");
    await scene.question("owner-resolved");
    await scene.question("external-still-open");
    expect(await scene.needs()).toHaveLength(4);
    scene.remote.state.reachable = false;
    const lastGood = scene.now().toISOString();
    await scene.poll(300);
    expect(await scene.needs()).toHaveLength(4);
    await scene.poll(1);
    expect((await scene.queue()).pluginWorkSync).toEqual([expect.objectContaining({ stale: true, syncedAt: lastGood, plugin: manifest.key })]);
    expect(await scene.standalone()).toHaveLength(4);
    expect((await scene.standalone()).every(({ display, syncedAt }) => display === "unknown" && syncedAt === lastGood)).toBe(true);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual(original);

    scene.remote.questions.delete("owner-resolved");
    scene.remote.state.reachable = true;
    await scene.poll(60);
    expect((await scene.queue()).pluginWorkSync).toEqual([expect.objectContaining({ stale: false, syncedAt: scene.now().toISOString() })]);
    expect(await scene.standalone()).toContainEqual(expect.objectContaining({ title: "owner-resolved", display: "working", needsOwner: false }));
    expect((await scene.needs()).map(({ title }) => title).sort()).toEqual(["already-notified", "external-still-open", "not-notified"]);
    expect(await scene.facts()).toEqual([original[0], expect.objectContaining({ channelId: bot.channel.id, payload: expect.objectContaining({ count: 1 }) })]);
    expect((await scene.primary.row("not-notified")).notifiedRevision).toBe((await scene.primary.row("not-notified")).revision);
  });

  test("C4 an activity read after 30 seconds returns cached data and the real syncer refreshes it in the background", async () => {
    const scene = await fixture();
    scene.remote.session("refresh", { title: "Cached title" });
    await scene.poll();
    const previous = scene.now().toISOString();
    scene.remote.session("refresh", { title: "Refreshed title" });
    scene.advance(30);
    expect((await scene.activity()).pluginWorkSync?.[0]?.syncedAt).toBe(previous);
    expect(scene.remote.calls.filter(({ tool }) => tool === "session_list")).toHaveLength(1);
    scene.advance(1);
    const listGate = Promise.withResolvers<void>();
    scene.remote.state.beforeList = listGate.promise;
    const committed = scene.nextSync();
    try {
      const cached = await scene.activity();
      expect(cached.pluginWork).toEqual([expect.objectContaining({ title: "Cached title", syncedAt: previous })]);
      expect(cached.pluginWorkSync).toEqual([expect.objectContaining({ syncedAt: previous, stale: false })]);
    } finally {
      listGate.resolve();
    }
    expect(await committed).toBe(scene.primary.id);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: "Refreshed title", syncedAt: scene.now().toISOString() })]);
    expect(scene.remote.calls.filter(({ tool }) => tool === "session_list")).toHaveLength(2);
  });

  test("C5 unsupported list backs off 15 minutes while signed edges can use the last validated workspace scope", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.state.hasList = false;
    await scene.poll();
    expect((await scene.primary.connection()).status).toBe("ready");
    expect((await scene.primary.connection()).workSyncedAt).toBeNull();
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    await scene.edge("completed", "cold-scope", completedData);
    expect(await scene.primary.receipts()).toEqual([]);
    expect(scene.dispatched).toEqual([]);
    expect(await scene.db.pluginWorkItem.count()).toBe(0);
    await scene.poll(899);
    expect(scene.remote.calls.filter(({ tool }) => tool === "session_list")).toHaveLength(1);
    scene.remote.state.hasList = true;
    await scene.poll(1);
    expect(scene.remote.calls.filter(({ tool }) => tool === "session_list")).toHaveLength(2);
    expect((await scene.primary.connection()).workSyncedAt).toEqual(scene.now());

    scene.remote.state.hasList = false;
    await scene.poll(60);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    await scene.edge("completed", "known-scope", completedData);
    expect(await scene.primary.row("known-scope")).toMatchObject({ state: "completed", summary: completedData.lastMessage });
    expect(await scene.facts()).toEqual([]);
  });

  test("C6 C22 no configured secret or no delivery leaves pure polling and an empty webhook timestamp", async () => {
    const scene = await fixture({ notify: true, webhook: false });
    const unreachable = await scene.account("unreachable", true);
    const old = await scene.db.automationWebhookSettings.findUnique({ where: { id: "global" } });
    cleanups.push(() => old ? scene.db.automationWebhookSettings.update({ where: { id: "global" }, data: { pluginWebhookBaseUrl: old.pluginWebhookBaseUrl } })
      : scene.db.automationWebhookSettings.deleteMany({ where: { id: "global" } }));
    await savePluginWebhookBaseUrl(scene.db, { baseUrl: "https://unreachable.invalid" });
    for (const account of [scene.primary, unreachable]) {
      account.remote.session("polling");
      account.remote.session("terminal");
      account.remote.session("question");
    }
    await scene.poll();
    for (const account of [scene.primary, unreachable]) {
      account.remote.session("terminal", { status: "idle" });
      account.remote.questions.set("question", questionData.callId);
    }
    await scene.poll(60);
    await scene.poll(20);
    expect((await scene.standalone()).map(({ account, title, display, summary }) => [account, title, display, summary]).sort()).toEqual([
      ["default", "polling", "working", null], ["default", "question", "waiting_owner", null], ["default", "terminal", "ended", null],
      ["unreachable", "polling", "working", null], ["unreachable", "question", "waiting_owner", null], ["unreachable", "terminal", "ended", null],
    ]);
    expect((await scene.needs()).map(({ account, title, reason }) => [account, title, reason]).sort()).toEqual([["default", "question", null], ["unreachable", "question", null]]);
    expect(await scene.primary.configuration()).toMatchObject({ supportsWorkWebhook: true, webhookReceivedAt: null });
    expect((await scene.primary.configuration()).configuredSecrets).not.toContain("webhookSecret");
    expect(await unreachable.configuration()).toMatchObject({ webhookUrl: `https://unreachable.invalid/api/plugin-webhooks/${unreachable.id}`, webhookReceivedAt: null });
    expect((await unreachable.configuration()).configuredSecrets).toContain("webhookSecret");
    expect(await scene.facts()).toEqual([]);
  });

  test("C7 C8 lost question is recovered without a summary, while unseen terminal edges collapse to ended", async () => {
    const scene = await fixture({ notify: true });
    for (const id of ["lost-question", "lost-completion", "lost-failure"]) scene.remote.session(id);
    await scene.poll();
    scene.remote.questions.set("lost-question", questionData.callId);
    scene.remote.session("lost-completion", { status: "idle" });
    scene.remote.session("lost-failure", { status: "idle" });
    expect(await scene.needs()).toEqual([]);
    await scene.poll(60);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "lost-question", zone: "blocked", attention: "question", reason: null })]);
    await scene.poll(20);
    expect((await scene.standalone()).filter(({ title }) => title !== "lost-question").map(({ title, display, summary }) => [title, display, summary]).sort()).toEqual([
      ["lost-completion", "ended", null], ["lost-failure", "ended", null],
    ]);
    expect((await scene.needs()).map(({ title }) => title)).toEqual(["lost-question"]);
    expect(await scene.primary.receipts()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("C9 invalid signature, expired timestamp, missing account, and missing secret leave business state untouched", async () => {
    const scene = await fixture({ notify: true });
    const noSecret = await scene.account("poll-only", false);
    const bot = await scene.bot();
    const routine = await bot.subscribe("untouched");
    scene.remote.session("untouched");
    await scene.poll();
    const before = await scene.standalone();
    const body = scene.payload(webhookTypes.question, "untouched", questionData);
    expect(await scene.send(body, { id: scene.primary.id, secret: crypto.randomUUID() })).toBe(401);
    expect(await scene.send(body, scene.primary, Math.floor(scene.now().getTime() / 1000) - 301)).toBe(401);
    expect(await scene.send(body, { id: crypto.randomUUID(), secret: scene.primary.secret })).toBe(404);
    expect(await scene.send(body, noSecret)).toBe(404);
    expect(await scene.standalone()).toEqual(before);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    expect(await scene.primary.receipts()).toEqual([]);
    expect((await scene.primary.connection()).webhookReceivedAt).toBeNull();
    expect((await noSecret.connection()).webhookReceivedAt).toBeNull();
    expect(await scene.db.routineExecution.count({ where: { routineId: routine.id } })).toBe(0);
    expect(scene.refreshes).toEqual([]);
  });

  test("C10 C11 replays deduplicate despite new signatures and older edges leave the latest view intact", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("edges");
    await scene.poll();
    const older = scene.payload(webhookTypes.completed, "edges", completedData);
    scene.advance(1);
    const newest = scene.payload(webhookTypes.question, "edges", questionData);
    expect(await scene.send(newest)).toBe(200);
    const mirror = await scene.primary.row("edges");
    const activity = await scene.standalone();
    const needs = await scene.needs();
    scene.advance(1);
    expect(await scene.send(newest)).toBe(200);
    expect(await scene.primary.receipts()).toHaveLength(1);
    expect(scene.dispatched).toHaveLength(1);
    expect(scene.refreshes).toHaveLength(1);
    expect(await scene.send(older)).toBe(200);
    expect(await scene.primary.row("edges")).toEqual(mirror);
    expect(await scene.standalone()).toEqual(activity);
    expect(await scene.needs()).toEqual(needs);
    expect(needs).toEqual([expect.objectContaining({ state: "waiting_owner", reason: questionData.questions[0]!.text })]);
    expect(await scene.facts()).toEqual([]);
  });

  test("C12 C13 webhook wakes only the subscribed routine with push disabled and strips nextActions", async () => {
    const scene = await fixture({ notify: false });
    const bot = await scene.bot();
    const run = await bot.run("working");
    await bot.create(run.id, "watched");
    const matching = await bot.subscribe("watched");
    const unrelated = await bot.subscribe("another-session");
    await scene.poll();
    const before = scene.remote.calls.length;
    scene.advance(1);
    await scene.edge("question", "watched", questionData, { nextActions: [{ tool: "session_answer", arguments: { payload: "never-expose-this" } }] });
    expect(scene.dispatched).toEqual([expect.objectContaining({ kind: webhookTypes.question, resourceId: "watched", text: `watched\n${questionData.questions[0]!.text}` })]);
    expect(scene.dispatched[0]).not.toHaveProperty("nextActions");
    const executions = await scene.db.routineExecution.findMany({ where: { routineId: { in: [matching.id, unrelated.id] } } });
    expect(executions.map(({ routineId }) => routineId)).toEqual([matching.id]);
    const wake = await scene.db.message.findFirstOrThrow({ where: { runId: executions[0]!.runId! } });
    expect(wake.content).toContain("<plugin_event>");
    expect(wake.content).toContain(questionData.questions[0]!.text);
    expect(wake.content).not.toContain("never-expose-this");
    expect(wake.content).not.toContain("session_answer");
    expect((await scene.primary.connection()).workSyncedAt).not.toEqual(scene.now());
    expect(scene.remote.calls).toHaveLength(before);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("C14 workspace hide and unhide remove and restore work, revoking only unread notifications", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run();
    await bot.create(run.id, "read-notice");
    await bot.create(run.id, "unread-notice");
    scene.remote.session("external-sibling");
    await scene.poll();
    await scene.question("read-notice");
    await scene.poll(90);
    const [read] = await scene.facts();
    expect(read).toBeDefined();
    await scene.db.channelReadState.create({ data: { channelId: bot.channel.id, lastReadNotificationSequence: read!.sequence } });
    await scene.question("unread-notice");
    await scene.question("external-sibling");
    await scene.poll(90);
    const before = await scene.facts();
    expect(before).toEqual([read, expect.objectContaining({ kind: "plugin_work", revoked: false })]);
    const stableIds = (await scene.standalone()).map(({ id }) => id).sort();
    expect(stableIds).toHaveLength(3);
    expect(await scene.needs()).toHaveLength(3);
    scene.remote.workspaces[0]!.hidden = true;
    await scene.poll(20);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([read, expect.objectContaining({ key: before[1]!.key, revoked: true })]);
    scene.remote.workspaces[0]!.hidden = false;
    await scene.poll(60);
    expect((await scene.standalone()).map(({ id }) => id).sort()).toEqual(stableIds);
    expect((await scene.needs()).map(({ title }) => title).sort()).toEqual(["external-sibling", "read-notice", "unread-notice"]);
    expect(await scene.facts()).toHaveLength(2);
  });

  test("C15 older workspace response tracks unmarked work until account exclusion takes effect", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.workspaces.push({ workspaceId: "old-hidden", name: "No hidden field" });
    scene.remote.session("old-hidden", { workspaceId: "old-hidden" });
    scene.remote.session("visible-work");
    await scene.poll();
    await scene.question("old-hidden");
    expect((await scene.standalone()).map(({ title }) => title).sort()).toEqual(["old-hidden", "visible-work"]);
    expect((await scene.needs()).map(({ title }) => title)).toEqual(["old-hidden"]);
    await Effect.runPromise(scene.plugin.configuration.save(scene.primary.id, { values: {
      mcpUrl: scene.remote.endpoint, token: scene.remote.token, excludedWorkspaceIds: "old-hidden",
    } }));
    await scene.poll(20);
    expect((await scene.primary.connection()).status).toBe("ready");
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: "visible-work" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("C16 one confirmed round lists separate sessions and merges Bot alerts by channel", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run();
    await bot.create(run.id, "bot-question");
    await bot.create(run.id, "bot-error");
    scene.remote.session("owner-question");
    await scene.poll();
    await scene.question("bot-question");
    await scene.edge("failed", "bot-error", failureData);
    await scene.question("owner-question");
    expect(await scene.facts()).toEqual([]);
    await scene.poll(90);
    expect((await scene.needs()).map(({ title, zone }) => [title, zone]).sort()).toEqual([
      ["bot-error", "exception"], ["bot-question", "blocked"], ["owner-question", "blocked"],
    ]);
    const [error, question] = await Promise.all([scene.primary.row("bot-error"), scene.primary.row("bot-question")]);
    expect(await scene.facts()).toEqual([expect.objectContaining({
      channelId: bot.channel.id, kind: "plugin_work", payload: expect.objectContaining({
        count: 2, items: expect.arrayContaining([expect.objectContaining({ id: error.id }), expect.objectContaining({ id: question.id })]),
      }),
    })]);
  });

  test("C17 capped pagination can omit old running work while its signed edge is still accepted", async () => {
    const scene = await fixture();
    const old = scene.remote.session("old-running");
    await scene.poll();
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: old.title, display: "working" })]);
    scene.advance(1);
    for (const index of Array.from({ length: 300 }, (_, index) => index)) scene.remote.session(`blank-${index}`, { blank: true });
    const before = scene.remote.calls.length;
    await scene.poll(59);
    expect(scene.remote.calls.slice(before).filter(({ tool }) => tool === "session_list").map(({ args }) => args.offset)).toEqual([0, 100, 200]);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    await scene.edge("completed", old.sessionId, completedData);
    expect(await scene.primary.row(old.sessionId)).toMatchObject({ state: "completed", goneAt: null, summary: completedData.lastMessage });
    expect(await scene.standalone()).toEqual([expect.objectContaining({ title: old.title, display: "completed" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: old.title, zone: "review" })]);
  });

  test("C18 same external ID across two accounts keeps separate views, channels, and sync health", async () => {
    const scene = await fixture({ notify: true });
    const other = await scene.account("second");
    const firstBot = await scene.bot();
    const otherBot = await scene.bot();
    await firstBot.create((await firstBot.run()).id, "same-id");
    await otherBot.create((await otherBot.run()).id, "same-id", other);
    await scene.poll();
    await scene.question("same-id");
    await scene.question("same-id", other);
    await scene.poll(90);
    const work = await scene.needs();
    expect(work.map(({ account }) => account).sort()).toEqual(["default", "second"]);
    expect(new Set(work.map(({ key }) => key)).size).toBe(2);
    expect((await scene.standalone()).map(({ account, botId }) => [account, botId]).sort()).toEqual([["default", firstBot.id], ["second", otherBot.id]]);
    expect((await scene.facts()).map(({ channelId }) => channelId).sort()).toEqual([firstBot.channel.id, otherBot.channel.id].sort());
    other.remote.state.reachable = false;
    await scene.poll(301);
    expect((await scene.needs()).map(({ account }) => account)).toEqual(["default"]);
    expect((await scene.activity()).pluginWorkSync?.map(({ account, stale }) => [account, stale])).toEqual([["default", false], ["second", true]]);
  });

  test("C19 recreated services read the mirror and preserve durable notification and webhook deduplication", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    await bot.create((await bot.run()).id, "restart");
    await scene.poll();
    scene.remote.questions.set("restart", questionData.callId);
    const question = scene.payload(webhookTypes.question, "restart", questionData);
    expect(await scene.send(question)).toBe(200);
    await scene.poll(90);
    const activity = await scene.standalone();
    const needs = await scene.needs();
    const first = await scene.facts();
    expect(first).toHaveLength(1);
    await scene.restart();
    expect(await scene.standalone()).toEqual(activity);
    expect(await scene.needs()).toEqual(needs);
    expect(await scene.send(question)).toBe(200);
    await scene.poll(20);
    expect(await scene.facts()).toEqual(first);
    expect(scene.dispatched).toHaveLength(1);
    expect(await scene.primary.receipts()).toHaveLength(1);
  });

  test("C20 revocation and uninstall remove the work, stop polling, and return 404", async () => {
    const scene = await fixture();
    scene.remote.session("revoke");
    await scene.poll();
    await scene.question("revoke");
    expect(await scene.needs()).toHaveLength(1);
    await Effect.runPromise(scene.plugin.disconnect(scene.primary.id));
    expect(await scene.send(scene.payload(webhookTypes.question, "revoke", questionData))).toBe(404);
    const activityAfterRevocation = await scene.standalone();
    const queueAfterRevocation = await scene.needs();
    const callCount = scene.remote.calls.length;
    await scene.poll(60);
    expect(scene.remote.calls).toHaveLength(callCount);
    const other = await scene.account("second");
    other.remote.session("uninstall");
    await scene.poll();
    expect(await scene.standalone()).toContainEqual(expect.objectContaining({ title: "uninstall" }));
    await Effect.runPromise(scene.plugin.uninstall(manifest.key));
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.send(scene.payload(webhookTypes.completed, "uninstall", completedData), other)).toBe(404);
    expect(activityAfterRevocation).toEqual([]);
    expect(queueAfterRevocation).toEqual([]);
  });

  test("C21 signed webhook.test updates the account delivery timestamp only", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("unchanged");
    await scene.poll();
    const activity = await scene.standalone();
    expect((await scene.primary.configuration()).webhookReceivedAt).toBeNull();
    scene.advance(1);
    expect(await scene.send({ eventId: crypto.randomUUID(), eventType: "webhook.test", occurredAt: scene.now().toISOString(), workspace: { id: "" }, session: null })).toBe(200);
    expect((await scene.primary.configuration()).webhookReceivedAt).toBe(scene.now().toISOString());
    expect(await scene.standalone()).toEqual(activity);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
    expect(await scene.primary.receipts()).toEqual([]);
    expect(scene.dispatched).toEqual([]);
    expect(scene.refreshes).toEqual([]);
  });

  test("C23 delayed running snapshot preserves a completion edge and upcoming turns replace it", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("lagging-list");
    await scene.poll();
    scene.advance(1);
    await scene.edge("completed", "lagging-list", completedData);
    expect(scene.refreshes).toEqual([{ connectionId: scene.primary.id, delayMs: 2_000 }]);
    scene.advance(2);
    const committed = scene.nextSync();
    scene.runWebhookRefresh(0);
    expect(await committed).toBe(scene.primary.id);
    expect(await scene.primary.row("lagging-list")).toMatchObject({ state: "completed", listStatus: "running", observedAt: scene.now() });
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "completed", summary: completedData.lastMessage })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "lagging-list", zone: "review" })]);
    scene.remote.session("lagging-list");
    await scene.poll(60);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "working" })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("C24 hidden workspace webhook is discarded before extracting or persisting work text", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const routine = await bot.subscribe("hidden-edge");
    scene.remote.workspaces.push({ workspaceId: "hidden-workspace", name: "Hidden", hidden: true });
    scene.remote.session("hidden-edge", { workspaceId: "hidden-workspace" });
    await scene.poll();
    expect(await scene.send(scene.payload(webhookTypes.question, "hidden-edge", questionData, {
      eventId: {}, occurredAt: "not-a-date", session: { id: "hidden-edge", title: "private title" },
    }))).toBe(200);
    await scene.edge("question", "hidden-edge", questionData);
    expect((await scene.primary.connection()).workAllowedScopeIds).toEqual([workspaceId]);
    expect(await scene.db.pluginWorkItem.count({ where: { connectionId: scene.primary.id } })).toBe(0);
    expect(await scene.primary.receipts()).toEqual([]);
    expect(scene.dispatched).toEqual([]);
    expect(scene.refreshes).toEqual([]);
    expect(await scene.db.routineExecution.count({ where: { routineId: routine.id } })).toBe(0);
    expect(await scene.standalone()).toEqual([]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("D1 SESSION_ABORTED classifies an interruption without a responsible party, applies policy, and never alerts", async () => {
    const scene = await fixture({ notify: true });
    const bot = await scene.bot();
    const run = await bot.run();
    await bot.create(run.id, "bot-interrupted");
    scene.remote.session("external-interrupted");
    await scene.poll();
    for (const id of ["external-interrupted", "bot-interrupted"]) await scene.edge("failed", id, abortedData, { agentId: "turn-agent" });
    await scene.poll(90);
    expect(await scene.standalone()).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "external-interrupted", display: "interrupted", origin: "external", attention: null }),
      expect.objectContaining({ title: "bot-interrupted", display: "interrupted", origin: "bot", attention: null }),
    ]));
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "external-interrupted", state: "interrupted", zone: "review" })]);
    for (const item of [...await scene.standalone(), ...await scene.needs()]) expect(JSON.stringify(item)).not.toContain("turn-agent");
    await scene.setPolicy({ "pluginWork.interruptedZone": "exception" });
    expect(await scene.needs()).toEqual([expect.objectContaining({ title: "external-interrupted", state: "interrupted", zone: "exception" })]);
    await scene.setPolicy({ "pluginWork.interruptedZone": "ignore" });
    expect(await scene.needs()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("D2 poll-only interruption is unknowable and becomes ended after two idle observations", async () => {
    const scene = await fixture({ notify: true });
    const session = scene.remote.session("owner-interrupted");
    await scene.poll();
    session.status = "idle";
    await scene.poll(60);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "working" })]);
    expect(await scene.needs()).toEqual([]);
    await scene.poll(60);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "ended", summary: null, attention: null })]);
    expect(await scene.needs()).toEqual([]);
    expect(await scene.primary.receipts()).toEqual([]);
    expect(await scene.facts()).toEqual([]);
  });

  test("D4 a genuine failure maps to the exception zone with its error code", async () => {
    const scene = await fixture({ notify: true });
    scene.remote.session("ordinary-error");
    await scene.poll();
    await scene.edge("failed", "ordinary-error", failureData);
    await scene.poll(90);
    expect(await scene.standalone()).toEqual([expect.objectContaining({ display: "failed", attention: "error" })]);
    expect(await scene.needs()).toEqual([expect.objectContaining({ state: "failed", zone: "exception", reason: "TURN_FAILED: The turn failed" })]);
    expect(await scene.facts()).toEqual([]);
  });
});
