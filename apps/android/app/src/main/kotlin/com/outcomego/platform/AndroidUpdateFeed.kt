package com.outcomego.platform

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal object AndroidUpdateFeed {
    private const val REPOSITORY = "jingyi0605/OutcomeGo"
    private const val RELEASES_API = "https://api.github.com/repos/$REPOSITORY/releases"
    private const val RELEASE_DOWNLOADS = "https://github.com/$REPOSITORY/releases/download"
    private const val MANIFEST_NAME = "android-update.json"
    private const val PAGE_SIZE = 10
    private const val MAX_RELEASES_BYTES = 1024 * 1024L
    private const val MAX_MANIFEST_BYTES = 256 * 1024L
    private val json = Json { ignoreUnknownKeys = true }

    fun fetch(
        includePrereleases: Boolean,
        applicationId: String,
        read: (url: String, maxBytes: Long) -> String,
    ): AndroidUpdateManifest? {
        var page = 1
        while (true) {
            val raw = read("$RELEASES_API?per_page=$PAGE_SIZE&page=$page", MAX_RELEASES_BYTES)
            val releases = json.decodeFromString<List<Release>>(raw)
            val release = releases.firstOrNull { candidate ->
                !candidate.draft &&
                    candidate.tag.startsWith("v") &&
                    AndroidUpdateManifestVerifier.versionPattern.matches(candidate.version) &&
                    (includePrereleases || (!candidate.prerelease && '-' !in candidate.version)) &&
                    candidate.assets.any { it.name == MANIFEST_NAME }
            }
            if (release != null) {
                val manifestUrl = "$RELEASE_DOWNLOADS/${release.tag}/$MANIFEST_NAME"
                val manifest = AndroidUpdateManifestVerifier.parseAndVerify(
                    read(manifestUrl, MAX_MANIFEST_BYTES),
                    applicationId,
                )
                require(manifest.version == release.version) {
                    "The signed update version does not match the release tag."
                }
                return manifest
            }
            if (releases.size < PAGE_SIZE) return null
            page++
        }
    }

    @Serializable
    private data class Release(
        @SerialName("tag_name") val tag: String,
        val draft: Boolean,
        val prerelease: Boolean,
        val assets: List<Asset>,
    ) {
        val version: String get() = tag.removePrefix("v")
    }

    @Serializable
    private data class Asset(val name: String)
}
