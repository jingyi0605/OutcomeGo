import { ApiError } from "@outcomego/contracts";
import {
  LibraryAddLinkInput,
  LibraryEntryMutationInput,
  LibraryListInput,
  LibraryPinInput,
  LibraryPreferencesInput,
  LibraryRecentInput,
  LibraryUpdateTagsInput,
  LibraryUploadInput,
} from "@outcomego/contracts/library";
import { Uuid } from "@outcomego/contracts/outcomes";
import { Schema } from "effect";
import { materializeOutputAsset, outcomeOutputFileResponse } from "../services/outcome-output-file";
import { serviceEffect } from "../services/service-utils";
import type { RouteContext } from "./context";
import { bodyRoute, dispatchRoutes, effectRoute } from "./dispatch";
import { outcomeOwner, requireOutcomeOwner } from "./outcome-owner";

const entryPath = /^\/api\/library\/entries\/([^/]+)$/;
const outputFilePath = /^\/api\/outcomes\/([^/]+)\/outputs\/([^/]+)\/file$/;
const outputMaterializePath = /^\/api\/outcomes\/([^/]+)\/outputs\/([^/]+)\/materialize$/;
const isUuid = Schema.is(Uuid);

const uuid = (value: string, field: string): string => {
  if (!isUuid(value)) throw new ApiError(400, "invalid_request", `${field} must be a UUID`);
  return value;
};

function parseQuery<Result, Encoded>(
  schema: Schema.Schema<Result, Encoded>,
  params: URLSearchParams,
): Result {
  const query: Record<string, unknown> = Object.fromEntries(params);
  const limit = params.get("limit");
  if (limit !== null && /^\d+$/.test(limit)) query.limit = Number(limit);
  const includeChildOutcomes = params.get("includeChildOutcomes");
  if (includeChildOutcomes === "true" || includeChildOutcomes === "false") {
    query.includeChildOutcomes = includeChildOutcomes === "true";
  }
  if (params.has("tag")) {
    delete query.tag;
    query.tags = params.getAll("tag");
  }
  const result = Schema.decodeUnknownEither(schema)(query);
  if (result._tag === "Left") {
    throw new ApiError(400, "invalid_request", "Invalid library query", String(result.left));
  }
  return result.right;
}

function withOwner<Result>(context: RouteContext, operation: (ownerId: string) => Promise<Result>) {
  return serviceEffect(async () => {
    const { ownerId } = await outcomeOwner(context);
    return operation(ownerId);
  });
}

async function validateOutputOwner(context: RouteContext, ownerId: string, outcome: string, output: string) {
  const outcomeId = uuid(outcome, "outcomeId");
  const outputId = uuid(output, "outputId");
  await requireOutcomeOwner(context, outcomeId, ownerId);
  return { outcomeId, outputId };
}

const routes = [
  effectRoute("GET", "/api/library/entries", context =>
    withOwner(context, ownerId => context.app.materials.list(ownerId, parseQuery(LibraryListInput, context.url.searchParams)))),
  effectRoute("GET", "/api/library/entries/recent", context =>
    withOwner(context, ownerId => context.app.materials.recent(ownerId, parseQuery(LibraryRecentInput, context.url.searchParams).limit))),
  effectRoute("GET", "/api/library/preferences", context =>
    withOwner(context, ownerId => context.app.materials.preferences(ownerId))),
  bodyRoute("PUT", "/api/library/preferences", LibraryPreferencesInput, (context, _, input) =>
    withOwner(context, ownerId => context.app.materials.updatePreferences(ownerId, input))),
  bodyRoute("POST", "/api/library/files", LibraryUploadInput, (context, _, input) =>
    withOwner(context, ownerId => context.app.materials.uploadFiles(ownerId, input)), 201),
  bodyRoute("PATCH", entryPath, LibraryUpdateTagsInput, (context, id, input) =>
    withOwner(context, ownerId => context.app.materials.updateTags(ownerId, uuid(id, "entryId"), input))),
  effectRoute("POST", /^\/api\/library\/entries\/([^/]+)\/materialize$/, (context, id) =>
    withOwner(context, ownerId => context.app.materials.materializeEntry(ownerId, uuid(id, "entryId")))),
  bodyRoute("POST", /^\/api\/library\/entries\/([^/]+)\/pin$/, LibraryPinInput, (context, id, input) =>
    withOwner(context, ownerId => context.app.materials.setPinned(ownerId, uuid(id, "entryId"), input.pinned))),
  effectRoute("POST", /^\/api\/library\/entries\/([^/]+)\/open$/, (context, id) =>
    withOwner(context, ownerId => context.app.materials.markOpened(ownerId, uuid(id, "entryId")))),
  bodyRoute("POST", /^\/api\/library\/entries\/([^/]+)\/trash$/, LibraryEntryMutationInput, (context, id, input) =>
    withOwner(context, ownerId => context.app.materials.trashEntry(ownerId, uuid(id, "entryId"), input))),
  bodyRoute("POST", /^\/api\/library\/entries\/([^/]+)\/restore$/, LibraryEntryMutationInput, (context, id, input) =>
    withOwner(context, ownerId => context.app.materials.restoreEntry(ownerId, uuid(id, "entryId"), input))),
  effectRoute("DELETE", entryPath, (context, id) =>
    withOwner(context, ownerId => context.app.materials.deletePermanently(ownerId, uuid(id, "entryId")))),
  bodyRoute("POST", /^\/api\/library\/entries\/([^/]+)\/links$/, LibraryAddLinkInput, (context, id, input) =>
    withOwner(context, ownerId => context.app.materials.addLink(ownerId, uuid(id, "entryId"), input.outcomeId))),
  effectRoute("DELETE", /^\/api\/library\/entries\/([^/]+)\/links\/([^/]+)$/, (context, id, outcomeId) =>
    withOwner(context, ownerId => context.app.materials.removeLink(ownerId, uuid(id, "entryId"), uuid(outcomeId, "outcomeId")))),
  effectRoute("POST", outputMaterializePath, (context, outcome, output) =>
    withOwner(context, async ownerId => {
      const { outcomeId, outputId } = await validateOutputOwner(context, ownerId, outcome, output);
      const { prisma, assets, workspaceRoot } = context.app;
      const row = await prisma.outcomeOutput.findFirst({
        where: { id: outputId, outcomeId },
        select: { kind: true, contentRef: true, workItemId: true },
      });
      if (!row) throw new ApiError(404, "output_not_found", "The output was not found");
      if (row.kind !== "file" || !row.contentRef) {
        throw new ApiError(400, "output_not_a_file", "The output does not reference a file");
      }
      const assetRef = await materializeOutputAsset({ prisma, assets, workspaceRoot, outcomeId, outputId, workItemId: row.workItemId });
      return { assetRef };
    })),
];

export async function libraryRoutes(context: RouteContext): Promise<Response | undefined> {
  const { app, path, request } = context;
  if (path.startsWith("/api/library/") || outputFilePath.test(path) || outputMaterializePath.test(path)) {
    await outcomeOwner(context);
  }
  if (request.method === "GET" || request.method === "HEAD") {
    const match = outputFilePath.exec(path);
    if (match) {
      const { ownerId } = await outcomeOwner(context);
      const { outcomeId, outputId } = await validateOutputOwner(context, ownerId, match[1]!, match[2]!);
      return outcomeOutputFileResponse(app.prisma, app.workspaceRoot, request, outcomeId, outputId);
    }
  }
  return dispatchRoutes(context, routes);
}
