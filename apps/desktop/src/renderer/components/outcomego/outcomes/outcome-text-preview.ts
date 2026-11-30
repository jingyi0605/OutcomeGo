/** Extracts a concise plain-text preview from Markdown without clipping formatted content. */
export function summarizeOutputContent(
  content: string | null | undefined,
  maxLength = 180
): { preview: string; truncated: boolean } {
  if (!content) return { preview: "", truncated: false };
  const cleaned = content
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^[-_=]{3,}$/.test(line) &&
        !/^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/.test(line)
    )
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s*|>\s*|[-*+]\s+|\d+\.\s+)/, "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/^\|+|\|+$/g, "")
        .replace(/\s*\|\s*/g, " · ")
        .replace(/[`*~]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
        .trim()
    )
    .filter((line) => line.length > 0)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return { preview: "", truncated: false };
  if (cleaned.length <= maxLength) return { preview: cleaned, truncated: false };
  const slice = cleaned.slice(0, maxLength);
  const boundary = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("。"), slice.lastIndexOf("，"));
  const cut = boundary > maxLength * 0.55 ? slice.slice(0, boundary) : slice;
  return { preview: `${cut.trim()}…`, truncated: true };
}
