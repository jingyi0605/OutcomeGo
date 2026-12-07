package com.outcomego.features

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.DecayAnimationSpec
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animate
import androidx.compose.animation.rememberSplineBasedDecay
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val MAX_ZOOM = 5f
private const val DOUBLE_TAP_ZOOM = 2f

/** Up to this scale the content counts as fitted, and one-finger drags stay with the content. */
private const val FITTED_ZOOM = 1.01f

private val DOUBLE_TAP_DISTANCE = 48.dp

/** A zoom level and how far the content center sits from the viewport center, in pixels. */
internal data class Zoom(val scale: Float = 1f, val offset: Offset = Offset.Zero)

/**
 * The zoom and pan limits of [content] fitted inside a viewport; documents fill the viewport, images keep
 * their aspect ratio. Points are measured from the viewport center.
 *
 * Below 1x, which only documents with wide blocks reach, the content is instead laid out larger than the
 * viewport and shrunk from its corner to fill it.
 */
internal class ZoomBounds(private val viewport: Size, private val content: Size = viewport) {
    private val fitScale = min(viewport.width / content.width, viewport.height / content.height)
    private val fitted = Size(content.width * fitScale, content.height * fitScale)

    // Very tall or wide images need more than the usual zoom to fill the viewport.
    private val fillScale = max(viewport.width / fitted.width, viewport.height / fitted.height)
    private val doubleTapScale = max(DOUBLE_TAP_ZOOM, fillScale)

    // Always far enough to fill the viewport, and to show an image at one pixel per screen pixel.
    private val maxScale = maxOf(MAX_ZOOM, fillScale, 1f / fitScale)

    /** Zooms by [zoom] while keeping the content under [centroid] in place, then moves it by [pan]. */
    fun transform(current: Zoom, centroid: Offset, pan: Offset, zoom: Float, minScale: Float = 1f): Zoom {
        val scale = (current.scale * zoom).coerceIn(minScale, maxScale)
        val offset = centroid - (centroid - current.offset) * (scale / current.scale) + pan
        return Zoom(scale, clamp(offset, scale))
    }

    /** Moves the view by [delta] without changing the scale. */
    fun move(current: Zoom, delta: Offset): Zoom = Zoom(current.scale, clamp(current.offset + delta, current.scale))

    /** Where a double tap leads: into the tapped point from the fitted content, otherwise back to fit. */
    fun doubleTap(current: Zoom, tap: Offset): Zoom =
        if (current.scale in 1f / FITTED_ZOOM..FITTED_ZOOM) {
            transform(current, tap, Offset.Zero, doubleTapScale / current.scale)
        } else {
            Zoom()
        }

    /** The spot of a laid out document that shows at the screen [point]. */
    fun layoutPoint(current: Zoom, point: Offset): Offset {
        val half = Offset(viewport.width / 2f, viewport.height / 2f)
        return if (current.scale < 1f) (point + half) / current.scale else half + (point - current.offset) / current.scale
    }

    /** Screen pixels covered by one content pixel. */
    fun screenPixelsPerContentPixel(current: Zoom): Float = fitScale * current.scale

    /** The part of the content that is on screen, in content pixels. */
    fun visibleContent(current: Zoom): Rect {
        val ratio = screenPixelsPerContentPixel(current)
        val half = Offset(viewport.width / 2f, viewport.height / 2f)
        val middle = Offset(content.width / 2f, content.height / 2f)
        return Rect(middle + (-half - current.offset) / ratio, middle + (half - current.offset) / ratio)
            .intersect(Rect(Offset.Zero, content))
    }

    /** Whether a drag of [dx] would still move the content sideways, rather than push against its edge. */
    fun canMoveSideways(current: Zoom, dx: Float): Boolean =
        abs(clamp(current.offset + Offset(dx, 0f), current.scale).x - current.offset.x) > 0.5f

    /** The content can only move along an axis on which it overflows the viewport, and never past its edge. */
    private fun clamp(offset: Offset, scale: Float): Offset {
        val x = max(0f, (fitted.width * scale - viewport.width) / 2f)
        val y = max(0f, (fitted.height * scale - viewport.height) / 2f)
        return Offset(offset.x.coerceIn(-x, x), offset.y.coerceIn(-y, y))
    }
}

/** The live zoom of one viewport. [vertical] scrolls the whole content; [scrollers] are blocks within it. */
internal class ZoomController(
    private val bounds: ZoomBounds,
    private val vertical: ScrollableState? = null,
    private val scrollers: ZoomScrollers = ZoomScrollers.None,
) {
    var zoom by mutableStateOf(Zoom())
        private set

    private var fingers = 1

    /** The blocks under the fingers, which a zoomed drag scrolls first. */
    private var dragged = emptyList<ZoomScroller>()
    private var anchor: Anchor? = null

    fun visibleContent(): Rect = bounds.visibleContent(zoom)

    fun screenPixelsPerContentPixel(): Float = bounds.screenPixelsPerContentPixel(zoom)

    /** Whether a drag that has [travelled] this far is a sideways swipe past the edge of the content. */
    fun swipesPastSide(travelled: Offset): Boolean =
        abs(travelled.x) > abs(travelled.y) && !bounds.canMoveSideways(zoom, travelled.x)

    /** Starts a gesture with a finger landing at [point]. */
    fun grab(point: Offset) {
        fingers = 1
        dragged = scrollers.at(point)
        anchor = null
    }

    /** Applies one step of a pinch or drag made with [fingerCount] fingers. */
    fun transform(centroid: Offset, pan: Offset, factor: Float, fingerCount: Int = 1) {
        if (fingerCount != fingers) {
            // The centroid jumps when a finger joins or leaves, so take hold of the content afresh.
            fingers = fingerCount
            dragged = scrollers.at(centroid)
            anchor = null
        }
        val lowest = if (factor < 1f) min(scrollers.overviewScale(), zoom.scale.coerceAtMost(1f)) else min(zoom.scale, 1f)
        val zoomed = bounds.transform(zoom, centroid, Offset.Zero, factor, lowest)
        if (anchor == null && zoom.scale >= 1f && zoomed.scale >= 1f) {
            zoom = zoomed
            pan(pan)
        } else {
            // Zooming out resizes the layout, so scrolling is what keeps the content under the fingers.
            val held = anchor ?: Anchor(centroid).also { anchor = it }
            zoom = bounds.move(zoomed, pan)
            held.holdAt(centroid + pan)
        }
    }

    /**
     * Moves by [delta] screen pixels. Blocks under the fingers scroll first, then the document, and the
     * zoomed view takes what is left, so every part stays reachable.
     */
    private fun pan(delta: Offset) {
        // Scrollers sit inside the scaled layer: they move in its smaller pixels, against the drag.
        val wanted = -delta / zoom.scale
        var x = wanted.x
        var y = wanted.y
        dragged.forEach { block ->
            x -= block.horizontal?.dispatchRawDelta(x) ?: 0f
            y -= block.vertical?.dispatchRawDelta(y) ?: 0f
        }
        y -= vertical?.dispatchRawDelta(y) ?: 0f
        zoom = bounds.move(zoom, delta + (wanted - Offset(x, y)) * zoom.scale)
    }

    /** Keeps gliding after a drag is released. */
    suspend fun fling(velocity: Offset, decay: DecayAnimationSpec<Offset>) {
        var travelled = Offset.Zero
        Animatable(Offset.Zero, Offset.VectorConverter).animateDecay(velocity, decay) {
            pan(value - travelled)
            travelled = value
        }
    }

    /** Catches up with the last layout after a pinch, as scroll ranges only follow it a frame later. */
    suspend fun settle() {
        val held = anchor ?: return
        withFrameNanos {}
        held.hold()
    }

    suspend fun doubleTap(tap: Offset) {
        val start = zoom
        val target = bounds.doubleTap(start, tap)
        anchor = if (start.scale < 1f) Anchor(tap) else null
        animate(0f, 1f) { progress, _ ->
            zoom = Zoom(
                scale = start.scale + (target.scale - start.scale) * progress,
                offset = lerp(start.offset, target.offset, progress),
            )
            anchor?.hold()
        }
        settle()
    }

    /** The spot of the content at [point], remembered so that scrolling can bring it back under the fingers. */
    private inner class Anchor(private var point: Offset) {
        private val spot = bounds.layoutPoint(zoom, point)
        private val across = scrollers.anchoredAt(point)
            .mapNotNull { it.horizontal as? ScrollState }
            .map { it to it.value + spot.x }
        private val along = (vertical as? ScrollState)?.let { it to it.value + spot.y }

        fun holdAt(next: Offset) {
            point = next
            hold()
        }

        fun hold() {
            val now = bounds.layoutPoint(zoom, point)
            across.forEach { (scroll, held) -> scroll.dispatchRawDelta(held - now.x - scroll.value) }
            along?.let { (scroll, held) -> scroll.dispatchRawDelta(held - now.y - scroll.value) }
        }
    }
}

/**
 * Watches the initial pass, ahead of the content. It claims pinches, and drags while zoomed. Everything else
 * reaches the content untouched, so at the fitted size it scrolls, selects text and takes taps as usual.
 * A zoomed drag that [handsOver] accepts is likewise left alone, for a surrounding pager.
 */
private suspend fun PointerInputScope.detectZoomGestures(
    selectableText: Boolean,
    isZoomed: () -> Boolean,
    handsOver: (travelled: Offset) -> Boolean,
    onStart: (point: Offset) -> Unit,
    onTransform: (centroid: Offset, pan: Offset, factor: Float, fingers: Int) -> Unit,
    onFling: (velocity: Offset) -> Unit,
    onPinchEnd: () -> Unit,
    onDoubleTap: (Offset) -> Unit,
    onSingleTap: (() -> Unit)? = null,
) = coroutineScope {
    var previousTap: PointerInputChange? = null
    var pendingSingleTap: Job? = null
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        pendingSingleTap?.cancel()
        pendingSingleTap = null
        val center = Offset(size.width / 2f, size.height / 2f)
        onStart(down.position - center)
        val velocity = VelocityTracker().apply { addPointerInputChange(down) }
        var last = down
        var travelled = Offset.Zero
        var pinched = false
        var claimed = false
        var handedOver = false
        do {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            event.changes.firstOrNull { it.id == down.id }?.let {
                velocity.addPointerInputChange(it)
                last = it
            }
            if (event.changes.count { it.pressed } > 1) pinched = true
            val pan = event.calculatePan()
            if (!claimed) {
                travelled += pan
                // A drag that follows a long press extends the text selection instead.
                val selecting = selectableText &&
                    event.changes.first().uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis
                val dragging = !selecting && isZoomed() && travelled.getDistance() > viewConfiguration.touchSlop
                // Once handed over, a drag stays handed over until the fingers lift.
                if (dragging && !handedOver) handedOver = handsOver(travelled)
                claimed = pinched || (dragging && !handedOver)
            }
            if (claimed) {
                val factor = event.calculateZoom()
                // There is no centroid once every finger has lifted, but then nothing has changed either.
                if (factor != 1f || pan != Offset.Zero) {
                    val fingers = event.changes.count { it.pressed && it.previousPressed }
                    onTransform(event.calculateCentroid(useCurrent = false) - center, pan, factor, fingers)
                }
                event.changes.forEach { if (it.positionChanged()) it.consume() }
            }
        } while (event.changes.any { it.pressed })

        val first = previousTap
        previousTap = null
        if (claimed) {
            // A pinch ends where the fingers leave it; only a one-finger drag keeps gliding.
            if (pinched) onPinchEnd() else velocity.calculateVelocity().let { onFling(Offset(it.x, it.y)) }
        } else if (
            travelled.getDistance() <= viewConfiguration.touchSlop &&
            last.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis
        ) {
            val doubled = first != null &&
                down.uptimeMillis - first.uptimeMillis <= viewConfiguration.doubleTapTimeoutMillis &&
                (down.position - first.position).getDistance() <= DOUBLE_TAP_DISTANCE.toPx()
            if (doubled) {
                onDoubleTap(down.position - center)
            } else {
                previousTap = last
                if (onSingleTap != null) {
                    pendingSingleTap = launch {
                        delay(viewConfiguration.doubleTapTimeoutMillis)
                        previousTap = null
                        onSingleTap()
                    }
                }
            }
        }
    }
}

/**
 * Fills the viewport with [content] and lets it be pinched, dragged while zoomed, and double-tapped.
 * Blocks inside that use [zoomScroller] scroll under a zoomed drag, and wide ones allow zooming out to fit.
 * Content that cannot be scaled as a Compose layer passes [transformContent] false and applies the zoom itself.
 * Inside a pager, [yieldsSideSwipes] lets a swipe past the side of zoomed content turn the page.
 */
@Composable
internal fun ZoomableViewport(
    resetKey: Any,
    modifier: Modifier = Modifier,
    contentSize: Size? = null,
    vertical: ScrollableState? = null,
    selectableText: Boolean = false,
    transformContent: Boolean = true,
    yieldsSideSwipes: Boolean = false,
    onTap: (() -> Unit)? = null,
    content: @Composable (ZoomController) -> Unit,
) {
    BoxWithConstraints(modifier.clipToBounds()) {
        val viewport = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        val scrollers = remember { RegisteredZoomScrollers() }
        // New content or a resized viewport starts again from the fitted size.
        val controller = remember(resetKey, viewport, contentSize, vertical) {
            ZoomController(ZoomBounds(viewport, contentSize ?: viewport), vertical, scrollers)
        }
        val scope = rememberCoroutineScope()
        val decay = rememberSplineBasedDecay<Offset>()
        val currentOnTap by rememberUpdatedState(onTap)
        val hasTap = onTap != null
        // How far the layout is spread beyond the viewport: only below 1x.
        val shrink by remember(controller) { derivedStateOf { controller.zoom.scale.coerceAtMost(1f) } }
        // The detector sits outside the scaled layer, so it reports untransformed viewport coordinates.
        Box(
            Modifier
                .fillMaxSize()
                .onGloballyPositioned { scrollers.viewport = it }
                .pointerInput(controller, selectableText, yieldsSideSwipes, hasTap) {
                    var motion: Job? = null
                    detectZoomGestures(
                        selectableText = selectableText,
                        isZoomed = { controller.zoom.scale > FITTED_ZOOM },
                        handsOver = { yieldsSideSwipes && controller.swipesPastSide(it) },
                        onStart = {
                            motion?.cancel()
                            controller.grab(it)
                        },
                        onTransform = controller::transform,
                        onFling = { motion = scope.launch { controller.fling(it, decay) } },
                        onPinchEnd = { motion = scope.launch { controller.settle() } },
                        onDoubleTap = { motion = scope.launch { controller.doubleTap(it) } },
                        onSingleTap = if (hasTap) {
                            { currentOnTap?.invoke() }
                        } else {
                            null
                        },
                    )
                },
        ) {
            val layer = if (!transformContent) Modifier else Modifier.layout { measurable, constraints ->
                val width = (constraints.maxWidth / shrink).roundToInt()
                val height = (constraints.maxHeight / shrink).roundToInt()
                scrollers.viewportWidth = constraints.maxWidth.toFloat()
                scrollers.laidOutWidth = width.toFloat()
                val placeable = measurable.measure(Constraints.fixed(width, height))
                layout(constraints.maxWidth, constraints.maxHeight) {
                    placeable.placeWithLayer(0, 0) {
                        val zoom = controller.zoom
                        transformOrigin = if (zoom.scale < 1f) TransformOrigin(0f, 0f) else TransformOrigin.Center
                        scaleX = zoom.scale
                        scaleY = zoom.scale
                        translationX = zoom.offset.x
                        translationY = zoom.offset.y
                    }
                }
            }
            CompositionLocalProvider(LocalZoomScrollers provides scrollers.takeIf { transformContent }) {
                Box(Modifier.fillMaxSize().then(layer)) { content(controller) }
            }
        }
    }
}
