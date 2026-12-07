package com.outcomego.android.ui.screens.details

import android.app.TimePickerDialog
import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.outlined.AccessTime
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.outcomego.android.data.BotMemories
import com.outcomego.android.data.BotMemory
import com.outcomego.android.data.BotMemoryApi
import com.outcomego.android.data.MemoryCuration
import com.outcomego.android.data.MemoryFact
import com.outcomego.android.data.MemorySnapshot
import com.outcomego.android.data.MemorySnapshotDetail
import com.outcomego.android.ui.designsystem.GlassTier
import com.outcomego.android.ui.designsystem.SpatialFloatingTopBar
import com.outcomego.android.ui.designsystem.SpatialGlassSurface
import com.outcomego.android.ui.designsystem.SpatialGlassTextField
import com.outcomego.android.ui.designsystem.SpatialGroupedSection
import com.outcomego.android.ui.designsystem.SpatialHairlineDivider
import com.outcomego.android.ui.designsystem.SpatialIconOrb
import com.outcomego.android.ui.designsystem.SpatialPrimaryButton
import com.outcomego.android.ui.designsystem.SpatialRadii
import com.outcomego.android.ui.designsystem.SpatialSpacing
import com.outcomego.android.ui.designsystem.SpatialTheme
import com.outcomego.features.OutcomeTopSegmentBar
import com.outcomego.features.localizedText
import com.outcomego.mobile.core.OutcomeGoRequestException
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val DAY_MS = 86_400_000L

private sealed interface MemoryConfirmation {
    data class Delete(val entry: BotMemory?) : MemoryConfirmation
    data class Restore(val snapshot: MemorySnapshot) : MemoryConfirmation
}

@Composable
internal fun BotMemoryScreen(
    api: BotMemoryApi,
    botName: String,
    eventVersion: Long,
    reconnectVersion: Long,
    unseen: Boolean,
    onAcknowledge: () -> Unit,
    onBack: () -> Unit,
) = key(api) {
    val scope = rememberCoroutineScope()
    var memories by remember { mutableStateOf<BotMemories?>(null) }
    var newIds by remember { mutableStateOf(emptySet<String>()) }
    var curation by remember { mutableStateOf<MemoryCuration?>(null) }
    var history by remember { mutableStateOf<List<MemorySnapshot>?>(null) }
    var detail by remember { mutableStateOf<MemorySnapshotDetail?>(null) }
    var selectedMemory by remember { mutableStateOf<String?>(null) }
    var selectedSnapshot by remember { mutableStateOf<String?>(null) }
    var comparing by remember { mutableStateOf(false) }
    var historyTab by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var editor by remember { mutableStateOf(false) }
    var original by remember { mutableStateOf<BotMemory?>(null) }
    var confirmation by remember { mutableStateOf<MemoryConfirmation?>(null) }
    var busy by remember { mutableStateOf(false) }
    var reading by remember { mutableStateOf(true) }
    var refresh by remember { mutableStateOf(0) }
    var readJob by remember { mutableStateOf<Job?>(null) }
    var readError by remember { mutableStateOf<String?>(null) }
    var curationError by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    val loadError = localizedText("Could not load memories. Try again.", "无法加载记忆，请重试。")
    val historyError = localizedText("Could not load memory history. Try again.", "无法加载变更记录，请重试。")
    val curationLoadError = localizedText("Could not load daily memory curation settings.", "无法加载每日记忆整理设置。")
    val conflictError = localizedText(
        "This memory changed. Refresh and review the latest memory before saving again.",
        "这条记忆已变更。请刷新并查看最新内容后再保存。",
    )

    val curationSaveError = localizedText("Could not save daily memory curation settings.", "无法保存每日记忆整理设置。")
    val curationRunError = localizedText("Could not start memory curation. Try again.", "无法开始记忆整理，请重试。")
    val curationAlreadyRunning = localizedText("Memory curation is already running.", "记忆整理已在运行。")
    val saveError = localizedText("Could not save memory. Try again.", "无法保存记忆，请重试。")
    val deleteError = localizedText("Could not delete memories. Try again.", "无法删除记忆，请重试。")
    val restoreError = localizedText("Could not restore memory snapshot. Try again.", "无法恢复记忆快照，请重试。")

    fun installMemories(result: BotMemories, markNew: Boolean) {
        val ids = result.memories.mapTo(mutableSetOf()) { it.id }
        val previous = memories?.memories?.mapTo(mutableSetOf()) { it.id }
        newIds = (newIds intersect ids) + if (markNew && previous != null) ids - previous else emptySet()
        memories = result
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { refresh++ }
    LaunchedEffect(unseen, eventVersion) { if (unseen) onAcknowledge() }
    LaunchedEffect(history) {
        while (true) {
            now = System.currentTimeMillis()
            val next = history.orEmpty().mapNotNull { it.expiresAt }.filter { it > now }.minOrNull() ?: break
            delay((next - now).coerceIn(1L, DAY_MS))
        }
    }
    LaunchedEffect(eventVersion, reconnectVersion, refresh, historyTab, selectedSnapshot, busy) {
        if (busy) return@LaunchedEffect
        readJob = coroutineContext.job
        launch {
            reading = true
            readError = null
            try {
                if (historyTab) {
                    detail = null
                    val latest = api.history()
                    ensureActive()
                    history = latest
                    val id = selectedSnapshot
                    if (id != null && latest.any { it.id == id && (it.expiresAt ?: Long.MAX_VALUE) > System.currentTimeMillis() }) {
                        val snapshot = api.snapshot(id)
                        ensureActive()
                        detail = snapshot
                    }
                } else {
                    val result = api.memories()
                    ensureActive()
                    installMemories(result, markNew = true)
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                ensureActive()
                readError = if (historyTab) historyError else loadError
            } finally {
                if (isActive) reading = false
            }
        }
        if (!historyTab) {
            launch {
                curationError = null
                try {
                    val result = api.curation()
                    ensureActive()
                    if (!busy) curation = result
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    ensureActive()
                    if (!busy) curationError = curationLoadError
                }
            }
        }
    }

    fun mutate(failure: String, conflict: String? = null, action: suspend () -> Unit) {
        if (busy) return
        busy = true
        actionError = null
        readJob?.cancel()
        scope.launch {
            try {
                action()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                val status = (error as? OutcomeGoRequestException)?.error?.status
                actionError = if (status == 409 && conflict != null) conflict else failure
            } finally {
                refresh++
                busy = false
            }
        }
    }

    val entry = memories?.memories?.firstOrNull { it.id == selectedMemory }
    val visibleHistory = history?.filter { (it.expiresAt ?: Long.MAX_VALUE) > now }
    val snapshot = visibleHistory?.firstOrNull { it.id == selectedSnapshot }
    val currentDetail = detail?.takeIf { it.id == snapshot?.id }
    val innerBack: (() -> Unit)? = when {
        historyTab && selectedSnapshot != null -> { { selectedSnapshot = null; comparing = false; actionError = null } }
        !historyTab && selectedMemory != null -> { { selectedMemory = null; actionError = null } }
        else -> null
    }
    val colors = SpatialTheme.colors
    val list = memories
    val memoryListState = rememberLazyListState()
    val historyListState = rememberLazyListState()
    val filtered = remember(list, query) {
        list?.memories?.filter { it.content.contains(query.trim(), ignoreCase = true) }.orEmpty()
    }
    BackHandler(enabled = busy || innerBack != null) { if (!busy) innerBack?.invoke() }
    Column(
        Modifier.fillMaxSize().navigationBarsPadding().imePadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        SpatialFloatingTopBar(
            title = when {
                snapshot != null && historyTab -> localizedText("Snapshot", "记忆快照")
                entry != null && !historyTab -> localizedText("Memory details", "记忆详情")
                else -> localizedText("Memories", "记忆")
            },
            subtitle = botName,
            navigationIcon = {
                SpatialIconOrb(
                    icon = Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = localizedText("Back", "返回"),
                    onClick = innerBack ?: onBack,
                    enabled = !busy,
                )
            },
            actions = {
                SpatialIconOrb(
                    icon = Icons.Default.Refresh,
                    contentDescription = localizedText("Refresh", "刷新"),
                    onClick = { actionError = null; refresh++ },
                    enabled = !busy,
                    tier = GlassTier.Card,
                )
            },
        )
        if (innerBack == null) {
            OutcomeTopSegmentBar(
                labels = listOf(localizedText("Memories", "记忆"), localizedText("Change history", "变更记录")),
                selectedIndex = if (historyTab) 1 else 0,
                onSelect = { index -> historyTab = index == 1; actionError = null },
                modifier = Modifier.fillMaxWidth().padding(horizontal = SpatialSpacing.md, vertical = SpatialSpacing.xs),
                enabled = !busy,
            )
        }
        if (reading || busy) {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().padding(horizontal = SpatialSpacing.md),
                color = colors.accent,
                trackColor = colors.hairline,
            )
        }
        key(historyTab, selectedMemory, selectedSnapshot) {
            val listState = when {
                innerBack != null -> rememberLazyListState()
                historyTab -> historyListState
                else -> memoryListState
            }
            LazyColumn(
                Modifier.weight(1f).fillMaxWidth(),
                state = listState,
                contentPadding = PaddingValues(
                    start = SpatialSpacing.md,
                    end = SpatialSpacing.md,
                    top = SpatialSpacing.xs,
                    bottom = SpatialSpacing.xl,
                ),
            ) {
                readError?.let { item { MemoryError(it, Modifier.padding(bottom = SpatialSpacing.sm)) } }
                if (!editor && confirmation == null) {
                    actionError?.let { item { MemoryError(it, Modifier.padding(bottom = SpatialSpacing.sm)) } }
                }
                when {
                    historyTab && snapshot != null -> {
                        snapshotDetail(snapshot, currentDetail, comparing, busy, { comparing = !comparing }) {
                            confirmation = MemoryConfirmation.Restore(snapshot)
                            actionError = null
                        }
                    }
                    historyTab -> {
                        if (selectedSnapshot != null && history != null) {
                            item { MemoryEmptyState(Icons.Outlined.History, localizedText("This snapshot is no longer available.", "此快照已无法查看。")) }
                        } else if (visibleHistory?.isEmpty() == true) {
                            item { MemoryEmptyState(Icons.Outlined.History, localizedText("No memory history yet.", "暂无变更记录。")) }
                        }
                        itemsIndexed(visibleHistory.orEmpty(), key = { _, item -> item.id }) { index, item ->
                            MemoryRow(
                                title = memorySource(item.source),
                                subtitle = "${memoryDateTime(item.createdAt)} · ${snapshotSummary(item, now)}",
                                first = index == 0,
                                last = index == visibleHistory.orEmpty().lastIndex,
                                enabled = !busy,
                            ) {
                                selectedSnapshot = item.id
                                comparing = false
                                actionError = null
                            }
                        }
                    }
                    entry != null -> {
                        item {
                            SpatialGlassSurface {
                                Column(
                                    Modifier.fillMaxWidth().padding(SpatialSpacing.md),
                                    verticalArrangement = Arrangement.spacedBy(SpatialSpacing.sm),
                                ) {
                                    SelectionContainer {
                                        Text(entry.content, style = MaterialTheme.typography.bodyLarge, color = colors.textPrimary)
                                    }
                                    Text(memoryMetadata(entry), style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                                }
                            }
                        }
                        item {
                            Row(
                                Modifier.fillMaxWidth().padding(top = SpatialSpacing.sm),
                                horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
                            ) {
                                MemoryAction(
                                    label = localizedText("Edit memory", "编辑记忆"),
                                    icon = Icons.Outlined.Edit,
                                    onClick = { original = entry; editor = true; actionError = null },
                                    enabled = !busy,
                                    modifier = Modifier.weight(1f),
                                )
                                MemoryAction(
                                    label = localizedText("Delete memory", "删除记忆"),
                                    icon = Icons.Outlined.DeleteOutline,
                                    onClick = { confirmation = MemoryConfirmation.Delete(entry); actionError = null },
                                    enabled = !busy,
                                    modifier = Modifier.weight(1f),
                                    destructive = true,
                                )
                            }
                        }
                    }
                    else -> {
                        if (selectedMemory != null && list != null) {
                            item {
                                Text(
                                    localizedText("The selected memory was replaced or removed.", "所选记忆已被替换或删除。"),
                                    color = colors.textSecondary,
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.padding(bottom = SpatialSpacing.sm),
                                )
                            }
                        }
                        item {
                            CurationCard(
                                curation, busy, curationError,
                                onEnabled = { enabled ->
                                    mutate(curationSaveError) {
                                        curation = api.updateCuration(buildJsonObject { put("enabled", enabled) })
                                    }
                                },
                                onTime = { time ->
                                    mutate(curationSaveError) {
                                        curation = api.updateCuration(buildJsonObject { put("time", time) })
                                    }
                                },
                                onRun = {
                                    mutate(curationRunError, curationAlreadyRunning) { curation = api.runCuration() }
                                },
                            )
                        }
                        item {
                            MemorySearch(
                                query = query,
                                onQueryChange = { query = it },
                                addEnabled = !busy && list != null,
                                onAdd = { original = null; editor = true; actionError = null },
                            )
                        }
                        if (list != null) {
                            item {
                                MemoryListHeader(
                                    total = list.total,
                                    newCount = newIds.size,
                                    canClear = list.total > 0 && !busy,
                                    onClear = { confirmation = MemoryConfirmation.Delete(null); actionError = null },
                                )
                            }
                            if (filtered.isEmpty()) {
                                item {
                                    if (query.isBlank()) {
                                        MemoryEmptyState(Icons.Outlined.Psychology, localizedText("No saved memories yet.", "暂无已保存的记忆。"))
                                    } else {
                                        MemoryEmptyState(Icons.Outlined.Search, localizedText("No matching memories.", "没有匹配的记忆。"))
                                    }
                                }
                            }
                            itemsIndexed(filtered, key = { _, memory -> memory.id }) { index, memory ->
                                MemoryRow(
                                    title = memory.content,
                                    subtitle = memoryMetadata(memory),
                                    first = index == 0,
                                    last = index == filtered.lastIndex,
                                    showNew = memory.id in newIds,
                                    enabled = !busy,
                                ) {
                                    newIds = newIds - memory.id
                                    selectedMemory = memory.id
                                    actionError = null
                                }
                            }
                            if (list.total > list.limit) {
                                item {
                                    Text(
                                        localizedText(
                                            "Showing the first ${list.limit} memories. Search filters these entries. Clearing removes all ${list.total} memories.",
                                            "当前显示前 ${list.limit} 条记忆，搜索仅筛选这些条目。清除会删除全部 ${list.total} 条记忆。",
                                        ),
                                        Modifier.padding(horizontal = SpatialSpacing.xs, vertical = SpatialSpacing.sm),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.textSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (editor) {
        val edited = original
        val latest = memories?.memories?.firstOrNull { it.id == edited?.id }
        val conflicting = edited != null && (latest?.content != edited.content || latest.kind != edited.kind)
        val duplicate = localizedText("This memory already exists.", "这条记忆已存在。")
        MemoryEditor(
            original = edited, busy = busy, conflict = conflicting,
            error = if (conflicting) conflictError else actionError,
            onChange = { if (actionError == duplicate) actionError = null },
            onClose = { editor = false; actionError = null },
        ) { content, kind, reason ->
            mutate(saveError, conflictError) {
                val result = api.save(edited?.id, content, kind, reason)
                installMemories(result, markNew = false)
                if (edited == null && result.saved == false) {
                    actionError = duplicate
                } else {
                    selectedMemory = result.savedId ?: edited?.id
                    newIds = newIds - selectedMemory.orEmpty()
                    editor = false
                }
            }
        }
    }
    confirmation?.let { target ->
        MemoryConfirmDialog(target, actionError, busy, { confirmation = null; actionError = null }) {
            when (target) {
                is MemoryConfirmation.Delete -> mutate(deleteError) {
                    installMemories(api.delete(target.entry?.id), markNew = false)
                    selectedMemory = null
                    confirmation = null
                }
                is MemoryConfirmation.Restore -> mutate(restoreError) {
                    installMemories(api.restore(target.snapshot.id), markNew = false)
                    selectedMemory = null
                    selectedSnapshot = null
                    comparing = false
                    confirmation = null
                }
            }
        }
    }
}

@Composable
private fun MemorySearch(
    query: String,
    onQueryChange: (String) -> Unit,
    addEnabled: Boolean,
    onAdd: () -> Unit,
) {
    val colors = SpatialTheme.colors
    val focus = LocalFocusManager.current
    val searchLabel = localizedText("Search saved memories", "搜索已保存的记忆")
    Row(
        Modifier.fillMaxWidth().padding(top = SpatialSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.sm),
    ) {
        SpatialGlassTextField(
            value = query,
            onValueChange = onQueryChange,
            modifier = Modifier.weight(1f).semantics { contentDescription = searchLabel },
            placeholder = searchLabel,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null, tint = colors.textSecondary) },
            trailingIcon = if (query.isNotEmpty()) {
                {
                    IconButton(onClick = { onQueryChange("") }) {
                        Icon(Icons.Default.Close, localizedText("Clear search", "清除搜索"), tint = colors.textSecondary)
                    }
                }
            } else null,
        )
        SpatialIconOrb(
            icon = Icons.Default.Add,
            contentDescription = localizedText("Add memory", "新增记忆"),
            onClick = { focus.clearFocus(); onAdd() },
            enabled = addEnabled,
            size = 48.dp,
            iconSize = 24.dp,
            tint = colors.onAccent,
            containerColor = colors.accent,
            tier = GlassTier.Card,
        )
    }
}

@Composable
private fun MemoryListHeader(total: Int, newCount: Int, canClear: Boolean, onClear: () -> Unit) {
    val colors = SpatialTheme.colors
    var menuOpen by remember { mutableStateOf(false) }
    val count = localizedText("$total saved memories", "已保存 $total 条记忆")
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = SpatialSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (newCount == 0) count else "$count · " + localizedText("$newCount new", "$newCount 条新增"),
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelLarge,
            color = colors.textSecondary,
        )
        if (total > 0) {
            Box {
                IconButton(onClick = { menuOpen = true }, enabled = canClear) {
                    Icon(Icons.Default.MoreHoriz, localizedText("Memory options", "记忆选项"), tint = colors.textSecondary)
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    containerColor = colors.glassOverlay,
                    shape = RoundedCornerShape(SpatialRadii.sm),
                ) {
                    DropdownMenuItem(
                        text = { Text(localizedText("Clear memories", "清除记忆"), color = colors.danger) },
                        leadingIcon = { Icon(Icons.Outlined.DeleteOutline, contentDescription = null, tint = colors.danger) },
                        enabled = canClear,
                        onClick = { menuOpen = false; onClear() },
                    )
                }
            }
        }
    }
}

@Composable
private fun MemoryRow(
    title: String,
    subtitle: String,
    first: Boolean,
    last: Boolean,
    enabled: Boolean,
    showNew: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = SpatialTheme.colors
    val shape = RoundedCornerShape(
        topStart = if (first) SpatialRadii.lg else 0.dp,
        topEnd = if (first) SpatialRadii.lg else 0.dp,
        bottomStart = if (last) SpatialRadii.lg else 0.dp,
        bottomEnd = if (last) SpatialRadii.lg else 0.dp,
    )
    Surface(modifier = Modifier.fillMaxWidth(), shape = shape, color = colors.glassCard) {
        Column {
            Row(
                Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                    .padding(horizontal = SpatialSpacing.md, vertical = SpatialSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                    Text(
                        title,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = colors.textPrimary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                }
                if (showNew) {
                    Text(
                        text = localizedText("New", "新增"),
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.accent,
                        modifier = Modifier.background(colors.accent.copy(alpha = 0.09f), CircleShape)
                            .padding(horizontal = SpatialSpacing.xs, vertical = SpatialSpacing.xxs),
                    )
                }
                Icon(
                    Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    contentDescription = null,
                    tint = colors.textTertiary,
                    modifier = Modifier.size(18.dp),
                )
            }
            if (!last) SpatialHairlineDivider(Modifier.padding(end = SpatialSpacing.md))
        }
    }
}

@Composable
private fun MemoryEmptyState(icon: ImageVector, message: String) {
    val colors = SpatialTheme.colors
    SpatialGlassSurface {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = SpatialSpacing.lg, vertical = SpatialSpacing.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
        ) {
            Icon(icon, contentDescription = null, tint = colors.textTertiary, modifier = Modifier.size(28.dp))
            Text(
                message,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun MemoryAction(
    label: String,
    icon: ImageVector,
    onClick: () -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    destructive: Boolean = false,
) {
    val colors = SpatialTheme.colors
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = 48.dp),
        shape = CircleShape,
        colors = ButtonDefaults.textButtonColors(
            contentColor = if (destructive) colors.danger else colors.textPrimary,
            containerColor = colors.glassSubtle,
            disabledContainerColor = colors.glassSubtle,
        ),
        contentPadding = PaddingValues(horizontal = SpatialSpacing.xs, vertical = SpatialSpacing.xs),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp))
            Text(label, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
private fun MemoryError(message: String, modifier: Modifier = Modifier) {
    Text(
        message,
        modifier = modifier,
        color = SpatialTheme.colors.danger,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun memoryTier(tier: String) = when (tier) {
    "profile" -> localizedText("Profile", "资料")
    "log" -> localizedText("Journal", "日志")
    "note" -> localizedText("Note", "便笺")
    else -> localizedText("Unknown", "未知")
}

@Composable
private fun memorySource(source: String?) = when (source) {
    "tool" -> localizedText("Bot", "机器人")
    "bot" -> localizedText("Bot conversation", "机器人对话")
    "extract" -> localizedText("Background extraction", "后台提取")
    "template" -> localizedText("Template", "模板")
    "owner" -> localizedText("Memory owner", "记忆所有者")
    "curation" -> localizedText("Daily curation", "每日整理")
    "restore" -> localizedText("Restore", "恢复")
    "baseline" -> localizedText("Initial state", "初始状态")
    else -> localizedText("Unknown", "未知")
}

@Composable
private fun memoryMetadata(memory: BotMemory): String {
    val date = Instant.ofEpochMilli(memory.createdAt).atOffset(ZoneOffset.UTC).toLocalDate()
    return "${memoryTier(memory.kind)} · $date · ${memorySource(memory.origin)}"
}

@Composable
private fun CurationCard(
    curation: MemoryCuration?,
    busy: Boolean,
    error: String?,
    onEnabled: (Boolean) -> Unit,
    onTime: (String) -> Unit,
    onRun: () -> Unit,
) {
    val context = LocalContext.current
    val colors = SpatialTheme.colors
    val title = localizedText("Daily memory curation", "每日记忆整理")
    SpatialGroupedSection(tier = GlassTier.Card) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = SpatialSpacing.md, vertical = SpatialSpacing.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.sm),
        ) {
            Box(
                Modifier.size(36.dp).background(colors.glassSubtle, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = colors.textSecondary, modifier = Modifier.size(18.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.textPrimary)
                val status = curation?.let { curationStatus(it) }
                    ?: if (error == null) localizedText("Loading settings…", "正在加载设置…") else null
                if (status != null) {
                    Text(status, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                }
            }
            Switch(
                checked = curation?.enabled == true,
                onCheckedChange = onEnabled,
                enabled = curation != null && !busy,
                modifier = Modifier.semantics { contentDescription = title },
            )
        }
        if (curation != null) {
            SpatialHairlineDivider(Modifier.padding(end = SpatialSpacing.md))
            Row(
                Modifier.fillMaxWidth().padding(horizontal = SpatialSpacing.md, vertical = SpatialSpacing.xs),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
            ) {
                val timeLabel = localizedText("Daily time", "整理时间")
                val timeEnabled = curation.enabled && !busy
                Row(
                    Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(SpatialRadii.xs))
                        .clickable(enabled = timeEnabled, role = Role.Button, onClickLabel = timeLabel) {
                            val hour = curation.time.substringBefore(':').toInt()
                            val minute = curation.time.substringAfter(':').toInt()
                            TimePickerDialog(context, { _, h, m ->
                                val time = String.format(Locale.ROOT, "%02d:%02d", h, m)
                                if (time != curation.time) onTime(time)
                            }, hour, minute, DateFormat.is24HourFormat(context)).show()
                        },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
                ) {
                    val timeColor = if (timeEnabled) colors.textSecondary else colors.textTertiary
                    Icon(Icons.Outlined.AccessTime, contentDescription = null, tint = timeColor, modifier = Modifier.size(18.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(timeLabel, style = MaterialTheme.typography.labelSmall, color = timeColor)
                        Text(
                            curation.time,
                            style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"),
                            color = if (timeEnabled) colors.textPrimary else colors.textTertiary,
                        )
                    }
                }
                MemoryAction(
                    label = if (curation.running) localizedText("Curating…", "整理中…") else localizedText("Curate now", "立即整理"),
                    icon = Icons.Outlined.PlayArrow,
                    onClick = onRun,
                    enabled = !curation.running && !busy,
                )
            }
        }
        if (error != null) {
            MemoryError(error, Modifier.padding(start = SpatialSpacing.md, end = SpatialSpacing.md, bottom = SpatialSpacing.sm))
        }
    }
}

@Composable
private fun curationStatus(curation: MemoryCuration): String {
    if (curation.running) return localizedText("Memory curation is running…", "正在整理记忆…")
    val status = when (curation.lastStatus) {
        "completed" -> localizedText("Completed", "已完成")
        "partial" -> localizedText("Reached per-run limit (can continue)", "已达到单次上限，可继续整理")
        "skipped" -> if (curation.lastSkipReason == "no_memory_changes") {
            localizedText("Skipped (no changes)", "已跳过（没有变更）")
        } else localizedText("Skipped", "已跳过")
        "failed" -> localizedText("Failed", "失败")
        "cancelled" -> localizedText("Cancelled", "已取消")
        else -> null
    }
    if (curation.lastRunAt != null && status != null) {
        val zone = runCatching { ZoneId.of(curation.timeZone) }.getOrDefault(ZoneOffset.UTC)
        val time = memoryDateTime(curation.lastRunAt, zone)
        return localizedText("Last run · $time · $status", "上次整理 · $time · $status")
    }
    return if (curation.enabled) localizedText(
        "Runs daily at ${curation.time} (${curation.timeZone})",
        "每天 ${curation.time} 整理（${curation.timeZone}）",
    ) else localizedText("Daily memory curation is off.", "每日记忆整理已关闭。")
}

private fun memoryDateTime(timestamp: Long, zone: ZoneId = ZoneId.systemDefault()): String =
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(zone).format(Instant.ofEpochMilli(timestamp))

@Composable
private fun snapshotHeading(snapshot: MemorySnapshot): String =
    "${memoryDateTime(snapshot.createdAt)} · ${memorySource(snapshot.source)}"

@Composable
private fun operationLabel(operation: String) = when (operation) {
    "add" -> localizedText("Added", "新增")
    "replace" -> localizedText("Replaced", "替换")
    "retire" -> localizedText("Retired", "停用")
    "forget" -> localizedText("Deleted", "删除")
    else -> localizedText("Unknown", "未知")
}

@Composable
private fun snapshotSummary(snapshot: MemorySnapshot, now: Long): String {
    if (snapshot.kind == "pre_curation") {
        val days = ((snapshot.expiresAt ?: now) - now + DAY_MS - 1).coerceAtLeast(0) / DAY_MS
        return localizedText(
            "Before curation · ${snapshot.factCount} facts · $days days remaining",
            "整理前 · ${snapshot.factCount} 条记忆 · 剩余 $days 天",
        )
    }
    val counts = snapshot.counts
    return "${operationLabel("add")} ${counts["add"] ?: 0} · ${operationLabel("replace")} ${counts["replace"] ?: 0} · " +
        "${operationLabel("retire")} ${counts["retire"] ?: 0} · ${operationLabel("forget")} ${counts["forget"] ?: 0}"
}

@Composable
private fun reasonLabel(reason: String): String = when (reason) {
    "merge", "Merged duplicate facts during curation" ->
        localizedText("Merged duplicate facts during curation", "整理时合并了重复记忆")
    "restore" -> localizedText("Restored from snapshot", "从快照恢复")
    "extraction", "Removed during background extraction" ->
        localizedText("Removed during background extraction", "后台提取时移除")
    "Added by owner" -> localizedText("Added by owner", "由记忆所有者新增")
    "Updated by owner" -> localizedText("Updated by owner", "由记忆所有者更新")
    "Added during conversation" -> localizedText("Added during conversation", "对话中新增")
    "Corrected during conversation" -> localizedText("Corrected during conversation", "对话中修正")
    "Learned from conversation" -> localizedText("Learned from conversation", "从对话中学习")
    "Corrected from conversation" -> localizedText("Corrected from conversation", "根据对话修正")
    "Imported from template" -> localizedText("Imported from template", "从模板导入")
    else -> reason
}

private fun LazyListScope.snapshotDetail(
    snapshot: MemorySnapshot,
    detail: MemorySnapshotDetail?,
    comparing: Boolean,
    busy: Boolean,
    onCompare: () -> Unit,
    onRestore: () -> Unit,
) {
    item {
        Text(
            snapshotHeading(snapshot),
            modifier = Modifier.padding(start = SpatialSpacing.xs, bottom = SpatialSpacing.sm),
            style = MaterialTheme.typography.labelLarge,
            color = SpatialTheme.colors.textSecondary,
        )
    }
    if (detail == null) return
    items(detail.changes) { change ->
        val colors = SpatialTheme.colors
        SpatialGlassSurface(modifier = Modifier.fillMaxWidth().padding(bottom = SpatialSpacing.xs)) {
            Column(Modifier.padding(SpatialSpacing.md), verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                Text(operationLabel(change.op), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                val erased = localizedText("Permanently deleted", "已永久删除")
                val content = if (change.op == "forget" || change.erased) erased else change.fact
                content?.let { SelectionContainer { Text(it) } }
                change.from?.let { previous ->
                    val previousContent = if (previous.erased) erased else previous.fact
                    if (previousContent != null) {
                        Text(localizedText("Previous memory", "原记忆"), style = MaterialTheme.typography.labelMedium, color = colors.textSecondary)
                        SelectionContainer { Text(previousContent) }
                    }
                }
                change.reason?.takeIf { it.isNotBlank() }?.let {
                    val reason = reasonLabel(it)
                    Text(localizedText("Reason · $reason", "原因 · $reason"), style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                }
            }
        }
    }
    item {
        Row(
            Modifier.fillMaxWidth().padding(vertical = SpatialSpacing.xs),
            horizontalArrangement = Arrangement.spacedBy(SpatialSpacing.xs),
        ) {
            MemoryAction(
                label = if (comparing) localizedText("Hide snapshot", "收起快照") else localizedText("View snapshot", "查看快照"),
                icon = Icons.Outlined.History,
                onClick = onCompare,
                enabled = !busy,
                modifier = Modifier.weight(1f),
            )
            MemoryAction(
                label = localizedText("Restore", "恢复"),
                icon = Icons.Default.Refresh,
                onClick = onRestore,
                enabled = !busy,
                modifier = Modifier.weight(1f),
            )
        }
    }
    if (!comparing) return
    val current = detail.currentFacts
    if (current == null) {
        snapshotFacts("Snapshot facts", "快照记忆", detail.facts)
        item { Text(localizedText("Current facts unavailable for comparison.", "当前记忆不可用，无法比较。")) }
        return
    }
    val previousKeys = detail.facts.mapTo(mutableSetOf()) { it.key }
    val currentKeys = current.mapTo(mutableSetOf()) { it.key }
    snapshotFacts("Removed since snapshot", "快照后移除", detail.facts.filter { it.key !in currentKeys })
    snapshotFacts("Added since snapshot", "快照后新增", current.filter { it.key !in previousKeys })
    snapshotFacts("Unchanged", "未变更", detail.facts.filter { it.key in currentKeys })
}

private fun LazyListScope.snapshotFacts(english: String, chinese: String, facts: List<MemoryFact>) {
    item {
        Text(
            "${localizedText(english, chinese)} (${facts.size})",
            modifier = Modifier.padding(start = SpatialSpacing.xs, top = SpatialSpacing.sm, bottom = SpatialSpacing.xs),
            style = MaterialTheme.typography.labelLarge,
            color = SpatialTheme.colors.textSecondary,
        )
    }
    items(facts) { fact ->
        SpatialGlassSurface(modifier = Modifier.fillMaxWidth().padding(bottom = SpatialSpacing.xs)) {
            Column(Modifier.padding(SpatialSpacing.md), verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                SelectionContainer { Text(fact.fact) }
                Text(memoryTier(fact.tier), style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MemoryEditor(
    original: BotMemory?, busy: Boolean, conflict: Boolean, error: String?,
    onChange: () -> Unit, onClose: () -> Unit,
    onSave: (String, String, String) -> Unit,
) {
    var content by remember { mutableStateOf(original?.content.orEmpty()) }
    var kind by remember { mutableStateOf(original?.kind ?: "profile") }
    var reason by remember { mutableStateOf("") }
    val colors = SpatialTheme.colors
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !busy })
    ModalBottomSheet(
        onDismissRequest = { if (!busy) onClose() },
        sheetState = sheet,
        containerColor = colors.glassOverlay,
        contentColor = colors.textPrimary,
        shape = RoundedCornerShape(topStart = SpatialRadii.xl, topEnd = SpatialRadii.xl),
    ) {
        Column(
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState())
                .padding(start = SpatialSpacing.lg, end = SpatialSpacing.lg, bottom = SpatialSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(SpatialSpacing.sm),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (original == null) localizedText("Add memory", "新增记忆") else localizedText("Edit memory", "编辑记忆"),
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                IconButton(onClick = onClose, enabled = !busy) {
                    Icon(Icons.Default.Close, localizedText("Cancel", "取消"), tint = colors.textSecondary)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                SpatialGlassTextField(
                    value = content,
                    onValueChange = { content = it; onChange() },
                    enabled = !busy,
                    singleLine = false,
                    minLines = 3,
                    maxLines = 7,
                    label = localizedText("Content", "内容"),
                )
                Text(
                    "${content.length}/500",
                    modifier = Modifier.align(Alignment.End),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (content.length > 500) colors.danger else colors.textSecondary,
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                Text(localizedText("Memory type", "记忆类型"), style = MaterialTheme.typography.labelMedium, color = colors.textSecondary)
                OutcomeTopSegmentBar(
                    labels = listOf(memoryTier("profile"), memoryTier("log")),
                    selectedIndex = if (kind == "log") 1 else 0,
                    onSelect = { index -> kind = if (index == 1) "log" else "profile"; onChange() },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !busy,
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(SpatialSpacing.xxs)) {
                SpatialGlassTextField(
                    value = reason,
                    onValueChange = { if (it.length <= 200) reason = it },
                    enabled = !busy,
                    label = localizedText("Reason (optional)", "原因（选填）"),
                )
                Text(
                    "${reason.length}/200",
                    modifier = Modifier.align(Alignment.End),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textSecondary,
                )
            }
            if (error != null) MemoryError(error)
            SpatialPrimaryButton(
                label = localizedText("Save", "保存"),
                onClick = { onSave(content, kind, reason) },
                enabled = !conflict && content.isNotBlank() && content.length <= 500,
                loading = busy,
            )
        }
    }
}

@Composable
private fun MemoryConfirmDialog(
    target: MemoryConfirmation, error: String?, busy: Boolean, onClose: () -> Unit, onConfirm: () -> Unit,
) {
    val (title, description, action) = when (target) {
        is MemoryConfirmation.Delete -> if (target.entry == null) {
            Triple(
                localizedText("Clear all memories?", "清除全部记忆？"),
                localizedText(
                    "This permanently deletes this bot’s memories and their change history. Earlier messages and pending learning may teach the bot these facts again. Shared user memories stay.",
                    "此操作将永久删除此机器人的记忆及变更记录。机器人仍可能从早期消息或待处理的学习任务中再次习得这些内容。共享用户记忆会保留。",
                ),
                localizedText("Clear all memories", "清除全部记忆"),
            )
        } else Triple(
            localizedText("Delete this memory?", "删除这条记忆？"),
            localizedText(
                "This permanently deletes this memory and its content from change history. Earlier messages and other memories may still mention it.",
                "此操作将永久删除该记忆及其在变更记录中的内容。早期消息及其他记忆仍可能提及它。",
            ),
            localizedText("Delete memory", "删除记忆"),
        )
        is MemoryConfirmation.Restore -> Triple(
            localizedText("Restore this snapshot?", "恢复此快照？"),
            if (target.snapshot.kind == "pre_curation") localizedText(
                "Memories added after curation will be retired and kept in history.",
                "整理后添加的记忆将被停用并保留在变更记录中。",
            ) else localizedText(
                "Memories unique to the current state will be retired and kept in history.",
                "仅存在于当前状态的记忆将被停用并保留在变更记录中。",
            ),
            localizedText("Restore", "恢复"),
        )
    }
    val colors = SpatialTheme.colors
    AlertDialog(
        containerColor = colors.glassOverlay,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        shape = RoundedCornerShape(SpatialRadii.lg),
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(description)
                if (target is MemoryConfirmation.Delete) {
                    target.entry?.let { Text(it.content, style = MaterialTheme.typography.bodySmall) }
                }
                if (error != null) MemoryError(error)
            }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text(localizedText("Cancel", "取消")) } },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                enabled = !busy,
                colors = ButtonDefaults.textButtonColors(
                    contentColor = if (target is MemoryConfirmation.Delete) colors.danger else colors.accent,
                ),
            ) {
                Text(action, fontWeight = FontWeight.SemiBold)
            }
        },
    )
}
