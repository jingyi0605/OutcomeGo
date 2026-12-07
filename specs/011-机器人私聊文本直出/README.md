# Spec 011：机器人私聊文本直出

使用现有流式回复开关，使机器人私聊直接显示模型生成的正文。参阅 [需求](requirements.md)、[设计](design.md)、[任务](tasks.md) 和 [补充材料](docs/README.md)。

## 变更记录

2026-12-07：停用正文直出模式。流式开关只在模型书写 `SendToUser` 时逐字预览该条消息，系统提示、工具和交付方式与关闭开关时一致。`messaging` 不再下发 `directTextReply`。[需求](requirements.md)、[设计](design.md) 和 [任务](tasks.md) 描述的是已停用的模式，相关代码暂时保留，待实机确认所用模型能逐字下发工具参数后删除。验证方式：`apps/computer/test/prompt-cache.test.ts`、`apps/computer/test/runtime/parity-loop.test.ts`、`apps/computer/test/runtime/reply-preview.test.ts`。
