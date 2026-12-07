import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import {
  LIBRARY_SCOPES,
  LibraryCustomTags,
  LibraryListInput,
  LibraryPreferencesInput,
  decodeLibraryCursor,
  decodeLibraryCursorJson,
  deriveLibrarySystemTags,
  encodeLibraryCursor,
  encodeLibraryCursorJson,
  type LibraryCursor,
  type LibrarySystemTagKey,
} from "@outcomego/contracts/library";
import type { OutcomeOutputView, OutputView } from "@outcomego/contracts/outcomes";

describe("library system tags", () => {
  const cases: [LibrarySystemTagKey, string, string][] = [
    ["sys:slides", "计划.PPTX", "application/vnd.ms-powerpoint"],
    ["sys:sheet", "预算.numbers", "text/csv; charset=UTF-8"],
    ["sys:doc", "报告.pages", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["sys:image", "图标.heif", "image/png"],
    ["sys:site_code", "Dockerfile", "application/json"],
    ["sys:media", "录音.opus", "audio/ogg"],
    ["sys:archive", "备份.tar.xz", "application/x-7z-compressed"],
  ];

  test.each(cases)("%s derives from extensions and MIME independently", (tag, fileName, mimeType) => {
    expect(deriveLibrarySystemTags({ fileName })).toEqual([tag]);
    expect(deriveLibrarySystemTags({ mimeType })).toEqual([tag]);
  });

  test("uses the documented priority and handles notes and deliverables", () => {
    expect(deriveLibrarySystemTags({ fileName: "report.csv", mimeType: "application/pdf", isDeliverable: true }))
      .toEqual(["sys:sheet", "sys:deliverable"]);
    expect(deriveLibrarySystemTags({ isDeliverable: true })).toEqual(["sys:deliverable"]);
    expect(deriveLibrarySystemTags({ kind: "note", fileName: "note.md" })).toEqual([]);
    expect(deriveLibrarySystemTags({ fileName: "opaque", mimeType: "application/octet-stream" })).toEqual([]);
  });
});

test("custom tags trim, deduplicate and enforce the count, length and reserved prefix", () => {
  const decode = Schema.decodeUnknownSync(LibraryCustomTags);
  expect(decode([" 中文,标签 ", "中文,标签", "字".repeat(40)])).toEqual(["中文,标签", "字".repeat(40)]);
  expect(decode(Array.from({ length: 50 }, (_, index) => `tag-${index}`))).toHaveLength(50);
  for (const bad of [[" "], ["字".repeat(41)], [" Sys:doc "], Array(51).fill("tag")]) {
    expect(() => decode(bad)).toThrow();
  }
});

test("list inputs accept the four categories and trash, repeated tags and bounded limits", () => {
  const decode = Schema.decodeUnknownSync(LibraryListInput);
  for (const scope of LIBRARY_SCOPES) {
    expect(decode({ scope, tags: ["sys:slides", "Q3,汇报"], limit: 100 })).toEqual({
      scope, tags: ["sys:slides", "Q3,汇报"], limit: 100,
    });
  }
  expect(() => decode({ scope: "pdf" })).toThrow();
  expect(() => decode({ limit: 101 })).toThrow();
  expect(() => decode({ tags: ["sys:unknown"] })).toThrow();
});

test("cursors use UTF-8 base64url and enforce the keyset payload", () => {
  const payload = { title: "季度汇报 💾" };
  const encoded = encodeLibraryCursorJson(payload);
  expect(encoded).toMatch(/^[a-z0-9_-]+$/i);
  expect(decodeLibraryCursorJson(encoded)).toEqual(payload);

  const cursor = {
    pinned: true,
    pinnedAt: "2026-11-30T12:00:00.000Z",
    ts: "2026-11-29T12:00:00.000Z",
    id: "00000000-0000-4000-a000-000000000001",
  } satisfies LibraryCursor;
  expect(decodeLibraryCursor(encodeLibraryCursor(cursor))).toEqual(cursor);
  for (const bad of ["", "!", "e30=", "_w", encoded, encodeLibraryCursorJson({ ...cursor, pinnedAt: null }),
    encodeLibraryCursorJson({ ...cursor, ts: "2026-02-30T12:00:00.000Z" })]) {
    expect(() => decodeLibraryCursor(bad)).toThrow("invalid_library_cursor");
  }
});

test("older outcome outputs remain valid without material fields", () => {
  const output: OutputView = {
    id: "output",
    workItemId: "work-item",
    runId: null,
    kind: "file",
    title: "Report",
    content: null,
    contentRef: "report.pdf",
    createdAt: "2026-11-30T12:00:00.000Z",
  };
  const updated: OutcomeOutputView = output;
  expect(updated.fileMeta).toBeUndefined();
  expect(updated.assetRef).toBeUndefined();
});

test("library preferences validate UUIDs, deduplicate hiddenBotIds, and bound list size", () => {
  const decode = Schema.decodeUnknownSync(LibraryPreferencesInput);
  const a = "00000000-0000-4000-a000-000000000001";
  const b = "00000000-0000-4000-a000-000000000002";
  expect(decode({ hiddenBotIds: [a, b, a] })).toEqual({ hiddenBotIds: [a, b] });
  expect(decode({ hiddenBotIds: [] })).toEqual({ hiddenBotIds: [] });
  expect(() => decode({ hiddenBotIds: ["not-a-uuid"] })).toThrow();
  expect(() => decode({ hiddenBotIds: [], extra: true })).toThrow();
});
