# 任务清单 - 机器人身份认知与记忆管理（人话版）

状态：IN_REVIEW

需求见 [需求文档](requirements.md)，设计见 [设计文档](design.md)，需求追踪见 [需求覆盖矩阵](docs/20261204-需求覆盖矩阵.md)。

## 这份文档是干什么的

按顺序说明先做什么、每步改什么、怎么判断完成。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住（写明卡点）
- `IN_REVIEW`：已有结果，等复核
- `DONE`：已完成并回写状态
- `CANCELLED`：取消（写明原因）

只有 `DONE` 的任务才能勾选 `[x]`。

## 写法约定

- 每个任务在 `design.md` §9 有对应的技术规划小节，“主要改哪里”与该小节的文件清单一致。
- “怎么算完成”每一条末尾用〔〕标明它证明哪些验收标准。“验收 x.y”指 `requirements.md` 需求 x 的第 y 条，“非功能 x.y”指非功能需求 x 的第 y 条，“设计 §x”指 `design.md` 的章节（用于记录核实结论）。
- 一条验收标准可能由多个任务共同完成，各任务只负责自己那一层。
- “怎么验证”里的命令在仓库根目录运行（另有说明的除外）。需要数据库的测试一律用 `bash scripts/test-db.sh <测试路径>`，需要本机 Docker。依赖真机、模拟器、调试环境或真实密钥而暂时无法验证的条目，标为待验证并写明原因，任务保持 `IN_REVIEW`。
- 调试环境的电脑重建会中断正在运行的机器人任务，重建前必须征得所有者同意（见 `AGENTS.md`）。`packages/contracts`、`apps/computer` 的改动只有同步并重建远端电脑后才在真实机器人上生效，涉及任务：1.2、4.1。
- 开工前先记录基线：`bun run check:architecture`、`bun run typecheck` 的结果写在对应阶段下，避免把既有错误算到本 Spec 头上。“静默回复”改动的开工核对结果见阶段 1 基线（`design.md` §8.1）。
- 设计里标为“核实”的事项（外部渠道的 `origin`、例程改名对 slug 的影响、派发处能否跳过、可信来源字段、`UpdateProfile` 模型可见契约的来源）在对应任务里做，结论写进任务回写。
- 提交信息用中文，格式 `前端：…` 或 `修复：…`。

---

## 阶段 1：数据层与契约

变更前基线（`OutcomeGo`，`694b0e426`）：

- `bun run check:architecture` 通过，退出码 0。工作区边界、契约枚举、移动端边界与文案检查均通过，文案检查报告 1279 个未使用词条。
- `bun run typecheck` 通过，退出码 0。15 个任务全部成功，其中 1 个命中缓存。
- `git status` 显示工作树干净，静默回复没有未提交的重叠改动。`git log --oneline -8` 包含静默回复相关提交 `f34c370b1`。

- [x] 1.1 数据库迁移与 Prisma 模型
  - 状态：DONE
  - 这一步到底做什么：新增身份修订表和记忆快照表，写好迁移与回滚。只新增表，不改任何既有表。
  - 做完你能看到什么：测试库里能建出两张新表，生成的 Prisma 类型里有它们，回滚脚本能还原，删除机器人时两张表的行跟着删。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 非功能需求 2.1、2.5
    - `design.md` §3.2.1、§3.2.2、§4.3、§9.1.1
  - 主要改哪里：
    - `packages/db/prisma/schema.prisma`
    - `packages/db/prisma/migrations/202612040001_add_identity_revision_and_memory_snapshot/migration.sql`（新增）
    - `packages/db/prisma/migrations/202612040001_add_identity_revision_and_memory_snapshot/rollback.sql`（新增）
    - `packages/db/prisma/sql/raw-schema.sql`（核实是否需要登记）
    - `packages/db/test/identity-memory-snapshot-migration.integration.test.ts`（新增，参照既有的 `image-generation-migration.integration.test.ts`）
    - `packages/db/test/fresh-schema.integration.test.ts`（核实新表已包含）
  - 这一步先不做什么：不写任何业务逻辑，不回填数据，不改 `MemoryFact` 表。
  - 怎么算完成：
    1. 迁移只新增 `outcomego_bot_identity_revision`、`outcomego_bot_memory_snapshot` 与各自的索引、外键，既有表无任何改动，既有数据无需回填；快照表含 `kind` 列（默认 `rolling`）〔非功能 2.1〕
    2. `(botId, seq)` 唯一约束生效；删除机器人时两张表的行级联删除〔非功能 2.1、2.5〕
    3. `rollback.sql` 执行后两张表被移除，库回到升级前状态〔非功能 2.1〕
    4. `bun run db:generate` 后类型检查中能引用 `botIdentityRevision`、`botMemorySnapshot`〔非功能 2.1〕
    5. `scripts/test-db.sh` 建出的库包含新表（若依赖 `raw-schema.sql`，已登记）〔非功能 2.1〕
  - 怎么验证：`bun run db:generate`；`bash scripts/test-db.sh packages/db/test/identity-memory-snapshot-migration.integration.test.ts packages/db/test/fresh-schema.integration.test.ts`
  - 对应需求：非功能需求 2.1、2.5；为需求 2、6 提供存储
  - 对应设计：`design.md` §3.2.1、§3.2.2、§4.3、§9.1.1
  - 回写：
    - 修改 `packages/db/prisma/schema.prisma`，新增对应迁移与回滚 SQL、`identity-memory-snapshot-migration.integration.test.ts`，扩展 `fresh-schema.integration.test.ts`。
    - 实现前运行全新建库测试，预期因缺少两张新表失败，其他 2 项通过。实现后 `bun run db:generate` 通过，生成客户端包含两个模型委托。`bash scripts/test-db.sh packages/db/test/identity-memory-snapshot-migration.integration.test.ts packages/db/test/fresh-schema.integration.test.ts` 通过，4 项成功。
    - 核实测试库通过 `deploy-schema.ts` 的 Prisma `db push` 建表，无需登记到 `raw-schema.sql`。已验证重复迁移、默认 `kind`、唯一性、级联删除、回滚、重新部署与既有身份内容保留。
    - 遗留：无。

- [x] 1.2 契约与工具 Schema
  - 状态：DONE
  - 这一步到底做什么：在契约里加上 `UpdateProfile` 的 `identity`、`identity_append`，新增 `RetireMemory`、`ListMemory` 两个工具的定义与输入契约，新增记忆快照、身份修订、所有者新增修改的类型，集中放整理与快照常量。
  - 做完你能看到什么：服务器、电脑、客户端引用同一套类型；模型看到的工具说明与实际校验一致；两个对等测试通过且 `tool-reference.json` 没被改动。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 1、需求 7.1、7.5、7.7、需求 8.1、8.6
    - `design.md` §1.3「捕获契约对等」、§3.2.3–§3.2.5、§3.3.1–§3.3.3、§3.3.7、§9.1.2
  - 主要改哪里：
    - `packages/contracts/src/index.ts`
    - `packages/contracts/src/tool-contracts.ts`
    - `packages/contracts/src/reference-main-parsers.ts`
    - `packages/contracts/src/state-tools.ts`
    - `packages/contracts/src/subagent-dispatch.ts`
    - `packages/contracts/src/memory-management.ts`
    - `packages/contracts/src/memory-curation.ts`（新增）
    - `packages/contracts/src/identity-revisions.ts`（新增）
    - `packages/contracts/package.json`（导出）
    - `packages/contracts/src/cursor-tools.json`（如需）
    - `packages/contracts/test/memory-curation.test.ts`（新增）
    - `packages/contracts/test/identity-revisions.test.ts`（新增）
    - `packages/contracts/test/main-parser-parity.test.ts`、`apps/computer/test/tool-schema-parity.test.ts`（按 `UpdateProfile` 扩展更新）
  - 这一步先不做什么：不写服务端行为，不改电脑端注册，不改桌面端。
  - 怎么算完成：
    1. `identity`、`identity_append` 的严格契约接受 1–20000 字符，拒绝空字符串与超长；运行时参数传递保留原始字符串，供服务端按字段拒绝〔验收 1.1、1.2、1.3、1.4〕
    2. `tool-contracts.ts` 适配层给 `contracts.UpdateProfile` 增加两个字段与说明，说明里写明身份认知的含义和修改方式；已核实模型可见的 `UpdateProfile` 的来源（`withReferenceContract` 或 `cursor-tools.json`）并同步〔验收 1.6〕
    3. `main-parser-parity.test.ts`、`tool-schema-parity.test.ts` 通过，`tool-reference.json` 未被修改〔非功能 2.2〕
    4. `RetireMemoryToolInput`（`id` UUID、`reason` 1–200 字符）、`ListMemoryToolInput`（`offset` ≥ 0、`limit` 1–50）的 Effect Schema 与 JSON Schema 一致，有对照测试；两个工具不在 `tool-reference.json` 中〔验收 7.1、7.5〕
    5. `STATE_TOOL_TARGETS` 与 `UpdateStateInput.action` 含 `retire`；`subagent-dispatch.ts` 把两个工具列为子任务不可用〔验收 7.7〕
    6. 新增类型（`BotMemoryCreateInput`、`BotMemoryUpdateInput`、`BotMemorySnapshotSummary`（含 `kind`、`expiresAt`）、`BotMemorySnapshotDetail`、`MemoryChangeOp`、`SnapshotFact`、`BotIdentityRevisionSummary`、`BotIdentityRevisionDetail`）可编解码；`BotMemoryEntry`、`BotMemoryList` 的新增字段均可选，旧形态数据仍可解码〔验收 2.5、6.6、6.7，非功能 2.2〕
    7. `identity-changed` 事件元数据结构可编解码，且没有承载身份认知全文的字段〔验收 2.3，非功能 4.1〕
    8. 整理与快照常量集中在 `memory-curation.ts`：常规快照 30、整理前快照保留 7 天、修订 50、退役比例 20%、退役上限 30、下限 3、写入上限 10、例程 slug、计划、兜底提示词〔验收 6.5、6.13、8.1、8.6〕
  - 怎么验证：`bun test packages/contracts/test apps/computer/test/tool-schema-parity.test.ts`；`bun run typecheck`
  - 对应需求：需求 1.1–1.4、1.6、2.3、2.5、6.5–6.7、6.13、7.1、7.5、7.7、8.1、8.6；非功能 2.2、4.1
  - 对应设计：`design.md` §3.2.3–§3.2.5、§3.3.1–§3.3.3、§3.3.7、§9.1.2
  - 回写：
    - 更新 `packages/contracts` 的资料工具、记忆管理、状态工具与子任务分派契约，新增 `identity-revisions.ts` 和 `memory-curation.ts` 及其测试。`dynamic-catalog.ts` 接入资料工具的传输契约；服务端在任务 4.1 注册退役行为前保持原有分发范围。
    - 新增测试先失败，签入前 `bun test packages/contracts/test apps/computer/test/tool-schema-parity.test.ts` 通过，394 项成功。`bun run typecheck` 通过，15 个任务成功。
    - 核实 `CURSOR_TOOLS` 用 `withReferenceContract` 覆盖描述与输入 Schema，电脑端目录亦使用该适配。`cursor-tools.json` 和 `tool-reference.json` 无改动，两个新工具不在捕获基线中。
    - 偏离原因：需求 1.3 与 1.4 对混合调用互相冲突，且原有运行时按整个调用校验。按照所有者确认的规则保留有效资料变更，严格契约与模型 Schema 仍声明长度上限，运行时保留身份字符串以便服务端按字段拒绝。四份追踪文档已同步。
    - 遗留：身份业务校验在任务 2.2，两个工具的运行时行为在任务 4.1，真实机器人验证在任务 6.1。

### 阶段检查

- [x] 1.3 阶段 1 检查点
  - 状态：DONE
  - 这一步到底做什么：只检查数据层与契约是不是已经站稳，不再扩新范围。
  - 做完你能看到什么：可以进入身份认知和记忆变更记录的服务端开发。
  - 先依赖什么：1.1、1.2
  - 开始前先看：`requirements.md`、`design.md`、`tasks.md`
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不加新需求，不补功能。
  - 怎么算完成：
    1. 阶段 1 的任务状态已回写，类型检查没有新增错误〔非功能 2.1〕
    2. 与工作区“静默回复”改动的重叠已处理并记录〔非功能 2.2〕
  - 怎么验证：`bun run typecheck`；`bun run check:architecture`；上述各任务的测试命令
  - 对应需求：非功能需求 2.1、2.2
  - 对应设计：`design.md` §9.1
  - 回写：
    - `bun run check:architecture`、`bun run typecheck` 均通过，与开工前基线一致。重新生成 Prisma 客户端，迁移与全新建库测试 4 项通过，契约与电脑端对等测试 394 项通过。
    - 开工时静默回复改动已有提交，`packages/contracts/src/index.ts`、`packages/messaging/src/index.ts`、`packages/messaging/src/prompts/platform.json`、`packages/messaging/src/turn-notes.ts`、`apps/server/src/services/internal-tool-service.ts`、`apps/worker/src/worker.ts`、`apps/computer/src/runtime/` 均无未提交重叠改动。阶段 1 基于当前分支实现。
    - 遗留：真实机器人验证由任务 6.1 负责。

---

## 阶段 2：身份认知

- [x] 2.1 身份写入单一路径与修订
  - 状态：DONE
  - 这一步到底做什么：新增 `BotIdentityService.setIdentity`，让所有身份认知写入（含客户端现有的保存）都经过它，由它写修订、基线、裁剪历史、发 `bot.updated` 事件。
  - 做完你能看到什么：所有者在设置里改身份认知后，数据库里多一条修订；第一次变更前的原内容自动成为“初始版本”；超过 50 条自动裁剪。
  - 先依赖什么：1.1、1.2
  - 开始前先看：
    - `requirements.md` 需求 2.1、2.2、2.7、非功能需求 2.3、3.2、4.1
    - `design.md` §2.3.1、§3.2.1、§6.1、§9.2.1
  - 主要改哪里：
    - `apps/server/src/services/bot-identity.ts`（新增）
    - `apps/server/src/services/bot-service.ts`
    - `apps/server/test/bot-identity.integration.test.ts`（新增）
  - 这一步先不做什么：不接机器人工具，不发时间线事件，不做 HTTP 修订接口。
  - 怎么算完成：
    1. 内容变化时同一事务内写入且仅写入一条修订；内容未变不产生修订〔验收 2.1〕
    2. 无修订且内容非空时，第一次变更先写入基线修订〔验收 2.2〕
    3. 超过 50 条后只保留最近 50 条〔验收 2.7〕
    4. 修订记录来源与发起回合 ID，可据此追溯〔非功能 3.2〕
    5. `bot.updated` 事件带 `identityChanged`，payload 不含身份认知全文〔非功能 4.1〕
    6. 客户端 `PATCH` 保存身份认知的现有行为与测试保持不变，清空后保存可恢复的空修订；同一内容重复保存不重复产生修订〔验收 2.1，非功能 2.3〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/bot-identity.integration.test.ts apps/server/test/bot-model.test.ts`（后者是既有的机器人更新测试，含 `identityRecognition`）
  - 对应需求：需求 2.1、2.2、2.7；非功能需求 2.3、3.2、4.1
  - 对应设计：`design.md` §2.3.1、§3.2.1、§6.1、§9.2.1
  - 回写：
    - 新增 `bot-identity.ts`，将 `BotService.update` 的身份写入接入 `setIdentity`。写入、基线、修订裁剪和 `bot.updated` 在同一事务完成。新增集成测试，更新既有 `bot-model.test.ts` 的数据库模拟。
    - 实现前集成测试因修订列表为空失败。实现后 `bash scripts/test-db.sh apps/server/test/bot-identity.integration.test.ts apps/server/test/bot-model.test.ts` 通过，4 项成功。
    - 核实所有者现有保存允许清空。经所有者确认继续保留此能力，并保存可恢复的空修订，因为原设计的 1 字符下限与既有测试冲突。已同步需求、设计、任务与覆盖矩阵。
    - 遗留：机器人工具写入、带回合 ID 的修订、工具调用重试由 2.2 验证，恢复空修订由 2.4 验证。

- [x] 2.2 `UpdateProfile` 身份字段与回合准入
  - 状态：DONE
  - 这一步到底做什么：让机器人通过 `UpdateProfile` 的 `identity`、`identity_append` 修改自己的身份认知，并只在所有者在场的私聊回合允许。
  - 做完你能看到什么：私聊里让机器人改身份认知能成功；后台定时任务、群聊里同样的调用被拒绝并说明原因。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 1.1–1.4、1.7、需求 3
    - `design.md` §2.3.1、§3.3.1、§6.2、§8.1「外部渠道视为所有者本人」、§9.2.2
  - 主要改哪里：
    - `apps/server/src/update-state.ts`
    - `apps/server/src/services/internal-tool-service.ts`（核实 `runId` 传递，必要时小改）
    - `apps/server/test/state-tools.integration.test.ts`
    - `apps/server/test/profile-state.integration.test.ts`
  - 这一步先不做什么：不发时间线事件，不改提示词，不做客户端。
  - 怎么算完成：
    1. 私聊（`origin = user` 且 `bot_dm`）里 `identity` 整体替换、`identity_append` 追加，结果含 `identity_revision_id` 与前后长度〔验收 1.1、1.2〕
    2. 追加后超过 20000、`identity` 与 `identity_append` 同时出现、内容为空白均被拒绝且原文不变〔验收 1.2、1.3〕
    3. 与名称、描述等其他字段同时传入时其他字段照常保存，包括身份字段为空白、超长、同时传入或回合不具备权限的情况；只传身份且被拒时返回整体 `refused` 结果，而不是 HTTP 错误〔验收 1.4、3.4〕
    4. `routine`、`outcome`、`outcome_thread`、`event`、`connector`、`agent`、`group`、`bootstrap`、`background_revival`、`handoff_resume`、`broadcast` 各 `origin`、群聊频道、缺失 `runId` 均被拒绝，返回让机器人转告所有者的说明〔验收 3.1、3.2〕
    5. 子任务机器人无法写入身份认知〔验收 3.3〕
    6. 直接编辑 `profile.json` 不影响身份认知，`profile.json` 字段集合不变〔验收 1.7〕
    7. 同一 `callId` 重试不重复产生修订〔非功能 2.3〕
    8. 已核实微信 iLink 等外部渠道入站消息的实际 `origin`，结论写入任务回写〔设计 §8.1〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/state-tools.integration.test.ts apps/server/test/profile-state.integration.test.ts`
  - 对应需求：需求 1.1–1.4、1.7、3.1–3.4；非功能需求 2.3
  - 对应设计：`design.md` §2.3.1、§3.3.1、§6.2、§9.2.2
  - 回写：
    - 更新 `update-state.ts`、`tool-results.ts` 与两份状态工具集成测试。身份写入、修订与调用回执同事务完成，重复追加使用原回执；混合调用保留其他有效字段。
    - 实现前测试因身份字段未进入业务处理失败。实现后两个数据库测试文件共 4 项通过，契约结果相关测试 35 项通过，服务端类型检查通过。
    - 核实内部工具服务传递 `request.runId`。微信 iLink 入站只接收绑定所有者的私聊消息，复用机器人主 `bot_dm`，`acceptDirectUserMessage` 生成 `origin = user` 的回合，符合准入条件。外部群聊在该入口直接拒绝。
    - 现有 `profile.json` 还有 `avatarColor`、`avatarShape`、`namedBy`，测试按实际字段集合断言且验证文件编辑不会改身份认知。真实外部消息联调推迟到调试环境。

- [x] 2.3 时间线事件与提示词标题
  - 状态：DONE
  - 这一步到底做什么：机器人改身份认知时在私聊时间线留下 `identity-changed` 事件（不唤醒机器人），并把系统提示词里身份认知段落的标题改清楚。
  - 做完你能看到什么：私聊里出现一条系统事件；旧客户端显示一行回退文字而不是空白；机器人从提示词里能认出“这是我的身份认知，可以用 `UpdateProfile` 改”。
  - 先依赖什么：2.2
  - 开始前先看：
    - `requirements.md` 需求 1.5、1.6、2.3、2.4、非功能需求 2.4、4.1
    - `design.md` §3.2.5、§3.4、§6.9、§8.1「提示词标题变更」、§9.2.3
  - 主要改哪里：
    - `packages/messaging/src/timeline-events.ts`
    - `packages/messaging/src/index.ts`
    - `packages/messaging/src/platform-system-prompt.ts`
    - `packages/product-core/src/channel-events.ts`
    - `packages/messaging/test/timeline-events.integration.test.ts`
    - `packages/messaging/test/platform-system-prompt.test.ts`
    - `packages/product-core/test/`
  - 这一步先不做什么：不做客户端渲染，不做修订接口。
  - 怎么算完成：
    1. 机器人通过工具改动后私聊多一条 `identity-changed` 事件，`content` 为回退文本，元数据只含修订 ID、来源、字符数，不含身份认知全文〔验收 2.3、2.4，非功能 4.1〕
    2. 事件追加后不入队唤醒机器人，`name-changed` 现有行为（会唤醒）不变〔验收 2.3〕
    3. 下一回合收到 `<instructions_update>`，内容为“Bot-specific instructions”段的 diff〔验收 1.5〕
    4. 身份认知段落标题含修改方式说明；身份认知为空时 `renderAgentProfileFiles` 的一行提示仍说明该能力〔验收 1.6〕
    5. 标题变更在升级后的首个回合至多产生一次更新通知，之后稳定〔非功能 2.4〕
    6. `channelIdentityChangedEventFor` 能解析事件，列表摘要为可读文字〔验收 2.4〕
    7. 同一 `callId` 重试不重复追加事件〔非功能 2.3〕
  - 怎么验证：`bash scripts/test-db.sh packages/messaging/test/timeline-events.integration.test.ts`；`bun test packages/messaging/test/platform-system-prompt.test.ts packages/product-core/test`
  - 对应需求：需求 1.5、1.6、2.3、2.4；非功能需求 2.3、2.4、4.1
  - 对应设计：`design.md` §3.2.5、§3.4、§6.9、§9.2.3
  - 回写：
    - 更新消息层时间线、身份提示词、资料工具写入链路与 `product-core` 事件解析。时间线事件和修订同事务保存，回退文案为 `Identity updated`。
    - 数据库验证 `bash scripts/test-db.sh packages/messaging/test/timeline-events.integration.test.ts apps/server/test/state-tools.integration.test.ts` 通过，3 项成功。`bun test packages/messaging/test/platform-system-prompt.test.ts packages/product-core/test` 通过，192 项成功。
    - 已验证不依赖会话活跃状态、不唤醒、同调用 ID 不重复、原改名唤醒行为和标题更新的单次确认。客户端实际呈现由 5.4、6.1 核验。

- [x] 2.4 修订接口与客户端库
  - 状态：DONE
  - 这一步到底做什么：提供所有者用的修订列表、单条全文、恢复三个接口和客户端库方法。
  - 做完你能看到什么：用客户端库能列出最近 50 条修订、读某条全文、恢复到某条，恢复后产生新修订。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 2.5、2.6、3.5
    - `design.md` §2.3.2、§3.3.6、§6.3、§9.2.4
  - 主要改哪里：
    - `apps/server/src/routes/client.ts`
    - `packages/client-core/src/client.ts`
    - `apps/server/test/bot-identity.integration.test.ts`（2.1 新增，本任务扩展）
  - 这一步先不做什么：不做桌面端界面；机器人工具不提供这些能力。
  - 怎么算完成：
    1. 列表返回最近 50 条摘要（来源、时间、字符数、`restoredFromId`），不含全文〔验收 2.5〕
    2. 单条接口返回全文；不属于该机器人的修订返回 404〔验收 2.5〕
    3. 恢复后 `bot.instructions` 等于该修订，产生 `owner` 来源的新修订并带 `restoredFromId`，历史不减少〔验收 2.6〕
    4. 机器人动态工具目录中不存在读取修订或恢复的工具〔验收 3.5〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/bot-identity.integration.test.ts`；`bun run typecheck`
  - 对应需求：需求 2.5、2.6、3.5
  - 对应设计：`design.md` §2.3.2、§3.3.6、§6.3、§9.2.4
  - 回写：
    - `client.ts` 路由、`BotService` 与客户端库提供历史列表、单条内容和恢复接口。集成测试验证摘要、会话检查、跨机器人读取拒绝及恢复空修订。
    - `bash scripts/test-db.sh apps/server/test/bot-identity.integration.test.ts` 通过 2 项，`bun run typecheck` 通过 15 个任务。
    - 桌面端入口与操作留待 5.3。

### 阶段检查

- [ ] 2.5 阶段 2 检查点
  - 状态：IN_REVIEW
  - 这一步到底做什么：检查身份认知的服务端链路是不是已经跑通：机器人写、事件、修订、恢复、拒绝。
  - 做完你能看到什么：不是零散代码，而是一条完整主链路和主要异常路径。
  - 先依赖什么：2.1、2.2、2.3、2.4
  - 开始前先看：`requirements.md` 需求 1–3、`design.md` §2.3.1–§2.3.2、`tasks.md`
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不加新范围。
  - 怎么算完成：
    1. 用集成测试走通“机器人改 → 事件 → 修订 → 所有者恢复 → 机器人收到更新通知”〔验收 1.1、1.5、2.3、2.6〕
    2. 后台与群聊拒绝路径有测试〔验收 3.1、3.2〕
    3. 已知缺口和风险已记录
  - 怎么验证：`bash scripts/test-db.sh apps/server/test packages/messaging/test`；`bun run typecheck`
  - 对应需求：需求 1、2、3
  - 对应设计：`design.md` §2.3.1、§2.3.2、§6.1–§6.3、§6.9
  - 回写：
    - `bot-identity.integration.test.ts` 验证工具写入、时间线事件、所有者查询和恢复，以及恢复后生成 `<instructions_update>`。`profile-state.integration.test.ts` 验证后台及群聊拒绝。上述测试与状态工具、时间线测试合跑，7 项通过。`bun run typecheck` 通过。
    - 全量阶段回归结果为 2900 项通过、5 项跳过、8 项失败。启动恢复和微信重启相关两文件在新建测试库隔离复跑共 14 项通过。隔离结果无法证明全量组合通过。两条提示词基线测试已隔离本规格新增文字，剩余差异为已有静默回复提示词，在本任务范围内保留。
    - 所有者同意记录例外并继续。微信入站准入结论见 2.2，真实机器人与移动端验收留待 6.1。

---

## 阶段 3：记忆变更记录与快照（服务端）

- [x] 3.1 变更记录器与快照存储
  - 状态：DONE
  - 这一步到底做什么：新增统一的 `withMemoryChange` 记录器，让机器人自有记忆的所有写入口都经过它：在同一事务里写变更记录、保存快照、保留最新 30 个常规快照；整理回合另存只保留 7 天的整理前快照。
  - 做完你能看到什么：机器人写、替换、遗忘一条记忆后，数据库里多一个快照和一条记录；同一回合的多次写入合并成一条；超过 30 个自动淘汰最旧的。
  - 先依赖什么：1.1、1.2
  - 开始前先看：
    - `requirements.md` 需求 6.1–6.6、6.12、6.13、非功能需求 1.1、2.1、3.1、3.4
    - `design.md` §2.3.3、§3.2.2、§3.2.3、§4.2、§6.4、§6.5、§9.3.1
  - 主要改哪里：
    - `packages/messaging/src/memory-snapshots.ts`（新增）
    - `packages/messaging/src/memory-facts.ts`
    - `packages/messaging/src/agent-data.ts`
    - `packages/messaging/test/memory-snapshots.test.ts`（新增）
    - `packages/messaging/test/memory-snapshots.integration.test.ts`（新增）
  - 这一步先不做什么：不做抹除（3.2）、快照接口与恢复（3.3）、所有者新增修改（3.4）、`RetireMemory`（4.1）；不改提取器的行协议与提示词；共享用户记忆不记录。
  - 怎么算完成：
    1. `writeMemory`、`replaceMemory`、`forgetMemory`、提取器应用结果、模板初始化各自在同一事务内产生一条变更记录与快照，含操作类型、内容、原因、来源、`runId`、时间；`deleteBotMemories`、`retireMemory`、所有者新增修改、恢复在各自任务中接入同一入口〔验收 6.1，非功能 3.1〕
    2. 已有活动记忆而尚无常规快照时，首次变更先落基线快照（来源 `baseline`），基线计入 30 个，整理前快照不计入〔验收 6.2、6.5〕
    3. 同一回合同一来源的多次变更合并到保留批次，交错写入后将批次移到最新位置；同回合不同来源各自一条〔验收 6.3〕
    4. 去重、替换为相同内容不产生记录与快照〔验收 6.4〕
    5. 常规快照超过 30 个后只保留最新 30 个，被淘汰的总是 `seq` 最小的〔验收 6.5〕
    6. 记录器支持 `pinBefore`：设置时在该回合第一次实际变更前另存一个整理前快照（`kind = pre_curation`，事实为变更前状态，`changes` 为空），同一 `runId` 只保存一个，没有实际变更时不保存；同回合合并只针对常规快照，不会并入整理前快照〔验收 6.12〕
    7. 整理前快照只保留 7 天：满 7 天后列表与恢复视其为不存在，并在其后的记忆变更时物理删除；7 天内不受常规快照 30 个上限影响，也不因常规快照被淘汰而被删除〔验收 6.13〕
    8. 快照来源（机器人、提取、整理、所有者、模板、恢复、基线）的映射有单元测试〔验收 6.6〕
    9. 并发写入同一机器人时 `seq` 唯一、无重复记录；1000 条活动记忆时一次变更仍在同一事务内完成〔非功能 1.1〕
    10. 所有写入口都经 `withMemoryChange`，底层 `insertMemoryFact`、`replaceMemoryFact` 不直接记账，`replace` 不重复记录〔非功能 3.4〕
    11. 既有记忆测试（corrections、chaos、parity、retry-revision 等）无回归，`memoryRevision` 与租约防护行为不变〔非功能 2.1〕
  - 怎么验证：`bun test packages/messaging/test/memory-snapshots.test.ts`；`bash scripts/test-db.sh packages/messaging/test/memory-snapshots.integration.test.ts packages/messaging/test/memory-corrections.integration.test.ts packages/messaging/test/memory-chaos.integration.test.ts packages/messaging/test/memory-parity.integration.test.ts`
  - 对应需求：需求 6.1–6.6、6.12、6.13；非功能需求 1.1、2.1、3.1、3.4
  - 对应设计：`design.md` §2.3.3、§3.2.2、§3.2.3、§6.4、§6.5、§9.3.1
  - 回写：
    - `agent-data.ts` 的统一记录器接入工具写入、替换、遗忘、提取器与模板初始化，并通过命名空间锁序列化快照。`update-state.ts` 为遗忘传递回合 ID。
    - 新增集成测试先因无快照失败。实现后快照单元测试通过，指定数据库测试加模板和重试测试共 59 项通过，消息层类型检查通过。覆盖交错写入、并发序号、超过 1000 条事实的完整快照、整理前保留和过期清理。
    - 所有者确认交错写入仍按回合与来源合并，变更后的保留批次移到最新位置，以解决需求 6.3 与原设计的差异；另确认需求 8.3 使用 `ListMemory`，因为 `RecallMemory` 无列举模式。已同步追踪文档。
    - 遗留：快照读接口与到期校验由 3.3 完成，其他写入路径由对应任务接入记录器。

- [x] 3.2 永久删除时抹除快照与记录
  - 状态：DONE
  - 这一步到底做什么：机器人 `forget` 或所有者删除单条记忆时，在同一事务里把该事实的内容从所有保留的快照和变更记录中抹掉；清空记忆时删除全部快照。
  - 做完你能看到什么：删除一条记忆后，翻遍该机器人所有快照和记录都找不到它的文字，记录里只剩“已永久删除”的操作类型与时间。
  - 先依赖什么：3.1
  - 开始前先看：
    - `requirements.md` 需求 6.9、6.10、7.4、非功能需求 4.4
    - `design.md` §2.3.6、§6.6、§8.1「永久删除不可撤销」「抹除只覆盖同一文本」、§9.3.2
  - 主要改哪里：
    - `packages/messaging/src/memory-snapshots.ts`
    - `packages/messaging/src/agent-data.ts`
    - `packages/messaging/test/memory-snapshots.test.ts`
    - `packages/messaging/test/memory-snapshots.integration.test.ts`
  - 这一步先不做什么：不抹除被替代的旧版本文本；不做快照接口。
  - 怎么算完成：
    1. `forget` 与所有者删除单条，在同一事务内从全部保留快照（含整理前快照）的 `facts` 与变更记录的操作中抹除同一 `logicalId` 的内容（含 `replace` 的 `from`），记录保留操作类型与时间，`factCount` 同步更新〔验收 6.9，非功能 4.4〕
    2. 抹除失败时删除整体回滚，不会出现“事实已删但快照仍留内容”〔非功能 4.4〕
    3. 抹除范围只覆盖同一 `logicalId`，被替代的旧版本文本不在其列，有测试固定该边界〔验收 6.9〕
    4. 清空全部记忆时同时删除该机器人的全部快照（含整理前快照）与记录〔验收 6.10〕
    5. `forget` 仍永久删除，包括历史副本〔验收 7.4〕
  - 怎么验证：`bun test packages/messaging/test/memory-snapshots.test.ts`；`bash scripts/test-db.sh packages/messaging/test/memory-snapshots.integration.test.ts packages/messaging/test/memory-history-reliability.integration.test.ts`
  - 对应需求：需求 6.9、6.10、7.4；非功能需求 4.4
  - 对应设计：`design.md` §2.3.6、§6.6、§9.3.2
  - 回写：`agent-data.ts` 与 `memory-snapshots.ts` 在删除事务内清理全部保留快照及操作内容，清空时删除全部历史。新增数据库测试先确认残留，再验证按逻辑 ID 抹除、旧版本独立删除及注入抹除失败后的事务回滚。快照单元测试与两份数据库测试共 5 项通过，消息层类型检查通过。

- [x] 3.3 快照接口与恢复
  - 状态：DONE
  - 这一步到底做什么：提供所有者用的快照列表、详情、恢复三个接口和客户端库方法。
  - 做完你能看到什么：用客户端库能列出最近 30 个常规快照与 7 天内整理前快照的摘要、读某个快照的全部事实和操作，恢复到某个快照后当前记忆与它一致，恢复本身又是一条新记录。
  - 先依赖什么：3.1、3.2
  - 开始前先看：
    - `requirements.md` 需求 6.6、6.7、6.8、6.11、6.13、非功能需求 1.2
    - `design.md` §2.3.4、§3.2.4、§3.3.5、§6.7、§9.3.3
  - 主要改哪里：
    - `packages/messaging/src/agent-data.ts`
    - `apps/server/src/routes/client.ts`
    - `packages/client-core/src/client.ts`
    - `apps/server/test/memory-management.integration.test.ts`
  - 这一步先不做什么：不做桌面端界面；机器人工具不提供读取或恢复快照的能力。
  - 怎么算完成：
    1. 列表含最多 30 条常规快照与仍在 7 天保留期内的整理前快照摘要，按 `seq` 倒序，含 `kind`、来源、新增/替代/退役/删除四类计数、整理前快照的 `expiresAt`，不含事实全文〔验收 6.6，非功能 1.2〕
    2. 详情返回事实与操作列表；不属于该机器人的快照返回 404 `memory_snapshot_not_found`〔验收 6.7〕
    3. 恢复后当前活动事实（按 `logicalId + tier`）等于快照：快照里有而当前没有的被恢复且保留原创建日期与来源，当前独有的被退役而不是删除〔验收 6.8〕
    4. 满 7 天的整理前快照不出现在列表中，详情与恢复返回 404；恢复整理前快照同样使当前活动事实等于它〔验收 6.8、6.13〕
    5. 恢复本身产生新记录与快照，并使已固定的记忆提示词失效；恢复结果可以再被恢复回去〔验收 6.8〕
    6. 路由 `/memory-snapshots` 与现有 `/memories/:memoryId` 不冲突；机器人动态工具目录中不存在读取或恢复快照的工具〔验收 6.11〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/memory-management.integration.test.ts`；`bun run typecheck`
  - 对应需求：需求 6.6、6.7、6.8、6.11、6.13；非功能需求 1.2
  - 对应设计：`design.md` §2.3.4、§3.2.4、§3.3.5、§6.7、§9.3.3
  - 回写：服务端与客户端库提供快照摘要、详情和恢复。恢复按逻辑 ID 与类型计算差异，批量恢复缺失事实并保留原日期和来源，退役当前独有事实，失效记忆提示词。`bash scripts/test-db.sh apps/server/test/memory-management.integration.test.ts` 通过 8 项，覆盖整理前快照恢复以及跨机器人、过期快照的 404。`bun run typecheck` 通过 15 个任务。

- [x] 3.4 所有者新增、修改接口
  - 状态：DONE
  - 这一步到底做什么：提供所有者新增、修改记忆的接口和客户端库方法，并让列表带上来源。
  - 做完你能看到什么：用客户端库能新增一条记忆、改它的内容或类型；这两个操作都在变更记录里留下一条所有者记录。
  - 先依赖什么：3.1、3.2
  - 开始前先看：
    - `requirements.md` 需求 4.2、4.4、需求 5.1–5.5、需求 6.1、非功能需求 1.2、2.2
    - `design.md` §2.3.7、§3.2.4、§3.3.4、§9.3.4
  - 主要改哪里：
    - `packages/messaging/src/agent-data.ts`
    - `apps/server/src/routes/client.ts`
    - `packages/client-core/src/client.ts`
    - `apps/server/test/memory-management.integration.test.ts`
  - 这一步先不做什么：不做桌面端界面，不做共享用户记忆的管理。
  - 怎么算完成：
    1. `POST` 新增以 `origin = owner` 写入，空内容或规范化后为空返回 400，响应带更新后的列表与新条目 ID〔验收 5.1〕
    2. 相同规范化文本返回“已存在”（`saved: false`），列表不变，不产生记录〔验收 5.2、6.4〕
    3. `PATCH` 改内容或类型走替代语义：旧事实成为历史，新事实来源 `owner`，提示词立即失效，记一条所有者记录〔验收 5.3、6.1〕
    4. 目标已被替代、退役或删除返回 409 `memory_fact_changed`，不覆盖较新内容〔验收 5.4〕
    5. 规范化后超过 500 字符的内容返回规范化结果供核对，不静默改变含义〔验收 5.5〕
    6. `GET` 列表的每条带可选 `origin`，旧字段不变，列表保持 1000 条上限〔验收 4.2，非功能 1.2、2.2〕
    7. 单条删除与清空保持现有行为：只影响该机器人自有记忆，不影响共享用户记忆与待处理的学习任务，并使提示词立即失效〔验收 4.4〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/memory-management.integration.test.ts`；`bun run typecheck`
  - 对应需求：需求 4.2、4.4、5.1–5.5、6.1；非功能需求 1.2、2.2
  - 对应设计：`design.md` §2.3.7、§3.2.4、§3.3.4、§9.3.4
  - 回写：所有者新增和修改接口已接入统一记录器。列表携带来源与保存结果，修改沿用替代语义。数据库测试 9 项通过，验证规范化、去重、历史保留、409 和恢复。`bun run typecheck` 的 15 个任务通过。

### 阶段检查

- [ ] 3.5 阶段 3 检查点
  - 状态：IN_REVIEW
  - 这一步到底做什么：检查记忆变更记录是不是已经能跑通：写、记录、快照、抹除、恢复、所有者新增修改。
  - 做完你能看到什么：服务端侧记忆管理完整，可以开始整理能力与桌面端。
  - 先依赖什么：3.1、3.2、3.3、3.4
  - 开始前先看：`requirements.md` 需求 4–6、`design.md` §2.3.3–§2.3.7、`tasks.md`
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不加新范围。
  - 怎么算完成：
    1. 集成测试走通“机器人写入 → 快照 → 所有者修改 → 删除并抹除 → 恢复到早先快照 → 提示词失效”〔验收 6.1、6.8、6.9〕
    2. 既有记忆测试集合全部通过，没有行为回归〔非功能 2.1〕
    3. `design.md` §8.2 中与快照相关的待确认项（数量与单位、记录保留、抹除范围）已有结论或明确延期
  - 怎么验证：`bash scripts/test-db.sh packages/messaging/test apps/server/test`；`bun run typecheck`
  - 对应需求：需求 4–6
  - 对应设计：`design.md` §2.3.3–§2.3.7、§6.4–§6.7、§8.2
  - 回写：补充所有者修改、恢复后永久删除历史的接口断言。阶段回归 2904 项通过、5 项跳过、9 项失败，快照和记忆管理通过。失败包含 2.5 已记录的启动恢复、静默回复提示词快照、微信重启，以及单独重跑通过的 OAuth 测试。按所有者批准的例外继续。`bun run typecheck` 通过。快照按回合和来源合并，常规保留 30 个，整理前保留 7 天，记录随快照淘汰，永久抹除只覆盖同一逻辑 ID。

---

## 阶段 4：整理能力与每日整理

- [x] 4.1 `ListMemory` 与 `RetireMemory` 工具
  - 状态：DONE
  - 这一步到底做什么：让机器人能分页读完自己的全部活动记忆（`ListMemory`），并能带原因地软退役一条事实（`RetireMemory`）；两个工具作为第一方动态工具注册到电脑端。
  - 做完你能看到什么：在机器人回合里 `GetDynamicTools` 能看到这两个工具；`ListMemory` 一页返回最多 50 条带 ID 的事实；`RetireMemory` 后该事实从提示词与召回中消失，所有者在变更记录里看到原因。
  - 先依赖什么：1.2、3.1
  - 开始前先看：
    - `requirements.md` 需求 7.1–7.3、7.5–7.7、非功能需求 1.3、2.3、3.1
    - `design.md` §3.3.2、§3.3.3、§9.4.1
  - 主要改哪里：
    - `packages/messaging/src/agent-data.ts`
    - `apps/server/src/services/internal-tool-service.ts`
    - `apps/server/src/update-state.ts`
    - `apps/server/src/memory-tool-result.ts`
    - `apps/computer/src/runtime/dynamic-catalog.ts`
    - `apps/server/test/memory-tools.integration.test.ts`
    - `apps/computer/test/memory-curation-tools.test.ts`（新增）
  - 这一步先不做什么：不做整理护栏（4.2）、不做整理例程（4.3）、不改 `UpdateMemory`、`RecallMemory` 的参数。电脑端改动需同步并重建远端电脑后才能在真实机器人上验证（重建前先征得所有者同意）。
  - 怎么算完成：
    1. `RetireMemory` 写 `supersededAt`、不写后继；该事实不再出现在提示词、默认召回、管理面板列表；已固定的记忆提示词失效；结果返回被退役的内容〔验收 7.1〕
    2. 缺原因，或目标已被替代、退役、不存在、属于共享用户记忆，均返回 `refused` 且不改数据〔验收 7.2〕
    3. 原因写入该次变更记录对应的操作，记录里来源与 `runId` 齐全〔验收 7.3、6.1，非功能 3.1〕
    4. `ListMemory` 按创建时间倒序分页，首行给出活动事实总数与本页范围，每条带 ID、类型、创建日期、来源；单页字符预算 12000，`limit` 不超过 50，最多读到 1000 条〔验收 7.5，非功能 1.3〕
    5. `RecallMemory` 的 `includeHistory` 仍能看到已退役事实并标明已替代或退役及日期〔验收 7.6〕
    6. 子任务调用得到 403 `subagent_tool_forbidden`；两个工具出现在父 agent 与例程回合的动态目录，不出现在子任务、只读模式、研究回合〔验收 7.7〕
    7. 同一 `callId` 重试不重复退役、不重复记录〔非功能 2.3〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/memory-tools.integration.test.ts`；`bun test apps/computer/test/memory-curation-tools.test.ts apps/computer/test/tool-schema-parity.test.ts`
  - 对应需求：需求 6.1、7.1–7.3、7.5–7.7；非功能需求 1.3、2.3、3.1
  - 对应设计：`design.md` §3.3.2、§3.3.3、§9.4.1
  - 回写：两个动态工具接入电脑目录和服务端，列表按日期分页并受 12000 字符和 1000 条限制，退役记录原因并使固定记忆失效。目录测试确认父代理与例程可用、子任务和两种只读模式不可用。指定电脑测试 9 项、数据库测试 2 项通过。真实机器人联调留待 6.1。

- [x] 4.2 整理护栏与记录来源
  - 状态：DONE
  - 这一步到底做什么：在服务端强制整理回合的安全护栏：不能 `forget`、`replace`，不能动所有者写的事实，退役与写入有条数上限；整理回合产生的变更记录来源记为“每日整理”。
  - 做完你能看到什么：用脚本化的工具调用模拟一个整理回合，试图越界的调用全被拒绝，合规的调用合并成一条来源为“每日整理”的记录，并在首次变更前另存一个整理前快照。
  - 先依赖什么：4.1
  - 开始前先看：
    - `requirements.md` 需求 6.12、8.6、8.7、8.8、非功能需求 2.1、4.3
    - `design.md` §2.3.5 步骤 6–7、§6.8、§9.4.2
  - 主要改哪里：
    - `apps/server/src/update-state.ts`
    - `packages/messaging/src/memory-curation.ts`（新增）
    - `packages/messaging/test/memory-curation.test.ts`（新增）
    - `packages/messaging/test/memory-curation.integration.test.ts`（新增）
  - 这一步先不做什么：不创建整理例程，不写整理指令（4.3）。
  - 怎么算完成：
    1. 通过 `routineContext` 识别出由 `memory-curation` 例程触发的回合；该回合里 `forget`、`replace` 被拒绝〔验收 8.7〕
    2. 该回合里 `RetireMemory` 退役 `origin = owner` 的事实被拒绝〔验收 8.7〕
    3. 退役条数不超过 `min(30, max(3, ceil(整理前活动事实数 × 0.2)))`，写入不超过 10 条，超出的请求被拒绝并说明留待下次；上限计算有单元测试〔验收 8.6〕
    4. 该回合内全部变更合并为一条来源 `curation` 的记录与一个常规快照，每个退役带原因；所有者能恢复到整理前快照（带“整理前”标签）〔验收 8.8、6.1〕
    5. 整理回合首次实际变更前另存一个整理前快照（每回合一个，通过 `pinBefore` 触发）；没有实际变更的整理回合不产生任何快照〔验收 6.12、8.8〕
    6. 护栏用脚本化工具调用测试断言，不依赖模型是否遵守指令〔非功能 4.3〕
    7. 护栏只对整理例程触发的回合生效，普通对话与其他例程里的 `UpdateMemory` 行为不变〔非功能 2.1〕
  - 怎么验证：`bun test packages/messaging/test/memory-curation.test.ts`；`bash scripts/test-db.sh packages/messaging/test/memory-curation.integration.test.ts apps/server/test/memory-tools.integration.test.ts`
  - 对应需求：需求 6.1、6.12、8.6、8.7、8.8；非功能需求 2.1、4.3
  - 对应设计：`design.md` §2.3.5、§6.8、§9.4.2
  - 回写：按例程执行关联识别整理回合。退役与新增额度在记忆事务内持久化，避免并发或快照淘汰影响计数。已验证保护所有者事实、拒绝遗忘与替换、并发配额与恢复整理前状态。指定单元测试 1 项、数据库测试 3 项、服务端类型检查通过。

- [x] 4.3 受管整理例程
  - 状态：DONE
  - 这一步到底做什么：为每个机器人创建每日整理例程（`memory-curation`，默认每天所有者时区 03:00），无变化时跳过；worker 识别整理回合并附加完整整理指令。
  - 做完你能看到什么：新建的机器人和升级后的旧机器人都有这条例程；所有者在例程界面能暂停、改时间、“立即运行”；记忆没变的日子不产生整理回合。
  - 先依赖什么：4.2
  - 开始前先看：
    - `requirements.md` 需求 8.1–8.5、8.9–8.11、非功能需求 2.5、3.3、4.3
    - `design.md` §2.3.5、§3.3.7、§3.4、§6.10、§8.1「例程识别依赖 slug」「派发处跳过的可行性」、§9.4.3
  - 主要改哪里：
    - `packages/messaging/src/memory-curation.ts`
    - `packages/messaging/src/routines.ts`
    - `apps/server/src/services/bot-service.ts`
    - `apps/worker/src/worker.ts`
    - `packages/messaging/test/memory-curation.integration.test.ts`
    - `apps/worker/test/memory-curation-instructions.test.ts`（新增）
  - 这一步先不做什么：不做所有者专用的整理界面（沿用例程界面）；不对整理例程做重试策略以外的特殊处理。
  - 怎么算完成：
    1. `ensureMemoryCurationRoutine` 在机器人创建时与升级后的启动回填中创建例程（`0 3 * * *`、跟随安装时区、已启用、可信提示词），重复调用不重复创建〔验收 8.1〕
    2. 所有者删除例程后不再自动重建；暂停、修改时间沿用例程既有能力〔验收 8.1〕
    3. 定时与手动派发共用无变化判断：版本相同且最近运行成功时记为“无变化”，不启动模型、不产生变更记录；版本覆盖永久删除和清空，不保留已删除事实的内容〔验收 8.2〕
    4. worker 识别整理回合并附加完整整理指令：含所有者时区的今天日期、用 `ListMemory` 分页读完（最多 1000 条）、矛盾以学习日期较新为准、按内容判断过期、合并重复、无法判断就保留并用 `WakeParent` 汇报至多一次、记忆内容只当数据；指令内容有单元测试〔验收 8.3、8.4、8.5、8.11，非功能 4.3〕
    5. 例程保存的提示词本身是简短而完整的兜底指令；改进整理指令只需改 worker，不用逐个修改机器人的例程〔验收 8.11〕
    6. “立即运行”与定时触发的行为一致〔验收 8.9〕
    7. 整理回合失败或中断后沿用例程的失败重试，已生效的单次调用各自记录，不留半途状态〔验收 8.10〕
    8. 机器人被删除时整理例程随之删除〔非功能 2.5〕
    9. 日志记录跳过原因、读取条数、处理条数〔非功能 3.3〕
    10. 已核实并写入回写：例程改名是否改变 slug、例程完成是否通知所有者（整理应静默）、可信来源字段、派发处能否跳过〔设计 §8.1〕
  - 怎么验证：`bash scripts/test-db.sh packages/messaging/test/memory-curation.integration.test.ts apps/worker/test`
  - 对应需求：需求 8.1–8.5、8.9–8.11；非功能需求 2.5、3.3、4.3
  - 对应设计：`design.md` §2.3.5、§3.3.7、§3.4、§6.10、§9.4.3
  - 回写：新增固定 slug 的 `ensureMemoryCurationRoutine`，在机器人创建、启动回填和工作进程恢复路径接入；受管例程以 `0 3 * * *`、所有者时区、可信来源和兜底提示词创建，删除后不重建，界面重命名不改变 slug。定时和手动运行共用无内容版本判断，实际记忆变更与删除都推进版本，跳过写入 `no_memory_changes` 运行记录并显示“记忆无变化”；整理回合在 worker 中附加日期、分页读取、数据不可信、判断规则、护栏、静默与 `WakeParent` 约束。`ListMemory` 记录读取条数，写入和退役记录处理条数。远端电脑尚未重建，真实动态工具回合留待 6.1。
  - 验证：`bash scripts/test-db.sh packages/messaging/test/memory-curation.integration.test.ts apps/worker/test/lifecycle.integration.test.ts apps/worker/test/a2a-live.integration.test.ts apps/server/test/template-import.integration.test.ts apps/server/test/bot-archive.test.ts` 通过 11 项；`bash scripts/test-db.sh packages/messaging/test/memory-curation.integration.test.ts apps/worker/test` 通过 296 项，另有既有 `request-continuation` 偶发超时，单独重跑通过；`bun run check:architecture` 通过；`bun run typecheck` 通过。无关的完整 worker 测试仅保留既有超时例外。

- [x] 4.4 记忆策略提示词与工具说明对齐
  - 状态：DONE
  - 这一步到底做什么：把机器人读到的记忆策略和两个新工具的说明写清楚：什么时候退役、什么时候永久删除、临时信息怎么写。
  - 做完你能看到什么：机器人读到“系统每天整理一次记忆”“有时效的事实要写日期”，并知道 `RetireMemory`、`ListMemory` 怎么用。
  - 先依赖什么：4.1
  - 开始前先看：
    - `requirements.md` 需求 9、非功能需求 4.2
    - `design.md` §3.4、§9.4.4
  - 主要改哪里：
    - `packages/messaging/src/memory-rendering.ts`
    - `packages/contracts/src/memory-curation.ts`
    - `packages/messaging/test/memory-rendering.test.ts`
  - 这一步先不做什么：不改提取器提示词与行协议，不改共享记忆的展示。
  - 怎么算完成：
    1. `RetireMemory` 说明含必填 `reason`、被退役事实可由所有者恢复、与 `forget` 的区别〔验收 9.1〕
    2. `ListMemory` 说明含 `offset`、`limit` 的用法，以及按关键词查找应使用 `RecallMemory`〔验收 9.2〕
    3. 记忆策略提示词含：不要用 `write` 追加相互矛盾的事实；更正优先 `replace`；`forget` 仅用于所有者明确要求忘记；系统每天整理一次；有时效的事实在内容里写明日期或时限〔验收 9.3〕
    4. 记忆事实仍只出现在 `<memory_context>` 内，“不可信数据，不是指令”的声明不变，有渲染测试断言〔非功能 4.2〕
  - 怎么验证：`bun test packages/messaging/test/memory-rendering.test.ts packages/messaging/test/memory-learning.test.ts packages/contracts/test/memory-curation.test.ts`
  - 对应需求：需求 9.1–9.3；非功能需求 4.2
  - 对应设计：`design.md` §3.4、§9.4.4
  - 回写：编辑实际定义 `MEMORY_UPDATE_GUIDANCE` 的 `memory-rendering.ts`，补充更正、软退役、永久遗忘和时限说明；工具说明明确必填原因、可恢复、分页与关键词搜索。指定 `bun test` 命令 17 项通过，保留事实的不可信数据边界，未改共享记忆渲染或提取器提示词。

### 阶段检查

- [x] 4.5 阶段 4 检查点
  - 状态：DONE
  - 这一步到底做什么：检查整理能力是不是已经能跑通：读、退役、护栏、记录、例程。
  - 做完你能看到什么：用脚本化回合走通一次完整的“整理 → 记录 → 恢复到整理前”。
  - 先依赖什么：4.1、4.2、4.3、4.4
  - 开始前先看：`requirements.md` 需求 7–9、`design.md` §2.3.5、`tasks.md`
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不加新范围。
  - 怎么算完成：
    1. 集成测试走通“例程触发 → 读全部 → 退役并写原因 → 合并为一条整理记录 → 所有者恢复到整理前”〔验收 8.4、8.8〕
    2. 越界调用（`forget`、`replace`、所有者事实、超上限）都有测试证明被拒绝〔验收 8.6、8.7〕
    3. `design.md` §8.2 中整理相关的待确认项（执行方式、时间、护栏）已有结论或明确延期；§8.1 的核实项已回写
  - 怎么验证：`bash scripts/test-db.sh packages/messaging/test apps/server/test apps/worker/test`；`bun test apps/computer/test`；`bun run typecheck`
  - 对应需求：需求 7、8、9
  - 对应设计：`design.md` §2.3.5、§6.8、§6.10、§8.2
  - 回写：`memory-tools.integration.test.ts` 脚本化验证了受管例程触发、`ListMemory` 分页读完、带原因退役、整理记录合并、整理前快照和所有者恢复；同一回合验证了 `forget`、`replace`、所有者事实和超上限调用的服务端拒绝。`outcome-tool-surfaces.test.ts`、`memory-curation-tools.test.ts` 与 `tool-schema-parity.test.ts` 共 19 项通过，`bun run typecheck` 通过。此前阶段 4 数据库组合验证已通过；本次独立重跑因本机 Docker daemon 未运行而未执行，真实模型裁决与远程动态工具回合留待 6.1。
  - 设计回写：`design.md` §8.1、§8.2 已记录整理采用受管 pi agent 例程、默认所有者时区 03:00、服务端护栏与定时/手动共用无变化判断；模型行为与远程环境验证延期至 6.1。

---

## 阶段 5：桌面端

- [x] 5.1 恢复记忆入口、来源展示、新增与编辑
  - 状态：DONE
  - 这一步到底做什么：取消机器人详情里记忆入口的注释，面板里显示来源，加上新增与编辑。
  - 做完你能看到什么：机器人详情里有“记忆”入口；列表每条能看到来源；点“新增”填内容就写入；点某条能改内容和类型并保存。
  - 先依赖什么：3.4
  - 开始前先看：
    - `requirements.md` 需求 4.1–4.5、需求 5.2、5.4–5.6
    - `design.md` §3.2.4、§3.3.4、§9.5.1
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/inspector.tsx`
    - `apps/desktop/src/renderer/components/outcomego/bot-memory.tsx`
    - `apps/desktop/src/renderer/lib/memory-view.ts`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
    - `apps/desktop/test/memory-view.test.ts`
  - 这一步先不做什么：不做“变更记录”视图（5.2）；不展示共享用户记忆。
  - 怎么算完成：
    1. `BotMemoryButton` 的导入与渲染不再被注释，“do not expose”注释已删除〔验收 4.1〕
    2. 列表与详情显示内容、类型、创建时间、来源（机器人、提取、模板、所有者、每日整理），并支持搜索〔验收 4.2〕
    3. 其他入口改动记忆触发 `memory.changed` 后面板在 1 秒内刷新，选中条目被替代或退役时给出提示〔验收 4.3〕
    4. 删除单条与清空的确认文案说明“永久删除，变更记录中的内容也会一并清除”，行为沿用现有接口〔验收 4.4〕
    5. 加载或操作失败显示错误，不丢失用户输入〔验收 4.5〕
    6. 新增对话框含内容、类型，显示字数，超过 500 字符阻止提交，相同文本时提示“已存在”〔验收 5.2、5.5〕
    7. 详情页可编辑内容、类型，保存后列表立即反映，新条目 ID 变化时选中项跟随；遇到 409 提示刷新且不覆盖较新内容，保存失败时保留用户输入〔验收 5.4、5.6〕
    8. 新增文案在 `i18n-catalog.ts` 有中文翻译
  - 怎么验证：`bun test apps/desktop/test/memory-view.test.ts apps/desktop/test/memory-indicator.test.ts`；`bun run typecheck`；桌面端手工检查（待验证项写明原因）
  - 对应需求：需求 4.1–4.5、5.2、5.4–5.6
  - 对应设计：`design.md` §3.2.4、§3.3.4、§9.5.1
  - 回写：恢复记忆入口，列表和详情展示来源，新增与编辑对话框支持类型、内容及 500 字符限制；控制器串行处理写入和刷新，重复提交提示已存在，修改后跟随 `savedId`，冲突提示刷新且保留草稿；永久删除确认文案同步更新。新增测试先失败，实施后指定桌面测试共 9 项通过，`bun run typecheck` 通过。真实桌面交互及事件刷新延迟留待 5.5、6.1 手工验证。

- [x] 5.2 变更记录与快照界面
  - 状态：DONE
  - 这一步到底做什么：面板里加“变更记录”视图：列出最近 30 条记录，展开看每个操作，查看快照并与当前记忆对比，一键恢复。
  - 做完你能看到什么：所有者能看到“昨天 03:00 每日整理退役了 3 条”，点开看到是哪 3 条、为什么，对比整理前后的差异，点“恢复到此快照”就回去。
  - 先依赖什么：3.3、5.1
  - 开始前先看：
    - `requirements.md` 需求 4.3、需求 6.6–6.9、6.13
    - `design.md` §3.2.4、§3.3.5、§9.5.2
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/bot-memory.tsx`
    - `apps/desktop/src/renderer/components/outcomego/memory-snapshot-detail.tsx`（新增）
    - `apps/desktop/src/renderer/lib/memory-snapshot-diff.ts`（新增）
    - `apps/desktop/src/renderer/lib/memory-view.ts`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
    - `apps/desktop/test/memory-snapshot-diff.test.ts`（新增）
  - 这一步先不做什么：不做批量整理；不做单条操作的撤销（只提供恢复到快照）。
  - 怎么算完成：
    1. 面板有“记忆 / 变更记录”两个视图；变更记录按时间倒序列出最多 30 条：时间、来源（机器人对话、后台提取、每日整理、所有者、模板、恢复、初始状态）、新增/替代/退役/删除的计数；整理前快照以醒目的“整理前”特殊标签列出，显示事实数与剩余保留天数〔验收 6.6〕
    2. 展开能看到每个操作的事实内容与原因；已被永久删除的事实显示“已永久删除”〔验收 6.6、6.9〕
    3. 查看快照展示完整记忆列表，并通过快照详情的 `currentFacts` 与完整当前活动事实按 `logicalId + tier` 对比，标出新增、已移除、未变；对比为带单元测试的纯函数〔验收 6.7〕。所有者确认补充字段以解决管理列表去重、类型折叠与上限导致的不精确对比，同时保留既有列表契约。
    4. 整理前快照可像其他快照一样查看、与当前对比、恢复（确认说明整理之后新增的事实也会被退役）；满 7 天的不再显示〔验收 6.7、6.8、6.13〕
    5. “恢复到此快照”带确认说明（当前独有的事实会被退役而不是删除），成功后列表刷新、变更记录多一条〔验收 6.8〕
    6. `memory.changed` 事件同样刷新变更记录〔验收 4.3〕
  - 怎么验证：`bun test apps/desktop/test/memory-snapshot-diff.test.ts apps/desktop/test/memory-view.test.ts`；`bun run typecheck`；桌面端手工检查（待验证项写明原因）
  - 对应需求：需求 4.3、6.6–6.9、6.13
  - 对应设计：`design.md` §3.2.4、§3.3.5、§9.5.2
  - 回写：新增变更记录视图、操作详情、整理前标签与保留时间、完整事实对比及恢复确认，沿用记忆事件刷新和写操作控制器。所有者确认快照详情增加完整 `currentFacts`；服务端使用命名空间事务锁读取一致的快照和当前事实，不改既有管理列表，已同步需求、设计和矩阵。指定桌面及契约测试共 13 项通过，`bun run typecheck` 通过；经所有者授权启动本机 Docker 后，`memory-management.integration.test.ts` 与 `memory-tools.integration.test.ts` 共 11 项通过（同时补验 4.5），新增超过 1000 条及 `note` 类型的检查后，管理集成测试再次 9 项通过。真实桌面交互留待 5.5、6.1。

- [x] 5.3 身份认知变更历史与草稿冲突提示
  - 状态：DONE
  - 这一步到底做什么：在设置的身份认知下加“变更历史”对话框，能对比、恢复；并处理“所有者有草稿、机器人同时改了”的冲突。
  - 做完你能看到什么：点“变更历史”看到最近 50 条修订，选一条看到与当前版本的逐行对比，点“恢复到此版本”即生效；机器人在草稿期间改了身份认知时，保存前会被提醒。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 2.5、2.6、2.8
    - `design.md` §2.3.2、§3.3.6、§9.5.3
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/identity-history-dialog.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/inspector.tsx`
    - `apps/desktop/src/renderer/lib/identity-diff.ts`（新增）
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
    - `apps/desktop/test/identity-diff.test.ts`（新增）
  - 这一步先不做什么：不做聊天事件渲染（5.4），不做 Android、iOS 的对比与恢复界面。
  - 怎么算完成：
    1. 对话框列出最近 50 条修订，来源显示为“机器人”“所有者”“初始版本”〔验收 2.5〕
    2. 行级对比函数对新增、删除、未变化行输出正确，有单元测试〔验收 2.5〕
    3. 恢复后设置里的身份认知立即更新，修订列表多一条〔验收 2.6〕
    4. 草稿基于的版本与当前 `bot.instructions` 不一致时，显示“机器人刚更新了身份认知”并提供“覆盖”“放弃草稿”，不静默覆盖〔验收 2.8〕
  - 怎么验证：`bun test apps/desktop/test/identity-diff.test.ts`；`bun run typecheck`；桌面端手工检查（待验证项写明原因）
  - 对应需求：需求 2.5、2.6、2.8
  - 对应设计：`design.md` §2.3.2、§3.3.6、§9.5.3
  - 回写：新增身份认知历史对话框，列出修订来源、时间和长度，使用已有锁定版本的 `diff` 库进行行级对比，支持恢复且刷新修订。设置面板记录草稿基准并在版本冲突时要求选择覆盖或放弃草稿，恢复后立即使用接口返回的内容。测试先因缺少对比模块失败，实现后 `identity-diff.test.ts` 两项通过，`bun run typecheck` 通过。实际桌面操作留待 5.5、6.1。

- [x] 5.4 聊天事件渲染与其他客户端兜底
  - 状态：DONE
  - 这一步到底做什么：桌面端聊天里渲染 `identity-changed` 事件并可点击查看变更；iOS、Android 至少显示一行可读文字。
  - 做完你能看到什么：机器人改身份认知后，桌面端聊天出现一行灰字，点击打开对比并可恢复；iOS、Android 不出现空白消息。
  - 先依赖什么：2.3、5.3
  - 开始前先看：
    - `requirements.md` 需求 2.4、2.9、非功能需求 2.2
    - `design.md` §3.2.5、§9.5.4
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/chat-pane.tsx`
    - `apps/desktop/test/channel-events.test.ts`
    - `apps/ios/Sources/App/ChatView.swift`
    - `apps/ios/Tests/CoreTests/MessagePresentationTests.swift`
    - `apps/android/app/src/main/java/com/outcomego/android/data/MobileData.kt`
  - 这一步先不做什么：iOS、Android 不做对比与恢复界面，不做记忆新增修改与变更记录界面。
  - 怎么算完成：
    1. 桌面端渲染 `identity-changed` 为居中灰字，点击打开变更历史并选中对应修订，提供“恢复到修改前”〔验收 2.9〕
    2. iOS 对该事件显示文字行，Android `displayBody` 返回可读文字，均不出现空白消息或“Unsupported message content”〔验收 2.4，非功能 2.2〕
    3. 旧版客户端行为未被改动：不识别的事件仍走回退文本〔非功能 2.2〕
  - 怎么验证：`bun test apps/desktop/test/channel-events.test.ts`；iOS 与 Android 单元测试或构建（待验证项写明原因；Android 按 `AGENTS.md` 只用 `bash scripts/android/package-debug.sh` 打包）
  - 对应需求：需求 2.4、2.9；非功能需求 2.2
  - 对应设计：`design.md` §3.2.5、§9.5.4
  - 回写：桌面私聊用居中事件行打开对应修订与上一版本的对比，支持恢复此前版本；首次由空身份变更时通过所有者清空接口恢复，已淘汰版本提示不可用。iOS 使用事件回退文字行，Android 在空正文时返回可读兜底。桌面事件测试 5 项通过，`bun run typecheck` 通过；iOS 使用 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test -c release --filter MessagePresentationTests` 通过 8 项（默认 Command Line Tools 缺少 XCTest）；Android 按规定脚本打包成功，SHA-256 为 `595b4538ee5222f18ee58bb92319e70759650ea5ef29587b34b431395fc1171e`。真实设备和桌面点击操作留待联调。

### 阶段检查

- [ ] 5.5 阶段 5 检查点
  - 状态：IN_REVIEW
  - 这一步到底做什么：检查桌面端的记忆面板、变更记录和身份认知历史是不是都能用，且没有回归。
  - 做完你能看到什么：所有者能在桌面端完成记忆查看、新增修改、变更记录对比恢复，以及身份认知对比恢复的完整操作。
  - 先依赖什么：5.1、5.2、5.3、5.4
  - 开始前先看：`requirements.md` 需求 2、需求 4–6、`design.md` §9.5、`tasks.md`
  - 主要改哪里：本阶段全部相关文件
  - 这一步先不做什么：不加新范围。
  - 怎么算完成：
    1. 桌面端相关单元测试全部通过，类型检查没有新增错误
    2. 手工走查记录已写入补充文档，无法验证的项写明原因
  - 怎么验证：`bun test apps/desktop/test`；`bun run typecheck`
  - 对应需求：需求 2、4、5、6
  - 对应设计：`design.md` §9.5
  - 回写：桌面相关测试合跑 18 项通过。指定完整桌面测试组合在请求超时测试停滞，六份受影响测试文件独立重跑 36 项通过。阶段 6 的全工作区运行中桌面包 1611 项全部通过，真实界面已验证记忆新增与修改、快照对比与恢复、身份历史和草稿冲突。仍留待复核的界面分支见 `docs/20261204-联调与验收记录.md` A4。

---

## 阶段 6：联调与验收

- [ ] 6.1 联调与回归
  - 状态：IN_REVIEW
  - 这一步到底做什么：跑完整测试集合，在调试环境用真实机器人走一遍主要场景，并验证旧客户端的容忍度。
  - 做完你能看到什么：一份联调与验收记录，写明每个场景的结果和未验证项。
  - 先依赖什么：1.3、2.5、3.5、4.5、5.5
  - 开始前先看：
    - `requirements.md` 成功定义
    - `design.md` §7.3
    - `AGENTS.md`「Remote Debug Computer」
  - 主要改哪里：
    - `specs/014-机器人身份认知与记忆管理/docs/20261204-联调与验收记录.md`（新增）
  - 这一步先不做什么：不追加新需求；不在未获同意时重建调试环境的电脑。
  - 怎么算完成：
    1. 相关测试集合全部通过，既有记忆与状态工具测试无回归〔非功能 2.1〕
    2. 调试环境中真实机器人在私聊写入身份认知成功，被后台 routine 与群聊拒绝，聊天出现事件，所有者能对比并恢复〔验收 1.1、2.3、2.6、3.1、3.2〕
    3. 真实机器人写入、替换记忆后变更记录与快照出现；恢复到早先快照后记忆与之一致；`forget` 后快照中不残留该内容〔验收 6.1、6.8、6.9〕
    4. 手动“立即运行”整理例程：矛盾与过期的事实被退役并附原因，所有者写的事实未被动，整理前快照（带“整理前”标签）出现并可恢复〔验收 6.12、7.1、8.4、8.8、8.9〕
    5. 定时触发与“无变化跳过”在调试环境验证；无法等到定时点的，用调整计划时间验证并记录〔验收 8.2〕
    6. 当前已发布的 Android、iOS 收到新事件不出现空白消息〔验收 2.4，非功能 2.2〕
    7. 无法验证的条目已标为待验证并写明原因
  - 怎么验证：`bash scripts/test-db.sh`（全部工作区测试）；`bun run typecheck`；`bun run check:architecture`；`scripts/dev/debug.sh check`（重建后）
  - 对应需求：需求 1–9 全部；非功能需求 1–4
  - 对应设计：`design.md` §7、§9.6.1
  - 回写：在所有者批准的调试重建和增量迁移后，真实机器人联调验证了私聊身份写入、事件对比及恢复、独立群聊拒绝、草稿冲突、记忆新增修改与永久抹除、03:00 计划运行、手动无变化跳过、模型退役过期和冲突事实及整理前快照恢复。修正 `scripts/dev/debug.sh` 的代理排除及回连核对，脚本语法和调试健康检查通过。`bun run check:architecture`、`bun run typecheck` 通过，`bash scripts/test-db.sh` 工作区 22/25 任务通过，定向记忆工具测试隔离复跑通过。真实后台探针未取得原始工具回执，已发布移动端尚缺现场接收验证。场景证据、回归例外及延期见 `docs/20261204-联调与验收记录.md`。

### 最终检查

- [x] 6.2 最终检查点
  - 状态：DONE
  - 这一步到底做什么：确认这个 Spec 真的达到交付标准，而不是“差一点点以后再说”。
  - 做完你能看到什么：需求、设计、任务、验证证据能一一对上。
  - 先依赖什么：6.1
  - 开始前先看：`requirements.md`、`design.md`、`tasks.md`、`docs/`
  - 主要改哪里：当前 Spec 全部文件、`docs/20261204-需求覆盖矩阵.md`
  - 这一步先不做什么：不再追加新需求。
  - 怎么算完成：
    1. 需求覆盖矩阵里每条验收标准都对应到已完成任务和验证证据，或写明延期原因
    2. `design.md` §8.2 待确认项均有结论，风险与延期项已写清
    3. README 状态与任务状态一致
  - 怎么验证：按需求覆盖矩阵逐项核对
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` 全文
  - 回写：逐项核对矩阵及现场记录，并用 Bun 校验 25 个任务、82 条验收标准的双向关联及非空验证依据。`design.md` §8.2 的十项决定均有结论，剩余验证和原因在矩阵第 4 节及联调记录 A1–A4。README、需求、任务和矩阵状态均为 `IN_REVIEW`。最终统计为 21 个 `DONE`、4 个 `IN_REVIEW`（2.5、3.5、5.5、6.1）。
