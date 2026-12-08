---
name: codex-host
description: Discover CodexHost devices, projects, harnesses, and custom roles; start worktree-isolated delegations, read workspace files, collaborate in Group Chats, and subscribe to live events.
---

# CodexHost Orchestration

Use this skill when delegating coding work to CodexHost across harnesses (Codex, Claude Code, Antigravity, Grok, Pi, OpenCode), inspecting workspace files, or collaborating in CodexHost Group Chats.

## 1. Always Discover Before Delegating

1. Call `host_list`, `host_info`, and `project_list` to verify available hosts, capabilities, and exact absolute workspace paths (`cwd`).
2. Call `harness_list` and `harness_inspect` to discover valid `harnessId`, `model`, and `thinking` IDs before passing them.
3. In Remote Web (login-link) mode, you can also call `role_list` to discover custom Agent Roles (`roleSlug`) configured by the user.

## 2. Starting Delegations (`delegate_start`)

- Provide `task` plus at least one of `harnessId` or `roleSlug`.
- Pass an explicit absolute `cwd` (required in Remote Web mode, with `worktree`, or with a remote `hostId`).
- For code changes on a shared repository, prefer Git worktree isolation by passing `worktree` as a **new Git branch name** (e.g. `worktree: "feat/fix-auth"`, optional `base: "main"`). Never pass a boolean for `worktree`.
- In External Client mode, pass `watch: true` so completion and pending-question events are recorded automatically. In Remote Web mode, events stream automatically without extra watch calls.
- Never block in a polling loop for long tasks. Instead, create a plugin routine trigger subscribing to `{ "type": "plugin", "plugin": "codex-host", "resourceIds": ["<threadId>"] }`, then tell the user the thread is running.

## 3. Reading Workspace Files & Delivering Artifacts

- **Text files inside a thread workspace** (Remote Web mode): use `workspace_files_list` (with `path` or filename `query`) and `workspace_file_read` (1-based line `offset` and `limit`).
- **Binary/final deliverable files**: use `thread_file_read` (`offset`, `limit` up to `1048576` bytes, `revision`) to fetch base64 chunks, decode locally to a file, and attach the real file—never paste raw base64 into chat.

## 4. Multi-Harness Group Chats

- Use `group_list`, `group_read`, and `group_memory_read` freely to inspect ongoing multi-agent discussions and shared room memory.
- Before posting to a Group Chat (`group_post`) or mutating shared room memory (`group_memory_update`), confirm with the user unless they explicitly asked you to post or update.
