@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.outcomego.features

import android.app.Activity
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
import android.view.WindowManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.outcomego.android.ui.designsystem.SpatialAmbientCanvas
import com.outcomego.android.ui.designsystem.SpatialGlassTextField
import com.outcomego.android.ui.designsystem.SpatialPrimaryButton
import com.outcomego.android.ui.designsystem.SpatialRadii
import com.outcomego.android.ui.designsystem.SpatialSecondaryButton
import com.outcomego.android.ui.designsystem.SpatialSpacing
import com.outcomego.android.ui.designsystem.SpatialTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.net.URI

/** Items an ICS subscription can carry (specs/004.13 requirement 10). Mirrors the desktop list. */
internal val CALENDAR_SUBSCRIPTION_KINDS = listOf("goal_due", "human_task", "work_item", "todo", "follow_up", "routine_run", "scheduled_once")

/** Items a CalDAV client may change. A sync account cannot carry follow-ups or routine runs. */
internal val CALENDAR_SYNC_KINDS = listOf("goal_due", "human_task", "work_item", "todo", "scheduled_once")

internal fun calendarKindLabel(kind: String, chinese: Boolean): String = when (kind) {
    "goal_due" -> if (chinese) "目标截止日" else "Goal deadlines"
    "human_task" -> if (chinese) "人工任务" else "Human tasks"
    "work_item" -> if (chinese) "Bot 任务" else "Bot tasks"
    "todo" -> if (chinese) "待办" else "To-dos"
    "follow_up" -> if (chinese) "跟进" else "Follow-ups"
    "routine_run" -> if (chinese) "例行任务" else "Routines"
    "scheduled_once" -> if (chinese) "即将执行的工作" else "Upcoming work"
    else -> kind
}

/** The address only works on this computer, so another device cannot add the account. */
internal fun isLocalCalendarAddress(address: String): Boolean {
    val host = runCatching { URI(address).host }.getOrNull()?.trim('[', ']')?.lowercase() ?: return false
    return host == "localhost" || host == "::1" || host.startsWith("127.") || host.endsWith(".localhost")
}

internal enum class CalendarAddressNotice { Insecure, LocalOnly }

internal fun calendarAddressNotices(address: String, insecureTransport: Boolean): List<CalendarAddressNotice> = buildList {
    if (insecureTransport) add(CalendarAddressNotice.Insecure)
    if (isLocalCalendarAddress(address)) add(CalendarAddressNotice.LocalOnly)
}

/** What is placed in the system share sheet. A password is never shared: it can only be copied. */
internal fun calendarShareText(name: String, address: String, username: String? = null): String =
    listOfNotNull(name, address, username?.let { "User: $it" }).joinToString("\n")

/** A created or rotated secret, held in memory only and cleared as soon as the sheet closes. */
internal sealed interface CalendarSecret {
    val name: String
    data class Subscription(override val name: String, val url: String) : CalendarSecret
    data class Account(
        override val name: String,
        val serverUrl: String,
        val username: String,
        val password: String,
        val insecure: Boolean,
    ) : CalendarSecret
}

internal fun CreatedCalendarSubscription.secret() = CalendarSecret.Subscription(subscription.name, url)
internal fun CreatedCalendarSyncAccount.secret() = CalendarSecret.Account(account.name, serverUrl, username, password, insecureTransport)

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

private fun Context.copySecret(label: String, value: String, sensitive: Boolean) {
    val manager = getSystemService(ClipboardManager::class.java) ?: return
    val clip = ClipData.newPlainText(label, value)
    if (sensitive && Build.VERSION.SDK_INT >= 33) {
        clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
    }
    manager.setPrimaryClip(clip)
}

private fun Context.shareText(title: String, text: String) {
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, text)
    }
    startActivity(Intent.createChooser(intent, title))
}

/**
 * Subscriptions and CalDAV sync accounts (specs/004.13 design §3.5). The page is only reachable when
 * [load] finds a server that supports calendars; what [load] returns and the one-time secrets stay in memory.
 */
@Composable
fun CalendarSettingsScreen(
    load: suspend () -> Result<CalendarSettingsState?>,
    createSubscription: suspend (NewCalendarSubscription) -> Result<CreatedCalendarSubscription>,
    rotateSubscription: suspend (String) -> Result<CreatedCalendarSubscription>,
    revokeSubscription: suspend (String) -> Result<Unit>,
    createAccount: suspend (NewCalendarSyncAccount) -> Result<CreatedCalendarSyncAccount>,
    setAccountWritable: suspend (String, Boolean) -> Result<CalendarSyncAccount>,
    rotateAccount: suspend (String) -> Result<CreatedCalendarSyncAccount>,
    revokeAccount: suspend (String) -> Result<Unit>,
    onBack: () -> Unit,
) {
    val chinese = LocalAppLanguage.current == AppSettings.Language.Chinese
    val text: (String, String) -> String = { english, chineseText -> if (chinese) chineseText else english }
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf<CalendarSettingsState?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var attempt by remember { mutableStateOf(0) }
    var secret by remember { mutableStateOf<CalendarSecret?>(null) }
    var creating by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<Pair<String, () -> Unit>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val failureText = text("The request failed. Try again.", "请求失败，请重试。")

    LaunchedEffect(attempt) {
        loadFailed = false
        load().onSuccess { state = it; if (it == null) onBack() }.onFailure { if (it is CancellationException) throw it; loadFailed = true }
    }

    /** Runs one change and keeps the sheet and what was typed when it fails. */
    fun refresh() { scope.launch { load().onSuccess { state = it } } }
    fun <T> run(action: suspend () -> Result<T>, onDone: (T) -> Unit = { refresh() }) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                action().onSuccess { onDone(it) }.onFailure { if (it is CancellationException) throw it; error = it.message?.takeIf(String::isNotBlank) ?: failureText }
            } finally {
                busy = false
            }
        }
    }

    SpatialAmbientCanvas {
        FeaturePage(text("Calendar", "日历"), onBack = onBack, settingsStyle = true) {
            val current = state
            if (current == null) {
                Column(Modifier.fillMaxSize().padding(SpatialSpacing.md), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(if (loadFailed) text("Could not load calendar settings.", "无法加载日历设置。") else text("Loading…", "加载中…"), color = SpatialTheme.colors.textSecondary)
                    if (loadFailed) SpatialSecondaryButton(text("Retry", "重试"), onClick = { attempt++ })
                }
            } else LazyColumn(
                Modifier.fillMaxSize().padding(horizontal = SpatialSpacing.md),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(top = 12.dp, bottom = 28.dp),
            ) {
                item { SettingsSectionTitle(text("Read-only subscriptions", "只读订阅")) }
                item {
                    Text(
                        text("Subscribe from Apple Calendar, Google Calendar or Outlook. Changes made there do not come back.", "可在 Apple 日历、Google 日历或 Outlook 中订阅。在那里所做的修改不会回到 OutcomeGo。"),
                        style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary, modifier = Modifier.padding(horizontal = 8.dp),
                    )
                }
                item {
                    SettingsGroup {
                        current.subscriptions.forEachIndexed { index, subscription ->
                            if (index > 0) SettingsDivider()
                            CalendarEntryRow(
                                subscription.name, subscription.kinds.joinToString(", ") { calendarKindLabel(it, chinese) }, busy,
                                onRotate = { confirm = text("Rotate this subscription? The old address will stop working.", "要轮换此订阅吗？旧地址将停止工作。") to { run({ rotateSubscription(subscription.id) }) { secret = it.secret(); refresh() } } },
                                onRevoke = { confirm = text("Revoke this subscription?", "要撤销此订阅吗？") to { run({ revokeSubscription(subscription.id) }) } },
                                text = text,
                            )
                        }
                        if (current.subscriptions.isNotEmpty()) SettingsDivider()
                        SettingsActionRow(text("New subscription", "新建订阅"), text("The address is shown once", "地址只显示一次")) { error = null; creating = "subscription" }
                    }
                }
                current.syncAccounts?.let { accounts ->
                    item { SettingsSectionTitle(text("Sync accounts (CalDAV)", "同步账号（CalDAV）")) }
                    item {
                        Text(
                            text("Add OutcomeGo to a calendar app as a CalDAV account. With write-back on, changes made there come back.", "把 OutcomeGo 作为 CalDAV 账号添加到日历应用。开启回写后，在那里所做的修改会回到 OutcomeGo。"),
                            style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary, modifier = Modifier.padding(horizontal = 8.dp),
                        )
                    }
                    item {
                        SettingsGroup {
                            accounts.forEachIndexed { index, account ->
                                if (index > 0) SettingsDivider()
                                Column {
                                    CalendarEntryRow(
                                        account.name, account.kinds.joinToString(", ") { calendarKindLabel(it, chinese) }, busy,
                                        onRotate = { confirm = text("Rotate this account? The old password will stop working.", "要轮换此账号吗？旧密码将停止工作。") to { run({ rotateAccount(account.id) }) { secret = it.secret(); refresh() } } },
                                        onRevoke = { confirm = text("Revoke this account? Calendar apps using it will stop syncing.", "要撤销此账号吗？使用它的日历应用将停止同步。") to { run({ revokeAccount(account.id) }) } },
                                        text = text,
                                    )
                                    SettingsToggleRow(text("Allow changes from the calendar app", "允许日历应用修改"), "", account.writable) { writable ->
                                        run({ setAccountWritable(account.id, writable) })
                                    }
                                }
                            }
                            if (accounts.isNotEmpty()) SettingsDivider()
                            SettingsActionRow(text("New sync account", "新建同步账号"), text("Google Calendar cannot add CalDAV accounts", "Google 日历无法添加 CalDAV 账号")) { error = null; creating = "account" }
                        }
                    }
                }
                error?.let { item { Text(it, color = SpatialTheme.colors.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 8.dp)) } }
            }
        }
    }

    creating?.let { kind ->
        CalendarCreateSheet(
            account = kind == "account", busy = busy, error = error, text = text, chinese = chinese,
            onDismiss = { if (!busy) { creating = null; error = null } },
            onCreateSubscription = { input -> run({ createSubscription(input) }) { secret = it.secret(); creating = null; refresh() } },
            onCreateAccount = { input -> run({ createAccount(input) }) { secret = it.secret(); creating = null; refresh() } },
        )
    }
    secret?.let { shown -> CalendarSecretSheet(shown, text) { secret = null } }
    confirm?.let { (message, action) ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            containerColor = SpatialTheme.colors.glassOverlay,
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { confirm = null; action() }) { Text(text("Confirm", "确认"), color = SpatialTheme.colors.danger) } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(text("Cancel", "取消")) } },
        )
    }
}

@Composable
private fun CalendarEntryRow(
    name: String,
    detail: String,
    busy: Boolean,
    onRotate: () -> Unit,
    onRevoke: () -> Unit,
    text: (String, String) -> String,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(name, style = MaterialTheme.typography.bodyLarge, color = SpatialTheme.colors.textPrimary)
        if (detail.isNotBlank()) Text(detail, style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary)
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            TextButton(onClick = onRotate, enabled = !busy) { Text(text("Rotate", "轮换")) }
            TextButton(onClick = onRevoke, enabled = !busy) { Text(text("Revoke", "撤销"), color = SpatialTheme.colors.danger) }
        }
    }
}

@Composable
private fun CalendarCreateSheet(
    account: Boolean,
    busy: Boolean,
    error: String?,
    text: (String, String) -> String,
    chinese: Boolean,
    onDismiss: () -> Unit,
    onCreateSubscription: (NewCalendarSubscription) -> Unit,
    onCreateAccount: (NewCalendarSyncAccount) -> Unit,
) {
    val kindChoices = if (account) CALENDAR_SYNC_KINDS else CALENDAR_SUBSCRIPTION_KINDS
    var name by remember { mutableStateOf("") }
    var kinds by remember { mutableStateOf(kindChoices.toSet()) }
    var includeLinks by remember { mutableStateOf(false) }
    var includeTasks by remember { mutableStateOf(false) }
    var writable by remember { mutableStateOf(false) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = SpatialTheme.colors.glassOverlay,
        shape = RoundedCornerShape(topStart = SpatialRadii.xl, topEnd = SpatialRadii.xl),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 20.dp).imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(if (account) text("New sync account", "新建同步账号") else text("New subscription", "新建订阅"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            SpatialGlassTextField(value = name, onValueChange = { name = it }, label = text("Name", "名称"), modifier = Modifier.fillMaxWidth())
            kindChoices.forEach { kind ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = kind in kinds, onCheckedChange = { kinds = if (it) kinds + kind else kinds - kind })
                    Text(calendarKindLabel(kind, chinese))
                }
            }
            if (account) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(text("Also publish a task list", "同时发布任务列表"), Modifier.weight(1f))
                    Switch(checked = includeTasks, onCheckedChange = { includeTasks = it })
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(text("Allow changes from the calendar app", "允许日历应用修改"), Modifier.weight(1f))
                    Switch(checked = writable, onCheckedChange = { writable = it })
                }
                if (writable) Text(
                    text(
                        "The calendar app can move and rename your to-dos and upcoming work, move deadlines, create new to-dos, and delete or complete them. Bot tasks only move before they start. Repeating events and invitations are refused.",
                        "日历应用可以移动和重命名你的待办与即将执行的工作、调整截止日期、新建待办，以及删除或完成它们。机器人任务只能在开始前移动。重复事件和邀请会被拒绝。",
                    ),
                    style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary,
                )
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(text("Include OutcomeGo links", "包含 OutcomeGo 链接"), Modifier.weight(1f))
                    Switch(checked = includeLinks, onCheckedChange = { includeLinks = it })
                }
            }
            error?.let { Text(it, color = SpatialTheme.colors.danger, style = MaterialTheme.typography.bodySmall) }
            SpatialPrimaryButton(
                label = text("Create", "创建"), loading = busy, enabled = !busy && name.isNotBlank() && kinds.isNotEmpty(),
                onClick = {
                    val chosen = kindChoices.filter { it in kinds }
                    if (account) onCreateAccount(NewCalendarSyncAccount(name.trim(), chosen, includeTasks, writable))
                    else onCreateSubscription(NewCalendarSubscription(name.trim(), chosen, includeLinks))
                },
            )
        }
    }
}

@Composable
private fun CalendarSecretSheet(secret: CalendarSecret, text: (String, String) -> String, onDone: () -> Unit) {
    val context = LocalContext.current
    // The secret is on screen only here: keep it out of screenshots and the recents thumbnail until it is closed.
    DisposableEffect(Unit) {
        val window = context.findActivity()?.window
        window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
    val address = when (secret) {
        is CalendarSecret.Subscription -> secret.url
        is CalendarSecret.Account -> secret.serverUrl
    }
    val notices = (secret as? CalendarSecret.Account)?.let { calendarAddressNotices(it.serverUrl, it.insecure) }.orEmpty()
    ModalBottomSheet(
        onDismissRequest = onDone,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = SpatialTheme.colors.glassOverlay,
        shape = RoundedCornerShape(topStart = SpatialRadii.xl, topEnd = SpatialRadii.xl),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 20.dp).navigationBarsPadding().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(secret.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(
                if (secret is CalendarSecret.Account) text("Save these now. The password will not be shown again.", "请现在保存这些信息，密码之后不会再次显示。")
                else text("Save this address now. It will not be shown again.", "请现在保存此地址，之后不会再次显示。"),
                style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.textSecondary,
            )
            SecretField(text("Address", "地址"), address, sensitive = secret is CalendarSecret.Subscription, text = text)
            if (secret is CalendarSecret.Account) {
                SecretField(text("User", "用户名"), secret.username, sensitive = false, text = text)
                SecretField(text("Password", "密码"), secret.password, sensitive = true, text = text)
            }
            notices.forEach { notice ->
                Text(
                    when (notice) {
                        CalendarAddressNotice.Insecure -> text("This address uses plain http, so the password can be read on the network. Use https before adding it to a calendar app.", "此地址使用明文 http，密码可能在网络上被读取。添加到日历应用前请先改用 https。")
                        CalendarAddressNotice.LocalOnly -> text("This address only works on this device. Set the public address of the server to use it from a calendar app.", "此地址只能在本机使用。若要在日历应用中使用，请先设置服务器的公开地址。")
                    },
                    style = MaterialTheme.typography.bodySmall, color = SpatialTheme.colors.danger,
                )
            }
            SpatialSecondaryButton(
                text("Share address", "分享地址"),
                onClick = { context.shareText(secret.name, calendarShareText(secret.name, address, (secret as? CalendarSecret.Account)?.username)) },
            )
            SpatialPrimaryButton(text("Done", "完成"), onClick = onDone)
        }
    }
}

@Composable
private fun SecretField(label: String, value: String, sensitive: Boolean, text: (String, String) -> String) {
    val context = LocalContext.current
    var copied by remember(value) { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = SpatialTheme.colors.textTertiary)
            Text(value, style = MaterialTheme.typography.bodyMedium, color = SpatialTheme.colors.textPrimary)
        }
        TextButton(onClick = { context.copySecret(label, value, sensitive); copied = true }) { Text(if (copied) text("Copied", "已复制") else text("Copy", "复制")) }
    }
}
