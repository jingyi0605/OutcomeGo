import { createHash } from "node:crypto";
import { Schema } from "effect";
import {
  ApiError,
  BOT_IDENTITY_MAX_LENGTH,
  DisconnectChannelToolInput,
  resolveBotAvatarColorName,
  STATE_TOOL_TARGETS,
  type StateToolName,
  UpdateAvatarToolInput,
  UpdateMemoryToolInput,
  UpdateProfileInvocationInput,
  RetireMemoryInvocationInput,
  UpdateRoutineToolInput,
  UpdateSkillToolInput,
  type UpdateStateInput,
} from "@outcomego/contracts";
import type { Prisma, PrismaClient } from "@outcomego/db";
import type { AutomationWebhooksService } from "./services/automation-webhooks";
import { BotIdentityService } from "./services/bot-identity";
import {
  appendAgentTimelineEvent,
  automationContextRunId,
  DuplicateSkillError,
  isMemoryCurationRun,
  lockAgentLifecycle,
  type AgentDataStore,
  type RoutineService,
  type TimelineEventWakeHost,
} from "@outcomego/messaging";

const requiredText = (
  value: string | undefined,
  field: string,
  tool: StateToolName,
  action: string
): string => {
  const text = value?.trim();
  if (!text) {
    throw new ApiError(400, "state_field_required", `${tool} ${action} requires ${field}`);
  }
  return text;
};

/** The reference's state refusal: a normal result the model reads as "Not saved: <reason>". */
const refused = (target: string, action: string, reason: string) => ({ target, action, refused: reason });

const stateError = (tool: StateToolName, action: string): never => {
  throw new ApiError(400, "state_action_invalid", `${tool} does not support action=${action}`);
};

const PROFILE_FIELDS = ["name", "description", "title", "avatar_shape", "avatar_color"] as const;
const IDENTITY_FIELDS = ["identity", "identity_append"] as const;
const PROFILE_TOOL_FIELDS = [...PROFILE_FIELDS, ...IDENTITY_FIELDS];
const hasIdentityWrite = (input: UpdateStateInput) => IDENTITY_FIELDS.some((field) => input[field] !== undefined);
const IDENTITY_DIRECT_CHAT_REFUSAL =
  "the identity can only be changed in a direct conversation with the owner or in response to a 1:1 SendToAgent message from a teammate conveying the owner's request. Tell the owner what you wanted to change and let them ask for it there.";
const SHARED_MEMORY_SHARED_CONVERSATION_REFUSAL =
  "shared_profile and shared_journal are the owner's memory across their assistants and are not written from a shared conversation.";
const SETTINGS_FIELDS = ["notify_on_updates", "drafting_disabled"] as const;
const DRAFTING_OFF_NEEDS_THE_USER =
  'only the user can turn drafts off. Nothing was changed. Tell them to click "Disable drafts for this Bot" on a draft card.';
// A routine run may pause or delete routines, but anything else waits for a conversation.
const ROUTINE_RUN_REFUSALS = {
  create: "a routine run cannot create another routine. Tell the user what you wanted to schedule and let them ask for it in a conversation.",
  unverified: "a routine run cannot update a routine when the routine that started it cannot be verified. Tell the user what you wanted to change and let them ask for it in a conversation.",
  update: "a routine run can only update the routine that started it. Tell the user what you wanted to change and let them ask for it in a conversation.",
  enable: "a routine run cannot enable a routine. Tell the user what you wanted to resume and let them ask for it in a conversation.",
};

const stateToolArguments = {
  UpdateMemory: UpdateMemoryToolInput,
  RetireMemory: RetireMemoryInvocationInput,
  UpdateRoutine: UpdateRoutineToolInput,
  UpdateSkill: UpdateSkillToolInput,
  UpdateProfile: UpdateProfileInvocationInput,
  UpdateAvatar: UpdateAvatarToolInput,
  DisconnectChannel: DisconnectChannelToolInput,
} satisfies Record<StateToolName, Schema.Schema.AnyNoContext>;

const eventPayload = (value: Record<string, unknown>): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

const sanitizeRoutineToolResult = (result: Record<string, unknown>): Record<string, unknown> => {
  if (
    result.target !== "routine" ||
    !result.webhook ||
    typeof result.webhook !== "object" ||
    Array.isArray(result.webhook)
  )
    return result;
  const webhook = result.webhook as Record<string, unknown>;
  return {
    ...result,
    webhook: {
      configured: true,
      ...(typeof webhook.status === "string" ? { status: webhook.status } : {}),
    },
  };
};

export class DurableStateService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly routines: RoutineService,
    private readonly agentData: AgentDataStore,
    private readonly timelineHost: TimelineEventWakeHost,
    private readonly automationWebhooks?: AutomationWebhooksService,
    private readonly identity = new BotIdentityService(prisma)
  ) {}

  /** Run one state tool call as an update of its fixed target. */
  async executeTool(
    botId: string,
    callId: string,
    tool: StateToolName,
    args: unknown,
    runId: string | null = null
  ): Promise<Record<string, unknown>> {
    const schema: Schema.Schema.AnyNoContext = stateToolArguments[tool];
    const input: Partial<UpdateStateInput> = Schema.decodeUnknownSync(schema)(args);
    const run = (state: UpdateStateInput, key = callId) => this.execute(botId, key, state, runId, tool);
    if (tool === "DisconnectChannel") return run({ ...input, target: "channel", action: "disconnect" });
    if (tool === "RetireMemory") return run({ ...input, target: "memory", action: "retire" });
    if (tool === "UpdateRoutine" && input.action === "get") return this.readRoutine(botId, runId, input.id);
    if (tool !== "UpdateProfile") return run({ ...input, target: STATE_TOOL_TARGETS[tool], action: input.action! });
    // Profile and settings are separate state. When both change, the settings half is
    // its own idempotent update under a derived call id.
    const passed = (fields: readonly (keyof UpdateStateInput)[]) =>
      Object.fromEntries(fields.filter((field) => input[field] !== undefined).map((field) => [field, input[field]]));
    const profile: UpdateStateInput = { ...passed(PROFILE_TOOL_FIELDS), target: "profile", action: "set" };
    const settings: UpdateStateInput = { ...passed(SETTINGS_FIELDS), target: "settings", action: "set" };
    const changesSettings = SETTINGS_FIELDS.some((field) => input[field] !== undefined);
    if (!changesSettings || PROFILE_TOOL_FIELDS.every((field) => input[field] === undefined))
      return run(changesSettings ? settings : profile);
    const saved = await run(profile);
    if (typeof saved.refused === "string" && !hasIdentityWrite(profile)) return saved;
    const profileResult = typeof saved.refused === "string"
      ? { target: "profile", action: "set", identity_refused: saved.refused }
      : saved;
    try {
      return { ...profileResult, settings: await run(settings, `${callId}:settings`) };
    } catch (error) {
      // The profile change stands; report the settings that did not save.
      return { ...profileResult, settings_error: error instanceof Error ? error.message : String(error) };
    }
  }

  async execute(
    botId: string,
    callId: string,
    input: UpdateStateInput,
    runId: string | null,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    await this.agentData.reconcileBot(botId);
    const bot = await this.prisma.bot.findUnique({ where: { id: botId } });
    if (!bot || bot.status !== "active") {
      throw new ApiError(404, "bot_not_found", "Active bot not found");
    }
    const scope = `state:${botId}`;
    const identityWrite = input.target === "profile" && hasIdentityWrite(input);
    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { scope_key: { scope, key: callId } },
    });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new ApiError(
          409,
          "state_call_conflict",
          `This ${tool} call id was already used with different arguments`
        );
      }
      if (existing.status === "completed" && existing.response) {
        return sanitizeRoutineToolResult(existing.response as Record<string, unknown>);
      }
      if (identityWrite) throw new ApiError(409, "state_call_in_progress", `This ${tool} call is in progress. Retry the same call id.`);
    } else {
      try {
        await this.prisma.idempotencyRecord.create({
          data: { scope, key: callId, requestHash, expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1_000) },
        });
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "P2002") throw error;
        // A concurrent identical request won creation. Return its completed
        // receipt, or a retryable conflict rather than leaking a database error.
        const winner = await this.prisma.idempotencyRecord.findUnique({ where: { scope_key: { scope, key: callId } } });
        if (winner && winner.requestHash !== requestHash)
          throw new ApiError(409, "state_call_conflict", `This ${tool} call id was already used with different arguments`);
        if (winner?.status === "completed" && winner.response) return winner.response as Record<string, unknown>;
        throw new ApiError(409, "state_call_in_progress", `This ${tool} call is in progress. Retry the same call id.`);
      }
    }

    try {
      const complete = async (tx: Prisma.TransactionClient, result: Record<string, unknown>) => {
        await tx.event.create({
          data: {
            topic: "bot.state.updated",
            entityId: botId,
            payload: eventPayload({
              botId,
              callId,
              target: input.target,
              action: input.action,
              result,
            }),
          },
        });
        await tx.idempotencyRecord.update({
          where: { scope_key: { scope, key: callId } },
          data: { status: "completed", response: eventPayload(result) },
        });
      };
      if (identityWrite) {
        const result = await this.profile(botId, callId, input, tool, runId, complete);
        await this.agentData.projectBot(botId);
        return result;
      }
      const result = sanitizeRoutineToolResult(await this.mutate(botId, callId, runId, input, tool));
      await this.agentData.projectBot(botId);
      await this.prisma.$transaction((tx) => complete(tx, result));
      return result;
    } catch (error) {
      await this.prisma.idempotencyRecord.deleteMany({
        where: { scope, key: callId, status: "processing", requestHash },
      });
      throw error;
    }
  }

  private async mutate(
    botId: string,
    callId: string,
    runId: string | null,
    input: UpdateStateInput,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    switch (input.target) {
      case "memory":
        return this.memory(botId, input, runId, tool);
      case "routine": {
        if (!["create", "update", "pause", "resume", "delete"].includes(input.action)) {
          return stateError(tool, input.action);
        }
        const { owner, group, firing, inRun } = await this.routineContext(botId, runId);
        if (inRun) {
          const own = input.id === firing?.id || input.id === firing?.slug;
          const refused =
            input.action === "create" ? ROUTINE_RUN_REFUSALS.create
            : input.action === "resume" ? ROUTINE_RUN_REFUSALS.enable
            : input.action !== "update" || input.id === undefined ? undefined
            : !firing ? ROUTINE_RUN_REFUSALS.unverified
            : !own ? ROUTINE_RUN_REFUSALS.update
            : input.enabled === true ? ROUTINE_RUN_REFUSALS.enable
            : undefined;
          if (refused) return { target: "routine", action: input.action, refused };
        }
        if (input.action === "create" && input.trigger && this.triggerIsWebhook(input.trigger))
          this.automationWebhooks?.validateRoutineWebhookConfiguration(input.webhook?.publicUrl);
        const previous = input.action === "update"
          ? await this.routines.detailOwner(owner, requiredText(input.id, "id", tool, input.action)).catch((error: unknown) => {
              if (error instanceof ApiError && error.code === "routine_not_found")
                throw new ApiError(404, "routine_not_found", `no routine with folder "${input.id}" exists. List the automations folder, then pass its id.`);
              throw error;
            })
          : null;
        if (input.action === "update" && input.trigger && this.triggerIsWebhook(input.trigger))
          this.automationWebhooks?.validateRoutineWebhookConfiguration(input.webhook?.publicUrl);
        const routine = await this.routines.mutateOwner(owner, callId, runId, {
          action: input.action as "create" | "update" | "pause" | "resume" | "delete",
          id: input.id,
          name: input.name,
          prompt: input.prompt,
          schedule: input.schedule,
          trigger: input.trigger,
          enabled: input.enabled,
        }).catch((error: unknown) => {
          if (!(error instanceof ApiError)) throw error;
          if (error.code === "routine_schedule_too_frequent")
            return { target: "routine", action: input.action, refused: error.message };
          if (error.code !== "routine_not_found") throw error;
          if (input.action === "pause" || input.action === "delete")
            return { target: "routine", action: input.action, refused: `no routine with folder "${input.id}" exists.` };
          throw new ApiError(404, "routine_not_found", `no routine with folder "${input.id}" exists. List the automations folder, then pass its id.`);
        });
        if (typeof routine.refused === "string") return routine;
        const savedRoutine = routine as Record<string, unknown>;
        const result: Record<string, unknown> = {
          ...savedRoutine,
          owner: { ...owner, ...(group ? { name: group.name } : {}) },
          // Outside a routine run, a saved routine is summarized for the user.
          ...(!inRun && ["create", "update"].includes(input.action) ? { delivery_nudge: true } : {}),
        };
        if (!this.automationWebhooks) return result;
        if (["create", "update"].includes(input.action)) {
          const savedTrigger = savedRoutine.trigger as Record<string, unknown> | undefined;
          if (this.triggerIsWebhook(savedTrigger)) {
            const webhook = await this.automationWebhooks.ensureRoutineWebhook(
              String(savedRoutine.id),
              owner,
              input.webhook
            );
            result.webhook = { configured: true, status: webhook.status };
          } else if (previous?.trigger && this.triggerIsWebhook(previous.trigger)) {
            await this.automationWebhooks.removeRoutineWebhook(String(savedRoutine.id), owner);
          }
        } else if (input.action === "pause" || input.action === "resume") {
          await this.automationWebhooks.setRoutineWebhookEnabled(
            String(savedRoutine.id),
            owner,
            input.action === "resume"
          );
        } else if (input.action === "delete") {
          await this.automationWebhooks.removeRoutineWebhook(String(savedRoutine.id), owner);
        }
        return result;
      }
      case "skill":
        return this.skill(botId, input, tool);
      case "profile":
        return this.profile(botId, callId, input, tool);
      case "settings":
        return this.settings(botId, input, tool);
      case "channel":
        return this.channel(botId, input, tool);
      case "avatar":
        return this.avatar(botId, input, tool);
    }
  }

  /** Whose routines this call reaches, and in a routine run, the routine that started it. */
  private async routineContext(botId: string, runId: string | null) {
    const run = runId ? await this.prisma.run.findFirst({ where: { id: runId, botId }, select: {
      id: true, channelId: true, origin: true, inboxEvents: { take: 1, select: { payload: true } },
    } }) : null;
    const group = run?.channelId ? await this.prisma.channel.findFirst({ where: {
      id: run.channelId, kind: "group", archivedAt: null, members: { some: { botId } },
    }, select: { id: true, name: true } }) : null;
    const owner = group ? { kind: "group" as const, id: group.id } : { kind: "bot" as const, id: botId };
    const inRun = run?.origin === "routine";
    const firing = inRun ? (await this.prisma.routineExecution.findUnique({
      where: { runId: automationContextRunId(run.id, run.inboxEvents[0]?.payload) },
      select: { routine: { select: { id: true, slug: true } } },
    }))?.routine : undefined;
    return { owner, group, firing, inRun };
  }

  /** UpdateRoutine get: the saved prompt and trigger, without changing anything. */
  private async readRoutine(botId: string, runId: string | null, id: string | undefined): Promise<Record<string, unknown>> {
    if (!id) throw new ApiError(400, "state_field_required", "'id' is required for routine get.");
    // Routine files the bot edited directly are read back first.
    await this.agentData.reconcileBot(botId);
    const { owner, firing, inRun } = await this.routineContext(botId, runId);
    if (inRun && id !== firing?.id && id !== firing?.slug)
      return { target: "routine", action: "get", refused: "a routine run can only read the routine that started it." };
    const routine = await this.routines.detailOwner(owner, id).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "routine_not_found")
        throw new ApiError(404, "routine_not_found", `no routine with folder "${id}" exists. Your routines and their folder ids are in the latest <automation_status> reminder.`);
      throw error;
    });
    const result: Record<string, unknown> = {
      target: "routine", action: "get", id: routine.id, folder: routine.folder, name: routine.name,
      enabled: routine.enabled, schedule: routine.schedule, trigger: routine.trigger, prompt: routine.prompt,
    };
    if (routine.trigger && this.triggerIsWebhook(routine.trigger) && this.automationWebhooks) {
      const webhook = await this.automationWebhooks.routineWebhook(routine.id, owner);
      if (webhook) result.webhook = { configured: true, status: webhook.status };
    }
    return result;
  }

  private triggerIsWebhook(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const trigger = value as Record<string, unknown>;
    return trigger.type === "webhook" || (trigger.type === "group" && Array.isArray(trigger.listeners) && trigger.listeners.some((listener) => this.triggerIsWebhook(listener)));
  }

  private async memory(
    botId: string,
    input: UpdateStateInput,
    runId: string | null,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    const curation = await isMemoryCurationRun(this.prisma, botId, runId);
    const provenance = { source: curation ? "curation" as const : "tool" as const, turnId: runId ?? undefined };
    if (curation && (input.action === "forget" || input.action === "replace")) {
      return refused("memory", input.action, "curation only adds merged facts and retires obsolete facts. Use RetireMemory with a reason.");
    }
    if (input.action === "retire") {
      const result = await this.agentData.retireMemory(botId, input.id ?? "", input.reason ?? "", provenance);
      if (curation && "retired" in result && result.retired) console.info("memory.curation.processed", { botId, runId, action: "retire", count: 1 });
      return { target: "memory", action: "retire", ...result };
    }
    if (input.action !== "write" && input.action !== "forget" && input.action !== "replace") {
      return stateError(tool, input.action);
    }
    const fact = requiredText(input.fact, "fact", tool, input.action);
    const type = input.type;
    if (!type) throw new ApiError(400, "state_field_required", `${tool} ${input.action} requires type`);
    const scope = type === "shared_profile" || type === "shared_journal" ? "user" : "agent";
    const run = runId ? await this.prisma.run.findFirst({ where: { id: runId, botId }, select: { channelId: true } }) : null;
    if (scope === "user" && (await this.agentData.isSharedConversation(botId, run?.channelId))) {
      return { target: "memory", action: input.action, type, refused: SHARED_MEMORY_SHARED_CONVERSATION_REFUSAL };
    }
    if (input.action === "forget") {
      const removed = await this.agentData.forgetMemory(botId, { scope, fact }, runId ?? undefined);
      return { target: "memory", action: "forget", type, forgotten: removed.forgotten, fact: removed.content };
    }
    if (input.action === "replace") {
      const id = requiredText(input.id, "id", tool, input.action);
      if (input.reason !== undefined && input.reason.trim().length > 200) {
        return refused("memory", "replace", "give a reason of 1–200 characters.");
      }
      const saved = await this.agentData.replaceMemory(botId,
        { scope, tier: type === "profile" || type === "shared_profile" ? "profile" : "log", id, fact, reason: input.reason },
        { source: "tool", ...(runId ? { turnId: runId } : {}) });
      return { target: "memory", action: "replace", type, ...saved, fact: saved.content };
    }
    if (input.reason !== undefined && input.reason.trim().length > 200) {
      return refused("memory", "write", "give a reason of 1–200 characters.");
    }
    const saved = await this.agentData.writeMemory(
      botId,
      { scope, tier: type === "profile" || type === "shared_profile" ? "profile" : "log", fact, reason: input.reason },
      provenance
    );
    if (saved.refused) return refused("memory", "write", saved.refused);
    if (curation && saved.saved) console.info("memory.curation.processed", { botId, runId, action: "write", count: 1 });
    return { target: "memory", action: "write", type, id: saved.logicalId, saved: saved.saved, fact: saved.content };
  }

  private async skill(
    botId: string,
    input: UpdateStateInput,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    if (input.action === "delete") {
      const id = requiredText(input.id, "id", tool, input.action);
      if (!(await this.agentData.deleteSkill(botId, id)))
        return refused("skill", "delete", `no skill with id "${id}" exists, or it is a managed or plugin skill, which cannot be deleted.`);
      return { target: "skill", action: "delete", id, deleted: true };
    }
    if (input.action !== "write") return stateError(tool, input.action);

    const missing = `no skill with id "${input.id}" exists, or the new fields were invalid. Managed and plugin skills cannot be edited.`;
    const [name, description, body] = [input.name, input.description, input.body].map((value) => value?.trim());
    if (!name || !description || !body)
      return refused("skill", "write", input.id === undefined
        ? "the skill could not be saved. A name, a one-line description, and a non-empty body are all required."
        : missing);
    const saved = await this.agentData.writeSkill(botId, { id: input.id, name, description, body }).catch((error: unknown) => {
      if (error instanceof Error && error.message === "Skill not found") return null;
      if (error instanceof DuplicateSkillError)
        return {
          duplicate: error.existing,
        };
      throw error;
    });
    if (!saved) return refused("skill", "write", missing);
    if ("duplicate" in saved)
      return refused(
        "skill",
        "write",
        `a skill named "${saved.duplicate.name}" already exists (id "${saved.duplicate.slug}"), so nothing was saved. Skills are one shared library and must not be duplicated. To update it, Read its SKILL.md and call write again with id "${saved.duplicate.slug}" and the full new content. Only if this is genuinely a different skill, choose a clearly different name.`
      );
    return {
      target: "skill",
      action: "write",
      id: saved.id,
      name: saved.name,
      saved: true,
      ...(saved.similar.length ? { similar: saved.similar } : {}),
    };
  }

  private async profile(
    botId: string,
    callId: string,
    input: UpdateStateInput,
    tool: StateToolName,
    runId: string | null = null,
    complete?: (tx: Prisma.TransactionClient, result: Record<string, unknown>) => Promise<void>
  ): Promise<Record<string, unknown>> {
    if (input.action !== "set") return stateError(tool, input.action);
    if (PROFILE_TOOL_FIELDS.every((field) => input[field] === undefined))
      return refused("profile", "set", "nothing to change. Pass at least one of name, description, title, avatar_shape, avatar_color, identity, or identity_append.");
    const identityWrite = hasIdentityWrite(input);
    const changesProfile = PROFILE_FIELDS.some((field) => input[field] !== undefined);
    const name = input.name?.trim();
    const description = input.description?.trim();
    return this.agentData.mutateBotFiles(botId, changesProfile ? ["profile"] : [], async (tx) => {
      const finish = async (result: Record<string, unknown>) => {
        await complete?.(tx, result);
        return result;
      };
      if (name === "") return finish(refused("profile", "set", "a blank name is not allowed."));
      if (identityWrite) await lockAgentLifecycle(tx, botId);
      const previous = await tx.bot.findUniqueOrThrow({ where: { id: botId } });
      const identity = identityWrite ? await this.writeProfileIdentity(tx, botId, callId, input, runId, previous.instructions) : null;
      if (!changesProfile && identity?.identity_refused) {
        return finish(refused("profile", "set", identity.identity_refused));
      }
      const bot = changesProfile ? await tx.bot.update({
        where: { id: botId },
        data: { name, description, title: input.title, icon: input.avatar_shape, color: input.avatar_color === undefined ? undefined : resolveBotAvatarColorName(input.avatar_color) },
        select: { id: true, name: true, description: true, title: true, icon: true, color: true },
      }) : previous;
      if (name) {
        await tx.channel.updateMany({
          where: { directKey: `bot:${botId}` },
          data: { name },
        });
      }
      if (previous.name && name && previous.name !== name) {
        await appendAgentTimelineEvent(tx, this.timelineHost, {
          botId,
          clientId: `profile-state:${callId}`,
          event: { type: "name-changed", from: previous.name, to: name },
        });
      }
      return finish({
        target: "profile", action: "set", name: bot.name, description: bot.description, title: bot.title,
        avatar_shape: bot.icon, avatar_color: bot.color, updated: changesProfile || identity?.identity_updated === true,
        ...identity,
      });
    });
  }

  private async writeProfileIdentity(
    tx: Prisma.TransactionClient, botId: string, callId: string, input: UpdateStateInput, runId: string | null, previous: string
  ) {
    const eligible = runId && await tx.run.findFirst({
      where: {
        id: runId,
        botId,
        bot: { status: "active", subagentIdentity: null },
        channel: { kind: "bot_dm", directKey: `bot:${botId}`, archivedAt: null },
        OR: [
          { origin: "user" },
          { origin: "agent", inboxEvents: { some: { type: "agent.message" } } },
        ],
      },
      select: { id: true },
    });
    if (!eligible) return { identity_refused: IDENTITY_DIRECT_CHAT_REFUSAL };
    if (input.identity !== undefined && input.identity_append !== undefined) {
      return { identity_refused: "pass either identity or identity_append, never both." };
    }
    const text = input.identity ?? input.identity_append ?? "";
    if (!text.trim()) return { identity_refused: "the identity text must not be blank." };
    const content = input.identity_append !== undefined && previous.trimEnd()
      ? `${previous.trimEnd()}\n\n${text.trimStart()}`
      : text;
    if (text.length > BOT_IDENTITY_MAX_LENGTH || content.length > BOT_IDENTITY_MAX_LENGTH) {
      return { identity_refused: `the identity must be at most ${BOT_IDENTITY_MAX_LENGTH} characters.` };
    }
    const saved = await this.identity.setIdentity(tx, botId, content, { source: "bot", runId: eligible.id });
    if (!saved.updated) return { identity_updated: false };
    await appendAgentTimelineEvent(tx, this.timelineHost, {
      botId, clientId: `identity-state:${callId}`, wake: false,
      event: { type: "identity-changed", revisionId: saved.revisionId, previousRevisionId: saved.previousRevisionId,
        source: "bot", length: saved.length },
    });
    return {
      identity_updated: true, identity_revision_id: saved.revisionId,
      identity_previous_length: saved.previousLength, identity_length: saved.length,
    };
  }

  private async settings(
    botId: string,
    input: UpdateStateInput,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    if (input.action !== "set") return stateError(tool, input.action);
    // Drafts are turned off from a draft card by the user; the bot can only turn them back on.
    if (input.drafting_disabled === true) return refused("settings", "set", DRAFTING_OFF_NEEDS_THE_USER);
    if (SETTINGS_FIELDS.every((field) => input[field] === undefined))
      return refused("settings", "set", "nothing to change. Pass at least one setting field.");
    const settings = await this.agentData.mutateBotFiles(botId, ["settings"], (tx) =>
      tx.bot.update({
        where: { id: botId },
        data: {
          notificationsEnabled: input.notify_on_updates,
          draftingDisabled: input.drafting_disabled,
        },
        select: {
          notificationsEnabled: true,
          draftingDisabled: true,
        },
      })
    );
    return {
      target: "settings",
      action: "set",
      notify_on_updates: settings.notificationsEnabled,
      drafting_disabled: settings.draftingDisabled,
      updated: true,
    };
  }

  private async channel(
    botId: string,
    input: UpdateStateInput,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    if (input.action !== "disconnect") return stateError(tool, input.action);
    const platform = requiredText(input.platform, "platform", tool, input.action).toLowerCase();
    const state = await this.prisma.botConnectorState.findUnique({ where: { botId_platform: { botId, platform } } });
    if (!state?.connected) return { ...refused("channel", "disconnect", `${platform} is not connected.`), platform };
    const disconnectedAt = new Date();
    await this.prisma.botConnectorState.upsert({
      where: { botId_platform: { botId, platform } },
      create: { botId, platform, connected: false, disconnectedAt },
      update: { connected: false, disconnectedAt },
    });
    await this.agentData.writeConnectorFile(botId, platform);
    return {
      target: "channel",
      action: "disconnect",
      platform,
      disconnected: true,
    };
  }

  private async avatar(
    botId: string,
    input: UpdateStateInput,
    tool: StateToolName
  ): Promise<Record<string, unknown>> {
    if (input.action === "clear") {
      const bot = await this.prisma.bot.findUnique({ where: { id: botId }, select: { avatarPath: true } });
      if (!bot?.avatarPath) return refused("avatar", "clear", "you already have the default picture.");
      await this.agentData.setAvatarFromPath(botId, null);
      return { target: "avatar", action: "clear", cleared: true };
    }
    if (input.action !== "set") return stateError(tool, input.action);
    const supplied = requiredText(input.path, "path", tool, input.action);
    let saved: { path: string | null; resolvedPath: string | null; bytes: number };
    try {
      saved = await this.agentData.setAvatarFromPath(botId, supplied);
    } catch (error) {
      return refused("avatar", "set", error instanceof Error ? error.message : "the picture could not be installed.");
    }
    return {
      target: "avatar",
      action: "set",
      path: saved.path,
      resolved_path: saved.resolvedPath,
      bytes: saved.bytes,
      updated: true,
    };
  }
}
