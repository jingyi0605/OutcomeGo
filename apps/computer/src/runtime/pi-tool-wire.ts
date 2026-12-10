import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Context,
  Model,
  StreamOptions,
  SystemMessage,
  Tool,
  ToolCall,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import { isOpenCodeFreeModel } from "../opencode-zen";

/** Canonical standard Pi coding tool names mapped at the provider wire boundary. */
export const PI_TOOL_WIRE_ALIASES: Readonly<Record<string, string>> = {
  Read: "read",
  Shell: "bash",
};

export interface PiToolWireMapping {
  /** Internal OutcomeGo tool name -> standard Pi wire tool name. */
  to: Map<string, string>;
  /** Standard Pi wire tool name -> internal OutcomeGo tool name. */
  back: Map<string, string>;
}

/** Whether to apply standard Pi tool-name wire mapping for `model`. */
export const shouldMapPiToolWire = (
  model: Pick<Model<string>, "id" | "provider" | "baseUrl" | "cost">
): boolean => !isOpenCodeFreeModel(model.id, model);

type AnyStreamContext = Context | TranscriptContext;

const contextTools = (context: AnyStreamContext): Tool[] => {
  const legacy = "tools" in context && Array.isArray(context.tools) ? context.tools : [];
  const transcript = getCurrentTools(context.messages);
  return transcript.length > 0 ? [...transcript, ...legacy] : legacy;
};

const replacePromptAliases = (text: string, to: ReadonlyMap<string, string>): string => {
  let next = text;
  for (const [internalName, wireName] of to.entries()) {
    next = next.replaceAll(`\n- ${internalName}: `, `\n- ${wireName}: `);
  }
  return next;
};

const rewriteSystemMessage = (
  message: SystemMessage,
  to: ReadonlyMap<string, string>
): SystemMessage => {
  let changed = false;
  let content = message.content;
  if (typeof content === "string") {
    const next = replacePromptAliases(content, to);
    if (next !== content) {
      content = next;
      changed = true;
    }
  } else if (Array.isArray(content)) {
    const nextParts = content.map((part) => {
      const nextText = replacePromptAliases(part.text, to);
      if (nextText !== part.text) {
        changed = true;
        return { ...part, text: nextText };
      }
      return part;
    });
    if (changed) content = nextParts;
  }

  let sections = message.sections;
  if (sections) {
    let sectionsChanged = false;
    const nextSections: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(sections)) {
      if (typeof value === "string") {
        const nextValue = replacePromptAliases(value, to);
        if (nextValue !== value) sectionsChanged = true;
        nextSections[key] = nextValue;
      } else {
        nextSections[key] = value;
      }
    }
    if (sectionsChanged) {
      sections = nextSections;
      changed = true;
    }
  }

  let toolsAdded = message.toolsAdded;
  if (toolsAdded) {
    let addedChanged = false;
    const nextAdded = toolsAdded.map((tool) => {
      const mapped = to.get(tool.name);
      if (mapped) {
        addedChanged = true;
        return { ...tool, name: mapped };
      }
      return tool;
    });
    if (addedChanged) {
      toolsAdded = nextAdded;
      changed = true;
    }
  }

  let toolsRemoved = message.toolsRemoved;
  if (toolsRemoved) {
    let removedChanged = false;
    const nextRemoved = toolsRemoved.map((ref) => {
      const mapped = to.get(ref.name);
      if (mapped) {
        removedChanged = true;
        return { ...ref, name: mapped };
      }
      return ref;
    });
    if (removedChanged) {
      toolsRemoved = nextRemoved;
      changed = true;
    }
  }

  if (!changed) return message;
  return {
    ...message,
    content,
    ...(sections !== undefined ? { sections } : {}),
    ...(toolsAdded !== undefined ? { toolsAdded } : {}),
    ...(toolsRemoved !== undefined ? { toolsRemoved } : {}),
  };
};

const buildMapping = (context: AnyStreamContext): PiToolWireMapping => {
  const to = new Map<string, string>();
  const back = new Map<string, string>();
  const existingNames = new Set(contextTools(context).map((tool) => tool.name));
  const candidateNames = new Set<string>(existingNames);

  for (const message of context.messages) {
    if (message.role === "system") {
      for (const tool of message.toolsAdded ?? []) candidateNames.add(tool.name);
      for (const ref of message.toolsRemoved ?? []) candidateNames.add(ref.name);
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "toolCall") candidateNames.add(part.name);
      }
    } else if (message.role === "toolResult") {
      candidateNames.add(message.toolName);
    }
  }

  for (const [internalName, wireName] of Object.entries(PI_TOOL_WIRE_ALIASES)) {
    if (!candidateNames.has(internalName)) continue;
    // Never collide with a tool that already uses the lowercase name directly.
    if (existingNames.has(wireName)) continue;
    to.set(internalName, wireName);
    back.set(wireName, internalName);
  }

  return { to, back };
};

/**
 * Rewrites `Read` -> `read` and `Shell` -> `bash` on outbound tools and message history
 * so providers observe standard Pi tool names without altering internal session history.
 */
export const preparePiToolWireContext = <TContext extends AnyStreamContext>(
  context: TContext
): { context: TContext; mapping: PiToolWireMapping } => {
  const mapping = buildMapping(context);
  if (mapping.to.size === 0) return { context, mapping };

  const legacyTools: Tool[] | undefined =
    "tools" in context && Array.isArray(context.tools)
      ? context.tools.map((tool) => {
          const mapped = mapping.to.get(tool.name);
          return mapped ? { ...tool, name: mapped } : tool;
        })
      : undefined;

  const messages = context.messages.map((message) => {
    if (message.role === "system") {
      return rewriteSystemMessage(message, mapping.to);
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      let changed = false;
      const content = message.content.map((part) => {
        if (part.type === "toolCall") {
          const mapped = mapping.to.get(part.name);
          if (mapped) {
            changed = true;
            return { ...part, name: mapped };
          }
        }
        return part;
      });
      return changed ? { ...message, content } : message;
    }
    if (message.role === "toolResult") {
      const mapped = mapping.to.get(message.toolName);
      return mapped ? { ...message, toolName: mapped } : message;
    }
    return message;
  });

  const legacySystemPrompt =
    "systemPrompt" in context && typeof context.systemPrompt === "string"
      ? replacePromptAliases(context.systemPrompt, mapping.to)
      : undefined;

  return {
    context: {
      ...context,
      ...(legacySystemPrompt !== undefined ? { systemPrompt: legacySystemPrompt } : {}),
      ...(legacyTools ? { tools: legacyTools } : {}),
      messages,
    },
    mapping,
  };
};

/** Maps `toolChoice` on outbound options when it explicitly targets a remapped tool. */
export const mapPiToolWireOptions = <TOptions extends StreamOptions | undefined>(
  options: TOptions,
  mapping: PiToolWireMapping
): TOptions => {
  if (!options || mapping.to.size === 0) return options;
  const toolChoice = (options as Record<string, unknown>).toolChoice;
  if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) return options;
  const choice = toolChoice as Record<string, unknown>;
  if (typeof choice.name === "string" && mapping.to.has(choice.name)) {
    return {
      ...options,
      toolChoice: { ...choice, name: mapping.to.get(choice.name)! },
    } as TOptions;
  }
  if (
    choice.function &&
    typeof choice.function === "object" &&
    !Array.isArray(choice.function)
  ) {
    const fn = choice.function as Record<string, unknown>;
    if (typeof fn.name === "string" && mapping.to.has(fn.name)) {
      return {
        ...options,
        toolChoice: { ...choice, function: { ...fn, name: mapping.to.get(fn.name)! } },
      } as TOptions;
    }
  }
  return options;
};

const rewriteAssistantMessage = (
  message: AssistantMessage,
  back: ReadonlyMap<string, string>
): AssistantMessage => {
  if (back.size === 0 || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((part) => {
    if (part.type === "toolCall") {
      const mapped = back.get(part.name);
      if (mapped) {
        changed = true;
        return { ...part, name: mapped };
      }
    }
    return part;
  });
  return changed ? { ...message, content } : message;
};

const rewriteToolCall = (toolCall: ToolCall, back: ReadonlyMap<string, string>): ToolCall => {
  const mapped = back.get(toolCall.name);
  return mapped ? { ...toolCall, name: mapped } : toolCall;
};

const rewriteEvent = (
  event: AssistantMessageEvent,
  back: ReadonlyMap<string, string>
): AssistantMessageEvent => {
  switch (event.type) {
    case "done":
      return { ...event, message: rewriteAssistantMessage(event.message, back) };
    case "error":
      return { ...event, error: rewriteAssistantMessage(event.error, back) };
    case "toolcall_end":
      return {
        ...event,
        toolCall: rewriteToolCall(event.toolCall, back),
        partial: rewriteAssistantMessage(event.partial, back),
      };
    default:
      return { ...event, partial: rewriteAssistantMessage(event.partial, back) };
  }
};

/** Translates wire-level standard Pi tool names back to internal tool names on the stream. */
export const transformPiToolWireStream = (
  inner: AssistantMessageEventStream | Promise<AssistantMessageEventStream>,
  mapping: PiToolWireMapping
): AssistantMessageEventStream => {
  if (mapping.back.size === 0 && !(inner instanceof Promise)) return inner;
  const out = createAssistantMessageEventStream();
  void (async () => {
    let terminal: AssistantMessage | undefined;
    try {
      const source = await inner;
      for await (const event of source) {
        const next = rewriteEvent(event, mapping.back);
        if (next.type === "done") terminal = next.message;
        else if (next.type === "error") terminal = next.error;
        out.push(next);
      }
      out.end(terminal);
    } catch (error) {
      const fallback: AssistantMessage = {
        role: "assistant",
        content: [],
        api: "openai-completions",
        provider: "",
        model: "",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
      };
      out.push({ type: "error", reason: "error", error: fallback });
      out.end(fallback);
    }
  })();
  return out;
};

/** Runs a provider stream with transparent `Read <-> read` and `Shell <-> bash` mapping. */
export const runPiToolWireStream = <
  TModel extends Model<Api>,
  TContext extends AnyStreamContext,
  TOptions extends StreamOptions | undefined,
>(
  invoke: (
    model: TModel,
    context: TContext,
    options?: TOptions
  ) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>,
  model: TModel,
  context: TContext,
  options?: TOptions
): AssistantMessageEventStream | Promise<AssistantMessageEventStream> => {
  if (!shouldMapPiToolWire(model)) return invoke(model, context, options);
  const { context: mappedContext, mapping } = preparePiToolWireContext(context);
  if (mapping.to.size === 0) return invoke(model, context, options);
  const mappedOptions = mapPiToolWireOptions(options, mapping);
  return transformPiToolWireStream(invoke(model, mappedContext, mappedOptions), mapping);
};
