# CodexHost Plugin for OutcomeGo

Packaged stdio MCP plugin (`codex-host`, v0.3.0) connecting OutcomeGo Bots and Activity tracking to [BytePioneer-AI/codex-host](https://github.com/BytePioneer-AI/codex-host) with **zero upstream changes**.

## Quick Setup (2 Fields)

1. In CodexHost, open **Settings -> Remote Access -> Share this device** (Official Encrypted Relay, Self-Hosted Relay, Same Wi-Fi, or Tailscale) and click **Copy login link**.
2. Paste the link into **CodexHost login link** (`CODEXHOST_LOGIN_LINK`, required) in OutcomeGo plugin settings.
3. Optionally list paths to hide from Activity tracking in **Excluded workspaces** (`EXCLUDED_WORKSPACES`).
4. Save and connect — the connector verifies live reachability and token validity before entering `Ready` state.

> Advanced: To use legacy External Client mode (`codexhost client add <name>`), paste `http://<host>:4398/#token=chc_...` directly into `CODEXHOST_LOGIN_LINK`; the connector automatically detects the `chc_` prefix.

## Capabilities (26 Bot Tools + Live Events + Activity Tracking)

- **Host, Project & Harness Discovery**: `host_list`, `host_info`, `project_list`, `harness_list`, `harness_inspect`, `role_list`
- **Delegation & Thread Control**: `delegate_start` (`harnessId` / `roleSlug`, `worktree` branch name, `base`, `refs`), `thread_list`, `thread_read` (`from`/`to` turn ranges), `thread_wait`, `thread_send` (`steer`/`interrupt`/`mailbox`), `thread_answer`, `thread_cancel`, `thread_file_read`, `thread_export`
- **Workspace File Access (Remote Web Mode)**: `workspace_files_list`, `workspace_file_read`
- **Multi-Harness Group Chat**: `group_list`, `group_read`, `group_post`, `group_memory_read`, `group_memory_update`
- **Live Event Streaming & Activity View**: Long-poll event wakeup (`/api/ch/v1/events` NDJSON or `/v1/events/poll`) and full OutcomeGo Activity / "Needs You" question sync.
- **Harness Logos**: With a login link, session badges show the logos CodexHost reports (`codexhost/harness/plugins/list`), including custom Harness plugins. The official `codex` harness, the External Client mode and the mobile apps use OutcomeGo's built-in icons.
