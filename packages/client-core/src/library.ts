import type {
  AssetRef,
  LibraryAddLinkInput,
  LibraryDeleteResponse,
  LibraryEntryMutationInput,
  LibraryEntryView,
  LibraryListInput,
  LibraryListResponse,
  LibraryOpenResponse,
  LibraryPinInput,
  LibraryPreferencesInput,
  LibraryPreferencesView,
  LibraryRecentResponse,
  LibraryRemoveLinkResponse,
  LibraryUpdateTagsInput,
  LibraryUploadInput,
  LibraryUploadResponse,
} from "@outcomego/contracts";
import type { LibraryScope, LibrarySort } from "@outcomego/contracts/library";
import type { createJsonTransport } from "./http";

type Transport = ReturnType<typeof createJsonTransport>;

export type LibraryListOptions = Omit<LibraryListInput, "tags"> & {
  tags?: readonly string[];
  signal?: AbortSignal;
};

export interface LibraryRecentOptions {
  limit?: number;
  signal?: AbortSignal;
}

const encodePath = (value: string): string => encodeURIComponent(value);

const listQuery = (input: LibraryListOptions = {}): string => {
  const params = new URLSearchParams();
  if (input.scope) params.set("scope", input.scope);
  for (const tag of input.tags ?? []) params.append("tag", tag);
  if (input.q !== undefined) params.set("q", input.q);
  if (input.botId) params.set("botId", input.botId);
  if (input.outcomeId) params.set("outcomeId", input.outcomeId);
  if (input.includeChildOutcomes !== undefined) {
    params.set("includeChildOutcomes", String(input.includeChildOutcomes));
  }
  if (input.sort) params.set("sort", input.sort);
  if (input.cursor) params.set("cursor", input.cursor);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  return params.size > 0 ? `?${params.toString()}` : "";
};

const recentQuery = ({ limit }: LibraryRecentOptions): string =>
  limit === undefined ? "" : `?limit=${encodeURIComponent(String(limit))}`;

export const createLibraryClient = (transport: Transport) => ({
  list: (input: LibraryListOptions = {}) =>
    transport.request<LibraryListResponse>(`/api/v0/library/entries${listQuery(input)}`, {
      signal: input.signal,
    }),

  recent: (options: LibraryRecentOptions = {}) =>
    transport.request<LibraryRecentResponse>(
      `/api/v0/library/entries/recent${recentQuery(options)}`,
      { signal: options.signal }
    ),

  preferences: (signal?: AbortSignal) =>
    transport.request<LibraryPreferencesView>("/api/v0/library/preferences", { signal }),

  updatePreferences: (input: LibraryPreferencesInput) =>
    transport.request<LibraryPreferencesView>("/api/v0/library/preferences", {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  uploadFiles: (input: LibraryUploadInput) =>
    transport.request<LibraryUploadResponse>("/api/v0/library/files", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateTags: (entryId: string, input: LibraryUpdateTagsInput) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}`,
      { method: "PATCH", body: JSON.stringify(input) }
    ),

  materializeEntry: (entryId: string) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}/materialize`,
      { method: "POST" }
    ),

  materializeOutput: (outcomeId: string, outputId: string) =>
    transport.request<{ assetRef: AssetRef }>(
      `/api/v0/outcomes/${encodePath(outcomeId)}/outputs/${encodePath(outputId)}/materialize`,
      { method: "POST" }
    ),

  setPinned: (entryId: string, pinned: boolean) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}/pin`,
      { method: "POST", body: JSON.stringify({ pinned } satisfies LibraryPinInput) }
    ),

  markOpened: (entryId: string) =>
    transport.request<LibraryOpenResponse>(
      `/api/v0/library/entries/${encodePath(entryId)}/open`,
      { method: "POST" }
    ),

  trashEntry: (entryId: string, input: LibraryEntryMutationInput) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}/trash`,
      { method: "POST", body: JSON.stringify(input) }
    ),

  restoreEntry: (entryId: string, input: LibraryEntryMutationInput) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}/restore`,
      { method: "POST", body: JSON.stringify(input) }
    ),

  deletePermanently: (entryId: string) =>
    transport.request<LibraryDeleteResponse>(
      `/api/v0/library/entries/${encodePath(entryId)}`,
      { method: "DELETE" }
    ),

  addLink: (entryId: string, input: LibraryAddLinkInput) =>
    transport.request<LibraryEntryView>(
      `/api/v0/library/entries/${encodePath(entryId)}/links`,
      { method: "POST", body: JSON.stringify(input) }
    ),

  removeLink: (entryId: string, outcomeId: string) =>
    transport.request<LibraryRemoveLinkResponse>(
      `/api/v0/library/entries/${encodePath(entryId)}/links/${encodePath(outcomeId)}`,
      { method: "DELETE" }
    ),

  outcomeOutputFileUrl: (outcomeId: string, outputId: string, download = false) => {
    const query = download ? "?download=1" : "";
    return `${transport.baseUrl}/api/v0/outcomes/${encodePath(outcomeId)}/outputs/${encodePath(outputId)}/file${query}`;
  },
});

export type LibraryClient = ReturnType<typeof createLibraryClient>;

export type { AssetRef, LibraryScope, LibrarySort };
