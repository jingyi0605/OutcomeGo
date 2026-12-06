# 需求文档 - DSH-WEB 会话活动同步与去重

状态：Completed（2026-12-06 已完成实现、验收与联调收口；详见 `tasks.md`、`docs/20261206-验收结果.md` 与 `docs/20261206-联调记录.md`）

需求对应的实施与验证见 [任务清单](tasks.md) 的需求追踪表、[自动化验收](docs/20261206-验收结果.md) 和 [真实联调记录](docs/20261206-联调记录.md)。

## 简介

所有者同时使用 DSH-WEB 和 OutcomeGo。DSH-WEB 里有会话在跑、跑完、出错、被中断，或在等所有者回答问题、批准权限；这些事目前在 OutcomeGo 里完全不可见。Bot 能通过插件工具操作会话，但所有者自己没有总览，Spec 005.4 约定的 `session_events` 事件工具在 DSH-WEB 源码里并不存在，Bot 的事件订阅至今收不到事件。

本规格让宿主（不经过 Bot）同步 DSH 中未隐藏的工作区里的会话，并利用 DSH-WEB 已有的 Webhook 获得较实时的状态：进行中的会话显示在活动视图，需要所有者处理的显示在"需要我"，并解决两侧同时使用带来的两类噪音：

1. 所有者在 DSH-WEB 处理完之后，OutcomeGo 里残留过期状态。
2. Bot 发起的 DSH-WEB 会话与 Bot 自己的请求、目标重复成多个任务，并重复通知。

目标用户：同时使用 DSH-WEB 与 OutcomeGo 的所有者。

## 术语表

- **System**：OutcomeGo 宿主（服务端、Worker、桌面端），不含 DSH-WEB 后端
- **DSH-WEB**：通过 Remote MCP 连接的会话与工作区服务（插件 `dsh-web`，Codingns4DSH）
- **会话**：DSH-WEB 里的一个 Agent 会话，在插件工作项协议里是一种"工作项"
- **工作区**：DSH-WEB 的受管理工作区，由 `workspaceId` 标识；"活动工作区"指 DSH 中未隐藏的工作区
- **Webhook**：DSH-WEB 在会话完成、出错、提问、请求权限时主动 POST 到所有者配置的地址的签名通知
- **边沿**：Webhook 报告的一次状态变化（完成、出错、被中断、提问、请求权限），带摘要，但不保证送达
- **会话镜像**：宿主保存的会话状态（`PluginWorkItem`）。它是外部事实的缓存，不是权威来源
- **状态修订（revision）**：宿主为每个会话维护的整数，会话的状态、关注原因或关注对象变化时加一
- **需关注状态**：`waiting_owner`（等待回答问题或批准权限）、`failed`（出错）
- **归属**：一个会话是 `bot`（由 OutcomeGo 的 Bot 通过插件创建）还是 `external`（所有者或其他工具直接创建）
- **交接窗口**：Bot 发起且该 Bot 已订阅事件的会话，需关注状态先交给 Bot 处理的时间
- **确认窗口**：首次观察到需关注状态后，等待后续同步确认它仍未被处理的时间
- **同步时间（syncedAt）**：某个连接最近一次成功完成会话列表同步的时间
- **需要我**：Spec 004.10 的所有者待处理队列

## 范围说明

### In Scope

- 跟随 DSH 的工作区可见性（未隐藏即跟踪），账号级可选排除列表
- 宿主侧的会话列表同步、Webhook 接收、会话镜像、状态归约和读时推导
- 活动视图显示外部会话，"需要我"显示需关注、中断和待查看的会话
- 过期状态的消除（以 DSH 当前状态为准、读取时刷新、同步中断降级、撤销已推送通知）
- Bot 发起会话的归属判定和折叠
- 通知的二次确认、交接窗口、按修订去重、合并和默认关闭
- Webhook 同时作为 `plugin` 事件唤醒订阅的 routine
- Webhook 接收服务地址的服务设置（所有者自由设置，不写死），以及"最近一次收到 Webhook"的连通确认
- 桌面端的活动区与"需要我"队列展示、"确认已处理"操作
- 插件包与技能文档

### Out of Scope

- 在 OutcomeGo 内回答 DSH-WEB 的问题或批准权限
- 移动端展示
- 修改 DSH-WEB 后端（本规格只使用它已有的工具和 Webhook；可选的后端增强见设计 §8.1）
- 识别"谁中断了会话"（DSH-WEB 不提供，设计 §1.5）
- 读取会话完整内容并展示在活动卡片里（只显示 Webhook 和列表给出的短摘要）
- 跨多个 OutcomeGo 实例对同一 DSH-WEB 的归属协调

## 需求

### 需求 1：跟踪 DSH 里未隐藏的工作区

**用户故事：** 作为所有者，我希望只要工作区在 DSH 里没有隐藏就被自动跟踪，以便不用在两边各维护一份工作区清单。

#### 验收标准

1. WHEN 账号连接成功且清单声明了工作项跟踪 THEN System SHALL 跟踪 `workspace_list` 返回的、未被标记为隐藏的工作区，不要求手工填写工作区 ID；清单没有声明隐藏标记，或 DSH-WEB 的返回里没有该标记时，返回的全部工作区都视为未隐藏（此时适用 1.4）
2. WHEN 所有者在 DSH 里隐藏、取消隐藏或新增工作区 THEN System SHALL 在下一次同步后跟随：被隐藏工作区的会话从活动和"需要我"中消失；其未读通知按需求 5.6 撤销，已读的通知不受影响
3. WHEN 会话列表或 Webhook 里出现不属于当前范围的工作区的会话 THEN System SHALL 丢弃；Webhook 接收端依据连接上持久化的活动工作区缓存与排除列表判定范围，首次同步完成前收到的业务事件 SHALL 先丢弃（不落库文字）并触发同步
4. WHEN 所有者在账号设置里填写了排除的工作区 ID THEN System SHALL 不跟踪这些工作区。DSH-WEB v0.2.3-beta.8 已在 `workspace_list` 提供 `hidden` 标记；接入旧版 DSH-WEB 时，排除列表是隐藏工作区不被跟踪的兜底办法，设置页 SHALL 提示这一点
5. WHEN 同一插件配置了多个账号 THEN System SHALL 按账号独立同步，会话在系统内的标识包含账号

### 需求 2：以 DSH 当前状态为准同步会话状态

**用户故事：** 作为所有者，我希望 OutcomeGo 显示的会话状态能被 DSH 当前状态验证，以便不因 Webhook 丢失或延迟而出错。

#### 验收标准

1. WHEN 连接处于 ready 且清单声明了工作项跟踪 THEN System SHALL 按声明的间隔调用会话列表工具，并把 `running` 的会话记为进行中
2. WHEN 归约会话状态 THEN System SHALL 只使用通用状态词汇 `working`、`waiting_owner`、`failed`、`interrupted`、`completed`、`ended`、`idle`，字段映射只来自清单声明，不得按 DSH-WEB 专有字段在代码里分支
3. WHEN 收到有效的 Webhook 边沿 THEN System SHALL 记录该边沿及其摘要，并提前安排一次该连接的同步
4. WHEN 会话处于"等待回答问题" THEN System SHALL 在每次同步时通过问题查询工具核对该问题是否仍未回答；已不在未回答列表里的 SHALL 视为已处理
5. WHEN 同步时问题查询工具返回了一个宿主未记录的未回答问题 THEN System SHALL 自行把该会话记为"等待回答问题"，不依赖 Webhook 是否送达
6. WHEN 外部会话处于"等待批准权限"（DSH-WEB 没有查询工具，设计 F10） THEN System SHALL 在会话开始新的回合（列表中的最近活动时间晚于首次观察到该状态时的基线值；该时间是回合开始时间，不是代理的活动时间，设计 F14）、或会话转为空闲、或收到更新的边沿时，视为已处理；批准发生在回合中途时无法被发现，状态会保留到回合结束，这是已知局限（设计 §8.1）。对于归属为 `bot`（MCP 创建）的会话，因 DSH-WEB 禁用批准提示并自动拒绝请求（核实记录 V16），权限等待 SHALL NOT 进入"需要我"也 SHALL NOT 触发通知
7. WHEN 会话处于 `ended`、`idle`，或处于 `completed`、`failed`、`interrupted` 且列表已曾观察到其转为空闲，之后列表显示它重新运行 THEN System SHALL 立即视为被后续回合取代，恢复为 `working`；若会话处于 `completed`、`failed`、`interrupted` 且列表尚未观察到其转为空闲（列表比 Webhook 晚翻转 0.25 至 1.2 秒，设计 F15），仅当列表中的最近活动时间晚于该边沿的发生时间时 SHALL 取代为 `working`，否则 SHALL 保持该终态
8. WHEN 一个进行中的会话在连续两次同步里变为空闲且期间没有收到终态边沿 THEN System SHALL 将其记为 `ended`（已结束，原因未知），只显示在活动里，不进"需要我"
9. WHEN 一个已镜像的会话不再出现在列表中 THEN System SHALL 将其标记为已消失，不再显示
10. WHEN 列表里的会话是子代理会话或空白会话 THEN System SHALL 不跟踪它们
11. WHEN 会话列表调用失败、超时或结果不可解析 THEN System SHALL 保留原有镜像，不推进同步时间，并限频记录失败
12. WHEN 服务端答复"没有这个工具" THEN System SHALL 静默地每 15 分钟重试一次，不报错
13. WHEN 同一会话上边沿乱序或重复到达 THEN System SHALL 按边沿发生时间取较新的，重复的不重复处理

### 需求 3：活动视图显示会话

**用户故事：** 作为所有者，我希望在 Outcome 的活动任务里看到未隐藏工作区里正在进行的会话，以便了解整体进展。

#### 验收标准

1. WHEN 一个外部会话处于 `working` THEN System SHALL 在活动视图显示一项，含标题、状态、摘要（若有）、工作区、最后活动时间和同步时间
2. WHEN 一个会话刚结束（`completed`、`interrupted`、`ended`） THEN System SHALL 在策略 `activity.recentCompletedHours` 内显示在"最近完成"，超出后隐藏
3. WHEN 展示标题和摘要 THEN System SHALL 按纯文本渲染，并标注内容来自 DSH-WEB
4. WHEN 一个会话已经显示在"需要我" THEN System SHALL NOT 在活动区重复渲染它
5. WHEN 客户端不识别新增字段 THEN System SHALL 保证原有活动项的显示和行为不变

### 需求 4：需要我显示会话

**用户故事：** 作为所有者，我希望会话完成、出错或需要我回答问题时，在"需要我"里看到它，以便及时处理；我自己中断的会话不要来打扰我。

#### 验收标准

1. WHEN 会话进入 `waiting_owner`（问题，或外部会话的权限） THEN System SHALL 在"需要我"的阻塞区显示，并注明是问题还是权限；归属为 `bot` 的权限等待不进入"需要我"（需求 2.6）
2. WHEN 会话进入 `failed`（出错） THEN System SHALL 在"需要我"的异常区显示，并给出错误码
3. WHEN 外部会话进入 `completed` THEN System SHALL 在"需要我"的"待查看"区显示一项，不打断；被确认、会话重新开始或超过策略 `pluginWork.completedReviewHours` 后 SHALL 消失
4. WHEN 会话进入 `interrupted` THEN System SHALL 不放进异常区；外部会话按策略 `pluginWork.interruptedZone` 处理（`ignore` 不显示、`review` 显示在"待查看"、`exception` 显示在异常区，默认 `review`），Bot 发起的会话 SHALL NOT 进"需要我"；任何情形都 SHALL NOT 推送
5. WHEN 会话被中断 THEN System SHALL NOT 声称知道是谁中断的，界面只写"会话已被中断"
6. WHEN 展示一项 THEN System SHALL 给出标题、原因类别、摘要、状态起点、工作区和归属
7. WHEN 排序 THEN System SHALL 沿用既有分区优先级（逾期待办、异常、阻塞），并把"待查看"（`review`）排在所有队列项（含今日待办与建议待办）之后的最末位置；同一分区内按状态起点从早到晚
8. WHEN 所有者点击"确认已处理" THEN System SHALL 在该状态修订上不再显示这一项，且 SHALL NOT 对 DSH-WEB 做任何写操作
9. WHEN 被确认的会话之后进入新的状态修订且该状态需要关注 THEN System SHALL 重新显示

### 需求 5：消除过期状态

**用户故事：** 作为同时使用两个系统的所有者，我希望在 DSH-WEB 处理完之后，OutcomeGo 不再残留过期的提示，以便不重复处理或被误导。

#### 验收标准

1. WHEN 所有者在 DSH-WEB 里回答了问题、批准了权限、恢复或继续了会话 THEN System SHALL 在下一次成功同步之后让对应条目从"需要我"消失
2. WHEN 一个连接存在需关注的会话 THEN System SHALL 把该连接的同步间隔缩短为策略 `pluginWork.attentionSyncSeconds`，直到没有需关注的会话
3. WHEN 所有者打开仪表盘或读取"需要我"，且镜像超过策略 `pluginWork.readRefreshSeconds` 未同步 THEN System SHALL 触发一次限时的后台刷新，并立即返回现有镜像和同步时间，刷新完成后发出变更信号
4. WHEN 一个连接超过策略 `pluginWork.staleAfterMinutes` 没有成功同步 THEN System SHALL 把该连接的会话从"需要我"移除，把活动项显示为"状态未知"并给出最后同步时间；同步恢复后 SHALL 自动恢复显示
5. WHEN 会话在 DSH-WEB 被归档、删除或所在工作区被隐藏 THEN System SHALL 在下一次成功同步后将其视为已消失
6. WHEN 一条已推送的通知所对应的状态已经消除，且通知尚未被读 THEN System SHALL 撤销该通知；已读的通知 SHALL NOT 被改动
7. WHEN 判断一项是否过期 THEN System SHALL 只依据同步结果和状态修订，不依据 Bot 的陈述或 Webhook 到达与否

### 需求 6：Bot 发起会话的归属与折叠

**用户故事：** 作为所有者，我希望 Bot 创建的会话不会重复变成多个任务，以便一件事只出现一次。

#### 验收标准

1. WHEN Bot 通过插件成功执行 `session_create` THEN System SHALL 根据 OutcomeGo 自己的调用记录把该会话归属为 `bot`，并关联 Bot、运行，以及（若存在）所属请求和目标；归属 SHALL NOT 依赖 DSH-WEB 返回的 `agentId`
2. WHEN 一个会话归属为 `bot` THEN System SHALL NOT 把它显示为独立的活动项，而是折叠在所属请求或目标下，显示数量和状态汇总，详情可展开；交接窗口结束后进入「需要我」的会话仍计入折叠汇总（场景 B5，设计 §3.7）
3. WHEN 一个 `bot` 会话的所属请求已结束且没有关联目标 THEN System SHALL 把它作为"孤立会话"独立显示，并标注发起的 Bot，以免工作不可见
4. WHEN 同步会话 THEN System SHALL NOT 创建 Outcome、待办或任何 Bot 请求记录
5. WHEN 一个 `bot` 会话的发起 Bot 有匹配该会话的 `plugin` 触发器 routine THEN System SHALL 在交接窗口（策略 `pluginWork.botHandoffMinutes`）内不在"需要我"显示它的需关注状态，窗口结束后仍未处理才显示
6. WHEN 归属尚无法确定（调用记录尚未落库） THEN System SHALL 重新评估归属，并在归属确定前不发送通知
7. WHEN 会话不是 Bot 通过 OutcomeGo 创建的 THEN System SHALL 归属为 `external`，作为独立活动项显示，来源标注 DSH-WEB 和工作区
8. WHEN Bot 通过 `message_cancel` 取消排队中的消息 THEN System SHALL 不把它当作会话状态变化（该操作按本地调用记录识别，且不会中断正在运行的回合）

### 需求 7：通知去重与降噪

**用户故事：** 作为所有者，我希望只在真正需要我、且我还没处理时才被通知，以便减少打扰。

#### 验收标准

1. WHEN 策略 `pluginWork.notifyEnabled` 为默认值（关闭） THEN System SHALL 只在视图中显示，不发送任何推送
2. WHEN 通知开启 THEN System SHALL 只对 `waiting_owner`、`failed` 通知；`completed`、`interrupted`、`ended` SHALL NOT 触发推送
3. WHEN 同一会话的同一状态修订 THEN System SHALL 至多通知一次
4. WHEN 首次观察到需关注状态 THEN System SHALL 只记录；仅当经过 `pluginWork.notifyConfirmSeconds` 后的同步仍确认它未被处理时才通知，期间被处理的 SHALL NOT 通知
5. WHEN 会话处于交接窗口 THEN System SHALL NOT 通知；窗口结束仍需关注时才通知
6. WHEN 同一次同步里有多个会话同时满足通知条件 THEN System SHALL 合并为一条通知
7. WHEN 生成通知文字 THEN System SHALL 使用固定模板加受限长度的标题，不得包含会话摘要原文
8. WHEN 会话归属为 `external` THEN System SHALL NOT 推送（本阶段外部会话只显示在视图里，已由所有者确认）；`bot` 归属会话的通知落点按设计 §3.8 的规则

### 需求 8：与 Bot 唤醒通路的关系

**用户故事：** 作为所有者，我希望视图同步和 Bot 事件订阅各自独立、不重复汇报，以便行为可预期。

#### 验收标准

1. WHEN 收到有效的 Webhook 边沿 THEN System SHALL 同时把它作为 `plugin` 事件交给匹配的 routine，使 Bot 订阅在秒级得到唤醒，唤醒内容沿用 Spec 005.4 的 `<plugin_event>` 约定
2. WHEN 关闭账号的 Webhook 或没有任何 Bot 订阅事件 THEN 另一方 SHALL 照常工作
3. WHEN Bot 使用 DSH-WEB 技能 THEN 技能文档 SHALL 说明：已被活动视图跟踪的会话不要再用目标或待办重复登记，汇报用请求进展
4. WHEN 会话列表工具和 Webhook 同时存在 THEN System SHALL 不因此对同一 routine 重复唤醒（事件按稳定标识去重）
5. WHEN 检查工具可见性 THEN System SHALL 保证 Webhook 接收接口不是 Bot 工具，Bot 看不到也调用不到

### 需求 9：兼容与降级

**用户故事：** 作为所有者，我希望旧版本不受影响，以便可以分步升级。

#### 验收标准

1. WHEN 没有配置 Webhook 密钥 THEN System SHALL 退化为纯轮询：能显示进行中和提问（提问由问题查询工具发现），完成和出错只能显示为 `ended`，没有摘要
2. WHEN DSH-WEB 没有会话列表工具或问题查询工具 THEN System SHALL 按需求 2.12 静默降级，其余插件功能不受影响
3. WHEN 服务端新、客户端旧 THEN System SHALL 通过新增可选字段扩展响应，旧客户端不报错
4. WHEN 客户端新、服务端旧 THEN System SHALL 通过字段是否存在判断服务端是否支持，不支持时不显示会话区域
5. WHEN 已配置账号升级到新版插件 THEN System SHALL 不要求重新授权；没有 Webhook 密钥即为纯轮询模式

### 需求 10：安全与隐私

**用户故事：** 作为所有者，我希望会话信息只有我能看到，以便不泄露给 Bot 或其他人。

#### 验收标准

1. WHEN 读取会话镜像、活动或"需要我"中的会话数据 THEN System SHALL 只通过所有者路由提供，不通过任何 Bot 工具暴露
2. WHEN 保存和展示来自 DSH-WEB 的标题、摘要和 Webhook 文字 THEN System SHALL 限制长度、按纯文本处理，并标注来源，不解析链接或标记
3. WHEN 保存会话数据 THEN System SHALL 只保留范围内工作区的会话，凭据、请求头、Webhook 密钥和完整响应 SHALL NOT 写入镜像或日志
4. WHEN 一个 Bot 读取自己的上下文 THEN System SHALL NOT 因本功能看到其他 Bot 发起的会话镜像
5. WHEN Webhook 载荷里带有 `nextActions` 等建议性字段 THEN System SHALL 不转发给 Bot，也不据此执行任何动作

### 需求 11：Webhook 接入

**用户故事：** 作为所有者，我希望 DSH-WEB 的 Webhook 能直接对接到 OutcomeGo，以便不等轮询就能获得较实时的状态。

#### 验收标准

1. WHEN 一个 POST 到达某个连接的 Webhook 接收地址 THEN System SHALL 在读取任何载荷字段之前，用该连接的 Webhook 密钥校验请求头里的 HMAC 签名和时间戳；校验失败 SHALL 返回 401，且不保存任何内容
2. WHEN 时间戳与服务器时间相差超过容差 THEN System SHALL 按过期拒绝
3. WHEN 同一个事件标识重复到达（DSH-WEB 会重试） THEN System SHALL 返回 200 且不重复处理
4. WHEN 接收地址对应的连接不存在、未就绪或没有配置密钥 THEN System SHALL 返回不泄露细节的 404
5. WHEN 请求体超过上限或不是合法的 JSON THEN System SHALL 拒绝，不保存
6. WHEN 事件被接受 THEN System SHALL 先持久化再返回 2xx；内部暂时失败时 SHALL 返回 5xx，让 DSH-WEB 重试
7. WHEN DSH-WEB 的 3 次快速重试用尽 THEN System SHALL 仍能通过后续的会话列表与问题查询同步恢复状态，不依赖 Webhook 一定送达
8. WHEN 所有者查看账号设置 THEN System SHALL 显示该连接的 Webhook 接收地址（服务地址加固定路径，可复制）和配置步骤；修改 `webhookSecret` 或 `excludedWorkspaceIds` 等仅影响工作项同步的字段时 SHALL NOT 断开已就绪的连接
9. WHEN 所有者在服务设置里填写、修改或清空 Webhook 接收服务地址 THEN System SHALL 保存并立即用于所有连接显示的接收地址；地址和端口 SHALL NOT 在代码里写死，也 SHALL NOT 回退到 `127.0.0.1` 之类 DSH-WEB 所在机器访问不到的默认值；未设置时只显示路径并提示先设置
10. WHEN 校验接收服务地址 THEN System SHALL 只要求它是不含用户名密码、查询串和片段的 `http` 或 `https` 地址（可带端口和路径前缀），内网 IP、主机名和公网域名均可；使用 `http` 且主机不是内网或本机地址时 SHALL 给出不阻塞的提示
11. WHEN 收到通过验签的请求（包括所有者在 DSH-WEB 里点"发送测试"产生的 `webhook.test` 事件） THEN System SHALL 记录该连接最近一次收到 Webhook 的时间并在账号设置里显示，供所有者确认地址与密钥已配通；未通过验签的请求 SHALL NOT 更新该时间；未映射的事件类型 SHALL 返回 200 且不进入会话镜像

## 非功能需求

### 非功能需求 1：性能

1. WHEN 同步一个连接 THEN System SHALL 每个周期最多请求有限页的会话列表，并最多对有限个会话调用问题查询，单次调用超时 30 秒
2. WHEN 读取活动或"需要我" THEN System SHALL 只读本地镜像，不在读取路径上等待远端调用
3. WHEN 多个服务进程同时运行 THEN System SHALL 通过条件占用保证同一连接同一周期只同步一次
4. WHEN 收到 Webhook THEN System SHALL 在秒级内完成校验、持久化和应答

### 非功能需求 2：可靠性

1. WHEN 服务重启 THEN System SHALL 从数据库中的镜像继续，不重复通知已通知过的修订
2. WHEN 同步、归属或通知过程中发生异常 THEN System SHALL 不丢失已保存的镜像和已记录的通知修订，并在下个周期重试
3. WHEN 连接被撤销或插件被卸载 THEN System SHALL 停止同步并拒绝该连接的 Webhook，让其会话从视图中消失

### 非功能需求 3：可维护性

1. WHEN 审查 `apps/server` 的代码 THEN System SHALL 不含 DSH-WEB 或"会话"专有的分支，插件特性只来自清单声明和通用协议
2. WHEN 需要调整业务数值（窗口、阈值、开关） THEN System SHALL 通过 `pluginWork.*` 策略设置承载，代码里不出现这些数值的字面量
3. WHEN 调整状态归约或推导 THEN System SHALL 只改 `packages/contracts` 里的单一实现，服务端和桌面端共用
