import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { ApiError, type AssetRef } from "@outcomego/contracts";
import { deriveLibrarySystemTags } from "@outcomego/contracts/library";
import { attachmentLimitForName, mediaExtension, TASK_IMAGE_MIME_TYPES, videoMimeForName } from "@outcomego/contracts/media-input";
import type { OutcomeOutputFileMeta } from "@outcomego/contracts/outcomes";
import { lockAssetReferences, Prisma, type PrismaClient } from "@outcomego/db";
import type { AssetStore } from "./asset-store";

export interface OutputFileScope {
  outcomeId: string;
  workItemId: string;
}

type OutputFileSource = OutputFileScope & {
  kind: string;
  contentRef: string | null;
};

interface OutputFileRecord extends OutputFileSource {
  id: string;
  assetRef: Prisma.JsonValue;
}

export interface PreparedOutputFile {
  contentRef: string;
  fileMeta?: OutcomeOutputFileMeta;
  content?: string;
}

export interface PreparedOutputFiles extends OutputFileScope {
  files: PreparedOutputFile[];
}

const TEXT_OUTPUT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".log", ".json", ".csv", ".tsv", ".yaml", ".yml"]);
const MAX_PREVIEW_BYTES = 64_000;
const MAX_PREVIEW_CHARS = 16_000;
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ...TASK_IMAGE_MIME_TYPES,
  ".pdf": "application/pdf",
  ".txt": "text/plain", ".log": "text/plain",
  ".md": "text/markdown", ".markdown": "text/markdown", ".mdx": "text/markdown",
  ".csv": "text/csv", ".tsv": "text/tab-separated-values",
  ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml",
  ".html": "text/html", ".htm": "text/html", ".xml": "application/xml",
  ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".svg": "image/svg+xml", ".avif": "image/avif", ".bmp": "image/bmp", ".heic": "image/heic",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
  ".ogg": "audio/ogg", ".flac": "audio/flac", ".aac": "audio/aac",
  ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
  ".doc": "application/msword", ".xls": "application/vnd.ms-excel", ".ppt": "application/vnd.ms-powerpoint",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".rtf": "application/rtf", ".zip": "application/zip", ".gz": "application/gzip",
  ".tgz": "application/gzip", ".tar": "application/x-tar", ".7z": "application/x-7z-compressed",
};

const mimeForName = (fileName: string) =>
  videoMimeForName(fileName) ?? MIME_BY_EXTENSION[mediaExtension(fileName)] ?? "application/octet-stream";

const pathForbidden = () => new ApiError(403, "output_path_forbidden", "The output path is outside its work-item directory");
const fileMissing = () => new ApiError(404, "output_file_missing", "The output file is unavailable in the workspace");
const outputNotFound = () => new ApiError(404, "output_not_found", "The output was not found");

const diskErrorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

const fileAccessError = (error: unknown): unknown => {
  const code = diskErrorCode(error);
  if (code === "ENOENT" || code === "ENOTDIR") return fileMissing();
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") return pathForbidden();
  return error;
};

const isChild = (directory: string, candidate: string) => {
  const suffix = relative(directory, candidate);
  return suffix !== "" && suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
};

const outputDirectory = (scope: OutputFileScope) => posix.join("outcomes", scope.outcomeId, scope.workItemId);

async function resolveOutputDirectory(workspaceRoot: string, scope: OutputFileScope) {
  const root = await realpath(workspaceRoot);
  const directory = join(root, outputDirectory(scope));
  if (!isChild(root, directory) || await realpath(directory) !== directory) throw pathForbidden();
  return { root, directory };
}

export async function resolveOutcomeOutputFile(workspaceRoot: string, output: OutputFileSource) {
  const { contentRef } = output;
  if (output.kind !== "file" || !contentRef) {
    throw new ApiError(400, "output_not_a_file", "The output does not reference a file");
  }
  if (isAbsolute(contentRef) || contentRef.includes("\\") || contentRef.includes("\0") || contentRef.split("/").includes("..")) {
    throw pathForbidden();
  }
  try {
    const { root, directory } = await resolveOutputDirectory(workspaceRoot, output);
    const candidate = resolve(root, contentRef);
    if (!isChild(directory, candidate)) throw pathForbidden();
    const path = await realpath(candidate);
    if (!isChild(directory, path)) throw pathForbidden();
    const info = await lstat(path);
    if (!info.isFile()) throw pathForbidden();
    const fileName = posix.basename(contentRef);
    return { path, fileMeta: { fileName, mimeType: mimeForName(fileName), byteSize: info.size } };
  } catch (error) {
    throw fileAccessError(error);
  }
}

export async function openOutcomeOutputFile(workspaceRoot: string, output: OutputFileSource) {
  const resolved = await resolveOutcomeOutputFile(workspaceRoot, output);
  try {
    const handle = await open(resolved.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      const current = await lstat(resolved.path);
      if (!info.isFile() || current.dev !== info.dev || current.ino !== info.ino || await realpath(resolved.path) !== resolved.path) {
        throw pathForbidden();
      }
      return { handle, fileMeta: { ...resolved.fileMeta, byteSize: info.size } };
    } catch (error) {
      await handle.close();
      throw error;
    }
  } catch (error) {
    throw fileAccessError(error);
  }
}

const warnOutputFile = (stage: string, scope: OutputFileScope, error: unknown, outputId?: string) => {
  console.warn(`outcome.output.${stage}`, {
    sourceKind: "outcome_output", ...scope,
    ...(outputId ? { outputId, dedupeKey: `output:${outputId}` } : {}),
    code: diskErrorCode(error) ?? "unexpected_error",
  });
};

async function outputTextPreview(workspaceRoot: string, source: OutputFileSource): Promise<string | undefined> {
  const { contentRef } = source;
  if (!contentRef || !TEXT_OUTPUT_EXTENSIONS.has(mediaExtension(contentRef))) return undefined;
  const { handle, fileMeta } = await openOutcomeOutputFile(workspaceRoot, source);
  try {
    const buffer = Buffer.alloc(MAX_PREVIEW_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const truncated = bytesRead < fileMeta.byteSize;
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, bytesRead), { stream: truncated });
    return truncated || text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS)}\n[…]` : text;
  } finally {
    await handle.close();
  }
}

export async function collectOutcomeOutputFiles(workspaceRoot: string, scope: OutputFileScope, includeText = false): Promise<PreparedOutputFiles> {
  const files: PreparedOutputFile[] = [];
  let directory: string;
  try {
    ({ directory } = await resolveOutputDirectory(workspaceRoot, scope));
  } catch (error) {
    if (diskErrorCode(error) !== "ENOENT") warnOutputFile("inventory_failed", scope, error);
    return { ...scope, files };
  }
  const scan = async (nested: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(directory, nested), { withFileTypes: true });
    } catch (error) {
      warnOutputFile("inventory_failed", scope, error);
      return;
    }
    for (const entry of entries) {
      const localPath = posix.join(nested, entry.name);
      if (entry.isDirectory()) {
        await scan(localPath);
      } else if (entry.isFile()) {
        const contentRef = posix.join(outputDirectory(scope), localPath);
        const source = { ...scope, kind: "file", contentRef };
        const file: PreparedOutputFile = { contentRef };
        try {
          const info = await lstat(join(directory, localPath));
          if (!info.isFile()) continue;
          file.fileMeta = { fileName: entry.name, mimeType: mimeForName(entry.name), byteSize: info.size };
          if (includeText) file.content = await outputTextPreview(workspaceRoot, source);
        } catch (error) {
          warnOutputFile("inventory_failed", scope, error);
        }
        files.push(file);
      }
    }
  };
  await scan("");
  files.sort((left, right) => left.contentRef < right.contentRef ? -1 : left.contentRef > right.contentRef ? 1 : 0);
  return { ...scope, files };
}

interface MaterializationInput extends OutputFileScope {
  prisma: Pick<PrismaClient, "outcomeOutput" | "$transaction">;
  assets: Pick<AssetStore, "ingestSource" | "normalizeRefs">;
  workspaceRoot: string;
}

const outputSelection = {
  id: true, outcomeId: true, workItemId: true, kind: true, contentRef: true, assetRef: true,
} satisfies Prisma.OutcomeOutputSelect;

async function publishOutputAsset(input: MaterializationInput, output: OutputFileRecord): Promise<AssetRef> {
  if (output.assetRef !== null) return output.assetRef as unknown as AssetRef;
  const { path, fileMeta } = await resolveOutcomeOutputFile(input.workspaceRoot, output);
  const { fileName } = fileMeta;
  if (fileMeta.byteSize > attachmentLimitForName(fileName)) {
    throw new ApiError(413, "asset_too_large", "The output exceeds the asset size limit");
  }
  const ingested = await input.assets.ingestSource({ url: pathToFileURL(path).href, fileName, mimeType: fileMeta.mimeType });
  return input.prisma.$transaction(async tx => {
    await lockAssetReferences(tx, [`asset:${ingested.assetId}`]);
    const [assetRef] = await input.assets.normalizeRefs([ingested]);
    if (!assetRef) throw new Error("The ingested output asset could not be normalized");
    const publishedMeta = { fileName, mimeType: assetRef.mimeType, byteSize: assetRef.byteSize };
    const { count } = await tx.outcomeOutput.updateMany({
      where: { id: output.id, contentRef: output.contentRef, assetRef: { equals: Prisma.DbNull } },
      data: { assetRef, fileMeta: publishedMeta },
    });
    if (count === 0) {
      const current = await tx.outcomeOutput.findUnique({ where: { id: output.id }, select: { assetRef: true } });
      if (!current || current.assetRef === null) throw outputNotFound();
      return current.assetRef as unknown as AssetRef;
    }
    await tx.libraryEntry.updateMany({
      where: { dedupeKey: `output:${output.id}`, sourceKind: "outcome_output" },
      data: {
        ...publishedMeta,
        assetId: assetRef.assetId,
        assetRef,
        systemTags: deriveLibrarySystemTags({ kind: "file", ...publishedMeta, isDeliverable: true }),
      },
    });
    return assetRef;
  });
}

export async function materializeOutputAsset(input: MaterializationInput & { outputId: string }): Promise<AssetRef> {
  const { outcomeId, workItemId, outputId } = input;
  const output = await input.prisma.outcomeOutput.findFirst({
    where: { id: outputId, outcomeId, workItemId },
    select: outputSelection,
  });
  if (!output) throw outputNotFound();
  return publishOutputAsset(input, output);
}

export async function materializeOutputAssets(input: MaterializationInput): Promise<void> {
  const { outcomeId, workItemId } = input;
  const outputs = await input.prisma.outcomeOutput.findMany({
    where: { outcomeId, workItemId, kind: "file", assetRef: { equals: Prisma.DbNull } },
    select: outputSelection,
    orderBy: { id: "asc" },
  });
  for (const output of outputs) {
    try {
      await publishOutputAsset(input, output);
    } catch (error) {
      warnOutputFile("materialization_skipped", { outcomeId, workItemId }, error, output.id);
    }
  }
}
