import type { AssetRef } from "./asset-ref";
import type { OutcomeKind, OutcomeStatus } from "./outcome-view";
import type { OutcomeOutputFileMeta } from "./outcomes";

export const LIBRARY_SCOPES = ["all", "notes", "user_sent", "bot_sent", "trash"] as const;
export type LibraryScope = (typeof LIBRARY_SCOPES)[number];

export const LIBRARY_SORTS = ["recent", "created", "opened"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export const LIBRARY_SYSTEM_TAG_KEYS = [
  "sys:doc", "sys:slides", "sys:sheet", "sys:image", "sys:site_code",
  "sys:media", "sys:archive", "sys:deliverable", "sys:linked",
] as const;
export type LibrarySystemTagKey = (typeof LIBRARY_SYSTEM_TAG_KEYS)[number];

export interface LibraryEntryBotView {
  id: string;
  name: string;
  avatarColor: string;
  hasAvatar: boolean;
  updatedAt: string;
}

export type LibraryFileMetaView = OutcomeOutputFileMeta;

export interface LibraryLinkedOutcomeView {
  id: string;
  title: string;
  kind: OutcomeKind;
  status: OutcomeStatus;
  relation: "self" | "child" | "parent_note" | "attachment" | "deliverable" | "receipt" | "manual";
  removable: boolean;
}

export interface LibraryEntryView {
  id: string;
  kind: "note" | "file";
  sourceKind: "outcome_note" | "channel_message" | "outcome_attachment" | "outcome_output" | "human_receipt" | "direct_upload";
  origin: "user" | "bot";
  title: string;
  searchSnippet: string;
  assetRef: AssetRef | null;
  file: LibraryFileMetaView | null;
  outputFileUrl: string | null;
  canMaterialize: boolean;
  outcomeId: string | null;
  outcomeRevision: number | null;
  outcomeStatus: OutcomeStatus | null;
  canRestore: boolean;
  canDeletePermanently: boolean;
  channelId: string | null;
  channelMessageId: string | null;
  channelAvailable: boolean;
  bot: LibraryEntryBotView | null;
  systemTags: LibrarySystemTagKey[];
  tags: string[];
  linkedOutcomes: LibraryLinkedOutcomeView[];
  noteChildSummary: { outcomeCount: number; deliverableCount: number } | null;
  pinnedAt: string | null;
  lastOpenedAt: string | null;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryTagFacetView {
  key: string;
  kind: "system" | "custom";
  count: number;
}

export interface LibraryPreferencesView {
  hiddenBotIds: string[];
}

export interface LibraryListResponse {
  items: LibraryEntryView[];
  nextCursor: string | null;
  facets: LibraryTagFacetView[];
  scopeCounts: Record<LibraryScope, number>;
  hiddenBotIds?: string[];
}

export interface LibraryRecentResponse {
  items: LibraryEntryView[];
  total: number;
}

export interface LibraryUploadResponse {
  items: LibraryEntryView[];
}

export interface LibraryOpenResponse {
  ok: true;
  lastOpenedAt: string;
}

export interface LibraryDeleteResponse {
  deleted: true;
}

export interface LibraryRemoveLinkResponse {
  removed: boolean;
  entry: LibraryEntryView;
}

const formats: readonly [LibrarySystemTagKey, readonly string[], RegExp][] = [
  ["sys:slides", ["pptx", "ppt", "key", "odp"], /presentation|powerpoint/],
  ["sys:sheet", ["xlsx", "xls", "csv", "tsv", "ods", "numbers"], /spreadsheet|excel|^text\/csv$/],
  ["sys:doc", ["pdf", "docx", "doc", "rtf", "md", "markdown", "mdx", "txt", "odt", "pages"], /wordprocessingml|msword|^(application\/pdf|text\/markdown|text\/plain)$/],
  ["sys:image", ["png", "jpg", "jpeg", "webp", "gif", "svg", "heic", "heif", "bmp", "avif", "ico"], /^image\//],
  ["sys:site_code", ["html", "htm", "json", "xml", "yaml", "yml", "toml", "sql", "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "less", "py", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "rb", "php", "sh", "bash", "zsh", "dockerfile", "env", "ini", "log"], /^(text\/html|application\/json|application\/xml|text\/javascript)$/],
  ["sys:media", ["mp4", "mov", "webm", "mkv", "avi", "m4v", "mp3", "wav", "m4a", "ogg", "aac", "flac", "opus"], /^(video|audio)\//],
  ["sys:archive", ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"], /^application\/(zip|x-tar|gzip|x-7z-compressed)$/],
];

export function deriveLibrarySystemTags(input: {
  kind?: LibraryEntryView["kind"];
  fileName?: string | null;
  mimeType?: string | null;
  isDeliverable?: boolean;
}): LibrarySystemTagKey[] {
  if (input.kind === "note") return [];
  const fileName = input.fileName?.toLowerCase() ?? "";
  const extension = fileName.includes(".") ? fileName.split(".").at(-1) : fileName === "dockerfile" ? fileName : undefined;
  const mimeType = input.mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const format = formats.find(([, extensions, mime]) => (extension && extensions.includes(extension)) || mime.test(mimeType));
  const tags = format ? [format[0]] : [];
  if (input.isDeliverable) tags.push("sys:deliverable");
  return tags;
}
