# 任务清单 - CodexHost 插件集成（人话版）

状态：Done

## 这份文档是干什么的

这份任务清单用来按顺序落地 `packages/plugins/codex-host/` 插件，每一步都明确要改的文件、边界和验证方式，确保不改 `codex-host` 上游代码、也不改 OutcomeGo 宿主服务代码。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住
- `IN_REVIEW`：已经有结果，等复核
- `DONE`：已经完成，并且已经回写状态
- `CANCELLED`：取消，不做了，但要写原因

规则：

- 只有 `状态：DONE` 的任务才能勾选成 `[x]`
- `BLOCKED` 必须写清楚卡在哪里
- `CANCELLED` 必须写清楚为什么不做
- 每做完一个任务，必须立刻更新这里

---

## 阶段 1：搭好插件骨架与 CodexHost HTTP 客户端

- [x] 1.1 创建插件目录基础结构与 HTTP 客户端（`client.ts`、`thread-ref.ts`）
  - 状态：DONE
  - 这一步到底做什么：新建 `packages/plugins/codex-host/connector/client.ts` 与 `thread-ref.ts`，实现环境变量读取、Base URL 归一化（自动去尾随 `/` 和 `/mcp`）、网络安全校验（仅允许本机/私有网段/Tailscale 走 HTTP，公网强制 HTTPS、禁止嵌入凭据）、Bearer 鉴权请求、超时与 `AbortSignal` 处理、CodexHost 错误透传与 Token 脱敏，以及 `thread` 引用（原始 ID / `codex://threads/<id>` / `thread://<id>?hostId=...`）解析。
  - 做完你能看到什么：有了一个独立的 CodexHost HTTP 客户端模块，配好配套单元测试并且全部跑绿。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 2、需求 3（验收 3.2）
    - `design.md` §2.2「模块职责」、§5「错误处理」
    - `packages/plugins/siyuan/connector/client.ts`（参考同款风格）
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/client.ts`
    - `packages/plugins/codex-host/connector/thread-ref.ts`
    - `packages/plugins/codex-host/connector/test/client.test.ts`
  - 这一步先不做什么：先不写 MCP Server、不写 18 个工具、不写事件或活动视图适配。
  - 怎么算完成：
    1. `http://127.0.0.1:4398/mcp/` 等地址能归一化为 `http://127.0.0.1:4398`
    2. 非法协议、嵌入凭据、公网明文 HTTP 均被拒绝
    3. 错误格式化结果中完全不出现 `CODEXHOST_CLIENT_TOKEN` 明文
    4. 三种 `thread` 引用格式解析及 `hostId` 冲突检测准确无误
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/client.test.ts`
  - 对应需求：`requirements.md` 需求 2 / 验收 2.1–2.4、需求 3 / 验收 3.2
  - 对应设计：`design.md` §2.2、§5.1–§5.3、§6.3

- [x] 1.2 编写插件图标、上游溯源与基础清单（`plugin.json`、`upstream.json`、`assets/`）
  - 状态：DONE
  - 这一步到底做什么：创建 `plugin.json`（含 `CODEXHOST_BASE_URL`、`CODEXHOST_CLIENT_TOKEN`、`TRACKED_PATH_PREFIXES`、`EXCLUDED_WORKSPACES` 四个字段，`stdio` 连接声明、`events.longPoll: true` 和完整 `workTracking` 声明）、`upstream.json` 以及 `assets/icon.png` 与 `assets/SOURCES.md`。
  - 做完你能看到什么：插件元数据、配置项和宿主联动声明已经定型，后续代码直接按这份清单对齐。
  - 先依赖什么：无（可与 1.1 并行）
  - 开始前先看：
    - `requirements.md` 需求 1、需求 4、需求 5
    - `design.md` §3.2.1「插件配置字段」、§3.2.2「活动视图 `workTracking` 声明结构」
    - `packages/plugins/siyuan/plugin.json`、`packages/plugins/dsh-web/plugin.json`
  - 主要改哪里：
    - `packages/plugins/codex-host/plugin.json`
    - `packages/plugins/codex-host/upstream.json`
    - `packages/plugins/codex-host/assets/icon.png`
    - `packages/plugins/codex-host/assets/SOURCES.md`
  - 这一步先不做什么：暂不运行最终目录构建（等 `connector/server.ts` 与 `skills/` 补齐后再整体跑 `prepare:plugins`）。
  - 怎么算完成：
    1. `plugin.json` 字段与 `design.md` §3.2 完全一致（`events` 含 `longPoll: true` 且无 `intervalSeconds`）
    2. 图标资源合规且来源已在 `assets/SOURCES.md` 记录
  - 怎么验证：
    - 人工对照 `packages/plugin-sdk/src/manifest.ts` 规则走查 `plugin.json`
  - 对应需求：`requirements.md` 需求 1 / 验收 1.2–1.3、需求 4 / 验收 4.1、需求 5 / 验收 5.5
  - 对应设计：`design.md` §3.2.1、§3.2.2

### 阶段检查

- [x] 1.3 阶段 1 检查点
  - 状态：DONE
  - 这一步到底做什么：确认基础 HTTP 客户端、引用解析和清单结构都已站稳，无配置或安全边界遗漏。
  - 做完你能看到什么：基础测试全部通过，可放心进入工具与适配层开发。
  - 先依赖什么：1.1、1.2
  - 开始前先看：
    - `requirements.md` 需求 1、需求 2
    - `design.md` §3.2、§5
  - 主要改哪里：本阶段相关文件
  - 这一步先不做什么：不提前写 Skill 或集成测试。
  - 怎么算完成：
    1. `client.test.ts` 全部通过
    2. `plugin.json` 字段命名与环境变量一一对应
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/client.test.ts`
  - 对应需求：`requirements.md` 需求 1、需求 2
  - 对应设计：`design.md` §2.2、§3.2、§5

---

## 阶段 2：实现 18 个面向 Bot 的 CodexHost 工具

- [x] 2.1 实现 18 个外部客户端工具定义与参数校验（`tools.ts`）
  - 状态：DONE
  - 这一步到底做什么：新建 `connector/tools.ts`，按 CodexHost 原生契约定义 18 个面向 Bot 的工具（`host_list`、`host_info`、`project_list`、`harness_list`、`harness_inspect`、`delegate_start`、`thread_list`、`thread_read`、`thread_wait`、`thread_send`、`thread_answer`、`thread_cancel`、`thread_file_read`、`thread_export`、`thread_watch`、`thread_unwatch`、`thread_watches`、`events_poll`），包含完整 JSON Schema、`annotations`（只读/破坏性提示）、跨字段互斥校验和 `/v1/*` 请求体映射。
  - 做完你能看到什么：所有 18 个 Bot 工具都能通过本地参数校验并正确映射到 CodexHost HTTP 接口。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 3
    - `design.md` §3.3.1「18 个面向 Bot 的工具与 CodexHost HTTP 路由映射」
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/tools.ts`
    - `packages/plugins/codex-host/connector/test/tools.test.ts`
  - 这一步先不做什么：先不写 `_host_*` 宿主适配工具。
  - 怎么算完成：
    1. 18 个工具全部实现，Schema 与互斥校验（`steer`/`interrupt`/`mailbox`、`watch: false` + `watchTimeoutMs`、`base` 无 `worktree` 等）覆盖完整
    2. `delegate_start` 原样返回顶层 `threadId`
    3. 单元测试覆盖全部 18 个工具的路由和关键错误路径
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/tools.test.ts`
  - 对应需求：`requirements.md` 需求 3 / 验收 3.1–3.4
  - 对应设计：`design.md` §3.3.1、§6.1

### 阶段检查

- [x] 2.2 阶段 2 检查点
  - 状态：DONE
  - 这一步到底做什么：走查 18 个工具的名称、参数名、默认值与 CodexHost `external-client-mcp.ts` 是否一致。
  - 做完你能看到什么：Bot 侧全部工具能力已经完备并通过单元测试。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 3
    - `design.md` §3.3.1
  - 主要改哪里：本阶段相关文件
  - 这一步先不做什么：不扩新工具。
  - 怎么算完成：
    1. `tools.test.ts` 全部通过
    2. 无遗漏或拼写偏差的路由与字段名
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/`
  - 对应需求：`requirements.md` 需求 3
  - 对应设计：`design.md` §3.3.1

---

## 阶段 3：实现宿主事件长轮询与活动视图/「需要我」适配层

- [x] 3.1 实现长轮询事件适配工具 `_host_events_poll`（`events-adapter.ts`）
  - 状态：DONE
  - 这一步到底做什么：新建 `connector/events-adapter.ts`，实现标记 `_meta: { "outcomego/hostOnly": true }` 的 `_host_events_poll` 工具：首次 `cursor == null` 建立最新基线游标不重放旧事件；后续按 `{ after, timeoutMs, limit }` 长轮询 `/v1/events/poll` 并将 `ClientEvent` 映射为 OutcomeGo `plugin` 事件；处理 `CURSOR_EXPIRED` 自动恢复。
  - 做完你能看到什么：OutcomeGo 的 `PluginEventPoller` 可以通过长轮询秒级收到 CodexHost 的 `thread.completed`/`thread.failed`/`thread.needsInput` 等事件并唤醒 Bot。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 4、非功能需求 1（验收 1.2）
    - `design.md` §2.3.1、§3.2.3、§3.3.2（第 1 项）、§6.2
    - `apps/server/src/services/plugin/events.ts`
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/events-adapter.ts`
    - `packages/plugins/codex-host/connector/test/events-adapter.test.ts`
  - 这一步先不做什么：不写 `workTracking` 适配工具。
  - 怎么算完成：
    1. 首次 `cursor: null` 返回 `events: []` 且游标推进到最新事件
    2. 每条映射事件的 `id` 为字符串、`kind` 为 `thread.<outcome>`、`resourceId` 为 `threadId`
    3. `waitSeconds` 被安全限制在 `<= 25s`
    4. `CURSOR_EXPIRED` 场景能自动恢复不抛死循环错误
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/events-adapter.test.ts`
  - 对应需求：`requirements.md` 需求 4 / 验收 4.1–4.4、非功能需求 1
  - 对应设计：`design.md` §2.3.1、§3.2.3、§3.3.2、§6.2

- [x] 3.2 实现活动视图与「需要我」适配工具（`work-adapter.ts`）
  - 状态：DONE
  - 这一步到底做什么：新建 `connector/work-adapter.ts`，实现 4 个标记 `_meta: { "outcomego/hostOnly": true }` 的工具（`_host_work_scopes`、`_host_work_sessions`、`_host_work_questions`、`_host_work_history`），支持默认 `cwdPrefix: "/"`、多 `TRACKED_PATH_PREFIXES`、精准 `EXCLUDED_WORKSPACES`、单轮快照缓存、`nextCursor` 到 `offset`/`limit`/`hasMore` 转换、子代理标记、`pendingQuestions` 映射与多 Turn 历史展平。
  - 做完你能看到什么：OutcomeGo 的 `PluginWorkSyncer` 能稳定拉取 CodexHost 工作区、会话、待答问题和历史摘要，即便 CodexHost 未配置 `projectRoots` 也能正常同步。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 5、非功能需求 1（验收 1.1）
    - `design.md` §2.3.2、§3.2.2、§3.3.2（第 2–5 项）、§4.2、§6.4
    - `apps/server/src/services/plugin/work-sync.ts`、`apps/server/src/services/plugin/work-mapping.ts`
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/work-adapter.ts`
    - `packages/plugins/codex-host/connector/test/work-adapter.test.ts`
  - 这一步先不做什么：暂不组装 `server.ts`。
  - 怎么算完成：
    1. `project_list` 返回空时仍能从 `thread_list` 汇总有效工作区
    2. `TRACKED_PATH_PREFIXES` 与 `EXCLUDED_WORKSPACES`（含带空格路径）过滤正确
    3. 翻页上限、去重排序、快照复用与 `isSubagent` 识别全部有测试覆盖
    4. `_host_work_questions` 与 `_host_work_history` 输出严格匹配 `parseWorkQuestions` / `parseWorkHistory` 契约
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/work-adapter.test.ts`
  - 对应需求：`requirements.md` 需求 5 / 验收 5.1–5.5、非功能需求 1
  - 对应设计：`design.md` §2.3.2、§3.2.2、§3.3.2、§4.2、§6.4

- [x] 3.3 组装 Stdio MCP Server 入口（`server.ts`）
  - 状态：DONE
  - 这一步到底做什么：新建 `connector/server.ts`，合并 18 个 Bot 工具与 5 个 `hostOnly` 工具，接入 `@outcomego/plugin-sdk/json-schema` 的 `createToolValidator` 做统一入参校验，透传 `_meta` 和 `annotations`，并导出 `createCodexHostServer` 与 `if (import.meta.main)` 启动入口。
  - 做完你能看到什么：完整的 stdio MCP connector 已经可独立启动和被 `generate.ts` 打包为 `connector/server.mjs`。
  - 先依赖什么：2.1、3.1、3.2
  - 开始前先看：
    - `design.md` §2.1、§3.1、§6.1
    - `packages/plugins/siyuan/connector/server.ts`
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/server.ts`
  - 这一步先不做什么：不修改 `apps/server` 或 `apps/computer`。
  - 怎么算完成：
    1. `ListTools` 返回全部 23 个工具，其中 5 个 `_host_*` 带 `_meta: { "outcomego/hostOnly": true }`
    2. `CallTool` 统一校验入参、脱敏错误、传递 `AbortSignal`
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/`
  - 对应需求：`requirements.md` 需求 1 / 验收 1.4、需求 2、需求 3、需求 4、需求 5
  - 对应设计：`design.md` §2.1、§3.1、§5.2、§6.1

### 阶段检查

- [x] 3.4 阶段 3 检查点
  - 状态：DONE
  - 这一步到底做什么：验证全部 connector 模块单元测试均通过，检查事件与活动视图适配是否完全对齐宿主解析函数。
  - 做完你能看到什么：connector 代码主链路完整闭环。
  - 先依赖什么：3.3
  - 开始前先看：
    - `requirements.md` 需求 4、需求 5
    - `design.md` §6.1–§6.4
  - 主要改哪里：本阶段相关文件
  - 这一步先不做什么：暂不写文档与 Skills。
  - 怎么算完成：
    1. `connector/test/` 全部单测通过
    2. 无 TypeScript 类型错误
  - 怎么验证：
    - `bun test packages/plugins/codex-host/connector/test/`
  - 对应需求：`requirements.md` 需求 2–5
  - 对应设计：`design.md` §3、§4、§5、§6

---

## 阶段 4：编写 Skills、中文化、文档、目录注册与全量验收

- [x] 4.1 编写 3 份 Bot Skills、插件 README 与中文翻译
  - 状态：DONE
  - 这一步到底做什么：编写 `skills/codex-host/SKILL.md`、`skills/codex-host-threads/SKILL.md`、`skills/codex-host-setup/SKILL.md`、`packages/plugins/codex-host/README.md`、`locales/zh-CN.json`，并在 `packages/plugins/src/translations.ts` 注册 `"codex-host"`。
  - 做完你能看到什么：Bot 具备清晰的 CodexHost 使用与排障规范，用户在中文界面下看到完整本地化文案。
  - 先依赖什么：3.4
  - 开始前先看：
    - `requirements.md` 需求 1（验收 1.3）、需求 6（验收 6.1–6.2）
    - `packages/plugins/t3-code/skills/`、`packages/plugins/dsh-web/skills/dsh-web/SKILL.md`、`packages/plugins/siyuan/locales/zh-CN.json`
  - 主要改哪里：
    - `packages/plugins/codex-host/skills/codex-host/SKILL.md`
    - `packages/plugins/codex-host/skills/codex-host-threads/SKILL.md`
    - `packages/plugins/codex-host/skills/codex-host-setup/SKILL.md`
    - `packages/plugins/codex-host/README.md`
    - `packages/plugins/codex-host/locales/zh-CN.json`
    - `packages/plugins/src/translations.ts`
  - 这一步先不做什么：不在文档中写入真实 Token 或内网私密地址。
  - 怎么算完成：
    1. 3 份 Skill 覆盖设备/项目/Harness 发现、委派、事件订阅 routine 写法、`steer`/`interrupt`/`mailbox`、`thread_answer`、`thread_file_read` 产物解码交付及 `127.0.0.1`/反代排障
    2. `locales/zh-CN.json` 覆盖 `plugin.json` 所有可翻译文案并在 `translations.ts` 注册
  - 怎么验证：
    - `bun run prepare:plugins`
  - 对应需求：`requirements.md` 需求 1 / 验收 1.3、需求 6 / 验收 6.1–6.2
  - 对应设计：`design.md` §2.2

- [x] 4.2 编写插件目录与端到端 Mock 集成测试（`packages/plugins/test/codex-host.test.ts`）
  - 状态：DONE
  - 这一步到底做什么：新增 `packages/plugins/test/codex-host.test.ts`，校验 `codex-host` 在 `registry.json` 中的清单、翻译、打包产物 `connector/server.mjs`，并通过本地 Mock CodexHost HTTP Server 跑通 `StdioServerTransport` 进程级别的：工具发现与 `hostOnly` 过滤、委派调用、事件长轮询基线/唤醒/过期恢复、活动视图工作区/会话/待答问题/历史同步，以及宿主解析函数（`parseWorkScope`/`parseWorkList`/`parseWorkQuestions`/`parseWorkHistory`/`parsePollResult`）兼容性验证。
  - 做完你能看到什么：不仅单测通过，连打包后的真实 `connector/server.mjs` 与宿主解析契约也得到端到端验证。
  - 先依赖什么：4.1
  - 开始前先看：
    - `requirements.md` 需求 1–6
    - `design.md` §7.2「集成测试」、§7.4「验证映射」
    - `packages/plugins/test/siyuan.test.ts` 或 `packages/plugins/test/dsh-web.test.ts`
  - 主要改哪里：
    - `packages/plugins/test/codex-host.test.ts`
  - 这一步先不做什么：不改动无关插件测试，也不在测试中访问外部公网。
  - 怎么算完成：
    1. `bun run prepare:plugins` 成功打包并校验通过
    2. `packages/plugins/test/codex-host.test.ts` 与全部 `packages/plugins` 测试通过
    3. `packages/plugins` typecheck 通过
  - 怎么验证：
    - `bun run prepare:plugins`
    - `cd packages/plugins && bun run typecheck && bun test`
  - 对应需求：`requirements.md` 需求 1–6、非功能需求 1–3
  - 对应设计：`design.md` §7.2、§7.4

### 最终检查

- [x] 4.3 最终检查点与 Spec 状态回写
  - 状态：DONE
  - 这一步到底做什么：逐项核对 `requirements.md`、`design.md`、`tasks.md` 追踪完整性，运行全量相关测试与 `git status`/`git diff` 确认未越界修改 `apps/server` / `apps/computer` / `packages/plugin-sdk`，并回写本 Spec 状态与验收记录到 `docs/`。
  - 做完你能看到什么：一份已验收、可复现、文档与代码完全一致的 CodexHost 插件交付物。
  - 先依赖什么：4.2
  - 开始前先看：
    - `requirements.md`
    - `design.md`
    - `tasks.md`
  - 主要改哪里：
    - `specs/005.9-CodexHost插件集成/README.md`
    - `specs/005.9-CodexHost插件集成/tasks.md`
    - `specs/005.9-CodexHost插件集成/docs/`（验收记录）
  - 这一步先不做什么：不再追加新需求；若需部署到远端 Debug Computer，另行向用户确认后再按 `AGENTS.md` 执行同步与重建。
  - 怎么算完成：
    1. 所有前置任务均为 `DONE` 且勾选 `[x]`
    2. `bun run prepare:plugins`、`packages/plugins` typecheck 与全量测试通过
    3. `git status` 确认改动严格限定在 `packages/plugins/` 与 `specs/005.9-CodexHost插件集成/`
  - 怎么验证：
    - `bun run prepare:plugins && bun --cwd packages/plugins run typecheck && bun --cwd packages/plugins test`
    - `git status --short`
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` 全文

---

## 阶段 5：对齐最新 `codex-host@3fde9f5` 源码（登录链接直连与全协议升级）

- [x] 5.1 升级 `client.ts` 为双模客户端（登录链接解析 + Remote Web / External Client 自动识别）
  - 状态：DONE
  - 这一步到底做什么：支持 `CODEXHOST_LOGIN_LINK`（`<origin>/#token=<token>`，严格脱敏）首选接入 `remote-web` 模式，同时保留 `CODEXHOST_BASE_URL` + `CODEXHOST_CLIENT_TOKEN`（`chc_...` 自动走 `external-client`）；封装 `get`、`post`、`peerDelegation`、`chRpc`、`workspaceFilesRpc`、`downloadBinary`、`openEventStream` 等双模传输原语。
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/client.ts`
    - `packages/plugins/codex-host/connector/test/client.test.ts`
  - 怎么验证：`bun test packages/plugins/codex-host/connector/test/client.test.ts`

- [x] 5.2 修复 6 处协议漂移并补齐最新工具集与双模适配层（26 Bot 工具 + 5 宿主工具）
  - 状态：DONE
  - 这一步到底做什么：修复 `delegate_start.worktree`（`string` 分支名）、`roleSlug`/`refs`、`thread_read`/`thread_wait`（`from`/`to` 闭区间分页）、`thread_list`（`client`/`ref`）、`thread_unwatch` 与各数值上限；新增 8 个工具（`group_list`、`group_read`、`group_post`、`group_memory_read`、`group_memory_update`、`role_list`、`workspace_files_list`、`workspace_file_read`）；升级 `events-adapter.ts` 支持消费 `GET /api/ch/v1/events` NDJSON 流；升级 `work-adapter.ts` 支持 `GET /api/peer/v1/manifest` 与 `POST /api/peer/v1/delegation`。
  - 主要改哪里：
    - `packages/plugins/codex-host/connector/tools.ts`
    - `packages/plugins/codex-host/connector/events-adapter.ts`
    - `packages/plugins/codex-host/connector/work-adapter.ts`
    - `packages/plugins/codex-host/connector/server.ts`
    - `packages/plugins/codex-host/connector/test/*.test.ts`
  - 怎么验证：`bun test packages/plugins/codex-host/connector/test/`

- [x] 5.3 同步 `plugin.json`、`locales/zh-CN.json`、`README.md`、`upstream.json` 与 3 份 Skills
  - 状态：DONE
  - 这一步到底做什么：在 `plugin.json` 中置顶 `CODEXHOST_LOGIN_LINK`（`secret: true`），并将传统 `CODEXHOST_BASE_URL` / `CODEXHOST_CLIENT_TOKEN` 调整为可选兼容字段，版本号升级至 `0.2.0`；同步中英文文案与三份 Skills 文档（覆盖登录链接直连、加密中转、群聊、角色与工作区文件读取）。
  - 主要改哪里：
    - `packages/plugins/codex-host/plugin.json`
    - `packages/plugins/codex-host/upstream.json`
    - `packages/plugins/codex-host/locales/zh-CN.json`
    - `packages/plugins/codex-host/README.md`
    - `packages/plugins/codex-host/skills/*/SKILL.md`
  - 怎么验证：`bun run prepare:plugins`

- [x] 5.4 端到端双模集成测试、全量验收与 Spec 状态收口
  - 状态：DONE
  - 这一步到底做什么：在 `packages/plugins/test/codex-host.test.ts` 中覆盖 Remote Web 登录链接模式（含 Mock `/api/peer/v1/manifest`、`/api/peer/v1/delegation`、`/api/peer/v1/workspace-files/*`、`/api/ch/v1/rpc`、`/api/ch/v1/events` NDJSON 流）与 External Client 模式双通道真实 `server.mjs` stdio 端到端测试及宿主解析兼容性验证；运行 `prepare:plugins`、`typecheck`、全量测试并回写验收记录。
  - 主要改哪里：
    - `packages/plugins/test/codex-host.test.ts`
    - `specs/005.9-CodexHost插件集成/README.md`
    - `specs/005.9-CodexHost插件集成/tasks.md`
    - `specs/005.9-CodexHost插件集成/docs/20261208-验收结果.md`
  - 怎么验证：`bun run prepare:plugins && (cd packages/plugins && bun run typecheck && bun test)`

---

## 阶段 6：动态下发 Harness Logo

- [x] 6.1 打通 CodexHost 图标到桌面端会话标签（插件版本 `0.3.0`）
  - 状态：DONE
  - 这一步到底做什么：增加可选清单字段 `workTracking.list.agentIconsPath` 与协议字段 `agentIcons`，连接器返回图标，服务端校验缓存，桌面端优先渲染。
  - 主要改哪里：
    - `packages/plugin-sdk/src/{types,manifest}.ts`、`packages/contracts/src/task-overview.ts`
    - `apps/server/src/services/plugin/work-{mapping,sync,read-model}.ts`、`apps/server/src/services/activity-service.ts`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/`
    - `packages/plugins/codex-host/{plugin.json,README.md,connector/}`
  - 这一步先不做什么：不改移动端，不改 `codex-host` 上游，不新增数据库列。
  - 怎么验证：`design.md` §9.4；数据库测试用 `bash scripts/test-db.sh`。
  - 对应需求：`requirements.md` 需求 7
  - 对应设计：`design.md` §9
