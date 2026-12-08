import { randomBytes } from "node:crypto";
import { SiYuanError } from "./client";
import {
  DESTRUCTIVE_ANNOTATIONS,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  type SiYuanToolDefinition,
} from "./tools-types";

const AV_KEY_TYPES = [
  "text",
  "number",
  "date",
  "select",
  "mSelect",
  "url",
  "email",
  "phone",
  "checkbox",
  "mAsset",
  "relation",
  "rollup",
  "template",
] as const;

const nonEmptyId = (description: string) => ({
  type: "string",
  minLength: 1,
  maxLength: 128,
  description,
});

/** Generates a SiYuan-compatible ID: `YYYYMMDDHHmmss-xxxxxxx` (7 lowercase alphanumeric chars). */
export function generateSiYuanId(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(7);
  let suffix = "";
  for (let i = 0; i < 7; i += 1) {
    suffix += alphabet[bytes[i]! % alphabet.length]!;
  }
  return `${stamp}-${suffix}`;
}

function normalizeCellValue(rawCell: Record<string, unknown>): Record<string, unknown> {
  const value = (rawCell.value && typeof rawCell.value === "object"
    ? rawCell.value
    : rawCell) as Record<string, unknown>;
  const keyId =
    (typeof value.keyID === "string" && value.keyID) ||
    (typeof rawCell.keyID === "string" && rawCell.keyID) ||
    "";
  const type = typeof value.type === "string" ? value.type : undefined;
  return {
    ...(keyId ? { keyId } : {}),
    ...(typeof value.id === "string" ? { valueId: value.id } : {}),
    ...(typeof value.blockID === "string" ? { blockId: value.blockID } : {}),
    ...(type ? { type } : {}),
    value,
  };
}

export const avTools: SiYuanToolDefinition[] = [
  {
    name: "search_attribute_views",
    description:
      "Search SiYuan Attribute View databases (avID) by keyword. Leave keyword empty to list available attribute views.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: {
          type: "string",
          description: "Optional search keyword. Defaults to ''.",
        },
        avId: nonEmptyId("Optional attribute view ID to exclude from results."),
      },
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<{ results?: unknown[] } | unknown[]>(
        "/api/av/searchAttributeView",
        {
          keyword: args.keyword ?? "",
          ...(args.avId ? { avID: args.avId } : {}),
        },
        { signal }
      );
      const results = Array.isArray(data)
        ? data
        : Array.isArray(data?.results)
          ? data.results
          : [];
      return { results };
    },
  },
  {
    name: "get_attribute_view",
    description:
      "Read an Attribute View database schema (columns, types, select options, views) and paginated rendered rows.",
    inputSchema: {
      type: "object",
      properties: {
        avId: nonEmptyId("Attribute View ID (avID)."),
        blockId: nonEmptyId("Optional database block ID containing this attribute view."),
        viewId: nonEmptyId("Optional specific view ID to render."),
        query: {
          type: "string",
          description: "Optional filter query string.",
        },
        page: {
          type: "integer",
          minimum: 1,
          description: "1-based page number. Defaults to 1.",
        },
        pageSize: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Rows per page (1-200). Defaults to 50.",
        },
      },
      required: ["avId"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const page = args.page ?? 1;
      const pageSize = args.pageSize ?? 50;
      const [avRes, renderRes] = await Promise.all([
        client.postJson<Record<string, unknown>>(
          "/api/av/getAttributeView",
          { id: args.avId },
          { signal }
        ),
        client.postJson<Record<string, unknown>>(
          "/api/av/renderAttributeView",
          {
            id: args.avId,
            ...(args.blockId ? { blockID: args.blockId } : {}),
            ...(args.viewId ? { viewID: args.viewId } : {}),
            ...(args.query !== undefined ? { query: args.query } : {}),
            page,
            pageSize,
          },
          { signal }
        ),
      ]);

      const avObj =
        avRes?.av && typeof avRes.av === "object" ? (avRes.av as Record<string, unknown>) : avRes ?? {};
      const viewObj =
        renderRes?.view && typeof renderRes.view === "object"
          ? (renderRes.view as Record<string, unknown>)
          : renderRes ?? {};

      const rawViews = Array.isArray(renderRes?.views)
        ? renderRes.views
        : Array.isArray(avObj?.views)
          ? avObj.views
          : [];

      const rawColumns = Array.isArray(viewObj?.columns)
        ? viewObj.columns
        : Array.isArray(renderRes?.columns)
          ? renderRes.columns
          : Array.isArray(avObj?.keyValues)
            ? (avObj.keyValues as Array<Record<string, unknown>>)
                .map((kv) => kv?.key)
                .filter(Boolean)
            : [];

      const columns = (rawColumns as Array<Record<string, unknown>>).map((col) => ({
        id: col.id,
        name: col.name,
        type: col.type,
        ...(col.options !== undefined ? { options: col.options } : {}),
        ...(col.relation !== undefined ? { relation: col.relation } : {}),
        ...(col.rollup !== undefined ? { rollup: col.rollup } : {}),
      }));

      const rawRows = Array.isArray(viewObj?.rows)
        ? viewObj.rows
        : Array.isArray(renderRes?.rows)
          ? renderRes.rows
          : [];

      const rows = (rawRows as Array<Record<string, unknown>>).map((row) => ({
        id: row.id,
        ...(typeof row.blockID === "string" ? { blockId: row.blockID } : {}),
        cells: Array.isArray(row.cells)
          ? (row.cells as Array<Record<string, unknown>>).map(normalizeCellValue)
          : [],
      }));

      const total =
        typeof viewObj?.rowCount === "number"
          ? viewObj.rowCount
          : typeof renderRes?.rowCount === "number"
            ? renderRes.rowCount
            : rows.length;

      return {
        avId: (typeof renderRes?.id === "string" && renderRes.id) || (typeof avObj?.id === "string" && avObj.id) || args.avId,
        name: (typeof renderRes?.name === "string" && renderRes.name) || (typeof avObj?.name === "string" && avObj.name) || "",
        viewId:
          (typeof renderRes?.viewID === "string" && renderRes.viewID) ||
          (typeof viewObj?.id === "string" && viewObj.id) ||
          args.viewId ||
          "",
        views: rawViews,
        columns,
        rows,
        page,
        pageSize,
        total,
      };
    },
  },
  {
    name: "add_attribute_view_rows",
    description:
      "Add rows to an Attribute View database either by binding existing SiYuan blocks (mode='bind_blocks' with srcs) or appending detached rows with initial values (mode='detached_rows' with rowsValues).",
    inputSchema: {
      type: "object",
      properties: {
        avId: nonEmptyId("Attribute View ID (avID)."),
        mode: {
          type: "string",
          enum: ["bind_blocks", "detached_rows"],
          description: "Whether to bind existing blocks or create detached rows with initial cell values.",
        },
        blockId: nonEmptyId("Optional database block ID."),
        viewId: nonEmptyId("Optional view ID (used in detached_rows mode)."),
        srcs: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description: "Required for mode='bind_blocks'. Items: { id, isDetached?, content? }.",
          items: {
            type: "object",
            properties: {
              id: nonEmptyId("Block ID (or new row ID if isDetached is true)."),
              isDetached: { type: "boolean" },
              content: { type: "string" },
            },
            required: ["id"],
            additionalProperties: false,
          },
        },
        rowsValues: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description:
            "Required for mode='detached_rows'. Array of rows, each row an array of SiYuan AVValue objects (each containing keyID and typed field such as text/number/mSelect/date/checkbox).",
          items: {
            type: "array",
            items: { type: "object" },
          },
        },
      },
      required: ["avId", "mode"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const mode = args.mode as "bind_blocks" | "detached_rows";
      if (mode === "bind_blocks") {
        if (!Array.isArray(args.srcs) || args.srcs.length === 0) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            "srcs (non-empty array) is required when mode is 'bind_blocks'."
          );
        }
        const result = await client.postJson(
          "/api/av/addAttributeViewBlocks",
          {
            avID: args.avId,
            ...(args.blockId ? { blockID: args.blockId } : {}),
            srcs: args.srcs,
          },
          { signal }
        );
        return { avId: args.avId, mode, result };
      }

      if (!Array.isArray(args.rowsValues) || args.rowsValues.length === 0) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "rowsValues (non-empty 2D array) is required when mode is 'detached_rows'."
        );
      }
      const result = await client.postJson(
        "/api/av/appendAttributeViewDetachedBlocksWithValues",
        {
          avID: args.avId,
          ...(args.blockId ? { blockID: args.blockId } : {}),
          ...(args.viewId ? { viewID: args.viewId } : {}),
          blocksValues: args.rowsValues,
        },
        { signal }
      );
      return { avId: args.avId, mode, result };
    },
  },
  {
    name: "set_attribute_view_cells",
    description:
      "Update 1-100 Attribute View cell values. Example value payloads: { text: { content: 'Done' } }, { number: { content: 42, isNotEmpty: true } }, { mSelect: [{ content: 'High' }] }, { date: { content: 1733616000000, isNotEmpty: true } }, { checkbox: { checked: true } }, { url: { content: 'https://...' } }, { email: { content: 'a@b.com' } }, { phone: { content: '+1...' } }, { relation: { blockIDs: ['...'] } }.",
    inputSchema: {
      type: "object",
      properties: {
        avId: nonEmptyId("Attribute View ID (avID)."),
        cells: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description: "Cells to update (1 calls single endpoint, 2-100 calls batch endpoint).",
          items: {
            type: "object",
            properties: {
              keyId: nonEmptyId("Column key ID."),
              itemId: nonEmptyId("Row/item ID (itemID / rowID from get_attribute_view)."),
              rowId: nonEmptyId("Alias for itemId / rowID."),
              value: {
                type: "object",
                description: "SiYuan AVValue patch object.",
              },
            },
            required: ["keyId", "value"],
            additionalProperties: false,
          },
        },
      },
      required: ["avId", "cells"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const rawCells = args.cells as Array<{
        keyId: string;
        itemId?: string;
        rowId?: string;
        value: Record<string, unknown>;
      }>;
      const mapped = rawCells.map((cell, index) => {
        const targetId = cell.rowId?.trim() || cell.itemId?.trim();
        if (!targetId) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            `cells[${index}] must provide either itemId or rowId.`
          );
        }
        if (!cell.value || typeof cell.value !== "object" || Array.isArray(cell.value)) {
          throw new SiYuanError("VALIDATION_ERROR", `cells[${index}].value must be an object.`);
        }
        return {
          keyID: cell.keyId,
          rowID: targetId,
          ...(cell.itemId ? { itemID: cell.itemId } : {}),
          value: cell.value,
        };
      });

      if (mapped.length === 1) {
        const single = mapped[0]!;
        const result = await client.postJson(
          "/api/av/setAttributeViewBlockAttr",
          {
            avID: args.avId,
            ...single,
          },
          { signal }
        );
        return { avId: args.avId, updatedCount: 1, result };
      }

      const result = await client.postJson(
        "/api/av/batchSetAttributeViewBlockAttrs",
        {
          avID: args.avId,
          values: mapped,
        },
        { signal }
      );
      return { avId: args.avId, updatedCount: mapped.length, result };
    },
  },
  {
    name: "add_attribute_view_column",
    description:
      "Add a new column (key) to an Attribute View database. Automatically generates a SiYuan-formatted keyId if omitted.",
    inputSchema: {
      type: "object",
      properties: {
        avId: nonEmptyId("Attribute View ID (avID)."),
        keyName: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Display name for the new column.",
        },
        keyType: {
          type: "string",
          enum: [...AV_KEY_TYPES],
          description: "SiYuan Attribute View column type.",
        },
        keyId: nonEmptyId("Optional explicit column key ID (auto-generated if omitted)."),
        keyIcon: {
          type: "string",
          description: "Optional icon name or emoji for the column.",
        },
        previousKeyId: nonEmptyId("Optional column key ID to insert after."),
      },
      required: ["avId", "keyName", "keyType"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const keyId =
        typeof args.keyId === "string" && args.keyId.trim() ? args.keyId.trim() : generateSiYuanId();
      await client.postJson(
        "/api/av/addAttributeViewKey",
        {
          avID: args.avId,
          keyID: keyId,
          keyName: args.keyName,
          keyType: args.keyType,
          keyIcon: args.keyIcon ?? "",
          previousKeyID: args.previousKeyId ?? "",
        },
        { signal }
      );
      return {
        avId: args.avId,
        keyId,
        keyName: args.keyName,
        keyType: args.keyType,
      };
    },
  },
  {
    name: "remove_attribute_view_items",
    description:
      "DESTRUCTIVE: Remove rows (target='rows' with srcIds) or delete a column (target='column' with keyId) from an Attribute View database. Always confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        avId: nonEmptyId("Attribute View ID (avID)."),
        target: {
          type: "string",
          enum: ["rows", "column"],
          description: "Whether to remove rows or delete a column.",
        },
        srcIds: {
          type: "array",
          items: nonEmptyId("Row/block ID to remove."),
          minItems: 1,
          maxItems: 100,
          description: "Required when target='rows'.",
        },
        keyId: nonEmptyId("Column key ID to delete. Required when target='column'."),
        removeRelationDest: {
          type: "boolean",
          description: "Optional flag when deleting a relation column.",
        },
      },
      required: ["avId", "target"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      if (args.target === "rows") {
        if (!Array.isArray(args.srcIds) || args.srcIds.length === 0) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            "srcIds (non-empty array) is required when target is 'rows'."
          );
        }
        await client.postJson(
          "/api/av/removeAttributeViewBlocks",
          { avID: args.avId, srcIDs: args.srcIds },
          { signal }
        );
        return { avId: args.avId, target: "rows", removed: true };
      }

      if (typeof args.keyId !== "string" || !args.keyId.trim()) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "keyId is required when target is 'column'."
        );
      }
      await client.postJson(
        "/api/av/removeAttributeViewKey",
        {
          avID: args.avId,
          keyID: args.keyId.trim(),
          ...(args.removeRelationDest !== undefined
            ? { removeRelationDest: args.removeRelationDest }
            : {}),
        },
        { signal }
      );
      return { avId: args.avId, target: "column", removed: true };
    },
  },
];
