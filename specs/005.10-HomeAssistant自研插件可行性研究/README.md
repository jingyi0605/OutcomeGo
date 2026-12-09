# Home Assistant 自研打包插件可行性研究 (005.10)

状态：Implemented（PoC 全通过并已完成阶段 2~3 第一方插件实现、测试与三端打包验收）

日期：2026 年 12 月 9 日

## 一句话

在不要求用户在 Home Assistant（HA）侧安装任何第三方集成/Add-on、也不修改 OutcomeGo 宿主核心代码的前提下，研究在 `packages/plugins/home-assistant/` 下交付一个**基于 Packaged stdio MCP（Bun + TypeScript）+ Skills 的第一方 Home Assistant 插件**的可行性：直连 HA 原生 **REST API（`/api/*`）+ WebSocket API（`/api/websocket`）**，兼容全版本 HA（2023 ~ 2026+），复用开源社区已验证的协议库与领域最佳实践，并原生接入 OutcomeGo 的 **`events.longPoll` 秒级事件唤醒**，实现“设备控制 + 历史/日志排错 + 自动化/场景/仪表盘管理 + 状态变化主动唤醒 Bot”的完整闭环。

## 为什么单独开 Spec 研究（而非直接合并上游 #385）

上游 OpenTeam `v0.0.21`（PR `#385`）的 Home Assistant 插件只是对 HA 官方内置 MCP Server（`/api/mcp` / `/api/mcp/assist`）的声明式包装，存在 5 项结构性限制：

1. **版本与部署受限**：强依赖新版 HA 官方内置 MCP Server 集成，旧版 HA（2023/2024/早期 2025）无法使用或工具集残缺。
2. **管理能力缺口**：HA 官方 MCP 无法直接创建/修改自动化、脚本与场景，无法创建基础类 Helper（toggle/number/timer/counter 等），查不到开关/门窗/灯光的历史状态变化，也不支持摄像头抓拍与 Lovelace 仪表盘编辑。
3. **无事件唤醒能力**：HA 官方 MCP 不提供事件推送或轮询接口，Bot 无法在“门窗异常打开 / 漏水告警 / 温度超限 / 自动化触发”时主动响应，只能靠人工询问或粗粒度定时轮询。
4. **网络与配置摩擦**：远端 HTTP MCP 走 `plugin-sdk` 统一 `validateMcpUrl`，对 Tailscale（`100.64.0.0/10`）与 `.local` mDNS 地址需要额外放行策略；而 Packaged stdio 插件运行在 Bot Computer 容器侧（同 `siyuan` / `codex-host`），可直接适配局域网 IP、Tailscale、Docker 宿主与 HTTPS。
5. **与开源社区方案的取舍**：社区高星方案如 `homeassistant-ai/ha-mcp`（8,361★，MIT）与 `ganhammar/hass-mcp-server`（87★，MIT）能力全面，但均要求用户在 HA 侧额外安装自定义组件/Add-on/Docker 容器，且同样未打通 OutcomeGo 的 `source: "plugin"` 事件唤醒。

因此，本 Spec 专门评估：**能否通过“复用社区开源成果 + 薄型自研 Bun/TS Packaged MCP 插件”，以可控工作量同时拿到「HA 侧零安装 + 全版本兼容 + 核心管理闭环 + 秒级事件唤醒」**，并在进入全面开发前通过 PoC 门禁验证关键技术风险。

## 可复用的开源社区成果

本方案坚持“只自研粘合层与事件桥接，尽量复用社区沉淀”：

| 开源项目 | 协议（兼容 GPLv3） | 复用定位 | 复用方式 |
| --- | --- | --- | --- |
| [`home-assistant/home-assistant-js-websocket`](https://github.com/home-assistant/home-assistant-js-websocket)（v9.10.0） | Apache-2.0 | HA 官方维护的零依赖 TS WebSocket 客户端 | PoC 验证在 Bun 1.4 打包环境下的兼容性；优先直接引入负责 Token 认证、断线重连、心跳与 WS 命令收发 |
| [`homeassistant-ai/skills`](https://github.com/homeassistant-ai/skills)（1,046★） | MIT | 经过大量真实 HA 实例验证的 `home-assistant-best-practices` 技能与参考文档 | 按 `upstream.json` + `LICENSE` 固定 commit 引入，减少重复编写 HA 领域知识 |
| [`homeassistant-ai/ha-mcp`](https://github.com/homeassistant-ai/ha-mcp)（8,361★） | MIT | 87 个工具背后的 HA REST/WS 命令映射、写前快照备份与只读/安全护栏设计 | 借鉴其已验证的 API 端点、字段规范与容错策略，精简收口为 22~28 个高内聚工具，避免 Token 膨胀 |
| [`ganhammar/hass-mcp-server`](https://github.com/ganhammar/hass-mcp-server)（87★） | MIT | 跨版本 HA（2025.6~2026.x）兼容矩阵与权限分层（只读 / 控设备 / 改配置 / 管理） | 借鉴其能力级别开关与旧版 HA 降级探测思路 |
| OutcomeGo 现网 `siyuan` / `codex-host` 范式 | 本仓库已有 | Packaged stdio MCP 骨架、`events.longPoll` 秒级唤醒、中文 `locales/zh-CN.json`、三端图标规范 | 直接沿用，**零宿主代码修改** |

## 文档结构

```text
specs/005.10-HomeAssistant自研插件可行性研究/
├── README.md           # 本文档（研究背景、开源复用策略与结论入口）
├── requirements.md     # 可行性目标、7 项核心需求 + 3 项非功能需求（含 Go/No-Go 门禁）
├── design.md           # 架构、HA REST+WS 协议层、事件唤醒桥接、工具分层、安全与风险评估
├── tasks.md            # 分阶段可行性验证（PoC）与 MVP 落地任务清单（人话版）
└── docs/
    └── README.md       # 补充文档索引（开源协议核查、HA 版本兼容矩阵、PoC 实测记录）
```

## 与相邻 Spec 的关系

- **005 插件扩展体系**：遵循“Provider 逻辑完全收口在 `packages/plugins/home-assistant/`，不向 `apps/server` / `apps/computer` / `packages/plugin-sdk` 添加 HA 专属分支”的全局原则。
- **005.4 插件事件来源泛化**：复用 `events: { pollTool: "_host_events_poll", source: "plugin", longPoll: true }` 链路与 `PluginEventPoller` 的 20s 长轮询、60s 租约和事件 ID 去重。
- **005.8 思源笔记插件** / **005.9 CodexHost 插件集成**：沿用同款 `transport: "stdio"` + `bun` 打包 `connector/server.mjs` + `setup.kind: "none"` 凭据注入 + `locales/zh-CN.json` 的实现与测试范式。
- **006.2 云端电脑局域网访问与防火墙策略**：复用 Bot Computer 侧局域网出口配置，解决自托管场景下访问家庭内网 HA 的网络可达性。
