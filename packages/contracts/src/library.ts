import { Schema } from "effect";
import { AssetRef } from "./asset-ref";
import { OutcomeInstant, Uuid, type OutcomeKind, type OutcomeStatus } from "./outcome-view";
import type { OutcomeOutputFileMeta } from "./outcomes";

export const LIBRARY_SCOPES = ["all", "notes", "user_sent", "bot_sent", "trash"] as const;
export const LibraryScopeSchema = Schema.Literal(...LIBRARY_SCOPES);
export type LibraryScope = typeof LibraryScopeSchema.Type;

export const LIBRARY_SORTS = ["recent", "created", "opened"] as const;
export const LibrarySortSchema = Schema.Literal(...LIBRARY_SORTS);
export type LibrarySort = typeof LibrarySortSchema.Type;

export const LIBRARY_SYSTEM_TAG_KEYS = [
  "sys:doc", "sys:slides", "sys:sheet", "sys:image", "sys:site_code",
  "sys:media", "sys:archive", "sys:deliverable", "sys:linked",
] as const;
export const LibrarySystemTagSchema = Schema.Literal(...LIBRARY_SYSTEM_TAG_KEYS);
export type LibrarySystemTagKey = typeof LibrarySystemTagSchema.Type;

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

export interface LibraryListResponse {
  items: LibraryEntryView[];
  nextCursor: string | null;
  facets: LibraryTagFacetView[];
  scopeCounts: Record<LibraryScope, number>;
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

const Strict = { parseOptions: { onExcessProperty: "error" } } as const;
const clientRequestId = Schema.Trim.pipe(Schema.minLength(8), Schema.maxLength(200));
const expectedRevision = Schema.optional(Schema.Number.pipe(Schema.int(), Schema.between(1, 2_147_483_647)));
export const LibraryCustomTag = Schema.Trim.pipe(
  Schema.minLength(1),
  Schema.maxLength(40),
  Schema.filter((tag) => !/^sys:/i.test(tag), { message: () => "The sys: prefix is reserved" }),
);
export const LibraryCustomTags = Schema.Array(LibraryCustomTag).pipe(
  Schema.maxItems(50),
  Schema.transform(Schema.Array(Schema.String), {
    decode: (tags) => [...new Set(tags)],
    encode: (tags) => tags,
  }),
);

export const LibraryListInput = Schema.Struct({
  scope: Schema.optional(LibraryScopeSchema),
  tags: Schema.optional(Schema.Array(Schema.Union(LibrarySystemTagSchema, LibraryCustomTag))),
  q: Schema.optional(Schema.Trim.pipe(Schema.maxLength(200))),
  botId: Schema.optional(Uuid),
  outcomeId: Schema.optional(Uuid),
  includeChildOutcomes: Schema.optional(Schema.Boolean),
  sort: Schema.optional(LibrarySortSchema),
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number.pipe(Schema.int(), Schema.between(1, 100))),
}).annotations(Strict);
export type LibraryListInput = typeof LibraryListInput.Type;

export const LibraryRecentInput = Schema.Struct({
  limit: Schema.optional(Schema.Number.pipe(Schema.int(), Schema.between(1, 50))),
}).annotations(Strict);
export type LibraryRecentInput = typeof LibraryRecentInput.Type;

export const LibraryUploadInput = Schema.Struct({
  attachments: Schema.Array(AssetRef).pipe(Schema.minItems(1), Schema.maxItems(20)),
  tags: Schema.optional(LibraryCustomTags),
  linkOutcomeIds: Schema.optional(Schema.Array(Uuid).pipe(Schema.maxItems(20))),
  clientRequestId,
}).annotations(Strict);
export type LibraryUploadInput = typeof LibraryUploadInput.Type;

export const LibraryEntryMutationInput = Schema.Struct({ expectedRevision, clientRequestId }).annotations(Strict);
export type LibraryEntryMutationInput = typeof LibraryEntryMutationInput.Type;

export const LibraryUpdateTagsInput = Schema.Struct({ tags: LibraryCustomTags, expectedRevision, clientRequestId }).annotations(Strict);
export type LibraryUpdateTagsInput = typeof LibraryUpdateTagsInput.Type;

export const LibraryPinInput = Schema.Struct({ pinned: Schema.Boolean }).annotations(Strict);
export type LibraryPinInput = typeof LibraryPinInput.Type;

export const LibraryAddLinkInput = Schema.Struct({ outcomeId: Uuid }).annotations(Strict);
export type LibraryAddLinkInput = typeof LibraryAddLinkInput.Type;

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

const LibraryCursorSchema = Schema.Struct({
  pinned: Schema.Boolean,
  pinnedAt: Schema.NullOr(OutcomeInstant),
  ts: OutcomeInstant,
  id: Uuid,
}).annotations(Strict).pipe(Schema.filter(({ pinned, pinnedAt }) => pinned === (pinnedAt !== null)));
export type LibraryCursor = typeof LibraryCursorSchema.Type;

const base64urlAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase64url(bytes: Uint8Array): string {
  let encoded = "";
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const first = bytes[offset] ?? 0;
    const second = bytes[offset + 1];
    const third = bytes[offset + 2];
    encoded += base64urlAlphabet[first >> 2];
    encoded += base64urlAlphabet[((first & 0x03) << 4) | ((second ?? 0) >> 4)];
    if (second !== undefined) encoded += base64urlAlphabet[((second & 0x0f) << 2) | ((third ?? 0) >> 6)];
    if (third !== undefined) encoded += base64urlAlphabet[third & 0x3f];
  }
  return encoded;
}

function decodeBase64url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) throw new Error();
  const bytes: number[] = [];
  for (let offset = 0; offset < value.length; offset += 4) {
    const first = base64urlAlphabet.indexOf(value[offset] ?? "");
    const second = base64urlAlphabet.indexOf(value[offset + 1] ?? "");
    const thirdCharacter = value[offset + 2];
    const fourthCharacter = value[offset + 3];
    const third = thirdCharacter === undefined ? 0 : base64urlAlphabet.indexOf(thirdCharacter);
    const fourth = fourthCharacter === undefined ? 0 : base64urlAlphabet.indexOf(fourthCharacter);
    if (first < 0 || second < 0 || (thirdCharacter !== undefined && third < 0) || (fourthCharacter !== undefined && fourth < 0)) {
      throw new Error();
    }
    bytes.push((first << 2) | (second >> 4));
    if (thirdCharacter !== undefined) bytes.push(((second & 0x0f) << 4) | (third >> 2));
    if (fourthCharacter !== undefined) bytes.push(((third & 0x03) << 6) | fourth);
  }
  return new Uint8Array(bytes);
}

export function encodeLibraryCursorJson(payload: unknown): string {
  return encodeBase64url(new TextEncoder().encode(JSON.stringify(payload)));
}

export function decodeLibraryCursorJson(value: string): unknown {
  try {
    if (!value) throw new Error();
    const decoded = decodeBase64url(value);
    if (encodeBase64url(decoded) !== value) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded));
  } catch {
    throw new Error("invalid_library_cursor");
  }
}

export function encodeLibraryCursor(cursor: LibraryCursor): string {
  return encodeLibraryCursorJson(cursor);
}

export function decodeLibraryCursor(value: string): LibraryCursor {
  const decoded = Schema.decodeUnknownEither(LibraryCursorSchema)(decodeLibraryCursorJson(value));
  if (decoded._tag === "Left") throw new Error("invalid_library_cursor");
  return decoded.right;
}
