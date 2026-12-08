# 任务清单 - 思源笔记插件（Spec 005.8）

状态：Draft

父规格：[Spec 005：插件扩展体系](../005-插件扩展体系/README.md)

## 这份文档是干什么的

把 **思源笔记插件（`packages/plugins/siyuan`）** 的开发拆成按依赖推进的清晰步骤，每一步都能明确知道改哪些文件、怎么验证、以及对应哪些需求和设计。

## 状态说明

- `TODO`：还没开始
- `IN_PROGRESS`：正在做
- `BLOCKED`：被外部问题卡住
- `IN_REVIEW`：已经有结果，等复核
- `DONE`：已经完成，并且已经回写状态
- `CANCELLED`：取消，不做了，但要写原因

规则：

- 只有 `状态：DONE` 的任务才能勾选成 `[x]`
- 每做完一个任务，必须立刻更新这里的状态

---

## 阶段 1：插件骨架、图标、客户端底座与只读 SQL 守卫

- [ ] 1.1 建立 `packages/plugins/siyuan/` 基础骨架、清单与图标资源
  - 状态：TODO
  - 这一步到底做什么：创建插件目录、`plugin.json`、`upstream.json`、`README.md`、192×192 PNG 图标与 `assets/SOURCES.md`，配好 `SIYUAN_BASE_URL`、`SIYUAN_API_TOKEN`、`SIYUAN_DEFAULT_NOTEBOOK` 表单与 stdio 启动声明。
  - 做完你能看到什么：`packages/plugins/siyuan/` 目录齐备，能被插件校验器识别结构。
  - 先依赖什么：无
  - 开始前先看：
    - `requirements.md` 需求 1、需求 8
    - `design.md` §2.1「系统结构」、§3.1「核心组件」、§3.2.1「插件账号配置字段」
    - 参考 `packages/plugins/amap/plugin.json`、`packages/plugins/notion/plugin.json`
  - 主要改哪里：
    - `packages/plugins/siyuan/plugin.json`
    - `packages/plugins/siyuan/upstream.json`
    - `packages/plugins/siyuan/README.md`
    - `packages/plugins/siyuan/assets/icon.png`
    - `packages/plugins/siyuan/assets/SOURCES.md`
  - 这一步先不做什么：先不写全部 40 个工具实现，也不改服务端市场测试。
  - 怎么算完成：
    1. `assets/icon.png` 为合法 192×192 PNG 且 `assets/SOURCES.md` 写明来源
    2. `upstream.json` 正确声明 `"origin": "openteam"`
    3. `plugin.json` 符合 `@outcomego/plugin-sdk` 校验规则
  - 怎么验证：
    - 校验 PNG 尺寸与文件完整性
  - 对应需求：`requirements.md` 需求 1 / 验收 1.1、1.2；需求 8 / 验收 8.1
  - 对应设计：`design.md` §2.1、§3.1、§3.2.1

- [ ] 1.2 实现 `SiYuanClient` 与只读 SQL 守卫（`client.ts`、`sql-guard.ts`）
  - 状态：TODO
  - 这一步到底做什么：实现思源 Kernel HTTP API 客户端（URL 校验与规范化、Token 头注入、JSON 与 Multipart POST、响应解包、超时与 `AbortSignal`、Token 脱敏和错误分类）以及只读 SQL 守卫（只允许 `SELECT`/`WITH`，自动加 `LIMIT`）。
  - 做完你能看到什么：可独立离线单测的 HTTP 客户端和 SQL 守卫模块，不依赖真实思源服务。
  - 先依赖什么：1.1
  - 开始前先看：
    - `requirements.md` 需求 1、需求 4、非功能需求 1、非功能需求 2
    - `design.md` §2.2「模块职责」、§3.2.2「思源 Kernel API 标准响应包络」、§5「错误处理」、§6.1、§6.3
  - 主要改哪里：
    - `packages/plugins/siyuan/connector/client.ts`
    - `packages/plugins/siyuan/connector/sql-guard.ts`
    - `packages/plugins/siyuan/connector/test/client.test.ts`
    - `packages/plugins/siyuan/connector/test/sql-guard.test.ts`
  - 这一步先不做什么：先不注册 MCP 工具处理器。
  - 怎么算完成：
    1. URL 校验、Token 脱敏、错误分类、超时与 Multipart 请求全部通过单测
    2. SQL 守卫拦截所有非只读语句、注释绕过和多语句拼接，且自动补全 `LIMIT`
  - 怎么验证：
    - `bun test packages/plugins/siyuan/connector/test/client.test.ts packages/plugins/siyuan/connector/test/sql-guard.test.ts`
  - 对应需求：`requirements.md` 需求 1 / 验收 1.3、1.4；需求 4 / 验收 4.2
  - 对应设计：`design.md` §2.2、§3.2.2、§5、§6.1、§6.3

### 阶段检查

- [ ] 1.3 阶段 1 检查点
  - 状态：TODO
  - 这一步到底做什么：确认基础骨架、HTTP 客户端与 SQL 守卫都已跑通测试且边界清晰。
  - 做完你能看到什么：底座模块全绿，可以直接往上挂载全量 MCP 工具。
  - 先依赖什么：1.1、1.2
  - 开始前先看：
    - `requirements.md` 需求 1、需求 4
    - `design.md` §3.2、§5、§6.1、§6.3
  - 主要改哪里：阶段 1 相关文件
  - 这一步先不做什么：不扩充新接口。
  - 怎么算完成：
    1. 阶段 1 单测全部通过
    2. 无硬编码敏感信息，无新增第三方依赖
  - 怎么验证：
    - `bun test packages/plugins/siyuan/connector/test/`
  - 对应需求：`requirements.md` 需求 1、需求 4
  - 对应设计：`design.md` §2.2、§3.2、§5

---

## 阶段 2：全量 MCP 工具与 stdio 服务实现

- [ ] 2.1 实现核心读写与管理域工具（系统/笔记本、文档/日记、块级操作、搜索/SQL/标签/反链/属性）
  - 状态：TODO
  - 这一步到底做什么：实现前 4 个领域共计 30 个工具的 Schema、风险注解和执行逻辑（含长文档分段导出、每日笔记查询与创建/追加、块级增删改移折叠、全文检索、SQL 查询、标签/反链、属性读写）。
  - 做完你能看到什么：核心知识库读写管理全部工具就绪并具备严格参数校验。
  - 先依赖什么：1.3
  - 开始前先看：
    - `requirements.md` 需求 2、需求 3、需求 4、需求 7
    - `design.md` §2.3.2、§3.2.3、§3.3.1、§3.3.2、§3.3.3、§3.3.4、§6.2
  - 主要改哪里：
    - `packages/plugins/siyuan/connector/tools-core.ts`
  - 这一步先不做什么：先不实现属性视图（AV）和附件（Asset）工具，以及 `server.ts` 入口。
  - 怎么算完成：
    1. 30 个工具的输入 Schema 均设 `additionalProperties: false`
    2. 风险注解严格按 `read` / `write` / `destructive` 区分
    3. 文档导出支持 `offset` / `maxChars` 分段截断，子块列表支持分页
  - 怎么验证：
    - 类型检查与下一任务合并单测验证
  - 对应需求：`requirements.md` 需求 2、需求 3、需求 4、需求 7
  - 对应设计：`design.md` §3.2.3、§3.3.1–§3.3.4、§6.2

- [ ] 2.2 实现属性视图（AV）与附件资源（Asset）工具及 stdio MCP 入口（`server.ts`）
  - 状态：TODO
  - 这一步到底做什么：实现属性视图 6 个工具（搜索、读取与行归一化、绑定块/游离行新增、单条与批量单元格更新、新增列、删除行或列）和附件资源 4 个工具（本地路径/Base64 上传、多范围查询、重命名、清理未使用资源），并在 `server.ts` 汇总注册全部 40 个工具接入 `StdioServerTransport`。
  - 做完你能看到什么：完整的 40 工具思源 stdio MCP 服务器，能响应 `tools/list` 和 `tools/call`。
  - 先依赖什么：2.1
  - 开始前先看：
    - `requirements.md` 需求 5、需求 6、需求 7、非功能需求 2
    - `design.md` §2.3.3、§2.3.4、§3.3.5、§3.3.6、§4.2、§6.2、§6.4
  - 主要改哪里：
    - `packages/plugins/siyuan/connector/tools-av.ts`
    - `packages/plugins/siyuan/connector/tools-assets.ts`
    - `packages/plugins/siyuan/connector/server.ts`
  - 这一步先不做什么：先不改 iOS/Android 翻译脚本和市场测试。
  - 怎么算完成：
    1. 全部 40 个工具在 `tools/list` 正常列出且无重复命名
    2. 缺失环境变量时 `tools/list` 不崩溃，调用工具时返回清晰配置错误
    3. 附件上传支持 `filePath` 和 `contentBase64` 两种模式并有 25 MB 上限校验
  - 怎么验证：
    - 编写并运行全量工具单测（任务 2.3）
  - 对应需求：`requirements.md` 需求 5、需求 6、需求 7、需求 1 / 验收 1.5
  - 对应设计：`design.md` §2.3.3、§2.3.4、§3.3.5、§3.3.6、§6.4

- [ ] 2.3 编写全量工具与 stdio 协议闭环测试
  - 状态：TODO
  - 这一步到底做什么：编写覆盖全部 40 个工具的单元测试（mock `Fetcher` 验证每个 API 路径、请求体、响应归一化、边界条件、错误捕获与风险注解），并补充一次打包产物或 stdio 协议调用测试。
  - 做完你能看到什么：40 个工具与风险不变量都有自动化单测保护。
  - 先依赖什么：2.2
  - 开始前先看：
    - `requirements.md` 需求 1–7
    - `design.md` §6「正确性属性」、§7.1「单元测试」
  - 主要改哪里：
    - `packages/plugins/siyuan/connector/test/tools.test.ts`
  - 这一步先不做什么：不连接外部真实思源服务。
  - 怎么算完成：
    1. 40 个工具全部有正向与关键异常测试用例
    2. 明确断言 5 个破坏性工具 `destructiveHint === true`、17 个只读工具 `readOnlyHint === true`、18 个写工具 `readOnlyHint === false && destructiveHint === false`
    3. `bun test packages/plugins/siyuan/connector/test/` 全绿
  - 怎么验证：
    - `bun test packages/plugins/siyuan/connector/test/`
  - 对应需求：`requirements.md` 需求 1–7
  - 对应设计：`design.md` §6、§7.1

### 阶段检查

- [ ] 2.4 阶段 2 检查点
  - 状态：TODO
  - 这一步到底做什么：确认全部 MCP 工具实现、单测和 `Bun.build` 打包产物都能干净通过。
  - 做完你能看到什么：`bun run prepare:plugins` 成功产出带 `siyuan` 的注册表与 `connector/server.mjs`。
  - 先依赖什么：2.3
  - 开始前先看：
    - `requirements.md` 需求 1–7
    - `design.md` §3.3、§7.1
  - 主要改哪里：阶段 2 相关文件
  - 这一步先不做什么：不加新工具需求。
  - 怎么算完成：
    1. `bun run prepare:plugins` 成功
    2. `packages/plugins/siyuan/connector/test/` 全绿
  - 怎么验证：
    - `bun run prepare:plugins && bun test packages/plugins/siyuan/connector/test/`
  - 对应需求：`requirements.md` 需求 1–7
  - 对应设计：`design.md` §2.1、§3.3、§7.1

---

## 阶段 3：Skill、国际化、跨端资源同步与全量验收

- [ ] 3.1 编写思源笔记 Bot Skill（`skills/siyuan/SKILL.md`）
  - 状态：TODO
  - 这一步到底做什么：编写高质量的 `skills/siyuan/SKILL.md`，教导 Bot 正确使用思源块级模型（先搜后读、优先局部块改而非整篇重写、SQL 查询 `blocks` 表技巧、AV 先查列结构再写单元格、附件上传后用相对路径嵌入、以及删除前必须核对目标并确认的护栏）。
  - 做完你能看到什么：Bot 安装思源插件后具备开箱即用的专业操作指南。
  - 先依赖什么：2.4
  - 开始前先看：
    - `requirements.md` 需求 7 / 验收 7.3、需求 8
    - `design.md` §2.3、§3.1、§8.1
    - 参考 `packages/plugins/google-docs/skills/google-docs/SKILL.md`、`packages/plugins/amap/skills/amap-places/SKILL.md`
  - 主要改哪里：
    - `packages/plugins/siyuan/skills/siyuan/SKILL.md`
  - 这一步先不做什么：不改动 `managed-skills.json` 等全局系统 Skill。
  - 怎么算完成：
    1. frontmatter 的 `name`、`description` 与 `plugin.json` 完全一致
    2. 清晰覆盖 7 大能力域工作流与删除二次确认红线
  - 怎么验证：
    - `bun run prepare:plugins` 校验 Skill 解析无告警
  - 对应需求：`requirements.md` 需求 7 / 验收 7.3、需求 8
  - 对应设计：`design.md` §2.3、§3.1

- [ ] 3.2 补齐中文翻译、跨端资源同步及市场测试更新
  - 状态：TODO
  - 这一步到底做什么：编写 `packages/plugins/siyuan/locales/zh-CN.json` 并注册到 `packages/plugins/src/translations.ts`，运行 iOS/Android 翻译与图标导出脚本，同步更新 `apps/server/test/outcomego-marketplace.test.ts` 与 `specs/005-插件扩展体系/README.md` 子规格索引。
  - 做完你能看到什么：桌面端、iOS、Android 均可正确显示思源笔记插件中文名称、说明、配置表单、工具说明和图标，市场清单测试通过。
  - 先依赖什么：3.1
  - 开始前先看：
    - `requirements.md` 需求 8
    - `design.md` §2.2、§7.2
    - `apps/ios/scripts/export-plugin-translations.ts`、`apps/ios/scripts/export-plugin-artwork.ts`
  - 主要改哪里：
    - `packages/plugins/siyuan/locales/zh-CN.json`
    - `packages/plugins/src/translations.ts`
    - `apps/ios/Sources/Core/Resources/PluginTranslations.json`（脚本生成）
    - `apps/ios/Resources/Assets.xcassets/Plugin-siyuan.imageset/`（脚本生成）
    - `apps/server/test/outcomego-marketplace.test.ts`
    - `specs/005-插件扩展体系/README.md`
  - 这一步先不做什么：不修改移动端原生业务代码，不触发远程 debug computer 部署。
  - 怎么算完成：
    1. `packages/plugins/siyuan/plugin.json` 中面向用户的文案在 `zh-CN.json` 中均有对应中文翻译
    2. `bun apps/ios/scripts/export-plugin-translations.ts --check` 与 `bun apps/ios/scripts/export-plugin-artwork.ts --check` 全部通过
    3. `apps/server/test/outcomego-marketplace.test.ts` 通过
  - 怎么验证：
    - `bun apps/ios/scripts/export-plugin-translations.ts && bun apps/ios/scripts/export-plugin-artwork.ts`
    - `bun apps/ios/scripts/export-plugin-translations.ts --check && bun apps/ios/scripts/export-plugin-artwork.ts --check`
    - `bun test packages/plugins apps/server/test/outcomego-marketplace.test.ts`
  - 对应需求：`requirements.md` 需求 8 / 验收 8.1、8.2
  - 对应设计：`design.md` §2.2、§7.2

### 最终检查

- [ ] 3.3 最终检查点与全量回归验证
  - 状态：TODO
  - 这一步到底做什么：执行插件包类型检查、构建、全部插件相关测试、iOS 导出校验以及 Spec 文档与实际代码逐项核对，并回写 `tasks.md` 状态。
  - 做完你能看到什么：所有自动化检查全绿，需求、设计、代码与验证结果一一对应，达到可交付状态。
  - 先依赖什么：3.2
  - 开始前先看：
    - `requirements.md`
    - `design.md`
    - `tasks.md`
  - 主要改哪里：当前 Spec 文档状态及必要的微调修复
  - 这一步先不做什么：不再追加新需求；未经用户要求不主动提交 Git 或重建远程 debug computer。
  - 怎么算完成：
    1. `bun run prepare:plugins`、`bun run --filter @outcomego/plugins typecheck`、`bun run --filter @outcomego/plugins test` 全绿
    2. `bun test apps/server/test/outcomego-marketplace.test.ts apps/server/test/plugin/catalog.test.ts` 全绿
    3. `export-plugin-translations.ts --check` 与 `export-plugin-artwork.ts --check` 全绿
    4. `tasks.md` 全部任务已准确回写状态
  - 怎么验证：
    - 逐条运行上述验收命令并记录输出
  - 对应需求：`requirements.md` 全部需求
  - 对应设计：`design.md` 全文
