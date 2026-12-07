package com.outcomego.android.data

import android.net.Uri
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.mobileJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

@Serializable
internal data class BotMemory(
    val id: String,
    val content: String,
    val kind: String,
    val createdAt: Long,
    val origin: String? = null,
)

@Serializable
internal data class BotMemories(
    val memories: List<BotMemory>,
    val total: Int,
    val limit: Int,
    val saved: Boolean? = null,
    val savedId: String? = null,
)

@Serializable
internal data class MemoryCuration(
    val enabled: Boolean,
    val time: String,
    val timeZone: String,
    val activeRunId: String? = null,
    val lastRunAt: Long? = null,
    val lastStatus: String? = null,
    val lastSkipReason: String? = null,
) {
    val running: Boolean get() = activeRunId != null || lastStatus == "queued" || lastStatus == "running"
}

@Serializable
internal data class MemorySnapshot(
    val id: String,
    val createdAt: Long,
    val kind: String,
    val source: String,
    val expiresAt: Long? = null,
    val factCount: Int,
    val counts: Map<String, Int>,
)

@Serializable
internal data class MemoryFact(val logicalId: String, val fact: String, val tier: String) {
    val key get() = logicalId to tier
}

@Serializable
internal data class PreviousMemoryFact(val fact: String?, val erased: Boolean = false)

@Serializable
internal data class MemoryChange(
    val op: String,
    val fact: String? = null,
    val erased: Boolean = false,
    val from: PreviousMemoryFact? = null,
    val reason: String? = null,
)

@Serializable
internal data class MemorySnapshotDetail(
    val id: String,
    val facts: List<MemoryFact>,
    val currentFacts: List<MemoryFact>? = null,
    val changes: List<MemoryChange>,
)

internal class BotMemoryApi(private val api: MobileFeatureApi, botId: String) {
    private val botPath = "/api/v0/bots/${Uri.encode(botId)}"
    private val memoriesPath = "$botPath/memories"
    private val snapshotsPath = "$botPath/memory-snapshots"
    private val curationPath = "$botPath/memory-curation"

    suspend fun memories(): BotMemories = request(HttpMethod.GET, memoriesPath)

    suspend fun save(id: String?, content: String, kind: String, reason: String): BotMemories {
        val body = buildJsonObject {
            put("content", content)
            put("kind", kind)
            if (reason.isNotBlank()) put("reason", reason.trim())
        }
        return if (id == null) request(HttpMethod.POST, memoriesPath, body)
        else request(HttpMethod.PATCH, "$memoriesPath/${Uri.encode(id)}", body)
    }

    suspend fun delete(id: String?): BotMemories =
        request(HttpMethod.DELETE, id?.let { "$memoriesPath/${Uri.encode(it)}" } ?: memoriesPath)

    suspend fun curation(): MemoryCuration = request(HttpMethod.GET, curationPath)

    suspend fun updateCuration(body: JsonObject): MemoryCuration =
        request(HttpMethod.PATCH, curationPath, body)

    suspend fun runCuration(): MemoryCuration {
        val result = api.request(HttpMethod.POST, "$curationPath/run")
        return mobileJson.decodeFromJsonElement(result.getValue("curation"))
    }

    suspend fun history(): List<MemorySnapshot> {
        val result = api.request(HttpMethod.GET, snapshotsPath)
        return mobileJson.decodeFromJsonElement(result.getValue("value"))
    }

    suspend fun snapshot(id: String): MemorySnapshotDetail =
        request(HttpMethod.GET, "$snapshotsPath/${Uri.encode(id)}")

    suspend fun restore(id: String): BotMemories =
        request(HttpMethod.POST, "$snapshotsPath/${Uri.encode(id)}/restore")

    private suspend inline fun <reified T> request(method: HttpMethod, path: String, body: JsonObject? = null): T =
        mobileJson.decodeFromJsonElement(api.request(method, path, body))
}
