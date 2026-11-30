import type { LibraryEntryView } from "@outcomego/contracts/library";
import { Image as ImageIcon, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../../client/outcomego-api";
import { authHeaders } from "../../../../client/auth";
import { cn } from "../../../../lib/cn";
import { FileGlyph, fileGlyphVariant } from "../../attachment-visuals";

const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_REQUESTS = 6;
let activeThumbnailRequests = 0;
const thumbnailQueue: Array<() => void> = [];

function pumpThumbnailQueue() {
  while (activeThumbnailRequests < MAX_THUMBNAIL_REQUESTS && thumbnailQueue.length > 0) {
    activeThumbnailRequests += 1;
    thumbnailQueue.shift()!();
  }
}

function useThumbnail(entry: LibraryEntryView, enabled: boolean) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    if (
      !enabled ||
      entry.kind !== "file" ||
      entry.file?.byteSize === undefined ||
      entry.file.byteSize > MAX_THUMBNAIL_BYTES ||
      !entry.assetRef ||
      !entry.systemTags.includes("sys:image")
    ) {
      setSource(null);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    let started = false;
    const start = () => {
      started = true;
      void fetch(api.assetUrl(entry.assetRef!), {
        headers: authHeaders(),
        signal: controller.signal,
        redirect: "error",
      })
        .then((response) => {
          if (!response.ok) throw new Error(`Thumbnail request failed (${response.status})`);
          return response.blob();
        })
        .then((blob) => {
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setSource(objectUrl);
        })
        .catch(() => undefined)
        .finally(() => {
          activeThumbnailRequests = Math.max(0, activeThumbnailRequests - 1);
          pumpThumbnailQueue();
        });
    };
    thumbnailQueue.push(start);
    pumpThumbnailQueue();
    return () => {
      controller.abort();
      if (!started) {
        const index = thumbnailQueue.indexOf(start);
        if (index >= 0) thumbnailQueue.splice(index, 1);
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [enabled, entry.assetRef, entry.file?.byteSize, entry.kind, entry.systemTags]);
  return source;
}

export function LibraryFileIcon({
  entry,
  size = "md",
}: {
  entry: LibraryEntryView;
  size?: "sm" | "md" | "lg";
}) {
  const [visible, setVisible] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);
  const thumbnail = useThumbnail(entry, visible);
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([record]) => {
        if (record?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  if (thumbnail)
    return (
      <span
        ref={containerRef}
        aria-hidden="true"
        className={cn(
          "library-file-icon overflow-hidden rounded-lg border border-border bg-subtle",
          size === "sm" && "size-8",
          size === "md" && "size-10",
          size === "lg" && "size-16"
        )}
      >
        <img alt="" className="size-full object-cover" src={thumbnail} />
      </span>
    );
  if (entry.kind === "note")
    return (
      <span
        ref={containerRef}
        aria-hidden="true"
        className={cn(
          "library-file-icon grid place-items-center rounded-lg border border-border bg-subtle text-foreground-secondary",
          size === "sm" && "size-8",
          size === "md" && "size-10",
          size === "lg" && "size-16"
        )}
      >
        <FileText className={size === "lg" ? "size-7" : "size-5"} strokeWidth={1.6} />
      </span>
    );
  return (
    <span ref={containerRef}>
      <FileGlyph
        variant={fileGlyphVariant(entry.file?.fileName ?? entry.title)}
        className={cn(size === "sm" && "scale-90", size === "lg" && "scale-125")}
      />
      <ImageIcon className="sr-only" aria-hidden="true" />
    </span>
  );
}
