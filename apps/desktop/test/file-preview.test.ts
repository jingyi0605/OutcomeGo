import { describe, expect, test } from "bun:test";
import type { AssetRef } from "@outcomego/contracts";
import {
  attachmentPreviewKind,
  formatAttachmentBytes,
} from "../src/renderer/lib/attachment-preview";
import {
  canOpenAssetLocally,
  parseAssetOpenAction,
  preferredAssetApplication,
} from "../src/renderer/lib/open-asset";

const asset = (fileName: string, mimeType: string, kind: AssetRef["kind"] = "file"): AssetRef => ({
  assetId: "a".repeat(64),
  fileName,
  mimeType,
  byteSize: 1_024,
  kind,
});

describe("OutcomeGo-compatible attachment previews", () => {
  test("routes every supported document and media family to its renderer", () => {
    expect(attachmentPreviewKind(asset("brief.docx", "application/octet-stream"))).toBe("docx");
    expect(attachmentPreviewKind(asset("report.pdf", "application/pdf", "pdf"))).toBe("pdf");
    expect(attachmentPreviewKind(asset("model.xlsx", "application/octet-stream"))).toBe("table");
    expect(attachmentPreviewKind(asset("notes.md", "text/plain", "text"))).toBe("markdown");
    expect(attachmentPreviewKind(asset("data.json", "application/json", "text"))).toBe("json");
    expect(attachmentPreviewKind(asset("clip.mp4", "video/mp4", "video"))).toBe("video");
    expect(attachmentPreviewKind(asset("voice.wav", "audio/wav", "audio"))).toBe("audio");
    expect(attachmentPreviewKind(asset("example.py", "application/octet-stream"))).toBe("text");
    expect(attachmentPreviewKind(asset("dashboard.html", "application/octet-stream"))).toBe("text");
  });

  test("formats compact binary sizes used on file cards", () => {
    expect(formatAttachmentBytes(912)).toBe("912 B");
    expect(formatAttachmentBytes(1_024)).toBe("1 kB");
    expect(formatAttachmentBytes(1_572_864)).toBe("1.5 MB");
  });

  test("offers local opening for documents and media but excludes launchable file types", () => {
    for (const name of ["联系人.XLSX", "Meeting notes.md", "brief.docx", "photo.png"]) {
      expect(canOpenAssetLocally(name)).toBe(true);
    }
    for (const name of ["report.pdf.exe", "notes．command", "shortcut.lnk", "launcher.desktop", "COM1.xlsx"]) {
      expect(canOpenAssetLocally(name)).toBe(false);
    }
  });

  test("uses the OS default or the first compatible app when no default is available", () => {
    const applications = [
      { id: "first", name: "Preview", icon: null },
      { id: "preferred", name: "Books", icon: null },
    ];
    const catalog = { applications, defaultId: "preferred", canOpenDefault: true, canChooseAnother: false };
    expect(preferredAssetApplication(catalog)?.id).toBe("preferred");
    expect(preferredAssetApplication({ ...catalog, defaultId: null })).toBeUndefined();
    expect(preferredAssetApplication({ ...catalog, defaultId: null, canOpenDefault: false })?.id).toBe("first");
  });

  test("the open action accepts opaque app identities and rejects raw launch paths", () => {
    const id = "a".repeat(64);
    expect(parseAssetOpenAction({ kind: "application", id })).toEqual({ kind: "application", id });
    expect(parseAssetOpenAction({ kind: "application", id: "/Applications/Preview.app" })).toBeNull();
    expect(parseAssetOpenAction({ kind: "application", path: "C:\\Program Files\\App.exe" })).toBeNull();
    expect(parseAssetOpenAction({ kind: "reveal" })).toEqual({ kind: "reveal" });
  });
});
