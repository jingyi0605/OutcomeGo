# 需求文档 - CodexHost 插件集成

状态：Draft

## 简介

CodexHost（`BytePioneer-AI/codex-host`）是一款支持多 Harness 委派（Codex、Claude Code、Antigravity、Grok、Pi 等）、多 Agent 群聊与跨机 Peer 协作的桌面/Web 编码代理宿主，已原生提供外部客户端 HTTP `/v1/*` 与 MCP `/mcp` 接口以及持久化客户端事件日志。

当前 OutcomeGo 已经通过 `t3-code` 和 `dsh-web`（Codingns4DSH）接入了两类编码编排后端，但尚未支持将 CodexHost 接入 OutcomeGo。直接使用纯 Remote MCP 连接 CodexHost 时，虽然可调用其 18 个工具，但由于协议契约差异（事件轮询入参/返回结构不同、会话列表为游标分页且嵌套问题/历史、尚无出站 Webhook），无法接入 OutcomeGo 的后台事件唤醒、`workTracking` 活动视图、「需要我」队列与 Bot 归属折叠。

本 Spec 旨在**不修改 `codex-host` 上游源码、也不修改本仓库宿主服务代码**的前提下，交付 `packages/plugins/codex-host/` Packaged MCP 薄适配层插件，让用户和 Bot 在 OutcomeGo 中获得接近 Codingns4DSH 的完整编排与活动跟踪体验。

## 术语表

- **System**：OutcomeGo 插件包 `packages/plugins/codex-host/` 及其打包后的本地 stdio MCP connector 运行时，配合 OutcomeGo 既有宿主服务（`PluginEventPoller`、`PluginWorkSyncer`、`PluginTransport`）工作。
- **CodexHost**：运行在用户开发机或目标主机上的 `BytePioneer-AI/codex-host` 宿主进程，默认在 `127.0.0.1:4398` 提供外部客户端 HTTP `/v1/*` 与 MCP 接口。
- **Client Token**：通过 `codexhost client add <name>` 生成的持久化外部客户端令牌（通常带 `chc_` 前缀），经 `Authorization: Bearer <token>` 认证，作用域为 `read` 或 `dispatch`。
- **Thread**：CodexHost 管理的单个代理会话（可在本机或配对的 `remote-peer:<id>` 节点上运行）。
- **Host-Only Tool**：在 MCP `tools/list` 响应中携带 `_meta: { "outcomego/hostOnly": true }` 的工具；OutcomeGo 宿主会自动对其向 Bot 隐藏，仅允许宿主后台服务（事件轮询与活动视图同步）调用。
- **Bot Computer**：运行 Packaged stdio MCP connector 的 OutcomeGo 运行时环境（本机或远端 Docker 容器）。

## 范围说明

### In Scope

- 新增插件目录 `packages/plugins/codex-host/`（含 `plugin.json`、`upstream.json`、`README.md`、`locales/zh-CN.json`、`assets/icon.png`、`skills/`、`connector/`）。
- 在 `packages/plugins/src/translations.ts` 注册 `codex-host` 中文翻译。
- 实现薄 stdio MCP connector：
  - 连接 CodexHost HTTP `/v1/*` 接口，支持 Base URL 归一化、Bearer 认证、错误码保留与令牌脱敏。
  - 完整暴露 CodexHost 的 18 个外部客户端工具供 Bot 使用（含 JSON Schema 参数校验与只读/写/破坏性 annotations）。
  - 实现 1 个 `hostOnly` 长轮询事件工具 `_host_events_poll`，对接宿主 `events`（`source: "plugin"`、`longPoll: true`），支持 Bot 通过 routine 订阅线程完成/失败/提问等事件并秒级唤醒。
  - 实现 4 个 `hostOnly` 活动同步工具（`_host_work_scopes`、`_host_work_sessions`、`_host_work_questions`、`_host_work_history`）并声明 `workTracking` 与 `createdBy: delegate_start`，接入活动视图、「需要我」待答问题队列与 Bot 会话归属折叠。
- 编写面向 `main` 与 `executor` 的 Bot Skills（`codex-host`、`codex-host-threads`、`codex-host-setup`）。
- 编写完整的单元测试、插件目录校验测试与模拟 CodexHost HTTP 服务的端到端协议测试。

### Out of Scope

- 不修改 `BytePioneer-AI/codex-host` 上游仓库代码（不等待或实现其 `add-remote-client-access` 提案中的 Tailnet/Funnel/Webhook）。
- 除需求 7 的动态 Logo 外，不修改本仓库 `apps/server`、`apps/computer`、`packages/plugin-sdk`、`packages/contracts`、`apps/web` 或移动端宿主代码。
- 不实现类似 `pairDsh` 的专属一键局域网配对向导或专属 UI 页面。
- 不在 OutcomeGo 内直接渲染 CodexHost 权限审批弹窗（权限审批仍在 CodexHost 客户端处理；待答问题可在 CodexHost 回答，也可由 Bot 在用户授权后通过 `thread_answer` 回答）。
- 不引入需要额外外部二进制依赖或常驻独立后台守护进程的桥接服务。

## 需求

### 需求 1：插件包定义、配置字段、中文化与目录注册

**用户故事：** 作为 OutcomeGo 管理员/用户，我希望在插件目录中发现、安装并配置 CodexHost 插件账号（支持多账号连接多台 CodexHost 机器），且界面提示与说明清晰易懂。

#### 验收标准

1. WHEN 执行 `bun run prepare:plugins`（`packages/plugins/scripts/generate.ts`）THEN System SHALL 自动发现 `packages/plugins/codex-host/`、将 `connector/server.ts` 打包为 `connector/server.mjs` 并通过 `@outcomego/plugin-sdk` 的 `validatePluginCatalog` 全量校验。
2. WHEN 用户在账号设置中配置连接 THEN System SHALL 提供以下配置字段：
   - `CODEXHOST_BASE_URL`（必填、非敏感）：Bot Computer 可达的 CodexHost 外部客户端地址（支持填 `http://127.0.0.1:4398` 或 `http://127.0.0.1:4398/mcp` 或局域网/Tailscale/HTTPS 反代地址）。
   - `CODEXHOST_CLIENT_TOKEN`（必填、敏感 `secret: true`）：`codexhost client add` 签发的 Bearer 令牌，保存后隔离存储且不导出到插件包。
   - `TRACKED_PATH_PREFIXES`（可选、非敏感）：逗号或换行分隔的绝对路径前缀列表，用于限定活动视图追踪范围；留空时默认使用 `"/"` 追踪全部工作区。
   - `EXCLUDED_WORKSPACES`（可选、非敏感）：逗号分隔的排除工作区路径列表，同时绑定至 `workTracking.scope.excludeConfigKey`。
3. WHEN 插件注册到目录与中文界面 THEN System SHALL 在 `packages/plugins/codex-host/locales/zh-CN.json` 提供完整中文翻译并在 `packages/plugins/src/translations.ts` 注册 `"codex-host"`，且 `plugin.json` 的 `category` 为 `"Agent Orchestration"`、`components` 为 `["mcp", "skills"]`、`transport` 为 `"stdio"`、`auth` 为 `"none"`。
4. WHEN 连接完成工具发现 THEN System SHALL 在 Bot 可见工具列表中暴露全部 18 个面向 Bot 的工具，且隐藏所有 5 个 `_host_*` 宿主专用工具。

### 需求 2：CodexHost HTTP 客户端与安全边界

**用户故事：** 作为安全与稳定性敏感的开发者，我希望 connector 能正确处理各种 URL 格式、严格保护 Client Token 不泄露，并在网络/认证异常时返回清晰的错误上下文。

#### 验收标准

1. WHEN 用户配置 `CODEXHOST_BASE_URL` 带有尾随 `/` 或 `/mcp` 后缀 THEN System SHALL 自动归一化为无尾随斜杠的根地址（例如 `http://127.0.0.1:4398/mcp/` → `http://127.0.0.1:4398`）后再拼接 `/v1/*` 路由。
2. WHEN `CODEXHOST_BASE_URL` 包含嵌入凭据（`user:pass@host`）、非 `http:`/`https:` 协议，或对公网主机使用明文 `http:` THEN System SHALL 拒绝请求并返回明确的配置错误（仅允许 `localhost`、`127.0.0.0/8`、`::1`、RFC1918 私有网段及 Tailscale `100.64.0.0/10` 使用 `http:`，其余主机必须使用 `https:`）。
3. WHEN connector 调用 CodexHost 返回 HTTP 401/403、HTTP 400/500（携带 `{ error: { code, message, details? } }`）或网络不可达/超时 THEN System SHALL 返回结构化工具错误（`isError: true`），保留 CodexHost 原始 `code`/`message`/`details`（如 `UNAUTHORIZED`、`FORBIDDEN`、`THREAD_BUSY`、`MAILBOX_FULL`、`CURSOR_EXPIRED`），且在任何错误文本与日志中对 `CODEXHOST_CLIENT_TOKEN` 执行严格脱敏。
4. WHEN 传入 `AbortSignal` 取消或请求超出单次超时上限 THEN System SHALL 中止底层 HTTP 请求并立即释放资源，不得无限阻塞 stdio 通道。

### 需求 3：18 个 CodexHost 外部客户端工具完整暴露与参数校验

**用户故事：** 作为使用 OutcomeGo Bot 的开发者，我希望 Bot 能通过标准化 MCP 工具完成多设备/多仓库/多 Harness 发现、跨代理与跨机器委派、worktree 隔离、实时纠偏与信箱排队、待答问题回复及最终产物文件回传。

#### 验收标准

1. WHEN Bot 调用 `tools/list` THEN System SHALL 暴露与 CodexHost 外部客户端一一对应的 18 个工具，并为每个工具声明准确的 JSON Schema 与 MCP `annotations`（区分只读 `readOnlyHint: true` 与有副作用写操作）：
   - 设备与项目发现：`host_list`、`host_info`、`project_list`
   - Harness 发现：`harness_list`、`harness_inspect`
   - 委派与会话管理：`delegate_start`、`thread_list`、`thread_read`、`thread_wait`、`thread_send`、`thread_answer`、`thread_cancel`、`thread_file_read`、`thread_export`
   - Watch 与事件：`thread_watch`、`thread_unwatch`、`thread_watches`、`events_poll`
2. WHEN Bot 在 `thread` 参数中传入原始 Thread ID、`codex://threads/<id>` 或 `thread://<id>?hostId=<encoded>` THEN System SHALL 正确解析出 `threadId` 与可选 `hostId`（并检测与显式 `hostId` 冲突时返回 `INVALID_ARGUMENT`），再转发至对应的 `/v1/*` 接口。
3. WHEN Bot 传入非法参数（缺失必填字段、类型错误、`steer: true` 与 `interrupt: true` 同时设置、`mailbox: true` 与 `interrupt`/`steer` 冲突、`watch: false` 携带 `watchTimeoutMs`、`thread_read`/`thread_wait` 携带未知字段或越界 `timeoutMs`）THEN System SHALL 在本地 Schema/前置校验阶段拒绝并返回清晰的参数错误，不发送无效请求。
4. WHEN Bot 调用 `delegate_start` 创建委派线程 THEN System SHALL 原样返回 CodexHost 响应中的 `threadId`（位于顶层，满足 `workTracking.createdBy.idPath: "threadId"`）、`hostId`、`deepLink`、`worktree`、`watch` 等字段，不丢弃关键元数据。

### 需求 4：长轮询事件唤醒（`events.longPoll`）

**用户故事：** 作为希望异步委派编码任务的开发者，我希望 Bot 在启动带 `watch: true` 的 CodexHost 任务后可以释放对话，待任务完成、失败或需要回答问题时由 OutcomeGo 宿主自动唤醒 Bot 继续处理。

#### 验收标准

1. WHEN `plugin.json` 声明 `events: { "pollTool": "_host_events_poll", "source": "plugin", "longPoll": true }`（不设置 `intervalSeconds`）THEN System SHALL 在 `connector/server.ts` 中注册 `_host_events_poll` 且标记 `_meta: { "outcomego/hostOnly": true }`，确保 Bot 不可见而 `PluginEventPoller` 可调用。
2. WHEN 宿主首次调用 `_host_events_poll` 且 `cursor` 为 `null` 或未提供 THEN System SHALL 向 CodexHost 读取当前最新事件游标以建立基线，返回 `{ events: [], cursor: <latestCursor> }`，MUST NOT 重放历史上残留的旧事件。
3. WHEN 宿主后续调用 `_host_events_poll` 并传入 `{ cursor, waitSeconds }` THEN System SHALL 调用 `POST /v1/events/poll`（传入 `after: Number(cursor)`、`timeoutMs: Math.min(waitSeconds * 1000, 25000)`、`limit: 50`），并将每条 `ClientEvent` 映射为 OutcomeGo `plugin` 事件：
   - `id`: `String(event.id)`（满足宿主 `1..150` 字符字符串 ID 约束）
   - `kind`: `"thread." + event.outcome`（如 `thread.completed`、`thread.failed`、`thread.interrupted`、`thread.needsInput`、`thread.timedOut`、`thread.unreadable`）
   - `resourceId`: `event.threadId`
   - `occurredAt`: `event.time`
   - `text`: 包含状态、`deepLink`、可选 `hostId`、`harnessId` 与 `note` 的可读摘要
4. WHEN CodexHost 返回 `CURSOR_EXPIRED`（携带 `details.oldestEventId`）THEN System SHALL 自动将游标重置为最新保留起点或基线，避免宿主事件轮询陷入永久报错死循环。

### 需求 5：活动视图、「需要我」队列与 Bot 归属折叠（`workTracking`）

**用户故事：** 作为同时使用 CodexHost 桌面/Web 与 OutcomeGo 的开发者，我希望 CodexHost 中进行中的会话自动显示在 OutcomeGo 活动视图，等待回答的问题自动进入「需要我」队列并在回答后自动清除，且 Bot 发起的委派会话自动折叠到所属请求/目标下，不产生重复噪音。

#### 验收标准

1. WHEN 宿主 `PluginWorkSyncer` 调用 `_host_work_scopes` THEN System SHALL 合并 `POST /v1/project/list` 与最近一次按追踪前缀（默认 `cwdPrefix: "/"`，或 `TRACKED_PATH_PREFIXES` 指定的多个前缀）从 `POST /v1/thread/list` 收集到的工作区路径，去重并应用 `EXCLUDED_WORKSPACES` 排除规则后返回 `{ workspaces: [{ workspaceId, name }] }`；即便 CodexHost 未配置 `host-inventory.json` 的 `projectRoots`，仍能正常产出活跃工作区。
2. WHEN 宿主调用 `_host_work_sessions` 并传入 `{ limit, offset }` THEN System SHALL 按追踪前缀以 `sort: "recency-desc"` 分页拉取 CodexHost `/v1/thread/list`（设置单次同步上限防止失控），合并去重后按 `offset`/`limit` 切片返回 `{ sessions, hasMore }`，每条会话包含：
   - `sessionId`: `threadId`
   - `workspaceId`: `cwd`
   - `title`: `title`（缺失时回退为带 harnessId 的可读标题）
   - `updatedAt`: `recencyAt ?? updatedAt ?? createdAt`
   - `status`: `creating` / `running` 映射为 `"running"`；`completed` / `failed` / `interrupted` 映射为 `"idle"`
   - `agentType`: `harnessId`
   - `isSubagent`: 当 `parentThreadId` 存在且不以 `"client:"` 开头时为 `true`，供 `workTracking.list.skipWhen` 自动过滤子代理会话
3. WHEN 宿主调用 `_host_work_questions` 并传入 `{ threadId }` THEN System SHALL 调用 `POST /v1/thread/read`（`view: "result"`）并把 `pendingQuestions` 映射为 `{ questions: pendingQuestions.map(q => ({ callId: q.interactionId, state: "open" })) }`；当问题已在 CodexHost 或由 Bot 回答后，返回空数组使宿主自动从「需要我」队列清除。
4. WHEN 宿主调用 `_host_work_history` 并传入 `{ threadId, limit }` THEN System SHALL 调用 `POST /v1/thread/read`（`view: "messages"`），按时间顺序展平 `turns[].messages[]` 为 `{ messages: [{ role: "user" | "assistant", text }] }` 并保留末尾最多 `limit` 条非空文本消息。
5. WHEN Bot 通过 `delegate_start` 创建线程 THEN System SHALL 借助 `workTracking.createdBy: { tool: "delegate_start", idPath: "threadId" }` 由宿主自动完成 Bot 归属判定与折叠。

### 需求 6：Bot 技能说明、插件文档与自动化验收

**用户故事：** 作为使用 Bot 编排 CodexHost 的用户，我希望 Bot 懂得如何正确选设备/项目/Harness、使用 worktree 隔离、订阅事件唤醒、安全回复问题和以附件交付产物文件，并且整套插件具备可靠的自动化测试覆盖。

#### 验收标准

1. WHEN 插件安装后 THEN System SHALL 提供三份分工清晰的 Skill：
   - `skills/codex-host/SKILL.md`（`agents: ["main", "executor"]`）：设备/仓库/Harness 发现、委派启动（推荐 `watch: true`）、事件订阅 routine 写法、worktree 策略、`thread_file_read` 产物解码交付规则与禁止盲目重放有副作用调用的规则。
   - `skills/codex-host-threads/SKILL.md`（`agents: ["main", "executor"]`）：查列表/进展/消息、`steer`/`interrupt`/`mailbox` 选择、回答 `pendingQuestions` 与取消任务。
   - `skills/codex-host-setup/SKILL.md`（`agents: ["main"]`）：创建 `codexhost client add` 令牌、配置 `CODEXHOST_BASE_URL`（含同机与跨机 Tailscale/SSH 隧道/反代说明）、排查 `UNAUTHORIZED`/`FORBIDDEN`/`127.0.0.1` 连通性与 `TRACKED_PATH_PREFIXES`。
2. WHEN 查阅 `packages/plugins/codex-host/README.md` THEN 文档 SHALL 准确说明配置方式、18 个 Bot 工具、事件唤醒机制、活动视图与「需要我」关系、网络前提及不改上游前提下的边界。
3. WHEN 运行插件单元测试与目录构建命令 THEN `bun run prepare:plugins`、`packages/plugins` 单元测试及针对 `codex-host` 的集成/协议测试 SHALL 全部通过。

### 需求 7：动态下发 Harness Logo

**用户故事：** 作为 OutcomeGo 用户，我希望会话标签显示 CodexHost 上报的真实 Harness Logo，新增或自定义 Harness 无需等待 OutcomeGo 内置图标。

用户已确认本需求可以修改本仓库宿主代码（仍不修改 `codex-host` 上游）。设计见 `design.md` §9，任务见 `tasks.md` 阶段 6。

#### 验收标准

1. WHEN 插件使用登录链接连接且 CodexHost 为某 Harness 提供图标 THEN 桌面端会话标签 SHALL 优先显示该图标，覆盖进行中、最近完成、折叠会话与「需要我」。
2. WHEN 图标缺失（含 `codex`、External Client 模式、图标目录请求失败、服务端重启后首次同步前）THEN System SHALL 回退到内置图标或通用图标，且会话同步不受影响。
3. WHEN 图标为单色矢量 THEN System SHALL 按当前文字颜色绘制，保证深浅主题下可见。
4. WHEN 插件返回非 base64 图片 Data URL 或超过大小上限的图标 THEN 服务端 SHALL 丢弃该图标。
5. WHEN 通用 `workTracking` 插件未声明 `list.agentIconsPath` THEN 行为 SHALL 与此前一致。

移动端本次不在范围内：Android 缺少 SVG 解码依赖，继续使用内置图标。

## 非功能需求

### 非功能需求 1：性能

1. WHEN `_host_work_sessions` 执行一次活动视图同步 THEN System SHALL 对每个追踪前缀限制最大翻页数与总抓取条数（如每前缀最多 3 页、单次合并上限 300 条），并在单次同步窗口内复用最近抓取快照避免 `offset=0/100/200` 重复全量扫描 CodexHost，确保整次同步在宿主 30 秒超时阈值内完成。
2. WHEN `_host_events_poll` 执行长轮询 THEN System SHALL 将等待时间上界收口在宿主 `LONG_POLL_TIMEOUT_MS`（30s）以内（不超过 25s），并在连接空闲返回时尊重 `waitSeconds` 避免热循环。

### 非功能需求 2：可靠性

1. WHEN CodexHost 暂时离线、重启或返回 5xx THEN System SHALL 向上层返回清晰错误而不导致 stdio connector 进程崩溃退出；CodexHost 恢复后下一次工具调用、事件长轮询与活动视图同步自动恢复。
2. WHEN `CODEXHOST_CLIENT_TOKEN` 为 `read` 作用域时 THEN System SHALL 允许所有只读工具、事件轮询与活动视图正常工作，并在写操作被拒绝时如实透传 `FORBIDDEN` 提示用户更换 `dispatch` 令牌。

### 非功能需求 3：可维护性

1. WHEN 需要扩展或调整 CodexHost 工具映射 THEN connector 代码 SHALL 按职责拆分为清晰模块（`client.ts`、`tools.ts`、`events-adapter.ts`、`work-adapter.ts`、`server.ts`），与 `packages/plugins/siyuan/connector/` 风格一致。
2. WHEN 代码构建与校验 THEN 全部新增文件 SHALL 仅位于 `packages/plugins/codex-host/`、`packages/plugins/src/translations.ts` 及测试目录，严禁引入 `apps/server` / `apps/computer` 专有分支（需求 7 只增加与插件无关的通用字段）。

## 成功定义

- `packages/plugins/codex-host/` 通过 `bun run prepare:plugins` 与 `validatePluginCatalog` 校验，生成有效的 `connector/server.mjs`。
- 18 个 Bot 工具 + 5 个 `hostOnly` 工具在模拟 CodexHost HTTP 服务的自动化测试中全部通过（覆盖正常路径、参数校验、长轮询基线/唤醒/`CURSOR_EXPIRED`、活动视图多前缀/排除/子代理过滤/待答问题清除/历史展平、Token 脱敏与错误透传）。
- 零修改 `codex-host` 上游代码；本仓库宿主代码仅有需求 7 的通用动态 Logo 改动。
