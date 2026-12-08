import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import type { AssetRef } from "@outcomego/contracts";
import { attachmentLimitForName } from "@outcomego/contracts/media-input";
import { createPrismaClient, type Prisma } from "@outcomego/db";
import { AssetStore, backfillLibraryEntries, materializeOutputAssets, settleOutcomeWorkItem } from "@outcomego/messaging";
import { AppService } from "../src/app-service";
import { BotService } from "../src/services/bot-service";
import { ChannelLibraryService } from "../src/services/channel-library";
import { ExternalInboundMessageService } from "../src/services/external-messaging/inbound";
import { HumanReceiptService } from "../src/services/human-receipt-service";
import { HumanWorkService } from "../src/services/human-work-service";
import { LibraryService } from "../src/services/library-service";
import { createHarness, entry, message } from "./external-messaging/fixtures";
import { expectApiError, libraryFixture } from "./fixtures/library/fixture";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!databaseUrl)("backfills historical library sources in order and replays without overwriting user state", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "outcomego-library-backfill-"));
  const prisma = createPrismaClient(databaseUrl!);
  const assets = new AssetStore({ root: join(workspaceRoot, "assets"), allowedFileRoots: [workspaceRoot] });
  const ownerId = `library-backfill:${crypto.randomUUID()}`;
  const botId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const archivedChannelId = crypto.randomUUID();
  const entriesWhere = { OR: [{ ownerId }, { channelId: { in: [channelId, archivedChannelId] } }] };
  const linksWhere = { outcome: { ownerId } };
  const existingEntries = () => prisma.libraryEntry.findMany({ where: entriesWhere, orderBy: { id: "asc" } });
  const existingLinks = () => prisma.libraryOutcomeLink.findMany({ where: linksWhere, orderBy: { id: "asc" } });
  const warnings: Array<{ event: string; data: Record<string, unknown> }> = [];
  const backfill = () => backfillLibraryEntries({
    prisma, assets, workspaceRoot,
    warn: (event, data) => warnings.push({ event, data }),
  });
  const createdAt = new Date("2024-01-01T09:00:00Z");
  const updatedAt = new Date("2024-01-03T09:00:00Z");
  const cancelledAt = new Date("2024-01-02T09:00:00Z");
  const messageAt = new Date("2024-01-04T09:00:00Z");
  const submittedAt = new Date("2024-01-05T09:00:00Z");

  try {
    const ingest = (fileName: string) => assets.ingestBytes({
      fileName, mimeType: "text/plain", bytes: Buffer.from(`${ownerId}/${fileName}`),
    });
    const chatAsset = await ingest("historical-chat.txt");
    const outcomeAsset = await ingest("historical-attachment.txt");
    const receiptAsset = await ingest("historical-receipt.txt");
    const batchAsset = await ingest("historical-batch.txt");
    const excludedAsset = await ingest("historical-excluded.txt");
    const outputBytes = Buffer.from(`${ownerId}/historical-output.txt`);
    const outputAsset = {
      assetId: createHash("sha256").update(outputBytes).digest("hex"),
      fileName: "historical-output.txt",
      mimeType: "text/plain",
      byteSize: outputBytes.length,
      kind: "text",
    } satisfies AssetRef;

    await prisma.bot.create({ data: { id: botId, name: "Backfill fixture Bot", status: "active", defaultDirectory: workspaceRoot } });
    await prisma.channel.create({ data: {
      id: channelId, kind: "bot_dm", name: "Historical DM", directKey: `bot:${botId}`,
      members: { create: { botId, ordinal: 0 } },
    } });
    await prisma.channel.create({ data: {
      id: archivedChannelId, kind: "group", name: "Archived history", archivedAt: updatedAt,
      members: { create: { botId, ordinal: 0 } },
    } });
    const message = { channelId, content: "Historical attachment", createdAt: messageAt };
    const malformed = await prisma.channelMessage.create({ data: {
      ...message, sender: "user", metadata: "malformed metadata",
    } });
    await prisma.channelMessage.createMany({ data: Array.from({ length: 200 }, () => ({
      ...message, sender: "user", metadata: { attachments: [batchAsset] },
    })) });
    const chat = await prisma.channelMessage.create({ data: {
      ...message, sender: "user", metadata: { attachment: chatAsset },
    } });
    const excluded = [
      { ...message, sender: "user" as const, senderBotId: botId, metadata: { attachments: [excludedAsset] } },
      { ...message, sender: "user" as const, metadata: { fromAgent: { id: botId }, attachments: [excludedAsset] } },
      { ...message, sender: "agent" as const, senderBotId: botId, metadata: { imessage: { attachments: [excludedAsset] } } },
      { ...message, sender: "user" as const, channelId: archivedChannelId, metadata: { attachments: [excludedAsset] } },
    ];
    await prisma.channelMessage.createMany({ data: excluded });

    const historicalOutcome = { ownerId, botId, createdAt, updatedAt };
    const goal = await prisma.outcome.create({ data: {
      ...historicalOutcome, title: "Historical goal", attachments: [chatAsset, outcomeAsset],
    } });
    const archived = await prisma.outcome.create({ data: {
      ...historicalOutcome, kind: "note", title: "Archived historical note", status: "archived",
      tags: ["archive", "sys:doc"], attachments: [outputAsset],
    } });
    const cancelled = await prisma.outcome.create({ data: {
      ...historicalOutcome, kind: "note", title: "Cancelled historical note", status: "cancelled",
      cancelledAt, createdBy: `bot:${botId}`,
    } });
    const revision = await prisma.outcomeContractRevision.create({ data: {
      outcomeId: goal.id, revision: 1, goal: [], boundaries: {}, executionBotId: botId,
      contentHash: ownerId, createdBy: `user:${ownerId}`,
    } });
    const workItem = { outcomeId: goal.id, contractRevisionId: revision.id, botId, status: "completed" as const };
    const agent = await prisma.outcomeWorkItem.create({ data: {
      ...workItem, executorType: "agent", title: "Historical output task", ordinal: 1,
    } });
    const human = await prisma.outcomeWorkItem.create({ data: {
      ...workItem, executorType: "human", title: "Historical receipt task", ordinal: 2,
    } });
    const outputDirectory = `outcomes/${goal.id}/${agent.id}`;
    const contentRef = `${outputDirectory}/${outputAsset.fileName}`;
    await mkdir(join(workspaceRoot, outputDirectory), { recursive: true });
    await writeFile(join(workspaceRoot, contentRef), outputBytes);
    const output = await prisma.outcomeOutput.create({ data: {
      outcomeId: goal.id, workItemId: agent.id, kind: "file", title: outputAsset.fileName,
      contentRef, dedupeKey: `file:${agent.id}:${contentRef}`, createdAt: messageAt,
    } });
    const receipt = await prisma.outcomeHumanReceipt.create({ data: {
      outcomeId: goal.id, workItemId: human.id, sequence: 1, submittedBy: `user:${ownerId}`,
      payload: {}, assetRefs: [chatAsset, outcomeAsset, receiptAsset].map(asset => `asset:${asset.assetId}`),
      submittedAt,
    } });

    expect(await existingEntries()).toHaveLength(0);
    await backfill();

    const entries = await existingEntries();
    const byKey = new Map(entries.map(entry => [entry.dedupeKey, entry]));
    const chatEntry = byKey.get(`msg:${chat.id}:${chatAsset.assetId}`);
    const outcomeEntry = byKey.get(`outcome-att:${goal.id}:${outcomeAsset.assetId}`);
    const outputEntry = byKey.get(`output:${output.id}`);
    const receiptEntry = byKey.get(`receipt:${receipt.id}:${receiptAsset.assetId}`);
    expect(entries).toHaveLength(206);
    expect(entries.filter(entry => entry.assetId === batchAsset.assetId)).toHaveLength(200);
    expect(entries.some(entry => entry.assetId === excludedAsset.assetId)).toBe(false);
    expect(entries.some(entry => entry.channelMessageId === malformed.id)).toBe(false);
    expect(warnings).toContainEqual({
      event: "library.backfill.invalid_source",
      data: expect.objectContaining({
        sourceKind: "channel_message", messageId: malformed.id, dedupeKey: `msg:${malformed.id}`, field: "metadata",
      }),
    });
    expect(chatEntry).toMatchObject({
      sourceKind: "channel_message", origin: "user", ownerId: null, createdAt: messageAt, updatedAt: messageAt,
    });
    expect(outcomeEntry).toMatchObject({
      sourceKind: "outcome_attachment", origin: "user", botId: null, ownerId, createdAt, updatedAt,
    });
    expect(outputEntry).toMatchObject({
      sourceKind: "outcome_output", origin: "bot", botId, ownerId, assetRef: outputAsset,
      systemTags: expect.arrayContaining(["sys:doc", "sys:deliverable"]), createdAt: messageAt, updatedAt: messageAt,
    });
    expect(await prisma.outcomeOutput.findUniqueOrThrow({ where: { id: output.id } })).toMatchObject({
      assetRef: outputAsset,
      fileMeta: { fileName: outputAsset.fileName, mimeType: outputAsset.mimeType, byteSize: outputAsset.byteSize },
    });
    expect(receiptEntry).toMatchObject({
      sourceKind: "human_receipt", origin: "user", ownerId, assetId: receiptAsset.assetId,
      fileName: `receipt-${receiptAsset.assetId.slice(0, 8)}.txt`, createdAt: submittedAt, updatedAt: submittedAt,
    });
    expect(byKey.get(`note:${archived.id}`)).toMatchObject({
      kind: "note", tags: ["archive"], createdAt, updatedAt, trashedAt: updatedAt,
    });
    expect(byKey.get(`note:${cancelled.id}`)).toMatchObject({
      kind: "note", origin: "bot", botId, createdAt, updatedAt, trashedAt: cancelledAt,
    });
    const links = await existingLinks();
    expect(links.map(({ entryId, outcomeId, relation }) => ({ entryId, outcomeId, relation }))).toEqual(
      expect.arrayContaining([
        { entryId: chatEntry!.id, outcomeId: goal.id, relation: "attachment" },
        { entryId: chatEntry!.id, outcomeId: goal.id, relation: "receipt" },
        { entryId: outcomeEntry!.id, outcomeId: goal.id, relation: "attachment" },
        { entryId: outcomeEntry!.id, outcomeId: goal.id, relation: "receipt" },
        { entryId: outputEntry!.id, outcomeId: goal.id, relation: "deliverable" },
        { entryId: outputEntry!.id, outcomeId: archived.id, relation: "attachment" },
        { entryId: receiptEntry!.id, outcomeId: goal.id, relation: "receipt" },
      ]),
    );
    expect(links).toHaveLength(7);

    const userState = { tags: ["keep this tag"], pinnedAt: submittedAt, lastOpenedAt: submittedAt, trashedAt: submittedAt };
    await prisma.libraryEntry.update({ where: { id: chatEntry!.id }, data: userState });
    const fileName = "renamed-in-history.txt";
    await prisma.channelMessage.update({ where: { id: chat.id }, data: {
      metadata: { attachment: { ...chatAsset, fileName } },
    } });
    const beforeReplay = await existingEntries();
    await backfill();
    expect(await existingEntries()).toEqual(beforeReplay.map(entry => entry.id === chatEntry!.id ? {
      ...entry, fileName, assetRef: { ...chatAsset, fileName }, ...userState,
    } : entry));
    expect(await existingLinks()).toEqual(links);
  } finally {
    try {
      await prisma.$transaction([
        prisma.libraryEntry.deleteMany({ where: entriesWhere }),
        prisma.outcome.deleteMany({ where: { ownerId } }),
        prisma.channel.deleteMany({ where: { id: { in: [channelId, archivedChannelId] } } }),
        prisma.bot.deleteMany({ where: { id: botId } }),
      ]);
    } finally {
      await prisma.$disconnect();
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }
}, 30_000);

const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe.skipIf(!databaseUrl)("live materials indexing and service behavior", () => {
  let fixture: Awaited<ReturnType<typeof libraryFixture>>;
  let materials: LibraryService;

  beforeEach(async () => {
    fixture = await libraryFixture(databaseUrl!);
    materials = new LibraryService(fixture.prisma, fixture.assets, fixture.outcomes, fixture.workspaceRoot);
  });
  afterEach(async () => { await fixture?.close(); });

  test("indexes user and Bot DM attachments and only the sender projection of an A2A send", async () => {
    const { prisma, messaging, channels, workspaceRoot, marker } = fixture;
    const source = await fixture.bot();
    const target = await fixture.bot();
    const dmAsset = await fixture.asset("owner-dm.txt");
    const clientId = fixture.mutation().clientRequestId;
    await Effect.runPromise(channels.sendDirectMessage(source.conversationId, {
      clientId, content: "Read my document", attachments: [dmAsset],
    }));
    const dm = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId: dmAsset.assetId } });
    expect(dm).toMatchObject({ origin: "user", ownerId: null, botId: null, channelId: source.channelId, systemTags: ["sys:doc"] });

    const context = await fixture.context(source);
    const filePath = join(workspaceRoot, "bot-dm.txt");
    await writeFile(filePath, `${marker} Bot attachment`);
    const input = { type: "attachment" as const, url: pathToFileURL(filePath).href };
    expect((await messaging.sendVisible(context, input)).acknowledgement).toMatchObject({ sent: true });
    expect((await messaging.sendVisible(context, input)).acknowledgement).toMatchObject({ duplicate: true });
    const sent = await prisma.channelMessage.findFirstOrThrow({ where: { channelId: source.channelId, clientId: `tool:${context.callId}` } });
    expect(await prisma.libraryEntry.findMany({ where: { channelMessageId: sent.id } })).toMatchObject([
      { origin: "bot", sourceKind: "channel_message", ownerId: null, botId: source.id, fileName: "bot-dm.txt" },
    ]);

    const callId = fixture.mutation().clientRequestId;
    const imagePath = join(workspaceRoot, "peer.png");
    const image = Buffer.concat([tinyPng, Buffer.from(marker)]);
    await writeFile(imagePath, image);
    await messaging.sendToAgent({ ...context, callId }, {
      target_id: target.id, message: "Attached peer image", images: [{ url: pathToFileURL(imagePath).href }],
    });
    const projections = await prisma.channelMessage.findMany({ where: { clientId: { in: [`a2a:out:${callId}`, `a2a:in:${callId}`] } } });
    expect(projections).toHaveLength(2);
    const outbound = projections.find(row => row.clientId === `a2a:out:${callId}`);
    const inbound = projections.find(row => row.clientId === `a2a:in:${callId}`);
    expect(inbound).toMatchObject({ sender: "user", senderBotId: source.id, channelId: target.channelId, metadata: { fromAgent: { id: source.id } } });
    expect(await prisma.libraryEntry.findMany({ where: { channelMessageId: { in: projections.map(row => row.id) } } })).toMatchObject([
      { origin: "bot", botId: source.id, channelMessageId: outbound?.id, systemTags: ["sys:image"] },
    ]);
  });

  test("indexes external inbound attachments only once on provider replay", async () => {
    const harness = await createHarness();
    const bytes = Buffer.concat([tinyPng, Buffer.from(fixture.marker)]);
    const assetId = createHash("sha256").update(bytes).digest("hex");
    let home: string | undefined;
    try {
      const bot = await harness.bot();
      const connection = await harness.connection();
      const binding = await harness.bind(connection.id, bot.id);
      home = await harness.home(bot.id);
      const service = new ExternalInboundMessageService({
        prisma: harness.prisma, messaging: harness.messaging, assets: harness.assets, exchange: harness.exchange,
        computerFetch: async () => Response.json({ ok: true }), interruptRun: async () => {},
      });
      harness.exchange.files.set("library-image", bytes);
      const incoming = entry(message({ media: [{
        exchangeName: "library-image", fileName: "external.png", mimeType: "image/png", byteSize: bytes.length, sha256: assetId,
      }] }));
      const context = { binding: { id: binding.id, botId: bot.id, connectionId: connection.id }, platform: "chat", platformLabel: "Chat" };
      expect(await service.accept(context, incoming)).toMatchObject({ status: "accepted" });
      await service.accept(context, incoming);
      const source = await harness.prisma.channelMessage.findFirstOrThrow({ where: { externalReceipts: { some: { connectionId: connection.id } } } });
      expect(await harness.prisma.libraryEntry.findMany({ where: { assetId } })).toMatchObject([
        { ownerId: null, channelId: home, channelMessageId: source.id, origin: "user", botId: null, fileName: "external.png" },
      ]);
    } finally {
      try {
        await harness.prisma.libraryEntry.deleteMany({ where: { assetId } });
        if (home) await harness.prisma.event.deleteMany({ where: { payload: { path: ["channelId"], equals: home } } });
      } finally {
        await harness.cleanup();
      }
    }
  });

  test("links the goal-mode message and Go intake note to one attachment and unindexes a converted note", async () => {
    const { prisma, channels, outcomes, actor, marker } = fixture;
    const bot = await fixture.bot();
    const asset = await fixture.asset("goal-mode.txt");
    const title = `${marker} goal`;
    const input = { content: title, attachments: [asset], goalMode: true, clientId: fixture.mutation().clientRequestId };
    await Effect.runPromise(channels.sendDirectMessage(bot.conversationId, input));
    await Effect.runPromise(channels.sendDirectMessage(bot.conversationId, input));
    const goal = await prisma.outcome.findFirstOrThrow({ where: { title, botId: bot.id } });
    const shared = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId: asset.assetId } });
    expect(shared).toMatchObject({ sourceKind: "channel_message", origin: "user", botId: null });
    const { outcome: note } = await Effect.runPromise(outcomes.createIntake({ text: `${marker} intake`, attachments: [asset], ...fixture.mutation() }, actor));
    const getLinks = () => prisma.libraryOutcomeLink.findMany({ where: { entryId: shared.id }, select: { outcomeId: true, relation: true } });
    expect(await prisma.libraryEntry.count({ where: { assetId: asset.assetId } })).toBe(1);
    expect(await getLinks()).toEqual(expect.arrayContaining([
      { outcomeId: goal.id, relation: "attachment" }, { outcomeId: note.id, relation: "attachment" },
    ]));
    expect(await getLinks()).toHaveLength(2);
    const noteKey = `note:${note.id}`;
    expect(await prisma.libraryEntry.findUnique({ where: { dedupeKey: noteKey } })).toMatchObject({ kind: "note" });
    const converted = await Effect.runPromise(outcomes.convert(note.id, {
      targetKind: "todo", expectedRevision: note.revision, ...fixture.mutation(),
    }, actor));
    expect(converted.outcome).toMatchObject({ id: note.id, kind: "todo", attachments: [asset] });
    expect(await prisma.libraryEntry.findUnique({ where: { dedupeKey: noteKey } })).toBeNull();
    expect(await getLinks()).toHaveLength(2);
  });

  test("removes replaced Outcome attachments and only unlinked group files when deleting the group", async () => {
    const { prisma, channels, outcomes, actor } = fixture;
    const bot = await fixture.bot();
    const room = await fixture.channel("group", bot.id);
    const linked = await fixture.asset("linked-group.txt");
    const unlinked = await fixture.asset("unlinked-group.txt");
    const replaced = await fixture.asset("replaced-outcome.txt");
    const send = { content: "Fixture attachments", attachments: [linked, unlinked], clientId: fixture.mutation().clientRequestId };
    await Effect.runPromise(channels.sendGroupMessage(room.id, send));
    const initial = await prisma.libraryEntry.findMany({ where: { channelId: room.id }, orderBy: { fileName: "asc" } });
    expect(initial).toMatchObject([
      { fileName: linked.fileName, origin: "user", botId: null }, { fileName: unlinked.fileName, origin: "user", botId: null },
    ]);
    const goal = await fixture.createOutcome({ kind: "standard", title: "Group attachment goal", botId: bot.id, attachments: [linked, replaced] });
    expect(await prisma.libraryEntry.findFirst({ where: { assetId: replaced.assetId } })).toMatchObject({
      origin: "user", botId: null, sourceKind: "outcome_attachment",
    });
    await Effect.runPromise(outcomes.update(goal.id, { attachments: [linked], expectedRevision: goal.revision, ...fixture.mutation() }, actor));
    expect(await prisma.libraryEntry.findFirst({ where: { assetId: replaced.assetId } })).toBeNull();
    expect(await prisma.libraryOutcomeLink.findMany({ where: { outcomeId: goal.id } })).toMatchObject([{ entryId: initial[0]!.id, relation: "attachment" }]);

    expect(await Effect.runPromise(channels.deleteGroup(room.id))).toEqual({ deleted: true, channelId: room.id });
    expect(await prisma.libraryEntry.findUnique({ where: { id: initial[1]!.id } })).toBeNull();
    expect(await prisma.libraryEntry.findUnique({ where: { id: initial[0]!.id }, include: { outcomeLinks: true } })).toMatchObject({
      channelId: null, channelMessageId: null, outcomeLinks: [{ outcomeId: goal.id, relation: "attachment" }],
    });
  });

  test("indexes settled files before assetization and submits human receipts with reuse and a filename fallback", async () => {
    const { prisma, messaging, assets, workspaceRoot, actor } = fixture;
    const bot = await fixture.bot();
    const chatAsset = await fixture.asset("known-receipt.txt");
    const receiptAsset = await fixture.asset("unknown-receipt.txt");
    await Effect.runPromise(fixture.channels.sendDirectMessage(bot.conversationId, {
      content: "Earlier attachment", attachments: [chatAsset], clientId: fixture.mutation().clientRequestId,
    }));
    const goal = await fixture.createOutcome({ kind: "standard", title: "Fixture delivery", botId: bot.id, attachments: [chatAsset] });
    const revision = await fixture.approveFixtureContract(goal.id, bot.id);
    const item = await prisma.outcomeWorkItem.create({ data: {
      outcomeId: goal.id, contractRevisionId: revision.id, botId: bot.id, executorType: "agent", status: "running", title: "Produce a file", ordinal: 1,
    } });
    const { runId } = await fixture.context(bot, item.id);
    const outputDir = join(workspaceRoot, "outcomes", goal.id, item.id);
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, "delivery.txt"), "Delivered file");
    const scope = await prisma.$transaction(tx => settleOutcomeWorkItem(tx, runId, { messaging, workspaceRoot }));
    expect(scope).toEqual({ outcomeId: goal.id, workItemId: item.id });
    const output = await prisma.outcomeOutput.findFirstOrThrow({ where: { workItemId: item.id, kind: "file" } });
    const getIndex = () => prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `output:${output.id}` }, include: { outcomeLinks: true } });
    expect(await getIndex()).toMatchObject({
      origin: "bot", botId: bot.id, sourceKind: "outcome_output", assetRef: null, fileName: "delivery.txt", byteSize: 14,
      systemTags: expect.arrayContaining(["sys:doc", "sys:deliverable"]), outcomeLinks: [{ outcomeId: goal.id, relation: "deliverable" }],
    });
    await materializeOutputAssets({ prisma, assets, workspaceRoot, ...scope! });
    const outputAsset = (await prisma.outcomeOutput.findUniqueOrThrow({ where: { id: output.id } })).assetRef;
    expect(outputAsset).toMatchObject({ fileName: "delivery.txt", byteSize: 14 });
    expect(await getIndex()).toMatchObject({ assetRef: outputAsset });

    const knowledge = { resolve: async () => [] };
    const human = new HumanWorkService(prisma, knowledge);
    const card = await prisma.$transaction(tx => human.createCard(tx, {
      outcomeId: goal.id, expectedContractRevision: 1, requestedByWorkItemId: item.id, references: [],
      card: { title: "Check output", purpose: "Collect evidence", steps: ["Attach the evidence"], evidenceRequirements: [
        { criterionOrdinal: 1, label: "Evidence", kind: "asset" },
      ] },
    }, actor));
    await human.start(card.workItemId, { expectedContractRevision: 1, ...fixture.mutation() }, actor);
    const receipts = new HumanReceiptService(prisma, assets, knowledge, messaging);
    const input = { expectedContractRevision: 1, ...fixture.mutation(), assetRefs: [chatAsset, receiptAsset].map(asset => `asset:${asset.assetId}`) };
    const submitted = await receipts.submit(card.workItemId, input, actor);
    expect(await receipts.submit(card.workItemId, input, actor)).toEqual(submitted);
    expect(await prisma.libraryEntry.findMany({ where: { assetId: chatAsset.assetId }, include: { outcomeLinks: true } })).toMatchObject([
      { fileName: chatAsset.fileName, sourceKind: "channel_message", outcomeLinks: expect.arrayContaining([
        expect.objectContaining({ outcomeId: goal.id, relation: "attachment" }),
        expect.objectContaining({ outcomeId: goal.id, relation: "receipt" }),
      ]) },
    ]);
    expect(await prisma.libraryEntry.findMany({ where: { assetId: receiptAsset.assetId }, include: { outcomeLinks: true } })).toMatchObject([
      { sourceKind: "human_receipt", receiptId: submitted.id, fileName: `receipt-${receiptAsset.assetId.slice(0, 8)}.txt`,
        origin: "user", outcomeLinks: [{ outcomeId: goal.id, relation: "receipt" }] },
    ]);
  });

  test("mounts materials beside the existing channel library for required and disabled authentication", async () => {
    const { prisma, ownerId, foreignOwnerId, marker, workspaceRoot } = fixture;
    const bot = await fixture.bot();
    const sharedPath = join(workspaceRoot, `${marker}-shared.txt`);
    const sharedContent = Buffer.from(`${marker} shared content`);
    const assetId = createHash("sha256").update(sharedContent).digest("hex");
    await writeFile(sharedPath, sharedContent);
    await fixture.messaging.sendVisible(await fixture.context(bot), { type: "attachment", url: pathToFileURL(sharedPath).href });
    const rows = await prisma.libraryEntry.createManyAndReturn({ data: [ownerId, "local", foreignOwnerId].map(owner => ({
      ownerId: owner, kind: "file", sourceKind: "direct_upload", origin: "user",
      dedupeKey: `${marker}:${owner}`, title: `${marker} ${owner}`,
    })) });
    const shared = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId } });
    const env = { DATABASE_URL: databaseUrl!, OUTCOMEGO_WORKSPACE_ROOT: workspaceRoot, OUTCOMEGO_AGENT_DATA_ROOT: join(workspaceRoot, "agent-data") };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    for (const [mode, owner] of [["required", ownerId], ["disabled", "local"]] as const) {
      let app: AppService;
      try {
        Object.assign(process.env, env);
        app = new AppService(mode);
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      try {
        expect(app.materials).toBeInstanceOf(LibraryService);
        expect(app.library).toBeInstanceOf(ChannelLibraryService);
        const listed = await app.materials.list(owner, { q: marker });
        expect(listed.items.map(item => item.id).sort()).toEqual([shared.id, rows.find(row => row.ownerId === owner)!.id].sort());
        expect((await Effect.runPromise(app.library.list(bot.channelId))).items).toMatchObject([
          { attachment: { assetId } },
        ]);
      } finally {
        await app.eventWakeup.stop();
        await app.agentData.stopWatching();
        await app.plugins.close();
        await app.prisma.$disconnect();
      }
    }
  });

  test("classifies notes and files and searches full text, literal wildcards, Bot names, linked titles and tags", async () => {
    const { prisma, ownerId, marker, outcomes } = fixture;
    const bot = await fixture.bot(`${marker} Orion Walker`);
    const uniqueText = `${marker} 100%_done`;
    const body = `${"First page. ".repeat(60)}${uniqueText}`;
    const note = await fixture.createOutcome({ kind: "note", title: `${marker} note`, description: body, tags: ["季度,资料"] });
    const { outcome: botNote } = await Effect.runPromise(outcomes.create({
      kind: "note", title: `${marker} Bot note`, ...fixture.mutation(),
    }, `bot:${bot.id}`, { ownerId }));
    const goal = await fixture.createOutcome({ kind: "standard", botId: bot.id, title: `${marker} Linked Atlas` });
    const file = { ownerId, kind: "file" as const, sourceKind: "outcome_attachment" as const };
    const [userFile, botFile, wildcardNoise, trashed] = await prisma.libraryEntry.createManyAndReturn({ data: [
      { ...file, origin: "user", title: `${marker} Filed report`, dedupeKey: `${marker}:user`, tags: ["季度,资料"], systemTags: ["sys:doc"] },
      { ...file, origin: "bot", botId: bot.id, title: `${marker} Image`, dedupeKey: `${marker}:bot`, systemTags: ["sys:image"] },
      { ...file, origin: "user", title: `${marker} 100XYdone`, dedupeKey: `${marker}:wildcard-noise`, tags: ["other"], systemTags: ["sys:doc"] },
      { ...file, origin: "user", title: `${marker} Trash`, dedupeKey: `${marker}:trash`, trashedAt: new Date() },
    ] });
    await prisma.libraryOutcomeLink.create({ data: { entryId: userFile!.id, outcomeId: goal.id, relation: "attachment" } });
    const byScope = (scope: "all" | "notes" | "user_sent" | "bot_sent" | "trash") => materials.list(ownerId, { q: marker, scope });
    const all = await byScope("all");
    expect(all.scopeCounts).toEqual({ all: 5, notes: 2, user_sent: 2, bot_sent: 1, trash: 1 });
    expect((await byScope("notes")).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ outcomeId: note.id, origin: "user", bot: null }),
      expect.objectContaining({ outcomeId: botNote.id, origin: "bot", bot: expect.objectContaining({ id: bot.id, name: bot.name }) }),
    ]));
    expect((await byScope("user_sent")).items.map(item => item.id).sort()).toEqual([userFile!.id, wildcardNoise!.id].sort());
    expect((await byScope("bot_sent")).items.map(item => item.id)).toEqual([botFile!.id]);
    expect((await byScope("trash")).items.map(item => item.id)).toEqual([trashed!.id]);
    expect((await materials.list(ownerId, { q: uniqueText })).items).toMatchObject([{ outcomeId: note.id }]);
    expect((await materials.list(ownerId, { q: uniqueText })).items[0]!.searchSnippet).not.toContain(uniqueText);
    expect((await materials.list(ownerId, { q: "Orion Walker", botId: bot.id, scope: "bot_sent" })).items).toMatchObject([{ id: botFile!.id }]);
    expect((await materials.list(ownerId, { q: "Linked Atlas" })).items).toMatchObject([{ id: userFile!.id }]);
    expect((await materials.list(ownerId, { q: "季度," })).items.map(item => item.kind).sort()).toEqual(["file", "note"]);

    const filtered = await materials.list(ownerId, { q: marker, scope: "user_sent", tags: ["sys:doc", "sys:linked", "季度,资料"] });
    expect(filtered.items).toMatchObject([{ id: userFile!.id, systemTags: ["sys:doc", "sys:linked"] }]);
    expect(filtered.facets).toEqual(expect.arrayContaining([
      { key: "sys:doc", kind: "system", count: 2 }, { key: "sys:linked", kind: "system", count: 1 },
      { key: "季度,资料", kind: "custom", count: 1 }, { key: "other", kind: "custom", count: 1 },
    ]));
    expect((await materials.list(ownerId, { q: marker, scope: "user_sent", tags: ["季度,资料", "other"] })).items).toEqual([]);
  });

  test("keeps a chat entry visible after its source channel is archived", async () => {
    const bot = await fixture.bot();
    const payload = await fixture.asset(`${fixture.marker}.txt`);
    await Effect.runPromise(fixture.channels.sendDirectMessage(bot.conversationId, {
      clientId: fixture.mutation().clientRequestId, content: "Fixture channel attachment", attachments: [payload],
    }));
    const list = () => materials.list(fixture.ownerId, { q: fixture.marker });
    expect((await list()).items).toMatchObject([{ channelId: bot.channelId, channelAvailable: true }]);
    await fixture.prisma.channel.update({ where: { id: bot.channelId }, data: { archivedAt: new Date() } });
    expect((await list()).items).toMatchObject([{ channelId: bot.channelId, channelAvailable: false }]);
  });

  test("paginates with stable sort times, pin priority, and UUID tie-breaking", async () => {
    const { prisma, ownerId, marker } = fixture;
    const time = (day: number) => new Date(Date.UTC(2025, 0, day));
    const specifications = [
      { name: "pinned earlier", days: [1, 1, null], pin: 10 },
      { name: "pinned later", days: [2, 2, 1], pin: 12 },
      { name: "recent tie left", days: [3, 8, 3], pin: null },
      { name: "recent tie right", days: [4, 8, null], pin: null },
      { name: "created newest", days: [6, 5, 2], pin: null },
      { name: "opened newest", days: [5, 4, 5], pin: null },
    ] as const;
    const data = specifications.map(spec => ({
      id: crypto.randomUUID(), ownerId, kind: "file" as const, sourceKind: "direct_upload" as const, origin: "user" as const,
      title: `${marker} ${spec.name}`, dedupeKey: `${marker}:${spec.name}`,
      createdAt: time(spec.days[0]), updatedAt: time(spec.days[1]), lastOpenedAt: spec.days[2] === null ? null : time(spec.days[2]),
      pinnedAt: spec.pin === null ? null : time(spec.pin),
    }));
    await prisma.libraryEntry.createMany({ data });
    const tied = [data[2]!.id, data[3]!.id].sort().reverse();
    const pinned = [data[1]!.id, data[0]!.id];
    const order = {
      recent: [...pinned, ...tied, data[4]!.id, data[5]!.id],
      created: [...pinned, data[4]!.id, data[5]!.id, data[3]!.id, data[2]!.id],
      opened: [...pinned, data[5]!.id, data[2]!.id, data[4]!.id, data[3]!.id],
    };
    for (const sort of ["recent", "created", "opened"] as const) {
      let cursor: string | undefined;
      const ids: string[] = [];
      for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
        const page = await materials.list(ownerId, { q: marker, sort, cursor, limit: 2 });
        ids.push(...page.items.map(item => item.id));
        cursor = page.nextCursor ?? undefined;
        expect(Boolean(cursor)).toBe(pageIndex < 2);
      }
      expect(ids).toEqual(order[sort]);
    }
    await expectApiError(materials.list(ownerId, { cursor: "invalid cursor" }), 400, "invalid_library_cursor");
    await prisma.libraryEntry.updateMany({ where: { id: { in: [data[0]!.id, data[2]!.id] } }, data: { trashedAt: time(15) } });
    const firstTrash = await materials.list(ownerId, { q: marker, scope: "trash", limit: 1 });
    expect(firstTrash.items).toMatchObject([{ id: data[2]!.id }]);
    expect((await materials.list(ownerId, { q: marker, scope: "trash", cursor: firstTrash.nextCursor!, limit: 1 })).items).toMatchObject([{ id: data[0]!.id }]);
  });

  test("builds the note, child Outcome and deliverable views with dynamic links and deduplicated files", async () => {
    const { prisma, ownerId, marker } = fixture;
    const bot = await fixture.bot();
    const shared = await fixture.asset("shared-triad.txt");
    const note = await fixture.createOutcome({ kind: "note", title: `${marker} triad`, attachments: [shared] });
    const child = await fixture.createOutcome({
      kind: "standard", title: `${marker} child`, botId: bot.id, parentOutcomeId: note.id, attachments: [shared],
    });
    const noteRow = await prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `note:${note.id}` } });
    const sharedRow = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId: shared.assetId } });
    const deliverable = await prisma.libraryEntry.create({ data: {
      ownerId, kind: "file", sourceKind: "outcome_output", origin: "bot", botId: bot.id,
      dedupeKey: `${marker}:deliverable`, title: "Child deliverable", outcomeId: child.id, systemTags: ["sys:deliverable"],
      outcomeLinks: { create: { outcomeId: child.id, relation: "deliverable" } },
    } });
    const results = await materials.list(ownerId, { outcomeId: note.id, includeChildOutcomes: true });
    expect(results.items.map(item => item.id).sort()).toEqual([sharedRow.id, deliverable.id].sort());
    expect(results.items.find(item => item.id === sharedRow.id)).toMatchObject({
      systemTags: ["sys:doc", "sys:linked"],
      linkedOutcomes: expect.arrayContaining([
        expect.objectContaining({ id: note.id, relation: "attachment", removable: false }),
        expect.objectContaining({ id: child.id, relation: "attachment", removable: false }),
        expect.objectContaining({ id: note.id, relation: "parent_note", removable: false }),
      ]),
    });
    expect((await materials.list(ownerId, { outcomeId: child.id })).items.map(item => item.id).sort()).toEqual([sharedRow.id, deliverable.id, noteRow.id].sort());
    const noteView = async () => (await materials.list(ownerId, { scope: "notes", q: `${marker} triad` })).items[0]!;
    expect(await noteView()).toMatchObject({
      systemTags: ["sys:linked"], noteChildSummary: { outcomeCount: 1, deliverableCount: 1 },
      linkedOutcomes: expect.arrayContaining([
        expect.objectContaining({ id: note.id, relation: "self" }), expect.objectContaining({ id: child.id, relation: "child" }),
      ]),
    });
    expect(noteRow.systemTags).toEqual([]);
    await prisma.outcome.update({ where: { id: child.id }, data: { status: "cancelled" } });
    expect(await noteView()).toMatchObject({ systemTags: [], noteChildSummary: { outcomeCount: 0, deliverableCount: 0 } });
    await expectApiError(materials.list(fixture.foreignOwnerId, { outcomeId: note.id }), 404, "outcome_not_found");
  });

  test("keeps uploads idempotent and enforces ownership, tags, manual links and trash deletion rules", async () => {
    const { prisma, outcomes, ownerId, foreignOwnerId, actor, marker } = fixture;
    const bot = await fixture.bot();
    const localGoal = await fixture.createOutcome({ kind: "standard", title: `${marker} owned`, botId: bot.id });
    const foreignGoal = await prisma.outcome.create({ data: { ownerId: foreignOwnerId, title: `${marker} foreign` } });
    const attachment = await fixture.asset("explicit-upload.txt");
    const input = { attachments: [attachment], tags: ["original"], linkOutcomeIds: [localGoal.id], ...fixture.mutation() };
    await expectApiError(materials.uploadFiles(ownerId, { ...input, linkOutcomeIds: [localGoal.id, foreignGoal.id] }), 404, "outcome_not_found");
    expect(await prisma.libraryEntry.count({ where: { assetId: attachment.assetId } })).toBe(0);

    const first = await materials.uploadFiles(ownerId, input);
    expect(await materials.uploadFiles(ownerId, input)).toEqual(first);
    await expectApiError(materials.uploadFiles(ownerId, { ...input, tags: ["different"] }), 409, "idempotency_conflict");
    const uploaded = first.items[0]!;
    expect(uploaded).toMatchObject({
      origin: "user", sourceKind: "direct_upload", assetRef: attachment, tags: ["original"], lastOpenedAt: expect.any(String),
      linkedOutcomes: [{ id: localGoal.id, relation: "manual", removable: true }],
    });
    const { outcome: intake } = await Effect.runPromise(outcomes.createIntake({ text: `${marker} from upload`, attachments: [attachment], ...fixture.mutation() }, actor));
    expect(await prisma.libraryOutcomeLink.findMany({ where: { entryId: uploaded.id }, select: { outcomeId: true, relation: true } })).toEqual(
      expect.arrayContaining([{ outcomeId: intake.id, relation: "attachment" }]),
    );
    expect(await prisma.libraryEntry.count({ where: { assetId: attachment.assetId } })).toBe(1);
    const second = (await materials.uploadFiles(ownerId, { ...input, ...fixture.mutation(), linkOutcomeIds: [] })).items[0]!;
    expect(second.id).not.toBe(uploaded.id);
    expect(await prisma.libraryEntry.count({ where: { assetId: attachment.assetId } })).toBe(2);

    await expectApiError(materials.updateTags(foreignOwnerId, uploaded.id, { tags: ["intruder"], ...fixture.mutation() }), 404, "library_entry_not_found");
    await expectApiError(materials.addLink(ownerId, uploaded.id, foreignGoal.id), 404, "outcome_not_found");
    await expectApiError(materials.removeLink(ownerId, uploaded.id, intake.id), 409, "library_system_link_locked");
    expect(await materials.removeLink(ownerId, uploaded.id, localGoal.id)).toMatchObject({ removed: true });
    expect(await materials.removeLink(ownerId, uploaded.id, localGoal.id)).toMatchObject({ removed: false });
    const linked = await materials.addLink(ownerId, uploaded.id, localGoal.id);
    expect(await materials.addLink(ownerId, uploaded.id, localGoal.id)).toEqual(linked);
    expect(linked.linkedOutcomes.filter(link => link.id === localGoal.id)).toMatchObject([{ relation: "manual", removable: true }]);
    expect(linked.systemTags).toContain("sys:linked");

    await expectApiError(materials.updateTags(ownerId, uploaded.id, { tags: ["sys:doc"], ...fixture.mutation() }), 400, "invalid_request");
    const tags = { tags: ["  review  ", "review", "Q3,report"], ...fixture.mutation() };
    const tagged = await materials.updateTags(ownerId, uploaded.id, tags);
    expect(tagged.tags).toEqual(["review", "Q3,report"]);
    expect(await materials.updateTags(ownerId, uploaded.id, tags)).toEqual(tagged);
    expect(await materials.setPinned(ownerId, uploaded.id, true)).toMatchObject({ pinnedAt: expect.any(String), updatedAt: tagged.updatedAt });
    const opened = await materials.markOpened(ownerId, uploaded.id);
    expect(opened).toMatchObject({ ok: true, lastOpenedAt: expect.any(String) });
    const recent = await materials.recent(ownerId, 1);
    expect(recent.items).toMatchObject([{ id: uploaded.id, lastOpenedAt: opened.lastOpenedAt, updatedAt: tagged.updatedAt }]);
    await expectApiError(materials.deletePermanently(ownerId, uploaded.id), 409, "library_delete_not_allowed");

    const discard = fixture.mutation();
    const trashed = await materials.trashEntry(ownerId, uploaded.id, discard);
    expect(trashed).toMatchObject({ canRestore: true, canDeletePermanently: true, updatedAt: tagged.updatedAt, trashedAt: expect.any(String) });
    expect(await materials.trashEntry(ownerId, uploaded.id, discard)).toEqual(trashed);
    expect(await materials.recent(ownerId, 50)).toMatchObject({ total: recent.total - 1, items: expect.not.arrayContaining([expect.objectContaining({ id: uploaded.id })]) });
    await expectApiError(materials.updateTags(ownerId, uploaded.id, { tags: [], ...fixture.mutation() }), 409, "library_entry_trashed");
    const revived = await materials.restoreEntry(ownerId, uploaded.id, fixture.mutation());
    expect(revived).toMatchObject({ trashedAt: null, tags: tagged.tags, updatedAt: tagged.updatedAt, lastOpenedAt: opened.lastOpenedAt });
    expect(await materials.setPinned(ownerId, uploaded.id, false)).toMatchObject({ pinnedAt: null, updatedAt: tagged.updatedAt });
    await materials.trashEntry(ownerId, uploaded.id, fixture.mutation());
    expect(await materials.deletePermanently(ownerId, uploaded.id)).toEqual({ deleted: true });
    expect(await prisma.libraryOutcomeLink.count({ where: { entryId: uploaded.id } })).toBe(0);
    expect(await prisma.libraryEntry.findUnique({ where: { id: second.id } })).not.toBeNull();
    expect(await fixture.assets.metadata(attachment.assetId)).toMatchObject({ assetId: attachment.assetId });
  });

  test("synchronizes note tag revisions and restores archived and cancelled notes with shared memory", async () => {
    const { prisma, outcomes, ownerId, actor } = fixture;
    for (const terminal of ["archived", "cancelled"] as const) {
      const created = await fixture.createOutcome({ kind: "note", title: `${fixture.marker} ${terminal}`, description: "Shared memory body", syncToMemory: true });
      const note = await prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `note:${created.id}` } });
      const facts = () => prisma.memoryFact.findMany({ where: { sourceOutcomeId: created.id } });
      expect(await facts()).toMatchObject([{ namespace: "user:notes", fact: expect.stringContaining("Shared memory body") }]);
      const edited = await materials.updateTags(ownerId, note.id, { tags: ["updated"], expectedRevision: created.revision, ...fixture.mutation() });
      expect(edited).toMatchObject({ tags: ["updated"], outcomeRevision: created.revision + 1 });
      expect(await prisma.outcome.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ tags: ["updated"] });
      await expectApiError(materials.updateTags(ownerId, note.id, { tags: ["stale"], expectedRevision: created.revision, ...fixture.mutation() }), 409, "outcome_revision_conflict");

      if (terminal === "cancelled") {
        const cancelled = await Effect.runPromise(outcomes.act(created.id, { action: "cancel", expectedRevision: edited.outcomeRevision!, ...fixture.mutation() }, actor));
        expect(cancelled.status).toBe("cancelled");
        expect((await prisma.outcome.findUniqueOrThrow({ where: { id: created.id } })).cancelledAt).not.toBeNull();
      }
      const trashed = await materials.trashEntry(ownerId, note.id, fixture.mutation());
      expect(trashed).toMatchObject({ canRestore: true, canDeletePermanently: false, outcomeStatus: terminal, trashedAt: expect.any(String) });
      expect(await materials.trashEntry(ownerId, note.id, fixture.mutation())).toEqual(trashed);
      expect(await facts()).toEqual([]);
      const trash = await materials.list(ownerId, { scope: "trash", q: created.title });
      expect(trash.items).toMatchObject([{ id: note.id, outcomeStatus: terminal }]);
      await expectApiError(materials.updateTags(ownerId, note.id, { tags: [], ...fixture.mutation() }), 409, "library_entry_trashed");
      await expectApiError(materials.deletePermanently(ownerId, note.id), 409, "library_delete_not_allowed");
      const restored = await materials.restoreEntry(ownerId, note.id, { expectedRevision: trashed.outcomeRevision!, ...fixture.mutation() });
      expect(restored).toMatchObject({ outcomeStatus: "active", trashedAt: null, canRestore: false, tags: ["updated"], createdAt: note.createdAt.toISOString() });
      expect((await prisma.outcome.findUniqueOrThrow({ where: { id: created.id } })).cancelledAt).toBeNull();
      expect(await facts()).toMatchObject([{ namespace: "user:notes", fact: expect.stringContaining("Shared memory body") }]);
    }
  });

  test("materializes an eligible output and preserves missing or oversized outputs and trashed source files", async () => {
    const { prisma, messaging, workspaceRoot, ownerId } = fixture;
    const bot = await fixture.bot();
    const goal = await fixture.createOutcome({ kind: "standard", title: "On-demand deliverables", botId: bot.id });
    const revision = await fixture.approveFixtureContract(goal.id, bot.id);
    const item = await prisma.outcomeWorkItem.create({ data: {
      outcomeId: goal.id, contractRevisionId: revision.id, botId: bot.id, executorType: "agent", status: "running", title: "Create deliverables", ordinal: 1,
    } });
    const { runId } = await fixture.context(bot, item.id);
    const directory = join(workspaceRoot, "outcomes", goal.id, item.id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "normal.txt"), "fixture output");
    await writeFile(join(directory, "missing.txt"), "removed after settlement");
    await writeFile(join(directory, "oversized.txt"), "");
    await truncate(join(directory, "oversized.txt"), attachmentLimitForName("oversized.txt") + 1);
    await prisma.$transaction(tx => settleOutcomeWorkItem(tx, runId, { messaging, workspaceRoot }));
    await rm(join(directory, "missing.txt"));
    const listed = await materials.list(ownerId, { outcomeId: goal.id });
    const output = (name: string) => listed.items.find(row => row.file?.fileName === name)!;
    const normal = output("normal.txt");
    const missing = output("missing.txt");
    const oversized = output("oversized.txt");
    const storedOutput = (id: string) => prisma.libraryEntry.findUniqueOrThrow({ where: { id }, select: { outputId: true } });
    const normalOutputId = (await storedOutput(normal.id)).outputId!;
    expect(normal).toMatchObject({ canMaterialize: true, assetRef: null, outputFileUrl: `/api/v0/outcomes/${goal.id}/outputs/${normalOutputId}/file` });
    expect(oversized).toMatchObject({ canMaterialize: false, assetRef: null, file: { byteSize: attachmentLimitForName("oversized.txt") + 1 } });
    await expectApiError(materials.materializeEntry(fixture.foreignOwnerId, normal.id), 404, "library_entry_not_found");
    await expectApiError(materials.materializeEntry(ownerId, missing.id), 404, "output_file_missing");
    await expectApiError(materials.materializeEntry(ownerId, oversized.id), 413, "asset_too_large");
    const published = await materials.materializeEntry(ownerId, normal.id);
    expect(published).toMatchObject({ canMaterialize: false, assetRef: { fileName: "normal.txt", byteSize: 14 } });
    expect(await materials.materializeEntry(ownerId, normal.id)).toEqual(published);
    await expectApiError(materials.removeLink(ownerId, normal.id, goal.id), 409, "library_system_link_locked");
    expect(await materials.trashEntry(ownerId, normal.id, fixture.mutation())).toMatchObject({ trashedAt: expect.any(String), canDeletePermanently: false });
    await expectApiError(materials.deletePermanently(ownerId, normal.id), 409, "library_delete_not_allowed");
    expect(await prisma.outcomeOutput.findUniqueOrThrow({ where: { id: normalOutputId } })).toMatchObject({ assetRef: published.assetRef });
    expect(await materials.restoreEntry(ownerId, normal.id, fixture.mutation())).toMatchObject({ trashedAt: null, assetRef: published.assetRef });
  });

  test("moves an archived bot's notes, deliverables, and DM attachments to trash while keeping active-outcome links and restored items", async () => {
    const { prisma, ownerId, workspaceRoot, marker, messaging, channels, assets, agentData, computerFetch } = fixture;
    const doomed = await fixture.bot(`${marker} Doomed Bot`);
    const keeper = await fixture.bot(`${marker} Keeper Bot`);
    const bots = new BotService(prisma, {} as never, workspaceRoot, computerFetch, agentData, messaging);

    const botNote = (await Effect.runPromise(fixture.outcomes.create(
      { kind: "note", title: `${marker} Bot note`, description: "Remember this summary", ...fixture.mutation() },
      `bot:${doomed.id}`,
      { ownerId },
    ))).outcome;
    expect(await prisma.memoryFact.count({ where: { sourceOutcomeId: botNote.id } })).toBe(1);

    const dmUnlinkedAsset = await fixture.asset(`${marker}-dm-unlinked.txt`);
    await Effect.runPromise(channels.sendDirectMessage(doomed.conversationId, {
      clientId: fixture.mutation().clientRequestId, content: "Unlinked DM attachment", attachments: [dmUnlinkedAsset],
    }));
    const dmLinkedAsset = await fixture.asset(`${marker}-dm-linked.txt`);
    await Effect.runPromise(channels.sendDirectMessage(doomed.conversationId, {
      clientId: fixture.mutation().clientRequestId, content: "Linked DM attachment", attachments: [dmLinkedAsset],
    }));

    const botFilePath = join(workspaceRoot, `${marker}-bot-dm.txt`);
    await writeFile(botFilePath, `${marker} bot sent file`);
    await messaging.sendVisible(await fixture.context(doomed), { type: "attachment", url: pathToFileURL(botFilePath).href });

    const keeperFilePath = join(workspaceRoot, `${marker}-keeper-dm.txt`);
    await writeFile(keeperFilePath, `${marker} keeper file`);
    await messaging.sendVisible(await fixture.context(keeper), { type: "attachment", url: pathToFileURL(keeperFilePath).href });

    const goal = await fixture.createOutcome({
      kind: "standard", title: `${marker} Active goal`, botId: doomed.id, attachments: [dmLinkedAsset],
    });
    const revision = await fixture.approveFixtureContract(goal.id, doomed.id);
    const item = await prisma.outcomeWorkItem.create({ data: {
      outcomeId: goal.id, contractRevisionId: revision.id, botId: doomed.id, executorType: "agent", status: "running",
      title: "Produce deliverable", ordinal: 1,
    } });
    const { runId } = await fixture.context(doomed, item.id);
    const outputDir = join(workspaceRoot, "outcomes", goal.id, item.id);
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, `${marker}-deliverable.txt`), "deliverable content");
    await prisma.$transaction(tx => settleOutcomeWorkItem(tx, runId, { messaging, workspaceRoot }));

    await materials.updatePreferences(ownerId, { hiddenBotIds: [doomed.id, keeper.id] });

    const noteEntry = await prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `note:${botNote.id}` } });
    const botChatEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { botId: doomed.id, sourceKind: "channel_message" } });
    const deliverableEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { botId: doomed.id, sourceKind: "outcome_output" } });
    const dmUnlinkedEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId: dmUnlinkedAsset.assetId } });
    const dmLinkedEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { assetId: dmLinkedAsset.assetId } });
    const keeperEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { botId: keeper.id, sourceKind: "channel_message" } });

    expect(await Effect.runPromise(bots.archive(doomed.id))).toEqual({ ok: true });

    expect((await prisma.bot.findUniqueOrThrow({ where: { id: doomed.id } })).libraryTrashedAt).toBeInstanceOf(Date);
    expect((await prisma.outcome.findUniqueOrThrow({ where: { id: botNote.id } })).status).toBe("archived");
    expect(await prisma.memoryFact.count({ where: { sourceOutcomeId: botNote.id } })).toBe(0);
    expect(await materials.preferences(ownerId)).toEqual({ hiddenBotIds: [keeper.id] });

    const trashPage = await materials.list(ownerId, { scope: "trash", q: marker });
    expect(trashPage.items.map(entry => entry.id)).toEqual(expect.arrayContaining([
      noteEntry.id, botChatEntry.id, deliverableEntry.id, dmUnlinkedEntry.id,
    ]));
    expect(trashPage.items.find(entry => entry.id === noteEntry.id)).toMatchObject({ canRestore: true });
    expect(trashPage.items.find(entry => entry.id === botChatEntry.id)).toMatchObject({ canRestore: true });

    const livePage = await materials.list(ownerId, { scope: "all", q: marker });
    expect(livePage.items.map(entry => entry.id)).toContain(dmLinkedEntry.id);
    expect(livePage.items.map(entry => entry.id)).not.toContain(noteEntry.id);
    expect(livePage.items.map(entry => entry.id)).not.toContain(botChatEntry.id);
    expect(livePage.items.map(entry => entry.id)).not.toContain(deliverableEntry.id);
    expect(livePage.items.map(entry => entry.id)).not.toContain(dmUnlinkedEntry.id);
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: keeperEntry.id } })).trashedAt).toBeNull();

    const restoredNote = await materials.restoreEntry(ownerId, noteEntry.id, fixture.mutation());
    const restoredFile = await materials.restoreEntry(ownerId, botChatEntry.id, fixture.mutation());
    expect(restoredNote).toMatchObject({ trashedAt: null, outcomeStatus: "active" });
    expect(restoredFile).toMatchObject({ trashedAt: null });
    expect(await prisma.memoryFact.count({ where: { sourceOutcomeId: botNote.id } })).toBe(1);

    // Repeated archive or backfill must not re-trash items the user restored.
    expect(await Effect.runPromise(bots.archive(doomed.id))).toEqual({ ok: true });
    await backfillLibraryEntries({ prisma, assets, workspaceRoot });
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: noteEntry.id } })).trashedAt).toBeNull();
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: botChatEntry.id } })).trashedAt).toBeNull();
    expect((await prisma.outcome.findUniqueOrThrow({ where: { id: botNote.id } })).status).toBe("active");
  });

  test("backfills previously archived bots into trash once without overwriting later restores", async () => {
    const { prisma, ownerId, workspaceRoot, marker, messaging, assets } = fixture;
    const legacyBot = await fixture.bot(`${marker} Legacy Archived Bot`);

    const legacyNote = (await Effect.runPromise(fixture.outcomes.create(
      { kind: "note", title: `${marker} Legacy bot note`, description: "Old note before fix", ...fixture.mutation() },
      `bot:${legacyBot.id}`,
      { ownerId },
    ))).outcome;
    const filePath = join(workspaceRoot, `${marker}-legacy-file.txt`);
    await writeFile(filePath, `${marker} legacy attachment`);
    await messaging.sendVisible(await fixture.context(legacyBot), { type: "attachment", url: pathToFileURL(filePath).href });
    await materials.updatePreferences(ownerId, { hiddenBotIds: [legacyBot.id] });

    // Simulate a bot that was already archived before this fix (libraryTrashedAt is still null).
    await prisma.bot.update({ where: { id: legacyBot.id }, data: { status: "archived" } });
    await prisma.channel.update({ where: { id: legacyBot.channelId }, data: { archivedAt: new Date() } });

    const noteEntry = await prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `note:${legacyNote.id}` } });
    const fileEntry = await prisma.libraryEntry.findFirstOrThrow({ where: { botId: legacyBot.id, sourceKind: "channel_message" } });
    expect(noteEntry.trashedAt).toBeNull();
    expect(fileEntry.trashedAt).toBeNull();

    await backfillLibraryEntries({ prisma, assets, workspaceRoot });

    expect((await prisma.bot.findUniqueOrThrow({ where: { id: legacyBot.id } })).libraryTrashedAt).toBeInstanceOf(Date);
    expect((await prisma.outcome.findUniqueOrThrow({ where: { id: legacyNote.id } })).status).toBe("archived");
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: noteEntry.id } })).trashedAt).not.toBeNull();
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: fileEntry.id } })).trashedAt).not.toBeNull();
    expect(await materials.preferences(ownerId)).toEqual({ hiddenBotIds: [] });

    await materials.restoreEntry(ownerId, fileEntry.id, fixture.mutation());
    await backfillLibraryEntries({ prisma, assets, workspaceRoot });
    expect((await prisma.libraryEntry.findUniqueOrThrow({ where: { id: fileEntry.id } })).trashedAt).toBeNull();
  });

  test("returns the first 40 classified, tagged and searched rows from 10,000 materials within 300 ms", async () => {
    const { prisma, ownerId, marker } = fixture;
    const cases = 10_000;
    for (let offset = 0; offset < cases; offset += 500) {
      const data = Array.from({ length: 500 }, (_, index): Prisma.LibraryEntryCreateManyInput => {
        const ordinal = offset + index;
        const note = ordinal % 5 === 0;
        const title = `${ordinal % 3 === 0 ? "Quarterly report" : "Design notes"} ${ordinal}`;
        return {
          dedupeKey: `${marker}:benchmark:${ordinal}`, ownerId, title, kind: note ? "note" : "file",
          sourceKind: note ? "outcome_note" : ordinal % 2 ? "direct_upload" : "outcome_attachment",
          origin: ordinal % 4 ? "user" : "bot", outcomeId: note ? crypto.randomUUID() : null,
          tags: ordinal % 7 ? ["benchmark-asset"] : ["other"], systemTags: note ? [] : [ordinal % 2 ? "sys:doc" : "sys:image"],
          createdAt: new Date(Date.UTC(2025, 0, 1, 0, ordinal)), updatedAt: new Date(Date.UTC(2025, 0, 1, 0, ordinal + 1)),
        };
      });
      await prisma.outcome.createMany({ data: data.flatMap(row => row.outcomeId ? [{
        id: row.outcomeId, ownerId, kind: "note", status: "active", title: row.title, description: `Full text of ${row.title}`,
      }] : []) });
      await prisma.libraryEntry.createMany({ data });
    }
    expect(await prisma.libraryEntry.count({ where: { ownerId } })).toBe(cases);
    const start = performance.now();
    const page = await materials.list(ownerId, { scope: "user_sent", tags: ["sys:doc", "benchmark-asset"], q: "Quarterly report", limit: 40 });
    const elapsed = performance.now() - start;
    console.info(`Materials benchmark returned ${page.items.length} rows from ${cases} entries in ${elapsed.toFixed(2)} ms`);
    expect(page.items).toHaveLength(40);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.items.every(row => row.kind === "file" && row.origin === "user" && row.title.includes("Quarterly report")
      && row.systemTags.includes("sys:doc") && row.tags.includes("benchmark-asset"))).toBe(true);
    expect(page.facets).toEqual(expect.arrayContaining([{ key: "sys:image", kind: "system", count: expect.any(Number) }]));
    expect(elapsed).toBeLessThan(300);
  }, 30_000);
});
