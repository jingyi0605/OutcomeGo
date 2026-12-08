import { isSecretKey } from "./configuration";
import { assertComputerMcpRuntime } from "./desktop-runtime";
import { isAllowedEnvironmentName } from "./environment";
import { PLUGIN_ICON_MAX_BASE64_LENGTH } from "./icons";
import {
  EXTERNAL_MEDIA_KINDS,
  EXTERNAL_OUTBOUND_TEXT_MAX_CHARS,
  EXTERNAL_PLATFORM_PATTERN,
  EXTERNAL_POLL_MAX_WAIT_SECONDS,
  EXTERNAL_TOOL_NAME_PATTERN,
} from "./messaging-limits";
import { validateRuntimeAssets } from "./runtime-asset-definition";
import type {
  PluginConnectorDefinition,
  PluginDefinition,
  PluginDraftSending,
  PluginEventPolling,
  PluginEventSource,
  PluginField,
  PluginSkillAgent,
  PluginSkillDefinition,
  PluginWorkTrackingAttention,
  PluginWorkTrackingState,
} from "./types";

export const objectValue = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const safePackagePath = (path: string): string => {
  const normalized = path.replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.length > 512 ||
    normalized.startsWith("/") ||
    /[\\\x00-\x1f:]/.test(normalized) ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error(`Unsafe package path: ${path}`);
  return normalized;
};
const validateMessaging = (connector: PluginConnectorDefinition): void => {
  if (connector.transport !== "stdio" || connector.persistentState !== true)
    throw new Error("Messaging requires a packaged (stdio) connector with persistent state");
  const messaging = objectValue(connector.messaging);
  if (typeof messaging.platform !== "string" || !EXTERNAL_PLATFORM_PATTERN.test(messaging.platform))
    throw new Error("Invalid messaging platform");
  const inbound = objectValue(messaging.inbound);
  const outbound = objectValue(messaging.outbound);
  for (const [label, tool] of [
    ["messaging poll tool", inbound.pollTool],
    ["messaging deliver tool", outbound.deliverTool],
  ] as const)
    if (typeof tool !== "string" || !EXTERNAL_TOOL_NAME_PATTERN.test(tool))
      throw new Error(`Invalid ${label}`);
  if (inbound.pollTool === outbound.deliverTool)
    throw new Error("Messaging poll and deliver tools must be different");
  // A tool is hidden from Bots only once; sharing a name across host roles would blur which role it plays.
  const others = new Set<string>(
    connectorHostTools({
      events: connector.events,
      drafts: connector.drafts,
      deviceLink: connector.deviceLink,
      notifications: connector.notifications,
    })
  );
  for (const tool of [inbound.pollTool, outbound.deliverTool])
    if (others.has(tool as string)) throw new Error(`Messaging tool is already a host tool: ${String(tool)}`);
  if (
    inbound.maxWaitSeconds !== undefined &&
    (!Number.isInteger(inbound.maxWaitSeconds) ||
      (inbound.maxWaitSeconds as number) < 0 ||
      (inbound.maxWaitSeconds as number) > EXTERNAL_POLL_MAX_WAIT_SECONDS)
  )
    throw new Error(`Messaging max wait must be 0 to ${EXTERNAL_POLL_MAX_WAIT_SECONDS} seconds`);
  if (
    !Number.isInteger(outbound.maxTextChars) ||
    (outbound.maxTextChars as number) < 1 ||
    (outbound.maxTextChars as number) > EXTERNAL_OUTBOUND_TEXT_MAX_CHARS
  )
    throw new Error(`Messaging maxTextChars must be 1 to ${EXTERNAL_OUTBOUND_TEXT_MAX_CHARS}`);
  if (messaging.replyWindow !== undefined) {
    const window = objectValue(messaging.replyWindow);
    if (!Number.isInteger(window.hours) || (window.hours as number) < 1 || (window.hours as number) > 168)
      throw new Error("Messaging replyWindow hours must be 1 to 168");
  }
  if (outbound.media !== undefined) {
    const media = objectValue(outbound.media);
    if (
      !Array.isArray(media.kinds) ||
      !media.kinds.length ||
      new Set(media.kinds).size !== media.kinds.length ||
      media.kinds.some((kind) => !(EXTERNAL_MEDIA_KINDS as readonly unknown[]).includes(kind))
    )
      throw new Error("Invalid messaging media kinds");
    if (!Number.isInteger(media.maxBytes) || (media.maxBytes as number) < 1)
      throw new Error("Messaging media maxBytes must be a positive integer");
  }
};
export const PLUGIN_EVENT_SOURCES: readonly PluginEventSource[] = ["email", "plugin"];
/** Sources that only a packaged (stdio) connector may declare. */
const PACKAGED_ONLY_EVENT_SOURCES: readonly PluginEventSource[] = ["email"];
export const PLUGIN_EVENT_POLL_DEFAULT_SECONDS = 60;
export const PLUGIN_WORK_POLL_DEFAULT_SECONDS = 60;

/** Tools a connector declares for the host (event polls, reviewed sends); Bots never call them. */
export const connectorHostTools = (connector?: {
  events?: { pollTool?: string };
  notifications?: { deliverTool?: string };
  drafts?: { tool?: string };
  messaging?: { inbound?: { pollTool?: string }; outbound?: { deliverTool?: string } };
  deviceLink?: {
    startTool: string;
    finishTool: string;
    statusTool: string;
    cancelTool: string;
    removeTool: string;
  };
}): string[] =>
  [connector?.events?.pollTool, connector?.drafts?.tool,
    connector?.notifications?.deliverTool,
    connector?.messaging?.inbound?.pollTool, connector?.messaging?.outbound?.deliverTool,
    ...Object.entries(connector?.deviceLink ?? {})
      .filter(([key]) => key.endsWith("Tool"))
      .map(([, value]) => value),
  ].filter(
    (name): name is string => typeof name === "string" && name.length > 0
  );

export const PLUGIN_SKILL_AGENTS: readonly PluginSkillAgent[] = [
  "main",
  "executor",
  "videoReview",
  "watchVideo",
  "computerUse",
  "knowledgeWork",
];
/** Skills that do not name their agents are for the main agent only. */
export const skillIsForAgent = (
  skill: PluginSkillDefinition | Readonly<Record<string, unknown>>,
  agent: PluginSkillAgent
): boolean => (Array.isArray(skill.agents) ? skill.agents.includes(agent) : agent === "main");
const identifier = /^[a-z0-9](?:[a-z0-9.-]{0,158}[a-z0-9])?$/;
const requireText = (value: unknown, label: string, limit = 20_000): void => {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new Error(`Invalid ${label}`);
};
type WorkTrackingValidator = (value: unknown, label: string) => void;

const workTrackingObject = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid ${label}: expected an object`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error(`Invalid ${label}: expected a plain object`);
  return value as Record<string, unknown>;
};

const validateWorkTrackingShape = (
  value: unknown,
  label: string,
  required: Record<string, WorkTrackingValidator>,
  optional: Record<string, WorkTrackingValidator> = {}
): Record<string, unknown> => {
  const fields = workTrackingObject(value, label);
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key))
      throw new Error(`Unknown ${label} key: ${key}`);
  }
  for (const [key, validate] of Object.entries(required))
    validate(Object.hasOwn(fields, key) ? fields[key] : undefined, `${label}.${key}`);
  for (const [key, validate] of Object.entries(optional))
    if (Object.hasOwn(fields, key) && fields[key] !== undefined)
      validate(fields[key], `${label}.${key}`);
  return fields;
};

const validateWorkTrackingText: WorkTrackingValidator = (value, label) => requireText(value, label, 200);
const validateWorkTrackingPath: WorkTrackingValidator = (value, label) => {
  if (typeof value !== "string" || value.length > 200 ||
      value.split(".").some((segment) => !segment || /[\s\[\]*\\\x00-\x1f\x7f]/u.test(segment)))
    throw new Error(`Invalid ${label}: expected a dot path of at most 200 characters`);
};
const validateWorkTrackingCondition: WorkTrackingValidator = (value, label) => {
  validateWorkTrackingShape(value, label, {
    path: validateWorkTrackingPath,
    equals: (scalar, field) => {
      if (typeof scalar !== "string" && typeof scalar !== "boolean" && !Number.isFinite(scalar))
        throw new Error(`Invalid ${field}: expected a string, number, or boolean`);
    },
  });
};

const workTrackingStates: readonly PluginWorkTrackingState[] = [
  "working", "waiting_owner", "failed", "interrupted", "completed", "ended", "idle",
];
const workTrackingAttention: readonly PluginWorkTrackingAttention[] = ["question", "permission", "error"];
const validateWorkTrackingState: WorkTrackingValidator = (state, label) => {
  if (!workTrackingStates.includes(state as PluginWorkTrackingState))
    throw new Error(`Invalid ${label}: unknown work state`);
};
const validateWorkTrackingHeader: WorkTrackingValidator = (header, label) => {
  if (typeof header !== "string" || !header || /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(header))
    throw new Error(`Invalid ${label}: expected an HTTP header name`);
};

const validateWorkTracking = (value: unknown, setupFields: readonly PluginField[]): void => {
  const path = validateWorkTrackingPath;
  const condition = validateWorkTrackingCondition;
  const text = validateWorkTrackingText;
  const setupKey = (secret: boolean): WorkTrackingValidator => (key, label) => {
    if (!setupFields.some((field) => field.key === key && (!secret || field.secret === true)))
      throw new Error(`Invalid ${label}: expected a ${secret ? "secret " : ""}setup.fields reference`);
  };
  validateWorkTrackingShape(value, "workTracking", {
    scope: (scope, label) => validateWorkTrackingShape(scope, label, {
      tool: text, itemsPath: path, idPath: path, namePath: path,
    }, { hiddenWhen: condition, excludeConfigKey: setupKey(false) }),
    list: (list, label) => validateWorkTrackingShape(list, label, {
      tool: text, itemsPath: path, idPath: path, workspacePath: path, titlePath: path,
      updatedAtPath: path, running: condition, idle: condition,
    }, {
      actorPath: path,
      agentTypePath: path,
      agentIconsPath: path,
      waitingWhen: condition,
      skipWhen: (conditions, field) => {
        if (!Array.isArray(conditions)) throw new Error(`Invalid ${field}: expected an array`);
        for (let index = 0; index < conditions.length; index++)
          condition(conditions[index], `${field}.${index}`);
      },
      intervalSeconds: (interval, field) => {
        if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 30 || interval > 3600)
          throw new Error(`Invalid ${field}: expected an integer from 30 to 3600`);
      },
    }),
  }, {
    questions: (questions, label) => validateWorkTrackingShape(questions, label, {
      tool: text, idArg: text, itemsPath: path, refPath: path, openWhen: condition,
    }),
    history: (history, label) => validateWorkTrackingShape(history, label, {
      tool: text, idArg: text, itemsPath: path, rolePath: path, textPath: path,
    }, {
      limitArg: text,
      limit: (limit, field) => {
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50)
          throw new Error(`Invalid ${field}: expected an integer from 1 to 50`);
      },
    }),
    createdBy: (createdBy, label) => validateWorkTrackingShape(createdBy, label, {
      tool: text, idPath: path,
    }),
    webhook: (webhook, label) => validateWorkTrackingShape(webhook, label, {
      secretConfigKey: setupKey(true),
      signature: (signature, field) => validateWorkTrackingShape(signature, field, {
        scheme: (scheme, name) => {
          if (scheme !== "hmac-sha256-timestamp-dot-body") throw new Error(`Invalid ${name}`);
        },
        signatureHeader: validateWorkTrackingHeader,
        timestampHeader: validateWorkTrackingHeader,
      }),
      eventIdPath: path, typePath: path, occurredAtPath: path, sessionIdPath: path,
      sessionTitlePath: path, workspaceIdPath: path, workspaceNamePath: path,
      events: (events, field) => {
        const entries = Object.entries(workTrackingObject(events, field));
        if (entries.length > 20) throw new Error(`Invalid ${field}: at most 20 event mappings`);
        for (const [eventType, event] of entries) {
          if (!eventType.trim()) throw new Error(`Invalid ${field}: empty event type`);
          const eventLabel = `${field}.${eventType}`;
          const mapping = validateWorkTrackingShape(event, eventLabel, { state: validateWorkTrackingState }, {
            attention: (attention, name) => {
              if (!workTrackingAttention.includes(attention as PluginWorkTrackingAttention))
                throw new Error(`Invalid ${name}: unknown attention reason`);
            },
            refPath: path,
            summaryPath: path,
            stateWhenRef: (overrides, name) => {
              for (const [ref, state] of Object.entries(workTrackingObject(overrides, name)))
                validateWorkTrackingState(state, `${name}.${ref}`);
            },
          });
          if (mapping.stateWhenRef !== undefined && mapping.refPath === undefined)
            throw new Error(`Invalid ${eventLabel}.refPath: required with stateWhenRef`);
        }
      },
    }, { actorPath: path, agentTypePath: path }),
  });
};

const validateFields = (fields: readonly PluginField[], allowEnvironment = false): void => {
  const keys = new Set<string>();
  const environment = new Set<string>();
  for (const field of fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field.key) || keys.has(field.key))
      throw new Error(`Invalid or duplicate setup field: ${field.key}`);
    keys.add(field.key);
    requireText(field.label, "setup field label", 200);
    if (typeof field.required !== "boolean" || typeof field.secret !== "boolean")
      throw new Error(`Invalid setup field flags: ${field.key}`);
    if (field.type && !["string", "number", "integer", "boolean"].includes(field.type))
      throw new Error(`Unsupported setup field type: ${field.key}`);
    if (field.format !== undefined && (
      !["mcp-url", "https-origin"].includes(field.format) ||
      (field.type ?? "string") !== "string" ||
      (field.format === "mcp-url" && field.secret)
    ))
      throw new Error(`Invalid setup field format: ${field.key}`);
    if (
      (field.type ?? "string") === "string" &&
      isSecretKey(field.key) &&
      field.key !== "tokenEndpointAuthMethod" &&
      !field.secret
    )
      throw new Error(`Credential setup fields must use secret: true: ${field.key}`);
    if (field.secret && field.default !== undefined)
      throw new Error(`Secret defaults are not allowed: ${field.key}`);
    if (field.preserveWhitespace !== undefined &&
        (typeof field.preserveWhitespace !== "boolean" || (field.type ?? "string") !== "string"))
      throw new Error(`Invalid whitespace option: ${field.key}`);
    if (field.environment !== undefined) {
      if (
        !allowEnvironment ||
        (field.type ?? "string") !== "string" ||
        !isAllowedEnvironmentName(field.environment) ||
        environment.has(field.environment)
      )
        throw new Error(`Environment setup fields must be unique plugin-level strings: ${field.key}`);
      environment.add(field.environment);
    }
    if (field.protected !== undefined &&
        (typeof field.protected !== "boolean" || field.environment === undefined))
      throw new Error(`Protected fields must be runtime environment fields: ${field.key}`);
    if (
      field.enum &&
      (!Array.isArray(field.enum) ||
        !field.enum.length ||
        field.enum.some((value) => !["string", "number", "boolean"].includes(typeof value)))
    )
      throw new Error(`Invalid options: ${field.key}`);
  }
};

/** Clone mutable package data without copying immutable installation payload strings. */
export function clonePluginDefinition(plugin: PluginDefinition): PluginDefinition {
  const { files, binaryFiles, ...metadata } = plugin;
  const cloneFiles = (value: Record<string, string> | undefined) =>
    value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.values(value).every((content) => typeof content === "string")
      ? { ...value }
      : structuredClone(value);
  return {
    ...structuredClone(metadata),
    ...(Object.hasOwn(plugin, "files") ? { files: cloneFiles(files) } : {}),
    ...(Object.hasOwn(plugin, "binaryFiles") ? { binaryFiles: cloneFiles(binaryFiles) } : {}),
  };
}

export function parsePluginDefinition(value: unknown): PluginDefinition {
  const plugin = objectValue(value) as unknown as PluginDefinition;
  if (!identifier.test(plugin.key ?? "")) throw new Error(`Invalid plugin key: ${plugin.key}`);
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(plugin.version ?? ""))
    throw new Error(`Invalid plugin version: ${plugin.key}@${plugin.version}`);
  if (plugin.schemaVersion !== undefined && plugin.schemaVersion !== 1)
    throw new Error("Unsupported plugin schema version");
  requireText(plugin.name, "plugin name", 200);
  requireText(plugin.publisher, "plugin publisher", 200);
  if (plugin.upstream) {
    const source = plugin.upstream;
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository) ||
      !/^[a-f0-9]{40}$/.test(source.revision) ||
      !["bundled", "install", "reference"].includes(source.delivery) ||
      !(source.license === null || typeof source.license === "string") ||
      typeof source.directory !== "string"
    )
      throw new Error("Invalid pinned plugin source");
    if (source.directory !== "") safePackagePath(source.directory);
    const entries = Object.entries(objectValue(source.files));
    if (!entries.length || entries.length > 1000)
      throw new Error("Invalid upstream file inventory");
    for (const [path, hash] of entries) {
      if (safePackagePath(path) !== path) throw new Error(`Noncanonical upstream path: ${path}`);
      if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
        throw new Error(`Invalid upstream file digest: ${path}`);
    }
  }
  if (plugin.icon != null) {
    if (typeof plugin.icon !== "string" || !/\.(png|jpe?g|webp)$/i.test(plugin.icon))
      throw new Error("Plugin icon must be a package PNG, JPEG or WebP file");
    safePackagePath(plugin.icon);
    if (plugin.binaryFiles && !plugin.binaryFiles[plugin.icon])
      throw new Error(`Missing plugin icon: ${plugin.icon}`);
    if ((plugin.binaryFiles?.[plugin.icon]?.length ?? 0) > PLUGIN_ICON_MAX_BASE64_LENGTH)
      throw new Error("Plugin icon exceeds 256 KB");
  }
  if (
    typeof plugin.description !== "string" ||
    typeof plugin.category !== "string" ||
    typeof plugin.featured !== "boolean"
  )
    throw new Error("Invalid plugin metadata");
  if (
    !Array.isArray(plugin.connections) ||
    !Array.isArray(plugin.skills) ||
    !Array.isArray(plugin.components)
  )
    throw new Error("Plugin must declare connections, skills, and components");
  if (plugin.connections.length > 50 || plugin.skills.length > 200)
    throw new Error("Package has too many components");
  if (
    plugin.components.some(
      (kind) => !["mcp", "skills", "rules", "commands", "agents", "hooks"].includes(kind)
    )
  )
    throw new Error("Unsupported plugin component");
  if (plugin.connections.length && !plugin.components.includes("mcp"))
    throw new Error("Connector package must declare mcp component");
  if (plugin.skills.length && !plugin.components.includes("skills"))
    throw new Error("Skill package must declare skills component");
  const connectorKeys = new Set<string>();
  for (const connector of plugin.connections) {
    if (connectorKeys.has(connector.key))
      throw new Error(`Duplicate connector key: ${plugin.key}/${connector.key}`);
    if (!identifier.test(connector.key ?? "")) throw new Error("Invalid connector key");
    connectorKeys.add(connector.key);
    requireText(connector.name, "connector name", 200);
    if (
      !["http", "stdio", "builtin"].includes(connector.transport) ||
      !["none", "oauth", "token"].includes(connector.auth)
    )
      throw new Error("Unsupported connector transport or authentication");
    const endpointField = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(connector.endpoint)?.[1];
    if (connector.transport === "http" && endpointField) {
      const setup = connector.setup ?? (plugin.setup?.connectionKey === connector.key ? plugin.setup : null);
      const fields = [...(plugin.setupFields ?? []), ...(setup?.fields ?? [])];
      if (!fields.some(field => field.key === endpointField && field.format === "mcp-url" &&
        field.required && !field.secret))
        throw new Error("An endpoint placeholder requires a required MCP URL setup field");
    }
    if (connector.transport === "http" && !endpointField && !/^https?:\/\//.test(connector.endpoint))
      throw new Error("MCP URL must use HTTP or HTTPS");
    if (connector.transport === "http" && !endpointField) {
      const endpoint = new URL(
        connector.endpoint.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, "placeholder")
      );
      if (endpoint.username || endpoint.password)
        throw new Error("MCP URL must not embed credentials");
      for (const [key, value] of endpoint.searchParams)
        if (isSecretKey(key) && value && value !== "placeholder")
          throw new Error("Use setup fields for URL credentials");
    }
    const inspectSecrets = (value: unknown, key = "") => {
      if (
        typeof value === "string" &&
        value &&
        isSecretKey(key) &&
        key !== "tokenEndpointAuthMethod" &&
        !/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value)
      )
        throw new Error(`Use a setup field instead of a literal secret: ${key}`);
      if (value && typeof value === "object")
        for (const [nestedKey, nested] of Object.entries(value)) inspectSecrets(nested, nestedKey);
    };
    inspectSecrets(connector.configuration);
    if (
      connector.transport === "builtin" &&
      connector.endpoint !== "outcomego://utility-lab" &&
      connector.endpoint !== "outcomego://bitwarden"
    )
      throw new Error("Unknown builtin connector");
    if (connector.transport === "stdio" && typeof connector.configuration?.command !== "string")
      throw new Error("Local MCP connector must declare a command");
    assertComputerMcpRuntime(connector.configuration);
    if (
      connector.oauth?.supportsLoopbackRedirect !== undefined &&
      typeof connector.oauth.supportsLoopbackRedirect !== "boolean"
    )
      throw new Error("Invalid OAuth loopback redirect support");
    if (connector.transport === "stdio" && connector.auth === "oauth") {
      const oauth = connector.oauth;
      if (!oauth?.authorizationServer || oauth.registration !== "manual")
        throw new Error("Packaged OAuth requires a manual client and authorization server");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(oauth.accessTokenEnv ?? ""))
        throw new Error("Packaged OAuth requires an access token environment variable");
      for (const value of Object.values(oauth.authorizationServer)) {
        const url = new URL(value);
        if (
          (url.protocol !== "https:" &&
            !(
              url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
            )) ||
          url.username ||
          url.password ||
          url.hash
        )
          throw new Error("OAuth endpoints must use HTTPS (or loopback HTTP) without credentials");
      }
      for (const key of ["issuer", "authorizationUrl", "tokenUrl"] as const)
        requireText(oauth.authorizationServer[key], `OAuth ${key}`);
    }
    if (connector.events !== undefined) {
      const events = objectValue(connector.events) as Partial<PluginEventPolling>;
      requireText(events.pollTool, "event poll tool", 200);
      if (!PLUGIN_EVENT_SOURCES.includes(events.source as PluginEventSource))
        throw new Error(`Unknown event source: ${String(events.source)}`);
      if (
        connector.transport !== "stdio" &&
        (connector.transport !== "http" ||
          PACKAGED_ONLY_EVENT_SOURCES.includes(events.source as PluginEventSource))
      )
        throw new Error("Only packaged (stdio) connectors can poll for events");
      if (
        events.intervalSeconds !== undefined &&
        (!Number.isInteger(events.intervalSeconds) ||
          events.intervalSeconds < 30 ||
          events.intervalSeconds > 3600)
      )
        throw new Error("Event poll interval must be 30 to 3600 seconds");
      if (events.longPoll !== undefined && (typeof events.longPoll !== "boolean" ||
        (events.longPoll && (connector.transport !== "stdio" || events.intervalSeconds !== undefined))))
        throw new Error("Long polling requires a packaged (stdio) connector without an event poll interval");
    }
    if (connector.drafts !== undefined) {
      const drafts = objectValue(connector.drafts) as Partial<PluginDraftSending>;
      if (connector.transport !== "stdio")
        throw new Error("Only packaged (stdio) connectors can send reviewed drafts");
      if (drafts.platform !== "email") throw new Error(`Unknown draft platform: ${String(drafts.platform)}`);
      requireText(drafts.tool, "draft send tool", 200);
    }
    if (connector.deviceLink !== undefined) {
      if (connector.transport !== "stdio" || connector.auth !== "none")
        throw new Error(
          "Device linking requires a packaged connector with host-managed authorization"
        );
      const link = objectValue(connector.deviceLink);
      for (const key of ["startTool", "finishTool", "statusTool", "cancelTool", "removeTool"])
        if (typeof link[key] !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(link[key] as string))
          throw new Error(`Invalid device-link tool: ${key}`);
      requireText(link.instructions, "device-link instructions", 2000);
    }
    if (connector.notifications !== undefined) {
      if (connector.transport !== "stdio")
        throw new Error("Notifications require a packaged (stdio) connector");
      const { deliverTool, maxTextChars, platform } = objectValue(connector.notifications);
      if (typeof deliverTool !== "string" || !EXTERNAL_TOOL_NAME_PATTERN.test(deliverTool))
        throw new Error("Invalid notifications deliver tool");
      if (typeof platform !== "string" || !EXTERNAL_PLATFORM_PATTERN.test(platform))
        throw new Error("Invalid notifications platform");
      if (typeof maxTextChars !== "number" || !Number.isInteger(maxTextChars) || maxTextChars < 200 || maxTextChars > 20_000)
        throw new Error("Notifications maxTextChars must be 200 to 20000");
      if (connector.messaging && platform !== connector.messaging.platform)
        throw new Error("Notifications and messaging platforms must match");
      if (connectorHostTools(connector).filter((name) => name === deliverTool).length > 1)
        throw new Error("Notifications deliver tool is already a host tool");
    }
    if (connector.messaging !== undefined) validateMessaging(connector);
    validateRuntimeAssets(connector.runtimeAssets);
    if (
      connector.persistentState !== undefined &&
      (typeof connector.persistentState !== "boolean" || connector.transport !== "stdio")
    )
      throw new Error("Persistent plugin state requires a packaged connector");
    if (!Array.isArray(connector.tools))
      throw new Error(
        "Connector must declare tools (an empty array discovers them at connection time)"
      );
    const tools = new Set<string>();
    for (const tool of connector.tools) {
      requireText(tool.name, "tool name", 200);
      if (tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
      tools.add(tool.name);
      if (
        !["read", "write", "destructive"].includes(tool.risk)
      )
        throw new Error(`Invalid tool risk: ${tool.name}`);
      if (!Object.keys(objectValue(tool.inputSchema)).length)
        throw new Error(`Tool schema is required: ${tool.name}`);
    }
  }
  const skills = new Set<string>();
  for (const skill of plugin.skills) {
    requireText(skill.name, "skill name", 200);
    if (skills.has(skill.name)) throw new Error(`Duplicate skill: ${skill.name}`);
    skills.add(skill.name);
    if (
      typeof skill.body !== "string" ||
      skill.body.length > 1_000_000 ||
      typeof skill.description !== "string"
    )
      throw new Error("Invalid skill content");
    if (skill.path) safePackagePath(skill.path);
    if (
      skill.agents !== undefined &&
      (!Array.isArray(skill.agents) ||
        !skill.agents.length ||
        skill.agents.some((agent) => !PLUGIN_SKILL_AGENTS.includes(agent)) ||
        new Set(skill.agents).size !== skill.agents.length)
    )
      throw new Error(`Invalid skill agents: ${skill.name}`);
  }
  if (plugin.installationSteps !== undefined) {
    if (!Array.isArray(plugin.installationSteps) || plugin.installationSteps.length > 30)
      throw new Error("Invalid installation instructions");
    for (const step of plugin.installationSteps) requireText(step, "installation step", 4000);
  }
  if (plugin.usageTips !== undefined) {
    if (!Array.isArray(plugin.usageTips) || plugin.usageTips.length > 20)
      throw new Error("Invalid plugin usage tips");
    for (const tip of plugin.usageTips) {
      if (!tip || typeof tip !== "object") throw new Error("Invalid plugin usage tip");
      requireText(tip.title, "usage tip title", 200);
      requireText(tip.prompt, "usage tip prompt", 4000);
    }
  }
  validateFields(plugin.setupFields ?? [], true);
  for (const setup of [plugin.setup, ...plugin.connections.map((connection) => connection.setup)]) {
    if (!setup) continue;
    if (setup.connectionKey && !connectorKeys.has(setup.connectionKey))
      throw new Error(`Plugin setup references an unknown connector: ${plugin.key}`);
    if (
      !Array.isArray(setup.fields) ||
      !Array.isArray(setup.steps) ||
      !Array.isArray(setup.requiredScopes)
    )
      throw new Error("Invalid setup instructions");
    for (const step of setup.steps) requireText(step, "provider setup step", 4000);
    validateFields(setup.fields);
    if (setup.kind === "token" && !setup.fields.some((field) => field.key === "token"))
      throw new Error(`Token setup must declare a token field: ${plugin.key}`);
    if (setup.kind === "oauth_client" && !setup.fields.some((field) => field.key === "clientId"))
      throw new Error(`OAuth client setup must declare a client ID field: ${plugin.key}`);
  }
  for (const connector of plugin.connections) {
    if (connector.workTracking === undefined) continue;
    const setup = connector.setup ?? (plugin.setup?.connectionKey === connector.key ? plugin.setup : null);
    validateWorkTracking(connector.workTracking, setup?.fields ?? []);
  }
  let total = new TextEncoder().encode(
    JSON.stringify({ ...plugin, files: undefined, binaryFiles: undefined })
  ).length;
  const paths = new Set<string>();
  for (const [binary, files] of [
    [false, plugin.files],
    [true, plugin.binaryFiles],
  ] as const)
    for (const [path, content] of Object.entries(files ?? {})) {
      safePackagePath(path);
      if (paths.has(path)) throw new Error(`Duplicate package file: ${path}`);
      paths.add(path);
      if (
        /(^|\/)(?:node_modules|\.git|\.env(?:\..*)?|credentials\.json|auth\.json)(?:\/|$)/i.test(
          path
        )
      )
        throw new Error(`Remove private or generated file before importing: ${path}`);
      if (typeof content !== "string") throw new Error("Package file must be text or base64");
      if (binary && (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)))
        throw new Error(`Invalid binary file encoding: ${path}`);
      total += binary ? (content.length * 3) / 4 : new TextEncoder().encode(content).length;
    }
  if (paths.size > 1000 || total > 20 * 1024 * 1024)
    throw new Error("Package exceeds its 20 MB or 1,000 file limit");
  return clonePluginDefinition(plugin);
}

export function validatePluginCatalog(catalog: readonly PluginDefinition[]): void {
  const keys = new Set<string>();
  for (const candidate of catalog) {
    const plugin = parsePluginDefinition(candidate);
    if (keys.has(plugin.key)) throw new Error(`Duplicate plugin key: ${plugin.key}`);
    keys.add(plugin.key);
  }
}
