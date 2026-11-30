import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, open, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { app, dialog, net, shell, type BrowserWindow } from "electron";
import { localAssetExtension, parseAssetOpenAction, type AssetApplicationCatalog, type AssetFileRequest, type AssetOpenAction } from "../renderer/lib/open-asset";
import { downloadAssetRequests, type DownloadAssetRequest } from "./asset-downloads";
import { writeBytesFully } from "./data-url-file";
import { isTrustedAssetDownloadUrl } from "./download-assets";
import { nativeCommand } from "./host/native-command";

type NativeApplication = {
  key: string;
  name: string;
  preferred: boolean;
  icon?: string;
  iconPath?: string;
};

type NativeCatalog = {
  apps: NativeApplication[];
  defaultName?: string;
  defaultPath?: string;
  fallbackToDefault?: boolean;
  canChooseAnother: boolean;
};

type ResolvedCatalog = Pick<NativeCatalog, "defaultName" | "canChooseAnother"> & {
  apps: Array<NativeApplication & { iconUrl: string | null }>;
  defaultIcon: string | null;
  canOpenDefault: boolean;
};

const macApplicationQuery = String.raw`
ObjC.import("AppKit");
function iconFor(workspace, path) {
  const rect = $.NSMakeRect(0, 0, 16, 16);
  const canvas = $.NSImage.alloc.initWithSize(rect.size);
  canvas.lockFocus;
  try {
    workspace.iconForFile(path).drawInRect(rect);
    const bitmap = $.NSBitmapImageRep.alloc.initWithFocusedViewRect(rect);
    const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  } finally {
    canvas.unlockFocus;
  }
}
function run([filePath]) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const fileURL = $.NSURL.fileURLWithPath(filePath);
  const preferredPath = ObjC.unwrap(workspace.URLForApplicationToOpenURL(fileURL).path);
  const handlerPaths = ObjC.deepUnwrap(workspace.URLsForApplicationsToOpenURL(fileURL).valueForKey("path"));
  const paths = preferredPath ? [preferredPath, ...handlerPaths] : handlerPaths;
  const seen = new Set();
  const applications = [];
  for (const path of paths) {
    const identifier = ObjC.unwrap($.NSBundle.bundleWithPath(path).bundleIdentifier) || path;
    if (seen.has(identifier)) continue;
    seen.add(identifier);
    let icon = null;
    try { icon = iconFor(workspace, path); } catch {}
    applications.push({
      key: path,
      name: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(path)),
      preferred: path === preferredPath,
      icon
    });
    if (applications.length === 32) break;
  }
  return JSON.stringify(applications);
}`;

async function queryMac(extension: string): Promise<NativeCatalog> {
  const directory = await mkdtemp(join(tmpdir(), "outcomego-association-"));
  try {
    const probe = join(directory, `attachment.${extension}`);
    await writeFile(probe, "", { flag: "wx", mode: 0o600 });
    const result = await nativeCommand("/usr/bin/osascript", [
      "-l", "JavaScript", "-e", macApplicationQuery, probe,
    ], AbortSignal.timeout(5_000));
    return { apps: JSON.parse(result), canChooseAnother: false };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

const applicationId = (extension: string, key: string) =>
  createHash("sha256").update(`${extension}\0${key}`).digest("hex");

async function applicationIcon(application: Pick<NativeApplication, "icon" | "iconPath">) {
  if (application.icon) return `data:image/png;base64,${application.icon}`;
  if (process.platform !== "win32" || !application.iconPath || !isAbsolute(application.iconPath)) {
    return null;
  }
  try {
    const icon = await app.getFileIcon(application.iconPath, { size: "small" });
    return icon.isEmpty() ? null : icon.toDataURL();
  } catch {
    return null;
  }
}

class AssetApplications {
  private readonly cache = new Map<string, { expires: number; catalog: Promise<ResolvedCatalog> }>();

  constructor(private readonly windowsHelper: string) {}

  private hasWindowsHelper() {
    return process.platform === "win32" && existsSync(this.windowsHelper);
  }

  private async query(extension: string): Promise<NativeCatalog> {
    if (process.platform === "darwin") return queryMac(extension);
    if (!this.hasWindowsHelper()) {
      return { apps: [], fallbackToDefault: true, canChooseAnother: false };
    }
    try {
      const result = await nativeCommand(this.windowsHelper, ["list", `.${extension}`], AbortSignal.timeout(5_000));
      return { ...JSON.parse(result), canChooseAnother: true };
    } catch {
      return { apps: [], fallbackToDefault: true, canChooseAnother: true };
    }
  }

  private associations(extension: string) {
    const cached = this.cache.get(extension);
    if (cached && cached.expires > Date.now()) return cached.catalog;
    const catalog = this.query(extension).then(async ({ apps, defaultName, defaultPath, fallbackToDefault, canChooseAnother }) => ({
      apps: await Promise.all(apps
        .sort((left, right) => Number(right.preferred) - Number(left.preferred))
        .slice(0, 32)
        .map(async (entry) => ({ ...entry, iconUrl: await applicationIcon(entry) }))),
      defaultName,
      defaultIcon: await applicationIcon({ iconPath: defaultPath }),
      canChooseAnother,
      canOpenDefault: Boolean(fallbackToDefault || defaultName || defaultPath || apps.some((entry) => entry.preferred)),
    })).catch((error) => {
      if (this.cache.get(extension)?.catalog === catalog) this.cache.delete(extension);
      throw error;
    });
    this.cache.set(extension, { catalog, expires: Date.now() + 30_000 });
    return catalog;
  }

  async list(extension: string): Promise<AssetApplicationCatalog> {
    const { apps, defaultName, defaultIcon, canChooseAnother, canOpenDefault } = await this.associations(extension);
    const preferred = apps.find((entry) => entry.preferred);
    const defaultId = preferred ? applicationId(extension, preferred.key) : null;
    const applications = apps.map((entry) => ({
      id: applicationId(extension, entry.key),
      name: entry.name,
      icon: entry.iconUrl,
    }));
    if (!defaultId && defaultName) {
      applications.unshift({
        id: "default",
        name: defaultName,
        icon: defaultIcon,
      });
    }
    return {
      applications,
      defaultId: defaultId ?? (defaultName ? "default" : null),
      canOpenDefault,
      canChooseAnother,
    };
  }

  async resolve(
    extension: string,
    action: AssetOpenAction,
    window: BrowserWindow
  ): Promise<(file: string) => Promise<boolean>> {
    if (action.kind === "reveal") return async (file) => {
      shell.showItemInFolder(file);
      return true;
    };
    if (action.kind === "choose") {
      if (!this.hasWindowsHelper()) throw new Error("Application chooser is unavailable");
      return async (file) => {
        const handle = window.getNativeWindowHandle();
        const owner = handle.length >= 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
        return (await nativeCommand(this.windowsHelper, ["choose", file, owner.toString()])) !== "cancelled";
      };
    }
    if (action.kind === "application") {
      const { apps } = await this.associations(extension);
      const selected = apps.find((entry) => applicationId(extension, entry.key) === action.id);
      if (!selected) throw new Error("Application is no longer available");
      return async (file) => {
        try {
          if (process.platform === "darwin") {
            await nativeCommand("/usr/bin/open", ["-a", selected.key, file]);
          } else {
            await nativeCommand(this.windowsHelper, ["open", file, selected.key]);
          }
          return true;
        } catch (error) {
          this.cache.delete(extension);
          throw error;
        }
      };
    }
    return async (file) => {
      if (await shell.openPath(file)) {
        this.cache.delete(extension);
        throw new Error("Could not open the downloaded file");
      }
      return true;
    };
  }
}

let assetApplications: AssetApplications | undefined;
const applicationsFor = (windowsHelper: string) => assetApplications ??= new AssetApplications(windowsHelper);

export function listAssetApplications(fileName: unknown, windowsHelper: string) {
  const extension = typeof fileName === "string" && fileName.length <= 512
    ? localAssetExtension(fileName)
    : null;
  if (!extension) throw new Error("Invalid file type");
  return applicationsFor(windowsHelper).list(extension);
}

export async function openAssetWith(
  value: unknown,
  selection: unknown,
  window: BrowserWindow,
  serverUrl: string | null,
  windowsHelper: string,
  sessionIsCurrent: () => Promise<boolean>,
  download: (directory: string, request: DownloadAssetRequest) => Promise<string>
) {
  const request = downloadAssetRequests([value], serverUrl, { allowOutputDownloads: false })?.[0];
  const extension = request && localAssetExtension(request.fileName);
  const action = parseAssetOpenAction(selection);
  if (!request || !extension || !action) throw new Error("Invalid file action");
  const launch = await applicationsFor(windowsHelper).resolve(extension, action, window);
  if (!(await sessionIsCurrent())) return false;
  const directory = await mkdtemp(join(tmpdir(), "outcomego-open-"));
  let opened = false;
  try {
    const file = await download(directory, request);
    if (!(await sessionIsCurrent())) return false;
    opened = await launch(file);
    return opened;
  } finally {
    if (!opened) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

const safeDownloadName = (value: string) => {
  const leaf = value.normalize("NFKC").split(/[\\/]/).at(-1)?.trim() || "attachment";
  const safe = Array.from(leaf, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 0x20 || codePoint === 0x7f || /[\\/:*?"<>|]/.test(character)
      ? "_"
      : character;
  })
    .join("")
    .slice(0, 180);
  return safe || "attachment";
};

const trustedDownloadOrigins = (enrollmentServerUrl: string | null, windowUrl?: string) => {
  const bases: string[] = [];
  for (const candidate of [
    process.env.OUTCOMEGO_SERVER_URL ?? "http://127.0.0.1:8787",
    enrollmentServerUrl,
    windowUrl,
  ]) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === "http:" || url.protocol === "https:") {
        bases.push(candidate === windowUrl ? url.origin : url.href);
      }
    } catch {
      // Ignore malformed configuration and non-network renderer URLs such as file://.
    }
  }
  return bases;
};

const trustedAssetRequests = (
  value: unknown,
  enrollmentServerUrl: string | null,
  windowUrl?: string
): AssetFileRequest[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 24) return null;
  const origins = trustedDownloadOrigins(enrollmentServerUrl, windowUrl);
  const parsed = value.map((candidate): AssetFileRequest | null => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const request = candidate as Partial<AssetFileRequest>;
    if (typeof request.fileName !== "string" || typeof request.url !== "string") return null;
    if (!isTrustedAssetDownloadUrl(request.url, origins)) return null;
    return { fileName: safeDownloadName(request.fileName), url: request.url };
  });
  return parsed.every((candidate): candidate is AssetFileRequest => candidate !== null)
    ? parsed
    : null;
};

export const writeUniqueDownload = async (
  directory: string,
  name: string,
  url: string,
  token: string | null | undefined
) => {
  const extension = extname(name);
  const base = extension ? name.slice(0, -extension.length) : name;
  for (let suffix = 0; suffix < 1_000; suffix += 1) {
    const candidate = join(directory, suffix === 0 ? name : `${base}-${suffix + 1}${extension}`);
    let file: Awaited<ReturnType<typeof open>> | null = null;
    try {
      file = await open(candidate, "wx", 0o600);
      // Requests reach this path only after canonical asset/origin validation.
      // Native sign-in stores a bearer token, not a renderer session cookie.
      const response = await net.fetch(url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        redirect: "error",
      });
      if (!response.ok) throw new Error(`request failed (${response.status})`);
      if (!response.body) throw new Error("request returned an empty body");
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        await writeBytesFully(file, chunk);
      }
      await file.close();
      return candidate;
    } catch (error) {
      await file?.close().catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      if (file) await unlink(candidate).catch(() => undefined);
      throw error;
    }
  }
  throw new Error(`Could not choose an unused filename for ${name}`);
};

export async function downloadAllAssets(
  window: BrowserWindow,
  value: unknown,
  enrollmentServerUrl: string | null,
  readToken: () => Promise<string | null | undefined>
) {
  const requests = trustedAssetRequests(value, enrollmentServerUrl, window.webContents.getURL());
  if (!requests) throw new Error("Download request is invalid");
  const choice = await dialog.showOpenDialog(window, {
    defaultPath: app.getPath("downloads"),
    message: requests.length === 1 ? "Choose where to save the file" : "Choose where to save files",
    properties: ["openDirectory", "createDirectory"],
  });
  const directory = choice.filePaths[0];
  if (choice.canceled || !directory) return { canceled: true, saved: 0, directory: null };

  const failures: string[] = [];
  let saved = 0;
  for (const request of requests) {
    try {
      const token = await readToken();
      await writeUniqueDownload(directory, request.fileName, request.url, token);
      saved += 1;
    } catch (error) {
      failures.push(
        `${request.fileName}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  if (failures.length > 0) {
    await dialog.showMessageBox(window, {
      type: "warning",
      title: saved > 0 ? "Some files couldn’t be downloaded" : "Couldn’t download files",
      message: `${saved} of ${requests.length} files saved.`,
      detail: failures.join("\n").slice(0, 4_000),
    });
  }
  return { canceled: false, saved, directory };
}
