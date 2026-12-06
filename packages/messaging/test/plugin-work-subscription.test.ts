import { expect, test } from "bun:test";
import { hasPluginWorkSubscription } from "../src/index";

const target = { botId: "bot-1", plugin: "dsh-web", resourceId: "session-1", actor: "agent-1" };
const pluginTrigger = { type: "plugin", plugin: target.plugin, events: ["session.completed"] };
const resourceTrigger = { ...pluginTrigger, resourceIds: [target.resourceId] };
const routine = {
  botId: target.botId,
  enabled: true,
  deletedAt: null,
  pausedAt: null,
  trigger: resourceTrigger,
};

test("plugin work subscriptions match a resource or actor without an event kind", () => {
  expect(hasPluginWorkSubscription([routine], target)).toBe(true);
  expect(hasPluginWorkSubscription([
    { ...routine, trigger: { ...pluginTrigger, actors: [target.actor] } },
  ], target)).toBe(true);
  expect(hasPluginWorkSubscription([routine], { ...target, resourceId: "session-2" })).toBe(false);
  expect(hasPluginWorkSubscription([routine], { ...target, plugin: "other-plugin" })).toBe(false);
});

test("plugin work subscriptions require every configured scope filter", () => {
  const scoped = { ...routine, trigger: { ...resourceTrigger, actors: [target.actor] } };
  expect(hasPluginWorkSubscription([scoped], target)).toBe(true);
  expect(hasPluginWorkSubscription([scoped], { ...target, resourceId: "session-2" })).toBe(false);
  expect(hasPluginWorkSubscription([scoped], { ...target, actor: "agent-2" })).toBe(false);
  expect(hasPluginWorkSubscription([scoped], { ...target, actor: null })).toBe(false);
  expect(hasPluginWorkSubscription([scoped], { ...target, resourceId: "session-2", actor: "agent-2" })).toBe(false);
});

test("only active routines owned by the target Bot count as subscriptions", () => {
  const now = new Date("2026-12-06T00:00:00Z");
  for (const ineligible of [
    { ...routine, enabled: false },
    { ...routine, deletedAt: now },
    { ...routine, pausedAt: now },
    { ...routine, botId: "bot-2" },
    { ...routine, botId: null },
  ]) {
    expect(hasPluginWorkSubscription([ineligible], target)).toBe(false);
  }
  expect(hasPluginWorkSubscription([{ ...routine, botId: null }], { ...target, botId: null })).toBe(false);
});

test("plugin listeners in groups count and invalid routines do not block a valid match", () => {
  const cron = { type: "cron", schedule: "@daily" };
  const malformed = { ...routine, trigger: pluginTrigger };
  const grouped = { ...routine, trigger: { type: "group", listeners: [cron, resourceTrigger] } };
  expect(hasPluginWorkSubscription([{ ...routine, trigger: cron }], target)).toBe(false);
  expect(hasPluginWorkSubscription([malformed], target)).toBe(false);
  expect(hasPluginWorkSubscription([malformed, grouped], target)).toBe(true);
});

test("plugin work subscriptions honor account-scoped plugin triggers", () => {
  const accountKey = "a".repeat(24);
  const whatsapp = {
    ...routine,
    trigger: { type: "plugin", plugin: "whatsapp", accountKey, events: ["message.received"], allMessages: true },
  };
  const whatsappTarget = { ...target, plugin: "whatsapp" };
  expect(hasPluginWorkSubscription([whatsapp], { ...whatsappTarget, accountKey })).toBe(true);
  expect(hasPluginWorkSubscription([whatsapp], { ...whatsappTarget, accountKey: "b".repeat(24) })).toBe(false);
  expect(hasPluginWorkSubscription([whatsapp], whatsappTarget)).toBe(false);
});
