# 设计文档 - Pi Agent 集成 Google AI Ultra 订阅

状态：In Review

## 1. 概述

### 1.1 目标

- 将 `apps/computer` 内嵌的 `@earendil-works/pi-ai` 和 `@earendil-works/pi-coding-agent` 从 `0.84.3` 安全升级至 `1.9.0`，完整适配其间的破坏性变更并迁移本地补丁，确保现有机器人工具调用与会话机制零回归。
- 原样透传 Pi Agent `1.9.0` 内置的 `google-ai-ultra` 订阅提供商（PKCE + DPoP OAuth、`google-interactions` 流式协议、错误分类与模型目录），不在 OutcomeGo 侧重写或分叉其认证/推理实现。
- 通过契约层轻量元数据（`poweredBy` 与 `notices`）驱动全端（Desktop、CLI、iOS、Android）统一呈现“由 Pi Agent 提供，并非 OutcomeGo”的来源声明以及 Google Unpaid Services 条款链接。

### 1.2 覆盖需求

- `requirements.md` 需求 1（Pi `1.9.0` 升级与零回归保障）
- `requirements.md` 需求 2（原生透传 `google-ai-ultra` 登录、模型目录与本机 Pi 凭据导入）
- `requirements.md` 需求 3（`google-interactions` 推理、思考档位与错误分类）
- `requirements.md` 需求 4（全端“由 Pi Agent 提供”明确声明与条款展示）

### 1.3 技术约束

- 运行时引擎：`apps/computer`（Bun + TypeScript + `@earendil-works/pi-ai@1.9.0` + `@earendil-works/pi-coding-agent@1.9.0`），通常运行在远程 Linux Docker 容器中。
- 共享契约：`packages/contracts`（TypeScript，需通过 `scripts/check/contract-enum-parity.ts` 与架构边界校验）。
- 服务端代理：`apps/server` 透明转发 `/api/v0/inference-providers/*` 与 `/api/v0/server-settings/*`，不硬编码提供商列表。
- 客户端栈：
  - Desktop：Electron + React + TypeScript + i18n catalog（`apps/desktop`）
  - CLI：Bun + TypeScript 终端交互 UI + CLI i18n catalog（`apps/cli`）
  - iOS：Swift / SwiftUI（`apps/ios`）
  - Android：Kotlin / Jetpack Compose（`apps/android`）
- 外部依赖：Google OAuth 2.0（`accounts.google.com` / `oauth2.googleapis.com`，PKCE + RFC 9449 DPoP）、Google Interactions API（`https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota`）。

### 1.4 Pi `0.84.3 → 1.9.0` 升级影响审计（回答“是否有必要升级及是否影响机器人调用”）

#### 为什么必须整体升级至 `1.9.0`

1. `google-ai-ultra` 是 `@earendil-works/pi-ai` 和 `@earendil-works/pi-coding-agent` 在 `2026-12-09` 发布的 **`1.9.0`**（PR `#12614`）才首次引入的功能，更早版本不包含该 provider 与 `google-interactions` 协议。
2. `@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent` 在 Pi monorepo 中同步发版，共享 `TranscriptContext`、OAuth `callback-server`、`identity` 等内部契约，无法混用 `pi-ai@1.9.0` 与 `pi-coding-agent@0.84.3`。
3. 若在 `0.84.3` 上自行抄录十几份实现文件，实质上是 OutcomeGo 自行实现而非“以 Pi Agent 形式运行”，且会丧失后续跟随上游 Pi 自动同步模型和修复的能力。

#### 破坏性变更逐项排查与精确适配表

经审计 `CHANGELOG.md` 中 `0.84.4` 至 `1.9.0` 的全部 10 个含 `Breaking Changes` 的版本，并与 `apps/computer/src` 交叉检索，本仓库仅命中以下 **5 处精确影响点**（其余变更如 `getShellConfig`、`openrouter-images`、`SessionManager.open` 无 `sessionDir`、`getShowCacheMissNotices`、`getEnableInstallTelemetry`、`Type.Refine/BigInt/Undefined` 均未命中）：

| 编号 | 引入版本 | Pi 变更内容 | 本项目受影响文件 | 对机器人功能的影响与适配方案 |
| --- | --- | --- | --- | --- |
| B1 | `0.86.0` | Provider `stream` 输入由 `Context` 改为规范化 `TranscriptContext`；`tools` 与 `systemPrompt` 移入 `context.messages`（通过 `getCurrentTools()` / `getCurrentSystemPrompt()` 读取） | `apps/computer/src/runtime/pi-tool-wire.ts`<br>`apps/computer/src/opencode-zen.ts` | **高影响（直接影响工具调用）**：若不适配，`Read→read`/`Shell→bash` 工具线映射和 OpenCode Zen 会读不到工具列表。**适配**：改用 `pi-ai` 提供的 `TranscriptContext` / `messages` 中的 `system` 与 `tools` 条目完成双向映射，并保持对传统 `Context` 字段的兼容测试。 |
| B2 | `0.87.0` | 移除 `session.agent.shouldStopAfterTurn`，改用 `finishTurn` 返回 `{ action: "end" }` | `apps/computer/src/runtime.ts`（`bindTurnStop`） | **高影响（直接影响提前结束轮次）**：若不适配，TypeScript 编译失败且 `endTurnRequested` 无法阻止队列续跑。**适配**：迁移 `bindTurnStop` 到 `finishTurn`，并在 `error`/`aborted` 响应时返回 `undefined` 保留硬退出语义。 |
| B3 | `1.2.0` | `before_agent_start` 对 `pi.sendMessage(..., { triggerTurn: true })` 也会触发；`BeforeAgentStartEvent` 变为按 `messageType: "user" \| "custom"` 区分的联合类型，`"custom"` 无 `prompt` 字段 | `apps/computer/src/runtime/plugin-components.ts`（L217-L235）<br>`apps/computer/src/runtime/compaction.ts`（L141） | **中影响（影响插件规则注入）**：`plugin-components.ts` 中直接读取 `event.prompt.includes(...)`，收到 `custom` 事件时会抛 `TypeError`。**适配**：使用 `const prompt = event.messageType === "user" ? event.prompt : ""` 安全取值；`compaction.ts` 不读 `event`，仅需确认返回类型兼容。 |
| B4 | `1.5.0` | 工具参数校验切换为 `@earendil-works/pi-schema`，校验失败提示格式变化 | `apps/computer/test/` 中可能断言旧 TypeBox 错误文案的测试 | **低影响（不影响正常工具调用）**：经扫描 `apps/computer/src` 未使用被移除的 `Type.Refine/BigInt/Undefined`，仅需核对并更新测试中的错误文案断言（如有）。 |
| B5 | `0.84.3 → 1.9.0` | 本地 `patchedDependencies` 版本绑定在 `0.84.3` | `package.json`<br>`patches/@earendil-works%2Fpi-ai@0.84.3.patch`<br>`patches/@earendil-works%2Fpi-coding-agent@0.84.3.patch` | **必须迁移**：`pi-ai@1.9.0` 的 `retry.js` 已内置 `"model is at capacity"` 与 `"Monthly Google AI Ultra allowance reached"`，评估是否仍需保留 `"at capacity"` 通配；`pi-coding-agent@1.9.0` 仍未合并本项目的 3 处补丁（overflow 5 次重试、`dispose({ preserveProviderResources })`、`_persist` `fsyncSync`），需基于 `1.9.0` 重新生成 patch。 |
| B6 | `1.9.0` | `SETTINGS_DEFAULTS.cacheWarming` 默认值变为 `"idle"`，`sdk.js` 会为长时空闲会话启动 `CacheWarmer` | `apps/computer/src/runtime.ts`（`SettingsManager.inMemory`） | **隐性开销防护**：为保持与 `0.84.3` 一致的请求行为并避免长耗时工具执行期间触发额外预热请求，在 `SettingsManager.inMemory` 中显式设置 `cacheWarming: "off"`。 |

---

## 2. 架构

### 2.1 系统结构

```mermaid
flowchart LR
  subgraph Clients["客户端（Desktop / CLI / iOS / Android）"]
    UI["模型设置 / 引导页 / 登录卡片\n展示: 由 Pi Agent 提供，非 OutcomeGo\n+ Unpaid Services 条款链接"]
    Cap["本地 Loopback 回调捕获\n127.0.0.1:<port>/oauth2callback\n或手动粘贴重定向 URL"]
  end

  subgraph Server["apps/server（透明代理）"]
    API["/api/v0/server-settings\n/api/v0/inference-providers/*"]
  end

  subgraph Computer["apps/computer（内置 Pi Agent 1.9.0）"]
    IPS["InferenceProviderService\n透传 auth_url / manual_code / notices"]
    CPR["ChatProviderRegistry\ngoogle-ai-ultra 直读 Pi 目录"]
    MR["Pi ModelRuntime 1.9.0\n原样使用内置 googleAiUltraProvider"]
    AS["Pi AgentSession 1.9.0\nInteractions API + Tool Calling"]
  end

  subgraph Google["Google 服务"]
    OAuth["accounts.google.com\noauth2.googleapis.com (PKCE + DPoP)"]
    Inter["generativelanguage.googleapis.com/v1beta\n/interactions:createPerUserQuota"]
  end

  UI <--> API
  API <--> IPS
  API <--> CPR
  IPS --> MR
  CPR --> MR
  Cap -. "回调 URL 回传 respond()" .-> API
  MR <--> OAuth
  AS <--> Inter
```

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `apps/computer/src/model-runtime.ts` | 初始化 Pi `ModelRuntime.create()`，不修改/覆盖 Pi 原生 `google-ai-ultra` provider | `ModelRuntime` 配置项 | 包含原生 `google-ai-ultra` 的 `ModelRuntime` 实例 |
| `apps/computer/src/chat-provider-definitions.ts` | 声明内置暴露给客户端的 chat provider 列表 | 静态定义表 | 新增 `google-ai-ultra`（`api: "google-interactions"`、`poweredBy: "pi"`、推荐模型） |
| `apps/computer/src/chat-provider-registry.ts` | 聚合提供商状态、模型发现、能力校验与持久化 | `ModelRuntime` + `models.json` | `InferenceProviderView[]` + `ChatModel[]`（`google-ai-ultra` 直读 Pi 目录，不查 `/v1beta/models`） |
| `apps/computer/src/inference-providers.ts` | 管理登录会话状态机，透传 Pi `AuthEvent`（含 `info` 通知和 `links`） | 客户端启动/响应/取消请求 | `InferenceProviderAuthSessionView`（含 `notices` 与兼容 `messages`） |
| `packages/contracts/src/inference.ts` & `inference-presets.ts` | 定义向后兼容的 `poweredBy`、`notices` 契约与 `gemini-color` 图标映射 | TypeScript 类型与常量 | 跨端统一数据契约 |
| `apps/desktop` / `apps/cli` / `apps/ios` / `apps/android` | 渲染提供商、登录卡片、Pi 来源声明与 Unpaid Services 条款链接 | `ServerSettingsView` / `InferenceProviderAuthSessionView` | 明确标明“由 Pi Agent 提供，非 OutcomeGo”的交互界面 |

### 2.3 关键流程

#### 2.3.1 Google AI Ultra 订阅登录流程（本地与远程容器通用）

1. 用户在任意客户端选择 **Google AI Ultra（由 Pi Agent 提供）**，界面展示来源说明：“此订阅登录与模型调用由内置 Pi Agent 提供，并非 OutcomeGo 官方服务”。
2. 用户点击“登录”，客户端调用 `POST /api/v0/inference-providers/google-ai-ultra/auth-sessions`。
3. `apps/computer` 的 `InferenceProviderService` 调用 `runtime.login("google-ai-ultra", "oauth", callbacks)`，直接进入 `@earendil-works/pi-ai@1.9.0` 的 `google-ai-ultra.js`：
   - 生成 PKCE `verifier/challenge`、`state`、`nonce` 及本地 ECDSA P-256 `dpopKey`；
   - 在 `127.0.0.1:0`（随机端口）启动 `/oauth2callback` 监听；
   - 通过 `notify` 发出 `auth_url`（`https://accounts.google.com/o/oauth2/v2/auth?...`）和 `info`（Google Unpaid Services 条款文案及链接）；
   - 通过 `prompt` 发出 `manual_code`（`placeholder: "http://127.0.0.1:<port>/oauth2callback"`）。
4. 客户端轮询到会话后：
   - 在登录面板渲染 `notices` 中的 Unpaid Services 条款提示与可点击链接，并持续标明由 Pi Agent 提供；
   - **Desktop / iOS**：检测到 `manual_code` 且 `placeholder` 为 `127.0.0.1` loopback 地址，自动在本机启动临时回调监听并拉起浏览器；浏览器重定向后捕获完整 URL，自动调用 `respond(promptId, callbackUrl)` 发回 `apps/computer`；若本机端口已被同机 `apps/computer` 占用，浏览器直接命中 `apps/computer` 的回调服务完成登录；
   - **CLI / Android / 端口不可用回退**：打开或复制授权链接，用户完成授权后粘贴最终重定向 URL 完成提交。
5. Pi Agent 用 `code` + `verifier` + 带 `SHA-256(code)` `jti` 的 DPoP 证明换取 `access_token`、`refresh_token` 和 `id_token`，校验 `generative-language.peruserquota` scope 与 `id_token` claims，将含 `dpopKey` 的凭据持久化至 `auth.json`。
6. `InferenceProviderService` 调用 `runtime.refresh({ allowNetwork: true, providers: ["google-ai-ultra"] })`，会话置为 `connected`。

#### 2.3.2 模型目录发现与校验流程

1. 客户端拉取 `/api/v0/server-settings?providerId=google-ai-ultra`。
2. `ChatProviderRegistry.catalog()` 检查 `runtime.checkAuth("google-ai-ultra")`。
3. 已连接时进入 `discover("google-ai-ultra", ...)`：
   - 命中 `id === "google-ai-ultra"` 特例分支，**不请求 `/v1beta/models`**；
   - 直接读取 `availableInferenceModels(runtime, "google-ai-ultra")`（来自 Pi `1.9.0` 内置及远端目录刷新的模型：`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`）；
   - 按 `CHAT_PROVIDER_DEFINITIONS["google-ai-ultra"].recommendedModels` 将推荐模型置顶并标记 `recommended: true`；
   - 通过 `getSupportedThinkingLevels(model)` 计算合法推理档位（Gemini 4 系列不含 `off`，默认选中 `medium`）。
4. 用户保存模型选择时，`verify()` 校验模型存在且所选 `reasoning` 属于该模型支持的 `reasoningLevels`，随后生效。

#### 2.3.3 CLI 本地 Pi 凭据导入流程

1. 用户在终端执行 `outcomego model` 或 `outcomego provider login google-ai-ultra`。
2. `apps/cli/src/detected-logins.ts` 读取本机 `${PI_CODING_AGENT_DIR || ~/.pi/agent}/auth.json` 中的 `["google-ai-ultra"]` 条目。
3. 校验 `type === "oauth"`、`access`、`refresh` 为非空字符串，且 `dpopKey` 包含完整的 `{ kty, crv, x, y, d }` 字符串字段（否则忽略，不误报可导入）。
4. 用户选择“使用本机 Pi Agent 登录”后，CLI 将完整凭据（含 `dpopKey` 与可选 `dpopNonce`）通过既有凭据导入路径写入 OutcomeGo 服务端的 Pi `auth.json`。

---

## 3. 组件和接口

### 3.1 核心组件

覆盖需求：1、2、3、4

- `apps/computer/src/runtime/pi-tool-wire.ts` 与 `apps/computer/src/opencode-zen.ts`：适配 `pi-ai@1.9.0` 的 `TranscriptContext` 结构，保证工具声明与系统提示词线映射正常。
- `apps/computer/src/runtime.ts`（`bindTurnStop`）：迁移至 `1.9.0` 的 `finishTurn` 回调。
- `apps/computer/src/runtime/plugin-components.ts`：适配 `BeforeAgentStartEvent` 联合类型。
- `apps/computer/src/chat-provider-definitions.ts` 与 `chat-provider-registry.ts`：注册 `google-ai-ultra`、`poweredBy: "pi"` 归属字段及免 `/v1beta/models` 探测的目录发现分支。
- `apps/computer/src/inference-providers.ts`：扩展结构化 `notices` 透传，保留 `info` 事件中的 `links`。
- `packages/contracts/src/inference.ts` & `inference-presets.ts`：定义 `poweredBy`、`InferenceProviderAuthNoticeView` 与 `BUILTIN_PROVIDER_ICONS["google-ai-ultra"] = "gemini-color"`。
- `apps/cli/src/detected-logins.ts` & `provider-connection-api.ts` & `provider-connection-session.ts`：支持检测与导入本机 Pi Agent `google-ai-ultra` 凭据（含 `dpopKey`），并展示 Pi 归属说明。
- `apps/desktop`、`apps/ios`、`apps/android` 模型设置与引导组件：展示 `google-ai-ultra`、Pi 归属声明与结构化条款链接。

### 3.2 数据结构

覆盖需求：2、4

#### 3.2.1 `InferenceProviderView`（扩展，向后兼容）

位置：`packages/contracts/src/inference.ts`

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| （既有字段） | 保持不变 | — | `id`、`name`、`authMethods`、`connected`、`authType`、`authSource`、`custom`、`icon`、`modelCount`、`modelStatus`、`modelMessage` | 保持完全向后兼容 |
| `poweredBy` | `"pi"`（或 `string`） | 否 | 标识该提供商由外部/内嵌引擎而非 OutcomeGo 官方提供 | 目前仅 `google-ai-ultra` 设置为 `"pi"`；未设置表示常规提供商 |

#### 3.2.2 `InferenceProviderAuthNoticeView` 与 `InferenceProviderAuthSessionView`（扩展，向后兼容）

位置：`packages/contracts/src/inference.ts`

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `notices` | `InferenceProviderAuthNoticeView[]` | 否 | 结构化提示列表，透传 Pi `info` 事件的文案与链接 | 最多保留最近 8 条；与既有 `messages: string[]` 并存，不破坏旧端 |
| `notices[].message` | `string` | 是 | 提示正文（如 Google Unpaid Services 条款说明） | 非空字符串 |
| `notices[].links` | `Array<{ label: string; url: string }>` | 否 | 关联链接（仅允许 `https:` 安全链接） | 客户端按可点击外部链接渲染 |

#### 3.2.3 `ReusableCredential`（CLI 本地凭据导入扩展）

位置：`apps/cli/src/detected-logins.ts`（以及对应服务端导入校验，如适用）

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `type` | `"oauth"` | 是 | 凭据类型 | 固定 `"oauth"` |
| `access` | `string` | 是 | OAuth Access Token | 非空 |
| `refresh` | `string` | 是 | OAuth Refresh Token | 非空 |
| `expires` | `number` | 是 | 过期时间戳（ms） | 数值 |
| `dpopKey` | `{ kty: string; crv: string; x: string; y: string; d: string }` | 否 | Google AI Ultra 必需的 DPoP ECDSA JWK 私钥 | `google-ai-ultra` 必填，缺失则视为无效凭据 |
| `dpopNonce` | `string` | 否 | 上次刷新返回的 DPoP Nonce | 可选 |

### 3.3 接口契约

覆盖需求：2、3、4

#### 3.3.1 `GET /api/v0/server-settings`

- 类型：HTTP GET（既有接口，字段增量兼容）
- 路径：`/api/v0/server-settings?providerId=<id>`
- 输出变化：
  - `providers[]` 中新增 `id: "google-ai-ultra"` 项，包含 `name: "Google AI Ultra"`、`icon: "gemini-color"`、`poweredBy: "pi"`、`authMethods: [{ type: "oauth", label: "Google AI Ultra plan", subscription: true }]`。
  - 已连接时 `models[]` 返回 Pi 计划内的模型（默认推荐顺序：`gemini-4-hydrogen` → `gemini-4-neon` → `gemini-4-carbon` → `gemini-3.5-flash-lite`），各模型携带准确 `reasoningLevels` 与 `defaultReasoningLevel`。

#### 3.3.2 `POST /api/v0/inference-providers/google-ai-ultra/auth-sessions` 与 `GET /api/v0/inference-providers/auth-sessions/:id`

- 类型：HTTP POST / GET（既有接口，字段增量兼容）
- 输入：`{ authType: "oauth" }`
- 输出变化：
  - 返回 `authorizationUrl`（`https://accounts.google.com/o/oauth2/v2/auth?...`）、`prompt`（`type: "manual_code"`, `placeholder: "http://127.0.0.1:<port>/oauth2callback"`）；
  - 新增 `notices: [{ message: "Requests on the Google AI Ultra plan follow Google's Unpaid Services terms: ...", links: [{ label: "Unpaid Services terms", url: "https://ai.google.dev/gemini-api/terms#unpaid-services" }] }]`；
  - `messages` 继续保留纯文本消息以兼容旧客户端。

#### 3.3.3 `CHAT_PROVIDER_DEFINITIONS` 注册项

位置：`apps/computer/src/chat-provider-definitions.ts`

```ts
"google-ai-ultra": {
  name: "Google AI Ultra",
  api: "google-interactions",
  poweredBy: "pi",
  recommendedModels: [
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-3.5-flash-lite",
  ],
},
```

### 3.4 全端界面“由 Pi Agent 提供”声明设计

覆盖需求：4

为确保用户无论从哪个入口进入都能明确知晓归属，全端统一遵循以下展示规范（基于 `provider.poweredBy === "pi"` 驱动，而非各端散落硬编码）：

| 端 | 展示位置 | 英文文案 | 中文文案 |
| --- | --- | --- | --- |
| Desktop / iOS / Android | 提供商名称/副标题或徽章 | `Google AI Ultra` + 徽章 `Pi Agent` | `Google AI Ultra` + 徽章 `Pi Agent` |
| Desktop / iOS / Android | 引导页卡片描述 | `Sign in with Google AI Ultra (provided by Pi Agent, not OutcomeGo)` | `登录 Google AI Ultra 订阅（由 Pi Agent 提供，非 OutcomeGo）` |
| Desktop / iOS / Android | 模型设置连接区 / 登录面板提示 | `Provided by the built-in Pi Agent, not OutcomeGo.` | `此订阅登录与调用能力由内置 Pi Agent 提供，并非 OutcomeGo 官方服务。` |
| Desktop / iOS / Android | 登录面板条款提示（来自 `session.notices`） | 展示 Pi 透传的 `notice.message` 与可点击外链 `Unpaid Services terms` | 展示 Pi 透传的条款提示与可点击外链 |
| CLI | `outcomego model` / `provider list` / 登录页眉 | `Google AI Ultra (via Pi Agent, not OutcomeGo)` + 条款链接 | 对齐 CLI i18n 词条并输出条款链接 |

---

## 4. 数据与状态模型

### 4.1 数据关系

- `ModelRuntime`（Pi `1.9.0`）拥有 `auth.json` 中的 `google-ai-ultra` OAuth 凭据（含 `access`、`refresh`、`expires`、`dpopKey`、`dpopNonce`）以及 `models-store.json` 中的远端模型目录缓存。
- `ChatProviderRegistry` 读取 `ModelRuntime` 的认证状态与模型列表，结合 `CHAT_PROVIDER_DEFINITIONS` 输出给 `apps/server` 及全部客户端；不将 OAuth token 或 DPoP 私钥暴露给 `apps/server` 或客户端。
- `ServerInferenceSettings`（全局/角色/机器人级模型选择）以标准 `google-ai-ultra/<modelId>` 引用，与现有多级 fallback 机制完全兼容。

### 4.2 状态流转

沿用 `InferenceProviderAuthSessionView.status` 既有状态机，无新增状态：

| 状态 | 含义 | 进入条件 | 退出条件 |
| --- | --- | --- | --- |
| `running` | Pi 正在初始化回调服务或交换 Token | 创建会话或用户提交 `manual_code` 后 | 发出 `manual_code` 进入 `waiting`，或完成/失败/取消 |
| `waiting` | 等待本机 loopback 回调或用户/客户端回传重定向 URL | Pi 调用 `waitForCallbackOrManualInput` 发出 `manual_code` prompt | 浏览器命中本机回调、客户端回传 URL、超时或取消 |
| `connected` | Token 交换与 `peruserquota` scope/ID Token 校验通过，且目录刷新完成 | `runtime.login()` + `runtime.refresh()` 成功 | 终态（30 分钟后清理） |
| `failed` | 授权被拒、state 不匹配、无 `peruserquota` scope 或 Token 交换失败 | Pi 抛出异常且未取消 | 终态（用户可重试） |
| `cancelled` | 用户取消或 15 分钟会话超时 | `cancel()` 或超时触发 `AbortController` | 终态 |

---

## 5. 错误处理

### 5.1 错误类型

- `OAuth 授权失败 / 取消`：用户取消授权、`state` 不匹配、未授予 `generative-language.peruserquota` scope、或 `id_token` 校验失败。
- `DPoP 刷新失败`：`use_dpop_nonce` / `invalid_dpop_proof`（Pi 自动重试最多 2 次）；`invalid_grant` / `unauthorized_client`（授权过期超过 7 天或被撤销，需重新登录）。
- `订阅资格或客户端不可用`（HTTP 401/402/403）：非个人 Google AI Ultra 订阅、scope 不足、或 Google 试点客户端被停用（`SERVICE_DISABLED` / `oauth client is not authorized`）。
- `限额与限流`（HTTP 429）：
  - 每分钟限流（`per-minute`）：可重试；
  - 月度第三方限额用尽（`allowance`）或模型不在计划内（`not-on-plan`）：不可重试，立即失败。
- `思考档位不合法`：尝试对 Gemini 4 设置 `reasoning: "off"`。

### 5.2 错误响应格式

沿用 OutcomeGo 既有 `InferenceProviderAuthSessionView.error`、`InferenceTestResult`（`{ ok: false, providerId, modelId, error }`）与 `ComputerEvent` 错误透传格式，不新增不兼容错误包体。

### 5.3 处理策略

1. **输入验证错误**：`ChatProviderRegistry.verify()` 根据 `getSupportedThinkingLevels(model)` 拒绝不支持的思考档位；CLI 导入本地 Pi 凭据前严格校验 `dpopKey` 五要素。
2. **业务规则错误**：`402/403` 无 Ultra 资格、`429` 月度限额用尽与 `not-on-plan` 直接透传 Pi `classifyGoogleInteractionsError` 生成的用户可读提示，且被 `pi-ai@1.9.0` 的 `retry.js` 标记为不可重试，避免死循环重试。
3. **外部依赖错误**：`use_dpop_nonce`、时钟偏差和每分钟限流由 Pi 内置退避逻辑自动恢复；`SERVICE_DISABLED` / 试点结束错误原样提示当前 Pi 的 Google AI Ultra 计划不可用，不影响其他提供商。
4. **远程回调失败降级**：当 Desktop/iOS 端口被占或无法启动本机监听时，自动降级为打开浏览器 + 展示手动粘贴重定向 URL 输入框（与现有 Codex/Claude Code 一致）。

---

## 6. 正确性属性

### 6.1 属性 1：Pi 原生逻辑不被篡改

*对于任何* `google-ai-ultra` 的登录、刷新与推理请求，系统都必须直接通过 Pi `ModelRuntime`（`1.9.0`）执行，不得在 OutcomeGo 中硬编码或替换 Google OAuth Client、DPoP 签名逻辑或 Interactions API 协议实现。

**验证需求：** 需求 2、需求 3

### 6.2 属性 2：升级至 `1.9.0` 不回归既有机器人工具调用

*对于任何* 既有内置或插件工具调用（特别是 `Read`/`Shell` 线映射与 `opencode` 路由）、提前结束轮次（`endTurnRequested`）和插件 `before_agent_start` 钩子，升级到 `1.9.0` 后的行为必须与 `0.84.3` 完全等价。

**验证需求：** 需求 1

### 6.3 属性 3：来源归属声明全端一致且无遗漏

*对于任何* `poweredBy === "pi"` 的推理提供商，Desktop、CLI、iOS 与 Android 均必须在提供商选择、引导及登录界面清晰展示“由 Pi Agent 提供，并非 OutcomeGo”的归属声明，并在登录会话含 `notices` 时展示可点击条款链接。

**验证需求：** 需求 4

### 6.4 属性 4：模型发现不越界请求 `/v1beta/models`

*对于任何* 已认证的 `google-ai-ultra` 提供商，目录拉取必须仅返回 Pi 计划目录中的模型集合，永不向 `generativelanguage.googleapis.com/v1beta/models` 发起 HTTP 请求。

**验证需求：** 需求 2

---

## 7. 测试策略

### 7.1 单元测试

- `apps/computer`：
  - `test/runtime/pi-tool-wire.test.ts` & `test/opencode-zen.test.ts`：验证 `TranscriptContext` 升级适配后工具声明与系统提示词映射正确；
  - `test/pi-session.test.ts`、`test/bot-compaction.test.ts`、`test/runtime/compaction-*.test.ts`、`test/provider-capacity-retry.test.ts`：验证 `1.9.0` 升级与重做补丁后全部通过；
  - `test/chat-provider-registry.test.ts` & `test/inference-providers.test.ts`：新增 `google-ai-ultra` 目录直读（不触发 `fetch`）、`poweredBy: "pi"` 输出、思考档位校验、`info` 事件 `notices`（含 `links`）透传单测。
- `apps/cli`：
  - `test/detected-logins.test.ts` & `test/provider-connection-session.test.ts`：验证本机 Pi `auth.json` 中 `google-ai-ultra` 凭据（含 `dpopKey` 完整/缺失边界）检测与 Pi 归属提示输出。
- `apps/desktop` / `apps/ios` / `apps/android`：
  - 验证渲染 `poweredBy: "pi"` 归属声明与 `session.notices` 条款链接，以及旧版响应不含该字段时的向后兼容。

### 7.2 集成与静态检查

- `bun run typecheck`、`bun run check:architecture`、`bun run check:i18n`；
- `apps/computer` 全量测试（`bun --filter @outcomego/computer test`）；
- `apps/cli` 与 `apps/desktop` 相关测试；
- iOS / Android 对应工程编译或单元测试（按本机可用工具链执行）。

### 7.3 端到端与真机/远程容器验证

- （用户确认后）同步并重建远程调试 `computer` 容器，执行 `scripts/dev/debug.sh check`；
- 使用个人 Google AI Ultra 账号实测一次完整登录（Desktop 自动捕获回调 + 手动粘贴回退）→ 选择 `gemini-4-hydrogen` → 执行连通性测试 → 触发真实机器人带 `Read`/`Shell` 工具调用的对话。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| `requirements.md` 需求 1 | `design.md` §1.4、§3.1 | `apps/computer` 全量 `typecheck` + `bun test`（含 `pi-tool-wire`、`pi-session`、`compaction`、`opencode-zen`） |
| `requirements.md` 需求 2 | `design.md` §2.3.1、§2.3.2、§2.3.3、§3.2、§3.3 | `chat-provider-registry.test.ts`、`inference-providers.test.ts`、`detected-logins.test.ts` |
| `requirements.md` 需求 3 | `design.md` §2.3.2、§5.1、§5.3 | 模型校验测试 + `google-interactions` 连通性测试与真实工具调用验证 |
| `requirements.md` 需求 4 | `design.md` §3.2、§3.4 | Desktop/CLI/iOS/Android UI 走查与单测 + `bun run check:i18n` + `bun run check:architecture` |

---

## 8. 风险与待确认项

### 8.1 风险

1. **Google 试点有效期与 Client 策略风险**：Google 当前第三方 Agent 试点计划标注截至 **2027-01-09**，且 Pi 的 `PI_GOOGLE_AI_ULTRA_CLIENT` 源码注释表明仅获批准用于 Pi 自身。若后续 Google 收紧校验或上游 Pi 变更 client 分发方式，该能力可能不可用；通过原样透传 Pi 错误提示与“由 Pi Agent 提供”的明确声明，可将用户预期风险降至最低。
2. **`0.84.3 → 1.9.0` 跨大版本隐性行为差异**：除已定位的 5 处破坏性变更外，中间经历十余个版本，可能存在测试断言或扩展事件细节变化；须在阶段 1 单独完成升级与回归验证，站稳后再叠加新 provider 改动，便于快速定位问题。
3. **本机 Pi 凭据导入的 DPoP 密钥同步语义**：DPoP 将 refresh token 绑定到生成它的 ECDSA 私钥，因此本机 Pi 导入时必须连同 `dpopKey` 一并导入；若本机 Pi 与 OutcomeGo 服务端并发刷新同一 refresh token，可能出现 `dpopNonce` 偶发过期（Pi 会自动用新 nonce 重试一次，通常可自愈）。

### 8.2 待确认项

1. 本次是否顺带实现 **CLI 导入本机 Pi Agent 已登录的 `google-ai-ultra` 凭据**（即 `tasks.md` 阶段 2.3），还是仅先走浏览器 OAuth 登录？（默认纳入计划，评审时可决定保留或裁减。）
2. 移动端（iOS / Android）实施完成后，是否需要在本机执行 Android Debug APK 打包或仅做代码/单测验证？（待实施到阶段 3/4 时按需确认。）
