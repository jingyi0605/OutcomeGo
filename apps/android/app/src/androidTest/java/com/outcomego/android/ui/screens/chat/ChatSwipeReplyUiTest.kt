package com.outcomego.android.ui.screens.chat

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.dp
import com.outcomego.android.data.ChatMessage
import com.outcomego.android.data.Delivery
import com.outcomego.android.ui.OutcomeGoTheme
import com.outcomego.features.Attachment
import com.outcomego.features.AttachmentState
import com.outcomego.features.FeatureOperationState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import kotlin.math.abs

class ChatSwipeReplyUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun renderBubble(
        message: ChatMessage,
        streaming: Boolean = false,
        replyOriginal: ChatMessage? = null,
        onReply: (String) -> Unit = {},
        onOpenOriginal: (String) -> Unit = {},
        onBack: () -> Unit = {},
    ) {
        composeRule.setContent {
            OutcomeGoTheme {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .pointerInput(onBack) {
                            val trigger = 72.dp.toPx()
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = false)
                                var totalX = 0f
                                var totalY = 0f
                                do {
                                    val event = awaitPointerEvent()
                                    if (event.changes.size != 1 || event.changes.any { it.isConsumed }) return@awaitEachGesture
                                    val change = event.changes[0]
                                    val moved = change.positionChange()
                                    totalX += moved.x
                                    totalY += moved.y
                                    if (totalX >= trigger && totalX > abs(totalY) * 2f) {
                                        onBack()
                                        return@awaitEachGesture
                                    }
                                } while (change.pressed)
                            }
                        },
                ) {
                    MessageBubble(
                        message = message,
                        onRetry = {},
                        isTarget = false,
                        operation = FeatureOperationState.Idle,
                        onDownload = { _, _ -> },
                        onSaveAttachment = { _, _ -> },
                        onShareAttachment = {},
                        onForwardAttachment = {},
                        onAction = { _, _, _ -> },
                        onReaction = { _, _ -> },
                        onMessageAction = { _, _ -> },
                        onContext = {},
                        onReply = onReply,
                        onOpenRoutine = {},
                        replyOriginal = replyOriginal,
                        onOpenOriginal = onOpenOriginal,
                        streaming = streaming,
                    )
                }
            }
        }
    }

    @Test
    fun botSentMessageSwipeLeftTriggersReplyAndNotBack() {
        val message = ChatMessage(id = "bot-1", author = "Bot", body = "Hello from bot", isMine = false, delivery = Delivery.SENT)
        var repliedId: String? = null
        var backTriggered = false
        renderBubble(message, onReply = { repliedId = it }, onBack = { backTriggered = true })

        composeRule.onNodeWithTag("message-row-${message.body.hashCode()}").performTouchInput {
            swipeLeft(startX = centerX, endX = centerX - 350f)
        }
        composeRule.waitForIdle()
        assertEquals("bot-1", repliedId)
        assertFalse(backTriggered)
    }

    @Test
    fun ownSentMessageSwipeLeftTriggersReplyAndNotBack() {
        val message = ChatMessage(id = "mine-1", author = "You", body = "My own message", isMine = true, delivery = Delivery.SENT)
        var repliedId: String? = null
        var backTriggered = false
        renderBubble(message, onReply = { repliedId = it }, onBack = { backTriggered = true })

        composeRule.onNodeWithTag("message-row-${message.body.hashCode()}").performTouchInput {
            swipeLeft(startX = centerX, endX = centerX - 350f)
        }
        composeRule.waitForIdle()
        assertEquals("mine-1", repliedId)
        assertFalse(backTriggered)
    }

    @Test
    fun sendingAndStreamingMessagesDoNotTriggerReply() {
        val sending = ChatMessage(id = "mine-sending", author = "You", body = "Sending now", isMine = true, delivery = Delivery.SENDING)
        var repliedId: String? = null
        renderBubble(sending, onReply = { repliedId = it })

        composeRule.onNodeWithTag("message-row-${sending.body.hashCode()}").performTouchInput {
            swipeLeft(startX = centerX, endX = centerX - 350f)
        }
        composeRule.waitForIdle()
        assertEquals(null, repliedId)
    }

    @Test
    fun swipeRightTriggersBackAndNotReply() {
        val message = ChatMessage(id = "mine-2", author = "You", body = "Swipe right test", isMine = true, delivery = Delivery.SENT)
        var repliedId: String? = null
        var backTriggered = false
        renderBubble(message, onReply = { repliedId = it }, onBack = { backTriggered = true })

        composeRule.onNodeWithTag("message-row-${message.body.hashCode()}").performTouchInput {
            swipeRight(startX = left + 10f, endX = right - 10f)
        }
        composeRule.waitForIdle()
        assertEquals(null, repliedId)
        assertTrue(backTriggered)
    }

    @Test
    fun holdingEitherAttachmentOffersReplyToItsMessage() {
        val photo = Attachment(id = "photo", name = "photo.png", mimeType = "image/png",
            sizeBytes = 10, state = AttachmentState.Available)
        val pdf = photo.copy(id = "pdf", name = "notes.pdf", mimeType = "application/pdf")
        val message = ChatMessage(id = "original", author = "Bot", body = "", isMine = false,
            delivery = Delivery.SENT, attachments = listOf(photo, pdf))
        val replies = mutableListOf<String>()
        renderBubble(message, onReply = { replies.add(it) })

        for (attachment in message.attachments) {
            composeRule.onNodeWithTag("attachment-card-${attachment.id}").performTouchInput { longClick() }
            composeRule.onNodeWithTag("attachment-reply").performClick()
        }
        assertEquals(listOf(message.id, message.id), replies)
    }

    @Test
    fun replyPreviewAndQuoteWorkForOwnMessageWithAttachment() {
        val attachment = Attachment(
            id = "att-1",
            name = "spec.pdf",
            mimeType = "application/pdf",
            sizeBytes = 2048L,
            state = AttachmentState.Available,
        )
        val original = ChatMessage(
            id = "mine-att",
            author = "You",
            body = "",
            isMine = true,
            delivery = Delivery.SENT,
            attachments = listOf(attachment),
        )
        val reply = ChatMessage(
            id = "mine-reply",
            author = "You",
            body = "Following up",
            isMine = true,
            delivery = Delivery.SENT,
            replyToMessageId = original.id,
        )
        var openedOriginalId: String? = null
        composeRule.setContent {
            OutcomeGoTheme {
                Column {
                    ReplyPreviewBar(target = original, onCancel = {})
                    MessageBubble(
                        message = reply,
                        onRetry = {},
                        isTarget = false,
                        operation = FeatureOperationState.Idle,
                        onDownload = { _, _ -> },
                        onSaveAttachment = { _, _ -> },
                        onShareAttachment = {},
                        onForwardAttachment = {},
                        onAction = { _, _, _ -> },
                        onReaction = { _, _ -> },
                        onMessageAction = { _, _ -> },
                        onContext = {},
                        onReply = {},
                        onOpenRoutine = {},
                        replyOriginal = original,
                        onOpenOriginal = { openedOriginalId = it },
                    )
                }
            }
        }
        composeRule.onNodeWithTag("reply-preview").assertIsDisplayed()
        composeRule.onNodeWithTag("reply-quote").assertIsDisplayed().performClick()
        assertEquals("mine-att", openedOriginalId)
    }
}
