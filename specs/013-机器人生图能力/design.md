# 设计文档 - 机器人生图与改图能力

状态：Draft

需求见 [需求文档](requirements.md)，执行见 [任务清单](tasks.md)，需求追踪见 [需求覆盖矩阵](docs/20261201-需求覆盖矩阵.md)。

## 1. 概述

### 1.1 目标

- 服务器决定“谁能用、用哪个模型、单回合最多调几次”，电脑负责“读取输入、实际调用、次数计数与落盘”。
- 生图与改图共用一个工具 `GenerateImage` 和一个机器人开关；全局配置生图模型，改图模型默认继承生图模型，同时允许单独覆盖。
- 支持在全局设置中配置单回合生图/改图次数上限（留空表示不限）；允许定时/自动化任务与 `executor`、`knowledgeWork` 子任务调用。
- 复用已连接的模型供应商，不新增一套密钥管理。
- 未开启时机器人的工具目录和提示词与现在完全一致。

### 1.2 覆盖需求

`requirements.md` 需求 1–6 与非功能需求 1–3。§2–§6 说明行为和接口，§9 按任务说明改哪些文件、怎么改、怎么测。

### 1.3 技术约束

- 服务器与 worker：Bun、Effect Schema、Prisma、PostgreSQL。
- 电脑：两种接口都用 `fetch` 直接调用。`@earendil-works/pi-ai` 0.84.3 自带的 OpenRouter 生图实现走 `chat/completions`，覆盖不到只在专用图片接口提供的模型，本功能不使用它。
- 输入图片读取复用现有的 `attachmentRoots` / `attachmentPath`（传入 `trustedBase` 兼容容器内符号链接）和 `agentReadStream`（流式限字节读取）；结果落盘复用 `agentFileIO("write", …)`（以 agent 用户写入）。
- 客户端：桌面端 Electron/React、Android Compose、iOS SwiftUI。
- 认证：沿用现有所有者会话与内部控制令牌。
- 外部接口参考（2026-12-01 查阅）：
  - [OpenRouter 图片接口](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)与公开模型清单 `GET /api/v1/images/models`。
  - [OpenAI 图片编辑接口](https://developers.openai.com/api/reference/resources/images/methods/edit)（页面抓取失败，依据搜索摘要；实施时按真实调用确认）。

## 2. 架构

### 2.1 系统结构

```text
客户端 ──PUT 全局模型与上限 / PATCH 机器人开关──> 服务器（PostgreSQL）
客户端 <──供应商与模型列表、测试结果─────────── 服务器 ──> 电脑 /v1/image-generation/*

worker 组装回合：开关开启 且 全局生图模型已配置 ──> ComputerTurnRequest.imageGeneration
电脑：回合带 imageGeneration ──> 提供 GenerateImage
      GenerateImage ──(校验参数与输入图片)──> 读取供应商密钥 ──(占用单回合次数)──> 生图或改图接口
                    ──> {workspaceRoot}/generated-images/ 唯一新文件
      机器人按交付提示处理路径 ──现有附件发送──> 对话
```

调用放在电脑上的原因：供应商密钥本来就存在电脑的 `ModelRuntime` 里，输入图片和结果也都在电脑可访问的位置；放在服务器则需要把密钥和图片字节来回搬运。

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `packages/contracts` | 工具契约、命名空间提示、设置类型、回合协议、接口路径 | — | 类型与校验 |
| 服务器 | 保存全局模型/改图覆盖/单回合上限与机器人开关，代理列表、校验与测试 | 客户端请求 | 设置视图、`BotView` |
| `packages/messaging` | 从数据库解析某机器人本回合的生效生图配置（含父机器人开关与改图继承） | `PrismaClient`、机器人、子代理身份 | `{generateModel, editModel, maxCallsPerTurn}` 或空 |
| worker | 并行解析并把生效配置写入回合请求 | 解析结果 | `ComputerTurnRequest` |
| 电脑 | 供应商判定与单供应商校验、模型列表、输入图片流式读取、接口适配、回合次数计数、工具与落盘 | 回合请求、工具参数 | 图片文件、工具结果 |
| 三端客户端 | 设置与开关界面（含改图继承/覆盖、单回合上限与长超时测试） | 设置视图、`BotView` | 用户操作 |

### 2.3 关键流程

#### 2.3.1 配置模型与单回合上限

1. 客户端读取设置；服务器返回已保存值（含 `model`、`editModel`、`effectiveEditModel`、`maxCallsPerTurn`）。需要候选列表时同时向电脑请求供应商与模型；只需要已保存值时（机器人开关提示）用 `?catalog=false`，不访问电脑。
2. 用户选择生图模型（移动端可手填），按需单独指定改图模型（默认继承；未选生图模型时改图选择器不可用），按需填写单回合上限（留空不限）并保存。清除生图模型时客户端一并清除改图覆盖。
3. 服务器校验输入：`maxCallsPerTurn` 为 `null` 或 `1–100` 整数；`model` 为空时 `editModel` 必须为空。
4. 服务器与已保存值逐项比较，只对**新增或变更**的模型取 `providerId`（去重、并行）调用电脑的轻量校验接口 `POST /v1/image-generation/verify`。没有新增或变更的模型时（只改上限、清除模型、原样提交）不访问电脑。
5. 校验通过后写入单行设置。需要校验而电脑不可达或返回 404 时返回 `503 image_catalog_unavailable`，原设置不变。

#### 2.3.2 回合下发

1. 新增的 `packages/messaging/src/image-generation.ts` 提供数据库解析函数，在 `apps/worker/src/worker.ts` 的 `execute()` 并行 `Promise.all` 中调用。归属机器人判定：普通机器人取自身；`subagentUsesParentConnectors` 为真的子代理（`executor`、`knowledgeWork`）取父机器人（回合认领结果中的 `attachmentOwnerBotId`），父机器人不存在或已归档按关闭处理；其他子代理类型无归属。
2. 归属机器人开关开启且全局生图模型已配置时，回合请求带 `imageGeneration: { generateModel, editModel, maxCallsPerTurn }`，其中 `editModel` 取改图覆盖值，未设置时等于 `generateModel`。
3. 电脑按 §4.2 判定是否提供工具。回合中途修改设置，不影响正在运行的回合。
4. 同一会话工具目录发生变化时，沿用现有目录固定与更新通知机制（`prepareDynamicToolCatalog`）。

#### 2.3.3 生图与改图调用

1. 校验参数；按是否传入 `input_images` 选定目标模型（无输入图片取 `generateModel`，有则取 `editModel`）。
2. 有 `input_images` 时按 §3.9 解析、流式读取并校验全部图片；任一张不合格即失败，不请求供应商，不计数。
3. 按目标模型的 `providerId` 取认证信息（含 `auth.headers`）与规范化基础地址；供应商已断开则失败，不计数。
4. 按 §4.3 检查并占用一次次数；达到上限直接拒绝，不请求供应商。
5. 调用对应适配器（无输入图片为生图，有则为改图），超时 300 秒，接收回合中断信号，不重试。
6. 校验结果字节大小（<= 20 MiB）和文件头（PNG/JPEG/WEBP）；确认回合未被中断后，生成唯一文件名（§3.10），用 `agentFileIO("write", …)` 以 agent 用户写入。
7. 返回路径、格式、大小与按当前回合类型生成的交付提示（§3.1）。

## 3. 组件和接口

### 3.1 工具契约

覆盖需求：2、3、4、6

定义在新增文件 `packages/contracts/src/image-generation.ts`，不修改捕获的 `tool-reference.json`（已核实 `tool-reference.json` 中不含 `GenerateImage`，`withReferenceContract` 不会覆盖本契约）。工具位于 `cursor` 动态命名空间，经 `CallDynamicTool` 调用。同时在 `packages/contracts/src/tool-contracts.ts` 的 `FIRST_PARTY_HINTS` 与 `WORKER_FIRST_PARTY_HINTS` 中登记 `GenerateImage` 的单行提示，保证主机器人与 `executor`、`knowledgeWork` 子任务都能在 `cursor` 命名空间说明里看到该工具。

| 参数 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `prompt` | string | 是 | 画面描述；改图时写要改什么、保留什么 | 非空，最长 32000 字符 |
| `input_images` | string[] | 否 | 输入图片路径；给出即为改图 | 1–16 项，顺序保留 |
| `filename` | string | 否 | 期望文件名主干 | 只取文件名部分，清理后最长 80 字符；落盘时自动附加时间戳与短随机后缀 |
| `size` | string | 否 | `宽x高`，如 `1024x1024` | `^\d{2,5}x\d{2,5}$`，原样传给供应商 |

工具描述需要写明：

- 仅在用户要求或明确需要生成、修改画面时调用；每次调用可能收费，且受单回合次数上限约束。
- 仅在用户明确要求特定宽高像素时传 `size`，否则省略（部分 OpenRouter 模型如 xAI、Sourceful 拒绝显式像素尺寸）。
- 改用户发来的图片时，传附件说明里给出的路径（即使图片已经在对话中直接可见）；接着改上次结果时，传上次返回的路径。
- 输入图片会上传给外部供应商，只传本次任务需要的图片。
- 数据图表、精确示意图，以及裁剪、缩放、格式转换等确定性处理用代码完成。
- 生成后按返回结果中的交付提示处理图片。

工具说明是固定文本，不随回合类型变化，避免同一会话内工具定义哈希来回变动；因回合而异的内容只出现在返回结果里。

返回文本包含结果绝对路径、格式、大小和交付提示。交付提示按下表自上而下取第一个匹配项：

| 回合 | 判定 | 交付提示 |
| --- | --- | --- |
| `executor`、`knowledgeWork` 子任务 | `runtimeProfile === "subagent"` | 在最终结果中写出绝对路径，由父机器人决定发送（子任务没有 `SendToUser`） |
| 定时与自动化回合 | `requestSource === "automation"` | 需要让用户看到时调用 `WakeParent`，在 `message` 中写出绝对路径和要求（该回合禁用 `SendToUser`） |
| 直出正文的私聊回合 | `directTextReply === true` | 用 `SendRichMessageToUser` 附加 `file://` 路径 |
| 其他面向用户的回合 | 以上都不匹配 | 用 `SendToUser` 附加 `file://` 路径 |

不把图片内容放进工具结果，模型需要查看时用 `Read`。对话模型不支持看图时，仍可凭路径改图。

工具结果的 `details` 记录 `providerId`、`modelId`、`mode`（`generate` 或 `edit`）、`inputImageCount`、`path`、`mimeType`、`bytes`、`durationMs`，随运行项保存。

`GenerateImage` 沿用动态工具的默认执行方式：同一会话内排队执行，**不**加入 `callDynamicTool` 的并发名单。代价是一轮要多张图时依次生成，期间其他排队的动态工具需要等待，单次最长 300 秒。群聊回合沿用 `callDynamicTool` 里现有的任务认领检查，无新增代码。

### 3.2 数据结构

覆盖需求：1、2、4

#### 3.2.1 `ImageGenerationSettings`（新表 `outcomego_image_generation_settings`）

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `id` | String | 是 | 固定 `global` | 主键 |
| `providerId` | String? | 否 | 全局生图模型供应商 ID | 与 `modelId` 同为空或同非空；沿用 `normalizeInferenceProviderId` |
| `modelId` | String? | 否 | 全局生图模型 ID | 沿用 `normalizeInferenceModelId` |
| `editProviderId` | String? | 否 | 改图覆盖模型供应商 ID | 与 `editModelId` 同为空或同非空；空表示继承生图模型；仅当生图模型非空时可非空 |
| `editModelId` | String? | 否 | 改图覆盖模型 ID | 沿用 `normalizeInferenceModelId` |
| `maxCallsPerTurn` | Int? | 否 | 单回合生图/改图次数上限 | `null` 表示不限；非空时为 `1–100` 整数 |
| `updatedAt` | DateTime | 是 | 更新时间 | 自动 |

清除生图模型时保留该行，四个模型字段置空，`maxCallsPerTurn` 保持提交值（满足需求 1.3）。模型能力不入库，每次从供应商列表读取。

#### 3.2.2 `Bot.imageGenerationEnabled`

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `imageGenerationEnabled` | Boolean | 是 | 机器人开关（生图与改图） | 默认 `false` |

随 `BotView` 返回，类型声明为可选 `imageGenerationEnabled?: boolean`（旧服务器不返回该字段，客户端据此隐藏开关），经 `UpdateBotInput` 修改。不加入 `CreateBotInput`、机器人模板与分享内容，也不加入机器人可调用的 `UpdateProfile`、`UpdateAgent`、`CreateAgent`。

数据库部署说明：`packages/db/scripts/deploy-schema.ts` 实际执行 `prisma db push` 而非 `prisma migrate deploy`。本次仍同步提交迁移文件 `migration.sql` 作为结构变更记录，并附 `rollback.sql`：`db push` 未带 `--accept-data-loss` 时会拒绝删除仍有值的列，回退到上一版本服务器前先执行回退脚本。具体语句见 §9.2。

### 3.3 服务器接口

覆盖需求：1、2、4、5

| 接口 | 输入 | 输出 | 校验与错误 |
| --- | --- | --- | --- |
| `GET /api/server-settings/image-generation` | 可选查询 `catalog=false` | `{ model, editModel, effectiveEditModel, maxCallsPerTurn, providers[], catalogError }` | 电脑不可达或 404 时 `providers` 为空且 `catalogError` 非空；`catalog=false` 时不访问电脑，`providers` 为空、`catalogError` 为 `null` |
| `PUT /api/server-settings/image-generation` | `{ model: ModelRef \| null, editModel: ModelRef \| null, maxCallsPerTurn: number \| null }`，三个键必须出现 | 同上（不含候选列表） | `400 invalid_image_generation_settings`；`400 image_provider_unavailable`；`503 image_catalog_unavailable` |
| `POST /api/server-settings/image-generation/test` | `{ providerId, modelId, mode: "generate" \| "edit" }` | `{ ok, message, durationMs }` | 供应商未连接或调用失败时 `ok=false` 并带脱敏原因；电脑不可达或 404 返回 `503 image_catalog_unavailable` |
| `PATCH /api/bots/:id` | 增加 `imageGenerationEnabled?: boolean` | `BotView` | 沿用现有校验，`bot.updated` 事件计入 `settingsChanged` |

其中 `ModelRef = { providerId: string, modelId: string }`，`effectiveEditModel = editModel ?? model`。客户端经 `/api/v0/` 前缀访问，`packages/client-core` 增加对应方法。

清除用显式 `null`，缺少任一键按非法输入处理，避免客户端漏传造成误清除。Swift `Codable` 与 Kotlin 序列化默认可能省略空值，两端必须显式写出 `null`。

`providers[]` 每项：`{ providerId, name, models: [{modelId, name, textToImage, editing, maxInputImages}], message? }`。后三个能力字段在未知时为 `null`。

**与电脑的通信与超时（关键约束）：** 新增的 `apps/server/src/services/image-generation-settings.ts` 必须直接注入 `computerFetch`，**不得**复用 `app-service.ts` 中的 `computerJson`（`computerJson` 会把电脑 404 吞为 `400 inference_provider_error`，且 `computerFetch` 默认超时仅 10 秒）：

- `GET /v1/image-generation/providers`：`AbortSignal.timeout(15_000)`；404 视为电脑版本不支持。
- `POST /v1/image-generation/verify`：`AbortSignal.timeout(10_000)`；404 视为电脑版本不支持。
- `POST /v1/image-generation/test`：`AbortSignal.timeout(130_000)`（电脑端上游请求超时 120 秒，严格低于 server 与 computer `Bun.serve` 的 `idleTimeout: 255` 上限）。

### 3.4 电脑接口与服务注入

覆盖需求：1

| 接口 | 作用 |
| --- | --- |
| `GET /v1/image-generation/providers` | 返回已连接且支持生图的供应商、候选模型与能力 |
| `POST /v1/image-generation/verify` | 轻量校验单个 `providerId` 已连接且支持生图，不拉取模型清单 |
| `POST /v1/image-generation/test` | 按 `mode` 做一次生图或改图（改图用内置示例 PNG），上游超时 120 秒，只校验结果不落盘 |

路径登记到 `COMPUTER_API_PATHS`。电脑返回 404 时服务器按“版本不支持”处理（旧电脑对未知路径返回 `404 {error:"not_found"}`）。

| 接口 | 请求 | 成功响应 | 失败响应 |
| --- | --- | --- | --- |
| providers | — | `200 { providers: [...] }`，单个供应商拉取失败写入它的 `message` | 沿用电脑通用错误 |
| verify | `{ providerId }` | `200 { ok: true }` | `400 { error }`：供应商不存在、未连接或不支持生图 |
| test | `{ providerId, modelId, mode }` | `200 { ok, message, durationMs }`，供应商侧失败同样返回 200 且 `ok=false` | `400 { error }`：请求体非法 |

服务注入方式：在 `apps/computer/src/runtime.ts` 中构造 `ImageGenerationService`（沿用 `InferenceProviderService` 的 `() => this.requireModelRuntime()` 延迟读取模式与 `modelsPath`，避免 `Runtime` 构造早于 `start()` 中 `createModelRuntime` 的时序问题），分别供 `main.ts` 的 HTTP 接口和 `RuntimeTools` 的 `GenerateImage` 工具调用。

### 3.5 回合协议

覆盖需求：2、4、6

`ComputerTurnRequest` 增加可选字段：

```ts
imageGeneration?: {
  generateModel: { providerId: string; modelId: string };
  editModel: { providerId: string; modelId: string };
  maxCallsPerTurn: number | null;
}
```

同步到 `ActiveTurn`。电脑用 `Schema.decodeUnknownSync(ComputerTurnRequest)` 解码回合请求，默认忽略未知字段，因此旧电脑忽略该字段、回合照常运行。子任务读取父机器人附件使用请求中已有的 `attachmentOwnerBotId`，需同步到 `ActiveTurn`。`ActiveTurn` 同时增加回合内计数器 `imageGenerationCalls: number`（初始 `0`）。

### 3.6 供应商适配器

覆盖需求：1、3、4、6

新增目录 `apps/computer/src/image-generation/`。

**供应商判定与请求头：** 支持已有的 `openai`、`openrouter`、`openai-codex` 和 `models.json` 中 `api` 以 `openai-` 开头的自定义供应商。OpenRouter 的 OAuth 在电脑内解析为 API 密钥。ChatGPT 的 OAuth 凭证仅用于固定的 `https://chatgpt.com/backend-api/codex`，账户标识从令牌内取得。其他供应商的基础地址取值顺序与 `ChatProviderRegistry.discover` 一致：自定义配置、认证结果、供应商默认值。URL 规范化复用 `ChatProviderRegistry` 规则（仅允许 http/https、无凭证/查询/片段、去除尾部 `/`，裸域名按协议补 `/v1`）。有密钥的 OpenAI、OpenRouter 和自定义供应商同时透传 `auth.headers`。无密钥自定义供应商不发送认证头。

**候选模型与能力：**

- OpenRouter：读取 `GET {baseUrl}/images/models`。`supported_parameters.input_references.max > 0` 表示支持改图，`min >= 1` 表示仅支持改图，缺失或 `max = 0` 表示不支持改图。只输出 SVG 的模型不列入候选。
- OpenAI：读取 `/models`。自定义供应商先请求 `/models?kind=image`（Magpie），无候选时回退到 `/models`。使用图片类型、输出模态、端点类型或常见生图模型 ID 筛选，改图缺少肯定信息时标为未知。Magpie 的 GPT Image 已实测接受改图，即使目录仅标生成。
- ChatGPT：复用 `openai-codex` 的已有 OAuth 登录。连接可用时向界面提供 Codex 图片接口使用的 GPT Image（`gpt-image-2`），无需请求聊天模型目录或额外配置密钥。
- 拉取失败或筛选为空时，移动端可手填；桌面端保留已保存的模型并显示目录状态。

能力信息只用于界面提示。工具调用不先查能力，由供应商返回结果决定成败。

**响应限制与下载：** 生图与改图接口请求使用 `redirect: "error"`；响应体按 30 MiB 上限流式读取（20 MiB 图片的 base64 约 26.7 MiB），模型清单按 2 MiB 上限，错误响应只读前 64 KiB。按 URL 下载图片时只接受 `http`、`https`，允许跟随重定向，不带任何认证头，上限 20 MiB。

**OpenAI 兼容适配器：**

- 生图：`POST {baseUrl}/images/generations`，JSON `{ model, prompt, n: 1, size? }`。
- 改图：`POST {baseUrl}/images/edits`，`multipart/form-data`，字段 `model`、`prompt`、`n`、`size?`；单张图片用字段 `image`，多张用重复字段 `image[]`。
- ChatGPT 订阅沿用两个路径，生成和改图均发送 JSON，改图添加 `images: [{ image_url: <data URL> }]`。请求复用 OAuth 认证和账户头，每次生成独立的 `x-codex-image-turn-id`。
- 不发送 `response_format`（GPT 图片模型不接受）。响应读取 `data[0].b64_json`；只有 `data[0].url` 时下载该 HTTP(S) 地址，受相同的超时和大小限制，下载请求不带认证头与 `auth.headers`。

**OpenRouter 适配器：** 生图与改图都是 `POST {baseUrl}/images`，JSON `{ model, prompt, size? }`；改图时增加 `input_references: [{ type: "image_url", image_url: { url: <data URL> } }]`。响应优先读取 `data[0].b64_json`，缺失且存在 `data[0].url` 时复用同一安全下载逻辑兜底。

### 3.7 运行项投影

覆盖需求：3

生成的图片作为普通附件发送，三端显示沿用现有实现，无新增代码。

动态工具的运行项目前记录为 `tool: "CallDynamicTool"`，客户端现有的 `GenerateImage` 状态映射因此不会触发。`toolItem` 在 `toolName === "CallDynamicTool"` 且 `args.namespace === "cursor"`、`args.toolName === "GenerateImage"` 时把 `tool` 记为 `GenerateImage`，其他动态工具保持不变（裸名调用经 `direct-dynamic-tools.ts` 重写为 `CallDynamicTool` 后同样命中）。桌面端和 Android 沿用现有状态文案，改图使用同一文案。

桌面端私聊和群聊在 `GenerateImage` 运行时，于现有状态行下方显示渐变点阵画布。成功后显示“正在准备图片”，保持画布直至同一回合、同名输出附件进入对话。附件预览沿用画布作为遮层，图片可显示时淡出遮层。工具失败、取消或回合结束且没有附件时清除等待画布。并行的其他事件不会盖过仍在运行的图像工具。使用不定进度动画，系统开启减少动态效果时显示静态画布并直接切换。状态行继续提供可读文案，装饰画布对辅助技术隐藏。

### 3.8 客户端界面

覆盖需求：1、2、4、5

| 端 | 全局模型与上限 | 机器人开关 |
| --- | --- | --- |
| 桌面端 | “设置 → 模型”内新增分组（新增独立组件 `settings/image-generation.tsx`），不新增导航页 | `inspector.tsx` 的机器人设置，位于模型选择下方 |
| Android | `SettingsScreens.kt` 新增页面（走 `LiveFeatureGateway.kt` + `FeatureContracts.kt`） | `BotAndConversationScreens.kt` 的机器人详情（走 `HttpMobileGateway.kt` + `MobileData.kt`） |
| iOS | 新增 `ImageGenerationSettingsView.swift`（中文译文写入 `Sources/Localizable.xcstrings`） | 同一页面内的机器人开关列表 |

统一交互与兼容细节：

- 全局生图模型 + 改图模型（默认继承，开启覆盖后独立选择）+ 单回合上限输入框（留空表示不限，允许 `1–100` 整数）。桌面端直接从目录选择，未配置时优先展示当前对话供应商；移动端保留手填入口。
- 桌面端沿用对话模型的应用按钮、测试按钮和运行反馈样式。显式测试使用已应用模型，草稿有变更时不可测试。“应用”提交三个配置字段，成功后自动测试变更的生图模型，或仅变更的独立改图模型。清除、恢复继承、仅修改上限不发起测试。移动端保存与两种测试分别操作。三端注明测试可能收费，桌面端同时提示应用新模型可能收费。
- 模型旁显示能力标签：支持改图、不支持改图、仅支持改图、改图能力未知。
- 注明改图时所选图片会上传给所选供应商。
- 开关开启但生图模型未配置时显示提示；该提示读取 `?catalog=false` 的设置。
- 清除生图模型同时清除改图覆盖；未选生图模型时改图选择器不可用。
- **测试接口客户端超时**（三端均为 135 秒，长于服务器 130 秒）：
  - 桌面端：在 `request-errors.ts` 新增 `IMAGE_TEST_DEADLINE_MS = 135_000`，测试调用用 `withDeadline(..., IMAGE_TEST_DEADLINE_MS)`。现有默认值 20 秒与模型测试 90 秒都不够。
  - Android：`AndroidCoreAdapters.kt` 按请求路径决定读取超时，生图测试路径取 135 秒，其余保持 35 秒；不修改共享模块 `MobileRequest`。
  - iOS：`store.request` 传 `timeout: 135`，底层会同时放宽请求与资源两个超时。
- **旧服务器兼容**：`BotView` 缺少开关字段或设置接口返回 404 时，隐藏控件或提示升级服务器。Android 在 `MobileData.kt` 的 `Conversation` 上增加可空 `imageGenerationEnabled: Boolean? = null`，由 `HttpMobileGateway.kt` 解析；iOS `Bot` 同样用可选值；都不得默认回填 `false`。

### 3.9 输入图片读取

覆盖需求：6

1. 允许来源：工作区根目录 `this.workspaceRoot`（为 `attachmentRoots` 增加可选 `workspaceRoot` 参数，不再硬编码 `"/workspace"`），以及归属机器人的上传附件目录。归属机器人取 `attachmentOwnerBotId`，缺省为当前机器人 `active.botId`。
2. 路径校验复用 `attachmentRoots` 与 `attachmentPath`，且调用 `attachmentPath` 时**必须传入** `trustedBase = process.env.OUTCOMEGO_AGENT_DATA_ROOT ?? "/home/box/agent-data"`（兼容 Docker 容器中 `/home/box/agent-data -> /home/box/sand-data` 符号链接，不传会导致全部上传附件被拒）。
3. 相对路径按回合工作目录解析；`file://` 前缀先转为路径。
4. 其他位置（如浏览器下载目录、`/tmp`、用户电脑上的文件）不直接读取，错误信息提示先复制到工作区（用户电脑上的文件用现有的复制到 box 工具）。
5. 用 `agentReadStream(canonical, signal, { protectedRoot })` 以 agent 用户流式读取，并挂载字节计数 `Transform` 在单张超过 20 MiB 或累计超过 50 MiB 时立即中止流（与 `attachment-staging.ts` 一致，避免 `agentFileIO` 默认无上限缓冲）。读取前先 `stat` 检查大小以尽早失败；安全边界为“调用前解析符号链接校验目录边界 + 受保护路径检查 + 流式字节上限”，不声称容器内防 root/sudo 级 TOCTOU 隔离。
6. 按文件头识别 PNG、JPEG、WEBP；单张不超过 20 MiB、合计不超过 50 MiB、最多 16 张。只读不写，不做自动缩放或格式转换。

### 3.10 结果文件

覆盖需求：3、4

- 目录：`{workspaceRoot}/generated-images/`。`agentFileIO("write", …)` 会自动创建父目录，先写临时文件，再以独占链接发布。路径已存在时拒绝写入，避免随机后缀碰撞时覆盖既有图片。
- 文件名：`<主干>-<yyyyMMdd-HHmmss>-<8 位十六进制随机数>.<扩展名>`。
- 主干：取 `filename` 的文件名部分并去掉扩展名，字母、数字、`.`、`_`、`-` 之外的字符替换为 `-`（保留中文等 Unicode 字母），去掉开头的 `.` 和 `-`，最长 80 字符；结果为空时用 `image`。
- 扩展名按实际文件头取 `png`、`jpg`、`webp`。
- 交付沿用现有附件暂存流程（`stageAttachment` 以 agent 用户读取工作区文件）。

## 4. 数据与状态模型

### 4.1 数据关系

全局设置一行（含生图模型、可选改图覆盖模型、可选单回合上限），机器人开关各自独立，两者没有外键关系。供应商断开后设置保留，设置页显示不可用，工具调用时报错。每次改图产生独立的新文件，与输入文件没有持久关联。

### 4.2 工具可用条件

全部满足才提供 `GenerateImage`：

| 条件 | 判定位置 |
| --- | --- |
| 全局生图模型已配置 | worker |
| 归属机器人开关开启（归属机器人存在且未归档） | worker |
| 子代理类型为 `executor` 或 `knowledgeWork`，或不是子代理 | worker 与电脑 |
| 访问模式为 `full` | 电脑 |
| 不是成果规划线程（`goalThread`） | 电脑 |

定时与自动化回合满足以上条件时同样可用。

### 4.3 单回合次数上限

- **粒度：** 每个回合（`ActiveTurn`）在内存中维护独立的 `imageGenerationCalls` 计数器，生图与改图合并计数。
- **计数时机：** 仅在本地参数校验、输入图片读取校验与供应商连接检查全部通过、即将发出外部请求时占用一次。本地校验失败不计入次数；已发出外部请求（无论上游返回成功、错误或超时）均计入 1 次。
- **检查与占用：** 判断 `maxCallsPerTurn != null && active.imageGenerationCalls >= maxCallsPerTurn` 与 `active.imageGenerationCalls += 1` 写在同一段同步代码中，两者之间没有 `await`，因此并行发起的调用也不会超限（不依赖工具的排队执行）。
- **回合边界：** 计数器随 `ActiveTurn` 创建，初始为 `0`。回合失败后重新派发会得到新的 `ActiveTurn`，重新计数。
- **子任务行为：** `executor` 与 `knowledgeWork` 子任务各自在自身回合内独立执行相同的 `maxCallsPerTurn` 上限，不建跨进程分布式计数表。

## 5. 错误处理

### 5.1 错误类型

- 配置错误：供应商不支持、未连接、模型 ID 非法、单回合上限非法、无生图模型却提交改图模型。
- 限额错误：本回合已达到 `maxCallsPerTurn` 上限。
- 输入图片错误：路径超出范围、文件不存在、格式不支持、张数或大小超限。
- 供应商错误：401/403、404、429、内容拒绝、不支持改图、5xx、响应结构无法识别。
- 结果错误：格式不支持、超过 20 MiB、URL 下载失败。
- 运行错误：超时、用户中断、写文件失败。

### 5.2 错误响应格式

服务器接口沿用现有 `ApiError`（HTTP 状态、`code`、`message`）。工具失败抛出异常，文本形如 `Image generation failed (HTTP 429): <原因>` 或 `Image edit failed (HTTP 400): <原因>`；达到单回合上限时返回明确提示（包含已达上限值）。

### 5.3 处理策略

1. 输入错误、单回合上限超限：调用供应商之前拒绝。
2. 供应商错误：保留状态码，原因截断到 500 字符，并用现有 `SecretRedactor` 去除密钥。
3. 404：提示该端点可能不提供对应接口或模型 ID 错误；改图时说明该服务可能不支持改图。
4. 不自动重试、不自动换模型、改图失败不降级为生图。

## 6. 正确性属性

### 6.1 属性 1：未启用即不可见

*对于任何* 不满足 §4.2 全部条件的回合，工具目录中都没有 `GenerateImage`。

**验证需求：** 2.3、2.4、2.7、2.8

### 6.2 属性 2：密钥不外泄

*对于任何* 成功或失败的调用，工具结果、运行项、日志和接口响应都不包含供应商密钥。

**验证需求：** 非功能需求 1

### 6.3 属性 3：失败不留文件且并发不覆盖

*对于任何* 失败、超时或中断的调用，工作区不新增图片文件；*对于任何* 成功调用，输出文件名带唯一后缀，不覆盖已有文件。

**验证需求：** 3.4、4.2–4.4、6.5

### 6.4 属性 4：一次调用最多一次付费请求

*对于任何* 一次工具调用，向供应商发出的生图或改图请求合计不超过一次。

**验证需求：** 4.5

### 6.5 属性 5：输入图片受限且不被改动

*对于任何* 改图调用，在请求前解析符号链接并校验所有图片位于允许目录内，流式读取受单张 20 MiB 与总计 50 MiB 硬上限约束，发给供应商的图片恰好是参数中列出的文件，且这些文件的内容在调用前后一致。

**验证需求：** 6.3–6.5、非功能需求 1

### 6.6 属性 6：单回合请求数不超过配置上限

*对于任何* 配置了 `maxCallsPerTurn = N` 的回合（含同一轮并行发起多次调用），该回合向供应商发出的生图与改图请求总次数不超过 `N`；本地校验失败的调用不计入 `N`。

**验证需求：** 4.6

## 7. 测试策略

### 7.1 单元测试

- 契约解析：设置输入（含 `editModel`、`maxCallsPerTurn`）、工具参数、`FIRST_PARTY_HINTS` 与 `WORKER_FIRST_PARTY_HINTS`。
- 适配器：用假 `fetch` 覆盖两种接口的生图与改图请求体、`auth.headers` 透传、base64、URL（含 OpenRouter URL 兜底）、错误码、超大响应、错误格式、超时、中断。
- 模型能力解析：支持、不支持、仅改图、只输出 SVG、清单拉取失败。
- 输入图片：自定义 `workspaceRoot`、本机器人附件、父机器人附件、符号链接别名目录（模拟 Docker `agent-data -> sand-data`）、他人附件、符号链接逃逸、流式超限中止、伪装扩展名；断言原文件未变。
- 工具与上限：§4.2 每个条件各一例；现有“未配置时没有 `GenerateImage`”断言继续成立；并发同名生成不覆盖；四类回合的交付提示（§3.1）；`maxCallsPerTurn` 达到上限拒绝、本地失败不消耗次数、并行调用不超限。

### 7.2 集成测试

- 数据库升级回归测试（`scripts/test-db.sh packages/db`）：空库建表与旧库升级，现有机器人开关默认 `false`。
- 服务器设置接口与机器人开关（`scripts/test-db.sh`，电脑接口打桩）：生图/改图继承与覆盖、改图依附生图模型、单回合上限校验、清除模型保留上限、只校验变更的供应商、只改上限时不访问电脑、已保存供应商断开后仍可改上限、`catalog=false`、电脑不可达与电脑 404、模板导入默认关闭、机器人工具不可改开关。
- worker 回合请求：普通机器人、定时/自动化回合、`executor`、`knowledgeWork`、其他子代理、父机器人已归档、改图继承与覆盖解析。

### 7.3 端到端测试

- 远程调试电脑重建后，OpenAI 兼容与 OpenRouter 各选用 1 个支持改图的真实模型：文生图、改用户上传的图、接着改上次结果、两张图合成、单独覆盖改图模型、触发单回合上限拦截、中断一次生成、定时任务生图后交付、子任务生图后由父机器人交付，并在三端查看。场景清单见 §9.12。重建会中断运行中的任务，需先征得用户同意。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| `requirements.md` 需求 1 | §2.3.1、§3.2.1、§3.3、§3.4、§3.6 | 服务器集成测试、适配器单元测试、真实供应商测试按钮 |
| `requirements.md` 需求 2 | §2.3.2、§3.2.2、§3.5、§4.2 | 工具目录单元测试、worker 集成测试、模板导入测试 |
| `requirements.md` 需求 3 | §2.3.3、§3.1、§3.7、§3.10 | 工具单元测试、端到端验收 |
| `requirements.md` 需求 4 | §4.3、§5、§6.3、§6.4、§6.6 | 适配器与工具单元测试、端到端验收 |
| `requirements.md` 需求 5 | §3.8 | 桌面端组件测试、Android 打包与真机检查、iOS `swift test` 与模拟器检查 |
| `requirements.md` 需求 6 | §2.3.3、§3.1、§3.6、§3.9、§6.5 | 输入图片与适配器单元测试、端到端验收 |
| 非功能需求 1–3 | §3.2、§3.5、§3.6、§3.9、§5.3、§6.2 | 单元测试、迁移测试与代码检查 |

逐任务的测试文件见 §9，逐条验收标准的追踪见覆盖矩阵。

## 8. 风险与待确认项

### 8.1 风险

- 各家“OpenAI 兼容”接口差异较大（尺寸取值、返回 URL 或 base64、是否实现 `/images/edits`）。能力未知时只能靠“测试改图”确认。部分中转服务只通过对话接口出图，本版不支持。
- 若改图沿用默认继承且所选生图模型不支持改图，改图会失败；所有者可在设置中为改图单独指定支持改图的模型。
- 部分 OpenRouter 模型（如 xAI、Sourceful V2/V2.5）拒绝显式像素 `size`；通过工具描述引导仅在必要时传 `size` 降低误触发。
- 改图会把用户图片上传给外部供应商。
- 改图是整图重新生成，模型可能改动未要求修改的区域。
- 用户中断时请求会被取消，但供应商仍可能对已完成的生成计费。
- 单回合上限按单个回合独立计数，不限制跨回合/按月累计费用，父回合派生的子任务也独立计数；回合失败后重新派发会重新计数。
- 上限默认不限；未填写时定时与自动化任务的生图次数不受约束。
- 开关只控制 `GenerateImage` 工具，不阻止机器人用用户另行提供的密钥或网页服务处理图片。
- 为生图单独添加的自定义供应商，在聊天模型列表处会提示没有可用聊天模型。

### 8.2 已确认基线与实施前待定项

- **已于 2026-12-01 确认的决定：** 生图与改图默认继承且可单独修改；允许定时/自动化任务与 `executor`、`knowledgeWork` 子任务调用，并支持在设置中配置单回合次数上限；阶段 4 验收选用 1 个支持改图的 OpenAI 兼容模型与 1 个支持改图的 OpenRouter 模型。
- **V1 默认基线（如无额外调整按此实施）：** 仅支持文字描述改图（不做蒙版局部重绘）；未开启生图时不修改系统提示词；输入图片范围限于工作区与归属机器人上传附件目录。
- **复核后采纳的默认做法（如需调整请在实施前提出）：** 改图覆盖依附生图模型；`GenerateImage` 同一会话内排队执行；单回合以电脑端一次回合执行为准。
- **阶段 4 启动前确认：** 当时已连接供应商中具体用于验收的两个真实模型 ID（需支持改图），以及更新调试库结构、重建远程调试电脑的时机。

## 9. 分任务技术规划

每个任务对应一个小节，§9.1–§9.13 依次对应任务 1.1–1.4、2.1–2.4、3.1–3.3、4.1–4.2。开发任务的文件清单与 `tasks.md` 的“主要改哪里”一致；行为规则以 §2–§6 为准，这里写落到哪个文件、用什么接口、怎么测。

### 9.1 任务 1.1：生图契约与命名空间提示

| 文件 | 改法 |
| --- | --- |
| `packages/contracts/src/image-generation.ts`（新增） | 定义下列类型、常量、工具契约和解析函数 |
| `packages/contracts/src/tool-contracts.ts` | `FIRST_PARTY_HINTS`、`WORKER_FIRST_PARTY_HINTS` 各加一条 `GenerateImage` 提示；`firstPartyNamespaceDescription` 现有行为是只为存在的工具渲染提示 |
| `packages/contracts/src/index.ts` | `UpdateBotInput` 增加可选 `imageGenerationEnabled`；`BotView` 增加可选同名字段；`ComputerTurnRequest` 增加可选 `imageGeneration` |
| `packages/contracts/src/service-protocol.ts` | `COMPUTER_API_PATHS` 增加 `imageGenerationProviders`、`imageGenerationVerify`、`imageGenerationTest` |
| `packages/contracts/package.json` | 导出子路径 `./image-generation` |
| `packages/contracts/test/image-generation.test.ts`（新增） | 解析、解码兼容与提示渲染测试 |

`image-generation.ts` 导出：

- 类型：`ImageModelRef`、`ImageGenerationSettingsInput`、`ImageGenerationSettingsView`、`ImageProviderView`、`ImageModelView`、`ImageGenerationTestInput`、`ImageGenerationTestResult`、`TurnImageGeneration`、`GenerateImageInput`。
- 常量：`IMAGE_GENERATION_MAX_INPUTS = 16`、`IMAGE_GENERATION_MAX_BYTES`（20 MiB）、`IMAGE_GENERATION_MAX_TOTAL_INPUT_BYTES`（50 MiB）、`IMAGE_GENERATION_MAX_CALLS_LIMIT = 100`、`IMAGE_TOOL_TIMEOUT_MS = 300_000`、`IMAGE_TEST_UPSTREAM_TIMEOUT_MS = 120_000`、`IMAGE_TEST_SERVER_TIMEOUT_MS = 130_000`。
- 工具：`GENERATE_IMAGE_TOOL`（`name`、`description`、`inputSchema`，内容见 §3.1）。
- 函数：`parseImageGenerationSettingsInput`（三个键必须出现、改图依附生图模型、上限 `null` 或 `1–100`、沿用供应商与模型 ID 规范化）、`parseImageGenerationTestInput`、`parseGenerateImageInput`。解析失败抛出带原因的错误。

### 9.2 任务 1.2：数据库结构与升级测试

| 文件 | 改法 |
| --- | --- |
| `packages/db/prisma/schema.prisma` | 新增 `ImageGenerationSettings` 模型与 `Bot.imageGenerationEnabled` |
| `packages/db/prisma/migrations/202612010001_add_image_generation/migration.sql`（新增） | 可重复执行的加列与建表语句 |
| `packages/db/prisma/migrations/202612010001_add_image_generation/rollback.sql`（新增） | 只删除本功能新增的表和列 |
| `packages/db/test/image-generation-migration.integration.test.ts`（新增） | 写法参照 `user-location-migration.integration.test.ts` |

```prisma
model ImageGenerationSettings {
  id              String   @id @default("global")
  providerId      String?
  modelId         String?
  editProviderId  String?
  editModelId     String?
  maxCallsPerTurn Int?
  updatedAt       DateTime @updatedAt

  @@map("outcomego_image_generation_settings")
}
// model Bot
//   imageGenerationEnabled Boolean @default(false)
```

```sql
-- migration.sql
ALTER TABLE "outcomego_bot" ADD COLUMN IF NOT EXISTS "imageGenerationEnabled" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS "outcomego_image_generation_settings" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "providerId" TEXT,
  "modelId" TEXT,
  "editProviderId" TEXT,
  "editModelId" TEXT,
  "maxCallsPerTurn" INTEGER,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outcomego_image_generation_settings_pkey" PRIMARY KEY ("id")
);

-- rollback.sql: run only before starting the previous server version.
DROP TABLE IF EXISTS "outcomego_image_generation_settings";
ALTER TABLE "outcomego_bot" DROP COLUMN IF EXISTS "imageGenerationEnabled";
```

测试步骤：在一次性库部署当前结构并写入一个机器人 → 删除新表和新列，把 schema 注释改回旧的 `ready` 标记 → 执行 `migration.sql` 两次、`deploy-schema.ts` 两次 → 断言机器人数据保留且开关为 `false`、设置表可经 Prisma 读写 → 执行 `rollback.sql` → 断言只有新增结构消失 → 再次迁移与部署成功。

### 9.3 任务 1.3：服务器设置接口与机器人开关

| 文件 | 改法 |
| --- | --- |
| `apps/server/src/services/image-generation-settings.ts`（新增） | `ImageGenerationSettingsService(prisma, computerFetch)`，提供 `view({ catalog })`、`save(input)`、`test(input)` |
| `apps/server/src/app-service.ts` | 构造服务并注入 `(path, init) => this.computerFetch(path, init)` |
| `apps/server/src/routes/settings.ts` | `/api/server-settings/image-generation`（GET、PUT）与 `/test`（POST），写法同 `web-providers`；认证沿用现有通用入口 |
| `apps/server/src/services/bot-service.ts` | `update` 写入 `imageGenerationEnabled`，并计入 `bot.updated` 的 `settingsChanged` |
| `apps/server/src/services/view-mappers.ts` | `toBotView` 返回该字段 |
| `apps/server/test/image-generation-settings.integration.test.ts`（新增） | 用假 `computerFetch` 覆盖接口与机器人开关 |

- `view`：读设置行；`catalog` 为假直接返回。否则以 15 秒超时请求 providers；404 时 `catalogError` 说明电脑版本不支持，其他失败说明无法连接电脑。
- `save`：按 §2.3.1；verify 超时 10 秒；电脑返回 400 映射为 `image_provider_unavailable`（带原因），404、网络错误和 5xx 映射为 `image_catalog_unavailable`；最后对 `global` 行做 upsert。
- `test`：解析输入后以 130 秒超时请求电脑；200 响应原样返回，其他情况返回 `503 image_catalog_unavailable`。

### 9.4 任务 1.4：阶段 1 检查

不新增代码。检查项：服务器引用的类型和常量均来自 `image-generation.ts`；§3.3 的接口与错误码和实现一致；任务 1.1–1.3 的三个测试文件与 `fresh-schema.integration.test.ts` 通过；`bun run typecheck` 与 `bun run check:architecture` 通过。

### 9.5 任务 2.1：供应商适配器、模型列表、校验与测试接口

| 文件 | 改法 |
| --- | --- |
| `apps/computer/src/image-generation/service.ts`（新增） | `ImageGenerationService(runtime: () => ModelRuntime, modelsPath, fetchImpl = fetch)`：`providers(signal)`、`verify(providerId, signal)`、`prepare(providerId, signal)`（取认证与基础地址）、`request(prepared, { modelId, prompt, size, images }, signal)`（按供应商种类选适配器，唯一登记点）、`test(input, signal)` |
| `apps/computer/src/image-generation/providers.ts`（新增） | 供应商判定、认证头、基础地址（`modelsEndpoint(...)` 结果去掉 `/models`）、候选模型与能力解析 |
| `apps/computer/src/image-generation/openai-adapter.ts`（新增） | §3.6 的生图与改图两个接口 |
| `apps/computer/src/image-generation/openrouter-adapter.ts`（新增） | §3.6 的图片接口 |
| `apps/computer/src/image-generation/response.ts`（新增） | `ImageProviderError(status, message)`、限长读取、URL 下载、文件头识别；用 `@outcomego/shell-jobs` 的 `redactSecrets` 脱敏后截断到 500 字符 |
| `apps/computer/src/image-generation/sample-image.ts`（新增） | 改图测试用 256×256 PNG（base64 常量）与两条固定测试提示词 |
| `apps/computer/src/chat-provider-registry.ts` | 导出现有 `configFile` 供读取 `models.json`，行为不变 |
| `apps/computer/src/main.ts` | 三个路由，写法同现有 `/v1/inference/*` |
| `apps/computer/src/runtime.ts` | 以类字段构造服务（`() => this.requireModelRuntime()` 与 `models.json` 路径），暴露 `imageGenerationProviders`、`verifyImageProvider`、`testImageGeneration`，各自先 `await this.start()` |
| `apps/computer/test/image-generation/providers.test.ts`（新增） | 供应商判定、能力解析、verify、两种测试模式 |
| `apps/computer/test/image-generation/adapters.test.ts`（新增） | 请求体、响应解析、错误、限长、超时、中断、脱敏、单次请求 |

`test` 用 `prepare` 加 `request` 完成一次调用，超时 120 秒，返回 `{ ok, message, durationMs }`，不写任何文件。

### 9.6 任务 2.2：`GenerateImage` 工具

| 文件 | 改法 |
| --- | --- |
| `apps/computer/src/image-generation/input-images.ts`（新增） | `loadInputImages({ paths, cwd, workspaceRoot, ownerBotId, signal })`，按 §3.9 返回 `{ bytes, mimeType, fileName }[]`；把 `attachmentPath` 面向子代理的错误措辞改写为本工具的提示 |
| `apps/computer/src/image-generation/tool.ts`（新增） | `imageGenerationAvailable(active)`（§4.2 电脑侧条件，用 `subagentUsesParentConnectors`）、返回 `RuntimeDynamicTool` 的 `generateImageTool(service, workspaceRoot)`、`deliveryHint(active, fileUrl)`、`outputFileName(...)`（§3.10）、次数占用（§4.3）、`details`（§3.1） |
| `apps/computer/src/agent-file-io.ts` | 为生成图片增加工作区内独占发布模式，路径冲突时保留原文件 |
| `apps/computer/src/runtime/attachments.ts` | `attachmentRoots(ownerBotId?, workspaceRoot = "/workspace")`，现有调用行为不变 |
| `apps/computer/src/runtime/types.ts` | `ActiveTurn` 增加 `imageGeneration?`、`attachmentOwnerBotId?`、`imageGenerationCalls` |
| `apps/computer/src/runtime.ts` | 创建回合时复制两个请求字段并把计数置 `0`；把服务传给 `RuntimeTools` |
| `apps/computer/src/runtime/tools.ts` | 构造函数末尾增加可选参数 `images`（使用 `ImageGenerationService` 的 `prepare`、`request`）；`fullDynamicCatalog` 的附加工具数组按 `this.images && imageGenerationAvailable(active)` 加入；不改 `callDynamicTool` 的并发名单 |
| `apps/computer/src/runtime/content.ts` | `toolItem` 按 §3.7 记录 `tool: "GenerateImage"` |
| `apps/computer/test/runtime/tool-surfaces.test.ts` | 现有“移除生图”用例改名为“未配置时不提供”并保留断言，增加可用条件用例 |
| `apps/computer/test/image-generation/tool.test.ts`（新增） | 模型选择、交付提示、命名与不覆盖、超时与中断、上限、群聊认领、运行项 |
| `apps/computer/test/image-generation/input-images.test.ts`（新增） | 允许来源、越界、超限、格式、原文件不变 |

超时与中断：请求信号取回合中断信号与 `AbortSignal.timeout(IMAGE_TOOL_TIMEOUT_MS)` 的并集；写文件前再次 `signal?.throwIfAborted()`。失败信息以 `Image generation failed` 或 `Image edit failed` 开头。

### 9.7 任务 2.3：worker 下发生效配置

| 文件 | 改法 |
| --- | --- |
| `packages/messaging/src/image-generation.ts`（新增） | `resolveTurnImageGeneration(prisma, { botId, subagentType, parentBotId }): Promise<TurnImageGeneration \| null>` |
| `packages/messaging/src/index.ts` | 导出该函数 |
| `apps/worker/src/worker.ts` | `execute()` 现有 `Promise.all` 增加解析（`parentBotId` 取 `claimed.attachmentOwnerBotId`）；结果非空时写入回合请求的 `imageGeneration` |
| `packages/messaging/test/image-generation.integration.test.ts`（新增） | 解析函数的全部分支 |
| `apps/worker/test/image-generation-turn.integration.test.ts`（新增） | 实际发给电脑的回合请求含或不含该字段；普通、定时、子任务回合；设置修改后下一回合生效 |

解析顺序：子代理类型存在且 `subagentUsesParentConnectors` 为假 → 空；归属机器人取父或自身；机器人不存在、已归档或开关关闭 → 空；设置行无生图模型 → 空；否则按 §2.3.2 组装。

### 9.8 任务 2.4：阶段 2 检查

不新增代码。逐条确认正确性属性有通过的测试：

| 属性 | 测试文件（任务 2.1、2.2） |
| --- | --- |
| §6.1 未启用即不可见 | `tool.test.ts`、`tool-surfaces.test.ts` |
| §6.2 密钥不外泄 | `adapters.test.ts` |
| §6.3 失败不留文件且并发不覆盖 | `tool.test.ts` |
| §6.4 一次调用最多一次付费请求 | `adapters.test.ts` |
| §6.5 输入图片受限且不被改动 | `input-images.test.ts` |
| §6.6 单回合请求数不超过上限 | `tool.test.ts` |

### 9.9 任务 3.1：客户端接口与桌面端

| 文件 | 改法 |
| --- | --- |
| `packages/client-core/src/client.ts` | `imageGenerationSettings(options?: { catalog?: boolean }, signal?)`、`updateImageGenerationSettings(input, signal?)`、`testImageGeneration(input, signal?)` |
| `apps/desktop/src/renderer/components/outcomego/settings/image-generation.tsx`（新增） | 导出 `ImageGenerationSettings`：加载、草稿、应用、两种测试、清除；从已有供应商目录选择模型；改图默认“继承生图模型”；上限输入；能力标签；上传与费用提示；显示 `catalogError`；GET 返回 404（`OutcomeGoClientError.status`）时不渲染 |
| `apps/desktop/src/renderer/components/outcomego/chat-pane.tsx`、`image-generation-canvas.tsx`（新增）、`image-generation-activity.css`（新增样式） | 在对话活动行展示等待画布，交付前保留；支持明暗主题和减少动态效果 |
| `apps/desktop/src/renderer/components/outcomego/image-attachment.tsx` | 用同一画布覆盖尚未加载的生成图片附件，图片可显示时揭示预览 |
| `apps/desktop/src/renderer/lib/thinking-activity.ts` | 从运行项识别 `GenerateImage`，关联输出文件名与已交付附件 |
| `apps/desktop/test/message/thinking-activity.test.ts`、`apps/desktop/test/browser/background-activity.tsx` | 验证运行项识别与等待画布生命周期 |
| `apps/desktop/src/renderer/components/outcomego/settings/model.tsx` | 在现有分组之后渲染该组件 |
| `apps/desktop/src/renderer/components/outcomego/inspector.tsx` | 模型选择下方增加开关，`bot.imageGenerationEnabled !== undefined` 时显示，经 `onUpdate({ imageGenerationEnabled })` 保存；开启且 `catalog: false` 的设置无生图模型时显示提示 |
| `apps/desktop/src/renderer/lib/request-errors.ts` | 新增 `IMAGE_TEST_DEADLINE_MS = 135_000` |
| `apps/desktop/src/renderer/lib/i18n-catalog.ts` | 为所有新增 `t()` 词条添加中文 |
| `apps/desktop/test/image-generation-settings-ui.test.tsx`（新增） | 按 `plugin-notification-settings-ui.test.tsx` 的方式模拟 `api` |

### 9.10 任务 3.2：Android

| 文件 | 改法 |
| --- | --- |
| `apps/android/app/src/main/kotlin/com/outcomego/features/SettingsScreens.kt` | `SettingsScreen` 增加 `onImageGeneration` 与入口行；新增 `ImageGenerationSettingsScreen`（选模型与手动输入、改图继承或覆盖、上限、能力标签、上传与费用提示、两种测试、清除、404 提示升级），文案用 `localizedText` 提供中英文 |
| `apps/android/app/src/main/kotlin/com/outcomego/features/FeatureContracts.kt` | 数据类 `ImageModelRef`、`ImageModel`、`ImageProvider`、`ImageGenerationSettings`、`ImageTestResult`；`FeatureGateway` 增加 `loadImageGeneration(catalog)`、`saveImageGeneration(settings)`、`testImageGeneration(model, mode)` |
| `apps/android/app/src/main/kotlin/com/outcomego/features/FeatureGatewayDefaults.kt` | `UnsupportedFeatureGateway` 实现三个新方法，返回 `unavailable()` |
| `apps/android/app/src/main/kotlin/com/outcomego/features/LiveFeatureGateway.kt` | GET、PUT、POST；PUT 请求体用 `JsonNull` 显式写出三个键 |
| `apps/android/app/src/main/java/com/outcomego/android/ui/OutcomeGoApp.kt` | 路由常量 `IMAGE_GENERATION = "image-generation"`、对应页面与设置入口；向 `BotDetailsScreen` 传回调，并用 `loadImageGeneration(false)` 判断是否提示 |
| `apps/android/app/src/main/java/com/outcomego/android/ui/screens/details/BotAndConversationScreens.kt` | `BotDetailsScreen` 增加开关（值非空时显示）与提示 |
| `apps/android/app/src/main/java/com/outcomego/android/AppViewModel.kt` | `setBotImageGeneration(conversation, enabled)`，PATCH 写法同 `setBotNotifications` |
| `apps/android/app/src/main/java/com/outcomego/android/data/MobileData.kt` | `Conversation` 增加 `imageGenerationEnabled: Boolean? = null` |
| `apps/android/app/src/main/java/com/outcomego/android/data/HttpMobileGateway.kt` | 两处构造 `Conversation` 的位置解析可空布尔 |
| `apps/android/app/src/main/java/com/outcomego/android/data/AndroidCoreAdapters.kt` | 提取 `readTimeoutMillis(path)`：生图测试路径返回 `135_000`，其余返回 `35_000` |
| `apps/android/app/src/test/kotlin/com/outcomego/features/ImageGenerationGatewayTest.kt`（新增） | 解析、旧服务器缺字段为 `null`、PUT 显式 `null`、超时函数、404 |

本机使用 `bash scripts/android/package-debug.sh --test` 先运行共享模块与 Android JVM 单元测试，再构建调试 APK。真机安装与界面验收在阶段 4 经用户授权后执行。

### 9.11 任务 3.3：iOS

| 文件 | 改法 |
| --- | --- |
| `apps/ios/Sources/Core/ImageGenerationSettings.swift`（新增） | `Codable` 结构、接口路径、显式写出 `null` 的保存请求体、`testTimeout: TimeInterval = 135` |
| `apps/ios/Sources/Core/Models.swift` | `Bot` 增加 `imageGenerationEnabled: Bool?`。该文件同时编进分享扩展，只用基础类型，不引用新文件里的类型 |
| `apps/ios/Sources/App/ImageGenerationSettingsView.swift`（新增） | 设置项同 Android；另列出开关字段非空的机器人，经 PATCH `/api/v0/bots/:id` 切换；404 时提示升级服务器 |
| `apps/ios/Sources/App/SettingsView.swift` | 增加 `SettingsRoute.imageGeneration`、入口与目标页 |
| `apps/ios/Sources/Localizable.xcstrings` | 新词条提供 `zh-Hans` 译文并标记 `translated`，占位符一致（`check-native-config.py` 检查） |
| `apps/ios/Tests/CoreTests/ImageGenerationSettingsTests.swift`（新增） | 解码、旧服务器缺字段、保存体显式 `null`、能力字段、超时常量 |

`Sources` 是工程的文件系统同步组，`Package.swift` 按目录编译 `Sources/Core`，新增文件不需要改工程文件。

本机验证时为 iOS 命令单次指定 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`，编译模拟器调试包并运行核心测试。

### 9.12 任务 4.1：端到端验收

准备步骤：

1. 征得用户同意（会更新调试库结构，重建电脑会中断运行中的任务）。
2. `scripts/dev/debug.sh db-push` 更新调试库（本功能只新增表和列）。
3. 按根目录 `AGENTS.md`“Remote Debug Computer”：试运行比对、备份差异文件、同步、重建 `computer` 与 `computer-memory-init`。同步时比对 `docker/computer.Dockerfile` 实际复制的 `bun.lock` 与各工作区 `package.json`，保证容器的 frozen 安装使用同一版本的构建输入。
4. `scripts/dev/debug.sh check` 通过后，用 `scripts/dev/debug.sh up` 启动服务器和 worker。
5. 准备桌面端、Android（打包脚本与安装脚本）和 iOS 模拟器。

| 场景 | 操作 | 期望 | 验收 |
| --- | --- | --- | --- |
| S0 | 执行准备步骤 2–4 后检查原有数据与机器人开关 | 电脑健康，原有数据保留，开关默认关闭 | 2.1 |
| S1 | 配置 OpenAI 兼容模型，测试生成与测试改图 | 两项成功，点击前有费用提示 | 1.1、1.2、1.5、1.7 |
| S2 | 换成 OpenRouter 模型重复 S1 | 同上，能力标签正确 | 1.1、1.5、1.7 |
| S3 | 让未开启的机器人画图 | 回合没有 `GenerateImage` 工具 | 2.4 |
| S4 | 开启后文生图 | 显示状态文案，三端看到图片附件 | 2.3、3.1、3.2、3.5 |
| S5 | 上传照片改图、接着改、两图合成 | 得到新文件，原图不变 | 6.1、6.2、6.5、6.7 |
| S6 | 单独指定改图模型，再恢复继承 | 运行项记录的模型随之变化 | 1.2、1.3、6.1 |
| S7 | 上限设为 1，一个回合要两张 | 第二次被拦截并说明上限 | 4.6 |
| S8 | 生成过程中打断 | 工作区没有新文件 | 4.3 |
| S9 | 定时任务生图 | 经 `WakeParent` 交到对话中 | 2.3、3.7 |
| S10 | 让执行类子任务改用户上传的图 | 父机器人把结果发给用户 | 2.7、3.7、6.2 |
| S11 | 清除生图模型 | 下一回合没有工具，开关与上限保留 | 1.3、2.4 |

结果写入 `specs/013-机器人生图能力/docs/` 下带日期的验收记录。缺少真机、模拟器或供应商密钥的场景标为待验证并写明原因。

### 9.13 任务 4.2：最终检查

不新增代码。运行 `bun run check` 与规格结构检查；按覆盖矩阵的验收标准追踪表逐条填写结果（通过，或待验证及原因）；未解决的风险、延期项和取消项写回本 Spec。
