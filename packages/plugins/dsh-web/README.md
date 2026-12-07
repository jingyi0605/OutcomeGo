# Codingns4DSH

DSH-WEB 插件通过 OutcomeGo 的 Remote MCP 运行时连接 DSH-WEB 服务。MCP 工具由服务端动态发现（当前对应 DSH-WEB 的 22 个工具）；当服务端提供对应能力时，Bot 可使用工作区文件与 Git（6 个）、会话管理与队列、**读会话历史**（`session_history`）与**搜索会话**（`session_search`）（6 个）、消息队列状态与操作（3 个）、问题与权限（4 个）、终端（3 个）共 22 个工具。

## 配置

在桌面端的插件设置中选择「一次性局域网配置」，输入 Host 局域网登录地址、用户名和密码，点击「配对并测试连接」。Host 须支持 OutcomeGo 配对并已启用局域网登录保护。向导以所有者身份启用工作区 MCP 及其局域网访问，获取专用凭据，并为当前账号注册四项会话事件。新建目的地默认不附带最后一条回复。原有 MCP 客户端可继续使用其密钥。

接收地址优先使用「设置 → 服务器」中的 Webhook 接收服务地址，否则根据 OutcomeGo 服务地址和访问 Host 的网络接口推导。若使用容器、反向代理或端口映射，自动推导的地址可能无法从 Host 访问，此时填写 Host 可达的接收服务地址，再次运行向导即可。向导验证 MCP 工具发现和签名测试投递，局域网密码仅用于本次登录。旧版 Host 可使用下述手动配置。

在插件账号设置中填写 DSH-WEB MCP HTTP 端点和服务端签发的 API Key。局域网私有 IP（如 `http://10.0.0.42:3010/mcp`）可使用 HTTP；公网 IP 和域名（含 `.local`）必须使用 HTTPS。使用 `localhost` 时，DSH-WEB 必须在发起 MCP 请求的 OutcomeGo 服务所处的同一网络环境里。HTTP 不加密，请仅在可信网络使用；凭证由 OutcomeGo 按账号保存，不属于插件包内容。

连接成功后，OutcomeGo 会读取服务端实际公布的工具及输入 Schema。升级到插件 `0.2.0` 后，已连接的账号可继续使用原有 MCP URL 和 API Key。

## 与活动视图的关系

OutcomeGo 自动跟踪受管理的未隐藏工作区中的会话，跳过空白会话和子代理会话。可在账号设置的「不跟踪的工作区」中填写逗号分隔的工作区 ID。DSH-WEB `v0.2.3-beta.8` 提供工作区隐藏和提问等待标记。旧版缺少隐藏标记时，请在这里显式排除隐藏的工作区。缺少等待标记时，仍可通过问题查询核对待答问题。

能关联到当前请求或目标的 Bot 会话会折叠在该请求或目标下。Bot 汇报时更新「请求进展」。同一会话无需另建目标或待办。

Webhook 密钥留空时，活动视图进入纯轮询模式，通过 MCP 显示运行状态和待答问题。轮询缺少完成、失败、中断和原生权限请求的事件细节。同步中断超过阈值后，活动视图标记「状态未知」，「需要我」暂时移除该连接的会话项，直到同步恢复。

## 事件订阅

DSH-WEB 通过 Webhook 投递事件。OutcomeGo 使用通过验签且在跟踪范围内的事件更新活动视图，并唤醒匹配订阅的 Bot。Bot 可通过触发器 `{ "type": "plugin", "plugin": "dsh-web", "resourceIds": [...] }` 订阅。完整用法见文末技能文档。

1. 在 OutcomeGo 的「设置 → 服务」填入 DSH-WEB 能访问的「Webhook 接收服务地址」，再从 DSH-WEB 插件的账号设置复制完整接收地址。
2. 在 DSH-WEB 的「消息通知（Webhook）」中创建并启用目的地，填入该地址。建议选定需要的工作区，并只勾选 `session.completed`、`session.failed`、`session.question_asked`、`session.permission_requested`。
3. 复制 DSH-WEB 创建目的地时生成的密钥，粘贴到 OutcomeGo 对应账号的「Webhook 密钥」并保存。回到 DSH-WEB 发送测试，确认 OutcomeGo 显示的最近接收时间有更新。

配置了 Webhook 密钥的账号会跳过旧的宿主事件轮询声明，避免重复唤醒。未配置密钥的账号保留该声明的兼容能力，DSH-WEB 缺少 `session_events` 时只会静默探测。活动视图的状态轮询独立运行。

## 当前边界

- 插件复用 OutcomeGo Remote MCP 的连接、工具发现、Schema 校验、账号隔离和 HTTP 错误处理。
- `plugin.json` 中 `tools` 保持空数组，具体可用工具及 `session_create` / `session_continue` 的 `agentId`、优先级与队列回执支持，以连接的 DSH-WEB MCP 服务实际发现结果与 Schema 为准。
- `session_history`（读会话历史）与 `session_search`（搜索会话）仅覆盖 DSH-WEB 受管理工作区内的未归档会话；`session_search` 受后端先在 Host 最多取 20 个再过滤的限制，可能出现返回数量少于 `limit` 但 `hasMore` 为 `true` 的情况。
- OutcomeGo 通用 Remote MCP 调用时限由宿主运行时管理；插件不能单独把调用时限改为 30 秒。
- Webhook 投递失败且用尽重试后，漏掉的事件不会补发。状态轮询会继续核对会话现状。

详见 [Bot 使用技能](skills/dsh-web/SKILL.md)。
