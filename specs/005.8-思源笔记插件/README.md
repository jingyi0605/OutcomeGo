# Spec 005.8：思源笔记插件

规格编号：`005.8`

父规格：[Spec 005：插件扩展体系](../005-插件扩展体系/README.md)

状态：Draft

日期：2026 年 12 月 8 日

## 概述

本 Spec 定义 OutcomeGo 官方第一方 **思源笔记（SiYuan Note）插件**（插件 key：`siyuan`）的需求、架构设计与实施任务。插件采用 **本地打包 stdio MCP + Skills** 一体化模式，直接对接思源笔记内置的 Kernel HTTP API，让 Bot 能够安全、可靠地读取、检索、创建、编辑和管理思源笔记内容（含块级编辑、属性视图/数据库、附件资源管理、每日笔记及受控删除能力），使用体验对标并适配本项目现有的 `notion` 与 `amap` / `google-docs` 插件标准。

## 核心决策

1. **连接模式**：采用本地打包 stdio MCP 连接器（`packages/plugins/siyuan/connector/server.ts`，构建打包为 `connector/server.mjs`），直连思源笔记内置 Kernel HTTP API，用户无需额外部署第三方 MCP 服务。
2. **凭据与多实例**：每个已连接账号独立保存思源服务地址（`SIYUAN_BASE_URL`，支持 HTTPS、localhost、局域网私有 IP 与 Tailscale 地址）、API Token（`SIYUAN_API_TOKEN`，`secret: true`，按 `Authorization: Token <token>` 发送）及可选默认笔记本 ID（`SIYUAN_DEFAULT_NOTEBOOK`）。
3. **能力与风险分级**：完整覆盖核心读写管理 + 受控删除（A）+ 属性视图/数据库（B）+ 附件与图片上传管理（C）；所有工具严格区分 `read`（`readOnlyHint: true`）、`write` 与 `destructive`（`destructiveHint: true`）风险等级，且不将删除操作混入普通写工具。
4. **平台一致性**：遵循 Spec 005 插件包契约，补齐 192×192 图标与来源声明、中文本地化及原生端（iOS / Android）资源导出、`upstream.json` 来源声明、市场清单测试及完整连接器单元测试。

## 文档导航

- [需求文档](requirements.md)
- [设计文档](design.md)
- [任务清单](tasks.md)
- [补充文档](docs/README.md)
