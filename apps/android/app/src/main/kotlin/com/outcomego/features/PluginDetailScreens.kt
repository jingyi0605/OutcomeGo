package com.outcomego.features

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.outcomego.android.ui.designsystem.SpatialTheme
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.serialization.json.*
import java.time.Instant

private fun JsonObject.fieldId() = pluginText("key").ifBlank { pluginText("id") }
private fun JsonElement?.displayValue(): String = when (this) {
    null, JsonNull -> ""
    is JsonPrimitive -> content
    else -> toString()
}

internal fun pluginPayload(vararg values: Pair<String, String>) = buildJsonObject {
    values.forEach { (key, value) -> put(key, value) }
}

internal fun pluginJsonObject(value: String, label: String): JsonObject =
    runCatching { mobileJson.parseToJsonElement(value) as? JsonObject }.getOrNull()
        ?: throw IllegalArgumentException("$label must be a valid JSON object.")

internal fun pluginStringMap(value: String, label: String): JsonObject = pluginJsonObject(value, label).also { result ->
    require(result.values.all { it is JsonPrimitive && it.isString }) { "Every value in $label must be text." }
}

internal fun pluginStringList(value: String): JsonArray {
    val result = runCatching { mobileJson.parseToJsonElement(value) as? JsonArray }.getOrNull()
    require(result != null && result.all { it is JsonPrimitive && it.isString }) { "Arguments must be a JSON list of text values." }
    return result
}

internal fun pluginEndpoint(value: String): String = value.trim().also { address ->
    val url = safePluginUrl(address)
    require(url != null && url.rawFragment == null) {
        "Enter a valid HTTP or HTTPS endpoint without embedded credentials or a fragment."
    }
}

private fun validatePluginFields(fields: List<JsonObject>, values: Map<String, JsonElement>, savedSecrets: Set<String> = emptySet()) {
    for (field in fields) {
        val id = field.fieldId()
        val label = field.pluginText("label").ifBlank { id }
        val value = values[id] ?: field["default"]
        val text = value.displayValue()
        if (text.isBlank()) {
            require(!field.pluginFlag("required") || id in savedSecrets) { "Enter $label." }
            continue
        }
        when (field.pluginText("type")) {
            "integer" -> require(text.toDoubleOrNull()?.let { it.isFinite() && it % 1.0 == 0.0 } == true) { "$label must be a whole number." }
            "number" -> require(text.toDoubleOrNull()?.isFinite() == true) { "$label must be a number." }
        }
        val options = field["enum"] as? JsonArray
        require(options.isNullOrEmpty() || value in options) { "Choose one of the available values for $label." }
        if (field.pluginText("format") == "mcp-url") pluginEndpoint(text)
        require(text.length <= 20_000) { "$label is too long. Use no more than 20,000 characters." }
    }
}

@Composable
internal fun PluginDetailPage(
    key: String,
    marketplace: PluginMarketplace?,
    api: PluginMarketplaceApi,
    reload: suspend () -> PluginMarketplace,
    applyStatus: (JsonObject) -> Unit,
    push: (PluginPage) -> Unit,
    pop: () -> Unit,
) {
    val plugin = marketplace?.entry(key) ?: return
    val localization = LocalPluginLocalization.current
    val installed = marketplace.installed(key) != null
    val operation = rememberPluginOperation()
    val values = remember { mutableStateMapOf<String, JsonElement>() }
    var autoConnectId by remember { mutableStateOf<String?>(null) }
    val fields = plugin.pluginArray("setupFields")
    PluginForm(operation) {
        PluginSection {
            Text(marketplace.displayText(plugin, "description", localization), Modifier.padding(vertical = 13.dp), style = MaterialTheme.typography.bodyLarge)
            PluginDivider()
            PluginRow(localizedText("Publisher", "发布者"), plugin.pluginText("publisher"))
            PluginDivider()
            PluginRow(localizedText("Version", "版本"), plugin.pluginText("version"))
        }
        if (installed) {
            plugin.pluginArray("connections").forEach { connection ->
                val id = connection.pluginText("id")
                if (id.isBlank()) return@forEach
                key(id) {
                    PluginSection(connection.pluginText("alias").ifBlank { localization.text(connection.pluginText("name"), key) }) {
                        val label = localizedText("Connection settings", "连接设置")
                        val title = localizedText("Connection", "连接")
                        PluginRow(label, arrow = true) { push(PluginPage(PluginPageKind.Connection, title, id, connection)) }
                        PluginDivider()
                        PluginConnectionActions(api, connection, applyStatus, autoConnect = autoConnectId == id, onAutoConnect = { autoConnectId = null })
                    }
                }
            }
            PluginSection {
                val label = localizedText("Package and updates", "插件包与更新")
                val title = localizedText("Package", "插件包")
                PluginRow(label, arrow = true) { push(PluginPage(PluginPageKind.Package, title, key)) }
            }
            PluginSection {
                PluginRow(localizedText("Uninstall plugin", "卸载插件"), enabled = !operation.busy) {
                    operation.launch {
                        val failure = pluginMutationFailure { api.send("/api/v0/plugins/${pluginSegment(key)}", method = HttpMethod.DELETE) }
                        if (reload().installed(key) != null) throw failure ?: IllegalStateException("The plugin is still installed. Try again.")
                        pop()
                    }
                }
            }
        } else {
            val steps = plugin.pluginStrings("installationSteps").map { localization.text(it, key) }
            if (steps.isNotEmpty()) PluginSection(localizedText("Installation steps", "安装步骤")) { PluginSteps(steps) }
            val setup = plugin.pluginObject("setup")
            if (setup.pluginText("title").isNotBlank()) PluginSection(localizedText("Provider setup", "提供商设置")) { PluginProviderGuide(setup, key) }
            if (fields.isNotEmpty()) PluginSection(localizedText("Setup", "设置")) {
                fields.forEach { field ->
                    val id = field.fieldId()
                    PluginField(field, values[id] ?: field["default"], key) { values[id] = it }
                    PluginHint(localization.text(field.pluginText("helpText"), key))
                }
            }
            PluginSection {
                PluginRow(localizedText("Install plugin", "安装插件"), enabled = !operation.busy) {
                    operation.launch {
                        validatePluginFields(fields, values)
                        val body = buildJsonObject { put("pluginKey", key); put("values", JsonObject(values.filterValues { it != JsonNull })) }
                        val failure = pluginMutationFailure { api.send("/api/v0/plugins/install", body) }
                        val latest = reload().installed(key) ?: throw failure ?: IllegalStateException("Installation could not be confirmed. Try again.")
                        values.clear()
                        val needsSetup = fields.isNotEmpty() || setup.pluginText("kind") == "oauth_client" || setup.pluginArray("fields").any { it.pluginFlag("required") }
                        autoConnectId = latest.pluginArray("connections").firstOrNull()?.takeIf {
                            it.pluginFlag("configured") || (it.pluginText("auth") == "oauth" && !needsSetup)
                        }?.pluginText("id")
                    }
                }
            }
        }
    }
}

internal suspend fun pluginMutationFailure(block: suspend () -> Unit): Exception? = try {
    block()
    null
} catch (error: CancellationException) {
    throw error
} catch (error: Exception) {
    error
}

@Composable
internal fun PluginConfirm(title: String, action: String, dismiss: () -> Unit, confirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss, title = { Text(title) },
        confirmButton = { TextButton(onClick = { dismiss(); confirm() }) { Text(action, color = SpatialTheme.colors.danger) } },
        dismissButton = { TextButton(onClick = dismiss) { Text(localizedText("Cancel", "取消")) } },
    )
}

@Composable
internal fun PluginInput(label: String, value: String, set: (String) -> Unit, multiline: Boolean = false, secret: Boolean = false, enabled: Boolean = true, type: KeyboardType = KeyboardType.Text, placeholder: String = "") {
    OutlinedTextField(
        value = value, onValueChange = set, label = { Text(label) }, enabled = enabled,
        placeholder = if (placeholder.isNotBlank()) ({ Text(placeholder) }) else null,
        modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp), singleLine = !multiline,
        minLines = if (multiline) 3 else 1, maxLines = if (multiline) 8 else 1,
        visualTransformation = if (secret && !multiline) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret && !multiline) KeyboardType.Password else type, autoCorrectEnabled = false),
    )
}

@Composable
internal fun PluginChoice(label: String, value: String, options: List<Pair<String, String>>, set: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        PluginRow(label, options.firstOrNull { it.first == value }?.second.orEmpty().ifBlank { value }, arrow = true, onClick = { expanded = true })
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { (id, display) -> DropdownMenuItem(text = { Text(display) }, onClick = { set(id); expanded = false }) }
        }
    }
}

@Composable
private fun PluginToggle(label: String, checked: Boolean, set: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, Modifier.weight(1f))
        Switch(checked, set)
    }
}

@Composable
private fun PluginField(field: JsonObject, value: JsonElement?, pluginKey: String, set: (JsonElement) -> Unit) {
    val localization = LocalPluginLocalization.current
    val label = localization.text(field.pluginText("label").ifBlank { field.fieldId() }, pluginKey)
    val placeholder = localization.text(field.pluginText("placeholder"), pluginKey)
    val type = field.pluginText("type")
    val options = (field["enum"] as? JsonArray).orEmpty()
    when {
        field.pluginFlag("secret") -> PluginInput(label, value.displayValue(), { set(JsonPrimitive(it)) }, secret = true, placeholder = placeholder)
        type == "boolean" -> PluginToggle(label, (value as? JsonPrimitive)?.booleanOrNull == true) { set(JsonPrimitive(it)) }
        options.isNotEmpty() -> PluginChoice(label, value?.toString().orEmpty(), listOf("" to localizedText("Choose…", "请选择…")) + options.map { it.toString() to it.displayValue() }) { option ->
            set(options.firstOrNull { it.toString() == option } ?: JsonNull)
        }
        else -> PluginInput(label, value.displayValue(), { input ->
            val number = if (type == "integer" || type == "number") input.toDoubleOrNull()?.takeIf { it.isFinite() } else null
            val integral = number?.let { input.toLongOrNull() }
            set(when {
                integral != null -> JsonPrimitive(integral)
                number != null -> JsonPrimitive(number)
                else -> JsonPrimitive(input)
            })
        }, type = if (field.pluginText("format") == "mcp-url") KeyboardType.Uri else KeyboardType.Text, placeholder = placeholder)
    }
}

@Composable
private fun PluginSteps(steps: List<String>) {
    steps.forEachIndexed { index, step -> Text("${index + 1}. $step", Modifier.padding(vertical = 5.dp)) }
}

@Composable
private fun PluginProviderGuide(setup: JsonObject, pluginKey: String, mode: String? = null) {
    val browser = LocalUriHandler.current
    val localization = LocalPluginLocalization.current
    val steps = setup.pluginStrings("steps").map { localization.text(it, pluginKey) }
    val guide = if (mode != null && pluginKey in googleOAuthPlugins) steps.take(2) + listOf(
        if (mode == "server") localizedText("Create a Web application OAuth client and register the exact HTTPS callback address shown in Sign-in setup.", "创建网页应用 OAuth 客户端，并登记登录设置中显示的 HTTPS 回调地址。")
        else localizedText("Create a Desktop app OAuth client in Google Cloud.", "在 Google Cloud 中创建桌面应用 OAuth 客户端。"),
        localizedText("Copy the client ID and client secret from Google Cloud into the setup fields and save.", "将 Google Cloud 中的客户端 ID 和客户端密钥填入设置字段并保存。"),
        if (mode == "desktop") localizedText("Finish signing in in the OutcomeGo desktop app.", "在 OutcomeGo 桌面端完成登录。")
        else localizedText("Sign in on this device and follow the on-screen steps.", "在此设备上登录并按屏幕提示操作。"),
    ) else steps
    Text(localization.text(setup.pluginText("title"), pluginKey), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.titleSmall)
    Text(localization.text(setup.pluginText("description"), pluginKey), Modifier.padding(vertical = 8.dp))
    PluginSteps(guide)
    safePluginUrl(setup.pluginText("documentationUrl"))?.let { url ->
        PluginRow(localizedText("Provider setup guide", "提供商配置指南"), arrow = true) { runCatching { browser.openUri(url.toString()) } }
    }
}

@Composable
internal fun PluginDisclosure(label: String, initiallyExpanded: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    var expanded by remember(initiallyExpanded) { mutableStateOf(initiallyExpanded) }
    Column {
        PluginRow(label, arrow = !expanded) { expanded = !expanded }
        if (expanded) content()
    }
}

private val googleOAuthPlugins = setOf("google-calendar", "google-drive", "google-docs", "google-sheets", "google-slides")
private val connectingStatuses = setOf("connecting", "starting", "reconnecting")

@Composable
private fun PluginConnectionActions(
    api: PluginMarketplaceApi,
    initial: JsonObject,
    applyStatus: (JsonObject) -> Unit,
    autoConnect: Boolean = false,
    onAutoConnect: () -> Unit = {},
    beforeConnect: (suspend () -> JsonObject)? = null,
) {
    val id = initial.pluginText("id")
    val path = "/api/v0/plugin-connections/${pluginSegment(id)}"
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val browser = LocalUriHandler.current
    val localization = LocalPluginLocalization.current
    val pluginKey = initial.pluginText("pluginKey")
    val operation = rememberPluginOperation()
    var connection by remember(id) { mutableStateOf(initial) }
    var now by remember(id) { mutableStateOf(Instant.now()) }
    var recoveryUntil by remember(id) { mutableStateOf(Instant.EPOCH) }
    var manualInstructions by remember(id) { mutableStateOf(false) }
    LaunchedEffect(initial) {
        val nextRevision = initial.pluginText("revision")
        val previousRevision = connection.pluginText("revision")
        if (nextRevision >= previousRevision) connection = initial
        else if (beforeConnect != null) {
            connection = JsonObject(connection + initial.filterKeys { it in setOf("oauthCallbackMode", "setupPhase", "configured") })
        }
    }
    val signedIn = connection.pluginSignIn(now)
    var callback by remember(id, signedIn?.state) { mutableStateOf("") }
    val status = connection.pluginText("status")
    val oauth = connection.pluginText("auth") == "oauth"
    val callbackMode = connection.pluginText("oauthCallbackMode")
    val requiresDesktop = oauth && callbackMode != "manual" && (callbackMode != "server" || signedIn?.loopback == true)
    val ready = status == "ready"
    val deviceLink = connection.pluginObject("deviceLink")
    val sessionId = deviceLink.pluginText("sessionId")
    val qr = deviceLink.pluginText("qrCodeDataUrl").takeIf { deviceLink.pluginText("expiresAt").toLongOrNull()?.let { expires -> expires > now.toEpochMilli() } == true }
    val needsSetup = !ready && (connection.pluginText("setupPhase") == "provider_setup_required" || (connection["configured"] as? JsonPrimitive)?.booleanOrNull == false)
    val reconnect = !ready && status !in connectingStatuses && oauth && connection.pluginText("setupPhase") == "ready_to_connect"
    val google = pluginKey in googleOAuthPlugins
    val continueLabel = localization.text(if (google) "Continue to Google" else "Continue to browser")

    suspend fun refresh(pollDevice: Boolean = false) {
        if (pollDevice && connection.pluginObject("deviceLink").pluginText("sessionId").isNotBlank()) {
            pluginMutationFailure { api.send("$path/device-link/poll") }
        }
        api.status(id)?.let { next ->
            val previous = connection.toMutableMap()
            listOf("authorizationUrl", "authorizationExpiresAt", "deviceLink", "statusMessage").forEach(previous::remove)
            connection = JsonObject(previous + next)
            applyStatus(next)
            if (connection.pluginText("status") == "ready" && recoveryUntil != Instant.EPOCH) {
                recoveryUntil = Instant.EPOCH
                operation.clearFailure()
            }
        }
        now = Instant.now()
    }

    suspend fun command(suffix: String, body: JsonObject? = null) {
        recoveryUntil = if (suffix == "connect" || suffix == "restart") Instant.now().plusSeconds(180) else Instant.EPOCH
        val failure = pluginMutationFailure { api.send("$path/$suffix", body) }
        if (failure == null) {
            refresh()
            return
        }
        pluginMutationFailure { refresh() }
        val current = connection.pluginText("status")
        val reconciled = when (suffix) {
            "connect", "restart" -> current == "ready" || connection.pluginObject("deviceLink").pluginText("sessionId").isNotBlank()
            "authenticate/manual" -> current == "ready"
            "authenticate/cancel" -> connection.pluginSignIn() == null
            "disconnect" -> current == "disconnected"
            else -> false
        }
        if (!reconciled) throw failure
    }

    suspend fun connect() {
        beforeConnect?.invoke()?.let { connection = it }
        command(if ("deviceLink" in connection) "restart" else "connect")
    }

    suspend fun signIn(instructionsSeen: Boolean = false) {
        beforeConnect?.invoke()?.let { connection = it }
        val result = try {
            api.send("$path/authenticate", buildJsonObject { put("force", false) })
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            pluginMutationFailure { refresh() }
            if (connection.pluginSignIn()?.expired != false) throw error
            JsonObject(emptyMap())
        }
        if (result.pluginText("authorizationUrl").isNotBlank()) {
            connection = JsonObject(connection + mapOf("status" to JsonPrimitive("needs_auth")) + result.filterKeys { it == "authorizationUrl" || it == "authorizationExpiresAt" })
        }
        pluginMutationFailure { refresh() }
        val session = connection.pluginSignIn()?.takeUnless { it.expired } ?: error("The server did not return a current sign-in link. Refresh and try again.")
        val mode = connection.pluginText("oauthCallbackMode")
        if (mode == "manual" && !instructionsSeen) manualInstructions = true
        else if (mode == "manual" || (mode == "server" && !session.loopback)) browser.openUri(session.url.toString())
    }

    LaunchedEffect(api, id, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            if (autoConnect) {
                onAutoConnect()
                if (!requiresDesktop) operation.run { if (oauth) signIn() else connect() }
            } else if (!operation.busy) pluginMutationFailure { refresh() }
            while (isActive) {
                delay(2_000)
                now = Instant.now()
                val current = connection.pluginText("status")
                val link = connection.pluginObject("deviceLink")
                val linkDeadline = link.pluginText("sessionExpiresAt").toLongOrNull() ?: link.pluginText("expiresAt").toLongOrNull() ?: 0L
                val hasActiveLink = link.pluginText("sessionId").isNotBlank() && linkDeadline > now.toEpochMilli()
                val activeSignIn = connection.pluginSignIn(now)?.expired == false
                if (!operation.busy && (hasActiveLink || activeSignIn || current in connectingStatuses || recoveryUntil > now)) {
                    pluginMutationFailure { refresh(pollDevice = hasActiveLink) }
                }
            }
        }
    }

    val statusLabel = when {
        ready -> localizedText("Connected", "已连接")
        sessionId.isNotBlank() && qr != null -> localizedText("Scan to connect", "扫码连接")
        sessionId.isNotBlank() -> localizedText("Waiting for approval", "等待确认")
        status in connectingStatuses -> localizedText("Connecting…", "正在连接…")
        signedIn?.expired == true -> localizedText("Sign-in expired", "登录已过期")
        signedIn != null -> localizedText("Finish signing in", "完成登录")
        needsSetup -> localizedText("Setup needed", "需要设置")
        status == "error" -> localizedText("Couldn’t connect", "无法连接")
        reconnect -> localizedText("Reconnect needed", "需要重新连接")
        oauth -> localizedText("Sign-in needed", "需要登录")
        else -> localizedText("Not connected", "未连接")
    }
    PluginRow(localizedText("Status", "状态"), statusLabel)
    if (operation.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    operation.failure?.let { PluginHint(it) }
    if (status == "error") PluginHint(pluginPublicText(localization.text(connection.pluginText("statusMessage"), pluginKey)))
    PluginDivider()
    when {
        ready -> PluginHint(localizedText("This account is ready to use.", "此账号已可使用。"))
        sessionId.isNotBlank() -> {
            PluginHint(localization.text(deviceLink.pluginText("instructions"), pluginKey))
            val bitmap = remember(qr) {
                runCatching {
                    qr?.takeIf { it.startsWith("data:image/png;base64,") && it.length <= 500_000 }?.let {
                        val bytes = Base64.decode(it.substringAfter(','), Base64.DEFAULT)
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                    }
                }.getOrNull()
            }
            if (bitmap != null) Image(bitmap, localizedText("Scan to link your account", "扫码绑定账号"), Modifier.fillMaxWidth().heightIn(max = 250.dp))
            else PluginHint(localizedText("Waiting for an updated code or phone approval.", "等待新二维码或手机确认。"))
            PluginHint(localizedText("Scan with the phone that has your account, or open OutcomeGo on another screen.", "请使用已登录该账号的手机扫码，或在另一台设备上打开 OutcomeGo。"))
            PluginRow(localizedText("Get new code", "获取新二维码"), enabled = !operation.busy) { operation.launch { command("restart") } }
            PluginRow(localizedText("Cancel linking", "取消绑定"), enabled = !operation.busy) { operation.launch { command("device-link/cancel", pluginPayload("sessionId" to sessionId)) } }
        }
        status in connectingStatuses -> PluginHint(localizedText("Connecting your account…", "正在连接账号…"))
        reconnect -> PluginRow(localizedText("Reconnect", "重新连接"), enabled = !operation.busy) { operation.launch { command("connect") } }
        requiresDesktop -> PluginHint(localizedText("Sign in on desktop or choose Automatic in Connection settings to sign in on this device.", "请在桌面端登录，或在连接设置中选择自动后在此设备登录。"))
        signedIn != null -> {
            when {
                signedIn.expired -> PluginHint(localizedText("Start again when you’re ready. Your setup is saved.", "可以重新开始登录。设置已保存。"))
                callbackMode == "manual" -> {
                    PluginHint(localizedText("Approve access in your browser and paste the entire final address here. The browser may show that the local page can’t open.", "在浏览器中授权，然后复制并粘贴完整的最终地址。浏览器可能提示无法打开本地页面。"))
                    PluginInput(localizedText("Paste the browser address here", "粘贴浏览器地址"), callback, { callback = it }, secret = true)
                    PluginRow(localizedText("Complete sign-in", "完成登录"), enabled = !operation.busy && callback.isNotBlank()) {
                        val value = callback.trim()
                        callback = ""
                        operation.launch {
                            require(safePluginUrl(value)?.let { pluginQueryParameter(it, "state") } == signedIn.state) { "Paste the complete callback address for this sign-in." }
                            command("authenticate/manual", pluginPayload("callbackUrl" to value))
                        }
                    }
                }
                else -> PluginHint(localizedText("Approve access in your browser, then return to OutcomeGo.", "在浏览器中授权，然后返回 OutcomeGo。"))
            }
            val label = when {
                signedIn.expired -> localizedText("Try again", "重试")
                callbackMode == "manual" -> continueLabel
                else -> localizedText("Reopen sign-in", "重新打开登录页")
            }
            PluginRow(label, enabled = !operation.busy) {
                operation.launch {
                    if (signedIn.expired) signIn()
                    else if (callbackMode == "manual") manualInstructions = true
                    else browser.openUri(signedIn.url.toString())
                }
            }
            PluginRow(localizedText("Cancel sign-in", "取消登录"), enabled = !operation.busy) { operation.launch { command("authenticate/cancel", pluginPayload("state" to signedIn.state)) } }
        }
        needsSetup && beforeConnect == null -> PluginHint(localizedText("Open Connection settings to finish the one-time setup.", "打开连接设置以完成首次配置。"))
        oauth -> {
            val label = if (needsSetup) localizedText("Save and sign in", "保存并登录") else localizedText("Sign in", "登录")
            PluginRow(label, enabled = !operation.busy) { operation.launch { signIn() } }
        }
        else -> PluginRow(localizedText("Connect", "连接"), enabled = !operation.busy) { operation.launch { connect() } }
    }
    PluginDivider()
    PluginDisclosure(localizedText("More connection actions", "更多连接操作")) {
        PluginRow(localizedText("Refresh status", "刷新状态"), enabled = !operation.busy) { operation.launch { refresh(true) } }
        if (ready || status in connectingStatuses || status == "error") {
            PluginRow(localizedText("Disconnect", "断开连接"), enabled = !operation.busy, danger = true) { operation.launch { command("disconnect") } }
        }
    }
    if (manualInstructions) AlertDialog(
        onDismissRequest = { manualInstructions = false },
        title = { Text(localizedText("Before you sign in", "登录前")) },
        text = { Text(localizedText("Approve access in your browser. When the final page opens, copy the full address, return to OutcomeGo, and paste it into the sign-in field.", "在浏览器中授权。到达最后一页后复制完整地址，返回 OutcomeGo 并粘贴到登录输入框。")) },
        confirmButton = {
            TextButton(onClick = {
                manualInstructions = false
                operation.launch {
                    val current = connection.pluginSignIn()?.takeUnless { it.expired }
                    if (current == null) signIn(instructionsSeen = true) else browser.openUri(current.url.toString())
                }
            }) { Text(continueLabel) }
        },
        dismissButton = { TextButton(onClick = { manualInstructions = false }) { Text(localizedText("Cancel", "取消")) } },
    )
}

@Composable
internal fun PluginHint(message: String) {
    if (message.isNotBlank()) Text(message, Modifier.padding(vertical = 8.dp), color = SpatialTheme.colors.textSecondary, style = MaterialTheme.typography.bodySmall)
}

@Composable
internal fun PluginConnectionPage(
    initial: JsonObject,
    api: PluginMarketplaceApi,
    reload: suspend () -> PluginMarketplace,
    applyStatus: (JsonObject) -> Unit,
    push: (PluginPage) -> Unit,
    pop: () -> Unit,
) {
    var connection by remember { mutableStateOf(initial) }
    key(connection.pluginText("id")) {
        PluginAccountForm(connection, api, reload, applyStatus, push, pop) { connection = it }
    }
}

@Composable
private fun PluginAccountForm(
    connection: JsonObject,
    api: PluginMarketplaceApi,
    reload: suspend () -> PluginMarketplace,
    applyStatus: (JsonObject) -> Unit,
    push: (PluginPage) -> Unit,
    pop: () -> Unit,
    select: (JsonObject) -> Unit,
) {
    val path = "/api/v0/plugin-connections/${pluginSegment(connection.pluginText("id"))}"
    val pluginKey = connection.pluginText("pluginKey")
    val localization = LocalPluginLocalization.current
    val operation = rememberPluginOperation()
    var configuration by remember { mutableStateOf<JsonObject?>(null) }
    val values = remember { mutableStateMapOf<String, JsonElement>() }
    val secrets = remember { mutableStateMapOf<String, String>() }
    val cleared = remember { mutableStateListOf<String>() }
    var alias by remember { mutableStateOf(connection.pluginText("alias")) }
    var newAlias by remember { mutableStateOf("") }
    var instructions by remember { mutableStateOf(connection.pluginText("instructions")) }
    var endpoint by remember { mutableStateOf("") }
    var command by remember { mutableStateOf("") }
    var cwd by remember { mutableStateOf("") }
    var args by remember { mutableStateOf("[]") }
    var headers by remember { mutableStateOf("{}") }
    var env by remember { mutableStateOf("{}") }
    var clearHeaders by remember { mutableStateOf(false) }
    var clearEnv by remember { mutableStateOf(false) }
    var authMethod by remember { mutableStateOf("none") }
    var callbackMode by remember { mutableStateOf("auto") }
    val oauth = connection.pluginText("auth") == "oauth"
    val transport = connection.pluginText("transport")

    suspend fun load() {
        val next = api.get("$path/configuration")
        values.clear()
        values.putAll(next.pluginObject("values"))
        endpoint = next.pluginText("endpoint")
        command = next.pluginText("command")
        cwd = next.pluginText("cwd")
        args = (next["args"] as? JsonArray)?.toString() ?: "[]"
        authMethod = next.pluginText("tokenEndpointAuthMethod").ifBlank { "none" }
        callbackMode = next.pluginText("oauthCallbackMode").ifBlank { "auto" }
        configuration = next
    }

    fun withSetup(config: JsonObject): JsonObject {
        val phase = config.pluginText("setupPhase")
        val mode = config.pluginText("resolvedOAuthCallbackMode")
        return JsonObject(connection + buildJsonObject {
            if (mode.isNotBlank()) put("oauthCallbackMode", mode)
            if (phase.isNotBlank()) {
                put("setupPhase", phase)
                put("configured", phase != "provider_setup_required")
            }
        })
    }

    suspend fun save(): JsonObject {
        val current = checkNotNull(configuration)
        val fields = current.pluginArray("fields")
        val replacements = secrets.filterValues(String::isNotEmpty)
        validatePluginFields(
            fields.filter { it.fieldId() !in cleared },
            values + replacements.mapValues { JsonPrimitive(it.value) },
            current.pluginStrings("configuredSecrets").toSet() - cleared.toSet(),
        )
        val body = buildJsonObject {
            put("values", JsonObject(values.filterValues { it != JsonNull }))
            put("secrets", buildJsonObject {
                replacements.forEach { (id, value) -> put(id, pluginPayload("action" to "replace", "value" to value)) }
                cleared.forEach { id -> put(id, pluginPayload("action" to "clear")) }
            })
            put("tokenEndpointAuthMethod", authMethod)
            if (oauth) put("oauthCallbackMode", callbackMode)
            if (transport == "http" && (fields.none { it.pluginText("format") == "mcp-url" } || endpoint != current.pluginText("endpoint"))) {
                put("endpoint", pluginEndpoint(endpoint))
            }
            if (transport == "stdio") {
                put("command", command)
                put("cwd", cwd)
                put("args", pluginStringList(args))
            }
            val headerMap = if (clearHeaders) JsonObject(emptyMap()) else pluginStringMap(headers, "Headers")
            val environment = if (clearEnv) JsonObject(emptyMap()) else pluginStringMap(env, "Environment")
            if (clearHeaders || headerMap.isNotEmpty()) put("headers", headerMap)
            if (clearEnv || environment.isNotEmpty()) put("env", environment)
        }
        api.send("$path/configuration", body, HttpMethod.PUT)
        secrets.clear()
        cleared.clear()
        headers = "{}"
        env = "{}"
        clearHeaders = false
        clearEnv = false
        load()
        return withSetup(checkNotNull(configuration))
    }

    LaunchedEffect(path) { operation.run { load() } }
    PluginForm(operation) {
        val config = configuration
        if (config == null) {
            if (!operation.busy) PluginSection { PluginRow(localizedText("Retry", "重试")) { operation.launch { load() } } }
            return@PluginForm
        }
        val setupNeeded = config.pluginText("setupPhase") == "provider_setup_required"
        PluginSection(connection.pluginText("alias").ifBlank { localizedText("Account", "账号") }) {
            PluginConnectionActions(api, withSetup(config), applyStatus, beforeConnect = { save() })
        }
        val setup = config.pluginObject("setup")
        val effectiveMode = if (callbackMode == "auto") {
            if (config.pluginText("callbackUrl").startsWith("https://")) "server" else "manual"
        } else callbackMode
        if (setup.pluginText("title").isNotBlank()) PluginSection {
            PluginDisclosure(localizedText("Provider setup guide", "提供商配置指南")) {
                PluginProviderGuide(setup, connection.pluginText("pluginKey"), effectiveMode)
            }
        }
        PluginSection {
            PluginDisclosure(if (oauth) localizedText("Sign-in setup", "登录设置") else localizedText("Connection setup", "连接设置"), setupNeeded) {
                if (oauth) {
                    PluginChoice(
                        localizedText("Sign-in method", "登录方式"), callbackMode,
                        listOf(
                            "auto" to localizedText("Automatic (recommended)", "自动（推荐）"),
                            "manual" to localizedText("Copy and paste from browser", "从浏览器复制粘贴"),
                            "desktop" to localizedText("Desktop listener (advanced)", "桌面监听（高级）"),
                            "server" to localizedText("Return to server (HTTPS)", "返回服务器（HTTPS）"),
                        ),
                        { callbackMode = it },
                    )
                    val supportsManual = (config["manualCallbackSupported"] as? JsonPrimitive)?.booleanOrNull != false
                    when {
                        effectiveMode == "desktop" -> PluginHint(localizedText("Connect once in the desktop app using a native OAuth client.", "使用原生 OAuth 客户端在桌面端连接一次。"))
                        effectiveMode == "manual" && !supportsManual -> PluginHint(localizedText("This provider requires an HTTPS callback. Configure an HTTPS domain before authorizing.", "此提供商要求 HTTPS 回调，请先配置 HTTPS 域名。"))
                        effectiveMode == "manual" -> {
                            PluginHint(localizedText("Copy the browser’s final address back into OutcomeGo. For Google, choose a Desktop app OAuth client.", "将浏览器最终地址复制回 OutcomeGo。Google 请选择桌面应用 OAuth 客户端。"))
                            SelectionContainer { PluginHint(config.pluginText("manualCallbackUrl")) }
                        }
                        else -> {
                            PluginHint(localizedText("Register this exact callback with your provider’s web OAuth client.", "在提供商的网页 OAuth 客户端中登记此确切回调地址。"))
                            SelectionContainer { PluginHint(config.pluginText("callbackUrl")) }
                        }
                    }
                }
                val fields = config.pluginArray("fields")
                val savedSecrets = config.pluginStrings("configuredSecrets").toSet()
                fields.filter { it.fieldId() != "scope" }.forEach { field ->
                    val id = field.fieldId()
                    if (field.pluginFlag("secret")) {
                        val label = localization.text(field.pluginText("label").ifBlank { id }, pluginKey)
                        val saved = id in savedSecrets
                        PluginInput(if (saved) localizedText("$label (saved)", "$label（已保存）") else label, secrets[id].orEmpty(), {
                            secrets[id] = it
                            cleared.remove(id)
                        }, secret = true, placeholder = localization.text(field.pluginText("placeholder"), pluginKey))
                        if (saved) PluginToggle(localizedText("Clear saved $label", "清除已保存的 $label"), id in cleared) { checked ->
                            if (checked) { cleared.add(id); secrets.remove(id) } else cleared.remove(id)
                        }
                    } else PluginField(field, values[id] ?: field["default"], pluginKey) { values[id] = it }
                    PluginHint(localization.text(field.pluginText("helpText"), pluginKey))
                }
                PluginDisclosure(localizedText("Advanced connection settings", "高级连接设置")) {
                    fields.find { it.fieldId() == "scope" }?.let { field ->
                        PluginField(field, values["scope"] ?: field["default"], pluginKey) { values["scope"] = it }
                    }
                    if (transport == "http") PluginInput(localizedText("Endpoint", "端点"), endpoint, { endpoint = it }, type = KeyboardType.Uri)
                    if (transport == "stdio") {
                        PluginInput(localizedText("Command", "命令"), command, { command = it })
                        PluginInput(localizedText("Working directory", "工作目录"), cwd, { cwd = it })
                        PluginInput(localizedText("Arguments", "参数"), args, { args = it }, multiline = true)
                    }
                    PluginChoice(localizedText("OAuth client authentication", "OAuth 客户端身份验证"), authMethod, listOf(
                        "none" to localizedText("None", "无"),
                        "client_secret_post" to localizedText("Client secret in body", "请求体中的客户端密钥"),
                        "client_secret_basic" to "HTTP Basic",
                    ), { authMethod = it })
                    PluginSensitiveObject(localizedText("Replacement headers", "替换请求头"), headers, { headers = it }, !clearHeaders)
                    PluginHint(config.pluginStrings("headerNames").joinToString(", "))
                    PluginToggle(localizedText("Clear all saved headers", "清除所有已保存的请求头"), clearHeaders) { clearHeaders = it }
                    PluginSensitiveObject(localizedText("Replacement environment variables", "替换环境变量"), env, { env = it }, !clearEnv)
                    PluginHint(config.pluginStrings("environmentNames").joinToString(", "))
                    PluginToggle(localizedText("Clear all saved environment variables", "清除所有已保存的环境变量"), clearEnv) { clearEnv = it }
                    PluginHint(localizedText("Leave these objects empty to preserve saved values.", "保留空对象以保留已保存的值。"))
                }
                val saved = localizedText("Configuration saved.", "配置已保存。")
                PluginRow(localizedText("Save configuration", "保存配置"), enabled = !operation.busy) { operation.launch(saved) { save(); reload() } }
            }
        }
        PluginSection {
            PluginDisclosure(localizedText("Instructions for bots", "机器人指令")) {
                val saved = localizedText("Instructions saved.", "指令已保存。")
                PluginInput(localizedText("Instructions", "指令"), instructions, { instructions = it }, multiline = true)
                PluginRow(localizedText("Save instructions", "保存指令"), enabled = !operation.busy) {
                    operation.launch(saved) { api.send("$path/instructions", pluginPayload("instructions" to instructions), HttpMethod.PATCH); reload() }
                }
            }
        }
        PluginSection {
            PluginDisclosure(localizedText("Manage accounts", "管理账号")) {
                val renamed = localizedText("Account renamed.", "账号已重命名。")
                PluginInput(localizedText("Account name, e.g. Personal", "账号名称，例如个人"), alias, { alias = it })
                PluginRow(localizedText("Rename account", "重命名账号"), enabled = !operation.busy && alias.trim().length in 2..80) {
                    operation.launch(renamed) {
                        api.send("$path/account", pluginPayload("alias" to alias.trim()), HttpMethod.PATCH)
                        select(JsonObject(connection + ("alias" to JsonPrimitive(alias.trim()))))
                        reload()
                    }
                }
                PluginInput(localizedText("New account name, e.g. Work", "新账号名称，例如工作"), newAlias, { newAlias = it })
                PluginRow(localizedText("Add another account", "添加另一个账号"), enabled = !operation.busy && newAlias.trim().length in 2..80) {
                    operation.launch {
                        val created = api.send("$path/accounts", pluginPayload("alias" to newAlias.trim()))
                        val id = created.pluginText("id")
                        check(id.isNotBlank()) { "The server did not return the new account." }
                        val next = reload().installed(connection.pluginText("pluginKey"))?.pluginArray("connections")?.find { it.pluginText("id") == id }
                        select(next ?: JsonObject(connection.filterKeys { it in setOf("pluginKey", "name", "auth", "transport") } + created))
                    }
                }
                PluginRow(localizedText("Remove account", "移除账号"), enabled = !operation.busy, danger = true) {
                    operation.launch { api.send("$path/account", method = HttpMethod.DELETE); reload(); pop() }
                }
            }
        }
        PluginSection {
            PluginDisclosure(localizedText("Tools and troubleshooting", "工具与故障排查")) {
                val title = localizedText("Test a tool", "测试工具")
                PluginRow(title, arrow = true, enabled = !operation.busy) {
                    operation.launch {
                        val latest = api.status(connection.pluginText("id"))
                        val toolConnection = JsonObject(connection + latest.orEmpty())
                        push(PluginPage(PluginPageKind.Tool, title, connection.pluginText("id"), toolConnection))
                    }
                }
                val restarted = localizedText("Connection restarted.", "连接已重启。")
                PluginRow(localizedText("Restart connection", "重启连接"), enabled = !operation.busy) {
                    operation.launch(restarted) { api.send("$path/restart"); api.status(connection.pluginText("id"))?.let { select(JsonObject(connection + it)) }; reload() }
                }
            }
        }
    }
}

@Composable
internal fun PluginSensitiveObject(label: String, value: String, set: (String) -> Unit, enabled: Boolean = true) {
    var visible by remember { mutableStateOf(false) }
    PluginRow(
        if (visible) localizedText("Hide $label", "隐藏 $label") else localizedText("Edit $label", "编辑 $label"),
        enabled = enabled,
    ) { visible = !visible }
    if (visible && enabled) PluginInput(label, value, set, multiline = true)
}

@Composable
internal fun PluginToolPage(connection: JsonObject, api: PluginMarketplaceApi) {
    val localization = LocalPluginLocalization.current
    val pluginKey = connection.pluginText("pluginKey")
    var tool by remember { mutableStateOf("") }
    var arguments by remember { mutableStateOf("{}") }
    var result by remember { mutableStateOf<JsonElement?>(null) }
    val operation = rememberPluginOperation()
    val tools = connection.pluginArray("tools").map { it.pluginText("name") }.filter { it.isNotBlank() }
    PluginForm(operation) {
        PluginSection(localizedText("Tool", "工具")) {
            PluginChoice(localizedText("Tool", "工具"), tool, listOf("" to localizedText("Choose…", "请选择…")) + tools.map { it to localization.text(it, pluginKey) }, { tool = it })
            if (tools.isEmpty()) PluginHint(localizedText("No tools are available for this connection.", "此连接没有可用工具。"))
            val label = localizedText("Arguments", "参数")
            PluginInput(label, arguments, { arguments = it }, multiline = true)
            PluginRow(localizedText("Run test", "运行测试"), enabled = !operation.busy && tool.isNotBlank()) {
                operation.launch {
                    val body = buildJsonObject { put("toolName", tool); put("arguments", pluginJsonObject(arguments, label)) }
                    result = api.send("/api/v0/plugin-connections/${pluginSegment(connection.pluginText("id"))}/test", body)["result"]
                }
            }
        }
        result?.let { value ->
            PluginSection(localizedText("Result", "结果")) {
                SelectionContainer { PluginHint(pluginPublicText(PluginPrettyJson.encodeToString(JsonElement.serializer(), value))) }
            }
        }
    }
}

internal val PluginPrettyJson = Json { prettyPrint = true }
