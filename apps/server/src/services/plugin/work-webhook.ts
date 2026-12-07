import { createHash } from "node:crypto";
import { PLUGIN_WORK_CHANGED_TOPIC } from "@outcomego/contracts/event-protocol";
import { resolveTaskPolicy } from "@outcomego/contracts/task-policy";
import { reducePluginWork, type PluginWorkObservation, type PluginWorkStateRow } from "@outcomego/contracts/task-overview";
import type { Prisma, PrismaClient } from "@outcomego/db";
import { parseAutomationEvent, readFeatureSettings, type AutomationEvent } from "@outcomego/messaging";
import { PLUGIN_WORK_POLL_DEFAULT_SECONDS, type PluginWorkTracking } from "@outcomego/plugin-sdk";
import { hostFields, readWorkWebhookSecret } from "./events";
import { definitionFromManifest, jsonObject } from "./values";
import { resolvePluginWorkAttribution } from "./work-attribution";
import { parseWorkExclusions, readWorkPath, readWorkSummary } from "./work-mapping";
import { readWorkWebhookBody, verifyWorkWebhookSignature } from "./work-webhook-signature";

const RECEIPT_SCOPE = "plugin-work-webhook";
const RECEIPT_TTL_MS = 86_400_000;
const REFRESH_DELAY_MS = 2_000;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const connectionSelect = {
  id: true, status: true, connectorKey: true, runtimeGeneration: true, alias: true,
  configuration: true, credentials: true, webhookReceivedAt: true, workSyncedAt: true, workAllowedScopeIds: true,
  installation: { select: { status: true, manifest: true, pluginKey: true } },
} satisfies Prisma.PluginConnectionSelect;
type Connection = Prisma.PluginConnectionGetPayload<{ select: typeof connectionSelect }>;
type Edge = Extract<PluginWorkObservation, { kind: "edge" }>;
type ReceiptKey = { scope: string; key: string };
type Accepted = { status: 200 | 400 | 401 | 404 } | { refresh: true } | { key: ReceiptKey; event: AutomationEvent };

function configuredWebhook(connection: Connection | null) {
  if (connection?.status !== "ready" || connection.installation.status !== "installed") return;
  const tracking = definitionFromManifest(connection.installation.manifest)?.connections.find(
    (connector) => connector.key === connection.connectorKey
  )?.workTracking;
  const webhook = tracking?.webhook;
  const secret = readWorkWebhookSecret(connection.credentials, webhook?.secretConfigKey);
  if (tracking && webhook && secret) return { tracking, webhook, secret };
}

function boundedId(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim() && value.length <= maxLength && !value.includes("\0") ? value : null;
}

function readText(payload: unknown, path: string | undefined): string | null {
  const value = path ? readWorkPath(payload, path) : undefined;
  if (typeof value !== "string") return null;
  return value.replaceAll("\0", "").slice(0, 200).replace(/[\uD800-\uDBFF]$/u, "").trim() || null;
}

function isEdgeState(state: string): state is Edge["state"] {
  return state === "completed" || state === "failed" || state === "interrupted" || state === "waiting_owner";
}

function initialState(now: Date): PluginWorkStateRow {
  return {
    state: "idle", revision: 0, stateSince: now, attention: null, attentionRef: null, edgeOccurredAt: null,
    listStatus: null, listUpdatedAt: null, baselineUpdatedAt: null, idleStreak: 0, observedAt: null, goneAt: null,
    origin: "external", ackedRevision: null,
  };
}

export class PluginWebhookReceiver {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly dispatch: (event: AutomationEvent) => Promise<unknown>,
    private readonly requestRefresh: (connectionId: string, options: { delayMs: number }) => void,
    private readonly now: () => Date = () => new Date(),
    private readonly onAccepted?: (connectionId: string) => Promise<void>,
  ) {}

  pruneReceipts() {
    return this.prisma.idempotencyRecord.deleteMany({ where: { scope: RECEIPT_SCOPE, expiresAt: { lte: this.now() } } });
  }

  async receive(connectionId: string, request: Request): Promise<Response> {
    const reply = (status: number) => new Response(null, { status });
    if (!UUID.test(connectionId)) return reply(404);
    try {
      const connection = await this.loadConnection(this.prisma, connectionId);
      const config = configuredWebhook(connection);
      if (!connection || !config) return reply(404);
      const body = await readWorkWebhookBody(request);
      if (body === null) return reply(413);
      const receivedAt = this.now();
      if (!verifyWorkWebhookSignature(request.headers, body, config.secret, config.webhook.signature, receivedAt.getTime())) {
        return reply(401);
      }

      const accepted = await this.prisma.$transaction((tx) => this.accept(tx, connection, request.headers, body, receivedAt));
      if ("status" in accepted) return reply(accepted.status);
      if ("refresh" in accepted) {
        this.requestRefresh(connectionId, { delayMs: REFRESH_DELAY_MS });
      } else if (await this.dispatchOnce(accepted.key, accepted.event)) {
        this.requestRefresh(connectionId, { delayMs: REFRESH_DELAY_MS });
        void this.onAccepted?.(connectionId).catch(() => undefined);
      }
      return reply(200);
    } catch {
      return reply(503);
    }
  }

  private loadConnection(client: Prisma.TransactionClient, id: string) {
    return client.pluginConnection.findUnique({ where: { id }, select: connectionSelect });
  }

  private async accept(
    tx: Prisma.TransactionClient, snapshot: Connection, headers: Headers, body: Buffer, receivedAt: Date,
  ): Promise<Accepted> {
    await tx.$queryRaw`SELECT id FROM "outcomego_plugin_connection" WHERE id = ${snapshot.id}::uuid FOR UPDATE`;
    const connection = await this.loadConnection(tx, snapshot.id);
    const config = configuredWebhook(connection);
    if (!connection || !config || connection.runtimeGeneration !== snapshot.runtimeGeneration) return { status: 404 };
    const { webhook, tracking } = config;
    if (!verifyWorkWebhookSignature(headers, body, config.secret, webhook.signature, receivedAt.getTime())) return { status: 401 };
    if (!connection.webhookReceivedAt || receivedAt > connection.webhookReceivedAt) {
      await tx.pluginConnection.update({ where: { id: connection.id }, data: { webhookReceivedAt: receivedAt } });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      return { status: 400 };
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { status: 400 };
    const kind = readWorkPath(payload, webhook.typePath);
    if (typeof kind !== "string" || kind === "webhook.test" || !Object.hasOwn(webhook.events, kind)) return { status: 200 };
    if (!connection.workSyncedAt) return { refresh: true };
    const scopeId = readWorkPath(payload, webhook.workspaceIdPath);
    if (typeof scopeId !== "string" || !Array.isArray(connection.workAllowedScopeIds) || !connection.workAllowedScopeIds.includes(scopeId)) {
      return { status: 200 };
    }
    const configValues = jsonObject(jsonObject(connection.configuration).values);
    const exclusions = parseWorkExclusions(tracking.scope.excludeConfigKey ? configValues[tracking.scope.excludeConfigKey] : undefined);
    if (exclusions.ids.has(scopeId)) return { status: 200 };

    const id = boundedId(readWorkPath(payload, webhook.eventIdPath), 150);
    if (!id) return { status: 400 };
    const key = { scope: RECEIPT_SCOPE, key: `${connection.id}:${id}` };
    const receipt = await tx.idempotencyRecord.findUnique({ where: { scope_key: key } });
    if (receipt?.status === "completed") return { status: 200 };
    const requestHash = createHash("sha256").update(body).digest("hex");
    if (receipt && receipt.requestHash !== requestHash) return { status: 400 };

    const mapping = webhook.events[kind]!;
    const ref = mapping.refPath ? boundedId(readWorkPath(payload, mapping.refPath), 512) : null;
    const state = ref && mapping.stateWhenRef && Object.hasOwn(mapping.stateWhenRef, ref)
      ? mapping.stateWhenRef[ref]! : mapping.state;
    const externalId = boundedId(readWorkPath(payload, webhook.sessionIdPath), 512);
    const timestamp = readWorkPath(payload, webhook.occurredAtPath);
    const occurredAt = new Date(typeof timestamp === "number" ? timestamp : typeof timestamp === "string" ? timestamp : NaN);
    if (!externalId || !isEdgeState(state) || !Number.isFinite(occurredAt.getTime()) || scopeId.includes("\0")) return { status: 400 };

    const title = readText(payload, webhook.sessionTitlePath);
    const actorLabel = readText(payload, webhook.actorPath);
    const agentType = readText(payload, webhook.agentTypePath)?.slice(0, 80) ?? null;
    const summary = readWorkSummary(payload, mapping.summaryPath)?.replaceAll("\0", "") || null;
    let event: AutomationEvent;
    try {
      event = parseAutomationEvent(hostFields({
        id, kind, resourceId: externalId, actor: actorLabel ?? undefined, occurredAt: occurredAt.toISOString(),
        text: [title, summary].filter(Boolean).join("\n"),
      }, "plugin", connection.id, { pluginKey: connection.installation.pluginKey, alias: connection.alias }));
    } catch {
      return { status: 400 };
    }
    if (!receipt) {
      const scopeName = readText(payload, webhook.workspaceNamePath);
      await this.persistEdge(tx, connection.id, tracking, externalId, { scopeId, scopeName, title, summary, actorLabel, agentType }, {
        kind: "edge", state, attention: mapping.attention, attentionRef: ref, occurredAt, observedAt: receivedAt,
      });
      await tx.idempotencyRecord.create({ data: { ...key, requestHash, expiresAt: new Date(receivedAt.getTime() + RECEIPT_TTL_MS) } });
    }
    return { key, event };
  }

  private async persistEdge(
    tx: Prisma.TransactionClient, connectionId: string, tracking: PluginWorkTracking, externalId: string,
    display: { scopeId: string; scopeName: string | null; title: string | null; summary: string | null; actorLabel: string | null; agentType: string | null },
    observation: Edge,
  ) {
    const existing = await tx.pluginWorkItem.findUnique({ where: { connectionId_externalId: { connectionId, externalId } } });
    const previous = existing ? existing as typeof existing & PluginWorkStateRow : initialState(observation.observedAt);
    const next = reducePluginWork(previous, observation);
    if (next === previous) return;
    const policy = resolveTaskPolicy((await readFeatureSettings(tx)).taskPolicy);
    const attribution = await resolvePluginWorkAttribution(tx, {
      connectionId, createdBy: tracking.createdBy, items: [existing ?? { externalId }], now: observation.observedAt,
      syncIntervalSeconds: tracking.list.intervalSeconds ?? PLUGIN_WORK_POLL_DEFAULT_SECONDS,
      notifyConfirmSeconds: Number(policy["pluginWork.notifyConfirmSeconds"]),
    });
    const { state, attention, attentionRef, revision, stateSince, edgeOccurredAt, baselineUpdatedAt, idleStreak, goneAt } = next;
    const data = {
      ...display, title: display.title ?? existing?.title ?? "Untitled session",
      scopeName: display.scopeName ?? (existing?.scopeId === display.scopeId ? existing.scopeName : null),
      actorLabel: display.actorLabel ?? existing?.actorLabel ?? null,
      agentType: display.agentType ?? existing?.agentType ?? null,
      state, attention, attentionRef, revision, stateSince, edgeOccurredAt, baselineUpdatedAt, idleStreak, goneAt,
      ...attribution.get(externalId),
    };
    if (existing) await tx.pluginWorkItem.update({ where: { id: existing.id }, data });
    else await tx.pluginWorkItem.create({ data: { ...data, connectionId, externalId } });
    await tx.event.create({ data: { topic: PLUGIN_WORK_CHANGED_TOPIC, entityId: connectionId, payload: { connectionId } } });
  }

  private dispatchOnce(key: ReceiptKey, event: AutomationEvent): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const [receipt] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status FROM "outcomego_idempotency_record" WHERE scope = ${key.scope} AND key = ${key.key} FOR UPDATE`;
      if (!receipt) throw new Error("Webhook receipt is missing");
      if (receipt.status === "completed") return false;
      await this.dispatch(event);
      await tx.idempotencyRecord.update({ where: { scope_key: key }, data: { status: "completed" } });
      return true;
    });
  }
}
