import type { Prisma } from "@outcomego/db";
import { messageNotificationBody, type PluginNotificationPayload } from "@outcomego/messaging";
import type { PluginNotificationDeliveryInput } from "@outcomego/plugin-sdk";
import { readRequestTitles } from "../request-titles";
import { metadataRecord } from "../service-utils";

type Notification = PluginNotificationDeliveryInput["notification"];
type OutcomePayload = Extract<PluginNotificationPayload, { kind: "outcome" }>;
type RequestPayload = Extract<PluginNotificationPayload, { kind: "request" | "request_backfill" }>;

const footer = "请打开 OutcomeGo 处理";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const outcomePrefixes: Record<OutcomePayload["outcomeCategory"], string> = {
  decision_pending: "【待决策】",
  acceptance_pending: "【待验收】",
  human_action_pending: "【待现场操作】",
  completed: "【已完成】",
  failed: "【失败】",
  blocked: "【受阻】",
};
const requestPrefixes: Record<RequestPayload["state"], string> = {
  needs_owner: "【待处理】",
  no_follow_up: "【无人跟进】",
  check_not_fired: "【检查未触发】",
};

function truncateMiddle(body: string, limit: number): string {
  if (limit <= 0) return "";
  if (body.length <= limit) return body;

  const contentBudget = limit - 1;
  const headBudget = Math.ceil(contentBudget / 2);
  const tailStart = body.length - (contentBudget - headBudget);
  const segments = graphemes.segment(body);
  const headEnd = segments.containing(headBudget)?.index ?? headBudget;
  const tail = segments.containing(tailStart);
  const tailEnd = tail && tail.index < tailStart ? tail.index + tail.segment.length : tailStart;
  return body.slice(0, headEnd) + "…" + body.slice(tailEnd);
}

function notification(
  { category, occurredAt }: Pick<Notification, "category" | "occurredAt">,
  title: string,
  detail: string,
  maxTextChars: number
): Notification {
  // Reserve a separator between the title and body, even when the body is only the footer.
  const titleLimit = maxTextChars - footer.length - 1;
  if (title.length > titleLimit) {
    const end = graphemes.segment(title).containing(titleLimit - 1)?.index ?? titleLimit - 1;
    return { category, title: title.slice(0, end) + "…", body: footer, occurredAt };
  }
  const body = truncateMiddle(detail, titleLimit - title.length - 1);
  return { category, title, body: body ? body + "\n" + footer : footer, occurredAt };
}

const text = (value: unknown): string => typeof value === "string" ? value : "";
const lines = (...parts: string[]): string => parts.filter(Boolean).join("\n");
const titledDetail = (title: string, detail: string): string =>
  detail ? `${title}：${detail}` : title;

async function decisionDetails(db: Prisma.TransactionClient, payload: OutcomePayload): Promise<string | null> {
  if (!payload.decisionId) return null;
  const decision = await db.outcomeDecision.findUnique({
    where: { id: payload.decisionId, outcomeId: payload.outcomeId },
    select: { problemSummary: true, nextStepSummary: true, options: true, recommendation: true },
  });
  if (!decision) return null;

  const recommendation = metadataRecord(decision.recommendation);
  const options = Array.isArray(decision.options) ? decision.options : [];
  const optionLines = options.map((value, index) => {
    const option = metadataRecord(value);
    const matchesRecommendation = Boolean(recommendation.optionId) && recommendation.optionId === option.id;
    const recommended = matchesRecommendation || option.recommended === true;
    const label = `${index + 1}. ${text(option.label)}${recommended ? "（推荐）" : ""}`;
    const reason = matchesRecommendation ? text(recommendation.reason) || text(option.reason) : text(option.reason);
    return lines(titledDetail(label, text(option.consequence)), recommended && reason ? `推荐理由：${reason}` : "");
  });
  return lines(decision.problemSummary, decision.nextStepSummary, ...optionLines);
}

async function workItemDetails(
  db: Prisma.TransactionClient,
  outcomeId: string,
  contractRevisionId: string,
  category: "failed" | "blocked"
): Promise<string> {
  const where = { outcomeId, contractRevisionId, executorType: "agent" } as const;
  if (category === "failed") {
    const items = await db.outcomeWorkItem.findMany({
      where: { ...where, status: "failed" },
      orderBy: { ordinal: "asc" },
      take: 3,
      select: { title: true, statusReason: true },
    });
    return lines(...items.map(({ title, statusReason }) => titledDetail(title, statusReason ?? "")));
  }

  const items = await db.outcomeWorkItem.findMany({
    where: { ...where, status: "running" },
    orderBy: { ordinal: "asc" },
    select: { progress: true },
  });
  const steps: string[] = [];
  for (const item of items) {
    const { tasks } = metadataRecord(item.progress);
    if (!Array.isArray(tasks)) continue;
    for (const value of tasks) {
      const { status, title, summary } = metadataRecord(value);
      if (status !== "blocked") continue;
      steps.push(titledDetail(text(title), text(summary)));
      if (steps.length === 3) return lines(...steps);
    }
  }
  return lines(...steps);
}

async function renderOutcome(db: Prisma.TransactionClient, payload: OutcomePayload, maxTextChars: number): Promise<Notification | null> {
  const outcome = await db.outcome.findUnique({
    where: { id: payload.outcomeId },
    select: { title: true, currentRevisionId: true, bot: { select: { name: true } } },
  });
  if (!outcome?.bot) return null;

  const category = payload.outcomeCategory;
  let detail = "";
  if (category === "decision_pending") {
    const decision = await decisionDetails(db, payload);
    if (decision === null) return null;
    detail = decision;
  } else if ((category === "failed" || category === "blocked") && outcome.currentRevisionId) {
    detail = await workItemDetails(db, payload.outcomeId, outcome.currentRevisionId, category);
  }
  return notification(payload, outcomePrefixes[category] + outcome.title, lines(outcome.bot.name, detail), maxTextChars);
}

async function renderRequest(db: Prisma.TransactionClient, payload: RequestPayload, maxTextChars: number): Promise<Notification | null> {
  const run = await db.run.findUnique({
    where: { id: payload.requestId },
    select: { userMessageId: true, channelId: true, requestProgress: true, bot: { select: { name: true } } },
  });
  if (!run) return null;

  const titles = await readRequestTitles(db, [run]);
  const title = titles.get(run.userMessageId) || "请求";
  const { summary, nextAction } = metadataRecord(run.requestProgress);
  return notification(payload, requestPrefixes[payload.state] + title, lines(run.bot.name, text(summary), text(nextAction)), maxTextChars);
}

function messageText(content: string): string {
  let count = 0;
  for (const { index } of graphemes.segment(content)) {
    if (count++ === 800) return content.slice(0, index);
  }
  return content;
}

export async function renderPluginNotification(
  db: Prisma.TransactionClient,
  payload: PluginNotificationPayload,
  maxTextChars: number
): Promise<PluginNotificationDeliveryInput["notification"] | null> {
  switch (payload.kind) {
    case "outcome":
      return renderOutcome(db, payload, maxTextChars);
    case "request":
    case "request_backfill":
      return renderRequest(db, payload, maxTextChars);
    case "plugin_work":
      return notification(payload, payload.title, payload.body, maxTextChars);
    case "todo": {
      if (payload.type === "digest") return notification(payload, payload.title, payload.body, maxTextChars);
      const todo = await db.outcome.findUnique({
        where: { id: payload.todoId, kind: "todo", ownerId: payload.ownerId },
        select: { title: true },
      });
      return todo ? notification(payload, "【紧急待办】" + todo.title, "", maxTextChars) : null;
    }
    case "message": {
      const message = await db.channelMessage.findUnique({
        where: { id: payload.messageId, channelId: payload.channelId, senderBotId: payload.botId },
        select: {
          id: true, channelId: true, sequence: true, senderBotId: true, sourceRunId: true,
          content: true, metadata: true,
          channel: { select: { kind: true, name: true } },
          senderBot: { select: { name: true } },
        },
      });
      if (!message?.senderBot) return null;

      const title = message.channel.kind === "group" ? message.channel.name : message.senderBot.name;
      const { type, attachment } = metadataRecord(message.metadata);
      const isText = (type === undefined || type === "text") && !attachment && Boolean(message.content.trim());
      const detail = isText ? messageText(message.content) : messageNotificationBody(message);
      return notification(payload, title, detail, maxTextChars);
    }
  }
}

export function renderPluginNotificationTest(now: Date, maxTextChars: number): PluginNotificationDeliveryInput["notification"] {
  return notification(
    { category: "test", occurredAt: now.toISOString() },
    "【测试】OutcomeGo 通知",
    "这是一条测试通知，用于确认通知渠道可以正常接收消息。",
    maxTextChars
  );
}
