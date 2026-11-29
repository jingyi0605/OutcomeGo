package com.outcomego.features

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.outcomego.android.ui.designsystem.SpatialIconOrb
import com.outcomego.android.ui.designsystem.SpatialTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.net.HttpURLConnection

internal enum class PluginPageKind { Detail, Connection, Package, Tool, Workspace, Source, Skill, Import, Draft, CustomMcp }

internal data class PluginPage(val kind: PluginPageKind, val title: String, val key: String = "", val data: JsonObject? = null)

@Composable
internal fun PluginMarketplaceScreen(api: PluginMarketplaceApi?, onBack: () -> Unit) {
    CompositionLocalProvider(LocalPluginLocalization provides rememberPluginLocalization()) {
        PluginMarketplaceContent(api, onBack)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PluginMarketplaceContent(api: PluginMarketplaceApi?, onBack: () -> Unit) {
    val localization = LocalPluginLocalization.current
    var pages by remember(api) { mutableStateOf(emptyList<PluginPage>()) }
    var marketplace by remember(api) { mutableStateOf<PluginMarketplace?>(null) }
    var installedOnly by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("All") }
    val catalogScroll = rememberLazyListState()
    val installedScroll = rememberLazyListState()
    val request = rememberPluginOperation()
    val reload: suspend () -> PluginMarketplace = {
        checkNotNull(api) { "Sign in to manage plugins." }.marketplace().also { marketplace = it }
    }
    val page = pages.lastOrNull()
    val applyStatus: (JsonObject) -> Unit = { marketplace = marketplace?.applyingConnectionStatus(it) }
    val push: (PluginPage) -> Unit = { pages = pages + it }
    val pop: () -> Unit = { pages = pages.dropLast(1) }
    val back: () -> Unit = {
        when {
            pages.isNotEmpty() -> pop()
            installedOnly -> installedOnly = false
            else -> onBack()
        }
    }
    LaunchedEffect(api, page == null) {
        if (page == null) request.run { reload() }
    }
    val listed = marketplace?.listed(installedOnly).orEmpty()
    val displayText: (JsonObject, String) -> String = { plugin, field ->
        marketplace?.displayText(plugin, field, localization) ?: plugin.pluginText(field)
    }
    LaunchedEffect(installedOnly, marketplace) {
        if (marketplace != null && listed.none { it.matchesPluginCategory(category) }) category = "All"
    }

    BackHandler(enabled = page != null || installedOnly, onBack = back)
    val colors = SpatialTheme.colors
    Surface(
        modifier = Modifier.fillMaxSize().testTag("plugin-marketplace"),
        color = colors.canvasBase,
        contentColor = colors.textPrimary,
    ) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp), contentAlignment = Alignment.Center) {
                if (page != null) {
                    val title = if (page.kind == PluginPageKind.Detail) {
                        marketplace?.entry(page.key)?.let { displayText(it, "name") }.orEmpty()
                    } else page.title
                    Text(title, Modifier.padding(horizontal = 50.dp), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    SpatialIconOrb(Icons.AutoMirrored.Filled.KeyboardArrowLeft, localizedText("Back", "返回"), onClick = back)
                    if (page == null) {
                        Text(
                            localization.text(if (installedOnly) "Installed" else "Plugins"),
                            Modifier.padding(start = 12.dp).weight(1f), fontSize = 17.sp, fontWeight = FontWeight.Medium,
                        )
                        val count = marketplace?.installs?.size ?: 0
                        Row(
                            Modifier.clip(CircleShape).border(1.dp, colors.textPrimary.copy(alpha = 0.10f), CircleShape)
                                .clickable { installedOnly = !installedOnly }.padding(horizontal = 10.dp, vertical = 9.dp)
                                .testTag("installed-plugins"),
                            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
                        ) {
                            marketplace?.installs?.firstOrNull()?.let { PluginMark(it, 18.dp) }
                            Text(localizedText("$count installed", "已安装 $count 个"), fontSize = 16.sp)
                        }
                    }
                }
            }
            if (page == null) {
                PluginSearch(query, { query = it }, category, listed, { category = it })
                val groups = pluginGroups(listed, installedOnly, query, category) { plugin, field ->
                    if (field == "category") localizedPluginCategory(plugin.pluginText(field), localization)
                    else displayText(plugin, field)
                }
                if (request.busy && marketplace == null) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = colors.accent) }
                } else {
                    PullToRefreshBox(isRefreshing = request.busy, onRefresh = { request.launch { reload() } }) {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            state = if (installedOnly) installedScroll else catalogScroll,
                            contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
                        ) {
                            request.failure?.let { message ->
                                item {
                                    Text(message, color = colors.danger)
                                    TextButton(onClick = { request.launch { reload() } }) { Text(localizedText("Retry", "重试")) }
                                }
                            }
                            groups.filter { it.second.isNotEmpty() }.forEach { (name, plugins) ->
                                item {
                                    Row(Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 6.dp, start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Text(localizedPluginCategory(name, localization), Modifier.weight(1f), color = colors.textTertiary, fontSize = 13.sp)
                                        if (!installedOnly && query.isEmpty() && category == "All") {
                                            Text(localizedText("View all", "查看全部"), Modifier.clickable { category = name }.padding(4.dp), color = colors.textSecondary, fontSize = 13.sp)
                                        }
                                    }
                                }
                                items(plugins, key = { it.pluginKey() }) { plugin ->
                                    PluginCatalogRow(
                                        plugin,
                                        displayText(plugin, "name"),
                                        displayText(plugin, "description"),
                                        marketplace?.badge(plugin.pluginKey()) ?: PluginBadge.Add,
                                    ) {
                                        push(PluginPage(PluginPageKind.Detail, "", plugin.pluginKey()))
                                    }
                                }
                            }
                            if (request.failure == null && groups.all { it.second.isEmpty() }) {
                                item {
                                    Text(
                                        when {
                                            query.isNotEmpty() || category != "All" -> localizedText("No plugins match this filter.", "没有符合筛选条件的插件。")
                                            installedOnly -> localization.text("No plugins installed yet.")
                                            else -> localizedText("No plugins available.", "没有可用插件。")
                                        },
                                        Modifier.padding(vertical = 22.dp), color = colors.textSecondary,
                                    )
                                }
                            }
                            if (api != null) item {
                                val label = localizedText("Plugin workspace", "插件工作区")
                                TextButton(onClick = { push(PluginPage(PluginPageKind.Workspace, label)) }) { Text(label, color = colors.accent, fontSize = 16.sp) }
                            }
                        }
                    }
                }
            } else if (api != null) key(page) {
                when (page.kind) {
                    PluginPageKind.Detail -> PluginDetailPage(page.key, marketplace, api, reload, applyStatus, push, pop)
                    PluginPageKind.Connection -> PluginConnectionPage(checkNotNull(page.data), api, reload, applyStatus, push, pop)
                    PluginPageKind.Package -> PluginPackagePage(page.key, api, reload)
                    PluginPageKind.Tool -> PluginToolPage(checkNotNull(page.data), api)
                    else -> PluginWorkspacePage(page, api, reload, push, pop)
                }
            }
        }
    }
}

@Composable
private fun PluginSearch(query: String, onQuery: (String) -> Unit, category: String, listed: List<JsonObject>, onCategory: (String) -> Unit) {
    val colors = SpatialTheme.colors
    val localization = LocalPluginLocalization.current
    var expanded by remember { mutableStateOf(false) }
    val categories = (pluginCategories + category + listed.map { it.pluginText("category") }.filter { it.isNotBlank() })
        .distinctBy(::normalizePluginCategory)
        .filter { name -> name == "All" || name == category || listed.any { it.matchesPluginCategory(name) } }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).height(40.dp).clip(CircleShape).background(colors.textPrimary.copy(alpha = 0.04f))
                .border(1.dp, colors.textPrimary.copy(alpha = 0.12f), CircleShape).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(Icons.Default.Search, null, Modifier.size(17.dp), tint = colors.textTertiary)
            BasicTextField(
                value = query, onValueChange = onQuery, singleLine = true,
                modifier = Modifier.weight(1f).testTag("plugin-search"),
                textStyle = TextStyle(color = colors.textPrimary, fontSize = 15.sp), cursorBrush = SolidColor(colors.accent),
                decorationBox = { input ->
                    Box {
                        if (query.isEmpty()) Text(localizedText("Search plugins", "搜索插件"), color = colors.textTertiary, fontSize = 15.sp)
                        input()
                    }
                },
            )
            if (query.isNotEmpty()) Icon(Icons.Default.Clear, localizedText("Clear search", "清除搜索"), Modifier.size(22.dp).clickable { onQuery("") }, tint = colors.textSecondary)
        }
        Box {
            OutlinedIconButton(onClick = { expanded = true }, modifier = Modifier.testTag("plugin-category")) {
                Icon(androidx.compose.ui.res.painterResource(com.outcomego.android.R.drawable.ic_plugin_filter), localizedText("Filter plugins", "筛选插件"), tint = colors.textPrimary)
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                categories.forEach { name ->
                    val selected = normalizePluginCategory(name) == normalizePluginCategory(category)
                    DropdownMenuItem(
                        text = { Text(localizedPluginCategory(name, localization), fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal) },
                        onClick = { onCategory(name); expanded = false },
                    )
                }
            }
        }
    }
}

private fun localizedPluginCategory(name: String, localization: PluginLocalization): String {
    val canonical = pluginCategories.firstOrNull { normalizePluginCategory(it) == normalizePluginCategory(name) }
    return localization.text(canonical ?: name)
}

@Composable
private fun PluginCatalogRow(plugin: JsonObject, name: String, description: String, badge: PluginBadge, onClick: () -> Unit) {
    val colors = SpatialTheme.colors
    val localization = LocalPluginLocalization.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 72.dp).clickable(onClick = onClick).padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        PluginMark(plugin, 40.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, color = colors.textPrimary, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(description, color = colors.textSecondary, fontSize = 14.sp, lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        val auth = badge == PluginBadge.Authorize
        val badgeColor = if (auth) {
            if (colors.isDark) Color(0xFF0068DA) else Color(0xFF007AFF)
        } else colors.textPrimary.copy(alpha = 0.09f)
        Text(
            localization.text(badge.name),
            Modifier.background(badgeColor, CircleShape).padding(horizontal = 13.dp, vertical = 7.dp),
            color = if (auth) Color.White else colors.textPrimary, fontSize = 14.sp,
        )
    }
}

@Composable
private fun PluginMark(plugin: JsonObject, size: Dp) {
    val context = LocalContext.current
    val key = plugin.pluginKey().lowercase().takeIf { it.matches(Regex("[a-z0-9-]+")) }.orEmpty()
    val remote = plugin.pluginText("logoUrl").ifBlank { plugin.pluginObject("catalog").pluginText("logoUrl") }
    val bitmap by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, key, remote) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val bundled = runCatching { context.assets.open("plugin-icons/$key.png").use { BitmapFactory.decodeStream(it) } }.getOrNull()
                val bytes = when {
                    bundled != null -> null
                    remote.startsWith("data:image/") && ";base64," in remote && remote.length <= 350_000 ->
                        Base64.decode(remote.substringAfter(";base64,"), Base64.DEFAULT)
                    else -> safePluginUrl(remote)?.let { uri ->
                        val connection = uri.toURL().openConnection() as HttpURLConnection
                        try {
                            connection.connectTimeout = 4_000
                            connection.readTimeout = 4_000
                            connection.instanceFollowRedirects = false
                            connection.inputStream.use { input ->
                                val output = java.io.ByteArrayOutputStream()
                                val buffer = ByteArray(8_192)
                                while (output.size() <= 350_000) {
                                    val count = input.read(buffer)
                                    if (count == -1) break
                                    output.write(buffer, 0, count)
                                }
                                output.toByteArray().takeIf { it.size <= 350_000 }
                            }
                        } finally { connection.disconnect() }
                    }
                }
                (bundled ?: bytes?.let { BitmapFactory.decodeByteArray(it, 0, it.size) })?.asImageBitmap()
            }.getOrNull()
        }
    }
    val shape = RoundedCornerShape(size * 0.25f)
    val tile = when (key) {
        "1password" -> Color(0xFF303136)
        "granola" -> Color(0xFFB2C248)
        else -> Color.White
    }
    val scale = when (key) {
        "1password" -> 0.56f
        "granola" -> 1f
        "slack", "slack-stealth" -> 0.66f
        "notion", "google-calendar" -> 0.9f
        else -> 0.8f
    }
    Box(Modifier.size(size).clip(shape).background(tile).border(0.5.dp, Color.Black.copy(alpha = 0.08f), shape), contentAlignment = Alignment.Center) {
        bitmap?.let {
            Image(it, null, Modifier.size(size * scale), colorFilter = if (key == "1password") androidx.compose.ui.graphics.ColorFilter.tint(Color.White) else null)
        } ?: Text(plugin.pluginText("name").take(1), color = Color.DarkGray, fontWeight = FontWeight.SemiBold)
    }
}

internal class PluginOperation(private val scope: kotlinx.coroutines.CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
    var success by mutableStateOf<String?>(null)
        private set

    suspend fun run(message: String? = null, block: suspend () -> Unit) {
        if (busy) return
        busy = true
        failure = null
        success = null
        try {
            block()
            success = message
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            failure = pluginPublicText(error.message ?: "The operation failed.")
        } finally {
            busy = false
        }
    }

    fun launch(message: String? = null, block: suspend () -> Unit) { scope.launch { run(message, block) } }

    fun clearFailure() { failure = null }
}

@Composable
internal fun rememberPluginOperation(): PluginOperation {
    val scope = rememberCoroutineScope()
    return remember(scope) { PluginOperation(scope) }
}

@Composable
internal fun PluginForm(operation: PluginOperation, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 30.dp),
        verticalArrangement = Arrangement.spacedBy(22.dp),
    ) {
        if (operation.busy) LinearProgressIndicator(Modifier.fillMaxWidth(), color = SpatialTheme.colors.accent)
        operation.failure?.let { Text(it, color = SpatialTheme.colors.danger) }
        operation.success?.let { Text(it, color = SpatialTheme.colors.textSecondary) }
        content()
    }
}

@Composable
internal fun PluginSection(title: String = "", content: @Composable ColumnScope.() -> Unit) {
    val colors = SpatialTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (title.isNotBlank()) Text(title, Modifier.padding(horizontal = 18.dp), fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
        Surface(shape = RoundedCornerShape(24.dp), color = colors.textPrimary.copy(alpha = 0.045f), contentColor = colors.textPrimary) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 3.dp), content = content)
        }
    }
}

@Composable
internal fun PluginRow(label: String, value: String = "", arrow: Boolean = false, enabled: Boolean = true, danger: Boolean = false, onClick: (() -> Unit)? = null) {
    val colors = SpatialTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (onClick == null) Modifier else Modifier.clickable(enabled = enabled, onClick = onClick))
            .padding(vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(label, Modifier.weight(1f), fontSize = 16.sp, color = when { !enabled -> colors.textTertiary; danger -> colors.danger; else -> colors.textPrimary })
        if (value.isNotBlank()) Text(value, Modifier.weight(1f, fill = false), fontSize = 16.sp, color = colors.textSecondary)
        if (arrow) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = colors.textTertiary)
    }
}

@Composable
internal fun PluginDivider() = HorizontalDivider(color = SpatialTheme.colors.textPrimary.copy(alpha = 0.08f))
