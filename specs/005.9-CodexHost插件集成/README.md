# CodexHost 插件集成 (005.9)

状态：已验收（v0.2.0 — 已对齐 `BytePioneer-AI/codex-host@3fde9f5` 登录链接直连与全协议）

日期：2026 年 12 月 8 日

## 一句话

在不修改 `BytePioneer-AI/codex-host` 上游源码、也不修改本仓库 `apps/server` / `apps/computer` / `packages/plugin-sdk` 宿主代码的前提下，在 `packages/plugins/codex-host/` 下交付一个基于 Packaged MCP（`transport: "stdio"`）的双模薄适配层插件：首选直接粘贴 CodexHost「设置 → 远程访问 → 复制登录链接」（支持官方/自建加密中转、同一 Wi-Fi 与 Tailscale），同时向后兼容本地 External Client（`chc_...`）；完整暴露 26 个 Bot 工具（含多 Harness 委派、群聊、自定义角色与工作区文件）以及 5 个 `outcomego/hostOnly` 隐藏工具，无缝接入 OutcomeGo 的**秒级事件唤醒（`events.longPoll`）**、**活动视图**、**「需要我」待答问题队列**与 **Bot 归属折叠**。

## 为什么采用方案 B（薄 stdio connector）

1. **零上游改动**：直接复用 CodexHost 现有的外部客户端 HTTP `/v1/*` 接口与 Bearer Token 认证（`codexhost client add <name>`），不依赖尚未合入的 `add-remote-client-access`（Tailnet/Funnel/Webhook）。
2. **补齐协议差异，零宿主改动**：
   - OutcomeGo 宿主的 `events.pollTool` 固定传入 `{ cursor }` 并期望 `{ events: [{ id: string, kind, resourceId, occurredAt, text }], cursor }`，而 CodexHost 的 `/v1/events/poll` 接收 `{ after, timeoutMs, limit }` 并返回数字 `id` 与 `outcome`。薄 connector 在本地完成长轮询转换与游标管理。
   - OutcomeGo 宿主的 `workTracking` 固定按 `{ limit, offset }` + `hasMore` 拉取会话列表、独立拉取 `questions` 与扁平 `history`，而 CodexHost 的 `/v1/thread/list` 采用游标分页（`nextCursor`）且按 `cwdPrefix` 过滤，待答问题与多轮消息在 `/v1/thread/read` 中嵌套返回。薄 connector 负责完成分页与结构转换，让宿主现有 `PluginWorkSyncer` 无缝工作。
3. **类 DSH-WEB 的完整体验**：
   - Bot 可用 `{ "type": "plugin", "plugin": "codex-host", "resourceIds": ["<threadId>"] }` 订阅线程终态/提问事件，借助 `longPoll: true` 实现秒级唤醒，无需公网 Webhook。
   - 活动视图默认按 `cwdPrefix: "/"` 追踪 CodexHost 全部工作区（可选通过 `TRACKED_PATH_PREFIXES` 限定范围、`EXCLUDED_WORKSPACES` 排除特定工作区），`pendingQuestions` 自动进入「需要我」队列并在回答后自动清除，Bot 通过 `delegate_start` 创建的线程自动折叠到所属请求/目标下。

## 文档结构

```text
specs/005.9-CodexHost插件集成/
├── README.md           # 本文档（项目总览与核心决策）
├── requirements.md     # 6 项功能需求 + 3 项非功能需求（含 EARS 验收标准）
├── design.md           # 架构、18+5 工具契约、数据与状态映射、错误处理、测试映射
├── tasks.md            # 4 阶段可执行任务清单（含逐项追踪与阶段检查点）
└── docs/
    └── README.md       # 补充文档索引（联调记录、验收证据等）
```

## 与相邻 Spec 的关系

- **005 插件扩展体系**：遵循「每个插件收口在 `packages/plugins/<key>/`、不在 `apps/server` 写插件专属分支」的原则，复用 `scripts/generate.ts` 自动打包 `connector/server.mjs`。
- **005.4 插件事件来源泛化**：复用 `source: "plugin"` 与 Packaged connector 专享的 `longPoll: true`（省略 `intervalSeconds`）事件唤醒链路。
- **005.7 DSH-WEB 会话活动同步与去重**：复用其建立的通用声明式 `workTracking` 同步器、归属判定（`createdBy`）与活动视图/「需要我」读模型，不重复造轮子。
- **005.8 思源笔记插件**：沿用同款 Packaged MCP（`bun` + `connector/server.ts` + `createToolValidator` + `locales/zh-CN.json`）的代码组织与测试范式。

## 已确认的关键决策

1. **集成形态**：采用方案 B（Packaged stdio MCP 薄适配层），不修改 `codex-host` 上游代码，也不修改 `apps/server` / `apps/computer` / `packages/plugin-sdk`。例外：动态 Harness Logo（`requirements.md` 需求 7）经用户确认，增加了与插件无关的通用宿主字段。
2. **默认追踪范围**：活动视图默认以 `cwdPrefix: "/"` 追踪 CodexHost 全部工作区；同时在账号设置提供可选的 `TRACKED_PATH_PREFIXES`（仅追踪指定路径前缀）与 `EXCLUDED_WORKSPACES`（排除指定工作区）字段。
3. **网络边界说明**：CodexHost 当前默认仅监听 `127.0.0.1:4398`；Bot Computer 与 CodexHost 同机时直连，跨机/容器场景需由用户通过 Tailscale Serve、SSH 反向隧道或局域网反代暴露给 Bot Computer。
