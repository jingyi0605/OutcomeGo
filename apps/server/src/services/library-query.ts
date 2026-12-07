import { ApiError } from "@outcomego/contracts";
import {
  LIBRARY_SYSTEM_TAG_KEYS, decodeLibraryCursor, encodeLibraryCursor,
  type LibraryCursor, type LibraryEntryView, type LibraryLinkedOutcomeView, type LibraryListInput,
  type LibraryListResponse, type LibraryRecentResponse, type LibraryScope, type LibrarySystemTagKey,
  type LibraryTagFacetView,
} from "@outcomego/contracts/library";
import { attachmentLimitForName } from "@outcomego/contracts/media-input";
import { Prisma } from "@outcomego/db";
import { libraryVisibleChannel, readLibraryAssetRef, readLibraryFileMeta } from "@outcomego/messaging";

type Db = Prisma.TransactionClient;
type LinkedRow = { id: string; linked: boolean };
type PageRow = LinkedRow & { pinnedAt: Date | null; ts: Date };
type OutcomeIdentity = Pick<LibraryLinkedOutcomeView, "id" | "title" | "kind" | "status">;
const timestamp = (date: Date | null) => date?.toISOString() ?? null;
const outcomeIdentity = { id: true, title: true, kind: true, status: true } as const;

export const libraryOwnerFilter = (ownerId: string): Prisma.LibraryEntryWhereInput => ({
  OR: [{ ownerId: null }, { ownerId }],
});

const entryInclude = (ownerId: string) => ({
  bot: { select: { id: true, name: true, color: true, avatarPath: true, updatedAt: true } },
  outcome: { select: { ...outcomeIdentity, ownerId: true, revision: true } },
  outcomeLinks: {
    where: { outcome: { ownerId } },
    select: {
      relation: true,
      outcome: { select: { ...outcomeIdentity, parentOutcome: { select: { ...outcomeIdentity, ownerId: true } } } },
    },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  },
});
type EntryRow = Prisma.LibraryEntryGetPayload<{ include: ReturnType<typeof entryInclude> }>;

const toLinkedOutcome = (outcome: OutcomeIdentity, relation: LibraryLinkedOutcomeView["relation"]): LibraryLinkedOutcomeView =>
  ({ id: outcome.id, title: outcome.title, kind: outcome.kind, status: outcome.status, relation, removable: relation === "manual" });

const isSystemTag = (tag: string): tag is LibrarySystemTagKey => (LIBRARY_SYSTEM_TAG_KEYS as readonly string[]).includes(tag);

async function viewEntries(db: Db, ownerId: string, ids: readonly string[], matchedLinks?: readonly LinkedRow[]): Promise<LibraryEntryView[]> {
  if (!ids.length) return [];
  const rows = await db.libraryEntry.findMany({
    where: { id: { in: [...ids] }, ...libraryOwnerFilter(ownerId) }, include: entryInclude(ownerId),
  });
  const idsOf = (field: "channelId" | "outcomeId" | "outputId", filter: (entry: EntryRow) => boolean) =>
    [...new Set(rows.filter(filter).flatMap(row => row[field] ? [row[field]] : []))];
  const channelIds = idsOf("channelId", row => row.channelMessageId !== null);
  const noteIds = idsOf("outcomeId", row => row.kind === "note");
  const outputIds = idsOf("outputId", row => row.byteSize === null);
  const [channels, children, linkedRows, outputs] = await Promise.all([
    channelIds.length ? db.channel.findMany({ where: { id: { in: channelIds }, ...libraryVisibleChannel }, select: { id: true } }) : [],
    noteIds.length ? db.outcome.findMany({
      where: { ownerId, parentOutcomeId: { in: noteIds }, status: { notIn: ["archived", "cancelled"] } },
      select: { ...outcomeIdentity, parentOutcomeId: true, _count: { select: { libraryLinks: {
        where: { relation: "deliverable", entry: { trashedAt: null, ...libraryOwnerFilter(ownerId) } },
      } } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }) : [],
    matchedLinks ?? db.$queryRaw<LinkedRow[]>(Prisma.sql`
      SELECT entry."id", ${isLinkedSql(ownerId)} AS linked FROM "outcomego_library_entry" AS entry
      WHERE entry."id" IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
    `),
    outputIds.length ? db.outcomeOutput.findMany({
      where: { id: { in: outputIds }, outcome: { ownerId } }, select: { id: true, fileMeta: true },
    }) : [],
  ]);
  const availableChannels = new Set(channels.map(channel => channel.id));
  const linkedIds = new Set(linkedRows.filter(row => row.linked).map(row => row.id));
  const outputMetadata = new Map(outputs.map(output => [output.id, readLibraryFileMeta(output.fileMeta)]));
  const childGroups = new Map<string | null, Array<(typeof children)[number]>>();
  for (const child of children) {
    const group = childGroups.get(child.parentOutcomeId);
    if (group) group.push(child);
    else childGroups.set(child.parentOutcomeId, [child]);
  }
  const byId = new Map(rows.map(row => [row.id, row]));

  return ids.flatMap(id => {
    const row = byId.get(id);
    if (!row) return [];
    const sourceOutcome = row.outcome?.ownerId === ownerId ? row.outcome : null;
    const noteChildren = row.kind === "note" ? childGroups.get(row.outcomeId) ?? [] : [];
    const outcomeLinks = [
      ...(row.kind === "note" && sourceOutcome ? [toLinkedOutcome(sourceOutcome, "self")] : []),
      ...noteChildren.map(child => toLinkedOutcome(child, "child")),
      ...row.outcomeLinks.flatMap(({ relation, outcome }) => [
        toLinkedOutcome(outcome, relation),
        ...(outcome.parentOutcome?.kind === "note" && outcome.parentOutcome.ownerId === ownerId
          ? [toLinkedOutcome(outcome.parentOutcome, "parent_note")] : []),
      ]),
    ];
    const linkedOutcomes = [...new Map(outcomeLinks.map(link => [`${link.relation}:${link.id}`, link])).values()];
    const assetRef = readLibraryAssetRef(row.assetRef);
    const file = row.kind === "file" ? readLibraryFileMeta(row)
      ?? (row.outputId ? outputMetadata.get(row.outputId) : null)
      ?? (assetRef ? readLibraryFileMeta(assetRef) : null) : null;
    const outputFileUrl = row.sourceKind === "outcome_output" && sourceOutcome && row.outputId
      ? `/api/v0/outcomes/${sourceOutcome.id}/outputs/${row.outputId}/file` : null;
    const systemTags = row.systemTags.filter(tag => tag !== "sys:linked" && isSystemTag(tag)) as LibrarySystemTagKey[];
    if (linkedIds.has(row.id)) systemTags.push("sys:linked");
    return [{
      id: row.id, kind: row.kind, sourceKind: row.sourceKind, origin: row.origin,
      title: row.title, searchSnippet: row.searchSnippet,
      assetRef, file, outputFileUrl,
      canMaterialize: Boolean(outputFileUrl && !assetRef && file && file.byteSize <= attachmentLimitForName(file.fileName)),
      outcomeId: sourceOutcome?.id ?? null,
      outcomeRevision: sourceOutcome?.revision ?? null,
      outcomeStatus: sourceOutcome?.status ?? null,
      canRestore: !!row.trashedAt && (row.kind === "file" || sourceOutcome?.status === "archived" || sourceOutcome?.status === "cancelled"),
      canDeletePermanently: !!row.trashedAt && row.sourceKind === "direct_upload",
      channelId: row.channelId, channelMessageId: row.channelMessageId,
      channelAvailable: !!row.channelId && availableChannels.has(row.channelId),
      bot: row.bot ? { id: row.bot.id, name: row.bot.name, avatarColor: row.bot.color,
        hasAvatar: !!row.bot.avatarPath, updatedAt: row.bot.updatedAt.toISOString() } : null,
      systemTags, tags: row.tags, linkedOutcomes,
      noteChildSummary: row.kind === "note" ? {
        outcomeCount: noteChildren.length,
        deliverableCount: noteChildren.reduce((count, child) => count + child._count.libraryLinks, 0),
      } : null,
      pinnedAt: timestamp(row.pinnedAt), lastOpenedAt: timestamp(row.lastOpenedAt), trashedAt: timestamp(row.trashedAt),
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    }];
  });
}

export async function libraryEntryView(db: Db, ownerId: string, entryId: string) {
  return (await viewEntries(db, ownerId, [entryId]))[0] ?? null;
}

const live = Prisma.sql`entry."trashedAt" IS NULL AND (entry."kind" = 'file' OR note."status" = 'active')`;
const scopes: Record<LibraryScope, Prisma.Sql> = {
  all: live,
  notes: Prisma.sql`${live} AND entry."kind" = 'note'`,
  user_sent: Prisma.sql`${live} AND entry."kind" = 'file' AND entry."origin" = 'user'`,
  bot_sent: Prisma.sql`${live} AND entry."kind" = 'file' AND entry."origin" = 'bot'`,
  trash: Prisma.sql`entry."trashedAt" IS NOT NULL`,
};
const librarySource = Prisma.sql`
  FROM "outcomego_library_entry" AS entry
  LEFT JOIN "outcomego_outcome" AS note ON entry."kind" = 'note' AND note."id" = entry."outcomeId"
  LEFT JOIN "outcomego_bot" AS bot ON bot."id" = entry."botId"
`;

const ownerPredicate = (ownerId: string) => Prisma.sql`(entry."ownerId" IS NULL OR entry."ownerId" = ${ownerId})`;

const isLinkedSql = (ownerId: string) => Prisma.sql`
  CASE WHEN entry."kind" = 'file' THEN entry."id" = ANY(ARRAY(
    SELECT link."entryId" FROM "outcomego_library_outcome_link" AS link
    JOIN "outcomego_outcome" AS target ON target."id" = link."outcomeId" AND target."ownerId" = ${ownerId}
    WHERE target."kind" <> 'note' OR link."relation" = 'manual'
  )) ELSE (
    (entry."outcomeId" IS NOT NULL AND entry."outcomeId" = ANY(ARRAY(
      SELECT child."parentOutcomeId" FROM "outcomego_outcome" AS child
      WHERE child."parentOutcomeId" IS NOT NULL AND child."ownerId" = ${ownerId}
        AND child."status" NOT IN ('archived', 'cancelled')
    ))) OR entry."id" = ANY(ARRAY(
      SELECT link."entryId" FROM "outcomego_library_outcome_link" AS link
      JOIN "outcomego_outcome" AS target ON target."id" = link."outcomeId" AND target."ownerId" = ${ownerId}
      JOIN "outcomego_library_entry" AS linked_note ON linked_note."id" = link."entryId"
      WHERE linked_note."kind" = 'note' AND linked_note."outcomeId" IS NOT NULL
        AND link."outcomeId" <> linked_note."outcomeId"
    )) OR (entry."outcomeId" IS NOT NULL AND entry."outcomeId" = ANY(ARRAY(
      SELECT link."outcomeId" FROM "outcomego_library_outcome_link" AS link
      JOIN "outcomego_library_entry" AS material ON material."id" = link."entryId"
      WHERE link."relation" = 'manual' AND (material."ownerId" IS NULL OR material."ownerId" = ${ownerId})
    )))
  ) END
`;

export async function readLibraryHiddenBotIds(db: Db, ownerId: string): Promise<string[]> {
  const row = await db.libraryPreferences.findUnique({
    where: { ownerId },
    select: { hiddenBotIds: true },
  });
  return row?.hiddenBotIds ?? [];
}

async function listPredicate(db: Db, ownerId: string, input: LibraryListInput, hiddenBotIds: readonly string[]) {
  const predicates = [ownerPredicate(ownerId)];
  if (input.botId) predicates.push(Prisma.sql`entry."botId" = ${input.botId}::uuid`);
  else if (!input.outcomeId && hiddenBotIds.length > 0) {
    predicates.push(Prisma.sql`(entry."botId" IS NULL OR NOT (entry."botId" = ANY(ARRAY[${Prisma.join(hiddenBotIds)}]::uuid[])))`);
  }
  if (input.outcomeId) {
    const target = await db.outcome.findFirst({
      where: { id: input.outcomeId, ownerId },
      select: { id: true, kind: true, kindMeta: true, parentOutcome: { select: { id: true, kind: true, ownerId: true } } },
    });
    if (!target) throw new ApiError(404, "outcome_not_found", "Outcome not found");
    const parentNoteId = target.parentOutcome?.kind === "note" && target.parentOutcome.ownerId === ownerId ? target.parentOutcome.id : null;
    const fromGo = target.kindMeta && typeof target.kindMeta === "object" && "createdVia" in target.kindMeta
      && target.kindMeta.createdVia === "owner_go_inbox";
    const children = input.includeChildOutcomes && target.kind === "note"
      ? Prisma.sql`OR related."parentOutcomeId" = ${target.id}::uuid` : Prisma.empty;
    const sourceAttachments = fromGo && parentNoteId
      ? Prisma.sql`OR (link."outcomeId" = ${parentNoteId}::uuid AND link."relation" = 'attachment')` : Prisma.empty;
    predicates.push(Prisma.sql`(
      (entry."kind" = 'note' AND entry."outcomeId" = ${parentNoteId}::uuid)
      OR EXISTS (
        SELECT 1 FROM "outcomego_library_outcome_link" AS link
        JOIN "outcomego_outcome" AS related ON related."id" = link."outcomeId" AND related."ownerId" = ${ownerId}
        WHERE link."entryId" = entry."id" AND (link."outcomeId" = ${target.id}::uuid ${children} ${sourceAttachments})
      )
    )`);
  }
  const query = input.q?.trim();
  if (query) {
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    predicates.push(Prisma.sql`(
      entry."title" ILIKE ${pattern} OR entry."fileName" ILIKE ${pattern} OR note."description" ILIKE ${pattern}
      OR bot."name" ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM unnest(entry."tags") AS tag WHERE tag ILIKE ${pattern})
      OR entry."id" = ANY(ARRAY(
        SELECT link."entryId" FROM "outcomego_library_outcome_link" AS link
        JOIN "outcomego_outcome" AS target ON target."id" = link."outcomeId" AND target."ownerId" = ${ownerId}
        WHERE target."title" ILIKE ${pattern}
      ))
    )`);
  }
  return Prisma.join(predicates, " AND ");
}

function afterPageCursor(cursor: LibraryCursor | null, time: Prisma.Sql, isTrash: boolean) {
  if (!cursor) return Prisma.empty;
  const before = Prisma.sql`(${time}, entry."id") < (${new Date(cursor.ts)}, ${cursor.id}::uuid)`;
  if (isTrash) return Prisma.sql`AND ${before}`;
  if (!cursor.pinnedAt) return Prisma.sql`AND entry."pinnedAt" IS NULL AND ${before}`;
  const pinnedAt = new Date(cursor.pinnedAt);
  return Prisma.sql`AND (entry."pinnedAt" IS NULL OR entry."pinnedAt" < ${pinnedAt}
    OR (entry."pinnedAt" = ${pinnedAt} AND ${before}))`;
}

export async function queryLibraryList(db: Db, ownerId: string, input: LibraryListInput): Promise<LibraryListResponse> {
  const { scope = "all", sort = "recent", limit = 40 } = input;
  let cursor: LibraryCursor | null = null;
  try {
    if (input.cursor !== undefined) cursor = decodeLibraryCursor(input.cursor);
  } catch {
    throw new ApiError(400, "invalid_library_cursor", "Invalid materials page cursor");
  }
  const hiddenBotIds = await readLibraryHiddenBotIds(db, ownerId);
  const base = await listPredicate(db, ownerId, input, hiddenBotIds);
  const isTrash = scope === "trash";
  const scopeWhere = scopes[scope];
  const time = sort === "created" ? Prisma.sql`entry."createdAt"` : sort === "opened"
    ? Prisma.sql`coalesce(entry."lastOpenedAt", TIMESTAMP '0001-01-01')` : Prisma.sql`entry."updatedAt"`;
  const pinOrder = isTrash ? Prisma.empty : Prisma.sql`entry."pinnedAt" DESC NULLS LAST,`;
  const dynamicLink = isLinkedSql(ownerId);
  const tags = [...new Set(input.tags ?? [])];
  const system = tags.filter(tag => tag.startsWith("sys:") && tag !== "sys:linked");
  const custom = tags.filter(tag => !tag.startsWith("sys:"));
  const [page, facets, counts] = await Promise.all([
    db.$queryRaw<PageRow[]>(Prisma.sql`
      SELECT entry."id", entry."pinnedAt", ${time} AS ts, ${dynamicLink} AS linked ${librarySource}
      WHERE ${base} AND (${scopeWhere})
        ${system.length ? Prisma.sql`AND entry."systemTags" @> ARRAY[${Prisma.join(system)}]::text[]` : Prisma.empty}
        ${custom.length ? Prisma.sql`AND entry."tags" @> ARRAY[${Prisma.join(custom)}]::text[]` : Prisma.empty}
        ${tags.includes("sys:linked") ? Prisma.sql`AND ${dynamicLink}` : Prisma.empty}
        ${afterPageCursor(cursor, time, isTrash)}
      ORDER BY ${pinOrder} ${time} DESC, entry."id" DESC LIMIT ${limit + 1}
    `),
    db.$queryRaw<LibraryTagFacetView[]>(Prisma.sql`
      WITH matching AS MATERIALIZED (
        SELECT entry."tags", entry."systemTags", ${dynamicLink} AS "linked"
        ${librarySource} WHERE ${base} AND (${scopeWhere})
      )
      SELECT tag AS key, CASE WHEN tag LIKE 'sys:%' THEN 'system' ELSE 'custom' END AS kind, count(*)::int AS count
      FROM matching CROSS JOIN LATERAL (
        SELECT DISTINCT tag FROM unnest("tags" || "systemTags" || CASE WHEN "linked" THEN ARRAY['sys:linked']::text[] ELSE '{}'::text[] END) AS tag
      ) AS facets
      GROUP BY tag ORDER BY count DESC, tag
    `),
    db.$queryRaw<Array<Record<LibraryScope, number>>>(Prisma.sql`
      SELECT ${Prisma.join(Object.entries(scopes).map(([key, predicate]) =>
        Prisma.sql`count(*) FILTER (WHERE ${predicate})::int AS ${Prisma.raw(`"${key}"`)}`))}
      ${librarySource} WHERE ${base}
    `),
  ]);
  const pageRows = page.slice(0, limit);
  const last = pageRows.at(-1);
  const pinnedAt = isTrash ? null : last?.pinnedAt ?? null;
  return {
    items: await viewEntries(db, ownerId, pageRows.map(row => row.id), pageRows),
    nextCursor: last && page.length > limit ? encodeLibraryCursor({
      id: last.id, ts: last.ts.toISOString(), pinned: !!pinnedAt, pinnedAt: timestamp(pinnedAt),
    }) : null,
    facets,
    scopeCounts: counts[0]!,
    hiddenBotIds,
  };
}

export async function queryLibraryRecent(db: Db, ownerId: string, limit: number): Promise<LibraryRecentResponse> {
  const hiddenBotIds = await readLibraryHiddenBotIds(db, ownerId);
  const where: Prisma.LibraryEntryWhereInput = {
    AND: [
      libraryOwnerFilter(ownerId),
      { OR: [{ kind: "file" }, { outcome: { status: "active" } }] },
      ...(hiddenBotIds.length ? [{ OR: [{ botId: null }, { botId: { notIn: hiddenBotIds } }] }] : []),
    ],
    trashedAt: null, lastOpenedAt: { not: null },
  };
  const [rows, total] = await Promise.all([
    db.libraryEntry.findMany({ where, select: { id: true }, orderBy: [{ lastOpenedAt: "desc" }, { id: "desc" }], take: limit }),
    db.libraryEntry.count({ where }),
  ]);
  return { items: await viewEntries(db, ownerId, rows.map(row => row.id)), total };
}
