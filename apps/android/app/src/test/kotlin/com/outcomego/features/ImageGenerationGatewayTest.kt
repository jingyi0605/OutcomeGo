package com.outcomego.features

import com.outcomego.android.data.Conversation
import com.outcomego.android.data.MobileFeatureApi
import com.outcomego.android.data.imageGenerationEnabled
import com.outcomego.android.data.readTimeoutMillis
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.OutcomeGoError
import com.outcomego.mobile.core.OutcomeGoRequestException
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ImageGenerationGatewayTest {
    private val model = ImageModelRef("openrouter", "example/image")

    @Test
    fun settingsReadAndWriteKeepNullableFieldsAndCatalogCapabilities() = runBlocking {
        val calls = mutableListOf<Triple<HttpMethod, String, JsonObject?>>()
        val gateway = gateway { method, path, body ->
            calls += Triple(method, path, body)
            if (path.endsWith("/test")) {
                json("""{"ok":false,"message":"Editing unavailable","durationMs":21}""")
            } else json(
                """{"model":{"providerId":"openrouter","modelId":"example/image"},
                "editModel":null,"effectiveEditModel":{"providerId":"openrouter","modelId":"example/image"},
                "maxCallsPerTurn":3,"catalogError":null,"providers":[{"providerId":"openrouter","name":"OpenRouter",
                "models":[{"modelId":"example/image","name":"Example","editing":true,"textToImage":false,"maxInputImages":4},
                {"modelId":"manual","name":"Manual","editing":null,"textToImage":null,"maxInputImages":null}]}]}"""
            )
        }
        val read = checkNotNull(gateway.loadImageGeneration(false).getOrThrow())
        assertEquals(Triple(HttpMethod.GET, "$IMAGE_GENERATION_SETTINGS_PATH?catalog=false", null), calls.first())
        assertEquals(model, read.model)
        assertNull(read.editModel)
        assertEquals(model, read.effectiveEditModel)
        assertEquals(3, read.maxCallsPerTurn)
        assertEquals(
            listOf(ImageModel("example/image", "Example", false, true, 4), ImageModel("manual", "Manual", null, null, null)),
            read.providers.single().models,
        )
        gateway.saveImageGeneration(ImageGenerationSettings()).getOrThrow()
        assertEquals(
            Triple(HttpMethod.PUT, IMAGE_GENERATION_SETTINGS_PATH, JsonObject(
                mapOf("model" to JsonNull, "editModel" to JsonNull, "maxCallsPerTurn" to JsonNull),
            )),
            calls.last(),
        )
        assertEquals(ImageTestResult(false, "Editing unavailable", 21), gateway.testImageGeneration(model, ImageTestMode.Edit).getOrThrow())
        assertEquals(Triple(HttpMethod.POST, "$IMAGE_GENERATION_SETTINGS_PATH/test", JsonObject(
            mapOf("providerId" to JsonPrimitive(model.providerId), "modelId" to JsonPrimitive(model.modelId), "mode" to JsonPrimitive("edit")),
        )), calls.last())
    }

    @Test
    fun outdatedServerKeepsTheBotSwitchUnavailable() = runBlocking {
        val gateway = gateway { _, _, _ ->
            throw OutcomeGoRequestException(OutcomeGoError(404, "not_found", "Not found"))
        }
        assertNull(gateway.loadImageGeneration().getOrThrow())
        assertNull(Conversation("id", "Bot", "").imageGenerationEnabled)
        assertNull(json("{}").imageGenerationEnabled())
        assertNull(json("""{"imageGenerationEnabled":null}""").imageGenerationEnabled())
        assertEquals(false, json("""{"imageGenerationEnabled":false}""").imageGenerationEnabled())
        assertEquals(true, json("""{"imageGenerationEnabled":true}""").imageGenerationEnabled())
    }

    @Test
    fun onlyImageTestingUsesTheLongTimeout() {
        assertEquals(135_000, readTimeoutMillis("$IMAGE_GENERATION_SETTINGS_PATH/test"))
        assertEquals(35_000, readTimeoutMillis(IMAGE_GENERATION_SETTINGS_PATH))
        assertEquals(35_000, readTimeoutMillis("/api/v0/server-settings/inference/test"))
    }

    private fun gateway(handler: (HttpMethod, String, JsonObject?) -> JsonObject) =
        LiveFeatureGateway(object : MobileFeatureApi {
            override suspend fun request(method: HttpMethod, path: String, body: JsonObject?) = handler(method, path, body)
            override suspend fun upload(path: String, uri: String): JsonObject = error("Unexpected upload")
        })

    private fun json(value: String) = mobileJson.parseToJsonElement(value).jsonObject
}
