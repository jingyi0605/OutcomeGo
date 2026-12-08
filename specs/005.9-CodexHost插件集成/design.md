# 设计文档 - CodexHost 插件集成

状态：Draft

## 1. 概述

### 1.1 目标

- 以 OutcomeGo 标准 Packaged MCP 插件形式（`packages/plugins/codex-host/`）集成 `BytePioneer-AI/codex-host`，零改动上游代码、零改动 OutcomeGo 宿主服务代码。
- 完整暴露 CodexHost 的 18 个外部客户端工具给 Bot（`main` / `executor`），保留与 CodexHost 原生 MCP/CLI 一致的参数、结果与错误语义。
- 通过 5 个 `_meta: { "outcomego/hostOnly": true }` 宿主专用适配工具，将 CodexHost 无缝接入 OutcomeGo 的**长轮询事件唤醒（`events.longPoll`）**、**活动视图**、**「需要我」队列**与 **Bot 归属折叠（`workTracking.createdBy`）**。

### 1.2 覆盖需求

- `requirements.md` 需求 1：插件包定义、配置字段、中文化与目录注册
- `requirements.md` 需求 2：CodexHost HTTP 客户端与安全边界
- `requirements.md` 需求 3：18 个 CodexHost 外部客户端工具完整暴露与参数校验
- `requirements.md` 需求 4：长轮询事件唤醒（`events.longPoll`）
- `requirements.md` 需求 5：活动视图、「需要我」队列与 Bot 归属折叠（`workTracking`）
- `requirements.md` 需求 6：Bot 技能说明、插件文档与自动化验收
- `requirements.md` 非功能需求 1–3：性能、可靠性与可维护性

### 1.3 技术约束

- **插件运行时**：Bun + `@modelcontextprotocol/sdk`（`Server` + `StdioServerTransport`）+ `@outcomego/plugin-sdk/json-schema`（`createToolValidator`），由 `packages/plugins/scripts/generate.ts` 打包为单文件 `connector/server.mjs`。
- **上游协议**：CodexHost `main` 分支外部客户端 HTTP API（`POST /v1/*`，`Authorization: Bearer <token>`，详见上游 `packages/host-runtime/src/external-client-routes.ts`、`external-client-mcp.ts`、`external-client-events.ts`、`delegation-types.ts`）。
- **宿主约束**：
  - `manifest.ts` 规定 `events.longPoll: true` 必须搭配 `transport: "stdio"` 且**不得**同时声明 `events.intervalSeconds`。
  - `transport.ts` 会隐藏 `_meta["outcomego/hostOnly"] === true` 的工具，同时允许 `PluginEventPoller` 和 `PluginWorkSyncer` 通过 `callHostTool` 调用它们。
  - `work-sync.ts` 固定对 `workTracking.scope.tool` 传 `{}`，对 `workTracking.list.tool` 传 `{ limit: 100, offset }` 并检查 `hasMore === true`，最多翻 `MAX_LIST_PAGES = 3` 页；单次同步总超时 `30s`。
  - `events.ts` 对 `longPoll` 工具传入 `{ cursor, waitSeconds: 20 }`，超时 `30s`，要求每条事件具备 `1..150` 字符的字符串 `id`、`kind`、`resourceId`、`occurredAt`。

## 2. 架构

### 2.1 系统结构

```text
┌────────────────────────────────────────────────────────────────────────┐
│ OutcomeGo Server & Bot Computer                                        │
│                                                                        │
│  [Bot (main / executor)]      [PluginEventPoller]   [PluginWorkSyncer] │
│      │ (18 Bot 工具)               │ (longPoll)         │ (60s/快速同步) │
│      └─────────────────────────────┼────────────────────┘              │
│                                    ▼                                   │
│           ┌─────────────────────────────────────────────┐              │
│           │ packages/plugins/codex-host/connector/      │              │
│           │   server.mjs (Packaged stdio MCP Server)    │              │
│           │  ├─ tools.ts (18 Bot 工具 + 参数校验)         │              │
│           │  ├─ events-adapter.ts (_host_events_poll)   │              │
│           │  ├─ work-adapter.ts (_host_work_*)          │              │
│           │  └─ client.ts (HTTP /v1/* + URL/Token 安全)  │              │
│           └──────────────────────┬──────────────────────┘              │
└──────────────────────────────────┼─────────────────────────────────────┘
                                   │ HTTP(S) POST /v1/*
                                   │ Authorization: Bearer chc_...
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ CodexHost Host Runtime (默认 127.0.0.1:4398，跨机时经反代/Tailscale)       │
│  /v1/host/*  /v1/project/list  /v1/harness/*  /v1/delegate/start       │
│  /v1/thread/*  /v1/events/poll                                         │
└────────────────────────────────────────────────────────────────────────┘
```

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `packages/plugins/codex-host/plugin.json` | 声明插件元数据、配置字段、`stdio` 连接、`events`、`workTracking` 与 3 个 Skills | 静态清单 | 经 `generate.ts` 校验并写入 `_generated/registry.json` |
| `connector/client.ts` | 环境变量解析、Base URL 归一化与网络安全校验、Bearer 鉴权 HTTP POST、错误解析与 Token 脱敏 | 路由名、JSON 请求体、超时、`AbortSignal` | 解析后的 JSON 响应或标准 `CodexHostError` |
| `connector/thread-ref.ts` | 解析 `thread` 引用（原始 ID、`codex://threads/<id>`、`thread://<id>?hostId=...`）与冲突校验 | `thread`、可选 `hostId` | `{ threadId, hostId? }` |
| `connector/tools.ts` | 定义 18 个面向 Bot 的 MCP 工具 Schema、annotations、跨字段前置校验及 `/v1/*` 转发 | MCP `tools/call` 参数 | 透传的 CodexHost JSON 结果 |
| `connector/events-adapter.ts` | 实现 `_host_events_poll`（`hostOnly`）：基线游标初始化、长轮询转换、`CURSOR_EXPIRED` 恢复 | `{ cursor, waitSeconds }` | `{ events: PluginEvent[], cursor: number }` |
| `connector/work-adapter.ts` | 实现 `_host_work_scopes`、`_host_work_sessions`、`_host_work_questions`、`_host_work_history`（均为 `hostOnly`） | 宿主同步参数 + 追踪前缀/排除配置 | 符合 `workTracking` 契约的 JSON |
| `connector/server.ts` | 组装 MCP `Server`（`ListTools` / `CallTool`）、JSON Schema 校验与错误格式化入口 | stdio JSON-RPC | stdio JSON-RPC |
| `skills/*` & `locales/zh-CN.json` | 指导 Bot 编排 CodexHost，提供桌面/移动端中文文案 | — | 打包进插件快照 |

### 2.3 关键流程

#### 2.3.1 Bot 委派与秒级事件唤醒流程

1. Bot（`main` 或 `executor`）先调 `host_info`、`project_list`、`harness_list`（按需 `harness_inspect`）确定目标设备、仓库 `cwd` 与 `harnessId`。
2. Bot 调用 `delegate_start`（携带 `cwd`、`harnessId`、`task`、`taskName`、可选 `worktree`/`base`、`watch: true`），获得 `{ threadId, hostId?, deepLink, worktree?, watch }`。
3. 如需异步通知，Bot 调用 `UpdateRoutine` 创建 `{ "type": "plugin", "plugin": "codex-host", "resourceIds": ["<threadId>"], "events": ["thread.completed", "thread.failed", "thread.needsInput"] }`。
4. 同时，宿主 `PluginEventPoller` 持续长轮询 `_host_events_poll({ cursor, waitSeconds: 20 })`；connector 向 CodexHost 发起 `POST /v1/events/poll`（`after` + `timeoutMs`）。
5. CodexHost 目标 Thread 停下或提问后立即写入 `ClientEventLog` 并唤醒长轮询；connector 将事件翻译为 `thread.<outcome>` 返回给宿主；宿主立即唤醒匹配的 routine，Bot 调 `thread_read` 读取真实结果并汇报用户。

#### 2.3.2 活动视图与「需要我」同步流程

1. 宿主 `PluginWorkSyncer` 先调 `_host_work_scopes({})`：
   - connector 并发调用 `POST /v1/project/list` 与按追踪前缀拉取 `POST /v1/thread/list`（同时将本次拉取的会话快照缓存一小段 TTL，供紧随其后的 `_host_work_sessions` 复用，避免同轮重复请求）。
   - 合并所有工作区路径（项目目录 + 活跃 Thread 的 `cwd`），应用 `EXCLUDED_WORKSPACES` 过滤，返回 `{ workspaces: [{ workspaceId, name }] }`。
2. 宿主紧接着按页调用 `_host_work_sessions({ limit: 100, offset })`：
   - 若命中本轮同步快照（例如 5 秒内由 `_host_work_scopes` 或 `offset=0` 建立），直接按 `[offset, offset + limit)` 切片返回；否则重新拉取并排序去重。
   - 每条会话按 `isSubagent` 过滤非顶层子代理，由 `workTracking.createdBy: { tool: "delegate_start", idPath: "threadId" }` 自动判定 `bot` 或 `external` 归属。
3. 对运行中或上轮处于关注状态的会话，宿主调用 `_host_work_questions({ threadId })` 与 `_host_work_history({ threadId, limit: 8 })`：
   - `_host_work_questions` 调 `POST /v1/thread/read(view="result")` 抽取 `pendingQuestions`；有未答问题时进入「需要我」，在 CodexHost 侧回答后下次同步返回 `[]` 自动清除。
   - `_host_work_history` 调 `POST /v1/thread/read(view="messages")` 展平末尾消息供活动卡片展示上下文。

## 3. 组件和接口

### 3.1 核心组件

覆盖需求：需求 1、2、3、4、5、6

- `packages/plugins/codex-host/plugin.json`：清单与 `events` / `workTracking` 声明。
- `packages/plugins/codex-host/connector/client.ts`：HTTP 客户端、URL 归一化与安全校验、Token 脱敏。
- `packages/plugins/codex-host/connector/thread-ref.ts`：Thread 引用解析器。
- `packages/plugins/codex-host/connector/tools.ts`：18 个 Bot 工具定义与转发。
- `packages/plugins/codex-host/connector/events-adapter.ts`：`_host_events_poll` 长轮询事件适配。
- `packages/plugins/codex-host/connector/work-adapter.ts`：`_host_work_*` 活动视图与「需要我」适配。
- `packages/plugins/codex-host/connector/server.ts`：MCP Stdio Server 入口。

### 3.2 数据结构

覆盖需求：需求 1、2、4、5

#### 3.2.1 插件配置字段（`plugin.json` `setup.fields` & `configuration.env`）

| 字段（`key` / 环境变量） | 类型 | 必填 | 敏感 | 默认值 | 说明与约束 |
| --- | --- | --- | --- | --- | --- |
| `CODEXHOST_BASE_URL` | `string` | 是 | 否 | — | CodexHost 地址，例如 `http://127.0.0.1:4398` 或 `https://codexhost.example.ts.net`；自动去除尾随 `/` 与 `/mcp` |
| `CODEXHOST_CLIENT_TOKEN` | `string` | 是 | 是 | — | `codexhost client add <name>` 生成的 Bearer Token（`chc_...`） |
| `TRACKED_PATH_PREFIXES` | `string` | 否 | 否 | `""` | 逗号或换行分隔的绝对路径前缀列表；留空时默认 `["/"]`（追踪全部工作区） |
| `EXCLUDED_WORKSPACES` | `string` | 否 | 否 | `""` | 逗号分隔的排除工作区绝对路径列表；同时配置为 `workTracking.scope.excludeConfigKey` |

#### 3.2.2 活动视图 `workTracking` 声明结构

```json
"events": {
  "pollTool": "_host_events_poll",
  "source": "plugin",
  "longPoll": true
},
"workTracking": {
  "scope": {
    "tool": "_host_work_scopes",
    "itemsPath": "workspaces",
    "idPath": "workspaceId",
    "namePath": "name",
    "excludeConfigKey": "EXCLUDED_WORKSPACES"
  },
  "list": {
    "tool": "_host_work_sessions",
    "itemsPath": "sessions",
    "idPath": "sessionId",
    "workspacePath": "workspaceId",
    "titlePath": "title",
    "updatedAtPath": "updatedAt",
    "agentTypePath": "agentType",
    "running": { "path": "status", "equals": "running" },
    "idle": { "path": "status", "equals": "idle" },
    "skipWhen": [
      { "path": "isSubagent", "equals": true }
    ],
    "intervalSeconds": 60
  },
  "questions": {
    "tool": "_host_work_questions",
    "idArg": "threadId",
    "itemsPath": "questions",
    "refPath": "callId",
    "openWhen": { "path": "state", "equals": "open" }
  },
  "history": {
    "tool": "_host_work_history",
    "idArg": "threadId",
    "limitArg": "limit",
    "limit": 8,
    "itemsPath": "messages",
    "rolePath": "role",
    "textPath": "text"
  },
  "createdBy": {
    "tool": "delegate_start",
    "idPath": "threadId"
  }
}
```

#### 3.2.3 事件映射结构（`ClientEvent` → OutcomeGo `PluginEvent`）

| CodexHost `ClientEvent` 字段 | OutcomeGo `PluginEvent` 字段 | 转换规则 |
| --- | --- | --- |
| `id` (`number`) | `id` (`string`) | `String(event.id)` |
| `outcome` (`completed` \| `failed` \| `interrupted` \| `needsInput` \| `timedOut` \| `unreadable`) | `kind` (`string`) | `"thread." + event.outcome` |
| `threadId` (`string`) | `resourceId` (`string`) | 原样保留 `event.threadId` |
| `time` (`ISO string`) | `occurredAt` (`string`) | 原样保留 ISO 时间戳 |
| `outcome` / `harnessId` / `hostId` / `deepLink` / `note` / `interactionId` | `text` (`string`) | 拼接紧凑可读摘要，例如 `Thread <outcome> (<harnessId>) <deepLink> — <note>`，不含敏感信息 |

### 3.3 接口契约

覆盖需求：需求 2、3、4、5

#### 3.3.1 18 个面向 Bot 的工具与 CodexHost HTTP 路由映射

| MCP 工具名 | 风险标注 (`annotations`) | 对应 CodexHost 路由 | 关键入参转换与前置校验 |
| --- | --- | --- | --- |
| `host_list` | `readOnlyHint: true` | `POST /v1/host/list` | 无参 `{}` |
| `host_info` | `readOnlyHint: true` | `POST /v1/host/info` | `{ refresh? }` |
| `project_list` | `readOnlyHint: true` | `POST /v1/project/list` | `{ query?, offset?, limit?, refresh? }` |
| `harness_list` | `readOnlyHint: true` | `POST /v1/harness/list` | `{ hostId? }` |
| `harness_inspect` | `readOnlyHint: true` | `POST /v1/harness/inspect` | `{ hostId?, harnessId, cwd?, refresh? }` |
| `delegate_start` | 写操作 | `POST /v1/delegate/start` | `parentThread` → `parentThreadId`，`thinking` → `thinkingOptionId`；校验 `watch === false` 不可带 `watchTimeoutMs`、`base` 必须搭配 `worktree` |
| `thread_list` | `readOnlyHint: true` | `POST /v1/thread/list` | `parent` → `parentThreadId`，默认 `limit: 25`（上限 100）、`sort: "created-desc"` |
| `thread_read` | `readOnlyHint: true` | `POST /v1/thread/read` | 解析 `thread` → `{ threadId, hostId? }`，默认 `view: "result"`，`additionalProperties: false` |
| `thread_wait` | `readOnlyHint: true` | `POST /v1/thread/wait` | 解析 `thread`，默认 `view: "result"`、`timeoutMs: 30000`（上限 `60000`），`additionalProperties: false` |
| `thread_send` | 写操作 | `POST /v1/thread/send` | 解析 `thread`，校验 `steer` 与 `interrupt` 互斥、`mailbox` 与 `steer`/`interrupt` 互斥、`watch === false` 不可带 `watchTimeoutMs` |
| `thread_answer` | 写操作 | `POST /v1/thread/answer` | 解析 `thread`，透传 `interactionId`、`result` |
| `thread_cancel` | `destructiveHint: true` | `POST /v1/thread/cancel` | 解析 `thread` |
| `thread_file_read` | `readOnlyHint: true` | `POST /v1/thread/file` | 解析 `thread`，透传 `path`、`offset?`、`limit?`、`revision?` |
| `thread_export` | 写操作 | `POST /v1/thread/export` | 解析 `thread`，透传 `out?` |
| `thread_watch` | 写操作 | `POST /v1/thread/watch` | 解析 `thread`，`timeoutMs` 默认 `29 * 60_000` |
| `thread_unwatch` | 写操作 | `POST /v1/thread/unwatch` | 可选 `thread` 解析 |
| `thread_watches` | `readOnlyHint: true` | `POST /v1/thread/watches` | `{}` |
| `events_poll` | `readOnlyHint: true` | `POST /v1/events/poll` | `{ after?, timeoutMs?, limit? }`（供 Bot 诊断或手动查事件） |

#### 3.3.2 5 个 `hostOnly` 宿主适配工具（均带 `_meta: { "outcomego/hostOnly": true }`）

1. **`_host_events_poll`**
   - 输入：`{ cursor?: number | string | null, waitSeconds?: number }`
   - 行为：
     - `cursor == null`（首次基线）：向 `POST /v1/events/poll` 传 `{ after: 0, timeoutMs: 0, limit: 100 }` 循环翻页直至末尾（最多 20 页防极端积压）取得最新 `cursor`，返回 `{ events: [], cursor }`，不触发历史通知。
     - `cursor != null`：解析非负整数 `after`，计算 `timeoutMs = clamp(Math.floor((waitSeconds ?? 20) * 1000), 0, 25_000)`，调用 `POST /v1/events/poll`（`limit: 50`），转换事件后返回 `{ events, cursor: page.cursor }`。
     - 若收到 `CURSOR_EXPIRED`：读取 `details.oldestEventId`，若为正整数则用 `after = Math.max(0, oldestEventId - 1)` 拉取现有保留事件（或无旧事件时重设基线），避免轮询卡死。
2. **`_host_work_scopes`**
   - 输入：`{}`
   - 行为：
     - 解析 `TRACKED_PATH_PREFIXES`（默认 `["/"]`）与 `EXCLUDED_WORKSPACES`。
     - 调用 `POST /v1/project/list`（`limit: 100`，最多 2 页，失败时降级为空数组而不阻塞线程列表）获取已知项目名称映射 `Map<cwd, name>`。
     - 拉取并缓存本轮追踪前缀下的 `thread_list` 快照，将所有出现过的 `cwd` 加入工作区集合（名称优先取 `project_list.name`，否则取路径 basename）。
     - 过滤命中 `EXCLUDED_WORKSPACES`（支持完整路径匹配）的目录，返回 `{ workspaces: [{ workspaceId, name }] }`。
3. **`_host_work_sessions`**
   - 输入：`{ limit?: number, offset?: number }`
   - 行为：
     - 复用 TTL（5s）内新鲜快照（仅在 `offset === 0` 且无缓存或缓存过期时刷新；分页续读 `offset > 0` 复用同一快照确保页间一致）。
     - 刷新策略：对每个追踪前缀调用 `POST /v1/thread/list`（`{ cwdPrefix, sort: "recency-desc", limit: 100, cursor }`），每前缀最多翻 3 页、总条目上限 300 条，按 `threadId` 去重并按 `updatedAt` 降序排序。
     - 将每条 `DelegationThreadListItem` 映射为：
       - `sessionId: item.threadId`
       - `workspaceId: item.cwd`（若缺少 `cwd` 则跳过该条，避免无效 `scopeId` 触发宿主 `invalidItems`）
       - `title: item.title?.trim() || `${item.harnessId} · ${item.threadId.slice(0, 8)}``
       - `updatedAt: item.recencyAt ?? item.updatedAt ?? item.createdAt ?? new Date(0).toISOString()`
       - `status: (item.status === "creating" || item.status === "running") ? "running" : "idle"`
       - `agentType: item.harnessId`
       - `isSubagent: Boolean(item.parentThreadId && !item.parentThreadId.startsWith("client:"))`
     - 按 `[offset, offset + limit)` 切片返回 `{ sessions, hasMore: offset + limit < total }`。
4. **`_host_work_questions`**
   - 输入：`{ threadId: string }`
   - 行为：调用 `POST /v1/thread/read`（`{ threadId, view: "result" }`），将 `pendingQuestions ?? []` 映射为 `{ questions: pendingQuestions.map(q => ({ callId: q.interactionId, state: "open" })) }`。
5. **`_host_work_history`**
   - 输入：`{ threadId: string, limit?: number }`
   - 行为：调用 `POST /v1/thread/read`（`{ threadId, view: "messages" }`），按 `turnNumber` 升序遍历 `turns`，展平 `turn.messages` 中非空文本项（`role === "agent"` → `"assistant"`，`"user"` → `"user"`），取末尾 `Math.min(limit ?? 8, 50)` 条返回 `{ messages }`。

## 4. 数据与状态模型

### 4.1 数据关系

- **账号（`PluginConnection`）→ CodexHost 实例**：一个 OutcomeGo 插件账号对应一个 CodexHost 外部监听地址和一个独立 Client Token（多台机器建多个账号即可，或通过单台 CodexHost 的 `hostId: "remote-peer:<id>"` 跨机委派）。
- **CodexHost 仓库/目录 → OutcomeGo 活动视图工作区（`scopeId`）**：以绝对目录路径 `cwd` 为稳定 `workspaceId`。
- **CodexHost Thread → OutcomeGo `PluginWorkItem`**：以 `threadId` 为 `externalId`；由 `delegate_start` 创建的归属为 `bot`（自动折叠至请求/目标），其余为 `external`。

### 4.2 状态流转

| CodexHost `status` / `pendingQuestions` | `_host_work_sessions` / `_host_work_questions` 输出 | OutcomeGo 活动视图状态 |
| --- | --- | --- |
| `creating` / `running`（无问题） | `status: "running"`，`questions: []` | `working`（进行中） |
| 任意状态 + `pendingQuestions` 非空 | `questions: [{ callId, state: "open" }]` | `waiting_owner` + `attention: "question"`（进入「需要我」） |
| 问题已回答且继续运行 | `status: "running"`，`questions: []` | 回到 `working`（自动移出「需要我」） |
| `completed` / `failed` / `interrupted`（无问题） | `status: "idle"`，`questions: []` | 经 `reducePluginWork` 转为 `ended` / `idle` |

## 5. 错误处理

### 5.1 错误类型

- `CONFIG_ERROR`：缺失 `CODEXHOST_BASE_URL` / `CODEXHOST_CLIENT_TOKEN`，URL 非法、含嵌入凭据、或公网地址使用明文 HTTP。
- `VALIDATION_ERROR`：MCP 工具入参不符合 JSON Schema 或互斥选项冲突（如 `steer` + `interrupt`、`thread` URI 中 `hostId` 与参数 `hostId` 冲突）。
- `UNAUTHORIZED` / `FORBIDDEN`：Token 无效/吊销（401）或 `read` 作用域客户端尝试写操作（403）。
- `UPSTREAM_ERROR`：CodexHost 返回业务错误（如 `THREAD_BUSY`、`MAILBOX_FULL`、`NOT_FOUND`、`CURSOR_EXPIRED`、`INVALID_ARGUMENT`）。
- `NETWORK_ERROR` / `TIMEOUT_ERROR`：CodexHost 未运行、端口不可达（例如容器访问 `127.0.0.1`）或请求超时。

### 5.2 错误响应格式

遵循 OutcomeGo MCP 工具错误约定，返回 `{ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message, details? } }) }] }`，并在序列化前对 `CODEXHOST_CLIENT_TOKEN`（原值与 URL 编码值）统一替换为 `[REDACTED]`。

### 5.3 处理策略

1. **输入验证错误**：在发 HTTP 请求前本地直接拒绝，返回 `VALIDATION_ERROR`。
2. **业务规则错误**：原样透传 CodexHost 的 `code`、`message`、`details`（如 `delegate_start` 失败时保留 `details.worktree`），方便 Bot 与 Skill 决策。
3. **外部依赖错误**：HTTP 401/403 提示检查 Client Token 与作用域；连接被拒时提示确认 CodexHost 外部监听已开启及跨机网络可达性；不在 connector 内盲目重试有副作用的写请求。
4. **事件游标恢复**：仅对 `_host_events_poll` 的 `CURSOR_EXPIRED` 执行自动游标恢复，避免后台 routine 唤醒链路永久中断。

## 6. 正确性属性

### 6.1 属性 1：宿主工具严格隐藏

*对于任何* `tools/list` 调用，经 OutcomeGo `transport.ts` 过滤 `_meta["outcomego/hostOnly"] === true` 后，Bot 可见集合必须精确等于 18 个外部客户端工具，不得泄露任意 `_host_*` 工具；同时 `callTool` 必须允许宿主调用全部 5 个 `_host_*` 工具。

**验证需求：** 需求 1、需求 3、需求 4、需求 5

### 6.2 属性 2：首次事件轮询不重放历史事件

*对于任何*包含历史事件的 CodexHost `ClientEventLog`，当 `_host_events_poll` 首次以 `cursor: null` 调用时，必须返回 `events: []` 和当前最新 `cursor`，仅在后续调用中投递新到达的事件。

**验证需求：** 需求 4

### 6.3 属性 3：凭据零泄露

*对于任何*工具错误、HTTP 异常或参数校验失败响应，输出文本中不得包含 `CODEXHOST_CLIENT_TOKEN` 明文。

**验证需求：** 需求 2

### 6.4 属性 4：无 `projectRoots` 时活动视图仍可工作

*对于任何*返回 `projects: []` 的 CodexHost 实例，只要 `POST /v1/thread/list` 返回了带有效 `cwd` 的非子代理线程，`_host_work_scopes` 与 `_host_work_sessions` 必须产出一致的 `workspaceId` 集合，使宿主 `parseWorkList` 不会因 `allowedScopeIds` 为空而丢弃会话。

**验证需求：** 需求 5

## 7. 测试策略

### 7.1 单元测试

- `connector/test/client.test.ts`：URL 归一化（去 `/mcp` 与尾斜杠）、网络安全策略（loopback/私有网段/Tailscale HTTP vs 公网 HTTPS、拒绝嵌入凭据）、Bearer 鉴权头、错误码保留、Token 脱敏、超时/Abort。
- `connector/test/tools.test.ts`：全部 18 个工具的路由映射、参数转换（`thread` 引用解析、`parentThread`、`thinking`）、互斥参数校验、annotations 标注与 `hostOnly` 元数据验证。
- `connector/test/events-adapter.test.ts`：首次 `cursor: null` 基线建立、长轮询 `waitSeconds` 上限截断、事件字段映射（`id` 字符串化、`kind`、`resourceId`）、`CURSOR_EXPIRED` 恢复。
- `connector/test/work-adapter.test.ts`：`project_list` 为空时从 `thread_list` 补齐 `scope`、多 `TRACKED_PATH_PREFIXES` 合并去重、`EXCLUDED_WORKSPACES` 排除、`nextCursor` 翻页与 `offset`/`limit`/`hasMore` 切片、子代理判定（`parentThreadId` 区分 `client:*` 与线程 ID）、`pendingQuestions` 映射与清除、多 Turn 历史展平。

### 7.2 集成测试

- `packages/plugins/test/codex-host.test.ts`：
  - 验证 `discoverPackages()` / `registry.json` 中的 `codex-host` 清单校验通过、中文翻译键全覆盖、3 个 Skills 加载无误、打包产物 `connector/server.mjs` 可启动。
  - 启动本地 Mock CodexHost HTTP Server，端到端调用 `createCodexHostServer()`（及真实 `StdioServerTransport` 进程），验证 `tools/list` 过滤、委派 → 归属字段 → 长轮询唤醒 → 活动视图/待答问题同步完整闭环。

### 7.3 端到端测试

- 若本机运行真实 CodexHost，可在验收阶段配置临时测试账号验证真实工具调用与事件唤醒（不依赖 CI 环境，CI 全程使用 Mock HTTP Server 保证可复现）。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| `requirements.md` 需求 1 | `design.md` §2.2、§3.2.1、§3.2.2 | `bun run prepare:plugins` + `packages/plugins/test/codex-host.test.ts` |
| `requirements.md` 需求 2 | `design.md` §2.2、§5.1–§5.3、§6.3 | `connector/test/client.test.ts` |
| `requirements.md` 需求 3 | `design.md` §3.3.1、§6.1 | `connector/test/tools.test.ts` |
| `requirements.md` 需求 4 | `design.md` §2.3.1、§3.2.3、§3.3.2、§6.2 | `connector/test/events-adapter.test.ts` + 集成测试 |
| `requirements.md` 需求 5 | `design.md` §2.3.2、§3.2.2、§3.3.2、§4.2、§6.4 | `connector/test/work-adapter.test.ts` + 集成测试 |
| `requirements.md` 需求 6 | `design.md` §2.2、§7.1、§7.2 | Skill/README 走查 + 全套 `bun test` + `typecheck` |

## 8. 风险与待确认项

### 8.1 风险

- **跨机网络可达性**：CodexHost 当前默认监听 `127.0.0.1:4398`；当 Bot Computer 运行在远端容器（如 Unraid Docker）时，用户必须自行通过 Tailscale Serve、SSH 反向隧道或局域网反代把端口暴露给 Bot Computer。缓解：在 `codex-host-setup` Skill、插件 `README.md` 与连接错误提示中明确给出排查与配置指引。
- **含空格工作区路径与宿主 `parseWorkExclusions`**：宿主 [work-mapping.ts](file:///Volumes/MacData/Users/jackson/Code/openteam/apps/server/src/services/plugin/work-mapping.ts#L65) 按 `/[,\s]+/u` 切分 `excludeConfigKey`；若用户排除含空格的路径，宿主侧切分可能不匹配。缓解：`_host_work_scopes` 自身按逗号/换行解析 `EXCLUDED_WORKSPACES` 做精准路径过滤，从而对含空格路径依然生效。
- **无 Webhook 下的终态瞬时细节**：活动视图走轮询模式（60s，有关注项时按策略提速），无独立权限审批边沿；但 Bot 订阅唤醒走 `longPoll: true` 对接 `/v1/events/poll` 依然是秒级实时到达。
- **远端 Debug Computer 生效前提**：本仓库 `packages/plugins` 变更在本地测试通过后，若要在远端 Debug Computer（`ubuntu@10.255.0.45`）实测，需要另行按 `AGENTS.md` 规范同步并重建 `computer` 与 `computer-memory-init` 容器（需用户明确确认后再执行）。

### 8.2 待确认项

- 无阻塞性待确认项；核心方案（方案 B、不改上游、默认 `cwdPrefix: "/"` + 可选 `TRACKED_PATH_PREFIXES` / `EXCLUDED_WORKSPACES`）已由用户确认。

## 9. 动态 Harness Logo（对应 `requirements.md` 需求 7）

### 9.1 数据流

```text
CodexHost  codexhost/harness/plugins/list（/api/ch/v1/rpc）
  → 连接器 _host_work_sessions 返回 agentIcons（每页每种 agentType 一份）
  → 服务端 PluginWorkSyncer 校验并按连接缓存
  → /api/activity、/api/needs-me 的 pluginWorkSync[].agentIcons
  → 桌面端 PluginAgentBadge（动态图标优先，缺失回退内置）
```

### 9.2 契约

- 清单：`workTracking.list.agentIconsPath`（可选），指向列表结果中的对象 `{ [agentType]: { url, monochrome? } }`。
- 协议：`PluginWorkSyncStatus.agentIcons?: Record<string, PluginAgentIcon>`。图标按账号下发一次，不在每条会话上重复。
- 连接器：图标目录缓存 10 分钟，失败后 60 秒重试；`iconStyle.vector.color` 为 `currentColor` 且路径无固定填充色时标记 `monochrome`。
- 服务端上限：单个 Data URL 180000 字符（对应 CodexHost 的 128 KiB），单账号合计 512000 字符。

### 9.3 缓存位置

服务端只在进程内存缓存，不新增数据库列：图标是可再生的展示数据，重启后最迟在下一次同步（60 秒周期）恢复，期间回退内置图标。若今后部署多个服务端副本，需要改为持久化。

### 9.4 验证

| 验收标准 | 验证方式 |
| --- | --- |
| 7.1、7.3 | `apps/desktop/test/outcome-dashboard-activity.test.tsx` |
| 7.2 | `connector/test/work-adapter.test.ts`、`apps/server/test/plugin/work-sync.integration.test.ts` |
| 7.4 | `apps/server/test/plugin/work-mapping.test.ts` |
| 7.5 | `packages/plugin-sdk/test/package.test.ts` 与既有 `workTracking` 测试 |
