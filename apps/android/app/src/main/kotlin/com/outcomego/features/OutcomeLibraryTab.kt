@file:OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)

package com.outcomego.features

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.IosShare
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.outcomego.android.ui.designsystem.GlassTier
import com.outcomego.android.ui.designsystem.SpatialGlassSurface
import com.outcomego.android.ui.designsystem.SpatialGlassTextField
import com.outcomego.android.ui.designsystem.SpatialPrimaryButton
import com.outcomego.android.ui.designsystem.SpatialRadii
import com.outcomego.android.ui.designsystem.SpatialSecondaryButton
import com.outcomego.android.ui.designsystem.SpatialSpacing
import com.outcomego.android.ui.designsystem.SpatialTheme
import com.outcomego.android.ui.screens.directory.ServerBotAvatar
import com.outcomego.android.ui.screens.directory.toComposeColor
import com.outcomego.mobile.core.OutcomeGoRequestException
import com.outcomego.mobile.core.OutcomeLinkTarget
import com.outcomego.mobile.core.OutcomeSummary
import com.outcomego.platform.NativeAttachmentPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private enum class LibraryTransferAction { Save, Share, OpenExternally }

private data class LibraryPreviewSession(
    val entry: LibraryEntry,
    val attachment: Attachment,
    val loading: Boolean = false,
    val error: String? = null,
    val downloadOnly: Boolean = false,
)

@Composable
internal fun OutcomeLibraryTab(
    gateway: FeatureGateway,
    bots: List<OutcomeBotOption>,
    accountName: String = "",
    refreshVersion: Int,
    selectedScope: LibraryScope,
    onScopeChange: (LibraryScope) -> Unit,
    onOpenOutcome: (String) -> Unit,
    onOpenChannel: ((String, String?) -> Unit)? = null,
    onAuthenticationRequired: (OutcomeLinkTarget) -> Unit,
) {
    val colors = SpatialTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptic = LocalAppHaptics.current

    var searchExpanded by rememberSaveable { mutableStateOf(false) }
    var queryText by rememberSaveable { mutableStateOf("") }
    var debouncedQuery by rememberSaveable { mutableStateOf("") }
    var selectedTags by remember { mutableStateOf<List<String>>(emptyList()) }
    var selectedBotId by rememberSaveable { mutableStateOf<String?>(null) }
    var hiddenBotIds by remember(gateway) { mutableStateOf<List<String>>(emptyList()) }
    var preferencesInFlight by remember(gateway) { mutableStateOf(0) }
    var preferencesSequence by remember(gateway) { mutableStateOf(0) }
    var sort by rememberSaveable { mutableStateOf(LibrarySort.Recent) }

    var page by remember(gateway) { mutableStateOf<LibraryListPage?>(null) }
    var scopeCounts by remember(gateway) { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var loading by remember(gateway) { mutableStateOf(false) }
    var pullRefreshing by remember(gateway) { mutableStateOf(false) }
    var loadingMore by remember(gateway) { mutableStateOf(false) }
    var unavailable by remember(gateway) { mutableStateOf(false) }
    var loadError by remember(gateway) { mutableStateOf(false) }
    var actionError by remember(gateway) { mutableStateOf<String?>(null) }
    var busyEntryId by remember(gateway) { mutableStateOf<String?>(null) }

    var previewSession by remember { mutableStateOf<LibraryPreviewSession?>(null) }
    var editingTagsEntry by remember { mutableStateOf<LibraryEntry?>(null) }
    var linkingEntry by remember { mutableStateOf<LibraryEntry?>(null) }
    var deletingEntry by remember { mutableStateOf<LibraryEntry?>(null) }
    var pendingSaveAttachment by remember { mutableStateOf<Attachment?>(null) }

    val saveErrorText = localizedText("Could not save file.", "无法保存文件。")
    val openErrorText = localizedText("Could not open material.", "无法打开资料。")
    val updateErrorText = localizedText("Could not update material.", "无法更新资料。")
    val updateTagsErrorText = localizedText("Could not update material tags.", "无法更新资料标签。")

    val saveDocumentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("*/*"),
    ) { destinationUri ->
        val attachment = pendingSaveAttachment
        pendingSaveAttachment = null
        if (destinationUri != null && attachment?.localUri != null) {
            scope.launch {
                val saved = copyLocalFileToUri(context, attachment.localUri, destinationUri)
                if (saved.isFailure) {
                    actionError = saved.exceptionOrNull()?.message ?: saveErrorText
                }
            }
        }
    }

    LaunchedEffect(queryText) {
        delay(250)
        debouncedQuery = queryText.trim()
    }

    suspend fun load(more: Boolean = false) {
        if (more && (loading || loadingMore)) return
        if (more) loadingMore = true else loading = true
        loadError = false
        unavailable = false
        val cursor = if (more) page?.nextCursor else null
        gateway.listLibraryEntries(
            scope = selectedScope,
            query = debouncedQuery.ifBlank { null },
            tags = selectedTags,
            botId = selectedBotId,
            sort = sort,
            cursor = cursor,
            limit = 40,
        ).fold(
            onSuccess = { next ->
                if (next == null) {
                    unavailable = true
                    page = null
                } else {
                    if (preferencesInFlight == 0) {
                        hiddenBotIds = next.hiddenBotIds
                    }
                    scopeCounts = next.scopeCounts
                    page = if (more && page != null) {
                        next.copy(items = (page!!.items + next.items).distinctBy { it.id })
                    } else {
                        next
                    }
                }
            },
            onFailure = { err ->
                val reqErr = err as? OutcomeGoRequestException
                when {
                    reqErr?.error?.status == 401 -> {
                        page = null
                        onAuthenticationRequired(OutcomeLinkTarget())
                    }
                    more && reqErr?.error?.code == "invalid_library_cursor" -> {
                        loadingMore = false
                        load(more = false)
                        return
                    }
                    else -> loadError = true
                }
            },
        )
        loading = false
        loadingMore = false
    }

    LaunchedEffect(gateway, selectedScope, debouncedQuery, selectedTags, selectedBotId, sort, refreshVersion) {
        load(more = false)
    }

    fun persistHiddenBots(next: List<String>, unselectBotId: String? = null) {
        val previous = hiddenBotIds
        val sequence = ++preferencesSequence
        preferencesInFlight++
        actionError = null
        hiddenBotIds = next
        scope.launch {
            gateway.updateLibraryPreferences(next).fold(
                onSuccess = { saved ->
                    if (sequence == preferencesSequence) {
                        hiddenBotIds = saved.hiddenBotIds
                        if (unselectBotId != null && selectedBotId == unselectBotId) {
                            selectedBotId = null
                        } else {
                            load(more = false)
                        }
                    }
                },
                onFailure = { err ->
                    if (sequence == preferencesSequence) {
                        hiddenBotIds = previous
                        actionError = err.message ?: updateErrorText
                    }
                },
            )
            preferencesInFlight--
        }
    }

    suspend fun resolveAndDownloadFile(entry: LibraryEntry): Result<Attachment> {
        var resolvedAsset = entry.assetRef
        if (resolvedAsset == null && entry.canMaterialize) {
            val materialized = gateway.materializeLibraryEntry(entry.id)
            if (materialized.isSuccess) {
                resolvedAsset = materialized.getOrNull()?.assetRef
            }
        }
        val localPathResult = when {
            resolvedAsset != null -> gateway.downloadAttachment(resolvedAsset.assetId)
            !entry.outputFileUrl.isNullOrBlank() -> {
                val sep = if ('?' in entry.outputFileUrl) "&" else "?"
                gateway.downloadServerFile("${entry.outputFileUrl}${sep}download=1")
            }
            else -> Result.failure(IllegalStateException("No downloadable file available."))
        }
        return localPathResult.map { localPath ->
            entry.toPreviewAttachment(
                resolvedAsset = resolvedAsset,
                localUri = localPath,
                state = AttachmentState.Available,
            )
        }
    }

    fun launchTransfer(attachment: Attachment, action: LibraryTransferAction) {
        when (action) {
            LibraryTransferAction.Save -> {
                pendingSaveAttachment = attachment
                saveDocumentLauncher.launch(attachment.name.ifBlank { "attachment" })
            }
            LibraryTransferAction.Share -> {
                val localPath = attachment.localUri ?: return
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = attachment.mimeType.ifBlank { "application/octet-stream" }
                    putExtra(Intent.EXTRA_STREAM, NativeAttachmentPreview.contentUri(context, localPath))
                    putExtra(Intent.EXTRA_TEXT, attachment.name)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                context.startActivity(Intent.createChooser(intent, attachment.name))
            }
            LibraryTransferAction.OpenExternally -> {
                NativeAttachmentPreview.open(context, attachment).onFailure { err ->
                    actionError = err.message ?: openErrorText
                }
            }
        }
    }

    fun runFileTransfer(entry: LibraryEntry, action: LibraryTransferAction) {
        scope.launch {
            busyEntryId = entry.id
            actionError = null
            resolveAndDownloadFile(entry).fold(
                onSuccess = { downloaded -> launchTransfer(downloaded, action) },
                onFailure = { err ->
                    actionError = err.message ?: openErrorText
                },
            )
            busyEntryId = null
        }
    }

    fun markOpenedInBackground(entry: LibraryEntry) {
        if (entry.isTrashed) return
        scope.launch {
            gateway.markLibraryEntryOpened(entry.id)
            if (sort == LibrarySort.Opened) load(more = false)
        }
    }

    fun openEntry(entry: LibraryEntry) {
        actionError = null
        if (entry.isNote && !entry.outcomeId.isNullOrBlank()) {
            markOpenedInBackground(entry)
            onOpenOutcome(entry.outcomeId)
            return
        }
        if (entry.isArchive && entry.canDownload) {
            markOpenedInBackground(entry)
            runFileTransfer(entry, LibraryTransferAction.Save)
            return
        }
        if (entry.assetRef != null || entry.canMaterialize || !entry.outputFileUrl.isNullOrBlank()) {
            val downloadOnly = entry.assetRef == null && !entry.canMaterialize && !entry.outputFileUrl.isNullOrBlank()
            val initialAttachment = entry.toPreviewAttachment(
                state = if (downloadOnly) AttachmentState.Available else AttachmentState.Downloading,
            )
            previewSession = LibraryPreviewSession(
                entry = entry,
                attachment = initialAttachment,
                loading = !downloadOnly,
                downloadOnly = downloadOnly,
            )
            markOpenedInBackground(entry)
            if (!downloadOnly) {
                scope.launch {
                    resolveAndDownloadFile(entry).fold(
                        onSuccess = { downloaded ->
                            previewSession = previewSession?.takeIf { it.entry.id == entry.id }?.copy(
                                attachment = downloaded,
                                loading = false,
                                error = null,
                            )
                        },
                        onFailure = { err ->
                            previewSession = previewSession?.takeIf { it.entry.id == entry.id }?.copy(
                                attachment = initialAttachment.copy(state = AttachmentState.Failed),
                                loading = false,
                                error = err.message ?: openErrorText,
                            )
                        },
                    )
                }
            }
            return
        }
        if (entry.channelAvailable && !entry.channelId.isNullOrBlank() && onOpenChannel != null) {
            onOpenChannel(entry.channelId, entry.channelMessageId)
        }
    }

    val mergedBots = remember(bots, page?.items) {
        val byId = linkedMapOf<String, OutcomeBotOption>()
        bots.forEach { byId[it.id] = it }
        page?.items.orEmpty().forEach { entry ->
            entry.bot?.let { bot -> byId.putIfAbsent(bot.id, OutcomeBotOption(bot.id, bot.name)) }
        }
        byId.values.toList()
    }
    val hasFilters = queryText.isNotBlank() || selectedTags.isNotEmpty() || !selectedBotId.isNullOrBlank()
    val activeSearchFilterCount =
        (if (queryText.isNotBlank()) 1 else 0) +
            selectedTags.size +
            (if (!selectedBotId.isNullOrBlank()) 1 else 0) +
            (if (sort != LibrarySort.Recent) 1 else 0)

    Column(modifier = Modifier.fillMaxSize()) {
        // Single compact row: Search & filter toggle on the left of scope pills ("全部", "笔记", ...)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = SpatialSpacing.md, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            LibrarySearchToggleButton(
                expanded = searchExpanded,
                activeCount = activeSearchFilterCount,
                onClick = {
                    haptic.play(HapticEffect.Selection)
                    searchExpanded = !searchExpanded
                },
            )
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LibraryScope.entries.forEach { candidate ->
                    val count = scopeCounts[candidate.wireValue]
                    val label = libraryScopeLabel(candidate)
                    val pillText = if (count != null && count > 0) "$label $count" else label
                    LibraryScopePill(
                        label = pillText,
                        selected = selectedScope == candidate,
                        onClick = {
                            if (selectedScope != candidate) {
                                haptic.play(HapticEffect.Selection)
                                selectedTags = emptyList()
                                onScopeChange(candidate)
                            }
                        },
                    )
                }
            }
        }

        // Collapsible search + filter drawer revealed only when the search button is toggled open
        AnimatedVisibility(
            visible = searchExpanded,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            SpatialGlassSurface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = SpatialSpacing.md, vertical = 4.dp),
                tier = GlassTier.Subtle,
                shape = RoundedCornerShape(SpatialRadii.lg),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SpatialGlassTextField(
                        value = queryText,
                        onValueChange = { queryText = it },
                        placeholder = localizedText("Search materials", "搜索资料"),
                        singleLine = true,
                        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        trailingIcon = if (queryText.isNotEmpty()) {
                            {
                                IconButton(onClick = { queryText = ""; debouncedQuery = "" }) {
                                    Icon(Icons.Outlined.Close, contentDescription = localizedText("Clear", "清除"), modifier = Modifier.size(18.dp))
                                }
                            }
                        } else {
                            null
                        },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { debouncedQuery = queryText.trim() }),
                    )

                    LibraryFilterStrip(
                        sort = sort,
                        onSortChange = { sort = it },
                        bots = mergedBots,
                        selectedBotId = selectedBotId,
                        onBotChange = { selectedBotId = it },
                        hiddenBotIds = hiddenBotIds,
                        onToggleHiddenBot = { targetBotId ->
                            val isHidden = targetBotId in hiddenBotIds
                            val next = if (isHidden) {
                                hiddenBotIds.filterNot { it == targetBotId }
                            } else {
                                hiddenBotIds + targetBotId
                            }
                            persistHiddenBots(next, unselectBotId = if (isHidden) null else targetBotId)
                        },
                        onShowAllBots = {
                            if (hiddenBotIds.isNotEmpty()) persistHiddenBots(emptyList())
                        },
                        facets = page?.facets.orEmpty(),
                        selectedTags = selectedTags,
                        onToggleTag = { tag ->
                            selectedTags = if (tag in selectedTags) selectedTags - tag else selectedTags + tag
                        },
                        onClearTags = { selectedTags = emptyList() },
                    )
                }
            }
        }

        // Results list with pull-to-refresh
        PullToRefreshBox(
            isRefreshing = pullRefreshing,
            onRefresh = {
                if (!pullRefreshing) {
                    scope.launch {
                        pullRefreshing = true
                        load(more = false)
                        pullRefreshing = false
                    }
                }
            },
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = SpatialSpacing.md, vertical = SpatialSpacing.xs),
                verticalArrangement = Arrangement.spacedBy(SpatialSpacing.sm),
            ) {
            actionError?.let { message ->
                item("action-error") {
                    SpatialGlassSurface(
                        tier = GlassTier.Subtle,
                        shape = RoundedCornerShape(SpatialRadii.md),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = message,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.danger,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(onClick = { actionError = null }, modifier = Modifier.size(24.dp)) {
                                Icon(Icons.Outlined.Close, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.textSecondary)
                            }
                        }
                    }
                }
            }

            if (loading && page == null) {
                item("loading") {
                    Box(Modifier.fillMaxWidth().padding(vertical = 36.dp), contentAlignment = Alignment.Center) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(26.dp), strokeWidth = 2.5.dp)
                            Text(
                                localizedText("Loading materials…", "正在加载资料…"),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                            )
                        }
                    }
                }
            } else if (unavailable) {
                item("unavailable") {
                    LibraryEmptyState(
                        title = localizedText(
                            "Document Library is not enabled on this server.",
                            "当前服务器未启用资料库功能。",
                        ),
                    )
                }
            } else if (loadError && page == null) {
                item("error") {
                    LibraryEmptyState(
                        title = localizedText("Could not load materials.", "无法加载资料。"),
                        actionLabel = localizedText("Retry", "重试"),
                        onAction = { scope.launch { load(more = false) } },
                    )
                }
            } else {
                if (loadError) {
                    item("refresh-error") {
                        TextButton(onClick = { scope.launch { load(more = false) } }) {
                            Text(localizedText("Could not load materials. Retry", "无法加载资料，点击重试"), color = colors.danger)
                        }
                    }
                }
                val entries = page?.items.orEmpty()
                if (entries.isEmpty() && !loading) {
                    item("empty") {
                        val emptyText = when {
                            hasFilters -> localizedText("No matching materials", "没有匹配的资料")
                            selectedScope == LibraryScope.Trash -> localizedText("Recycle bin is empty.", "回收站为空。")
                            else -> localizedText("No materials yet.", "还没有资料。")
                        }
                        LibraryEmptyState(
                            title = emptyText,
                            actionLabel = if (hasFilters) localizedText("Clear filters", "清除筛选") else null,
                            onAction = if (hasFilters) {
                                {
                                    queryText = ""
                                    debouncedQuery = ""
                                    selectedTags = emptyList()
                                    selectedBotId = null
                                }
                            } else {
                                null
                            },
                        )
                    }
                } else {
                    items(entries, key = { it.id }) { entry ->
                        LibraryEntryCard(
                            entry = entry,
                            bots = bots,
                            accountName = accountName,
                            showSnippet = debouncedQuery.isNotBlank(),
                            busy = busyEntryId == entry.id,
                            onClick = { openEntry(entry) },
                            onOpenOutcome = onOpenOutcome,
                            onOpenChannel = onOpenChannel,
                            onPreview = { openEntry(entry) },
                            onDownload = { runFileTransfer(entry, LibraryTransferAction.Save) },
                            onShare = { runFileTransfer(entry, LibraryTransferAction.Share) },
                            onOpenExternally = { runFileTransfer(entry, LibraryTransferAction.OpenExternally) },
                            onTogglePin = {
                                scope.launch {
                                    busyEntryId = entry.id
                                    actionError = null
                                    gateway.setLibraryEntryPinned(entry.id, !entry.isPinned).fold(
                                        onSuccess = { load(more = false) },
                                        onFailure = { actionError = it.message ?: updateErrorText },
                                    )
                                    busyEntryId = null
                                }
                            },
                            onEditTags = { editingTagsEntry = entry },
                            onManageLinks = { linkingEntry = entry },
                            onTrash = {
                                scope.launch {
                                    busyEntryId = entry.id
                                    actionError = null
                                    gateway.trashLibraryEntry(entry.id, entry.outcomeRevision).fold(
                                        onSuccess = { load(more = false) },
                                        onFailure = { err ->
                                            if ((err as? OutcomeGoRequestException)?.error?.status == 409) load(more = false)
                                            actionError = err.message ?: updateErrorText
                                        },
                                    )
                                    busyEntryId = null
                                }
                            },
                            onRestore = {
                                scope.launch {
                                    busyEntryId = entry.id
                                    actionError = null
                                    gateway.restoreLibraryEntry(entry.id, entry.outcomeRevision).fold(
                                        onSuccess = { load(more = false) },
                                        onFailure = { err ->
                                            if ((err as? OutcomeGoRequestException)?.error?.status == 409) load(more = false)
                                            actionError = err.message ?: updateErrorText
                                        },
                                    )
                                    busyEntryId = null
                                }
                            },
                            onDeletePermanently = { deletingEntry = entry },
                        )
                    }
                    if (!page?.nextCursor.isNullOrBlank()) {
                        item("load-more") {
                            Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                SpatialSecondaryButton(
                                    label = if (loadingMore) localizedText("Loading…", "加载中…") else localizedText("Load more", "加载更多"),
                                    enabled = !loadingMore,
                                    onClick = { scope.launch { load(more = true) } },
                                )
                            }
                        }
                    }
                }
            }
            item("bottom-space") { Spacer(Modifier.height(24.dp)) }
            }
        }
    }

    // In-app preview dialog
    previewSession?.let { session ->
        LibraryPreviewDialog(
            session = session,
            onDismiss = { previewSession = null },
            onRetry = { openEntry(session.entry) },
            onSave = {
                if (session.attachment.localUri != null) {
                    launchTransfer(session.attachment, LibraryTransferAction.Save)
                } else {
                    runFileTransfer(session.entry, LibraryTransferAction.Save)
                }
            },
            onShare = {
                if (session.attachment.localUri != null) {
                    launchTransfer(session.attachment, LibraryTransferAction.Share)
                } else {
                    runFileTransfer(session.entry, LibraryTransferAction.Share)
                }
            },
            onOpenExternally = {
                if (session.attachment.localUri != null) {
                    launchTransfer(session.attachment, LibraryTransferAction.OpenExternally)
                } else {
                    runFileTransfer(session.entry, LibraryTransferAction.OpenExternally)
                }
            },
        )
    }

    // Edit tags dialog
    editingTagsEntry?.let { target ->
        LibraryEditTagsDialog(
            entry = target,
            onDismiss = { editingTagsEntry = null },
            onSave = { tags ->
                scope.launch {
                    busyEntryId = target.id
                    actionError = null
                    gateway.updateLibraryEntryTags(target.id, tags, target.outcomeRevision).fold(
                        onSuccess = {
                            editingTagsEntry = null
                            load(more = false)
                        },
                        onFailure = { err ->
                            if ((err as? OutcomeGoRequestException)?.error?.status == 409) load(more = false)
                            actionError = err.message ?: updateTagsErrorText
                            editingTagsEntry = null
                        },
                    )
                    busyEntryId = null
                }
            },
        )
    }

    // Manage outcome links dialog
    linkingEntry?.let { target ->
        LibraryLinkOutcomeDialog(
            gateway = gateway,
            entry = target,
            onDismiss = { linkingEntry = null },
            onOpenOutcome = { id ->
                linkingEntry = null
                onOpenOutcome(id)
            },
            onEntryUpdated = { updated ->
                linkingEntry = updated
                scope.launch { load(more = false) }
            },
        )
    }

    // Permanent delete confirmation
    deletingEntry?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingEntry = null },
            title = { Text(localizedText("Delete permanently", "永久删除")) },
            text = { Text(localizedText("Delete this uploaded material permanently?", "要永久删除这份上传资料吗？")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        val toDelete = target
                        deletingEntry = null
                        scope.launch {
                            busyEntryId = toDelete.id
                            actionError = null
                            gateway.deleteLibraryEntryPermanently(toDelete.id).fold(
                                onSuccess = { load(more = false) },
                                onFailure = { actionError = it.message ?: updateErrorText },
                            )
                            busyEntryId = null
                        }
                    },
                ) {
                    Text(localizedText("Delete permanently", "永久删除"), color = colors.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingEntry = null }) {
                    Text(localizedText("Cancel", "取消"))
                }
            },
        )
    }
}

@Composable
private fun LibraryFilterStrip(
    sort: LibrarySort,
    onSortChange: (LibrarySort) -> Unit,
    bots: List<OutcomeBotOption>,
    selectedBotId: String?,
    onBotChange: (String?) -> Unit,
    hiddenBotIds: List<String>,
    onToggleHiddenBot: (String) -> Unit,
    onShowAllBots: () -> Unit,
    facets: List<LibraryTagFacet>,
    selectedTags: List<String>,
    onToggleTag: (String) -> Unit,
    onClearTags: () -> Unit,
) {
    val colors = SpatialTheme.colors
    var sortMenuOpen by remember { mutableStateOf(false) }
    var botMenuOpen by remember { mutableStateOf(false) }

    val visibleFacets = remember(facets, selectedTags) {
        val byKey = facets.associateBy { it.key }
        val chosen = selectedTags.map { key ->
            byKey[key] ?: LibraryTagFacet(key = key, kind = if (key.startsWith("sys:")) "system" else "custom", count = 0)
        }
        val others = facets.filter { it.count > 0 && it.key !in selectedTags }
        chosen + others
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Sort dropdown pill
        Box {
            LibraryControlPill(
                label = librarySortLabel(sort),
                selected = sort != LibrarySort.Recent,
                leadingIcon = Icons.AutoMirrored.Outlined.Sort,
                onClick = { sortMenuOpen = true },
            )
            DropdownMenu(expanded = sortMenuOpen, onDismissRequest = { sortMenuOpen = false }) {
                LibrarySort.entries.forEach { candidate ->
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = librarySortLabel(candidate),
                                fontWeight = if (candidate == sort) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        },
                        onClick = {
                            sortMenuOpen = false
                            onSortChange(candidate)
                        },
                    )
                }
            }
        }

        // Bot dropdown pill
        if (bots.isNotEmpty() || hiddenBotIds.isNotEmpty()) {
            val activeBotName = bots.firstOrNull { it.id == selectedBotId }?.name
            val hiddenSet = remember(hiddenBotIds) { hiddenBotIds.toSet() }
            Box {
                LibraryControlPill(
                    label = activeBotName ?: localizedText("All Bots", "全部机器人"),
                    selected = !selectedBotId.isNullOrBlank(),
                    leadingIcon = Icons.Outlined.SmartToy,
                    onClick = { botMenuOpen = true },
                )
                DropdownMenu(expanded = botMenuOpen, onDismissRequest = { botMenuOpen = false }) {
                    DropdownMenuItem(
                        text = {
                            Text(
                                localizedText("All Bots", "全部机器人"),
                                fontWeight = if (selectedBotId == null) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        },
                        onClick = {
                            botMenuOpen = false
                            onBotChange(null)
                        },
                    )
                    if (hiddenBotIds.isNotEmpty()) {
                        DropdownMenuItem(
                            text = {
                                Text(
                                    localizedText("Show all bots", "显示全部机器人"),
                                    color = colors.accent,
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    Icons.Outlined.Visibility,
                                    contentDescription = null,
                                    tint = colors.accent,
                                    modifier = Modifier.size(18.dp),
                                )
                            },
                            onClick = {
                                onShowAllBots()
                            },
                        )
                    }
                    if (bots.isNotEmpty()) {
                        HorizontalDivider()
                    }
                    bots.forEach { bot ->
                        val isHidden = bot.id in hiddenSet
                        val toggleDesc = if (isHidden) {
                            localizedText("Show ${bot.name} attachments", "显示「${bot.name}」的附件")
                        } else {
                            localizedText("Hide ${bot.name} attachments", "不显示「${bot.name}」的附件")
                        }
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = bot.name,
                                    fontWeight = if (bot.id == selectedBotId) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (isHidden) colors.textTertiary else colors.textPrimary,
                                    textDecoration = if (isHidden) TextDecoration.LineThrough else null,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            trailingIcon = {
                                IconButton(
                                    onClick = { onToggleHiddenBot(bot.id) },
                                    modifier = Modifier.size(32.dp),
                                ) {
                                    Icon(
                                        imageVector = if (isHidden) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                                        contentDescription = toggleDesc,
                                        tint = if (isHidden) colors.textSecondary else colors.textTertiary,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            },
                            onClick = {
                                botMenuOpen = false
                                onBotChange(bot.id)
                            },
                        )
                    }
                }
            }
        }

        // Tag facet pills
        if (visibleFacets.isNotEmpty()) {
            LibraryControlPill(
                label = localizedText("Any", "不限"),
                selected = selectedTags.isEmpty(),
                onClick = onClearTags,
            )
            visibleFacets.forEach { facet ->
                val isSelected = facet.key in selectedTags
                val label = libraryTagLabel(facet.key)
                LibraryControlPill(
                    label = if (facet.count > 0) "$label ${facet.count}" else label,
                    selected = isSelected,
                    onClick = { onToggleTag(facet.key) },
                )
            }
        }
    }
}

@Composable
private fun LibraryControlPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    leadingIcon: androidx.compose.ui.graphics.vector.ImageVector? = null,
) {
    val colors = SpatialTheme.colors
    val shape = RoundedCornerShape(SpatialRadii.pill)
    Row(
        modifier = Modifier
            .clip(shape)
            .background(if (selected) colors.accent.copy(alpha = 0.14f) else colors.glassSubtle)
            .border(
                width = 0.75.dp,
                color = if (selected) colors.accent.copy(alpha = 0.40f) else colors.hairline,
                shape = shape,
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (leadingIcon != null) {
            Icon(
                imageVector = leadingIcon,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (selected) colors.accent else colors.textSecondary,
            )
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            ),
            color = if (selected) colors.accent else colors.textSecondary,
            maxLines = 1,
        )
    }
}

@Composable
private fun LibrarySearchToggleButton(
    expanded: Boolean,
    activeCount: Int,
    onClick: () -> Unit,
) {
    val colors = SpatialTheme.colors
    val highlighted = expanded || activeCount > 0
    val toggleLabel = localizedText("Search & filter", "搜索与筛选")
    val shape = RoundedCornerShape(SpatialRadii.pill)
    Surface(
        modifier = Modifier
            .height(34.dp)
            .semantics { contentDescription = toggleLabel },
        shape = shape,
        color = if (highlighted) colors.accent.copy(alpha = 0.14f) else colors.glassSubtle,
        border = BorderStroke(
            width = 0.75.dp,
            color = if (highlighted) colors.accent.copy(alpha = 0.45f) else colors.hairline,
        ),
        onClick = onClick,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = if (activeCount > 0 && !expanded) 10.dp else 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(
                imageVector = if (expanded) Icons.Outlined.Close else Icons.Outlined.Search,
                contentDescription = null,
                tint = if (highlighted) colors.accent else colors.textSecondary,
                modifier = Modifier.size(16.dp),
            )
            if (activeCount > 0 && !expanded) {
                Text(
                    text = activeCount.toString(),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.accent,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun LibraryScopePill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = SpatialTheme.colors
    val shape = RoundedCornerShape(SpatialRadii.pill)
    Box(
        modifier = Modifier
            .height(34.dp)
            .clip(shape)
            .background(if (selected) colors.glassFloating else colors.glassSubtle)
            .border(
                width = 0.75.dp,
                color = if (selected) colors.glassBorderMid else colors.hairline,
                shape = shape,
            )
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            ),
            color = if (selected) colors.textPrimary else colors.textSecondary,
            maxLines = 1,
        )
    }
}

@Composable
private fun LibraryEntryCard(
    entry: LibraryEntry,
    bots: List<OutcomeBotOption>,
    accountName: String,
    showSnippet: Boolean,
    busy: Boolean,
    onClick: () -> Unit,
    onOpenOutcome: (String) -> Unit,
    onOpenChannel: ((String, String?) -> Unit)?,
    onPreview: () -> Unit,
    onDownload: () -> Unit,
    onShare: () -> Unit,
    onOpenExternally: () -> Unit,
    onTogglePin: () -> Unit,
    onEditTags: () -> Unit,
    onManageLinks: () -> Unit,
    onTrash: () -> Unit,
    onRestore: () -> Unit,
    onDeletePermanently: () -> Unit,
) {
    val colors = SpatialTheme.colors
    var menuExpanded by remember { mutableStateOf(false) }

    val linkedOutcomes = remember(entry.linkedOutcomes) { libraryLinkedOutcomesForDisplay(entry) }
    val sourceNotes = remember(entry.linkedOutcomes) { librarySourceNotesForDisplay(entry) }
    val fileName = entry.assetRef?.fileName ?: entry.file?.fileName ?: entry.title
    val sizeBytes = entry.assetRef?.byteSize ?: entry.file?.byteSize

    SpatialGlassSurface(
        modifier = Modifier.fillMaxWidth(),
        tier = GlassTier.Card,
        shape = RoundedCornerShape(SpatialRadii.lg),
        onClick = onClick,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (entry.isNote) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.accent.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Description,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                } else {
                    FileGlyph(fileName = fileName, scale = 0.92f)
                }

                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (entry.isPinned) {
                            Icon(
                                imageVector = Icons.Outlined.PushPin,
                                contentDescription = localizedText("Pinned", "已置顶"),
                                tint = colors.accent,
                                modifier = Modifier.size(13.dp),
                            )
                        }
                        Text(
                            text = entry.title.ifBlank { fileName.ifBlank { localizedText("Untitled", "未命名") } },
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.textPrimary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }

                    val metaParts = buildList {
                        if (entry.isNote) {
                            add(localizedText("Note", "笔记"))
                        } else if (sizeBytes != null && sizeBytes > 0) {
                            add(formatAttachmentSize(sizeBytes))
                        }
                        val timeRaw = entry.updatedAt.ifBlank { entry.createdAt }
                        if (timeRaw.isNotBlank()) add(formatOutcomeTimestamp(timeRaw))
                    }
                    if (metaParts.isNotEmpty()) {
                        Text(
                            text = metaParts.joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Column(
                    horizontalAlignment = Alignment.End,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Box {
                        if (busy) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp).padding(2.dp), strokeWidth = 2.dp)
                        } else {
                            IconButton(
                                onClick = { menuExpanded = true },
                                modifier = Modifier.size(28.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Outlined.MoreHoriz,
                                    contentDescription = localizedText("More actions", "更多操作"),
                                    tint = colors.textSecondary,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                        if (entry.isNote && !entry.outcomeId.isNullOrBlank()) {
                            DropdownMenuItem(
                                text = { Text(localizedText("Open material", "打开资料")) },
                                onClick = { menuExpanded = false; onPreview() },
                            )
                        }
                        if (!entry.isNote && entry.canDownload && !entry.isArchive) {
                            DropdownMenuItem(
                                text = { Text(localizedText("Preview material", "预览资料")) },
                                onClick = { menuExpanded = false; onPreview() },
                            )
                        }
                        if (!entry.isNote && entry.canDownload) {
                            DropdownMenuItem(
                                text = { Text(localizedText("Download file", "下载文件")) },
                                onClick = { menuExpanded = false; onDownload() },
                            )
                            DropdownMenuItem(
                                text = { Text(localizedText("Share", "分享")) },
                                onClick = { menuExpanded = false; onShare() },
                            )
                            DropdownMenuItem(
                                text = { Text(localizedText("Open with…", "使用其他应用打开")) },
                                onClick = { menuExpanded = false; onOpenExternally() },
                            )
                        }
                        if (entry.channelAvailable && !entry.channelId.isNullOrBlank() && onOpenChannel != null) {
                            DropdownMenuItem(
                                text = { Text(localizedText("Open source conversation", "打开来源对话")) },
                                onClick = { menuExpanded = false; onOpenChannel(entry.channelId, entry.channelMessageId) },
                            )
                        }
                        if (!entry.isNote && linkedOutcomes.size == 1) {
                            DropdownMenuItem(
                                text = { Text(localizedText("View linked outcomes", "查看关联目标")) },
                                onClick = { menuExpanded = false; onOpenOutcome(linkedOutcomes.first().id) },
                            )
                        }
                        if (!entry.isNote && sourceNotes.size == 1) {
                            DropdownMenuItem(
                                text = { Text(localizedText("View source note", "查看来源笔记")) },
                                onClick = { menuExpanded = false; onOpenOutcome(sourceNotes.first().id) },
                            )
                        }
                        HorizontalDivider(color = colors.hairline)
                        if (entry.isTrashed) {
                            if (entry.canRestore) {
                                DropdownMenuItem(
                                    text = { Text(localizedText("Restore", "恢复")) },
                                    onClick = { menuExpanded = false; onRestore() },
                                )
                            }
                            if (entry.canDeletePermanently) {
                                DropdownMenuItem(
                                    text = { Text(localizedText("Delete permanently", "永久删除"), color = colors.danger) },
                                    onClick = { menuExpanded = false; onDeletePermanently() },
                                )
                            } else {
                                DropdownMenuItem(
                                    enabled = false,
                                    text = {
                                        Text(
                                            localizedText("The original record is preserved.", "原始记录会保留。"),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.textTertiary,
                                        )
                                    },
                                    onClick = {},
                                )
                            }
                        } else {
                            DropdownMenuItem(
                                text = { Text(localizedText("Link material", "关联资料")) },
                                onClick = { menuExpanded = false; onManageLinks() },
                            )
                            DropdownMenuItem(
                                text = { Text(localizedText("Edit tags", "编辑标签")) },
                                onClick = { menuExpanded = false; onEditTags() },
                            )
                            DropdownMenuItem(
                                text = { Text(if (entry.isPinned) localizedText("Unpin", "取消置顶") else localizedText("Pin", "置顶")) },
                                onClick = { menuExpanded = false; onTogglePin() },
                            )
                            DropdownMenuItem(
                                text = { Text(localizedText("Move to trash", "移入回收站"), color = colors.danger) },
                                onClick = { menuExpanded = false; onTrash() },
                            )
                        }
                    }
                }
                    LibraryOwnerBadge(
                        entry = entry,
                        bots = bots,
                        accountName = accountName,
                    )
                }
            }

            if (showSnippet && entry.searchSnippet.isNotBlank()) {
                Text(
                    text = entry.searchSnippet,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            // Note child summary
            entry.noteChildSummary?.takeIf { it.outcomeCount > 0 || it.deliverableCount > 0 }?.let { summary ->
                Text(
                    text = localizedText(
                        "${summary.outcomeCount} linked · ${summary.deliverableCount} files",
                        "关联 ${summary.outcomeCount} 个目标 · ${summary.deliverableCount} 份产物",
                    ),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accent,
                )
            }

            // Linked outcomes & custom tags chips
            if (linkedOutcomes.isNotEmpty() || entry.tags.isNotEmpty() || "sys:deliverable" in entry.systemTags) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if ("sys:deliverable" in entry.systemTags) {
                        OutcomeBadgePill(
                            text = localizedText("Deliverables", "交付物"),
                            tint = colors.success,
                        )
                    }
                    linkedOutcomes.take(3).forEach { link ->
                        OutcomeBadgePill(
                            text = link.title.ifBlank { localizedText("Outcome", "目标") },
                            icon = Icons.Outlined.Link,
                            tint = colors.accent,
                            modifier = Modifier.clickable { onOpenOutcome(link.id) },
                        )
                    }
                    entry.tags.take(5).forEach { tag ->
                        OutcomeBadgePill(text = "#$tag", tint = colors.textSecondary)
                    }
                }
            }
        }
    }
}

@Composable
private fun LibraryPreviewDialog(
    session: LibraryPreviewSession,
    onDismiss: () -> Unit,
    onRetry: () -> Unit,
    onSave: () -> Unit,
    onShare: () -> Unit,
    onOpenExternally: () -> Unit,
) {
    val colors = SpatialTheme.colors
    val attachment = session.attachment
    val isImage = attachment.isImage
    val isDocument = !isImage
    val background = if (isDocument) colors.canvasBase else Color.Black.copy(alpha = 0.94f)
    val foreground = if (isDocument) colors.textPrimary else Color.White

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(background)
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            Column(Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconButton(onClick = onDismiss) {
                        Icon(Icons.Outlined.Close, contentDescription = localizedText("Close", "关闭"), tint = foreground)
                    }
                    Text(
                        text = session.entry.title.ifBlank { attachment.name },
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Medium),
                        color = foreground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onSave) {
                        Icon(Icons.Outlined.FileDownload, contentDescription = localizedText("Download file", "下载文件"), tint = foreground)
                    }
                    IconButton(onClick = onShare) {
                        Icon(Icons.Outlined.IosShare, contentDescription = localizedText("Share", "分享"), tint = foreground)
                    }
                    IconButton(onClick = onOpenExternally) {
                        Icon(Icons.AutoMirrored.Outlined.OpenInNew, contentDescription = localizedText("Open with…", "使用其他应用打开"), tint = foreground)
                    }
                }

                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    when {
                        session.downloadOnly -> {
                            Column(
                                modifier = Modifier.padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Text(
                                    text = localizedText(
                                        "This file is too large to preview here. Download it to open it in full.",
                                        "该文件过大，暂不支持直接预览，请下载后查看。",
                                    ),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textSecondary,
                                    textAlign = TextAlign.Center,
                                )
                                session.entry.file?.let { file ->
                                    Text(
                                        text = "${formatAttachmentSize(file.byteSize)} · ${file.mimeType}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.textTertiary,
                                    )
                                }
                                SpatialPrimaryButton(
                                    label = localizedText("Download file", "下载文件"),
                                    onClick = onSave,
                                )
                            }
                        }
                        session.loading -> {
                            CircularProgressIndicator(color = foreground)
                        }
                        session.error != null -> {
                            Column(
                                modifier = Modifier.padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(session.error, color = colors.danger, textAlign = TextAlign.Center)
                                TextButton(onClick = onRetry) {
                                    Text(localizedText("Retry", "重试"), color = foreground)
                                }
                            }
                        }
                        isImage -> {
                            val image = rememberPreviewImage(attachment.localUri)
                            if (image != null) {
                                ZoomableImage(image, attachment.alt ?: attachment.name, Modifier.fillMaxSize())
                            } else {
                                CircularProgressIndicator(color = foreground)
                            }
                        }
                        else -> {
                            DocumentPreview(
                                attachment = attachment,
                                onDownload = onSave,
                                onOpenExternally = onOpenExternally,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LibraryEditTagsDialog(
    entry: LibraryEntry,
    onDismiss: () -> Unit,
    onSave: (List<String>) -> Unit,
) {
    val colors = SpatialTheme.colors
    var rawText by remember(entry.id) { mutableStateOf(entry.tags.joinToString("\n")) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(localizedText("Edit tags", "编辑标签")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (entry.systemTags.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        entry.systemTags.forEach { tag ->
                            OutcomeBadgePill(text = libraryTagLabel(tag), tint = colors.textTertiary)
                        }
                    }
                    Text(
                        text = localizedText("System tags are managed automatically.", "系统标签由系统自动管理。"),
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.textTertiary,
                    )
                }
                SpatialGlassTextField(
                    value = rawText,
                    onValueChange = { rawText = it },
                    placeholder = localizedText("One tag per line", "每行一个标签"),
                    singleLine = false,
                    minLines = 3,
                    maxLines = 6,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onSave(parseLibraryCustomTags(rawText)) }) {
                Text(localizedText("Save", "保存"))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(localizedText("Cancel", "取消"))
            }
        },
    )
}

@Composable
private fun LibraryLinkOutcomeDialog(
    gateway: FeatureGateway,
    entry: LibraryEntry,
    onDismiss: () -> Unit,
    onOpenOutcome: (String) -> Unit,
    onEntryUpdated: (LibraryEntry) -> Unit,
) {
    val colors = SpatialTheme.colors
    val scope = rememberCoroutineScope()
    val updateLinksErrorText = localizedText("Could not update material links.", "无法更新资料关联。")
    var search by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<OutcomeSummary>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var mutatingId by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    val linkedIds = remember(entry.linkedOutcomes) { entry.linkedOutcomes.mapTo(HashSet()) { it.id } }

    LaunchedEffect(gateway, search) {
        delay(200)
        loading = true
        gateway.listOutcomes(
            query = search.trim().ifBlank { null },
            kinds = listOf("standard", "todo", "note"),
        ).fold(
            onSuccess = { results = it?.items.orEmpty() },
            onFailure = { results = emptyList() },
        )
        loading = false
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(localizedText("Link material", "关联资料")) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger) }
                if (entry.linkedOutcomes.isNotEmpty()) {
                    Text(
                        localizedText("Linked outcomes", "关联目标"),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        entry.linkedOutcomes.filter { it.relation != "self" }.forEach { link ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = link.title,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f).clickable { onOpenOutcome(link.id) },
                                )
                                if (link.removable) {
                                    TextButton(
                                        enabled = mutatingId == null,
                                        onClick = {
                                            scope.launch {
                                                mutatingId = link.id
                                                error = null
                                                gateway.removeLibraryEntryLink(entry.id, link.id).fold(
                                                    onSuccess = { onEntryUpdated(it.entry) },
                                                    onFailure = { error = updateLinksErrorText },
                                                )
                                                mutatingId = null
                                            }
                                        },
                                    ) {
                                        Text(localizedText("Unlink", "取消关联"), color = colors.danger)
                                    }
                                } else {
                                    Text(
                                        localizedText("System link", "系统关联"),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.textTertiary,
                                    )
                                }
                            }
                        }
                    }
                    HorizontalDivider(color = colors.hairline)
                }

                SpatialGlassTextField(
                    value = search,
                    onValueChange = { search = it },
                    placeholder = localizedText("Search outcomes", "搜索目标"),
                    singleLine = true,
                    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, modifier = Modifier.size(16.dp)) },
                )

                if (loading) {
                    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                    }
                } else {
                    val candidates = results.filter { it.id !in linkedIds && it.id != entry.outcomeId }.take(12)
                    if (candidates.isEmpty()) {
                        Text(
                            localizedText("No outcomes found.", "未找到目标。"),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textTertiary,
                        )
                    } else {
                        LazyColumn(
                            modifier = Modifier.heightIn(max = 180.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            items(candidates, key = { it.id }) { candidate ->
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = candidate.title,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    TextButton(
                                        enabled = mutatingId == null,
                                        onClick = {
                                            scope.launch {
                                                mutatingId = candidate.id
                                                error = null
                                                gateway.addLibraryEntryLink(entry.id, candidate.id).fold(
                                                    onSuccess = { onEntryUpdated(it) },
                                                    onFailure = { error = updateLinksErrorText },
                                                )
                                                mutatingId = null
                                            }
                                        },
                                    ) {
                                        Text(localizedText("Link", "关联"))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(localizedText("Done", "完成"))
            }
        },
    )
}

@Composable
private fun LibraryEmptyState(
    title: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = SpatialTheme.colors
    SpatialGlassSurface(
        modifier = Modifier.fillMaxWidth(),
        tier = GlassTier.Subtle,
        shape = RoundedCornerShape(SpatialRadii.lg),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = Icons.Outlined.FolderOpen,
                contentDescription = null,
                tint = colors.textTertiary,
                modifier = Modifier.size(28.dp),
            )
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
            if (actionLabel != null && onAction != null) {
                SpatialSecondaryButton(label = actionLabel, onClick = onAction)
            }
        }
    }
}

private suspend fun copyLocalFileToUri(context: Context, sourcePath: String, destination: Uri): Result<Unit> =
    withContext(Dispatchers.IO) {
        runCatching {
            val sourceUri = Uri.parse(sourcePath)
            val input = if (sourceUri.scheme == "content") {
                context.contentResolver.openInputStream(sourceUri)
            } else {
                File(if (sourceUri.scheme == "file") sourceUri.path ?: sourcePath else sourcePath).inputStream()
            } ?: error("Could not read cached file.")
            val output = context.contentResolver.openOutputStream(destination)
                ?: error("Could not open destination file.")
            input.use { src -> output.use { dst -> src.copyTo(dst) } }
            Unit
        }
    }

@Composable
private fun libraryScopeLabel(scope: LibraryScope): String = when (scope) {
    LibraryScope.All -> localizedText("All", "全部")
    LibraryScope.Notes -> localizedText("Notes", "笔记")
    LibraryScope.UserSent -> localizedText("My sent", "我发送的")
    LibraryScope.BotSent -> localizedText("Bot sent", "Bot 发送的")
    LibraryScope.Trash -> localizedText("Trash", "回收站")
}

@Composable
private fun librarySortLabel(sort: LibrarySort): String = when (sort) {
    LibrarySort.Recent -> localizedText("Recently updated", "最近更新")
    LibrarySort.Created -> localizedText("Created", "创建时间")
    LibrarySort.Opened -> localizedText("Recently opened", "最近访问")
}

@Composable
internal fun libraryTagLabel(key: String): String = when (key) {
    "sys:doc" -> localizedText("Documents", "文档")
    "sys:slides" -> localizedText("Slides", "幻灯片")
    "sys:sheet" -> localizedText("Spreadsheets", "电子表格")
    "sys:image" -> localizedText("Images", "图像")
    "sys:site_code" -> localizedText("Sites and code", "站点与代码")
    "sys:media" -> localizedText("Audio and video", "音视频")
    "sys:archive" -> localizedText("Archives", "压缩包")
    "sys:deliverable" -> localizedText("Deliverables", "交付物")
    "sys:linked" -> localizedText("Linked outcomes", "关联目标")
    else -> "#$key"
}

@Composable
private fun LibraryOwnerBadge(
    entry: LibraryEntry,
    bots: List<OutcomeBotOption>,
    accountName: String,
) {
    val colors = SpatialTheme.colors
    val isBotOwner = entry.origin == "bot"
    val entryBot = if (isBotOwner) entry.bot else null
    val matchedBot = remember(entryBot?.id, bots) {
        entryBot?.id?.let { id -> bots.firstOrNull { it.id == id } }
    }
    val ownerName = if (isBotOwner) {
        entryBot?.name?.takeIf { it.isNotBlank() }
            ?: matchedBot?.name?.takeIf { it.isNotBlank() }
            ?: localizedText("Bot", "机器人")
    } else {
        accountName.trim().ifBlank { localizedText("Me", "我") }
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (isBotOwner) {
            val avatarBitmap = rememberDecodedBitmap(matchedBot?.avatarPath, maxSizePx = 96)
            if (avatarBitmap != null) {
                Image(
                    bitmap = avatarBitmap,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp).clip(CircleShape),
                    contentScale = ContentScale.Crop,
                )
            } else {
                val colorHex = entryBot?.avatarColor?.ifBlank { matchedBot?.avatarColor.orEmpty() }
                    ?: matchedBot?.avatarColor.orEmpty()
                val fill = colorHex.toComposeColor() ?: colors.accent
                ServerBotAvatar(
                    icon = matchedBot?.botIcon.orEmpty(),
                    fill = fill,
                    size = 18.dp,
                )
            }
        } else {
            Box(
                modifier = Modifier
                    .size(18.dp)
                    .clip(CircleShape)
                    .background(colors.glassFloating)
                    .border(0.75.dp, colors.glassBorderStart, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = libraryAccountInitials(ownerName),
                    color = colors.textSecondary,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
            }
        }
        Text(
            text = ownerName,
            style = MaterialTheme.typography.labelSmall,
            color = colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 88.dp),
        )
    }
}

private fun libraryAccountInitials(name: String): String {
    val trimmed = name.trim()
    if (trimmed.isEmpty()) return "U"
    val parts = trimmed.split(Regex("\\s+")).filter(String::isNotBlank)
    return if (parts.size >= 2) {
        parts.take(2).mapNotNull { it.firstOrNull()?.uppercaseChar() }.joinToString("")
    } else {
        trimmed.take(1).uppercase()
    }
}
