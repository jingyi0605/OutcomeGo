# 需求文档 - Pi Agent 集成 Google AI Ultra 订阅

状态：In Review

## 简介

Google 于 2026 年 12 月 9 日推出面向个人 **Google AI Ultra** 订阅用户的第三方 Coding Agent 试点计划（试点期至 2027 年 1 月 9 日），首批白名单工具包含 **Pi Agent**。Pi 官方已在 `@earendil-works/pi-ai@1.9.0` 和 `@earendil-works/pi-coding-agent@1.9.0` 中原生实现了 `google-ai-ultra` 订阅登录（Loopback OAuth + PKCE + DPoP）及 Google Interactions API（`:createPerUserQuota`）推理调用。

本项目（OutcomeGo）的 `apps/computer` 运行时底层直接运行 Pi Agent（当前版本锁定在 `0.84.3`）。为了支持用户直接通过内置 Pi Agent 登录并使用其 Google AI Ultra 订阅额度（`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`），同时保持与 Pi 官方实现的一致性、避免误导用户认为该能力是 OutcomeGo 官方直接与 Google 签约提供，需要：

1. 将内置 Pi Agent 运行时安全升级至 `1.9.0`，确保现有所有机器人功能与工具调用不受破坏；
2. 以完全透传 Pi Agent 现有逻辑的方式暴露 `google-ai-ultra` 登录与模型调用，不自行魔改 OAuth 协议或伪造客户端；
3. 在全部客户端（Desktop、CLI、iOS、Android）界面清晰声明：**Google AI Ultra 订阅登录与调用由内置 Pi Agent 提供，并非 OutcomeGo 提供**，并完整呈现 Google 要求的 Unpaid Services 条款提示。

## 术语表

- **System**：OutcomeGo 全栈系统，包括 `apps/computer`、`packages/contracts`、`apps/desktop`、`apps/cli`、`apps/ios`、`apps/android`。
- **Pi Agent**：本项目内嵌的官方代理运行时依赖 `@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent`。
- **Google AI Ultra 订阅提供商（`google-ai-ultra`）**：Pi Agent `1.9.0` 内置的订阅推理提供商，通过 Google OAuth（PKCE + DPoP）与 `google-interactions` 协议访问 Google AI Ultra 第三方月度配额池。
- **Pi 归属声明（`poweredBy: "pi"`）**：在契约层显式标明某推理提供商由内置 Pi Agent 提供的元数据标识，驱动所有客户端统一展示来源声明。
- **Unpaid Services 条款提示**：Google 品牌与试点规范要求在 OAuth 登录期间向用户展示的条款说明与链接（`https://ai.google.dev/gemini-api/terms#unpaid-services`）。

## 范围说明

### In Scope

- 将 `apps/computer` 的 `@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent` 从 `0.84.3` 升级至 `1.9.0`，完成全部破坏性变更适配与补丁迁移，保障现有机器人工具调用、会话管理、上下文压缩和已有提供商（Codex、Claude Code、OpenAI、Anthropic、OpenRouter、OpenCode Zen 及自定义端点）无回归。
- 在 `apps/computer` 中以完全原样复用 Pi Agent `ModelRuntime` 的方式暴露 `google-ai-ultra` 提供商，支持 OAuth 登录、DPoP Token 刷新、静态/远端模型目录加载、模型验证、端到端连通性测试（`POST /api/v0/server-settings/inference/test`）与 Bot 对话/工具调用推理。
- 在 `packages/contracts` 中扩展向后兼容的可选元数据字段（来源归属 `poweredBy` 与结构化登录提示 `notices`），并在 `apps/computer` 透传 Pi 的 `info` 通知与链接。
- 全端同步 UI 与文案（Desktop、CLI、iOS、Android）：支持选择、登录、断开与选用 `google-ai-ultra` 模型，并在提供商列表、引导页、模型设置与登录卡片中明确展示“由 Pi Agent 提供，并非 OutcomeGo”的来源声明及 Google Unpaid Services 条款链接。
- 支持 CLI / 本机登录检测复用已登录的 Pi 本地凭据（`~/.pi/agent/auth.json` 中的 `google-ai-ultra` 条目，含 `dpopKey`），保持与现有 Codex / Claude Code 本地凭据导入一致的体验。

### Out of Scope

- 不替 OutcomeGo 单独申请或替换 Google OAuth Client ID（完全使用 Pi Agent 1.9.0 自带逻辑，并在风险文档中明示该边界与试点有效期）。
- 不新增独立外部 Pi CLI 子进程或插件（如 `codex-host` 模式），保持内嵌 `ModelRuntime` / `AgentSession` 单一架构。
- 不接入 Google AI Ultra 计划以外的 Gemini 订阅形态（如 AI Pro、Workspace、Antigravity token 复用或非官方反代）。
- 不在本次 Spec 中新增基于 `google-ai-ultra` 的生图（Image Generation）适配（该提供商在 Pi `1.9.0` 中仅提供 Chat 模型）。

## 需求

### 需求 1：Pi Agent 运行时安全升级至 `1.9.0` 且不破坏现有机器人能力

**用户故事：** 作为 OutcomeGo 维护者与用户，我希望内置的 Pi Agent 运行时平滑升级至 `1.9.0`，以便获得原生的 Google AI Ultra 能力，同时保证现有机器人的工具调用、会话持久化和已有模型提供商完全正常。

#### 验收标准

1. WHEN 系统升级 `@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent` 至 `1.9.0` 并重做必要补丁 THEN System SHALL 通过 `apps/computer` 的 TypeScript 类型检查、构建与全量单元测试。
2. WHEN 机器人执行 `Read`、`Shell` 等内置工具或插件动态工具，或通过 `opencode` / `openai-codex` / `claude-code` 等现有提供商进行多轮工具调用 THEN System SHALL 正确读写 `TranscriptContext` 中的工具声明与系统提示词，不丢失工具定义或名称映射。
3. WHEN 机器人触发 `endTurnRequested` 提前结束本轮，或插件扩展监听 `before_agent_start` 处理用户消息与自定义触发消息 THEN System SHALL 按 `1.9.0` 新生命周期接口（`finishTurn` 与 `BeforeAgentStartEvent.messageType`）稳定执行，不出现未定义字段崩溃或多余轮次。
4. WHEN 会话发生上下文溢出自动压缩、连接复用释放（`preserveProviderResources`）或会话日志落盘（`fsyncSync`） THEN System SHALL 保持与升级前一致的可靠性行为。

### 需求 2：以完全 Pi Agent 原生形式暴露 `google-ai-ultra` 登录与模型目录

**用户故事：** 作为拥有个人 Google AI Ultra 订阅的用户，我希望在 OutcomeGo 中直接通过内置 Pi Agent 完成 Google OAuth 登录并拉取计划内模型列表，以便在本地或远程 Docker 电脑环境下零手动配置完成接入。

#### 验收标准

1. WHEN 用户查询服务端的推理提供商目录 THEN System SHALL 返回 `google-ai-ultra` 内置提供商，包含 `oauth`（`subscription: true`）认证方式、Gemini 图标标识（`gemini-color`）以及 `poweredBy: "pi"` 归属字段，且不篡改 Pi `ModelRuntime.create()` 默认注册的 provider 实现。
2. WHEN 用户发起 `google-ai-ultra` OAuth 登录 THEN System SHALL 直接调用 Pi Agent 的 `runtime.login("google-ai-ultra", "oauth", ...)`，通过 `127.0.0.1` 随机端口 `/oauth2callback` + PKCE + DPoP 完成授权，并在远程 `computer` 容器场景下支持 Desktop/iOS 自动回调捕获与手动粘贴重定向 URL 完成登录。
3. WHEN Pi Agent 在登录期间发出 `info` 通知（包含 Google Unpaid Services 条款文案与链接） THEN System SHALL 通过认证会话视图完整透传该提示文本与可点击链接，不丢弃链接信息。
4. WHEN `google-ai-ultra` 完成认证并加载模型目录 THEN System SHALL 直接返回 Pi Agent 内置/远端目录提供的计划内模型（`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`），而不会向 `/v1beta/models` 发起无效或越界的模型探测请求。
5. WHEN 用户已在本机 Pi CLI 登录过 `google-ai-ultra`（`~/.pi/agent/auth.json`）且使用 OutcomeGo CLI 连接 THEN System SHALL 识别该本地凭据（校验 `access`、`refresh` 与合法 `dpopKey`）并支持一键导入到 OutcomeGo 服务端。

### 需求 3：基于 `google-interactions` 的推理调用、思考档位与错误处理

**用户故事：** 作为 OutcomeGo 用户，我希望选择 `google-ai-ultra` 下的 Gemini 4 / Gemini 3.5 模型作为全局、角色或机器人模型，并在对话、多模态看图和工具调用中稳定运行，同时在额度用尽或无资格时看到清晰的中文/英文错误提示。

#### 验收标准

1. WHEN 用户将默认模型或机器人/角色模型设置为 `google-ai-ultra/<modelId>` 并执行连通性测试或正常对话 THEN System SHALL 通过 Pi Agent 的 `google-interactions` 协议完成流式文本、思考摘要、图片输入与多轮工具调用（含 `Read`/`Shell` 线协议映射与 signed thought replay）。
2. WHEN 所选 `google-ai-ultra` 模型不支持关闭思考（`thinkingLevelMap.off === null`，如 Gemini 4 系列） THEN System SHALL 仅向用户展示模型真实支持的推理档位（如 `low`、`medium`、`high`、`xhigh`），并在配置校验（`verify`）与运行期通过 `clampThinkingLevel` 保证不发送非法档位。
3. WHEN Token 即将过期或遭遇 `use_dpop_nonce` / 时钟偏差 THEN System SHALL 由 Pi Agent 自动使用本地持久化的 `dpopKey` 完成刷新，无需用户重新登录。
4. WHEN Google 返回 401/402/403（非 Ultra 订阅、权限撤销或客户端被停用）或 429（月度第三方限额用尽 vs 每分钟限流） THEN System SHALL 保留 Pi Agent 的错误分类与不可重试标记（月度限额/无资格立即失败并透传清晰提示，每分钟限流正常退避重试）。

### 需求 4：全端界面明确声明“由 Pi Agent 提供，并非 OutcomeGo”

**用户故事：** 作为 Desktop、CLI、iOS 或 Android 用户，我希望在浏览、引导选择、连接登录与查看 `google-ai-ultra` 提供商时，清楚看到该功能由内置 Pi Agent 提供、并非 OutcomeGo 官方服务，并能直接查看 Google Unpaid Services 条款说明。

#### 验收标准

1. WHEN 用户在 Desktop 的“设置 → 模型”、首次引导页（Onboarding）或模型选择器中查看或连接 `google-ai-ultra` THEN System SHALL 显示清晰的来源标识与说明（例如“Google AI Ultra（由 Pi Agent 提供）”及说明文案“此订阅登录与模型调用由内置 Pi Agent 提供，并非 OutcomeGo 官方服务”），并在登录面板中展示可点击的 Google Unpaid Services 条款链接。
2. WHEN 用户在 CLI（`outcomego model`、`outcomego provider list/login`）查看或连接 `google-ai-ultra` THEN System SHALL 在提供商描述、登录页眉与连接提示中明确标注由 Pi Agent 提供而非 OutcomeGo，并输出条款链接。
3. WHEN 用户在 iOS 与 Android 的引导页、模型设置与提供商登录界面查看或连接 `google-ai-ultra` THEN System SHALL 基于服务端返回的 `poweredBy` 与 `notices` 字段展示一致的“由 Pi Agent 提供，并非 OutcomeGo”声明及条款提示链接，且不破坏旧版服务端的向后兼容性。
4. WHEN 执行项目国际化检查脚本（`bun run check:i18n`）与架构检查脚本（`bun run check:architecture`） THEN System SHALL 全部通过，所有新增中英文文案完整对齐。

## 非功能需求

### 非功能需求 1：性能与资源控制

1. WHEN 拉取包含 `google-ai-ultra` 在内的提供商目录 THEN System SHALL 直接复用 Pi 内存/本地缓存模型目录，不增加额外的阻塞网络往返（`catalog()` 仍受既有 8 秒超时约束）。
2. WHEN 进行流式推理或工具调用 THEN System SHALL 保持既有首字超时保护（`streamDeadlines`）与空转超时保护，不因协议差异导致连接泄漏。

### 非功能需求 2：可靠性与向后兼容

1. WHEN 旧版客户端连接新版服务端，或新版客户端连接旧版服务端 THEN System SHALL 因新增契约字段（`poweredBy`、`notices`）全部为可选字段而无反序列化失败。
2. WHEN 远程 `computer` 容器处于另一台主机（如 Unraid Docker）且浏览器运行在用户本机 THEN System SHALL 通过既有 Desktop/iOS loopback 捕获或手动粘贴回调 URL 顺利完成 Google OAuth 登录。

### 非功能需求 3：可维护性与合规透明

1. WHEN 后续 Pi Agent 发布新版本更新 `google-ai-ultra` 模型列表或协议修复 THEN System SHALL 无需在 OutcomeGo 侧重复维护模型硬编码或 DPoP 协议代码，仅升级 Pi 依赖即可继承更新。
2. WHEN Google 试点计划到期或上游 Pi 调整 `google-ai-ultra` 可用性 THEN System SHALL 优雅降级（透传 Pi 的不可用提示，不影响其他已配置提供商）。

## 成功定义

- `apps/computer` 成功升级至 `@earendil-works/pi-ai@1.9.0` 与 `@earendil-works/pi-coding-agent@1.9.0`，全量 `typecheck`、单元测试及核心工具调用回归测试 100% 通过。
- 在真实或模拟 Google AI Ultra 认证会话下，完整跑通“查看提供商与 Pi 归属声明 → 发起 OAuth 登录（含 Unpaid Services 条款展示与 loopback/手动回调） → 加载 4 个计划模型 → 选中并校验推理档位 → 发起流式对话与工具调用”主链路。
- Desktop、CLI、iOS、Android 全部完成 UI 适配、Pi 来源声明与多语言校验（`bun run check:i18n`、`bun run check:architecture`）。
