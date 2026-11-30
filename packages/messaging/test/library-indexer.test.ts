import { expect, test } from "bun:test";
import type { ChannelMessage, Outcome, OutcomeHumanReceipt, OutcomeOutput, Prisma } from "@outcomego/db";
import type { AssetRef } from "@outcomego/contracts";
import {
  extractMessageAttachments, indexLibraryMessage, indexLibraryOutcome, indexLibraryOutput, indexLibraryReceipt,
} from "../src/library-indexer";

const date = new Date("2026-11-01T10:00:00Z");
const updated = new Date("2026-11-02T10:00:00Z");
const pdf: AssetRef = { assetId: "a".repeat(64), fileName: "report.pdf", mimeType: "application/pdf", byteSize: 20, kind: "pdf" };
const sheet: AssetRef = { assetId: "b".repeat(64), fileName: "report.csv", mimeType: "text/csv", byteSize: 30, kind: "text" };
const draft = { ...sheet, assetId: "c".repeat(64) };

test("extracts only valid top-level plural and legacy singular attachments", () => {
  const warnings: string[] = [];
  expect(extractMessageAttachments({
    attachments: [pdf, { ...pdf, byteSize: -1 }, { ...pdf, fileName: "duplicate.pdf" }],
    attachment: sheet,
    imessage: { attachments: [draft] },
  }, field => warnings.push(field))).toEqual([pdf, sheet]);
  expect(extractMessageAttachments({ imessage: { attachments: [draft] } })).toEqual([]);
  expect(extractMessageAttachments({ attachments: "legacy", attachment: pdf }, field => warnings.push(field))).toEqual([pdf]);
  expect(warnings).toEqual(["attachment", "attachments"]);
});

function indexFixture(reuseId?: string) {
  const upserts: Array<{ where: { dedupeKey: string }; create: Record<string, unknown>; update: Record<string, unknown> }> = [];
  const links: Array<{ outcomeId: string; entryId: string; relation: string }> = [];
  const lookups: Prisma.LibraryEntryWhereInput[] = [];
  const deleted: unknown[] = [];
  const tx = {
    channel: { findFirst: async () => ({ id: "channel" }) },
    bot: { findUnique: async () => ({ id: "bot" }) },
    $executeRaw: async () => 0,
    libraryEntry: {
      upsert: async (request: typeof upserts[number]) => {
        upserts.push(request);
        return { id: `entry-${upserts.length}` };
      },
      findFirst: async ({ where }: { where: Prisma.LibraryEntryWhereInput }) => {
        lookups.push(where);
        return reuseId ? { id: reuseId } : null;
      },
      deleteMany: async (input: unknown) => deleted.push(input),
    },
    libraryOutcomeLink: {
      createMany: async ({ data, skipDuplicates }: { data: typeof links[number]; skipDuplicates: boolean }) => {
        expect(skipDuplicates).toBe(true);
        links.push(data);
      },
      findMany: async () => [],
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, upserts, links, lookups, deleted };
}

test("indexes only real user messages and the A2A sender, leaving file preferences unchanged on replay", async () => {
  const { tx, upserts } = indexFixture();
  const message = {
    id: "message", channelId: "channel", clientId: "msg-user", sender: "user", senderBotId: null,
    metadata: { attachment: pdf }, createdAt: date,
  } satisfies Partial<ChannelMessage>;
  await indexLibraryMessage(tx, { ...message, id: "mirror", senderBotId: "bot", clientId: "a2a:in:message" });
  await indexLibraryMessage(tx, { ...message, id: "old-mirror", metadata: { attachment: pdf, fromAgent: null } });
  await indexLibraryMessage(tx, { ...message, id: "spoofed-user", senderBotId: "bot" });
  await indexLibraryMessage(tx, message);
  await indexLibraryMessage(tx, { ...message, id: "sender", sender: "agent", senderBotId: "bot", clientId: "a2a:out:message" });
  expect(upserts.map(({ create }) => [create.channelMessageId, create.origin, create.ownerId, create.botId])).toEqual([
    ["message", "user", null, null], ["sender", "bot", null, "bot"],
  ]);
  for (const { create, update } of upserts) {
    expect(create.createdAt).toBe(date);
    expect(create.updatedAt).toBe(date);
    for (const field of ["tags", "pinnedAt", "lastOpenedAt", "trashedAt", "updatedAt", "createdAt"]) {
      expect(update).not.toHaveProperty(field);
    }
  }
});

test("Bot notes keep their own index and reuse existing assets as attachments", async () => {
  const { tx, upserts, links, lookups, deleted } = indexFixture("existing");
  const botId = crypto.randomUUID();
  const note = {
    id: "note", kind: "note", status: "active", title: "笔记", description: "字".repeat(600),
    ownerId: "owner", createdBy: `bot:${botId}`, tags: ["计划", "SyS:doc"], attachments: [pdf, pdf],
    createdAt: date, updatedAt: updated,
  } as unknown as Outcome;
  await indexLibraryOutcome(tx, note);
  expect(upserts).toHaveLength(1);
  expect(upserts[0]?.create).toMatchObject({
    kind: "note", sourceKind: "outcome_note", origin: "bot", botId, ownerId: "owner",
    tags: ["计划"], searchSnippet: "字".repeat(500), lastOpenedAt: date,
  });
  expect(lookups).toEqual([expect.objectContaining({
    assetId: pdf.assetId, OR: [{ ownerId: null }, { ownerId: "owner" }], sourceKind: { not: "direct_upload" },
  })]);
  expect(links).toEqual([{ outcomeId: "note", entryId: "existing", relation: "attachment" }]);
  await indexLibraryOutcome(tx, { ...note, kind: "todo" }, { previous: note });
  expect(deleted).toEqual([{ where: { dedupeKey: "note:note" } }]);
});

test("receipt naming uses the known entry or falls back to an extension from the asset MIME", async () => {
  const found = indexFixture("existing");
  const receipt = {
    id: "receipt", outcomeId: "outcome", submittedAt: date,
    assetRefs: [`asset:${pdf.assetId}`, `asset:${pdf.assetId}`, `invalid:asset:${sheet.assetId}`],
  } as unknown as OutcomeHumanReceipt;
  const metadata = async () => ({
    assetId: pdf.assetId, byteSize: pdf.byteSize, mimeType: pdf.mimeType, kind: pdf.kind, createdAt: date.toISOString(),
  });
  await indexLibraryReceipt(found.tx, receipt, "owner", { metadata });
  expect(found.upserts).toHaveLength(0);
  expect(found.links).toEqual([{ entryId: "existing", outcomeId: "outcome", relation: "receipt" }]);
  const fresh = indexFixture();
  await indexLibraryReceipt(fresh.tx, receipt, "owner", { metadata });
  expect(fresh.upserts[0]?.create).toMatchObject({
    title: "receipt-aaaaaaaa.pdf", fileName: "receipt-aaaaaaaa.pdf", systemTags: ["sys:doc"],
    origin: "user", sourceKind: "human_receipt", updatedAt: date,
  });
  expect(fresh.links).toEqual([{ entryId: "entry-1", outcomeId: "outcome", relation: "receipt" }]);
});

test("unmaterialized files have their format and deliverable tags and keep metadata on the index", async () => {
  const { tx, upserts, links } = indexFixture();
  await indexLibraryOutput(tx, {
    id: "output", outcomeId: "outcome", workItemId: "item", kind: "file", title: "report.pptx",
    fileMeta: { fileName: "report.pptx", mimeType: "application/octet-stream", byteSize: 50_000_000 },
    contentRef: "outcomes/outcome/item/report.pptx", assetRef: null, createdAt: date, content: null,
    runId: null, dedupeKey: "file:item:report.pptx",
  } satisfies OutcomeOutput, "owner", "bot");
  expect(upserts[0]?.create).toMatchObject({
    dedupeKey: "output:output", origin: "bot", sourceKind: "outcome_output", ownerId: "owner", botId: "bot",
    systemTags: ["sys:slides", "sys:deliverable"], byteSize: 50_000_000, fileName: "report.pptx",
  });
  expect(links).toEqual([{ entryId: "entry-1", outcomeId: "outcome", relation: "deliverable" }]);
});
