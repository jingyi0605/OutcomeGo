import type { AgentNotificationPayload } from "@outcomego/contracts";
import type { OutcomeNotificationPayload, PluginWorkNotificationPayload, RequestNotificationPayload, TodoNotificationPayload } from "@outcomego/contracts/notification-content";
import { Prisma } from "@outcomego/db";

export const PLUGIN_NOTIFICATION_TOPIC = "plugin.notification";
export const NOTIFICATION_DELAY_MS = 1_500;
export const OUTCOME_NOTIFICATION_MERGE_MS = 60_000;

type PluginMessage = Omit<AgentNotificationPayload, "badgeCount" | "notificationSequence"> & {
  kind: "message";
  messageId: string;
  notificationSequence?: string;
};
type PluginOutcome = Omit<OutcomeNotificationPayload, "category"> & { outcomeCategory: OutcomeNotificationPayload["category"] };
type PluginRequestBackfill = Omit<RequestNotificationPayload, "kind" | "state" | "notificationSequence" | "badgeCount"> & {
  kind: "request_backfill";
  state: "needs_owner";
  messageId: string;
  messageSequence: string;
};

type PluginNotificationFact = (
  | (PluginMessage & { category: "action" | "message" })
  | (PluginOutcome & { category: "action" | "result" })
  | (RequestNotificationPayload & { category: "action" })
  | (PluginRequestBackfill & { category: "action" })
  | (TodoNotificationPayload & { category: "todo" })
  | PluginWorkNotificationPayload
) & { factKey: string };

export type PluginNotificationPayload = PluginNotificationFact & { occurredAt: string };

export const outcomeNotificationIsMergeable = (payload: Pick<OutcomeNotificationPayload, "priority" | "decisionId">) =>
  payload.priority < 4 && !payload.decisionId;

export async function enqueuePluginNotification(
  tx: Prisma.TransactionClient,
  fact: PluginNotificationFact,
  occurredAt: Date,
): Promise<number> {
  // Lifecycle operations lock the subscription before ending its outbox rows.
  // Holding a shared lock through commit makes those operations see every concurrent enqueue.
  const subscriptions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM "outcomego_plugin_notification_subscription"
    WHERE enabled AND "pausedByDisconnectAt" IS NULL AND ${fact.category} = ANY(categories)
      ${fact.kind === "request_backfill" ? Prisma.sql`AND NOT ('message' = ANY(categories))` : Prisma.empty}
    ORDER BY id FOR SHARE
  `);
  if (!subscriptions.length) return 0;

  const payload: PluginNotificationPayload = { ...fact, occurredAt: occurredAt.toISOString() };
  const json = payload as unknown as Prisma.InputJsonValue;
  const mergeable = fact.kind === "outcome" && outcomeNotificationIsMergeable(fact);
  const delay = mergeable ? OUTCOME_NOTIFICATION_MERGE_MS : fact.kind === "todo" ? 0 : NOTIFICATION_DELAY_MS;
  const availableAt = new Date(occurredAt.getTime() + delay);
  const pending = new Map(subscriptions.map(({ id }) => [id, {
    deliveryKey: `plugin:${fact.factKey}:${id}`, target: id, topic: PLUGIN_NOTIFICATION_TOPIC, payload: json, availableAt,
  }]));

  let merged = 0;
  if (fact.kind === "outcome" && mergeable) {
    // Outcome facts already hold the channel lock. Recheck status when replacing an
    // outbox payload because the dispatcher can claim it independently.
    const candidates = await tx.outboxDelivery.findMany({
      where: {
        topic: PLUGIN_NOTIFICATION_TOPIC,
        target: { in: subscriptions.map(({ id }) => id) },
        status: { in: ["pending", "failed"] },
        createdAt: { gt: new Date(occurredAt.getTime() - OUTCOME_NOTIFICATION_MERGE_MS) },
        availableAt: { gt: occurredAt },
        AND: [
          { payload: { path: ["outcomeId"], equals: fact.outcomeId } },
          { payload: { path: ["outcomeCategory"], equals: fact.outcomeCategory } },
          { payload: { path: ["contractRevision"], equals: fact.contractRevision } },
          { payload: { path: ["priority"], lt: 4 } },
          { payload: { path: ["decisionId"], equals: Prisma.AnyNull } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      distinct: ["target"],
      select: { id: true, target: true },
    });
    for (const { id, target } of candidates) {
      const updated = await tx.outboxDelivery.updateMany({
        where: { id, status: { in: ["pending", "failed"] } },
        data: { payload: json },
      });
      if (updated.count) {
        pending.delete(target);
        merged += updated.count;
      }
    }
  }

  if (!pending.size) return merged;
  const created = await tx.outboxDelivery.createMany({ data: [...pending.values()], skipDuplicates: true });
  return merged + created.count;
}
