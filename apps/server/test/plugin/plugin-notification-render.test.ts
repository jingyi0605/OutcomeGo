import { describe, expect, mock, test } from "bun:test";
import { outcomeNotificationPayload, pluginWorkNotificationPayload, requestNotificationPayload } from "@outcomego/contracts/notification-content";
import type { Prisma } from "@outcomego/db";
import type { PluginNotificationPayload } from "@outcomego/messaging";
import { renderPluginNotification, renderPluginNotificationTest } from "../../src/services/plugin-notifications/render";

const now = new Date("2026-11-30T08:00:00Z");
const occurredAt = now.toISOString();
const footer = "请打开 OutcomeGo 处理";
const bot = { name: "当前机器人" };
const scope = { botId: "bot", channelId: "channel" };
const outcomeRow = { title: "当前目标", currentRevisionId: "current-revision", bot };

const database = (delegates: object = {}) => delegates as Prisma.TransactionClient;

function outcomePayload(
  type: Parameters<typeof outcomeNotificationPayload>[0]["type"],
  decisionId?: string
): Extract<PluginNotificationPayload, { kind: "outcome" }> {
  const { category: outcomeCategory, ...fact } = outcomeNotificationPayload({
    ...scope, factKey: "outcome-fact", outcomeId: "outcome", type, contractRevision: 2, decisionId,
  });
  const category = outcomeCategory === "completed" || outcomeCategory === "failed" ? "result" : "action";
  return { ...fact, category, outcomeCategory, occurredAt };
}

const messagePayload = {
  ...scope, schemaVersion: 1, kind: "message", category: "message", occurredAt,
  factKey: "message-fact", messageId: "message", runId: "run", title: "old name", body: "old text",
  messageSequence: "2", notificationSequence: "3",
} satisfies PluginNotificationPayload;

const messageRow = {
  id: "message", channelId: scope.channelId, sequence: 2n, senderBotId: scope.botId, sourceRunId: "run",
  channel: { kind: "bot_dm", name: "当前会话" }, senderBot: bot, metadata: {},
};

const digest = {
  schemaVersion: 1, kind: "todo", type: "digest", category: "todo", ownerId: "local",
  title: "待办晨报", body: "今天到期 1\n待办甲", date: "2026-11-30", factKey: "digest", occurredAt,
} satisfies PluginNotificationPayload;

const urgent = {
  schemaVersion: 1, kind: "todo", type: "urgent", category: "todo", ownerId: "local",
  title: "old title", body: "old body", todoId: "todo", factKey: "urgent", occurredAt,
} satisfies PluginNotificationPayload;

describe("renderPluginNotification", () => {
  test("renders plugin work from its fixed text and bounded titles without querying session content", async () => {
    const session = { id: "session", state: "waiting_owner", attention: "permission", title: "x".repeat(250), summary: "private content" } as const;
    const payload = pluginWorkNotificationPayload({ ...scope, plugin: "Example Work", factKey: "plugin_work:connection:batch", items: [session] });
    const full = await renderPluginNotification(database(), { ...payload, occurredAt }, 600);
    expect(full).toEqual({ category: "action", occurredAt, title: payload.title, body: `${"x".repeat(31)}…\n${footer}` });
    const limited = await renderPluginNotification(database(), { ...payload, occurredAt }, 80);
    expect(limited?.body).toEndWith(footer);
    expect(`${limited?.title}\n${limited?.body}`.length).toBeLessThanOrEqual(80);
  });

  test.each([
    ["outcome.review.required", "【待验收】", "action"],
    ["outcome.human_action.required", "【待现场操作】", "action"],
    ["outcome.accepted", "【已完成】", "result"],
  ] as const)("renders the current outcome title and bot name for %s", async (type, prefix, category) => {
    const findUnique = mock(async (_query: unknown) => outcomeRow);
    const db = database({ outcome: { findUnique } });
    expect(await renderPluginNotification(db, outcomePayload(type), 600)).toEqual({
      title: prefix + outcomeRow.title, body: bot.name + "\n" + footer, category, occurredAt,
    });
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "outcome" } }));
  });

  test("renders decision details and numbered options with the recommendation reason", async () => {
    const outcomeDecision = mock(async (_query: unknown) => ({
      problemSummary: "供应已中断",
      nextStepSummary: "请选择下一步",
      recommendation: { optionId: "alternate", reason: "今天可以交货" },
      options: [
        { id: "wait", label: "等待", consequence: "交期顺延" },
        { id: "alternate", label: "换货", consequence: "成本上升" },
      ],
    }));
    const db = database({ outcome: { findUnique: async () => outcomeRow }, outcomeDecision: { findUnique: outcomeDecision } });

    expect(await renderPluginNotification(db, outcomePayload("outcome.decision.required", "decision"), 600)).toEqual({
      title: "【待决策】当前目标", category: "action", occurredAt,
      body: [bot.name, "供应已中断", "请选择下一步", "1. 等待：交期顺延", "2. 换货（推荐）：成本上升", "推荐理由：今天可以交货", footer].join("\n"),
    });
    expect(outcomeDecision).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "decision", outcomeId: "outcome" },
    }));
  });

  test("uses an option-level recommendation when a decision has no separate recommendation", async () => {
    const db = database({
      outcome: { findUnique: async () => outcomeRow },
      outcomeDecision: { findUnique: async () => ({
        problemSummary: "问题",
        nextStepSummary: "下一步",
        recommendation: null,
        options: [{ id: "wait", label: "等待", consequence: "交期顺延", recommended: true, reason: "成本最低" }],
      }) },
    });
    const notification = await renderPluginNotification(db, outcomePayload("outcome.decision.required", "decision"), 600);
    expect(notification?.body).toContain("1. 等待（推荐）：交期顺延\n推荐理由：成本最低");
  });

  test("queries at most three failed bot work items from the current contract revision", async () => {
    const findMany = mock(async (_query: unknown) => [
      { title: "甲", statusReason: "超时" },
      { title: "乙", statusReason: null },
      { title: "丙", statusReason: "中断" },
    ]);
    const db = database({ outcome: { findUnique: async () => outcomeRow }, outcomeWorkItem: { findMany } });
    expect(await renderPluginNotification(db, outcomePayload("outcome.failed"), 600)).toEqual({
      category: "result", title: "【失败】当前目标", body: [bot.name, "甲：超时", "乙", "丙：中断", footer].join("\n"), occurredAt,
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { outcomeId: "outcome", contractRevisionId: "current-revision", executorType: "agent", status: "failed" },
      orderBy: { ordinal: "asc" }, take: 3, select: { title: true, statusReason: true },
    });
  });

  test("renders only the first three blocked steps across running work items", async () => {
    const findMany = mock(async (_query: unknown) => [
      { progress: null },
      { progress: { tasks: [
        { status: "completed", title: "已通过" },
        { status: "blocked", title: "甲", summary: "原因甲" },
      ] } },
      { progress: { tasks: [
        { status: "blocked", title: "乙", summary: "原因乙" },
        { status: "blocked", title: "丙", summary: "原因丙" },
        { status: "blocked", title: "丁", summary: "原因丁" },
      ] } },
    ]);
    const db = database({ outcome: { findUnique: async () => outcomeRow }, outcomeWorkItem: { findMany } });
    expect(await renderPluginNotification(db, outcomePayload("outcome.blocked"), 600)).toEqual({
      category: "action", title: "【受阻】当前目标", body: [bot.name, "甲：原因甲", "乙：原因乙", "丙：原因丙", footer].join("\n"), occurredAt,
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { outcomeId: "outcome", contractRevisionId: "current-revision", executorType: "agent", status: "running" },
      orderBy: { ordinal: "asc" }, select: { progress: true },
    });
  });

  test("renders a blocked outcome with fewer than three steps", async () => {
    const db = database({
      outcome: { findUnique: async () => outcomeRow },
      outcomeWorkItem: { findMany: async () => [{ progress: { tasks: [{ status: "blocked", title: "正在等待" }] } }] },
    });
    const notification = await renderPluginNotification(db, outcomePayload("outcome.blocked"), 600);
    expect(notification?.body).toBe([bot.name, "正在等待", footer].join("\n"));
  });

  test("renders a failed outcome with no current revision without reading work items", async () => {
    const db = database({ outcome: { findUnique: async () => ({ ...outcomeRow, currentRevisionId: null }) } });
    const notification = await renderPluginNotification(db, outcomePayload("outcome.failed"), 600);
    expect(notification?.body).toBe(bot.name + "\n" + footer);
  });

  test.each([
    ["needs_owner", "【待处理】"],
    ["no_follow_up", "【无人跟进】"],
    ["check_not_fired", "【检查未触发】"],
    ["backfill", "【待处理】"],
  ] as const)("renders the original chat title and current progress for %s", async (state, prefix) => {
    const request = requestNotificationPayload({
      ...scope, requestId: "request", state: state === "backfill" ? "needs_owner" : state, revision: 2,
    });
    const payload: PluginNotificationPayload = state === "backfill"
      ? { ...request, kind: "request_backfill", state: "needs_owner", messageId: "message", messageSequence: "2", category: "action", occurredAt }
      : { ...request, category: "action", occurredAt };
    const db = database({
      run: { findUnique: async () => ({
        userMessageId: "owner-message", channelId: scope.channelId, bot,
        requestProgress: { summary: "报告已准备好", nextAction: "请确认交付日期" },
      }) },
      message: { findMany: async () => [{ id: "owner-message", clientId: "client", content: "Stored turn" }] },
      channelMessage: { findMany: async () => [{ channelId: scope.channelId, clientId: "client", content: "整理报告", metadata: {} }] },
    });
    expect(await renderPluginNotification(db, payload, 600)).toEqual({
      category: "action", title: prefix + "整理报告", body: [bot.name, "报告已准备好", "请确认交付日期", footer].join("\n"), occurredAt,
    });
  });

  test("uses a request label when the owner's message is unavailable and omits absent progress fields", async () => {
    const db = database({
      run: { findUnique: async () => ({ userMessageId: "owner-message", channelId: scope.channelId, bot, requestProgress: null }) },
      message: { findMany: async () => [] },
    });
    const request = requestNotificationPayload({ ...scope, requestId: "request", state: "needs_owner", revision: 2 });
    expect(await renderPluginNotification(db, { ...request, category: "action", occurredAt }, 600)).toEqual({
      category: "action", title: "【待处理】请求", body: bot.name + "\n" + footer, occurredAt,
    });
  });

  test("reads the urgent to-do title by id and owner", async () => {
    const findUnique = mock(async (_query: unknown) => ({ title: "当前待办" }));
    expect(await renderPluginNotification(database({ outcome: { findUnique } }), urgent, 600)).toEqual({
      category: "todo", title: "【紧急待办】当前待办", body: footer, occurredAt,
    });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "todo", ownerId: "local", kind: "todo" }, select: { title: true } });
  });

  test("uses the queued digest title and text without reading the database", async () => {
    expect(await renderPluginNotification(database(), digest, 600)).toEqual({
      category: "todo", title: digest.title, body: digest.body + "\n" + footer, occurredAt,
    });
  });

  test("keeps newlines in the first 800 text characters with the current bot name", async () => {
    const prefix = "第一行\n" + "字".repeat(795) + "👩🏽‍💻";
    const content = prefix + "不再显示";
    const db = database({ channelMessage: { findUnique: async () => ({ ...messageRow, content, metadata: { type: "text" } }) } });
    expect(await renderPluginNotification(db, messagePayload, 2_000)).toEqual({
      category: "message", title: bot.name, body: prefix + "\n" + footer, occurredAt,
    });
  });

  test("preserves a short plain-text message in full", async () => {
    const content = "报告已准备好。";
    const db = database({ channelMessage: { findUnique: async () => ({ ...messageRow, content }) } });
    const notification = await renderPluginNotification(db, messagePayload, 600);
    expect(notification?.body).toBe(content + "\n" + footer);
  });

  test("uses the existing widget summary and the current group name for an action message", async () => {
    const findUnique = mock(async (_query: unknown) => ({
      ...messageRow, channel: { kind: "group", name: "当前群聊" }, content: "raw content",
      metadata: { type: "widget", widget: { prompt: "是否继续？\n第二行" } },
    }));
    expect(await renderPluginNotification(database({ channelMessage: { findUnique } }), { ...messagePayload, category: "action" }, 600)).toEqual({
      category: "action", title: "当前群聊", body: "是否继续？\n" + footer, occurredAt,
    });
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "message", channelId: scope.channelId, senderBotId: scope.botId },
    }));
  });

  test("returns null for deleted source rows", async () => {
    const missing = { findUnique: async () => null };
    const db = database({ outcome: missing, run: missing, channelMessage: missing });
    const request = requestNotificationPayload({ ...scope, requestId: "request", state: "needs_owner", revision: 2 });
    for (const payload of [outcomePayload("outcome.accepted"), { ...request, category: "action" } as const, urgent, messagePayload]) {
      expect(await renderPluginNotification(db, { ...payload, occurredAt }, 600)).toBeNull();
    }
  });

  test("returns null when a decision fact has no decision row", async () => {
    const db = database({
      outcome: { findUnique: async () => outcomeRow },
      outcomeDecision: { findUnique: async () => null },
    });
    expect(await renderPluginNotification(db, outcomePayload("outcome.decision.required"), 600)).toBeNull();
    expect(await renderPluginNotification(db, outcomePayload("outcome.decision.required", "decision"), 600)).toBeNull();
  });

  test("keeps both ends of an oversized body within the total character budget", async () => {
    const title = "待办晨报";
    const detail = "甲".repeat(150) + "中段" + "乙".repeat(150);
    const maxTextChars = 200;
    const notification = await renderPluginNotification(database(), { ...digest, title, body: detail }, maxTextChars);
    const [head, tail] = notification!.body.split("…");
    expect(notification?.title).toBe(title);
    expect(head).toMatch(/^甲+$/);
    expect(tail).toMatch(/^乙+\n请打开 OutcomeGo 处理$/);
    expect([notification!.title, notification!.body].join("\n").length).toBe(maxTextChars);
  });

  test("keeps emoji graphemes intact at both cut points", async () => {
    const emoji = "👩🏽‍💻";
    const detail = emoji.repeat(40);
    const maxTextChars = 200;
    const notification = await renderPluginNotification(database(), { ...digest, body: detail }, maxTextChars);
    const [head, tail] = notification!.body.slice(0, -footer.length - 1).split("…");
    expect(head).not.toBe("");
    expect(tail).not.toBe("");
    expect(head?.replaceAll(emoji, "")).toBe("");
    expect(tail?.replaceAll(emoji, "")).toBe("");
    expect([notification!.title, notification!.body].join("\n").length).toBeLessThanOrEqual(maxTextChars);
  });

  test("omits variable body text when the budget fits only the title and footer", async () => {
    const title = "甲".repeat(200 - footer.length - 1);
    const notification = await renderPluginNotification(database(), { ...digest, title }, 200);
    expect(notification).toEqual({ category: "todo", title, body: footer, occurredAt });
  });

  test("shortens a title only when the fixed content exceeds the budget", async () => {
    const emoji = "👩🏽‍💻";
    const title = "甲".repeat(175) + emoji.repeat(4);
    const db = database({ outcome: { findUnique: async () => ({ ...outcomeRow, title }) } });
    const notification = await renderPluginNotification(db, outcomePayload("outcome.accepted"), 200);
    expect(notification).toEqual({
      category: "result", title: "【已完成】" + "甲".repeat(175) + "…", body: footer, occurredAt,
    });
    expect([notification!.title, notification!.body].join("\n").length).toBeLessThanOrEqual(200);
  });
});

test("renders a test notification with the caller's time and fixed Chinese text", () => {
  expect(renderPluginNotificationTest(now, 200)).toEqual({
    category: "test", title: "【测试】OutcomeGo 通知", occurredAt,
    body: "这是一条测试通知，用于确认通知渠道可以正常接收消息。\n" + footer,
  });
});
