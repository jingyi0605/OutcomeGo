import type { AssetRef } from "@outcomego/contracts";
import type { LibraryEntryView } from "@outcomego/contracts/library";
import { api } from "../../../../client/outcomego-api";
import { authHeaders } from "../../../../client/auth";
import { downloadAttachments } from "../../file-attachment";

export function isLibraryArchive(entry: LibraryEntryView): boolean {
  return entry.systemTags.includes("sys:archive");
}

export async function downloadLibraryFile(entry: Pick<LibraryEntryView, "assetRef" | "outputFileUrl" | "file">) {
  if (entry.assetRef) {
    await downloadAttachments([entry.assetRef]);
    return;
  }
  if (!entry.outputFileUrl) return;
  const request = { fileName: entry.file?.fileName ?? "attachment", url: `${api.baseUrl}${entry.outputFileUrl}?download=1` };
  if (window.outcomego?.files?.downloadAll) {
    await window.outcomego.files.downloadAll([request]);
    return;
  }
  const response = await fetch(request.url, {
    headers: authHeaders(),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const objectUrl = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = request.fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

export async function materializeLibraryAsset(entry: LibraryEntryView): Promise<AssetRef | null> {
  if (entry.assetRef) return entry.assetRef;
  if (!entry.canMaterialize) return null;
  const result = await api.library.materializeEntry(entry.id);
  return result.assetRef;
}
