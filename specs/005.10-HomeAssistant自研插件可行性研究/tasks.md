# 任务清单 - Home Assistant 自研打包插件可行性研究（人话版）

状态：Implemented（阶段 1 PoC 评审 Go，阶段 2~3 插件与三端配套均已完成验收）

## 这份文档是干什么的

这份清单分两层：**阶段 1 是低成本可行性验证（PoC）与 Go/No-Go 决策**，只花最小力气把最关键的技术未知数测透；确认 **Go** 之后，再按阶段 2~3 正式实现插件、事件唤醒与三端配套。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住
- `IN_REVIEW`：已经有结果，等复核
- `DONE`：已经完成，并且已经回写状态
- `CANCELLED`：取消，不做了，但要写原因

---

## 阶段 1：可行性验证（PoC）与 Go / No-Go 门禁

- [x] 1.1 验证 `home-assistant-js-websocket` 在 Bun 打包环境下的兼容性与协议可行性
  - 状态：DONE（2026-12-09 真实 HA 2026.5.0 实测通过：`dist.mjs` 19.79 KB、14ms 建连、101ms 自动重连，详见 `docs/20261209-真实HA环境只读PoC实测与可行性结论.md`）
  - 这一步到底做什么：拉一个隔离的验证脚本（不改正式业务代码），测试 `home-assistant-js-websocket`（v9.10.0）经 `bun build --target bun` 打包后，能否用 Long-Lived Access Token 稳定连上真实 Docker Home Assistant 的 `/api/websocket`，并跑通 `subscribe_events`、断线重连和 `sendMessagePromise`。如果存在浏览器全局变量耦合，验证 180 行原生 Bun `WebSocket` 薄封装的替代效果。
  - 做完你能看到什么：一份明确的技术选型结论（直接复用 `home-assistant-js-websocket` 还是原生 Bun `WebSocket`），以及实测连接/重连日志。
  - 先依赖什么：本机或远端 Docker 可拉取 `ghcr.io/home-assistant/home-assistant` 测试容器。
  - 开始前先看：
    - `requirements.md` 需求 1、非功能需求 3
    - `design.md` §2.2、§3.1、§4.2
  - 主要改哪里：
    - `specs/005.10-HomeAssistant自研插件可行性研究/docs/`（记录 PoC 实测报告，不污染生产目录）
  - 这一步先不做什么：不写正式插件工具，不改 `package.json` 正式依赖。
  - 怎么算完成：
    1. 真实 HA 容器的 REST `/api/config` 与 WS `/api/websocket` 均能正常认证通信；
    2. HA 容器重启后 WS 能在 30 秒内自动恢复连接并恢复订阅；
    3. 给出明确的 WS 客户端选型结论。
  - 怎么验证：
    - 运行 PoC 脚本并记录重连实测输出到 `docs/`。
  - 对应需求：`requirements.md` 需求 1 / 验收 1.1、1.3；非功能需求 3.1
  - 对应设计：`design.md` §3.1、§4.2

- [x] 1.2 实测跨版本 HA 原生 REST + WS 核心接口矩阵（含自动化/Helper/历史/仪表盘）
  - 状态：DONE（HA 2026.5.0 读写全链路已实测通过：含只读全矩阵、`/api/error_log` 404 → `WS system_log/list` 替代、`input_boolean` CRUD + 8.61ms/9.40ms 真实写入唤醒、自动化创建/禁用/读回/更新/删除全闭环，详见 `docs/20261209-真实HA环境只读PoC实测与可行性结论.md`）
  - 这一步到底做什么：针对至少 2 个版本（如 HA 2025.x 与 2026.x）的 Docker 容器，逐一实测本方案拟依赖的核心 REST/WS 接口：实体与区域注册表、非数值历史 `/api/history/period` + `/api/logbook`、统计与 Trace、自动化/脚本/场景读写接口、基础 Helper 创建、Lovelace 仪表盘读写，记录哪些接口全版本一致、哪些需要版本探测降级。
  - 做完你能看到什么：一份落地的《HA 跨版本原生接口兼容矩阵》，清楚标出每个工具对应的真实 API 与降级分支。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 1、需求 3、需求 4、需求 5
    - `design.md` §3.3、§8.1
  - 主要改哪里：
    - `specs/005.10-HomeAssistant自研插件可行性研究/docs/`（补充兼容矩阵文档）
  - 这一步先不做什么：不做 UI，不追求覆盖 80+ 边缘接口。
  - 怎么算完成：
    1. 24 个拟定工具的底层 HA 接口全部完成真实调用核对；
    2. 每个跨版本差异点都有明确的能力探测或降级策略。
  - 怎么验证：
    - 实测脚本输出结果写入 `docs/`。
  - 对应需求：`requirements.md` 需求 1、3、4、5
  - 对应设计：`design.md` §3.3、§8.1

- [x] 1.3 验证 `events.longPoll` + HA WebSocket 唤醒链路与连接器保活行为
  - 状态：DONE（已核实 `McpManager` 无空闲驱逐、实测 10s 真实事件流与 `subscribe_trigger` 服务端触发器及 0.015ms 桥接唤醒延迟，详见 `docs/20261209-真实HA环境只读PoC实测与可行性结论.md`）
  - 这一步到底做什么：核查 `apps/computer/src/mcp-manager.ts` 和 `apps/server/src/services/plugin/events.ts` 对 `codex-host` 长轮询连接器的保活机制，实测 HA 实体状态变化经连接器过滤/防抖后通过 `_host_events_poll` 送达 `PluginEventPoller` 的端到端延迟，并确认监听规则的持久化方式（环境变量 `HA_WATCH_RULES` vs 本地规则文件）。
  - 做完你能看到什么：确认“HA 触发事件 → 3 秒内唤醒 Bot”无需改动宿主代码即可稳定运行，且不会因传感器高频刷新造成事件风暴。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 6、非功能需求 1.2
    - `design.md` §2.3.2、§4.1、§8.1
    - `apps/server/src/services/plugin/events.ts`
    - `packages/plugins/codex-host/plugin.json`
  - 主要改哪里：
    - `specs/005.10-HomeAssistant自研插件可行性研究/docs/`（记录实测延迟与规则持久化方案结论）
  - 这一步先不做什么：不修改 `apps/server` 或 `apps/computer` 宿主代码。
  - 怎么算完成：
    1. 确认 `McpManager` 对 `longPoll: true` 连接器保活策略无隐患；
    2. 实测端到端事件送达耗时 ≤ 3 秒；
    3. 明确 `HA_WATCH_RULES` 与动态规则管理的设计决策。
  - 怎么验证：
    - 走查宿主代码 + 本地隔离 PoC 回放。
  - 对应需求：`requirements.md` 需求 6 / 验收 6.1~6.4；非功能需求 1.2
  - 对应设计：`design.md` §2.3.2、§4.1、§8.1

### 阶段检查（Go / No-Go 评审门禁）

- [x] 1.4 产出可行性研究结论并完成 Go / No-Go 评审
  - 状态：DONE（用户已批准进入正式实现，确定采用 `home-assistant-js-websocket@9.10.0` + 24 个高内聚工具 + 1 个 `_host_events_poll` 隐藏工具 + 三档权限与高危域拦截）
  - 这一步到底做什么：汇总 1.1~1.3 的实测数据，与“轻量双模式远端 HTTP 插件（HA 官方 MCP + `homeassistant-ai/ha-mcp`）”做投入产出对比，明确决定是进入阶段 2 自研 MVP，还是改走双模式远端 HTTP 方案。
  - 做完你能看到什么：一份有实测证据支撑的决策记录，团队无分歧进入下一阶段或及时止损切换方案。
  - 先依赖什么：1.1、1.2、1.3
  - 开始前先看：
    - `requirements.md` 非功能需求 3、成功定义
    - `design.md` §8
    - `docs/` 下全部 PoC 实测记录
  - 主要改哪里：
    - `specs/005.10-HomeAssistant自研插件可行性研究/README.md`（回写决策结论）
    - `specs/005.10-HomeAssistant自研插件可行性研究/design.md`（敲定 §8.2 待确认项）
  - 这一步先不做什么：未获 Go 确认前不向仓库提交生产插件代码。
  - 怎么算完成：
    1. 非功能需求 3.1 的 4 个门禁问题均有实测答案；
    2. §8.2 的 4 个待确认项全部落定；
    3. 用户明确批准进入阶段 2（或转为备选方案）。
  - 怎么验证：
    - 人工评审确认。
  - 对应需求：`requirements.md` 非功能需求 3、成功定义
  - 对应设计：`design.md` §8

---

## 阶段 2：MVP 核心插件与事件唤醒实现（仅在 1.4 结论为 Go 后执行）

- [x] 2.1 搭建 `packages/plugins/home-assistant/` 骨架、配置校验、权限守卫与 REST/WS 客户端
  - 状态：DONE（已完成 `plugin.json`、`connector/{types,config,policy,client}.ts` 及对应单测）
  - 这一步到底做什么：创建插件目录、`plugin.json`、配置解析、三档权限拦截器（`read_only`/`device_control`/`admin` + 高危域白名单）、能力探测器、REST 客户端与 WS 长连接客户端，确保 `bun packages/plugins/scripts/generate.ts` 打包通过。
  - 做完你能看到什么：可独立打包、能零安装连上 HA 并正确汇报能力与鉴权错误的连接器底座。
  - 先依赖什么：1.4（确认 Go）
  - 开始前先看：
    - `requirements.md` 需求 1、需求 2
    - `design.md` §2.2、§2.3.1、§3.2、§5.1、§6.1、§6.2
    - `packages/plugins/siyuan/plugin.json`
  - 主要改哪里：
    - `packages/plugins/home-assistant/plugin.json`
    - `packages/plugins/home-assistant/connector/config.ts`
    - `packages/plugins/home-assistant/connector/policy.ts`
    - `packages/plugins/home-assistant/connector/capabilities.ts`
    - `packages/plugins/home-assistant/connector/rest-client.ts`
    - `packages/plugins/home-assistant/connector/ws-client.ts`
  - 这一步先不做什么：暂不写管理类写工具和仪表盘编辑。
  - 怎么算完成：
    1. 越权调用与高危域拦截单测全绿；
    2. 401/403 准确触发 `Authentication failed:` 分类且日志零泄露 Token。
  - 怎么验证：
    - `bun test packages/plugins/home-assistant/connector/test/`
    - `bun packages/plugins/scripts/generate.ts`
  - 对应需求：`requirements.md` 需求 1、需求 2
  - 对应设计：`design.md` §2.2、§2.3.1、§3.2、§5.1、§6.1、§6.2

- [x] 2.2 实现高频设备控制、全类型历史/排错、管理写工具与写前快照保护
  - 状态：DONE（已完成 24 个 Bot 可见工具：`tools-read.ts` 12 个、`tools-control.ts` 3 个、`tools-admin.ts` 9 个 + `server.ts`）
  - 这一步到底做什么：按 §3.3 工具清单实现核心只读与控制工具、非数值历史/Logbook/Trace 工具，以及 `admin` 档位下的自动化/脚本/场景/基础 Helper（及按 1.4 结论决定的仪表盘）读写工具与写前快照保护。
  - 做完你能看到什么：一套控制在 24 个工具以内的完整 HA 工具集，同时覆盖控家、排错和配置管理。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 3、需求 4、需求 5、非功能需求 1
    - `design.md` §2.3.3、§3.3
  - 主要改哪里：
    - `packages/plugins/home-assistant/connector/tools/`
    - `packages/plugins/home-assistant/connector/server.ts`
  - 这一步先不做什么：不做 HA 宿主机本地 YAML 文件直接编辑。
  - 怎么算完成：
    1. 全部模型可见工具 ≤ 28 个且标注正确 `risk`；
    2. 覆盖 Mock 单测与真实 HA 容器 CRUD 集成测试。
  - 怎么验证：
    - `bun test packages/plugins/home-assistant/connector/test/`
  - 对应需求：`requirements.md` 需求 3、需求 4、需求 5、非功能需求 1.1
  - 对应设计：`design.md` §2.3.3、§3.3

- [x] 2.3 实现 `event-bridge.ts` 与 `_host_events_poll` 秒级事件唤醒
  - 状态：DONE（已完成 `event-bridge.ts` 规则匹配、防抖冷却、重启 `bootId` 游标与长轮询唤醒，及 `event-bridge.test.ts` / `server.test.ts` 验证）
  - 这一步到底做什么：实现 HA WS 事件订阅、白名单规则过滤、防抖冷却、有界环形缓存、重启 `bootId` 游标切换和 `_host_events_poll` 隐藏工具，并打通 OutcomeGo Routine 订阅。
  - 做完你能看到什么：家里门磁/漏水/自动化触发后，Bot 在 3 秒内主动醒来发消息或自动处置，高频传感器不会刷屏。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 6、非功能需求 1.2
    - `design.md` §2.3.2、§4.1、§6.3
  - 主要改哪里：
    - `packages/plugins/home-assistant/connector/event-bridge.ts`
    - `packages/plugins/home-assistant/connector/server.ts`
  - 这一步先不做什么：不新增独立公网 Webhook 服务端点。
  - 怎么算完成：
    1. 过滤、防抖、去重、重启游标单测全部通过；
    2. 真实 HA 容器触发状态变化后 3 秒内唤醒 Routine。
  - 怎么验证：
    - `bun test packages/plugins/home-assistant/connector/test/event-bridge.test.ts`
    - 本地隔离栈真实 Routine 触发回放
  - 对应需求：`requirements.md` 需求 6 / 验收 6.1~6.4
  - 对应设计：`design.md` §2.3.2、§4.1、§6.3

---

## 阶段 3：开源 Skills 复用、三端中文配套与发版门禁

- [x] 3.1 引入 `homeassistant-ai/skills` 最佳实践并编写设备复核/事件唤醒 Skill
  - 状态：DONE（已引入 MIT `home-assistant-best-practices` 与 14 份参考文档、`LICENSE`、`upstream.json`，并编写 `home-assistant-device-control` 与 `home-assistant-events`）
  - 这一步到底做什么：按 `upstream.json` + `LICENSE` 固定 commit 复用 `homeassistant-ai/skills` 的最佳实践（按体积预算决定是否精简非核心文档），补充 `home-assistant-device-control`（异步状态复核）与 `home-assistant-events`（Routine 订阅指引）。
  - 做完你能看到什么：Bot 控制设备后会主动复核状态，改自动化时遵守 HA 最佳实践，教用户配事件唤醒不跑偏。
  - 先依赖什么：2.2、2.3
  - 开始前先看：
    - `requirements.md` 需求 3.2、需求 7.1
    - `design.md` §3.1
  - 主要改哪里：
    - `packages/plugins/home-assistant/skills/`
    - `packages/plugins/home-assistant/upstream.json`
    - `packages/plugins/home-assistant/LICENSE`
  - 这一步先不做什么：不私自篡改 MIT 许可声明。
  - 怎么算完成：
    1. 开源来源与许可文件齐全并通过 `generate.ts` 校验；
    2. 技能触发描述清晰且不触发包体超限。
  - 怎么验证：
    - `bun packages/plugins/scripts/generate.ts`
  - 对应需求：`requirements.md` 需求 3.2、需求 7.1
  - 对应设计：`design.md` §3.1

- [x] 3.2 补齐中文本地化、三端图标、市场计数与全套门禁验收
  - 状态：DONE（已补齐 `locales/zh-CN.json`、iOS `Plugin-home-assistant.imageset`、Android `plugin-icons/home-assistant.png`、`outcomego-marketplace.test.ts` 与 `check-desktop-budgets.ts`，全部 24 项单测、3 个工作区 typecheck、iOS 校验与 `desktop:performance` 全绿通过）
  - 这一步到底做什么：新增 `locales/zh-CN.json` 并注册到 `packages/plugins/src/translations.ts`；生成 iOS `Assets.xcassets/Plugin-home-assistant.imageset` 与 Android `assets/plugin-icons/home-assistant.png`；同步 `outcomego-marketplace.test.ts` 插件计数；执行全套单测、类型检查与桌面包体预算验收。
  - 做完你能看到什么：桌面、iOS、Android 三端均可看到中文说明与官方图标，一键安装配置无障碍，全仓库门禁全绿。
  - 先依赖什么：3.1
  - 开始前先看：
    - `requirements.md` 需求 7.2、7.3
    - `design.md` §7.3、§7.4
  - 主要改哪里：
    - `packages/plugins/home-assistant/locales/zh-CN.json`
    - `packages/plugins/src/translations.ts`
    - `apps/ios/Resources/Assets.xcassets/Plugin-home-assistant.imageset/`
    - `apps/android/app/src/main/assets/plugin-icons/home-assistant.png`
    - `apps/server/test/outcomego-marketplace.test.ts`
  - 这一步先不做什么：不夹带无关发版或版本号改动。
  - 怎么算完成：
    1. 三端图标与中文文案核对通过；
    2. `generate.ts`、插件测试、市场测试、iOS `check-native-config.py` 与 `bun desktop:performance` 全部通过；
    3. 本 Spec 文档状态与验收记录回写完成。
  - 怎么验证：
    - `bun test packages/plugins/test/ apps/server/test/outcomego-marketplace.test.ts`
    - `python3 apps/ios/scripts/check-native-config.py`
    - `bun desktop:performance`
  - 对应需求：`requirements.md` 需求 7 / 验收 7.1~7.3
  - 对应设计：`design.md` §7.3、§7.4
