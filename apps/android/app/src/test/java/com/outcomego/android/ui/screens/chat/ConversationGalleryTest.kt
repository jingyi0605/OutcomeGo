package com.outcomego.android.ui.screens.chat

import com.outcomego.android.data.ChatMessage
import com.outcomego.features.Attachment
import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationGalleryTest {

    private fun image(id: String, name: String, localUri: String? = null, alt: String? = null) = Attachment(
        id = id,
        name = name,
        mimeType = "image/png",
        sizeBytes = 1024,
        kind = "image",
        localUri = localUri,
        alt = alt,
    )

    private fun pdf(id: String, name: String, localUri: String? = null) = Attachment(
        id = id,
        name = name,
        mimeType = "application/pdf",
        sizeBytes = 2048,
        kind = "pdf",
        localUri = localUri,
    )

    @Test
    fun collectsAllImagesAcrossConversationMessagesInOrderAndSkipsDocuments() {
        val img1 = image("asset-1", "first.png")
        val doc1 = pdf("asset-doc", "report.pdf")
        val img2 = image("asset-2", "second.png")
        val img3 = image("asset-1", "first-again.png")
        val messages = listOf(
            ChatMessage(id = "m1", author = "Bot", body = "", attachments = listOf(img1, doc1)),
            ChatMessage(id = "m2", author = "You", body = "Check this", isMine = true),
            ChatMessage(id = "m3", author = "Bot", body = "", attachments = listOf(img2, img3)),
        )

        val entries = conversationImageGalleryEntries(messages)
        assertEquals(listOf("m1:asset-1:0", "m3:asset-2:0", "m3:asset-1:1"), entries.map(GalleryEntry::key))
        assertEquals(listOf("m1", "m3", "m3"), entries.map(GalleryEntry::messageId))
        assertEquals(listOf("first.png", "second.png", "first-again.png"), entries.map { it.attachment.name })
    }

    @Test
    fun resolvingImageTargetOpensFullConversationGalleryAtTappedImage() {
        val img1 = image("asset-1", "one.png")
        val img2 = image("asset-2", "two.png")
        val img3 = image("asset-3", "three.png")
        val messages = listOf(
            ChatMessage(id = "m1", author = "Bot", body = "", attachments = listOf(img1)),
            ChatMessage(id = "m2", author = "Bot", body = "", attachments = listOf(img2)),
            ChatMessage(id = "m3", author = "Bot", body = "", attachments = listOf(img3)),
        )

        val resolved = resolveConversationGallery(
            messages = messages,
            target = ConversationGalleryTarget(
                messageId = "m2",
                attachmentId = "asset-2",
                attachmentIndex = 0,
                fallbackAttachment = img2,
            ),
        )

        assertEquals(3, resolved.entries.size)
        assertEquals("m2:asset-2:0", resolved.initialKey)
    }

    @Test
    fun resolvingDocumentTargetStaysSinglePageAndReflectsDownloadedLocalUri() {
        val img = image("asset-1", "photo.png")
        val initialDoc = pdf("asset-doc", "spec.pdf", localUri = null)
        val downloadedDoc = initialDoc.copy(localUri = "/cache/spec.pdf")
        val messages = listOf(
            ChatMessage(id = "m1", author = "Bot", body = "", attachments = listOf(img, downloadedDoc)),
        )

        val resolved = resolveConversationGallery(
            messages = messages,
            target = ConversationGalleryTarget(
                messageId = "m1",
                attachmentId = "asset-doc",
                attachmentIndex = 1,
                fallbackAttachment = initialDoc,
            ),
        )

        assertEquals(1, resolved.entries.size)
        assertEquals("/cache/spec.pdf", resolved.entries.single().attachment.localUri)
    }

    @Test
    fun resolvingImageAfterOptimisticMessageIdReplacementFallsBackByAttachmentId() {
        val img1 = image("asset-1", "older.png")
        val img2 = image("asset-2", "sent.png")
        val confirmedMessages = listOf(
            ChatMessage(id = "server-m1", author = "Bot", body = "", attachments = listOf(img1)),
            ChatMessage(id = "server-m2", author = "You", body = "", isMine = true, attachments = listOf(img2)),
        )

        val resolved = resolveConversationGallery(
            messages = confirmedMessages,
            target = ConversationGalleryTarget(
                messageId = "optimistic-local-id",
                attachmentId = "asset-2",
                attachmentIndex = 0,
                fallbackAttachment = img2,
            ),
        )

        assertEquals(2, resolved.entries.size)
        assertEquals("server-m2:asset-2:0", resolved.initialKey)
    }

    @Test
    fun galleryCaptionPrefersAltFallsBackToDisplayBodyAndDropsRawFileNames() {
        val withAlt = image("a1", "night-1.png", alt = "东方韵味旗袍人像")
        val noAlt = image("a2", "night-2.png")
        val altIsFileName = image("a3", "night-3.png", alt = "night-3.png")
        val messages = listOf(
            ChatMessage(id = "m1", author = "Bot", body = "往东方那边调了一下", attachments = listOf(withAlt)),
            ChatMessage(id = "m2", author = "Bot", body = "这是第二版光线效果", attachments = listOf(noAlt)),
            ChatMessage(id = "m3", author = "Bot", body = "night-3.png", attachments = listOf(altIsFileName)),
        )

        val entries = conversationImageGalleryEntries(messages)
        assertEquals(listOf("东方韵味旗袍人像", "这是第二版光线效果", null), entries.map(GalleryEntry::caption))
        assertEquals(null, galleryCaption(noAlt, "   "))
        assertEquals("自然说明", galleryCaption(altIsFileName, "  自然说明  "))
    }
}
