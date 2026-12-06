# 设计文档 - DSH-WEB 会话活动同步与去重

状态：Completed（2026-12-06 已完成实现、验收、联调与 3 处缺陷修复并收口；详见 `tasks.md` 与 `docs/20261206-联调记录.md`）

## 1. 概述

### 1.1 目标

- 让宿主自己（不经过 Bot）同步 DSH 里未隐藏的工作区的会话，并通过 DSH-WEB 已有的 Webhook 获得较实时的状态
- 活动视图显示进行中的外部会话，"需要我"显示需关注、被中断和待查看的会话
- 两侧同时使用时：不残留过期状态、不把同一件事显示多次、不重复通知
- 不要求修改 DSH-WEB 后端：只用它已有的工具和 Webhook
- 协议通用：宿主只认"插件工作项"，DSH-WEB 的字段映射写在插件清单里

### 1.2 覆盖需求

- `requirements.md` 需求 1：跟踪 DSH 里未隐藏的工作区
- `requirements.md` 需求 2：以 DSH 当前状态为准同步会话状态
- `requirements.md` 需求 3：活动视图显示会话
- `requirements.md` 需求 4：需要我显示会话
- `requirements.md` 需求 5：消除过期状态
- `requirements.md` 需求 6：Bot 发起会话的归属与折叠
- `requirements.md` 需求 7：通知去重与降噪
- `requirements.md` 需求 8：与 Bot 唤醒通路的关系
- `requirements.md` 需求 9：兼容与降级
- `requirements.md` 需求 10：安全与隐私
- `requirements.md` 需求 11：Webhook 接入
- `requirements.md` 非功能需求 1 至 3

### 1.3 技术约束

- 后端：TypeScript（Bun），`apps/server`、`packages/messaging`、`packages/plugin-sdk`、`packages/contracts`、`packages/db`
- 前端：桌面端 React（`apps/desktop`）
- 数据存储：PostgreSQL，新增一张表、`PluginConnection` 上四列和 `AutomationWebhookSettings` 上一列，迁移沿用 `packages/db/prisma/migrations`
- 认证授权：所有者路由；会话列表等工具沿用连接的 Bearer 令牌；Webhook 接收地址不走会话认证，只凭 HMAC 签名
- 外部依赖：DSH-WEB（Codingns4DSH）的 Workspace MCP 工具和 Webhook，不新增后端工作
- 插件规则：不得在 `apps/server` 写某个插件专属逻辑；DSH-WEB 的路径、事件名和枚举映射只写在 `plugin.json`
- Spec 004.10 原则沿用：展示状态读时推导、业务数值走策略设置、同一事项只出现一次

### 1.4 现有机制（改动基线）

| 位置 | 现状 |
| --- | --- |
| `apps/server/src/services/plugin/events.ts` | `PluginEventPoller`：到期轮询 `events.pollTool`，`dispatchBatch` 把事件交给 routine；游标与 `eventsPolledAt` 在 `PluginConnection` 上 |
| `packages/plugin-sdk/src/types.ts`、`manifest.ts` | `PluginEventPolling`；清单里没有"工作项"声明；`connectorHostTools` 汇总需对 Bot 隐藏的工具 |
| `apps/server/src/automation-webhooks.ts`、`main.ts` | 现有入站 Webhook：运营者通过文件配置绑定；签名方案只有 Slack、GitHub、Linear、Sentry、PagerDuty 和通用的 Bearer 与 `x-openteam-signature-256`；路由级 Webhook 要求 HTTPS 公网地址（`services/automation-webhooks.ts` 的 `webhook_public_url_invalid`）。没有一种能校验 DSH-WEB 的签名，也不允许局域网 HTTP |
| `apps/server/src/services/automation-webhooks.ts`、`routes/settings.ts`、桌面端 `settings/automation-webhook-url.tsx` | 单例设置 `AutomationWebhookSettings.publicUrl`（`id = "global"`）：可在 Settings > Server 编辑，持久化的值优先于环境变量 `OUTCOMEGO_PUBLIC_URL`；校验要求公网 HTTPS，专用于路由级 Webhook。`plugin-service.ts` 的 `publicUrl` 在未设置时回退到 `http://127.0.0.1:8787`，对 DSH-WEB 所在的另一台机器没有意义。本规格仿照前者另设一项接收服务地址，不复用任何一个（§3.3） |
| `apps/server/src/services/activity-service.ts` | `list` 汇总请求、例程、目标任务、群任务；`needsMe` 只有请求来源，`NeedsMeResponse.todos?` 是可选扩展的先例 |
| `packages/contracts/src/task-overview.ts` | `ActivityItemType`、`NeedsMeItem.source: "request"`、`NeedsMeZone = "exception" \| "blocked"` 与 `ZONE_RANK`；`ActivityResponse.upcoming?` 是另一个先例 |
| `packages/contracts/src/task-policy.ts` | `TASK_POLICY_FIELDS`、`TaskPolicyGroup`、`resolveTaskPolicy`；业务数值只在这里定义 |
| `packages/messaging/src/request-notifications.ts`、`notifications.ts` | `ChannelNotification` 以事实键去重（`skipDuplicates`）；请求通知键含修订号；`ChannelNotification` 要求 `channelId` 与 `botId`；`idempotencyRecord` 用于一次性去重 |
| `packages/messaging/src/outcome-decisions.ts` | 决策解决后把 `ChannelNotification.revoked` 置为 `true` 的先例 |
| `packages/db/prisma/schema.prisma` | `PluginInvocation`（`connectionId`、`botId`、`runId`、`toolName`、`arguments`、`result`、`status: running \| completed \| failed`）；`Run.outcomeId`、`Run.channelId`、`Run.requestProgress` |
| 桌面端 `dashboard-state.ts`、`activity-section.tsx`、`activity-state.ts` | `QueueEntry` 区分 `step`、`request`、`todo`；活动区按 Bot 分组，无 Bot 的工作（群任务）已有先例 |
| `packages/plugins/dsh-web/plugin.json`（0.1.4） | 声明 `events.pollTool = session_events`；没有 Webhook 密钥字段，没有工作项声明 |

### 1.5 DSH-WEB 现状核实

核实日期：2026 年 12 月 4 日。来源：公开仓库 `jingyi0605/Codingns4DSH`（`main`，当天有推送）的源码和文档，路径均相对 `src/host/workspace-mcp/`。所有者截图显示实际安装版本为 v0.2.3-beta.7，与 `main` 之间是否有差异当时未核实。2026-12-05 起已用本机同版本源码和现场实测复核，见 `docs/20261205-DSH-WEB现状核实记录.md`：F12 的原假设被实测推翻，F13 至 F20 是实测新增或修正的事实。

| # | 事实 | 来源 | 对本设计的影响 |
| --- | --- | --- | --- |
| F1 | Webhook 是 HTTP POST，JSON 载荷，请求头含 `X-CodingNS-Event-Id`、`X-CodingNS-Delivery-Id`、`X-CodingNS-Event-Type`、`X-CodingNS-Timestamp`、`X-CodingNS-Signature`；签名为 `sha256=` 加 `HMAC-SHA256(secret, "<timestamp>.<body>")` 的十六进制 | `webhook-payload.ts` 的 `signWorkspaceMcpWebhookRequest` | 需要新增一种签名方案，现有入站 Webhook 都不支持（§3.3） |
| F2 | 目的地可配置：名称、地址（`http` 或 `https`，不含用户名密码，内网地址可用）、启用、工作区过滤（`null` 为全部）、事件类型、是否带最后一条消息。密钥由 DSH-WEB 生成（32 字节随机，base64url），创建和轮换时返回 | `feature-host.ts` 的 `validateWebhookUrl`、`webhook-create`、`webhook-rotate-secret` | 所有者在 DSH-WEB 里创建目的地并复制密钥，粘贴到 OutcomeGo 账号设置；OutcomeGo 提供接收地址 |
| F3 | 事件：`session.completed`、`session.failed`、`session.permission_requested`、`session.question_asked`，另有可选的 4 个队列事件。与截图中"可用"的 8 项一致 | `webhook-store.ts` | 只订阅前 4 个，队列事件是噪音 |
| F4 | 载荷：`workspace.{id,name}`、`session.{id,title?}`、`agentId?`、`messageId?`、`data`（`lastMessage` ≤4 KiB、`errorCode`/`errorMessage`、提问文字与选项、权限的 `toolName`/`reason`）、`nextActions`（建议的下一步工具调用）、`truncated`；整体 ≤16 KiB | `webhook-payload.ts` | `nextActions` 是建议，不转发给 Bot、不据此执行（需求 10.5） |
| F5 | 投递：10 秒超时；网络错误、超时、5xx、408、429 才重试，间隔 1、2、4 秒，之后标记失败不再重试；3xx 不跟随；同一目的地同一时刻只投递一条 | `webhook-dispatcher.ts` | 接收端停机超过约 7 秒就会丢事件。Webhook 只能当"边沿和摘要"，状态必须由轮询兜底（需求 11.7） |
| F6 | `session.completed` 对每个正常结束的回合都发（有未完成的原生子代理时抑制）；`session.failed` 对出错结束的回合发；**被中断（`aborted`/`interrupted`）的回合只在该回合由某个 Agent 消息发起时才发**，且统一成 `session.failed`、`errorCode = SESSION_ABORTED`、`errorMessage = The session was interrupted.`；所有者在界面里自己发起的回合被中断时**没有任何 Webhook** | `webhook-events.ts` 的 `handleNativeEvent`、`enqueueClassified`（`agentOnly`） | 中断只能识别"发生了"，识别不了"谁中断的"，也有漏报（§3.5.1 规则 R3、R6） |
| F7 | `session_events` 在源码里出现 0 次，工具清单（22 个）里也没有；2026-12-05 实测 `tools/list` 同样是 22 个 | `tools.ts`、`SKILL.md` | Spec 005.4 的轮询事件通路在这个 DSH-WEB 上从未收到过事件；Webhook 接收端同时能补上它（需求 8.1） |
| F8 | `session_list` 返回 `sessions[]`：`sessionId`、`status`（`running`/`idle`/`unknown`）、`updatedAt`（毫秒）、`blank`、`agentAvailable`、`title?`、`parentSessionId?`、`origin?`（子代理为 `subagent`）、`workspaceId`、`agentId?`；分页，只含受管理工作区里未归档的会话 | `tools.ts` 的 `listSessions`、`sessionMetadata` | 只能区分运行与空闲；必须跳过子代理会话和空白会话，否则一个会话变成多项 |
| F9 | `session_questions` 返回该会话未回答的问题：`questions[]`（`callId`、`state`、问题文字与选项） | `tools.ts` 的 `listPendingQuestions` | 提问可以被轮询核对和自愈 |
| F10 | 原生权限请求没有查询工具；`session_permission_status` 只对 `session_request_permission` 创建的请求有效 | `SKILL.md`、`tools.ts` | 权限等待只能靠启发式清除（需求 2.6） |
| F11 | MCP 工具里没有中断运行中回合的工具：`message_cancel` 只取消还没离开 MCP 队列的消息，`message_prioritize` 明确"不打断当前回合" | `tools.ts` | Bot 通过插件无法中断会话，被中断几乎只可能来自所有者或系统（§3.5.2） |
| F12 | `workspace_list` 返回 `workspaces[]`：`workspaceId`、`name`、`sessionCount`；**v0.2.3-beta.7 实测与源码都确认：被所有者隐藏的工作区仍然在返回里**。隐藏 ID 只存在 Codingns4DSH 的设置 `workspaceSessionEnhancement.hiddenWorkspaceIds`，旧版 Workspace MCP 不引用它（对照实际设置，6 个隐藏 ID 中 4 个出现在列表里） | `tools.ts` 的 `listWorkspaces`、`workspaceRows`；`settings.ts`；2026-12-05 实测 | 清单的范围块支持可选的隐藏标记 `hiddenWhen`，DSH-WEB 配套改动（任务 0.4）已合入 `main` 并随 `v0.2.3-beta.8` 发布，清单直接声明；旧版 DSH-WEB 没有该字段时等同于不隐藏，此时用账号级排除列表（需求 1.4） |
| F13 | `session_list` 默认 `limit = 50`、最大 100，带 `hasMore`，按 `updatedAt` 倒序；返回隐藏工作区里的会话；Bot 创建的会话带 `agentId`；一次 `limit = 100` 取完 70 个会话约 0.4 秒 | 实测 | 同步一轮开销很小；范围过滤必须在宿主做 |
| F14 | `session_list` 的 `updatedAt` 是**回合开始时间**（用户消息进入的时间），回合运行中和完成后都不变，新回合开始才前进；`session_history` 的最后文本消息时间随回答前进，但长时间执行工具期间不变 | 实测 | 不能把 `updatedAt` 当作"代理有新活动"；权限清除规则据此调整（§3.5.1 R5） |
| F15 | `session.completed` 的 Webhook 比 `session_list` 翻成 `idle` 早 0.25 至 1.2 秒（3 次实测） | 实测 | 终态边沿到达时列表可能仍是 `running`；R5' 要求最近活动时间晚于边沿才取代，Webhook 触发的提前同步延后不少于 2 秒 |
| F16 | 接收端返回 5xx 时，DSH-WEB 在 1、2、4 秒后重试，共 4 次尝试；重试时 `eventId`、`Delivery-Id`、`occurredAt` 不变，时间戳和签名重新生成；用尽后永久丢弃，不补发 | 实测 | 去重只用 `eventId`；轮询兜底必需 |
| F17 | MCP 创建的会话批准提示被禁用（策略 `never`）：`session_request_permission` 的请求立刻 `rejected`，回合照常；`permission_requested` 的 Webhook 仍会发 | 实测 | 一条 `permission_requested` 到达时请求可能早已不是待处理；真正的等待批准只出现在所有者启用了批准提示的会话里 |
| F18 | 两个 MCP 创建的会话让代理调用提问工具后代理挂起：`userQuestions.active` 为空、`session_questions` 返回空、没有 `question_asked` | 实测（现象）；提问生命周期未验证 | 提问路径的现场验证留给任务 9.3 |
| F19 | 本机源码 `CodingNS/data/dsh-codingns` 的版本是 0.2.3-beta.7（`c90fa1fc`），与所有者安装的一致 | 实测 | 上表基于源码的结论就是安装版本的行为，不再有版本差异风险 |
| F20 | 目的地没有按工作区过滤时，所有工作区的完成事件（带最后一条消息）都会投递 | 实测 | 接收端要先按范围丢弃再读文字（§3.3）；建议所有者给目的地限定工作区 |

## 2. 架构

### 2.1 系统结构

```text
DSH-WEB（权威来源）
  ├─ Webhook（推）：completed / failed / question_asked / permission_requested，带摘要，签名，可能丢
  └─ Workspace MCP（拉）：workspace_list · session_list · session_questions

                    ┌────────────── 提前同步（收到 Webhook）──────────────┐
                    ▼                                                      │
PluginWorkSyncer ◄─ 间隔同步（60 秒；有需关注项时缩短）            PluginWebhookReceiver（新）
  │ 范围 → 列表 → 问题核对 → 归约          验签 → 去重 → 持久化 → 记录边沿 → 同时作为 plugin 事件
  │ 归属判定（读 PluginInvocation）                                        │ dispatchEventToAll → routine → Bot（秒级）
  ▼                                                                      │
PluginWorkItem（会话镜像：外部事实的缓存）◄──────────────────────────────┘
  │ 读时推导（packages/contracts 里的单一实现）
  ├─► ActivityService.list    → 活动视图（外部会话 + 折叠计数）
  ├─► ActivityService.needsMe → "需要我"
  └─► PluginWorkNotifier      → ChannelNotification / 推送（确认窗口、交接窗口、按修订去重、可撤销）
```

四条贯穿全文的规则：

1. **Webhook 给边沿和摘要，轮询给真相**：所有"待处理"类状态都必须能被 DSH 当前状态证伪（提问用问题查询核对，权限用后续活动判断），否则就不能一直挂在"需要我"里（需求 2、5）。
2. **同步不可信则不提示**：同步中断超过阈值，条目退出"需要我"，宁可暂时不提示也不显示可能已被处理的提示（需求 5.4）。
3. **先判归属再展示**：归属来自 OutcomeGo 自己的调用记录，Bot 发起的会话折叠在它的请求下（需求 6）。
4. **二次确认再打扰**：首次看到只记录，确认窗口后仍未被处理才通知（需求 7.4）。

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `plugin-sdk` 清单校验 | 校验 `workTracking` 声明（`scope/list/questions` 工具对 Bot 保持可见，不并入 `connectorHostTools`） | 插件清单 | 通过或拒绝 |
| `PluginWorkSyncer`（`apps/server/src/services/plugin/work-sync.ts`，新） | 到期选择连接、条件占用、取范围、拉会话列表、核对问题、归约状态、写同步时间、归属评估、发变更信号 | 已安装且 ready 的连接 | 会话镜像、`workSyncedAt` |
| `PluginWebhookReceiver`（`apps/server/src/services/plugin/work-webhook.ts`，新） | 验签、时间戳容差、去重、持久化边沿、转成 `plugin` 事件、请求提前同步 | HTTP 请求 | 2xx、4xx、5xx |
| `PluginWorkAttribution`（`apps/server/src/services/plugin/work-attribution.ts`，新） | 用 `PluginInvocation` 判定会话归属，解析请求根和目标 | 镜像行 | `origin`、`botId`、`runId`、`requestRunId`、`outcomeId` |
| `reducePluginWork`、`derivePluginWorkDisplay`（`packages/contracts/src/task-overview.ts`） | 状态归约（写时）与展示推导（读时），纯函数 | 观察、镜像行、策略 | 新状态；展示状态与分区 |
| `ActivityService`（`activity-service.ts`） | 读取镜像，生成活动项、折叠计数和"需要我"项；读取时触发限时刷新 | 查询参数 | `ActivityResponse`、`NeedsMeResponse` 的新增字段 |
| `PluginWorkNotifier`（`apps/server/src/services/plugin/work-notify.ts`，新） | 同步后评估通知候选、合并、按修订去重、撤销已清除的通知 | 同步结果 | `ChannelNotification`、推送 |
| 路由 | Webhook 接收；返回新增字段；确认接口 | HTTP 请求 | 响应 |
| 桌面端 | 活动区和"需要我"队列展示、"确认已处理"、同步状态、Webhook 设置指引 | 响应、实时信号 | 界面 |

### 2.3 关键流程

#### 2.3.1 同步

1. `PluginWorkSyncer` 每 15 秒检查一次到期连接：ready、installed、清单声明 `workTracking`、距上次 `workPolledAt` 已满间隔。间隔默认取清单的 `list.intervalSeconds`；该连接存在需关注的会话时取策略 `pluginWork.attentionSyncSeconds`（需求 5.2）。
2. 用条件更新占用 `workPolledAt`，保证多进程下同一连接同一周期只同步一次（做法同 `pollConnection` 占用 `eventsPolledAt`）。
3. 取范围：调用 `scope.tool`（`workspace_list`），过滤命中 `scope.hiddenWhen` 的工作区并去掉账号配置的排除工作区，得到活动工作区集合，同时持久化写入 `PluginConnection.workAllowedScopeIds`（供 Webhook 接收端跨进程与重启后过滤范围）。
4. 拉会话列表：调用 `list.tool`（`session_list`），翻最多有限页（实现常量，规模上限），丢弃范围外的、子代理的、空白的会话；同时按 `list.waitingWhen` 标记列表里处于等待状态的会话。
5. 对镜像里处于运行或需关注状态的会话，调用 `questions.tool`（`session_questions`）核对未回答的问题，每次同步有上限（规模上限），优先分配给 `list` 命中 `waitingWhen` 的会话与已有 `question` 状态的会话，超出的留到下个周期。
6. 在一个事务里：对每个观察调用 `reducePluginWork`（§3.5.1），upsert 镜像；本次列表里没有的会话写 `goneAt`，重新出现的清除 `goneAt`；写 `workSyncedAt` 与 `workAllowedScopeIds`。
7. 对归属未定的会话评估归属（§2.3.3）。
8. 有变化时发出实时事件 `plugin_work.changed`（载荷只含连接 ID）。
9. 调用 `PluginWorkNotifier`（§2.3.6）。
10. 失败时保留原有镜像，只写限频日志（不落库 `workSyncError`），同一连接 10 分钟内最多记一次；服务端答复"没有这个工具"时，把下次检查推迟 15 分钟，只记一次提示（做法同 005.4 §5.2）。

#### 2.3.2 Webhook 接收

1. 所有者先在服务设置里填好 DSH-WEB 所在机器能访问到的 OutcomeGo 服务地址，得到 `<服务地址>/api/plugin-webhooks/<连接 ID>`；在 DSH-WEB 里创建 Webhook 目的地（填该地址、勾选前 4 个事件）并复制 DSH-WEB 生成的密钥；回到 OutcomeGo 账号设置粘贴 Webhook 密钥并保存（修改 `webhookSecret` 或 `excludedWorkspaceIds` 不断开已就绪的连接）；最后在 DSH-WEB 里点"发送测试"（`webhook.test`）确认配通。
2. DSH-WEB 在事件发生时 POST 到该地址。`PluginWebhookReceiver` 先限制请求体大小，再按清单声明从请求头取时间戳和签名，用连接保存的密钥校验 `sha256=HMAC(secret, "<timestamp>.<raw body>")`（常量时间比较）和时间戳容差；失败返回 401，不保存。
3. 校验通过后解析 JSON 并更新 `PluginConnection.webhookReceivedAt`；事件类型不在 `events` 映射表里（包括 `webhook.test`）的直接返回 200，不进镜像也不唤醒 routine。
4. 对已映射事件，先按清单取工作区 ID，并对照 `PluginConnection.workAllowedScopeIds` 与 `excludedWorkspaceIds` 过滤：若尚未完成过首次同步（`workSyncedAt` 为空，无法确认隐藏工作区），或工作区不在允许范围内，则在读取标题/摘要之前直接丢弃（返回 200，冷启动时顺带安排一次同步），确保隐藏工作区的文字绝不落库（F20）。
5. 按清单的 `webhook.eventIdPath` 取事件标识，用 `idempotencyRecord`（作用域 `plugin-work-webhook`，键为连接 ID 加事件标识）去重：已 `completed` 的重复请求直接返回 200。
6. 按清单映射取会话 ID、标题、事件类型、发生时间、摘要和关注对象；在事务内持久化边沿并调用 `reducePluginWork`。
7. 在返回 200 之前，按 Spec 005.4 的约定把边沿转成 `plugin` 事件（`id = plugin:<插件>:<连接>:<事件标识>`，`kind` 为事件类型，`resourceId` 为会话 ID，`actor` 为 `agentId`，`text` 由标题与受限长度的摘要拼成）交给 `dispatchEventToAll`（该函数纯 DB 写入且按 `RoutineExecution.dedupeKey` 幂等）；派发成功后把 `idempotencyRecord` 置为 `completed` 并返回 200，然后异步请求该连接的提前同步（延后不少于 2 秒，因为 Webhook 比列表翻成空闲早 0.25 至 1.2 秒，F15）。事务或派发暂时失败返回 503，让 DSH-WEB 重试，避免已回 200 后丢失 Bot 唤醒。

#### 2.3.3 归属判定

1. 对每个归属未定（`attributedAt` 为空）或当前归属为 `external` 且尚在归属窗口内的会话，重新评估。归属窗口等于一个同步周期加确认窗口，用于覆盖"列表比调用记录先到"的情况。
2. 在 `PluginInvocation` 中查同一连接最近 200 条已完成（`status = completed`）、工具名等于清单 `createdBy.tool` 的记录，按 `createdBy.idPath` 从结果里取出会话 ID，等于该会话 ID 的记录即为创建者。
3. 命中：`origin = bot`，写 `botId`、`runId`；再解析 `requestRunId`（该运行本身带请求进展则是根；续跑回合沿用活动视图已有的请求根解析，见 Spec 004.10 §3.13）和 `outcomeId`（`Run.outcomeId`）。解析不到请求根或目标时归属仍成立，只是折叠目标缺失，按孤立会话显示（需求 6.3）。
4. 未命中：`origin = external`。DSH-WEB 返回的 `agentId` 只用于显示，不参与判定（需求 6.1）。
5. 同一连接上存在 `status = running` 的创建调用时，不对该连接新出现的会话下"外部"结论，也不发通知（需求 6.6）。

#### 2.3.4 所有者在 DSH-WEB 处理之后

1. 所有者在 DSH-WEB 回答问题、批准权限或继续会话。DSH-WEB 对"已回答""已批准"没有 Webhook，所以必须靠轮询发现。
2. 连接上存在需关注会话时，同步间隔缩短到 `pluginWork.attentionSyncSeconds`（默认 20 秒）。下一次同步：提问由问题查询工具核对，不再未回答即视为已处理；权限由"会话出现了新的活动或已转为空闲"判断（§3.5.1 规则 R5、R6）。
3. 若所有者在此之前打开了仪表盘：`needsMe` 与 `list` 读取镜像，镜像距 `workSyncedAt` 超过 `pluginWork.readRefreshSeconds` 时，异步请求一次限时刷新（不阻塞响应），响应里带 `syncedAt`；刷新完成后发 `plugin_work.changed`，客户端重新读取。
4. 如果该状态已推送过通知且通知未读，`PluginWorkNotifier` 撤销它（§3.8）。
5. 如果 DSH-WEB 不可达：镜像不再更新；超过策略 `pluginWork.staleAfterMinutes` 后，该连接的条目从"需要我"移除、活动项显示"状态未知"（§3.5.2）。这是有意取舍：宁可暂时不提示，也不显示可能已被处理的提示。

清除延迟上限：提问约一个缩短后的同步周期；权限同理，但依赖启发式（§8.1）。

#### 2.3.5 Bot 发起会话从创建到完成

1. Bot 通过插件调用 `session_create`，OutcomeGo 记录 `PluginInvocation`（已有行为）。
2. 下一次同步看到这个会话，归属判定命中，`origin = bot`，折叠到 Bot 当时的请求或目标下，活动区没有独立的一项（需求 6.2）。
3. 如果该 Bot 有匹配这个会话的 `plugin` 触发器 routine，会话进入需关注状态后先走交接窗口（策略 `pluginWork.botHandoffMinutes`）：Webhook 到达时 Bot 已被秒级唤醒，自行 `session_answer` 或用请求进展向所有者升级；窗口内不在"需要我"显示，也不通知。
4. 窗口结束后仍需关注：作为一项显示在"需要我"，标注"由 <Bot> 发起"。
5. 如果所属请求本身已经在"需要我"里（请求进展为 blocked 且来源是用户或策略），会话条目被合并进请求的那一行，不再单独出现（需求 6.2、§3.5.2 规则 14）。
6. 会话完成或被中断：折叠在请求或目标下显示；`bot` 归属的 `completed`、`interrupted` 不进"需要我"（由 Bot 汇报，避免重复）。

#### 2.3.6 通知

1. 每次成功同步和每次接受 Webhook 后，`PluginWorkNotifier` 取出"按 §3.5.2 本应显示在需要我里、且 `notifiedRevision` 不等于当前修订"的 `waiting_owner`、`failed` 会话。
2. 过滤：策略 `pluginWork.notifyEnabled` 关闭则全部丢弃；`completed`、`interrupted`、`ended` 不通知；处于交接窗口的、归属未定的（§2.3.3 第 5 点）、归属为 `external` 的（本阶段外部会话不推送）丢弃。
3. 确认窗口：只保留 `now - stateSince >= pluginWork.notifyConfirmSeconds` 的会话，且本次同步仍确认该状态未被处理（问题仍未回答、权限之后没有新活动）。`stateSince` 是宿主第一次观察到这个修订的时间。
4. 按目标渠道分组，每组合成一条通知（需求 7.6）。渠道规则见 §3.8。
5. 在同一个事务里：创建 `ChannelNotification`（事实键见 §3.8，`skipDuplicates`）、把各会话行的 `notifiedRevision` 和 `notifiedFactKey` 写成当前值、入队推送。
6. 后续同步中，会话状态已变化的行：若对应通知未读，撤销（`revoked = true`，并取消尚未发出的推送）；一条合并通知里的会话全部清除后才撤销（§3.8）。

## 3. 组件和接口

### 3.1 清单声明与账号配置

覆盖需求：1、2、9、11

**`plugin.json` 变更**（插件版本升至 `0.2.0`）：

`setup.fields` 新增两项，均为可选：

```json
{ "key": "webhookSecret", "label": "Webhook 密钥", "type": "string", "required": false, "secret": true,
  "placeholder": "粘贴 DSH-WEB 创建 Webhook 时显示的密钥",
  "helpText": "用于校验 DSH-WEB 发来的 Webhook。不填则只靠轮询，没有完成和出错的详情。" },
{ "key": "excludedWorkspaceIds", "label": "不跟踪的工作区", "type": "string", "required": false, "secret": false,
  "placeholder": "ws-1, ws-2",
  "helpText": "填写不想跟踪的 DSH-WEB 工作区 ID，逗号分隔。默认跟踪所有未隐藏的工作区。" }
```

`connections[0]` 新增 `workTracking`，字段映射写在这里，宿主不认识 DSH-WEB：

```json
"workTracking": {
  "scope": { "tool": "workspace_list", "itemsPath": "workspaces", "idPath": "workspaceId", "namePath": "name",
             "hiddenWhen": { "path": "hidden", "equals": true },
             "excludeConfigKey": "excludedWorkspaceIds" },
  "list": {
    "tool": "session_list", "itemsPath": "sessions", "idPath": "sessionId", "workspacePath": "workspaceId",
    "titlePath": "title", "updatedAtPath": "updatedAt", "actorPath": "agentId",
    "running": { "path": "status", "equals": "running" },
    "idle": { "path": "status", "equals": "idle" },
    "waitingWhen": { "path": "waiting", "equals": true },
    "skipWhen": [ { "path": "origin", "equals": "subagent" }, { "path": "blank", "equals": true } ],
    "intervalSeconds": 60
  },
  "questions": { "tool": "session_questions", "idArg": "sessionId", "itemsPath": "questions",
                 "refPath": "callId", "openWhen": { "path": "state", "equals": "open" } },
  "createdBy": { "tool": "session_create", "idPath": "sessionId" },
  "webhook": {
    "secretConfigKey": "webhookSecret",
    "signature": { "scheme": "hmac-sha256-timestamp-dot-body", "signatureHeader": "X-CodingNS-Signature",
                   "timestampHeader": "X-CodingNS-Timestamp" },
    "eventIdPath": "eventId", "typePath": "eventType", "occurredAtPath": "occurredAt",
    "sessionIdPath": "session.id", "sessionTitlePath": "session.title",
    "workspaceIdPath": "workspace.id", "workspaceNamePath": "workspace.name", "actorPath": "agentId",
    "events": {
      "session.completed": { "state": "completed", "summaryPath": "data.lastMessage" },
      "session.failed": { "state": "failed", "refPath": "data.errorCode", "summaryPath": "data.errorMessage",
                          "stateWhenRef": { "SESSION_ABORTED": "interrupted" } },
      "session.question_asked": { "state": "waiting_owner", "attention": "question", "refPath": "data.callId",
                                  "summaryPath": "data.questions.0.text" },
      "session.permission_requested": { "state": "waiting_owner", "attention": "permission", "refPath": "data.requestId",
                                        "summaryPath": "data.reason" }
    }
  }
}
```

**映射语言（刻意保持很小）**：

- 路径：点分隔的对象键，数组下标用数字（`data.questions.0.text`）；取不到则为空
- 判断：`{ path, equals }`，只比较字符串、数字、布尔值的全等
- 事件表：键是事件类型，值给出目标状态、关注原因、关注对象路径、摘要路径，以及"某个关注对象值对应另一个状态"（`stateWhenRef`）
- 可选的隐藏标记 `scope.hiddenWhen`：工作区项满足条件时视为隐藏，不跟踪。DSH-WEB 配套改动（任务 0.4）已合入 `main` 并随 `v0.2.3-beta.8` 发布，让 `workspace_list` 在读得到设置时每项带 `hidden`，清单声明 `{ "path": "hidden", "equals": true }`；旧版 DSH-WEB 没有这个字段（F12），字段缺失等同于不隐藏，此时靠账号级排除列表
- 可选的等待状态标记 `list.waitingWhen`：会话项满足条件时视为"等待所有者"。DSH-WEB `v0.2.3-beta.8` 对**未回答的问题**给出标记（`waiting: true`、`waitingReason: "question"`），清单声明 `{ "path": "waiting", "equals": true }`：同步器优先对命中 `waitingWhen` 的会话调用 `questions.tool` 核对（避免挤占每轮查询上限），在无 `questions.tool` 时也用于兜底发现等待状态。**待批准请求仍没有标记**：DSH 本体没有可查询的待批准接口，外部会话的权限等待仍按启发式清除（§3.5.1 R5）；`bot` 归属会话的权限等待因已被 DSH-WEB 自动拒绝（F17），在推导时直接忽略（§3.5.2 规则 12）
- 签名方案：宿主内置有限的几种方案，本规格只新增 `hmac-sha256-timestamp-dot-body`；方案名是通用的，与 DSH-WEB 无关
- 其余一律不支持；清单校验拒绝未知键，避免它变成脚本语言

**`PluginWorkTracking`（`packages/plugin-sdk/src/types.ts`，新）**：上面各块的类型定义，加约束——所有路径非空且 ≤200 字符；工具名非空且 ≤200 字符；`excludeConfigKey`、`secretConfigKey` 必须引用 `setup.fields` 里存在的字段，且后者必须 `secret: true`；`intervalSeconds` 为 30–3600 的整数，默认 60；`events` 至多 20 项；`createdBy` 缺省则所有会话视为 `external`。

**范围解析**：排除列表按逗号、空白和换行切开，去空白、去重，最多 50 个，每个 ≤200 字符；超出部分丢弃并在设置页提示。

**配置保存不断联**：现有 `PluginConfiguration.save()`（`apps/server/src/services/plugin/configuration.ts`）会在 `configuration` 或 `credentials` 发生任意变更时 `stop()` 并将连接置为 `disconnected`。对于仅修改 `workTracking` 引用的字段（`excludeConfigKey`、`secretConfigKey`）且未改动传输/端点/认证凭据的保存，必须跳过断开流程，保持连接处于 `ready`，否则所有者粘贴密钥后无法立即通过 `webhook.test` 验通。

**对 Bot 隐藏**：Webhook 接收地址不是 MCP 工具，Bot 看不到。`list.tool`、`questions.tool`、`scope.tool` 本身是 Bot 可见的只读工具，宿主与 Bot 各用各的，不需要隐藏（不得并入 `connectorHostTools`）。

### 3.2 数据源与映射

覆盖需求：1、2、9

| 数据源 | 调用 | 给宿主的信息 | 局限 |
| --- | --- | --- | --- |
| 范围 | `workspace_list` | 未隐藏的工作区及名称（DSH-WEB `v0.2.3-beta.8` 提供 `hidden` 字段；旧版由排除列表兜底） | 旧版 DSH-WEB 缺 `hidden` 字段 |
| 会话列表 | `session_list`，不指定 `workspaceId`，翻有限页 | `running`/`idle`、最近活动时间、标题、`agentId`、是否子代理或空白、`waiting`（`v0.2.3-beta.8` 提问等待标记） | 看不出完成、出错、被中断、批准等待 |
| 问题核对 | `session_questions(sessionId)` | 该会话未回答的问题及其 `callId` | 只覆盖提问，不覆盖权限 |
| Webhook | DSH-WEB 主动 POST | 完成、出错、被中断、提问、请求权限的边沿，带摘要 | 可能丢；被中断只在 Agent 发起的回合才发（F6） |
| 创建记录 | `PluginInvocation`（本地） | 哪个 Bot 的哪个运行创建了哪个会话 | 只覆盖通过 OutcomeGo 创建的会话 |

**分页与上限**：`session_list` 按最近活动时间倒序，每次最多翻有限页；运行中的会话通常靠前。更久之前就停止更新的运行中会话可能翻不到，这属于接受的局限（§8.1）。问题核对每次同步有会话数上限。

### 3.3 Webhook 接收接口

覆盖需求：11、8.1、10

`POST /api/plugin-webhooks/:connectionId`，不要求所有者会话，只凭 HMAC 签名（与 `automation-webhooks` 同样的预认证路由位置，接入点参照 `apps/server/src/main.ts` 对 `receiveAutomationWebhook` 的接入）。

| 步骤 | 规则 | 失败响应 |
| --- | --- | --- |
| 1 | 连接存在、`ready`、安装状态 installed、清单声明了 `workTracking.webhook`、已配置密钥 | 404（不区分原因） |
| 2 | 请求体上限 64 KiB（DSH-WEB 自身上限 16 KiB） | 413 |
| 3 | 取时间戳和签名头；时间戳为数字且与服务器时间相差不超过容差（实现常量，参照 `automation-webhooks.ts` 的 300 秒） | 401 |
| 4 | 常量时间比较 `sha256=HMAC(secret, "<timestamp>.<raw body>")`；通过后更新 `PluginConnection.webhookReceivedAt` | 401 |
| 5 | 解析 JSON；先检查事件类型是否在 `events` 表中，**未映射的事件类型（包括 `webhook.test`）直接返回 200，不读会话/工作区文字也不进镜像**。对已映射事件，先取工作区 ID 并核对 `PluginConnection.workAllowedScopeIds` 与 `excludedWorkspaceIds`：**首次同步完成前（`workSyncedAt` 为空）或不在允许范围内的先丢弃（返回 200；冷启动顺带安排一次同步），再读取标题和摘要文字**（F20）；字段缺失时容忍（F4：测试事件的 `workspace.id` 为空串、`session` 为 null；人发起的回合没有 `agentId`、`messageId`） | 400（不合法），忽略的返回 200 |
| 6 | `idempotencyRecord` 去重（仅已 `completed` 的重复请求直接返回 200） | 重复返回 200 |
| 7 | 事务内持久化边沿并归约，随后同步执行 `dispatchEventToAll` 唤醒订阅 routine；两者均成功后标记去重记录 `completed` 并返回 200，再异步安排延后 ≥2 秒的提前同步 | 暂时失败返回 503 |

**响应不回显任何载荷内容。** 校验在读取字段之前完成；未通过校验的请求不进入任何业务逻辑（需求 11.1）。

**账号配置视图暴露**：`PluginConfiguration.get()`（`PluginConfigurationView`，`packages/contracts/src/plugin-management.ts`）与连接视图（`PluginConnectionView`、`apps/server/src/services/plugin/values.ts`、`queries.ts`）需要新增可选字段暴露该连接是否支持工作项 Webhook、固定路径、按服务地址拼出的完整接收地址（未设置服务地址时为 `null`）以及 `webhookReceivedAt`，供账号设置页展示与轮询刷新。

**接收地址的设置与显示**：

- **服务地址由所有者自由设置，不写死**：在 Settings > Server 里新增"Webhook 接收服务地址"，存放在 `AutomationWebhookSettings` 单例行（`id = "global"`）的新列 `pluginWebhookBaseUrl`，沿用公网地址设置的做法：持久化的值优先，环境变量 `OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL` 只作初始值；路由 `GET`、`PUT /api/server-settings/plugin-webhook-base-url`。可以带端口和路径前缀（例如 `http://192.168.1.20:8787`、`https://bot.example.com/outcomego`），代码里没有任何默认地址或端口。
- **不复用现有设置**：路由级 Webhook 的公网地址设置要求公网 HTTPS，不适用于局域网里的 DSH-WEB；`plugin-service.ts` 里回退到 `http://127.0.0.1:8787` 的 `publicUrl` 对另一台机器上的 DSH-WEB 没有意义。本规格另设这一项，也不回退到它们。
- **校验只做格式**：必须是 `http` 或 `https` 地址，不含用户名密码、查询串和片段；内网 IP、主机名、公网域名都可以。`http` 配非内网、非本机主机时只给不阻塞的提示（载荷不加密，签名只保证不被篡改）。
- **账号设置页显示** `<服务地址>/api/plugin-webhooks/<连接 ID>`（可复制）和配置步骤；服务地址未设置时只显示路径，并提示先到服务设置里填写。
- **确认配通**：OutcomeGo 单方无法验证 DSH-WEB 能否访问到这个地址，所以用测试事件间接确认。DSH-WEB 的目的地可以发送 `webhook.test`；接收端对通过验签的任意请求（含测试事件）记录 `PluginConnection.webhookReceivedAt`，账号设置页显示"最近一次收到 Webhook：N 分钟前"。地址或密钥填错时这一项一直为空，设置页同时提示"当前为纯轮询模式"。未通过验签的请求不更新它（需求 11.8 至 11.11）。

**投递语义**：DSH-WEB 对每个目的地串行投递，失败重试 3 次后放弃（F5）。接收端必须快速应答；落库后再返回；落库失败返回 503。

### 3.4 会话镜像数据结构

覆盖需求：2、4、5、6、7

**新表 `outcomego_plugin_work_item`（`PluginWorkItem`）：**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `uuid` | 主键，视图里的稳定标识 |
| `connectionId` | `uuid` | 外键 `PluginConnection`，级联删除 |
| `externalId` | `text` | 会话 ID；`(connectionId, externalId)` 唯一 |
| `scopeId`、`scopeName` | `text`、`text?` | 工作区 ID 与名称 |
| `title`、`summary` | `text`、`text?` | 已截断（标题 200、摘要 300 字符）的纯文本 |
| `actorLabel` | `text?` | 列表或边沿里的 `agentId`，仅显示 |
| `state` | `text` | `working`、`waiting_owner`、`failed`、`interrupted`、`completed`、`ended`、`idle` |
| `attention` | `text?` | `question`、`permission`、`error` |
| `attentionRef` | `text?` | 关注对象：问题的 `callId`、权限的 `requestId`、出错的 `errorCode` |
| `revision` | `integer` | 宿主维护；`(state, attention, attentionRef)` 变化时加一 |
| `stateSince` | `timestamptz` | 当前修订第一次被观察到的时间 |
| `edgeOccurredAt` | `timestamptz?` | 最近一次被采纳的边沿的发生时间 |
| `listStatus` | `text?` | 最近一次列表观察：`running`、`idle`、`unknown` |
| `listUpdatedAt` | `timestamptz?` | 最近一次列表观察的最近活动时间 |
| `baselineUpdatedAt` | `timestamptz?` | 首次观察到当前需关注状态时列表里的 `updatedAt`（它是回合开始时间，F14），用来判断此后是否开始了新回合 |
| `idleStreak` | `integer` | 连续几次同步看到空闲，用于判定 `ended` |
| `observedAt` | `timestamptz?` | 最近一次在列表中出现（由 Webhook 边沿新建、尚未被列表看到时可为空） |
| `goneAt` | `timestamptz?` | 不再出现于列表的时间 |
| `origin` | `text` | `bot` 或 `external` |
| `botId`、`runId`、`requestRunId`、`outcomeId` | `uuid?` | 归属信息，来自调用记录 |
| `attributedAt` | `timestamptz?` | 归属最近一次评估并稳定的时间 |
| `ackedRevision` | `integer?` | 所有者确认已处理的修订 |
| `notifiedRevision` | `integer?` | 已通知的修订 |
| `notifiedFactKey` | `text?` | 对应的 `ChannelNotification.key` |
| `createdAt`、`updatedAt` | `timestamptz` | — |

索引：`(connectionId, goneAt, state)`、`(botId)`、`(requestRunId)`、`(outcomeId)`。

**`PluginConnection` 新增四列**（做法同 `eventsPolledAt`）：`workPolledAt timestamptz?`（周期占用）、`workSyncedAt timestamptz?`（最近一次成功同步）、`webhookReceivedAt timestamptz?`（最近一次通过验签的请求到达时间，含测试事件，供设置页确认配通）、`workAllowedScopeIds Json?`（最近一次成功调用 `scope.tool` 后过滤掉隐藏与排除工作区得到的允许工作区 ID 数组，供 Webhook 接收端跨进程与重启后做范围过滤）。同步失败原因只写限频日志，不进库，避免暴露细节。

**服务设置新增一列**：`AutomationWebhookSettings.pluginWebhookBaseUrl text?`（§3.3），与 `publicUrl` 同在 `id = "global"` 的单例行上，互不影响。

**清理**：`goneAt` 距今超过 `max(activity.recentCompletedHours, pluginWork.completedReviewHours)` 的行，和同一时长内状态没有变化的 `completed`、`interrupted`、`ended`、`idle` 行，由同步任务顺带删除；连接被删除时级联删除。

**与 Spec 004.10 原则的关系**：镜像是外部事实的缓存，权威来源仍是 DSH-WEB；展示状态（是否进"需要我"、交接、过期）全部读时推导，不存储；存储的只有观察到的事实、归属、所有者确认的修订和已通知的修订。

### 3.5 状态归约与展示推导

覆盖需求：2、3、4、5、6.2、6.5

两个纯函数都在 `packages/contracts/src/task-overview.ts`，服务端和桌面端共用，由测试固定。

#### 3.5.1 状态归约（写时）

`reducePluginWork(row, observation) → row'`。观察有四种：`edge`（Webhook 边沿）、`list`（列表项）、`questions`（问题核对结果）、`absent`（列表里没有）。每次归约在 `(state, attention, attentionRef)` 变化时，或收到发生时间严格晚于 `edgeOccurredAt` 的终态/出错边沿（`completed`、`failed`、`interrupted`，用于 60 秒轮询间隔内快速连续完成或连续失败的新一轮刷新）时，把 `revision` 加一并更新 `stateSince`；同时若原 `listStatus === "idle"`，清零为 `null` 以重新启用新一轮的 R5b（F15 竞态保护）。

| # | 观察 | 条件 | 结果 |
| --- | --- | --- | --- |
| R1 | `edge` 提问 | 边沿比 `edgeOccurredAt` 新或相等且未处理过 | `state = waiting_owner`，`attention = question`，`attentionRef = callId` |
| R2 | `edge` 请求权限 | 同上 | `state = waiting_owner`，`attention = permission`，`attentionRef = requestId`；立即记录基线 `baselineUpdatedAt = row.listUpdatedAt ?? null`（仅当行为 Webhook 新建且 `baselineUpdatedAt` 为空时，由下一次列表观察补填 `listUpdatedAt`） |
| R3 | `edge` 出错 | `errorCode` 命中映射的 `stateWhenRef`（`SESSION_ABORTED`） | `state = interrupted` |
| R3' | `edge` 出错 | 其他 | `state = failed`，`attention = error`，`attentionRef = errorCode` |
| R4 | `edge` 完成 | 同 R1 | `state = completed` |
| R5 | `list` 运行中 | 当前为 `waiting_owner` + `permission`，且 `baselineUpdatedAt` 非空且 `listUpdatedAt` 晚于 `baselineUpdatedAt`（新回合已开始） | 视为已处理：`state = working` |
| R5' | `list` 运行中 | 当前为 `ended`、`idle`，或为 `completed`、`failed`、`interrupted` 且此前 `listStatus` 已为 `idle`（F15 竞态已结束），或 `listUpdatedAt` 晚于 `edgeOccurredAt`（两侧均为 DSH-WEB 同源时钟） | 被新回合取代：`state = working` |
| R5b | `list` 运行中 | 当前为 `completed`、`failed`、`interrupted`，此前 `listStatus !== "idle"`，且 `listUpdatedAt` 不晚于 `edgeOccurredAt`（列表比 Webhook 晚翻转，F15） | 不变：保持该终态 |
| R5'' | `list` 运行中 | 当前为 `waiting_owner` + `question` | 若连接声明了 `questions` 工具则不变、由 R7 决定；否则若 `list` 带有 `waitingWhen` 且不再满足，视为已处理转 `working` |
| R5w | `list` 运行中且命中 `waitingWhen` | 未声明 `questions` 工具，且当前非 `waiting_owner` | 兜底：`state = waiting_owner`，`attention = question`，`attentionRef = "list_waiting"`（声明了 `questions` 工具时仅用于优先调度 R7 核对，由 R7' 写入真实 `callId`） |
| R6 | `list` 空闲 | 当前为 `working`；`idleStreak` 加一，达到 2 且期间没有终态边沿 | `state = ended` |
| R6' | `list` 空闲 | 当前为 `waiting_owner` + `permission` | 回合已结束：视为已处理，`state = idle` |
| R7 | `questions` | 当前为 `question`，且 `attentionRef` 不在未回答列表 | 视为已处理：运行中则 `working`，否则 `idle` |
| R7' | `questions` | 未回答列表里有宿主未记录的 `callId`（Webhook 丢失） | 自愈：`state = waiting_owner`，`attention = question`，`attentionRef = callId` |
| R8 | `absent` | — | 写 `goneAt`；再次出现时清除 |

**说明与已知局限：**

- R5、R6'（权限清除）是启发式，而且比预想的弱：DSH-WEB 没有权限查询工具（F10），`updatedAt` 是回合开始时间（F14），所以批准发生在回合**中途**时，会话仍是 `running` 且 `updatedAt` 不变，宿主发现不了，状态会保留到回合结束（转空闲或收到 `completed`）或新回合开始。这正是"过期状态残留"。DSH-WEB 配套改动（任务 0.4）只给**提问**加了等待标记，批准等待在 DSH 本体没有可查询的接口（只有 `approval/asked` 事件，没有已处理事件），所以这一项**无法根治**，作为已知局限保留。另外 `permission_requested` 到达时请求可能已被自动拒绝（F17），所以权限项只在启用了批准提示的会话里才有实际意义
- R5' 与 R5b 保护终态边沿并避免跨机时钟偏差：Webhook 比列表翻转早 0.25 至 1.2 秒（F15），若不看最近活动时间，Webhook 触发的提前同步会把刚到的完成边沿抹掉。`updatedAt` 是回合开始时间（F14），与 `edgeOccurredAt` 同属 DSH-WEB 时钟，新回合开始必然晚于上一回合的边沿时间；而对 `ended`/`idle` 或 `listStatus` 已经翻成 `idle` 的终态行，F15 空档已经结束，列表再次看到 `running` 直接恢复 `working`，无需把 DSH-WEB 的 `listUpdatedAt` 与 OutcomeGo 本机生成的 `stateSince` 跨时钟比较
- R6 的 `ended` 同时覆盖"Webhook 丢失"和"所有者在界面里自己中断了回合"（F6，后者没有 Webhook）。两者无法区分，所以 `ended` 只显示在活动里，不进"需要我"，不通知
- 边沿乱序时只采纳发生时间更新的；完全相同的边沿按事件标识去重（§3.3）
- `interrupted` 不声称知道是谁中断的（需求 4.5）

#### 3.5.2 展示推导（读时）

`derivePluginWorkDisplay` 的输入：镜像行、所属连接的 `workSyncedAt`、同步间隔、策略（`pluginWork.*`、`activity.recentCompletedHours`）、`now`、`botSubscribed`（发起 Bot 是否有匹配该会话的 routine）、`requestInNeedsMe`（所属请求当前是否在"需要我"）。输出：`{ display, needsMe: null | { zone, reason }, handoffUntil? }`，`display` 为 `working`、`waiting_owner`、`failed`、`interrupted`、`completed`、`ended`、`unknown`、`hidden`。

按顺序匹配，命中即止：

| # | 条件 | 结果 |
| --- | --- | --- |
| 1 | `goneAt` 非空 | `hidden` |
| 2 | `workSyncedAt` 为空，或早于 `now - max(pluginWork.staleAfterMinutes, 2 × 同步间隔)` | `display = unknown`；不进"需要我" |
| 3 | `state = idle` | `hidden`（"显示全部"时可见） |
| 4 | `state = working` | `display = working` |
| 5 | `state = ended` | `display = ended`；不进"需要我" |
| 6 | `state = completed`，`origin = bot` | `display = completed`；不进"需要我"（由 Bot 汇报） |
| 7 | `state = completed`，`origin = external`，`ackedRevision ≠ revision`，且 `now < stateSince + pluginWork.completedReviewHours` | `display = completed`；进"需要我"的 `review` 区 |
| 8 | `state = completed`，其余情况 | `display = completed`；不进"需要我" |
| 9 | `state = interrupted`，`origin = external`，`ackedRevision ≠ revision`，在 `completedReviewHours` 内，策略 `pluginWork.interruptedZone` 为 `review` 或 `exception` | `display = interrupted`；进相应分区 |
| 10 | `state = interrupted`，其余情况 | `display = interrupted`；不进"需要我" |
| 11 | `state` 为 `waiting_owner` 或 `failed`，`ackedRevision = revision` | 显示原状态；不进"需要我" |
| 12 | `state = waiting_owner`，`attention = permission`，`origin = bot` | 显示原状态；不进"需要我"（MCP 创建的会话禁用批准提示并自动拒绝，F17，所有者已确认忽略） |
| 13 | `state` 为 `waiting_owner` 或 `failed`，`origin = bot`，`botSubscribed`，且 `now < stateSince + pluginWork.botHandoffMinutes` | 显示原状态并标"Bot 处理中"；不进"需要我"；`handoffUntil` 为窗口结束时间 |
| 14 | 同上，`origin = bot`，`requestInNeedsMe` | 显示原状态；不进"需要我"（合并进请求那一行） |
| 15 | `state = waiting_owner` | 进"需要我"的 `blocked` 区 |
| 16 | `state = failed` | 进"需要我"的 `exception` 区 |

**分区**：`NeedsMeZone` 增加 `review`，`ZONE_RANK` 为 `exception 0`、`blocked 1`、`review 2`；`compareNeedsMe` 的其余规则不变（同分区按 `since` 从早到晚，再按键）。`needsMeZone` 对请求状态的行为不变。

**说明：**

- 规则 2 优先于后面所有规则：同步中断时，所有需关注条目一起退出"需要我"（需求 5.4）
- 规则 12 消除 MCP 会话权限误报：DSH-WEB 对 MCP 创建的会话禁用批准提示并立即自动拒绝，但仍会发出 `permission_requested` Webhook（F17）；因此 `origin = bot` 的权限等待不进"需要我"也不触发推送
- 规则 13 不看订阅里的事件类型过滤，只看资源和触发方是否匹配。极端情况下 Bot 只订阅了"完成"事件，失败的显示会被延后一个交接窗口，之后照常显示。这个窗口有界，换来推导的通用性
- 规则 12、13、14 只对 `origin = bot` 生效；外部会话即使被 Bot 订阅，所有者自己建的会话照常显示

### 3.6 归属与折叠规则

覆盖需求：6

| 归属 | 判定 | 活动视图 | "需要我" | 通知 |
| --- | --- | --- | --- | --- |
| `bot` 且找到请求根或目标 | 调用记录命中创建者 | 折叠在该请求（`ActivityItem.foldedWork`）或目标（`ActivityResponse.outcomeFoldedWork`）下，显示数量和状态汇总，详情可展开 | 经 §3.5.2 规则 12、13、14 过滤后才显示 | 经确认窗口、交接窗口 |
| `bot` 但请求已结束且无目标 | 同上，解析不到存活的请求根 | 作为孤立会话独立显示，标注发起的 Bot | 同上（仍按 `bot` 规则，不按外部会话规则） | 同上（仍按 `bot` 规则） |
| `external` | 调用记录未命中 | 独立的一项，来源标注 DSH-WEB 与工作区 | 按 §3.5.2 | 不推送（本阶段外部会话只显示在视图里） |
| 未定 | 同步周期内同时有创建调用在运行 | 先按 `external` 显示 | 先按 `external` 的规则推导，但不通知 | 不通知 |

**"存活的请求根"**：沿用活动视图的请求查询条件（请求进展非空、未停止、不在独立来源中）。请求被所有者移除或已停止后，折叠目标消失，会话变为孤立会话，不会因此从视图中凭空消失。

**不做的事**：不为会话创建 Outcome、待办或请求记录（需求 6.4）。Bot 是否为同一件事另建目标，由技能文档约束（§3.11），宿主不替它去重已存在的目标。Bot 的 `message_cancel` 只取消排队中的消息，不改变会话状态（F11、需求 6.8）。

### 3.7 读模型与接口

覆盖需求：3、4、5、9、10

契约放在 `packages/contracts/src/task-overview.ts`，以新增可选字段的方式扩展，旧客户端忽略。

**`ActivityResponse` 新增：**

```ts
pluginWork?: PluginWorkActivityItem[];
pluginWorkSync?: PluginWorkSyncStatus[];
/** 按目标 ID 汇总折叠在目标下的 Bot 会话（做法同 outcomeDigests，避免挂在多条 goal_task 上重复计数或无 goal_task 时丢失）。 */
outcomeFoldedWork?: Record<string, FoldedPluginWorkSummary>;
```

**`ActivityItem`（请求项）新增：**

```ts
foldedWork?: FoldedPluginWorkSummary; // { total: number; working: number; waitingOwner: number; failed: number; completed: number }
```

**`NeedsMeResponse` 新增：**

```ts
pluginWork?: PluginWorkNeedsMeItem[];
pluginWorkSync?: PluginWorkSyncStatus[];
```

**`PluginWorkActivityItem`：**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `string` | `plugin_work:<镜像行 id>` |
| `plugin`、`account` | `string` | 插件 key 与账号别名 |
| `workspaceId`、`workspaceName` | `string`、`string?` | 工作区 |
| `title`、`summary` | `string`、`string \| null` | 来自 DSH-WEB 的纯文本 |
| `display` | `"working" \| "waiting_owner" \| "failed" \| "interrupted" \| "completed" \| "ended" \| "unknown"` | §3.5.2 |
| `attention` | `string \| null` | 需关注的原因类别 |
| `origin`、`botId` | `"bot" \| "external"`、`string?` | 孤立会话的 Bot 标注用 |
| `lastActivityAt`、`syncedAt` | `string` | ISO 时间 |
| `needsOwner` | `boolean` | 已在"需要我"显示，活动区不重复渲染 |

「需要我」中的会话不作为独立活动行重复展示。Bot 发起且有折叠目标的会话仍计入请求或目标的数量和状态汇总，展开后可查看（需求 6.2，场景 B5，任务 5.1、9.1）。

**`PluginWorkNeedsMeItem`：** `key`（`plugin_work:<id>`）、`source: "plugin_work"`、`zone`（`exception`、`blocked`、`review`）、`state`、`attention`、`title`、`reason`（摘要）、`since`、`plugin`、`account`、`workspaceId`、`workspaceName`、`origin`、`botId`、`revision`（确认操作用）。

**`PluginWorkSyncStatus`：** `plugin`、`account`、`syncedAt`、`stale`（§3.5.2 规则 2 是否成立）、`webhook`（该连接是否配置了 Webhook 密钥，用于提示"仅轮询模式"）。

DSH-WEB 的会话地址：列表和 Webhook 都不提供会话的打开地址，本规格不显示"在 DSH-WEB 打开"按钮（原设计中的 `url` 字段取消）。

**接口：**

- `GET /api/activity`、`GET /api/needs-me`：返回上述字段；读取时若镜像距 `workSyncedAt` 超过 `pluginWork.readRefreshSeconds`，异步请求一次限时刷新（不阻塞，不重复排队）。只读本地镜像（非功能需求 1.2）。
- `POST /api/plugin-work/:id/acknowledge`：请求体 `{ "revision": <整数> }`。仅所有者。`revision` 等于当前修订则写 `ackedRevision` 并返回 200；不相等返回 409 `revision_changed`，客户端重新读取。重复确认幂等。不对 DSH-WEB 发出任何调用（需求 4.8）。
- `GET /api/plugin-work?requestRunId=&outcomeId=`：返回折叠在某个请求或目标下的会话列表，供展开详情；仅所有者。
- 实时事件主题 `plugin_work.changed`（在 `packages/contracts/src/event-protocol.ts` 导出 `PLUGIN_WORK_CHANGED_TOPIC`）：做法同 `GROUP_TASK_CHANGED_TOPIC`（`channel.group_tasks.changed`），载荷只含连接 ID；须加入 `packages/client-core/src/sync.ts` 的 `shouldRefreshForEvent` 忽略列表（避免触发全量聊天快照重载），并在 `apps/desktop/src/renderer/lib/outcome-events.ts` 触发 `notifyList(false)` 刷新仪表盘。
- 以上除 Webhook 接收外，所有路由只经所有者认证提供，不进入任何 Bot 工具（需求 10.1）。

### 3.8 通知

覆盖需求：7、5.6

**触发**：同步成功或接受 Webhook 后由 `PluginWorkNotifier` 评估（§2.3.6）。策略 `pluginWork.notifyEnabled` 默认关闭。

**渠道规则**（`ChannelNotification` 要求 `channelId` 与 `botId`）：

| 归属 | 落点 |
| --- | --- |
| `bot` | 发起运行（`runId`）所在的渠道和 Bot；该运行没有渠道时不推送 |
| `external` | 不推送（所有者已确认：本阶段外部会话只显示在视图里，以后要推送再单独规划落点） |

**通知事实：**

- `ChannelNotification.kind = "plugin_work"`，事实键 `plugin_work:<connectionId>:<批次摘要>`；批次摘要由本批各会话的 `externalId:revision` 排序后取哈希。同一批重放得到同一个键，`skipDuplicates` 保证至多一条。
- 载荷：`schemaVersion`、`kind`、`category: "action"`、`factKey`、`notificationSequence`、`botId`、`channelId`、`count`、`items[]`（`id`、`state`、`attention`）、受限长度的标题列表。
- **文字**：固定模板，例如"DSH-WEB 有 N 个会话需要你处理"，附最多几个标题（受限长度）；不含摘要原文（需求 7.7）。
- 推送载荷类型要并入 `packages/messaging` 与 `packages/contracts/src/notification-content.ts` 现有的联合类型，`plugin-notifications/render.ts` 增加这一类的渲染；**同时在 `packages/messaging/src/notification-delivery.ts` 的 `notificationFactIsCurrent` 中新增 `"plugin_work"` 分支**（校验 `ChannelNotification.revoked`、`lastReadNotificationSequence` 与 `mutedThroughNotificationSequence`），确保推送与钉钉/飞书分派器均能正确判断可投递性。

**按修订去重**：同事务内写行的 `notifiedRevision`；会话修订前进（状态再次变化）才可能再次通知。重启后从数据库继续，不会重复（非功能需求 2.1）。

**撤销**：同步后找出 `notifiedFactKey` 非空、但按 §3.5.2 已不再需要关注的行：

1. 该事实下仍有需要关注的行时，保留通知；
2. 全部清除且通知未读（`sequence` 大于 `ChannelReadState.lastReadNotificationSequence`）时，`ChannelNotification.revoked = true`，并**同时取消 `topic = "push.notification"` 和 `topic = "plugin.notification"`（钉钉/飞书）** 中尚未发出的 `outboxDelivery`（按 `payload.factKey` 匹配）；
3. 已读的通知不改动。

### 3.9 策略设置

覆盖需求：3.2、4.3、4.4、5.2、5.3、5.4、6.5、7.1、7.4

`TaskPolicyGroup` 增加 `"pluginWork"`，`TASK_POLICY_FIELDS` 增加下列键（业务代码只通过 `resolveTaskPolicy` 读取）：

| 键 | 类型 | 单位 | 范围 | 初始值 | 含义 |
| --- | --- | --- | --- | --- | --- |
| `pluginWork.staleAfterMinutes` | integer | minutes | 1–1440 | 5 | 连接多久没成功同步就视为状态未知；实际取它与 2 倍同步间隔的较大者 |
| `pluginWork.attentionSyncSeconds` | integer | seconds | 5–3600 | 20 | 连接上有需关注会话时的同步间隔 |
| `pluginWork.readRefreshSeconds` | integer | seconds | 5–3600 | 30 | 读取时镜像超过这么久未同步就触发后台刷新 |
| `pluginWork.completedReviewHours` | integer | hours | 1–720 | 24 | 外部会话完成、被中断后在"待查看"停留多久 |
| `pluginWork.interruptedZone` | enum | — | `ignore`、`review`、`exception` | `review` | 外部会话被中断时显示在哪里 |
| `pluginWork.botHandoffMinutes` | integer | minutes | 0–1440 | 10 | Bot 发起且已订阅的会话，需关注状态先交给 Bot 的时间；0 表示不交接 |
| `pluginWork.notifyEnabled` | boolean | — | — | false | 是否推送 |
| `pluginWork.notifyConfirmSeconds` | integer | seconds | 0–3600 | 90 | 首次看到需关注状态后，过多久仍未处理才通知 |

初始值是集中定义的试用默认值，不是代码逻辑（同 Spec 004.10 §2.6）。桌面端"目标管理"设置页新增"DSH-WEB 会话"一节，按元数据渲染这几项。

### 3.10 桌面端

覆盖需求：3、4、5、11.8

- `apps/desktop/src/renderer/client/outcome-api.ts`：新增类型和 `acknowledgePluginWork`；`needsMe`、`activity` 返回新增字段；字段不存在视为服务端不支持，不显示会话区域（需求 9.4）。
- `dashboard-state.ts`：`QueueEntry` 增加 `{ kind: "plugin_work"; key; item }`；`needsMeQueue` 按以下全队列顺序混排并按键去重：逾期待办 → 异常区（请求 `exception` 与 `plugin_work` `exception`）→ 阻塞区（收件箱步骤、请求 `blocked` 与 `plugin_work` `blocked` 按 `since` 交错）→ 非逾期待办（今日/跟进/建议）→ **`plugin_work` `review`（待查看，排在全队列最末）**。
- "需要我"行：来源标签"DSH-WEB · 工作区名"；原因类别标签（问题、权限、出错、中断、完成）；摘要按纯文本显示并标注"来自 DSH-WEB"；按钮"确认已处理"。被中断的只写"会话已被中断"，不写原因。
- 活动区：外部会话按"DSH-WEB · 工作区名"分组，不再放进某个 Bot 分组（`groupActivityByBot` 增加按来源分组的分支，沿用群任务无 Bot 的先例）；请求卡片在 `foldedWork` 非空时、目标卡片在 `outcomeFoldedWork[outcomeId]` 非空时显示一行汇总（"含 2 个 DSH-WEB 会话：1 个进行中、1 个等待回答"），可展开。
- 同步状态：`pluginWorkSync` 里 `stale` 为真时，活动分组标题旁显示"状态未知，最后同步 N 分钟前"，"需要我"区顶部显示一行非打断的提示"DSH-WEB 同步中断"；`webhook` 为假时提示"未配置 Webhook，只能看到进行中和提问"。
- 账号设置页：在插件账号设置（`plugin-settings-detail.tsx`、`plugins/plugin-accounts.tsx`）里显示该连接的 Webhook 接收地址（可复制，由服务设置里的接收服务地址加固定路径得到）、配置步骤、"Webhook 密钥"输入框、"不跟踪的工作区"输入框，以及"最近一次收到 Webhook：N 分钟前"；服务地址未设置时提示先到 Settings > Server 填写，并提供跳转入口。
- Settings > Server：新增"Webhook 接收服务地址"输入框，做法同"Public webhook URL"（`automation-webhook-url.tsx`），保存即生效；`http` 配公网主机时显示不阻塞的提示。
- 策略文案：`apps/desktop/src/renderer/components/outcomego/settings/goal-policy-copy.ts` 对 `TaskPolicyKey` 有穷尽 `switch`，新增 `pluginWork.*` 策略键时需同步补齐文案以保持类型检查通过。
- 刷新：在 `apps/desktop/src/renderer/lib/outcome-events.ts` 监听 `PLUGIN_WORK_CHANGED_TOPIC` 后调用 `notifyList(false)` 重新读取；不轮询。
- 文案进入现有 i18n 目录；动画和减少动态效果偏好沿用活动区。

### 3.11 技能与插件文档

覆盖需求：8.3、9、11.8

- `packages/plugins/dsh-web/skills/dsh-web/SKILL.md` 新增"与活动视图的关系"一节：OutcomeGo 会自动跟踪 DSH 里未隐藏的工作区的会话；Bot 创建的会话会折叠在当前请求下；不要为同一个 DSH-WEB 会话另建目标或待办；汇报进展用请求进展；订阅事件后收到唤醒时，先判断是否需要升级给所有者，不需要则不要向所有者重复发消息。同时修正"订阅会话事件"一节：事件来自 DSH-WEB 的 Webhook，不再写"约每 60 秒拉取 `session_events`"。
- `README.md`：补充 Webhook 配置步骤（在 DSH-WEB 创建目的地、勾选的 4 个事件、复制密钥）、纯轮询模式的表现、同步中断时的表现。`events` 声明保留（`session_events` 不存在时每 15 分钟静默探测一次，无副作用）。
- `docs/` 下补充 Webhook 配置指南和 DSH-WEB 现状核实记录（本设计 §1.5 的可交付版本）。

## 4. 数据与状态模型

### 4.1 数据关系

- `PluginConnection` 1 — N `PluginWorkItem`（级联删除）
- `PluginWorkItem.botId`、`runId`、`outcomeId` 为弱引用：目标行删除后置空，视图按"孤立会话"处理
- 订阅关系不存储：`botSubscribed` 在读取时由该 Bot 启用的 `plugin` 触发器 routine 与会话的资源标识、`actorLabel` 匹配得出
- 通知事实仍在 `ChannelNotification`；行上只记录 `notifiedRevision` 与 `notifiedFactKey`
- Webhook 去重记录在 `idempotencyRecord`（作用域 `plugin-work-webhook`），到期自动清理

### 4.2 镜像行的状态流转

| 状态 | 含义 | 进入条件 | 退出条件 |
| --- | --- | --- | --- |
| 在册 | `goneAt` 为空，随观察更新 | 列表或边沿首次出现，或重新出现 | 一次成功同步里不再出现 |
| 已消失 | `goneAt` 非空 | 成功同步不再包含该会话 | 重新出现，或超过清理时长被删除 |
| 修订更新 | `revision`、`stateSince` 改变 | 归约结果与已存 `(state, attention, attentionRef)` 不同 | 下一次修订变化 |
| 已确认 | `ackedRevision = revision` | 所有者确认 | 修订前进 |
| 已通知 | `notifiedRevision = revision` | 通知事务提交 | 修订前进 |

同步失败不改变任何行；只有连接的 `workSyncedAt` 不再前进，由 §3.5.2 规则 2 在读取时体现。

## 5. 错误处理

### 5.1 错误类型

- 列表调用超时、MCP 错误结果、结果不可解析、缺少 `sessions` 列表
- 单个会话不合法：缺少必填路径、字符串超限
- Webhook：签名无效、时间戳过期、请求体过大、JSON 不合法、事件类型未映射、重复事件
- 服务端没有列表工具或问题查询工具
- 归属评估时调用记录结果无法解析
- 通知事务失败

### 5.2 处理策略

1. 列表失败：保留镜像，只写日志，同一连接 10 分钟内最多记一次；下个周期重试；读取时按 §3.5.2 规则 2 降级。
2. 单个会话不合法：丢弃并警告，其余继续。
3. 服务端没有列表工具：下次检查推迟 15 分钟，每个连接每个进程只记一条提示，不报错、不改变连接状态。没有问题查询工具：只丢失提问的核对与自愈，其余照常。
4. Webhook 签名无效、过期、未映射：按 §3.3 的状态码拒绝或忽略，不保存、不告知细节。
5. 创建调用结果无法解析：该条记录不参与匹配，会话按 `external` 处理，不影响其他会话。
6. 通知事务失败：不写 `notifiedRevision`，下个周期重试；事实键保证不会产生重复通知。
7. 连接被撤销或插件被卸载：停止同步，Webhook 返回 404；连接删除时镜像随之删除。

## 6. 正确性属性

### 6.1 属性 1：待处理状态必须可被证伪

*对于任何* 处于 `waiting_owner` 的会话，它留在"需要我"的前提是最近一次成功同步仍确认它未被处理；Webhook 的到达与否不能单独让它存在或消失。

**验证需求：** 2.4、2.5、2.6、5.7

### 6.2 属性 2：过期不显示

*对于任何* 超过阈值未成功同步的连接，它的会话不出现在"需要我"，活动项显示"状态未知"。

**验证需求：** 5.4

### 6.3 属性 3：一件事只出现一次

*对于任何* `bot` 归属的会话，不会同时作为独立活动项、和所属请求的"需要我"条目出现；同一镜像行在一次响应中至多出现一次。

**验证需求：** 6.2、3.4

### 6.4 属性 4：同一修订至多通知一次

*对于任何* 会话和修订，包括服务重启、并发进程、同步重试、Webhook 重放的情况，至多产生一条通知事实。

**验证需求：** 7.3、11.3、非功能需求 2.1

### 6.5 属性 5：确认窗口内不通知

*对于任何* 首次看到不足 `pluginWork.notifyConfirmSeconds` 的需关注状态，或仍在交接窗口、归属未定的会话，不产生通知。

**验证需求：** 7.4、7.5、6.6

### 6.6 属性 6：确认不写远端

*对于任何* "确认已处理"操作，宿主不向 DSH-WEB 发出任何工具调用。

**验证需求：** 4.8

### 6.7 属性 7：归属只依据本地记录

*对于任何* 会话，`origin` 的判定只依赖 OutcomeGo 的调用记录；DSH-WEB 返回的 `agentId` 改变不会改变归属。

**验证需求：** 6.1

### 6.8 属性 8：未验签不进业务

*对于任何* Webhook 请求，签名或时间戳校验未通过时，不读取载荷字段、不写任何表、不触发任何 routine。

**验证需求：** 11.1、11.2、10.5

### 6.9 属性 9：中断不推送、不问责

*对于任何* `interrupted` 会话，不产生推送，界面不声称中断的发起方。

**验证需求：** 4.4、4.5、7.2

## 7. 测试策略

### 7.1 单元测试

- `plugin-sdk`：`workTracking` 清单校验（路径与工具名的长度、`excludeConfigKey`/`secretConfigKey` 必须引用 `setup.fields`、`secretConfigKey` 必须是 secret、未知键被拒绝、间隔范围、事件表上限）
- `contracts`：`reducePluginWork` 逐行覆盖 R1–R8、R5'、R5b、R5w（含边沿乱序、重复、丢失后自愈、基线即时采样）；`derivePluginWorkDisplay` 逐行覆盖 §3.5.2 的 16 条规则及其顺序；`ZONE_RANK` 与 `compareNeedsMe`；策略键的校验与默认值
- `apps/server`：映射取值（点路径、数组下标、缺失）、列表项过滤（子代理、空白、范围外）、Webhook 验签（正确、篡改、过期、缺头、错误密钥、常量时间比较）、签名方案、范围解析、归属匹配（`idPath` 取值、最近 200 条、运行中创建调用）、订阅匹配函数（只比较插件、资源、触发方）、通知批次摘要的稳定性

### 7.2 集成测试

`apps/server/test/plugin/` 下新增，需要数据库，用 `bash scripts/test-db.sh <路径>` 运行；使用模拟 DSH-WEB MCP 服务（参考 `dsh-web.integration.test.ts`）和真实格式的 Webhook 请求（用 §1.5 F1 的签名方案生成）：

- 同步：范围跟随 `workspace_list`，排除列表生效；子代理和空白会话不进镜像；会话消失、重现
- Webhook：验签通过与失败、重放去重、范围外丢弃、未映射事件忽略、落库失败返回 503、同时唤醒订阅的 routine 且不重复
- 场景 1：提问 Webhook → "需要我"出现 → 模拟所有者在 DSH-WEB 回答（问题核对不再返回）→ 下一次同步后消失；Webhook 丢失时由问题核对自愈；权限等待在后续活动后清除；同步中断超阈值后条目退出，恢复后回来
- 场景 2：Bot 通过插件创建会话 → 归属为 `bot` 且折叠；请求结束后变为孤立会话；Bot 已订阅时交接窗口内不出现，窗口后出现；所属请求已在"需要我"时被合并
- 中断：Agent 发起回合被中断（`SESSION_ABORTED`）→ `interrupted`，按策略显示，不推送；所有者自己中断（无 Webhook）→ 两次空闲后 `ended`
- 通知：默认关闭不发；确认窗口前不发、后发；同一修订不重复（含重启）；多会话合并；状态清除后撤销未读通知、不动已读通知
- 路由：新增字段只对所有者可见；确认接口的 200、409、幂等、不调用远端

### 7.3 回归测试

- Spec 005.4：`apps/server/test/plugin-events.integration.test.ts`、`packages/messaging` 的事件与触发器测试
- `activity-service.test.ts`、`activity-service.integration.test.ts`、`activity-routes.test.ts`、`packages/contracts/test/needs-me.test.ts`
- `dsh-web.integration.test.ts`、`packages/plugins/test/dsh-web.test.ts`（插件版本、字段、22 个 Bot 工具不变）
- `packages/contracts/test/main-parser-parity.test.ts`
- 现有入站 Webhook 测试（`automation-webhooks` 的签名与路由），确认新增路由不影响它们
- 桌面端：`outcome-dashboard-needs-me.test.tsx`、`outcome-dashboard-state.test.ts`；DingTalk 与飞书通知渲染（联合类型扩展后）

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| 需求 1 | §3.1、§3.2、§2.3.1 | 范围解析单测；集成测试"范围跟随""排除列表" |
| 需求 2 | §2.3.1、§3.2、§3.4、§3.5.1 | 归约单测 R1–R8；同步、自愈、`ended`、失败、静默重试集成测试 |
| 需求 3 | §3.5.2、§3.7、§3.10 | 推导单测；活动路由测试；桌面端组件测试 |
| 需求 4 | §3.5.2、§3.7、§3.9、§3.10 | 推导单测；"需要我"与中断集成测试；确认接口测试 |
| 需求 5 | §2.3.4、§3.5.2、§3.8、§3.9 | 场景 1 集成测试；同步中断测试；撤销通知测试 |
| 需求 6 | §2.3.3、§2.3.5、§3.6 | 归属单测；场景 2 集成测试 |
| 需求 7 | §2.3.6、§3.8、§3.9 | 通知集成测试；策略单测 |
| 需求 8 | §2.3.2、§3.3、§3.11 | Webhook 同时唤醒 routine 的集成测试；005.4 回归；技能文档检查 |
| 需求 9 | §3.1、§3.7、§3.10 | 纯轮询模式测试；缺失工具测试；旧客户端字段兼容测试；插件升级测试 |
| 需求 10 | §3.3、§3.7、§3.10 | 路由权限测试；纯文本渲染测试；`nextActions` 不转发测试；日志与镜像不含凭据的检查 |
| 需求 11 | §2.3.2、§3.3、§3.10 | Webhook 单测与集成测试；设置页接收地址展示测试 |
| 非功能需求 1 | §2.3.1、§3.3、§3.7 | 页数与调用数上限测试；读取路径不触发同步等待的测试 |
| 非功能需求 2 | §3.8、§4.2 | 重启与并发测试 |
| 非功能需求 3 | §1.3、§3.9 | 代码审查检查"无专有分支、无数值字面量" |

## 8. 风险与待确认项

### 8.1 风险

- **权限等待的清除是启发式，且只能在回合边界清除**：DSH 没有原生权限的查询工具（F10），`updatedAt` 又是回合开始时间（F14），批准发生在回合中途时宿主发现不了，提示会残留到回合结束。DSH-WEB 配套改动（任务 0.4）只覆盖了提问；批准等待在 DSH 本体没有可查询的待处理接口，无法在 DSH-WEB 侧补上。缓解：这是已知局限，写进设置页说明；权限项只在启用了批准提示的会话里才会出现（F17）。
- **Webhook 不保证送达**：接收端停机超过约 7 秒即丢事件（F5）。缓解：提问由问题核对自愈；完成和出错丢失时显示为 `ended`（无摘要，不进"需要我"）。
- **被中断识别不全**：所有者在界面里自己发起的回合被中断时没有 Webhook（F6），只能表现为 `ended`；Agent 发起的回合被中断时表现为 `interrupted`，无法区分是所有者还是系统（F11）。
- **完成事件每回合一次**：`session.completed` 对每个回合结束都发，所有者在 DSH-WEB 里连续对话时，同一会话的"待查看"会随新回合反复刷新。缓解：同一会话只占一行；新回合开始即被取代（R5'）；"待查看"是最后一区且不推送。
- **运行中的会话翻页**：`session_list` 按最近活动倒序、最大 `limit = 100`；本实例 70 个会话一页取完（F13）。会话数超过一页时翻有限页，更靠后的运行中会话可能翻不到，Webhook 边沿不依赖列表。
- **DSH-WEB 版本差异**（已消除）：本机源码与所有者安装的同为 v0.2.3-beta.7（F19），源码结论即安装版本的行为。DSH-WEB 日后升级仍可能改变行为，任务 9.3 联调时复核一次。
- **隐藏的工作区仍会被跟踪**：旧版 DSH-WEB（v0.2.3-beta.7）的 `workspace_list`、`session_list`、Webhook 都不区分隐藏（F12、F13、F20）。缓解：DSH-WEB 配套改动（任务 0.4）已合入 `main` 并随 `v0.2.3-beta.8` 发布，让 `workspace_list` 带 `hidden`，清单声明 `hiddenWhen` 后自动跟随；未升级的旧版 DSH-WEB 仍由账号级排除列表兜底。
- **竞态：Webhook 先于列表**（F15）：已由 R5'、R5b 和提前同步延后覆盖，任务 1.2 要有专门用例。
- **提问的阻塞模式兼容（2026-12-06 核实并已在 `dsh-codingns` 修复）**：DSH `0.2.3-alpha.4` 内置预设中 `@deepseek-ai/dsh-tool-ask-user` 默认运行在阻塞 `legacy` 模式，不写入 `@deepseek-ai/dsh-user-questions` 的 `userQuestions.active` 投影（仅追踪 `mode: timed`），且 `user-questions/request` 通过带作用域的 Cordis `waterfall` 派发。已在 `dsh-codingns` 侧新增 `live-questions.ts`（通过 `{ global: true, prepend: true }` 观测并透传 `next()`，兼容阻塞与定时双模式、跳过 `approval` 意图与子代理）并修复 `webhook-events.ts` / `lan-access-dsh.ts` 的 `waterfall` 订阅；重启 `dsh-stage0` 后已在 `TEST` 工作区实测打通 A2（提问进入阻塞区、同步不误清）与 A4（回合中途 R7 清除与完成切换）。未包含该修复的旧版 `dsh-codingns`（`v0.2.3-beta.8` 及以前）在默认阻塞预设下仍无法上报提问。
- **联调工作区与剩余实测项**：`dsh-stage0` 恢复并完成 3 处联调修复后，已完成 `TEST` 工作区下 A（含 A2 / A4 / A10 / A12 / A15）、B、C 类可编程场景以及 F8 子代理过滤与 F9 提问生命周期的真机实测；剩余 D1 / D2 界面主动中断与源码版桌面端视觉核对记录在 [联调记录](docs/20261206-联调记录.md)。
- **接收地址的可达性**：DSH-WEB 所在机器必须能访问到所有者填写的接收服务地址。OutcomeGo 单方无法验证可达性，只能通过测试事件和"最近一次收到 Webhook"间接确认。现有的路由级 Webhook 设置只接受 HTTPS 公网地址，所以本规格另设可自由设置的接收服务地址（§3.3），地址和端口不写死。
- **公网暴露面**：接收地址在预认证路径上。缓解：验签先于一切、请求体上限、不存在的连接统一 404、响应不回显内容；局域网部署时不需要对公网开放。
- **Webhook 与未来的 `session_events` 重复**：两者的事件标识不同，若将来 `session_events` 上线且与 Webhook 同时启用，同一事件可能唤醒 routine 两次。缓解：在 `PluginEventPoller` 中跳过已配置 `workTracking.webhook.secretConfigKey` 的连接（任务 3.2）。
- **推送联合类型改动**：新增通知类型会触及 `messaging`、`contracts` 与插件通知渲染（钉钉、飞书等）。缓解：回归测试覆盖渲染；渠道不确定的外部会话本阶段不推送。
- **移动端不显示**：现有移动端只展示"需要我"里的待办。已开启推送时手机仍会收到 Bot 发起会话的通知，但没有对应的列表。
- **远端 computer 同步**：技能文档（`packages/plugins`）和契约（`packages/contracts`）的改动，要同步到远端 computer 并重建才对 Bot 生效；该操作会打断远端正在运行的 Bot 任务，必须先征得所有者同意（见 `AGENTS.md`）。

### 8.2 待确认项

已由所有者确认（2026-12-04、2026-12-06）：

- [x] 活动工作区 = DSH 中未隐藏的工作区，自动跟踪，不手工填写（见需求 1）
- [x] 外部会话的完成放进最后一区"待查看"，不推送，可确认；Bot 发起的完成不进，由 Bot 汇报
- [x] 被中断的默认显示位置：默认 `review`（"待查看"，不推送），先试用，之后按实际使用再调整；策略 `pluginWork.interruptedZone` 可改为 `ignore` 或 `exception`
- [x] 外部会话本阶段不推送，只显示在视图里；以后若要推送再单独规划落点（候选：账号设置里增加"通知 Bot"，或走现有的钉钉、飞书通知订阅）
- [x] Webhook 接收服务地址由所有者在服务设置里自由设置，地址和端口不写死（§3.3）；规格不预设 OutcomeGo 的局域网地址
- [x] **Bot 发起会话的 `permission_requested`（2026-12-06 确认）**：MCP 创建的会话禁用批准提示并自动拒绝（F17），`origin = bot` 且 `attention = permission` 的状态直接忽略，不进"需要我"、不推送（§3.5.2 规则 12）
- [x] **孤立 Bot 会话规则（2026-12-06 确认）**：请求结束后仍在运行的 `bot` 会话继续沿用 `bot` 规则（允许通知、走交接窗口、完成不进"待查看"，§3.6），同步修正场景矩阵 B10
- [x] **“待查看（`review`）”区在桌面端队列的位置（2026-12-06 确认）**：排在“今日待办 / 建议待办”之后（全队列最末，§3.10）

核实与待确认（已全部有结论）：

- [x] **`workspace_list` 是否已排除隐藏的工作区**（F12）：2026-12-05 实测 v0.2.3-beta.7 **没有排除**。结论：清单的范围块增加可选的隐藏标记 `hiddenWhen`，旧版用账号级排除列表兜底，DSH-WEB 已发版补齐（见下一项）
- [x] **DSH-WEB 配套改动**（任务 0.4，已合入并发布）：已合入 `CodingNS/data/dsh-codingns` 的 `main`（提交 `2e4dfa52`）并随 `v0.2.3-beta.8`（`a2e10a8a`）发布：(a) `workspace_list` 在读得到设置时每项带 `hidden`；(b) `session_list` 对运行中且有未回答问题的会话带 `waiting: true`、`waitingReason: "question"`。待批准请求的等待标记没有做，原因见 §8.1
- [x] **映射语言的取舍**：采用清单里的声明式映射（本设计）；DSH-WEB 配套改动只增加两个可选字段，不引入统一的会话快照工具
- [x] **`PluginInvocation.result` 的存储形态**（任务 0.2 已核实）：列为 `Json?`；MCP 返回（`structuredContent` 或 JSON 文本）的解析从 `apps/server/src/services/plugin/events.ts`（约第 51 行 `parsePollResult`）拆出通用解包函数（`parsePollResult` 本身强校验 `body.events` 数组，不可直接调用），`createdBy.idPath = "sessionId"`（实测 `session_create` 返回顶层带 `sessionId`）
- [x] **请求根解析**（任务 0.2 已核实）：沿用现有做法 `payload.taskContextRunId ?? run.id`（`startup-recovery.ts`）：先取创建调用所在运行的收件箱事件载荷里的 `taskContextRunId`，没有则该运行本身就是根
- [x] **预认证路由的接入位置**（任务 0.2 已核实）：`apps/server/src/main.ts` 里 `/api/automation-hooks/:id` 在登录校验之前处理，新路由 `/api/plugin-webhooks/:connectionId` 放在它旁边，不经会话认证
- [x] **订阅匹配函数**（任务 0.2 已核实）：`packages/messaging/src/automation-events.ts` 已有 `matchesAutomationEvent`；另加一个只比较插件、资源、触发方的函数，不改它的行为
