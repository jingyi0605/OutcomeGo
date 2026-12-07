package com.outcomego.features

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.outcomego.android.ui.designsystem.GlassTier
import com.outcomego.android.ui.designsystem.SpatialAmbientCanvas
import com.outcomego.android.ui.designsystem.SpatialIconOrb
import com.outcomego.android.ui.designsystem.SpatialPrimaryButton
import com.outcomego.android.ui.designsystem.SpatialSpacing
import com.outcomego.android.ui.designsystem.SpatialTheme
import com.outcomego.platform.AndroidUpdateState
import com.outcomego.platform.BusyBot
import com.outcomego.platform.ServerUpdateCompatibility
import com.outcomego.platform.ServerUpdatePolicy
import com.outcomego.platform.ServerUpdateProgress
import com.outcomego.platform.ServerUpdateUiState
import com.outcomego.platform.serverHostLabel
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@Composable
fun UpdatesScreen(
    language: AppSettings.Language,
    server: String,
    androidVersion: String,
    androidUpdateState: AndroidUpdateState,
    androidUpdateChannel: String,
    serverUpdateState: ServerUpdateUiState,
    onCheckForAndroidUpdate: () -> Unit,
    onDownloadAndroidUpdate: () -> Unit,
    onInstallAndroidUpdate: () -> Unit,
    onRefreshServerUpdate: () -> Unit,
    onStartServerUpdate: () -> Unit,
    onStopBusyBot: (String) -> Unit,
    onSetUpdateChannel: (String) -> Unit,
    onBack: () -> Unit,
) {
    val useChinese = language == AppSettings.Language.Chinese
    val text: (String, String) -> String = { english, chinese -> if (useChinese) chinese else english }
    val haptic = LocalAppHaptics.current
    val clipboard = LocalClipboardManager.current

    var confirmingServerUpdate by remember { mutableStateOf(false) }
    var confirmStopBot by remember { mutableStateOf<BusyBot?>(null) }
    var stagesExpanded by remember { mutableStateOf(false) }
    var aboutExpanded by remember { mutableStateOf(false) }
    var copiedCommand by remember { mutableStateOf(false) }

    LaunchedEffect(copiedCommand) {
        if (copiedCommand) {
            delay(2_000)
            copiedCommand = false
        }
    }

    // Poll server update status while this screen is active (2s during active/pending updates, 60s when idle).
    val fastPoll = serverUpdateState.updating ||
        serverUpdateState.reconnecting ||
        serverUpdateState.policy.targetVersion != null ||
        serverUpdateState.release == null
    LaunchedEffect(server, fastPoll) {
        if (server.isBlank()) return@LaunchedEffect
        val intervalMs = if (fastPoll) 2_000L else 60_000L
        while (isActive) {
            onRefreshServerUpdate()
            delay(intervalMs)
        }
    }

    val refreshAll: () -> Unit = {
        haptic.play(HapticEffect.Light)
        onCheckForAndroidUpdate()
        if (server.isNotBlank()) onRefreshServerUpdate()
    }
    val checkingAny = androidUpdateState is AndroidUpdateState.Checking || serverUpdateState.checking
    val effectiveChannel = serverUpdateState.updateChannel ?: androidUpdateChannel

    SpatialAmbientCanvas {
        Column(Modifier.fillMaxSize()) {
            SettingsHeader(
                title = text("Updates", "更新"),
                subtitle = text("App and server versions", "应用与服务端版本"),
                backLabel = text("Back", "返回"),
                onBack = onBack,
                trailing = {
                    if (!serverUpdateState.updating) {
                        SpatialIconOrb(
                            icon = Icons.Default.Refresh,
                            contentDescription = text("Check for updates", "检查更新"),
                            onClick = refreshAll,
                            enabled = !checkingAny,
                            size = 42.dp,
                            tier = GlassTier.Subtle,
                        )
                    }
                },
            )

            LazyColumn(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = SpatialSpacing.md),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                contentPadding = PaddingValues(top = 8.dp, bottom = 32.dp),
            ) {
                item { SettingsSectionTitle(text("Android app", "Android 应用")) }
                item {
                    SettingsGroup {
                        SettingsRow(
                            title = text("Current version", "当前版本"),
                            description = text("Installed OutcomeGo Android app", "当前已安装的 OutcomeGo Android 应用"),
                            inline = true,
                        ) {
                            Text(
                                text = androidVersion.ifBlank { "—" },
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                                fontFamily = FontFamily.Monospace,
                                color = SpatialTheme.colors.textSecondary,
                            )
                        }
                        SettingsDivider()
                        AndroidUpdateRow(
                            state = androidUpdateState,
                            text = text,
                            onCheck = onCheckForAndroidUpdate,
                            onDownload = onDownloadAndroidUpdate,
                            onInstall = onInstallAndroidUpdate,
                        )
                    }
                }

                if (server.isNotBlank()) {
                    item { SettingsSectionTitle(text("Connected server", "已连接服务端")) }
                    item {
                        ServerUpdateCard(
                            server = server,
                            androidVersion = androidVersion,
                            state = serverUpdateState,
                            useChinese = useChinese,
                            text = text,
                            stagesExpanded = stagesExpanded,
                            onToggleStages = { stagesExpanded = !stagesExpanded },
                            copiedCommand = copiedCommand,
                            onCopyCommand = { command ->
                                clipboard.setText(AnnotatedString(command))
                                haptic.play(HapticEffect.Selection)
                                copiedCommand = true
                            },
                            onRequestUpdate = { confirmingServerUpdate = true },
                            onRequestStopBot = { confirmStopBot = it },
                            onRetry = onRefreshServerUpdate,
                        )
                    }

                    serverUpdateState.errorMessage?.let { failure ->
                        item {
                            SettingsGroup {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 18.dp, vertical = 14.dp),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.ErrorOutline,
                                        contentDescription = null,
                                        tint = SpatialTheme.colors.danger,
                                        modifier = Modifier.size(20.dp),
                                    )
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(
                                            text("Server update issue", "服务端更新异常"),
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            color = SpatialTheme.colors.danger,
                                        )
                                        Text(
                                            failure,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = SpatialTheme.colors.textSecondary,
                                        )
                                    }
                                    TextButton(onClick = onRefreshServerUpdate) {
                                        Text(text("Retry", "重试"))
                                    }
                                }
                            }
                        }
                    }
                }

                item { SettingsSectionTitle(text("Update channel", "更新通道")) }
                item {
                    SettingsGroup {
                        UpdateChannelRow(
                            channel = effectiveChannel,
                            enabled = !serverUpdateState.updating && !serverUpdateState.channelSaving,
                            onSetChannel = { channel ->
                                haptic.play(HapticEffect.Selection)
                                onSetUpdateChannel(channel)
                            },
                            text = text,
                        )
                        if (server.isNotBlank()) {
                            SettingsDivider()
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .clickable { aboutExpanded = !aboutExpanded }
                                    .padding(horizontal = 18.dp, vertical = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text("About server updates", "关于服务端更新"),
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = SpatialTheme.colors.textPrimary,
                                    )
                                    Icon(
                                        imageVector = if (aboutExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                        contentDescription = null,
                                        tint = SpatialTheme.colors.textTertiary,
                                    )
                                }
                                AnimatedVisibility(visible = aboutExpanded) {
                                    Text(
                                        text(
                                            "Your server and bot computer update together. Files, installed software and browser sign-ins stay in place. Open browser tabs close during the restart.",
                                            "服务端与云端电脑将同步更新。文件、已安装软件和浏览器登录状态均会保留，重启期间打开的浏览器标签页会关闭。",
                                        ),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = SpatialTheme.colors.textSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmingServerUpdate) {
        val target = serverUpdateState.policy.targetVersion ?: androidVersion
        val host = serverUpdateState.host.ifBlank { serverHostLabel(server) }
        AlertDialog(
            onDismissRequest = { confirmingServerUpdate = false },
            containerColor = SpatialTheme.colors.glassOverlay,
            title = { Text(text("Update your server?", "确认更新服务端？")) },
            text = {
                Text(
                    text(
                        "Install $target on $host? Your server and bot computer will restart briefly. Your files and sign-ins stay in place.",
                        "将 $host 更新至 $target？服务端和云端电脑将短暂重启，你的文件和登录状态将保持不变。",
                    ),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingServerUpdate = false
                        haptic.play(HapticEffect.Medium)
                        onStartServerUpdate()
                    },
                ) {
                    Text(text("Update server", "更新服务端"))
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmingServerUpdate = false }) {
                    Text(text("Not now", "暂不"))
                }
            },
        )
    }

    confirmStopBot?.let { bot ->
        AlertDialog(
            onDismissRequest = { confirmStopBot = null },
            containerColor = SpatialTheme.colors.glassOverlay,
            title = { Text(text("Stop ${bot.name}?", "停止 ${bot.name}？")) },
            text = {
                Text(
                    text(
                        "Stopping ${bot.name} cancels its current work so the server update can start.",
                        "停止 ${bot.name} 将中断其当前任务，以便开始更新服务端。",
                    ),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmStopBot = null
                        haptic.play(HapticEffect.Medium)
                        onStopBusyBot(bot.botId)
                    },
                ) {
                    Text(text("Stop", "停止"), color = SpatialTheme.colors.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmStopBot = null }) {
                    Text(text("Cancel", "取消"))
                }
            },
        )
    }
}

@Composable
private fun ServerUpdateCard(
    server: String,
    androidVersion: String,
    state: ServerUpdateUiState,
    useChinese: Boolean,
    text: (String, String) -> String,
    stagesExpanded: Boolean,
    onToggleStages: () -> Unit,
    copiedCommand: Boolean,
    onCopyCommand: (String) -> Unit,
    onRequestUpdate: () -> Unit,
    onRequestStopBot: (BusyBot) -> Unit,
    onRetry: () -> Unit,
) {
    val host = state.host.ifBlank { serverHostLabel(server) }
    val currentVersion = state.release?.releaseVersion?.takeIf(String::isNotBlank) ?: "—"
    val targetVersion = state.targetVersion
    val showTargetArrow = state.updating || targetVersion != null

    SettingsGroup {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text("OutcomeGo server", "OutcomeGo 服务端"),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = SpatialTheme.colors.textPrimary,
            )
            Text(
                host,
                style = MaterialTheme.typography.bodySmall,
                color = SpatialTheme.colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        SettingsDivider()

        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                if (state.reconnecting) text("Last known version", "最后已知版本") else text("Version", "版本"),
                style = MaterialTheme.typography.bodyLarge,
                color = SpatialTheme.colors.textPrimary,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    currentVersion,
                    style = MaterialTheme.typography.bodyMedium,
                    fontFamily = FontFamily.Monospace,
                    color = SpatialTheme.colors.textSecondary,
                )
                if (showTargetArrow && !targetVersion.isNullOrBlank()) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                        contentDescription = null,
                        tint = SpatialTheme.colors.textTertiary,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        targetVersion,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        fontFamily = FontFamily.Monospace,
                        color = SpatialTheme.colors.accent,
                    )
                }
            }
        }

        SettingsDivider()

        when {
            state.loading -> {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text(
                        text("Checking your server…", "正在检查服务端版本…"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = SpatialTheme.colors.textSecondary,
                    )
                }
            }
            state.updating -> {
                ServerUpdateProgressSection(
                    state = state,
                    useChinese = useChinese,
                    text = text,
                    stagesExpanded = stagesExpanded,
                    onToggleStages = onToggleStages,
                )
            }
            else -> {
                ServerUpdateActionsSection(
                    state = state,
                    androidVersion = androidVersion,
                    useChinese = useChinese,
                    text = text,
                    copiedCommand = copiedCommand,
                    onCopyCommand = onCopyCommand,
                    onRequestUpdate = onRequestUpdate,
                    onRequestStopBot = onRequestStopBot,
                    onRetry = onRetry,
                )
            }
        }
    }
}

@Composable
private fun ServerUpdateActionsSection(
    state: ServerUpdateUiState,
    androidVersion: String,
    useChinese: Boolean,
    text: (String, String) -> String,
    copiedCommand: Boolean,
    onCopyCommand: (String) -> Unit,
    onRequestUpdate: () -> Unit,
    onRequestStopBot: (BusyBot) -> Unit,
    onRetry: () -> Unit,
) {
    val policy = state.policy
    val target = policy.targetVersion

    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (state.healthy) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.CheckCircle,
                    contentDescription = null,
                    tint = SpatialTheme.colors.success,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text("You're up to date", "服务端已是最新版本"),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = SpatialTheme.colors.success,
                )
            }
        }

        val statusCopy = when (policy.compatibility) {
            ServerUpdateCompatibility.Unknown -> text(
                "Could not verify the server version. Check for updates again.",
                "无法验证服务端版本，请重新检查更新。",
            )
            ServerUpdateCompatibility.ClientRequired -> text(
                "Update the Android app first to match this server.",
                "请先更新 Android 应用以匹配此服务端版本。",
            )
            ServerUpdateCompatibility.ServerRequired -> text(
                "Update the server to support this Android app.",
                "需要更新服务端以兼容当前 Android 应用。",
            )
            ServerUpdateCompatibility.Recommended -> if (target == null) {
                text(
                    "This server is newer than the installed Android app.",
                    "当前服务端版本高于已安装的 Android 应用。",
                )
            } else {
                text(
                    "Your server and bot computer will restart briefly.",
                    "服务端和云端电脑将短暂重启，文件和登录状态保持不变。",
                )
            }
            ServerUpdateCompatibility.Compatible -> text(
                "Your server matches Android app $androidVersion.",
                "服务端版本与当前 Android 应用 ($androidVersion) 一致。",
            )
        }
        val statusColor = when (policy.compatibility) {
            ServerUpdateCompatibility.ServerRequired,
            ServerUpdateCompatibility.ClientRequired,
            -> SpatialTheme.colors.warning
            else -> SpatialTheme.colors.textSecondary
        }
        Text(
            statusCopy,
            style = MaterialTheme.typography.bodySmall,
            color = statusColor,
        )

        if (target != null) {
            if (state.busyBots.isNotEmpty()) {
                val names = state.busyBots.joinToString(if (useChinese) "、" else ", ") { it.name }
                Row(
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Default.Schedule,
                        contentDescription = null,
                        tint = SpatialTheme.colors.warning,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text(
                            "Waiting for $names. The update is available when every bot is done.",
                            "正在等待 $names 完成当前任务，所有 Bot 空闲后即可更新。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = SpatialTheme.colors.textSecondary,
                    )
                }
                val firstBusy = state.busyBots.first()
                OutlinedButton(
                    onClick = { onRequestStopBot(firstBusy) },
                    enabled = state.stoppingBotId == null,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        if (state.stoppingBotId == firstBusy.botId) {
                            text("Stopping ${firstBusy.name}…", "正在停止 ${firstBusy.name}…")
                        } else {
                            text("Stop ${firstBusy.name}", "停止 ${firstBusy.name}")
                        },
                    )
                }
            }

            if (state.update?.updaterAvailable == true) {
                SpatialPrimaryButton(
                    label = text("Update to $target", "更新到 $target"),
                    onClick = onRequestUpdate,
                    enabled = state.canUpdate,
                    loading = state.starting,
                )
            } else {
                val command = ServerUpdatePolicy.manualCommand(target)
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(SpatialTheme.colors.glassSubtle)
                        .border(0.75.dp, SpatialTheme.colors.hairline, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text(
                            "Server updater is not running. Run this command once on the server:",
                            "服务端更新代理未运行，请在服务端执行一次以下命令：",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = SpatialTheme.colors.textSecondary,
                    )
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            command,
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = SpatialTheme.colors.textPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { onCopyCommand(command) }) {
                            Icon(
                                imageVector = Icons.Default.ContentCopy,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(if (copiedCommand) text("Copied", "已复制") else text("Copy", "复制"))
                        }
                    }
                }
            }
        } else if (policy.compatibility == ServerUpdateCompatibility.Unknown) {
            SpatialPrimaryButton(
                label = text("Check again", "重新检查"),
                onClick = onRetry,
                enabled = !state.checking,
                loading = state.checking,
            )
        }
    }
}

@Composable
private fun ServerUpdateProgressSection(
    state: ServerUpdateUiState,
    useChinese: Boolean,
    text: (String, String) -> String,
    stagesExpanded: Boolean,
    onToggleStages: () -> Unit,
) {
    val progress = ServerUpdateProgress.from(
        phase = if (state.starting) "checking" else state.update?.phase,
        message = state.update?.message,
    )
    var nowMillis by remember(state.startedAtMillis) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(state.startedAtMillis, state.updating) {
        if (!state.updating || state.startedAtMillis == null) return@LaunchedEffect
        while (isActive) {
            nowMillis = System.currentTimeMillis()
            delay(1_000)
        }
    }

    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
            Text(
                if (state.reconnecting) text("Reconnecting to the server…", "正在重新连接服务端…")
                else progress.title(useChinese),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = SpatialTheme.colors.textPrimary,
            )
        }

        if (state.reconnecting) {
            Text(
                text("Last seen: ${progress.title(false)}", "上次进度：${progress.title(true)}"),
                style = MaterialTheme.typography.bodySmall,
                color = SpatialTheme.colors.textSecondary,
            )
        } else if (!state.update?.message.isNullOrBlank()) {
            Text(
                state.update?.message.orEmpty(),
                style = MaterialTheme.typography.bodySmall,
                color = SpatialTheme.colors.textSecondary,
            )
        }

        if (progress.rollingBack) {
            Text(
                text("Recovering safely", "正在安全恢复"),
                style = MaterialTheme.typography.bodySmall,
                color = SpatialTheme.colors.warning,
                fontWeight = FontWeight.Medium,
            )
        }

        val step = progress.step
        if (step != null) {
            val clamped = step.coerceIn(0, 5)
            LinearProgressIndicator(
                progress = { clamped / 5f },
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(CircleShape),
            )
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text("Step ${(clamped + 1).coerceAtMost(5)} of 5", "第 ${(clamped + 1).coerceAtMost(5)} / 5 步"),
                    style = MaterialTheme.typography.labelSmall,
                    color = SpatialTheme.colors.textSecondary,
                )
                state.startedAtMillis?.let { started ->
                    val elapsedSeconds = ((nowMillis - started) / 1_000L).coerceAtLeast(0L)
                    val minutes = elapsedSeconds / 60L
                    val seconds = elapsedSeconds % 60L
                    Text(
                        String.format(Locale.US, "%d:%02d", minutes, seconds),
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = SpatialTheme.colors.textSecondary,
                    )
                }
            }

            if (!progress.rollingBack) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onToggleStages)
                        .padding(top = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text("Update stages", "更新阶段详情"),
                        style = MaterialTheme.typography.bodySmall,
                        color = SpatialTheme.colors.textSecondary,
                    )
                    Icon(
                        imageVector = if (stagesExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                        contentDescription = null,
                        tint = SpatialTheme.colors.textTertiary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                AnimatedVisibility(visible = stagesExpanded) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        ServerUpdateProgress.steps(useChinese).forEachIndexed { index, stageTitle ->
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                when {
                                    index < step -> Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = null,
                                        tint = SpatialTheme.colors.success,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    index == step -> CircularProgressIndicator(
                                        modifier = Modifier.size(16.dp),
                                        strokeWidth = 2.dp,
                                    )
                                    else -> Icon(
                                        imageVector = Icons.Outlined.RadioButtonUnchecked,
                                        contentDescription = null,
                                        tint = SpatialTheme.colors.textTertiary,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                                Text(
                                    stageTitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (index <= step) SpatialTheme.colors.textPrimary else SpatialTheme.colors.textTertiary,
                                    modifier = Modifier.weight(1f),
                                )
                                if (index < step) {
                                    Text(
                                        text("Done", "已完成"),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = SpatialTheme.colors.textSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        Text(
            when {
                state.reconnecting -> text(
                    "Your server is restarting. We'll reconnect automatically.",
                    "服务端正在重启，完成后将自动重新连接。",
                )
                state.update?.safeToCloseDesktop == true -> text(
                    "You can leave this screen. The update will keep going.",
                    "你可以离开此页面，更新将在后台继续执行。",
                )
                else -> text(
                    "Keep this screen open while the update starts.",
                    "更新启动中，请稍候。",
                )
            },
            style = MaterialTheme.typography.bodySmall,
            color = SpatialTheme.colors.textTertiary,
        )
    }
}

@Composable
internal fun AndroidUpdateRow(
    state: AndroidUpdateState,
    text: (String, String) -> String,
    onCheck: () -> Unit,
    onDownload: () -> Unit,
    onInstall: () -> Unit,
) {
    val (title, description, action, enabled, onClick) = when (state) {
        AndroidUpdateState.Idle -> UpdateRowContent(
            text("Android updates", "应用更新"),
            text("Check GitHub for a signed update.", "检查 GitHub 上是否有已签名更新。"),
            text("Check for updates", "检查更新"),
            true,
            onCheck,
        )
        AndroidUpdateState.Checking -> UpdateRowContent(
            text("Checking for updates", "正在检查更新"),
            text("Verifying the signed GitHub release manifest.", "正在验证 GitHub 已签名发布清单。"),
            text("Checking…", "检查中…"),
            false,
            {},
        )
        is AndroidUpdateState.Available -> UpdateRowContent(
            text("Update available", "有可用更新"),
            text("OutcomeGo ${state.manifest.version} is ready to download.", "OutcomeGo ${state.manifest.version} 已准备下载。"),
            text("Download", "下载"),
            true,
            onDownload,
        )
        is AndroidUpdateState.Downloading -> UpdateRowContent(
            text("Downloading update", "正在下载更新"),
            text("The APK is verified before it can be installed.", "APK 会在安装前完成验证。"),
            state.progress?.let { "$it%" } ?: text("Downloading…", "下载中…"),
            false,
            {},
        )
        is AndroidUpdateState.Ready -> UpdateRowContent(
            text("Update ready", "更新已准备好"),
            text("Install OutcomeGo ${state.manifest.version}.", "安装 OutcomeGo ${state.manifest.version}。"),
            text("Install", "安装"),
            true,
            onInstall,
        )
        is AndroidUpdateState.NeedsInstallPermission -> UpdateRowContent(
            text("Allow APK installs", "允许安装 APK"),
            text("Allow installs from OutcomeGo, then tap Install again.", "允许 OutcomeGo 安装应用，然后再次点击安装。"),
            text("Allow installs", "允许安装"),
            true,
            onInstall,
        )
        is AndroidUpdateState.Installing -> UpdateRowContent(
            text("Installing update", "正在安装更新"),
            text("Android will finish the installation in its system installer.", "Android 将在系统安装器中完成安装。"),
            text("Installing…", "安装中…"),
            false,
            {},
        )
        is AndroidUpdateState.UpToDate -> UpdateRowContent(
            text("You're up to date", "已是最新版本"),
            text("Installed version ${state.currentVersion}.", "当前版本 ${state.currentVersion}。"),
            text("Check again", "再次检查"),
            true,
            onCheck,
        )
        AndroidUpdateState.NoRelease -> UpdateRowContent(
            text("No release available", "暂无可用版本"),
            text("No Android release is available for this channel yet.", "此通道暂未发布 Android 版本。"),
            text("Check again", "再次检查"),
            true,
            onCheck,
        )
        is AndroidUpdateState.Error -> UpdateRowContent(
            text("Update check failed", "更新检查失败"),
            state.message,
            text("Retry", "重试"),
            true,
            onCheck,
        )
    }

    SettingsRow(title, description, inline = false) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
            if (state is AndroidUpdateState.Downloading) {
                LinearProgressIndicator(
                    progress = { (state.progress ?: 0) / 100f },
                    modifier = Modifier.fillMaxWidth().clip(CircleShape),
                )
                Spacer(Modifier.height(8.dp))
            }
            SpatialPrimaryButton(
                label = action,
                onClick = onClick,
                enabled = enabled,
                loading = state is AndroidUpdateState.Checking || state is AndroidUpdateState.Installing,
            )
        }
    }
}

private data class UpdateRowContent(
    val title: String,
    val description: String,
    val action: String,
    val enabled: Boolean,
    val onClick: () -> Unit,
)

@Composable
internal fun UpdateChannelRow(
    channel: String,
    enabled: Boolean = true,
    onSetChannel: (String) -> Unit,
    text: (String, String) -> String,
) {
    val isBeta = channel == "beta"
    SettingsRow(
        title = text("Update channel", "更新通道"),
        description = if (isBeta)
            text("Receive beta pre-releases and stable updates for app and server.", "应用与服务端均接收 Beta 预发布版和稳定更新。")
        else
            text("Only receive stable releases for app and server.", "应用与服务端仅接收稳定版更新。"),
        inline = true,
    ) {
        Row(
            Modifier
                .background(
                    MaterialTheme.colorScheme.surfaceVariant,
                    RoundedCornerShape(8.dp),
                )
                .padding(2.dp),
            horizontalArrangement = Arrangement.spacedBy(0.dp),
        ) {
            listOf("stable" to text("Stable", "稳定版"), "beta" to text("Beta", "开发版")).forEach { (ch, label) ->
                val selected = channel == ch
                Box(
                    Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(
                            if (selected) MaterialTheme.colorScheme.surface
                            else Color.Transparent,
                        )
                        .clickable(enabled = enabled) { if (!selected) onSetChannel(ch) }
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        fontSize = 12.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        color = when {
                            !enabled -> SpatialTheme.colors.textTertiary
                            selected -> SpatialTheme.colors.textPrimary
                            else -> SpatialTheme.colors.textSecondary
                        },
                    )
                }
            }
        }
    }
}
