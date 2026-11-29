package com.outcomego.android.ui.screens.chat

import com.outcomego.android.data.ChatMessage
import com.outcomego.android.data.Delivery
import com.outcomego.features.Attachment
import com.outcomego.features.AttachmentState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatSwipeReplyTest {

    @Test
    fun canSwipeReplyAllowsSentMessagesAndBlocksSendingFailedOrStreaming() {
        assertTrue(canSwipeReplyMessage(streaming = false, delivery = Delivery.SENT))
        assertFalse(canSwipeReplyMessage(streaming = false, delivery = Delivery.SENDING))
        assertFalse(canSwipeReplyMessage(streaming = false, delivery = Delivery.FAILED))
        assertFalse(canSwipeReplyMessage(streaming = true, delivery = Delivery.SENT))
        assertFalse(canSwipeReplyMessage(streaming = true, delivery = Delivery.SENDING))
    }

    @Test
    fun trackerAccumulatesHighFrequencyLeftDragsSynchronouslyAndTriggersOnce() {
        val tracker = SwipeReplyGestureTracker(thresholdPx = 56f, maxSwipePx = 84f)
        var hapticTriggers = 0
        repeat(10) {
            if (tracker.onDrag(-6f)) hapticTriggers += 1
        }
        assertEquals(-60f, tracker.offsetPx, 0.001f)
        assertTrue(tracker.crossedThreshold)
        assertEquals(1, hapticTriggers)

        // Further leftward drag clamps at -maxSwipePx and does not re-trigger haptic.
        assertFalse(tracker.onDrag(-50f))
        assertEquals(-84f, tracker.offsetPx, 0.001f)
        assertTrue(tracker.crossedThreshold)
    }

    @Test
    fun trackerHandlesBackAndForthAndBelowThresholdWithoutTriggering() {
        val tracker = SwipeReplyGestureTracker(thresholdPx = 56f, maxSwipePx = 84f)
        assertFalse(tracker.onDrag(-30f))
        assertFalse(tracker.crossedThreshold)

        // Cross threshold then drag back right before releasing.
        assertTrue(tracker.onDrag(-35f))
        assertTrue(tracker.crossedThreshold)
        assertFalse(tracker.onDrag(25f))
        assertEquals(-40f, tracker.offsetPx, 0.001f)
        assertFalse(tracker.crossedThreshold)
    }

    @Test
    fun trackerClampsRightwardDragToZeroAndResumesSmoothlyFromMidSettle() {
        val tracker = SwipeReplyGestureTracker(thresholdPx = 56f, maxSwipePx = 84f)
        assertFalse(tracker.onDrag(40f))
        assertEquals(0f, tracker.offsetPx, 0.001f)
        assertFalse(tracker.crossedThreshold)

        tracker.syncOffset(-20f)
        assertFalse(tracker.crossedThreshold)
        assertTrue(tracker.onDrag(-40f))
        assertEquals(-60f, tracker.offsetPx, 0.001f)
        assertTrue(tracker.crossedThreshold)
    }

    @Test
    fun formatReplyPreviewTextHandlesPlainMarkdownAttachmentAndFallback() {
        val plain = ChatMessage(id = "m1", author = "You", body = "Hello\n   world", isMine = true)
        assertEquals(
            "Hello world",
            formatReplyPreviewText(plain, attachmentLabel = "Attachment", fallbackLabel = "View original message"),
        )

        val markdown = ChatMessage(id = "m2", author = "You", body = "**Bold**\n\n`code`", isMine = true)
        assertEquals(
            "**Bold** `code`",
            formatReplyPreviewText(markdown, attachmentLabel = "Attachment", fallbackLabel = "View original message"),
        )

        val attachment = Attachment(
            id = "a1",
            name = "photo.png",
            mimeType = "image/png",
            sizeBytes = 1024L,
            state = AttachmentState.Available,
        )
        val pureAttachment = ChatMessage(
            id = "m3",
            author = "You",
            body = "",
            isMine = true,
            attachments = listOf(attachment),
        )
        assertEquals(
            "Attachment",
            formatReplyPreviewText(pureAttachment, attachmentLabel = "Attachment", fallbackLabel = "View original message"),
        )

        val textAndAttachment = ChatMessage(
            id = "m4",
            author = "You",
            body = "See attached",
            isMine = true,
            attachments = listOf(attachment),
        )
        assertEquals(
            "See attached",
            formatReplyPreviewText(textAndAttachment, attachmentLabel = "Attachment", fallbackLabel = "View original message"),
        )

        assertEquals(
            "View original message",
            formatReplyPreviewText(null, attachmentLabel = "Attachment", fallbackLabel = "View original message"),
        )
    }
}
