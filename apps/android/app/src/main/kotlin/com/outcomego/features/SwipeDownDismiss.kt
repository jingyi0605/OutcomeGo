package com.outcomego.features

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableFloatState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import kotlin.math.abs
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

// The same distances, in dp, and speed, in dp per second, as the iOS photo viewer.
private const val DISMISS_DISTANCE = 100f
private const val DISMISS_FLICK_DISTANCE = 24f
private const val DISMISS_FLICK_VELOCITY = 900f

/** Whether releasing a downward drag closes the preview: it went far enough, or was flicked. */
internal fun dismissesPreview(dragged: Float, velocity: Float): Boolean =
    dragged > DISMISS_DISTANCE || (dragged > DISMISS_FLICK_DISTANCE && velocity > DISMISS_FLICK_VELOCITY)

/**
 * Detects a one-finger downward drag that closes a preview. [offset] follows the finger, for the caller to
 * draw with; it springs back if the drag falls short or another gesture takes over. Apply it outside what moves.
 */
@Composable
internal fun swipeDownToDismiss(offset: MutableFloatState, enabled: Boolean, onDismiss: () -> Unit): Modifier {
    val scope = rememberCoroutineScope()
    val dismiss by rememberUpdatedState(onDismiss)
    if (!enabled) return Modifier
    return Modifier.pointerInput(offset) {
        var settling: Job? = null
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val velocity = VelocityTracker().apply { addPointerInputChange(down) }
            var travelled = Offset.Zero
            var dragging = false
            var released = false
            while (true) {
                val event = awaitPointerEvent()
                val change = event.changes.first()
                // A second finger, the pager, or the zoomed photo takes the gesture away.
                if (event.changes.size > 1 || change.isConsumed) break
                velocity.addPointerInputChange(change)
                if (!change.pressed) {
                    released = true
                    break
                }
                var delta = change.positionChange()
                if (!dragging) {
                    travelled += delta
                    if (travelled.getDistance() <= viewConfiguration.touchSlop) continue
                    if (travelled.y <= abs(travelled.x)) break
                    settling?.cancel()
                    dragging = true
                    // The distance spent recognising the drag does not move the photo.
                    delta = Offset.Zero
                }
                offset.floatValue = (offset.floatValue + delta.y).coerceAtLeast(0f)
                change.consume()
            }
            if (!dragging) return@awaitEachGesture
            val closes = released &&
                dismissesPreview(offset.floatValue.toDp().value, velocity.calculateVelocity().y.toDp().value)
            val height = size.height.toFloat()
            settling = scope.launch {
                // Closing carries the photo off the screen first.
                animate(offset.floatValue, if (closes) height else 0f, animationSpec = tween(180)) { value, _ ->
                    offset.floatValue = value
                }
                if (closes) dismiss()
            }
        }
    }
}
