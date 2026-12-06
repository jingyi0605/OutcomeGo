package com.outcomego.features

import com.outcomego.android.applyBotUpdate
import com.outcomego.android.buildBotModelPayload
import com.outcomego.android.data.Conversation
import com.outcomego.android.data.MobileFeatureApi
import com.outcomego.android.data.botInferenceFallback
import com.outcomego.android.data.botModelSelection
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BotModelSettingsTest {
    @Test
    fun loadServerInferenceSettingsParsesTopLevelCatalogAndProviderQuery() = runBlocking {
        val calls = mutableListOf<Triple<HttpMethod, String, JsonObject?>>()
        val gateway = gateway { method, path, body ->
            calls += Triple(method, path, body)
            json(
                """{
                    "inference":{"providerId":"openai","modelId":"gpt-5.4","reasoning":"medium"},
                    "modelProviderId":"openrouter",
                    "providers":[
                        {"id":"openai","name":"OpenAI","connected":true,"authType":"api_key","authMethods":[{"type":"api_key","label":"API key","subscription":false}]},
                        {"id":"openrouter","name":"OpenRouter","connected":true,"authType":"api_key","authMethods":[{"type":"api_key","label":"API key","subscription":false}]}
                    ],
                    "models":[
                        {"providerId":"openrouter","modelId":"openrouter/auto","name":"Auto Router","reasoning":true,"reasoningLevels":["low","medium","high"],"defaultReasoningLevel":"medium","recommended":true},
                        {"providerId":"openrouter","modelId":"anthropic/claude-sonnet-4","name":"Claude Sonnet 4","reasoning":true,"reasoningLevels":[],"defaultReasoningLevel":"off"}
                    ]
                }"""
            )
        }

        val catalog = gateway.loadServerInferenceSettings("openrouter").getOrThrow()
        assertEquals(Triple(HttpMethod.GET, "$SERVER_SETTINGS_PATH?provider=openrouter", null), calls.first())
        assertEquals(InferenceModelSelection("openai", "gpt-5.4", "medium"), catalog.inference)
        assertEquals("openrouter", catalog.modelProviderId)
        assertEquals(2, catalog.providers.size)
        assertEquals("openrouter/auto", catalog.recommendedModel?.modelId)
        assertEquals(listOf("low", "medium", "high"), catalog.models.first().reasoningLevels)
        assertEquals(listOf("openrouter/auto", "anthropic/claude-sonnet-4"), catalog.providers[1].models)

        gateway.saveProvider(
            catalog.providers[1].copy(selectedModel = "openrouter/auto", selectedReasoning = "high"),
            apiKey = null,
        ).getOrThrow()
        assertEquals(
            Triple(
                HttpMethod.PATCH,
                "/api/v0/server-settings/inference",
                buildJsonObject {
                    put("providerId", "openrouter")
                    put("modelId", "openrouter/auto")
                    put("reasoning", "high")
                },
            ),
            calls.last(),
        )
    }

    @Test
    fun botModelPayloadAndConversationUpdateSyncModelAndImageGeneration() {
        assertEquals(
            JsonObject(mapOf("model" to JsonNull)),
            buildBotModelPayload(null),
        )
        assertEquals(
            JsonObject(
                mapOf(
                    "model" to JsonObject(
                        mapOf(
                            "providerId" to JsonPrimitive("openai"),
                            "modelId" to JsonPrimitive("gpt-5.4"),
                            "reasoning" to JsonPrimitive("high"),
                        ),
                    ),
                ),
            ),
            buildBotModelPayload(InferenceModelSelection(" openai ", " gpt-5.4 ", " high ")),
        )

        val parsed = json(
            """{
                "id":"bot-1",
                "name":"Designer",
                "imageGenerationEnabled":true,
                "model":{"providerId":"openai","modelId":"gpt-5.4","reasoning":"high"},
                "effectiveModel":{"providerId":"openai","modelId":"gpt-5.4","reasoning":"high"},
                "inferenceFallback":{"fromLevel":"bot","toLevel":"global","requestedProviderId":"anthropic","requestedModelId":"claude","reason":"provider_disconnected"}
            }"""
        )
        assertEquals(InferenceModelSelection("openai", "gpt-5.4", "high"), parsed.botModelSelection("model"))
        assertEquals("provider_disconnected", parsed.botInferenceFallback()?.reason)

        val initial = Conversation(id = "ch-1", title = "Designer", subtitle = "", botId = "bot-1", isBot = true, imageGenerationEnabled = false)
        val afterModelSet = initial.applyBotUpdate(
            updated = parsed,
            payload = buildBotModelPayload(InferenceModelSelection("openai", "gpt-5.4", "high")),
        )
        assertEquals(true, afterModelSet.imageGenerationEnabled)
        assertEquals(InferenceModelSelection("openai", "gpt-5.4", "high"), afterModelSet.botModel)
        assertEquals(InferenceModelSelection("openai", "gpt-5.4", "high"), afterModelSet.botEffectiveModel)
        assertTrue(afterModelSet.botInferenceFallback != null)

        val clearedResponse = json(
            """{
                "id":"bot-1",
                "name":"Designer",
                "model":null,
                "effectiveModel":{"providerId":"openrouter","modelId":"openrouter/auto","reasoning":"medium"}
            }"""
        )
        val afterClear = afterModelSet.applyBotUpdate(
            updated = clearedResponse,
            payload = buildBotModelPayload(null),
        )
        assertNull(afterClear.botModel)
        assertEquals(InferenceModelSelection("openrouter", "openrouter/auto", "medium"), afterClear.botEffectiveModel)
        assertNull(afterClear.botInferenceFallback)
    }

    private fun gateway(handler: (HttpMethod, String, JsonObject?) -> JsonObject) =
        LiveFeatureGateway(object : MobileFeatureApi {
            override suspend fun request(method: HttpMethod, path: String, body: JsonObject?) = handler(method, path, body)
            override suspend fun upload(path: String, uri: String): JsonObject = error("Unexpected upload")
        })

    private fun json(value: String) = mobileJson.parseToJsonElement(value).jsonObject
}
