package com.outcomego.features

import com.outcomego.android.data.MobileFeatureApi
import com.outcomego.mobile.core.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.time.Instant

internal fun JsonObject.pluginText(key: String): String = (get(key) as? JsonPrimitive)?.contentOrNull.orEmpty()
internal fun JsonObject.pluginFlag(key: String): Boolean = (get(key) as? JsonPrimitive)?.booleanOrNull == true
internal fun JsonObject.pluginObject(key: String): JsonObject = get(key) as? JsonObject ?: JsonObject(emptyMap())
internal fun JsonObject.pluginArray(key: String): List<JsonObject> = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
internal fun JsonObject.pluginStrings(key: String): List<String> = (get(key) as? JsonArray).orEmpty()
    .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

internal fun pluginSegment(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")
internal fun JsonObject.pluginKey(): String = pluginText("pluginKey").ifBlank { pluginText("key") }

internal class PluginMarketplace private constructor(val catalog: List<JsonObject>, val installs: List<JsonObject>) {
    constructor(payload: JsonObject) : this(
        payload.pluginArray("catalog").filter { it.pluginKey().isNotBlank() }.distinctBy { it.pluginKey() },
        payload.pluginArray("installs").filter { it.pluginKey().isNotBlank() }.distinctBy { it.pluginKey() },
    )
    private val catalogByKey = catalog.associateBy { it.pluginKey() }
    private val installsByKey = installs.associateBy { it.pluginKey() }

    fun installed(key: String): JsonObject? = installsByKey[key]
    fun entry(key: String): JsonObject? = installed(key) ?: catalogByKey[key]
    fun displayText(plugin: JsonObject, field: String, localization: PluginLocalization): String {
        val key = plugin.pluginKey()
        val source = if (plugin === installsByKey[key]) {
            plugin.pluginObject("catalog").pluginText(field)
                .ifBlank { catalogByKey[key]?.pluginText(field).orEmpty() }
                .ifBlank { plugin.pluginText(field) }
        } else plugin.pluginText(field)
        return localization.text(source, key)
    }
    fun listed(installedOnly: Boolean): List<JsonObject> = if (installedOnly) installs else catalog + installs.filter { it.pluginKey() !in catalogByKey }
    fun badge(key: String): PluginBadge = installed(key)?.let { install ->
        if (install.pluginArray("connections").any { it.pluginText("status") in AUTH_REQUIRED }) PluginBadge.Authorize else PluginBadge.Added
    } ?: PluginBadge.Add

    fun applyingConnectionStatus(status: JsonObject): PluginMarketplace {
        val id = status.pluginText("id")
        if (id.isBlank()) return this
        val install = installs.find { entry -> entry.pluginArray("connections").any { it.pluginText("id") == id } } ?: return this
        val previous = install.pluginArray("connections")
        val connections = previous.map { if (it.pluginText("id") == id) JsonObject(it + status) else it }
        if (connections == previous) return this
        val updated = JsonObject(install + ("connections" to JsonArray(connections)))
        return PluginMarketplace(catalog, installs.map { if (it === install) updated else it })
    }

    private companion object {
        val AUTH_REQUIRED = setOf("needs_auth", "unauthenticated", "expired", "error")
    }
}

internal enum class PluginBadge { Add, Added, Authorize }

internal val pluginCategories = listOf(
    "All", "Featured", "Team plugins", "Agent Orchestration", "Documents and Files", "Finance and Legal",
    "Inbox and Collaboration", "Login and Credential Management", "MCP", "Productivity", "Scheduling",
)

internal fun JsonObject.matchesPluginCategory(category: String): Boolean = when (category) {
    "All" -> true
    "Featured" -> pluginFlag("featured")
    "Team plugins" -> !pluginFlag("featured")
    "MCP" -> "mcp" in pluginStrings("components")
    else -> normalizePluginCategory(pluginText("category")) == normalizePluginCategory(category)
}

internal fun normalizePluginCategory(value: String): String = value.lowercase()
    .replace(Regex("\\s*(?:&|\\band\\b)\\s*"), " ")
    .trim().replace(Regex("\\s+"), " ")

internal fun pluginGroups(
    items: List<JsonObject>,
    installedOnly: Boolean,
    query: String,
    category: String,
    displayText: (JsonObject, String) -> String = JsonObject::pluginText,
): List<Pair<String, List<JsonObject>>> {
    val matching = items.filter { plugin ->
        plugin.matchesPluginCategory(category) && listOf("name", "description", "publisher", "category")
            .any { field ->
                displayText(plugin, field).contains(query, ignoreCase = true) || plugin.pluginText(field).contains(query, ignoreCase = true)
            }
    }
    return when {
        installedOnly -> listOf("Installed" to matching)
        query.isNotEmpty() -> listOf("Results" to matching)
        category != "All" -> listOf(category to matching)
        else -> listOf("Featured" to matching.filter { it.pluginFlag("featured") }) +
            matching.filterNot { it.pluginFlag("featured") }
                .groupBy { it.pluginText("category").ifBlank { "Team plugins" } }.toList()
    }
}

internal class PluginMarketplaceApi(private val client: MobileFeatureApi) {
    suspend fun get(path: String): JsonObject = client.request(HttpMethod.GET, path)
    suspend fun send(path: String, body: JsonObject? = null, method: HttpMethod = HttpMethod.POST): JsonObject =
        client.request(method, path, body)
    suspend fun marketplace(): PluginMarketplace = PluginMarketplace(get("/api/v0/plugins"))
    suspend fun status(id: String): JsonObject? = get("/api/v0/plugin-connections/status?id=${pluginSegment(id)}")
        .pluginArray("connections").firstOrNull { it.pluginText("id") == id }
    suspend fun uploadArchive(uri: String): JsonObject = client.uploadPluginArchive(uri)
}

internal fun safePluginUrl(value: String): URI? = runCatching { URI(value) }.getOrNull()?.takeIf {
    it.scheme?.lowercase() in setOf("http", "https") && !it.host.isNullOrBlank() && it.rawUserInfo == null
}

internal fun pluginQueryParameter(uri: URI, name: String): String? = runCatching {
    uri.rawQuery.orEmpty().split('&').map { it.split('=', limit = 2) }
        .firstOrNull { it.firstOrNull() == name }?.getOrNull(1)?.let { URLDecoder.decode(it, Charsets.UTF_8.name()) }
}.getOrNull()

private val pluginRedactions = listOf(
    Regex("""(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+""") to "Bearer [REDACTED]",
    Regex("""\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[pbars]-[A-Za-z0-9-]{10,})\b""") to "[REDACTED]",
    Regex("""(?i)(["'](?:pass(?:word|wd)|secret|token|api[_-]?key|authorization)["']\s*:\s*["'])(.*?)(["'])""") to "$1[REDACTED]$3",
    Regex("""(?i)([?&](?:code|state|(?:access|refresh|id)_token|client_secret)=)[^\s&#"']+""") to "$1[REDACTED]",
    Regex("""(?i)(https?://[^\s:/@]+:)[^\s@/]+(@)""") to "$1[REDACTED]$2",
)

internal fun pluginPublicText(value: String): String = pluginRedactions.fold(value) { message, (pattern, replacement) ->
    pattern.replace(message, replacement)
}

internal data class PluginSignIn(val url: URI, val state: String, val expired: Boolean, val loopback: Boolean)

internal fun JsonObject.pluginSignIn(now: Instant = Instant.now()): PluginSignIn? {
    if (pluginText("status") != "needs_auth") return null
    val url = safePluginUrl(pluginText("authorizationUrl")) ?: return null
    val state = pluginQueryParameter(url, "state")?.takeIf { it.isNotBlank() } ?: return null
    val deadline = pluginText("authorizationExpiresAt")
    val expired = deadline.isNotBlank() && runCatching { Instant.parse(deadline) <= now }.getOrDefault(true)
    val callback = pluginQueryParameter(url, "redirect_uri")?.let(::safePluginUrl)
    return PluginSignIn(url, state, expired, callback?.host?.lowercase() in setOf("localhost", "127.0.0.1", "::1", "[::1]"))
}
