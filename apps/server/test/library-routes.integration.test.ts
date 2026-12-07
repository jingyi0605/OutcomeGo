import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssetRef } from "@outcomego/contracts";
import type { LibraryEntryView, LibraryListResponse, LibraryRecentResponse, LibraryUploadResponse } from "@outcomego/contracts/library";
import { attachmentLimitForName } from "@outcomego/contracts/media-input";
import { settleOutcomeWorkItem } from "@outcomego/messaging";
import { errorResponse } from "../src/http";
import type { RouteContext } from "../src/routes/context";
import { libraryRoutes } from "../src/routes/library";
import { LibraryService } from "../src/services/library-service";
import { libraryFixture } from "./fixtures/library/fixture";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;
const entriesPath = "/library/entries";
const filesPath = "/library/files";
const entryPath = (id: string) => `${entriesPath}/${id}`;
const outputPath = (outcomeId: string, outputId: string) => `/outcomes/${outcomeId}/outputs/${outputId}`;

type RouteOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: HeadersInit;
  authMode?: RouteContext["authMode"];
  sessionId?: string | null;
};

async function expectJson<Body>(response: Response | undefined, status: number): Promise<Body> {
  expect(response?.status).toBe(status);
  expect(response?.headers.get("content-type")).toContain("application/json");
  return await response!.json() as Body;
}

async function expectError(response: Response | undefined, status: number, code: string) {
  expect(await expectJson(response, status)).toMatchObject({ error: { code, message: expect.any(String) } });
}

describe.skipIf(!databaseUrl)("materials HTTP routes", () => {
  let fixture: Awaited<ReturnType<typeof libraryFixture>>;
  let app: Pick<RouteContext["app"], "prisma" | "materials" | "assets" | "workspaceRoot">;
  let ownerSessionId: string;
  let otherSessionId: string;
  let expiredSessionId: string;

  async function session(ownerId: string, expiresAt: Date) {
    const id = crypto.randomUUID();
    await fixture.prisma.user.upsert({
      where: { id: ownerId },
      create: { id: ownerId, name: "Route fixture user", email: `${ownerId}@example.test` },
      update: {},
    });
    await fixture.prisma.session.create({ data: { id, userId: ownerId, token: crypto.randomUUID(), expiresAt } });
    return id;
  }

  beforeEach(async () => {
    fixture = await libraryFixture(databaseUrl!);
    const { prisma, assets, outcomes, workspaceRoot, ownerId, foreignOwnerId } = fixture;
    app = { prisma, assets, workspaceRoot, materials: new LibraryService(prisma, assets, outcomes, workspaceRoot) };
    const future = new Date(Date.now() + 60_000);
    ownerSessionId = await session(ownerId, future);
    otherSessionId = await session(foreignOwnerId, future);
    expiredSessionId = await session(ownerId, new Date(0));
  });

  afterEach(async () => {
    if (!fixture) return;
    try {
      await fixture.prisma.user.deleteMany({ where: { id: { in: [fixture.ownerId, fixture.foreignOwnerId] } } });
    } finally {
      await fixture.close();
    }
  });

  function call(path: string, options: RouteOptions = {}): Promise<Response | undefined> {
    const url = new URL(`http://localhost/api/v0${path}`);
    const headers = new Headers(options.headers);
    const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    if (body !== undefined) headers.set("content-type", "application/json");
    const request = new Request(url, { method: options.method ?? "GET", headers, body });
    return libraryRoutes({
      app: app as RouteContext["app"],
      path: url.pathname.replace(/^\/api\/v0(?=\/|$)/, "/api"),
      request,
      url,
      authMode: options.authMode ?? "required",
      authenticatedSessionId: options.sessionId === undefined ? ownerSessionId : options.sessionId,
    }).catch(errorResponse);
  }

  function post(path: string, body?: unknown, options: RouteOptions = {}) {
    return call(path, { ...options, method: "POST", body });
  }

  async function upload(fileName: string, tags: string[] = [], options: RouteOptions = {}) {
    const asset = await fixture.asset(fileName);
    const input = { attachments: [asset], tags, ...fixture.mutation() };
    const response = await expectJson<LibraryUploadResponse>(await post(filesPath, input, options), 201);
    return { asset, input, item: response.items[0]! };
  }

  async function settleFiles(files: Readonly<Record<string, string>>, oversized?: string) {
    const bot = await fixture.bot();
    const outcome = await fixture.createOutcome({ kind: "standard", title: `${fixture.marker} outputs`, botId: bot.id });
    const revision = await fixture.approveFixtureContract(outcome.id, bot.id);
    const workItem = await fixture.prisma.outcomeWorkItem.create({ data: {
      outcomeId: outcome.id, contractRevisionId: revision.id, botId: bot.id, executorType: "agent",
      status: "running", title: "Write route fixtures", ordinal: 1,
    } });
    const directory = join(fixture.workspaceRoot, "outcomes", outcome.id, workItem.id);
    await mkdir(directory, { recursive: true });
    for (const [name, body] of Object.entries(files)) await writeFile(join(directory, name), body);
    if (oversized) await truncate(join(directory, oversized), attachmentLimitForName(oversized) + 1);
    const { runId } = await fixture.context(bot, workItem.id);
    await fixture.prisma.$transaction(tx => settleOutcomeWorkItem(tx, runId, {
      messaging: fixture.messaging, workspaceRoot: fixture.workspaceRoot,
    }));
    const outputs = await fixture.prisma.outcomeOutput.findMany({ where: { outcomeId: outcome.id, kind: "file" } });
    const output = (name: string) => outputs.find(row => row.title === name)!;
    const relatedEntry = (outputId: string) =>
      fixture.prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `output:${outputId}` } });
    return { outcome, directory, workItem, output, relatedEntry };
  }

  test("resolves real required sessions and uses the local owner in disabled mode", async () => {
    const { prisma, ownerId, foreignOwnerId, marker } = fixture;
    const seeded = await prisma.libraryEntry.createManyAndReturn({ data: [ownerId, foreignOwnerId, "local", null].map(owner => ({
      ownerId: owner, title: `${marker} ${owner ?? "shared"}`, dedupeKey: `${marker}:${owner ?? "shared"}`,
      kind: "file", sourceKind: owner ? "direct_upload" : "channel_message", origin: "user",
    })) });
    const path = `${entriesPath}?q=${marker}`;
    for (const sessionId of [null, expiredSessionId, crypto.randomUUID()]) {
      await expectError(await call(path, { sessionId }), 401, "unauthorized");
    }
    await expectError(await call(path, { sessionId: null, headers: { "x-owner-id": ownerId } }), 401, "unauthorized");
    for (const [options, owner] of [
      [{ sessionId: ownerSessionId }, ownerId],
      [{ sessionId: otherSessionId }, foreignOwnerId],
      [{ authMode: "disabled" as const, sessionId: otherSessionId }, "local"],
    ] as const) {
      const result = await expectJson<LibraryListResponse>(await call(path, options), 200);
      expect(result.items.map(item => item.id).sort()).toEqual(seeded.filter(row => row.ownerId === null || row.ownerId === owner).map(row => row.id).sort());
    }
    const local = await upload(`${marker} local-owner.txt`, [], { authMode: "disabled", sessionId: null });
    expect(await prisma.libraryEntry.findUnique({ where: { id: local.item.id } })).toMatchObject({ ownerId: "local" });
    await expectError(await post(`${entryPath(local.item.id)}/open`), 404, "library_entry_not_found");
    expect(await expectJson(await post(`${entryPath(local.item.id)}/open`, undefined, { authMode: "disabled", sessionId: null }), 200)).toMatchObject({ ok: true });
  });

  test("parses repeated tags, UTF-8 values and cursors and rejects invalid query or body fields", async () => {
    const marker = fixture.marker;
    const first = await upload(`${marker} first.txt`, ["季度,资料", "review"]);
    await upload(`${marker} second.txt`, ["季度,资料", "review"]);
    await upload(`${marker} other.txt`, ["季度,资料"]);
    const query = new URLSearchParams({ q: marker, scope: "user_sent", sort: "created", limit: "1", includeChildOutcomes: "false" });
    for (const tag of ["季度,资料", "review", "sys:doc"]) query.append("tag", tag);
    const page = await expectJson<LibraryListResponse>(await call(`${entriesPath}?${query}`), 200);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.facets).toEqual(expect.arrayContaining([{ key: "季度,资料", kind: "custom", count: 3 }, { key: "review", kind: "custom", count: 2 }]));
    query.set("cursor", page.nextCursor!);
    const next = await expectJson<LibraryListResponse>(await call(`${entriesPath}?${query}`), 200);
    expect(next.items).toHaveLength(1);
    expect(next.items[0]!.id).not.toBe(page.items[0]!.id);
    expect(next.nextCursor).toBeNull();
    const recent = await expectJson<LibraryRecentResponse>(await call(`${entriesPath}/recent?limit=1`), 200);
    expect(recent.items).toHaveLength(1);
    expect(recent.total).toBe(3);

    for (const path of [
      `${entriesPath}?limit=0`, `${entriesPath}?limit=101`, `${entriesPath}?limit=1.5`,
      `${entriesPath}?scope=recent`, `${entriesPath}?sort=title`, `${entriesPath}?botId=no`,
      `${entriesPath}?outcomeId=no`, `${entriesPath}?includeChildOutcomes=1`, `${entriesPath}?q=${"a".repeat(201)}`,
      `${entriesPath}?tag=${"x".repeat(41)}`, `${entriesPath}/recent?limit=0`, `${entriesPath}/recent?limit=51`,
    ]) await expectError(await call(path), 400, "invalid_request");
    await expectError(await call(`${entriesPath}?cursor=bogus`), 400, "invalid_library_cursor");

    const path = entryPath(first.item.id);
    const longTags = Array.from({ length: 51 }, (_, index) => `tag-${index}`);
    for (const body of [
      { tags: [] }, { tags: ["SYS:doc"], ...fixture.mutation() }, { tags: longTags, ...fixture.mutation() },
      { tags: ["valid"], expectedRevision: 0, ...fixture.mutation() },
      { tags: ["valid"], ownerId: fixture.foreignOwnerId, ...fixture.mutation() },
    ]) await expectError(await call(path, { method: "PATCH", body }), 400, "invalid_request");
    await expectError(await call(path, { method: "PATCH", rawBody: "{" }), 400, "invalid_json");
    await expectError(await post(`${path}/pin`, { pinned: "true" }), 400, "invalid_request");
    await expectError(await post(`${path}/links`, { outcomeId: "not-a-uuid" }), 400, "invalid_request");
    await expectError(await post(`${path}/trash`, {}), 400, "invalid_request");
    await expectError(await post(`${path}/restore`, {}), 400, "invalid_request");
    await expectError(await post(`${entryPath("invalid-id")}/open`), 400, "invalid_request");
    await expectError(await call(`${path}/links/not-a-uuid`, { method: "DELETE" }), 400, "invalid_request");
    for (const body of [
      { attachments: [first.asset] }, { attachments: [], ...fixture.mutation() },
      { attachments: Array.from({ length: 21 }, () => first.asset), ...fixture.mutation() },
    ]) await expectError(await post(filesPath, body), 400, "invalid_request");
    expect(await call(`${path}/pin`, { method: "GET" })).toBeUndefined();
  });

  test("returns documented upload, link, tag, pin, open, trash, restore and delete responses", async () => {
    const { item, input } = await upload("mutated-material.txt", ["initial"]);
    const path = entryPath(item.id);
    const note = await fixture.createOutcome({ kind: "note", title: "Linked note" });
    const foreign = await fixture.prisma.outcome.create({ data: { ownerId: fixture.foreignOwnerId, title: "Foreign note", kind: "note", status: "active" } });
    const replay = await expectJson<LibraryUploadResponse>(await post(filesPath, input), 201);
    expect(replay.items).toEqual([item]);
    await expectError(await post(filesPath, { ...input, tags: ["changed"] }), 409, "idempotency_conflict");
    await expectError(await post(filesPath, { ...input, linkOutcomeIds: [note.id, foreign.id], ...fixture.mutation() }), 404, "outcome_not_found");
    await expectError(await post(`${path}/links`, { outcomeId: note.id }, { sessionId: otherSessionId }), 404, "library_entry_not_found");
    await expectError(await post(`${path}/links`, { outcomeId: foreign.id }), 404, "outcome_not_found");
    await expectError(await call(`${entriesPath}?outcomeId=${foreign.id}`), 404, "outcome_not_found");
    const linked = await expectJson<LibraryEntryView>(await post(`${path}/links`, { outcomeId: note.id }), 200);
    expect(linked.linkedOutcomes).toMatchObject([{ id: note.id, relation: "manual", removable: true }]);
    const unlink = () => call(`${path}/links/${note.id}`, { method: "DELETE" });
    expect(await expectJson(await unlink(), 200)).toMatchObject({ removed: true, entry: { id: item.id, linkedOutcomes: [] } });
    expect(await expectJson(await unlink(), 200)).toMatchObject({ removed: false });
    await fixture.prisma.libraryOutcomeLink.create({ data: { entryId: item.id, outcomeId: note.id, relation: "attachment" } });
    await expectError(await unlink(), 409, "library_system_link_locked");

    const patch = { method: "PATCH", body: { tags: [" reviewed "], ...fixture.mutation() } };
    await expectError(await call(path, { ...patch, sessionId: otherSessionId }), 404, "library_entry_not_found");
    const updated = await expectJson<LibraryEntryView>(await call(path, patch), 200);
    expect(updated.tags).toEqual(["reviewed"]);
    expect(await expectJson(await post(`${path}/pin`, { pinned: true }), 200)).toMatchObject({ pinnedAt: expect.any(String), updatedAt: updated.updatedAt });
    expect(await expectJson(await post(`${path}/open`), 200)).toMatchObject({ ok: true, lastOpenedAt: expect.any(String) });
    await expectError(await post(`${path}/materialize`), 409, "library_materialize_not_allowed");
    const remove = () => call(path, { method: "DELETE" });
    await expectError(await remove(), 409, "library_delete_not_allowed");
    const trashed = await expectJson<LibraryEntryView>(await post(`${path}/trash`, fixture.mutation()), 200);
    expect(trashed).toMatchObject({ canRestore: true, canDeletePermanently: true, trashedAt: expect.any(String), updatedAt: updated.updatedAt });
    await expectError(await call(path, { ...patch, body: { tags: [], ...fixture.mutation() } }), 409, "library_entry_trashed");
    await expectError(await post(`${path}/pin`, { pinned: true }), 409, "library_entry_trashed");
    expect(await expectJson(await post(`${path}/restore`, fixture.mutation()), 200)).toMatchObject({ trashedAt: null, tags: ["reviewed"], updatedAt: updated.updatedAt });
    await post(`${path}/trash`, fixture.mutation());
    expect(await expectJson<{ deleted: true }>(await remove(), 200)).toEqual({ deleted: true });
    await expectError(await remove(), 404, "library_entry_not_found");
  });

  test("passes note revision conflicts through HTTP and refuses permanent deletion of a trashed note", async () => {
    const note = await fixture.createOutcome({ kind: "note", title: "Route lifecycle note" });
    const row = await fixture.prisma.libraryEntry.findUniqueOrThrow({ where: { dedupeKey: `note:${note.id}` } });
    const path = entryPath(row.id);
    const falsified = { expectedRevision: note.revision + 1, ...fixture.mutation() };
    await expectError(await call(path, { method: "PATCH", body: { tags: ["stale"], ...falsified } }), 409, "outcome_revision_conflict");
    await expectError(await post(`${path}/trash`, falsified), 409, "outcome_revision_conflict");
    const trashed = await expectJson<LibraryEntryView>(await post(`${path}/trash`, { expectedRevision: note.revision, ...fixture.mutation() }), 200);
    expect(trashed).toMatchObject({ outcomeStatus: "archived", outcomeRevision: note.revision + 1, canRestore: true, canDeletePermanently: false });
    await expectError(await post(`${path}/restore`, { expectedRevision: note.revision, ...fixture.mutation() }), 409, "outcome_revision_conflict");
    await expectError(await call(path, { method: "DELETE" }), 409, "library_delete_not_allowed");
    expect(await expectJson(await post(`${path}/restore`, { expectedRevision: trashed.outcomeRevision, ...fixture.mutation() }), 200))
      .toMatchObject({ outcomeStatus: "active", trashedAt: null });
  });

  test("streams only owner-scoped workspace bytes with range, HEAD and safe response headers", async () => {
    const fileName = "季度'记录.md";
    const { outcome, output } = await settleFiles({ [fileName]: "0123456789" });
    const file = output(fileName);
    const path = `${outputPath(outcome.id, file.id)}/file`;
    await expectError(await call(path, { sessionId: null }), 401, "unauthorized");
    await expectError(await call(path, { sessionId: otherSessionId }), 404, "outcome_not_found");
    await expectError(await call(path, { authMode: "disabled" }), 404, "outcome_not_found");
    await expectError(await call(`${outputPath(outcome.id, crypto.randomUUID())}/file`), 404, "output_not_found");
    await expectError(await call(`${outputPath(outcome.id, "invalid")}/file`), 400, "invalid_request");
    const unrelated = await fixture.createOutcome({ kind: "note", title: "Other owned Outcome" });
    await expectError(await call(`${outputPath(unrelated.id, file.id)}/file`), 404, "output_not_found");

    const response = (await call(`${path}?download=1`))!;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("10");
    expect(response.headers.get("content-type")).toMatch(/^text\/markdown\b/);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("content-disposition")).toBe("attachment; filename=\"attachment.md\"; filename*=UTF-8''%E5%AD%A3%E5%BA%A6%27%E8%AE%B0%E5%BD%95.md");
    expect(await response.text()).toBe("0123456789");

    const part = (await call(path, { headers: { range: "bytes=2-5" } }))!;
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(part.headers.get("content-length")).toBe("4");
    expect(await part.text()).toBe("2345");
    const head = (await call(path, { method: "HEAD", headers: { range: "bytes=-3" } }))!;
    expect(head.status).toBe(206);
    expect(head.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(head.body).toBeNull();
    const impossible = (await call(path, { headers: { range: "bytes=100-" } }))!;
    expect(impossible.status).toBe(416);
    expect(impossible.headers.get("content-range")).toBe("bytes */10");
    expect(impossible.body).toBeNull();
    await fixture.prisma.outcome.update({ where: { id: outcome.id }, data: { ownerId: "local" } });
    const local = (await call(path, { authMode: "disabled", sessionId: null }))!;
    expect(local.status).toBe(200);
    expect(await local.text()).toBe("0123456789");
  });

  test("rejects escaped and missing workspace paths and streams oversized files without materializing them", async () => {
    const { prisma, workspaceRoot } = fixture;
    const { outcome, directory, workItem, output, relatedEntry } = await settleFiles({
      "escaped.txt": "original", "missing.txt": "original", "large.txt": "",
    }, "large.txt");
    const escaped = output("escaped.txt");
    const missing = output("missing.txt");
    const large = output("large.txt");
    const refs = `outcomes/${outcome.id}/${workItem.id}`;
    const secret = join(workspaceRoot, "outside.txt");
    await writeFile(secret, "synthetic out-of-scope bytes");
    await prisma.outcomeOutput.update({ where: { id: escaped.id }, data: { contentRef: `${refs}/../../../outside.txt` } });
    const escapedPath = outputPath(outcome.id, escaped.id);
    await expectError(await call(`${escapedPath}/file`), 403, "output_path_forbidden");
    await symlink(secret, join(directory, "escape-link.txt"));
    await prisma.outcomeOutput.update({ where: { id: escaped.id }, data: { contentRef: `${refs}/escape-link.txt` } });
    await expectError(await call(`${escapedPath}/file`), 403, "output_path_forbidden");
    await expectError(await post(`${escapedPath}/materialize`), 403, "output_path_forbidden");
    await prisma.outcomeOutput.update({ where: { id: missing.id }, data: { contentRef: `${refs}/absent.txt` } });
    const missingPath = outputPath(outcome.id, missing.id);
    await expectError(await call(`${missingPath}/file`), 404, "output_file_missing");
    await expectError(await post(`${entryPath((await relatedEntry(missing.id)).id)}/materialize`), 404, "output_file_missing");

    const largePath = outputPath(outcome.id, large.id);
    await expectError(await post(`${largePath}/materialize`), 413, "asset_too_large");
    await expectError(await post(`${entryPath((await relatedEntry(large.id)).id)}/materialize`), 413, "asset_too_large");
    const stream = (await call(`${largePath}/file`, { headers: { range: "bytes=1-2" } }))!;
    expect(stream.status).toBe(206);
    expect(stream.headers.get("content-range")).toBe(`bytes 1-2/${attachmentLimitForName("large.txt") + 1}`);
    expect(new Uint8Array(await stream.arrayBuffer())).toEqual(Uint8Array.of(0, 0));
    expect((await prisma.outcomeOutput.findUniqueOrThrow({ where: { id: large.id } })).assetRef).toBeNull();
  });

  test("materializes by entry and by owner-checked output ID and returns the appropriate response shape", async () => {
    const { outcome, output, relatedEntry } = await settleFiles({ "by-entry.txt": "entry bytes", "by-output.txt": "alias bytes" });
    const indexed = output("by-entry.txt");
    const legacy = output("by-output.txt");
    const indexedEntry = await relatedEntry(indexed.id);
    const legacyEntry = await relatedEntry(legacy.id);
    const entry = `${entryPath(indexedEntry.id)}/materialize`;
    const alias = `${outputPath(outcome.id, legacy.id)}/materialize`;
    await expectError(await post(entry, undefined, { sessionId: otherSessionId }), 404, "library_entry_not_found");
    await expectError(await post(alias, undefined, { sessionId: null }), 401, "unauthorized");
    await expectError(await post(alias, undefined, { sessionId: otherSessionId }), 404, "outcome_not_found");
    await expectError(await post(`${outputPath(outcome.id, crypto.randomUUID())}/materialize`), 404, "output_not_found");

    const materialized = await expectJson<LibraryEntryView>(await post(entry), 200);
    expect(materialized).toMatchObject({
      id: indexedEntry.id, sourceKind: "outcome_output", canMaterialize: false,
      assetRef: { assetId: createHash("sha256").update("entry bytes").digest("hex"), fileName: "by-entry.txt", byteSize: 11 },
    });
    expect(await expectJson<LibraryEntryView>(await post(entry), 200)).toEqual(materialized);
    await fixture.prisma.libraryEntry.delete({ where: { id: legacyEntry.id } });
    const byOutput = await expectJson<{ assetRef: AssetRef }>(await post(alias), 200);
    expect(Object.keys(byOutput)).toEqual(["assetRef"]);
    expect(byOutput.assetRef).toMatchObject({
      assetId: createHash("sha256").update("alias bytes").digest("hex"), fileName: "by-output.txt", byteSize: 11,
    });
    expect(await expectJson<{ assetRef: AssetRef }>(await post(alias), 200)).toEqual(byOutput);
    expect(await fixture.prisma.outcomeOutput.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ assetRef: byOutput.assetRef });
  });

  test("persists hidden bot preferences per owner and filters default list and recent views", async () => {
    const hiddenBot = await fixture.bot("Night Bot");
    const visibleBot = await fixture.bot("Visible Bot");
    const userUpload = await upload(`${fixture.marker}-mine.pdf`);
    const hiddenDeliverable = await settleFiles({ [`${fixture.marker}-night-shot.png`]: "png bytes" });
    await fixture.prisma.libraryEntry.updateMany({
      where: { outcomeId: hiddenDeliverable.outcome.id },
      data: { botId: hiddenBot.id },
    });
    const hiddenEntry = await fixture.prisma.libraryEntry.findFirstOrThrow({
      where: { outcomeId: hiddenDeliverable.outcome.id, kind: "file" },
    });
    const visibleAsset = await fixture.asset(`${fixture.marker}-visible.png`);
    const visibleEntry = await fixture.prisma.libraryEntry.create({
      data: {
        ownerId: fixture.ownerId,
        kind: "file",
        sourceKind: "channel_message",
        origin: "bot",
        dedupeKey: `${fixture.marker}:visible-bot`,
        title: visibleAsset.fileName,
        assetId: visibleAsset.assetId,
        assetRef: visibleAsset,
        fileName: visibleAsset.fileName,
        mimeType: visibleAsset.mimeType,
        byteSize: visibleAsset.byteSize,
        systemTags: ["sys:image"],
        botId: visibleBot.id,
        lastOpenedAt: new Date(),
      },
    });
    await fixture.prisma.libraryEntry.update({
      where: { id: hiddenEntry.id },
      data: { lastOpenedAt: new Date() },
    });

    expect(await expectJson<{ hiddenBotIds: string[] }>(await call("/library/preferences"), 200)).toEqual({
      hiddenBotIds: [],
    });
    await expectError(
      await call("/library/preferences", { method: "PUT", body: { hiddenBotIds: ["not-a-uuid"] } }),
      400,
      "invalid_request",
    );

    const saved = await expectJson<{ hiddenBotIds: string[] }>(
      await call("/library/preferences", { method: "PUT", body: { hiddenBotIds: [hiddenBot.id, hiddenBot.id] } }),
      200,
    );
    expect(saved).toEqual({ hiddenBotIds: [hiddenBot.id] });
    expect(await expectJson<{ hiddenBotIds: string[] }>(await call("/library/preferences"), 200)).toEqual({
      hiddenBotIds: [hiddenBot.id],
    });
    expect(
      await expectJson<{ hiddenBotIds: string[] }>(await call("/library/preferences", { sessionId: otherSessionId }), 200),
    ).toEqual({ hiddenBotIds: [] });

    const allPage = await expectJson<LibraryListResponse>(await call(`${entriesPath}?q=${fixture.marker}`), 200);
    expect(allPage.hiddenBotIds).toEqual([hiddenBot.id]);
    expect(allPage.items.map(item => item.id).sort()).toEqual([userUpload.item.id, visibleEntry.id].sort());
    expect(allPage.scopeCounts.all).toBe(2);
    expect(allPage.scopeCounts.bot_sent).toBe(1);
    expect(allPage.scopeCounts.user_sent).toBe(1);
    expect(allPage.facets.find(f => f.key === "sys:image")?.count).toBe(1);

    const explicitBotPage = await expectJson<LibraryListResponse>(
      await call(`${entriesPath}?botId=${hiddenBot.id}`),
      200,
    );
    expect(explicitBotPage.items.map(item => item.id)).toEqual([hiddenEntry.id]);
    expect(explicitBotPage.hiddenBotIds).toEqual([hiddenBot.id]);

    const outcomePage = await expectJson<LibraryListResponse>(
      await call(`${entriesPath}?outcomeId=${hiddenDeliverable.outcome.id}`),
      200,
    );
    expect(outcomePage.items.map(item => item.id)).toContain(hiddenEntry.id);

    const recent = await expectJson<LibraryRecentResponse>(await call(`${entriesPath}/recent`), 200);
    expect(recent.items.map(item => item.id)).not.toContain(hiddenEntry.id);
    expect(recent.items.map(item => item.id)).toContain(visibleEntry.id);
    expect(recent.items.map(item => item.id)).toContain(userUpload.item.id);
  });
});
