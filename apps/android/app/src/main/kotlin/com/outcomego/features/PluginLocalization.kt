package com.outcomego.features

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

internal class PluginLocalization(catalog: JsonObject? = null) {
    private val shared = catalog?.pluginObject("shared")
    private val plugins = catalog?.pluginObject("plugins")

    fun text(source: String, pluginKey: String = ""): String =
        plugins?.pluginObject(pluginKey)?.pluginText(source)?.takeIf(String::isNotEmpty)
            ?: shared?.pluginText(source)?.takeIf(String::isNotEmpty)
            ?: source
}

internal val LocalPluginLocalization = staticCompositionLocalOf { PluginLocalization() }

@Composable
internal fun rememberPluginLocalization(): PluginLocalization {
    val context = LocalContext.current.applicationContext
    val language = LocalAppLanguage.current
    val catalog by produceState<JsonObject?>(null, context) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                context.assets.open("PluginTranslations.json").bufferedReader().use {
                    mobileJson.parseToJsonElement(it.readText()) as JsonObject
                }
            }.getOrNull()
        }
    }
    return remember(catalog, language) {
        PluginLocalization(catalog.takeIf { language == AppSettings.Language.Chinese })
    }
}
