# Plugins

Plugins connect your bots to services such as Email, GitHub, Slack, and Notion. Some also add skills for working with that service. You can connect your own tools through MCP as well.

## Available plugins

| Plugin | What bots can do |
| --- | --- |
| GitHub | Search repositories, read code, and manage issues and pull requests |
| Email | Search, read, and reply to email over IMAP and SMTP |
| Google Calendar | Find events, check availability, and schedule meetings |
| Google Drive | Find, read, create, organize, share, and comment on files |
| Google Docs | Read, write, and format documents |
| Google Sheets | Read, write, format, and chart spreadsheets |
| Google Slides | Build, edit, and preview presentations |
| Slack | Search channels, read threads, send messages, and work with canvases |
| Linear | Find, create, and update issues, projects, and comments |
| Notion | Work with pages for documents, research, meetings, and tasks |
| Granola | Use meeting notes, decisions, and action items |
| Plaid | Bring your own keys, connect banks through Hosted Link from any device, and query financial data |
| 1Password | Sign in to websites with saved logins and one-time codes from vaults shared with a service account |
| Bitwarden / Vaultwarden | Read website logins and one-time codes from Bitwarden Cloud or a self-hosted Vaultwarden server |
| 飞书群通知 / 钉钉群通知 | 将 OutcomeGo 通知发给群自定义机器人 |
| 飞书应用机器人 / 钉钉应用机器人 | 单聊对话、接收通知，按新消息触发例行任务 |
| DingTalk Workspace | Use a personal authorized CLI to view and handle to-dos, inspect or reply to supported messages, and read or edit authorized Drive documents |

Slack, Granola, Notion, Google Drive, Google Docs, Google Sheets, and Google Slides include provider skills alongside their tools. See [the included skills and how to enable them](skills.md#skills-from-plugins). Google Calendar provides tools without bundled skills.

Plaid is a skills-only integration. After adding it, ask a Bot to set up Plaid on the computer that should hold your credentials. It installs the CLI and prepares Python helpers, asks for missing API keys, then sends a Hosted Link URL you can open on your laptop or phone. After bank login, tell the Bot “done” so it saves and verifies the connection. Bank connections live in that computer's CLI configuration rather than OutcomeGo's Accounts section. See the [Plaid guide](../../packages/plugins/plaid/README.md).

DingTalk Workspace is a skills-only integration. Ask a Bot to install the pinned CLI on the computer that should hold the login, then complete the device-flow authorization with DingTalk. The organization must enable CLI access to personal data before the login can be used. The CLI profile stays on that computer and is shared by Bots enabled to use the skill; it is separate from OutcomeGo's Accounts section. See the [DingTalk Workspace guide](../../packages/plugins/dingtalk-workspace/README.md).

## Add a plugin

1. Open **Marketplace** and choose **Add** on the plugin. The plugin's page opens.
2. Under **Accounts**, follow the setup steps. Depending on the plugin, you sign in through your browser, paste a token, or enter the details of an app you registered with the service. See [connecting accounts](../integrations/accounts.md) for what each plugin needs.
3. Once the account connects, its tools and bundled instructions are available to all bots.

Then try it in chat:

> List my five most recently updated GitHub repositories.

All bots can use installed plugins and connected accounts. To check which account is connected, [test a tool](../integrations/accounts.md#check-the-connected-account).

## Connect more than one account

To connect a second account, such as a work and a personal calendar or mailbox, choose **Add Another Account** under **Accounts** on the plugin's page. Give it a clear name, sign in.

Google Calendar, Google Drive, Google Docs, Google Sheets, and Google Slides are separate plugins. Connecting one doesn't connect the others.

## Connect Slack to a self-hosted server

Create an internal Slack app in your workspace and enter its client ID and client secret in OutcomeGo. Your OutcomeGo server keeps the authorization and connects directly to Slack's official MCP server. You can reuse the internal app for additional OutcomeGo accounts in the same workspace.

The Slack connection needs an HTTPS OutcomeGo address. For a private deployment, use Tailscale Serve and keep Tailscale connected on your devices. Copy the exact callback URL from OutcomeGo's account settings into the Slack app, enable **Agents → Enable Slack MCP Server**, then save the credentials in OutcomeGo and authorize the workspace. The [Slack setup guide](../../packages/plugins/slack/README.md) includes a ready-to-use app manifest.

## 钉钉与飞书消息渠道

### 群通知

1. 在测试群中添加自定义机器人，开启飞书的签名校验或钉钉的加签。
2. 在 OutcomeGo 插件市场安装对应的群通知插件。在插件账户页面填写 Webhook 地址和签名密钥，再连接。
3. 在该账户的通知设置中点击**测试发送**。每个群可分别建立账户、启用通知和选择类别。

通知类别包括待我处理、目标结果、待办提醒和机器人聊天消息。聊天消息默认只推送结论。插件通知有独立开关，连接器所在的机器人电脑需要在线。临时失败会重试，超过 24 小时的通知将结束投递。

如果群机器人还要求关键词，可使用 `OutcomeGo`。如果还开启了 IP 白名单，请允许机器人电脑对外发送请求的公网出口地址。测试发送失败时，在插件账户的通知设置查看原因。

### 应用机器人单聊和新消息触发

1. 在平台创建并发布带机器人的企业内部应用。飞书启用长连接和接收消息事件，钉钉启用 Stream 模式。为应用开通单聊收发及需要的群消息权限。
2. 在 OutcomeGo 添加对应的应用机器人插件。选择绑定的 OutcomeGo 机器人并启用对话，填写应用凭据后连接。一个应用使用一个连接。
3. 在 OutcomeGo 中向已绑定的机器人索取配对码，在平台上与应用机器人单聊发送该码。看到配对成功后，可在该单聊中对话，也可在插件账户的通知设置中开启通知并测试发送。更换配对人时，移除原插件账户后重新配置。
4. 要让新消息唤醒例行任务，请让 OutcomeGo 机器人列出可订阅会话，再为例行任务指定相应插件和会话。飞书可列出机器人所在群，如果群列表暂不可用则显示已收到过消息的会话。钉钉需要先在群里收到一条发给机器人的消息。两平台的非配对单聊也需要先收到消息。

配对人的单聊进入对话。群消息和其他人的单聊可触发匹配的例行任务。钉钉群机器人只能接收 @ 它的消息。飞书接收群内全部消息需要额外权限。

**升级说明。** 已连接的应用机器人升级到支持新消息触发的版本后，请重新连接插件账户以加载事件能力。

**自托管回滚。** 回滚到早于群通知功能的版本前，请先运行 `scripts/backup.sh` 备份数据库，并由部署管理员清空 `outcomego_plugin_notification_subscription` 表。旧版部署脚本可能因该表仍有数据而拒绝启动。

## Connected tools

Bots execute connected tools directly. Disconnect or remove an account to stop its use. Provider account scopes determine which operations the service accepts.

## What bots do without asking

By default, bots put outgoing email and Slack messages in an editable draft card in the chat, and nothing goes out until you choose **Send**. Texts sent through Messages on a Mac get a similar card. Other plugin tools run as soon as a bot uses them; the account permissions on the service decide which operations it accepts. Disconnect or remove an account to stop bots from using it.

## Manage a plugin

Open **Marketplace → Manage plugins and skills** and choose the plugin and account.

| Action | What it does |
| --- | --- |
| **Restart / refresh tools** | Reconnects and reloads the plugin's tools |
| **Reauthorize** | Signs in again, for accounts that sign in through the browser |
| **Disconnect** | Stops the connection. The sign-in is kept. |
| **Remove account** | Deletes the account. If it's the plugin's only account, it's reset instead. |
| **Apply reviewed update** | Installs a new version after you review the changes. Plugins that ship with OutcomeGo update on their own when OutcomeGo updates, and their connected accounts reconnect. |
| **Uninstall** | Removes the plugin and all its accounts |

Removing an account in OutcomeGo doesn't revoke access on the service's side. To do that, remove OutcomeGo from the service's security or connected apps settings.

## Add your own tools

From **Marketplace**, open **Manage**:

- **Add custom MCP** connects an MCP server over HTTP, or runs one as a command on the bots' computer.
- **Private skills** lets you write your own [skills](skills.md).
- **Plugin sources** adds catalogs of plugins from other sources.
- **Develop plugins** lets you build and package your own. See [build a plugin](../development/plugins.md).
