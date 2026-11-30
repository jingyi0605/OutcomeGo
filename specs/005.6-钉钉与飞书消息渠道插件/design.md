# 设计文档 - 钉钉与飞书消息渠道插件

状态：Draft

相关文档：[README](README.md) · [需求](requirements.md) · [任务](tasks.md)

## 1. 概述

### 1.1 目标

- 钉钉、飞书的群通知和机器人各为一个插件包，平台差异不进入宿主。
- 宿主只新增一种通用能力“插件通知”，其余复用现有的外部消息服务和插件事件轮询。
- 阶段 1 单独可用：只需要一个 Webhook 地址和它的签名密钥。

### 1.2 覆盖需求

`requirements.md` 需求 1 至需求 9、非功能需求 1 至 2。

### 1.3 技术约束

- 插件连接器：打包的 stdio MCP（每个插件一个入口 `connector/server.ts`，由 `packages/plugins/scripts/generate.ts` 打包依赖），运行在 Bot Computer 上。
- 每个渠道插件只有一个连接器，配置字段放插件级 `setup`（`connectionKey` 指向该连接器），沿用现有桌面端详情页。
- 宿主：Bun + TypeScript，PostgreSQL（Prisma），现有 `OutboxDelivery` 表。
- 桌面端：Electron + React，文案需进入 i18n 目录。
- 平台接口事实以 [接口事实记录](docs/20261130-钉钉飞书开放平台接口事实.md) 为准，标记“待实测”的内容在统一验收时确认，若平台行为与假设不符，先修订规格再修改代码。

### 1.4 与现有机制的关系

| 现有机制 | 本 Spec 用法 |
| --- | --- |
| 通知事实（`publishMessageNotification`、`publishChannelNotification`、`publishOutcomeNotification`、`publishRequestNotification`、`enqueueTodoPush`） | 在同一事务里增加插件通知排队 |
| `OutboxDelivery` | 新主题 `plugin.notification`，与 `push.notification` 分开 |
| 手机推送分发器的发送前时效检查 | 抽到 `packages/messaging` 供两处使用 |
| 插件连接、密钥字段、多账户 | 保存 Webhook 地址和应用凭据 |
| 连接器宿主工具（对机器人隐藏） | 通知投递工具 |
| Spec 009 `messaging` | 阶段 2 单聊对话 |
| Spec 005.4 `events` | 阶段 3 唤醒 |

## 2. 架构

### 2.1 系统结构

```
通知事实（Server / Worker 产生）
        │ 同一事务，按订阅类别排队
        ▼
OutboxDelivery topic = plugin.notification, target = 订阅 ID
        │ Server：PluginNotificationDispatcher
        │ 连接状态 → 时效检查 → 回复去重 → 渲染纯文本 → callHostTool
        ▼
Bot Computer 上的连接器进程
  feishu-notify / dingtalk-notify（阶段 1）
        签名、限频、POST 到群机器人
  feishu-bot / dingtalk-bot（阶段 2、3）
        长连接 / Stream 收消息，开放接口发消息
          ├─ notifications：发给已配对所有者                  （阶段 2）
          ├─ messaging：所有者单聊 ⇄ 绑定机器人（Spec 009）    （阶段 2）
          └─ events：群消息、非所有者单聊 → 例行任务（005.4）  （阶段 3）
```

投递放在 Server 而不是 Worker，因为插件连接的凭据装配和连接器调用（`PluginTransport.callHostTool`）在 Server。

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `plugin-sdk` 通知契约 | 清单 `notifications` 校验、投递输入输出类型 | 插件清单、工具结果 | 通过或拒绝 |
| `messaging/plugin-notifications` | 分类、按订阅排队、时效检查 | 通知事实 | Outbox 记录 |
| `server/services/plugin-notifications` | 认领、去重、渲染、调用连接器、重试、订阅接口、连接生命周期处理 | Outbox 记录 | 投递结果、订阅状态 |
| 四个渠道插件 | 平台协议 | 纯文本通知、平台事件 | 平台请求、消息、事件 |
| 桌面端插件页 | 订阅设置、测试发送、状态 | 订阅接口 | 界面 |

### 2.3 关键流程

#### 2.3.1 排队

覆盖需求：1、3、4

1. 通知事实写入的事务内调用 `enqueuePluginNotification(tx, { category, factKey, payload, availableAt })`。
2. 读取启用、勾选该类别且 `pausedByDisconnectAt` 为空的订阅；每个订阅插入一条记录，`deliveryKey = plugin:<factKey>:<订阅 ID>`，重复跳过。
3. 各生产点的类别与插入位置：
   - 机器人消息：`publishChannelNotification` 拿不到消息元数据，由 `publishMessageNotification` 按 §3.2.3 算出类别后作为参数传入；排队放在群静音判断之后、查询手机设备之前。表情回应不传类别，不排队。
   - 目标和请求：`publishOutcomeNotification`、`publishRequestNotification` 现在用一个条件同时判断全局智能通知开关和机器人通知开关，需要拆开：机器人通知开关判断之后排插件通知，再判断全局开关走手机推送。目标通知的手机合并分支会提前返回，插件排队必须在它之前。
   - 待办：`enqueueTodoPush` 先排插件通知（用现有的中文文案生成函数），再判断全局开关和设备数量；返回值为两者之和，使晨报在只有插件订阅时也记录“当天已发”。
4. 目标类低优先级事实（现有 `mergeable` 条件）延迟 60 秒；同一订阅已有同一目标、类别、契约版本的未发记录时，用新事实覆盖该记录而不新增。
5. 提问补发（验收 3.8、3.9）：`notifyRequestsNeedingOwner` 因机器人已发消息而跳过 `needs_owner` 时，若存在启用的订阅，在一个事务里依次判断：
   - 幂等记录 `IdempotencyRecord`（scope `plugin-request-needs-owner`，key `<runId>:<requestRevision>`）不存在；
   - 机器人通知开启且未隐藏，会话未归档、未隐藏、未静音；
   - 请求开始后机器人发出的消息里没有 `action` 类卡片（有则卡片本身已排队）；
   - 机器人最后一条消息尚未读。

   全部满足时向勾选 `action` 且未勾选 `message` 的订阅排队。无论结果如何都写入该幂等记录（状态 `completed`），同一请求版本只评估一次。

#### 2.3.2 投递

覆盖需求：1、4、6、8

1. `PluginNotificationDispatcher` 在 `app-service.ts` 随服务启动和关闭（参照 `ExternalInboundPoller`）。启动时把超过 2 分钟仍为 `delivering` 的本主题记录改回 `pending`；运行中每 2 秒扫描一次。
2. 认领到期记录；同一连接串行发送，不同连接互不阻塞。
3. 订阅不存在、已停用或已因断开暂停：记录结束。连接状态不是 `ready`，或插件安装状态不是 `installed`：延后，**不调用连接器**（调用会拉起进程）。
4. 时效检查（§3.3.3）不通过：记录结束并注明原因。
5. 回复去重（§3.3.7）：命中则结束或延后。
6. 订阅为“仅最终结论”且消息尚非最终结论：记录置为挂起；`markSettlementMessage` 的主题条件扩为两个主题，一并释放。
7. 渲染（§3.3.4），经 `callHostTool` 调用连接器投递工具，超时 15 秒。结果按 `external-messaging/shared.ts` 的方式解包并校验结构，无法解析按可重试失败处理。
8. 按结果更新记录和订阅状态（§5.3）。

宿主超时只中止到电脑运行时的请求，不会取消连接器里正在执行的工具调用，所以连接器自身的 HTTP 超时必须小于 15 秒（§3.3.1）。

#### 2.3.3 断开、删除、卸载与暂时未就绪

覆盖需求：1、6

| 情况 | 判定点 | 处理 |
| --- | --- | --- |
| 所有者断开连接 | `PluginService.disconnect` 的事务内新增钩子 | 订阅写 `pausedByDisconnectAt`，未发记录结束（`owner_disconnected`） |
| 重新连接成功 | `markReady` 的事务内 | 清空 `pausedByDisconnectAt` |
| 删除账户、重置唯一账户、卸载、更新时移除连接器 | 现有 `beforeConnectionsRemoved` 钩子（`app-service.ts`） | 删除订阅，未发记录结束（`connection_removed`） |
| 电脑离线、进程故障、插件更新、配置变更 | 连接状态不是 `ready` | 保留订阅，记录延后，超过 24 小时放弃 |

删除唯一账户时宿主只重置连接行而不删除，数据库级联不会触发，必须靠钩子删除订阅。

#### 2.3.4 应用单聊对话（阶段 2）

覆盖需求：7

1. 所有者安装机器人插件，选定绑定机器人并启用对话（Spec 009 要求先绑定才能连接），填写应用凭据后连接。
2. 连接器建立长连接。尚未配对时生成配对码存入状态目录；所有者在应用里让绑定机器人调用 `connection_status` 取得配对码。
3. 所有者在钉钉/飞书单聊里发送配对码。连接器记录该发送者、回复“配对成功”，该条不转发。内容不符时不回复，只计数。
4. 之后连接器收到消息先按平台消息 ID 去重、写入本地队列，再向平台确认。所有者单聊进入 `messaging` 轮询队列，按 Spec 009 处理。其他消息在阶段 2 丢弃并计数。
5. 更换配对账户：移除账户（现有操作，删除状态目录、绑定、会话映射和订阅）后重新配置。

#### 2.3.5 唤醒（阶段 3）

覆盖需求：9

1. 连接器把群消息和非所有者单聊写入事件队列。
2. `PluginEventPoller` 取走事件，匹配触发器为 `plugin` 的例行任务。
3. 机器人订阅前用 `list_chats` 列出可订阅的会话。

## 3. 组件和接口

### 3.1 核心组件

覆盖需求：1、2、3、4、6

- `PluginNotificationDispatcher`（新增）：`apps/server/src/services/plugin-notifications/dispatcher.ts`
- `renderPluginNotification`（新增）：同目录 `render.ts`
- `PluginNotificationSubscriptionService`（新增）：同目录 `subscriptions.ts`，含断开、就绪、移除三个钩子的处理
- `enqueuePluginNotification`、`notificationIsDeliverable`（新增）：`packages/messaging/src/plugin-notifications.ts` 与 `notification-delivery.ts`

| 插件 | 中文名 | 阶段 | 连接器 | 清单能力 |
| --- | --- | --- | --- | --- |
| `feishu-notify` | 飞书群通知 | 1 | `webhook` | `notifications` |
| `dingtalk-notify` | 钉钉群通知 | 1 | `webhook` | `notifications` |
| `feishu-bot` | 飞书机器人 | 2、3 | `app` | `messaging`、`notifications`，阶段 3 加 `events` |
| `dingtalk-bot` | 钉钉机器人 | 2、3 | `app` | 同上 |

四个插件的分类均为 `Inbox & Collaboration`，各自带中文译文（在 `packages/plugins/src/translations.ts` 注册）、192×192 图标和 `assets/SOURCES.md`，并生成 iOS 端的图标和译文产物。

### 3.2 数据结构

覆盖需求：1、2、3、4、6

#### 3.2.1 `PluginNotificationSubscription`

表名 `outcomego_plugin_notification_subscription`。

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `id` | UUID | 是 | 订阅标识 | 主键 |
| `connectionId` | UUID | 是 | 插件连接 | 唯一，随连接级联删除 |
| `enabled` | Boolean | 是 | 是否投递 | 默认 true |
| `categories` | String[] | 是 | 订阅类别 | `action`、`result`、`todo`、`message` 的非空子集 |
| `botMessageLevel` | String | 是 | 机器人消息级别 | `final_only`（默认）或 `every_message` |
| `pausedByDisconnectAt` | DateTime | 否 | 所有者断开连接的时间 | 重新连接成功时清空 |
| `lastSucceededAt` | DateTime | 否 | 最近成功 | — |
| `lastErrorCode` | String | 否 | 最近错误码 | — |
| `lastErrorMessage` | String | 否 | 最近错误说明 | 连接器给出，不含地址和密钥 |
| `lastErrorAt` | DateTime | 否 | 最近错误时间 | 下一次发送成功（含测试）时清空三个错误字段 |
| `createdAt`、`updatedAt` | DateTime | 是 | 时间戳 | — |

订阅表不保存任何密钥。`categories` 与 `botMessageLevel` 的取值约束写在 `packages/db/prisma/sql/raw-schema.sql`。

#### 3.2.2 清单 `connections[].notifications`

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `deliverTool` | string | 是 | 投递工具名，对机器人隐藏 | 与其他宿主工具不重名 |
| `maxTextChars` | number | 是 | 标题加正文上限 | 整数 200 至 20000 |
| `platform` | string | 是 | 平台标识，用于回复去重 | 格式同 `messaging.platform`；同一连接器两者都声明时必须一致 |

只允许 `transport = stdio`。

隐藏投递工具需要同时改四处：

1. `plugin-sdk/src/manifest.ts`：`connectorHostTools` 包含 `deliverTool`，`messaging` 的重名校验传入 `notifications`。
2. `contracts/src/plugin-namespaces.ts`：手写的 `manifestHostTools` 同样纳入它，并同时识别 `outcomego/hostOnly` 与 `openteam/hostOnly` 标记。
3. `plugin-service.ts` 的 `refreshLocalConnections`：写工具快照前过滤宿主工具（现在直接使用运行时返回的列表）。
4. 连接器给宿主工具打上述两个 `_meta` 标记（同微信插件）。

声明了 `notifications` 且过滤后没有机器人可见工具的连接，不生成动态工具命名空间（仿照 `isCredentialOnlyConnector`）。

#### 3.2.3 类别映射

| 来源 | 事实 | 类别 |
| --- | --- | --- |
| 目标通知 | `completed`、`failed` | `result` |
| 目标通知 | 其余类别 | `action` |
| 请求通知 | `needs_owner`、`no_follow_up`、`check_not_fired` | `action` |
| 待办 | `urgent`、`digest` | `todo` |
| 机器人消息 | `metadata.type` 为 `widget`、`secret-request`、`computer-handoff`、`user-form`；`external-draft`、`imessage-send` 且 `cardState`（缺省视为待处理）不是 `sending`；`bot-template` 且为草稿 | `action` |
| 机器人消息 | 其余 | `message` |

### 3.3 接口契约

覆盖需求：1 至 9

#### 3.3.1 投递工具（连接器实现）

- 类型：MCP 工具调用
- 输入：`{ deliveryId, notification: { category, title, body, occurredAt } }`；`category` 另有 `test`。全部为纯文本。
- 输出：`{ status: "sent" }` 或 `{ status: "failed", code, message, retryable, retryAfterSeconds? }`
- 约定：
  - 连接器发往平台的 HTTP 超时 10 秒；超时返回可重试失败。
  - 限频时返回 `retryable: true` 和 `retryAfterSeconds`。
  - 连接器不做发送去重（结果不明时允许重复）。
  - 返回结果和标准错误输出不包含地址、密钥和消息正文；网络异常只给错误类别，不透传原始异常文本。

#### 3.3.2 订阅管理 HTTP 接口

服务端路由以 `/api/` 开头，客户端按现有约定访问 `/api/v0/`。

| 方法与路径 | 作用 | 错误 |
| --- | --- | --- |
| `GET /api/plugin-connections/:id/notifications` | 返回 `{ supported, subscription }`。尚无订阅记录时返回 `null`，已关闭的订阅仍返回设置及最近投递状态 | 连接不存在 404 |
| `PUT /api/plugin-connections/:id/notifications` | 创建或更新订阅；关闭通知传 `enabled: false` | 连接器不支持通知 409；类别为空 400 |
| `POST /api/plugin-connections/:id/notifications/test` | 立即投递 `test` 通知并返回结果，无需已开启订阅 | 连接器不支持通知或连接未就绪 409 |

测试发送时若订阅已存在，结果同样更新订阅的成功或错误字段。不提供删除订阅的接口。

#### 3.3.3 时效检查

沿用手机推送现有判断（已读水位、决策仍打开、目标未取消、请求版本与状态、机器人与会话设置、待办的功能开关与策略项），差异：

- 不读取全局智能通知开关。
- §2.3.1 提问补发的记录没有通知记录，按运行记录和机器人消息的已读水位判断。

`outcome-decisions.ts` 撤销决策通知时只清理手机推送记录，插件记录靠本检查丢弃。

#### 3.3.4 渲染

发送时从数据库读取当前事实生成纯文本，固定文案使用中文。

| 来源 | 标题 | 正文与取数 |
| --- | --- | --- |
| 目标·待决策 | `【待决策】<Outcome.title>` | `Bot.name`；`OutcomeDecision.problemSummary`、`nextStepSummary`、`options[].label` 与 `consequence` 编号列出，推荐项标注并附 `reason` |
| 目标·待验收、待现场操作、完成 | `【待验收】`、`【待现场操作】`、`【已完成】`加目标标题 | `Bot.name` |
| 目标·失败 | `【失败】<目标标题>` | `Bot.name`；当前契约版本下状态为 `failed` 的机器人工作项的标题和 `statusReason`，最多 3 条 |
| 目标·受阻 | `【受阻】<目标标题>` | `Bot.name`；当前契约版本下运行中工作项 `progress.tasks` 里 `blocked` 步骤的 `title` 与 `summary`，最多 3 条 |
| 请求 | `【待处理】`、`【无人跟进】`、`【检查未触发】`加请求标题（复用 `request-titles.ts` 的 `readRequestTitles`） | `Bot.name`；`Run.requestProgress` 的 `summary` 与 `nextAction` |
| 待办·紧急 | `【紧急待办】<按 todoId 读取的目标标题>` | 现有推送文字不含标题，不直接复用 |
| 待办·晨报 | 现有晨报标题 | 排队时生成的中文晨报正文（发送时不重算） |
| 消息 | 机器人名或群名 | 文本消息取 `ChannelMessage.content` 前 800 字；卡片取现有 `messageNotificationBody` 摘要 |
| 测试 | `【测试】OutcomeGo 通知` | 固定说明 |

每条消息（含测试）结尾固定为“请打开 OutcomeGo 处理”。超过 `maxTextChars` 时优先截断正文中段。若仅标题和结尾仍超限，保留结尾和标题开头（含类别前缀），在标题末尾加省略号。链接是否附带见 §8.2。

#### 3.3.5 群通知插件的 `webhook` 连接器（阶段 1）

| 项 | 飞书 | 钉钉 |
| --- | --- | --- |
| 配置字段（环境变量，均必填且为密钥） | `FEISHU_WEBHOOK_URL`、`FEISHU_WEBHOOK_SECRET` | `DINGTALK_WEBHOOK_URL`、`DINGTALK_WEBHOOK_SECRET` |
| 允许的地址 | `open.feishu.cn`、`open.larksuite.com` 的 `/open-apis/bot/v2/hook/` | `oapi.dingtalk.com/robot/send` |
| 签名 | 秒级时间戳，放请求体 | 毫秒时间戳，放查询参数 |
| 报文 | `post` 富文本，只用 `text` 标签 | `text` 消息，不带 `at` |
| 限频 | 每秒 5 次、每分钟 100 次 | 每分钟 20 次（待实测） |
| 不可重试 | 签名、关键词、IP、地址无效 | 同左（错误码待实测） |

- 签名密钥必填。现有插件框架中，未填的字段会让环境变量占位符保留、连接停在“未配置”；必填无需改宿主，且地址泄露时他人无法发送。
- 安装说明按验收 2.7 写明开启签名校验、关键词和 IP 限制的处理方法。每条通知含 `OutcomeGo` 字样，关键词设为 `OutcomeGo` 即可通过（待实测）。
- 连接器照常启动。地址不合法时投递工具不发请求，返回不可重试失败 `invalid_webhook_url` 和中文原因。启动阶段退出只会让界面显示通用启动错误，所以不在启动时拒绝。
- 不跟随重定向。
- 限频计数在进程内；进程重启后若被平台限流，按返回码延后。

#### 3.3.6 机器人插件的 `app` 连接器（阶段 2、3）

| 项 | 飞书 | 钉钉 |
| --- | --- | --- |
| 凭据字段（均必填） | App ID、App Secret | Client ID、Client Secret、机器人编码 |
| 收消息 | 官方 Node SDK 长连接，订阅 `im.message.receive_v1`，3 秒内完成处理 | 官方 Stream SDK |
| 发单聊 | 开放接口发送消息（接口待实测） | `robot/oToMessages/batchSend` |
| 清单能力 | `persistentState: true`、`messaging`、`notifications`（`platform` 均为 `feishu`），阶段 3 `events` | 同左（`platform` 均为 `dingtalk`） |

进程与状态：

- 网络或平台错误时在进程内重连，不退出进程（进程退出会把连接置为故障，轮询器只处理就绪连接，不会自动恢复）。
- 电脑重建后，对话轮询会重新拉起已启用对话的就绪连接。声明了 `events` 的就绪连接还会由事件轮询拉起，即使对话关闭。关闭对话会停止向绑定机器人投递所有者单聊，匹配订阅的事件仍可唤醒例行任务，通知仍可按需启动连接器发送。
- 配对关系、去重记录和队列放在 `OPENTEAM_PLUGIN_STATE_DIR`。去重记录保留 7 天且最多 10000 条。

配对与工具：

- 配对码至少 16 位随机字符，未配对时由 `connection_status` 返回；配对后只返回配对状态和对方显示名。未配对期间能调用该连接工具的机器人都能看到配对码。
- 只向当前配对的账户外发。未配对时投递工具返回不可重试失败 `not_paired`，说明“请先完成配对”。
- 机器人可见工具：`list_peers`、`connection_status`，阶段 3 增加 `list_chats`。
- 首版对话只处理文本，其他类型按 Spec 009 记为媒体失败。
- 安装说明提示同一应用只能接入一个连接。

事件字段（阶段 3）：`id` 为平台消息 ID，超过 150 字符时改用其 SHA-256；`kind` 为 `message.mention` 或 `message.received`；`resourceId` 为会话 ID，`actor` 为发送者 ID，超过触发器匹配上限 200 字符时使用 SHA-256（任务 2.1 确认实际长度），`list_chats` 返回与事件相同的会话 ID；`text` 含发送者名和正文。轮询使用 `longPoll`。飞书通过应用身份的群列表接口列出机器人所在群，并保留已观察会话作为接口暂不可用时的来源；钉钉群和两个平台的非所有者单聊由收到的消息发现。

#### 3.3.7 回复去重（阶段 2）

覆盖需求：8

对话回复发出时不建通知。按 Spec 009 的 D13，对话外发消息存入机器人的主会话并带有 `externalDelivery`。Worker 完成投影时沿用主会话的结论标记，为最后一条外发消息补建插件通知；原有的外部单聊手机推送和通知活动继续禁用。插件通知入队沿用机器人和会话的通知开关，并在实际投递前去重。对类别为 `message` 且带消息标识的记录，按 `channelMessageId` 查 `ExternalOutboundDelivery`，取其连接清单中的 `messaging.platform`：

| 条件 | 处理 |
| --- | --- |
| 平台与订阅连接的 `notifications.platform` 相同，状态 `sent` 或 `uncertain` | 结束记录（`delivered_by_conversation`） |
| 平台相同，状态 `pending` 或 `sending` | 延后 5 秒再查 |
| 状态 `failed`、没有外发记录，或平台不同 | 照常发送 |

## 4. 数据与状态模型

### 4.1 数据关系

`PluginInstallation` 1 对多 `PluginConnection`；`PluginConnection` 1 对 0 或 1 `PluginNotificationSubscription`，机器人插件连接另有 0 或 1 `ExternalMessagingBinding`。Outbox 记录用 `target` 指向订阅。

### 4.2 状态流转

| 状态 | 含义 | 进入条件 | 退出条件 |
| --- | --- | --- | --- |
| `pending` | 等待发送 | 排队、延后、恢复 | 被认领 |
| `delivering` | 发送中 | 认领 | 有结果，或重启恢复 |
| `failed` | 等待重试 | 可重试失败 | 到期后再次认领 |
| `delivered` | 终态 | 发送成功，或带原因结束（过期、已读、停用、断开、连接移除、对话已送达、永久错误、超时放弃） | 仅挂起记录可被结论消息释放 |

沿用现有 `OutboxStatus`，结束原因写在 `error` 字段。

### 4.3 升级、回滚、保留与兼容

- 现有库用 `bun run db:push` 升级（`schema.prisma` 加 `raw-schema.sql`）；`prisma/migrations` 按仓库惯例补一个目录。
- 回滚风险：旧版本的部署脚本不会删除含数据的表，新表有数据时可能拒绝启动（按脚本逻辑推断，未实测）。回滚前先用 `scripts/backup.sh` 备份并清空新表。
- 插件记录与现有手机推送记录一样不自动清理，排队去重依赖 `deliveryKey` 保留。
- 插件版本更新会把已有连接置为断开，需要手动重新连接，期间通知延后。群通知与机器人分属不同插件，机器人插件升级（如阶段 3）不影响群通知。
- 清单新字段随插件目录接口透传，与现有 `messaging`、`events` 相同；任务 1.7 用现有安卓和 iOS 客户端确认插件页正常。

## 5. 错误处理

### 5.1 错误类型

- 配置错误：地址不合法、凭据缺失、签名或关键词不匹配、未配对。
- 平台暂时错误：限频、网络失败、5xx、超时。
- 宿主暂时错误：电脑运行时不可用、连接器启动失败、连接未就绪。
- 事实过期：已读、已关闭、已变化。

### 5.2 错误响应格式

订阅接口沿用现有 `ApiError`（`code`、`message`）。测试发送返回 §3.3.1 的结果对象。

### 5.3 处理策略

1. `sent`：记录结束，订阅写 `lastSucceededAt`，清空错误。
2. `retryable: false`：记录结束，订阅写错误。
3. `retryable: true` 且带 `retryAfterSeconds`：按该时间延后。
4. 其他可重试失败和宿主暂时错误：退避从 5 秒翻倍到 5 分钟。
5. 记录创建超过 24 小时：结束并注明放弃，订阅写错误。

插件通知使用自己的认领查询，不套用手机推送的 5 次上限。因此 `outcome-recovery-service.ts` 查询通知失败时必须限定 `topic = push.notification`，否则插件重试会被报成目标通知耗尽。

## 6. 正确性属性

### 6.1 属性 1：事实与排队原子

*对于任何* 通知事实，插件通知记录与事实在同一事务提交，事实回滚时没有记录。

**验证需求：** 3、6

### 6.2 属性 2：每订阅至多排队一次

*对于任何* `factKey` 与订阅的组合，至多存在一条记录。发送是至少一次，仅结果不明时可能重复。

**验证需求：** 3（验收 3.7）、6（验收 6.4）

### 6.3 属性 3：通道隔离

*对于任何* 插件或连接器故障，手机推送记录、目标恢复页统计和其他连接的投递不受影响。

**验证需求：** 6（验收 6.8）

### 6.4 属性 4：只有所有者能对话唤醒

*对于任何* 进入外部消息服务的消息，发送者是已配对所有者且会话为单聊。控制点：连接器只对已配对账户置 `isAccountOwner`，宿主现有准入检查拒绝其他消息。

**验证需求：** 7

### 6.5 属性 5：同一消息只走一条通路

*对于任何* 应用机器人收到的消息，它至多进入对话队列和事件队列之一。

**验证需求：** 9（验收 9.1）

### 6.6 属性 6：密钥不外露

*对于任何* 订阅行、Outbox 记录、接口响应和机器人可见内容，其中不含 Webhook 地址和应用密钥。日志侧靠连接器的输出约定（§3.3.1）实现，由插件测试验证。

**验证需求：** 2（验收 2.2）、非功能需求 2

## 7. 测试策略

### 7.1 单元测试

- 清单校验、宿主工具在发现和健康检查两条路径上的隐藏、无可见工具连接不进命名空间。
- 两个平台的签名向量、地址校验、报文（含 @ 语法文本）、错误分类、限频、输出不含密钥；用本地模拟 Webhook 服务做夹具。
- 类别映射、逐类渲染和截断。
- 配对、重连、去重、事件与对话分流。

### 7.2 集成测试

沿用需要数据库的 `*.integration.test.ts` 方式：

- 四类事实在有无手机设备、全局开关开关两种情况下的排队。
- 挂起与结论释放、60 秒合并、晨报只发一次、提问补发的各项条件和只评估一次。
- 分发器对各类结果、重启恢复、24 小时放弃的处理。
- 断开、重新连接、重置唯一账户、删除账户、卸载后的订阅与记录。
- 回复去重的各状态。
- 目标恢复页不包含插件通知失败。
- 订阅接口脱敏与错误。

### 7.3 端到端测试

用所有者提供的真实群机器人和测试应用验证成功定义。需要同步并重建远端 computer 容器。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 | 任务 |
| --- | --- | --- | --- |
| 需求 1 | §2.3.3、§3.1、§3.2.2 | 清单与目录测试、生命周期集成测试、源码检查宿主无平台分支 | 1.1、1.2、1.5 |
| 需求 2 | §3.3.2、§3.3.5 | 连接器测试、接口集成测试、实测 | 1.2、1.3、1.5、1.6 |
| 需求 3 | §2.3.1、§3.2.3 | 排队集成测试 | 1.4 |
| 需求 4 | §2.3.1、§2.3.2、§3.3.3 | 时效、合并与挂起集成测试 | 1.4、1.5 |
| 需求 5 | §3.3.4 | 渲染单元测试、实测 | 1.2、1.5、1.7 |
| 需求 6 | §2.3.3、§4.2、§5.3 | 分发器集成测试 | 1.2、1.4、1.5、1.6 |
| 需求 7 | §2.3.4、§3.3.6 | 连接器测试、009 回归、实测 | 2.1、2.2、2.4 |
| 需求 8 | §3.3.6、§3.3.7 | 去重集成测试、实测 | 2.3、2.4 |
| 需求 9 | §2.3.5、§3.3.6 | 事件测试、实测 | 3.1、3.2 |
| 非功能需求 1、2 | §2.3.2、§6.6 | 时延记录、日志检查 | 1.2、1.5、1.7 |

## 8. 风险与待确认项

### 8.1 风险

- 通知依赖 Bot Computer 在线。电脑停机期间通知积压，超过 24 小时丢弃。
- 电脑网络策略为允许列表模式时，需要放行两个平台的域名，否则一直重试。
- 钉钉群机器人限频较低，“每条消息”级别可能长时间积压。
- 插件更新后连接需手动重连，所有者没注意时超过 24 小时的通知会丢弃。
- 长连接需要连接器进程常驻；中断期间平台消息是否补发需实测。
- 两款官方 SDK 已通过本地 `Bun.build` 打包，远端 Bun 下建立长连接待实测。
- 同一应用接入多处时平台随机投递给其中一个客户端。

### 8.2 待确认项

- `outcomego://` 链接在钉钉、飞书里能否点击；不能时首版不带链接（任务 1.7）。
- 钉钉群机器人的限频、报文限制和错误码；文本里的手机号写法在不带 `at` 时是否触发提醒；多种安全设置同时开启时是否需全部满足（任务 1.7）。
- 所有者是否有权在其钉钉企业和飞书租户创建并发布自建应用（任务 2.1）。
- 两个平台是否提供机器人所在群列表接口（任务 2.1）。
- 唤醒后在群里回复不在本 Spec 内，需要时另立规格扩展 009 的群聊支持。

### 8.3 决策记录

所有者确认（2026-11-30）：

| 决策 | 说明 |
| --- | --- |
| 钉钉、飞书以消息渠道插件接入 | 推送通知、对话、新消息唤醒三个方向都做，先群机器人 Webhook |
| 拆成四个插件 | 现有界面可直接配置，机器人插件上线和升级不打断群通知；插件目录多两项 |
| 群机器人签名密钥必填 | 未开启签名校验的机器人需要补开 |
| 通知带标题和待决事项，四类都发 | 内容经过钉钉/飞书服务器 |
| 结果不明时重试，24 小时后放弃 | 漏掉待决策通知的代价高于偶发重复 |
| 机器人聊天消息默认只推最终结论 | 可按订阅改为每条消息 |
| 插件通知不受全局智能通知开关控制 | 安卓端关闭“通知”后钉钉和飞书仍会收到；订阅有自己的开关 |
| 依赖机器人电脑在线 | 连接器运行在 Bot Computer 上 |

设计决定（复核后确定，可调整）：

| 决定 | 理由 |
| --- | --- |
| 新增 `notifications` 清单能力，而不是复用 `messaging` | `messaging` 要求收发成对并绑定机器人；群机器人只发不收且与具体机器人无关 |
| 通知投递在 Server | 连接器调用和凭据装配在 Server |
| 应用单聊通知经连接器直接发送，不写入机器人对话 | 避免污染对话记录和产生二次通知 |
| 回复去重按平台判断 | 拆插件后仍保证同一回复不在同一平台出现两遍 |
| 配对码由连接器随机生成 | 随机、不需要改宿主，更换账户用现有的移除账户操作 |
| 首版固定中文文案 | 没有按连接切换语言的需求 |
| 不提供删除订阅接口，不做连接器发送去重 | 停用开关已够用；允许偶发重复 |
