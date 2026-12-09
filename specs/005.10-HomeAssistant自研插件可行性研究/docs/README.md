# 补充文档索引 - Home Assistant 自研打包插件可行性研究 (005.10)

本目录用于存放 `Spec 005.10` 在可行性研究（PoC）与联调阶段产出的补充文档与实测证据。

## 规划文档清单

- 阶段 1.1 完成后补充：`YYYYMMDD-Bun环境HA-WebSocket复用PoC实测.md`（验证 `home-assistant-js-websocket` v9.10.0 在 Bun 打包环境下的兼容性与重连表现）
- 阶段 1.2 完成后补充：`YYYYMMDD-HomeAssistant跨版本原生接口兼容矩阵.md`（覆盖 HA 2025.x / 2026.x REST 与 WS 核心读写接口实测结果）
- 阶段 1.3 完成后补充：`YYYYMMDD-长轮询事件唤醒与防抖实测记录.md`（验证 `_host_events_poll` 端到端唤醒延迟、防抖过滤与重连游标表现）
- 阶段 1.4 完成后补充：`YYYYMMDD-可行性评审与Go-NoGo结论.md`（与双模式远端 HTTP MCP 方案的成本/收益最终对比）

## 文档命名约定

遵循项目根规则：所有说明性 Markdown 文档使用带日期的中文文件名，例如 `20261210-Bun环境HA-WebSocket复用PoC实测.md`。
