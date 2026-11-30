# 设计文档 - 资料空间与全量资料聚合

状态：Draft（已双端复核修订）

## 1. 概述

### 1.1 目标

- 将目标管理工作区（`OutcomeWorkspace`）的「笔记」选项卡升级为全宽双栏「资料空间（Materials Space）」，采用极简的 **4 项主分类（全部 / 笔记 / 我发送的 / Bot发送的）+ 回收站视图 + 顶部扁平标签筛选** 信息架构，并让每条笔记与文件独立显示所有者（你 / Bot）。
- 建立以 `LibraryEntry` + `LibraryOutcomeLink` 为核心的统一资料索引层：在不复制笔记正文、不破坏既有消息/目标事实源的前提下，实时聚合并异步回填全部来源的笔记与文件；通过统一 `assetId` 去重消除目标模式/Go 产生的重复行。
- 打通 `OutcomeOutput(kind="file")` 在结算事务提交后的异步资产化入库（`materializeOutputAssets`）与安全受控下载端点，让支持格式的目标产物在资料空间与目标详情页直接复用 `FileAttachmentPreview` 预览与下载。
- 强化「笔记 ↔ 目标 ↔ 文件产物」三元索引闭环：在 `OutcomeDetail` 与 `ScheduledOutcomeDetail` 挂载独立 `OutcomeMaterialsPanel`，支持手动关联、编辑标签、基于资料发起 Go（零重传透传 `AssetRef`），以及回收站恢复 `archived` 与 `cancelled` 笔记。

### 1.2 覆盖需求

- `requirements.md` 需求 1（选项卡升级、兼容路由与极简 4 分类双栏布局）
- `requirements.md` 需求 2（全量资料聚合、所有者展示、自动贴标、`assetId` 统一去重与存量回填）
- `requirements.md` 需求 3（笔记一等分类、标题与正文编辑、三元索引与独立详情资料面板）
- `requirements.md` 需求 4（目标产物事务外资产化、按需入库预览、受控下载、Electron 白名单、来源定位与精确 GC 保护）
- `requirements.md` 需求 5（创建笔记/模板、直接上传、标签管理、基于资料发起 Go、置顶收藏）
- `requirements.md` 需求 6（顶部标签筛选、全文/目标/Bot 检索、排序、双视图与完整状态处理）
- `requirements.md` 需求 7（非破坏性回收站、`archived`/`cancelled` 笔记恢复与 `direct_upload` 二次确认彻底删除）
- `requirements.md` 非功能需求 1–3（10,000 条级 300ms 查询、异步低开销回填、图片懒加载并发控制、同事务幂等与删除同步、路径防穿越、客户端 i18n 与结构化日志）

### 1.3 架构与范围约束

- **单一事实源原则**：`Outcome(kind="note")` 依然是笔记唯一事实源；`ChannelMessage` 是聊天记录事实源；`OutcomeOutput` 是目标工作项产物事实源；`LibraryEntry` 仅维护轻量索引、文件元信息、系统格式标签、自定义标签、置顶/访问/回收站状态。
- **不破坏现有能力**：单频道右侧 `ChannelLibrary`（`/api/v0/channels/:id/library`、`app.library` 及其 `localStorage` 置顶）、移动端 `OutcomesView`/`OutcomeDetailView` 与 `OutcomeService` 既有 API 保持完全兼容；仅新增可选字段，不删除或改坏既有字段。
- **不引入多余防御框架**：沿用现有 `outcomeOwner` 会话鉴权、`AssetStore` 校验与 `asset-http.ts` 安全响应头，不建设多租户 RBAC 或策略审批引擎。

---

## 2. 架构

### 2.1 系统分层与数据流

```mermaid
flowchart LR
  subgraph Sources["事实源（写入端）"]
    N["Outcome (kind=note) / attachments<br/>OutcomeService"]
    BM["Bot 聊天附件 (DM / A2A)<br/>packages/messaging/src/index.ts"]
    UM["用户聊天附件 (DM/群/外部)<br/>ChannelService / Inbound"]
    OO["目标产物 OutcomeOutput(file)<br/>settleOutcomeWorkItem → materializeOutputAssets"]
    HR["人工回执 OutcomeHumanReceipt<br/>HumanReceiptService"]
    UP["直接上传 POST /api/library/files<br/>AssetStore + lockAssetReferences"]
  end

  subgraph IndexLayer["统一索引与资产层"]
    IDX["LibraryIndexer (packages/messaging)<br/>ON CONFLICT(dedupeKey) + assetId 去重"]
    DB[("PostgreSQL<br/>LibraryEntry + LibraryOutcomeLink<br/>OutcomeOutput.assetRef / fileMeta")]
    BF["LibraryBackfill<br/>Bun.serve 监听后异步分批回填"]
    GC["asset-retention.ts<br/>保护 OutcomeOutput.assetRef & direct_upload"]
  end

  subgraph API["服务与客户端契约层"]
    SVC["LibraryService (app.materials)<br/>过滤 / 动态 sys:linked / facets / 写操作"]
    ROUTE["routes/library.ts<br/>/api/library/* + /api/outcomes/:oid/outputs/:id/file"]
    SDK["packages/client-core/src/library.ts<br/>+ Desktop Electron 下载白名单"]
  end

  subgraph UI["桌面端（apps/desktop）"]
    WS["OutcomeWorkspace (section=library)"]
    LW["LibraryWorkspace<br/>4主分类 + 最近 + 回收站 + 标签栏 + 列表/网格"]
    DET["OutcomeDetail & ScheduledOutcomeDetail<br/>+ OutcomeMaterialsPanel + NotePanel(含标题)"]
    PV["FileAttachmentPreview / GoIntakeDialog(AssetRef透传)"]
  end

  N & BM & UM & HR & UP --> IDX
  OO --> IDX
  IDX --> DB
  BF --> DB
  DB --> GC
  DB --> SVC --> ROUTE --> SDK
  SDK --> WS --> LW
  LW --> DET
  LW --> PV
  DET --> PV
```

### 2.2 核心模块分工

| 模块 / 文件路径 | 职责 |
| --- | --- |
| `packages/contracts/src/library.ts`（计划新增） | 资料空间类型、4 项主分类 + 回收站枚举、系统标签常量与 `deriveLibrarySystemTags` 纯函数、DTO 与 Effect Schema 请求校验 |
| `packages/contracts/src/outcomes.ts` | 仅在 `OutcomeOutputView` 新增可选 `assetRef?: AssetRef \| null` 与 `fileMeta?: OutcomeOutputFileMeta \| null` |
| `packages/db/prisma/schema.prisma` | 新增 `LibraryEntry`、`LibraryOutcomeLink`、枚举与原生 `type: Gin` 索引；在 `Bot`/`Outcome`/`ChannelMessage` 补齐反向关系；`OutcomeOutput` 增加 `assetRef` 与 `fileMeta` |
| `apps/server/src/services/asset-retention.ts` | 仅新增 `OutcomeOutput.assetRef` 与 `LibraryEntry(sourceKind="direct_upload").assetId` 两个持久化引用分支 |
| `packages/messaging/src/outcome-threads.ts` | `settleOutcomeWorkItem` 仅在事务内写 `OutcomeOutput(kind="file", contentRef, fileMeta)` 与索引行（不读大文件哈希）；暴露资产化辅助函数 |
| `apps/server/src/services/outcome-output-file.ts`（计划新增） | ① `materializeOutputAssets`（事务外 `assets.ingestSource` + 短事务 `lockAssetReferences` 回写 `assetRef`，供 worker 提交后、回填及按需入库复用）；② 受控文件流式读取（路径防穿越 + 复用 `asset-http.ts` 响应头） |
| `packages/messaging/src/library-indexer.ts`（计划新增） | 统一索引器（`ON CONFLICT ("dedupeKey")` 幂等 upsert、同 `assetId` 合并去重、单/复数附件提取、可见频道谓词、群删/附件替换同步清理、异步幂等回填） |
| `apps/server/src/services/outcome-lifecycle.ts` | 扩展笔记 `unarchive` 动作：允许从 `archived` 与 `cancelled` 恢复至 `active` 并清空 `cancelledAt` |
| `apps/server/src/services/library-service.ts`（计划新增） | 资料空间查询、动态 `sys:linked` 派生、facets 统计、UTF-8 `base64url` 游标分页、写操作（上传/标签/置顶/访问/回收站/恢复/彻底删除/关联/按需入库），挂载为 `app.materials` |
| `apps/server/src/routes/library.ts`（计划新增） | 注册 `/api/library/*` 与 `/api/outcomes/:outcomeId/outputs/:outputId/file` 路由（因 `main.ts:115` 将 `/api/v0` 归一为 `/api`） |
| `packages/client-core/src/library.ts`（计划新增） | 资料空间客户端 SDK，组合进 `packages/client-core/src/client.ts` 的 `createOutcomeGoClient` |
| `apps/desktop/src/main/download-assets.ts` & `asset-downloads.ts` | 主进程下载白名单精确扩展允许 `/api/v0/outcomes/<uuid>/outputs/<uuid>/file` |
| `apps/desktop/src/renderer/components/outcomego/outcomes/library/`（计划新增） | 桌面端双栏资料空间完整组件集（含 `OutcomeMaterialsPanel`） |

### 2.3 核心机制设计

#### 2.3.1 全量资料实时挂钩与所有者/归属规则

1. **真实写入挂钩点（全部在同一业务事务内使用 `INSERT ... ON CONFLICT ("dedupeKey") DO UPDATE` 幂等写入）**：
   - **Bot 聊天附件**：
     - `packages/messaging/src/index.ts` 的 `sendVisible`（`tx.channelMessage.create`，附件由 `persistedVisibleInput` 写入 `metadata.attachments`）：提取附件后索引为 `sourceKind = "channel_message"`, `origin = "bot"`, `botId = context.botId`, `ownerId = null`。
     - `packages/messaging/src/index.ts` 的 `projectDirectPeerMessage`（原 `createMany` 改为两次 `create` 或按 `a2a:out:*` 查回 `message.id`）：**仅索引发送方 `a2a:out:*` 行**（`origin = "bot"`, `botId = input.source.id`）；**严格跳过接收方镜像行 `a2a:in:*`**（含 `metadata.fromAgent` 或 `sender = "user" AND senderBotId IS NOT NULL`），绝不重复建行或误归入「我发送的」。
     - 说明：群聊中 Bot 发帖在现有代码中仅支持纯文本（`index.ts:2845,2875`），故 `group-outbox.ts` 无需挂钩；`metadata.imessage.attachments` 草稿附件明确不纳入索引。
   - **用户聊天附件**：
     - `apps/server/src/services/channel-service.ts`（私聊/群聊发送消息，满足 `sender = "user" AND senderBotId IS NULL`）与 `apps/server/src/services/external-messaging/inbound.ts`（外部通道入站用户附件）：索引为 `sourceKind = "channel_message"`, `origin = "user"`, `botId = null`, `ownerId = null`。
     - 统一使用 `extractMessageAttachments(metadata)` 同时兼容数组 `metadata.attachments` 与历史单数 `metadata.attachment`（对齐 `channel-library.ts:50-65`）。
   - **笔记与目标附件**：
     - 挂钩在 `apps/server/src/services/outcome-service.ts` 的 `createUnified`（L203）与 `mutateInTransaction`（L380），统一覆盖创建、更新、动作、演进（`convert`）和 Go 分诊。
     - **笔记（`Outcome.kind === "note"`）**：写入/更新 `dedupeKey = "note:" + outcome.id`、`kind = "note"`、`sourceKind = "outcome_note"`、`ownerId = outcome.ownerId`；`origin = outcome.createdBy.startsWith("bot:") ? "bot" : "user"`；若为 Bot 创建，`botId` 从 `createdBy` 解析或取 `outcome.botId`。`tags` 与 `Outcome.tags` 同步（镜像时过滤任何遗留 `sys:` 前缀）；`title`、`searchSnippet`（`description` 前 500 字符）、`updatedAt` 同步取自 `Outcome`。若笔记状态变为 `archived`/`cancelled`，设置 `trashedAt = outcome.cancelledAt ?? outcome.updatedAt`；恢复为 `active` 时清空 `trashedAt`。若笔记通过 `convert` 转为非笔记类型，删除对应的 `note:<outcomeId>` 索引行（其附件与关联不受影响）；若其他类型转为 `note`，立即建立 `note:<outcomeId>` 索引行。
     - **目标/笔记附件（`Outcome.attachments`）**：遍历每个 `AssetRef`，`origin = outcome.createdBy.startsWith("bot:") ? "bot" : "user"`（用户建的目标即使指定了执行 Bot，用户附带的文件仍归属 `origin = "user"`, `botId = null`）；先执行**同 `assetId` 去重检查**（见 2.3.1.2），命中则复用原 `LibraryEntry` 并仅追加 `LibraryOutcomeLink(relation="attachment")`，未命中则新建 `dedupeKey = "outcome-att:" + outcome.id + ":" + asset.assetId` 的 `LibraryEntry`。当 `Outcome.attachments` 被替换移除某些文件时，同事务删除对应 `LibraryOutcomeLink(relation="attachment")`，并清理无剩余关联的 `outcome_attachment` 孤立条目。
   - **目标工作项文件产物（`OutcomeOutput(kind="file")`）**：
     - 在 `packages/messaging/src/outcome-threads.ts` 的 `settleOutcomeWorkItem`（L391）中，为每个工作区文件收集轻量 `stat()` 元信息 `fileMeta = { fileName, mimeType, byteSize }`（**不做哈希与文件拷贝**），写入 `OutcomeOutput`，并同事务写入 `LibraryEntry`（`dedupeKey = "output:" + output.id`, `kind = "file"`, `sourceKind = "outcome_output"`, `origin = "bot"`, `botId = item.botId`, `ownerId = item.outcome.ownerId`, `outcomeId = item.outcomeId`, `outputId = output.id`, `fileName/mimeType/byteSize`, `systemTags = deriveLibrarySystemTags({ ..., isDeliverable: true })`）与 `LibraryOutcomeLink(relation="deliverable")`。
   - **人工任务回执附件（`OutcomeHumanReceipt.assetRefs`）**：
     - 在 `apps/server/src/services/human-receipt-service.ts` 提交通道中解析合法 `asset:<sha64>`，执行同 `assetId` 去重复用；若未命中已有条目，则按「复用消息/目标附件已知文件名 → 回退 `receipt-<sha8>.<ext>`（由 `AssetStore.metadata(assetId).mimeType` 推扩展名）」补齐 `fileName` 与 `AssetRef`，写入 `dedupeKey = "receipt:" + receipt.id + ":" + assetId`（`origin = "user"`, `ownerId = outcome.ownerId`）及 `LibraryOutcomeLink(relation="receipt")`。
   - **群聊删除同步清理**：
     - 在 `apps/server/src/services/channel/group-administration.ts` 删除群聊事务内，清理关联到被删频道/消息的 `LibraryEntry`：若无任何 `LibraryOutcomeLink` 关联则物理删除该 `LibraryEntry`；若仍关联其他目标，则仅清空 `channelId` 与 `channelMessageId` 保留条目。

2. **统一 `assetId` 去重规则**：
   - 当写入 `outcome_attachment` 或 `human_receipt` 时，查询是否存在同 `assetId` 且归属兼容（`ownerId IS NULL OR ownerId = outcome.ownerId`）且 `sourceKind != "direct_upload"` 的已有 `LibraryEntry`（按 `createdAt ASC, id ASC` 取最早一条）。
   - 若命中：复用该条目，仅 `INSERT ... ON CONFLICT DO NOTHING` 追加 `LibraryOutcomeLink(entryId, outcomeId, relation)`，绝不新建重复行。这同时自然覆盖「对话目标模式同时写消息和目标附件」「基于此资料发起 Go」「多目标引用同一文件」三大场景，且无需对 `OutcomeIntakeInput` 增加自定义字段。
   - 若 `sourceKind = "direct_upload"`：用户显式上传新文件使用 `IdempotencyRecord` 按 `clientRequestId` 幂等，不去重吞并已有聊天文件。

3. **可见频道定义**：
   - 复用仓库现有规则（`search-service.ts:129-145` 与 `channel-library.ts:36-44`）：频道满足 `archivedAt IS NULL`，且存在至少一名 `bot.status != "archived"` 且非子代理（沿用 `channel-library.ts` 同款成员过滤条件）的成员 Bot；不依赖不可靠的 `hiddenFromSidebar` 字段。
   - 已入库条目在其原频道后续被归档后继续在资料空间显示，视图字段 `channelAvailable = false`（前端隐藏「查看来源对话」按钮）。

#### 2.3.2 存量数据异步幂等回填

- **触发时机**：在 `apps/server/src/main.ts` 中 `Bun.serve` 完成监听后异步启动 `app.materials.startBackfill()`（非阻塞，不拖慢启动与健康检查）。
- **回填顺序（严格按此顺序确保同 `assetId` 优先复用聊天与产物主条目）**：
  1. **阶段 A（历史聊天消息附件）**：扫描可见频道中 `sender = "agent"` 及 `sender = "user" AND senderBotId IS NULL` 且排除 `metadata ? 'fromAgent'` 的 `ChannelMessage`，按 `sequence ASC` 游标分批（每批 200 条），用 `extractMessageAttachments` 解析数组与历史单数附件，`createdAt/updatedAt` 严格取自 `message.createdAt`。
  2. **阶段 B（历史目标文件产物）**：扫描 `OutcomeOutput(kind="file")`，按 `(createdAt ASC, id ASC)` 分批，写入/补齐索引行，并调用 `materializeOutputAssets` 为 `assetRef IS NULL` 的未超限产物完成资产化。
  3. **阶段 C（历史笔记与目标附件）**：扫描 `Outcome`，按 `(createdAt ASC, id ASC)` 分批：对 `kind="note"` 建立 `note:<id>` 索引（`trashedAt` 取已归档/已取消笔记的 `cancelledAt ?? updatedAt`，不取 `now`）；对 `attachments` 执行同 `assetId` 复用或建行。
  4. **阶段 D（历史人工回执附件）**：扫描 `OutcomeHumanReceipt`，按 `(createdAt ASC, id ASC)` 分批，按回执文件名兜底规则复用或建行。
- **幂等与不覆盖契约**：
  - 每次 `ON CONFLICT ("dedupeKey") DO UPDATE` 仅刷新结构化同步列（`assetId`、`assetRef`、`fileName`、`mimeType`、`byteSize`、`systemTags`、`searchSnippet`，笔记额外同步 `title`/`tags`/`outcomeStatus`），**绝不覆盖**用户的 `tags`（文件条目）、`pinnedAt`、`lastOpenedAt`、`trashedAt`（文件条目）及历史 `createdAt`/`updatedAt`。
  - 单条记录若遇到畸形 JSON 或坏字段，记录带 `sourceKind`/`dedupeKey`/`messageId`/`outcomeId` 的结构化告警日志后跳过继续，绝不中断整批回填。

#### 2.3.3 目标产物事务外资产化与受控下载

1. **事务外资产化（`materializeOutputAssets`）**：
   - `settleOutcomeWorkItem` 事务内绝不执行大文件哈希或磁盘落盘（避免触发 Prisma 默认 5 秒事务超时导致结算回滚）。
   - 在 `apps/worker/src/worker.ts` 结算事务提交之后异步调用 `materializeOutputAssets({ prisma, assets, workspaceRoot, outcomeId, workItemId })`（失败仅记结构化告警日志，不回滚结算）。
   - 具体步骤：
     1. 查询该范围下 `kind = "file" AND assetRef IS NULL` 的 `OutcomeOutput`。
     2. 严格校验路径归属：`baseDir = resolve(await realpath(workspaceRoot), "outcomes", output.outcomeId, output.workItemId)`，解析 `target = await realpath(resolve(workspaceRoot, output.contentRef))`，确认 `target` 严格位于 `baseDir` 内且为普通文件；校验 `byteSize <= attachmentLimitForName(fileName)`（普通 ≤ 25 MB，视频 ≤ 200 MB）。
     3. 在**事务外**调用 `assets.ingestSource({ url: pathToFileURL(target).href, fileName })` 获得规范 `AssetRef`（复用 `AssetStore` 已有流式校验与去重）。
     4. 开启**短事务**：调用 `lockAssetReferences(tx, [`asset:${ref.assetId}`])` 防止与资产 GC 竞态，`assets.normalizeRefs([ref])` 复核存在，更新 `OutcomeOutput.assetRef` 与对应 `LibraryEntry.assetId`/`assetRef`/`systemTags`。
   - **按需入库（`POST /api/library/entries/:id/materialize`）**：当用户点击尚未完成后台入库的未超限目标产物预览时，前端先调该接口同步触发单条 `materializeOutputAssets`，成功后立即返回携带 `assetRef` 的最新 `LibraryEntryView` 供 `FileAttachmentPreview` 直接打开。

2. **受控下载端点（`GET /api/outcomes/:outcomeId/outputs/:outputId/file`，经 `main.ts` 同时接受 `/api/v0/...`）**：
   - 仅作为纯流式下载/读取端点（**不在 GET 中执行异步写回**），用于超大产物或未资产化产物的受控下载：
     1. 复用 `outcomeOwner(context)` + `requireOutcomeOwner(context, outcomeId, ownerId)` 鉴权与归属校验。
     2. 查询 `OutcomeOutput`（须满足 `outcomeId` 匹配且 `kind === "file"` 且 `contentRef` 非空，否则分别返回 `404 output_not_found` / `400 output_not_a_file`）。
     3. 执行同款 `realpath(workspaceRoot)/outcomes/<outcomeId>/<workItemId>` 路径防穿越与防符号链接逃逸校验（越界返回 `403 output_path_forbidden`，磁盘文件缺失返回 `404 output_file_missing`）。
     4. 复用 `apps/server/src/asset-http.ts` 的安全响应头策略（`Content-Security-Policy: sandbox`、`X-Content-Type-Options: nosniff`、安全的 `Content-Disposition: attachment; filename*=UTF-8''...`，并支持 `Range`）。
   - **Electron 主进程白名单**：在 `apps/desktop/src/main/download-assets.ts` 与 `apps/desktop/src/main/asset-downloads.ts` 中，除既有 `/api/v0/assets/<64hex>` 外，精确放行 `/api/v0/outcomes/<uuid>/outputs/<uuid>/file`（支持可选 `?download=1`），其余路径保持严格拒绝。

#### 2.3.4 极简 4 主分类与扁平标签筛选模型

- **左侧导航分类映射（严格 4 个主分类 + 独立回收站）**：
  - `all`（全部）：`trashedAt IS NULL`（且若为笔记，`outcome.status = "active"`）的全部笔记与文件；一条笔记及其附带文件各自独立占一行。
  - `notes`（笔记）：`kind = "note"` 且未移入回收站（无论 `origin` 为 `user` 还是 `bot`，均在此显示并各自展示所有者头像与名称）。
  - `user_sent`（我发送的）：`kind = "file"` 且 `origin = "user"` 且 `trashedAt IS NULL`。
  - `bot_sent`（Bot发送的）：`kind = "file"` 且 `origin = "bot"` 且 `trashedAt IS NULL`。
  - `trash`（回收站视图）：`trashedAt IS NOT NULL`（含 `archived` 与 `cancelled` 笔记及软删文件）。
- **系统自动标签（`deriveLibrarySystemTags`，定义于 `packages/contracts/src/library.ts`）**：
  - 完整扩展名/MIME 映射表（按优先级匹配，每个文件最多命中 1 个格式标签；笔记不打格式标签）：
    - `sys:slides`：扩展名 `pptx, ppt, key, odp` 或 MIME 含 `presentation` / `powerpoint`
    - `sys:sheet`：扩展名 `xlsx, xls, csv, tsv, ods, numbers` 或 MIME 含 `spreadsheet` / `excel` / `text/csv`
    - `sys:doc`：扩展名 `pdf, docx, doc, rtf, md, markdown, mdx, txt, odt, pages` 或 MIME `application/pdf` / `wordprocessingml` / `msword` / `text/markdown` / `text/plain`
    - `sys:image`：扩展名 `png, jpg, jpeg, webp, gif, svg, heic, heif, bmp, avif, ico` 或 MIME `image/*`
    - `sys:site_code`：扩展名 `html, htm, json, xml, yaml, yml, toml, sql, js, mjs, cjs, ts, tsx, jsx, css, scss, less, py, go, rs, java, kt, swift, c, h, cpp, hpp, cs, rb, php, sh, bash, zsh, dockerfile, env, ini, log` 或 MIME `text/html` / `application/json` / `application/xml` / `text/javascript`
    - `sys:media`：扩展名 `mp4, mov, webm, mkv, avi, m4v, mp3, wav, m4a, ogg, aac, flac, opus` 或 MIME `video/*` / `audio/*`
    - `sys:archive`：扩展名 `zip, tar, gz, tgz, bz2, xz, 7z, rar` 或 MIME `application/zip` / `x-tar` / `gzip` / `x-7z-compressed`
  - 关系标签：
    - `sys:deliverable`：静态写入，仅当 `sourceKind === "outcome_output"` 时附加。
    - `sys:linked`：**查询时由 SQL 动态派生**，免去子目标创建/归档/取消时的跨行同步维护：
      - 对 `kind = "file"`：存在至少 1 条关联至非笔记目标的 `LibraryOutcomeLink`，或存在至少 1 条 `relation = "manual"` 的 `LibraryOutcomeLink`。
      - 对 `kind = "note"`：存在至少 1 个未归档/未取消的子目标（`Outcome.parentOutcomeId = entry.outcomeId AND status NOT IN ('archived', 'cancelled')`），或存在至少 1 条非自身的 `LibraryOutcomeLink`。
  - **本地化规则**：服务端只返回规范键（如 `"sys:doc"`），由桌面端通过 i18n 词典按当前语言翻译显示，禁止服务端硬编码中文。
- **自定义标签规则**：
  - 对齐现有 `packages/contracts/src/outcome-input.ts:21-22`：单个标签 trim 后 1–40 字符，每条资料最多 50 个，严格拒绝 `sys:` 前缀（大小写不敏感），自动去重。
  - 筛选参数使用重复查询键 `?tag=sys:slides&tag=Q3%E6%B1%87%E6%8A%A5`（支持含逗号的合法标签），多标签采用 **AND** 语义。

#### 2.3.5 三元索引查询与基于资料发起 Go

- **三元索引复用列表接口**：
  - `GET /api/library/entries?outcomeId=<uuid>&includeChildOutcomes=true`：
    - 若目标为**普通目标/待办/探索/定时目标**：返回所有通过 `LibraryOutcomeLink` 关联到该目标的文件条目（含附件、工作项产物、人工回执与手动关联）以及其来源笔记（若 `parentOutcomeId` 指向笔记）。
    - 若目标为**笔记（`includeChildOutcomes=true`）**：聚合返回直接关联到该笔记的文件 + 该笔记所有子目标（`parentOutcomeId = noteId`）关联的附件与产物文件（自动按 `entryId` 去重并带上 `linkedOutcomes` 标明归属子目标）。
  - 因此无需在 `OutcomeDetail` 响应体上新增臃肿的 `libraryResources` 字段，彻底避开 `get()` 与 `detail()` 双路径同步负担。
- **基于资料发起 Go**：
  - 对任意 `assetRef != null` 的文件条目，点击「基于此资料发起 Go」直接打开 `GoIntakeDialog` 并传入 `initialAttachments={[entry.assetRef]}`。
  - `GoIntakeForm` 将内部 `PendingFile` 改为 `{ kind: "local"; ... } | { kind: "asset"; id: string; asset: AssetRef }` 联合类型：提交时对 `kind === "asset"` 直接透传 `AssetRef`（不重传字节），用户点击 `×` 移除时正常移除。
  - 提交 `POST /api/v0/outcomes/intake` 建源笔记后，索引器按 §2.3.1.2 的统一 `assetId` 去重规则自动将新笔记关联到原 `LibraryEntry`，不产生重复行。

#### 2.3.6 回收站、恢复与资产 GC 精确边界

- **笔记移入回收站**：调用 `OutcomeService.act(outcomeId, { action: "archive", expectedRevision, clientRequestId })`（若已为 `archived`/`cancelled` 则幂等返回当前状态），自动触发 004.11 的共享记忆撤销并写入 `LibraryEntry.trashedAt`。
- **笔记恢复（同时支持 `archived` 与 `cancelled`）**：
  - 扩展 `apps/server/src/services/outcome-lifecycle.ts` 的 `unarchive` 分支：`if (row.kind === "note" && (row.status === "archived" || row.status === "cancelled")) return { status: "active", cancelledAt: null };`。
  - `POST /api/library/entries/:id/restore` 对笔记调用 `OutcomeService.act(outcomeId, { action: "unarchive", expectedRevision, clientRequestId })`，恢复为 `active`、清空 `cancelledAt` 与 `trashedAt`，并按 `syncToMemory` 自动重建共享记忆。
- **文件移入回收站 / 恢复 / 彻底删除**：
  - 移入回收站仅写 `LibraryEntry.trashedAt = now`；恢复仅清空 `trashedAt = null`；绝不删除原始 `ChannelMessage`、`OutcomeOutput`、`OutcomeEvidence` 或 `OutcomeHumanReceipt`。
  - 仅 `sourceKind === "direct_upload"` 且 `trashedAt != null` 的条目允许 `DELETE /api/library/entries/:id` 物理删除（级联删除其 `LibraryOutcomeLink`）；其余来源返回 `409 library_delete_not_allowed`。
- **资产 GC 精确保护（`apps/server/src/services/asset-retention.ts`）**：
  - `referencedAssetIdsSql` 仅新增两个分支（避免永久锁定已删除消息或已删群聊的孤儿资产）：
    1. `SELECT "assetRef"->>'assetId' AS "assetId" FROM "outcomego_outcome_output" WHERE "assetRef" IS NOT NULL AND jsonb_typeof("assetRef"->'assetId') = 'string'`
    2. `SELECT "assetId" FROM "outcomego_library_entry" WHERE "sourceKind" = 'direct_upload' AND "assetId" IS NOT NULL`
  - 发布新引用（`POST /api/library/files` 与 `materializeOutputAssets` 回写 `OutcomeOutput.assetRef`）时，均在事务内调用 `lockAssetReferences` + `assets.normalizeRefs`。

---

## 3. 组件和接口

### 3.1 数据库模型（`packages/db/prisma/schema.prisma`）

> 项目不采用 Prisma Migrate，通过 `bun run db:generate` 与 `bun run db:push` 同步 Schema；GIN 索引直接采用 Prisma 原生 `type: Gin` 声明。

#### 3.1.1 新增枚举与模型

```prisma
enum LibraryEntryKind {
  note
  file
  @@map("outcomego_library_entry_kind")
}

enum LibraryEntryOrigin {
  user
  bot
  @@map("outcomego_library_entry_origin")
}

enum LibrarySourceKind {
  outcome_note
  channel_message
  outcome_attachment
  outcome_output
  human_receipt
  direct_upload
  @@map("outcomego_library_source_kind")
}

enum LibraryOutcomeLinkRelation {
  attachment
  deliverable
  receipt
  manual
  @@map("outcomego_library_outcome_link_relation")
}

model LibraryEntry {
  id               String             @id @default(uuid()) @db.Uuid
  /// 消息来源为 NULL（兼容 required/disabled 两种认证模式），目标类复制 Outcome.ownerId，直接上传取请求 ownerId。
  ownerId          String?
  kind             LibraryEntryKind
  sourceKind       LibrarySourceKind
  origin           LibraryEntryOrigin
  /// 幂等去重键：note:<outcomeId> | msg:<messageId>:<assetId> | outcome-att:<outcomeId>:<assetId> | output:<outputId> | receipt:<receiptId>:<assetId> | upload:<entryId>
  dedupeKey        String             @unique
  title            String
  /// 笔记正文摘要（前 500 字）或文件描述；笔记全文检索联表查询 Outcome.description。
  searchSnippet    String             @default("")
  assetId          String?
  assetRef         Json?
  /// 独立保存文件元信息，确保未资产化或超大产物依然能显示文件名、MIME 与体积。
  fileName         String?
  mimeType         String?
  byteSize         Int?
  systemTags       String[]           @default([])
  tags             String[]           @default([])
  botId            String?            @db.Uuid
  bot              Bot?               @relation(fields: [botId], references: [id], onDelete: SetNull)
  channelId        String?            @db.Uuid
  channelMessageId String?            @db.Uuid
  channelMessage   ChannelMessage?    @relation(fields: [channelMessageId], references: [id], onDelete: SetNull)
  outcomeId        String?            @db.Uuid
  outcome          Outcome?           @relation(fields: [outcomeId], references: [id], onDelete: SetNull)
  workItemId       String?            @db.Uuid
  outputId         String?            @db.Uuid
  receiptId        String?            @db.Uuid
  pinnedAt         DateTime?
  lastOpenedAt     DateTime?
  trashedAt        DateTime?
  createdAt        DateTime           @default(now())
  /// 刻意不使用 @updatedAt：仅在内容/标题/标签等业务内容变化时显式更新，置顶/访问/回收/回填不改写排序时间。
  updatedAt        DateTime           @default(now())
  outcomeLinks     LibraryOutcomeLink[]

  @@index([ownerId, trashedAt, pinnedAt, updatedAt, id], map: "outcomego_library_entry_browse_idx")
  @@index([ownerId, kind, origin, trashedAt, updatedAt, id], map: "outcomego_library_entry_scope_idx")
  @@index([ownerId, trashedAt, lastOpenedAt, id], map: "outcomego_library_entry_recent_idx")
  @@index([assetId], map: "outcomego_library_entry_asset_id_idx")
  @@index([outcomeId], map: "outcomego_library_entry_outcome_id_idx")
  @@index([channelMessageId], map: "outcomego_library_entry_channel_message_id_idx")
  @@index([outputId], map: "outcomego_library_entry_output_id_idx")
  @@index([systemTags], type: Gin, map: "outcomego_library_entry_system_tags_gin_idx")
  @@index([tags], type: Gin, map: "outcomego_library_entry_tags_gin_idx")
  @@map("outcomego_library_entry")
}

model LibraryOutcomeLink {
  id        String                     @id @default(uuid()) @db.Uuid
  entryId   String                     @db.Uuid
  entry     LibraryEntry               @relation(fields: [entryId], references: [id], onDelete: Cascade)
  outcomeId String                     @db.Uuid
  outcome   Outcome                    @relation(fields: [outcomeId], references: [id], onDelete: Cascade)
  relation  LibraryOutcomeLinkRelation
  createdAt DateTime                   @default(now())

  @@unique([entryId, outcomeId, relation], map: "outcomego_library_outcome_link_unique")
  @@index([outcomeId, createdAt], map: "outcomego_library_outcome_link_outcome_idx")
  @@map("outcomego_library_outcome_link")
}
```

#### 3.1.2 既有模型补齐（确保 `prisma validate` 零 P1012 错误）

- `model Bot` 新增反向关系：`libraryEntries LibraryEntry[]`
- `model Outcome` 新增反向关系：`libraryEntries LibraryEntry[]`、`libraryLinks LibraryOutcomeLink[]`
- `model ChannelMessage` 新增反向关系：`libraryEntries LibraryEntry[]`
- `model OutcomeOutput` 新增字段：
  - `assetRef Json?`
  - `fileMeta Json?`（`{ fileName: string; mimeType: string; byteSize: number }`）

### 3.2 HTTP API 与共享契约（`packages/contracts/src/library.ts` & `apps/server/src/routes/library.ts`）

> 说明：`apps/server/src/main.ts:115` 会将请求路径中的 `/api/v0/` 统一归一化为 `/api/`。因此客户端通过 `/api/v0/library/...` 与 `/api/v0/outcomes/...` 调用，服务端 `routes/library.ts` 统一匹配归一化后的 `/api/library/...` 与 `/api/outcomes/...`。

#### 3.2.1 核心 TypeScript 契约定义

```ts
export const LIBRARY_SCOPES = ["all", "notes", "user_sent", "bot_sent", "trash"] as const;
export type LibraryScope = (typeof LIBRARY_SCOPES)[number];

export const LIBRARY_SORTS = ["recent", "created", "opened"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export const LIBRARY_SYSTEM_TAG_KEYS = [
  "sys:doc",
  "sys:slides",
  "sys:sheet",
  "sys:image",
  "sys:site_code",
  "sys:media",
  "sys:archive",
  "sys:deliverable",
  "sys:linked",
] as const;
export type LibrarySystemTagKey = (typeof LIBRARY_SYSTEM_TAG_KEYS)[number];

export interface LibraryEntryBotView {
  id: string;
  name: string;
  avatarColor: string;
  hasAvatar: boolean;
  updatedAt: string;
}

export interface LibraryFileMetaView {
  fileName: string;
  mimeType: string;
  byteSize: number;
}

export interface LibraryLinkedOutcomeView {
  id: string;
  title: string;
  kind: OutcomeKind;
  status: OutcomeStatus;
  /** self: 笔记自身; child: 笔记拆出的子目标; parent_note: 关联目标的来源笔记; attachment/deliverable/receipt/manual: LibraryOutcomeLink */
  relation: "self" | "child" | "parent_note" | "attachment" | "deliverable" | "receipt" | "manual";
  removable: boolean; // 仅 relation === "manual" 为 true
}

export interface LibraryEntryView {
  id: string;
  kind: "note" | "file";
  sourceKind: "outcome_note" | "channel_message" | "outcome_attachment" | "outcome_output" | "human_receipt" | "direct_upload";
  origin: "user" | "bot";
  title: string;
  searchSnippet: string;
  assetRef: AssetRef | null;
  file: LibraryFileMetaView | null;
  /** 仅当 sourceKind === "outcome_output" 且 outcomeId/outputId 存在时非空，供超大产物受控下载 */
  outputFileUrl: string | null;
  /** 是否可通过 POST /materialize 立即入库后预览（outcome_output 且 assetRef === null 且未超限） */
  canMaterialize: boolean;
  outcomeId: string | null;
  outcomeRevision: number | null;
  outcomeStatus: OutcomeStatus | null;
  /** 回收站内是否支持恢复：非笔记文件始终 true；笔记在 archived/cancelled 均 true */
  canRestore: boolean;
  /** 仅回收站内 direct_upload 为 true */
  canDeletePermanently: boolean;
  channelId: string | null;
  channelMessageId: string | null;
  /** 原频道是否未归档且可跳转 */
  channelAvailable: boolean;
  bot: LibraryEntryBotView | null;
  /** 含动态派生的 sys:linked */
  systemTags: LibrarySystemTagKey[];
  tags: string[];
  linkedOutcomes: LibraryLinkedOutcomeView[];
  /** 仅 kind === "note" 非空：关联子目标数（不含 archived/cancelled）与下钻产物文件数 */
  noteChildSummary: { outcomeCount: number; deliverableCount: number } | null;
  pinnedAt: string | null;
  lastOpenedAt: string | null;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryTagFacetView {
  key: string; // sys:* 或自定义标签原文
  kind: "system" | "custom";
  count: number;
}
```

#### 3.2.2 端点清单与语义约束

| 方法与归一化路径 | 入参 / 查询参数 | 响应与语义 |
| --- | --- | --- |
| `GET /api/library/entries` | `scope`（默认 `all`）、`tag`（可重复多次，AND 语义）、`q`（≤ 200 字，自动转义 `%`/`_`）、`botId`（UUID）、`outcomeId`（UUID）、`includeChildOutcomes`（`true`/`false`，默认 `false`）、`sort`（`recent`/`created`/`opened`，默认 `recent`）、`cursor`（UTF-8 `base64url` JSON）、`limit`（1–100，默认 40，越界返回 400） | `{ items: LibraryEntryView[], nextCursor: string \| null, facets: LibraryTagFacetView[], scopeCounts: Record<LibraryScope, number> }`。`facets` 基于当前 `scope` + `botId` + `outcomeId` + `q` 计算（**不叠加 `tag` 自身过滤**），方便用户自由切换与组合标签。搜索覆盖 `title`、`Outcome.description`（左连接全文）、关联 `Outcome.title`、`Bot.name` 与 `tags`。排序在非回收站视图置顶优先（`pinnedAt IS NOT NULL DESC, pinnedAt DESC`），再按对应时间列 + `id DESC` 做 keyset 分页。 |
| `GET /api/library/entries/recent` | `limit`（1–50，默认 15） | `{ items: LibraryEntryView[], total: number }`；仅返回 `trashedAt IS NULL AND lastOpenedAt IS NOT NULL`，按 `lastOpenedAt DESC, id DESC`；`total` 为总已访问未回收条目数。 |
| `POST /api/library/files` | `{ attachments: AssetRef[] (1–20), tags?: string[] (≤50, ≤40字, 禁 sys:), linkOutcomeIds?: Uuid[] (≤20), clientRequestId: string }` | 复用 `IdempotencyRecord` 幂等；事务内校验所有 `linkOutcomeIds` 均归属当前 owner（任意无效则整体 404 回滚）；调用 `lockAssetReferences` + `assets.normalizeRefs` 后建 `direct_upload` 条目（`lastOpenedAt = now`）及 `manual` 关联；返回 `201 { items: LibraryEntryView[] }`。 |
| `PATCH /api/library/entries/:id` | `{ tags: string[], expectedRevision?: number, clientRequestId: string }` | 仅更新自定义标签（禁止在回收站内调用，返回 `409 library_entry_trashed`）。笔记条目经 `OutcomeService.update` 更新 `Outcome.tags`（未传 `expectedRevision` 时服务端读取当前版本，冲突返回 `409 outcome_revision_conflict`），并在同一事务内通过 `OutcomeService` 挂钩同步索引；文件条目直接更新 `LibraryEntry.tags` 与 `updatedAt = now`。 |
| `POST /api/library/entries/:id/materialize` | 无请求体 | 仅适用于 `sourceKind === "outcome_output"`；若已有 `assetRef` 直接幂等返回；若未超限则同步调用 `materializeOutputAssets` 入库并返回最新 `LibraryEntryView`；超限返回 `413 asset_too_large`，磁盘缺失返回 `404 output_file_missing`。 |
| `POST /api/library/entries/:id/pin` | `{ pinned: boolean }` | 更新 `pinnedAt`（`now` / `null`），**不改写 `updatedAt`**，返回最新 `LibraryEntryView`。 |
| `POST /api/library/entries/:id/open` | 无请求体 | 更新 `lastOpenedAt = now`，**不改写 `updatedAt`**，返回 `{ ok: true, lastOpenedAt }`。 |
| `POST /api/library/entries/:id/trash` | `{ expectedRevision?: number, clientRequestId: string }` | 笔记调 `OutcomeService.act({ action: "archive" })`（已归档/取消幂等返回）；文件设 `trashedAt = now`（不改 `updatedAt`）；返回最新 `LibraryEntryView`。 |
| `POST /api/library/entries/:id/restore` | `{ expectedRevision?: number, clientRequestId: string }` | 笔记调 `OutcomeService.act({ action: "unarchive" })`（同时支持 `archived` 与 `cancelled`，清空 `cancelledAt` 与 `trashedAt`）；文件清空 `trashedAt = null`；返回最新 `LibraryEntryView`。 |
| `DELETE /api/library/entries/:id` | 无请求体 | 仅允许 `sourceKind === "direct_upload" && trashedAt !== null`，否则返回 `409 library_delete_not_allowed`；物理删除条目与关联，返回 `{ deleted: true }`。 |
| `POST /api/library/entries/:id/links` | `{ outcomeId: Uuid }` | 校验 `outcomeId` 归属当前 owner；创建 `LibraryOutcomeLink(relation="manual")`（幂等），返回最新 `LibraryEntryView`。 |
| `DELETE /api/library/entries/:id/links/:outcomeId` | 无请求体 | 删除 `relation = "manual"` 关联；不存在时幂等返回 `{ removed: false, entry }`；若仅存在系统关联则返回 `409 library_system_link_locked`。 |
| `GET /api/outcomes/:outcomeId/outputs/:outputId/file` | `?download=1`（可选） | 受控流式下载目标工作区产物文件，校验归属与 `realpath(workspaceRoot)/outcomes/<oid>/<wid>`，复用 `asset-http.ts` 安全头。 |

#### 3.2.3 Client SDK 与桌面端接入

- 新增 `packages/client-core/src/library.ts`，封装上述全部方法与 `outcomeOutputFileUrl(outcomeId, outputId, download?)`，组合进 `packages/client-core/src/client.ts` 的 `createOutcomeGoClient`（挂载为 `client.library`）。
- 桌面端 `apps/desktop/src/renderer/client/outcomego-api.ts` 通过既有 `...outcomeGoClient` 自动获得 `api.library`，无需重复手写请求层。

### 3.3 桌面端组件架构与交互契约

#### 3.3.1 导航升级、深链归一化与自动刷新

- `apps/desktop/src/renderer/lib/outcome-target.ts`：
  - `OUTCOME_WORKSPACE_SECTIONS` 将 `"notes"` 升级为 `"library"`，新增可选 `libraryScope?: LibraryScope`。
  - `parseDesktopOutcomeTarget` 在校验 `section` 白名单**之前**，先将旧值 `section: "notes"` 归一化为 `{ section: "library", libraryScope: "notes" }`，并白名单校验与透传 `libraryScope`，确保经 `apps/desktop/src/preload/index.ts` 二次解析后 100% 幂等。
- `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/outcome-workspace.tsx`：
  - 选项卡顺序：`Dashboard` / `All` / **`Materials`**（图标 `FolderOpen`，对应 `section: "library"`） / `Needs attention` / `Calendar`。
  - 选中 `library` 时与 `calendar` 一致，直接挂载在 `.outcome-page-content` 之外的**全宽容器**中。
  - `onOpenChannel` 签名扩展为 `(channelId: string, messageId?: string) => void`，并在 `apps/desktop/src/renderer/App.tsx` 接入现有消息定位能力（`App.tsx:1455` 附近），实现跳转到来源消息上下文。
- **自动刷新保活**：`LibraryWorkspace` 接管原 `OutcomeList` 的全部刷新源——`refreshVersion` prop、`onBusyChange` 回调、`subscribeOutcomeListRefresh` 事件总线、窗口重新聚焦及 30 秒低开销轮询——刷新时保持当前筛选、已加载页与滚动位置不抖动，并在顶部触发新请求时使用单调递增 `requestSeq` 丢弃过期乱序响应。

#### 3.3.2 组件拆分与 `LibraryWorkspace` Props 契约

目录：`apps/desktop/src/renderer/components/outcomego/outcomes/library/`

```ts
export interface LibraryWorkspaceProps {
  bots: readonly OutcomeExecutionBot[];
  initialScope?: LibraryScope;
  refreshVersion: number;
  onBusyChange?: (busy: boolean) => void;
  onOpenOutcome: (outcomeId: string) => void;
  onOpenChannel?: (channelId: string, messageId?: string) => void;
  onStartGo: (prefill?: { attachments?: readonly AssetRef[] }) => void;
}
```

| 组件文件（均位于 `outcomes/library/`） | 职责与关键交互细节 |
| --- | --- |
| `library-workspace.tsx` | 顶层双栏容器；管理 `scope`、`selectedTags`、`query`（250ms 防抖）、`botId`、`sort`、`viewMode`、`sidebarCollapsed`、`templatesDismissed`、`items`、`facets`、`recentItems`；处理全区拖放上传（检测 `DataTransfer.types.includes("Files")` 并 `preventDefault` 阻止默认打开）；协调所有写操作后的局部/列表/最近/facets 刷新。 |
| `library-sidebar.tsx` | 左侧导航栏（宽 `232px`，窗宽 `< 840px` 自动折叠收起以适配 `512px` 最小窗宽）：顶部「+ 创建」按钮、4 个主分类（全部 / 笔记 / 我发送的 / Bot发送的）、「最近」分组（默认 5 条 + 展开/收起切换，最多 15 条）、底部固定「回收站」入口。 |
| `library-toolbar.tsx` | 顶部标题 + 搜索框 + 「创建 ▾」菜单（新建笔记 / 上传文件 / Go 随手记）；下方扁平标签筛选栏（「不限」胶囊 + 有内容的系统/自定义标签，>8 个折叠至带搜索框的「更多标签 ▾」弹层，已选且计数为 0 的标签保留可见）；右侧 Bot 筛选、排序选择（最近更新 / 创建时间 / 最近访问）与列表/网格切换按钮。 |
| `library-templates.tsx` | 仅在 `all` / `notes` 且未关闭时显示的可折叠「从模板开始 ×」卡片区，内置 3 套中英文双语 Markdown 模板（待办事项清单、会议纪要、调研简报）及「新建空白笔记」入口；点击调用 `POST /api/v0/outcomes`（顶层 `syncToMemory: true`）创建后立即打开笔记详情。 |
| `library-list-view.tsx` & `library-grid-view.tsx` | 高密度列表视图与自适应卡片网格视图；清晰呈现图标/懒加载缩略图、标题/文件名、相对时间、文件大小（未资产化产物也展示体积）、所有者（你 / `ExecutionAvatar` + Bot 名）、最多 2 个标签胶囊 + `+N` 提示、关联摘要徽章与「⋯」更多操作菜单。网格/列表图片缩略图采用 `IntersectionObserver` 可见区懒加载 + 最多 6 路并发信号量，`byteSize > 10 MB` 图片直接降级为图标展示。 |
| `library-file-icon.tsx` | 统一类型视觉图标（笔记、PDF、PPTX、DOCX、XLSX、图像、代码/网页、音视频、ZIP、通用文件），兼容明暗双主题。 |
| `library-upload-dialog.tsx` | 批量文件上传面板（拖放或选文件触发）：校验大小（普通 25 MB / 视频 200 MB）与单次数量（≤ 20），支持上传前可选附加自定义标签或关联目标，展示逐文件上传进度条、部分失败汇总与单文件重试按钮。 |
| `library-tag-popover.tsx` | 轻量标签编辑浮层（仅非回收站条目可打开）：只读展示系统自动标签，支持添加/删除自定义标签（实时校验 ≤ 40 字、≤ 50 个、禁 `sys:`），提交后即时刷新列表与顶部 `facets`。 |
| `library-link-dialog.tsx` | 关联目标/笔记弹窗：复用既有 `api.outcomes.list({ query })` 搜索并勾选目标/笔记；系统自带关联带锁图标禁止解绑，手动关联支持一键添加/移除。 |
| `library-note-index-popover.tsx` | 笔记条目的「三元索引快捷浮层」：展示关联子目标及各目标下的产物文件，支持一键打开目标或直接预览/下载产物。 |
| `outcome-materials-panel.tsx` | 独立「关联资料与产物」详情面板，**同时挂载于 `OutcomeDetail` 与 `ScheduledOutcomeDetail`**；调用 `api.library.list({ outcomeId, includeChildOutcomes: outcome.kind === "note" })` 展示关联资料、按子目标分组的产物文件，提供直接预览、下载、「手动关联资料」与打开来源笔记。 |
| `library.css` | 资料空间专属样式变量与明暗双主题布局规则。 |

#### 3.3.3 点击行为与持久化偏好矩阵

- **点击行为**：
  - 点击**笔记**（主视图或「最近」）：调 `markOpened` 并打开 `OutcomeDetail`（`NotePanel` 补充标题输入框与正文编辑）。
  - 点击**具备 `assetRef` 的文件**：调 `markOpened` 并直接打开 `FileAttachmentPreview`；其中 ZIP/压缩包（对齐 `open-asset.ts:39`）仅展示下载动作，不展示「用默认应用打开」。
  - 点击**`canMaterialize === true` 的目标产物**：显示短暂加载态 → 调 `POST /materialize` 获取 `assetRef` → 调 `markOpened` → 打开 `FileAttachmentPreview`。
  - 点击**超大目标产物（`assetRef === null && !canMaterialize`）**：打开文件信息提示框，展示文件名、体积与「下载」按钮（走受控 `outputFileUrl` 经主进程白名单下载），隐藏「基于此资料发起 Go」。
  - 点击**回收站条目**：笔记/文件支持只读查看或提示「恢复后即可编辑与操作」；回收站内禁用编辑标签与置顶；仅 `canDeletePermanently === true` 显示「彻底删除」并弹出二次确认框。
  - **多目标徽章**：单关联点击直接打开目标，多关联点击弹出子菜单选择要打开的目标。
- **状态持久化（`localStorage`）**：
  - `outcomego.library.viewMode`（`"list" | "grid"`，默认 `"list"`）
  - `outcomego.library.sidebarCollapsed`（`"0" | "1"`）
  - `outcomego.library.templatesDismissed`（`"0" | "1"`）
  - `scope` / `selectedTags` / `query` 为会话内存态，切换选项卡返回时重置或按 `initialScope` 初始化，避免旧筛选悄悄隐藏新资料。

#### 3.3.4 国际化规范（同步门禁）

- CI 强制执行 `bun run check:i18n`（`scripts/check/i18n-catalog.ts`），因此 **阶段 4 的每个 UI 子任务提交时必须同步补全 `apps/desktop/src/renderer/lib/i18n-catalog.ts`**，不得推迟至阶段 5。
- 避免复用 `"Open"`（在现有词典中译为「待处理」），打开资料/目标统一使用独立英文键如 `"Open material"` / `"Open item"`。
- 顶部标签栏重置胶囊使用 `"Any"`（「不限」），与左侧主分类 `"All"`（「全部」）区分不撞名。

---

## 4. 数据与状态模型

### 4.1 主分类与归属判定真值表

| 来源场景 | `kind` | `sourceKind` | `origin` | `ownerId` | 主分类可见性 | 右侧所有者显示 |
| --- | --- | --- | --- | --- | --- | --- |
| 用户创建的笔记 | `note` | `outcome_note` | `user` | `Outcome.ownerId` | 全部、笔记 | 用户头像 + 你 |
| Bot 创建的笔记 | `note` | `outcome_note` | `bot` | `Outcome.ownerId` | 全部、笔记 | Bot 头像 + Bot 名 |
| 用户在可见频道发附件（`sender="user" AND senderBotId IS NULL`） | `file` | `channel_message` | `user` | `NULL` | 全部、我发送的 | 用户头像 + 你 |
| Bot 在私聊或 A2A（仅 `a2a:out:*`）发附件 | `file` | `channel_message` | `bot` | `NULL` | 全部、Bot发送的 | Bot 头像 + Bot 名 |
| Bot 间私信接收方镜像（`a2a:in:*` / `fromAgent`） | — | **跳过不入库** | — | — | 不可见 | — |
| 用户建目标/Go/笔记附带的文件 | `file` | `outcome_attachment`（或复用已有条目） | `user` | `Outcome.ownerId` | 全部、我发送的 | 用户头像 + 你 |
| Bot 建目标/笔记附带的文件 | `file` | `outcome_attachment`（或复用已有条目） | `bot` | `Outcome.ownerId` | 全部、Bot发送的 | Bot 头像 + Bot 名 |
| Bot 执行工作项产出文件（`OutcomeOutput(file)`） | `file` | `outcome_output` | `bot` | `Outcome.ownerId` | 全部、Bot发送的 | Bot 头像 + Bot 名 |
| 人工任务回执附件 | `file` | `human_receipt`（或复用已有条目） | `user` | `Outcome.ownerId` | 全部、我发送的 | 用户头像 + 你 |
| 资料空间直接上传的文件 | `file` | `direct_upload` | `user` | 请求 `ownerId` | 全部、我发送的 | 用户头像 + 你 |

### 4.2 游标编码与去重生命周期

- **UTF-8 安全游标**：使用 `Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")` 编码与解码（绝不使用仅支持 Latin-1 的 `btoa`），载荷结构为 `{ pinned: boolean; pinnedAt: string | null; ts: string; id: string }`；游标格式非法或签名/字段校验失败返回 `400 invalid_library_cursor`，前端捕获后自动清空游标重拉首页。
- **回收站状态迁移**：
  - 笔记：`active` ⇄ `archived`（经 `archive` / `unarchive`），`cancelled` → `active`（经扩展后的 `unarchive`，清空 `cancelledAt`）。
  - 文件：`trashedAt = null` ⇄ `trashedAt = now`；仅 `direct_upload` 且 `trashedAt != null` 可物理删除。

---

## 5. 错误处理

| 场景 | HTTP 状态码与错误码 | 系统行为与前端反馈 |
| --- | --- | --- |
| 请求未登录或会话过期 | `401 unauthorized` | 复用现有全局登录拦截 |
| 游标非法或字段损坏 | `400 invalid_library_cursor` | 前端自动重置游标重新加载首页 |
| 分页 `limit` 越界或标签校验失败（>40字 / >50个 / 含 `sys:`） | `400 invalid_request` | 表单/浮层内联展示明确提示 |
| 目标/条目不存在或非当前 owner | `404 library_entry_not_found` / `404 outcome_not_found` / `404 output_not_found` | 提示条目不存在并刷新当前列表 |
| 工作区产物文件在磁盘上已缺失 | `404 output_file_missing` | 预览/下载提示原文件已从工作区移除 |
| 产物文件请求路径越界或符号链接逃逸 | `403 output_path_forbidden` | 拒绝读取并记告警日志 |
| 回收站内尝试编辑标签或置顶 | `409 library_entry_trashed` | 前端隐藏操作，接口返回 409 |
| 笔记标签更新或回收/恢复发生并发版本冲突 | `409 outcome_revision_conflict` | 提示内容已更新并刷新条目后重试 |
| 尝试彻底删除非 `direct_upload` 或未进回收站条目 | `409 library_delete_not_allowed` | 提示仅独立上传且已进回收站的资料支持彻底删除 |
| 尝试解绑系统自带关联 | `409 library_system_link_locked` | 弹窗内锁定不可移除，接口返回 409 |
| 目标产物或上传文件超限（普通 >25MB / 视频 >200MB） | `413 asset_too_large` | 上传提示超限并支持跳过；产物保留为受控下载模式 |
| 后台回填或事务外资产化单条失败 | 非阻塞，记结构化告警日志 | 跳过单条继续处理其余记录，不影响主流程 |

---

## 6. 正确性属性

1. **属性 1（极简四分类互斥与完整覆盖）**：任意未移入回收站的 `LibraryEntry` 必在 `all` 中出现，且在 `notes`、`user_sent`、`bot_sent` 三者中严格恰好命中 1 个（笔记无论用户或 Bot 创建均命中 `notes`；文件按 `origin` 互斥命中 `user_sent` 或 `bot_sent`）。
2. **属性 2（同 `assetId` 无重复行与 A2A 无误归类）**：对话目标模式发附件、基于资料发起 Go、多目标引用同一资产均只产生 1 条 `LibraryEntry` + 多条 `LibraryOutcomeLink`；Bot 间私信接收方镜像行（`fromAgent` / `sender="user" AND senderBotId IS NOT NULL`）绝不进入资料空间。
3. **属性 3（单向/双向三元索引一致性）**：任意笔记拆出的子目标产生的 `OutcomeOutput(kind="file")` 必能在 `?outcomeId=<noteId>&includeChildOutcomes=true` 与笔记三元浮层中可见；移除目标附件或删除群聊后，无剩余引用的条目同步清理、仍关联其他目标的条目保留。
4. **属性 4（事务外资产化零回滚与 GC 防误删）**：`settleOutcomeWorkItem` 绝不因大文件入库超时而失败；`OutcomeOutput.assetRef` 与 `direct_upload` 资产在 `asset-retention.ts` 清理周期中 100% 受保护，且发布引用受 `lockAssetReferences` 保护。
5. **属性 5（时间戳与回填幂等稳定）**：置顶、打开访问、移入/恢复回收站、重复执行回填均不改写历史条目的 `updatedAt` 与 `createdAt`，不覆盖文件自定义标签、置顶与回收站状态。
6. **属性 6（笔记回收站全状态可恢复）**：`archived` 与 `cancelled` 笔记均在回收站可见且均可通过 `unarchive` 恢复为 `active`，并按 `syncToMemory` 保持与共享记忆 `user:notes` 一致。
7. **属性 7（路径安全与下载白名单闭合）**：任何尝试逃逸 `realpath(workspaceRoot)/outcomes/<outcomeId>/<workItemId>` 的请求必返回 `403`；Electron 主进程仅放行 `/api/v0/assets/<64hex>` 与 `/api/v0/outcomes/<uuid>/outputs/<uuid>/file`。

---

## 7. 测试策略

### 7.1 单元测试

- `packages/contracts/test/library.test.ts`（计划新增）：覆盖 `deriveLibrarySystemTags` 全格式/MIME/优先级矩阵、笔记不打格式标签、标签校验（40 字 / 50 个 / 禁 `sys:`）、UTF-8 中文游标编解码、`LibraryScope` Schema。
- `apps/server/test/library-output-file.test.ts`（计划新增）：覆盖 `materializeOutputAssets`（正常入库、超限降级、文件缺失不报错、重复调用幂等）与受控端点路径防穿越（`..`、工作项目录外符号链接返回 403、安全响应头验证）。
- `packages/messaging/test/library-indexer.test.ts`（计划新增）：覆盖单/复数附件提取、跳过 `fromAgent` 镜像行、跳过 `imessage` 草稿附件、`assetId` 复用去重、回执文件名复用与 MIME 兜底、幂等重跑不覆盖用户状态。
- `apps/desktop/test/download-assets.test.ts` & `apps/desktop/test/asset-downloads.test.ts`：扩展测试精确放行 `/api/v0/outcomes/<uuid>/outputs/<uuid>/file` 并拒绝越权/畸形路径。

### 7.2 隔离 PostgreSQL 集成测试（必须设置 `OUTCOMEGO_TEST_DATABASE_URL` 且确认 0 skip）

- `apps/server/test/outcome-asset-retention.integration.test.ts`（扩展既有测试）：验证 `OutcomeOutput.assetRef` 与 `LibraryEntry(direct_upload)` 不被 GC 误删，而彻底删除 `direct_upload` 后的孤儿资产可被正常回收，且已删群聊的聊天资产不被 `LibraryEntry` 永久锁死。
- `apps/server/test/library-service.integration.test.ts`（计划新增）：
  - 全写入路径真实触发验证：Bot 私聊发附件（`sendVisible`）、Bot A2A 点对点发附件（仅 1 条 Bot 条目，无用户镜像行）、用户发附件（含历史单数 `metadata.attachment`）、目标模式同附件零重复、`settleOutcomeWorkItem` + `materializeOutputAssets`、人工回执文件名兜底、群删除与附件替换同步清理。
  - 查询与写操作验证：required 与 disabled 两种认证模式下 `ownerId IS NULL OR ownerId = :ownerId` 均可见；4 主分类互斥；动态 `sys:linked`；重复 `tag=` AND 组合；全文搜索笔记长正文（>500 字）与 `%`/`_` 转义；`facets` 不受当前 `tag` 过滤清空；置顶/访问不改 `updatedAt`；`archived` 与 `cancelled` 笔记经 `unarchive` 恢复并同步共享记忆；`direct_upload` 幂等与彻底删除。
  - **10,000 条级性能基准用例**：插入 10,000 条混合资料并验证常见分类+标签+关键词首屏查询（40 条）耗时 `< 300ms`。
- `apps/server/test/library-routes.integration.test.ts`（计划新增）：覆盖全部 `/api/v0/library/*` 与 `/api/v0/outcomes/:oid/outputs/:id/file` HTTP 状态码、鉴权与错误码。
- `packages/client-core/test/library-client.test.ts`（计划新增）：验证重复 `tag=` 参数编码、鉴权头透传与 `outcomeOutputFileUrl` 构造。

### 7.3 前端组件与架构门禁测试

- `apps/desktop/test/outcome-workspace-navigation.test.tsx`（适配更新）：验证 `Materials` 选项卡、旧 `section: "notes"` 归一化与 `libraryScope` 经 `preload` 二次解析幂等。
- `apps/desktop/test/library-workspace.test.tsx`（计划新增）：覆盖 4 主分类切换、顶部标签筛选（含计数为 0 的已选标签与「更多标签」）、列表/网格切换与持久化、拖放上传进度与失败重试、标签编辑、按需入库预览、超大产物下载降级、ZIP 仅下载、`GoIntakeForm` 透传 `AssetRef`（零重传）、`NotePanel` 标题编辑、`OutcomeMaterialsPanel` 在 `OutcomeDetail` 与 `ScheduledOutcomeDetail` 渲染、回收站恢复 `archived`/`cancelled` 笔记与 `direct_upload` 二次确认彻底删除、过期乱序响应丢弃。
- 仓库全局架构与 i18n 门禁：`bun run check:architecture`（含 `check:i18n`）、`bun run typecheck`、`bun --filter @outcomego/desktop build`。

### 7.4 需求—设计—任务—测试追踪矩阵

| 需求编号 | 设计章节 | 实施任务 | 验证方式 |
| --- | --- | --- | --- |
| 需求 1（1.1–1.5） | §2.3.4, §3.3.1–§3.3.4 | 4.1, 4.2, 4.3 | `outcome-workspace-navigation.test.tsx`、`library-workspace.test.tsx` |
| 需求 2（2.1–2.6） | §2.3.1–§2.3.2, §3.1, §4.1 | 1.1, 1.2, 2.1, 2.2, 4.2 | `library.test.ts`、`library-indexer.test.ts`、`library-service.integration.test.ts` |
| 需求 3（3.1–3.5） | §2.3.5, §3.2, §3.3.2 | 2.3, 3.1, 3.2, 4.3, 4.4 | `library-service.integration.test.ts`、`library-workspace.test.tsx` |
| 需求 4（4.1–4.6） | §2.3.3, §2.3.6, §3.2, §3.3.3 | 1.2, 1.3, 3.1, 3.2, 3.3, 4.3 | `library-output-file.test.ts`、`outcome-asset-retention.integration.test.ts`、`download-assets.test.ts` |
| 需求 5（5.1–5.6） | §2.3.5, §3.2, §3.3.2–§3.3.3 | 2.3, 3.1, 4.2, 4.3 | `library-routes.integration.test.ts`、`library-workspace.test.tsx` |
| 需求 6（6.1–6.4） | §2.3.4, §3.2, §3.3.2, §4.2 | 1.1, 2.3, 3.1, 4.2 | `library-service.integration.test.ts`、`library-workspace.test.tsx` |
| 需求 7（7.1–7.4） | §2.3.6, §3.2, §4.2 | 2.3, 3.1, 4.3 | `library-service.integration.test.ts`、`library-workspace.test.tsx` |
| 非功能需求 1–3 | §2.3.1–§2.3.3, §3.1, §3.3.2, §3.3.4, §5 | 1.2, 1.3, 2.1, 2.2, 2.3, 4.1–4.4, 5.1–5.2 | 10k 基准用例、路径安全单测、`bun run check:architecture` |

---

## 8. 风险、兼容策略与待确认项

### 8.1 风险与缓解

1. **`packages/contracts` 导出变更与远端 Debug Computer 同步**：若 `packages/contracts/package.json` 或 `packages/contracts/src/index.ts` 新增导出且远端 Computer 运行时依赖 `@outcomego/contracts`，按仓库 `AGENTS.md` 在联调前先用 `rsync -n` 检查差异，并在征得用户明确同意后再同步重建远端 `computer` 与 `computer-memory-init`。
2. **工作区大文件并发资产化 IO 峰值**：`materializeOutputAssets` 串行逐文件处理（单 worker 内并发度为 1），回填阶段 B 批大小 ≤ 200，避免磁盘与数据库写入尖峰。
3. **移动端零破坏兼容**：`OutcomeOutputView` 仅追加可选字段（`assetRef?`、`fileMeta?`）；经核实 Kotlin 端开启 `ignoreUnknownKeys`（`Transport.kt:66`），iOS 端使用 Swift `Decodable` 自动忽略未知键（`apps/ios/Sources/Core/Models.swift:538`），均无需改动移动端即可无缝解码。

### 8.2 已确认的设计裁决（无未决阻塞项）

- 一级主分类锁定为 4 项：**全部 / 笔记 / 我发送的 / Bot发送的**（外加「最近」与「回收站」），细分维度全部由标签承载。
- Bot 创建的笔记归入「笔记」主分类，不重复归入「Bot发送的」，且每条笔记与文件独立展示所有者（用户 / Bot）。
- 回收站同时支持恢复 `archived` 与 `cancelled` 笔记（扩展 `outcome-lifecycle.ts` 的 `unarchive`）。
- 「全部」主分类下，一条笔记及其附带的文件各自独立占一行并通过三元索引互通。
