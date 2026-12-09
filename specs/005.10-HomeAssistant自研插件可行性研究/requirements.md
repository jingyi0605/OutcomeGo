# 需求文档 - Home Assistant 自研打包插件可行性研究

状态：Draft

## 简介

OutcomeGo 的核心用户群体高度偏向自托管与局域网环境，Home Assistant（HA）是最常见的本地智能家居中枢。上游 OpenTeam `v0.0.21` 仅封装了 HA 官方内置 MCP Server，导致旧版 HA 不可用、自动化/基础 Helper/开关历史等关键管理能力缺失，且无法在设备状态变化时主动唤醒 Bot。

本 Spec 旨在系统评估并定义一套**自研 Packaged TypeScript 插件方案**：在 HA 侧零额外安装的前提下，通过直连 HA 原生 REST + WebSocket API，结合开源社区成熟组件（`home-assistant-js-websocket`、`homeassistant-ai/skills`、`ha-mcp` 命令模式）与 OutcomeGo 现有通用事件机制，提供开箱即用、全版本兼容、支持主动事件唤醒的 Home Assistant 集成能力。

## 术语表

- **System**：OutcomeGo 宿主（Server / Computer Runtime / 桌面与移动端）与本 Spec 规划的 `packages/plugins/home-assistant` Packaged MCP 插件整体。
- **HA 实例**：用户的 Home Assistant 运行实例（支持 HAOS、Supervised、Container、Core 四种安装形态）。
- **LLAT（Long-Lived Access Token）**：Home Assistant 用户在个人安全设置中生成的长效访问令牌，同时用于 REST API 与 WebSocket API 认证。
- **Packaged stdio MCP**：由 `packages/plugins/scripts/generate.ts` 打包为 `connector/server.mjs`、由 Bot Computer 以 `bun` 子进程运行的本地 MCP 连接器。
- **长轮询事件唤醒（`events.longPoll`）**：OutcomeGo 宿主 `PluginEventPoller` 通过隐藏工具 `_host_events_poll` 与 Packaged connector 建立 20s 级阻塞拉取，将外部实时事件转为 `source: "plugin"` 自动化事件并触发 Bot Routine 的机制。
- **访问档位（Access Profile）**：用户在插件账号配置中选择的权限档位（`read_only` / `device_control` / `admin`），在连接器层直接裁剪可见与可执行工具集。

## 范围说明

### In Scope

- **可行性验证（PoC 门禁）**：验证 Bun 环境下复用 `home-assistant-js-websocket` 直连真实 HA（REST + WebSocket）、事件订阅经 `_host_events_poll` 秒级唤醒 Bot、以及主流 HA 版本（2024.x / 2025.x / 2026.x）API 兼容性与降级表现。
- **零安装接入与多实例管理**：仅需填写 `HA_BASE_URL` 与 `HA_ACCESS_TOKEN` 即可接入，支持局域网 IP、Tailscale、HTTPS 与多账号对应不同家庭/权限档位。
- **高频设备控制与状态复核**：实体发现、模糊搜索、区域/楼层视图、任意 Service 调用、执行后状态确认及摄像头快照获取。
- **补齐官方 MCP 缺口的管理能力**：实体全类型历史与 Logbook 查询、自动化/脚本/场景的读取与受控写入（含执行 Trace 排错与写前快照）、基础 Helper 与 Lovelace 仪表盘管理（按能力探测器与权限档位开放）。
- **设备状态变化主动唤醒 Bot**：基于 HA WebSocket `subscribe_events` / `subscribe_trigger` 与 OutcomeGo `events.longPoll` 实现亚秒/秒级事件推送，支持过滤、防抖与去重。
- **开源成果合规复用与三端配套**：合规引入 MIT/Apache-2.0 开源资产、补齐 `locales/zh-CN.json`、iOS/Android 静态图标与桌面包体预算检查。

### Out of Scope

- 不在 HA 侧开发、分发或要求用户安装 HACS 自定义组件、Supervisor Add-on 或独立 Docker 桥接容器。
- 不修改 OutcomeGo 宿主（`apps/server`、`apps/computer`、`packages/plugin-sdk`）的通用生命周期或新增 HA 专属后端分支。
- 不直接修改 HA 宿主机文件系统上的原始 `configuration.yaml` / `secrets.yaml`（无 HA 侧组件时原生 API 不提供通用文件读写，YAML 专属配置仍由 Skill 指导生成后交用户确认）。
- 不实现 HA 语音管道（Assist Satellite）的实时音频流接入（音频交互仍走 OutcomeGo `Spec 002` 实时语音体系）。

## 需求

### 需求 1：HA 侧零安装接入与全版本兼容

**用户故事：** 作为自托管 Home Assistant 用户，我希望只填写 HA 地址和长效访问令牌就能完成接入，且无需升级 HA 到最新版或安装额外组件，以便在 5 分钟内让 Bot 接管智能家居。

#### 验收标准

1. WHEN 用户填写可达的 `HA_BASE_URL`（支持 `https://`、局域网私有 IP、`100.64.0.0/10` Tailscale IP、`localhost` 与 `.local` 内网地址）与有效 `HA_ACCESS_TOKEN` 并点击连接 THEN System SHALL 在 HA 侧无需安装任何额外集成的情况下完成 REST `/api/config` 与 WebSocket `/api/websocket` 连通性验证，并识别 HA 版本号与基础能力集。
2. WHEN 用户输入包含内嵌账号密码（`user:pass@`）、非法协议（如 `file://`、`ftp://`）或 URL fragment 的地址 THEN System SHALL 在连接器启动与配置校验阶段拒绝并返回清晰错误信息，且不在日志或报错中泄露 Token。
3. WHEN 用户连接不同版本的 HA 实例（如 2024.x、2025.x、2026.x）或非 Supervisor 的 Container/Core 实例 THEN System SHALL 通过启动能力探测自动隐藏不支持的接口，对旧版缺失字段平滑降级，而不导致连接整体失败。
4. WHEN 用户为不同家庭或不同权限需要添加多个账号 THEN System SHALL 支持在同一插件下维护多实例独立配置、独立长连接与独立事件游标。

### 需求 2：分层权限控制与安全护栏

**用户故事：** 作为家庭管理员，我希望按账号自由控制 Bot 是“只读观察”“仅控制暴露/允许的设备”还是“可修改自动化与仪表盘”，以便在安全可控的前提下逐步放权。

#### 验收标准

1. WHEN 用户将账号的 `HA_ACCESS_PROFILE` 设为 `read_only` THEN System SHALL 仅暴露只读查询类工具，所有 `write` 与 `destructive` 工具既不出现在工具列表也拒绝执行。
2. WHEN 用户设为 `device_control`（默认推荐档位）THEN System SHALL 允许实体状态查询、历史/日志读取与设备控制类 Service 调用，但禁止修改自动化、脚本、场景、仪表盘、Helper 与系统重启等管理动作，且默认禁止 `lock.*` / `alarm_control_panel.*` 等高危域除非用户在配置中显式放行。
3. WHEN 用户设为 `admin` 并执行自动化/脚本/场景/仪表盘修改或删除 THEN System SHALL 在写入前先读取当前配置快照（返回可回滚 diff/备份摘要），并在调用声明的 `risk` 等级中准确标注 `write` 或 `destructive`。

### 需求 3：设备发现、控制与异步状态复核

**用户故事：** 作为智能家居用户，我希望用自然语言查询家中任意房间和设备状态、控制灯光/空调/窗帘等设备，并得到“真的生效了”的准确反馈，而不是被假成功误导。

#### 验收标准

1. WHEN Bot 按房间（Area）、楼层（Floor）、标签（Label）、域（Domain）或模糊名称检索设备 THEN System SHALL 通过 HA 实体/设备/区域注册表与实时状态合并返回精简结构化列表（支持分页与字段裁剪以控制 Token 消耗）。
2. WHEN Bot 调用设备控制工具（如开关、调光、调温、窗帘位置或通用 `ha_call_service`）THEN System SHALL 支持等待可配置确认窗口或配合内嵌 Skill 复读目标实体最新状态，区分“指令已受理”与“状态已生效/未变化”。
3. WHEN Bot 需要查看带摄像头的区域状态（且用户启用摄像头读取）THEN System SHALL 通过 `/api/camera_proxy/<entity_id>` 获取当前帧并按 OutcomeGo 附件/图像规范安全返回（脱敏 Token 且限制单图体积）。

### 需求 4：全类型历史、Logbook 与自动化排错

**用户故事：** 作为 HA 用户，我希望 Bot 不仅能查温度/电量曲线，还能查“昨晚客厅门什么时候开过”“为什么回家自动化没触发”，以便快速定位智能家居异常。

#### 验收标准

1. WHEN Bot 查询任意实体（包括 `binary_sensor`、`light`、`switch`、`lock`、`climate` 等非数值实体）在指定时间窗口内的状态变化 THEN System SHALL 通过 HA REST `/api/history/period` 与 `/api/logbook` 返回压缩摘要与时间线，并限制最大返回条数防止上下文溢出。
2. WHEN Bot 查询数值传感器的长期统计或能耗趋势 THEN System SHALL 通过 WebSocket `recorder/statistics_during_period` 返回按小时/天聚合结果。
3. WHEN Bot 排查自动化或脚本为何未执行/走错分支 THEN System SHALL 通过 WebSocket `trace/list` 与 `trace/get` 读取最近执行轨迹并结合系统错误日志 `/api/error_log` 返回关键失败节点。

### 需求 5：自动化、脚本、场景、基础 Helper 与仪表盘管理

**用户故事：** 作为 HA 进阶用户，我希望在 `admin` 档位下直接让 Bot 帮我创建或修改自动化、脚本、场景、基础 Helper 和仪表盘卡片，而不必反复手工复制粘贴 YAML。

#### 验收标准

1. WHEN 账号处于 `admin` 档位且 Bot 请求创建/更新/删除自动化、脚本或场景 THEN System SHALL 通过 HA 原生配置接口（`/api/config/automation/config/<id>`、`/api/config/script/config/<id>`、`/api/config/scene/config/<id>` 及对应重载 Service）完成持久化，并在返回结果中附带修改前快照摘要以便回退。
2. WHEN Bot 创建或管理基础 Helper（`input_boolean`、`input_number`、`input_text`、`input_select`、`input_datetime`、`counter`、`timer` 等）THEN System SHALL 通过 HA WebSocket 对应 `<domain>/create`、`<domain>/update`、`<domain>/delete` 命令完成操作并验证新实体已注册。
3. WHEN Bot 读取或更新 Storage 模式 Lovelace 仪表盘 THEN System SHALL 通过 WebSocket `lovelace/dashboards/list`、`lovelace/config` 与 `lovelace/config/save` 实现摘要读取与受控更新；若目标仪表盘为 YAML 只读模式，THEN System SHALL 明确返回模式说明而非静默失败。

### 需求 6：基于原生 WebSocket 的设备变化秒级唤醒 Bot

**用户故事：** 作为 OutcomeGo 用户，我希望当家中发生关键事件（例如大门被打开、漏水传感器触发、空调忘关或某个自动化执行）时，OutcomeGo 的 Bot 能在几秒内主动唤醒并按我的定时/事件规则通知我或自动处置，而无需配置公网 Webhook。

#### 验收标准

1. WHEN 插件连接就绪且存在已配置的监听规则或 Bot Routine 订阅 THEN System SHALL 复用连接器内单一 HA WebSocket 长连接订阅相关事件（支持 `state_changed`、`automation_triggered` 与用户声明的自定义事件），并通过 `events: { pollTool: "_host_events_poll", source: "plugin", longPoll: true }` 接入 OutcomeGo 现有 `PluginEventPoller`。
2. WHEN 高频传感器（如功率计每 1 秒上报、温湿度微小波动）产生连续状态变化 THEN System SHALL 在连接器侧执行白名单过滤（仅推送匹配实体/域/目标状态的事件）、防抖与速率限制，严禁将全量 HA 事件风暴灌入 OutcomeGo 队列。
3. WHEN HA 实例重启或局域网短时断连 THEN System SHALL 在连接器内执行指数退避自动重连并重新注册订阅，重连后不丢失仍在有效期内的未确认缓冲事件，且单条事件 ID 遵循幂等稳定命名以便 OutcomeGo 宿主去重。
4. WHEN 没有任何监听规则或 Routine 订阅时 THEN System SHALL 不主动向事件队列推送噪声事件，避免空耗 Bot 推理额度。

### 需求 7：开源复用合规、中文本地化与多端一致体验

**用户故事：** 作为 OutcomeGo 维护者，我希望该插件在复用社区开源成果时权属清晰、不破坏现有包体与测试门禁，并在桌面、iOS 与 Android 三端提供一致的中文引导体验。

#### 验收标准

1. WHEN 引入 `homeassistant-ai/skills` 或 `home-assistant-js-websocket` 等开源组件 THEN System SHALL 在 `packages/plugins/home-assistant/upstream.json` 与 `LICENSE` 中固定来源仓库、commit/版本与 MIT/Apache-2.0 许可声明。
2. WHEN 用户在中文界面浏览插件市场、查看配置步骤与填写字段 THEN System SHALL 通过 `locales/zh-CN.json` 与 `packages/plugins/src/translations.ts` 完整呈现中文标题、步骤、权限档位说明与字段提示，并在 iOS（`Assets.xcassets/Plugin-home-assistant.imageset`）与 Android（`assets/plugin-icons/home-assistant.png`）正确显示图标。
3. WHEN 执行全量打包与门禁检查 THEN System SHALL 通过 `packages/plugins/scripts/generate.ts`、插件单测、`outcomego-marketplace.test.ts` 与 `bun desktop:performance` 包体预算检查。

## 非功能需求

### 非功能需求 1：性能与上下文预算

1. WHEN Bot 加载 Home Assistant 插件工具列表 THEN System SHALL 将暴露给模型的工具总数控制在 **22~28 个以内**（通过高内聚参数设计替代 80+ 碎片化工具），避免每轮对话因工具 Schema 过大浪费上下文窗口。
2. WHEN 发生匹配监听规则的设备状态变化 THEN System SHALL 在正常局域网条件下 **3 秒内**通过 `longPoll` 将事件送达 OutcomeGo `PluginEventPoller`。
3. WHEN 单个 HA 实例包含 500+ 实体 THEN System SHALL 确保搜索、列表与历史接口响应控制在 2 秒内，并对单次响应正文实施体积上限与分页摘要。

### 非功能需求 2：可靠性与容错

1. WHEN HA Token 过期、权限不足（401/403）或网络不可达 THEN System SHALL 返回标准化错误前缀（如 `Authentication failed:`），让 OutcomeGo 宿主准确区分鉴权失效与临时网络故障并正确更新账号状态。
2. WHEN WebSocket 长连接断开但 REST API 仍短暂可用（或反之）THEN System SHALL 独立汇报通道健康状态并自动恢复长连接，不阻塞同步工具调用。
3. WHEN Bot Computer 容器重启或连接器进程重建 THEN System SHALL 支持无状态恢复配置与事件订阅，游标失效时安全从当前时间点续接而非重放历史风暴。

### 非功能需求 3：可维护性与可行性决策门禁（Go / No-Go）

1. WHEN 完成阶段 1（PoC 验证）THEN System SHALL 产出一份基于真实 HA 容器实测的可行性结论报告，明确回答 4 个门禁问题：
   - Bun 打包环境下 `home-assistant-js-websocket` 是否稳定可用（还是改用轻量自封装 WebSocket）；
   - 跨版本 HA（至少覆盖 1 个旧版如 2025.x 与 1 个新版如 2026.x）REST/WS 写接口的真实成功率；
   - `events.longPoll` 在真实 `state_changed` 场景下端到端唤醒延迟与内存占用；
   - 长期维护成本（工具数与测试量）是否显著优于“双模式远端 HTTP 插件（官方 MCP + `ha-mcp`）”。
2. WHEN 任一门禁指标不达标（例如写接口跨版本碎片化严重导致维护负担不可控）THEN System SHALL 支持无损切换为备选方案（轻量双模式远端 HTTP 插件 + 可选只读事件轮询），避免沉没成本。

## 成功定义

- 阶段 1（可行性 PoC）在真实 Docker Home Assistant 实例上跑通“零安装接入 + 控灯复核 + 非数值历史查询 + 自动化 CRUD + 门磁状态变化 3 秒内唤醒 Bot”全链路，形成明确的 **Go / No-Go 评审结论**。
- 若评审为 **Go**，阶段 2~3 交付的 `packages/plugins/home-assistant` 无需改动 `apps/server` / `apps/computer` / `packages/plugin-sdk` 宿主代码，即可在桌面/iOS/Android 三端正常配置使用并通过全套测试与包体预算门禁。
