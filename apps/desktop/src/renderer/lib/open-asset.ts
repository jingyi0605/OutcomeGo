export interface AssetFileRequest {
  fileName: string;
  url: string;
}

export interface AssetApplication {
  id: string;
  name: string;
  icon: string | null;
}

export interface AssetApplicationCatalog {
  applications: AssetApplication[];
  defaultId: string | null;
  canOpenDefault: boolean;
  canChooseAnother: boolean;
}

export type AssetOpenAction =
  | { kind: "application"; id: string }
  | { kind: "default" | "reveal" | "choose" };

export function parseAssetOpenAction(value: unknown): AssetOpenAction | null {
  if (!value || typeof value !== "object" || !("kind" in value)) return null;
  switch (value.kind) {
    case "default":
    case "reveal":
    case "choose":
      return { kind: value.kind };
    case "application":
      return "id" in value && typeof value.id === "string" && /^[a-f0-9]{64}$/.test(value.id)
        ? { kind: value.kind, id: value.id }
        : null;
    default:
      return null;
  }
}

const openableExtensions = new Set([
  "csv", "doc", "docx", "epub", "htm", "html", "json", "key", "log", "markdown", "md",
  "numbers", "odp", "ods", "odt", "pages", "pdf", "ppt", "pptx", "rtf", "tsv", "txt",
  "xls", "xlsx", "xml", "yaml", "yml",
  "avif", "bmp", "gif", "heic", "jpeg", "jpg", "png", "svg", "tif", "tiff", "webp",
  "aac", "flac", "m4a", "mp3", "ogg", "opus", "wav", "avi", "m4v", "mkv", "mov", "mp4", "webm",
]);

export const localAssetExtension = (fileName: string) => {
  const name = fileName.normalize("NFKC").trim();
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\s*\./i.test(name)) return null;
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return extension && openableExtensions.has(extension) ? extension : null;
};

export const canOpenAssetLocally = (fileName: string) => localAssetExtension(fileName) !== null;

export const preferredAssetApplication = (catalog: AssetApplicationCatalog) =>
  catalog.applications.find((application) => application.id === catalog.defaultId) ??
  (catalog.canOpenDefault ? undefined : catalog.applications[0]);
