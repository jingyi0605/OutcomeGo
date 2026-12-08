---
name: siyuan
description: Read, search, edit blocks, manage daily notes, query attribute views, and upload assets in SiYuan Note. Use when working with the user's SiYuan knowledge base.
---

# SiYuan Note (思源笔记)

Use the `siyuan` MCP tools to inspect, search, author, and organize the user's SiYuan Note knowledge base cleanly and safely.

## 1. Understand the SiYuan Data Model

- **Hierarchy**: `Notebook (box)` → `Document (rootID / hPath / path)` → `Block (id / parentID / rootID)`.
- **Documents are root blocks**: Every document has a `rootID` block (`type = 'd'`), a human-readable `hPath` (e.g. `/Projects/Weekly`), and a storage `path` (e.g. `/20261208120000-xxxxxxx.sy`).
- **Block IDs**: Format is `YYYYMMDDHHmmss-7chars` (e.g. `20261208153000-a1b2c3d`).

## 2. Search First, Read Incrementally

- Locate documents or blocks first using `search_blocks`, `list_docs`, `resolve_doc_path`, or `query_sql`.
- Use `get_doc_markdown` with `offset` and `maxChars` (default `50000`) to paginate long documents without overflowing context. If `truncated: true`, fetch the next slice with `nextOffset`.
- Use `get_child_blocks` (paginated via `limit` and `offset`) and `get_block` when inspecting document structure before editing.

## 3. Prefer Granular Block Edits

- Never overwrite a whole document when a targeted edit is possible: editing at the block level preserves existing block IDs, attributes, and `((block-id))` backlinks.
- Use `update_block` to revise an existing block in place; use `insert_block`, `append_block`, or `prepend_block` to add new content; use `move_block` or `set_block_fold` to reorganize or fold blocks.
- Use `set_block_attrs` to update built-in (`name`, `alias`, `memo`, `bookmark`, `tags`) or `custom-*` attributes (set value to `""` to delete an attribute).

## 4. Daily Notes & Document Creation

- Check existing daily notes read-only with `get_daily_note` before creating or modifying one.
- Use `create_or_append_daily_note` (`position: "append"` or `"prepend"`) to add entries to today's daily note without clobbering existing content.
- When `notebook` is omitted in `create_doc`, `get_daily_note`, or `create_or_append_daily_note`, the configured `SIYUAN_DEFAULT_NOTEBOOK` is used automatically.

## 5. Read-Only SQL (`query_sql`) Tips

- `query_sql` only allows read-only `SELECT` or `WITH ... SELECT` queries (comments, multi-statement `;`, and write/DDL/PRAGMA/ATTACH statements are rejected) and automatically caps rows (`maxRows` ≤ 500).
- Useful SiYuan SQLite tables:
  - `blocks`: `id, parent_id, root_id, box, path, hpath, name, alias, memo, tag, content, markdown, type, subtype, created, updated`
  - `attributes`: `id, name, value, type, block_id, root_id, box`
  - `refs`: `id, def_block_id, def_block_root_id, block_id, root_id, box, content`
- Example:
  `SELECT id, box, hpath, content FROM blocks WHERE type = 'd' ORDER BY updated DESC LIMIT 20`

## 6. Attribute Views / Databases (`*_attribute_view*`)

1. Find the database with `search_attribute_views` (or extract `data-av-id` from a database block via `get_block`).
2. Always call `get_attribute_view` first to inspect exact `columns` (`id` as `keyId`, `type`, `options`) and `rows` (`id` as `itemId`/`rowId`).
3. Add rows with `add_attribute_view_rows` (`mode: "bind_blocks"` to bind existing blocks, or `mode: "detached_rows"` for standalone database rows).
4. Update cells with `set_attribute_view_cells` matching each column's `AVValue` structure (e.g. `{ text: { content: "..." } }`, `{ number: { content: 10, isNotEmpty: true } }`, `{ mSelect: [{ content: "High" }] }`, `{ date: { content: 1733616000000, isNotEmpty: true } }`, `{ checkbox: { checked: true } }`, `{ url: { content: "https://..." } }`, `{ relation: { blockIDs: ["..."] } }`).

## 7. Assets & Media

- Upload files from the Bot Computer (`filePath`) or Base64 (`contentBase64` + `fileName`) up to 25 MB using `upload_asset`.
- Embed the returned relative path from `succMap` in Markdown (for example `![diagram](assets/diagram-20261208-abc1234.png)`).
- Use `list_assets` (`doc`, `doc_images`, `unused`, `stat`) and `rename_asset` to audit or organize attachments.

## 8. Destructive Action Guardrail (Mandatory Confirmation)

- Five tools permanently delete data: `remove_notebook`, `remove_doc`, `delete_block`, `remove_attribute_view_items`, and `remove_unused_asset`.
- Before calling any destructive tool:
  1. Read and verify the exact target ID, title/`hPath`, or content/asset path.
  2. Unless the user has already explicitly authorized deleting that exact target in the current instruction, present the target details and ask for explicit confirmation first.
