import { posix } from "node:path";
import { AssetRef } from "@outcomego/contracts";
import { deriveLibrarySystemTags, type LibraryFileMetaView } from "@outcomego/contracts/library";
import { attachmentLimitForName } from "@outcomego/contracts/media-input";
import {
  lockAssetReferences,
  Prisma,
  type ChannelMessage,
  type Outcome,
  type OutcomeHumanReceipt,
  type OutcomeOutput,
  type PrismaClient,
} from "@outcomego/db";
import type { AssetStore } from "./asset-store";
import { syncOutcomeNoteMemory } from "./outcome-note-memory";
import { materializeOutputAsset, resolveOutcomeOutputFile } from "./outcome-output-assets";

type Tx = Prisma.TransactionClient;
type MessageSource = Pick<ChannelMessage, "id" | "channelId" | "sender" | "senderBotId" | "metadata" | "createdAt" | "clientId">;
type FileEntry = Prisma.LibraryEntryUncheckedCreateInput & { kind: "file" };
type AttachmentWarning = (field: string) => void;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const libraryVisibleChannel = {
  archivedAt: null,
  members: { some: { bot: { status: { not: "archived" }, subagentIdentity: { is: null } } } },
} satisfies Prisma.ChannelWhereInput;

export function readLibraryAssetRef(value: unknown): AssetRef | null {
  if (!asRecord(value)) return null;
  try {
    return AssetRef.make(value as AssetRef);
  } catch {
    return null;
  }
}

function refsFrom(values: readonly unknown[], onInvalid?: AttachmentWarning): AssetRef[] {
  const byId = new Map<string, AssetRef>();
  for (const value of values) {
    const ref = readLibraryAssetRef(value);
    if (!ref) onInvalid?.("attachment");
    else if (!byId.has(ref.assetId)) byId.set(ref.assetId, ref);
  }
  return [...byId.values()];
}

export function extractMessageAttachments(metadata: unknown, onInvalid?: AttachmentWarning): AssetRef[] {
  const record = asRecord(metadata);
  if (!record) {
    if (metadata !== null && metadata !== undefined) onInvalid?.("metadata");
    return [];
  }
  const { attachments, attachment } = record;
  if (attachments != null && !Array.isArray(attachments)) onInvalid?.("attachments");
  return refsFrom([
    ...(Array.isArray(attachments) ? attachments : []),
    ...(attachment != null ? [attachment] : []),
  ], onInvalid);
}

function messageOrigin(message: MessageSource) {
  const metadata = asRecord(message.metadata);
  if (message.clientId?.startsWith("a2a:in:") || (metadata && Object.hasOwn(metadata, "fromAgent"))) return null;
  if (message.sender === "user" && message.senderBotId === null) return "user";
  if (message.sender === "agent") return "bot";
  return null;
}

function fileFields(file: LibraryFileMetaView, assetRef: AssetRef | null, isDeliverable = false) {
  return {
    fileName: file.fileName,
    mimeType: file.mimeType,
    byteSize: file.byteSize <= 2_147_483_647 ? file.byteSize : null,
    ...(assetRef ? { assetId: assetRef.assetId, assetRef: { ...assetRef } } : {}),
    systemTags: deriveLibrarySystemTags({ ...file, isDeliverable }),
  };
}

function upsertFile(tx: Tx, create: FileEntry) {
  return tx.libraryEntry.upsert({
    where: { dedupeKey: create.dedupeKey },
    create,
    update: {
      assetId: create.assetId,
      assetRef: create.assetRef,
      fileName: create.fileName,
      mimeType: create.mimeType,
      byteSize: create.byteSize,
      systemTags: create.systemTags,
      searchSnippet: create.searchSnippet,
    },
    select: { id: true },
  });
}

export async function indexLibraryMessage(tx: Tx, message: MessageSource, onInvalid?: AttachmentWarning) {
  const origin = messageOrigin(message);
  if (!origin) return;
  const assets = extractMessageAttachments(message.metadata, onInvalid);
  if (!assets.length || !await tx.channel.findFirst({
    where: { id: message.channelId, ...libraryVisibleChannel },
    select: { id: true },
  })) return;
  for (const asset of assets) {
    await upsertFile(tx, {
      ...fileFields(asset, asset),
      ownerId: null,
      kind: "file",
      sourceKind: "channel_message",
      origin,
      botId: origin === "bot" ? message.senderBotId : null,
      channelId: message.channelId,
      channelMessageId: message.id,
      dedupeKey: `msg:${message.id}:${asset.assetId}`,
      title: asset.fileName,
      createdAt: message.createdAt,
      updatedAt: message.createdAt,
    });
  }
}

export async function clearLibraryChannel(tx: Tx, channelId: string) {
  const source = Prisma.sql`entry."sourceKind" = 'channel_message' AND (
    entry."channelId" = ${channelId}::uuid OR entry."channelMessageId" IN (
      SELECT "id" FROM "outcomego_channel_message" WHERE "channelId" = ${channelId}::uuid
    )
  )`;
  await tx.$executeRaw(Prisma.sql`
    DELETE FROM "outcomego_library_entry" AS entry
    WHERE ${source} AND NOT EXISTS (
      SELECT 1 FROM "outcomego_library_outcome_link" AS link WHERE link."entryId" = entry."id"
    )
  `);
  await tx.$executeRaw(Prisma.sql`
    UPDATE "outcomego_library_entry" AS entry SET "channelId" = NULL, "channelMessageId" = NULL
    WHERE ${source}
  `);
}

export async function trashLibraryEntriesForArchivedBots(
  tx: Tx,
  botIds: readonly string[],
  trashedAt = new Date(),
): Promise<void> {
  const uniqueIds = [...new Set(botIds)];
  if (uniqueIds.length === 0) return;

  const pendingBots = await tx.bot.findMany({
    where: { id: { in: uniqueIds }, status: "archived", libraryTrashedAt: null },
    select: { id: true },
  });
  const ids = pendingBots.map(bot => bot.id);
  if (ids.length === 0) return;

  const botActors = ids.map(id => `bot:${id}`);
  const activeNotes = await tx.outcome.findMany({
    where: {
      kind: "note",
      status: "active",
      OR: [
        { createdBy: { in: botActors } },
        { createdBy: { startsWith: "bot:" }, botId: { in: ids } },
        { libraryEntries: { some: { kind: "note", botId: { in: ids } } } },
      ],
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });

  for (const { id: noteId } of activeNotes) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`outcome:${noteId}`}))`;
    const current = await tx.outcome.findUnique({ where: { id: noteId } });
    if (!current || current.kind !== "note" || current.status !== "active") continue;
    const updated = await tx.outcome.update({
      where: { id: noteId, revision: current.revision },
      data: { status: "archived", revision: { increment: 1 }, updatedAt: trashedAt },
    });
    await indexLibraryOutcome(tx, updated, { previous: current });
    await syncOutcomeNoteMemory(tx, updated);
    await tx.event.create({
      data: { topic: "goal.updated", entityId: noteId, payload: { outcomeId: noteId } },
    });
  }

  await tx.libraryEntry.updateMany({
    where: { botId: { in: ids }, trashedAt: null },
    data: { trashedAt },
  });

  const dmChannels = await tx.channel.findMany({
    where: { directKey: { in: botActors } },
    select: { id: true },
  });
  const dmChannelIds = dmChannels.map(channel => channel.id);
  if (dmChannelIds.length > 0) {
    await tx.libraryEntry.updateMany({
      where: {
        sourceKind: "channel_message",
        channelId: { in: dmChannelIds },
        trashedAt: null,
        outcomeLinks: {
          none: {
            outcome: { status: { notIn: ["archived", "cancelled"] } },
          },
        },
      },
      data: { trashedAt },
    });
  }

  await tx.$executeRaw(Prisma.sql`
    UPDATE "outcomego_library_preferences"
    SET "hiddenBotIds" = ARRAY(
      SELECT value
      FROM unnest("hiddenBotIds") WITH ORDINALITY AS item(value, ordinality)
      WHERE NOT (value = ANY(ARRAY[${Prisma.join(ids)}]::text[]))
      ORDER BY ordinality
    ),
    "updatedAt" = ${trashedAt}
    WHERE "hiddenBotIds" && ARRAY[${Prisma.join(ids)}]::text[]
  `);

  await tx.bot.updateMany({
    where: { id: { in: ids }, libraryTrashedAt: null },
    data: { libraryTrashedAt: trashedAt },
  });
}

const linked = (tx: Tx, entryId: string, outcomeId: string, relation: "attachment" | "deliverable" | "receipt") =>
  tx.libraryOutcomeLink.createMany({ data: { entryId, outcomeId, relation }, skipDuplicates: true });

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
function outcomeOrigin(outcome: Outcome) {
  if (!outcome.createdBy.startsWith("bot:")) return { origin: "user" as const, botId: null };
  const creator = outcome.createdBy.slice(4);
  return { origin: "bot" as const, botId: uuid.test(creator) ? creator : outcome.botId };
}

async function syncNote(tx: Tx, outcome: Outcome, previous: Outcome | undefined, backfill: boolean) {
  const dedupeKey = `note:${outcome.id}`;
  if (outcome.kind !== "note") {
    if (backfill || previous?.kind === "note") await tx.libraryEntry.deleteMany({ where: { dedupeKey } });
    return;
  }
  const owner = outcomeOrigin(outcome);
  const botId = owner.botId && await tx.bot.findUnique({
    where: { id: owner.botId },
    select: { id: true },
  }) ? owner.botId : null;
  const trash = outcome.status === "archived" || outcome.status === "cancelled";
  const synced = {
    title: outcome.title,
    searchSnippet: outcome.description.slice(0, 500),
    tags: outcome.tags.filter(tag => !/^sys:/i.test(tag.trim())),
    trashedAt: trash ? outcome.cancelledAt ?? outcome.updatedAt : null,
  };
  const contentChanged = previous?.kind === "note" && (previous.title !== outcome.title ||
    previous.description !== outcome.description || JSON.stringify(previous.tags) !== JSON.stringify(outcome.tags));
  await tx.libraryEntry.upsert({
    where: { dedupeKey },
    create: {
      ...synced,
      ...owner,
      botId,
      ownerId: outcome.ownerId,
      kind: "note",
      sourceKind: "outcome_note",
      dedupeKey,
      outcomeId: outcome.id,
      createdAt: outcome.createdAt,
      updatedAt: outcome.updatedAt,
      lastOpenedAt: !backfill && !previous ? outcome.createdAt : null,
    },
    update: {
      ...synced,
      ...(trash && previous && ["archived", "cancelled"].includes(previous.status) ? { trashedAt: undefined } : {}),
      ...(!backfill && contentChanged ? { updatedAt: outcome.updatedAt } : {}),
    },
  });
}

function reusableFile(tx: Tx, assetId: string, ownerId: string, options?: { uploadName: string }) {
  return tx.libraryEntry.findFirst({
    where: {
      kind: "file",
      assetId,
      OR: [{ ownerId: null }, { ownerId }],
      ...(options ? { sourceKind: "direct_upload", fileName: options.uploadName, trashedAt: null }
        : { sourceKind: { not: "direct_upload" } }),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
}

export async function indexLibraryOutcome(tx: Tx, outcome: Outcome, options?: {
  previous?: Outcome;
  backfill?: boolean;
  useDirectUploads?: boolean;
  onInvalid?: AttachmentWarning;
}) {
  const { previous, backfill = false, useDirectUploads = false, onInvalid } = options ?? {};
  await syncNote(tx, outcome, previous, backfill);
  if (previous && JSON.stringify(previous.attachments) === JSON.stringify(outcome.attachments)) return;
  if (!Array.isArray(outcome.attachments)) onInvalid?.("attachments");
  const assets = refsFrom(Array.isArray(outcome.attachments) ? outcome.attachments : [], onInvalid);
  if (!assets.length && !previous && !backfill) return;

  await lockAssetReferences(tx, assets.map(asset => `asset:${asset.assetId}`));
  const existing = await tx.libraryOutcomeLink.findMany({
    where: { outcomeId: outcome.id, relation: "attachment" },
    select: { id: true, entry: { select: { id: true, assetId: true, sourceKind: true } } },
  });
  const desired = new Set(assets.map(asset => asset.assetId));
  const removed = existing.filter(({ entry }) => !entry.assetId || !desired.has(entry.assetId));
  if (removed.length) {
    await tx.libraryOutcomeLink.deleteMany({ where: { id: { in: removed.map(({ id }) => id) } } });
    await tx.libraryEntry.deleteMany({ where: {
      id: { in: removed.map(({ entry }) => entry.id) },
      sourceKind: "outcome_attachment",
      outcomeLinks: { none: {} },
    } });
  }

  const retained = new Set(existing.map(({ entry }) => entry.assetId));
  const owner = outcomeOrigin(outcome);
  const botId = owner.botId && await tx.bot.findUnique({ where: { id: owner.botId }, select: { id: true } }) ? owner.botId : null;
  const goSource = useDirectUploads || asRecord(outcome.kindMeta)?.createdVia === "owner_go_inbox";
  for (const asset of assets) {
    if (retained.has(asset.assetId)) continue;
    const reused = (goSource ? await reusableFile(tx, asset.assetId, outcome.ownerId, { uploadName: asset.fileName }) : null)
      ?? await reusableFile(tx, asset.assetId, outcome.ownerId);
    const entry = reused ?? await upsertFile(tx, {
      ...owner,
      ...fileFields(asset, asset),
      botId,
      ownerId: outcome.ownerId,
      kind: "file",
      sourceKind: "outcome_attachment",
      dedupeKey: `outcome-att:${outcome.id}:${asset.assetId}`,
      outcomeId: outcome.id,
      title: asset.fileName,
      createdAt: backfill ? outcome.createdAt : outcome.updatedAt,
      updatedAt: outcome.updatedAt,
    });
    await linked(tx, entry.id, outcome.id, "attachment");
  }
}

export function readLibraryFileMeta(value: unknown): LibraryFileMetaView | null {
  const record = asRecord(value);
  if (!record || typeof record.fileName !== "string" || !record.fileName ||
    typeof record.mimeType !== "string" || !record.mimeType ||
    typeof record.byteSize !== "number" || !Number.isSafeInteger(record.byteSize) || record.byteSize < 0) return null;
  return { fileName: record.fileName, mimeType: record.mimeType, byteSize: record.byteSize };
}

export async function indexLibraryOutput(tx: Tx, output: OutcomeOutput, ownerId: string, botId: string) {
  if (output.kind !== "file") return;
  const asset = readLibraryAssetRef(output.assetRef);
  const file = asset ?? readLibraryFileMeta(output.fileMeta);
  const title = file?.fileName ?? (output.contentRef ? posix.basename(output.contentRef) : output.title);
  const entry = await upsertFile(tx, {
    ...(file ? fileFields(file, asset, true) : {
      fileName: title,
      systemTags: deriveLibrarySystemTags({ fileName: title, isDeliverable: true }),
    }),
    ownerId,
    kind: "file",
    sourceKind: "outcome_output",
    origin: "bot",
    botId,
    dedupeKey: `output:${output.id}`,
    title,
    outcomeId: output.outcomeId,
    outputId: output.id,
    workItemId: output.workItemId,
    createdAt: output.createdAt,
    updatedAt: output.createdAt,
  });
  await linked(tx, entry.id, output.outcomeId, "deliverable");
}

const receiptExtensions: Record<string, string> = {
  "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv",
  "application/json": "json", "application/zip": "zip", "image/jpeg": "jpg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

function receiptFileName(assetId: string, mimeType: string) {
  const extension = receiptExtensions[mimeType] ?? /^(?:image|audio|video)\/([a-z0-9]{1,15})$/.exec(mimeType)?.[1] ?? "bin";
  return `receipt-${assetId.slice(0, 8)}.${extension}`;
}

export async function indexLibraryReceipt(tx: Tx, receipt: OutcomeHumanReceipt, ownerId: string,
  assets: Pick<AssetStore, "metadata">, onInvalid?: AttachmentWarning) {
  if (!Array.isArray(receipt.assetRefs)) {
    onInvalid?.("assetRefs");
    return;
  }
  const assetIds = new Set<string>();
  for (const raw of receipt.assetRefs) {
    const assetId = typeof raw === "string" ? /^asset:([a-f0-9]{64})$/.exec(raw)?.[1] : undefined;
    if (assetId) assetIds.add(assetId);
    else onInvalid?.("assetRefs");
  }
  await lockAssetReferences(tx, [...assetIds].map(assetId => `asset:${assetId}`));
  for (const assetId of assetIds) {
    const existing = await reusableFile(tx, assetId, ownerId);
    if (existing) {
      await linked(tx, existing.id, receipt.outcomeId, "receipt");
      continue;
    }
    const metadata = await assets.metadata(assetId);
    const fileName = receiptFileName(assetId, metadata.mimeType);
    const asset = AssetRef.make({ ...metadata, fileName });
    const entry = await upsertFile(tx, {
      ...fileFields(asset, asset),
      ownerId,
      kind: "file",
      sourceKind: "human_receipt",
      origin: "user",
      dedupeKey: `receipt:${receipt.id}:${assetId}`,
      title: fileName,
      outcomeId: receipt.outcomeId,
      receiptId: receipt.id,
      createdAt: receipt.submittedAt,
      updatedAt: receipt.submittedAt,
    });
    await linked(tx, entry.id, receipt.outcomeId, "receipt");
  }
}

const BACKFILL_BATCH_SIZE = 200;
type CreatedCursor = { id: string; createdAt: Date };

const afterCreation = (cursor?: CreatedCursor) => cursor ? {
  OR: [
    { createdAt: { gt: cursor.createdAt } },
    { createdAt: cursor.createdAt, id: { gt: cursor.id } },
  ],
} : {};

async function backfillBatches<Row>(
  fetchBatch: (cursor?: Row) => Promise<Row[]>,
  index: (row: Row) => Promise<void>,
) {
  let cursor: Row | undefined;
  for (;;) {
    const rows = await fetchBatch(cursor);
    for (const row of rows) await index(row);
    if (rows.length < BACKFILL_BATCH_SIZE) return;
    cursor = rows.at(-1);
    await new Promise<void>(done => setImmediate(done));
  }
}

type BackfillWarning = (event: string, data: Record<string, unknown>) => void;
type BackfillContext = { sourceKind: string; dedupeKey: string; messageId?: string; outcomeId?: string };

export async function backfillLibraryEntries({
  prisma, assets, workspaceRoot, warn = console.warn,
}: {
  prisma: PrismaClient;
  assets: Pick<AssetStore, "metadata" | "ingestSource" | "normalizeRefs">;
  workspaceRoot: string;
  warn?: BackfillWarning;
}): Promise<void> {
  const safely = async (context: BackfillContext, index: (onInvalid: AttachmentWarning) => Promise<unknown>) => {
    try {
      await index(field => warn("library.backfill.invalid_source", { ...context, field }));
    } catch (error) {
      warn("library.backfill.source_failed", {
        ...context, code: (error as { code?: string })?.code ?? "unexpected_error",
      });
    }
  };

  await backfillBatches<MessageSource & { sequence: bigint }>(
    cursor => prisma.$queryRaw(Prisma.sql`
      SELECT message."id", message."channelId", message."sender"::text AS "sender", message."senderBotId",
             message."metadata", message."createdAt", message."clientId", message."sequence"
      FROM "outcomego_channel_message" AS message
      JOIN "outcomego_channel" AS channel ON channel."id" = message."channelId"
      WHERE message."sequence" > ${cursor?.sequence ?? 0n}
        AND channel."archivedAt" IS NULL
        AND (message."sender" = 'agent' OR (message."sender" = 'user' AND message."senderBotId" IS NULL))
        AND NOT (message."metadata" ? 'fromAgent')
        AND (jsonb_typeof(message."metadata") <> 'object' OR message."metadata" ?| ARRAY['attachments', 'attachment'])
        AND EXISTS (
          SELECT 1 FROM "outcomego_channel_member" AS member
          JOIN "outcomego_bot" AS bot ON bot."id" = member."botId" AND bot."status" <> 'archived'
          WHERE member."channelId" = channel."id" AND NOT EXISTS (
            SELECT 1 FROM "outcomego_subagent" AS subagent WHERE subagent."childBotId" = bot."id"
          )
        )
      ORDER BY message."sequence" ASC
      LIMIT ${BACKFILL_BATCH_SIZE}
    `),
    message => safely({ sourceKind: "channel_message", dedupeKey: `msg:${message.id}`, messageId: message.id },
      onInvalid => prisma.$transaction(tx => indexLibraryMessage(tx, message, onInvalid))),
  );

  await backfillBatches(
    (cursor?: OutcomeOutput) => prisma.outcomeOutput.findMany({
      where: { kind: "file", ...afterCreation(cursor) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: BACKFILL_BATCH_SIZE,
    }),
    output => {
      const context = { sourceKind: "outcome_output", dedupeKey: `output:${output.id}`, outcomeId: output.outcomeId };
      return safely(context, async () => {
        let fileMeta = readLibraryFileMeta(output.fileMeta);
        if (!fileMeta && output.contentRef) {
          try {
            fileMeta = (await resolveOutcomeOutputFile(workspaceRoot, output)).fileMeta;
          } catch (error) {
            warn("library.backfill.output_unavailable", {
              ...context, code: (error as { code?: string })?.code ?? "unexpected_error",
            });
          }
        }
        await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT "id" FROM "outcomego_outcome_output" WHERE "id" = ${output.id}::uuid FOR UPDATE`;
          const current = await tx.outcomeOutput.findUnique({
            where: { id: output.id },
            include: { outcome: { select: { ownerId: true } }, workItem: { select: { botId: true } } },
          });
          if (!current) return;
          if (fileMeta && current.contentRef === output.contentRef && !readLibraryFileMeta(current.fileMeta)) {
            const record = await tx.outcomeOutput.updateMany({
              where: { id: output.id, contentRef: output.contentRef, fileMeta: { equals: Prisma.DbNull } },
              data: { fileMeta: { ...fileMeta } },
            });
            if (record.count) current.fileMeta = { ...fileMeta };
          }
          await indexLibraryOutput(tx, current, current.outcome.ownerId, current.workItem.botId);
        });
        if (!output.assetRef && fileMeta && fileMeta.byteSize <= attachmentLimitForName(fileMeta.fileName)) {
          await materializeOutputAsset({
            prisma, assets, workspaceRoot, outcomeId: output.outcomeId, workItemId: output.workItemId, outputId: output.id,
          });
        }
      });
    },
  );

  await backfillBatches(
    (cursor?: CreatedCursor) => prisma.outcome.findMany({
      where: afterCreation(cursor), select: { id: true, createdAt: true, kind: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: BACKFILL_BATCH_SIZE,
    }),
    item => safely({
      sourceKind: item.kind === "note" ? "outcome_note" : "outcome_attachment",
      dedupeKey: `${item.kind === "note" ? "note" : "outcome-att"}:${item.id}`, outcomeId: item.id,
    }, onInvalid => prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`outcome:${item.id}`}))`;
      const outcome = await tx.outcome.findUnique({ where: { id: item.id } });
      if (outcome) await indexLibraryOutcome(tx, outcome, { backfill: true, onInvalid });
    })),
  );

  type ReceiptRow = OutcomeHumanReceipt & { outcome: { ownerId: string } };
  await backfillBatches(
    (cursor?: ReceiptRow) => prisma.outcomeHumanReceipt.findMany({
      where: cursor ? {
        OR: [{ submittedAt: { gt: cursor.submittedAt } }, { submittedAt: cursor.submittedAt, id: { gt: cursor.id } }],
      } : {},
      include: { outcome: { select: { ownerId: true } } },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }], take: BACKFILL_BATCH_SIZE,
    }),
    receipt => safely({ sourceKind: "human_receipt", dedupeKey: `receipt:${receipt.id}`, outcomeId: receipt.outcomeId },
      onInvalid => prisma.$transaction(tx => indexLibraryReceipt(tx, receipt, receipt.outcome.ownerId, assets, onInvalid))),
  );

  await backfillBatches<CreatedCursor>(
    cursor => prisma.bot.findMany({
      where: { status: "archived", libraryTrashedAt: null, ...afterCreation(cursor) },
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BACKFILL_BATCH_SIZE,
    }),
    bot => safely({ sourceKind: "archived_bot", dedupeKey: `archived-bot:${bot.id}` }, () =>
      prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "outcomego_bot" WHERE "id" = ${bot.id}::uuid FOR UPDATE`;
        await trashLibraryEntriesForArchivedBots(tx, [bot.id], new Date());
      })),
  );
}
