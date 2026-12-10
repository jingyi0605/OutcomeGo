# 015 - Pi Agent 集成 Google AI Ultra 订阅

状态：In Review

## 概述

本 Spec 定义如何在 OutcomeGo 中以**完全原样复用内置 Pi Agent（`@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` `1.9.0`）**的方式集成 **Google AI Ultra 订阅登录与调用能力**，并在全部客户端（Desktop、CLI、iOS、Android）界面明确声明该能力由 **Pi Agent** 提供，而非 OutcomeGo 官方直接提供。

## 核心结论（关于升级到 Pi `1.9.0`）

1. **必须升级到 `1.9.0`**：Pi 官方是在 `2026-12-09` 发布的 `1.9.0`（PR `#12614`）中才首次引入 `google-ai-ultra`（DPoP OAuth + `google-interactions` 流式协议 + 错误分类 + 4 个计划模型）。若留在 `0.84.3` 强行抽离代码回迁，会违背“完全以 Pi Agent 形式运行”的原则并与上游割裂。
2. **对现有机器人工具调用的影响完全可控**：经逐版本审计 `0.84.3 → 1.9.0` 的 `Breaking Changes` 并核对 `apps/computer/src`，全仓库仅有 **4 处精确适配点 + 1 份补丁重做**（详见 `design.md` §1.4），完成迁移后不影响现有机器人的工具调用、多轮会话、上下文压缩与插件能力。

## 文档导航

- [requirements.md](./requirements.md)：需求背景、范围边界、用户故事与可验收标准
- [design.md](./design.md)：升级影响审计、架构设计、契约扩展、各端 UI 声明与错误处理策略
- [tasks.md](./tasks.md)：分阶段可执行任务清单（含依赖、改动文件、边界与验证命令）
- [docs/README.md](./docs/README.md)：补充文档目录说明（联调记录与验收清单存放位置）
