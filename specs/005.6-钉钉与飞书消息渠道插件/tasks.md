# 任务清单 - 钉钉与飞书消息渠道插件（人话版）

状态：Draft

相关文档：[README](README.md) · [需求](requirements.md) · [设计](design.md)

## 这份文档是干什么的

说明先做什么、后做什么、每一步改哪里、怎么判断做完。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住（写清原因）
- `IN_REVIEW`：已经有结果，等复核
- `DONE`：已经完成，并且已经回写状态
- `CANCELLED`：取消（写清原因）

只有 `状态：DONE` 的任务才能勾选成 `[x]`。每做完一个任务立刻回写。

## 开工前注意

- Spec 004.12 的代码改动已于 2026-11-30 提交，原先与任务 1.3 至 1.6 的文件重叠已解除。开工前仍用 `git status` 确认，不修改、暂存或提交他人未提交的改动。
- 需要数据库的测试按 `AGENTS.md`“数据库测试”规则运行：`bash scripts/test-db.sh <测试路径>`。下文标注“需要数据库”的测试命令都照此执行；禁止把测试库指向调试库。
- `packages/plugins`、`packages/plugin-sdk`、`packages/contracts` 的改动要同步并重建远端 computer 容器才生效（见 `AGENTS.md`）。重建会中断机器人任务，执行前先征得所有者同意。

---

## 阶段 1：群机器人通知

- [x] 1.1 增加插件通知能力契约并隐藏投递工具
  - 状态：DONE
  - 实施与验证：清单与结果契约、发现及健康检查过滤、空命名空间隐藏已实现。SDK 和共享契约 501 项测试、服务端发现及健康检查 3 项测试、SDK 和共享契约类型检查均通过。全仓类型检查纳入阶段收尾。
  - 这一步到底做什么：让插件清单能声明“我可以接收通知”，并保证投递工具任何时候都不给机器人。
  - 做完你能看到什么：清单校验接受合法声明；连接健康检查后工具列表里也没有投递工具。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 1
    - `design.md` §3.2.2「清单 notifications」、§3.3.1「投递工具」
  - 主要改哪里：
    - `packages/plugin-sdk/src/types.ts`、`manifest.ts`
    - `packages/plugin-sdk/src/notifications.ts`（新增）
    - `packages/contracts/src/plugin-namespaces.ts`
    - `apps/server/src/services/plugin-service.ts`（`refreshLocalConnections`）
    - `packages/plugin-sdk/test/`、`packages/contracts/test/plugin-namespaces.test.ts`
  - 这一步先不做什么：不做宿主投递。
  - 怎么算完成：
    1. 非 stdio、重名工具、超界长度、与 `messaging` 平台不一致被拒绝
    2. 发现和健康检查两条路径都过滤投递工具
    3. 只有投递工具的连接不生成工具命名空间
  - 怎么验证：
    - `bun test packages/plugin-sdk/test packages/contracts/test`、`bun run typecheck`
  - 对应需求：需求 1 / 验收 1.3、1.4
  - 对应设计：§3.2.2、§3.3.1

- [x] 1.2 新增飞书、钉钉两个群通知插件
  - 状态：DONE
  - 实施与验证：两款连接器、中文翻译、图标与来源审计文件已加入插件目录。插件打包与 iOS 图标、翻译生成物检查通过。插件测试 790 项通过、19 项跳过、0 项失败。真实群发送留待 1.7。
  - 这一步到底做什么：做出 `feishu-notify` 和 `dingtalk-notify`，能校验地址、签名、发消息、限频、分类错误。
  - 做完你能看到什么：插件目录出现飞书群通知和钉钉群通知，连接后能响应投递工具调用。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 1、需求 2、需求 5、需求 6
    - `design.md` §3.1「插件清单表」、§3.3.1、§3.3.5「webhook 连接器」
    - `docs/20261130-钉钉飞书开放平台接口事实.md`
  - 主要改哪里：
    - `packages/plugins/feishu-notify/`（新增：`plugin.json`、`connector/`、`locales/zh-CN.json`、`assets/icon.png` 192×192、`assets/SOURCES.md`）
    - `packages/plugins/dingtalk-notify/`（新增，同上）
    - 两个插件的 `upstream.json` 声明代码来源，供插件目录审计。
    - `packages/plugins/src/translations.ts`
    - iOS 生成物：运行 `bun apps/ios/scripts/export-plugin-artwork.ts` 和 `bun apps/ios/scripts/export-plugin-translations.ts`
    - `packages/plugins/test/`
  - 这一步先不做什么：不做应用机器人。
  - 怎么算完成：
    1. 签名与固定向量一致
    2. 业务文本中的 @ 语法按原样显示
    3. 非官方地址不发出请求，返回中文原因
    4. 填齐地址和签名密钥后连接状态能到“已连接”
    5. 工具结果和标准错误输出不含地址、密钥和正文
    6. 安装说明包含签名校验、关键词和 IP 限制的处理方法
  - 怎么验证：
    - `bun run prepare:plugins`，再运行 `bun test packages/plugins`（用本地模拟 Webhook 服务）
    - 上述两个 iOS 导出脚本带 `--check` 通过
  - 对应需求：需求 1 / 验收 1.1、1.2；需求 2 / 验收 2.1 至 2.4、2.7；需求 5 / 验收 5.4；需求 6 / 验收 6.1、6.3；非功能需求 2
  - 对应设计：§3.1、§3.3.1、§3.3.5

- [x] 1.3 增加通知订阅数据表
  - 状态：DONE
  - 实施与验证：已新增订阅表、约束、迁移和共享接口。一次性 PostgreSQL 上的 3 项检查通过，验证了默认值、唯一性、约束、级联删除、从基线升级及保留现有连接，独立 SQL 迁移、Prisma 生成和 15 个工作区类型检查任务均通过。
  - 这一步到底做什么：新增订阅表及接口类型。
  - 做完你能看到什么：数据库部署后有订阅表，取值约束生效。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 2
    - `design.md` §3.2.1、§4.1、§4.3
  - 主要改哪里：
    - `packages/db/prisma/schema.prisma`
    - `packages/db/prisma/sql/raw-schema.sql`
    - `packages/db/prisma/migrations/`
    - `packages/contracts/src/plugin-notifications.ts`（新增）
  - 这一步先不做什么：不改现有通知表。
  - 怎么算完成：
    1. 带改动前结构的一次性数据库经 `bun run db:push` 升级成功
    2. 级联删除和取值约束有测试
  - 怎么验证：
    - `bun run db:generate`、`bun run typecheck`
    - 升级验证：对一次性数据库先部署改动前结构，再部署新结构，两次都显式指定 `DATABASE_URL`；对调试库执行 `db:push` 前先征得所有者同意
    - 约束和级联删除测试用 `bash scripts/test-db.sh <测试路径>` 运行
  - 对应需求：需求 2 / 验收 2.5
  - 对应设计：§3.2.1、§4.1、§4.3

- [x] 1.4 分类、排队、补发和时效检查
  - 状态：DONE
  - 实施与验证：四类事实独立入队、提问按版本补发、两个主题共享时效判断和结论释放，恢复页只查询手机推送失败。一次性 PostgreSQL 上 Messaging、Worker 和恢复页合跑 1268 项通过。
  - 这一步到底做什么：各通知事实按订阅类别排队，补齐提问补发，把时效检查抽成共享函数，隔离恢复页查询。
  - 做完你能看到什么：事实发生后出现 `plugin.notification` 记录，手机推送行为不变。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 3、需求 4
    - `design.md` §2.3.1、§3.2.3、§3.3.3、§5.3
  - 主要改哪里：
    - `packages/messaging/src/plugin-notifications.ts`、`notification-delivery.ts`（新增）
    - `packages/messaging/src/notifications.ts`、`request-notifications.ts`、`outcome-todo-notifications.ts`、`outcome-todo-digest.ts`
    - `apps/worker/src/push-notifications.ts`
    - `apps/server/src/services/outcome-recovery-service.ts`
  - 这一步先不做什么：不改手机推送的开关语义。
  - 怎么算完成：
    1. 无手机设备、全局开关关闭时四类事实都能排队，晨报只排一次
    2. 同一提问只产生一条 `action` 通知；已读、静音、通知关闭时不补发
    3. 结论消息释放两个主题的挂起记录
    4. 目标恢复页不出现插件通知失败
    5. 现有推送测试全部通过
  - 怎么验证：
    - `bun test packages/messaging apps/worker apps/server/test/outcome-recovery-service.test.ts`（集成测试需要数据库）
  - 对应需求：需求 3 / 验收 3.1 至 3.9；需求 4 / 验收 4.1、4.4、4.5；需求 6 / 验收 6.8
  - 对应设计：§2.3.1、§3.2.3、§3.3.3、§5.3、§6.1、§6.2、§6.3

- [x] 1.5 服务端分发器、订阅接口和连接生命周期
  - 状态：DONE
  - 实施与验证：已实现分发、渲染、订阅和测试发送接口，以及断开、重连和移除钩子。服务端插件相关测试使用一次性 PostgreSQL 合跑，357 项通过、3 项跳过、0 项失败，覆盖分发时限、重试、过期、连接状态、账户移除和接口脱敏。全仓架构检查通过，类型检查 15 项通过。
  - 这一步到底做什么：认领记录、渲染纯文本、调用连接器、重试；提供订阅和测试发送接口；处理断开、重连和移除。
  - 做完你能看到什么：调用接口开启订阅后，四类通知带正确内容到达连接器。
  - 先依赖什么：1.1、1.4
  - 开始前先看：
    - `requirements.md` 需求 1、需求 4、需求 5、需求 6
    - `design.md` §2.3.2、§2.3.3、§3.3.2、§3.3.4、§5.3
  - 主要改哪里：
    - `apps/server/src/services/plugin-notifications/`（新增）
    - `apps/server/src/routes/plugin-query.ts`、`plugin-mutation.ts`
    - `apps/server/src/app-service.ts`（启停和 `beforeConnectionsRemoved`）
    - `apps/server/src/services/plugin-service.ts`（断开和 `markReady` 钩子）
    - `apps/server/test/plugin-notifications.integration.test.ts`（新增）
  - 这一步先不做什么：代码里不出现钉钉或飞书专属判断。
  - 怎么算完成：
    1. §3.3.4 表中每一类都有渲染测试，决策含问题、下一步、选项和推荐项
    2. 超长内容保留标题与结尾提示
    3. 断开、重连、重置唯一账户、删除账户、卸载各有测试；重置唯一账户后订阅不残留
    4. 各类发送结果、重启恢复、24 小时放弃有测试
    5. 连接未就绪时不调用连接器
    6. 接口和日志不含密钥与正文
    7. 用假连接器验证到期记录 5 秒内发起调用
  - 怎么验证：
    - `bun test apps/server/test/plugin-notifications.integration.test.ts`（需要数据库）、`bun run check:architecture`、`bun run typecheck`
  - 对应需求：需求 1 / 验收 1.2、1.5 至 1.8；需求 2 / 验收 2.5、2.6；需求 4 / 验收 4.2、4.3；需求 5 / 验收 5.1 至 5.3、5.5、5.6；需求 6 / 验收 6.2、6.4 至 6.7；非功能需求 1、非功能需求 2
  - 对应设计：§2.3.2、§2.3.3、§3.3.2、§3.3.4、§5.3、§6.3、§6.6

- [ ] 1.6 桌面端通知设置
  - 状态：IN_REVIEW
  - 实施与验证：两个连接页面均已挂载按账户显示的通知设置。客户端核心 101 项通过，桌面全量 1595 项通过、2 项跳过、0 项失败，国际化检查通过。桌面组件测试验证账户隔离、隐藏不支持的设置、未订阅时测试发送和失败显因。新增交互用例暴露了辅助功能测试对异步面板加载时序的依赖，预加载面板后两项用例合跑及全量回归均通过。原生桌面人工走查待完成。
  - 这一步到底做什么：在插件连接页加通知开关、类别、消息级别、测试发送和最近状态。
  - 做完你能看到什么：不用调接口就能接好并排错。
  - 先依赖什么：1.2、1.5
  - 开始前先看：
    - `requirements.md` 需求 2、需求 6
    - `design.md` §3.3.2
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/plugins/notification-settings.tsx`（新增，参照 `external-messaging-settings.tsx`）
    - 两个挂载点：`plugin-detail-view.tsx`、`plugins/connection-configuration.tsx`
    - `packages/client-core/src/client.ts`（接口封装）
    - `apps/desktop/src/renderer/client/outcomego-api.ts`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
  - 这一步先不做什么：不做手机端界面。
  - 怎么算完成：
    1. 同一插件能添加多个群连接并分别设置
    2. 连接器不支持通知时不显示设置
    3. 未开启通知也能测试发送，失败时显示原因
  - 怎么验证：
    - `bun --filter @outcomego/desktop test`、`bun test packages/client-core`、`bun run check:i18n`、人工走查
  - 对应需求：需求 2 / 验收 2.4 至 2.6；需求 6 / 验收 6.7
  - 对应设计：§3.3.2

### 阶段检查

- [ ] 1.7 阶段 1 实测和用户文档
  - 状态：IN_PROGRESS
  - 实施与验证：已补群通知配置、排错和回滚说明。真实群机器人、安卓和 iOS 插件页、远端健康检查待统一验收。
  - 这一步到底做什么：用真实群机器人验收，确认接口事实里的待实测项，补使用说明。
  - 做完你能看到什么：两个群收到四类通知。
  - 先依赖什么：1.1 至 1.6；所有者提供两个开启了签名校验的测试群机器人（地址和密钥在插件页填写）；同意重建远端 computer
  - 开始前先看：
    - `requirements.md` 成功定义
    - `design.md` §4.3、§7.3、§8.2
  - 主要改哪里：
    - `docs/usage/plugins.md`（含回滚前清空新表的说明）
    - 本 Spec 的 `docs/`
  - 验收范围：群通知与现有客户端兼容性。
  - 怎么算完成：
    1. 接口事实记录里的阶段 1 待实测项都有结论
    2. 现有安卓和 iOS 客户端能正常打开插件页
    3. 验收结果写入 `docs/`
  - 怎么验证：
    - 人工回放，`scripts/dev/debug.sh check`
  - 对应需求：需求 5 / 验收 5.6；非功能需求 1；成功定义阶段 1
  - 对应设计：§4.3、§7.3、§8.2

---

## 阶段 2：应用机器人对话

- 实施顺序调整：先按已知的平台契约完成 2.2、2.3、3.1 的代码；1.6 人工走查及 1.7、2.1、2.4、3.2 随统一验收进行。自动化测试、全仓类型检查和架构检查在代码完成后一起运行。涉及平台行为的假设在实测时确认。

- [ ] 2.1 平台能力实测
  - 状态：TODO
  - 这一步到底做什么：用最小脚本确认 SDK 打包、长连接和 Stream、单聊收发接口、标识长度、群列表接口和断线补发。
  - 做完你能看到什么：一份结论记录，必要时已修订本 Spec。
  - 先依赖什么：1.7；所有者提供两个平台的测试应用
  - 开始前先看：
    - `requirements.md` 需求 7
    - `design.md` §3.3.6、§8.1、§8.2
    - `specs/009-外部消息服务/design.md`
  - 主要改哪里：本 Spec 的 `docs/`
  - 这一步先不做什么：不写正式连接器。
  - 怎么算完成：
    1. 两个平台在远端 computer 上各完成一次收发
    2. 阶段 2、3 的待确认项都有结论
  - 怎么验证：
    - 实测记录（不含凭据）
  - 对应需求：需求 7 / 验收 7.1
  - 对应设计：§3.3.6、§8

- [ ] 2.2 两个机器人插件的对话能力
  - 状态：IN_REVIEW
  - 实施与验证：已实现两个应用机器人连接器、配对、重连和 Spec 009 收发工具，复用账户状态目录持久化配对、去重和待确认队列。最终插件包已重新生成，`bun run prepare:plugins` 成功打包 29 个插件。远端运行和自动化用例留待统一验收。
  - 这一步到底做什么：实现长连接与重连、配对、去重和 009 的收发工具。
  - 做完你能看到什么：在钉钉/飞书单聊里能和绑定机器人对话。
  - 先依赖什么：代码按当前平台契约实现，验收依赖 2.1
  - 开始前先看：
    - `requirements.md` 需求 7
    - `design.md` §2.3.4、§3.3.6
  - 主要改哪里：
    - `packages/plugins/feishu-bot/`、`packages/plugins/dingtalk-bot/`（新增，含 `skills/`）
    - `packages/plugins/src/translations.ts`、iOS 生成物
  - 这一步先不做什么：不做群聊、图片文件、事件。
  - 怎么算完成：
    1. 连接前要求先选绑定机器人，安装说明写明顺序和“一个应用一个连接”
    2. 配对码随机生成，配对后失效；发错内容不配对
    3. 非所有者消息不进入对话队列
    4. 断网后自动重连，进程不退出
    5. 重启后配对保留、消息不重复；移除账户后配对清除
    6. `list_peers`、`connection_status` 可用
  - 怎么验证：
    - `bun run prepare:plugins`、`bun test packages/plugins`、`bun test apps/server/test/external-messaging`（需要数据库）
  - 对应需求：需求 7 / 验收 7.1 至 7.11
  - 对应设计：§2.3.4、§3.3.6、§6.4

- [ ] 2.3 应用单聊通知与回复去重
  - 状态：IN_REVIEW
  - 实施与验证：已实现配对单聊投递与同平台回复去重，覆盖全部五种外发状态的集成用例已写入。Worker 现有投影沿用主会话，外发消息只排插件通知。数据库用例和真实单聊送达留待统一验收。
  - 这一步到底做什么：机器人连接器实现投递工具；分发器不再重复发送已由对话送达的回复。
  - 做完你能看到什么：单聊收到通知且不重复。
  - 先依赖什么：2.2
  - 开始前先看：
    - `requirements.md` 需求 8
    - `design.md` §3.3.6、§3.3.7、§8.3
  - 主要改哪里：
    - `packages/plugins/feishu-bot/connector/`、`packages/plugins/dingtalk-bot/connector/`
    - `apps/server/src/services/plugin-notifications/`
  - 这一步先不做什么：不把通知关联到决策回复。
  - 怎么算完成：
    1. 外发记录四种非失败状态和失败状态各有测试
    2. 同平台群通知也不重复；另一平台照常发送
    3. 去重按清单平台标识判断，宿主无平台分支
    4. 未配对时返回“请先完成配对”
  - 怎么验证：
    - 分发器集成测试、插件测试
  - 对应需求：需求 8 / 验收 8.1 至 8.5
  - 对应设计：§3.3.6、§3.3.7

### 阶段检查

- [ ] 2.4 阶段 2 实测
  - 状态：TODO
  - 这一步到底做什么：两个平台走通对话和通知。
  - 做完你能看到什么：成功定义阶段 2 达成。
  - 先依赖什么：2.3
  - 开始前先看：`requirements.md` 成功定义、`design.md` §7.3
  - 主要改哪里：`docs/usage/plugins.md`、本 Spec 的 `docs/`
  - 这一步先不做什么：不加新范围。
  - 怎么算完成：
    1. 验收结果和已知缺口已记录
  - 怎么验证：人工回放
  - 对应需求：需求 7、需求 8
  - 对应设计：§7.3

---

## 阶段 3：新消息唤醒

- [ ] 3.1 事件和会话列表
  - 状态：IN_REVIEW
  - 实施与验证：已增加群消息与非所有者单聊事件、查会话工具、事件标识压缩和升级重连说明。飞书使用群列表接口，钉钉从收到的消息发现会话。已按宿主现有行为明确：事件轮询可在对话关闭时拉起就绪连接，例行任务按插件标识和会话匹配。队列和订阅回归用例已写入，自动化和实测留待统一验收。
  - 这一步到底做什么：群消息和非所有者单聊变成插件事件，提供 `list_chats`。
  - 做完你能看到什么：订阅某个会话的例行任务被新消息唤醒。
  - 先依赖什么：代码复用 2.2 的连接器，验收依赖 2.4
  - 开始前先看：
    - `requirements.md` 需求 9
    - `design.md` §2.3.5、§3.3.6、§4.3
    - `specs/005.4-插件事件来源泛化/design.md`
  - 主要改哪里：两个机器人插件的 `plugin.json`、`connector/`、`skills/`
  - 这一步先不做什么：不做群内回复，不读个人聊天记录。
  - 怎么算完成：
    1. 所有者单聊不产生事件
    2. 无订阅时不唤醒
    3. 重复推送只触发一次
    4. 超长事件标识不会让事件被丢弃
    5. 发布说明写明机器人插件升级后需要重新连接
  - 怎么验证：
    - 插件测试、`bash scripts/test-db.sh apps/server/test/plugin-events.integration.test.ts apps/server/test/automation-events.integration.test.ts`
  - 对应需求：需求 9 / 验收 9.1 至 9.6
  - 对应设计：§2.3.5、§3.3.6、§6.5

### 最终检查

- [ ] 3.2 最终检查点
  - 状态：TODO
  - 这一步到底做什么：核对需求、设计、任务和验证证据一一对应。
  - 做完你能看到什么：延期项和限制写清楚，接手的人能看懂。
  - 先依赖什么：3.1
  - 开始前先看：`requirements.md`、`design.md`、`tasks.md`、`docs/`
  - 主要改哪里：本 Spec 全部文件
  - 这一步先不做什么：不追加需求。
  - 怎么算完成：
    1. 阶段 3 实测记录在案
    2. 每条需求有验证结果
  - 怎么验证：
    - 按 `design.md` §7.4 逐项核对；`bun run check`
  - 对应需求：全部需求
  - 对应设计：全文
