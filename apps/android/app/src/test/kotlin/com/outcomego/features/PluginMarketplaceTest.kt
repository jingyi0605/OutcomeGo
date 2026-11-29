package com.outcomego.features

import com.outcomego.mobile.core.mobileJson
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class PluginMarketplaceTest {
    @Test
    fun marketplaceKeepsCatalogAndCustomInstallsAndCountsMultiAccountPluginOnce() {
        val marketplace = PluginMarketplace(json("""
            {
              "catalog": [
                {"key":"email","name":"Email","featured":true},
                {"key":"drive","name":"Google Drive","featured":true}
              ],
              "installs": [
                {"pluginKey":"email","name":"Email","connections":[
                  {"id":"first","alias":"Personal","status":"ready"},
                  {"id":"second","alias":"Work","status":"needs_auth"}
                ]},
                {"pluginKey":"custom","name":"Custom","category":"Documents & Files"}
              ]
            }
        """))

        assertEquals(listOf("email", "drive", "custom"), marketplace.listed(false).map { it.pluginKey() })
        assertEquals(listOf("email", "custom"), marketplace.listed(true).map { it.pluginKey() })
        assertEquals(PluginBadge.Authorize, marketplace.badge("email"))
        assertEquals(PluginBadge.Add, marketplace.badge("drive"))

        val updated = marketplace.applyingConnectionStatus(json("""{"id":"second","status":"ready","authorizationUrl":null}"""))
        assertEquals(PluginBadge.Added, updated.badge("email"))
        assertEquals(listOf("Personal", "Work"), updated.installed("email")?.pluginArray("connections")?.map { it.pluginText("alias") })
        val results = pluginGroups(updated.listed(true), true, "CUSTOM", "Documents and Files")
        assertEquals(listOf("custom"), results.single().second.map { it.pluginKey() })
    }

    @Test
    fun localizedCatalogCopyUsesDesktopFallbackOrderAndIsSearchable() {
        val marketplace = PluginMarketplace(json("""
            {
              "catalog": [{"key":"calendar","name":"Calendar","description":"Registry summary"}],
              "installs": [
                {"pluginKey":"calendar","name":"Old name","description":"Old summary",
                 "catalog":{"name":"Calendar","description":"Package summary"}},
                {"pluginKey":"custom","name":"My Plugin","description":"Custom description"}
              ]
            }
        """))
        val chinese = PluginLocalization(json("""
            {
              "shared": {"Calendar":"共享日历","Package summary":"共享简介"},
              "plugins": {"calendar":{"Package summary":"插件简介","Registry summary":"目录简介"}}
            }
        """))
        val installed = checkNotNull(marketplace.installed("calendar"))

        assertEquals("插件简介", marketplace.displayText(installed, "description", chinese))
        assertEquals("共享日历", marketplace.displayText(installed, "name", chinese))
        assertEquals("目录简介", marketplace.displayText(marketplace.catalog.single(), "description", chinese))
        assertEquals("Package summary", marketplace.displayText(installed, "description", PluginLocalization()))
        assertEquals("Custom description", marketplace.displayText(checkNotNull(marketplace.installed("custom")), "description", chinese))
        assertEquals("Old summary", installed.pluginText("description"))

        for (query in listOf("插件简介", "Old summary")) {
            val groups = pluginGroups(marketplace.listed(true), true, query, "All") { plugin, field ->
                marketplace.displayText(plugin, field, chinese)
            }
            assertEquals(listOf("calendar"), groups.single().second.map { it.pluginKey() })
        }
    }

    @Test
    fun signInRequiresCurrentAuthorizationAndIdentifiesLoopbackAndExpiry() {
        val connection = json("""
            {
              "status":"needs_auth",
              "authorizationUrl":"https://provider.example/login?state=state%2Bvalue&redirect_uri=http%3A%2F%2F127.0.0.1%3A8443%2Fcallback",
              "authorizationExpiresAt":"2026-11-29T08:00:00.123Z"
            }
        """)
        val pending = checkNotNull(connection.pluginSignIn(Instant.parse("2026-11-29T07:59:00Z")))
        assertEquals("state+value", pending.state)
        assertTrue(pending.loopback)
        assertFalse(pending.expired)
        assertTrue(checkNotNull(connection.pluginSignIn(Instant.parse("2026-11-29T08:00:01Z"))).expired)
        assertNull(json("""{"status":"ready","authorizationUrl":"https://provider.example/login?state=old"}""").pluginSignIn())
        assertNull(json("""{"status":"needs_auth","authorizationUrl":"outcomego://provider.example/login?state=stale"}""").pluginSignIn())
    }

    @Test
    fun resultAndErrorTextRedactsCredentialsAndCallbackParameters() {
        assertEquals(
            """{"token":"[REDACTED]","callback":"http://127.0.0.1/callback?code=[REDACTED]&state=[REDACTED]"}""",
            pluginPublicText("""{"token":"sample-value","callback":"http://127.0.0.1/callback?code=example-code&state=example-state"}"""),
        )
    }

    private fun json(source: String) = mobileJson.parseToJsonElement(source) as JsonObject
}
