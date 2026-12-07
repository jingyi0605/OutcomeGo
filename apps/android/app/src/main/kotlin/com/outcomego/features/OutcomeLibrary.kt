package com.outcomego.features

import kotlinx.serialization.Serializable
import java.net.URLEncoder

enum class LibraryScope(val wireValue: String) {
    All("all"),
    Notes("notes"),
    UserSent("user_sent"),
    BotSent("bot_sent"),
    Trash("trash"),
}

enum class LibrarySort(val wireValue: String) {
    Recent("recent"),
    Created("created"),
    Opened("opened"),
}

@Serializable
data class LibraryAssetRef(
    val assetId: String,
    val fileName: String,
    val mimeType: String = "application/octet-stream",
    val byteSize: Long = 0L,
    val kind: String = "file",
    val width: Int? = null,
    val height: Int? = null,
    val alt: String? = null,
)

@Serializable
data class LibraryFileMeta(
    val fileName: String,
    val mimeType: String = "application/octet-stream",
    val byteSize: Long = 0L,
)

@Serializable
data class LibraryEntryBot(
    val id: String,
    val name: String,
    val avatarColor: String = "",
    val hasAvatar: Boolean = false,
    val updatedAt: String = "",
)

@Serializable
data class LibraryLinkedOutcome(
    val id: String,
    val title: String,
    val kind: String = "standard",
    val status: String = "draft",
    val relation: String = "manual",
    val removable: Boolean = false,
)

@Serializable
data class LibraryNoteChildSummary(
    val outcomeCount: Int = 0,
    val deliverableCount: Int = 0,
)

@Serializable
data class LibraryEntry(
    val id: String,
    val kind: String = "file",
    val sourceKind: String = "direct_upload",
    val origin: String = "user",
    val title: String = "",
    val searchSnippet: String = "",
    val assetRef: LibraryAssetRef? = null,
    val file: LibraryFileMeta? = null,
    val outputFileUrl: String? = null,
    val canMaterialize: Boolean = false,
    val outcomeId: String? = null,
    val outcomeRevision: Int? = null,
    val outcomeStatus: String? = null,
    val canRestore: Boolean = false,
    val canDeletePermanently: Boolean = false,
    val channelId: String? = null,
    val channelMessageId: String? = null,
    val channelAvailable: Boolean = false,
    val bot: LibraryEntryBot? = null,
    val systemTags: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
    val linkedOutcomes: List<LibraryLinkedOutcome> = emptyList(),
    val noteChildSummary: LibraryNoteChildSummary? = null,
    val pinnedAt: String? = null,
    val lastOpenedAt: String? = null,
    val trashedAt: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
) {
    val isNote: Boolean get() = kind == "note"
    val isTrashed: Boolean get() = trashedAt != null
    val isPinned: Boolean get() = pinnedAt != null
    val canDownload: Boolean get() = assetRef != null || !outputFileUrl.isNullOrBlank()
    val isArchive: Boolean get() = "sys:archive" in systemTags
}

@Serializable
data class LibraryTagFacet(
    val key: String,
    val kind: String = "custom",
    val count: Int = 0,
)

@Serializable
data class LibraryPreferences(
    val hiddenBotIds: List<String> = emptyList(),
)

@Serializable
data class LibraryListPage(
    val items: List<LibraryEntry> = emptyList(),
    val nextCursor: String? = null,
    val facets: List<LibraryTagFacet> = emptyList(),
    val scopeCounts: Map<String, Int> = emptyMap(),
    val hiddenBotIds: List<String> = emptyList(),
)

@Serializable
data class LibraryRecentPage(
    val items: List<LibraryEntry> = emptyList(),
    val total: Int = 0,
)

@Serializable
data class LibraryRemoveLinkResult(
    val removed: Boolean = false,
    val entry: LibraryEntry,
)

/** Encodes a `GET /api/library/entries` path matching server `parseQuery` conventions. */
internal fun libraryEntriesPath(
    scope: LibraryScope = LibraryScope.All,
    query: String? = null,
    tags: List<String> = emptyList(),
    botId: String? = null,
    sort: LibrarySort = LibrarySort.Recent,
    cursor: String? = null,
    limit: Int = 40,
): String {
    val params = mutableListOf<String>()
    params += "scope=${encodeLibraryQuery(scope.wireValue)}"
    params += "sort=${encodeLibraryQuery(sort.wireValue)}"
    params += "limit=${limit.coerceIn(1, 100)}"
    query?.trim()?.takeIf { it.isNotEmpty() }?.let { params += "q=${encodeLibraryQuery(it)}" }
    tags.map { it.trim() }.filter { it.isNotEmpty() }.distinct().forEach { tag ->
        params += "tag=${encodeLibraryQuery(tag)}"
    }
    botId?.trim()?.takeIf { it.isNotEmpty() }?.let { params += "botId=${encodeLibraryQuery(it)}" }
    cursor?.trim()?.takeIf { it.isNotEmpty() }?.let { params += "cursor=${encodeLibraryQuery(it)}" }
    return "/api/library/entries?${params.joinToString("&")}"
}

private fun encodeLibraryQuery(value: String): String =
    URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

/** Parses user-entered custom tags separated by newlines or commas, enforcing server constraints. */
fun parseLibraryCustomTags(raw: String): List<String> = raw
    .split('\n', ',', '，')
    .map { it.trim().removePrefix("#").trim() }
    .filter { it.isNotEmpty() && it.length <= 40 && !it.startsWith("sys:", ignoreCase = true) }
    .distinct()
    .take(50)

/** Linked outcomes excluding self and parent_note, deduplicated by outcome ID. */
fun libraryLinkedOutcomesForDisplay(entry: LibraryEntry): List<LibraryLinkedOutcome> =
    entry.linkedOutcomes
        .filter { it.relation != "self" && it.relation != "parent_note" }
        .distinctBy { it.id }

/** Parent notes linked to a file entry, deduplicated by outcome ID. */
fun librarySourceNotesForDisplay(entry: LibraryEntry): List<LibraryLinkedOutcome> =
    entry.linkedOutcomes
        .filter { it.relation == "parent_note" }
        .distinctBy { it.id }

/** Converts a library file entry into an [Attachment] so the existing image and document previewers can render it. */
fun LibraryEntry.toPreviewAttachment(
    resolvedAsset: LibraryAssetRef? = assetRef,
    localUri: String? = null,
    state: AttachmentState = if (localUri != null) AttachmentState.Available else AttachmentState.Downloading,
): Attachment {
    val fileName = resolvedAsset?.fileName
        ?: file?.fileName
        ?: title.ifBlank { "attachment" }
    val mimeType = resolvedAsset?.mimeType
        ?: file?.mimeType
        ?: "application/octet-stream"
    val byteSize = resolvedAsset?.byteSize ?: file?.byteSize ?: 0L
    return Attachment(
        id = resolvedAsset?.assetId ?: id,
        name = fileName,
        mimeType = mimeType,
        sizeBytes = byteSize,
        state = state,
        localUri = localUri,
        width = resolvedAsset?.width,
        height = resolvedAsset?.height,
        alt = resolvedAsset?.alt,
    )
}
