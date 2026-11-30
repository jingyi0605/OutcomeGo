# 任务清单 - 资料空间与全量资料聚合（人话版）

状态：Completed

## 这份文档是干什么的

这份清单把「目标管理笔记选项卡升级为资料空间」拆成 5 个可顺序落地的阶段。每一项任务都标明了改动文件、技术边界、依赖关系和**可直接执行的验证命令**，确保实施者无需靠猜即可一次做对。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `DONE`：已完成并通过全部验证
- `BLOCKED`：被前置条件卡住

---

## 阶段 1：共享契约、数据库模型与目标产物资产化基础

- [x] 1.1 定义资料空间共享契约、统一自动贴标规则与 UTF-8 游标工具
  - 状态：DONE
  - 实测：`bun test packages/contracts/test/library.test.ts && bun --filter @outcomego/contracts typecheck` 通过。12 项单测通过，0 失败、0 跳过，类型检查退出码为 0。
  - 补充回归：`bun test packages/contracts/test` 通过，47 个文件共 371 项通过，0 失败、0 跳过。
  - 这一步到底做什么：新建 `packages/contracts/src/library.ts` 并从 `packages/contracts/src/index.ts` 与 `packages/contracts/package.json` 导出；定义 4 主分类 + 回收站枚举（`LIBRARY_SCOPES`）、排序枚举（`LIBRARY_SORTS`）、9 个系统自动标签常量（`LIBRARY_SYSTEM_TAG_KEYS`）、完整请求/响应 DTO（含 `LibraryEntryView`、`LibraryTagFacetView`、`LibraryEntryBotView`、`LibraryFileMetaView`、`LibraryLinkedOutcomeView`）、自定义标签校验（对齐现有 1–40 字符、最多 50 个、禁 `sys:` 前缀）、`deriveLibrarySystemTags` 纯函数（完整扩展名/MIME 优先级表、笔记不打格式标签）以及 UTF-8 `base64url` 游标编解码工具；并在 `packages/contracts/src/outcomes.ts` 的 `OutcomeOutputView` 追加可选 `assetRef?` 与 `fileMeta?`。
  - 做完你能看到什么：前后端和 SDK 共享同一套强类型契约，标签规则与游标编解码经过单元测试验证且支持中文。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 术语表、需求 2 / 验收 2.4、需求 5 / 验收 5.4、需求 6 / 验收 6.1–6.2
    - `design.md` §2.3.4「极简 4 主分类与扁平标签筛选模型」、§3.2.1「核心 TypeScript 契约定义」、§4.2
  - 主要改哪里：
    - `packages/contracts/src/library.ts`（新增）
    - `packages/contracts/src/outcomes.ts`
    - `packages/contracts/src/index.ts`
    - `packages/contracts/package.json`
    - `packages/contracts/test/library.test.ts`（新增）
  - 这一步先不做什么：不改数据库，不写服务端业务逻辑。
  - 怎么算完成：
    1. `deriveLibrarySystemTags` 对全部 7 类格式与 `sys:deliverable` 精确分类，笔记返回空格式标签
    2. 标签校验严格执行 1–40 字、最多 50 个、拒绝 `sys:` 前缀
    3. UTF-8 `base64url` 游标支持中文字段往返无损编解码，畸形输入返回错误
    4. `OutcomeOutputView` 新增可选字段不破坏既有契约测试
  - 怎么验证：
    - `bun test packages/contracts/test/library.test.ts && bun --filter @outcomego/contracts typecheck`
  - 对应需求：`requirements.md` 需求 2 / 验收 2.4、需求 5 / 验收 5.4、需求 6 / 验收 6.1–6.2、非功能需求 3 / 3.1
  - 对应设计：`design.md` §2.3.4、§3.2.1、§4.2

- [x] 1.2 扩展 Prisma 数据模型、原生 GIN 索引与精确资产 GC 保护
  - 状态：DONE
  - 实测：在 `packages/db` 执行 `prisma validate --config prisma.config.ts`，Schema 有效；`bun run db:generate && bun --filter @outcomego/db typecheck` 通过，生成 Prisma Client 7.10.0。
  - 实测：对本机隔离 PostgreSQL 17.11 执行 `DATABASE_URL="$OUTCOMEGO_TEST_DATABASE_URL" bun run db:push` 成功；查验资料表共 12 个 B-Tree、2 个 GIN 索引，`ownerId`、`assetRef` 和 `fileMeta` 可空。
  - 实测：设置隔离 `OUTCOMEGO_TEST_DATABASE_URL` 后执行 `bun test apps/server/test/outcome-asset-retention.integration.test.ts`，4 项通过，0 失败、0 跳过，27 个断言，用时 1467 毫秒。既有并发回执用例输出 `pg` 未来版本的弃用提示。
  - 这一步到底做什么：在 `packages/db/prisma/schema.prisma` 新增 `LibraryEntry`、`LibraryOutcomeLink` 与 4 个枚举，补齐 `Bot.libraryEntries`、`Outcome.libraryEntries`、`Outcome.libraryLinks`、`ChannelMessage.libraryEntries` 反向关系，声明 `@@index([systemTags], type: Gin)` 与 `@@index([tags], type: Gin)`（`LibraryEntry.updatedAt` 刻意不加 `@updatedAt`，`ownerId` 可空），并在 `OutcomeOutput` 增加 `assetRef Json?` 与 `fileMeta Json?`；同步更新 `apps/server/src/services/asset-retention.ts` 的 `referencedAssetIdsSql`，**仅新增** `OutcomeOutput.assetRef` 与 `LibraryEntry(sourceKind="direct_upload").assetId` 两个引用分支；在既有 `apps/server/test/outcome-asset-retention.integration.test.ts` 增加对应 GC 防误删与彻底删除可回收用例。
  - 做完你能看到什么：`prisma validate` 与 `bun run db:generate` 零错误通过，目标产物与直接上传资产绝不被 GC 误删，已删聊天/已彻底删除上传的孤儿资产仍可被正常清理。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.6、需求 7 / 验收 7.4、非功能需求 1 / 1.1
    - `design.md` §2.3.6「回收站、恢复与资产 GC 精确边界」、§3.1「数据库模型」
  - 主要改哪里：
    - `packages/db/prisma/schema.prisma`
    - `apps/server/src/services/asset-retention.ts`
    - `apps/server/test/outcome-asset-retention.integration.test.ts`
  - 这一步先不做什么：不写查询接口与业务索引器。
  - 怎么算完成：
    1. `prisma validate` 与 `bun run db:generate` 通过且无 P1012 反向关系缺失
    2. 隔离 DB 推表成功，B-Tree 与 GIN 索引全部就位
    3. GC 集成测试确认：`OutcomeOutput.assetRef` 与 `direct_upload` 被保留，物理删除 `direct_upload` 后资产可回收，普通 `channel_message` 索引行不会在消息硬删后永久锁死孤儿资产
  - 怎么验证：
    - `bun run db:generate && bun --filter @outcomego/db typecheck`
    - `OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/outcome-asset-retention.integration.test.ts`（确认 0 skip）
  - 对应需求：`requirements.md` 需求 2、需求 4 / 验收 4.6、需求 7 / 验收 7.4、非功能需求 1 / 1.1
  - 对应设计：`design.md` §2.3.6、§3.1

- [x] 1.3 实现目标产物事务外资产化与受控安全读取服务
  - 状态：DONE
  - 实测：`bun test apps/server/test/library-output-file.test.ts packages/messaging/test/outcome-stage4-gating.test.ts` 共 10 项通过，0 失败、0 跳过。加入既有 `apps/server/test/asset-http.test.ts` 后共 18 项通过。
  - 补充回归：隔离 PostgreSQL 的结算与恢复套件 29 项通过，0 失败、0 跳过；另实测恢复回调能读到已提交的新产物，两路并发资产化返回同一引用且保留资料标签与置顶时间。Server、Messaging、Worker 类型检查和架构门禁通过。
  - 实现对齐：Worker 与 Server 共同调用 `packages/messaging/src/outcome-output-assets.ts`，以遵守工作区依赖边界。结算前有限量地读取现有文本预览，事务内不读取文件正文或进行入库。下载从已校验的文件描述符流式读取。
  - 这一步到底做什么：改造 `packages/messaging/src/outcome-threads.ts` 的 `settleOutcomeWorkItem`，使其在结算事务内仅写入 `OutcomeOutput(kind="file", contentRef, fileMeta)`（轻量 `stat()` 体积/MIME，**绝不在事务内读大文件或做哈希**）；新增 `apps/server/src/services/outcome-output-file.ts` 实现：① `materializeOutputAssets`（在事务外通过 `assets.ingestSource({ url: pathToFileURL(target).href })` 入库未超限产物，再用短事务加 `lockAssetReferences` + `normalizeRefs` 回写 `OutcomeOutput.assetRef` 与 `LibraryEntry`）；② 受控流式文件读取函数（以 `realpath(workspaceRoot)/outcomes/<outcomeId>/<workItemId>` 为基准防 `..` 与符号链接逃逸，复用 `apps/server/src/asset-http.ts` 的 `sandbox` CSP、`nosniff` 与 `Content-Disposition` 安全头）；在 `apps/worker/src/worker.ts` 结算事务提交后异步触发 `materializeOutputAssets`。
  - 做完你能看到什么：工作项结算绝不会因大文件入库超时回滚，未超限产物自动变为一等 `AssetRef`，超大产物可通过安全受控端点流式下载且彻底堵死路径穿越。
  - 先依赖什么：1.2
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.1–4.3、非功能需求 2 / 2.1, 2.3
    - `design.md` §2.3.3「目标产物事务外资产化与受控下载」、§5「错误处理」
  - 主要改哪里：
    - `packages/messaging/src/outcome-threads.ts`
    - `apps/worker/src/worker.ts`
    - `apps/server/src/services/outcome-output-file.ts`（新增）
    - `apps/server/test/library-output-file.test.ts`（新增）
  - 这一步先不做什么：不写 HTTP 路由注册与前端组件。
  - 怎么算完成：
    1. `settleOutcomeWorkItem` 在产物文件超限或读取失败时仍正常完成结算并保留 `fileMeta`
    2. `materializeOutputAssets` 在事务外入库并用 `lockAssetReferences` 短事务回写，重复调用幂等
    3. 路径穿越（`../`）与工作项目录外符号链接均返回 `403 output_path_forbidden`，文件缺失返回 `404 output_file_missing`，正常流式返回带 `sandbox` CSP 与 `nosniff`
  - 怎么验证：
    - `bun test apps/server/test/library-output-file.test.ts packages/messaging/test/outcome-stage4-gating.test.ts`
  - 对应需求：`requirements.md` 需求 4 / 验收 4.1–4.3、非功能需求 2 / 2.1, 2.3
  - 对应设计：`design.md` §2.3.3、§5

### 阶段 1 检查点

- [x] 1.4 阶段 1 检查点
  - 状态：DONE
  - 实测：按本任务命令重新生成 Prisma Client，契约和 DB 类型检查均退出 0；17 项契约及产物单测和 4 项隔离 PostgreSQL GC 测试通过，0 失败、0 跳过。
  - 这一步到底做什么：验证契约包、数据库客户端生成、资产 GC 集成测试与产物资产化单测全绿。
  - 做完你能看到什么：阶段 1 基础设施全部稳固，无 Schema 或类型隐患。
  - 先依赖什么：1.1、1.2、1.3
  - 开始前先看：`design.md` §7.1–§7.2
  - 主要改哪里：仅修复阶段 1 发现的问题
  - 这一步先不做什么：不提前进入阶段 2。
  - 怎么算完成：所有阶段 1 单元测试、隔离 DB GC 测试与 typecheck 全部通过且 0 skip。
  - 怎么验证：
    - `bun run db:generate && bun --filter @outcomego/contracts typecheck && bun --filter @outcomego/db typecheck && bun test packages/contracts/test/library.test.ts apps/server/test/library-output-file.test.ts && OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/outcome-asset-retention.integration.test.ts`
  - 对应需求：`requirements.md` 需求 2、需求 4
  - 对应设计：`design.md` §2.3.3、§2.3.6、§3.1

---

## 阶段 2：全量资料实时索引器、异步回填与 `LibraryService`

- [x] 2.1 实现统一 `LibraryIndexer` 并接入全部真实写入与删除同步挂钩点
  - 状态：DONE
  - 实测：`bun test packages/messaging/test/library-indexer.test.ts` 5 项通过，0 失败、0 跳过；Messaging 和 Server 类型检查通过。
  - 补充回归：消息地址与目标结算 30 项、用户对话与外部入站 37 项、目标与回执/GC 52 项隔离数据库测试通过，均 0 失败、0 跳过。真实写入复演确认 Bot 发送事务回滚、A2A 只索引发送侧、产物结算幂等、Go 重用直接上传资料以及回执名称与关联。
  - 这一步到底做什么：新建 `packages/messaging/src/library-indexer.ts`，实现：① `extractMessageAttachments(metadata)`（同时支持 `metadata.attachments` 数组与历史单数 `metadata.attachment`，排除 `metadata.imessage.attachments`）；② 可见频道谓词（对齐 `search-service.ts` / `channel-library.ts`）；③ 基于 `INSERT ... ON CONFLICT ("dedupeKey") DO UPDATE` 的同事务幂等写入与同 `assetId` 复用去重；④ 回执文件名按「同资产复用 → `receipt-<sha8>.<ext>`」兜底；⑤ 接入全部 6 处真实业务挂钩点：
    - `packages/messaging/src/index.ts`：`sendVisible`（Bot 私聊发附件）与 `projectDirectPeerMessage`（改为两次 `create` 或按 `a2a:out:*` 查回 ID，**仅索引发送方 `a2a:out:*`，跳过 `fromAgent` 镜像行**）
    - `apps/server/src/services/channel-service.ts`（用户私聊/群聊发附件，`sender="user" AND senderBotId IS NULL`）
    - `apps/server/src/services/external-messaging/inbound.ts`（外部通道用户附件）
    - `apps/server/src/services/outcome-service.ts`：`createUnified` 与 `mutateInTransaction`（覆盖笔记创建/编辑/归档/取消/恢复/演进、目标附件新增与替换清理）
    - `packages/messaging/src/outcome-threads.ts`（`settleOutcomeWorkItem` 写入产物索引行）
    - `apps/server/src/services/human-receipt-service.ts`（人工回执附件）
    - `apps/server/src/services/channel/group-administration.ts`（群删事务内同步清理无剩余目标关联的条目，保留仍关联目标的条目并清空聊天来源字段）
  - 做完你能看到什么：所有新建的笔记、Bot/用户聊天附件、目标附件、目标产物、人工回执都能实时准确聚合、正确标注所有者且不产生重复行，群删与附件替换不会留下脏条目。
  - 先依赖什么：1.4
  - 开始前先看：
    - `requirements.md` 需求 2 / 验收 2.1–2.5、非功能需求 2 / 2.1–2.2
    - `design.md` §2.3.1「全量资料实时挂钩与所有者/归属规则」、§4.1「主分类与归属判定真值表」
  - 主要改哪里：
    - `packages/messaging/src/library-indexer.ts`（新增）
    - `packages/messaging/src/index.ts`
    - `packages/messaging/src/outcome-threads.ts`
    - `apps/server/src/services/channel-service.ts`
    - `apps/server/src/services/external-messaging/inbound.ts`
    - `apps/server/src/services/outcome-service.ts`
    - `apps/server/src/services/human-receipt-service.ts`
    - `apps/server/src/services/channel/group-administration.ts`
    - `packages/messaging/test/library-indexer.test.ts`（新增）
  - 这一步先不做什么：不写历史全量回填任务与 HTTP 路由。
  - 怎么算完成：
    1. 全部 7 个挂钩文件接通，单测与集成路径验证 Bot 聊天附件、A2A 去重、用户历史单数附件、目标模式零重复、回执文件名兜底、笔记演进与群删/附件替换清理全部生效
    2. 笔记由 Bot 创建时 `kind="note"` 且 `origin="bot"`，不进入 `bot_sent`
    3. 所有写入在主业务事务内用 `ON CONFLICT` 幂等完成，不因并发冲突打断聊天或目标保存
  - 怎么验证：
    - `bun test packages/messaging/test/library-indexer.test.ts`（挂钩端到端集成用例在 2.3 中合并由隔离 DB 验证）
  - 对应需求：`requirements.md` 需求 2 / 验收 2.1–2.5、非功能需求 2 / 2.1–2.2
  - 对应设计：`design.md` §2.3.1、§4.1

- [x] 2.2 实现存量历史资料异步分批幂等回填
  - 状态：DONE
  - 实测：设置 `OUTCOMEGO_TEST_DATABASE_URL` 后运行 `bun test apps/server/test/library-service.integration.test.ts`，在两个隔离数据库分别通过，0 失败、0 跳过、17 个断言。主库测试用时 895.54 毫秒。用例跨越 200 条批次，验证四类来源的回填顺序、错误跳过、历史时间及两轮回放状态保留。
  - 实现对齐：历史回执以现有 `submittedAt` 排序和写入时间；监听启动后触发回填。Messaging 与 Server 类型检查通过。
  - 这一步到底做什么：在 `packages/messaging/src/library-indexer.ts` 实现 `backfillLibraryEntries`，严格按「阶段 A 历史消息（按 `sequence ASC`）→ 阶段 B 历史目标产物（按 `createdAt, id`，复用 `materializeOutputAssets`）→ 阶段 C 历史笔记与目标附件（按 `createdAt, id`）→ 阶段 D 历史人工回执（按 `createdAt, id`）」每批 200 条执行；保留历史 `createdAt`/`updatedAt`，已归档/已取消笔记的 `trashedAt` 取 `cancelledAt ?? updatedAt`；重跑绝不覆盖文件自定义 `tags`、`pinnedAt`、`lastOpenedAt`、`trashedAt`；单条畸形 `metadata` 记结构化告警跳过；在 `apps/server/src/main.ts` 中 `Bun.serve` 启动监听**之后**异步触发回填。
  - 做完你能看到什么：升级后历史聊天文件、历史目标产物、历史笔记和回执自动无痛聚合到资料空间，时间排序保持历史原貌，服务启动不被阻塞。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 2 / 验收 2.4、非功能需求 1 / 1.2、非功能需求 2 / 2.1–2.2、非功能需求 3 / 3.2
    - `design.md` §2.3.2「存量数据异步幂等回填」
  - 主要改哪里：
    - `packages/messaging/src/library-indexer.ts`
    - `apps/server/src/main.ts`
  - 这一步先不做什么：不写列表查询与写操作 API。
  - 怎么算完成：
    1. 存量四阶段数据按序回填，历史目标模式同资产不产生重复行，A2A 镜像行被跳过
    2. 历史 `createdAt`/`updatedAt` 与已归档/取消笔记 `trashedAt` 准确还原，不变成当前时间
    3. 畸形 `metadata` 跳过并输出结构化告警，其余记录正常完成；重复执行回填不覆盖用户自定义标签/置顶/访问/回收站状态
  - 怎么验证：
    - 编写并运行回填与幂等性隔离 DB 测试（置于 `apps/server/test/library-service.integration.test.ts`，2.3 同步运行）
  - 对应需求：`requirements.md` 需求 2 / 验收 2.4、非功能需求 1 / 1.2、非功能需求 2 / 2.1–2.2
  - 对应设计：`design.md` §2.3.2

- [x] 2.3 实现 `LibraryService`（`app.materials`）与笔记 `unarchive` 扩展及全链路隔离 DB 集成测试
  - 状态：DONE
  - 实测：在两个隔离库分别执行 `OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/library-service.integration.test.ts apps/server/test/channel-library.test.ts`，两轮均 21 项通过、0 失败、0 跳过，各 202 个断言。10,000 条查询返回 40 条，分别耗时 188.44 毫秒和 29.22 毫秒，符合 300 毫秒要求。
  - 补充验证：直接运行 Server 类型检查；实测未指定笔记版本时的标签请求仍可幂等重放，显式旧版本报冲突，归档及取消笔记均恢复共享记忆。
  - 这一步到底做什么：
    1. 扩展 `apps/server/src/services/outcome-lifecycle.ts` 的 `unarchive` 动作：允许 `note` 从 `archived` 或 `cancelled` 恢复为 `active` 并清空 `cancelledAt`（同步复用 004.11 共享记忆恢复逻辑）。
    2. 新建 `apps/server/src/services/library-service.ts` 并在 `apps/server/src/app-service.ts` 挂载为 `app.materials`（避开已被 `ChannelLibraryService` 占用的 `app.library`）：
       - 实现 `list`：支持 `ownerId IS NULL OR ownerId = :ownerId` 兼容两种认证模式；4 主分类 + `trash` 过滤；动态计算 `sys:linked`；重复 `tag=` AND 筛选；`facets` 按当前 `scope`+`botId`+`outcomeId`+`q` 统计（不受自身 `tag` 筛选影响）；关键词搜索覆盖 `title`、左连接 `Outcome.description` 完整正文、关联 `Outcome.title`、`Bot.name`、`tags` 并转义 `%`/`_`；支持 `outcomeId` + `includeChildOutcomes=true` 三元索引聚合查询；UTF-8 `base64url` 游标 keyset 分页（非回收站置顶优先）。
       - 实现 `recent`（排除回收站与 `lastOpenedAt IS NULL`，返回 `{ items, total }`）、`uploadFiles`（`clientRequestId` 经 `IdempotencyRecord` 幂等，`lockAssetReferences` + 校验全部 `linkOutcomeIds` 归属）、`updateTags`（禁回收站调用，笔记走 `OutcomeService.update` 并校验版本号）、`materializeEntry`、`setPinned`（不改 `updatedAt`）、`markOpened`（不改 `updatedAt`）、`trashEntry`（笔记走 `archive` 且对已归档/取消幂等）、`restoreEntry`（笔记走扩展后的 `unarchive`）、`deletePermanently`（仅回收站内 `direct_upload`）、`addLink` / `removeLink`（保护系统关联返回 409）。
    3. 编写 `apps/server/test/library-service.integration.test.ts`，覆盖 2.1 全部写入挂钩点、2.2 回填幂等、2.3 全部读写边界以及 **10,000 条级 `< 300ms` 查询性能基准用例**。
  - 做完你能看到什么：所有后端业务能力、三元索引、回收站恢复和性能目标全部在真实隔离 PostgreSQL 上验证通过。
  - 先依赖什么：2.2
  - 开始前先看：
    - `requirements.md` 需求 2–7、非功能需求 1 / 1.1
    - `design.md` §2.3.4–§2.3.6、§3.2.1–§3.2.2、§4.1–§4.2、§5、§7.2
  - 主要改哪里：
    - `apps/server/src/services/outcome-lifecycle.ts`
    - `apps/server/src/services/library-service.ts`（新增）
    - `apps/server/src/app-service.ts`
    - `apps/server/test/library-service.integration.test.ts`（新增）
  - 这一步先不做什么：不写 HTTP 路由层与前端。
  - 怎么算完成：
    1. `app.materials` 挂载成功且不影响 `app.library`（频道资料库）
    2. `archived` 与 `cancelled` 笔记均可通过 `restoreEntry` 恢复为 `active` 且恢复共享记忆
    3. 隔离 DB 集成测试覆盖全部写入挂钩、双认证模式 `ownerId` 可见性、去重、回填幂等、标签/搜索/排序/游标、回收站与 10,000 条级 `< 300ms` 基准，全部通过且 0 skip
  - 怎么验证：
    - `OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/library-service.integration.test.ts apps/server/test/channel-library.test.ts`
  - 对应需求：`requirements.md` 需求 2–7、非功能需求 1 / 1.1
  - 对应设计：`design.md` §2.3.4–§2.3.6、§3.2、§4.2、§5、§7.2

### 阶段 2 检查点

- [x] 2.4 阶段 2 检查点
  - 状态：DONE
  - 实测：按本任务命令运行 Messaging、Server 类型检查，均退出 0。索引器单测 5 项、设置隔离 `OUTCOMEGO_TEST_DATABASE_URL` 的资料服务与频道资料库测试 21 项通过，合计 0 失败、0 跳过。10,000 条首屏查询返回 40 条，用时 23.45 毫秒。
  - 这一步到底做什么：验证 `packages/messaging` 与 `apps/server` 的新增及既有 Outcome/频道资料库测试全部通过。
  - 做完你能看到什么：资料空间服务端内核与回填能力完整稳定，无回归。
  - 先依赖什么：2.1、2.2、2.3
  - 开始前先看：`design.md` §6、§7.1–§7.2
  - 主要改哪里：仅修复阶段 2 发现的问题
  - 这一步先不做什么：不提前进入阶段 3。
  - 怎么算完成：所有阶段 2 单元测试、隔离 DB 集成测试与 typecheck 通过且 0 skip。
  - 怎么验证：
    - `bun --filter @outcomego/messaging typecheck && bun --filter @outcomego/server typecheck && bun test packages/messaging/test/library-indexer.test.ts && OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/library-service.integration.test.ts apps/server/test/channel-library.test.ts`
  - 对应需求：`requirements.md` 需求 2–7、非功能需求 1–2
  - 对应设计：`design.md` §2.3、§6、§7.2

---

## 阶段 3：HTTP 路由、目标输出视图扩展与 Client SDK

- [x] 3.1 注册 `/api/library/*` 与目标产物受控下载 HTTP 路由
  - 状态：DONE
  - 实测：`bun --filter @outcomego/server typecheck` 通过。设置隔离 `OUTCOMEGO_TEST_DATABASE_URL` 后运行 `bun test apps/server/test/library-routes.integration.test.ts`，7 项通过、0 失败、0 跳过、312 个断言。
  - 覆盖：13 个资料接口、输出 ID 资产化兼容别名、认证与 owner 隔离、重复 `tag`、UTF-8 查询、非法游标、分页、Range/HEAD、安全响应头、路径逃逸、超大文件下载和未索引产物。
  - 这一步到底做什么：新建 `apps/server/src/routes/library.ts`（使用 `dispatchRoutes` / `effectRoute` / `bodyRoute` 风格，匹配经 `main.ts:115` 归一化后的 `/api/library/*` 与 `/api/outcomes/:outcomeId/outputs/:outputId/file`），校验所有入参 Schema（重复 `tag=` 解析、`limit` 1–100 边界、必填 `clientRequestId`）并通过 `outcomeOwner(context)` 鉴权；在 `apps/server/src/main.ts` 路由分发数组中注册 `libraryRoutes`；编写路由级集成测试 `apps/server/test/library-routes.integration.test.ts`。
  - 做完你能看到什么：全部 13 个 HTTP 端点可正常通过 `/api/v0/...` 访问，鉴权、参数校验与错误码完全对齐设计文档。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.2–4.3、需求 5–7
    - `design.md` §3.2.2「端点清单与语义约束」、§5「错误处理」
  - 主要改哪里：
    - `apps/server/src/routes/library.ts`（新增）
    - `apps/server/src/main.ts`
    - `apps/server/test/library-routes.integration.test.ts`（新增）
  - 这一步先不做什么：不改前端 UI。
  - 怎么算完成：
    1. 全部 13 个端点在 `/api/v0/...` 下响应正常（`200`/`201`）
    2. 鉴权失败返回 `401`，非法游标/越界 `limit`/非法标签返回 `400`，路径越界返回 `403`，回收站改标签/删系统关联/删非上传条目返回 `409`，超限返回 `413`
    3. 路由集成测试全绿且 0 skip
  - 怎么验证：
    - `OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/library-routes.integration.test.ts`
  - 对应需求：`requirements.md` 需求 4 / 验收 4.2–4.3、需求 5–7
  - 对应设计：`design.md` §3.2.2、§5

- [x] 3.2 在 `OutcomeService.toDetail` 透出产物 `assetRef` 与 `fileMeta`（保持移动端零破坏兼容）
  - 状态：DONE
  - 这一步到底做什么：更新 `apps/server/src/services/outcome-service.ts` 的 `toDetail`（同时被 `get()` 与 `detail()` 复用），在 `outputs` 数组中映射可选字段 `assetRef` 与 `fileMeta`；核查不改动任何既有字段名与必填约束，确保 iOS（`apps/ios/Sources/Core/Models.swift:538`）与 Android/KMP（`Transport.kt:66` `ignoreUnknownKeys`）零破坏解码。
  - 做完你能看到什么：目标详情接口的 `outputs` 携带 `assetRef` 与 `fileMeta`，既有客户端完全兼容。
  - 先依赖什么：3.1
  - 开始前先看：
    - `requirements.md` 需求 3 / 验收 3.3、需求 4 / 验收 4.1–4.2、范围说明
    - `design.md` §2.3.5、§8.1
  - 主要改哪里：
    - `apps/server/src/services/outcome-service.ts`
  - 这一步先不做什么：不在 `OutcomeDetail` 新增 `libraryResources`（详情关联资料统一复用 `GET /api/library/entries?outcomeId=&includeChildOutcomes=`）。
  - 怎么算完成：
    1. `get()` 与写操作返回的 `OutcomeDetail.outputs` 均一致包含 `assetRef` 与 `fileMeta`
    2. 既有 Outcome 服务端测试全绿无回归
  - 怎么验证：
    - 使用专用 PostgreSQL 17 容器配置 `OUTCOMEGO_TEST_DATABASE_URL` 后运行 `bun --filter @outcomego/server typecheck`，以及 `bun test apps/server/test/outcome-routes.test.ts apps/server/test/outcome-unified.integration.test.ts`，结果为 14 pass、0 fail、0 skip、106 assertions。
    - 最终补充回归在同一命令中加入 `apps/server/test/library-service.integration.test.ts`，结果为 29 pass、0 fail、0 skip、279 assertions。
  - 对应需求：`requirements.md` 需求 3 / 验收 3.3、需求 4 / 验收 4.1–4.2
  - 对应设计：`design.md` §2.3.5、§8.1

- [x] 3.3 扩展 `packages/client-core` 客户端 SDK 与桌面端 Electron 主进程下载白名单
  - 状态：DONE
  - 这一步到底做什么：
    1. 新建 `packages/client-core/src/library.ts`，实现全部资料空间 API 方法（重复 `tag=` 参数编码、鉴权头透传、`outcomeOutputFileUrl` 构造），组合进 `packages/client-core/src/client.ts` 的 `createOutcomeGoClient`（桌面端 `outcomego-api.ts` 经 `...outcomeGoClient` 自动获得 `api.library`），并从 `packages/client-core/src/index.ts` 导出类型；编写 `packages/client-core/test/library-client.test.ts`。
    2. 更新 `apps/desktop/src/main/download-assets.ts` 与 `apps/desktop/src/main/asset-downloads.ts`：精确扩展下载白名单放行 `/api/v0/outcomes/<uuid>/outputs/<uuid>/file`（支持可选 `?download=1`），并补齐 `apps/desktop/test/download-assets.test.ts` 与 `apps/desktop/test/asset-downloads.test.ts` 用例。
  - 做完你能看到什么：桌面端渲染层可直接调用 `api.library.*`，且 Electron 主进程安全放行超大目标产物下载并继续拦截任意非法 URL。
  - 先依赖什么：3.1
  - 开始前先看：
    - `requirements.md` 需求 4 / 验收 4.3、需求 6 / 验收 6.1–6.2
    - `design.md` §2.3.3、§3.2.3
  - 主要改哪里：
    - `packages/client-core/src/library.ts`（新增）
    - `packages/client-core/src/client.ts`
    - `packages/client-core/src/index.ts`
    - `packages/client-core/test/library-client.test.ts`（新增）
    - `apps/desktop/src/main/download-assets.ts`
    - `apps/desktop/src/main/asset-downloads.ts`
    - `apps/desktop/test/download-assets.test.ts`
    - `apps/desktop/test/asset-downloads.test.ts`
  - 这一步先不做什么：不写 React 页面组件。
  - 怎么算完成：
    1. `library-client.test.ts` 验证重复 `tag=`（含逗号标签）、鉴权头与 URL 编码正确
    2. `download-assets.test.ts` 与 `asset-downloads.test.ts` 验证合法产物路径放行、越权/非法 UUID/路径穿越严格拒绝
  - 怎么验证：
    - `bun test packages/contracts/test/library.test.ts packages/client-core/test/library-client.test.ts apps/desktop/test/download-assets.test.ts apps/desktop/test/asset-downloads.test.ts` 结果为 24 pass、0 fail、0 skip、107 assertions；`bun --filter @outcomego/contracts typecheck` 与 `bun --filter @outcomego/client-core typecheck` 均通过；`git diff --check` 通过。
  - 对应需求：`requirements.md` 需求 4 / 验收 4.3、需求 6 / 验收 6.1–6.2
  - 对应设计：`design.md` §2.3.3、§3.2.3

### 阶段 3 检查点

- [x] 3.4 阶段 3 检查点
  - 状态：DONE
  - 这一步到底做什么：核对路由契约、Client SDK、Electron 下载白名单与受影响包类型检查全部一致通过。
  - 做完你能看到什么：服务端到客户端 SDK 与主进程安全通道彻底打通，桌面端 UI 可直接无阻开工。
  - 先依赖什么：3.1、3.2、3.3
  - 开始前先看：`design.md` §3.2、§7.1–§7.2
  - 主要改哪里：仅修复阶段 3 发现的问题
  - 这一步先不做什么：不提前进入阶段 4。
  - 怎么算完成：路由集成测试、SDK 单测、主进程白名单单测与所有相关包 typecheck 全部通过。
  - 怎么验证：
    - 配置专用 PostgreSQL 17 容器的 `OUTCOMEGO_TEST_DATABASE_URL` 后，`bun --filter @outcomego/contracts typecheck`、`bun --filter @outcomego/client-core typecheck`、`bun --filter @outcomego/server typecheck` 均通过；3 个 SDK/Electron 文件共 12 pass、0 fail、0 skip、63 assertions；路由集成测试 7 pass、0 fail、0 skip、312 assertions。
  - 对应需求：`requirements.md` 需求 3–7
  - 对应设计：`design.md` §3.2

---

## 阶段 4：桌面端「资料空间」双栏 UI 与三元索引闭环

> **强约束（每个 UI 任务必须遵守）**：仓库 CI 强制运行 `bun run check:i18n`，因此 **4.1–4.4 每一步新增的 UI 文案必须同步补齐到 `apps/desktop/src/renderer/lib/i18n-catalog.ts`**，并规避冲突键 `"Open"`（使用 `"Open material"` / `"Open item"`）。

- [x] 4.1 升级选项卡路由、深链幂等归一化、消息定位回调与既有导航测试适配
  - 状态：DONE
  - 这一步到底做什么：更新 `apps/desktop/src/renderer/lib/outcome-target.ts`，将 `"notes"` 替换为 `"library"` 并新增可选 `libraryScope?: LibraryScope`，在校验白名单前把旧 `section: "notes"` 归一化为 `{ section: "library", libraryScope: "notes" }` 并透传 `libraryScope`（保证经 `apps/desktop/src/preload/index.ts` 二次解析幂等）；在 `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/outcome-workspace.tsx` 将「笔记」选项卡升级为「资料空间（Materials）」（全宽容器挂载在 `.outcome-page-content` 外，先挂载占位/接入点，4.2 替换为完整 `LibraryWorkspace`），扩展 `onOpenChannel` 为 `(channelId: string, messageId?: string) => void` 并在 `apps/desktop/src/renderer/App.tsx` 接通消息定位；同步更新 `apps/desktop/src/renderer/lib/i18n-catalog.ts` 与既有 `apps/desktop/test/outcome-workspace-navigation.test.tsx`。
  - 做完你能看到什么：选项卡平滑升级为「资料空间」，旧 `section: "notes"` 深链无痛归一化到笔记主分类，既有导航测试全绿。
  - 先依赖什么：3.4
  - 开始前先看：
    - `requirements.md` 需求 1 / 验收 1.1–1.2、需求 4 / 验收 4.5
    - `design.md` §3.3.1、§3.3.4
  - 主要改哪里：
    - `apps/desktop/src/renderer/lib/outcome-target.ts`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/outcome-workspace.tsx`
    - `apps/desktop/src/renderer/App.tsx`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
    - `apps/desktop/test/outcome-workspace-navigation.test.tsx`
  - 这一步先不做什么：不在本步塞入所有列表/弹窗细节。
  - 怎么算完成：
    1. 选项卡显示「资料空间（Materials）」，选中后以全宽容器渲染
    2. `parseDesktopOutcomeTarget({ section: "notes" })` 返回 `{ section: "library", libraryScope: "notes" }`，二次解析完全幂等
    3. `onOpenChannel(channelId, messageId)` 在 `App.tsx` 正确打开频道并定位消息
    4. `outcome-workspace-navigation.test.tsx` 与 `bun run check:i18n` 通过
  - 怎么验证：
    - `bun test apps/desktop/test/outcome-workspace-navigation.test.tsx` 结果为 32 pass、0 fail、210 assertions；`bun run check:i18n` 与 `bun --filter @outcomego/desktop typecheck` 均通过。
  - 对应需求：`requirements.md` 需求 1 / 验收 1.1–1.2、需求 4 / 验收 4.5
  - 对应设计：`design.md` §3.3.1、§3.3.4

- [x] 4.2 实现资料空间双栏主界面、极简 4 主分类、顶部标签筛选、双视图与状态/刷新保活
  - 状态：DONE
  - 这一步到底做什么：在 `apps/desktop/src/renderer/components/outcomego/outcomes/library/` 实现 `library-workspace.tsx`、`library-sidebar.tsx`、`library-toolbar.tsx`、`library-templates.tsx`、`library-list-view.tsx`、`library-grid-view.tsx`、`library-file-icon.tsx` 与 `library.css`，并在 `outcome-workspace.tsx` 接入 `LibraryWorkspace`：
    - 左侧栏（`< 840px` 自动折叠收起，适配 `512px` 最小窗宽）：「+ 创建」、4 个主分类（全部 / 笔记 / 我发送的 / Bot发送的）、「最近」（默认 5 条 + 展开/收起）、底部「回收站」。
    - 右侧顶部：标题、250ms 防抖搜索框、「创建 ▾」菜单、扁平标签筛选栏（「不限」+ 有内容的系统/自定义标签，>8 个折叠至带搜索的「更多标签 ▾」，已选且计数为 0 的标签保持可见）、Bot 筛选、排序（最近更新 / 创建时间 / 最近访问）、网格/列表切换。
    - 列表/网格视图：图标与 `IntersectionObserver` 懒加载缩略图（并发信号量 ≤ 6，`> 10 MB` 大图降级图标）、文件名/标题、相对时间、文件大小（含未资产化产物）、独立所有者（你 / `ExecutionAvatar` + Bot 名）、最多 2 个标签 + `+N`、关联摘要徽章。
    - 完整状态与刷新：首次加载态、主分类空态、筛选无结果空态（带「清除筛选」）、回收站空态、请求/加载更多错误态（带「重试」）、游标失效自动重置首页、`requestSeq` 丢弃过期乱序响应；接管 `refreshVersion`、`onBusyChange`、`subscribeOutcomeListRefresh`、窗口聚焦与 30 秒轮询；持久化 `viewMode` / `sidebarCollapsed` / `templatesDismissed` 到 `localStorage`；同步补齐 `i18n-catalog.ts`。
  - 做完你能看到什么：资料空间在明暗主题和窄/宽窗口下均可流畅浏览、按 4 主分类与扁平标签实时筛选、双视图切换且自动刷新不丢滚动位置。
  - 先依赖什么：4.1
  - 开始前先看：
    - `requirements.md` 需求 1 / 验收 1.3–1.5、需求 2 / 验收 2.6、需求 6 / 验收 6.1–6.4、非功能需求 1 / 1.3
    - `design.md` §3.3.1–§3.3.4
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-workspace.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-sidebar.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-toolbar.tsx`（新增）
    - 资料空间模板组件（原始交付，见文末调整）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-list-view.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-grid-view.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-file-icon.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library.css`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/outcome-workspace.tsx`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
  - 这一步先不做什么：不在本步实现上传弹窗、标签编辑浮层、关联弹窗与详情面板。
  - 怎么算完成：
    1. 4 主分类、最近、回收站、模板区、扁平标签栏、Bot/排序筛选、列表/网格切换全部可用
    2. 每行/每卡片正确显示独立所有者、时间、体积、标签与徽章；图片缩略图懒加载且并发受控
    3. 空状态/错误/游标失效/过期响应丢弃与 `localStorage` 持久化均生效
    4. `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过
  - 怎么验证：
    - `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过，i18n 报告 2739 个已翻译字符串与 3987 个目录条目一致，CLI 错误码 23 项一致；`git diff --check` 通过。
  - 对应需求：`requirements.md` 需求 1 / 验收 1.3–1.5、需求 2 / 验收 2.6、需求 6 / 验收 6.1–6.4、非功能需求 1 / 1.3
  - 对应设计：`design.md` §3.3.1–§3.3.4

- [x] 4.3 实现预览下载、新建笔记/模板、批量上传、标签编辑、基于资料发起 Go 与回收站交互
  - 状态：DONE
  - 这一步到底做什么：
    1. **点击预览与下载**：点击笔记调用 `markOpened` 并打开详情；点击已有 `assetRef` 文件调 `markOpened` 并复用 `FileAttachmentPreview`（ZIP 仅下载，对齐 `open-asset.ts`）；点击 `canMaterialize` 产物先调 `POST /materialize` 再打开 `FileAttachmentPreview`；点击超大产物打开元信息卡片提供受控下载（`outputFileUrl`）；下载不改变 `lastOpenedAt`。
    2. **新建笔记与模板**：点击「新建笔记」或 3 个模板卡片调用 `POST /api/v0/outcomes`（使用顶层 `syncToMemory: true`）并立即打开详情；在 `apps/desktop/src/renderer/components/outcomego/outcomes/detail/outcome-kind-panels.tsx` 的 `NotePanel` 补齐**笔记标题编辑**能力，确保新建后可直接改标题。
    3. **批量上传与全区拖放**：实现 `library-upload-dialog.tsx`，支持选文件或窗口拖放（识别 `DataTransfer.types.includes("Files")` 阻止浏览器默认打开），校验单文件大小上限（25 MB / 视频 200 MB）与单次数量（≤ 20），可选附加自定义标签/关联目标，展示逐文件进度、失败汇总与单文件重试，调 `api.uploadAsset` + `api.library.uploadFiles`。
    4. **标签编辑、置顶与回收站**：实现 `library-tag-popover.tsx`（非回收站条目可编辑自定义标签，只读显示系统标签，提交后即时刷新列表与顶部 `facets`）；接入置顶/取消置顶、移入回收站、恢复（支持 `archived` 与 `cancelled` 笔记）、`direct_upload` 彻底删除（带二次确认对话框）、来源对话跳转（`onOpenChannel(channelId, channelMessageId)`）。
    5. **基于资料发起 Go（零重传透传 `AssetRef`）**：更新 `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/go-intake-dialog.tsx` 与 `go-intake-form.tsx`，将 `PendingFile` 改为 `local | asset` 联合类型，支持 `initialAttachments?: readonly AssetRef[]` 直接透传给 `client.intake`（不重传字节，用户点 `×` 可清除）；超大未资产化产物隐藏该菜单项。同步补齐 `i18n-catalog.ts`。
  - 做完你能看到什么：资料空间全部核心操作端到端跑通，点击即预览、拖放即上传、随手打标签、回收站安全恢复（含已取消笔记）、一键基于资料发起 Go 且零重复条目。
  - 先依赖什么：4.2
  - 开始前先看：
    - `requirements.md` 需求 3 / 验收 3.1、需求 4 / 验收 4.2–4.5、需求 5 / 验收 5.1–5.6、需求 7 / 验收 7.1–7.4
    - `design.md` §2.3.5–§2.3.6、§3.3.2–§3.3.4
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-workspace.tsx`
    - 资料空间模板与独立上传组件（原始交付，见文末调整）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-tag-popover.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-list-view.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-grid-view.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/detail/outcome-kind-panels.tsx`（`NotePanel` 标题编辑）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/go-intake-dialog.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/go-intake-form.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/inbox/outcome-workspace.tsx`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
  - 这一步先不做什么：不在本步实现关联目标弹窗与目标详情独立面板（留给 4.4）。
  - 怎么算完成：
    1. 笔记点击打开详情可同时编辑标题与正文，并更新「最近」列表
    2. 已有 `assetRef` 文件与 `canMaterialize` 产物均可直接预览；超大产物提供受控下载；ZIP 仅提供下载
    3. 批量拖放上传支持进度、可选标签/目标与单文件失败重试
    4. `GoIntakeForm` 透传 `AssetRef` 不调用 `uploadAsset`，移除预填项正常清除
    5. 回收站支持恢复 `archived` 与 `cancelled` 笔记，`direct_upload` 彻底删除需二次确认，回收站内禁用编辑标签
    6. `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过
  - 怎么验证：
    - `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过，i18n 报告 2751 个已翻译字符串与 3999 个目录条目一致，CLI 错误码 23 项一致；`git diff --check` 通过。基于资料发起 Go 透传已有 `AssetRef`，未调用 `uploadAsset`。
  - 对应需求：`requirements.md` 需求 3 / 验收 3.1、需求 4 / 验收 4.2–4.5、需求 5 / 验收 5.1–5.6、需求 7 / 验收 7.1–7.4
  - 对应设计：`design.md` §2.3.5–§2.3.6、§3.3.2–§3.3.4

- [x] 4.4 实现「笔记 ↔ 目标 ↔ 文件产物」三元索引浮层、手动关联弹窗与双详情页独立面板
  - 状态：DONE
  - 这一步到底做什么：
    1. 新建 `library-link-dialog.tsx`：复用 `api.outcomes.list({ query })` 搜索并手动绑定/解绑任意目标或笔记（系统自带关联显示锁定图标不可移除）。
    2. 新建 `library-note-index-popover.tsx`：在笔记条目关联徽章点击展开，展示子目标与各子目标下的文件产物，支持一键打开目标或直接预览/下载产物；多目标文件徽章点击弹出目标选择子菜单。
    3. 新建独立组件 `outcome-materials-panel.tsx`（调用 `api.library.list({ outcomeId, includeChildOutcomes: outcome.kind === "note" })`），**同时挂载到 `OutcomeDetail`（`outcome-detail.tsx`）与 `ScheduledOutcomeDetail`（`scheduled-outcome-detail.tsx`）**，不依赖 `OutcomeRelationsPanel` 是否有父子关系；在笔记详情展示直接附带/手动关联文件与按子目标分组的产物文件，在普通/定时目标详情展示全部关联资料与产物并支持直接预览、下载与一键跳转来源笔记；同时优化 `OutcomeDetail` 现有「Results / outputs」区域，对 `kind === "file"` 产物直接展示预览与下载按钮。同步补齐 `i18n-catalog.ts`。
  - 做完你能看到什么：无论是普通目标、待办、探索、定时目标还是独立笔记，都能在详情页和资料空间列表之间无缝完成「笔记 ↔ 目标 ↔ 文件产物」双向一键跳转与预览下载。
  - 先依赖什么：4.3
  - 开始前先看：
    - `requirements.md` 需求 3 / 验收 3.2–3.5、需求 4 / 验收 4.2
    - `design.md` §2.3.5、§3.3.2–§3.3.3
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-link-dialog.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/library-note-index-popover.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/library/outcome-materials-panel.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/outcomes/detail/outcome-detail.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/detail/scheduled-outcome-detail.tsx`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
  - 这一步先不做什么：不写全量回归测试（留给阶段 5）。
  - 怎么算完成：
    1. 笔记三元浮层与详情 `OutcomeMaterialsPanel` 均能下钻展示子目标产出的文件并直接预览/下载
    2. 无父子关系的独立笔记及 `ScheduledOutcomeDetail` 均正确展示手动关联的资料
    3. 手动关联/解绑实时刷新条目 `sys:linked` 标签与顶部 `facets`，系统关联锁定不可移除
    4. `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过
  - 怎么验证：
    - `bun --filter @outcomego/desktop typecheck && bun run check:i18n` 通过，i18n 报告 2769 个已翻译字符串与 4024 个目录条目一致，CLI 错误码 23 项一致；`git diff --check` 通过。`OutcomeMaterialsPanel` 已挂载到普通与定时目标详情。
  - 对应需求：`requirements.md` 需求 3 / 验收 3.2–3.5、需求 4 / 验收 4.2
  - 对应设计：`design.md` §2.3.5、§3.3.2–§3.3.3

### 阶段 4 检查点

- [x] 4.5 阶段 4 检查点
  - 状态：DONE
  - 这一步到底做什么：运行桌面端类型检查、渲染边界校验、i18n 校验与桌面端构建，确认无构建与样式回归。
  - 做完你能看到什么：桌面端完整构建通过，明暗双主题与窄窗布局无异常。
  - 先依赖什么：4.1、4.2、4.3、4.4
  - 开始前先看：`design.md` §7.3
  - 主要改哪里：仅修复阶段 4 发现的问题
  - 这一步先不做什么：不提前跳过阶段 5 测试与回归。
  - 怎么算完成：桌面端 typecheck、`check:i18n` 与 `build` 全部通过。
  - 怎么验证：
    - `bun --filter @outcomego/desktop typecheck && bun run check:i18n && bun --filter @outcomego/desktop build` 全部通过。构建完成 renderer、Electron main、utility、updater、preload 和 native 产物。5.1 的交互回归发现并补齐逐文件上传进度与重试、笔记标题、下载降级和详情资料面板。最终全仓门禁再次通过桌面端类型检查（含渲染边界）、i18n 与构建，翻译目录为 2,805 个已翻译字符串、4,062 个条目。
  - 对应需求：`requirements.md` 需求 1–7
  - 对应设计：`design.md` §3.3

---

## 阶段 5：前端组件测试、全链路回归与验收收口

- [x] 5.1 编写桌面端资料空间组件与交互测试套件
  - 状态：DONE
  - 这一步到底做什么：新建 `apps/desktop/test/library-workspace.test.tsx`，全面覆盖资料空间前端交互核心路径：4 主分类切换、独立所有者展示、顶部标签筛选（含「不限」重置、已选计数为 0 保留可见、「更多标签」搜索、AND 组合）、列表/网格切换与 `localStorage` 持久化、窄窗自动折叠、图片懒加载并发控制与 >10MB 降级、拖放上传进度与失败重试、标签编辑、按需入库预览、超大产物下载降级、ZIP 仅下载、`GoIntakeForm` 透传 `AssetRef` 零重传、`NotePanel` 标题编辑、`OutcomeMaterialsPanel` 在 `OutcomeDetail` 与 `ScheduledOutcomeDetail` 渲染、回收站恢复 `archived`/`cancelled` 笔记与 `direct_upload` 二次确认彻底删除、过期乱序响应丢弃；同时回归既有 `outcome-unified-ui.test.tsx`、`i18n-catalog.test.ts`。
  - 做完你能看到什么：资料空间所有关键前端交互均有自动化测试护航。
  - 先依赖什么：4.5
  - 开始前先看：
    - `requirements.md` 需求 1–7、非功能需求 1 / 1.3
    - `design.md` §7.3「前端组件与架构门禁测试」
  - 主要改哪里：
    - `apps/desktop/test/library-workspace.test.tsx`（新增）
    - 如有旧测试因选项卡文案变更需适配：`apps/desktop/test/outcome-unified-ui.test.tsx`
  - 这一步先不做什么：不修改无关模块测试。
  - 怎么算完成：
    1. `library-workspace.test.tsx` 全部场景通过
    2. `outcome-workspace-navigation.test.tsx`、`outcome-unified-ui.test.tsx`、`i18n-catalog.test.ts` 全部通过
  - 怎么验证：
    - `bun test apps/desktop/test/library-workspace.test.tsx apps/desktop/test/outcome-workspace-navigation.test.tsx apps/desktop/test/outcome-unified-ui.test.tsx apps/desktop/test/i18n-catalog.test.ts` 实测 61 pass、0 fail、0 skip、7,560 assertions。包含 15 个资料空间交互用例，下载以模拟 Electron 桥接覆盖，逐文件上传进度通过受控回调驱动。
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` §7.3

- [x] 5.2 全链路回归验证、架构门禁检查与远端 Computer 契约同步核对
  - 状态：DONE
  - 实测：架构检查、i18n、全仓类型检查及桌面构建均退出 0。九文件单测与回归为 83 pass、0 fail、0 skip、530 assertions。四文件隔离数据库为 32 pass、0 fail、0 skip、541 assertions，含 4 项 GC，10,000 条首屏查询耗时 49.93 毫秒。
  - 实测：只读 `rsync` 校验和比较退出 0，确认远端存在资料契约差异。未同步或重启远端。完整证据见 [实施与验收记录](docs/20261130-实施与验收记录.md)。
  - 这一步到底做什么：运行全仓架构检查（`bun run check:architecture`）、类型检查（`bun run typecheck`）、受影响包全部单测与隔离 DB 集成测试（确认 0 skip）、桌面端构建；检查 `packages/contracts` 导出变更是否需要同步到远端 Debug Computer（按 `AGENTS.md`，先 `rsync -n` 核对差异，**绝不未经用户允许重启远端容器**）；将实测命令与结果记录到 `specs/004.12-资料空间与全量资料聚合/docs/`。
  - 做完你能看到什么：全仓构建、架构门禁、i18n 校验、后端隔离 DB 测试（含 10k 基准与 GC）与桌面端测试全绿，验收证据完整落盘。
  - 先依赖什么：5.1
  - 开始前先看：
    - `design.md` §7「测试策略」、§8「风险、兼容策略与待确认项」
  - 主要改哪里：回归修复涉及的文件及 `specs/004.12-资料空间与全量资料聚合/docs/` 验收记录
  - 这一步先不做什么：不未经用户允许重启远端 Debug Computer 容器。
  - 怎么算完成：
    1. `bun run check:architecture`、`bun run typecheck`、`bun --filter @outcomego/desktop build` 全绿
    2. 全部新增与回归测试通过且隔离 DB 集成测试 0 skip
    3. 验收证据写入 `docs/`
  - 怎么验证：
    - `bun run check:architecture && bun run typecheck && bun --filter @outcomego/desktop build`
    - `bun test packages/contracts/test/library.test.ts packages/client-core/test/library-client.test.ts packages/messaging/test/library-indexer.test.ts apps/server/test/library-output-file.test.ts apps/desktop/test/download-assets.test.ts apps/desktop/test/asset-downloads.test.ts apps/desktop/test/library-workspace.test.tsx apps/desktop/test/outcome-workspace-navigation.test.tsx apps/desktop/test/outcome-unified-ui.test.tsx`
    - `OUTCOMEGO_TEST_DATABASE_URL=<pg_url> bun test apps/server/test/outcome-asset-retention.integration.test.ts apps/server/test/library-service.integration.test.ts apps/server/test/library-routes.integration.test.ts apps/server/test/channel-library.test.ts`
  - 对应需求：`requirements.md` 全部需求与成功定义
  - 对应设计：`design.md` §7、§8

### 最终检查

- [x] 5.3 最终检查点
  - 状态：DONE
  - 实测：按下项命令运行 `spec_check.py`，退出 0，报告 0 个错误、0 个警告。需求 1–7 与非功能需求的验收清单、实测范围和文件清单均已归档至 [实施与验收记录](docs/20261130-实施与验收记录.md)。移动端 UI 后续范围保留在 [规格入口](README.md)。
  - 这一步到底做什么：逐项核对 `README.md`、`requirements.md`、`design.md`、`tasks.md` 与 `docs/` 验收记录，确认所有需求、属性、代码事实与验证证据一一闭环。
  - 做完你能看到什么：Spec 004.12 完整交付，文档状态更新为 Completed，后续移动端对齐等延后项清晰记录。
  - 先依赖什么：5.2
  - 开始前先看：
    - `README.md`
    - `requirements.md`
    - `design.md`
    - `tasks.md`
    - `docs/`
  - 主要改哪里：当前 Spec 文档状态与验收记录
  - 这一步先不做什么：不再追加新需求。
  - 怎么算完成：
    1. 全部任务状态与验证证据回写完整
    2. 需求-设计-任务-测试追踪无断链（重跑 `spec_check.py` 0 error）
    3. 后续移动端 UI 子规格范围说明清晰
  - 怎么验证：
    - `python3 -I /Users/jackson/.agents/skills/spec-review/scripts/spec_check.py specs/004.12-资料空间与全量资料聚合 --repo .`
    - 按 `requirements.md` 验收标准与 `design.md` §7.4 追踪矩阵逐项核对
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` 全文

## 桌面端交互调整

- [x] 资料空间的手动创建统一为「新建笔记」，接入现有 Go 随手记。移除创建菜单、模板、独立上传 UI 与对应的桌面进度适配器。
- [x] 笔记详情使用最简 Markdown 编辑器，验证编辑自动保存、关闭时提交待保存修改、以最新修订号转换为标准目标。
- [x] 分类筛选保持侧栏计数稳定。验证延迟返回期间保留旧计数、点击所选分类不重发请求、过期请求不能覆盖当前列表。
- 验证 `bun test apps/desktop/test/library-workspace.test.tsx apps/desktop/test/outcome-workspace-navigation.test.tsx apps/desktop/test/outcome-unified-ui.test.tsx apps/desktop/test/i18n-catalog.test.ts` 共 64 通过、0 失败、0 跳过。`bun run check:architecture && bun run typecheck && bun --filter @outcomego/desktop build` 通过。
- [x] 移除顶部重复的「新建笔记」。列表和网格将时间、大小置于名称下方，隐藏系统标签胶囊，关联目标在所有者左侧，我发送的文件只显示头像。重跑上述四文件测试，65 通过、0 失败、0 跳过。架构检查（含 i18n）、桌面类型检查及构建通过。
- [x] 用户资料显示与账户设置一致的名称与头像缩写，文件操作移到头像右侧。「资料空间」排在「需要处理」之后，侧栏收起按钮移到回收站上方，排序菜单使用对齐的本地化单选项。上述四文件测试与 `apps/desktop/test/account.test.ts` 共 69 通过、0 失败、0 跳过。架构检查（含 i18n）、桌面类型检查及构建通过。
