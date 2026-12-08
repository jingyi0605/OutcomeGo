# SiYuan Note (思源笔记)

OutcomeGo first-party packaged stdio MCP + Skills plugin for **SiYuan Note**, connecting directly to SiYuan's built-in Kernel HTTP API with zero external runtime dependencies.

## Setup

1. In SiYuan Note, open **Settings → About** and copy your **API Token**.
2. If your OutcomeGo Bot Computer runs inside a Docker container or on another host, enable **Network Serving** in SiYuan Note and provide an address reachable from the Bot Computer (for example a LAN IP, Tailscale address, or HTTPS reverse proxy).
3. Configure account fields:
   - `SIYUAN_BASE_URL` (required): SiYuan Kernel API base URL (e.g. `http://127.0.0.1:6806` or `https://siyuan.example.com`). Embedded credentials (`user:pass@`) and non-HTTP(S) schemes are rejected.
   - `SIYUAN_API_TOKEN` (required, secret): Sent as `Authorization: Token <token>`, never logged or surfaced in error messages.
   - `SIYUAN_DEFAULT_NOTEBOOK` (optional): Default notebook ID fallback when `create_doc`, `get_daily_note`, or `create_or_append_daily_note` omit `notebook`.
4. Run `get_system_info` to verify connectivity and authentication.

## Capabilities (40 MCP Tools)

- **System & Notebooks (6)**: `get_system_info`, `list_notebooks`, `get_notebook_conf`, `create_notebook`, `manage_notebook`, `remove_notebook` (destructive)
- **Documents & Daily Notes (9)**: `list_docs`, `resolve_doc_path`, `get_doc_markdown`, `create_doc`, `rename_doc`, `move_docs`, `remove_doc` (destructive), `get_daily_note`, `create_or_append_daily_note`
- **Block Operations (9)**: `get_block`, `get_child_blocks`, `insert_block`, `append_block`, `prepend_block`, `update_block`, `move_block`, `set_block_fold`, `delete_block` (destructive)
- **Search, Read-Only SQL, Tags, Backlinks & Attributes (6)**: `search_blocks`, `query_sql`, `list_tags`, `get_backlinks`, `get_block_attrs`, `set_block_attrs`
- **Attribute Views / Databases (6)**: `search_attribute_views`, `get_attribute_view`, `add_attribute_view_rows`, `set_attribute_view_cells`, `add_attribute_view_column`, `remove_attribute_view_items` (destructive)
- **Assets & Media (4)**: `upload_asset`, `list_assets`, `rename_asset`, `remove_unused_asset` (destructive)

## Safety & Risk Levels

- **17 `read`** tools (`readOnlyHint: true`): include a read-only SQL guard (`SELECT` / `WITH` only, automatic `LIMIT` capping) and paginated/truncated Markdown & block outputs.
- **18 `write`** tools (`readOnlyHint: false, destructiveHint: false`): never perform implicit permanent deletion.
- **5 `destructive`** tools (`destructiveHint: true`): `remove_notebook`, `remove_doc`, `delete_block`, `remove_attribute_view_items`, `remove_unused_asset`.
