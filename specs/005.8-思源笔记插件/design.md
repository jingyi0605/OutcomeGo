# 设计文档 - 思源笔记插件（Spec 005.8）

状态：Draft

父规格：[Spec 005：插件扩展体系](../005-插件扩展体系/README.md)

## 1. 概述

### 1.1 目标

- 在 `packages/plugins/siyuan/` 中实现第一方、零额外运行依赖的思源笔记插件，通过本地打包 stdio MCP 连接器直连思源内置 Kernel HTTP API。
- 为 Bot 提供完整、易用且安全分级的思源知识库操作能力：笔记本管理、文档树与 Markdown 读写、每日笔记、块级精细编辑、全文/SQL/标签/反链检索、属性管理、属性视图（数据库）读写以及附件资源上传与管理。
- 通过精炼的 Skill 指导和严格的 MCP 风险注解（`readOnlyHint` / `destructiveHint`）兼顾操作效率与数据安全。
- 完全遵守 OutcomeGo 插件目录、构建打包、国际化与多端资源同步规范。

### 1.2 覆盖需求

- `requirements.md` 需求 1：插件包注册、账号配置与连接安全
- `requirements.md` 需求 2：笔记本与文档全生命周期管理（含每日笔记）
- `requirements.md` 需求 3：块级读取与精细编辑
- `requirements.md` 需求 4：搜索、只读 SQL、标签、反向链接与属性管理
- `requirements.md` 需求 5：属性视图 / 数据库（Attribute View）查询与更新
- `requirements.md` 需求 6：附件与图片资源上传和管理
- `requirements.md` 需求 7：受控删除操作与安全护栏
- `requirements.md` 需求 8：Skill 引导、国际化、跨端资源与质量保障

### 1.3 技术约束

- **运行时**：Bun（`apps/computer` 上的 `StdioMcpManager` 通过 `bun ${PLUGIN_ROOT}/connector/server.mjs` 启动子进程）。
- **依赖边界**：仅依赖工作区已有的 `@modelcontextprotocol/sdk`、`@outcomego/plugin-sdk/json-schema` 及 Node/Bun 内置模块（`node:fs/promises`、`node:path`、`fetch`、`FormData`、`Blob`），不向 `apps/server`、`apps/desktop` 或移动端增加 provider 依赖。
- **构建机制**：由 `packages/plugins/scripts/generate.ts` 自动扫描 `packages/plugins/siyuan/connector/server.ts`，使用 `Bun.build({ target: "bun", format: "esm" })` 打包为独立单文件 `connector/server.mjs`，并自动排除 `connector/test/**`。
- **认证机制**：思源 Kernel API 通过 HTTP Header `Authorization: Token <SIYUAN_API_TOKEN>` 鉴权，敏感字段由 OutcomeGo 账号配置存储并通过 `scopedProcessEnvironment` 注入该连接进程。
- **网络视角**：stdio 连接器运行在 **Bot Computer** 上，因此 `SIYUAN_BASE_URL` 必须是从 Bot Computer 可达的地址（例如公网 HTTPS、Tailscale IP、局域网 IP 或同宿主/容器可达地址）。

## 2. 架构

### 2.1 系统结构

```text
用户 / OutcomeGo App (Desktop / iOS / Android)
  │  配置账号: SIYUAN_BASE_URL, SIYUAN_API_TOKEN, SIYUAN_DEFAULT_NOTEBOOK
  ▼
OutcomeGo Server (apps/server)
  │  解析 plugin.json -> 解析模板占位符 -> 下发 stdio 配置与风险分级
  ▼
Bot Computer (apps/computer / StdioMcpManager)
  │  启动 bun ${PLUGIN_ROOT}/connector/server.mjs
  │  注入隔离环境变量: SIYUAN_BASE_URL, SIYUAN_API_TOKEN, SIYUAN_DEFAULT_NOTEBOOK
  ▼
SiYuan Packaged MCP Server (packages/plugins/siyuan/connector/server.ts)
  ├── JSON Schema 参数校验 (@outcomego/plugin-sdk/json-schema)
  ├── 领域工具路由 (notebooks / docs / blocks / search / attrs / av / assets)
  ├── 只读 SQL 护栏 & 输出截断/分页控制
  └── SiYuanClient (HTTP POST + Authorization: Token <token> + 超时/脱敏/错误归类)
        │
        ▼ HTTP(S) JSON / Multipart
SiYuan Kernel HTTP API (e.g. http://192.168.x.x:6806 / https://siyuan.example.com)
```

### 2.2 模块职责

| 模块 | 职责 | 输入 | 输出 |
| --- | --- | --- | --- |
| `packages/plugins/siyuan/plugin.json` | 声明插件元数据、账号配置字段、stdio 启动命令、Skills 与 `usageTips` | 无（声明式清单） | 注册表项与 UI 表单定义 |
| `packages/plugins/siyuan/connector/client.ts` | 环境变量读取、URL 校验与规范化、HTTP JSON/Multipart 请求封装、思源 `{code,msg,data}` 解包与 Token 脱敏 | 环境变量、API 路径、JSON 体或 `FormData` | 解包后的 `data` 或分类错误 |
| `packages/plugins/siyuan/connector/sql-guard.ts` | 校验 SQL 只读语义（仅允许 `SELECT`/`WITH`）、拦截多语句与写关键字、自动追加安全 `LIMIT` | 原始 SQL 语句与 `maxRows` | 校验并规范化后的 SQL 语句 |
| `packages/plugins/siyuan/connector/tools*.ts` | 定义 40 个 MCP 工具的 JSON Schema、风险注解与执行逻辑（按领域拆分为 `tools-core.ts`、`tools-av.ts`、`tools-assets.ts` 保持单文件简洁） | 已校验的工具参数、`SiYuanClient` | 规范化的 JSON 结果对象 |
| `packages/plugins/siyuan/connector/server.ts` | 注册 MCP `Server`、连接 `StdioServerTransport`、执行参数校验与异常兜底 | MCP `tools/list`、`tools/call` 请求 | MCP `CallToolResult` |
| `packages/plugins/siyuan/skills/siyuan/SKILL.md` | 指导 Bot 高效使用思源块模型、先读后改、SQL/AV 写法及删除前二次确认 | Bot 对话上下文 | 合规的工具调用策略 |
| `packages/plugins/siyuan/locales/zh-CN.json` & `src/translations.ts` | 提供中文 UI 词条并同步导出至 iOS / Android 原生资源 | 插件英文文案键 | 中文界面与工具说明 |

### 2.3 关键流程

#### 2.3.1 账号配置与连接验证流程

1. 用户在插件市场安装 **思源笔记（SiYuan）** 插件，并在已安装账号设置中填写 `SIYUAN_BASE_URL`、`SIYUAN_API_TOKEN`（及可选 `SIYUAN_DEFAULT_NOTEBOOK`）。
2. OutcomeGo Server 保存配置（对 `SIYUAN_API_TOKEN` 加密持久化），通过 `substituteConfiguration` 生成 stdio 运行配置并通知 Bot Computer 启动连接器。
3. `StdioMcpManager` 启动 `bun ${PLUGIN_ROOT}/connector/server.mjs`，执行 `tools/list` 发现全部 40 个工具。此时不强制发起外部 HTTP 请求，保证即使思源暂时离线也能完成工具注册。
4. 用户点击「测试工具」调用 `get_system_info`，连接器校验 URL 与 Token，并发起 `POST /api/system/version` 与 `POST /api/system/currentTime`，成功则返回版本与时间；若失败则返回明确的网络或鉴权错误提示。

#### 2.3.2 文档精准阅读与块级编辑流程

1. Bot 先通过 `search_blocks`、`list_docs` 或 `query_sql` 定位目标文档 `rootID`（或具体块 `id`）。
2. Bot 调用 `get_doc_markdown`（支持 `offset`/`maxChars` 分段）了解全文，或调用 `get_child_blocks` / `get_block` 获取需要修改的具体块 ID 与 Kramdown 内容。
3. Bot 调用 `update_block` / `insert_block` / `append_block` / `prepend_block` 局部修改指定块，避免覆盖文档其他块及其反链/属性。
4. 写入完成后，Bot 可选回读目标块或导出摘要确认变更生效。

#### 2.3.3 属性视图（数据库）读取与写入流程

1. Bot 调用 `search_attribute_views` 按关键词查找目标数据库，获取 `avID`（或从文档块 Kramdown/SQL 中获取 `data-av-id`）。
2. Bot 调用 `get_attribute_view` 获取数据库列定义（`keys`：含 `id`、`name`、`type`、`options`）和分页行数据（`rows`：含 `itemID` / `blockID` 与各列单元格值）。
3. 写入时，Bot 调用 `add_attribute_view_rows`（绑定已有块或追加游离行）或 `set_attribute_view_cells`（单条或批量更新指定 `keyID` + `itemID` 的单元格值）。
4. 若需增列，调用 `add_attribute_view_column`；若需移除行或删除列，先向用户确认，再调用标记为 `destructive` 的 `remove_attribute_view_items`。

#### 2.3.4 附件上传与嵌入文档流程

1. Bot 在 Bot Computer 上生成或收到文件（如图片、PDF），或持有 Base64 内容。
2. Bot 调用 `upload_asset` 传入 `filePath`（或 `contentBase64` + `fileName`），可选指定 `assetsDirPath`（默认 `/assets/`）与 `docId`。
3. 连接器读取文件并校验体积上限（默认 25 MB），构造 `multipart/form-data`（字段 `file[]`、`assetsDirPath`、可选 `id`）POST 至 `/api/asset/upload`。
4. 连接器返回思源的 `succMap`（例如 `{"chart.png": "assets/chart-20261208120000-abc1234.png"}`）及 `errFiles`，Bot 随即使用该相对路径写入 Markdown 图片/链接块。

## 3. 组件和接口

### 3.1 核心组件

覆盖需求：1、2、3、4、5、6、7、8

- **`plugin.json` 清单组件**：`key: "siyuan"`、`category: "Documents & Files"`、`components: ["mcp", "skills"]`、`transport: "stdio"`、`auth: "none"`。
- **`SiYuanClient` HTTP 客户端组件**：统一封装思源 Kernel POST 请求（JSON 与 Multipart）、Token 头注入、Base URL 校验、超时控制（普通 30s、上传 60s）与响应错误归类。
- **MCP Tool 套件与 Schema 校验器**：使用 `@outcomego/plugin-sdk/json-schema` 的 `createToolValidator` 在执行前严格校验每个工具的输入参数；所有工具附加 `additionalProperties: false` 与准确的 MCP `annotations`。
- **`skills/siyuan/SKILL.md`**：定义 Bot 使用思源工具的标准工作流、数据模型要点（文档=根块、`hPath` vs `path`、块 ID 格式、`custom-` 属性前缀、AV 单元格类型、SQL 常用表 `blocks`）及删除操作二次确认红线。

### 3.2 数据结构

覆盖需求：1、2、3、4、5、6

#### 3.2.1 插件账号配置字段（`plugin.json` `setup.fields`）

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `SIYUAN_BASE_URL` | `string` | 是 | 思源笔记服务地址 | `secret: false`，允许 `https://` 或可达内网/本地 `http://`，禁止内嵌用户名密码，placeholder: `http://127.0.0.1:6806` |
| `SIYUAN_API_TOKEN` | `string` | 是 | 思源 API Token（思源 设置 → 关于 → API Token） | `secret: true`，无默认值，绝不写入日志或错误返回 |
| `SIYUAN_DEFAULT_NOTEBOOK` | `string` | 否 | 默认笔记本 ID | `secret: false`，创建文档/每日笔记未显式传 `notebook` 时的默认回退值 |

#### 3.2.2 思源 Kernel API 标准响应包络

| 字段 | 类型 | 必填 | 说明 | 约束 |
| --- | --- | --- | --- | --- |
| `code` | `number` | 是 | 状态码，`0` 表示成功，非 `0` 表示业务失败 | 非 `0` 时必须抛出结构化错误 |
| `msg` | `string` | 是 | 思源内核返回的消息或错误说明 | 失败时透传给调用方（经脱敏） |
| `data` | `unknown` | 否 | 实际业务载荷，部分写接口成功时为 `null` | 原样或规范化后返回 |

#### 3.2.3 风险注解常量（MCP `annotations`）

| 风险级别 | `readOnlyHint` | `destructiveHint` | `openWorldHint` | 映射的 OutcomeGo `risk` |
| --- | --- | --- | --- | --- |
| 只读 (`READ`) | `true` | `false` | `true` | `"read"` |
| 写入 (`WRITE`) | `false` | `false` | `true` | `"write"` |
| 破坏性 (`DESTRUCTIVE`) | `false` | `true` | `true` | `"destructive"` |

### 3.3 接口契约（40 个 MCP 工具清单）

覆盖需求：1、2、3、4、5、6、7

> 命名规范：全小写 `snake_case`，清晰动词开头（与 `google-docs` / `dsh-web` 等插件一致）。

#### 3.3.1 系统与笔记本管理（6 个工具，覆盖需求 1、2、7）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `get_system_info` | `read` | `/api/system/version`, `/api/system/currentTime` | 无 | `{ version, currentTime, currentTimeIso, baseUrl }` |
| `list_notebooks` | `read` | `/api/notebook/lsNotebooks` | `includeClosed?: boolean`（默认 `true`） | `{ notebooks: [{ id, name, icon, sort, closed }] }` |
| `get_notebook_conf` | `read` | `/api/notebook/getNotebookConf` | `notebook: string` | `{ box, name, conf }`（含 `dailyNoteSavePath` 等） |
| `create_notebook` | `write` | `/api/notebook/createNotebook` | `name: string` | `{ notebook }` |
| `manage_notebook` | `write` | `/api/notebook/openNotebook`, `closeNotebook`, `renameNotebook`, `setNotebookConf` | `notebook: string`, `action: "open"\|"close"\|"rename"\|"set_conf"`, `name?: string`, `conf?: object` | `{ notebook, action, ok: true, conf? }` |
| `remove_notebook` | `destructive` | `/api/notebook/removeNotebook` | `notebook: string` | `{ notebook, removed: true }` |

#### 3.3.2 文档树、文档读写与每日笔记（9 个工具，覆盖需求 2、7）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `list_docs` | `read` | `/api/filetree/listDocsByPath` | `notebook: string`, `path?: string`（默认 `"/"`）, `sort?: number`, `maxListCount?: number`（默认 `100`, 上限 `500`） | `{ box, path, files: [{ id, name, path, subFileCount, hCtime, hMtime, ... }] }` |
| `resolve_doc_path` | `read` | `/api/filetree/getHPathByID`, `getPathByID`, `getIDsByHPath` | `id?: string` 或 (`notebook: string` + `hPath: string`)（二选一） | `{ id?, ids?, notebook?, path?, hPath? }` |
| `get_doc_markdown` | `read` | `/api/export/exportMdContent` | `id: string`, `offset?: number`（默认 `0`）, `maxChars?: number`（默认 `50000`, 上限 `200000`）, `refMode?: number`, `embedMode?: number`, `yfm?: boolean` | `{ id, hPath, content, totalChars, offset, truncated, nextOffset? }` |
| `create_doc` | `write` | `/api/filetree/createDocWithMd` | `notebook?: string`（回退默认笔记本）, `path: string`（`hPath`，如 `/项目/方案`）, `markdown?: string`（默认 `""`）, `tags?: string[]` | `{ id, notebook, path }` |
| `rename_doc` | `write` | `/api/filetree/renameDocByID` | `id: string`, `title: string` | `{ id, title, renamed: true }` |
| `move_docs` | `write` | `/api/filetree/moveDocsByID` | `fromIds: string[]`（1~100）, `toId: string`（目标父文档 ID 或笔记本 ID） | `{ fromIds, toId, moved: true }` |
| `remove_doc` | `destructive` | `/api/filetree/removeDocByID` | `id: string` | `{ id, removed: true }` |
| `get_daily_note` | `read` | `/api/filetree/getDailyNoteInfo` | `notebook?: string`, `date?: string`（`YYYY-MM-DD`，省略为当天） | `{ notebook, date?, id, hPath, title, existed }` |
| `create_or_append_daily_note` | `write` | `/api/filetree/createDailyNote` + 可选 `/api/block/appendBlock` 或 `prependBlock` | `notebook?: string`, `markdown?: string`, `position?: "append"\|"prepend"`（默认 `"append"`） | `{ id, notebook, appended: boolean, blockIds?: string[] }` |

#### 3.3.3 块级读取与精细编辑（9 个工具，覆盖需求 3、7）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `get_block` | `read` | `/api/block/getBlockKramdown`, `/api/block/getBlockInfo` | `id: string` | `{ id, kramdown, info: { rootID, rootTitle, box, path, hPath, ... } }` |
| `get_child_blocks` | `read` | `/api/block/getChildBlocks` | `id: string`, `limit?: number`（默认 `200`, 上限 `500`）, `offset?: number`（默认 `0`） | `{ id, total, offset, truncated, blocks: [{ id, type, subType, content, markdown }] }` |
| `insert_block` | `write` | `/api/block/insertBlock` | `data: string`, `dataType?: "markdown"\|"dom"`（默认 `"markdown"`）, 至少传一个：`parentId?` / `previousId?` / `nextId?` | `{ operations, blockIds }` |
| `append_block` | `write` | `/api/block/appendBlock` | `parentId: string`, `data: string`, `dataType?: "markdown"\|"dom"` | `{ operations, blockIds }` |
| `prepend_block` | `write` | `/api/block/prependBlock` | `parentId: string`, `data: string`, `dataType?: "markdown"\|"dom"` | `{ operations, blockIds }` |
| `update_block` | `write` | `/api/block/updateBlock` | `id: string`, `data: string`, `dataType?: "markdown"\|"dom"` | `{ id, operations }` |
| `move_block` | `write` | `/api/block/moveBlock` | `id: string`, 至少传一个：`parentId?` / `previousId?` | `{ id, moved: true }` |
| `set_block_fold` | `write` | `/api/block/foldBlock` 或 `/api/block/unfoldBlock` | `id: string`, `folded: boolean` | `{ id, folded }` |
| `delete_block` | `destructive` | `/api/block/deleteBlock` | `id: string` | `{ id, deleted: true }` |

#### 3.3.4 搜索、只读 SQL、标签、反向链接与属性（6 个工具，覆盖需求 4）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `search_blocks` | `read` | `/api/search/fullTextSearchBlock` | `query: string`, `notebook?: string`, `paths?: string[]`, `types?: object`, `page?: number`（默认 `1`）, `pageSize?: number`（默认 `20`, 上限 `100`）, `orderBy?: number` | `{ blocks, matchedBlockCount, matchedRootCount, pageCount, page }` |
| `query_sql` | `read` | `/api/query/sql` | `stmt: string`, `maxRows?: number`（默认 `100`, 上限 `500`） | `{ rows, rowCount, truncated, executedStmt }` |
| `list_tags` | `read` | `/api/tag/getTag` | `keyword?: string`, `sort?: number` | `{ tags }` |
| `get_backlinks` | `read` | `/api/ref/getBacklink2` | `id: string`, `keyword?: string`, `mentionKeyword?: string`, `sort?: string`, `mentionSort?: string` | `{ box, backlinks, backmentions, linkRefsCount, linkMentionsCount }` |
| `get_block_attrs` | `read` | `/api/attr/getBlockAttrs` | `id: string` | `{ id, attrs }` |
| `set_block_attrs` | `write` | `/api/attr/setBlockAttrs` | `id: string`, `attrs: Record<string, string>`（自定义属性建议以 `custom-` 开头；值为 `""` 表示删除该属性） | `{ id, attrs, updated: true }` |

#### 3.3.5 属性视图 / 数据库（6 个工具，覆盖需求 5、7）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `search_attribute_views` | `read` | `/api/av/searchAttributeView` | `keyword?: string`（默认 `""`）, `avId?: string`（排除用） | `{ results }` |
| `get_attribute_view` | `read` | `/api/av/getAttributeView`, `/api/av/renderAttributeView` | `avId: string`, `blockId?: string`, `viewId?: string`, `query?: string`, `page?: number`（默认 `1`）, `pageSize?: number`（默认 `50`, 上限 `200`） | `{ avId, name, viewId, views, columns, rows, page, pageSize, total }`（提取清晰的列定义与平铺单元格，便于模型直接理解与回写） |
| `add_attribute_view_rows` | `write` | `/api/av/addAttributeViewBlocks` 或 `/api/av/appendAttributeViewDetachedBlocksWithValues` | `avId: string`, `mode: "bind_blocks"\|"detached_rows"`, `blockId?: string`, `viewId?: string`, `srcs?: Array<{id, isDetached?, content?}>`, `rowsValues?: Array<Array<object>>` | `{ avId, mode, result }` |
| `set_attribute_view_cells` | `write` | `/api/av/setAttributeViewBlockAttr` 或 `/api/av/batchSetAttributeViewBlockAttrs` | `avId: string`, `cells: Array<{ keyId: string, itemId?: string, rowId?: string, value: object }>`（1~100 条；单条走单接口，多条走 batch 接口） | `{ avId, updatedCount, result }` |
| `add_attribute_view_column` | `write` | `/api/av/addAttributeViewKey` | `avId: string`, `keyName: string`, `keyType: "text"\|"number"\|"date"\|"select"\|"mSelect"\|"url"\|"email"\|"phone"\|"checkbox"\|"mAsset"\|"relation"\|"rollup"\|"template"`, `keyId?: string`（省略自动生成思源格式 ID）, `keyIcon?: string`, `previousKeyId?: string` | `{ avId, keyId, keyName, keyType }` |
| `remove_attribute_view_items` | `destructive` | `/api/av/removeAttributeViewBlocks` 或 `/api/av/removeAttributeViewKey` | `avId: string`, `target: "rows"\|"column"`, `srcIds?: string[]`（删行时必填）, `keyId?: string`（删列时必填）, `removeRelationDest?: boolean` | `{ avId, target, removed: true }` |

> 注：以上 6 个 AV 工具与其余领域协同覆盖思源数据库完整读写与受控删除场景，职责清晰且不混用写与删。

#### 3.3.6 附件与图片资源管理（4 个工具，覆盖需求 6、7）

| 工具名 | 风险 | 对应思源 Kernel API | 核心输入参数 | 核心输出 |
| --- | --- | --- | --- | --- |
| `upload_asset` | `write` | `/api/asset/upload` | `filePath?: string` 或 (`contentBase64: string` + `fileName: string`)（二选一），`assetsDirPath?: string`（默认 `"/assets/"`），`docId?: string` | `{ succMap, errFiles }` |
| `list_assets` | `read` | `/api/asset/getDocAssets`, `getDocImageAssets`, `getUnusedAssets`, `statAsset` | `scope: "doc"\|"doc_images"\|"unused"\|"stat"`, `docId?: string`（`doc`/`doc_images` 必填）, `assetPath?: string`（`stat` 必填）, `keyword?: string`, `limit?: number`（默认 `100`） | 按 `scope` 返回资源路径列表或单文件 `stat` 元数据 |
| `rename_asset` | `write` | `/api/asset/renameAsset` | `oldPath: string`（如 `assets/old.png`）, `newName: string` | `{ oldPath, newPath }` |
| `remove_unused_asset` | `destructive` | `/api/asset/removeUnusedAsset` | `path: string`（如 `assets/unused.png`） | `{ path, removed: true }` |

> **工具总数汇总**：6（系统/笔记本）+ 9（文档/日记）+ 9（块）+ 6（搜索/SQL/标签/反链/属性）+ 6（属性视图）+ 4（附件资源）= **40 个工具**（其中 17 个 `read`、18 个 `write`、5 个 `destructive`）。

## 4. 数据与状态模型

### 4.1 数据关系

- **无本地持久化状态**：思源插件连接器是无状态 stdio 适配器（`persistentState` 不启用），所有知识库状态以思源服务端为唯一事实来源。
- **实体层级关系**：`Notebook (box)` → `Document (rootID / path / hPath)` → `Block (id / parentID / rootID)`；`Attribute View (avID)` 可嵌入在任意文档的数据库块（`blockID`）中，其条目（`itemID`）可绑定到内容块（`blockID`）或为游离块（`isDetached: true`）；`Asset (assets/...)` 独立存储在工作空间资源目录，通过 Markdown 链接或 AV `mAsset` 字段被块引用。
- **ID 约定**：思源块 ID / 列 ID 采用 `YYYYMMDDHHmmss-7位小写字母数字` 格式（例如 `20261208153000-a1b2c3d`），`add_attribute_view_column` 在未显式传入 `keyId` 时自动按该格式生成。

### 4.2 连接器生命周期状态流转

| 状态 | 含义 | 进入条件 | 退出条件 |
| --- | --- | --- | --- |
| `stopped` | 未启动或已关闭 | 初始状态或账号断开 | 发起 `discover` 或 `call` |
| `ready` | stdio MCP 进程已启动且已返回工具列表 | `StdioServerTransport` 建立并完成 `tools/list` | 进程异常退出、配置变更重启或断开连接 |
| `call_ok` / `call_error` | 单次工具调用完成或返回受控错误 | 收到 `tools/call` 并完成本地校验 + Kernel HTTP 请求 | 返回 MCP `CallToolResult`（`isError` 为 `false` 或 `true`），进程保持 `ready` |

## 5. 错误处理

### 5.1 错误类型

- `CONFIG_ERROR`：缺少 `SIYUAN_BASE_URL` 或 `SIYUAN_API_TOKEN`，或 URL 格式/协议不合法，或省略 `notebook` 时未配置 `SIYUAN_DEFAULT_NOTEBOOK`。
- `VALIDATION_ERROR`：工具入参不满足 JSON Schema、二选一参数缺失/冲突、SQL 违反只读策略、或上传文件不存在/超过 25 MB 大小上限。
- `AUTH_ERROR`：思源返回 HTTP `401` / `403` 或鉴权失败响应。
- `NETWORK_ERROR`：连接拒绝、DNS 解析失败、TLS 证书错误或请求超时（`AbortError` / `TimeoutError`）。
- `SIYUAN_API_ERROR`：思源内核返回非 200 状态码或 JSON 中 `code !== 0`（如笔记本已关闭、加密笔记本未解锁、块 ID 不存在、目标路径冲突等）。

### 5.2 错误响应格式

遵循 OutcomeGo MCP stdio 规范，工具执行错误不抛出未捕获进程异常，统一返回 MCP `CallToolResult`：

```json
{
  "isError": true,
  "content": [
    {
      "type": "text",
      "text": "[AUTH_ERROR] SiYuan API token was rejected (HTTP 401). Check SIYUAN_API_TOKEN in account settings."
    }
  ]
}
```

### 5.3 处理策略

1. **输入验证错误**：在发起任何网络请求之前由 `createToolValidator` 及领域校验拦截并返回 `[VALIDATION_ERROR]`，给出具体字段与修复提示。
2. **业务规则错误**：如思源返回 `code !== 0`，直接透传思源 `msg` 并附带 `code` 与接口路径，同时经 Token 脱敏过滤器替换任何意外出现的 Token 原文。
3. **外部依赖错误**：对连接拒绝/超时给出面向 Bot Computer 网络视角的排查提示（提示检查思源是否开启「网络伺服」、地址是否从 Bot Computer 可达，避免误填宿主机 `127.0.0.1`）。
4. **重试与幂等**：读接口不自动盲目重试破坏超时预算；写/删接口绝不自动重试，防止重复插入块或重复创建文档。

## 6. 正确性属性

### 6.1 属性 1：凭据零泄露不变量

*对于任何* 成功或失败的工具调用、网络错误或思源内核错误响应，返回的 MCP 文本输出与 `stderr` 日志中都绝不包含 `SIYUAN_API_TOKEN` 明文。

**验证需求：** 需求 1（验收 1.4）

### 6.2 属性 2：风险分级严格隔离不变量

*对于任何* 已注册的思源 MCP 工具，其 `annotations` 必须与实际调用的思源 Kernel API 严格匹配：所有删除端点仅存在于 `destructiveHint: true` 的工具中；所有 `readOnlyHint: true` 工具仅调用只读端点且 SQL 查询被只读守卫限制在 `SELECT` / `WITH`。

**验证需求：** 需求 4（验收 4.2）、需求 7（验收 7.1、7.2）

### 6.3 属性 3：只读 SQL 安全与上限不变量

*对于任何* 传入 `query_sql` 的字符串，只要包含非 `SELECT`/`WITH` 起始关键字、多语句分号或写/DDL/系统指令关键字，系统都必须在发往思源前拒绝；合法查询若未显式指定 `LIMIT`，必须被限制在 `maxRows`（≤ 500）以内。

**验证需求：** 需求 4（验收 4.2）、非功能需求 1

### 6.4 属性 4：无配置也能发现工具不变量

*对于任何* 尚未完成或暂时失效的账号配置，启动 `connector/server.mjs` 并响应 `tools/list` 都必须稳定返回全部 40 个工具的合法定义，绝不因环境变量缺失在启动期崩溃。

**验证需求：** 需求 1（验收 1.1）、非功能需求 2

## 7. 测试策略

### 7.1 单元测试

- `packages/plugins/siyuan/connector/test/client.test.ts`：覆盖 URL 校验（HTTPS、本地/局域网 HTTP、拒绝内嵌凭据、拒绝非法协议）、Token 注入与错误脱敏、HTTP 错误与 `code !== 0` 处理、超时取消、Multipart 上传构造。
- `packages/plugins/siyuan/connector/test/sql-guard.test.ts`：覆盖合法 `SELECT` / `WITH`、自动补 `LIMIT`、保留更小 `LIMIT`、拒绝注释绕过/多语句/`DELETE`/`UPDATE`/`INSERT`/`DROP`/`PRAGMA`/`ATTACH`。
- `packages/plugins/siyuan/connector/test/tools.test.ts`：注入 Mock `Fetcher` 覆盖全部 40 个工具的入参校验、请求路径与请求体构造、响应归一化、分页截断、AV 读写、附件本地文件/Base64 上传及 5 个破坏性工具注解校验。

### 7.2 集成与目录测试

- `packages/plugins/test/catalog.test.ts`：验证 `siyuan` 图标为合法 192×192 PNG、`assets/SOURCES.md` 存在、`connector/server.mjs` 自动打包且测试文件被排除。
- `packages/plugins/test/upstream.test.ts`：验证 `upstream.json` 声明 `"origin": "openteam"` 且导出/导入归档无损。
- `apps/server/test/outcomego-marketplace.test.ts`：验证内置市场包含 `siyuan` 且总数更新准确。
- `apps/ios/scripts/export-plugin-translations.ts --check` 与 `export-plugin-artwork.ts --check`：验证桌面/iOS/Android 翻译与图标完全同步。

### 7.3 实机/端到端验证（可选）

- 通过 `StdioMcpManager` 或 MCP stdio 客户端起停打包后的 `connector/server.mjs` 完成 `initialize` → `tools/list` → `tools/call` 闭环验证。
- 若用户提供可访问的思源实例及临时测试笔记本，可按需运行实机读写冒烟测试（不在 CI 中依赖外网/真实思源实例）。

### 7.4 验证映射

| 需求 | 设计章节 | 验证方式 |
| --- | --- | --- |
| `requirements.md` 需求 1 | `design.md` §2.1、§2.3.1、§3.2.1、§5、§6.1、§6.4 | `client.test.ts`、`catalog.test.ts`、`bun run prepare:plugins` |
| `requirements.md` 需求 2 | `design.md` §3.3.1、§3.3.2 | `tools.test.ts`（笔记本/文档树/导出截断/每日笔记用例） |
| `requirements.md` 需求 3 | `design.md` §2.3.2、§3.3.3 | `tools.test.ts`（块读取/子块/插增改移折叠用例） |
| `requirements.md` 需求 4 | `design.md` §3.3.4、§6.3 | `sql-guard.test.ts`、`tools.test.ts`（搜索/SQL/标签/反链/属性用例） |
| `requirements.md` 需求 5 | `design.md` §2.3.3、§3.3.5 | `tools.test.ts`（AV 搜索/读取/加行/改格/加列/删行删列用例） |
| `requirements.md` 需求 6 | `design.md` §2.3.4、§3.3.6 | `tools.test.ts`、`client.test.ts`（文件路径与 Base64 上传/列表/stat/重命名/清理用例） |
| `requirements.md` 需求 7 | `design.md` §3.2.3、§6.2 | `tools.test.ts`（全量工具注解断言）+ `SKILL.md` 走查 |
| `requirements.md` 需求 8 | `design.md` §2.2、§7.2 | `packages/plugins`、`apps/server` 测试 + iOS 导出脚本 `--check` |

## 8. 风险与待确认项

### 8.1 风险

1. **Bot Computer 网络可达性**：思源桌面端默认仅监听 `127.0.0.1:6806`，若 OutcomeGo 的 Bot Computer 运行在远程 Docker 容器（如 Unraid）上，用户需在思源中开启「网络伺服」并填写容器可达的局域网/Tailscale/HTTPS 地址。缓解措施：在 `plugin.json` 的 `steps`、`helpText`、`README.md` 与连接错误提示中明确提醒。
2. **思源版本差异**：较旧版本的思源内核可能缺少部分较新接口（如 `/api/filetree/getDailyNoteInfo` 或部分 `/api/av/*` 扩展接口）。缓解措施：优先使用思源 3.x 稳定公开接口，并在 `get_daily_note` 等接口返回 404 时给出清晰的版本升级提示。
3. **属性视图（AV）单元格 JSON 结构较复杂**：不同列类型（`select`、`mSelect`、`date`、`relation` 等）的 `AVValue` 嵌套结构不同。缓解措施：在 `set_attribute_view_cells` 的工具描述、JSON Schema 和 `SKILL.md` 中给出清晰示例，同时支持在 `get_attribute_view` 输出中保留 `keyID`、`type` 与现有 `options` 方便模型准确构造。
4. **远程调试 Computer 生效边界**：按仓库约定，若要在远程 debug computer（`ubuntu@10.255.0.45`）实测新插件，需单独同步 `packages/plugins` 并重建 `computer` 与 `computer-memory-init` 容器（仅在用户明确要求时执行）。

### 8.2 待确认项

- 当前无阻塞性未决问题；待用户确认本 Spec 后即可按 `tasks.md` 逐阶段编码与验证。
