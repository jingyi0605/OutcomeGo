# 需求文档 - 思源笔记插件（Spec 005.8）

状态：Draft

父规格：[Spec 005：插件扩展体系](../005-插件扩展体系/README.md)

## 简介

目前 OutcomeGo 已内置 `notion` 和 `google-docs` 等云端文档类插件，但许多用户将个人与团队知识库托管在开源、本地优先、块级结构的 **思源笔记（SiYuan Note）** 中。当前 Bot 无法直接访问用户的思源知识库，用户不得不手动复制粘贴文档内容或在外部搭建临时脚本。

本功能通过新增第一方思源笔记插件（`packages/plugins/siyuan`），让 Bot 在授权后可以直接读取、检索、创建、编辑并管理思源笔记中的笔记本、文档、块、属性、标签、反向链接、每日笔记、属性视图（数据库）与附件资源，实现与 `notion` 同等级别的知识库协作体验，同时完整适配思源本地/自托管部署场景与块级数据模型。

## 术语表

- **System**：OutcomeGo 插件体系及本 Spec 实现的思源笔记插件（`packages/plugins/siyuan`）。
- **SiYuan Kernel HTTP API**：思源笔记内置的本地/自托管 HTTP API 服务（默认端口 `6806`，响应统一为 `{ code, msg, data }` JSON 结构，鉴权头为 `Authorization: Token <apiToken>`）。
- **Notebook（笔记本 / Box）**：思源笔记顶层知识库容器，具有唯一 `id`、名称与打开/关闭状态。
- **Document（文档）**：笔记本下的 Markdown 树状文档，同时本身也是一个根块（`root_id`），具有人类可读路径（`hPath`，如 `/项目/周报`）与存储路径（`path`，如 `/20261208120000-xxxxxxx.sy`）。
- **Block（块）**：思源笔记的最小内容与引用单元（段落、标题、列表、代码块、表格等），每个块拥有全局唯一 `id`（如 `20261208120000-abcdefg`）。
- **Attribute View（属性视图 / AV / 数据库）**：思源笔记内置的结构化数据库视图，由 `avID` 标识，包含列定义（`keys`）、视图（`views`）以及绑定块或游离块条目（`items` / `rows`）。
- **Asset（资源 / 附件）**：思源工作空间 `assets/` 目录下保存的图片、PDF 或其他附件文件，在文档中以相对路径 `assets/<filename>` 引用。
- **Bot Computer**：运行 packaged stdio MCP 进程并访问用户思源服务地址的运行环境。

## 范围说明

### In Scope

1. 第一方思源笔记插件包 `packages/plugins/siyuan/`（`plugin.json`、`upstream.json`、`README.md`、`assets/icon.png`、`assets/SOURCES.md`、`locales/zh-CN.json`、`skills/siyuan/SKILL.md`、`connector/`）。
2. 本地打包 stdio MCP 连接器，直连思源笔记 Kernel HTTP API，覆盖：
   - 系统状态检查与笔记本管理（列出、配置查看/更新、新建、打开/关闭、重命名、删除）。
   - 文档树浏览、路径与 ID 互转、Markdown 导出读取（支持截断与分段）、创建文档、重命名、移动、删除、每日笔记查询与创建/追加。
   - 块级读取、子块浏览、插入/追加/前插/更新/移动/折叠与展开/删除。
   - 全文搜索、只读 SQL 查询、标签列表、反向链接查询、块/文档属性读取与设置。
   - 属性视图（数据库）检索、结构与数据读取、新增条目（绑定块或游离行）、更新单元格（支持单条与批量）、新增列、移除条目或删除列。
   - 附件与图片资源上传（支持本地文件路径与 Base64 内容）、文档资源列表/状态查询/未使用资源查询、重命名资源、清理单个未使用资源。
3. 思源专属 Bot Skill（`skills/siyuan/SKILL.md`）与使用提示（`usageTips`），规范块级读写、SQL 检索、数据库操作及删除前确认原则。
4. 跨端与市场集成：注册中文翻译至 `packages/plugins/src/translations.ts`，同步 iOS / Android 插件翻译与图标资源，更新服务端市场测试与新增连接器单元测试。

### Out of Scope

- 思源笔记的事件轮询（`events.pollTool`）或 Webhook 推送唤醒（可作为后续子规格扩展）。
- 思源加密笔记本的密码解锁/主密码管理、云端同步配置、集市插件管理与系统级全局设置修改。
- 思源文档导出为 PDF/DOCX/EPUB/HTML 二进制文件或闪卡（Riff）复习调度。
- 改动 OutcomeGo 核心 Agent Runtime、新增通用插件运行时机制或引入外部第三方 MCP 依赖进程。

## 需求

### 需求 1：插件包注册、账号配置与连接安全

**用户故事：** 作为 OutcomeGo 用户，我希望在插件市场中一键添加思源笔记插件，并仅通过思源服务地址和 API Token 完成账号配置，以便在多个 Bot 或多个思源实例之间安全隔离地使用。

#### 验收标准

1. WHEN 执行 `bun run prepare:plugins` 生成插件注册表 THEN System SHALL 自动发现并校验 `packages/plugins/siyuan/`，生成可独立运行的 `connector/server.mjs` 且不报错。
2. WHEN 用户配置思源账号 THEN System SHALL 提供 `SIYUAN_BASE_URL`（必填、非敏感）、`SIYUAN_API_TOKEN`（必填、`secret: true`）与 `SIYUAN_DEFAULT_NOTEBOOK`（可选、非敏感）三个配置项，并通过 stdio 环境变量仅传递给对应连接进程。
3. WHEN `SIYUAN_BASE_URL` 使用 `https://` 或指向本地/内网/Tailscale/Docker 主机的 `http://` 地址 THEN System SHALL 规范化去除末尾斜杠并允许连接；WHEN URL 包含嵌入式用户名密码、非法协议（非 `http:`/`https:`）或格式无效 THEN System SHALL 拒绝请求并返回清晰错误提示。
4. WHEN 调用任意思源 API 失败（网络不可达、HTTP 401/403、超时、或思源返回 `code !== 0`）THEN System SHALL 返回可读的中文/英文友好错误信息，且日志与错误文本中永不泄露 `SIYUAN_API_TOKEN`。
5. WHEN 用户调用连通性检查工具 `get_system_info` THEN System SHALL 返回思源版本号与当前服务器时间，供用户在安装后通过「测试工具」验证 Bot Computer 到思源服务的连通性与 Token 有效性。

### 需求 2：笔记本与文档全生命周期管理（含每日笔记）

**用户故事：** 作为知识库用户，我希望 Bot 能查看我的思源笔记本与文档目录、读取完整 Markdown 内容、创建/重命名/移动文档以及操作每日笔记，以便 Bot 帮我整理资料和沉淀总结。

#### 验收标准

1. WHEN Bot 查询笔记本列表或单个笔记本配置 THEN System SHALL 返回笔记本 `id`、名称、打开/关闭状态及日记路径配置等信息。
2. WHEN Bot 创建、打开、关闭、重命名笔记本或更新笔记本配置 THEN System SHALL 调用对应 `/api/notebook/*` 接口并返回更新后的结果。
3. WHEN Bot 浏览文档树或解析文档路径/ID THEN System SHALL 支持按笔记本和路径列出子文档，以及在 `id`、`path`、`hPath` 之间互相解析。
4. WHEN Bot 读取文档 Markdown 内容 THEN System SHALL 通过 `/api/export/exportMdContent` 返回标题与 Markdown 正文，并支持 `offset` 和 `maxChars` 分段读取，在内容超出上限时返回 `truncated: true` 与 `nextOffset`，避免长文档撑爆上下文。
5. WHEN Bot 创建、重命名或移动文档 THEN System SHALL 通过 `/api/filetree/createDocWithMd`、`/api/filetree/renameDocByID`、`/api/filetree/moveDocsByID` 执行并返回新文档 ID 或确认结果；未显式传入笔记本时若配置了 `SIYUAN_DEFAULT_NOTEBOOK` 则自动回退使用。
6. WHEN Bot 查询或写入每日笔记 THEN System SHALL 支持只读查询指定日期的日记状态（`/api/filetree/getDailyNoteInfo`），并支持创建当日日记及可选追加/前插 Markdown 内容（`/api/filetree/createDailyNote` + 块写入）。

### 需求 3：块级读取与精细编辑

**用户故事：** 作为思源笔记重度用户，我希望 Bot 能按块 ID 精准读取和修改文档局部内容（而不是粗暴覆盖整篇文档），以便保留块引用、属性与既有排版结构。

#### 验收标准

1. WHEN Bot 查询单个块或某父块下的子块列表 THEN System SHALL 返回块 ID、块类型、Kramdown/Markdown 内容、所属文档 `rootID`、笔记本 `box` 与 `hPath`，且子块列表支持分页/数量上限。
2. WHEN Bot 执行块插入、追加、前插或更新 THEN System SHALL 支持 `markdown` 与 `dom` 两种 `dataType`（默认 `markdown`），正确校验定位参数（`parentID` / `previousID` / `nextID` / `id`），并返回思源事务操作结果及新生成的块 ID（如有）。
3. WHEN Bot 移动块或切换块折叠状态 THEN System SHALL 通过 `/api/block/moveBlock`、`/api/block/foldBlock`、`/api/block/unfoldBlock` 完成结构调整。

### 需求 4：搜索、只读 SQL、标签、反向链接与属性管理

**用户故事：** 作为知识库协作者，我希望 Bot 能通过全文搜索、SQL 检索、标签、反向链接和自定义属性快速定位关联笔记并维护元数据，以便完成跨文档研究与知识整理。

#### 验收标准

1. WHEN Bot 执行全文搜索 THEN System SHALL 调用 `/api/search/fullTextSearchBlock`，支持关键词、限定笔记本、块类型过滤与分页，返回命中的块 ID、文档路径、上下文摘录和总数。
2. WHEN Bot 执行 SQL 查询 THEN System SHALL 仅允许 `SELECT` 或 `WITH ... SELECT` 只读查询，拒绝 `INSERT`/`UPDATE`/`DELETE`/`DROP`/`ALTER`/`PRAGMA`/`ATTACH` 及多语句分号拼接；并在未包含 `LIMIT` 时自动限制最大返回行数，防止上下文溢出。
3. WHEN Bot 查询标签或反向链接 THEN System SHALL 分别通过 `/api/tag/getTag`（支持关键词过滤）与 `/api/ref/getBacklink2` 返回结构化标签或反链/提及结果。
4. WHEN Bot 读取或更新块/文档属性 THEN System SHALL 通过 `/api/attr/getBlockAttrs` 和 `/api/attr/setBlockAttrs` 读写内置属性（`name`、`alias`、`memo`、`bookmark`）及 `custom-*` 自定义属性，并支持将属性值设为 `""` 以删除指定自定义属性。

### 需求 5：属性视图 / 数据库（Attribute View）查询与更新

**用户故事：** 作为使用思源数据库管理任务、项目与资料的用户，我希望 Bot 能查找并读取属性视图的列结构与数据行，并能新增条目、更新单元格以及维护列结构，以便 Bot 像操作 Notion Database 一样管理思源数据库。

#### 验收标准

1. WHEN Bot 搜索或读取属性视图 THEN System SHALL 支持按关键词搜索属性视图（`/api/av/searchAttributeView`），以及按 `avID` 获取列定义、视图列表与分页渲染的行数据（`/api/av/getAttributeView` + `/api/av/renderAttributeView`）。
2. WHEN Bot 向属性视图新增条目 THEN System SHALL 支持绑定已有内容块（`/api/av/addAttributeViewBlocks`）或新增带初始单元格值的游离行（`/api/av/appendAttributeViewDetachedBlocksWithValues`）。
3. WHEN Bot 更新属性视图单元格 THEN System SHALL 支持单单元格更新（`/api/av/setAttributeViewBlockAttr`）与批量更新（`/api/av/batchSetAttributeViewBlockAttrs`），并接受符合思源 `AVValue` 结构的补丁值，同时提供清晰的常用类型（文本、数字、单选、多选、日期、复选框、URL、邮箱、电话、关联）参数说明与校验。
4. WHEN Bot 向属性视图新增列 THEN System SHALL 通过 `/api/av/addAttributeViewKey` 创建指定类型与名称的列并返回列 ID。

### 需求 6：附件与图片资源上传和管理

**用户故事：** 作为希望让 Bot 生成图表、整理截图或归档文件的用户，我希望 Bot 能把文件上传到思源资源目录并获得可嵌入 Markdown 的路径，也能查看或重命名文档引用的附件。

#### 验收标准

1. WHEN Bot 上传附件或图片 THEN System SHALL 支持传入 Bot Computer 上的本地文件路径（`filePath`）或 Base64 编码内容（`contentBase64` + `fileName`），以 `multipart/form-data` 调用 `/api/asset/upload`，返回上传成功的资源相对路径映射（`succMap`）与失败列表（`errFiles`），并限制单次上传大小上限以保护内存。
2. WHEN Bot 查询资源信息 THEN System SHALL 支持列出指定文档引用的全部资源或图片（`/api/asset/getDocAssets`、`/api/asset/getDocImageAssets`）、查询单个资源元数据（`/api/asset/statAsset`）以及列出未使用的孤立资源（`/api/asset/getUnusedAssets`）。
3. WHEN Bot 重命名附件 THEN System SHALL 调用 `/api/asset/renameAsset` 并返回思源更新后的 `newPath`。

### 需求 7：受控删除操作与安全护栏

**用户故事：** 作为知识库所有者，我希望 Bot 在我明确要求时能清理无用的块、文档、笔记本、数据库条目/列或未使用的附件，但必须带有明确的破坏性风险标识和确认规范，防止误删重要知识。

#### 验收标准

1. WHEN 系统暴露删除类工具（`remove_notebook`、`remove_doc`、`delete_block`、`remove_attribute_view_items`、`remove_unused_asset`）THEN System SHALL 为每个删除工具标注 MCP 注解 `annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }`，使其在 OutcomeGo 服务端自动归类为 `risk: "destructive"`。
2. WHEN 系统暴露普通读/写工具 THEN System SHALL 确保任何非删除工具不得隐式执行永久删除，且所有只读工具均标注 `readOnlyHint: true, destructiveHint: false`。
3. WHEN Bot 加载思源 Skill（`skills/siyuan/SKILL.md`）THEN System SHALL 明确指示 Bot：在执行任何破坏性删除操作前，必须先核对目标 ID、标题/内容摘要或路径，并在用户未明确授权删除该具体目标时先向用户二次确认。

### 需求 8：Skill 引导、国际化、跨端资源与质量保障

**用户故事：** 作为 OutcomeGo 桌面端、iOS 和 Android 用户，我希望思源笔记插件拥有统一的中文界面展示、图标、实用提示词以及可靠的自动化测试覆盖。

#### 验收标准

1. WHEN 插件在桌面端、iOS 或 Android 插件市场展示 THEN System SHALL 提供 192×192 PNG 图标（含 `assets/SOURCES.md`）、完整中文翻译（`locales/zh-CN.json` 并注册到 `packages/plugins/src/translations.ts`）以及同步后的原生端资源（`apps/ios/Sources/Core/Resources/PluginTranslations.json` 与 `apps/ios/Resources/Assets.xcassets/Plugin-siyuan.imageset/`）。
2. WHEN 运行仓库插件、市场与原生资源检查测试 THEN System SHALL 全部通过，包括 `packages/plugins` 单元测试、`catalog.test.ts`、`upstream.test.ts`、`apps/server/test/outcomego-marketplace.test.ts` 以及 iOS 翻译/图标一致性检查脚本。

## 非功能需求

### 非功能需求 1：性能与上下文控制

1. WHEN 读取长文档、大表属性视图或执行 SQL/全文检索 THEN System SHALL 提供分页或最大字符数上限（默认导出上限 50,000 字符、SQL 默认上限 100 行、子块默认上限 200 条），防止单次工具返回撑爆模型上下文。
2. WHEN 调用思源 HTTP API THEN System SHALL 设置合理默认请求超时（普通请求 30 秒、文件上传 60 秒）并支持 `AbortSignal` 取消传播。

### 非功能需求 2：可靠性与容错

1. WHEN 思源服务返回非 200 HTTP 状态码、非 JSON 响应体或 `{ code: -1, msg: "..." }` 业务错误 THEN System SHALL 将错误封装为 MCP `isError: true` 结构化错误消息，不导致 stdio MCP 进程崩溃退出。
2. WHEN 缺少必填环境变量或地址格式不合法 THEN System SHALL 在工具调用时返回明确的配置指引错误，而非在进程启动阶段静默崩溃，确保 MCP 工具发现（`tools/list`）稳定成功。

### 非功能需求 3：可维护性

1. WHEN 扩展新的思源 API 工具 THEN System SHALL 遵循「纯客户端封装（`client.ts`）+ 领域处理函数（`tools/`）+ 统一 Schema 注册入口（`server.ts`）」的分层结构，所有网络请求均可注入 mock `Fetcher` 离线测试。
2. WHEN 打包插件 THEN System SHALL 不新增任何额外第三方 npm 运行时依赖，仅复用 `@modelcontextprotocol/sdk`、`@outcomego/plugin-sdk` 与 Bun/Node 标准库。

## 成功定义

- 插件目录 `packages/plugins/siyuan/` 通过 `bun run prepare:plugins`、`bun test` 与全部校验测试。
- 全部 6 大功能域（系统/笔记本、文档/日记、块级操作、搜索/SQL/标签/反链/属性、属性视图、附件资源）叠加受控删除能力共计 40 个聚焦工具（17 只读、18 写入、5 破坏性），均有清晰 Schema、风险注解与离线单测覆盖。
- 桌面端与原生端（iOS / Android）翻译、图标与市场目录检查全部通过。
