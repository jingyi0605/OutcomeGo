package com.outcomego.features

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned

/** How far out wide documents can be zoomed: enough for a 30-column sheet on a narrow phone. */
private const val MIN_OVERVIEW_ZOOM = 0.08f

/** A block inside zoomable content that scrolls on its own, such as a wide table or a code block. */
internal class ZoomScroller(val horizontal: ScrollableState? = null, val vertical: ScrollableState? = null) {
    var coordinates: LayoutCoordinates? = null
}

/** What a zoomable viewport knows about the scrolling blocks inside it. Points are measured from its center. */
internal interface ZoomScrollers {
    /** The blocks showing at [point]. */
    fun at(point: Offset): List<ZoomScroller> = emptyList()

    /** The blocks to hold in place while zooming at [point]. */
    fun anchoredAt(point: Offset): List<ZoomScroller> = at(point)

    /** The scale at which the widest block fits the viewport; 1 when none is wider than it. */
    fun overviewScale(): Float = 1f

    object None : ZoomScrollers
}

/** The scale that fits content [overflow] pixels wider than its [laidOut] width into the [viewport] width. */
internal fun overviewScale(viewport: Float, laidOut: Float, overflow: Float): Float =
    (viewport / (laidOut + overflow)).coerceIn(MIN_OVERVIEW_ZOOM, 1f)

/** The blocks that have registered themselves with one viewport. */
internal class RegisteredZoomScrollers : ZoomScrollers {
    private val scrollers = mutableListOf<ZoomScroller>()

    var viewport: LayoutCoordinates? = null

    // Both come from the same layout pass; the content is laid out wider than the viewport when zoomed out.
    var viewportWidth = 1f
    var laidOutWidth = 1f

    fun add(scroller: ZoomScroller) {
        scrollers += scroller
    }

    fun remove(scroller: ZoomScroller) {
        scrollers -= scroller
    }

    override fun at(point: Offset): List<ZoomScroller> {
        val view = viewport?.takeIf { it.isAttached } ?: return emptyList()
        val position = point + Offset(view.size.width / 2f, view.size.height / 2f)
        return scrollers.filter { scroller ->
            val block = scroller.coordinates?.takeIf { it.isAttached }
            block != null && view.localBoundingBoxOf(block).contains(position)
        }
    }

    // A lone block, like a sheet's table, is the one meant even when the fingers miss it.
    override fun anchoredAt(point: Offset): List<ZoomScroller> = at(point).ifEmpty { listOfNotNull(scrollers.singleOrNull()) }

    override fun overviewScale(): Float {
        // A scroll state that has not been measured yet reports the largest possible range.
        val overflow = scrollers.maxOfOrNull { scroller ->
            (scroller.horizontal as? ScrollState)?.maxValue?.takeIf { it != Int.MAX_VALUE } ?: 0
        } ?: 0
        return overviewScale(viewportWidth, laidOutWidth, overflow.toFloat())
    }
}

internal val LocalZoomScrollers = staticCompositionLocalOf<RegisteredZoomScrollers?> { null }

/**
 * Tells a surrounding zoomable viewport about a block that scrolls on its own; does nothing elsewhere.
 * Goes before the scroll modifiers, so that it covers the part of the block that shows.
 */
@Composable
internal fun Modifier.zoomScroller(horizontal: ScrollState? = null, vertical: ScrollState? = null): Modifier {
    val registry = LocalZoomScrollers.current ?: return this
    val scroller = remember(horizontal, vertical) { ZoomScroller(horizontal, vertical) }
    DisposableEffect(registry, scroller) {
        registry.add(scroller)
        onDispose { registry.remove(scroller) }
    }
    return onGloballyPositioned { scroller.coordinates = it }
}
