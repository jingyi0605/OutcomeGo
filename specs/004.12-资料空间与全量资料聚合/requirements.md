# 需求文档 - 资料空间与全量资料聚合

状态：Completed

桌面端交互的后续调整见[规格入口](README.md)的「桌面端交互调整」。相应的创建、笔记编辑和分类切换行为以调整为准。

## 简介

当前 OutcomeGo 的目标管理工作区（`OutcomeWorkspace`）包含「概览」「全部」「笔记」「待处理」「日历」五个选项卡。其中「笔记」选项卡仅渲染 `Outcome(kind="note")` 列表，存在以下痛点：

- **资料高度分散**：机器人在私聊/点对点协作中发送的 PDF/PPTX/DOCX/XLSX/图片、机器人执行目标工作项产出的文件（`OutcomeOutput(kind="file")`）、用户在对话或 Go 收件箱中发送的文件、以及人工任务回执附件分散在不同频道侧边栏与单个目标详情页中，缺少全局统一查看与检索入口。
- **目标文件产物无法直接预览与下载**：`OutcomeOutput(kind="file")` 目前仅记录工作区相对路径 `contentRef` 和截取的纯文本，尚未纳入内容寻址 `AssetStore`，无法在目标详情页或全局列表中统一预览、下载或作为附件再次发起目标。
- **「笔记 ↔ 目标 ↔ 文件产物」索引链未打通**：笔记详情页目前仅列出由它拆出的子目标（`children`），看不到这些目标执行后产生的文件产物；反过来，从聊天文件或目标产物也无法直接追溯所属目标与来源笔记，更无法手动建立关联或基于资料一键发起新目标。

本规格将目标管理的「笔记」选项卡升级为简洁而完整的 **「资料空间（Materials Space）」**，参考 ChatGPT 资料空间的双栏信息架构与克制视觉体验：**左侧仅保留 4 个极简主分类（全部 / 笔记 / 我发送的 / Bot发送的）外加「最近」与「回收站」视图，所有更细分的维度（文件格式、目标产物、关联状态、用户自定义标签）统一通过顶部「标签」筛选完成**，同时完整保留并强化笔记作为核心类型与三元索引枢纽的全部能力。

## 术语表

- **资料空间（Materials Space）**：目标管理工作区中替代原「笔记」选项卡的全量资料聚合与管理界面。
- **资料条目（`LibraryEntry`）**：资料空间中的统一索引单元，指向一条笔记（`Outcome(kind="note")`）或一份文件资产（对话附件、目标附件、目标工作项产物、人工回执附件、直接上传文件）。
- **主分类（`scope`，4 项）**：左侧导航的 4 个核心主视图：
  - `all`（**全部**）：全部未移入回收站的笔记与文件资料；一条笔记及其附带的文件各自独立占一行，并通过关联关系互通。
  - `notes`（**笔记**）：所有未归档/未取消的 `Outcome(kind="note")`（无论创建者是用户还是 Bot，均归入「笔记」主分类，不重复出现在「我发送的」或「Bot发送的」；每条记录单独显示其所有者头像与名称）。
  - `user_sent`（**我发送的**）：所有由用户发送或上传的**文件类**资料（含私聊/群聊/外部通道中 `sender = "user" AND senderBotId IS NULL` 发送的文件、用户创建的 Go/目标/笔记附件、人工回执附件，以及在资料空间直接上传的文件）。
  - `bot_sent`（**Bot发送的**）：所有由机器人生成或发送的**文件类**资料（含 Bot 在对话/点对点协作中发送的文件，以及 Bot 执行目标工作项产出的 `OutcomeOutput(kind="file")` 和 Bot 创建目标附带的文件）。
- **回收站视图（`scope = "trash"`）**：左侧底部独立视图，展示已移入回收站的笔记（`archived` / `cancelled`）与文件条目（`trashedAt != null`），不属于上述 4 个主分类。
- **所有者 / 来源主体（`origin`）**：标识单条资料（笔记或文件）由谁产生，取值为 `user`（用户创建/发送/上传，右侧显示「你」）或 `bot`（机器人创建/生成/发送，右侧显示对应 Bot 头像与名称）。
- **系统自动标签（`systemTags`）**：系统根据文件扩展名、MIME 类型及关联关系自动派生的不可手改标签，以 `sys:` 命名空间标识并在前端按用户语言本地化展示：
  - 格式标签：`sys:doc`（文档：pdf/docx/doc/md/txt/rtf）、`sys:slides`（幻灯片：pptx/ppt/key）、`sys:sheet`（电子表格：xlsx/xls/csv/tsv）、`sys:image`（图像：png/jpg/jpeg/webp/gif/svg/heic/bmp/avif）、`sys:site_code`（站点与代码：html/htm/json/xml/yaml/yml/toml/sql/js/ts/tsx/jsx/py/go/rs/css/sh 等）、`sys:media`（音视频：mp4/mov/webm/mp3/wav/m4a/ogg/aac）、`sys:archive`（压缩包：zip/tar/gz/tgz/7z/rar）。
  - 关系标签：`sys:deliverable`（目标产物，即 `OutcomeOutput(kind="file")`）、`sys:linked`（已关联目标：对文件表示已关联至少一个非笔记目标或手工关联；对笔记表示已关联至少一个子目标或手工关联资料）。
- **自定义标签（`tags`）**：用户为笔记或文件自由添加的标签（上限 50 个，单个不超过 40 字符，禁止以 `sys:` 开头）。笔记的自定义标签与 `Outcome.tags` 单一事实源双向同步。
- **三元索引（Triad Index）**：**笔记（Note）↔ 目标（Outcome）↔ 文件产物（Output / File）** 之间的双向结构化关联与一键跳转能力。
- **目标文件产物（Deliverable File）**：机器人在执行目标工作项（`OutcomeWorkItem`）过程中写入工作区 `outcomes/<outcomeId>/<workItemId>/` 并记录为 `OutcomeOutput(kind="file")` 的文件。

## 范围说明

### 本期范围（In Scope）

1. 将桌面端 `OutcomeWorkspace` 的「笔记」选项卡升级为「资料空间」，兼容既有桌面 IPC 目标对象 `section: "notes"` 自动落入资料空间的「笔记」主分类。
2. 服务端新增统一资料索引模型（`LibraryEntry`、`LibraryOutcomeLink`）、写入挂钩（`LibraryIndexer`）、服务（`MaterialsService`）与 HTTP API（`/api/v0/library/*`），并支持后台低开销幂等回填存量资料。
3. 扩展 `OutcomeOutput` 增加 `assetRef` 列，在 `settleOutcomeWorkItem` 事务提交后通过独立异步步骤 `materializeOutputAssets` 自动将未超限目标产物文件入库 `AssetStore`；新增安全受控文件下载端点 `GET /api/v0/outcomes/:outcomeId/outputs/:outputId/file` 与按需入库端点 `POST /api/v0/outcomes/:outcomeId/outputs/:outputId/materialize`；扩展 Electron 主进程下载白名单与 `asset-retention.ts` 资产 GC 保护。
4. 在资料空间中实现极简 4 主分类（全部 / 笔记 / 我发送的 / Bot发送的）+ 顶部扁平标签筛选（系统自动标签 + 自定义标签）+ 实时搜索 + 列表/网格双视图 + 「最近」列表 + 「从模板开始」快捷创建 + 直接上传 + 打标签 + 置顶收藏 + 非破坏性回收站（含 `archived` 与 `cancelled` 笔记恢复）。
5. 强化「笔记 ↔ 目标 ↔ 文件产物」三元索引：支持自动建链、手动关联文件与目标/笔记、在 `OutcomeDetail` 与 `ScheduledOutcomeDetail` 挂载独立的「关联资料与产物」面板、在笔记中查看关联目标及向下穿透查看目标文件产物，以及基于任意已入库资料一键通过 Go 发起目标。
6. 同步更新 `packages/contracts`、`packages/client-core` 与桌面端 `outcomego-api.ts`；扩展 `outcome-lifecycle.ts` 的 `unarchive` 动作支持恢复 `cancelled` 笔记。

### 明确不在本期范围（Out of Scope）

1. **Google Drive / OneDrive / SharePoint 等外部云盘浏览树挂载**（参考图左侧的 Google Drive 入口）：外部连接器文件已由既有 `FetchConnectorFile` 工具在对话中下载到工作区，本期不新建外部云盘在线目录浏览器。
2. **多用户共享（「与你共享」权限体系）**：OutcomeGo 当前为单主（single-owner）架构，不引入多租户 RBAC 或跨用户共享权限体系。
3. **DOCX / PPTX / XLSX 在线协同富文本编辑**：资料空间提供预览、下载、本地默认应用打开与标签/关联管理；仅笔记支持直接在线 Markdown 编辑（复用 `NotePanel` 并补齐标题编辑）。
4. **iOS / Android 移动端资料空间新 UI**：本期交付完整服务端 API 与客户端契约，移动端新页面作为后续子规格推进；本期确保移动端既有 `OutcomesView` / `OutcomeDetailView` 零破坏兼容。
5. **既有单频道侧边栏 `ChannelLibrary` 改造或本地置顶迁移**：聊天频道右侧资料库及其 `localStorage` 置顶状态保持现状且与资料空间置顶互相独立。
6. **iMessage 草稿卡片嵌套附件聚合**：`metadata.imessage.attachments` 不纳入资料空间索引。

## 需求

### 需求 1：目标管理「笔记」选项卡升级为简洁双栏「资料空间」

**用户故事：** 作为用户，我希望目标管理里的「笔记」选项卡升级为像 ChatGPT 资料空间一样清晰简洁的「资料空间」，左侧只有「全部 / 笔记 / 我发送的 / Bot发送的」四个主分类和「最近」「回收站」，不再被繁琐的目录层级打扰。

#### 验收标准

1. WHEN 用户打开目标管理工作区（`OutcomeWorkspace`）THEN System SHALL 将原「笔记」选项卡升级展示为「资料空间（Materials）」选项卡，点击后渲染全宽嵌入式双栏资料空间（挂载在 `.outcome-page-content` 之外，参考日历页布局），不再受限于原窄列表宽度。
2. WHEN 桌面 IPC 目标对象或内部导航携带旧版 `section: "notes"`（如本地持久化恢复或旧入口调用）THEN System SHALL 自动将其归一化为 `section: "library"` 并默认选中左侧「笔记（`notes`）」主分类，且经 `preload` 二次解析结果保持幂等一致。
3. WHEN 用户进入资料空间 THEN System SHALL 在左侧边栏（支持点击按钮折叠/展开，并在窗口宽度低于 `840px` 时自动折叠为抽屉/收起态以适配 `512px` 最小窗宽）展示：
   - 顶部「+ 创建」主按钮；
   - 4 个极简主分类导航项：**全部**（`all`）、**笔记**（`notes`）、**我发送的**（`user_sent`）、**Bot发送的**（`bot_sent`）；
   - 「最近」分组（默认展示最近访问的 5 条资料，超出时提供「展开显示 / 收起」切换）；
   - 底部固定「回收站」视图入口（`trash`）。
4. WHEN 用户在右侧主内容区浏览资料 THEN System SHALL 在顶部工具栏展示：当前分类标题、搜索框、「创建 ▾」下拉菜单；其下方展示一行扁平的**标签筛选栏**（以「不限」胶囊起头，紧接系统自动标签与自定义标签，超出折叠至「更多标签 ▾」）、筛选与排序控件（Bot 筛选、排序方式）以及「网格 / 列表」视图切换按钮。
5. WHEN 资料空间首次进入「全部」或「笔记」分类且用户未关闭模板区 THEN System SHALL 在标签栏与资料列表之间展示可一键关闭的「从模板开始 ×」快捷卡片区（提供待办事项清单、会议纪要、调研简报 3 个模板及「新建空白笔记」入口）；关闭状态持久化到 `localStorage`。

### 需求 2：全量资料统一聚合、自动贴标与去重

**用户故事：** 作为用户，我希望所有机器人生成的资料和我自己发送的资料（无论来自私聊、群聊、目标附件、目标产物、人工回执还是直接上传）都能自动聚合在资料空间中，按「笔记 / 我发送的 / Bot发送的」清晰归类并自动打好格式与关系标签，且每个条目都能一眼看出所有者是谁。

#### 验收标准

1. WHEN 机器人在可见频道（未归档且包含未归档、非子代理成员 Bot 的频道）的私聊或 Bot 间点对点消息中发送带附件的消息（支持 `metadata.attachments` 数组与历史单数 `metadata.attachment`），或在目标工作项执行完成时产出文件（`OutcomeOutput(kind="file")`）THEN System SHALL 将其自动聚合至「全部」与「Bot发送的」分类，右侧展示对应 Bot 的头像与名称；系统不得将 Bot 间私信的接收方镜像行（含 `metadata.fromAgent` 或 `sender = "user" AND senderBotId IS NOT NULL`）误归为「我发送的」或重复建行。
2. WHEN 用户在可见频道（私聊、群聊或外部通道接入，且 `sender = "user" AND senderBotId IS NULL`）发送附件、通过 Go 收件箱/新建目标/新建笔记附带附件、在人工任务回执中提交附件，或在资料空间直接上传文件 THEN System SHALL 将其自动聚合至「全部」与「我发送的」分类，右侧展示用户头像与「你」；若目标或笔记由 Bot 创建，其附带文件的 `origin` 归属 `bot`，该笔记本身仍归属「笔记」主分类且右侧显示该 Bot 头像与名称。
3. WHEN 用户或 Bot 创建、更新 `Outcome(kind="note")` THEN System SHALL 将该笔记实时聚合至「全部」与「笔记」主分类（`Outcome(kind="note")` 保持唯一事实源，不复制正文副本），不重复出现在「我发送的」或「Bot发送的」主分类；右侧独立显示该笔记的所有者（用户「你」或对应 Bot 头像与名称）。在「全部」主分类下，一条笔记和它附带的每个文件各自占一行。
4. WHEN 任意文件资料入库索引 THEN System SHALL 通过统一的 `deriveLibrarySystemTags` 规则根据扩展名与 MIME 自动生成格式系统标签（`sys:doc` / `sys:slides` / `sys:sheet` / `sys:image` / `sys:site_code` / `sys:media` / `sys:archive`），并对目标工作项产出自动附加 `sys:deliverable` 标签；对已关联目标的条目在筛选与视图中动态体现 `sys:linked` 标签；支持对存量历史数据在服务端启动监听后异步分批幂等回填（重跑不覆盖用户已设置的自定义标签、置顶状态、回收站状态与访问时间）。
5. WHEN 同一内容寻址文件（相同 `assetId` 且同归属范围内）在对话目标模式同时写入消息与目标附件、或通过「基于此资料发起 Go」复用已有文件、或被多个目标/笔记/回执引用 THEN System SHALL 复用已有的 `LibraryEntry` 并仅补充 `LibraryOutcomeLink` 关联记录，避免同一文件在资料空间出现重复行（显式再次直接上传同一文件到资料空间除外，直接上传按 `clientRequestId` 幂等去重）。
6. WHEN 资料条目在列表或网格视图中渲染 THEN System SHALL 按类型呈现清晰视觉标识（PDF/PPTX/DOCX/XLSX/ZIP/代码/音视频/笔记图标或图片懒加载缩略图），并准确显示标题/文件名、相对时间、文件大小（文件条目即使尚未资产化入库也显示文件大小）、所有者（你 / Bot 头像与名称）、系统/自定义标签胶囊（列表最多展示 2 个 + `+N` 溢出提示）及关联目标摘要徽章。

### 需求 3：笔记保留为一等类型与「笔记 ↔ 目标 ↔ 文件产物」三元索引

**用户故事：** 作为用户，我希望升级为资料空间后，笔记的编辑、标签、共享记忆同步和演进能力完全保留，并且可以通过笔记追踪拆解出的目标及这些目标产出的所有文件，也可以从任意文件反向找到关联目标和来源笔记。

#### 验收标准

1. WHEN 用户在资料空间点击一条「笔记」条目 THEN System SHALL 打开该笔记的完整详情视图（复用 `OutcomeDetail` + `NotePanel`，并补充笔记标题直接编辑能力），完整保留笔记正文编辑、标签编辑、共享记忆（`user:notes`）开关、启动 Plan、原地演进（转为目标/待办/定时/探索）与 Go 分诊状态展示，同时记录该笔记的最近访问时间（`markOpened`）。
2. WHEN 一条笔记通过 Go 分诊拆出子目标（`parentOutcomeId = noteId`）或通过手工关联绑定目标/文件 THEN System SHALL 在资料空间的笔记条目上展示关联摘要徽章（如「关联 N 个目标 · M 份产物」），点击可展开三元索引快捷浮层查看关联的目标列表及其下的文件产物，支持一键打开目标或直接预览/下载产物文件。
3. WHEN 用户打开笔记详情页或任意目标详情页（含标准目标、待办、探索、定时目标 `ScheduledOutcomeDetail`）THEN System SHALL 通过独立的「关联资料与产物（`OutcomeMaterialsPanel`）」面板展示：① 对笔记：直接附带与手动关联的文件、以及所有子目标产生的文件产物（支持直接预览与下载）；② 对目标：原始附件、执行产物（`OutcomeOutput(kind="file")`）以及手动关联的资料，且不因目标没有父子关系而隐藏该面板。
4. WHEN 用户在资料空间点击任意文件的「关联到目标或笔记」操作 THEN System SHALL 打开搜索选择器（复用目标列表搜索），支持将该文件手动关联到任意一个或多个目标/笔记（或解除手动关联）；系统自动建立的关联（来源目标/产物/回执）显示为锁定态不可解除；关联变更即时同步反映在文件条目的关系徽章、`sys:linked` 标签筛选结果及目标/笔记详情页中。
5. WHEN 用户在资料空间看到一个关联了目标或来源笔记的文件条目 THEN System SHALL 在条目操作菜单中提供「查看所属目标」（多个关联目标时展开子菜单）与「查看来源笔记」（若所属目标由某笔记拆出）快捷入口，点击后直接打开对应的目标或笔记详情。

### 需求 4：目标产物资产化、统一预览下载与来源溯源

**用户故事：** 作为用户，我希望在资料空间和目标详情页里，无论是机器人生成的目标产物文件还是聊天里的文档/表格/PDF/图片，都能直接预览、下载，并一键跳回原来的对话或目标上下文。

#### 验收标准

1. WHEN 机器人执行目标工作项结算完成并记录 `OutcomeOutput(kind="file")` THEN System SHALL 在结算事务提交后异步执行 `materializeOutputAssets`，将未超限（普通文件 ≤ 25 MB，视频 ≤ 200 MB）的工作区产物文件入库至 `AssetStore`，获取规范 `AssetRef` 并回写 `OutcomeOutput.assetRef` 与 `LibraryEntry.assetId`/`assetRef`；若文件超出上限或读取失败，不得导致工作项结算失败，条目保留文件元信息（`fileName`、`mimeType`、`byteSize`）并降级为受控文件下载。
2. WHEN 用户在资料空间或目标详情页点击预览任意文件 THEN System SHALL：
   - 对已具备 `assetRef` 的文件，直接复用现有 `FileAttachmentPreview`（支持图片、PDF、DOCX、XLSX/CSV 表格、Markdown、JSON、代码/文本、音频、视频）及原生下载/本地打开能力（其中 ZIP/压缩包类仅提供下载，不开放本地直接执行打开）；
   - 对未超限但尚未完成后台入库的目标产物，点击预览前先调用按需入库接口获取 `AssetRef` 后打开 `FileAttachmentPreview`；
   - 对超过大小上限的超大目标产物，直接展示文件元信息与「下载」动作（经受控端点流式下载，不承诺在线预览）。
3. WHEN 客户端请求下载尚未入库或超大 `OutcomeOutput(kind="file")` THEN System SHALL 通过受控端点 `GET /api/v0/outcomes/:outcomeId/outputs/:outputId/file` 校验鉴权、归属关系以及基于 `realpath(workspaceRoot)/outcomes/<outcomeId>/<workItemId>` 的路径防穿越与防符号链接逃逸规则，复用 `asset-http.ts` 的安全响应头（`sandbox` CSP、`nosniff`、`Content-Disposition`）流式返回；Electron 主进程下载白名单同步精确放行该路径。
4. WHEN 用户点击预览文件或打开笔记详情 THEN System SHALL 异步记录 `lastOpenedAt`（下载文件不改变 `lastOpenedAt`），并实时更新左侧「最近」列表排序（新创建的笔记与直接上传的文件在创建时初始化 `lastOpenedAt` 使其立即可见）。
5. WHEN 用户对来源于聊天消息的资料执行「查看来源对话」THEN System SHALL 跳转至对应的私聊/群聊频道并定位到 `channelMessageId` 所在消息上下文；若原频道已被归档或删除，则隐藏/禁用该入口（资料条目本身若仍存在则继续可预览/下载）。
6. WHEN 后台执行资产 GC 清理（`asset-retention.ts`）THEN System SHALL 将 `OutcomeOutput.assetRef` 与 `LibraryEntry(sourceKind="direct_upload").assetId` 纳入持久化引用集合，并在发布此类资产引用时获取 `lockAssetReferences` 咨询锁，确保目标产物与用户直接上传的资料绝不被误删。

### 需求 5：在资料空间直接创建、上传、打标签、置顶与发起目标

**用户故事：** 作为用户，我希望在资料空间里不仅能查资料，还能直接新建笔记、上传本地文件、给资料打自定义标签、置顶常用文件，或直接选中一份资料让机器人帮我推进一个新目标。

#### 验收标准

1. WHEN 用户点击左侧「+ 创建」或右侧「创建 ▾」菜单 THEN System SHALL 提供 3 项清晰动作：**新建笔记**、**上传文件**、**Go 随手记**（唤起 Go 弹窗）。
2. WHEN 用户点击「新建笔记」或点击「从模板开始」中的模板卡片（待办事项清单 / 会议纪要 / 调研简报）THEN System SHALL 调用 `POST /api/v0/outcomes`（使用顶层 `syncToMemory: true`）创建对应预填中文/英文标题与 Markdown 模板正文的 `Outcome(kind="note")`，立即打开笔记详情页供编辑（含标题与正文），并刷新资料空间列表与「最近」列表。
3. WHEN 用户点击「上传文件」或直接将本地文件拖拽到资料空间窗口（识别 `DataTransfer.types` 含 `Files` 并阻止浏览器默认打开）THEN System SHALL 校验大小上限（普通 25 MB / 视频 200 MB）与单次批量上限（≤ 20 个），展示逐文件上传进度，复用 `api.uploadAsset` 上传并调用 `POST /api/v0/library/files` 注册条目（上传弹窗/步骤支持可选附加自定义标签或关联目标）；部分文件失败时汇总展示成功/失败项并支持单文件重试；成功条目自动出现在「全部」「我发送的」与「最近」列表。
4. WHEN 用户点击任意资料条目（非回收站状态）的「编辑标签」操作 THEN System SHALL 弹出轻量标签编辑浮层，支持一键添加或移除自定义标签（最多 50 个，单个 ≤ 40 字符，禁止 `sys:` 前缀；系统自动标签以只读样式展示）；对笔记条目同步更新 `Outcome.tags`（经版本乐观并发保护），并即时刷新顶部标签筛选栏。回收站内的条目禁止编辑标签。
5. WHEN 用户对任意具备 `assetRef` 的文件条目执行「基于此资料发起 Go」THEN System SHALL 打开 Go 弹窗（`GoIntakeDialog`）并直接预填该文件的 `AssetRef`（不重新上传文件字节，用户移除该预填项时同步解除预填）；提交后该 Go 拆出的笔记与子目标通过统一 `assetId` 去重规则自动与原资料建立关联，不产生重复条目；未资产化的超大产物隐藏该动作。
6. WHEN 用户对任意资料条目执行「置顶 / 取消置顶」THEN System SHALL 持久化 `pinnedAt`，置顶条目在当前视图顶部优先展示并带有清晰置顶标识（且不改变条目的 `updatedAt` 排序时间戳）。

### 需求 6：扁平标签筛选、实时搜索、排序与双视图

**用户故事：** 作为用户，我希望在 4 个主分类下通过点击顶部标签和输入关键词，一秒钟筛出某类文件（如所有幻灯片、所有目标产物、或某个项目标签的资料），并能自由切换列表与网格视图。

#### 验收标准

1. WHEN 用户查看顶部标签筛选栏 THEN System SHALL 展示「不限」重置胶囊，随后展示当前主分类下有内容的系统自动标签（`文档` / `幻灯片` / `电子表格` / `图像` / `站点与代码` / `音视频` / `压缩包` / `目标产物` / `已关联目标`）与用户自定义标签，每个标签附带当前视图下（排除标签自身筛选后）的条目计数；超过 8 个标签时折叠至「更多标签 ▾」弹层（支持弹层内关键字过滤标签）；已选中的标签即使计数为 0 仍保持可见以便一键取消；支持单选或多选组合（AND 语义）。
2. WHEN 用户在搜索框输入关键词（支持按文件名/标题、笔记完整正文、关联目标标题、所属 Bot 名称、自定义标签模糊匹配，并正确转义 SQL 通配符 `%` / `_`），或组合主分类、标签、Bot 筛选器与排序方式（最近更新 `recent` / 创建时间 `created` / 最近访问 `opened`）THEN System SHALL 防抖 250ms 请求服务端分页接口，丢弃过期乱序响应，300ms 内返回匹配结果并支持游标分页加载更多。
3. WHEN 用户点击右上角「网格视图 / 列表视图」切换按钮 THEN System SHALL 在高密度列表视图与卡片网格视图（展示图片缩略图、大号文件图标、标签与关联徽章）之间即时切换，并记住用户的视图模式、侧边栏折叠状态与模板关闭状态。
4. WHEN 首次加载、主分类为空、筛选/搜索无结果、回收站为空或网络请求/加载更多失败、游标失效 THEN System SHALL 分别展示对应的加载态、空状态（附带「新建笔记 / 上传文件」或「清除筛选」快捷按钮）或带「重试」按钮的错误提示；游标失效时自动重置回首页重新加载。

### 需求 7：非破坏性回收站与安全恢复

**用户故事：** 作为用户，我希望把不再需要的笔记或文件移入回收站保持资料空间整洁，误删时（包括已归档和已取消的笔记）都可以随时恢复，同时不会破坏原有对话记录和已验收的目标证据。

#### 验收标准

1. WHEN 用户将一条「笔记」移入回收站 THEN System SHALL 复用 `OutcomeService.act({ action: "archive" })` 将该 `Outcome(kind="note")` 归档（状态变为 `archived`，并按 004.11 规则自动撤销关联的共享记忆 `MemoryFact`），同时该笔记从主视图移入「回收站」视图；对已归档/已取消的笔记重复移入回收站保持幂等返回。
2. WHEN 用户将一条「文件」移入回收站 THEN System SHALL 仅在 `LibraryEntry` 上标记 `trashedAt`（使其从主视图隐藏并进入「回收站」），不得删除原始 `ChannelMessage`、不得删除 `OutcomeOutput` 或已提交的 `OutcomeEvidence`/`OutcomeHumanReceipt`。
3. WHEN 用户在「回收站」视图对条目执行「恢复」THEN System SHALL：
   - 对笔记条目（无论当前为 `archived` 还是 `cancelled`）调用 `OutcomeService.act({ action: "unarchive" })` 将其恢复为 `active`（清空 `cancelledAt`，并按其 `syncToMemory` 设置恢复共享记忆）；
   - 对文件条目清空 `trashedAt`；
   条目立即回到对应主分类视图。
4. WHEN 用户在「回收站」视图对 `sourceKind = "direct_upload"` 的独立上传文件执行「彻底删除」THEN System SHALL 弹出二次确认对话框，确认后物理删除该 `LibraryEntry` 及其 `LibraryOutcomeLink`（若关联资产不再被任何表引用，由既有 GC 机制回收）；对来源自对话、目标附件、目标产物或人工回执的条目不提供彻底删除（仅提供「恢复」并展示保留原始证据提示）。

## 非功能需求

### 非功能需求 1：性能

1. WHEN 用户打开资料空间或切换主分类/标签/搜索词（10,000 条级 `LibraryEntry` 数据量）THEN System SHALL 在 300ms 内完成服务端分页查询（利用 PostgreSQL B-Tree + GIN 数组索引）并返回首屏 40 条数据，并由自动化基准集成测试验证。
2. WHEN 后台执行存量资料回填 THEN System SHALL 在 HTTP 服务启动监听后异步分批低开销执行（每批不超过 200 条），不阻塞 HTTP 请求处理与聊天消息收发。
3. WHEN 用户在网格/列表视图快速浏览包含大量图片的资料 THEN System SHALL 采用 `IntersectionObserver` 可见区懒加载、最多 6 路并发图片请求信号量，并对超过 10 MB 的超大图片在缩略图位降级为图标展示，避免界面卡顿与内存泄漏。

### 非功能需求 2：可靠性与一致性

1. WHEN 对话消息发送、目标保存、工作项结算或人工回执提交过程中同步写入资料空间索引 THEN System SHALL 在同一数据库事务内使用 `INSERT ... ON CONFLICT ("dedupeKey") DO UPDATE` 幂等写入，确保数据一致性且不因并发唯一键冲突中断主流程；后台异步回填与目标产物文件资产化遇单条异常或畸形 `metadata` 片段时 SHALL 记录结构化告警日志并安全跳过，绝不阻断其余记录处理或导致工作项结算失败。
2. WHEN 原始群聊被删除或目标附件列表发生更新替换 THEN System SHALL 在同一事务内同步清理不再被引用的 `LibraryOutcomeLink` 及无剩余关联的 `LibraryEntry`（若条目仍关联其他目标，仅清空失效的聊天来源字段而非误删条目）。
3. WHEN 目标文件产物路径尝试包含 `..` 或指向 `realpath(workspaceRoot)/outcomes/<outcomeId>/<workItemId>` 之外的符号链接 THEN System SHALL 严格拒绝读取并返回 `403` / `404`。

### 非功能需求 3：可维护性与可观测性

1. WHEN 新增资料来源或扩展系统自动标签规则 THEN System SHALL 通过统一的 `deriveLibrarySystemTags` 契约函数与 `LibraryIndexer` 接口扩展，系统标签显示文案统一由客户端按 `key` 通过 i18n 词典翻译，避免服务端硬编码多语言文案。
2. WHEN 排查资料遗漏、产物入库失败或回填进度问题 THEN System SHALL 输出带 `sourceKind`、`dedupeKey`、`outcomeId`/`messageId` 上下文的结构化日志。

## 成功定义

- 目标管理原「笔记」选项卡平滑升级为「资料空间」，左侧仅呈现「全部 / 笔记 / 我发送的 / Bot发送的」四个简洁主分类（外加「最近」与「回收站」视图），细分维度统一由顶部标签筛选承载。
- 原有笔记查看、编辑（含标题与正文）、标签、共享记忆同步、原地演进、Go 拆解等能力 100% 保留且无回归，且回收站支持恢复已归档与已取消的笔记。
- 机器人生成的对话文件与目标工作项文件产物、用户发送的对话/目标/回执文件以及直接上传文件 100% 聚合呈现，每个条目清晰显示独立所有者（你 / Bot），支持按主分类、系统/自定义标签与关键词快速检索。
- 任意一条「笔记 ↔ 目标 ↔ 文件产物」的三元索引链可在资料空间与详情页（含 `OutcomeDetail` 与 `ScheduledOutcomeDetail`）中双向一键跳转，且所有支持格式的文件产物均可直接预览与下载。
- 服务端集成测试（零 skip）、10,000 条级查询性能测试、资产 GC 防误删测试、Electron 主进程下载白名单测试、前端组件测试、`bun run check:architecture`（含 `check:i18n`）与端到端手工验收清单全部通过。
