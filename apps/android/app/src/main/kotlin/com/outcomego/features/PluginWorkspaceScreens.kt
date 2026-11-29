package com.outcomego.features

import android.content.Intent
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.platform.NativeAttachmentPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import java.io.File
import java.util.UUID

@Composable
internal fun PluginPackagePage(key: String, api: PluginMarketplaceApi, reload: suspend () -> PluginMarketplace) {
    val path = "/api/v0/plugins/${pluginSegment(key)}"
    val localization = LocalPluginLocalization.current
    val operation = rememberPluginOperation()
    var data by remember { mutableStateOf<JsonObject?>(null) }
    suspend fun load() { data = api.get("$path/package") }

    LaunchedEffect(api, key) { operation.run { load() } }
    PluginForm(operation) {
        val pkg = data
        if (pkg == null) {
            if (!operation.busy) PluginSection { PluginRow(localizedText("Retry", "重试")) { operation.launch { load() } } }
            return@PluginForm
        }
        PluginSection(localizedText("Installation", "安装")) {
            PluginChoice(
                localizedText("Mode", "模式"), pkg.pluginText("mode"), listOf(
                    "optional" to localization.text("Optional"),
                    "default" to localization.text("Default"),
                    "required" to localization.text("Required"),
                    "disabled" to localization.text("Disabled"),
                ),
            ) { mode ->
                if (mode != pkg.pluginText("mode")) operation.launch {
                    api.send("$path/mode", pluginPayload("mode" to mode))
                    load()
                    reload()
                }
            }
            PluginDivider()
            PluginRow(localizedText("Skill sync", "技能同步"), pkg.pluginText("skillSyncStatus"))
            PluginHint(pkg.pluginText("skillSyncError"))
        }
        val update = pkg.pluginObject("update")
        val digest = update.pluginText("digest")
        if (digest.isNotBlank()) PluginSection(localizedText("Update available", "有可用更新")) {
            update.pluginStrings("changes").forEach { PluginHint(localization.text(it, key)) }
            val updated = localizedText("Plugin updated.", "插件已更新。")
            PluginRow(localizedText("Install update", "安装更新"), enabled = !operation.busy) {
                operation.launch(updated) {
                    api.send("$path/update", pluginPayload("digest" to digest))
                    load()
                    reload()
                }
            }
        }
        if (pkg.pluginFlag("hasRollback")) PluginSection {
            PluginRow(localizedText("Roll back to previous version", "回滚到上一版本"), enabled = !operation.busy) {
                operation.launch { api.send("$path/rollback"); load(); reload() }
            }
        }
        PluginSection { PluginExportRow(api, path, operation) }
    }
}

@Composable
internal fun PluginWorkspacePage(
    page: PluginPage,
    api: PluginMarketplaceApi,
    reload: suspend () -> PluginMarketplace,
    push: (PluginPage) -> Unit,
    pop: () -> Unit,
) {
    when (page.kind) {
        PluginPageKind.Workspace -> PluginWorkspace(api, push)
        PluginPageKind.Source -> PluginSourcePage(page.data, api, reload, pop)
        PluginPageKind.Skill -> PluginSkillPage(page.data, api, pop)
        PluginPageKind.Import -> PluginImportPage(api, push)
        PluginPageKind.Draft -> PluginDraftPage(checkNotNull(page.data), api, reload, pop)
        PluginPageKind.CustomMcp -> PluginCustomMcpPage(api, reload, pop)
        else -> error("Invalid workspace page")
    }
}

@Composable
private fun PluginWorkspace(api: PluginMarketplaceApi, push: (PluginPage) -> Unit) {
    val operation = rememberPluginOperation()
    var data by remember { mutableStateOf<JsonObject?>(null) }
    suspend fun load() { data = api.get("/api/v0/plugin-management") }

    LaunchedEffect(api) { operation.run { load() } }
    PluginForm(operation) {
        if (operation.failure != null) PluginSection { PluginRow(localizedText("Retry", "重试")) { operation.launch { load() } } }
        PluginSection(localizedText("Sources", "来源")) {
            data?.pluginArray("sources")?.forEach { source ->
                val title = source.pluginText("name").ifBlank { source.pluginText("url") }
                PluginRow(title, arrow = true) { push(PluginPage(PluginPageKind.Source, title, data = source)) }
                PluginHint(source.pluginText("error").ifBlank { source.pluginText("url") })
                PluginDivider()
            }
            val title = localizedText("New source", "新来源")
            PluginRow(localizedText("Add source", "添加来源"), arrow = true) {
                push(PluginPage(PluginPageKind.Source, title))
            }
        }
        PluginSection(localizedText("Private skills", "私有技能")) {
            val editTitle = localizedText("Edit skill", "编辑技能")
            val newTitle = localizedText("New skill", "新技能")
            data?.pluginArray("skills")?.forEach { skill ->
                PluginRow(skill.pluginText("name"), arrow = true) { push(PluginPage(PluginPageKind.Skill, editTitle, data = skill)) }
                PluginDivider()
            }
            PluginRow(localizedText("Create skill", "创建技能"), arrow = true) {
                push(PluginPage(PluginPageKind.Skill, newTitle))
            }
            PluginDivider()
            val synced = localizedText("Skills synced.", "技能已同步。")
            PluginRow(localizedText("Sync skills", "同步技能"), enabled = !operation.busy) { operation.launch(synced) { api.send("/api/v0/plugins/sync"); load() } }
        }
        PluginSection(localizedText("Packages", "插件包")) {
            data?.pluginArray("drafts")?.forEach { draft ->
                PluginRow(draft.pluginText("name"), arrow = true) { push(PluginPage(PluginPageKind.Draft, draft.pluginText("name"), data = draft)) }
                PluginDivider()
            }
            val label = localizedText("Import package", "导入插件包")
            PluginRow(label, arrow = true) { push(PluginPage(PluginPageKind.Import, label)) }
        }
        PluginSection {
            val title = localizedText("Custom MCP", "自定义 MCP")
            PluginRow(localizedText("Add custom MCP", "添加自定义 MCP"), arrow = true) {
                push(PluginPage(PluginPageKind.CustomMcp, title))
            }
        }
    }
}

@Composable
private fun PluginSourcePage(source: JsonObject?, api: PluginMarketplaceApi, reload: suspend () -> PluginMarketplace, pop: () -> Unit) {
    val operation = rememberPluginOperation()
    var name by remember { mutableStateOf(source?.pluginText("name").orEmpty()) }
    var url by remember { mutableStateOf(source?.pluginText("url").orEmpty()) }
    var remove by remember { mutableStateOf(false) }
    val path = "/api/v0/plugin-sources" + (source?.let { "/${pluginSegment(it.pluginText("id"))}" } ?: "")
    PluginForm(operation) {
        PluginSection(localizedText("Source", "来源")) {
            PluginInput(localizedText("Name", "名称"), name, { name = it })
            PluginInput("https://…", url, { url = it }, type = KeyboardType.Uri)
            PluginRow(localizedText("Save", "保存"), enabled = !operation.busy && url.isNotBlank()) {
                operation.launch {
                    val address = url.trim()
                    require(safePluginUrl(address) != null) { "Enter a valid HTTP or HTTPS source address." }
                    api.send(path, pluginPayload("url" to address, "name" to name), if (source == null) HttpMethod.POST else HttpMethod.PUT)
                    reload()
                    pop()
                }
            }
        }
        if (source != null) PluginSection {
            val refreshed = localizedText("Source refreshed.", "来源已刷新。")
            PluginRow(localizedText("Refresh source", "刷新来源"), enabled = !operation.busy) {
                operation.launch(refreshed) { api.send("$path/refresh"); reload() }
            }
            PluginDivider()
            PluginRow(localizedText("Remove source", "移除来源"), enabled = !operation.busy, danger = true) { remove = true }
        }
    }
    if (remove) PluginConfirm(localizedText("Remove this source?", "移除此来源？"), localizedText("Remove", "移除"), { remove = false }) {
        operation.launch { api.send(path, method = HttpMethod.DELETE); reload(); pop() }
    }
}

@Composable
private fun PluginSkillPage(skill: JsonObject?, api: PluginMarketplaceApi, pop: () -> Unit) {
    val operation = rememberPluginOperation()
    var name by remember { mutableStateOf(skill?.pluginText("name").orEmpty()) }
    var description by remember { mutableStateOf(skill?.pluginText("description").orEmpty()) }
    var body by remember { mutableStateOf(skill?.pluginText("body").orEmpty()) }
    var files by remember { mutableStateOf(prettyPluginObject(skill?.get("files"))) }
    var remove by remember { mutableStateOf(false) }
    val path = "/api/v0/plugin-skills" + (skill?.let { "/${pluginSegment(it.pluginText("id"))}" } ?: "")
    PluginForm(operation) {
        PluginSection(localizedText("Skill", "技能")) {
            PluginInput(localizedText("Name", "名称"), name, { name = it })
            PluginInput(localizedText("Description", "描述"), description, { description = it }, multiline = true)
        }
        PluginSection(localizedText("Instructions", "指令")) {
            PluginInput(localizedText("Instructions", "指令"), body, { body = it }, multiline = true)
        }
        PluginSection {
            PluginDisclosure(localizedText("Supporting files", "支持文件")) {
                PluginInput(localizedText("File paths and text contents", "文件路径与文本内容"), files, { files = it }, multiline = true)
            }
        }
        PluginSection {
            val supportingFiles = localizedText("Supporting files", "支持文件")
            PluginRow(localizedText("Save", "保存"), enabled = !operation.busy && name.trim().length in 1..80 && description.length in 1..1536 && body.length <= 100_000) {
                operation.launch {
                    val input = buildJsonObject {
                        put("name", name.trim()); put("description", description); put("body", body)
                        put("files", pluginStringMap(files, supportingFiles))
                    }
                    api.send(path, input, if (skill == null) HttpMethod.POST else HttpMethod.PUT)
                    pop()
                }
            }
            if (skill != null) {
                PluginDivider()
                PluginRow(localizedText("Delete skill", "删除技能"), enabled = !operation.busy, danger = true) { remove = true }
            }
        }
    }
    if (remove) PluginConfirm(localizedText("Delete this private skill?", "删除此私有技能？"), localizedText("Delete", "删除"), { remove = false }) {
        operation.launch { api.send(path, method = HttpMethod.DELETE); pop() }
    }
}

@Composable
private fun PluginImportPage(api: PluginMarketplaceApi, push: (PluginPage) -> Unit) {
    val operation = rememberPluginOperation()
    var url by remember { mutableStateOf("") }
    var files by remember { mutableStateOf("{}") }
    fun showDraft(draft: JsonObject) {
        check(draft.pluginText("id").isNotBlank()) { "The server did not return a draft." }
        push(PluginPage(PluginPageKind.Draft, draft.pluginText("name"), data = draft))
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) operation.launch { showDraft(api.uploadArchive(uri.toString())) }
    }
    PluginForm(operation) {
        PluginSection(localizedText("From a URL", "从网址导入")) {
            PluginInput(localizedText("Package URL", "插件包网址"), url, { url = it }, type = KeyboardType.Uri)
            PluginRow(localizedText("Import URL", "导入网址"), enabled = !operation.busy && url.isNotBlank()) {
                operation.launch {
                    require(safePluginUrl(url.trim()) != null) { "Enter a valid HTTP or HTTPS package address." }
                    showDraft(api.send("/api/v0/plugin-drafts/url", pluginPayload("url" to url.trim())))
                }
            }
        }
        PluginSection {
            PluginRow(localizedText("Import ZIP archive", "导入 ZIP 压缩包"), enabled = !operation.busy) {
                picker.launch(arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream"))
            }
        }
        PluginSection {
            PluginDisclosure(localizedText("Import text files", "导入文本文件")) {
                val filesLabel = localizedText("Files", "文件")
                PluginInput(localizedText("File paths and text contents", "文件路径与文本内容"), files, { files = it }, multiline = true)
                PluginRow(localizedText("Create draft", "创建草稿"), enabled = !operation.busy) {
                    operation.launch {
                        showDraft(api.send("/api/v0/plugin-drafts/import", buildJsonObject { put("files", pluginStringMap(files, filesLabel)) }))
                    }
                }
            }
        }
    }
}

@Composable
private fun PluginDraftPage(draft: JsonObject, api: PluginMarketplaceApi, reload: suspend () -> PluginMarketplace, pop: () -> Unit) {
    val operation = rememberPluginOperation()
    var definition by remember { mutableStateOf(prettyPluginObject(draft["definition"])) }
    var remove by remember { mutableStateOf(false) }
    val path = "/api/v0/plugin-drafts/${pluginSegment(draft.pluginText("id"))}"
    val definitionLabel = localizedText("Definition", "定义")
    suspend fun save() {
        api.send(path, buildJsonObject { put("definition", pluginJsonObject(definition, definitionLabel)) }, HttpMethod.PUT)
    }
    PluginForm(operation) {
        PluginSection(definitionLabel) {
            PluginInput(localizedText("Plugin package", "插件包"), definition, { definition = it }, multiline = true)
        }
        PluginSection {
            val saved = localizedText("Draft saved.", "草稿已保存。")
            PluginRow(localizedText("Save draft", "保存草稿"), enabled = !operation.busy) { operation.launch(saved) { save() } }
            PluginDivider()
            PluginRow(localizedText("Install draft", "安装草稿"), enabled = !operation.busy) {
                operation.launch { save(); api.send("$path/install"); reload(); pop() }
            }
            PluginDivider()
            PluginExportRow(api, path, operation)
            PluginDivider()
            PluginRow(localizedText("Delete draft", "删除草稿"), enabled = !operation.busy, danger = true) { remove = true }
        }
    }
    if (remove) PluginConfirm(localizedText("Delete this draft?", "删除此草稿？"), localizedText("Delete", "删除"), { remove = false }) {
        operation.launch { api.send(path, method = HttpMethod.DELETE); pop() }
    }
}

@Composable
private fun PluginExportRow(api: PluginMarketplaceApi, path: String, operation: PluginOperation) {
    val context = LocalContext.current
    var archive by remember(path) { mutableStateOf<File?>(null) }
    val saved = localizedText("Package exported.", "插件包已导出。")
    val share = localizedText("Share package", "分享插件包")
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        val file = archive
        if (uri != null && file != null) operation.launch(saved) {
            withContext(Dispatchers.IO) {
                val output = context.contentResolver.openOutputStream(uri) ?: error("The export destination could not be opened.")
                output.use { destination -> file.inputStream().use { it.copyTo(destination) } }
            }
        }
    }
    PluginRow(localizedText("Export package", "导出插件包"), enabled = !operation.busy) {
        operation.launch {
            val export = api.get("$path/export")
            val base64 = export.pluginText("base64")
            require(base64.isNotBlank()) { "The server did not return a valid package archive." }
            val filename = export.pluginText("filename").substringAfterLast('/').substringAfterLast('\\')
                .takeIf { it.isNotBlank() && it != "." && it != ".." }
                ?: "plugin.zip"
            archive = withContext(Dispatchers.IO) {
                val directory = File(context.cacheDir, "plugin-exports/${UUID.randomUUID()}")
                check(directory.mkdirs()) { "Could not prepare the package for export." }
                File(directory, filename).apply { writeBytes(Base64.decode(base64, Base64.DEFAULT)) }
            }
            picker.launch(filename)
        }
    }
    archive?.let { file ->
        PluginDivider()
        PluginRow(share, enabled = !operation.busy) {
            operation.launch {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "application/zip"
                    putExtra(Intent.EXTRA_STREAM, NativeAttachmentPreview.contentUri(context, file.absolutePath))
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                context.startActivity(Intent.createChooser(intent, share))
            }
        }
    }
}

@Composable
private fun PluginCustomMcpPage(api: PluginMarketplaceApi, reload: suspend () -> PluginMarketplace, pop: () -> Unit) {
    val operation = rememberPluginOperation()
    var name by remember { mutableStateOf("") }
    var alias by remember { mutableStateOf("") }
    var endpoint by remember { mutableStateOf("") }
    var command by remember { mutableStateOf("") }
    var args by remember { mutableStateOf("[]") }
    var cwd by remember { mutableStateOf("") }
    var headers by remember { mutableStateOf("{}") }
    var env by remember { mutableStateOf("{}") }
    var transport by remember { mutableStateOf("http") }
    var auth by remember { mutableStateOf("none") }
    val http = transport == "http"
    PluginForm(operation) {
        PluginSection(localizedText("Connection", "连接")) {
            PluginInput(localizedText("Name", "名称"), name, { name = it })
            PluginInput(localizedText("Account alias (optional)", "账号别名（可选）"), alias, { alias = it })
            PluginChoice(localizedText("Transport", "传输方式"), transport, listOf("http" to "HTTP", "stdio" to localizedText("Standard I/O", "标准输入输出")), { transport = it })
            if (http) {
                PluginInput("https://…", endpoint, { endpoint = it }, type = KeyboardType.Uri)
                PluginChoice(localizedText("Authentication", "身份验证"), auth, listOf("none" to localizedText("None", "无"), "token" to localizedText("Token", "令牌"), "oauth" to "OAuth"), { auth = it })
            } else {
                PluginInput(localizedText("Command", "命令"), command, { command = it })
                PluginInput(localizedText("Working directory (optional)", "工作目录（可选）"), cwd, { cwd = it })
                PluginInput(localizedText("Arguments", "参数"), args, { args = it }, multiline = true)
            }
        }
        PluginSection {
            PluginDisclosure(localizedText("Advanced", "高级")) {
                if (http) PluginSensitiveObject(localizedText("Headers", "请求头"), headers, { headers = it })
                else PluginSensitiveObject(localizedText("Environment", "环境变量"), env, { env = it })
            }
        }
        PluginSection {
            PluginRow(localizedText("Add", "添加"), enabled = !operation.busy && name.trim().length >= 2 && (if (http) endpoint.isNotBlank() else command.isNotBlank())) {
                operation.launch {
                    val input = buildJsonObject {
                        put("name", name.trim()); put("auth", if (http) auth else "none")
                        if (alias.isNotBlank()) put("alias", alias.trim())
                        if (http) {
                            put("url", pluginEndpoint(endpoint))
                            put("headers", pluginStringMap(headers, "Headers"))
                        } else {
                            put("command", command); put("cwd", cwd); put("args", pluginStringList(args))
                            put("env", pluginStringMap(env, "Environment"))
                        }
                    }
                    api.send("/api/v0/plugins/custom-mcp", input)
                    headers = "{}"
                    env = "{}"
                    reload()
                    pop()
                }
            }
        }
    }
}

private fun prettyPluginObject(value: JsonElement?): String =
    PluginPrettyJson.encodeToString(JsonElement.serializer(), value as? JsonObject ?: JsonObject(emptyMap()))
