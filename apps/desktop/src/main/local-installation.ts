import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { isOutcomeGoVersion } from "@outcomego/contracts/version-compatibility";

export const INSTALLATION_LOCATION_FILENAME = "installation-location.json";

export interface Installation {
  directory: string;
  version: string;
  apiPort: string;
  ownerUsername?: string;
  engine?: "external" | "managed-wsl" | "managed-lima";
  awaiting?: "reboot" | "elevation" | null;
  uninstalled?: boolean;
}

export const defaultInstallDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
) => {
  if (environment.OUTCOMEGO_HOME?.trim()) return resolve(environment.OUTCOMEGO_HOME.trim());
  if (platform === "win32") {
    return resolve(environment.LOCALAPPDATA?.trim() || join(home, "AppData", "Local"), "OutcomeGo");
  }
  if (environment.XDG_CONFIG_HOME?.trim()) {
    return resolve(environment.XDG_CONFIG_HOME.trim(), "outcomego");
  }
  return resolve(home, ".outcomego");
};

const windowsDefaultDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string => {
  if (environment.OUTCOMEGO_HOME?.trim()) return win32.resolve(environment.OUTCOMEGO_HOME.trim());
  return win32.resolve(
    environment.LOCALAPPDATA?.trim() || win32.join(home, "AppData", "Local"),
    "OutcomeGo"
  );
};

export const normalizeWindowsPath = (value: string): string =>
  win32.normalize(value.replace(/^\\\\\?\\/, "")).replace(/[\\/]$/, "").toLowerCase();

export const sameInstallDirectory = (
  left: string,
  right: string,
  platform = process.platform
): boolean =>
  platform === "win32"
    ? normalizeWindowsPath(left) === normalizeWindowsPath(right)
    : resolve(left) === resolve(right);

export const windowsDriveLetter = (directory: string): string | null => {
  const match = /^([A-Za-z]):[\\/]/.exec(win32.normalize(directory.replace(/^\\\\\?\\/, "")));
  return match ? match[1]!.toUpperCase() : null;
};

export const canonicalWindowsPartitionDirectory = (letter: string): string =>
  `${letter.toUpperCase()}:\\OutcomeGo`;

export const windowsInstallDirectoryForDrive = (
  letter: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string => {
  const defaultDir = windowsDefaultDirectory(environment, home);
  const defaultDrive = windowsDriveLetter(defaultDir);
  const normalizedLetter = letter.trim().toUpperCase();
  if (defaultDrive && normalizedLetter === defaultDrive) return defaultDir;
  return canonicalWindowsPartitionDirectory(normalizedLetter);
};

export const canonicalizeWindowsInstallDirectory = (
  directory: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string | null => {
  if (!directory || /[\r\n\0]/.test(directory) || directory.includes("..")) return null;
  const defaultDir = windowsDefaultDirectory(environment, home);
  const normalizedTarget = normalizeWindowsPath(directory);
  if (normalizedTarget === normalizeWindowsPath(defaultDir)) return defaultDir;
  if (environment.OUTCOMEGO_HOME?.trim()) return null;
  const match = /^([a-z]):\\outcomego$/.exec(normalizedTarget);
  if (!match) return null;
  const defaultDrive = windowsDriveLetter(defaultDir);
  if (defaultDrive && match[1]!.toUpperCase() === defaultDrive) return null;
  return canonicalWindowsPartitionDirectory(match[1]!);
};

export const isAllowedWindowsInstallDirectory = (
  directory: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir()
): boolean => canonicalizeWindowsInstallDirectory(directory, environment, home) !== null;

const locationPointerPath = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
) => join(defaultInstallDirectory(environment, platform, home), INSTALLATION_LOCATION_FILENAME);

export const readInstallLocation = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string | null => {
  if (platform !== "win32" || environment.OUTCOMEGO_HOME?.trim()) return null;
  const pointer = locationPointerPath(environment, platform, home);
  if (!existsSync(pointer)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pointer, "utf8")) as {
      schemaVersion?: unknown;
      directory?: unknown;
    };
    if (parsed?.schemaVersion !== 1 || typeof parsed.directory !== "string") return null;
    return canonicalizeWindowsInstallDirectory(parsed.directory, environment, home);
  } catch {
    return null;
  }
};

export const writeInstallLocation = (
  directory: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string => {
  const defaultDir = defaultInstallDirectory(environment, platform, home);
  if (platform !== "win32" || environment.OUTCOMEGO_HOME?.trim()) {
    if (!sameInstallDirectory(directory, defaultDir, platform)) throw new Error("INVALID_INPUT");
    return defaultDir;
  }
  const canonical = canonicalizeWindowsInstallDirectory(directory, environment, home);
  if (!canonical) throw new Error("INVALID_INPUT");
  const pointer = locationPointerPath(environment, platform, home);
  if (sameInstallDirectory(canonical, defaultDir, "win32")) {
    try {
      rmSync(pointer, { force: true });
    } catch {}
    return defaultDir;
  }
  mkdirSync(defaultDir, { recursive: true });
  const temporary = `${pointer}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, directory: canonical }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporary, pointer);
  return canonical;
};

export const clearInstallLocation = (
  directory?: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): void => {
  if (platform !== "win32" || environment.OUTCOMEGO_HOME?.trim()) return;
  if (directory) {
    const stored = readInstallLocation(environment, platform, home);
    if (!stored || !sameInstallDirectory(stored, directory, "win32")) return;
  }
  try {
    rmSync(locationPointerPath(environment, platform, home), { force: true });
  } catch {}
};

export const resolveInstallDirectory = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string =>
  readInstallLocation(environment, platform, home) ??
  defaultInstallDirectory(environment, platform, home);

const environmentValues = (contents: string) => {
  const result = new Map<string, string>();
  for (const line of contents.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2");
    result.set(key, value);
  }
  return result;
};

const readInstallationAt = (directory: string): Installation | null => {
  const manifestPath = join(directory, "installation.json");
  const environmentPath = join(directory, ".env");
  const composePath = join(directory, "compose.yaml");
  if (!existsSync(manifestPath) || !existsSync(environmentPath) || !existsSync(composePath)) {
    return null;
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      version?: unknown;
      ownerUsername?: unknown;
      uninstalledAt?: unknown;
      engine?: { kind?: unknown };
    };
    if (typeof manifest.version !== "string" || !isOutcomeGoVersion(manifest.version)) return null;
    const values = environmentValues(readFileSync(environmentPath, "utf8"));
    const engine = manifest.engine?.kind ?? "external";
    if (engine !== "external" && engine !== "managed-wsl" && engine !== "managed-lima") return null;
    const pending = readPendingDeployment(directory);
    return {
      directory,
      version: manifest.version,
      engine,
      ...(typeof manifest.uninstalledAt === "string" ? { uninstalled: true } : {}),
      ...(pending ? { awaiting: pending.awaiting } : {}),
      apiPort: values.get("OUTCOMEGO_API_PORT") || "8787",
      ...(typeof manifest.ownerUsername === "string" && manifest.ownerUsername
        ? { ownerUsername: manifest.ownerUsername }
        : {}),
    };
  } catch {
    return null;
  }
};

export const readManagedInstallation = (
  environment: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): Installation | null => {
  const directory = resolveInstallDirectory(environment, platform, home);
  const resolved = readInstallationAt(directory);
  if (resolved) return resolved;
  const fallback = defaultInstallDirectory(environment, platform, home);
  if (
    !sameInstallDirectory(directory, fallback, platform) &&
    !readPendingDeployment(directory)
  ) {
    return readInstallationAt(fallback);
  }
  return null;
};

export const readPendingDeployment = (directory: string): {
  awaiting: "reboot" | "elevation";
  ownerUsername: string | null;
} | null => {
  try {
    const state = JSON.parse(readFileSync(join(directory, "deploy-state.json"), "utf8"));
    if (state.schemaVersion === 1 && (state.awaiting === "reboot" || state.awaiting === "elevation")) {
      return { awaiting: state.awaiting, ownerUsername: typeof state.ownerUsername === "string" && state.ownerUsername.length <= 256 ? state.ownerUsername : null };
    }
  } catch {}
  return null;
};

const loopbackHost = (hostname: string) =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";

export const canManageLocalInstallation = (
  serverUrl: string,
  installation: Installation | null
): boolean => {
  if (!installation) return false;
  try {
    const url = new URL(serverUrl);
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    return url.protocol === "http:" && loopbackHost(url.hostname) && port === installation.apiPort;
  } catch {
    return false;
  }
};
