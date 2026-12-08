import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { isBase64 } from "@outcomego/plugin-sdk/json-schema";
import { SiYuanError } from "./client";
import {
  DESTRUCTIVE_ANNOTATIONS,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  type SiYuanToolDefinition,
} from "./tools-types";

export const MAX_ASSET_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

const nonEmptyId = (description: string) => ({
  type: "string",
  minLength: 1,
  maxLength: 128,
  description,
});

function decodeBase64Payload(raw: string): Uint8Array<ArrayBuffer> {
  const trimmed = raw.trim();
  const dataUriMatch = /^data:[^;,]+;base64,(.*)$/is.exec(trimmed);
  const compact = (dataUriMatch ? dataUriMatch[1]! : trimmed).replace(/\s+/g, "");
  if (!compact || !isBase64(compact)) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      "contentBase64 must be a valid non-empty base64 string."
    );
  }
  const bytes = new Uint8Array(Buffer.from(compact, "base64"));
  if (bytes.byteLength === 0) {
    throw new SiYuanError("VALIDATION_ERROR", "Decoded base64 file content must not be empty.");
  }
  if (bytes.byteLength > MAX_ASSET_UPLOAD_BYTES) {
    throw new SiYuanError(
      "VALIDATION_ERROR",
      `Asset exceeds the ${MAX_ASSET_UPLOAD_BYTES} byte (25 MB) upload limit.`
    );
  }
  return bytes;
}

export const assetTools: SiYuanToolDefinition[] = [
  {
    name: "upload_asset",
    description:
      "Upload an image or attachment to SiYuan's assets directory via multipart/form-data. Provide either 'filePath' (local path on Bot Computer) OR ('contentBase64' + 'fileName'). Maximum 25 MB.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          minLength: 1,
          description: "Local file path on the Bot Computer (mutually exclusive with contentBase64).",
        },
        contentBase64: {
          type: "string",
          minLength: 1,
          description: "Base64-encoded file content (requires fileName; mutually exclusive with filePath).",
        },
        fileName: {
          type: "string",
          minLength: 1,
          maxLength: 255,
          description: "Target filename (required when contentBase64 is used).",
        },
        assetsDirPath: {
          type: "string",
          minLength: 1,
          description: "SiYuan assets directory path. Defaults to '/assets/'.",
        },
        docId: nonEmptyId("Optional document ID to associate with the uploaded asset."),
      },
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const hasFilePath = typeof args.filePath === "string" && args.filePath.trim().length > 0;
      const hasBase64 = typeof args.contentBase64 === "string" && args.contentBase64.trim().length > 0;
      if (hasFilePath === hasBase64) {
        throw new SiYuanError(
          "VALIDATION_ERROR",
          "Provide either 'filePath' OR ('contentBase64' + 'fileName'), not both and not neither."
        );
      }

      let bytes: Uint8Array<ArrayBuffer>;
      let uploadName: string;

      if (hasFilePath) {
        const targetPath = args.filePath.trim();
        let fileStats;
        try {
          fileStats = await stat(targetPath);
        } catch {
          throw new SiYuanError("VALIDATION_ERROR", `File does not exist or cannot be accessed: ${targetPath}`);
        }
        if (!fileStats.isFile()) {
          throw new SiYuanError("VALIDATION_ERROR", `Path is not a regular file: ${targetPath}`);
        }
        if (fileStats.size > MAX_ASSET_UPLOAD_BYTES) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            `File size (${fileStats.size} bytes) exceeds the ${MAX_ASSET_UPLOAD_BYTES} byte (25 MB) upload limit.`
          );
        }
        bytes = new Uint8Array(await readFile(targetPath));
        uploadName = basename(targetPath);
      } else {
        if (typeof args.fileName !== "string" || !args.fileName.trim()) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            "fileName is required when uploading with contentBase64."
          );
        }
        uploadName = basename(args.fileName.trim());
        if (!uploadName || uploadName === "." || uploadName === "..") {
          throw new SiYuanError("VALIDATION_ERROR", "fileName must be a valid filename.");
        }
        bytes = decodeBase64Payload(args.contentBase64);
      }

      const form = new FormData();
      form.append("assetsDirPath", args.assetsDirPath ?? "/assets/");
      if (args.docId) {
        form.append("id", args.docId);
      }
      form.append("file[]", new Blob([bytes]), uploadName);

      const data = await client.postForm<{
        errFiles?: string[];
        succMap?: Record<string, string>;
      }>("/api/asset/upload", form, { signal });

      return {
        succMap: data?.succMap ?? {},
        errFiles: Array.isArray(data?.errFiles) ? data.errFiles : [],
      };
    },
  },
  {
    name: "list_assets",
    description:
      "Query SiYuan assets by scope: 'doc' (all assets referenced by docId), 'doc_images' (images referenced by docId), 'unused' (orphan assets), or 'stat' (metadata for assetPath).",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["doc", "doc_images", "unused", "stat"],
          description: "Query scope.",
        },
        docId: nonEmptyId("Required when scope is 'doc' or 'doc_images'."),
        assetPath: {
          type: "string",
          minLength: 1,
          description: "Relative asset path (e.g. 'assets/image.png'). Required when scope is 'stat'.",
        },
        keyword: {
          type: "string",
          description: "Optional case-insensitive substring filter for list scopes.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Maximum asset paths to return for list scopes (1-500). Defaults to 100.",
        },
      },
      required: ["scope"],
      additionalProperties: false,
    },
    annotations: READ_ANNOTATIONS,
    run: async (args, client, signal) => {
      const scope = args.scope as "doc" | "doc_images" | "unused" | "stat";
      const limit = args.limit ?? 100;

      if (scope === "stat") {
        if (typeof args.assetPath !== "string" || !args.assetPath.trim()) {
          throw new SiYuanError("VALIDATION_ERROR", "assetPath is required when scope is 'stat'.");
        }
        const statData = await client.postJson<Record<string, unknown>>(
          "/api/asset/statAsset",
          { path: args.assetPath.trim() },
          { signal }
        );
        return { scope: "stat", assetPath: args.assetPath.trim(), stat: statData ?? {} };
      }

      let rawList: string[] = [];
      if (scope === "doc" || scope === "doc_images") {
        if (typeof args.docId !== "string" || !args.docId.trim()) {
          throw new SiYuanError(
            "VALIDATION_ERROR",
            `docId is required when scope is '${scope}'.`
          );
        }
        const endpoint =
          scope === "doc" ? "/api/asset/getDocAssets" : "/api/asset/getDocImageAssets";
        const data = await client.postJson<string[] | Record<string, unknown>>(
          endpoint,
          { id: args.docId.trim() },
          { signal }
        );
        rawList = Array.isArray(data) ? data : [];
      } else {
        const data = await client.postJson<{ unusedAssets?: string[] } | string[]>(
          "/api/asset/getUnusedAssets",
          {},
          { signal }
        );
        rawList = Array.isArray(data)
          ? data
          : Array.isArray(data?.unusedAssets)
            ? data.unusedAssets
            : [];
      }

      const keyword = typeof args.keyword === "string" ? args.keyword.trim().toLowerCase() : "";
      const filtered = keyword
        ? rawList.filter((item) => item.toLowerCase().includes(keyword))
        : rawList;
      const assets = filtered.slice(0, limit);
      return {
        scope,
        total: filtered.length,
        truncated: assets.length < filtered.length,
        assets,
      };
    },
  },
  {
    name: "rename_asset",
    description:
      "Rename an asset file in SiYuan and update its references across documents.",
    inputSchema: {
      type: "object",
      properties: {
        oldPath: {
          type: "string",
          minLength: 1,
          description: "Existing relative asset path (e.g. 'assets/old.png').",
        },
        newName: {
          type: "string",
          minLength: 1,
          maxLength: 255,
          description: "New asset filename (with extension).",
        },
      },
      required: ["oldPath", "newName"],
      additionalProperties: false,
    },
    annotations: WRITE_ANNOTATIONS,
    run: async (args, client, signal) => {
      const data = await client.postJson<{ newPath?: string } | string>(
        "/api/asset/renameAsset",
        { oldPath: args.oldPath, newName: args.newName },
        { signal }
      );
      const newPath = typeof data === "string" ? data : data?.newPath ?? "";
      return { oldPath: args.oldPath, newPath };
    },
  },
  {
    name: "remove_unused_asset",
    description:
      "DESTRUCTIVE: Permanently delete a single unused asset file from SiYuan workspace storage. Always inspect via list_assets(scope='unused') and confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description: "Relative asset path to delete (e.g. 'assets/unused-20261208.png').",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
    run: async (args, client, signal) => {
      await client.postJson("/api/asset/removeUnusedAsset", { path: args.path }, { signal });
      return { path: args.path, removed: true };
    },
  },
];
