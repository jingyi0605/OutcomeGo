---
name: codex-host-threads
description: Inspect CodexHost threads and turn ranges, steer or interrupt active runs, queue mailbox follow-ups, answer pending questions, read workspace files, and cancel runs.
---

# CodexHost Thread Inspection & Control

Use this skill to inspect, follow up on, answer questions in, or cancel existing CodexHost threads.

## 1. Finding & Reading Threads

- Call `thread_list` (filter by `cwd`, `cwdPrefix`, `parent`, `client`, or `ref`; `limit` up to 100; `sort` e.g. `recency-desc`).
- Call `thread_read` with `view: "result"` to inspect current `status`, summary, and `pendingQuestions`.
- Call `thread_read` with `view: "messages"` to read turn history. Use inclusive 1-based `from` and `to` turn numbers (at most 50 turns per call; do not pass unknown keys such as `cursor` or `limit`).
- Use `thread_wait` (at most `60000` ms) only for short waits; for longer runs, rely on plugin event subscriptions instead of repeated polling.

## 2. Following Up (`thread_send`)

Choose at most one delivery mode (never combine `steer`, `interrupt`, and `mailbox`):
- **Normal follow-up** (omit flags): starts a new turn on an idle thread (returns `THREAD_BUSY` if active).
- **`steer: true`**: adjusts an active turn mid-flight (or starts a new turn if idle).
- **`interrupt: true`**: cancels the active turn first, then sends the new message.
- **`mailbox: true`**: queues a message for a busy thread to be delivered once free.

## 3. Answering Pending Questions & Cancelling

- When `thread_read(view="result")` returns `pendingQuestions`, summarize the question and choices to the user and confirm before calling `thread_answer(thread, interactionId, result)`.
- `thread_cancel` is destructive to the active turn—confirm with the user before cancelling unless explicitly instructed.
- For External Client watch diagnostics or debugging, `thread_watch`, `thread_unwatch`, `thread_watches`, `events_poll`, and `thread_export` are available when needed.
