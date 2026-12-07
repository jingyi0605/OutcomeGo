package com.outcomego.android.data

import com.outcomego.mobile.core.mobileJson
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BotMemoryContractTest {
    @Test
    fun decodesHistoryArrayAndRedactedChanges() {
        val history = parseFeatureResponse(
            """[{"id":"snapshot","kind":"pre_curation","source":"curation","createdAt":0,"expiresAt":42,"factCount":0,"counts":{"forget":1}}]""",
        )
        val summary = mobileJson.decodeFromJsonElement<List<MemorySnapshot>>(history.getValue("value")).single()
        assertEquals(42L, summary.expiresAt)
        assertEquals(1, summary.counts["forget"])
        val detail = mobileJson.decodeFromString<MemorySnapshotDetail>(
            """{"id":"snapshot","facts":[],"changes":[{"op":"replace","fact":"New","from":{"fact":null,"erased":true}},{"op":"forget","logicalId":"erased"}]}""",
        )
        assertTrue(detail.changes.first().from?.erased == true)
        assertNull(detail.changes.first().from?.fact)
        assertNull(detail.changes.last().fact)
        assertNull(detail.currentFacts)
    }

    @Test
    fun decodesLegacyMemoriesAndDuplicateResults() {
        val response = mobileJson.decodeFromString<BotMemories>(
            """{"botId":"bot","memories":[{"id":"memory","content":"Fact","kind":"profile","createdAt":0}],"total":1,"limit":1000,"saved":false,"savedId":"memory"}""",
        )
        assertNull(response.memories.single().origin)
        assertEquals(false, response.saved)
        assertEquals("memory", response.savedId)
    }
}
