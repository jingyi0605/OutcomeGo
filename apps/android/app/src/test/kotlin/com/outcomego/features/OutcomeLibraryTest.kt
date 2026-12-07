package com.outcomego.features

import com.outcomego.android.data.MobileFeatureApi
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.OutcomeGoError
import com.outcomego.mobile.core.OutcomeGoRequestException
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OutcomeLibraryTest {
    private fun json(source: String): JsonObject = mobileJson.parseToJsonElement(source).jsonObject

    private class RecordingApi(
        private val onRequest: (HttpMethod, String, JsonObject?) -> JsonObject,
        private val onDownload: (String) -> String = { "/tmp/cached" },
    ) : MobileFeatureApi {
        val calls = mutableListOf<Triple<HttpMethod, String, JsonObject?>>()
        val downloads = mutableListOf<String>()

        override suspend fun request(method: HttpMethod, path: String, body: JsonObject?): JsonObject {
            calls += Triple(method, path, body)
            return onRequest(method, path, body)
        }

        override suspend fun upload(path: String, uri: String): JsonObject =
            error("Unexpected upload: $path")

        override suspend fun download(path: String): String {
            downloads += path
            return onDownload(path)
        }
    }

    @Test
    fun libraryEntriesPathEncodesRepeatedTagsAndOptionalFilters() {
        val path = libraryEntriesPath(
            scope = LibraryScope.BotSent,
            query = "Q4 report",
            tags = listOf("sys:doc", "finance", "sys:doc", "  "),
            botId = "bot-123",
            sort = LibrarySort.Opened,
            cursor = "abc_123",
            limit = 500,
        )
        assertEquals(
            "/api/library/entries?scope=bot_sent&sort=opened&limit=100&q=Q4%20report&tag=sys%3Adoc&tag=finance&botId=bot-123&cursor=abc_123",
            path,
        )
    }

    @Test
    fun parseLibraryCustomTagsFiltersReservedPrefixDeduplicatesAndTrims() {
        val parsed = parseLibraryCustomTags("#budget, sys:doc\nSYS:image\n  roadmap ， #budget , " + "x".repeat(41))
        assertEquals(listOf("budget", "roadmap"), parsed)
    }

    @Test
    fun linkedOutcomesAndSourceNotesArePartitionedAndDeduplicated() {
        val entry = LibraryEntry(
            id = "e1",
            linkedOutcomes = listOf(
                LibraryLinkedOutcome(id = "self-1", title = "Self", relation = "self"),
                LibraryLinkedOutcome(id = "note-1", title = "Source Note", relation = "parent_note"),
                LibraryLinkedOutcome(id = "note-1", title = "Source Note", relation = "parent_note"),
                LibraryLinkedOutcome(id = "goal-1", title = "Launch", relation = "deliverable"),
                LibraryLinkedOutcome(id = "goal-1", title = "Launch", relation = "manual"),
                LibraryLinkedOutcome(id = "goal-2", title = "Review", relation = "manual", removable = true),
            ),
        )
        assertEquals(listOf("goal-1", "goal-2"), libraryLinkedOutcomesForDisplay(entry).map { it.id })
        assertEquals(listOf("note-1"), librarySourceNotesForDisplay(entry).map { it.id })
    }

    @Test
    fun toPreviewAttachmentPrefersAssetRefAndFallsBackToFileMeta() {
        val withAsset = LibraryEntry(
            id = "e1",
            title = "Quarterly Plan",
            assetRef = LibraryAssetRef(
                assetId = "a".repeat(64),
                fileName = "plan.pdf",
                mimeType = "application/pdf",
                byteSize = 2048,
                kind = "pdf",
            ),
            file = LibraryFileMeta(fileName = "fallback.pdf", mimeType = "application/pdf", byteSize = 1024),
        ).toPreviewAttachment(localUri = "/tmp/plan")
        assertEquals("a".repeat(64), withAsset.id)
        assertEquals("plan.pdf", withAsset.name)
        assertEquals("application/pdf", withAsset.mimeType)
        assertEquals(2048L, withAsset.sizeBytes)
        assertEquals(AttachmentState.Available, withAsset.state)

        val fallback = LibraryEntry(
            id = "e2",
            title = "Raw Output",
            file = LibraryFileMeta(fileName = "metrics.csv", mimeType = "text/csv", byteSize = 512),
        ).toPreviewAttachment()
        assertEquals("e2", fallback.id)
        assertEquals("metrics.csv", fallback.name)
        assertEquals("text/csv", fallback.mimeType)
        assertEquals(512L, fallback.sizeBytes)
        assertEquals(AttachmentState.Downloading, fallback.state)
    }

    @Test
    fun liveGatewayListsAndDecodesLibraryEntries() = runBlocking {
        val api = RecordingApi(onRequest = { _, _, _ ->
            json(
                """
                {
                  "items": [
                    {
                      "id": "entry-1",
                      "kind": "file",
                      "sourceKind": "outcome_output",
                      "origin": "bot",
                      "title": "Design Spec.pdf",
                      "searchSnippet": "Architecture notes",
                      "assetRef": {
                        "assetId": "${"1".repeat(64)}",
                        "fileName": "Design Spec.pdf",
                        "mimeType": "application/pdf",
                        "byteSize": 4096,
                        "kind": "pdf"
                      },
                      "file": {
                        "fileName": "Design Spec.pdf",
                        "mimeType": "application/pdf",
                        "byteSize": 4096
                      },
                      "outputFileUrl": "/api/outcomes/out-1/outputs/o-1/file",
                      "canMaterialize": true,
                      "outcomeId": "out-1",
                      "outcomeRevision": 3,
                      "outcomeStatus": "running",
                      "canRestore": false,
                      "canDeletePermanently": false,
                      "channelId": "chan-1",
                      "channelMessageId": "msg-1",
                      "channelAvailable": true,
                      "bot": { "id": "bot-1", "name": "Planner" },
                      "systemTags": ["sys:doc", "sys:deliverable"],
                      "tags": ["spec"],
                      "linkedOutcomes": [
                        { "id": "out-1", "title": "Ship App", "kind": "standard", "status": "running", "relation": "deliverable", "removable": false }
                      ],
                      "pinnedAt": "2026-12-06T10:00:00Z",
                      "createdAt": "2026-12-06T09:00:00Z",
                      "updatedAt": "2026-12-06T10:00:00Z"
                    }
                  ],
                  "nextCursor": "cursor-2",
                  "facets": [
                    { "key": "sys:doc", "kind": "system", "count": 4 },
                    { "key": "spec", "kind": "custom", "count": 1 }
                  ],
                  "scopeCounts": {
                    "all": 5,
                    "notes": 2,
                    "user_sent": 1,
                    "bot_sent": 2,
                    "trash": 0
                  },
                  "hiddenBotIds": ["bot-hidden"]
                }
                """.trimIndent(),
            )
        })
        val gateway = LiveFeatureGateway(api)
        val page = gateway.listLibraryEntries(scope = LibraryScope.All, tags = listOf("sys:doc")).getOrThrow()
        assertNotNull(page)
        assertEquals(1, page!!.items.size)
        val item = page.items.first()
        assertEquals("Design Spec.pdf", item.title)
        assertTrue(item.isPinned)
        assertTrue(item.canDownload)
        assertFalse(item.isNote)
        assertFalse(item.isArchive)
        assertEquals("Planner", item.bot?.name)
        assertEquals(5, page.scopeCounts["all"])
        assertEquals(listOf("bot-hidden"), page.hiddenBotIds)
        assertEquals("cursor-2", page.nextCursor)
        assertEquals(HttpMethod.GET, api.calls.single().first)
        assertTrue(api.calls.single().second.startsWith("/api/library/entries?"))
    }

    @Test
    fun liveGatewayTreatsLibrary404AsUnsupportedNullAndSendsMutationsCorrectly() = runBlocking {
        val api404 = RecordingApi(onRequest = { _, _, _ ->
            throw OutcomeGoRequestException(OutcomeGoError(status = 404, code = "not_found", message = "Missing"))
        })
        assertNull(LiveFeatureGateway(api404).listLibraryEntries().getOrThrow())

        val mutationApi = RecordingApi(onRequest = { method, path, _ ->
            when {
                method == HttpMethod.DELETE && path == "/api/library/entries/e-1/links/o-1" ->
                    json("""{"removed":true,"entry":{"id":"e-1","title":"Doc"}}""")
                method == HttpMethod.DELETE && path == "/api/library/entries/e-1" ->
                    json("""{"deleted":true}""")
                else -> json("""{"id":"e-1","title":"Doc","pinnedAt":"2026-12-06T12:00:00Z"}""")
            }
        })
        val gw = LiveFeatureGateway(mutationApi)
        assertTrue(gw.setLibraryEntryPinned("e-1", true).isSuccess)
        assertTrue(gw.updateLibraryEntryTags("e-1", listOf("alpha", "beta"), expectedRevision = 2).isSuccess)
        assertTrue(gw.trashLibraryEntry("e-1", expectedRevision = 2).isSuccess)
        assertTrue(gw.restoreLibraryEntry("e-1", expectedRevision = 3).isSuccess)
        assertTrue(gw.addLibraryEntryLink("e-1", "o-1").isSuccess)
        assertTrue(gw.removeLibraryEntryLink("e-1", "o-1").getOrThrow().removed)
        assertTrue(gw.deleteLibraryEntryPermanently("e-1").isSuccess)
        assertEquals("/tmp/cached", gw.downloadServerFile("/api/outcomes/o-1/outputs/f-1/file?download=1").getOrThrow())

        val patchCall = mutationApi.calls.first { it.first == HttpMethod.PATCH }
        assertEquals("/api/library/entries/e-1", patchCall.second)
        assertEquals(listOf("alpha", "beta"), patchCall.third!!["tags"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("2", patchCall.third!!["expectedRevision"]!!.jsonPrimitive.content)
        assertTrue(patchCall.third!!["clientRequestId"]!!.jsonPrimitive.content.length >= 8)
        assertEquals(listOf("/api/outcomes/o-1/outputs/f-1/file?download=1"), mutationApi.downloads)
    }

    @Test
    fun liveGatewayReadsAndUpdatesLibraryPreferences() = runBlocking {
        val api404 = RecordingApi(onRequest = { _, _, _ ->
            throw OutcomeGoRequestException(OutcomeGoError(status = 404, code = "not_found", message = "Missing"))
        })
        assertNull(LiveFeatureGateway(api404).getLibraryPreferences().getOrThrow())

        val prefApi = RecordingApi(onRequest = { method, path, body ->
            when {
                method == HttpMethod.GET && path == "/api/library/preferences" ->
                    json("""{"hiddenBotIds":["bot-1"]}""")
                method == HttpMethod.PUT && path == "/api/library/preferences" ->
                    body ?: json("""{"hiddenBotIds":[]}""")
                else -> error("Unexpected call: $method $path")
            }
        })
        val gw = LiveFeatureGateway(prefApi)
        assertEquals(listOf("bot-1"), gw.getLibraryPreferences().getOrThrow()?.hiddenBotIds)
        val updated = gw.updateLibraryPreferences(listOf("bot-1", "bot-2", "bot-1")).getOrThrow()
        assertEquals(listOf("bot-1", "bot-2"), updated.hiddenBotIds)
        val putCall = prefApi.calls.last()
        assertEquals(HttpMethod.PUT, putCall.first)
        assertEquals("/api/library/preferences", putCall.second)
        assertEquals(listOf("bot-1", "bot-2"), putCall.third!!["hiddenBotIds"]!!.jsonArray.map { it.jsonPrimitive.content })
    }
}
