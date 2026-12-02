# 任务清单 - 机器人生图与改图能力（人话版）

状态：Draft

需求见 [需求文档](requirements.md)，设计见 [设计文档](design.md)，需求追踪见 [需求覆盖矩阵](docs/20261201-需求覆盖矩阵.md)。

## 这份文档是干什么的

按顺序说明先做什么、每步改什么、怎么判断完成。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住（写明卡点）
- `IN_REVIEW`：已有结果，等复核
- `DONE`：已完成并回写状态
- `CANCELLED`：取消（写明原因）

只有 `DONE` 的任务才能勾选 `[x]`。

## 写法约定

- 每个任务在 `design.md` §9 有对应的技术规划小节，“主要改哪里”与该小节的文件清单一致。
- “怎么算完成”每一条末尾用〔〕标明它证明哪些验收标准。“验收 x.y”指 `requirements.md` 需求 x 的第 y 条，“非功能 x.y”指非功能需求 x 的第 y 条。
- 一条验收标准可能由多个任务共同完成，各任务只负责自己那一层。
- “怎么验证”里的命令在仓库根目录运行（另有说明的除外）。依赖真机、模拟器、CI 或真实密钥而暂时无法验证的条目，标为待验证并写明原因，任务保持 `IN_REVIEW`。

---

## 阶段 1：契约与服务器

变更前基线：`bun run check:architecture` 通过。`bun run typecheck` 退出码 2，`@outcomego/messaging` 中 `request-notifications.ts` 与 `plugin-notifications.integration.test.ts` 共四处报 TS2339（生成的 Prisma 类型缺少 `pluginNotificationSubscription`，DB 类型检查命中缓存）。

- [ ] 1.1 定义生图契约与命名空间提示
  - 状态：IN_REVIEW
  - 验证记录：契约测试 6 项通过，覆盖全部完成条件。`bun run db:generate` 清除基线 Prisma 类型错误后，工作区类型检查仍报既有的服务器插件通知测试错误（`plugin-notifications.integration.test.ts` 第 304、307 行 TS2339；`plugin/plugin-notification-render.test.ts` 第 30 行 TS2353）。
  - 这一步到底做什么：定义工具契约、命名空间提示、设置类型、机器人字段、回合字段和电脑接口路径。
  - 做完你能看到什么：服务器、电脑、客户端引用同一套类型和限制常量。
  - 先依赖什么：无
  - 开始前先看：`requirements.md` 需求 1–4、需求 6；`design.md` §3.1–§3.5、§9.1
  - 主要改哪里：
    - `packages/contracts/src/image-generation.ts`（新增）
    - `packages/contracts/src/tool-contracts.ts`
    - `packages/contracts/src/index.ts`
    - `packages/contracts/src/service-protocol.ts`
    - `packages/contracts/package.json`
    - `packages/contracts/test/image-generation.test.ts`（新增）
  - 这一步先不做什么：不改捕获的 `tool-reference.json`。
  - 怎么算完成：
    1. 设置输入解析接受合法值，拒绝缺键、无生图模型却带改图模型、超出 `1–100` 的上限〔验收 1.4〕
    2. 工具参数解析覆盖 `input_images` 的 1–16 项、`size` 格式和 `filename`〔验收 3.3、6.4〕
    3. 视图类型含三个能力字段，测试输入含 `generate` 与 `edit` 两种模式〔验收 1.5、1.7〕
    4. `UpdateBotInput` 与 `BotView` 的可选开关字段可编解码〔验收 2.2〕
    5. 不带 `imageGeneration` 的回合请求可解码，带未知字段的请求解码时忽略该字段〔非功能 2.2〕
    6. 工具说明含尺寸、附件路径、上次结果路径、外传和交付提示的指引；命名空间提示只在工具存在时出现〔验收 3.3、6.7〕
  - 怎么验证：`bun test packages/contracts/test/image-generation.test.ts`；`bun run typecheck`
  - 对应需求：需求 1、需求 2、需求 3、需求 6；验收 1.4、1.5、1.7、2.2、3.3、6.4、6.7；非功能 2.2
  - 对应设计：`design.md` §3.1、§3.2、§3.3、§3.4、§3.5、§9.1

- [x] 1.2 增加数据库结构、回退脚本与升级测试
  - 状态：DONE
  - 验证记录：隔离 PostgreSQL 中四项测试通过，新建与升级开关默认关闭，重复迁移与部署保留机器人数据，回退只删除新增表和列，之后可再次升级。
  - 这一步到底做什么：新增全局设置表和机器人开关列，提供迁移、回退脚本和回归测试。
  - 做完你能看到什么：旧库升级后现有机器人开关全部关闭，数据保留，且可回退。
  - 先依赖什么：1.1
  - 开始前先看：`requirements.md` 需求 2、非功能需求 2；`design.md` §3.2、§9.2
  - 主要改哪里：
    - `packages/db/prisma/schema.prisma`
    - `packages/db/prisma/migrations/202612010001_add_image_generation/migration.sql`（新增）
    - `packages/db/prisma/migrations/202612010001_add_image_generation/rollback.sql`（新增）
    - `packages/db/test/image-generation-migration.integration.test.ts`（新增）
  - 这一步先不做什么：不对调试库执行任何操作。
  - 怎么算完成：
    1. 空库建表与旧结构升级后，机器人开关默认 `false`〔验收 2.1〕
    2. 迁移与部署重复执行成功，原有数据不变〔非功能 2.1〕
    3. 回退脚本只删除新增结构，之后能再次升级〔非功能 2.3〕
  - 怎么验证：`bash scripts/test-db.sh packages/db/test/image-generation-migration.integration.test.ts packages/db/test/fresh-schema.integration.test.ts`
  - 对应需求：需求 2；验收 2.1；非功能 2.1、2.3
  - 对应设计：`design.md` §3.2、§9.2

- [x] 1.3 服务器设置接口与机器人开关
  - 状态：DONE
  - 验证记录：隔离 PostgreSQL 中三项测试通过。覆盖接口读写、离线和旧电脑返回、仅校验变更模型、脱敏边界、测试超时、开关保存与事件、模板默认值和管理工具字段隔离。
  - 这一步到底做什么：实现读、写、测试接口，支持修改机器人开关。
  - 做完你能看到什么：用接口即可完成全部生图设置。
  - 先依赖什么：1.2
  - 开始前先看：`requirements.md` 需求 1、2；`design.md` §2.3.1、§3.3、§9.3
  - 主要改哪里：
    - `apps/server/src/services/image-generation-settings.ts`（新增）
    - `apps/server/src/app-service.ts`
    - `apps/server/src/routes/settings.ts`
    - `apps/server/src/services/bot-service.ts`
    - `apps/server/src/services/view-mappers.ts`
    - `apps/server/test/image-generation-settings.integration.test.ts`（新增）
  - 这一步先不做什么：不在服务器保存或读取供应商密钥；不使用 `computerJson`。
  - 怎么算完成：
    1. 读接口返回已保存值与候选列表，`catalog=false` 时不访问电脑〔验收 1.1〕
    2. 电脑不可达或返回 404 时仍返回已保存值和 `catalogError`〔验收 1.6〕
    3. 可保存生图模型、改图覆盖和单回合上限，可恢复继承，返回 `effectiveEditModel`〔验收 1.2〕
    4. 清除生图模型后改图覆盖一并为空，上限与机器人开关保留〔验收 1.3〕
    5. 非法输入和不可用供应商被拒绝，原设置不变〔验收 1.4〕
    6. 只改上限、清除模型、原样提交时不调用 verify，电脑不可达或供应商断开也能保存〔验收 1.8〕
    7. 测试接口透传成功与失败结果，电脑超时用 130 秒，404 与不可达返回 503〔验收 1.5〕
    8. 开关可经接口修改、出现在 `BotView`，并计入 `bot.updated`〔验收 2.2〕
    9. 新建与模板导入的机器人开关关闭〔验收 2.1〕
    10. `UpdateProfile`、`UpdateAgent`、`CreateAgent` 无法修改开关〔验收 2.6〕
    11. 接口响应与数据库中没有供应商密钥〔非功能 1.1〕
  - 怎么验证：`bash scripts/test-db.sh apps/server/test/image-generation-settings.integration.test.ts`
  - 对应需求：需求 1、需求 2；验收 1.1、1.2、1.3、1.4、1.5、1.6、1.8、2.1、2.2、2.6；非功能 1.1
  - 对应设计：`design.md` §2.3.1、§3.2、§3.3、§9.3

### 阶段检查

- [ ] 1.4 阶段 1 检查
  - 状态：IN_REVIEW
  - 验证记录：架构检查、契约测试 6 项、隔离 PostgreSQL 的数据库与设置接口测试 62 项通过。串行复跑工作区类型检查，仅剩任务 1.1 记录的既有服务器插件通知测试错误。
  - 这一步到底做什么：确认契约、数据库、接口一致。
  - 做完你能看到什么：可以开始接电脑端。
  - 先依赖什么：1.1、1.2、1.3
  - 开始前先看：`requirements.md`、`design.md` §9.4
  - 主要改哪里：无新增改动，只修复本阶段发现的问题
  - 这一步先不做什么：不扩范围。
  - 怎么算完成：
    1. 服务器接口、错误码与契约一致，阶段 1 的测试全部通过〔验收 1.1、1.2、1.3、1.4、1.5、1.6、1.8〕
    2. 开关默认值、修改与限制的测试通过〔验收 2.1、2.2、2.6；非功能 2.1〕
    3. 旧格式与带未知字段的回合请求解码测试通过，类型检查与架构检查通过〔非功能 2.2〕
  - 怎么验证：`bun run typecheck`；`bun run check:architecture`；`bun test packages/contracts/test/image-generation.test.ts`；`bash scripts/test-db.sh packages/db apps/server/test/image-generation-settings.integration.test.ts`
  - 对应需求：需求 1、需求 2；验收 1.1、1.2、1.3、1.4、1.5、1.6、1.8、2.1、2.2、2.6；非功能 2.1、2.2
  - 对应设计：`design.md` §3.1、§3.2、§3.3、§3.4、§3.5、§9.4

---

## 阶段 2：电脑与调度

- [ ] 2.1 供应商适配器、模型列表、校验与测试接口
  - 状态：IN_REVIEW
  - 验证记录：生图目录 16 项和电脑包类型检查通过。覆盖 Magpie 目录、普通兼容目录回退、ChatGPT OAuth 与 JSON 改图、OpenRouter OAuth、无重试、错误脱敏、取消、限长、能力标签及 120 秒测试链路。工作区类型检查仍报任务 1.1 记录的服务器既有错误。调试电脑没有直连 ChatGPT 登录，待阶段 4 实测。
  - 这一步到底做什么：实现两种接口的生图与改图、供应商判定与校验、候选模型与能力、两种测试。
  - 做完你能看到什么：电脑能列出供应商和模型能力、快速校验单个供应商、完成测试生成和测试改图。
  - 先依赖什么：1.4
  - 开始前先看：`design.md` §3.4、§3.6、§5、§9.5
  - 主要改哪里：
    - `apps/computer/src/image-generation/service.ts`（新增）
    - `apps/computer/src/image-generation/providers.ts`（新增）
    - `apps/computer/src/image-generation/openai-adapter.ts`（新增）
    - `apps/computer/src/image-generation/openrouter-adapter.ts`（新增）
    - `apps/computer/src/image-generation/response.ts`（新增）
    - `apps/computer/src/image-generation/sample-image.ts`（新增）
    - `apps/computer/src/chat-provider-registry.ts`
    - `apps/computer/src/main.ts`
    - `apps/computer/src/runtime.ts`
    - `apps/computer/test/image-generation/providers.test.ts`（新增）
    - `apps/computer/test/image-generation/adapters.test.ts`（新增）
  - 这一步先不做什么：不做蒙版局部重绘，不接 Gemini 原生接口。
  - 怎么算完成：
    1. 只列出支持生图且已连接的供应商；解析 OpenRouter 与 Magpie 的能力，排除仅 SVG 的 OpenRouter 模型，为已登入的 ChatGPT 展示 GPT Image，单个清单失败只影响该供应商〔验收 1.1、1.7〕
    2. verify 对可用供应商返回成功、否则返回原因，且不拉取模型清单〔验收 1.4〕
    3. 两种测试各发一次调用，上游超时 120 秒，不写文件〔验收 1.5〕
    4. OpenAI 兼容、OpenRouter 与 ChatGPT 的生图与改图请求体正确，`size` 原样传递，按各连接传递认证头〔验收 3.3、6.1〕
    5. 供应商错误保留状态码和脱敏原因；不支持改图时报错，不改做生图〔验收 4.1、6.6〕
    6. 超时与中断能取消请求；任何失败都只发一次请求〔验收 4.2、4.3、4.5〕
    7. 响应与下载按上限读取，识别 PNG、JPEG、WEBP，下载不带认证头〔验收 4.4〕
    8. 错误信息与日志中不出现密钥和自定义请求头的值〔非功能 1.1〕
    9. 适配器只在 `service.ts` 一处选择〔非功能 3.1〕
  - 怎么验证：`bun test apps/computer/test/image-generation`；`bun run typecheck`
  - 对应需求：需求 1、需求 3、需求 4、需求 6；验收 1.1、1.4、1.5、1.7、3.3、4.1、4.2、4.3、4.4、4.5、6.1、6.6；非功能 1.1、3.1
  - 对应设计：`design.md` §3.4、§3.6、§5、§6.2、§6.4、§9.5

- [ ] 2.2 `GenerateImage` 工具、输入图片、单回合上限与运行状态
  - 状态：IN_REVIEW
  - 验证记录：电脑运行时、工具与契约兼容测试通过 522 项，跳过既有 Granola 源文件测试 1 项。证据覆盖工具目录、四种交付、路径与限长、原图保留、并行计数、超时和打断、运行项和群认领。流式计数和结束即取消通过代码检查。工作区类型检查仍有任务 1.1 记录的既有错误。
  - 这一步到底做什么：按条件提供工具、安全读取输入图片、控制次数、写入结果、返回交付提示并记录运行项。
  - 做完你能看到什么：带配置的回合能生图和改图并得到唯一新文件，达到上限被拦截，运行中显示“正在生成图片”。
  - 先依赖什么：2.1
  - 开始前先看：`design.md` §2.3.3、§3.1、§3.7、§3.9、§3.10、§4.2、§4.3、§9.6
  - 主要改哪里：
    - `apps/computer/src/image-generation/input-images.ts`（新增）
    - `apps/computer/src/image-generation/tool.ts`（新增）
    - `apps/computer/src/agent-file-io.ts`
    - `apps/computer/src/runtime/attachments.ts`
    - `apps/computer/src/runtime/types.ts`
    - `apps/computer/src/runtime.ts`
    - `apps/computer/src/runtime/tools.ts`
    - `apps/computer/src/runtime/content.ts`
    - `apps/computer/test/runtime/tool-surfaces.test.ts`
    - `apps/computer/test/image-generation/tool.test.ts`（新增）
    - `apps/computer/test/image-generation/input-images.test.ts`（新增）
  - 这一步先不做什么：不改系统提示词。
  - 怎么算完成：
    1. §4.2 每个电脑侧条件各有正反例；未带配置时现有“没有该工具”断言保持通过〔验收 2.3、2.4、2.7、2.8〕
    2. 无输入图片用生图模型，有输入图片用改图模型〔验收 3.1、6.1〕
    3. 能读取工作区、上次结果、本机器人附件和父机器人附件，含符号链接别名目录〔验收 6.2〕
    4. 越界路径、缺失文件和符号链接逃逸在请求前失败并提示复制到工作区〔验收 6.3〕
    5. 张数、单张、合计和格式超限在请求前失败，读取到上限即中止〔验收 6.4〕
    6. 原文件内容不变，结果总是新文件，发给供应商的只有列出的图片〔验收 6.5；非功能 1.2〕
    7. 文件名按 §3.10 生成，并发同名调用互不覆盖〔验收 3.4〕
    8. 300 秒超时与打断后不写文件，结果格式或大小不合格时不写文件〔验收 4.2、4.3、4.4〕
    9. 达到上限时不发请求；本地校验失败不占次数；同一轮并行调用不超限〔验收 4.6〕
    10. 子任务、定时回合、直出私聊、其他回合四种交付提示各有测试〔验收 3.7〕
    11. 目录中的工具定义使用 `GENERATE_IMAGE_TOOL` 的说明，返回的结果路径可直接作为下一次调用的输入图片〔验收 6.7〕
    12. 运行项 `tool` 记为 `GenerateImage`，其他动态工具不变〔验收 3.5〕
    13. 群聊回合未认领任务时按现有规则拦截〔验收 3.6〕
    14. 运行项详情含 §3.1 列出的八个字段〔非功能 3.2〕
  - 怎么验证：`bun test apps/computer/test/image-generation apps/computer/test/runtime apps/computer/test/tool-schema-parity.test.ts`；`bun run typecheck`
  - 对应需求：需求 2、需求 3、需求 4、需求 6；验收 2.3、2.4、2.7、2.8、3.1、3.4、3.5、3.6、3.7、4.2、4.3、4.4、4.6、6.1、6.2、6.3、6.4、6.5、6.7；非功能 1.2、3.2
  - 对应设计：`design.md` §2.3.3、§3.1、§3.7、§3.9、§3.10、§4.2、§4.3、§6.1、§6.3、§6.5、§6.6、§9.6

- [ ] 2.3 worker 下发生效配置
  - 状态：IN_REVIEW
  - 验证记录：解析及真实队列派发的两项生图集成测试通过，覆盖普通、定时、两类继承子任务、其他子任务、归档与设置变更。全 worker 命令首次运行暴露模拟电脑响应缺少事件类型，修正后定向与全工作区复跑通过，worker 290 项通过、3 项跳过。工作区类型检查仅剩任务 1.1 的既有错误。
  - 这一步到底做什么：解析归属机器人开关和全局配置，写入回合请求。
  - 做完你能看到什么：开关、模型或上限修改后下一回合生效。
  - 先依赖什么：2.2
  - 开始前先看：`design.md` §2.3.2、§3.5、§4.2、§9.7
  - 主要改哪里：
    - `packages/messaging/src/image-generation.ts`（新增）
    - `packages/messaging/src/index.ts`
    - `apps/worker/src/worker.ts`
    - `packages/messaging/test/image-generation.integration.test.ts`（新增）
    - `apps/worker/test/image-generation-turn.integration.test.ts`（新增）
  - 这一步先不做什么：不改变正在运行的回合。
  - 怎么算完成：
    1. 开关开启且已配置时，普通回合与定时回合的请求带生效模型〔验收 2.3〕
    2. 改图模型按覆盖值或继承生图模型下发〔验收 1.2〕
    3. 开关关闭、未配置或已清除时请求不带该字段〔验收 1.3、2.4〕
    4. 修改开关后下一回合生效〔验收 2.2〕
    5. 两类子任务沿用父机器人开关，父机器人缺失或归档按关闭，其他子代理不带字段〔验收 2.7〕
    6. 单回合上限原样下发〔验收 4.6〕
  - 怎么验证：`bash scripts/test-db.sh packages/messaging/test/image-generation.integration.test.ts apps/worker`；`bun run typecheck`
  - 对应需求：需求 1、需求 2、需求 4；验收 1.2、1.3、2.2、2.3、2.4、2.7、4.6
  - 对应设计：`design.md` §2.3.2、§3.5、§4.2、§4.3、§9.7

### 阶段检查

- [ ] 2.4 阶段 2 检查
  - 状态：IN_REVIEW
  - 验证记录：属性 6.1–6.6 的定向测试通过。隔离 PostgreSQL 全工作区检查为 24/25 个任务通过，所有生图测试通过；服务器既有测试有四项失败，分别为外部回复通知夹具缺少 channel、成果恢复诊断未返回预期通知、人工任务日期断言匹配当日时间戳、插件市场预期 25 项而实际 29 项。类型检查仍报任务 1.1 记录的既有错误。
  - 这一步到底做什么：确认从设置到生成的链路完整。
  - 做完你能看到什么：每条正确性属性都有通过的测试。
  - 先依赖什么：2.1、2.2、2.3
  - 开始前先看：`requirements.md` 需求 2–4、需求 6；`design.md` §6、§9.8
  - 主要改哪里：无新增改动，只修复本阶段发现的问题
  - 这一步先不做什么：不做界面。
  - 怎么算完成：
    1. 属性 6.1 的测试通过〔验收 2.3、2.4、2.7、2.8〕
    2. 属性 6.2–6.4 的测试通过〔验收 3.4、4.2、4.3、4.4、4.5；非功能 1.1〕
    3. 属性 6.5、6.6 的测试通过〔验收 4.6、6.3、6.4、6.5〕
    4. 全部工作区测试与类型检查通过，其中不带 `imageGeneration` 的回合照常运行且没有生图工具〔非功能 2.2〕
  - 怎么验证：`bash scripts/test-db.sh`；`bun run typecheck`
  - 对应需求：需求 2、需求 3、需求 4、需求 6；验收 2.3、2.4、2.7、2.8、3.4、4.2、4.3、4.4、4.5、4.6、6.3、6.4、6.5；非功能 1.1、2.2
  - 对应设计：`design.md` §6、§9.8

---

## 阶段 3：三端界面

- [ ] 3.1 客户端接口与桌面端
  - 状态：IN_REVIEW
  - 验证记录：桌面组件测试 4 项、桌面包类型检查、渲染器构建和中英文目录检查通过。覆盖目录选择、默认对话供应商、应用后测试、已保存值测试、恢复继承、清除和 135 秒测试期限。调试电脑更新后，桌面 `magpie01` 选择器已显示图片模型。工作区类型检查仍报任务 1.1 记录的服务器既有错误。真实附件和运行状态待阶段 4。
  - 等待画布验证：运行状态和桌面设置定向测试共 9 项通过，现有开发预览的浏览器活动测试共 87 项通过。明暗主题均模拟了工具先完成、对话延迟同步和附件延迟加载，画布保持至图片可显示；失败和取消时清除。只读核对两个真实调试回合，工具输出和附件文件名均匹配。减少动态效果通过样式检查。
  - 这一步到底做什么：增加客户端方法、模型页生图分组和机器人开关。
  - 做完你能看到什么：桌面端完成全部生图设置。
  - 先依赖什么：2.4
  - 开始前先看：`requirements.md` 需求 5；`design.md` §3.3、§3.8、§9.9
  - 主要改哪里：
    - `packages/client-core/src/client.ts`
    - `apps/desktop/src/renderer/components/outcomego/settings/image-generation.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/settings/model.tsx`
    - `apps/desktop/src/renderer/components/outcomego/inspector.tsx`
    - `apps/desktop/src/renderer/components/outcomego/chat-pane.tsx`
    - `apps/desktop/src/renderer/components/outcomego/image-generation-canvas.tsx`（新增）
    - `apps/desktop/src/renderer/components/outcomego/image-generation-activity.css`（新增）
    - `apps/desktop/src/renderer/components/outcomego/image-attachment.tsx`
    - `apps/desktop/src/renderer/lib/thinking-activity.ts`
    - `apps/desktop/src/renderer/lib/request-errors.ts`
    - `apps/desktop/src/renderer/lib/i18n-catalog.ts`
    - `apps/desktop/test/image-generation-settings-ui.test.tsx`（新增）
    - `apps/desktop/test/message/thinking-activity.test.ts`
    - `apps/desktop/test/browser/background-activity.tsx`
  - 这一步先不做什么：不新增设置导航页；不对既有文件跑格式化。
  - 怎么算完成：
    1. 模型页出现生图分组，机器人设置出现开关〔验收 5.1〕
    2. 从已有供应商目录选择模型，未配置时优先显示当前对话供应商，电脑不可达时仍显示已保存值与原因〔验收 1.1、1.6〕
    3. 显示能力标签与图片上传提示〔验收 1.7；非功能 1.2〕
    4. 保存、改图覆盖与恢复继承、清除可用；清除生图模型同时清除覆盖；保存失败保留草稿〔验收 1.2、1.3〕
    5. 上限输入只接受空或 `1–100`，服务器拒绝时显示原因〔验收 1.4〕
    6. 显式测试使用已应用配置，“应用”测试更换的模型，费用提示与 135 秒上限有效〔验收 1.5〕
    7. 开关可切换；开启但无生图模型时提示〔验收 2.2、2.5〕
    8. 旧服务器（接口 404 或缺开关字段）时隐藏控件〔验收 5.4〕
    9. 中英文词条齐全〔验收 5.5〕
    10. 在桌面端打开机器人发来的生成图片，按普通附件显示〔验收 3.2〕
    11. 生图或改图运行时显示等待画布，成功后保持至图片可显示，失败或取消时清除；减少动态效果时静态显示并直接切换〔验收 3.5〕
  - 怎么验证：`bun test apps/desktop/test/image-generation-settings-ui.test.tsx`；`bun run check:i18n`；`bun run typecheck`；开发版桌面端人工检查
  - 对应需求：需求 1、需求 2、需求 3、需求 5；验收 1.1、1.2、1.3、1.4、1.5、1.6、1.7、2.2、2.5、3.2、5.1、5.4、5.5；非功能 1.2
  - 对应设计：`design.md` §3.3、§3.8、§9.9

- [ ] 3.2 Android
  - 状态：IN_REVIEW
  - 验证记录：`bash scripts/android/package-debug.sh --test` 的共享模块测试、Android JVM 测试与 `assembleDebug` 成功。新增测试 3 项通过。APK 为 `/Users/jackson/Code/openteam/apps/android/app/build/outputs/apk/debug/androidApp-debug.apk`，SHA-256 为 `01e73464cd0e3784caa92c72aa6772055141ce06e7e23bc9822679d254c37573`。真机附件与运行状态待阶段 4。
  - 这一步到底做什么：增加生图设置页和机器人详情开关。
  - 做完你能看到什么：Android 完成全部生图设置。
  - 先依赖什么：2.4
  - 开始前先看：`requirements.md` 需求 5；`design.md` §3.3、§3.7、§3.8、§9.10
  - 主要改哪里：
    - `apps/android/app/src/main/kotlin/com/outcomego/features/SettingsScreens.kt`
    - `apps/android/app/src/main/kotlin/com/outcomego/features/FeatureContracts.kt`
    - `apps/android/app/src/main/kotlin/com/outcomego/features/FeatureGatewayDefaults.kt`
    - `apps/android/app/src/main/kotlin/com/outcomego/features/LiveFeatureGateway.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/ui/OutcomeGoApp.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/ui/screens/details/BotAndConversationScreens.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/AppViewModel.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/data/MobileData.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/data/HttpMobileGateway.kt`
    - `apps/android/app/src/main/java/com/outcomego/android/data/AndroidCoreAdapters.kt`
    - `apps/android/app/src/test/kotlin/com/outcomego/features/ImageGenerationGatewayTest.kt`（新增）
  - 这一步先不做什么：不直接运行 `./gradlew`；不改共享模块。
  - 怎么算完成：
    1. 设置中有生图页面，机器人详情有开关〔验收 5.2〕
    2. 列出供应商与模型并支持手动输入，电脑不可达时仍显示已保存值与原因〔验收 1.1、1.6〕
    3. 显示能力标签与图片上传提示〔验收 1.7；非功能 1.2〕
    4. 保存、改图覆盖与恢复继承、清除可用，请求体显式带 `null`〔验收 1.2、1.3〕
    5. 上限输入只接受空或 `1–100`，服务器拒绝时显示原因〔验收 1.4〕
    6. 两个测试按钮带费用提示，超过 35 秒的测试不被提前掐断〔验收 1.5〕
    7. 开关可切换；开启但无生图模型时提示〔验收 2.2、2.5〕
    8. 旧服务器缺字段时解析为 `null` 并隐藏开关，接口 404 时提示升级〔验收 5.4〕
    9. 中英文文案齐全〔验收 5.5〕
    10. 设备上查看生成图片附件和“正在生成图片”状态〔验收 3.2、3.5〕
    11. 共享模块与 Android JVM 单元测试通过，调试包构建成功并记录 APK 绝对路径与 SHA-256〔验收 5.2〕
  - 怎么验证：`bash scripts/android/package-debug.sh --test`；真机经用户授权后用 `bash scripts/android/run-xiaomi.sh` 安装并人工检查
  - 对应需求：需求 1、需求 2、需求 3、需求 5；验收 1.1、1.2、1.3、1.4、1.5、1.6、1.7、2.2、2.5、3.2、3.5、5.2、5.4、5.5；非功能 1.2
  - 对应设计：`design.md` §3.3、§3.7、§3.8、§9.10

- [ ] 3.3 iOS
  - 状态：IN_REVIEW
  - 验证记录：本机原生配置检查与 7 项渲染测试通过，Swift Core 351 项通过（新增生图测试 3 项），模拟器调试包构建成功。真实生成图片附件显示待阶段 4。
  - 这一步到底做什么：增加生图设置页和机器人开关列表。
  - 做完你能看到什么：iOS 完成全部生图设置。
  - 先依赖什么：2.4
  - 开始前先看：`requirements.md` 需求 5；`design.md` §3.3、§3.8、§9.11
  - 主要改哪里：
    - `apps/ios/Sources/Core/ImageGenerationSettings.swift`（新增）
    - `apps/ios/Sources/Core/Models.swift`
    - `apps/ios/Sources/App/ImageGenerationSettingsView.swift`（新增）
    - `apps/ios/Sources/App/SettingsView.swift`
    - `apps/ios/Sources/Localizable.xcstrings`
    - `apps/ios/Tests/CoreTests/ImageGenerationSettingsTests.swift`（新增）
  - 这一步先不做什么：不新增工具级运行状态文案；不改工程文件。
  - 怎么算完成：
    1. 设置中有生图页面，含各机器人开关列表〔验收 5.3〕
    2. 列出供应商与模型并支持手动输入，电脑不可达时仍显示已保存值与原因〔验收 1.1、1.6〕
    3. 显示能力标签与图片上传提示〔验收 1.7；非功能 1.2〕
    4. 保存、改图覆盖与恢复继承、清除可用，请求体显式带 `null`〔验收 1.2、1.3〕
    5. 上限输入只接受空或 `1–100`，服务器拒绝时显示原因〔验收 1.4〕
    6. 两个测试按钮带费用提示，请求超时 135 秒〔验收 1.5〕
    7. 开关可切换；开启但无生图模型时提示〔验收 2.2、2.5〕
    8. 旧服务器缺字段时不列开关，接口 404 时提示升级〔验收 5.4〕
    9. 中文译文齐全，原生配置检查通过〔验收 5.5〕
    10. 模拟器中打开生成图片，按普通附件显示〔验收 3.2〕
  - 怎么验证：在 `apps/ios` 分别运行 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer bun run test` 与 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer bun run test:core`；构建模拟器调试包并在阶段 4 人工检查
  - 对应需求：需求 1、需求 2、需求 3、需求 5；验收 1.1、1.2、1.3、1.4、1.5、1.6、1.7、2.2、2.5、3.2、5.3、5.4、5.5；非功能 1.2
  - 对应设计：`design.md` §3.3、§3.8、§9.11

---

## 阶段 4：验收

- [ ] 4.1 真实供应商端到端验收
  - 状态：IN_REVIEW
  - 验证记录：调试库已升级并保留 243 个机器人；远程两容器已重建；本地服务器与 worker 就绪；Android 真机与 iOS 模拟器安装、启动成功。脚本的回调提示缺失，容器内使用有效配置直连服务器返回 HTTP 200。复用 Magpie 连接测试 `codex/gpt-image-2` 生成与单图编辑通过。独立 OpenRouter 连接与模型、设置保存和真实回合交付待验。详见 [生图验收记录](docs/20261201-生图验收记录.md)。
  - 这一步到底做什么：更新调试环境，OpenAI 兼容与 OpenRouter 各用 1 个支持改图的真实模型执行场景 S0–S11。
  - 做完你能看到什么：三端对话中看到生成和修改后的图片，各场景有记录。
  - 先依赖什么：3.1、3.2、3.3
  - 开始前先看：项目根目录 `AGENTS.md`“Remote Debug Computer”；`design.md` §7.3、§8.2、§9.12
  - 主要改哪里：`specs/013-机器人生图能力/docs/`（新增带日期验收记录）
  - 这一步先不做什么：未经用户同意不更新调试库、不重建电脑；不触碰 `openteam-dev`。
  - 怎么算完成：
    1. S0：经同意更新调试库结构并重建电脑，电脑状态为 `healthy`，原有机器人与数据保留且开关为关闭〔验收 2.1；非功能 2.1〕
    2. S1、S2：两种接口的配置与两种测试通过〔验收 1.1、1.2、1.5、1.7〕
    3. S3、S4：开关控制生效，图片在三端显示〔验收 2.3、2.4、3.1、3.2、3.5〕
    4. S5：改上传图、连续修改、两图合成成功且原图不变〔验收 6.1、6.2、6.5、6.7〕
    5. S6、S11：改图覆盖、恢复继承、清除模型生效〔验收 1.2、1.3〕
    6. S7、S8：上限拦截与打断不留文件〔验收 4.3、4.6〕
    7. S9、S10：定时任务与子任务生成的图片交到用户手中〔验收 2.7、3.7〕
  - 怎么验证：`scripts/dev/debug.sh check`；按 §9.12 场景表人工操作并记录
  - 对应需求：需求 1、需求 2、需求 3、需求 4、需求 6；验收 1.1、1.2、1.3、1.5、1.7、2.1、2.3、2.4、2.7、3.1、3.2、3.5、3.7、4.3、4.6、6.1、6.2、6.5、6.7；非功能 2.1
  - 对应设计：`design.md` §7.3、§8.2、§9.12

### 最终检查

- [ ] 4.2 最终检查点
  - 状态：IN_REVIEW
  - 验证记录：覆盖矩阵已逐条记录 48 项验收和非功能标准证据。规格结构检查 0 错误、0 警告。`bun run check` 在既有服务器插件通知测试类型错误处停止。Magpie 已验证 OpenAI 兼容生成及单图改图的 multipart 格式。独立 OpenRouter 路径及三端实际生图附件待验。
  - 这一步到底做什么：逐项核对需求、设计、任务、覆盖矩阵和证据。
  - 做完你能看到什么：每条验收标准都有结果。
  - 先依赖什么：4.1
  - 开始前先看：本 Spec 全部文件；`design.md` §9.13
  - 主要改哪里：本 Spec 全部文件
  - 这一步先不做什么：不追加新需求。
  - 怎么算完成：
    1. 覆盖矩阵验收标准追踪表逐条填写结果〔全部验收〕
    2. 风险、延期项、取消项和待验证项已记录〔全部验收〕
  - 怎么验证：`bun run check`；按 `requirements.md` 逐项核对；用规格结构检查脚本复查本目录的引用与链接
  - 对应需求：需求 1、需求 2、需求 3、需求 4、需求 5、需求 6；全部验收
  - 对应设计：`design.md` §7.4、§9.13
