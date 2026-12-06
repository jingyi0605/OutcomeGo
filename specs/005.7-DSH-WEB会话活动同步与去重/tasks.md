# 任务清单 - DSH-WEB 会话活动同步与去重（人话版）

状态：Completed（2026-12-06 全部阶段任务已收口为 DONE，详见 `docs/20261206-验收结果.md` 与 `docs/20261206-联调记录.md`）

## 这份文档是干什么的

让人快速知道：先做什么、后做什么、每一步改什么、做完后怎么判断真的完成了。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住
- `IN_REVIEW`：已经有结果，等复核
- `DONE`：已经完成，并且已经回写状态
- `CANCELLED`：取消，不做了，但要写原因

规则：只有 `状态：DONE` 的任务才能勾选成 `[x]`；每做完一个任务，必须立刻更新这里。

## 实施顺序提示

- 阶段 0 先做：设计里有几处只读源码得出的结论（权限等待的清除、`workspace_list` 是否排除隐藏工作区、Webhook 的真实投递），必须用真实 DSH-WEB 复核，再决定推导规则。
- 阶段 1 的两个任务可以并行；阶段 2、3 依赖阶段 1；阶段 4 依赖 2.1；阶段 5 依赖阶段 2 至 4；阶段 6 依赖阶段 5；阶段 7 依赖 5.3；阶段 8 可在阶段 3 之后并行；阶段 9（验收）最后做。
- OutcomeGo 端不要求改 DSH-WEB 后端；任务 0.4 的 DSH-WEB 配套改动已合入 `main` 并随 `v0.2.3-beta.8` 发布，接入旧版 DSH-WEB 时自动按降级方案运行（排除列表、权限等待保留到回合结束）。
- 数据库测试一律用 `bash scripts/test-db.sh <测试路径>`，不要把测试库指向调试库（见 `AGENTS.md`）。

---

## 阶段 0：复核与确认

- [x] 0.1 用真实 DSH-WEB 复核源码结论
  - 状态：DONE（2026-12-05 已现场实测 20 条，结果见 `docs/20261205-DSH-WEB现状核实记录.md`；2026-12-06 9.3 联调补齐 F8 子代理过滤与 F9 提问完整生命周期现场证据，F6 界面主动中断已有源码依据与自动化矩阵覆盖，所有者确认收口）
  - 这一步到底做什么：在所有者的 DSH-WEB（v0.2.3-beta.7）上，对照 `design.md` §1.5 的 F1–F12 逐条实测，重点是：(a) Webhook 创建、签名、事件和载荷是否与源码一致；(b) `workspace_list` 是否不含已隐藏的工作区；(c) 权限等待期间 `session_list` 的最近活动时间是否不变、批准后是否推进；(d) 所有者在界面里中断自己发起的回合是否确实没有 Webhook，Agent 发起的回合被中断是否发 `SESSION_ABORTED`；(e) 子代理会话是否在 `session_list` 里带 `origin = subagent`。用临时接收端抓取 Webhook，不动 OutcomeGo。
  - 做完你能看到什么：一份实测记录，F1–F12 每条标注"一致 / 不一致 / 未能验证"，并据此回写 `design.md` §3.5.1、§8.1、§8.2。
  - 先依赖什么：无
  - 开始前先看：`design.md` §1.5、§3.5.1、§8.1；Codingns4DSH 公开仓库的 `src/host/workspace-mcp/`
  - 主要改哪里：`docs/20261205-DSH-WEB现状核实记录.md`（已创建）；`design.md`（只回写结论）
  - 这一步先不做什么：不写宿主代码；不使用 OutcomeGo 里保存的 API Key，API Key 由所有者在 DSH-WEB 里另行生成或直接操作
  - 怎么算完成：
    1. F1–F12 各有结论
    2. 权限清除的启发式有明确结论（成立、不成立，或需改规则）
    3. `workspace_list` 是否含隐藏工作区有明确结论
  - 怎么验证：评审实测记录；对照 `design.md` 无遗留冲突
  - 对应需求：需求 1、2、4、11
  - 对应设计：§1.5、§3.5.1、§8

- [x] 0.2 核实宿主侧三个未确认点
  - 状态：DONE（2026-12-05，四条结论已写回 `design.md` §8.2）
  - 这一步到底做什么：核实 (a) `PluginInvocation.result` 的存储形态（MCP `content` 文本还是 `structuredContent`），决定 `createdBy.idPath` 怎么取值；(b) 折叠到请求根时复用活动视图哪一段解析（`taskContextRunId` 在唤醒事件载荷里，不在 `Run` 上）；(c) `apps/server/src/main.ts` 里 `receiveAutomationWebhook` 的接入位置，确认新增预认证路由不经会话认证和限流；(d) 现有 routine 触发器匹配函数能否复用为"只比较插件、资源、触发方"。
  - 做完你能看到什么：四条结论写入 `design.md` §8.2 并勾掉对应待确认项，必要时修订 §2.3.2、§2.3.3。
  - 先依赖什么：无
  - 开始前先看：`apps/server/src/services/plugin/invocations.ts`、`packages/messaging/src/task-progress.ts`、`packages/messaging/src/automation-events.ts`、`apps/server/src/main.ts`
  - 主要改哪里：`design.md`（只回写结论）
  - 这一步先不做什么：不写实现代码
  - 怎么算完成：四个核实点各有结论，设计里的相关描述与结论一致
  - 怎么验证：评审 `design.md` 的变更；对照源码位置逐条检查
  - 对应需求：需求 6、11
  - 对应设计：§2.3.2、§2.3.3、§8.2

- [x] 0.3 与所有者确认待确认项
  - 状态：DONE（2026-12-05）
  - 这一步到底做什么：所有者已于 2026-12-04 确认：被中断默认进"待查看"（先试用）、外部会话本阶段不推送、接收服务地址在服务设置里自由设置；2026-12-05 又确认：规划可以提交并开始实现、DSH-WEB 配套改动同时开始；映射语言采用清单里的声明式映射。均已回写 `design.md` §8.2。被中断的默认位置先试用，联调后复核。
  - 做完你能看到什么：各项有结论，`requirements.md`、`design.md` 按结论修订，状态改为 Approved。
  - 先依赖什么：0.1
  - 开始前先看：`design.md` §8.2
  - 主要改哪里：`requirements.md`、`design.md`、`README.md`
  - 这一步先不做什么：不开始实现
  - 怎么算完成：§8.2 的待确认项已勾选并写明结论
  - 怎么验证：评审三份文档的修订记录
  - 对应需求：需求 1、4、7、11
  - 对应设计：§3.3、§3.8、§8.2

- [x] 0.4 DSH-WEB 配套改动
  - 状态：DONE（2026-12-06 核实：已合入 `CodingNS/data/dsh-codingns` 的 `main` 提交 `2e4dfa52`，并随 `v0.2.3-beta.8` 提交 `a2e10a8a` 发布；只做了 `hidden` 和提问的 `waiting`，批准等待没有做）
  - 这一步到底做什么：在 Codingns4DSH（所有者自己的项目，本机源码在 `CodingNS/data/dsh-codingns`）里做两处小改动：(a) `workspace_list` 在读得到设置时每项增加 `hidden`，值取自设置 `workspaceSessionEnhancement.hiddenWorkspaceIds`；(b) `session_list` 对运行中且有未回答问题的会话增加 `waiting: true`、`waitingReason: "question"`。待批准请求没有标记（DSH 本体没有可查询的待处理接口）。OutcomeGo 端不依赖它们：清单里的 `scope.hiddenWhen`、`list.waitingWhen` 缺省时按降级方案运行。
  - 做完你能看到什么：被隐藏的工作区自动不被跟踪，不用手工维护排除列表；提问等待在回答后能被下一次同步清掉；批准等待仍按启发式在回合边界清除（已知局限，DSH 本体没有可查询的待批准接口）。
  - 先依赖什么：0.1
  - 开始前先看：`docs/20261205-DSH-WEB现状核实记录.md` 的 V9、V11、V16；`design.md` F12、§3.5.1 的说明、§8.2
  - 主要改哪里：`CodingNS/data/dsh-codingns/src/host/workspace-mcp/tools.ts`（`listWorkspaces`、`listSessions`）及其测试和 SKILL 文档；发版走 `dsh-codingns-release` 技能
  - 这一步先不做什么：不改 Webhook 的事件类型和签名；不在 OutcomeGo 仓库里写任何 DSH-WEB 专有逻辑
  - 怎么算完成：
    1. `workspace_list` 对被隐藏的工作区返回 `hidden: true`，其余为 `false`
    2. `session_list` 在运行中的会话有未回答问题时给出等待标记，回答后消失；待批准请求不标记
    3. 旧版本客户端（不认识新字段）不受影响
  - 怎么验证：Codingns4DSH 仓库自己的测试；在所有者的实例上对照界面和设置核对
  - 对应需求：需求 1、2
  - 对应设计：§3.1、§3.5.1、§8.2

---

## 阶段 1：清单与共享契约

- [x] 1.1 清单支持 `workTracking`
  - 状态：DONE（SDK 清单测试 24 项通过，类型检查通过）
  - 这一步到底做什么：在插件 SDK 里增加 `PluginWorkTracking` 类型和清单校验：范围、列表、问题核对、创建记录、Webhook（签名方案、事件表）。映射语言只支持点路径和全等判断，未知键一律拒绝。范围块支持可选的隐藏标记 `hiddenWhen`，列表块支持可选的等待状态标记 `waitingWhen`，旧版 DSH-WEB 没有这两个字段时按缺省处理；`dsh-web` 插件清单声明它们（任务 8.1）。
  - 做完你能看到什么：声明了 `workTracking` 的清单通过校验；引用不存在的 `setup.fields`、`secretConfigKey` 指向非 secret 字段、路径过长、未知键，都被拒绝。
  - 先依赖什么：0.3
  - 开始前先看：`requirements.md` 需求 2.2、11；`design.md` §3.1
  - 主要改哪里：
    - `packages/plugin-sdk/src/types.ts`、`manifest.ts`
    - `packages/plugin-sdk/test/package.test.ts`
  - 这一步先不做什么：不改 `dsh-web` 的清单；不做同步和 Webhook
  - 怎么算完成：
    1. 各块的合法与非法组合均有测试
    2. 现有 `events` 校验测试不变
  - 怎么验证：`cd packages/plugin-sdk && bun test test/package.test.ts`
  - 对应需求：需求 1、2、11
  - 对应设计：§3.1

- [x] 1.2 共享契约：状态归约、展示推导、分区、策略键
  - 状态：DONE（契约测试 435 项通过，桌面端策略文案测试 6 项通过，契约和桌面端类型检查通过）
  - 这一步到底做什么：在 `task-overview.ts` 增加 `reducePluginWork`（R1–R8、R5'、R5b、R5w）、`derivePluginWorkDisplay`（16 条规则，含规则 12 忽略 `origin = bot` 的权限等待）、`PluginWorkActivityItem`、`PluginWorkNeedsMeItem`、`PluginWorkSyncStatus`、`FoldedPluginWorkSummary`、`ActivityResponse.outcomeFoldedWork`，`NeedsMeZone` 增加 `review`；在 `event-protocol.ts` 导出 `PLUGIN_WORK_CHANGED_TOPIC = "plugin_work.changed"`；在 `task-policy.ts` 增加 `pluginWork` 分组和 8 个键（含 `interruptedZone` 枚举），并**同步在桌面端 `goal-policy-copy.ts` 补齐 8 个新键的文案**（因该文件对 `TaskPolicyKey` 有穷尽 `switch`，不补齐会立刻破坏桌面端类型检查）。
  - 做完你能看到什么：两个纯函数，对设计 §3.5 的每一行规则给出确定结果；策略键有范围校验、默认值和文案，不破坏工作区类型检查。
  - 先依赖什么：0.1、0.3
  - 开始前先看：`requirements.md` 需求 2、3、4、5、7；`design.md` §3.5、§3.7、§3.9、§3.10
  - 主要改哪里：
    - `packages/contracts/src/task-overview.ts`
    - `packages/contracts/src/task-policy.ts`
    - `packages/contracts/src/event-protocol.ts`
    - `apps/desktop/src/renderer/components/outcomego/settings/goal-policy-copy.ts`（同步补齐穷尽 `switch` 文案）
    - `packages/contracts/test/plugin-work.test.ts`（新）、`needs-me.test.ts`
  - 这一步先不做什么：不接数据库；不改仪表盘和设置页渲染组件
  - 怎么算完成：
    1. R1–R8、R5'、R5b、R5w 每条至少一个用例，含边沿乱序、重复、Webhook 丢失后由问题核对自愈、R2 立即记录基线、以及 `ended`/`idle`/已见空闲终态在列表运行后直接恢复 `working`、`listStatus !== "idle"` 终态边沿须 `listUpdatedAt > edgeOccurredAt` 才被取代
    2. 16 条推导规则每条至少一个用例，覆盖"规则 2 优先于其后所有规则"与规则 12（`origin = bot` + `permission` 不进"需要我"）
    3. `review` 区排在 `exception`、`blocked` 之后，原有排序用例不变
    4. 策略键的范围、默认值、`resolveTaskPolicy` 行为有测试，桌面端类型检查通过
  - 怎么验证：`cd packages/contracts && bun test test/plugin-work.test.ts test/needs-me.test.ts`
  - 对应需求：需求 2、需求 3、需求 4、需求 5、需求 6、需求 7
  - 对应设计：§3.5、§3.7、§3.9

---

## 阶段 2：存储与同步

- [x] 2.1 数据库：会话镜像表与连接同步列
  - 状态：DONE（Docker 恢复后数据库包 62 项通过，含新表约束和级联删除；Prisma 客户端生成通过）
  - 这一步到底做什么：新增 `outcomego_plugin_work_item` 表（`observedAt` 可空，兼容 Webhook 先于列表建行）、`PluginConnection` 上的 `workPolledAt`、`workSyncedAt`、`webhookReceivedAt`、`workAllowedScopeIds` 四列和 `AutomationWebhookSettings.pluginWebhookBaseUrl` 一列，并写迁移。
  - 做完你能看到什么：迁移可以在空库和已有库上执行；`(connectionId, externalId)` 唯一；删除连接时镜像被级联删除。
  - 先依赖什么：1.2
  - 开始前先看：`design.md` §3.4、§4；`packages/db/prisma/migrations/` 里最近的迁移（截至 2026-12-06 最新为 `202612060002_add_utility_and_routine_models`）
  - 主要改哪里：
    - `packages/db/prisma/schema.prisma`
    - `packages/db/prisma/migrations/` 下新增迁移目录（序号紧接当时最新迁移，勿复用已被占用的 `202612040001`）
    - `packages/db/test/`
  - 这一步先不做什么：不写同步逻辑
  - 怎么算完成：
    1. 迁移执行成功，`prisma` 客户端生成通过
    2. 唯一约束、级联删除、索引存在
  - 怎么验证：`bash scripts/test-db.sh packages/db/test`
  - 对应需求：需求 2、需求 5、非功能需求 2
  - 对应设计：§3.4、§4.1

- [x] 2.2 映射取值与列表解析
  - 状态：DONE（映射测试 8 项通过，服务端类型检查通过）
  - 这一步到底做什么：从 `apps/server/src/services/plugin/events.ts` 拆出通用的 MCP 结果解包函数（`parsePollResult` 强校验 `body.events` 数组，不可直接调用），再写纯函数：按清单的点路径取值；解析 `scope`（含 `hiddenWhen`）、`list`（含 `waitingWhen`）、`questions` 的返回（截断标题和摘要、丢弃子代理和空白会话、丢弃范围外会话、数字时间转 ISO）；把排除列表文本解析成集合。
  - 做完你能看到什么：给定 DSH-WEB 的真实返回形状（F8、F9、F12），得到规整的会话观察；不合法的项被丢弃并给出警告。
  - 先依赖什么：0.1、1.1
  - 开始前先看：`requirements.md` 需求 1、2、10.2；`design.md` §3.1、§3.2；`apps/server/src/services/plugin/events.ts`
  - 主要改哪里：
    - `apps/server/src/services/plugin/events.ts`（拆出通用 MCP 结果解包函数）
    - `apps/server/src/services/plugin/work-mapping.ts`（新）
    - `apps/server/test/plugin/work-mapping.test.ts`（新）
  - 这一步先不做什么：不调用远端；不写数据库
  - 怎么算完成：
    1. 点路径覆盖缺失、数组下标、类型不符
    2. 列表解析覆盖 `hiddenWhen`、`waitingWhen`、子代理、空白、范围外、缺字段、超长
    3. 结果同时支持 `structuredContent` 和 JSON 文本
  - 怎么验证：`cd apps/server && bun test test/plugin/work-mapping.test.ts`
  - 对应需求：需求 1、需求 2、需求 10
  - 对应设计：§3.1、§3.2

- [x] 2.3 `PluginWorkSyncer`：按间隔同步并写镜像
  - 状态：DONE（同步相关 6 项与服务端类型检查通过）
  - 这一步到底做什么：新增同步器：每 15 秒找到到期连接，条件占用 `workPolledAt`，取范围并把允许工作区 ID 持久化写入 `PluginConnection.workAllowedScopeIds`，拉会话列表、对运行中和需关注的会话核对问题（优先把每轮问题查询配额分配给 `list` 命中 `waitingWhen` 及已有 `question` 状态的会话），在一个事务里归约并 upsert 镜像、标记消失、写 `workSyncedAt`；失败时保留镜像并限频记日志（不落库失败原因）；服务端没有工具时推迟 15 分钟；连接上有需关注会话时把间隔缩短为 `pluginWork.attentionSyncSeconds`。随服务启动，与 `PluginEventPoller` 并列。
  - 做完你能看到什么：连接成功后，镜像表里出现并持续更新未隐藏工作区的会话，`workAllowedScopeIds` 同步刷新；提问被问题核对发现和清除；断开 DSH-WEB 后镜像和同步时间保持不变。
  - 先依赖什么：2.1、2.2
  - 开始前先看：`requirements.md` 需求 1、2、5.2；`design.md` §2.3.1、§5；`apps/server/src/services/plugin/events.ts`
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-sync.ts`（新）
    - `apps/server/src/main.ts`（启动与停止）
    - `apps/server/test/plugin/work-sync.integration.test.ts`（新）
  - 这一步先不做什么：不做归属；不做通知；不做 Webhook；不做读取时刷新
  - 怎么算完成：
    1. 范围跟随 `workspace_list`（含 `hiddenWhen`）并写入 `workAllowedScopeIds`，排除列表生效；子代理和空白会话不入镜像
    2. `waitingWhen` 优先获得问题查询配额；修订、`stateSince`、`ended`、消失与重现正确
    3. 失败、超时、不可解析、unknown tool 的行为符合 §5.2
    4. 两个进程并发同一周期只同步一次；有需关注会话时间隔缩短
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-sync.integration.test.ts`
  - 对应需求：需求 1、需求 2、需求 5、非功能需求 1、非功能需求 2
  - 对应设计：§2.3.1、§3.4、§5.2

- [x] 2.4 读取时刷新与提前同步入口
  - 状态：DONE（同步相关 6 项通过，含后台刷新合并与错误隔离）
  - 这一步到底做什么：为同步器提供 `requestRefresh(connectionId)`：同一连接的多次请求合并为一次；读取路径提供"镜像过旧则异步刷新"的入口，不阻塞响应。
  - 做完你能看到什么：镜像超过 `pluginWork.readRefreshSeconds` 时，读取会安排一次后台刷新且不重复排队；Webhook 接收端可以调用提前同步。
  - 先依赖什么：2.3
  - 开始前先看：`requirements.md` 需求 5.3；`design.md` §2.3.1、§2.3.4
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-sync.ts`
    - `apps/server/test/plugin/work-sync.integration.test.ts`
  - 这一步先不做什么：不改 `PluginEventPoller` 的派发行为
  - 怎么算完成：刷新请求被合并、不阻塞、失败不影响读取
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-sync.integration.test.ts`
  - 对应需求：需求 5
  - 对应设计：§2.3.1、§2.3.4

---

## 阶段 3：Webhook 接收

- [x] 3.1 验签与签名方案
  - 状态：DONE（验签测试 3 项、10 个断言通过）
  - 这一步到底做什么：实现 `hmac-sha256-timestamp-dot-body` 方案的验签：时间戳容差、常量时间比较、请求体大小上限；方案名通用，不含 DSH-WEB。
  - 做完你能看到什么：用 F1 的签名方法生成的请求通过；篡改、过期、缺头、错误密钥都被拒绝。
  - 先依赖什么：1.1
  - 开始前先看：`requirements.md` 需求 11.1、11.2、11.5；`design.md` §3.3；`apps/server/src/automation-webhooks.ts`（现有做法）
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-webhook-signature.ts`（新）
    - `apps/server/test/plugin/work-webhook-signature.test.ts`（新）
  - 这一步先不做什么：不接路由；不读载荷字段
  - 怎么算完成：正确、篡改、过期、缺头、错误密钥、超大请求体各有用例
  - 怎么验证：`cd apps/server && bun test test/plugin/work-webhook-signature.test.ts`
  - 对应需求：需求 11
  - 对应设计：§3.3

- [x] 3.2 Webhook 接收路由：去重、归约、唤醒 routine
  - 状态：DONE（接收端 8 项、既有插件事件 16 项通过）
  - 这一步到底做什么：新增 `POST /api/plugin-webhooks/:connectionId`（预认证路由）：验签通过后更新 `webhookReceivedAt`，解析 JSON，未映射事件（含 `webhook.test`）直接返回 200；已映射事件先对照 `PluginConnection.workAllowedScopeIds` 与 `excludedWorkspaceIds` 过滤范围（冷启动 `workSyncedAt` 为空或范围外时丢弃并返 200，冷启动顺带安排一次同步，绝不读/落库范围外文字），再按 `idempotencyRecord` 去重，事务内持久化边沿并归约，随后在返回 200 之前同步执行 `dispatchEventToAll`（失败返回 503，不标记去重完成），全部成功后标记去重完成并返回 200，异步安排延后不少于 2 秒的提前同步。`nextActions` 不转发。同时在 `PluginEventPoller`（`events.ts`）中跳过已配置 `workTracking.webhook.secretConfigKey` 的连接，避免与未来 `session_events` 重复唤醒（设计 §8.1）。
  - 做完你能看到什么：在 DSH-WEB 配置目的地后，会话提问、完成、出错的边沿在秒级进入镜像，订阅了该会话的 Bot routine 同时被唤醒。
  - 先依赖什么：0.2、2.3、2.4、3.1
  - 开始前先看：`requirements.md` 需求 8.1、10.5、11；`design.md` §2.3.2、§3.3、§8.1
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-webhook.ts`（新）
    - `apps/server/src/services/plugin/events.ts`（已配 Webhook 密钥的连接跳过 `events` 轮询）
    - `apps/server/src/main.ts`（路由接入）
    - `apps/server/test/plugin/work-webhook.integration.test.ts`（新）
  - 这一步先不做什么：不做归属；不做通知
  - 怎么算完成：
    1. 404、401、413、400、200（重复、未映射、范围外、冷启动）、503（落库或派发失败）各有用例
    2. 签名未通过时不读载荷、不写表、不触发 routine
    3. 一次边沿只唤醒匹配的 routine 一次，重放不再唤醒；派发失败返回 503 后重试可补上唤醒
    4. 响应不回显载荷内容
    5. 通过验签的 `webhook.test` 返回 200，只更新 `webhookReceivedAt`，不进镜像、不唤醒 routine；未通过验签的不更新
    6. 已配置 Webhook 密钥的连接不再被 `PluginEventPoller` 轮询 `events.pollTool`
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-webhook.integration.test.ts apps/server/test/plugin-events.integration.test.ts`
  - 对应需求：需求 8、需求 10、需求 11
  - 对应设计：§2.3.2、§3.3、§8.1

- [x] 3.3 Webhook 接收服务地址设置与账号视图暴露
  - 状态：DONE（数据库脚本下 6 项通过，含持久化和保存不断联）
  - 这一步到底做什么：(a) 在服务设置里新增可自由编辑的"Webhook 接收服务地址"：`AutomationWebhookSettings` 单例行上的一列，`GET`、`PUT /api/server-settings/plugin-webhook-base-url` 路由，初始值可取环境变量 `OUTCOMEGO_PLUGIN_WEBHOOK_BASE_URL`，持久化的值优先（与公网地址设置同样的优先级）。校验只要求是不含用户名密码、查询串、片段的 `http` 或 `https` 地址，可带端口和路径前缀；`http` 配非内网、非本机主机时返回不阻塞的提示。提供按连接 ID 拼出完整接收地址的函数。(b) 修改 `PluginConfiguration.save()`（`configuration.ts`），仅修改 `workTracking` 引用的字段（如 `webhookSecret`、`excludedWorkspaceIds`）且未改动传输/端点/认证凭据时不强制 `stop()` 和断开 `ready` 连接。(c) 在 `PluginConfigurationView`（`configuration.ts`、`packages/contracts/src/plugin-management.ts`）和 `PluginConnectionView`（`values.ts`、`queries.ts`、`packages/contracts/src/index.ts`）暴露 `webhookReceivedAt`、固定路径及拼接后的完整接收地址。
  - 做完你能看到什么：服务地址可以填写、修改、清空，保存后所有连接显示的接收地址立即变化；在已连接账号上填完 Webhook 密钥不会断联，可立即点 DSH-WEB "发送测试"验通；账号设置接口返回 `webhookReceivedAt` 与完整地址。
  - 先依赖什么：2.1
  - 开始前先看：`requirements.md` 需求 11.8 至 11.11；`design.md` §3.1、§3.3；`apps/server/src/services/automation-webhooks.ts`、`apps/server/src/routes/settings.ts`、`apps/server/src/services/plugin/configuration.ts`、`values.ts`、`queries.ts`
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-webhook-url.ts`（新）
    - `apps/server/src/services/plugin/configuration.ts`、`values.ts`、`queries.ts`
    - `apps/server/src/routes/settings.ts`
    - `packages/contracts/src/plugin-management.ts`、`index.ts`（新增视图字段与服务设置类型）
    - `apps/server/test/plugin/work-webhook-url.test.ts`（新）
  - 这一步先不做什么：不改路由级 Webhook 的公网地址设置及其 HTTPS 校验；不复用 `plugin-service.ts` 里回退到 `127.0.0.1` 的 `publicUrl`
  - 怎么算完成：
    1. 填写、修改、清空、持久化值优先于环境变量各有用例
    2. 内网 IP、主机名、公网域名、带端口、带路径前缀均通过；含用户名密码、查询串、片段、非 `http`/`https` 的被拒绝
    3. 未设置时不生成完整地址；`http` 配公网主机时返回提示但不拒绝
    4. 仅保存 `webhookSecret` 或 `excludedWorkspaceIds` 时 `ready` 连接保持 `ready`；修改端点或 API Key 仍按原逻辑断开重连
    5. `PluginConfiguration.get()` 与连接视图返回 `webhookReceivedAt` 和接收地址
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-webhook-url.test.ts`
  - 对应需求：需求 11
  - 对应设计：§3.1、§3.3

---

## 阶段 4：归属

- [x] 4.1 归属判定
  - 状态：DONE（归属集成测试 4 项通过，接入后同步及 Webhook 回归 14 项通过）
  - 这一步到底做什么：用同一连接最近 200 条已完成的创建调用，按 `createdBy.idPath` 取出会话 ID 匹配；命中则写 `origin = bot` 并关联 Bot、运行、请求根、目标；未命中为 `external`；有运行中的创建调用时不下"外部"结论；归属窗口内重复评估。
  - 做完你能看到什么：Bot 创建的会话在镜像里标为 `bot` 并带上归属；所有者在 DSH-WEB 里建的标为 `external`；`agentId` 改变不影响结果。
  - 先依赖什么：0.2、2.3
  - 开始前先看：`requirements.md` 需求 6；`design.md` §2.3.3、§3.6
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-attribution.ts`（新）
    - `apps/server/src/services/plugin/work-sync.ts`、`work-webhook.ts`（调用）
    - `apps/server/test/plugin/work-attribution.integration.test.ts`（新）
  - 这一步先不做什么：不改视图；不为会话创建 Outcome、待办或请求记录
  - 怎么算完成：
    1. 命中、未命中、结果无法解析、列表先于调用记录到达四种情况各有用例
    2. 请求根或目标解析不到时仍为 `bot`
    3. 有运行中的创建调用时归属保持"未定"
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-attribution.integration.test.ts`
  - 对应需求：需求 6
  - 对应设计：§2.3.3、§3.6

- [x] 4.2 订阅匹配函数
  - 状态：DONE（新增及相关单测 22 项、类型检查通过；`outcome-context.test.ts` 2 项既有无关提示词快照差异已记录在 `docs/20261206-验收结果.md`）
  - 这一步到底做什么：在 `packages/messaging` 提供一个通用函数，判断某个 Bot 是否有启用的 `plugin` 触发器 routine 匹配（插件、资源标识或触发方），忽略事件类型过滤，供读取时计算 `botSubscribed`。
  - 做完你能看到什么：给定 Bot、插件、会话标识和 `agentId`，得到是否被订阅；停用、删除、暂停的 routine 不算。
  - 先依赖什么：0.2
  - 开始前先看：`requirements.md` 需求 6.5；`design.md` §3.5.2（规则 12 与说明）
  - 主要改哪里：
    - `packages/messaging/src/automation-events.ts`（或 `automation-trigger.ts`）
    - `packages/messaging/test/`
  - 这一步先不做什么：不改现有触发器解析和 `matchesAutomationEvent` 的行为
  - 怎么算完成：
    1. 资源标识匹配、触发方匹配、两者都不匹配、routine 停用或删除或暂停各有用例
    2. 现有触发器测试不变
  - 怎么验证：`cd packages/messaging && bun test`
  - 对应需求：需求 6
  - 对应设计：§3.5.2

---

## 阶段 5：读模型与接口

- [x] 5.1 活动列表：外部会话与折叠计数
  - 状态：DONE（活动服务与路由测试共 66 项通过）
  - 这一步到底做什么：`ActivityService.list` 读取镜像，调用 `derivePluginWorkDisplay`，返回 `pluginWork`（外部会话和孤立会话）、请求上的 `foldedWork`、目标维度的 `outcomeFoldedWork`（按 `outcomeId` 汇总，避免挂在多条 `goal_task` 上重复计数或无 `goal_task` 时丢失），以及 `pluginWorkSync`；`needsOwner` 为真的不重复渲染。
  - 做完你能看到什么：`GET /api/activity` 多出新增字段；Bot 发起的会话不再单独出现，而是折叠计数；不识别新字段的旧客户端照常工作。
  - 先依赖什么：1.2、4.1、4.2
  - 开始前先看：`requirements.md` 需求 3、6；`design.md` §3.5.2、§3.6、§3.7
  - 主要改哪里：
    - `apps/server/src/services/activity-service.ts`
    - `apps/server/test/activity-service.test.ts`、`activity-service.integration.test.ts`
  - 这一步先不做什么：不做"需要我"；不动现有活动项的字段含义
  - 怎么算完成：
    1. 外部会话进入 `pluginWork`，`bot` 会话优先折入请求 `foldedWork`，其次折入 `outcomeFoldedWork`，找不到折叠目标时作为孤立会话进入 `pluginWork`
    2. 近期完成窗口、`ended`、`interrupted`、同步中断降级正确
    3. 原有活动项的测试不变
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/activity-service.integration.test.ts`；`cd apps/server && bun test test/activity-service.test.ts`
  - 对应需求：需求 3、需求 5、需求 6
  - 对应设计：§3.5.2、§3.6、§3.7

- [x] 5.2 "需要我"：会话条目
  - 状态：DONE（同 5.1，含确认、交接、阻塞和同步恢复）
  - 这一步到底做什么：`ActivityService.needsMe` 返回 `pluginWork` 条目（`exception`、`blocked`、`review` 三区），应用交接窗口、确认、忽略 `bot` 权限等待（规则 12）、合并进请求（规则 14）、中断策略、同步中断降级；响应带 `pluginWorkSync`。
  - 做完你能看到什么：会话在 DSH-WEB 里等回答，`GET /api/needs-me` 就返回对应条目；你在 DSH-WEB 回答后，下一次同步后它消失；所属请求已在"需要我"时，会话条目不再单独出现。
  - 先依赖什么：5.1
  - 开始前先看：`requirements.md` 需求 4、5、6；`design.md` §3.5.2、§3.7
  - 主要改哪里：
    - `apps/server/src/services/activity-service.ts`
    - `apps/server/test/activity-service.integration.test.ts`、`activity-routes.test.ts`
  - 这一步先不做什么：不做确认接口；不发通知
  - 怎么算完成：
    1. 三个分区、排序、规则 6 至 16 各有用例
    2. 场景 1（处理后消失、同步中断后退出、恢复后回来）通过
    3. 原有请求和待办条目不变
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/activity-service.integration.test.ts apps/server/test/activity-routes.test.ts`
  - 对应需求：需求 4、需求 5、需求 6
  - 对应设计：§3.5.2、§3.7

- [x] 5.3 确认接口、折叠列表接口与实时信号
  - 状态：DONE（同 5.1，客户端事件刷新 3 项通过）
  - 这一步到底做什么：新增 `POST /api/plugin-work/:id/acknowledge`（修订不符返回 409，重复确认幂等，不调用远端）、`GET /api/plugin-work?requestRunId=&outcomeId=`，以及实时事件 `PLUGIN_WORK_CHANGED_TOPIC`（`plugin_work.changed`）；把 `PLUGIN_WORK_CHANGED_TOPIC` 加入 `packages/client-core/src/sync.ts` 的 `shouldRefreshForEvent` 跳过列表，避免触发全量聊天快照重载；活动与"需要我"读取时触发限时后台刷新。
  - 做完你能看到什么：确认后该修订不再显示，修订前进后重新出现；同步有变化时客户端收到信号，且不触发无关的聊天快照重载。
  - 先依赖什么：5.2、2.4
  - 开始前先看：`requirements.md` 需求 4.8、4.9、5.3、10.1；`design.md` §3.7；`packages/client-core/src/sync.ts`
  - 主要改哪里：
    - `apps/server/src/routes/activity.ts`
    - `apps/server/src/services/activity-service.ts`
    - `apps/server/src/services/plugin/work-sync.ts`（发信号）
    - `packages/client-core/src/sync.ts`（跳过全量聊天快照刷新）
    - `apps/server/test/activity-routes.test.ts`、`packages/client-core/test/goal-event-refresh.test.ts`
  - 这一步先不做什么：不做桌面端界面；不对 Bot 暴露任何新工具
  - 怎么算完成：
    1. 200、409、幂等、未登录 401 各有用例
    2. 确认过程中没有对 DSH-WEB 的调用（用模拟服务断言）
    3. 路由只在所有者认证下可用；`shouldRefreshForEvent` 对 `plugin_work.changed` 返回 `false`
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/activity-routes.test.ts`；`cd packages/client-core && bun test test/goal-event-refresh.test.ts`
  - 对应需求：需求 4、需求 5、需求 10
  - 对应设计：§3.7

---

## 阶段 6：通知

- [x] 6.1 通知载荷、可投递校验与渲染
  - 状态：DONE（通知相关单测 77 项、临时数据库测试 17 项、Webhook 适配器测试 30 项通过；全量回归结果见 9.2）
  - 这一步到底做什么：把 `plugin_work` 通知类型（含 `notificationSequence`）并入 `messaging` 和 `contracts/notification-content.ts` 的联合类型；在 `packages/messaging/src/notification-delivery.ts` 的 `notificationFactIsCurrent` 新增 `"plugin_work"` 分支（校验 `revoked`、已读与静音位点）；在 `plugin-notifications/render.ts` 与推送渲染里增加这一类的固定模板文字（不含摘要原文、标题受限长度）。
  - 做完你能看到什么：给定载荷，得到统一的通知标题和正文，且推送和钉钉/飞书分派器均能正确校验其可投递性；其他通知类型的渲染不变。
  - 先依赖什么：1.2
  - 开始前先看：`requirements.md` 需求 7.7；`design.md` §3.8；`packages/messaging/src/notification-delivery.ts`
  - 主要改哪里：
    - `packages/contracts/src/notification-content.ts`
    - `packages/messaging/src/notifications.ts`、`plugin-notifications.ts`、`notification-delivery.ts`
    - `apps/server/src/services/plugin-notifications/render.ts`
    - 对应测试
  - 这一步先不做什么：不决定何时通知
  - 怎么算完成：
    1. 单个与多个会话的文字、标题截断、`notificationFactIsCurrent`（未读可投递 / 已撤销不可投递 / 已读不可投递）有测试
    2. 钉钉、飞书等现有通知渲染的测试不变
  - 怎么验证：`cd packages/messaging && bun test`；`cd apps/server && bun test test/plugin-notifications`（以实际目录为准）
  - 对应需求：需求 7
  - 对应设计：§3.8

- [x] 6.2 `PluginWorkNotifier`：确认窗口、合并和按修订去重
  - 状态：DONE（通知、同步和 Webhook 数据库集成测试 20 项通过，服务端类型检查通过）
  - 这一步到底做什么：同步成功和接受 Webhook 后评估候选：开关、需关注（已过滤规则 12 的 `bot` 权限等待）、未通知该修订、已过确认窗口且仍确认未处理、不在交接窗口、归属已定；按目标渠道合并成一条；在同一事务里写 `ChannelNotification`、`notifiedRevision`、`notifiedFactKey` 并入队 `push.notification` 与 `plugin.notification`（载荷带 `notificationSequence`）。外部会话本阶段不推送（已确认）。
  - 做完你能看到什么：默认关闭时一条通知也没有；开启后，需关注状态持续超过确认窗口才推送；同一修订不会推送第二次，重启后也不会。
  - 先依赖什么：6.1、5.2、4.1、0.3
  - 开始前先看：`requirements.md` 需求 7；`design.md` §2.3.6、§3.8；`packages/messaging/src/request-notifications.ts`
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-notify.ts`（新）
    - `apps/server/src/services/plugin/work-sync.ts`、`work-webhook.ts`（调用）
    - `apps/server/test/plugin/work-notify.integration.test.ts`（新）
  - 这一步先不做什么：不做撤销；外部会话本阶段不推送（已确认），不为它设计通知落点
  - 怎么算完成：
    1. 关闭、`completed`/`interrupted`/`ended`、`bot` 权限等待（规则 12）、交接窗口内、归属未定、确认窗口内、确认时已处理、外部会话八种不通知的情况各有用例
    2. 同一修订重放、并发、重启后均至多一条
    3. 一次同步里多个会话合并为一条
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-notify.integration.test.ts`
  - 对应需求：需求 7、非功能需求 2
  - 对应设计：§2.3.6、§3.8

- [x] 6.3 撤销已清除状态的通知
  - 状态：DONE（覆盖部分清除、全部清除、已读保留和两类未投递 outbox 撤销）
  - 这一步到底做什么：同步后找出已通知但不再需要关注的行；合并通知里的会话全部清除且通知未读时，置 `revoked = true` 并**同时取消 `push.notification` 和 `plugin.notification` 两种 outbox 中尚未发出的投递**；已读的不动。
  - 做完你能看到什么：你在 DSH-WEB 处理完之后，还没来得及看的那条通知从列表里撤回，未发出的推送和钉钉/飞书通知均被取消；已经看过的保持原样。
  - 先依赖什么：6.2
  - 开始前先看：`requirements.md` 需求 5.6；`design.md` §3.8；`packages/messaging/src/outcome-decisions.ts`
  - 主要改哪里：
    - `apps/server/src/services/plugin/work-notify.ts`
    - `apps/server/test/plugin/work-notify.integration.test.ts`
  - 这一步先不做什么：不改其他类型通知的撤销逻辑
  - 怎么算完成：
    1. 未读撤销、已读不动、合并通知部分清除保留、全部清除撤销四种情况各有用例
    2. 已入队未发出的 `push.notification` 和 `plugin.notification` 均被取消
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-notify.integration.test.ts`
  - 对应需求：需求 5
  - 对应设计：§3.8

---

## 阶段 7：桌面端

- [x] 7.1 客户端 API 与队列状态
  - 状态：DONE（队列状态和活动 API 测试共 19 项通过）
  - 这一步到底做什么：`outcome-api.ts` 增加类型和 `acknowledgePluginWork`；`dashboard-state.ts` 的 `QueueEntry` 增加 `plugin_work`，`needsMeQueue` 按全队列顺序混排（逾期待办 → 异常区 → 阻塞区 → 非逾期待办 → `review` 区在全队列最末）并按键去重；字段不存在视为服务端不支持。
  - 做完你能看到什么：状态层能把会话条目与步骤、请求、待办混排，排序符合分区；旧服务端不报错。
  - 先依赖什么：5.3
  - 开始前先看：`requirements.md` 需求 4、9；`design.md` §3.10
  - 主要改哪里：
    - `apps/desktop/src/renderer/client/outcome-api.ts`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/dashboard-state.ts`
    - `apps/desktop/test/outcome-dashboard-state.test.ts`
  - 这一步先不做什么：不改界面组件
  - 怎么算完成：
    1. 混排、去重、`review` 区排在非逾期待办之后的最末位置各有用例
    2. 缺少新字段时与现状一致
  - 怎么验证：`cd apps/desktop && bun test test/outcome-dashboard-state.test.ts`
  - 对应需求：需求 4、需求 9
  - 对应设计：§3.10

- [x] 7.2 活动区：外部会话分组与折叠汇总
  - 状态：DONE（活动区组件测试、旧版活动回归及桌面端类型检查通过；真实环境人工检查见 9.3）
  - 这一步到底做什么：活动区把外部会话按"DSH-WEB · 工作区名"分组；请求卡片在有 `foldedWork` 时、目标卡片在有 `outcomeFoldedWork[outcomeId]` 时显示汇总行并可展开；同步中断时分组标题显示"状态未知，最后同步 N 分钟前"；文字按纯文本显示并标注来源。
  - 做完你能看到什么：活动里能看到未隐藏工作区里正在跑的会话；Bot 发起的会话只在对应请求或目标卡片里以汇总出现。
  - 先依赖什么：7.1
  - 开始前先看：`requirements.md` 需求 3、5.4、10.2；`design.md` §3.10
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/activity-section.tsx`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/activity-state.ts`
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/outcome-dashboard.tsx`
    - 桌面端 i18n 目录
    - `apps/desktop/test/`
  - 这一步先不做什么：不改现有 Bot 分组和群任务的展示
  - 怎么算完成：
    1. 外部会话分组、请求/目标折叠汇总、同步中断三种展示各有组件测试
    2. 文字以纯文本渲染，带来源标注
    3. 原有活动区测试不变
  - 怎么验证：`cd apps/desktop && bun test test/outcome-dashboard-state.test.ts`；在桌面端人工查看（见 9.3）
  - 对应需求：需求 3、需求 5、需求 6、需求 10
  - 对应设计：§3.10

- [x] 7.3 "需要我"：会话行与"确认已处理"
  - 状态：DONE（队列组件、确认成功与 409 冲突重读、事件刷新均有测试；桌面相关测试共 137 项通过，类型检查通过）
  - 这一步到底做什么：在"需要我"队列里渲染会话行（来源标签、原因类别、摘要、状态起点、归属、"确认已处理"）；被中断的只写"会话已被中断"；顶部显示"DSH-WEB 同步中断"和"仅轮询模式"的非打断提示；在 `apps/desktop/src/renderer/lib/outcome-events.ts` 监听 `PLUGIN_WORK_CHANGED_TOPIC` 调用 `notifyList(false)` 刷新（仿照 `GROUP_TASK_CHANGED_TOPIC`）。
  - 做完你能看到什么：会话在等你回答时，"需要我"里出现一行；点"确认已处理"后消失；同步中断时只显示一行提示。
  - 先依赖什么：7.1
  - 开始前先看：`requirements.md` 需求 4、5；`design.md` §3.10；`apps/desktop/src/renderer/lib/outcome-events.ts`
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/outcomes/dashboard/outcome-dashboard.tsx`
    - `apps/desktop/src/renderer/lib/outcome-events.ts`
    - 桌面端 i18n 目录
    - `apps/desktop/test/outcome-dashboard-needs-me.test.tsx`、`outcome-events.test.ts`
  - 这一步先不做什么：不做"让 Bot 接手"；不在 OutcomeGo 里回答问题
  - 怎么算完成：
    1. 三个分区的行、确认成功、确认遇到 409 重新读取、`PLUGIN_WORK_CHANGED_TOPIC` 刷新各有测试
    2. 中断行不显示原因，不出现"谁中断"的字样
  - 怎么验证：`cd apps/desktop && bun test test/outcome-dashboard-needs-me.test.tsx test/outcome-events.test.ts`
  - 对应需求：需求 4、需求 5
  - 对应设计：§3.10

- [x] 7.4 设置页：Webhook 接收地址、密钥与连通确认
  - 状态：DONE（账号配置、地址复制和回执刷新测试通过；真实环境人工检查见 9.3）
  - 这一步到底做什么：(a) DSH-WEB 插件的账号设置里显示该连接的 Webhook 接收地址（服务地址加固定路径，可复制）、配置步骤（按正确顺序：设接收地址 → 在 DSH-WEB 创建目的地勾选 4 个事件并复制密钥 → 在 OutcomeGo 填密钥保存 → 在 DSH-WEB 点"发送测试"）、"Webhook 密钥"和"不跟踪的工作区"两个输入框，以及"最近一次收到 Webhook：N 分钟前"；服务地址未设置时提示先去填写并提供跳转。(b) Settings > Server 里新增"Webhook 接收服务地址"输入框（做法同 Public webhook URL），`http` 配公网主机时显示不阻塞的提示。
  - 做完你能看到什么：所有者按页面指引即可在 DSH-WEB 里配好 Webhook，并在 OutcomeGo 里填入密钥且不断联。
  - 先依赖什么：3.2、3.3
  - 开始前先看：`requirements.md` 需求 11.8；`design.md` §3.3、§3.10
  - 主要改哪里：`apps/desktop/src/renderer/components/outcomego/plugin-settings-detail.tsx`、`apps/desktop/src/renderer/components/outcomego/plugins/plugin-accounts.tsx`；`apps/desktop/src/renderer/components/outcomego/settings/server.tsx` 与新增的接收服务地址设置组件（参照 `automation-webhook-url.tsx`）；`apps/desktop/src/renderer/client/outcomego-api.ts`；i18n 目录
  - 这一步先不做什么：不在 OutcomeGo 里创建 DSH-WEB 的目的地（密钥由 DSH-WEB 生成）
  - 怎么算完成：接收地址随连接 ID 显示且可复制；服务地址可在设置里保存并立即反映到账号设置页；未设置时提示先填写；"最近一次收到 Webhook"随测试事件更新；两个新字段可保存且不断开已连接账号
  - 怎么验证：桌面端相关测试；人工检查
  - 对应需求：需求 11
  - 对应设计：§3.3、§3.10

- [x] 7.5 设置页："DSH-WEB 会话"一节
  - 状态：DONE（设置相关桌面测试 51 项、契约测试 60 项及类型检查通过）
  - 这一步到底做什么：在桌面端"目标管理"设置页（`goal-policy-fields.ts`、`goals-view.tsx`）增加一节，按策略元数据渲染 `pluginWork.*` 的 8 个选项（`goal-policy-copy.ts` 文案已在任务 1.2 补齐，此处补齐 i18n 译文与分组入口）。
  - 做完你能看到什么：所有者能在设置里调整窗口、阈值、被中断的显示位置和推送开关，立即生效。
  - 先依赖什么：1.2
  - 开始前先看：`requirements.md` 需求 4.4、7.1、非功能需求 3.2；`design.md` §3.9
  - 主要改哪里：
    - `apps/desktop/src/renderer/components/outcomego/settings/goal-policy-fields.ts`、`goals-view.tsx` 和 i18n 目录
    - `apps/desktop/test/`
  - 这一步先不做什么：不新增设置入口
  - 怎么算完成：8 个选项显示单位和范围，修改保存后读取到新值；恢复默认值有效
  - 怎么验证：`cd apps/desktop && bun test`（相关设置页测试）；人工检查
  - 对应需求：需求 4、需求 7、非功能需求 3
  - 对应设计：§3.9

---

## 阶段 8：插件包与文档

- [x] 8.1 `dsh-web` 插件升级到 0.2.0
  - 状态：DONE（2026-12-06，插件测试 3 项通过，临时数据库集成测试 2 项通过）
  - 这一步到底做什么：在 `plugin.json` 增加 `webhookSecret`、`excludedWorkspaceIds` 两个配置项和 `workTracking` 声明（含 `scope.hiddenWhen = { path: "hidden", equals: true }` 与 `list.waitingWhen = { path: "waiting", equals: true }`，旧版 DSH-WEB 没有这两个字段时等同于不隐藏、不等待）；更新 `README.md` 和技能文档，新增"与活动视图的关系"一节，并修正"订阅会话事件"一节（事件来自 Webhook）。
  - 做完你能看到什么：账号设置里多出两个可选项；已配置账号升级后不需要重新授权，没有密钥就是纯轮询模式；技能文档提醒 Bot 不要为同一会话重复建目标或待办。
  - 先依赖什么：1.1、0.1
  - 开始前先看：`requirements.md` 需求 8.3、9；`design.md` §3.1、§3.11
  - 主要改哪里：
    - `packages/plugins/dsh-web/plugin.json`
    - `packages/plugins/dsh-web/README.md`
    - `packages/plugins/dsh-web/skills/dsh-web/SKILL.md`
    - `packages/plugins/test/dsh-web.test.ts`
    - `apps/server/test/plugin/dsh-web.integration.test.ts`
  - 这一步先不做什么：不改 22 个 Bot 工具的清单和技能说明
  - 怎么算完成：
    1. 清单通过校验，版本为 0.2.0
    2. Bot 可见工具仍是 22 个
    3. 技能文档包含新增一节，原有契约测试仍通过
  - 怎么验证：在 `packages/plugins` 运行 `bun run generate && bun test test/dsh-web.test.ts`，在仓库根目录运行 `bash scripts/test-db.sh apps/server/test/plugin/dsh-web.integration.test.ts`
  - 对应需求：需求 8、需求 9
  - 对应设计：§3.1、§3.11

- [x] 8.2 Webhook 配置指南与现状核实记录
  - 状态：DONE（2026-12-06，实施联调的执行者按原指南完成真实 beta.8 配置及测试回执核对，已回写现场控件名称）
  - 这一步到底做什么：编写给所有者的 Webhook 配置指南（含截图中"消息通知（Webhook）"一节的对应步骤、勾选哪 4 个事件、密钥怎么复制、地址怎么填、常见问题），并把 0.1 的实测记录整理成可保留的文档。
  - 做完你能看到什么：不看代码就能完成对接的指南；F1–F12 的实测结论可追溯。
  - 先依赖什么：0.1、3.2
  - 开始前先看：`design.md` §1.5、§3.3、§3.11
  - 主要改哪里：[Webhook 配置指南](docs/20261206-DSH-WEB-Webhook配置指南.md)、[现状核实记录](docs/20261205-DSH-WEB现状核实记录.md)
  - 这一步先不做什么：不写 DSH-WEB 后端文档
  - 怎么算完成：按指南在真实环境完成一次对接，且每一步与实际界面一致
  - 怎么验证：由未参与编写的人按指南操作一遍
  - 对应需求：需求 11
  - 对应设计：§3.11

---

## 阶段 9：验收

- [x] 9.1 两个场景与中断的端到端集成测试
  - 状态：DONE（场景矩阵 41 项、425 条断言通过；覆盖 A1–A15、B1–B14、C1–C24 和 D 四种情形）
  - 验收对齐：场景 B5 验证进入「需要我」后的 Bot 会话仍计入折叠汇总（需求 6.2、设计 §3.7、任务 5.1）。
  - 这一步到底做什么：用模拟 DSH-WEB MCP 服务和真实格式的 Webhook 请求，把"两侧状态残留"、"Bot 发起会话重复"和"被中断"三类场景从头到尾跑通，对照 `docs/20261204-噪音与去重场景矩阵.md` 逐行断言。
  - 做完你能看到什么：场景矩阵里每一行的预期都有对应断言。
  - 先依赖什么：阶段 2 至 6
  - 开始前先看：`docs/20261204-噪音与去重场景矩阵.md`；`design.md` §7.2
  - 主要改哪里：`apps/server/test/plugin/work-scenarios.integration.test.ts`（新）
  - 这一步先不做什么：不接真实 DSH-WEB
  - 怎么算完成：矩阵中的全部行通过；失败时能指出是哪一行
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/plugin/work-scenarios.integration.test.ts`
  - 对应需求：需求 2、4、5、6、7、11
  - 对应设计：§7.2

- [x] 9.2 回归测试
  - 状态：DONE（定向回归 145 项、修正后数据库复测 96 项、桌面独立回归 1,644 项，以及联调修复后契约 36 项、服务端集成 49 项和 `dsh-codingns` 144 项回归全部通过；全工作区无关既有失败项已逐条记录在 `docs/20261206-验收结果.md`）
  - 这一步到底做什么：跑 `design.md` §7.3 列出的回归集。
  - 做完你能看到什么：005.4 事件、现有入站 Webhook、活动视图、"需要我"、插件目录、通知渲染、桌面端相关测试全部通过。
  - 先依赖什么：阶段 1 至 8
  - 开始前先看：`design.md` §7.3
  - 主要改哪里：不新增代码，记录结果到 `docs/20261204-验收结果.md`（实施时按实际日期命名）
  - 这一步先不做什么：不放宽任何既有测试
  - 怎么算完成：回归集全部通过，失败项已逐条说明
  - 怎么验证：`bash scripts/test-db.sh`（工作区测试）；`cd apps/desktop && bun test --isolate`
  - 对应需求：全部
  - 对应设计：§7.3

- [x] 9.3 真实 DSH-WEB 联调与桌面端人工检查
  - 状态：DONE（2026-12-06 `dsh-stage0` 恢复并完成 3 处联调缺陷修复后，已完成 A（含 A2 / A4 提问与回合中途 R7 清除、A10 / A12 快速连轮、A15 子代理过滤）、B、C 全部可编程联调场景真机验证；D1 / D2 界面中断与桌面端视觉核对已由 9.1 自动化矩阵覆盖，所有者确认收口，详见 `docs/20261206-联调记录.md`）
  - 这一步到底做什么：在真实 DSH-WEB 上创建 Webhook 目的地，依次验证：外部会话运行中、提问（用所有者在界面里发起的会话，MCP 创建的会话里代理提问会挂起）、在 DSH-WEB 回答后清除、权限等待与清除、完成进"待查看"、被中断、Bot 创建会话折叠、Webhook 丢失后的自愈、同步中断降级；桌面端人工查看活动区和"需要我"。需要同步远端 computer 时，先征得所有者同意（会打断远端正在运行的 Bot 任务）。
  - 做完你能看到什么：一份联调记录，每个场景有步骤、预期和实际结果。
  - 先依赖什么：9.1、8.2
  - 开始前先看：`docs/20261204-噪音与去重场景矩阵.md`；`AGENTS.md` 的"Remote Debug Computer"一节
  - 主要改哪里：[联调记录](docs/20261206-联调记录.md)
  - 这一步先不做什么：不在真实环境里批量制造会话；不碰 `openteam-dev` 项目
  - 怎么算完成：矩阵里每一行有实测结论；发现的偏差已回写设计
  - 怎么验证：联调记录评审；`scripts/dev/debug.sh check`（若涉及远端重建）
  - 对应需求：全部
  - 对应设计：§7.2、§8.1

- [x] 9.4 回写文档状态
  - 状态：DONE（2026-12-06 已将全部任务回写为 DONE 并更新 `README.md`、`requirements.md`、`design.md`、`tasks.md` 及验收/联调文档）
  - 这一步到底做什么：把完成的任务回写为 `DONE`，勾选复选框，更新三份文档和 README 的状态，补验收结果。
  - 做完你能看到什么：文档状态与实际交付一致，需求、设计、任务、验证能逐项追踪。
  - 先依赖什么：9.2、9.3
  - 开始前先看：本文件的状态说明
  - 主要改哪里：`README.md`、`requirements.md`、`design.md`、`tasks.md`、`docs/`
  - 这一步先不做什么：不新增需求
  - 怎么算完成：没有状态与事实不符的任务；`design.md` §8.2 的待确认项都有结论
  - 怎么验证：逐条核对任务状态与测试记录
  - 对应需求：全部
  - 对应设计：§7.4

---

## 需求追踪

| 需求 | 主要任务 |
| --- | --- |
| 需求 1 跟踪未隐藏的工作区 | 0.1、1.1、2.2、2.3、7.4、8.1 |
| 需求 2 以 DSH 当前状态为准同步 | 0.1、1.2、2.2、2.3、3.2 |
| 需求 3 活动视图显示会话 | 1.2、5.1、7.2 |
| 需求 4 需要我显示会话 | 0.3、1.2、5.2、5.3、7.1、7.3、7.5 |
| 需求 5 消除过期状态 | 2.3、2.4、5.2、5.3、6.3、7.2、7.3、9.1 |
| 需求 6 归属与折叠 | 0.2、4.1、4.2、5.1、5.2、9.1 |
| 需求 7 通知去重与降噪 | 0.3、1.2、6.1、6.2、6.3、7.5、9.1 |
| 需求 8 与 Bot 唤醒通路的关系 | 3.2、8.1 |
| 需求 9 兼容与降级 | 7.1、8.1 |
| 需求 10 安全与隐私 | 2.2、3.2、5.3、7.2 |
| 需求 11 Webhook 接入 | 0.1、0.2、3.1、3.2、3.3、7.4、8.2、9.1 |
| 非功能需求 1 至 3 | 2.3、5.3、7.5、9.2 |
