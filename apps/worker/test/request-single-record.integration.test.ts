import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { ensureRequestForTask, reportRequestProgress, requestWakeAllowed, settleRequestProgress, stopRequestProgress } from "@outcomego/messaging";
import { ActivityService } from "../../server/src/services/activity-service";
import { RichMessageService } from "../../server/src/services/rich-message-service";
import { WakeWorker } from "../src/worker";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

async function fixture(body: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup();
  try {
    await body(f);
  } finally {
    await f.close();
  }
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "single-record-"));
  const keys = ["DATABASE_URL", "OUTCOMEGO_WORKSPACE_ROOT", "OUTCOMEGO_AGENT_DATA_ROOT"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, { DATABASE_URL: databaseUrl, OUTCOMEGO_WORKSPACE_ROOT: root, OUTCOMEGO_AGENT_DATA_ROOT: join(root, "data") });
  const worker = new WakeWorker() as any;
  const db = worker.prisma;
  const botId = crypto.randomUUID(), conversationId = crypto.randomUUID(), channelId = crypto.randomUUID();
  await worker.boss.start();
  for (const queue of ["bot-wake", "transcript-project"]) await worker.boss.createQueue(queue);
  await db.bot.create({ data: { id: botId, name: "Single record fixture", defaultDirectory: root, status: "active", onboardingStatus: "completed", conversation: { create: { id: conversationId } } } });
  await db.channel.create({ data: { id: channelId, kind: "bot_dm", name: "Single record fixture", directKey: `bot:${botId}`, members: { create: { botId, ordinal: 0 } } } });

  const wake = async (type: string, origin: string, content: string, extra: Record<string, unknown> = {}) =>
    (await db.$transaction((tx: any) => worker.messaging.enqueueWake(tx, {
      botId, channelId, origin, type, content, clientId: crypto.randomUUID(), priority: 300, ...extra,
    }))).run.id as string;
  /** Claims a queued wake the way the worker does, so the run may report progress or be settled. */
  const claim = async (runId: string) => {
    const inbox = await db.inboxEvent.findFirstOrThrow({ where: { runId }, include: { run: true } });
    const payload = inbox.payload as { content: string; clientId: string };
    const ownerId = `owner-${runId}`;
    await db.run.update({ where: { id: runId }, data: { status: "running" } });
    await db.botRunLease.deleteMany({ where: { botId } });
    await db.botRunLease.create({ data: { botId, runId, ownerId, expiresAt: new Date(Date.now() + 120_000) } });
    await db.inboxEvent.update({ where: { id: inbox.id }, data: { status: "processing", attempts: { increment: 1 } } });
    return {
      inboxId: inbox.id, inboxType: inbox.type, runId, botId, contextSessionId: "context", runChannelId: channelId,
      screenBotId: botId, pluginBotId: botId, conversationId, ownerId, attempt: inbox.attempts + 1, content: payload.content, images: [],
      clientId: payload.clientId, cwd: root, sessionPath: null, channelId, deliveryId: null,
      origin: inbox.run.origin, runtimeProfile: "agent", subagentType: null, readOnly: false, inferenceParentRunId: null,
      taskConfiguration: null, fileAttachments: [], attachmentOwnerBotId: botId, interruptedRunId: null,
    };
  };
  const finish = async (runId: string) => {
    await db.run.update({ where: { id: runId }, data: { status: "completed" } });
    await db.inboxEvent.updateMany({ where: { runId }, data: { status: "completed", completedAt: new Date() } });
    await db.botRunLease.deleteMany({ where: { botId } });
  };
  const report = (runId: string, input: Record<string, unknown>) =>
    reportRequestProgress(db, {
      botId, runId, channelId, conversationId, deliveryId: null, origin: "user", callId: crypto.randomUUID(),
      replyToMessageId: null, isFork: false,
    }, { evidence: ["fixture"], remaining: ["Compare the storage usage"], nextAction: "Read the storage usage", ...input } as never);
  const card = (sourceRunId: string, metadata: Record<string, unknown>) =>
    db.channelMessage.create({ data: { channelId, sender: "agent", senderBotId: botId, sourceRunId, content: "Card", metadata } });
  const widget = { type: "widget", widget: { prompt: "How should I sign in?", options: [{ label: "I provide it", value: "provide" }], allowCustom: false } };
  const rich = new RichMessageService(db, worker.messaging, {} as never, {
    userFormAction: async (_bot: string, formId: string) => ({ formId, status: "submitted", fields: [{ id: "email", status: "filled" }], submitAttempted: false, submitSucceeded: false }),
  } as never);
  const activity = new ActivityService(db);
  /** Every card the owner can see for this bot's requests, across the waiting list and the activity list. */
  const records = async () => ({
    needsMe: (await activity.needsMe()).items.filter((item) => item.botId === botId).map((item) => item.key),
    activity: (await activity.list({ botId })).items.map((item) => [item.id, item.state]),
  });
  const context = async (runId: string) =>
    ((await db.inboxEvent.findFirstOrThrow({ where: { runId } })).payload as { taskContextRunId?: string }).taskContextRunId;
  const allowed = async (runId: string) => {
    const inbox = await db.inboxEvent.findFirstOrThrow({ where: { runId } });
    return db.$transaction((tx: any) => requestWakeAllowed(tx, inbox));
  };
  const close = async () => {
    await db.bot.deleteMany({ where: { id: botId } });
    await db.channel.deleteMany({ where: { id: channelId } });
    await worker.boss.stop({ graceful: false }).catch(() => undefined);
    await db.$disconnect();
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(root, { recursive: true, force: true });
  };
  return { worker, db, botId, channelId, wake, claim, finish, report, card, widget, rich, records, context, allowed, close };
}

const blocked = { key: "need-credentials", state: "blocked", blockSource: "user", summary: "The sign-in details are missing" };

test.skipIf(!databaseUrl)("a question, a reply nudge and a form all stay on one record from waiting to done", () => fixture(async (f) => {
  const original = await f.wake("user.message", "user", "Check the storage usage");
  await f.claim(original);
  await f.db.$transaction((tx: any) => ensureRequestForTask(tx, f.botId, original));
  await f.report(original, blocked);
  await f.finish(original);
  // The question is sent by a later wake of the same request, not by the original turn.
  const progressWake = await f.wake("subagent.progress", "background_revival", "A step needs the owner", { taskContextRunId: original });
  const question = await f.card(progressWake, f.widget);
  expect(await f.records()).toEqual({ needsMe: [`request:${original}`], activity: [[`request:${original}`, "needs_owner"]] });

  const answered = await Effect.runPromise(f.rich.respondToWidget(question.id, { value: "provide", clientId: crypto.randomUUID() }));
  const answerRun = answered.runId!;
  expect(await f.context(answerRun)).toBe(original);
  expect(await f.records()).toEqual({ needsMe: [], activity: [[`request:${original}`, "in_progress"]] });
  // The sending turn ends while the answer is still queued: no extra reconciliation reminder.
  await f.db.$transaction((tx: any) => settleRequestProgress(tx, f.worker.messaging, f.botId, progressWake));
  expect(await f.db.inboxEvent.count({ where: { botId: f.botId, type: "request.check" } })).toBe(0);
  await f.finish(progressWake);

  // The answering turn is cut off without a reply, so the worker nudges.
  await f.worker.fail(await f.claim(answerRun), new Error("Computer turn ended with status interrupted"), true);
  const nudge = (await f.db.inboxEvent.findFirstOrThrow({ where: { botId: f.botId, type: "ack.redrive" } })).runId;
  expect(await f.context(nudge)).toBe(original);
  expect(await f.allowed(nudge)).toBe(true);
  await f.claim(nudge);
  await f.report(nudge, { key: "awaiting-form", state: "waiting", summary: "The sign-in form is open", checkAt: new Date(Date.now() + 900_000).toISOString() });
  const form = await f.card(nudge, { type: "user-form", form: { id: "a".repeat(64) } });
  await f.finish(nudge);
  expect(await f.records()).toEqual({ needsMe: [], activity: [[`request:${original}`, "waiting"]] });

  const submitted = await Effect.runPromise(f.rich.submitUserForm(form.id, { action: "submit", values: {} }));
  const formRun = submitted.runId!;
  expect(await f.context(formRun)).toBe(original);
  expect(await f.records()).toEqual({ needsMe: [], activity: [[`request:${original}`, "in_progress"]] });
  await f.claim(formRun);
  await f.report(formRun, { key: "compared", state: "complete", summary: "The storage usage was compared", remaining: [] });
  await f.finish(formRun);

  expect(await f.records()).toEqual({ needsMe: [], activity: [[`request:${original}`, "completed"]] });
  const tracked = await f.db.run.findMany({ where: { botId: f.botId } });
  expect(tracked.filter((run: any) => run.requestProgress).map((run: any) => run.id)).toEqual([original]);
}), 60_000);

test.skipIf(!databaseUrl)("a typed reply cannot open a second record without saying whether it is the same request", () => fixture(async (f) => {
  const original = await f.wake("user.message", "user", "Check the storage usage");
  await f.claim(original);
  await f.report(original, blocked);
  await f.finish(original);

  const reply = await f.wake("user.message", "user", "Use the browser to sign in");
  await f.claim(reply);
  const refusal = { code: "request_choice_required", message: expect.stringContaining(original) };
  await expect(f.report(reply, { key: "resume", state: "working", summary: "Signing in" })).rejects.toMatchObject(refusal);
  await expect(f.db.$transaction((tx: any) => ensureRequestForTask(tx, f.botId, reply))).rejects.toMatchObject(refusal);
  await f.report(reply, { request_run_id: original, key: "resume", state: "working", summary: "Signing in" });
  expect((await f.records()).activity).toEqual([[`request:${original}`, "in_progress"]]);
  await f.finish(reply);

  // Separate work stays possible, as an explicit choice.
  await f.claim(original);
  await f.report(original, { ...blocked, key: "blocked-again" });
  await f.finish(original);
  const other = await f.wake("user.message", "user", "Unrelated work");
  await f.claim(other);
  await f.report(other, { request_run_id: other, key: "start", state: "working", summary: "Unrelated work" });
  expect((await f.records()).activity.map(([id]) => id).sort()).toEqual([`request:${original}`, `request:${other}`].sort());
}), 60_000);

test.skipIf(!databaseUrl)("a card response never gets swallowed by a finished or stopped request", () => fixture(async (f) => {
  const answer = async (sourceRunId: string) => {
    const question = await f.card(sourceRunId, f.widget);
    const secretCard = await f.card(sourceRunId, { type: "computer-handoff", computerHandoff: { reason: "Sign in" } });
    return { question, secretCard };
  };
  const finished = await f.wake("user.message", "user", "Finished work");
  await f.claim(finished);
  await f.report(finished, { key: "done", state: "complete", summary: "Done", remaining: [] });
  await f.finish(finished);
  const afterDone = await Effect.runPromise(f.rich.respondToWidget((await answer(finished)).question.id, { value: "provide", clientId: crypto.randomUUID() }));
  expect(await f.context(afterDone.runId!)).toBeUndefined();

  const stopped = await f.wake("user.message", "user", "Stopped work");
  await f.claim(stopped);
  await f.report(stopped, blocked);
  await f.finish(stopped);
  const cards = await answer(stopped);
  await f.db.$transaction((tx: any) => stopRequestProgress(tx, f.botId, stopped));
  const afterStop = await Effect.runPromise(f.rich.respondToWidget(cards.question.id, { value: "provide", clientId: crypto.randomUUID() }));
  expect(await f.context(afterStop.runId!)).toBeUndefined();

  // A request that finishes while the owner's response is queued must still deliver that response.
  const racing = await f.wake("user.message", "user", "Racing work");
  await f.claim(racing);
  await f.report(racing, blocked);
  await f.finish(racing);
  const queued = await f.wake("secret.provided", "handoff_resume", "Provided", { taskContextRunId: racing });
  await f.db.run.update({ where: { id: racing }, data: { requestProgress: { ...(await f.db.run.findUniqueOrThrow({ where: { id: racing } })).requestProgress, state: "complete" } } });
  expect(await f.allowed(queued)).toBe(true);
  await f.db.run.update({ where: { id: racing }, data: { requestStoppedAt: new Date() } });
  expect(await f.allowed(queued)).toBe(false);
}), 60_000);
