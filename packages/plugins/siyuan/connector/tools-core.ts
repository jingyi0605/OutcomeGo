import { SiYuanError } from "./client";
import { DEFAULT_SQL_MAX_ROWS, guardReadOnlySql, MAX_SQL_MAX_ROWS } from "./sql-guard";
import {
  DESTRUCTIVE_ANNOTATIONS,
  extractBlockIdsFromOperations,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  type SiYuanToolDefinition,
} from "./tools-types";

const DEFAULT_EXPORT_MAX_CHARS = 50_000;
const MAX_EXPORT_MAX_CHARS = 200_000;
const DEFAULT_CHILD_BLOCKS_LIMIT = 200;
const MAX_CHILD_BLOCKS_LIMIT = 500;

const nonEmptyId = (description: string) => ({
  type: "string",
  minLength: 1,
  maxLength: 128,
  description,
});

export const coreTools: SiYuanToolDefinition[] = [
  // =========================================================================
  // 1. System & Notebooks (6 tools)
  // =========================================================================
  {
    name: "get_system_info",
    description:
      "Check connectivity and authentication with the SiYuan Note Kernel API. Returns the SiYuan version, server timestamp, and normalized base URL.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (_args, client, signal) => {
      const baseUrl = client.getConfig().baseUrl;
      const [version, currentTime] = await Promise.all([
        client.postJson<string>("/api/system/version", {}, { signal }),
        client.postJson<number>("/api/system/currentTime", {}, { signal }),
      ]);
      const numericTime = typeof currentTime === "number" ? currentTime : Number(currentTime);
      return {
        version,
        currentTime: numericTime,
        currentTimeIso: Number.isFinite(numericTime) ? new Date(numericTime).toISOString() : null,
        baseUrl,
      };
    },
  },
  {
    name: "list_notebooks",
    description:
      "List all notebooks (boxes) in the SiYuan workspace with their ID, name, icon, sort order, and closed state.",
    inputSchema: {
      type: "object",
      properties: {
        includeClosed: {
          type: "boolean",
          description: "Whether to include closed notebooks. Defaults to true.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const includeClosed = args.includeClosed !== false;
      const data = await client.postJson<{ notebooks?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(
        "/api/notebook/lsNotebooks",
        {},
        { signal }
      );
      const raw = Array.isArray(data) ? data : Array.isArray(data?.notebooks) ? data.notebooks : [];
      const notebooks = includeClosed ? raw : raw.filter((nb) => !nb.closed);
      return { notebooks };
    },
  },
  {
    name: "get_notebook_conf",
    description:
      "Get configuration details for a specific SiYuan notebook, including dailyNoteSavePath, dailyNoteTemplatePath, and sort settings.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Target notebook ID."),
      },
      required: ["notebook"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<Record<string, unknown>>(
        "/api/notebook/getNotebookConf",
        { notebook: args.notebook },
        { signal }
      );
      return {
        box: data?.box ?? args.notebook,
        name: data?.name ?? "",
        conf: data?.conf ?? data ?? {},
      };
    },
  },
  {
    name: "create_notebook",
    description: "Create a new empty notebook in SiYuan Note and return its metadata.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Display name of the new notebook.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<Record<string, unknown>>(
        "/api/notebook/createNotebook",
        { name: args.name },
        { signal }
      );
      return { notebook: data?.notebook ?? data };
    },
  },
  {
    name: "manage_notebook",
    description:
      "Open, close, rename, or update configuration (set_conf) of an existing SiYuan notebook.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Target notebook ID."),
        action: {
          type: "string",
          enum: ["open", "close", "rename", "set_conf"],
          description: "Management action to perform.",
        },
        name: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Required when action is 'rename'.",
        },
        conf: {
          type: "object",
          description: "Notebook configuration object, required when action is 'set_conf'.",
        },
      },
      required: ["notebook", "action"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const notebook = args.notebook as string;
      const action = args.action as "open" | "close" | "rename" | "set_conf";

      if (action === "open") {
        await client.postJson("/api/notebook/openNotebook", { notebook }, { signal });
        return { notebook, action, ok: true };
      }
      if (action === "close") {
        await client.postJson("/api/notebook/closeNotebook", { notebook }, { signal });
        return { notebook, action, ok: true };
      }
      if (action === "rename") {
        if (typeof args.name !== "string" || !args.name.trim()) {
          throw new SiYuanError("VALIDATION_ERROR", "name is required when action is 'rename'.");
        }
        await client.postJson(
          "/api/notebook/renameNotebook",
          { notebook, name: args.name.trim() },
          { signal }
        );
        return { notebook, action, name: args.name.trim(), ok: true };
      }
      if (!args.conf || typeof args.conf !== "object" || Array.isArray(args.conf)) {
        throw new SiYuanError("VALIDATION_ERROR", "conf object is required when action is 'set_conf'.");
      }
      await client.postJson("/api/notebook/setNotebookConf", { notebook, conf: args.conf }, { signal });
      return { notebook, action, conf: args.conf, ok: true };
    },
  },
  {
    name: "remove_notebook",
    description:
      "DESTRUCTIVE: Permanently delete a SiYuan notebook and all documents inside it. Always verify target ID/name and confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("ID of the notebook to permanently remove."),
      },
      required: ["notebook"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson("/api/notebook/removeNotebook", { notebook: args.notebook }, { signal });
      return { notebook: args.notebook, removed: true };
    },
  },

  // =========================================================================
  // 2. Documents & Daily Notes (9 tools)
  // =========================================================================
  {
    name: "list_docs",
    description:
      "List child documents under a notebook root ('/') or a parent storage path (e.g. '/20261208120000-xxxxxxx.sy').",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Notebook ID."),
        path: {
          type: "string",
          description: "Storage path prefix inside the notebook. Defaults to '/'.",
        },
        sort: {
          type: "integer",
          description: "Optional SiYuan sort mode number.",
        },
        maxListCount: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Maximum number of documents to return (1-500). Defaults to 100.",
        },
      },
      required: ["notebook"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const maxListCount = args.maxListCount ?? 100;
      const path = args.path ?? "/";
      const data = await client.postJson<{
        box?: string;
        path?: string;
        files?: Array<Record<string, unknown>>;
      }>(
        "/api/filetree/listDocsByPath",
        {
          notebook: args.notebook,
          path,
          ...(args.sort !== undefined ? { sort: args.sort } : {}),
          maxListCount,
        },
        { signal }
      );
      return {
        box: data?.box ?? args.notebook,
        path: data?.path ?? path,
        files: Array.isArray(data?.files) ? data.files : [],
      };
    },
  },
  {
    name: "resolve_doc_path",
    description:
      "Convert between a document/block ID and its human-readable path (hPath) / storage path. Provide either 'id' OR ('hPath' with optional 'notebook').",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Block or document ID to resolve to hPath and storage path."),
        notebook: nonEmptyId("Notebook ID when resolving hPath (falls back to SIYUAN_DEFAULT_NOTEBOOK)."),
        hPath: {
          type: "string",
          minLength: 1,
          description: "Human-readable path (e.g. '/Projects/Weekly Report') to resolve to document IDs.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const hasId = typeof args.id === "string" && args.id.trim().length > 0;
      const hasHPath = typeof args.hPath === "string" && args.hPath.trim().length > 0;
      if (hasId === hasHPath) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "Provide either 'id' OR 'hPath' (not both and not neither)."
        );
      }
      if (hasId) {
        const id = args.id.trim();
        const [hPath, pathData] = await Promise.all([
          client.postJson<string>("/api/filetree/getHPathByID", { id }, { signal }),
          client.postJson<Record<string, unknown> | string>("/api/filetree/getPathByID", { id }, { signal }),
        ]);
        const path =
          typeof pathData === "string"
            ? pathData
            : typeof pathData?.path === "string"
              ? pathData.path
              : "";
        const notebook =
          pathData && typeof pathData === "object" && typeof pathData.notebook === "string"
            ? pathData.notebook
            : undefined;
        return { id, hPath, path, ...(notebook ? { notebook } : {}) };
      }

      const notebook = client.resolveNotebook(args.notebook);
      const hPath = args.hPath.trim();
      const ids = await client.postJson<string[]>(
        "/api/filetree/getIDsByHPath",
        { notebook, path: hPath },
        { signal }
      );
      return {
        notebook,
        hPath,
        ids: Array.isArray(ids) ? ids : [],
      };
    },
  },
  {
    name: "get_doc_markdown",
    description:
      "Export a SiYuan document as Markdown with pagination/chunking (offset and maxChars) to prevent context overflow.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Document root block ID."),
        offset: {
          type: "integer",
          minimum: 0,
          description: "Character offset to start reading from. Defaults to 0.",
        },
        maxChars: {
          type: "integer",
          minimum: 1,
          maximum: MAX_EXPORT_MAX_CHARS,
          description: `Maximum characters to return (1-${MAX_EXPORT_MAX_CHARS}). Defaults to ${DEFAULT_EXPORT_MAX_CHARS}.`,
        },
        refMode: {
          type: "integer",
          description: "Optional SiYuan export refMode.",
        },
        embedMode: {
          type: "integer",
          description: "Optional SiYuan export embedMode.",
        },
        yfm: {
          type: "boolean",
          description: "Whether to include YAML frontmatter.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const offset = args.offset ?? 0;
      const maxChars = args.maxChars ?? DEFAULT_EXPORT_MAX_CHARS;
      const data = await client.postJson<{ hPath?: string; content?: string }>(
        "/api/export/exportMdContent",
        {
          id: args.id,
          ...(args.refMode !== undefined ? { refMode: args.refMode } : {}),
          ...(args.embedMode !== undefined ? { embedMode: args.embedMode } : {}),
          ...(args.yfm !== undefined ? { yfm: args.yfm } : {}),
        },
        { signal }
      );
      const fullContent = typeof data?.content === "string" ? data.content : "";
      const totalChars = fullContent.length;
      const slice = fullContent.slice(offset, offset + maxChars);
      const truncated = offset + slice.length < totalChars;
      return {
        id: args.id,
        hPath: data?.hPath ?? "",
        content: slice,
        totalChars,
        offset,
        truncated,
        ...(truncated ? { nextOffset: offset + slice.length } : {}),
      };
    },
  },
  {
    name: "create_doc",
    description:
      "Create a new SiYuan document at a human-readable path (e.g. '/Projects/Plan') with initial Markdown and optional tags. Falls back to SIYUAN_DEFAULT_NOTEBOOK if notebook is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Target notebook ID (optional if SIYUAN_DEFAULT_NOTEBOOK is set)."),
        path: {
          type: "string",
          minLength: 1,
          description: "Human-readable document path, e.g. '/Projects/Weekly Summary'.",
        },
        markdown: {
          type: "string",
          description: "Initial Markdown body. Defaults to empty string.",
        },
        tags: {
          type: "array",
          items: { type: "string", minLength: 1 },
          maxItems: 50,
          description: "Optional tags to set on the created document.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const notebook = client.resolveNotebook(args.notebook);
      const id = await client.postJson<string>(
        "/api/filetree/createDocWithMd",
        {
          notebook,
          path: args.path,
          markdown: args.markdown ?? "",
        },
        { signal }
      );
      const tags = Array.isArray(args.tags) ? (args.tags as string[]).map((t) => t.trim()).filter(Boolean) : [];
      if (tags.length > 0 && typeof id === "string" && id) {
        await client.postJson(
          "/api/attr/setBlockAttrs",
          { id, attrs: { tags: tags.join(",") } },
          { signal }
        );
      }
      return {
        id,
        notebook,
        path: args.path,
        ...(tags.length > 0 ? { tags } : {}),
      };
    },
  },
  {
    name: "rename_doc",
    description: "Rename an existing SiYuan document by its ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Document ID."),
        title: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description: "New document title.",
        },
      },
      required: ["id", "title"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson(
        "/api/filetree/renameDocByID",
        { id: args.id, title: args.title },
        { signal }
      );
      return { id: args.id, title: args.title, renamed: true };
    },
  },
  {
    name: "move_docs",
    description:
      "Move 1-100 SiYuan documents into a target parent document ID or target notebook ID.",
    inputSchema: {
      type: "object",
      properties: {
        fromIds: {
          type: "array",
          items: nonEmptyId("Source document ID."),
          minItems: 1,
          maxItems: 100,
          description: "Document IDs to move.",
        },
        toId: nonEmptyId("Target parent document ID or target notebook ID."),
      },
      required: ["fromIds", "toId"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson(
        "/api/filetree/moveDocsByID",
        { fromIDs: args.fromIds, toID: args.toId },
        { signal }
      );
      return { fromIds: args.fromIds, toId: args.toId, moved: true };
    },
  },
  {
    name: "remove_doc",
    description:
      "DESTRUCTIVE: Permanently delete a SiYuan document and its child documents by ID. Always verify target title/path and confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("ID of the document to permanently remove."),
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson("/api/filetree/removeDocByID", { id: args.id }, { signal });
      return { id: args.id, removed: true };
    },
  },
  {
    name: "get_daily_note",
    description:
      "Read-only check of daily note status for today or a specified YYYY-MM-DD date. Does not create a new daily note.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Notebook ID (optional if SIYUAN_DEFAULT_NOTEBOOK is set)."),
        date: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "Optional date in YYYY-MM-DD format. Defaults to today.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const notebook = client.resolveNotebook(args.notebook);
      try {
        const data = await client.postJson<Record<string, unknown>>(
          "/api/filetree/getDailyNoteInfo",
          {
            notebook,
            ...(args.date ? { date: args.date } : {}),
          },
          { signal }
        );
        return {
          notebook,
          ...(args.date ? { date: args.date } : {}),
          id: typeof data?.id === "string" ? data.id : "",
          hPath: typeof data?.hPath === "string" ? data.hPath : "",
          title: typeof data?.title === "string" ? data.title : "",
          existed: Boolean(data?.existed ?? data?.id),
        };
      } catch (error) {
        if (error instanceof SiYuanError && error.status === 404) {
          throw new SiYuanError(
            "SIYUAN_API_ERROR",
            "SiYuan endpoint /api/filetree/getDailyNoteInfo returned 404. Upgrade SiYuan Note to 3.x or use create_or_append_daily_note / query_sql.",
            404,
            error.apiCode,
            error.endpoint
          );
        }
        throw error;
      }
    },
  },
  {
    name: "create_or_append_daily_note",
    description:
      "Get or create today's daily note in a notebook, and optionally append or prepend Markdown content to it.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: nonEmptyId("Notebook ID (optional if SIYUAN_DEFAULT_NOTEBOOK is set)."),
        markdown: {
          type: "string",
          description: "Optional Markdown content to append or prepend after ensuring the daily note exists.",
        },
        position: {
          type: "string",
          enum: ["append", "prepend"],
          description: "Where to insert markdown inside the daily note. Defaults to 'append'.",
        },
      },
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const notebook = client.resolveNotebook(args.notebook);
      const created = await client.postJson<{ id?: string } | string>(
        "/api/filetree/createDailyNote",
        { notebook },
        { signal }
      );
      const docId = typeof created === "string" ? created : created?.id ?? "";
      if (!docId) {
        throw new SiYuanError(
          "SIYUAN_API_ERROR",
          "SiYuan /api/filetree/createDailyNote did not return a daily note document ID."
        );
      }

      const markdown = typeof args.markdown === "string" ? args.markdown : "";
      if (!markdown) {
        return { id: docId, notebook, appended: false };
      }

      const position = args.position === "prepend" ? "prepend" : "append";
      const endpoint = position === "prepend" ? "/api/block/prependBlock" : "/api/block/appendBlock";
      const operations = await client.postJson(
        endpoint,
        {
          dataType: "markdown",
          data: markdown,
          parentID: docId,
        },
        { signal }
      );
      return {
        id: docId,
        notebook,
        appended: true,
        blockIds: extractBlockIdsFromOperations(operations),
      };
    },
  },

  // =========================================================================
  // 3. Block Operations (9 tools)
  // =========================================================================
  {
    name: "get_block",
    description:
      "Read a single SiYuan block's Kramdown source and structural metadata (rootID, rootTitle, box, path, hPath).",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Target block ID."),
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const [kramdownRes, infoRes] = await Promise.all([
        client.postJson<{ id?: string; kramdown?: string }>(
          "/api/block/getBlockKramdown",
          { id: args.id },
          { signal }
        ),
        client.postJson<Record<string, unknown>>(
          "/api/block/getBlockInfo",
          { id: args.id },
          { signal }
        ),
      ]);
      return {
        id: kramdownRes?.id ?? args.id,
        kramdown: kramdownRes?.kramdown ?? "",
        info: infoRes ?? {},
      };
    },
  },
  {
    name: "get_child_blocks",
    description:
      "List direct child blocks under a parent block or document ID with offset/limit pagination.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Parent block or document ID."),
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_CHILD_BLOCKS_LIMIT,
          description: `Maximum child blocks to return (1-${MAX_CHILD_BLOCKS_LIMIT}). Defaults to ${DEFAULT_CHILD_BLOCKS_LIMIT}.`,
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Zero-based offset into the child block list. Defaults to 0.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const limit = args.limit ?? DEFAULT_CHILD_BLOCKS_LIMIT;
      const offset = args.offset ?? 0;
      const data = await client.postJson<Array<Record<string, unknown>>>(
        "/api/block/getChildBlocks",
        { id: args.id },
        { signal }
      );
      const all = Array.isArray(data) ? data : [];
      const blocks = all.slice(offset, offset + limit);
      return {
        id: args.id,
        total: all.length,
        offset,
        truncated: offset + blocks.length < all.length,
        blocks,
      };
    },
  },
  {
    name: "insert_block",
    description:
      "Insert a new block relative to at least one anchor (parentId, previousId, or nextId). Supports markdown or dom dataType.",
    inputSchema: {
      type: "object",
      properties: {
        data: {
          type: "string",
          minLength: 1,
          description: "Block content in Markdown or SiYuan DOM format.",
        },
        dataType: {
          type: "string",
          enum: ["markdown", "dom"],
          description: "Content format. Defaults to 'markdown'.",
        },
        parentId: nonEmptyId("Parent block or document ID."),
        previousId: nonEmptyId("Insert immediately after this sibling block ID."),
        nextId: nonEmptyId("Insert immediately before this sibling block ID."),
      },
      required: ["data"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (!args.parentId && !args.previousId && !args.nextId) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "insert_block requires at least one of parentId, previousId, or nextId."
        );
      }
      const operations = await client.postJson(
        "/api/block/insertBlock",
        {
          dataType: args.dataType ?? "markdown",
          data: args.data,
          ...(args.parentId ? { parentID: args.parentId } : {}),
          ...(args.previousId ? { previousID: args.previousId } : {}),
          ...(args.nextId ? { nextID: args.nextId } : {}),
        },
        { signal }
      );
      return {
        operations,
        blockIds: extractBlockIdsFromOperations(operations),
      };
    },
  },
  {
    name: "append_block",
    description: "Append a new child block at the end of a parent block or document.",
    inputSchema: {
      type: "object",
      properties: {
        parentId: nonEmptyId("Parent block or document ID."),
        data: {
          type: "string",
          minLength: 1,
          description: "Block content in Markdown or SiYuan DOM format.",
        },
        dataType: {
          type: "string",
          enum: ["markdown", "dom"],
          description: "Content format. Defaults to 'markdown'.",
        },
      },
      required: ["parentId", "data"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const operations = await client.postJson(
        "/api/block/appendBlock",
        {
          dataType: args.dataType ?? "markdown",
          data: args.data,
          parentID: args.parentId,
        },
        { signal }
      );
      return {
        operations,
        blockIds: extractBlockIdsFromOperations(operations),
      };
    },
  },
  {
    name: "prepend_block",
    description: "Prepend a new child block at the beginning of a parent block or document.",
    inputSchema: {
      type: "object",
      properties: {
        parentId: nonEmptyId("Parent block or document ID."),
        data: {
          type: "string",
          minLength: 1,
          description: "Block content in Markdown or SiYuan DOM format.",
        },
        dataType: {
          type: "string",
          enum: ["markdown", "dom"],
          description: "Content format. Defaults to 'markdown'.",
        },
      },
      required: ["parentId", "data"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const operations = await client.postJson(
        "/api/block/prependBlock",
        {
          dataType: args.dataType ?? "markdown",
          data: args.data,
          parentID: args.parentId,
        },
        { signal }
      );
      return {
        operations,
        blockIds: extractBlockIdsFromOperations(operations),
      };
    },
  },
  {
    name: "update_block",
    description:
      "Update an existing block in place by ID, preserving block ID, backlinks, and attributes.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Target block ID."),
        data: {
          type: "string",
          minLength: 1,
          description: "Replacement block content in Markdown or SiYuan DOM format.",
        },
        dataType: {
          type: "string",
          enum: ["markdown", "dom"],
          description: "Content format. Defaults to 'markdown'.",
        },
      },
      required: ["id", "data"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const operations = await client.postJson(
        "/api/block/updateBlock",
        {
          id: args.id,
          dataType: args.dataType ?? "markdown",
          data: args.data,
        },
        { signal }
      );
      return { id: args.id, operations };
    },
  },
  {
    name: "move_block",
    description:
      "Move an existing block to a new parentId and/or after a previousId sibling block.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Block ID to move."),
        parentId: nonEmptyId("Destination parent block or document ID."),
        previousId: nonEmptyId("Destination preceding sibling block ID."),
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (!args.parentId && !args.previousId) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "move_block requires at least one of parentId or previousId."
        );
      }
      await client.postJson(
        "/api/block/moveBlock",
        {
          id: args.id,
          ...(args.parentId ? { parentID: args.parentId } : {}),
          ...(args.previousId ? { previousID: args.previousId } : {}),
        },
        { signal }
      );
      return { id: args.id, moved: true };
    },
  },
  {
    name: "set_block_fold",
    description: "Fold or unfold a heading, list item, or super block by ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Target block ID."),
        folded: {
          type: "boolean",
          description: "true to fold, false to unfold.",
        },
      },
      required: ["id", "folded"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const endpoint = args.folded ? "/api/block/foldBlock" : "/api/block/unfoldBlock";
      await client.postJson(endpoint, { id: args.id }, { signal });
      return { id: args.id, folded: Boolean(args.folded) };
    },
  },
  {
    name: "delete_block",
    description:
      "DESTRUCTIVE: Permanently delete a block (and its child blocks) by ID. Always inspect the block and confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("ID of the block to permanently delete."),
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson("/api/block/deleteBlock", { id: args.id }, { signal });
      return { id: args.id, deleted: true };
    },
  },

  // =========================================================================
  // 4. Search, Read-Only SQL, Tags, Backlinks & Attributes (6 tools)
  // =========================================================================
  {
    name: "search_blocks",
    description:
      "Full-text search across SiYuan blocks. Supports filtering by notebook, paths, block types, and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          description: "Search query string.",
        },
        notebook: nonEmptyId("Optional notebook ID to scope search."),
        paths: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "Optional SiYuan search path filters (e.g. ['/20261208-boxid']).",
        },
        types: {
          type: "object",
          description: "Optional SiYuan block type filter flags (e.g. { document: true, heading: true }).",
        },
        page: {
          type: "integer",
          minimum: 1,
          description: "1-based page number. Defaults to 1.",
        },
        pageSize: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Results per page (1-100). Defaults to 20.",
        },
        orderBy: {
          type: "integer",
          description: "Optional SiYuan search orderBy code (0=type, 1=created asc, 2=created desc, 3=updated asc, 4=updated desc, 7=relevance).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const page = args.page ?? 1;
      const pageSize = args.pageSize ?? 20;
      const paths = Array.isArray(args.paths)
        ? args.paths
        : typeof args.notebook === "string" && args.notebook.trim()
          ? [args.notebook.trim().startsWith("/") ? args.notebook.trim() : `/${args.notebook.trim()}`]
          : [];
      const defaultTypes = {
        document: true,
        heading: true,
        paragraph: true,
        list: true,
        listItem: true,
        codeBlock: true,
        mathBlock: true,
        table: true,
        blockquote: true,
        superBlock: true,
        htmlBlock: true,
        embedBlock: true,
      };
      const data = await client.postJson<{
        blocks?: unknown[];
        matchedBlockCount?: number;
        matchedRootCount?: number;
        pageCount?: number;
      }>(
        "/api/search/fullTextSearchBlock",
        {
          query: args.query,
          method: 0,
          types: args.types ?? defaultTypes,
          paths,
          groupBy: 0,
          orderBy: args.orderBy ?? 0,
          page,
          pageSize,
        },
        { signal }
      );
      return {
        blocks: Array.isArray(data?.blocks) ? data.blocks : [],
        matchedBlockCount: data?.matchedBlockCount ?? 0,
        matchedRootCount: data?.matchedRootCount ?? 0,
        pageCount: data?.pageCount ?? 0,
        page,
      };
    },
  },
  {
    name: "query_sql",
    description:
      "Execute a strictly read-only SQL query (SELECT or WITH only) against SiYuan's SQLite index (e.g. blocks, attributes, refs). Automatically enforces a LIMIT cap.",
    inputSchema: {
      type: "object",
      properties: {
        stmt: {
          type: "string",
          minLength: 1,
          description: "Read-only SELECT or WITH SQL statement.",
        },
        maxRows: {
          type: "integer",
          minimum: 1,
          maximum: MAX_SQL_MAX_ROWS,
          description: `Maximum rows to return (1-${MAX_SQL_MAX_ROWS}). Defaults to ${DEFAULT_SQL_MAX_ROWS}.`,
        },
      },
      required: ["stmt"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const maxRows = args.maxRows ?? DEFAULT_SQL_MAX_ROWS;
      const executedStmt = guardReadOnlySql(args.stmt, maxRows);
      const data = await client.postJson<Array<Record<string, unknown>>>(
        "/api/query/sql",
        { stmt: executedStmt },
        { signal }
      );
      const rows = Array.isArray(data) ? data : [];
      const bounded = rows.slice(0, maxRows);
      return {
        rows: bounded,
        rowCount: bounded.length,
        truncated: rows.length >= maxRows,
        executedStmt,
      };
    },
  },
  {
    name: "list_tags",
    description: "List tags used in the SiYuan workspace, optionally filtered by keyword.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: {
          type: "string",
          description: "Optional keyword filter.",
        },
        sort: {
          type: "integer",
          description: "Optional SiYuan tag sort mode.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<unknown[]>(
        "/api/tag/getTag",
        {
          ...(args.keyword !== undefined ? { keyword: args.keyword } : {}),
          ...(args.sort !== undefined ? { sort: args.sort } : {}),
        },
        { signal }
      );
      return { tags: Array.isArray(data) ? data : [] };
    },
  },
  {
    name: "get_backlinks",
    description:
      "Retrieve backlinks and unlinked mentions pointing to a specific SiYuan block or document ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Target block or document ID."),
        keyword: { type: "string", description: "Optional filter keyword for backlinks." },
        mentionKeyword: { type: "string", description: "Optional filter keyword for mentions." },
        sort: { type: "string", description: "Optional backlink sort mode." },
        mentionSort: { type: "string", description: "Optional mention sort mode." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<{
        box?: string;
        backlinks?: unknown[];
        backmentions?: unknown[];
        linkRefsCount?: number;
        linkMentionsCount?: number;
      }>(
        "/api/ref/getBacklink2",
        {
          id: args.id,
          k: args.keyword ?? "",
          mk: args.mentionKeyword ?? "",
          sort: args.sort ?? "3",
          mSort: args.mentionSort ?? "3",
        },
        { signal }
      );
      return {
        box: data?.box ?? "",
        backlinks: Array.isArray(data?.backlinks) ? data.backlinks : [],
        backmentions: Array.isArray(data?.backmentions) ? data.backmentions : [],
        linkRefsCount: data?.linkRefsCount ?? 0,
        linkMentionsCount: data?.linkMentionsCount ?? 0,
      };
    },
  },
  {
    name: "get_block_attrs",
    description:
      "Get all built-in (name, alias, memo, bookmark, tags) and custom-* attributes of a block or document.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Block or document ID."),
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<Record<string, string>>(
        "/api/attr/getBlockAttrs",
        { id: args.id },
        { signal }
      );
      return { id: args.id, attrs: data ?? {} };
    },
  },
  {
    name: "set_block_attrs",
    description:
      "Set built-in (name, alias, memo, bookmark, tags) or custom-* attributes on a block/document. Set an attribute value to '' (empty string) to delete it.",
    inputSchema: {
      type: "object",
      properties: {
        id: nonEmptyId("Block or document ID."),
        attrs: {
          type: "object",
          additionalProperties: { type: "string" },
          minProperties: 1,
          description: "Key-value map of attributes to set. Use '' to delete an attribute.",
        },
      },
      required: ["id", "attrs"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const attrs = args.attrs as Record<string, string>;
      if (!attrs || typeof attrs !== "object" || Array.isArray(attrs) || Object.keys(attrs).length === 0) {
        throw new SiYuanError("VALIDATION_ERROR", "attrs must be a non-empty string map.");
      }
      await client.postJson("/api/attr/setBlockAttrs", { id: args.id, attrs }, { signal });
      return { id: args.id, attrs, updated: true };
    },
  },
];
