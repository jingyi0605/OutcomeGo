# 设计文档 - Home Assistant 自研打包插件可行性研究

状态：Draft

## 1. 概述

### 1.1 目标

- 评估并设计一个完全收口在 `packages/plugins/home-assistant/` 内的 **Packaged stdio MCP + Skills** 插件，做到 **HA 侧零额外安装** 与 **OutcomeGo 宿主零改动**。
- 通过直连 HA 原生 **REST API + WebSocket API**，同时满足设备控制、全类型历史/排错、自动化/脚本/场景/Helper/仪表盘管理，以及**秒级设备事件主动唤醒 Bot**。
- 最大化复用开源社区成果（`home-assistant-js-websocket`、`homeassistant-ai/skills`、`ha-mcp` / `hass-mcp-server` 的接口与安全护栏模式），并给出清晰的 PoC 验证门禁与备选回退路径。

### 1.2 覆盖需求

- `requirements.md` 需求 1（HA 侧零安装接入与全版本兼容）
- `requirements.md` 需求 2（分层权限控制与安全护栏）
- `requirements.md` 需求 3（设备发现、控制与异步状态复核）
- `requirements.md` 需求 4（全类型历史、Logbook 与自动化排错）
- `requirements.md` 需求 5（自动化、脚本、场景、基础 Helper 与仪表盘管理）
- `requirements.md` 需求 6（基于原生 WebSocket 的设备变化秒级唤醒 Bot）
- `requirements.md` 需求 7（开源复用合规、中文本地化与多端一致体验）

### 1.3 技术约束

- **运行时**：OutcomeGo Bot Computer 容器内建 `bun`（1.4.x），由 `packages/plugins/scripts/generate.ts` 将 `connector/server.ts` 打包为单文件 ESM `connector/server.mjs`（零安装期包管理器依赖）。
- **宿主边界**：严格复用现有 `PluginEventPoller`（`apps/server/src/services/plugin/events.ts`）与 `McpManager`（`apps/computer/src/mcp-manager.ts`），不新增数据库表或宿主专属路由。
- **网络视角**：连接器运行在 Bot Computer 容器内，访问 HA 走容器网络与 `Spec 006.2` 局域网策略（支持局域网私有 IP、Tailscale、Docker 宿主与 HTTPS）。
- **认证方式**：HA 原生 Long-Lived Access Token（REST 走 `Authorization: Bearer <token>`，WS 走首帧 `{ "type": "auth", "access_token": "<token>" }`），凭据由 OutcomeGo 加密存储并仅通过进程环境变量注入给对应账号的 stdio 连接器。
- **协议兼容**：所有外部开源依赖与 Skill 必须为 MIT / Apache-2.0 等与 GPLv3 兼容的许可证。

## 2. 架构

### 2.1 系统结构

```text
[桌面 / iOS / Android]
   │  配置 HA_BASE_URL、HA_ACCESS_TOKEN、HA_ACCESS_PROFILE、HA_WATCH_RULES
   ▼
[OutcomeGo Server]
   ├── PluginService / PluginTransport ──(RPC)──▶ [Bot Computer: McpManager]
   └── PluginEventPoller (longPoll: true) ──(_host_events_poll, 20s 阻塞)──┐
                                                                           ▼
                                         [packages/plugins/home-assistant/connector/server.mjs]
                                           ├── 1. Policy Guard (权限档位 / 高危域白名单 / 脱敏)
                                           ├── 2. Capability Probe (HA 版本 & 接口能力探测)
                                           ├── 3. HA REST Client (/api/states, /api/services, /api/history, /api/config/*)
                                           ├── 4. HA WS Client (/api/websocket: 注册表 / traces / helpers / lovelace / events)
                                           └── 5. Event Bridge (过滤 + 防抖 + 去重 + 内存环形缓冲区 + Long-Poll 唤醒)
                                                           │
                                                           │ HTTPS / LAN HTTP / Tailscale
                                                           ▼
                                            [用户 Home Assistant 实例 (2023~2026+)]
                                              ├── 原生 REST API (/api/*)
                                              └── 原生 WebSocket API (/api/websocket)
```

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `connector/config.ts` | 解析与校验 `HA_BASE_URL`、`HA_ACCESS_TOKEN`、`HA_ACCESS_PROFILE`、`HA_ALLOWED_HIGH_RISK_DOMAINS`、`HA_WATCH_RULES` | 进程环境变量 | 强类型配置对象或标准化启动错误 |
| `connector/rest-client.ts` | 封装 HA REST API（状态、服务调用、历史、Logbook、错误日志、摄像头抓拍、自动化/脚本/场景配置接口），统一超时与脱敏 | 方法、路径、参数、AbortSignal | 解析后的 JSON / 文本 / 受限图像数据 |
| `connector/ws-client.ts` | 维护单一 HA WebSocket 长连接（优先复用 `home-assistant-js-websocket`，降级回退轻量原生 Bun WebSocket 客户端），负责认证、心跳、断线重连、WS RPC 与事件订阅 | WS URL、Token、订阅回调 | WS RPC 响应、实时事件流 |
| `connector/capabilities.ts` | 启动时调用 `/api/config` 获取 HA 版本与已加载组件（`components`），缓存可用能力标记（如 `recorder`、`lovelace`、`automation`、`camera`、`trace`） | HA config 响应 | `HaCapabilities` 能力画像 |
| `connector/policy.ts` | 按 `HA_ACCESS_PROFILE`（`read_only` / `device_control` / `admin`）裁剪工具清单，拦截高危域（`lock`、`alarm_control_panel` 等）与受限操作 | 工具名、调用参数、配置档位 | 放行或明确权限拒绝错误 |
| `connector/event-bridge.ts` | 将 HA `state_changed` / `automation_triggered` / 自定义事件经规则过滤、防抖、去重后写入有界环形队列，并响应 `_host_events_poll` 长轮询 | HA WS 事件、游标 `cursor` | `{ events: PluginEvent[], cursor }` |
| `connector/tools/*.ts` | 按 5 大域注册精简高内聚 MCP 工具（约 22~28 个）及 1 个 `outcomego/hostOnly` 隐藏工具 `_host_events_poll` | MCP `tools/call` 参数 | 精简结构化结果与必要写前快照 |
| `skills/*` | 复用 `homeassistant-ai/skills` 最佳实践 + 自研 `home-assistant-device-control` 与 `home-assistant-events` | Bot 读取 | 领域指导、状态复核策略与事件订阅模板 |

### 2.3 关键流程

#### 2.3.1 连接初始化与能力探测流程

1. 用户在 OutcomeGo 插件页保存 `HA_BASE_URL`、`HA_ACCESS_TOKEN`（可选修改 `HA_ACCESS_PROFILE`，默认 `device_control`）并点击连接。
2. `McpManager` 在 Bot Computer 中拉起 `bun connector/server.mjs`。
3. 连接器校验 URL 格式（允许 `http://`/`https://`，拒绝内嵌凭据、非 HTTP 协议与 fragment），请求 `GET /api/config` 验证 Token 有效性；若返回 401/403，以 `Authentication failed: ...` 前缀失败，促使宿主准确置为 `needs_auth`（返回 409 而非踢出登录）。
4. 从 `/api/config` 提取 `version`、`time_zone`、`unit_system` 与 `components` 列表，生成 `HaCapabilities`，并结合 `HA_ACCESS_PROFILE` 动态决定 `tools/list` 暴露的工具集合。
5. 异步建立 `/api/websocket` 长连接（连接失败不阻塞基础 REST 工具发现，但记录通道降级状态并后台退避重连）。

#### 2.3.2 实时设备事件经 `events.longPoll` 唤醒 Bot 流程

1. OutcomeGo Server 启动 `PluginEventPoller`（`apps/server/src/services/plugin/events.ts`），发现连接声明了 `events: { pollTool: "_host_events_poll", source: "plugin", longPoll: true }`，随即向连接器发起 `_host_events_poll({ cursor })` 长轮询（阻塞等待最多 20 秒）。
2. 连接器的 `event-bridge.ts` 在 WS 建连成功后，按 `HA_WATCH_RULES`（以及 Bot 通过 `ha_watch_manage` 运行时补充的监听规则）订阅 HA 的 `state_changed` / `automation_triggered` 或直接使用 HA 原生 `subscribe_trigger`（优势：由 HA 服务端在触发条件满足时才发事件，大幅降低网络噪声）。
3. 当匹配事件到达（例如 `binary_sensor.front_door` 由 `off -> on` 持续满足规则），`event-bridge.ts` 执行：
   - **过滤**：丢弃未命中规则或状态未实质变更（仅属性时间戳刷新）的噪声事件；
   - **防抖/限流**：同一 `entity_id` 在冷却窗口（默认 5 秒，可按规则配置）内合并或限流；
   - **标准化**：生成稳定事件 ID（如 `ha:<entity_id>:<last_changed_ms>`，满足 `MAX_PLUGIN_EVENT_ID_LENGTH <= 150`）、`kind`（如 `state_changed` / `automation_triggered`）、`resourceId`（`entity_id` 或 `area:<area_id>`）、`occurredAt`、`text`（人类与模型可读摘要）；
   - **唤醒**：写入环形缓冲（容量如 500 条）并立即 resolve 挂起的 `_host_events_poll` Promise。
4. `PluginEventPoller` 收到事件后按 `plugin:home-assistant:<connectionId>:<id>` 命名空间去重并派发给匹配的 Bot Routine（例如订阅 `{ "type": "plugin", "plugin": "home-assistant", "resourceIds": ["binary_sensor.front_door"] }`），Bot 在 1~3 秒内唤醒并处理。

#### 2.3.3 受控管理写入与回滚保护流程（`admin` 档位）

1. Bot 调用如 `ha_automation_save` / `ha_dashboard_save` 时，连接器先经 `policy.ts` 校验当前档位为 `admin`。
2. 写入前自动拉取目标对象当前配置（如 `GET /api/config/automation/config/<id>` 或 WS `lovelace/config`），将旧配置摘要/JSON 存入连接器内存最近快照栈（或按需回传给调用结果作为 `previousConfig`）。
3. 执行写入并按需调用对应 reload service（如 `automation/reload`），再二次回读确认目标已生效。
4. 若写入校验失败，返回 HA 原始错误细节并保持原配置未受损。

## 3. 组件和接口

### 3.1 开源复用评估与集成点

覆盖需求：1、3、4、5、7

1. **WebSocket 协议层（优先复用 `home-assistant-js-websocket` v9.10.0，Apache-2.0）**
   - 优点：HA 官方维护、零运行时依赖、内置 `createLongLivedTokenAuth`、`createConnection`、自动重连、Ping/Pong 心跳与类型定义。
   - **PoC 必测风险点**：该库最初面向浏览器设计，需在阶段 1 实测 `bun build --target bun` 打包后在 Bun 1.4 环境下是否能无 Polyfill 直接使用全局 `WebSocket`（并验证 `createLongLivedTokenAuth` 在无 `window` 环境下是否异常）。若发现浏览器全局耦合，立即改用约 180 行纯 Bun `WebSocket` 薄封装（HA WS 协议本身仅 5 种消息帧：`auth_required` / `auth` / `auth_ok` / `result` / `event`，复杂度极低）。
2. **领域知识层（复用 `homeassistant-ai/skills`，MIT）**
   - 直接按 `upstream.json` 固定 commit 引入 `home-assistant-best-practices` 技能及其按需读取的 `references/`（注意评估总文件体积对 `registry.json` 与桌面包体预算的影响，必要时裁剪与原生 API 无关的文档如 AppDaemon）。
   - 配套自研 2 个精简 Skill：
     - `home-assistant-device-control`：规范设备控制后的状态复核（5s + 10s 策略）与安全确认；
     - `home-assistant-events`：指导 Bot 如何引导用户配置监听规则，并用 OutcomeGo Routine 订阅 `{ type: "plugin", plugin: "home-assistant", resourceIds: [...] }`。
3. **工具设计与安全模式（借鉴 `homeassistant-ai/ha-mcp` & `ganhammar/hass-mcp-server`，MIT）**
   - 不照搬 `ha-mcp` 的 87 个细粒度工具，而是将同类操作按动作聚合为 **24 个左右高内聚工具**，既保有同等覆盖率又把工具 Schema Token 占用压低 60%+。

### 3.2 插件清单与配置结构

覆盖需求：1、2、6、7

#### 3.2.1 `setup.fields`（与 `siyuan` / `codex-host` 同风格）

| 字段 key | 类型 | 必填 | secret | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `HA_BASE_URL` | `string` | 是 | 否 | — | HA 访问地址，如 `http://192.168.1.50:8123`、`http://100.x.y.z:8123` 或 `https://home.example.com` |
| `HA_ACCESS_TOKEN` | `string` | 是 | 是 | — | HA 个人资料 → 安全 → 长效访问令牌（仅注入连接器环境变量） |
| `HA_ACCESS_PROFILE` | `string` (enum) | 否 | 否 | `device_control` | 权限档位：`read_only` / `device_control` / `admin` |
| `HA_ALLOWED_HIGH_RISK_DOMAINS` | `string` | 否 | 否 | `""` | 逗号分隔放行的高危域，如 `lock,alarm_control_panel`（默认留空即禁止） |
| `HA_WATCH_RULES` | `string` | 否 | 否 | `""` | 可选 JSON/简写监听规则（如监听门磁、漏水、离家告警等触发 Bot 唤醒） |

#### 3.2.2 `plugin.json` 事件声明

```json
"events": {
  "pollTool": "_host_events_poll",
  "source": "plugin",
  "longPoll": true
}
```

> 注：该声明完全匹配 `packages/plugin-sdk/src/manifest.ts` 与 `apps/server/src/services/plugin/events.ts` 现有契约，无需修改宿主代码。

### 3.3 工具契约分层规划（拟定 24 + 1 个工具）

覆盖需求：2、3、4、5、6

| 分组 | 工具清单（示例命名） | 风险等级 | 开放档位 | 底层 HA 原生接口 |
| --- | --- | --- | --- | --- |
| **系统与总览（3）** | `ha_system_info`、`ha_search_entities`、`ha_list_topology`（区域/楼层/标签/设备汇总） | `read` | 全部 | REST `/api/config` + WS `config/*_registry/list` + `/api/states` |
| **状态与控制（4）** | `ha_get_states`、`ha_call_service`、`ha_control_device`（带可选等待确认）、`ha_list_services` | `read` / `write` | `read_only` 仅读；`device_control`+ 全开 | REST `/api/states/*`、`/api/services/*`、`/api/services` |
| **历史与诊断（5）** | `ha_get_history`（全类型实体）、`ha_get_logbook`、`ha_get_statistics`、`ha_get_traces`、`ha_get_error_log` | `read` | 全部 | REST `/api/history/period`、`/api/logbook`、`/api/error_log`；WS `recorder/statistics_during_period`、`trace/list`、`trace/get` |
| **媒体与模板（2）** | `ha_get_camera_snapshot`、`ha_render_template` | `read` | 全部（摄像头可配开关） | REST `/api/camera_proxy/<entity_id>`、`/api/template` |
| **自动化/脚本/场景（5）** | `ha_list_automations_scripts_scenes`、`ha_get_automation_config`、`ha_save_automation`、`ha_save_script`、`ha_save_scene`（含删除参数或独立 delete 工具） | `read` / `write` / `destructive` | 读：全部；写/删：仅 `admin` | REST `/api/config/{automation,script,scene}/config/<id>` + WS `config/entity_registry/*` |
| **Helper 与注册表（3）** | `ha_manage_helper`（list/create/update/delete 基础 Helper）、`ha_manage_organization`（区域/楼层/标签）、`ha_update_entity_device`（改名/分配区域） | `write` / `destructive` | 仅 `admin` | WS `input_*/{list,create,update,delete}`、`config/{area,floor,label,entity,device}_registry/*` |
| **仪表盘（2）** | `ha_get_dashboard`、`ha_save_dashboard` | `read` / `write` | 读：全部；写：仅 `admin` | WS `lovelace/dashboards/list`、`lovelace/config`、`lovelace/config/save` |
| **宿主事件隐藏工具（1）** | `_host_events_poll`（`annotations: { "outcomego/hostOnly": true }`） | `read` | 宿主专用，对模型隐藏 | 内部 `event-bridge.ts` 缓冲队列 |

> 注：以上工具数为设计上限（24 个模型可见工具 + 1 个宿主隐藏工具），PoC 阶段先实现最小闭环子集验证，MVP 阶段再补齐。

## 4. 数据与状态模型

### 4.1 事件缓冲与游标设计

- 连接器内存维护：
  - `sequence: number`（单调递增序号，供 cursor 追踪）；
  - `buffer: BufferedHaEvent[]`（有界环形数组，上限 500 条，超出丢弃最旧并记录溢出计数）；
  - `lastEmittedAt: Map<string, number>`（按 `entity_id + ruleId` 记录最近触发时间用于防抖与冷却）；
  - `waiters: Set<() => void>`（挂起中的 `_host_events_poll` 唤醒句柄）。
- `cursor` 格式：`{ bootId: string, seq: number }`。
  - 若连接器重启导致 `bootId` 变化，视为新会话起点，不回放旧事件，直接从当前实时订阅开始等待，避免重启后触发历史消息风暴。

### 4.2 WebSocket 连接状态流转

| 状态 | 含义 | 进入条件 | 退出条件 |
| --- | --- | --- | --- |
| `disconnected` | 未建立 WS 连接 | 进程启动 / 主动关闭 | 发起连接 → `connecting` |
| `connecting` | 正在握手与 Token 认证 | 发起 WS 建连 | 收到 `auth_ok` → `connected`；`auth_invalid` → `auth_failed`；网络超时 → `reconnecting` |
| `connected` | WS 就绪且订阅生效 | `auth_ok` 且完成订阅注册 | 心跳超时/对端断开 → `reconnecting` |
| `reconnecting` | 指数退避重连中（1s→2s→5s→15s→30s） | 临时网络中断 / HA 重启 | 重连成功 → `connected`；收到 `auth_invalid` → `auth_failed` |
| `auth_failed` | Token 被 HA 拒绝（终态，停止盲目重连） | 收到 `auth_invalid` 或 REST 401 | 账号更新凭据并重启连接器 |

## 5. 错误处理

### 5.1 错误类型与分类映射

- **鉴权错误（401 / 403 / `auth_invalid`）**：统一返回 `Authentication failed: Home Assistant rejected the access token...`，触发 OutcomeGo `plugin-service.ts` 将连接状态置为 `needs_auth` 并向客户端返回 `409 plugin_auth_failed`（已在第一批修复，不会踢出登录）。
- **权限档位拦截**：返回明确可读提示（例如“当前账号为 `device_control` 档位，不允许修改自动化，如需操作请在账号设置切换为 `admin`”），不发起外部请求。
- **HA 版本/能力不支持**：如旧版 HA 缺少 `floor_registry` 或仪表盘为 YAML 模式，返回结构化 `unsupported` 说明与替代建议（如生成 YAML 给用户粘贴）。
- **网络/超时错误**：REST 单次默认 15s 超时（历史查询放宽至 30s），WS RPC 默认 15s 超时，所有错误消息经 secret 脱敏器清洗，确保 Token 绝不外泄。

## 6. 正确性属性

### 6.1 属性 1：凭据零泄露不变量

*对于任何* 正常返回、异常堆栈、日志输出或写前快照，系统都不得包含 `HA_ACCESS_TOKEN` 原文。

**验证需求：** 需求 1.2、非功能需求 2.1

### 6.2 属性 2：权限档位不可绕过不变量

*对于任何* 处于 `read_only` 或 `device_control` 档位的账号，即使模型直接构造未在 `tools/list` 暴露的工具名调用 `tools/call`，`policy.ts` 也必须在服务端执行拦截并返回权限拒绝，且对默认未放行的高危域（如 `lock`、`alarm_control_panel`）同样拒绝写操作。

**验证需求：** 需求 2.1、需求 2.2

### 6.3 属性 3：事件不风暴与幂等去重不变量

*对于任何* 高频刷新的传感器（例如 1Hz 功率上报），未命中监听规则或处于冷却窗口内的事件不得进入 `_host_events_poll` 返回列表；每条输出事件的 `id` 必须稳定且长度 ≤ 150 字符，确保 `PluginEventPoller` 去重生效。

**验证需求：** 需求 6.2、需求 6.3

## 7. 测试策略

### 7.1 单元测试（Mock HA REST + WS Server）

- `connector/config.ts`：URL 合法性（LAN IP / Tailscale / `.local` / HTTPS / 拒内嵌凭据 / 拒非 HTTP）、档位解析与规则解析测试。
- `connector/policy.ts`：三档权限工具裁剪、直接调用越权拦截、高危域白名单测试。
- `connector/event-bridge.ts`：过滤、防抖、冷却、环形队列溢出、重启 `bootId` 游标切换、长轮询及时唤醒与超时返回空列表测试。
- 工具层：全部核心工具的参数校验、大结果截断、Token 脱敏与写前快照返回测试。

### 7.2 集成测试（真实 Docker Home Assistant 容器）

- 使用官方 `ghcr.io/home-assistant/home-assistant` 容器（至少覆盖 1 个稳定版 + 1 个旧版如 `2025.x`）作为隔离测试环境：
  - 验证 REST + WS 零安装建连、实体搜索、服务调用与状态复核；
  - 验证非数值实体历史与 Logbook 查询；
  - 验证自动化/Helper/Lovelace 的创建-读取-修改-删除完整闭环；
  - 模拟状态变化验证 `_host_events_poll` 在 3 秒内收到标准化事件，并在 HA 容器重启后自动重连恢复订阅。

### 7.3 OutcomeGo 宿主联调测试

- 通过 `packages/plugins/scripts/generate.ts` 打包验证；
- 在 OutcomeGo 隔离栈上测试安装、中文配置界面、桌面/iOS/Android 图标展示、创建 `type: "plugin"` Routine 监听 HA 实体并验证真实触发 Bot 通知；
- 运行 `outcomego-marketplace.test.ts` 与 `bun desktop:performance` 预算检查。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| 需求 1（零安装与全版本兼容） | §2.3.1、§3.2、§5.1 | 配置单测 + 跨版本 HA Docker 集成测试 |
| 需求 2（分层权限与安全护栏） | §2.2(`policy.ts`)、§2.3.3、§6.2 | 权限档位与越权拦截单测 |
| 需求 3（设备控制与状态复核） | §3.3、§3.1(`skills`) | Mock/真实 HA 控灯与摄像头抓拍测试 |
| 需求 4（全类型历史与排错） | §3.3 | 非数值历史、Logbook、Trace 集成测试 |
| 需求 5（自动化/Helper/仪表盘管理） | §2.3.3、§3.3 | `admin` 档位 CRUD + YAML 模式降级测试 |
| 需求 6（WS 秒级事件唤醒） | §2.3.2、§4.1、§4.2、§6.3 | EventBridge 单测 + 真实 HA 状态变化唤醒联调 |
| 需求 7（开源合规与多端配套） | §3.1、§3.2 | `generate.ts`、`outcomego-marketplace.test.ts`、`desktop:performance` |

## 8. 风险与待确认项

### 8.1 核心技术与维护风险

1. **HA 私有/半公开 WebSocket 命令的跨版本稳定性**：
   - REST `/api/states`、`/api/services`、`/api/history`、`/api/config/{automation,script,scene}/config/<id>` 极为稳定；
   - 但部分 WS 管理命令（如 `lovelace/config/save`、`input_*/create`、`trace/get`、Entity/Device Registry 参数细节）在 HA 大版本迭代中偶有字段微调，需要用能力探测 + 清晰错误降级兜底，并控制写工具的维护面。
2. **订阅规则如何与 Bot Routine 联动（架构关键点）**：
   - OutcomeGo 当前的 `PluginEventPoller` 只传 `{ cursor }` 给 `_host_events_poll`，并不自动把“哪些 Routine 订阅了哪些 `resourceIds`”下发给连接器。
   - 因此阶段 1 PoC 需验证两种可行方式：
     - **方式 A**：通过账号配置字段 `HA_WATCH_RULES` 声明监听域/实体/规则（简单、零宿主改动、进程重启不丢）；
     - **方式 B**：增加一个管理工具 `ha_watch_manage` 将 Bot 动态创建的监听规则持久化到连接器可写状态文件（或由 Bot 引导用户在配置页填写），重启后自动加载。
3. **长连接进程生命周期与 Bot Computer 空闲休眠**：
   - 需核实 `apps/computer/src/mcp-manager.ts` 对带 `events.longPoll: true` 的 Packaged stdio 插件是否保活（参考 `codex-host` 线上表现），避免空闲回收导致事件漏报。
4. **`homeassistant-ai/skills` 体积对包体预算的影响**：
   - 完整引入 17 份参考文档约 7,000 行（~250KB 文本），需在阶段 1 确认是否会冲击桌面端渲染包体或服务端 `/api/plugins` 响应大小，必要时精选高频参考文档。

### 8.2 待确认项（需在 PoC 评审后定案）

1. **监听规则入口**：首版采用“账号配置 `HA_WATCH_RULES` + `ha_watch_manage` 持久化文件”还是仅采用其一？
2. **默认权限档位**：新装账号默认设为 `device_control` 还是 `read_only`？
3. **是否保留“远端 MCP 兼容模式”**：若用户在 HA 侧已经装了 `homeassistant-ai/ha-mcp` 或官方 MCP，本插件是只做纯原生 REST+WS，还是后续作为双模式扩展？
4. **首版管理能力范围**：MVP 是否先做「设备控制 + 全历史/排错 + 自动化/场景/基础 Helper + 事件唤醒」，将「Lovelace 仪表盘编辑」放到 v0.2？
