import { describe, expect, test } from "bun:test";
import {
  applySecretEdits,
  connectorHostTools,
  discoverAllTools,
  environmentFields,
  exportPackage,
  fieldsForConnector,
  importPackage,
  parsePluginDefinition,
  PLUGIN_WORK_POLL_DEFAULT_SECONDS,
  pluginIconUrl,
  scopedProcessEnvironment,
  skillIsForAgent,
  substituteConfiguration,
  validateValues,
  type PluginSetup,
  type PluginWorkTracking,
} from "../src";
import { exportPackageArchive, importPackageArchive } from "../src/archive";

const files = {
  "plugin.json": JSON.stringify({
    name: "portable-example",
    version: "1.2.0",
    author: { name: "Example" },
    variables: {
      properties: {
        API_TOKEN: { type: "string", title: "API token" },
        LIMIT: { type: "integer", default: 2 },
      },
      required: ["API_TOKEN"],
    },
  }),
  "mcp.json": JSON.stringify({
    mcpServers: {
      remote: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${API_TOKEN}" } },
      local: {
        command: "example-server",
        args: ["a b", 'quoted"value'],
        env: { LIMIT: "${LIMIT}" },
      },
    },
  }),
  "skills/review/SKILL.md":
    "---\nname: review\ndescription: Review the result\n---\nRead references/style.md first.",
  "skills/review/references/style.md": "Preserve evidence.",
};

describe("work tracking manifests", () => {
  const definition = importPackage(files).definition;
  const connector = definition.connections.find((connection) => connection.transport === "http")!;
  const setup = {
    kind: "none",
    connectionKey: connector.key,
    title: "Connect",
    description: "Set up work tracking",
    documentationUrl: null,
    steps: [],
    requiredScopes: [],
    fields: [
      { key: "excludedIds", label: "Excluded IDs", required: false, secret: false },
      { key: "signingKey", label: "Signing key", required: false, secret: true },
    ],
  } satisfies PluginSetup;
  const workTracking = {
    scope: {
      tool: "list_projects", itemsPath: "projects", idPath: "id", namePath: "name",
      hiddenWhen: { path: "hidden", equals: true }, excludeConfigKey: "excludedIds",
    },
    list: {
      tool: "list_jobs", itemsPath: "jobs", idPath: "id", workspacePath: "project.id",
      titlePath: "title", updatedAtPath: "updatedAt", actorPath: "worker", agentTypePath: "agentType",
      agentIconsPath: "agentIcons",
      running: { path: "status", equals: "running" }, idle: { path: "status", equals: "idle" },
      waitingWhen: { path: "pending", equals: true },
      skipWhen: [{ path: "parent.kind", equals: "child" }, { path: "messageCount", equals: 0 }],
      intervalSeconds: 120,
    },
    questions: {
      tool: "list_questions", idArg: "jobId", itemsPath: "questions",
      refPath: "id", openWhen: { path: "state", equals: "open" },
    },
    history: {
      tool: "session_history", idArg: "jobId", limitArg: "limit", limit: 8,
      itemsPath: "messages", rolePath: "role", textPath: "text",
    },
    createdBy: { tool: "create_job", idPath: "job.id" },
    webhook: {
      secretConfigKey: "signingKey",
      signature: {
        scheme: "hmac-sha256-timestamp-dot-body", signatureHeader: "X-Signature",
        timestampHeader: "X-Event-Timestamp",
      },
      eventIdPath: "id", typePath: "type", occurredAtPath: "timestamp", sessionIdPath: "job.id",
      sessionTitlePath: "job.title", workspaceIdPath: "project.id", workspaceNamePath: "project.name",
      actorPath: "worker", agentTypePath: "job.agentType",
      events: {
        "job.finished": { state: "completed", summaryPath: "data.outputs.0.text" },
        "job.failed": {
          state: "failed", attention: "error", refPath: "data.code",
          stateWhenRef: { CANCELLED: "interrupted" },
        },
        "job.blocked": { state: "waiting_owner", attention: "permission", refPath: "data.requestId" },
      },
    },
  } satisfies PluginWorkTracking;
  const parse = (tracking: unknown, connectionSetup: PluginSetup | null = setup) =>
    parsePluginDefinition({
      ...definition,
      connections: [{ ...connector, setup: connectionSetup ?? undefined, workTracking: tracking }],
    }).connections[0]!;

  test("accepts generic work tracking without hiding its tools or changing event polling", () => {
    const events = { pollTool: "poll_events", source: "plugin" } as const;
    const parsed = parsePluginDefinition({
      ...definition,
      connections: [{ ...connector, events, setup, workTracking }],
    }).connections[0]!;
    expect(parsed.workTracking).toEqual(workTracking);
    expect(parsed.events).toEqual(events);
    expect(connectorHostTools(parsed)).toEqual(["poll_events"]);
  });

  test("accepts polling without optional blocks, marks, or an interval override", () => {
    const minimal = {
      scope: { tool: "list_projects", itemsPath: "projects", idPath: "id", namePath: "name" },
      list: {
        tool: "list_jobs", itemsPath: "jobs", idPath: "id", workspacePath: "project.id",
        titlePath: "title", updatedAtPath: "updatedAt",
        running: { path: "status", equals: "running" }, idle: { path: "status", equals: "idle" },
      },
    };
    expect(parse(minimal, null).workTracking).toEqual(minimal);
    expect(PLUGIN_WORK_POLL_DEFAULT_SECONDS).toBe(60);
  });

  test("requires referenced setup fields on the connector, including a secret for webhook signing", () => {
    expect(() => parse(workTracking, null)).toThrow("workTracking.scope.excludeConfigKey");
    expect(() => parse({
      ...workTracking, scope: { ...workTracking.scope, excludeConfigKey: "API_TOKEN" },
    })).toThrow("workTracking.scope.excludeConfigKey");
    for (const secretConfigKey of ["missing", "excludedIds"])
      expect(() => parse({ ...workTracking, webhook: { ...workTracking.webhook, secretConfigKey } }))
        .toThrow("workTracking.webhook.secretConfigKey");
    const withPluginSetup = parsePluginDefinition({
      ...definition, setup, connections: [{ ...connector, workTracking }],
    });
    expect(withPluginSetup.connections[0]!.workTracking).toEqual(workTracking);
  });

  test("rejects unknown keys in fixed-shape objects at every level", () => {
    const { scope, list, questions, history, createdBy, webhook } = workTracking;
    const unknownKey = { unexpected: true };
    for (const additions of [
      unknownKey,
      { scope: { ...scope, ...unknownKey } },
      { scope: { ...scope, hiddenWhen: { ...scope.hiddenWhen, ...unknownKey } } },
      { list: { ...list, ...unknownKey } },
      { list: { ...list, skipWhen: [{ ...list.skipWhen[0], ...unknownKey }] } },
      { questions: { ...questions, ...unknownKey } },
      { history: { ...history, ...unknownKey } },
      { createdBy: { ...createdBy, ...unknownKey } },
      { webhook: { ...webhook, ...unknownKey } },
      { webhook: { ...webhook, signature: { ...webhook.signature, ...unknownKey } } },
      { webhook: { ...webhook, events: { other: { state: "idle", ...unknownKey } } } },
    ]) expect(() => parse({ ...workTracking, ...additions })).toThrow("unexpected");
  });

  test("enforces dot paths, tool name bounds, scalar equality, and integer intervals", () => {
    const { list, scope } = workTracking;
    for (const value of ["", " ", "a".repeat(201), null]) {
      expect(() => parse({ ...workTracking, scope: { ...scope, tool: value } }))
        .toThrow("workTracking.scope.tool");
      expect(() => parse({ ...workTracking, list: { ...list, waitingWhen: { path: value, equals: true } } }))
        .toThrow("workTracking.list.waitingWhen.path");
    }
    for (const path of [".id", "job.", "job..id", "jobs[0].id", "jobs.*.id", "job.id\n"])
      expect(() => parse({ ...workTracking, list: { ...list, idPath: path } }))
        .toThrow("workTracking.list.idPath");
    for (const equals of [undefined, null, {}, [], Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => parse({ ...workTracking, list: { ...list, running: { path: "status", equals } } }))
        .toThrow("workTracking.list.running.equals");
    for (const intervalSeconds of [29, 3601, 30.5, "60", null])
      expect(() => parse({ ...workTracking, list: { ...list, intervalSeconds } }))
        .toThrow("workTracking.list.intervalSeconds");
    for (const intervalSeconds of [30, 3600]) {
      expect(parse({
        ...workTracking,
        scope: { ...scope, tool: "a".repeat(200), idPath: "a".repeat(200) },
        list: { ...list, intervalSeconds },
      }).workTracking?.list.intervalSeconds).toBe(intervalSeconds);
    }
  });

  test("rejects invalid block shapes and malformed webhook declarations", () => {
    const { list, webhook } = workTracking;
    for (const tracking of [null, [], {}, { ...workTracking, scope: null },
      { ...workTracking, list: { ...list, skipWhen: {} } }, { ...workTracking, questions: [] },
      { ...workTracking, createdBy: { tool: "create_job" } }, { ...workTracking, webhook: [] },
    ]) expect(() => parse(tracking)).toThrow("workTracking");
    const parseWebhook = (additions: object) => parse({
      ...workTracking, webhook: { ...webhook, ...additions },
    });
    expect(() => parseWebhook({ signature: { ...webhook.signature, scheme: "none" } })).toThrow("signature.scheme");
    expect(() => parseWebhook({ signature: { ...webhook.signature, timestampHeader: "Bad header" } }))
      .toThrow("signature.timestampHeader");
    expect(() => parseWebhook({ events: [] })).toThrow("webhook.events");
    expect(() => parseWebhook({ events: { done: { state: "unknown" } } })).toThrow("done.state");
    expect(() => parseWebhook({ events: { done: { state: "idle", attention: "warning" } } }))
      .toThrow("done.attention");
    expect(() => parseWebhook({
      events: { done: { state: "failed", refPath: "code", stateWhenRef: { CANCELLED: "unknown" } } },
    })).toThrow("done.stateWhenRef");
    expect(() => parseWebhook({ events: { done: { state: "failed", stateWhenRef: { CANCELLED: "interrupted" } } } }))
      .toThrow("done.refPath");
    const events = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [
      `event.${index}`, { state: "completed" } as const,
    ]));
    expect(parseWebhook({ events }).workTracking?.webhook?.events).toEqual(events);
    expect(() => parseWebhook({ events: { ...events, extra: { state: "completed" } } })).toThrow("webhook.events");
  });
});

describe("portable plugin packages", () => {
  test("imports hidden MCP files and preserves Granola-shaped workflow components through ZIP", () => {
    const imported = importPackage({
      ".cursor-plugin/plugin.json": JSON.stringify({
        name: "meetings",
        version: "1.0.0",
        author: { name: "Example" },
      }),
      ".mcp.json": JSON.stringify({ mcpServers: { meetings: { url: "https://example.com/mcp" } } }),
      "skills/context/SKILL.md":
        "---\nname: context\ndescription: Meeting context\n---\nRead the meeting notes.",
      "commands/brief.md": "---\ndescription: Brief\n---\nSummarize $ARGUMENTS",
      "agents/engineer.md": "---\ndescription: Engineer\n---\nImplement the assigned task.",
      "rules/context.mdc": "---\nalwaysApply: true\n---\nCite meeting evidence.",
    });
    expect(imported.definition.connections).toHaveLength(1);
    expect(imported.definition.connections[0]?.endpoint).toBe("https://example.com/mcp");
    expect(imported.warnings).toContain(
      "MCP server meetings: this package does not declare authentication. If the service requires sign-in, configure OAuth in the plugin definition before installing, or use its OutcomeGo registry package."
    );
    const roundtrip = importPackageArchive(exportPackageArchive(imported.definition));
    expect(roundtrip.definition.components).toEqual([
      "mcp",
      "skills",
      "rules",
      "commands",
      "agents",
    ]);
    expect(roundtrip.definition.connections).toEqual(imported.definition.connections);
    expect(roundtrip.definition.files?.["commands/brief.md"]).toContain("$ARGUMENTS");
  });
  test("resolves Slack's manifest-relative MCP path without adopting another client's identity", () => {
    const imported = importPackage({
      ".cursor-plugin/plugin.json": JSON.stringify({
        name: "chat",
        version: "1.0.0",
        mcpServers: "../.cursor-mcp.json",
      }),
      ".cursor-mcp.json": JSON.stringify({
        mcpServers: {
          chat: { url: "https://example.com/mcp", auth: { CLIENT_ID: "upstream-app" } },
        },
      }),
    });
    const connector = imported.definition.connections[0]!;
    expect(connector.auth).toBe("oauth");
    expect(connector.oauth?.registration).toBe("manual");
    expect(connector.setup?.fields.map((field) => field.key)).toEqual(["clientId", "clientSecret"]);
    expect(JSON.stringify(connector)).not.toContain("upstream-app");
    expect(imported.warnings[0]).toContain("configure your own OAuth client");
  });
  test("MCP path compatibility never allows escaping the package or absolute references", () => {
    for (const path of [
      "../../outside.json",
      "../nested/../../outside.json",
      "/tmp/config.json",
      "..\\config.json",
      "https://example.com/config.json",
    ]) {
      expect(() =>
        importPackage({
          ".cursor-plugin/plugin.json": JSON.stringify({
            name: "unsafe",
            version: "1.0.0",
            mcpServers: path,
          }),
          "outside.json": "{}",
        })
      ).toThrow("Unsafe package path");
    }
    expect(() =>
      importPackage({
        "plugin.json": JSON.stringify({
          name: "unsafe",
          version: "1.0.0",
          mcpServers: "../outside.json",
        }),
        "outside.json": "{}",
      })
    ).toThrow("Unsafe package path");
  });
  test("imports hybrid packages with typed variables and retains relative skill assets", () => {
    const preview = importPackage(files);
    expect(preview.format).toBe("agent-plugin");
    expect(preview.definition.components).toEqual(["mcp", "skills"]);
    expect(preview.definition.connections[1]?.configuration?.args).toEqual(["a b", 'quoted"value']);
    expect(preview.definition.skills[0]?.path).toBe("skills/review");
    expect(preview.definition.setupFields?.[0]?.secret).toBe(true);
    const roundtrip = importPackage(exportPackage(preview.definition));
    expect(roundtrip.definition.skills).toEqual(preview.definition.skills);
    expect(roundtrip.definition.files?.["skills/review/references/style.md"]).toBe(
      "Preserve evidence."
    );
  });
  test("ZIP round trips binary supporting files without touching account credentials", () => {
    const definition = importPackage(files).definition;
    definition.binaryFiles = { "skills/review/assets/sample.bin": btoa("\u0000\u00ff\u0080") };
    const imported = importPackageArchive(exportPackageArchive(definition));
    expect(imported.definition.binaryFiles).toEqual(definition.binaryFiles);
    expect(imported.definition.connections[0]?.configuration?.headers).toEqual({
      Authorization: "Bearer ${API_TOKEN}",
    });
  });
  test("package icons survive ZIP import and export", () => {
    const definition = importPackage(files).definition;
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG0cAAAAASUVORK5CYII=";
    definition.icon = "assets/icon.png";
    definition.binaryFiles = { "assets/icon.png": png };
    const imported = importPackageArchive(exportPackageArchive(definition)).definition;
    expect(imported.icon).toBe("assets/icon.png");
    expect(pluginIconUrl(imported)).toBe(`data:image/png;base64,${png}`);
    expect(() => parsePluginDefinition({ ...definition, binaryFiles: {} })).toThrow(
      "Missing plugin icon"
    );
    expect(() => parsePluginDefinition({ ...definition, icon: "../icon.png" })).toThrow(
      "Unsafe package path"
    );
    expect(() => parsePluginDefinition({ ...definition, icon: "assets/icon.svg" })).toThrow(
      "PNG, JPEG or WebP"
    );
    expect(() =>
      parsePluginDefinition({
        ...definition,
        binaryFiles: { "assets/icon.png": "AAAA".repeat(90_000) },
      })
    ).toThrow("256 KB");
  });
  test("icon resolution rejects unsafe URLs and missing icons", () => {
    expect(pluginIconUrl({})).toBeNull();
    expect(pluginIconUrl({ logoUrl: "javascript:alert(1)" })).toBeNull();
  });
  test("accepts event polling with a known source; email needs a packaged connector", () => {
    const definition = importPackage(files).definition;
    const local = definition.connections.find((connection) => connection.transport === "stdio")!;
    const remote = definition.connections.find((connection) => connection.transport === "http")!;
    const withEvents = (connection: typeof local, events: unknown) =>
      parsePluginDefinition({ ...definition, connections: [{ ...connection, events }] });
    expect(
      withEvents(local, { pollTool: "poll_new_mail", source: "email", intervalSeconds: 60 })
        .connections[0]!.events
    ).toEqual({ pollTool: "poll_new_mail", source: "email", intervalSeconds: 60 });
    expect(() => withEvents(remote, { pollTool: "poll", source: "email" })).toThrow(
      "Only packaged (stdio) connectors can poll for events"
    );
    // The generic `plugin` source works on remote MCP connections as well as packaged ones.
    for (const connection of [local, remote])
      expect(
        withEvents(connection, { pollTool: "session_events", source: "plugin", intervalSeconds: 30 })
          .connections[0]!.events
      ).toEqual({ pollTool: "session_events", source: "plugin", intervalSeconds: 30 });
    expect(withEvents(remote, { pollTool: "session_events", source: "plugin" }).connections[0]!.events).toEqual({
      pollTool: "session_events",
      source: "plugin",
    });
    expect(() => withEvents(remote, { source: "plugin" })).toThrow("event poll tool");
    expect(() => withEvents(remote, { pollTool: "poll", source: "plugin", intervalSeconds: 29 })).toThrow(
      "Event poll interval must be 30 to 3600 seconds"
    );
    expect(withEvents(local, { pollTool: "wait_events", source: "plugin", longPoll: true }).connections[0]!.events).toEqual({
      pollTool: "wait_events", source: "plugin", longPoll: true,
    });
    expect(() => withEvents(remote, { pollTool: "wait_events", source: "plugin", longPoll: true })).toThrow("Long polling requires a packaged");
    expect(() => withEvents(local, { pollTool: "wait_events", source: "plugin", longPoll: true, intervalSeconds: 60 })).toThrow("Long polling requires a packaged");
    expect(() => withEvents(local, { pollTool: "poll", source: "fax" })).toThrow(
      "Unknown event source: fax"
    );
    expect(() => withEvents(remote, { pollTool: "poll", source: "fax" })).toThrow(
      "Unknown event source: fax"
    );
    expect(() => withEvents(local, { source: "email" })).toThrow("event poll tool");
    for (const intervalSeconds of [5, 29, 3601, 60.5])
      expect(() => withEvents(local, { pollTool: "poll", source: "email", intervalSeconds })).toThrow(
        "Event poll interval must be 30 to 3600 seconds"
      );
  });
  test("accepts reviewed draft sending only on packaged connectors", () => {
    const definition = importPackage(files).definition;
    const local = definition.connections.find((connection) => connection.transport === "stdio")!;
    const remote = definition.connections.find((connection) => connection.transport === "http")!;
    const withDrafts = (connection: typeof local, drafts: unknown) =>
      parsePluginDefinition({ ...definition, connections: [{ ...connection, drafts }] });
    expect(withDrafts(local, { platform: "email", tool: "send_reviewed_email" }).connections[0]!.drafts).toEqual({
      platform: "email",
      tool: "send_reviewed_email",
    });
    expect(() => withDrafts(remote, { platform: "email", tool: "send" })).toThrow("Only packaged (stdio)");
    expect(() => withDrafts(local, { platform: "slack", tool: "send" })).toThrow("Unknown draft platform: slack");
    expect(() => withDrafts(local, { platform: "email" })).toThrow("draft send tool");
  });
  test("rejects traversal, private files, invalid transports, and secret defaults", () => {
    expect(() => importPackage({ ...files, "../secret": "x" })).toThrow("Unsafe package path");
    expect(() => importPackage({ ...files, ".env": "TOKEN=x" })).toThrow("private or generated");
    const definition = importPackage(files).definition;
    expect(() =>
      parsePluginDefinition({
        ...definition,
        connections: [{ ...definition.connections[0], transport: "shell" }],
      })
    ).toThrow("Unsupported connector");
    expect(() =>
      parsePluginDefinition({
        ...definition,
        setupFields: [
          { key: "TOKEN", label: "Token", secret: true, required: true, default: "secret" },
        ],
      })
    ).toThrow("Secret defaults");
  });
  test("environment setup fields are unique strings kept from connectors", () => {
    const definition = importPackage(files).definition;
    const field = { key: "API_TOKEN", label: "Token", secret: true, required: true, environment: "SERVICE_TOKEN" };
    const parsed = parsePluginDefinition({ ...definition, setupFields: [field] });
    expect(environmentFields(parsed)).toEqual([field]);
    expect(fieldsForConnector(parsed, parsed.connections[0]!.key).map((entry) => entry.key)).not.toContain("API_TOKEN");
    const ordinary = { ...field, key: "REGION", secret: false };
    expect(environmentFields(parsePluginDefinition({ ...definition, setupFields: [ordinary] }))).toEqual([ordinary]);
    for (const setupFields of [
      [{ ...ordinary, type: "boolean" }],
      [field, { ...field, key: "OTHER_TOKEN" }],
      [{ ...field, environment: "1INVALID" }],
      [{ ...field, environment: "NODE_OPTIONS" }],
      [{ ...field, environment: "PATH" }],
    ])
      expect(() => parsePluginDefinition({ ...definition, setupFields })).toThrow("Environment setup fields");
    const setup = { kind: "none", connectionKey: null, title: "Setup", description: "Setup", documentationUrl: null, steps: [], fields: [field], requiredScopes: [] };
    expect(() =>
      parsePluginDefinition({ ...definition, connections: [{ ...definition.connections[0], setup }] })
    ).toThrow("Environment setup fields");
  });
  test("skills name the agents that receive them and default to the main agent", () => {
    const definition = importPackage(files).definition;
    const skill = { name: "sign-in", description: "Sign in", body: "Use the CLI." };
    const shared = parsePluginDefinition({ ...definition, skills: [{ ...skill, agents: ["main", "computerUse"] }] });
    expect(skillIsForAgent(shared.skills[0]!, "computerUse")).toBe(true);
    expect(skillIsForAgent(shared.skills[0]!, "executor")).toBe(false);
    expect(skillIsForAgent(skill, "main")).toBe(true);
    expect(skillIsForAgent(skill, "computerUse")).toBe(false);
    for (const agents of [[], ["browser"], ["main", "browserUse"], ["main", "main"], "main"])
      expect(() => parsePluginDefinition({ ...definition, skills: [{ ...skill, agents }] })).toThrow("Invalid skill agents");
  });
  test("retains Cursor hook configuration for runtime execution", () => {
    const { "plugin.json": manifest, ...rest } = files;
    const preview = importPackage({
      ...rest,
      ".cursor-plugin/plugin.json": JSON.stringify({
        ...JSON.parse(manifest),
        hooks: "hooks/hooks.json",
      }),
      "hooks/hooks.json": "{}",
    });
    expect(preview.format).toBe("cursor-plugin");
    expect(preview.warnings).toEqual([]);
    expect(preview.definition.files?.["hooks/hooks.json"]).toBe("{}");
  });
});

test("configuration validates scalar types and preserves exact values", () => {
  const fields = [
    {
      key: "COUNT",
      label: "Count",
      type: "integer" as const,
      required: true,
      secret: false,
      default: 3,
    },
    { key: "ENABLED", label: "Enabled", type: "boolean" as const, required: true, secret: false },
  ];
  expect(validateValues(fields, { ENABLED: false })).toEqual({ COUNT: 3, ENABLED: false });
  expect(() => validateValues(fields, { COUNT: "3", ENABLED: true })).toThrow("must be integer");
  expect(
    substituteConfiguration(
      { count: "${COUNT}", flag: "${ENABLED}", argument: "--count=${COUNT}" },
      { COUNT: 3, ENABLED: false }
    )
  ).toEqual({ count: 3, flag: false, argument: "--count=3" });
  expect(
    applySecretEdits(
      { keep: "first", replace: "old", clear: "gone" },
      {
        keep: { action: "keep" },
        replace: { action: "replace", value: "new" },
        clear: { action: "clear" },
      }
    )
  ).toEqual({ keep: "first", replace: "new" });
});
test("MCP discovery follows pages and rejects repeated cursors", async () => {
  const seen: Array<string | undefined> = [];
  expect(
    await discoverAllTools(async (cursor) => {
      seen.push(cursor);
      return cursor
        ? { tools: [{ name: "second" }] }
        : { tools: [{ name: "first" }], nextCursor: "next" };
    })
  ).toEqual([{ name: "first" }, { name: "second" }]);
  expect(seen).toEqual([undefined, "next"]);
  await expect(discoverAllTools(async () => ({ tools: [], nextCursor: "loop" }))).rejects.toThrow(
    "pagination cursor"
  );
});
test("local MCP processes cannot inherit server or unrelated provider secrets", () => {
  expect(
    scopedProcessEnvironment(
      {
        PATH: "/bin",
        HOME: "/home/bot",
        DATABASE_URL: "private-db",
        OPENAI_API_KEY: "private-key",
        OUTCOMEGO_CONTROL_TOKEN: "control",
      },
      { PLUGIN_KEY: "configured" }
    )
  ).toEqual({ PATH: "/bin", HOME: "/home/bot", PLUGIN_KEY: "configured" });
});

test("partial saves preserve omitted defaults and explicit clearing", () => {
  const fields = [
    { key: "VALUE", label: "Value", secret: false, required: false, default: "initial" },
  ];
  expect(validateValues(fields, {}, false)).toEqual({});
  expect(validateValues(fields, { VALUE: "" }, false)).toEqual({ VALUE: "" });
});
test("skill folders supply bodies and imports reject literal credentials", () => {
  const definition = importPackage(files).definition;
  expect(
    importPackage({
      "plugin.json": JSON.stringify({
        ...definition,
        skills: [{ name: "review", description: "Review", path: "skills/review" }],
      }),
      "skills/review/SKILL.md":
        "---\nname: review\ndescription: Review\n---\nRead supporting files.",
    }).definition.skills[0]?.body
  ).toBe("Read supporting files.");
  expect(() =>
    parsePluginDefinition({
      ...definition,
      connections: [
        {
          ...definition.connections[0],
          configuration: { headers: { Authorization: "Bearer real-token" } },
        },
      ],
    })
  ).toThrow("literal secret");
  expect(() =>
    parsePluginDefinition({ ...definition, binaryFiles: { "../escape": "YWJj" } })
  ).toThrow("Unsafe package path");
});
