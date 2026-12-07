package com.outcomego.platform

import com.outcomego.android.data.readTimeoutMillis
import com.outcomego.features.FeatureGateway
import com.outcomego.features.UnsupportedFeatureGateway
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerUpdatesTest {
    @Test
    fun versionParsingAndSemVerOrderingMatchContract() {
        val beta9 = OutcomeGoVersion.parse("v0.1.0-beta.9")!!
        val beta10 = OutcomeGoVersion.parse("0.1.0-beta.10+build.42")!!
        val stable = OutcomeGoVersion.parse("0.1.0")!!
        val nextPatch = OutcomeGoVersion.parse("0.1.1")!!

        assertEquals("0.1.0-beta.9", beta9.normalized)
        assertEquals("0.1.0-beta.10", beta10.normalized)
        assertTrue(beta9 < beta10)
        assertTrue(beta10 < stable)
        assertTrue(stable < nextPatch)

        assertNull(OutcomeGoVersion.parse(""))
        assertNull(OutcomeGoVersion.parse("1.2"))
        assertNull(OutcomeGoVersion.parse("01.2.3"))
        assertNull(OutcomeGoVersion.parse("1.2.3; rm -rf /"))
    }

    @Test
    fun compatibilityPolicyEvaluatesUpgradeAndRequiredStates() {
        val equal = ServerUpdatePolicy.evaluate(
            clientVersion = "0.2.3",
            release = ServerRelease(releaseVersion = "0.2.3", apiProtocolVersion = OUTCOMEGO_API_PROTOCOL_VERSION),
        )
        assertEquals(ServerUpdateCompatibility.Compatible, equal.compatibility)
        assertNull(equal.targetVersion)

        val olderServer = ServerUpdatePolicy.evaluate(
            clientVersion = "0.2.5",
            release = ServerRelease(releaseVersion = "0.2.3", apiProtocolVersion = OUTCOMEGO_API_PROTOCOL_VERSION),
        )
        assertEquals(ServerUpdateCompatibility.Recommended, olderServer.compatibility)
        assertEquals("0.2.5", olderServer.targetVersion)

        val newerServer = ServerUpdatePolicy.evaluate(
            clientVersion = "0.2.3",
            release = ServerRelease(releaseVersion = "0.2.5", apiProtocolVersion = OUTCOMEGO_API_PROTOCOL_VERSION),
        )
        assertEquals(ServerUpdateCompatibility.Recommended, newerServer.compatibility)
        assertNull(newerServer.targetVersion)

        val serverRequired = ServerUpdatePolicy.evaluate(
            clientVersion = "0.3.0",
            release = ServerRelease(releaseVersion = "0.2.9", apiProtocolVersion = OUTCOMEGO_API_PROTOCOL_VERSION),
        )
        assertEquals(ServerUpdateCompatibility.ServerRequired, serverRequired.compatibility)
        assertEquals("0.3.0", serverRequired.targetVersion)

        val clientRequired = ServerUpdatePolicy.evaluate(
            clientVersion = "0.2.0",
            release = ServerRelease(releaseVersion = "0.3.0", apiProtocolVersion = OUTCOMEGO_API_PROTOCOL_VERSION + 1),
        )
        assertEquals(ServerUpdateCompatibility.ClientRequired, clientRequired.compatibility)
        assertNull(clientRequired.targetVersion)

        val unknown = ServerUpdatePolicy.evaluate(clientVersion = "0.2.0", release = null)
        assertEquals(ServerUpdateCompatibility.Unknown, unknown.compatibility)
        assertNull(unknown.targetVersion)
    }

    @Test
    fun manualCommandIncludesPrereleaseFlagOnlyForPrereleases() {
        assertEquals("outcomego update --version 0.2.5", ServerUpdatePolicy.manualCommand("v0.2.5"))
        assertEquals(
            "outcomego update --version 0.2.5-beta.2 --allow-prerelease",
            ServerUpdatePolicy.manualCommand("0.2.5-beta.2"),
        )
        assertEquals("outcomego update", ServerUpdatePolicy.manualCommand("invalid"))
    }

    @Test
    fun serverUpdateProgressMapsHostMilestones() {
        assertEquals(0, ServerUpdateProgress.from("queued").step)
        assertEquals(0, ServerUpdateProgress.from("updating-cli", "Downloading and verifying OutcomeGo 0.2.5 command-line tools").step)
        assertEquals(1, ServerUpdateProgress.from("pulling").step)
        assertEquals(2, ServerUpdateProgress.from("backing-up").step)
        assertEquals(3, ServerUpdateProgress.from("restarting").step)
        assertEquals(4, ServerUpdateProgress.from("verifying").step)
        assertEquals(4, ServerUpdateProgress.from("updating-cli", "Installing CLI").step)
        assertEquals(5, ServerUpdateProgress.from("complete").step)
        val rollback = ServerUpdateProgress.from("rolling-back")
        assertNull(rollback.step)
        assertTrue(rollback.rollingBack)
    }

    @Test
    fun hostLabelFormatsUrlsAndSystemUpdateEndpointsUseShortReadTimeout() {
        assertEquals("team.example.com", serverHostLabel("https://team.example.com/"))
        assertEquals("10.0.0.5:3000", serverHostLabel("http://10.0.0.5:3000"))
        assertEquals(8_000, readTimeoutMillis("/api/v0/system/version"))
        assertEquals(8_000, readTimeoutMillis("/api/v0/system/update"))
        assertEquals(8_000, readTimeoutMillis("/api/v0/system/busy-bots"))
        assertEquals(35_000, readTimeoutMillis("/api/v0/channels"))
    }

    @Test
    fun updateIndicatorAggregatesAppAndServerStates() {
        val manifest = AndroidUpdateManifest(
            version = "0.2.6",
            versionCode = 2006,
            applicationId = "com.outcomego.android",
            apkUrl = "https://github.com/jingyi0605/OutcomeGo/releases/download/v0.2.6/OutcomeGo.apk",
            sizeBytes = 1024,
            sha256 = "a".repeat(64),
            certificateSha256 = "b".repeat(64),
            signatureBase64 = "sig",
        )
        val idleServer = ServerUpdateUiState(
            server = "https://team.example.com",
            clientVersion = "0.2.5",
            release = ServerRelease("0.2.5", OUTCOMEGO_API_PROTOCOL_VERSION),
        )
        val none = computeUpdateIndicator(AndroidUpdateState.UpToDate("0.2.5"), idleServer)
        assertFalse(none.hasAnyUpdate)

        val appOnly = computeUpdateIndicator(AndroidUpdateState.Available(manifest), idleServer)
        assertTrue(appOnly.hasAnyUpdate)
        assertTrue(appOnly.hasAppUpdate)
        assertFalse(appOnly.hasServerUpdate)
        assertEquals("应用有新版本", appOnly.tipLabel(useChinese = true))

        val appReady = computeUpdateIndicator(AndroidUpdateState.Ready(manifest, File("/tmp/app.apk")), idleServer)
        assertTrue(appReady.isAppReadyToInstall)
        assertNotEquals(appOnly.tipKey, appReady.tipKey)

        val serverOlder = idleServer.copy(release = ServerRelease("0.2.4", OUTCOMEGO_API_PROTOCOL_VERSION))
        val serverOnly = computeUpdateIndicator(AndroidUpdateState.UpToDate("0.2.5"), serverOlder)
        assertTrue(serverOnly.hasAnyUpdate)
        assertFalse(serverOnly.hasAppUpdate)
        assertTrue(serverOnly.hasServerUpdate)
        assertEquals("0.2.5", serverOnly.serverTargetVersion)
        assertEquals("服务端可更新", serverOnly.tipLabel(useChinese = true))

        val both = computeUpdateIndicator(AndroidUpdateState.Available(manifest), serverOlder)
        assertTrue(both.hasAppUpdate && both.hasServerUpdate)
        assertEquals("应用与服务端有更新", both.tipLabel(useChinese = true))
    }

    @Test
    fun controllerRefreshesBlocksBusyBotsStopsAndStartsUpdateWithPersistence() = runBlocking {
        var now = 1_000L
        val store = InMemorySnapshotStore()
        val gateway = FakeServerUpdateGateway(
            release = Result.success(ServerRelease("0.2.4", OUTCOMEGO_API_PROTOCOL_VERSION, updateChannel = "stable")),
            updateStatus = Result.success(ServerUpdateStatus(updaterAvailable = true, status = "idle")),
            busyBots = Result.success(listOf(BusyBot("bot-1", "Writer", listOf("run-1")))),
        )
        val controller = ServerUpdateController(
            clientVersionProvider = { "0.2.5" },
            cache = store,
            clock = { now },
        )

        controller.refresh(gateway, "https://team.example.com")
        val afterRefresh = controller.state.value
        assertEquals("0.2.5", afterRefresh.targetVersion)
        assertFalse(afterRefresh.canUpdate)
        assertEquals(1, afterRefresh.busyBots.size)

        // Attempt to start while a bot is busy must not call POST /system/update.
        controller.startUpdate(gateway, "https://team.example.com")
        assertTrue(gateway.startedTargets.isEmpty())

        // Stop the busy bot and refresh busy bots list to empty.
        gateway.busyBots = Result.success(emptyList())
        controller.stopBusyBot(gateway, "https://team.example.com", "bot-1")
        assertEquals(listOf("bot-1"), gateway.stoppedBots)
        assertTrue(controller.state.value.canUpdate)

        // Start update succeeds and caches an active snapshot.
        now = 2_000L
        gateway.startResult = Result.success(
            ServerUpdateStatus(
                updaterAvailable = true,
                status = "updating",
                targetVersion = "0.2.5",
                jobId = "job-1",
                phase = "queued",
                safeToCloseDesktop = false,
            ),
        )
        controller.startUpdate(gateway, "https://team.example.com")
        assertEquals(listOf("0.2.5"), gateway.startedTargets)
        assertTrue(controller.state.value.updating)
        assertEquals(2_000L, controller.state.value.startedAtMillis)
        assertTrue(store.saved["https://team.example.com"]?.update?.updating == true)

        // Simulate server restart: /system/version fails while /system/update reports updated -> keep reconnecting.
        now = 5_000L
        gateway.release = Result.failure(IllegalStateException("connection refused"))
        gateway.updateStatus = Result.success(ServerUpdateStatus(updaterAvailable = true, status = "updated", targetVersion = "0.2.5", jobId = "job-1"))
        controller.refresh(gateway, "https://team.example.com")
        assertTrue(controller.state.value.updating)
        assertTrue(controller.state.value.reconnecting)

        // Once the restarted server responds on /system/version, update completes and cache clears.
        now = 8_000L
        gateway.release = Result.success(ServerRelease("0.2.5", OUTCOMEGO_API_PROTOCOL_VERSION, updateChannel = "stable"))
        controller.refresh(gateway, "https://team.example.com")
        assertFalse(controller.state.value.updating)
        assertFalse(controller.state.value.reconnecting)
        assertTrue(controller.state.value.healthy)
        assertNull(store.saved["https://team.example.com"])
    }

    @Test
    fun controllerRestoresCachedSnapshotAndUpdatesChannel() = runBlocking {
        val store = InMemorySnapshotStore()
        store.save(
            "https://team.example.com",
            ServerUpdateSnapshot(
                release = ServerRelease("0.2.4", OUTCOMEGO_API_PROTOCOL_VERSION, updateChannel = "stable"),
                update = ServerUpdateStatus(updaterAvailable = true, status = "updating", targetVersion = "0.2.5", phase = "restarting"),
                observedAtMillis = 10_000L,
                startedAtMillis = 9_000L,
            ),
        )
        val controller = ServerUpdateController(
            clientVersionProvider = { "0.2.5" },
            cache = store,
            clock = { 12_000L },
        )
        controller.bindServer("https://team.example.com")
        assertTrue(controller.state.value.updating)
        assertTrue(controller.state.value.reconnecting)

        val gateway = FakeServerUpdateGateway(
            release = Result.success(ServerRelease("0.2.5", OUTCOMEGO_API_PROTOCOL_VERSION, updateChannel = "stable")),
            updateStatus = Result.success(ServerUpdateStatus(updaterAvailable = true, status = "idle")),
            channelResult = Result.success("beta"),
        )
        controller.refresh(gateway, "https://team.example.com")
        controller.setChannel(gateway, "https://team.example.com", "beta")
        assertEquals("beta", controller.state.value.updateChannel)
        assertNull(controller.state.value.actionFailure)

        gateway.channelResult = Result.failure(IllegalStateException("channel rejected"))
        controller.setChannel(gateway, "https://team.example.com", "stable")
        assertEquals("channel rejected", controller.state.value.actionFailure)
    }

    private class InMemorySnapshotStore : ServerUpdateSnapshotStore {
        val saved = mutableMapOf<String, ServerUpdateSnapshot>()

        override fun load(server: String, nowMillis: Long): ServerUpdateSnapshot? = saved[server]

        override fun save(server: String, snapshot: ServerUpdateSnapshot?) {
            if (snapshot == null) saved.remove(server) else saved[server] = snapshot
        }
    }

    private class FakeServerUpdateGateway(
        var release: Result<ServerRelease>,
        var updateStatus: Result<ServerUpdateStatus>,
        var busyBots: Result<List<BusyBot>> = Result.success(emptyList()),
        var startResult: Result<ServerUpdateStatus> = Result.failure(IllegalStateException("not configured")),
        var channelResult: Result<String> = Result.success("stable"),
    ) : FeatureGateway by UnsupportedFeatureGateway {
        val startedTargets = mutableListOf<String>()
        val stoppedBots = mutableListOf<String>()

        override suspend fun loadServerRelease(): Result<ServerRelease> = release
        override suspend fun loadServerUpdateStatus(): Result<ServerUpdateStatus> = updateStatus
        override suspend fun loadBusyBots(): Result<List<BusyBot>> = busyBots
        override suspend fun startServerUpdate(targetVersion: String): Result<ServerUpdateStatus> {
            startedTargets += targetVersion
            return startResult
        }

        override suspend fun setServerUpdateChannel(channel: String): Result<String> = channelResult
        override suspend fun stopBot(botId: String): Result<Unit> {
            stoppedBots += botId
            return Result.success(Unit)
        }
    }
}
