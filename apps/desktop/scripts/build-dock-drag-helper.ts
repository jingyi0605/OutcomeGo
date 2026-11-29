import { resolve } from "node:path";

const desktop = resolve(import.meta.dir, "..");
if (process.platform !== "win32") {
  console.log("Windows helpers: skipped (Windows only)");
  process.exit(0);
}

const architectures: Record<string, string> = { x64: "amd64", arm64: "arm64" };
const requested = process.env.OUTCOMEGO_WIN_HELPER_ARCH ?? process.arch;
const goArch = architectures[requested];
if (!goArch) throw new Error(`Unsupported Windows helper architecture: ${requested}`);

const go = Bun.which("go");
if (!go) {
  const message = "Windows helpers: Go is not installed, so native file app discovery and drag detection are unavailable";
  if (process.env.CI || process.env.OUTCOMEGO_REQUIRE_WIN_HELPER === "1") throw new Error(message);
  console.warn(`${message} (install Go 1.21 or newer to build it)`);
  process.exit(0);
}

for (const [source, name] of [["windows-drag", "dock-drag"], ["windows-open", "file-open"]] as const) {
  const output = resolve(desktop, `dist-electron/${name}.exe`);
  const child = Bun.spawn([go, "build", "-trimpath", "-ldflags", "-s -w", "-o", output, "."], {
    cwd: resolve(desktop, "native", source),
    env: { ...process.env, GOOS: "windows", GOARCH: goArch, CGO_ENABLED: "0" },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw new Error(`${name}: go build failed`);
  console.log(`${name}: built ${output}`);
}
