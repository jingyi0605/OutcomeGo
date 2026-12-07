import { ApiError } from "@outcomego/contracts";
import {
  deriveLibrarySystemTags,
  LibraryPreferencesInput,
  LibraryUpdateTagsInput,
  LibraryUploadInput,
  type LibraryDeleteResponse,
  type LibraryEntryMutationInput,
  type LibraryEntryView,
  type LibraryListInput,
  type LibraryOpenResponse,
  type LibraryPreferencesView,
  type LibraryRemoveLinkResponse,
  type LibraryUploadResponse,
} from "@outcomego/contracts/library";
import { lockAssetReferences, type Outcome, type Prisma, type PrismaClient } from "@outcomego/db";
import { backfillLibraryEntries, materializeOutputAsset, type ActorRef, type AssetStore } from "@outcomego/messaging";
import { Effect, Schema } from "effect";
import { libraryEntryView, libraryOwnerFilter, queryLibraryList, queryLibraryRecent, readLibraryHiddenBotIds } from "./library-query";
import type { OutcomeService } from "./outcome-service";
import { outcomeWrite } from "./outcome-write";

const entryNotFound = () => new ApiError(404, "library_entry_not_found", "Library entry not found");
const outcomeNotFound = () => new ApiError(404, "outcome_not_found", "Outcome not found");
const outputNotFound = () => new ApiError(404, "output_not_found", "Outcome output not found");
const entryTrashed = () => new ApiError(409, "library_entry_trashed", "Restore this entry before editing tags or pinning it");

const ownerActor = (ownerId: string): ActorRef => ownerId === "local" ? "owner:local" : `user:${ownerId}`;
const noteIsTrashed = (status: string) => status === "archived" || status === "cancelled";

function parseInput<Result, Encoded>(schema: Schema.Schema<Result, Encoded>, input: unknown): Result {
  const result = Schema.decodeUnknownEither(schema)(input);
  if (result._tag === "Left") throw new ApiError(400, "invalid_request", "Invalid library request", String(result.left));
  return result.right;
}

async function resolveOutcome<Result>(effect: Effect.Effect<Result, Error>): Promise<Result> {
  const result = await Effect.runPromise(Effect.either(effect));
  if (result._tag === "Left") throw result.left;
  return result.right;
}

export class LibraryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly assets: Pick<AssetStore, "metadata" | "ingestSource" | "normalizeRefs">,
    private readonly outcomes: Pick<OutcomeService, "update" | "act">,
    private readonly workspaceRoot: string,
  ) {}

  list(ownerId: string, input: LibraryListInput = {}) {
    return queryLibraryList(this.prisma, ownerId, input);
  }

  recent(ownerId: string, limit = 15) {
    return queryLibraryRecent(this.prisma, ownerId, limit);
  }

  async preferences(ownerId: string): Promise<LibraryPreferencesView> {
    return { hiddenBotIds: await readLibraryHiddenBotIds(this.prisma, ownerId) };
  }

  async updatePreferences(ownerId: string, value: LibraryPreferencesInput): Promise<LibraryPreferencesView> {
    const input = parseInput(LibraryPreferencesInput, value);
    const hiddenBotIds = [...input.hiddenBotIds];
    const row = await this.prisma.libraryPreferences.upsert({
      where: { ownerId },
      create: { ownerId, hiddenBotIds },
      update: { hiddenBotIds },
      select: { hiddenBotIds: true },
    });
    return { hiddenBotIds: row.hiddenBotIds };
  }

  startBackfill(): Promise<void> {
    return backfillLibraryEntries({ prisma: this.prisma, assets: this.assets, workspaceRoot: this.workspaceRoot });
  }

  async uploadFiles(ownerId: string, value: LibraryUploadInput): Promise<LibraryUploadResponse> {
    const input = parseInput(LibraryUploadInput, value);
    return outcomeWrite(this.prisma, `library-upload:${ownerId}`, input.clientRequestId, input, async tx => {
      const outcomeIds = [...new Set(input.linkOutcomeIds)];
      if (outcomeIds.length && await tx.outcome.count({ where: { ownerId, id: { in: outcomeIds } } }) !== outcomeIds.length)
        throw outcomeNotFound();

      await lockAssetReferences(tx, input.attachments.map(asset => `asset:${asset.assetId}`));
      const assets = await this.assets.normalizeRefs(input.attachments);
      const now = new Date();
      const items: LibraryEntryView[] = [];
      for (const asset of assets) {
        const id = crypto.randomUUID();
        const { assetId, fileName, mimeType, byteSize } = asset;
        await tx.libraryEntry.create({ data: {
          id, ownerId, kind: "file", sourceKind: "direct_upload", origin: "user",
          dedupeKey: `upload:${id}`, title: fileName, assetId, assetRef: asset,
          fileName, mimeType, byteSize, systemTags: deriveLibrarySystemTags({ fileName, mimeType }),
          tags: [...(input.tags ?? [])], lastOpenedAt: now,
          ...(outcomeIds.length ? { outcomeLinks: { createMany: {
            data: outcomeIds.map(outcomeId => ({ outcomeId, relation: "manual" })),
          } } } : {}),
        } });
        items.push(await this.view(tx, ownerId, id));
      }
      return { items };
    });
  }

  async updateTags(ownerId: string, entryId: string, value: LibraryUpdateTagsInput): Promise<LibraryEntryView> {
    const input = parseInput(LibraryUpdateTagsInput, value);
    const entry = await this.entry(this.prisma, ownerId, entryId);
    if (entry.kind === "note") {
      const note = this.note(entry.outcome, ownerId);
      if (entry.trashedAt || noteIsTrashed(note.status)) throw entryTrashed();
      await resolveOutcome(this.outcomes.update(note.id, input, ownerActor(ownerId)));
      return this.view(this.prisma, ownerId, entryId);
    }
    return outcomeWrite(this.prisma, `library-tags:${ownerId}:${entryId}`, input.clientRequestId, input, async tx => {
      await this.updateActiveEntry(tx, ownerId, entryId, { tags: [...input.tags], updatedAt: new Date() });
      return this.view(tx, ownerId, entryId);
    });
  }

  trashEntry(ownerId: string, entryId: string, input: LibraryEntryMutationInput): Promise<LibraryEntryView> {
    return this.setTrashed(ownerId, entryId, input, true);
  }

  restoreEntry(ownerId: string, entryId: string, input: LibraryEntryMutationInput): Promise<LibraryEntryView> {
    return this.setTrashed(ownerId, entryId, input, false);
  }

  private async setTrashed(ownerId: string, entryId: string, input: LibraryEntryMutationInput, trashed: boolean) {
    const entry = await this.entry(this.prisma, ownerId, entryId);
    if (entry.kind === "note") {
      const note = this.note(entry.outcome, ownerId);
      if (noteIsTrashed(note.status) !== trashed) {
        await resolveOutcome(this.outcomes.act(note.id, {
          ...input,
          action: trashed ? "archive" : "unarchive",
        }, ownerActor(ownerId)));
      }
      return this.view(this.prisma, ownerId, entryId);
    }
    const action = trashed ? "trash" : "restore";
    return outcomeWrite(this.prisma, `library-${action}:${ownerId}:${entryId}`, input.clientRequestId, input, async tx => {
      await tx.libraryEntry.updateMany({
        where: { id: entryId, ...libraryOwnerFilter(ownerId), trashedAt: trashed ? null : { not: null } },
        data: { trashedAt: trashed ? new Date() : null },
      });
      return this.view(tx, ownerId, entryId);
    });
  }

  async materializeEntry(ownerId: string, entryId: string): Promise<LibraryEntryView> {
    const entry = await this.entry(this.prisma, ownerId, entryId);
    if (entry.sourceKind !== "outcome_output")
      throw new ApiError(409, "library_materialize_not_allowed", "Only Outcome file outputs can be materialized");
    if (entry.assetRef !== null) return this.view(this.prisma, ownerId, entryId);
    if (!entry.outputId) throw outputNotFound();
    const output = await this.prisma.outcomeOutput.findFirst({
      where: { id: entry.outputId, kind: "file", outcome: { ownerId } },
      select: { id: true, outcomeId: true, workItemId: true },
    });
    if (!output) throw outputNotFound();
    await materializeOutputAsset({
      prisma: this.prisma, assets: this.assets, workspaceRoot: this.workspaceRoot,
      outputId: output.id, outcomeId: output.outcomeId, workItemId: output.workItemId,
    });
    return this.view(this.prisma, ownerId, entryId);
  }

  setPinned(ownerId: string, entryId: string, pinned: boolean): Promise<LibraryEntryView> {
    return this.prisma.$transaction(async tx => {
      await this.updateActiveEntry(tx, ownerId, entryId, { pinnedAt: pinned ? new Date() : null });
      return this.view(tx, ownerId, entryId);
    });
  }

  async markOpened(ownerId: string, entryId: string): Promise<LibraryOpenResponse> {
    const lastOpenedAt = new Date();
    const { count } = await this.prisma.libraryEntry.updateMany({
      where: { id: entryId, ...libraryOwnerFilter(ownerId) },
      data: { lastOpenedAt },
    });
    if (!count) throw entryNotFound();
    return { ok: true, lastOpenedAt: lastOpenedAt.toISOString() };
  }

  async deletePermanently(ownerId: string, entryId: string): Promise<LibraryDeleteResponse> {
    const { count } = await this.prisma.libraryEntry.deleteMany({
      where: { id: entryId, ...libraryOwnerFilter(ownerId), sourceKind: "direct_upload", trashedAt: { not: null } },
    });
    if (count) return { deleted: true };
    await this.entry(this.prisma, ownerId, entryId);
    throw new ApiError(409, "library_delete_not_allowed", "Only direct uploads in the trash can be permanently deleted");
  }

  addLink(ownerId: string, entryId: string, outcomeId: string): Promise<LibraryEntryView> {
    return this.prisma.$transaction(async tx => {
      await this.entry(tx, ownerId, entryId);
      await this.requireOwnedOutcome(tx, ownerId, outcomeId);
      await tx.libraryOutcomeLink.createMany({
        data: [{ entryId, outcomeId, relation: "manual" }],
        skipDuplicates: true,
      });
      return this.view(tx, ownerId, entryId);
    });
  }

  removeLink(ownerId: string, entryId: string, outcomeId: string): Promise<LibraryRemoveLinkResponse> {
    return this.prisma.$transaction(async tx => {
      await this.entry(tx, ownerId, entryId);
      await this.requireOwnedOutcome(tx, ownerId, outcomeId);
      const { count } = await tx.libraryOutcomeLink.deleteMany({ where: { entryId, outcomeId, relation: "manual" } });
      const entry = await this.view(tx, ownerId, entryId);
      if (!count && entry.linkedOutcomes.some(link => link.id === outcomeId && !link.removable))
        throw new ApiError(409, "library_system_link_locked", "System links cannot be removed");
      return { removed: count > 0, entry };
    });
  }

  private async updateActiveEntry(tx: Prisma.TransactionClient, ownerId: string, entryId: string, data: Prisma.LibraryEntryUpdateManyMutationInput) {
    const { count } = await tx.libraryEntry.updateMany({
      where: { id: entryId, ...libraryOwnerFilter(ownerId), trashedAt: null },
      data,
    });
    if (count) return;
    await this.entry(tx, ownerId, entryId);
    throw entryTrashed();
  }

  private async requireOwnedOutcome(tx: Prisma.TransactionClient, ownerId: string, id: string) {
    if (!await tx.outcome.findUnique({ where: { id, ownerId }, select: { id: true } })) throw outcomeNotFound();
  }

  private note(outcome: Pick<Outcome, "id" | "ownerId" | "kind" | "status"> | null, ownerId: string) {
    if (outcome?.kind !== "note" || outcome.ownerId !== ownerId) throw entryNotFound();
    return outcome;
  }

  private async entry(tx: Prisma.TransactionClient, ownerId: string, id: string) {
    const entry = await tx.libraryEntry.findFirst({
      where: { id, ...libraryOwnerFilter(ownerId) },
      include: { outcome: { select: { id: true, ownerId: true, kind: true, status: true } } },
    });
    if (!entry) throw entryNotFound();
    return entry;
  }

  private async view(tx: Prisma.TransactionClient, ownerId: string, entryId: string): Promise<LibraryEntryView> {
    const entry = await libraryEntryView(tx, ownerId, entryId);
    if (!entry) throw entryNotFound();
    return entry;
  }
}
