# 任务清单 - Pi Agent 集成 Google AI Ultra 订阅（人话版）

状态：In Review

## 这份文档是干什么的

这份任务清单用来把整个改造拆成“先站稳升级、再接通能力、最后全端补齐界面声明”三个清晰阶段，避免把 Pi 大版本升级和新增 Google AI Ultra 混在一起导致排错困难。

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

## 阶段 1：把内嵌 Pi Agent 安全升级到 `1.9.0`（先保证现有机器人完全不坏）

- [x] 1.1 升级 `@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent` 至 `1.9.0` 并重做补丁
  - 状态：DONE
  - 这一步到底做什么：把依赖版本从 `0.84.3` 升到 `1.9.0`，检查原 `pi-ai` 补丁是否仍需保留，并在 `1.9.0` 上重新生成 `pi-coding-agent` 的 3 处定制补丁（overflow 5 次重试、`dispose({ preserveProviderResources })`、`_persist` `fsyncSync`）。
  - 做完你能看到什么：`bun install` 干净通过，lockfile 与 `patches/` 对齐 `1.9.0`，不报错不漏补丁。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 1
    - `design.md` §1.4「Pi `0.84.3 → 1.9.0` 升级影响审计」
  - 主要改哪里：
    - `package.json`
    - `apps/computer/package.json`
    - `patches/@earendil-works%2Fpi-ai@*.patch`
    - `patches/@earendil-works%2Fpi-coding-agent@*.patch`
    - `bun.lock`
  - 这一步先不做什么：先不暴露 `google-ai-ultra`，先不改客户端 UI。
  - 怎么算完成：
    1. `apps/computer` 已安装 `@earendil-works/pi-ai@1.9.0` 和 `@earendil-works/pi-coding-agent@1.9.0`
    2. 3 处 `pi-coding-agent` 补丁在 `1.9.0` 中干净生效
  - 怎么验证：
    - `bun install`
    - 检查 `node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js` 和 `session-manager.js` 补丁已应用
  - 对应需求：`requirements.md` 需求 1 / 验收 1.1、1.4
  - 对应设计：`design.md` §1.4（B5）

- [x] 1.2 适配 `0.84.3 → 1.9.0` 破坏性变更（保障机器人工具调用与轮次控制）
  - 状态：DONE
  - 这一步到底做什么：修改 `pi-tool-wire.ts`、`opencode-zen.ts` 适配 `TranscriptContext`，修改 `runtime.ts` 的 `bindTurnStop` 迁移到 `finishTurn` 并在 `SettingsManager.inMemory` 中显式设置 `cacheWarming: "off"`，修改 `plugin-components.ts` 的 `before_agent_start` 兼容 `messageType`，并修正受影响的测试断言。
  - 做完你能看到什么：`apps/computer` 全量类型检查、构建和单元测试全部变绿，现有机器人的工具调用、压缩和会话逻辑零回归。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 1
    - `design.md` §1.4（B1、B2、B3、B4）
  - 主要改哪里：
    - `apps/computer/src/runtime/pi-tool-wire.ts`
    - `apps/computer/src/opencode-zen.ts`
    - `apps/computer/src/runtime.ts`
    - `apps/computer/src/runtime/plugin-components.ts`
    - `apps/computer/test/` 中受影响的测试文件
  - 这一步先不做什么：先不新增 `google-ai-ultra` provider 入口。
  - 怎么算完成：
    1. `bun --filter @outcomego/computer typecheck` 通过
    2. `bun --filter @outcomego/computer test` 全量通过
    3. `bun --filter @outcomego/computer build` 通过
  - 怎么验证：
    - 运行 `bun --filter @outcomego/computer typecheck && bun --filter @outcomego/computer test && bun --filter @outcomego/computer build`
  - 对应需求：`requirements.md` 需求 1 / 验收 1.1、1.2、1.3、1.4
  - 对应设计：`design.md` §1.4、§3.1、§6.2

### 阶段检查

- [x] 1.3 阶段 1 回归检查点
  - 状态：DONE
  - 这一步到底做什么：确认纯 Pi `1.9.0` 升级已经彻底稳定，没有任何编译警告或测试脆弱点，再进入新功能接入。
  - 做完你能看到什么：一份干净、可独立验收的“Pi 1.9.0 升级基线”。
  - 先依赖什么：1.1、1.2
  - 开始前先看：
    - `requirements.md` 需求 1
    - `design.md` §1.4、§7.1
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不叠加 `google-ai-ultra` 功能。
  - 怎么算完成：
    1. `apps/computer` 编译、类型检查、单元测试全部通过
    2. 未破坏其他工作区包的类型检查
  - 怎么验证：
    - `bun run typecheck`
    - `bun --filter @outcomego/computer test`
  - 对应需求：`requirements.md` 需求 1
  - 对应设计：`design.md` §1.4、§6.2

---

## 阶段 2：原样透传 Pi Agent 的 `google-ai-ultra` 登录与模型能力

- [x] 2.1 扩展共享契约（`poweredBy` 归属字段、`notices` 条款透传与图标映射）
  - 状态：DONE
  - 这一步到底做什么：在 `packages/contracts` 为 `InferenceProviderView` 增加可选 `poweredBy` 字段、为 `InferenceProviderAuthSessionView` 增加可选 `notices` 字段（含 `links`），并登记 `google-ai-ultra` 使用既有 `gemini-color` 图标。
  - 做完你能看到什么：服务端和全端都有统一、向后兼容的类型定义，不再靠各端猜 provider ID 来判断是否显示“由 Pi Agent 提供”。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 2、需求 4
    - `design.md` §3.2「数据结构」、§3.3「接口契约」
  - 主要改哪里：
    - `packages/contracts/src/inference.ts`
    - `packages/contracts/src/inference-presets.ts`
  - 这一步先不做什么：不破坏既有字段名或必填性。
  - 怎么算完成：
    1. 新增字段全部可选且类型导出完整
    2. `bun run check:architecture` 通过
  - 怎么验证：
    - `bun run typecheck && bun run check:architecture`
  - 对应需求：`requirements.md` 需求 2 / 验收 2.1、2.3，需求 4 / 验收 4.3、4.4
  - 对应设计：`design.md` §3.2.1、§3.2.2、§3.3.1

- [x] 2.2 在 `apps/computer` 暴露 `google-ai-ultra`、修复模型发现并透传条款通知
  - 状态：DONE
  - 这一步到底做什么：在 `chat-provider-definitions.ts` 注册 `google-ai-ultra`（带 `poweredBy: "pi"` 和推荐模型顺序）；在 `chat-provider-registry.ts` 输出 `poweredBy` 并让 `discover()` 对 `google-ai-ultra` 直接读取 Pi 目录而非请求 `/v1beta/models`；在 `inference-providers.ts` 把 Pi `info` 事件中的文案与 `https:` 链接写入 `session.notices`；补充完整单测。
  - 做完你能看到什么：不改 Pi 任何内部认证/推理代码，后端已可完整返回 `google-ai-ultra` 提供商、发起 Pi OAuth 登录、透传条款链接、拉取 4 个计划模型并校验思考档位。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 2、需求 3
    - `design.md` §2.3.1、§2.3.2、§3.3、§5.3、§6.1、§6.4
  - 主要改哪里：
    - `apps/computer/src/chat-provider-definitions.ts`
    - `apps/computer/src/chat-provider-registry.ts`
    - `apps/computer/src/inference-providers.ts`
    - `apps/computer/test/chat-provider-registry.test.ts`
    - `apps/computer/test/inference-providers.test.ts`
  - 这一步先不做什么：不修改 `model-runtime.ts` 去覆盖 Pi 默认的 `google-ai-ultra` client；不改动生图模块。
  - 怎么算完成：
    1. `catalog()` 返回 `google-ai-ultra` 且 `poweredBy === "pi"`、`icon === "gemini-color"`
    2. `discover("google-ai-ultra")` 不发起外部 `/v1beta/models` 请求，直接返回计划内 4 个模型且 `reasoningLevels` 准确
    3. `startAuthSession("google-ai-ultra", "oauth")` 正确透传 `authorizationUrl`、`manual_code` prompt 与含链接的 `notices`
    4. 新增与既有单元测试全部通过
  - 怎么验证：
    - `bun test apps/computer/test/chat-provider-registry.test.ts apps/computer/test/inference-providers.test.ts apps/computer/test/reasoning-capabilities.test.ts`
  - 对应需求：`requirements.md` 需求 2 / 验收 2.1、2.2、2.3、2.4，需求 3 / 验收 3.1、3.2、3.3、3.4
  - 对应设计：`design.md` §2.3.1、§2.3.2、§3.3、§6.1、§6.4

- [x] 2.3 支持 CLI 探测与导入本机 Pi Agent 的 `google-ai-ultra` 凭据（含 `dpopKey`）
  - 状态：DONE
  - 这一步到底做什么：扩展 `apps/cli/src/detected-logins.ts` 与相关连接 API，支持识别本机 `~/.pi/agent/auth.json` 中合法的 `google-ai-ultra` OAuth 凭据（严格校验 `dpopKey` 五要素），并透传至服务端导入接口（如服务端凭据写入接口有字段白名单则同步放行 `dpopKey`/`dpopNonce`）。
  - 做完你能看到什么：已经在本机 Pi CLI 登录过 Google AI Ultra 的用户，可以在 OutcomeGo CLI 中一键复用该登录，无需重复走浏览器授权。
  - 先依赖什么：2.2
  - 开始前先看：
    - `requirements.md` 需求 2 / 验收 2.5
    - `design.md` §2.3.3、§3.2.3、§8.1（风险 3）
  - 主要改哪里：
    - `apps/cli/src/detected-logins.ts`
    - `apps/cli/src/provider-connection-api.ts`
    - `apps/cli/test/detected-logins.test.ts`
    - `apps/cli/test/provider-connection-api.test.ts`
    - （如涉及）`apps/computer/src/provider-cli.ts` 或凭据导入处理文件
  - 这一步先不做什么：不在桌面端实现读取本机私钥文件，仅保持与 Codex/Claude Code 一致的 CLI 能力边界。
  - 怎么算完成：
    1. 完整 `dpopKey` 可被识别并导入；缺失或损坏 `dpopKey` 被安全忽略
    2. CLI 相关单元测试全部通过
  - 怎么验证：
    - `bun test apps/cli/test/detected-logins.test.ts apps/cli/test/provider-connection-api.test.ts`
  - 对应需求：`requirements.md` 需求 2 / 验收 2.5
  - 对应设计：`design.md` §2.3.3、§3.2.3

### 阶段检查

- [x] 2.4 阶段 2 核心能力检查点
  - 状态：DONE
  - 这一步到底做什么：确认 `packages/contracts`、`apps/computer` 与 CLI 凭据层的核心逻辑已全部跑通，为全端 UI 接入提供稳定契约。
  - 做完你能看到什么：后端与契约层全部测试通过，接口返回字段与设计文档完全一致。
  - 先依赖什么：2.1、2.2、2.3
  - 开始前先看：
    - `requirements.md` 需求 2、需求 3
    - `design.md` §3.2、§3.3
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：暂不发布远程容器，等客户端 UI 对齐后统一验证。
  - 怎么算完成：
    1. `packages/contracts`、`apps/computer`、`apps/cli` 类型检查与核心测试通过
  - 怎么验证：
    - `bun run typecheck && bun --filter @outcomego/computer test && bun --filter @outcomego/cli test`
  - 对应需求：`requirements.md` 需求 2、需求 3
  - 对应设计：`design.md` §2.3、§3.2、§3.3

---

## 阶段 3：全端 UI 适配与“由 Pi Agent 提供”明确声明

- [x] 3.1 Desktop 桌面端适配（引导页、模型设置、登录条款与 Pi 归属声明）
  - 状态：DONE
  - 这一步到底做什么：在 Desktop 中接入 `google-ai-ultra` 展示名称、图标、引导选项与连接提示，在模型设置与登录面板基于 `provider.poweredBy === "pi"` 明确展示“由内置 Pi Agent 提供，并非 OutcomeGo”的徽章与说明文案，并渲染 `session.notices` 的 Google Unpaid Services 条款与可点击链接，同时补齐中英文 i18n 词条。
  - 做完你能看到什么：在 Desktop 引导页和“设置 → 模型”中清晰看到 Google AI Ultra（Pi Agent 提供）选项、来源说明、可点击条款链接以及自动捕获的浏览器 OAuth 登录体验。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.1、4.4
    - `design.md` §3.4「全端界面“由 Pi Agent 提供”声明设计」
  - 主要改哪里：
    - `apps/desktop/src/renderer/hooks/use-model-setup.ts`
    - `apps/desktop/src/renderer/lib/provider-names.ts`
    - `apps/desktop/src/renderer/components/outcomego/settings/model.tsx`
    - `apps/desktop/src/renderer/components/outcomego/model-setup.tsx`
    - `apps/desktop/src/renderer/components/outcomego/onboarding.tsx`
    - `apps/desktop/src/renderer/components/outcomego/setup/visuals.tsx`
    - `apps/desktop/src/renderer/components/outcomego/setup/provider-marks.tsx`
    - `apps/desktop` 对应 i18n 词条与单测文件
  - 这一步先不做什么：不改动 Electron 主进程已兼容 `127.0.0.1` 的 `provider-sign-in.ts`（除非测试发现边界问题）。
  - 怎么算完成：
    1. 所有 `google-ai-ultra` 入口清晰显示由 Pi Agent 提供而非 OutcomeGo
    2. 登录进行中展示 `notices` 与可点击外链
    3. `bun run check:i18n` 与 Desktop 单测通过
  - 怎么验证：
    - `bun --filter @outcomego/desktop typecheck && bun --filter @outcomego/desktop test && bun run check:i18n`
  - 对应需求：`requirements.md` 需求 4 / 验收 4.1、4.4
  - 对应设计：`design.md` §3.4

- [x] 3.2 CLI 命令行交互适配与 Pi 归属说明
  - 状态：DONE
  - 这一步到底做什么：在 CLI 的提供商选项、登录会话和模型选择界面加入 `google-ai-ultra`，明确标注“由 Pi Agent 提供，非 OutcomeGo”，并在登录时输出 `notices` 中的条款说明与链接，补齐 CLI i18n 词条。
  - 做完你能看到什么：`outcomego model` 与 `outcomego provider login google-ai-ultra` 清晰展示来源声明、条款链接与浏览器/本地凭据登录操作。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.2、4.4
    - `design.md` §3.4
  - 主要改哪里：
    - `apps/cli/src/model-provider-options.ts`
    - `apps/cli/src/model-command.ts`
    - `apps/cli/src/provider-connection-session.ts`
    - `apps/cli/src/providers.ts`
    - `apps/cli` 对应 i18n 词条与单测文件
  - 这一步先不做什么：不新增无关 CLI 子命令。
  - 怎么算完成：
    1. CLI 列表与登录界面展示 Pi Agent 归属声明及条款链接
    2. CLI 单测与 `bun run check:i18n` 通过
  - 怎么验证：
    - `bun --filter @outcomego/cli test && bun run check:i18n`
  - 对应需求：`requirements.md` 需求 4 / 验收 4.2、4.4
  - 对应设计：`design.md` §3.4

- [x] 3.3 iOS 与 Android 移动端适配与 Pi 归属说明
  - 状态：DONE
  - 这一步到底做什么：在 iOS 与 Android 的数据模型中解析可选 `poweredBy` 与 `notices` 字段；在引导页、模型设置与登录界面加入 `google-ai-ultra` 显示名称、Gemini 图标、“由 Pi Agent 提供，并非 OutcomeGo”声明及可点击条款链接。
  - 做完你能看到什么：iOS 和 Android 在选择或登录 Google AI Ultra 时，与 Desktop 保持一致的来源声明、条款提示和回调登录体验，且连接旧服务端不崩溃。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.3、4.4
    - `design.md` §3.2、§3.4
  - 主要改哪里：
    - `apps/ios/Sources/Core/InferenceSettings.swift`
    - `apps/ios/Sources/Core/OnboardingWizard.swift`
    - `apps/ios/Sources/App/ModelSetup.swift`
    - `apps/ios/Sources/App/ModelSetupViews.swift`
    - `apps/ios/Sources/App/OnboardingView.swift`
    - `apps/ios/Sources/App/ProviderMark.swift`
    - `apps/android/app/src/main/kotlin/com/outcomego/features/LiveFeatureGateway.kt`
    - `apps/android/app/src/main/kotlin/com/outcomego/features/SettingsScreens.kt`
    - 对应 iOS / Android 单元测试文件
  - 这一步先不做什么：默认不主动触发真机安装或 Android APK 打包（除非用户后续明确要求）。
  - 怎么算完成：
    1. iOS 与 Android 均能解析可选 `poweredBy`、`notices` 且兼容旧版无该字段响应
    2. 两端 UI 明确显示“由 Pi Agent 提供，非 OutcomeGo”及条款外链
    3. 对应编译/单测通过
  - 怎么验证：
    - iOS `swift test`（如本机 Xcode 工具链可用）
    - Android Kotlin 单元测试或 `check:architecture` 校验
  - 对应需求：`requirements.md` 需求 4 / 验收 4.3、4.4
  - 对应设计：`design.md` §3.2、§3.4

### 最终检查

- [ ] 3.4 全量验收与真机/远程容器联调检查点
  - 状态：IN_REVIEW
  - 当前进展：全仓类型检查、架构/i18n 校验以及 `computer` / `cli` / `desktop` / `android` 单元测试与构建、`ios` Core 编译均已通过（详见 `docs/20261210-实现与验证记录.md`）；远程调试容器（`ubuntu@10.255.0.45` `openteam-debug`）同步重建与真机 Google AI Ultra 登录联调按 `AGENTS.md` 约定等待用户确认后执行。
  - 这一步到底做什么：执行全仓静态检查、类型检查、国际化检查与核心单测；经用户确认后同步并重建远程调试 `computer` 容器，完成一次真实 Google AI Ultra 登录与带工具调用的端到端验收，并回写本 Spec 文档状态。
  - 做完你能看到什么：所有代码检查通过、真实链路验证留档、需求/设计/任务状态完全对齐。
  - 先依赖什么：3.1、3.2、3.3
  - 开始前先看：
    - `requirements.md`
    - `design.md`
    - `tasks.md`
  - 主要改哪里：
    - `specs/015-PiAgent集成GoogleAIUltra订阅/tasks.md`（回写完成状态）
    - `specs/015-PiAgent集成GoogleAIUltra订阅/docs/`（记录联调验收结果）
  - 这一步先不做什么：不擅自推远端或触发发版。
  - 怎么算完成：
    1. `bun run typecheck`、`bun run check:architecture`、`bun run check:i18n` 与相关包单测全绿
    2. 若用户授权远程容器重建，完成 `scripts/dev/debug.sh check` 与端到端登录/对话验证
    3. 需求、设计、任务追踪闭环
  - 怎么验证：
    - `bun run typecheck && bun run check:architecture && bun run check:i18n`
    - `bun --filter @outcomego/computer test && bun --filter @outcomego/cli test && bun --filter @outcomego/desktop test`
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` 全文
