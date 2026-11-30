package com.outcomego.features

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ZoomableTest {

    // A landscape image fitted into a portrait viewport: 1000x500 on screen, with bars above and below.
    private val image = ZoomBounds(viewport = Size(1000f, 2000f), content = Size(2000f, 1000f))

    private fun assertZoom(scale: Float, x: Float, y: Float, actual: Zoom) {
        assertEquals(scale, actual.scale, 0.001f)
        assertEquals(x, actual.offset.x, 0.001f)
        assertEquals(y, actual.offset.y, 0.001f)
    }

    /** A scroller that stops at both ends, like a document or a page list. */
    private class Scroller(private val max: Float) {
        var position = 0f
        val state = ScrollableState { delta ->
            val next = (position + delta).coerceIn(0f, max)
            (next - position).also { position = next }
        }
    }

    /** Blocks that show everywhere above the viewport center, and nowhere below it. */
    private fun blocks(
        horizontal: ScrollableState? = null,
        vertical: ScrollableState? = null,
        overview: Float = 1f,
    ) = object : ZoomScrollers {
        val block = ZoomScroller(horizontal, vertical)
        override fun at(point: Offset) = if (point.y <= 0f) listOf(block) else emptyList()
        override fun overviewScale() = overview
    }

    @Test
    fun pinchKeepsTheContentUnderTheCentroidInPlace() {
        val zoomed = image.transform(Zoom(), centroid = Offset(100f, 0f), pan = Offset.Zero, zoom = 3f)
        assertZoom(3f, -200f, 0f, zoomed)
    }

    @Test
    fun scaleStaysBetweenFitAndTheMaximum() {
        // The image has to reach 4x to fill the viewport height, which is below the 5x maximum.
        assertZoom(5f, 0f, 0f, image.transform(Zoom(), Offset.Zero, Offset.Zero, zoom = 50f))
        assertZoom(1f, 0f, 0f, image.transform(Zoom(3f, Offset(400f, 0f)), Offset.Zero, Offset.Zero, zoom = 0.1f))
    }

    @Test
    fun fittedImageDoesNotMove() {
        assertZoom(1f, 0f, 0f, image.transform(Zoom(), Offset.Zero, pan = Offset(300f, -300f), zoom = 1f))
    }

    @Test
    fun dragStopsAtTheImageEdgesAndIgnoresAxesThatDoNotOverflow() {
        // At 3x the image is 3000x1500: it overflows horizontally by 1000 on each side, but not vertically.
        val current = Zoom(3f)
        assertZoom(3f, 250f, 0f, image.transform(current, Offset.Zero, pan = Offset(250f, 250f), zoom = 1f))
        assertZoom(3f, -1000f, 0f, image.transform(current, Offset.Zero, pan = Offset(-5000f, 0f), zoom = 1f))
    }

    @Test
    fun doubleTapZoomsIntoTheTappedPointAndThenReturnsToFit() {
        // Filling the 2000px height takes 4x.
        val zoomed = image.doubleTap(Zoom(), tap = Offset(100f, 0f))
        assertZoom(4f, -300f, 0f, zoomed)
        assertZoom(1f, 0f, 0f, image.doubleTap(zoomed, tap = Offset(100f, 0f)))
    }

    @Test
    fun doubleTapDoublesContentThatAlreadyFillsTheViewport() {
        val document = ZoomBounds(viewport = Size(1000f, 2000f))
        assertZoom(2f, 0f, 0f, document.doubleTap(Zoom(), Offset.Zero))
    }

    @Test
    fun veryTallImagesCanZoomUntilTheyFillTheWidth() {
        // A long screenshot is only 100px wide when fitted, so filling the width takes 10x.
        val tall = ZoomBounds(viewport = Size(1000f, 2000f), content = Size(500f, 10_000f))
        assertZoom(10f, 0f, 0f, tall.doubleTap(Zoom(), Offset.Zero))
        assertZoom(10f, 0f, 0f, tall.transform(Zoom(), Offset.Zero, Offset.Zero, zoom = 50f))
    }

    @Test
    fun zoomedDragScrollsTheDocumentBeforeMovingTheView() {
        val page = Scroller(max = 3000f)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), vertical = page.state)
        controller.transform(Offset.Zero, Offset.Zero, factor = 2f)

        controller.transform(Offset.Zero, pan = Offset(0f, -100f), factor = 1f)
        // 100 screen pixels are 50 document pixels at 2x.
        assertEquals(50f, page.position, 0.001f)
        assertZoom(2f, 0f, 0f, controller.zoom)
    }

    @Test
    fun zoomedDragReachesBothEndsOfTheDocument() {
        val page = Scroller(max = 3000f)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), vertical = page.state)
        controller.transform(Offset.Zero, Offset.Zero, factor = 2f)

        controller.transform(Offset.Zero, pan = Offset(0f, -100_000f), factor = 1f)
        assertEquals(3000f, page.position, 0.001f)
        assertZoom(2f, 0f, -1000f, controller.zoom)

        controller.transform(Offset.Zero, pan = Offset(0f, 100_000f), factor = 1f)
        assertEquals(0f, page.position, 0.001f)
        assertZoom(2f, 0f, 1000f, controller.zoom)
    }

    @Test
    fun zoomedDragCarriesAWideTableAndThenTheView() {
        val table = Scroller(max = 200f)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), scrollers = blocks(table.state))
        controller.grab(Offset.Zero)
        controller.transform(Offset.Zero, Offset.Zero, factor = 2f)

        controller.transform(Offset.Zero, pan = Offset(-500f, 0f), factor = 1f)
        assertEquals(200f, table.position, 0.001f)
        assertZoom(2f, -100f, 0f, controller.zoom)
    }

    @Test
    fun largeImagesCanZoomToOnePixelPerScreenPixel() {
        // Fitted 8x down, which is beyond the usual 5x maximum.
        val photo = ZoomBounds(viewport = Size(1000f, 2000f), content = Size(8000f, 6000f))
        assertZoom(8f, 0f, 0f, photo.transform(Zoom(), Offset.Zero, Offset.Zero, zoom = 50f))
    }

    @Test
    fun visibleContentFollowsZoomAndPan() {
        assertEquals(Rect(0f, 0f, 2000f, 1000f), image.visibleContent(Zoom()))
        // At 4x each content pixel covers 2 screen pixels; moving right reveals what is further left.
        assertEquals(Rect(250f, 0f, 750f, 1000f), image.visibleContent(Zoom(4f, Offset(1000f, 0f))))
    }

    @Test
    fun sideSwipesAreHandedOverOnlyAtTheEdge() {
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f), content = Size(2000f, 1000f)))
        controller.transform(Offset.Zero, Offset.Zero, factor = 3f)
        assertFalse(controller.swipesPastSide(Offset(-40f, 0f)))

        controller.transform(Offset.Zero, pan = Offset(-5000f, 0f), factor = 1f)
        assertTrue(controller.swipesPastSide(Offset(-40f, 5f)))
        // Back towards the middle, or mostly vertical, stays with the image.
        assertFalse(controller.swipesPastSide(Offset(40f, 0f)))
        assertFalse(controller.swipesPastSide(Offset(-30f, 40f)))
    }

    private val screenshot = IntSize(1080, 20_000)

    @Test
    fun noTilesWhileThePreviewIsSharpEnough() {
        // The 135px preview covers a fitted screenshot 108px wide.
        assertTrue(detailTiles(screenshot, 135, Rect(0f, 0f, 1080f, 20_000f), screenPerSource = 0.1f).isEmpty())
    }

    @Test
    fun zoomedLongScreenshotDecodesTheVisibleStripsAtFullResolution() {
        val tiles = detailTiles(screenshot, 135, Rect(0f, 5200f, 1080f, 7200f), screenPerSource = 1f)
        assertTrue(tiles.all { it.sample == 1 })
        // Whole width, 1000px rows, the one under the middle of the view first.
        assertEquals(IntRect(0, 6000, 1080, 7000), tiles.first().region)
        assertEquals(listOf(5000, 6000, 7000), tiles.map { it.region.top }.sorted())
    }

    @Test
    fun tilesUseTheCoarsestSampleThatStaysSharp() {
        val tiles = detailTiles(screenshot, 135, Rect(0f, 0f, 1080f, 8000f), screenPerSource = 0.25f)
        assertTrue(tiles.all { it.sample == 4 })
        assertEquals(listOf(0, 4000), tiles.map { it.region.top }.sorted())
    }

    @Test
    fun tilesCoverALargePhotoWithoutGapsAndEndAtItsEdges() {
        val source = IntSize(12_001, 9001)
        val tiles = detailTiles(source, 3000, Rect(0f, 0f, 12_001f, 9001f), screenPerSource = 0.5f)
        assertEquals(12_001L * 9001L, tiles.sumOf { it.region.width.toLong() * it.region.height })
        assertEquals(12_001, tiles.maxOf { it.region.right })
        assertEquals(9001, tiles.maxOf { it.region.bottom })
        assertTrue(tiles.all { it.region.left % it.sample == 0 && it.region.top % it.sample == 0 })
    }

    @Test
    fun downwardDragClosesThePreviewWhenFarOrFlicked() {
        assertTrue(dismissesPreview(dragged = 120f, velocity = 0f))
        assertTrue(dismissesPreview(dragged = 40f, velocity = 1200f))
        assertFalse(dismissesPreview(dragged = 80f, velocity = 200f))
        assertFalse(dismissesPreview(dragged = 10f, velocity = 3000f))
    }

    @Test
    fun zoomedDragScrollsTheBlockUnderTheFingerBeforeThePage() {
        val code = Scroller(max = 30f)
        val page = Scroller(max = 3000f)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), page.state, blocks(vertical = code.state))
        controller.grab(Offset(0f, -10f))
        controller.transform(Offset(0f, -10f), Offset.Zero, factor = 2f)
        val before = page.position

        controller.transform(Offset(0f, -10f), pan = Offset(0f, -100f), factor = 1f)
        assertEquals(30f, code.position, 0.001f)
        assertEquals(before + 20f, page.position, 0.001f)
    }

    @Test
    fun zoomedDragAwayFromABlockLeavesItAlone() {
        val table = Scroller(max = 200f)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), scrollers = blocks(table.state))
        controller.grab(Offset(0f, 300f))
        controller.transform(Offset(0f, 300f), Offset.Zero, factor = 2f)

        controller.transform(Offset(0f, 300f), pan = Offset(-100f, 0f), factor = 1f)
        assertEquals(0f, table.position, 0.001f)
        assertEquals(-100f, controller.zoom.offset.x, 0.001f)
    }

    @Test
    fun onlyContentWiderThanTheViewportZoomsOut() {
        val narrow = ZoomController(ZoomBounds(Size(1000f, 2000f)))
        narrow.transform(Offset.Zero, Offset.Zero, factor = 0.1f, fingerCount = 2)
        assertZoom(1f, 0f, 0f, narrow.zoom)

        val wide = ZoomController(ZoomBounds(Size(1000f, 2000f)), scrollers = blocks(overview = 0.4f))
        wide.transform(Offset.Zero, Offset.Zero, factor = 0.1f, fingerCount = 2)
        assertZoom(0.4f, 0f, 0f, wide.zoom)
        // Zooming in and out again from there stays within the same limit.
        wide.transform(Offset.Zero, Offset.Zero, factor = 2f, fingerCount = 2)
        assertZoom(0.8f, 0f, 0f, wide.zoom)
        wide.transform(Offset.Zero, Offset.Zero, factor = 0.1f, fingerCount = 2)
        assertZoom(0.4f, 0f, 0f, wide.zoom)
    }

    @Test
    fun pinchingOutAndBackReturnsToTheSameSpot() {
        val page = ScrollState(500)
        val table = ScrollState(300)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), page, blocks(table, overview = 0.5f))
        controller.transform(Offset.Zero, Offset.Zero, factor = 0.5f, fingerCount = 2)
        assertEquals(0, page.value)
        assertEquals(0, table.value)

        controller.transform(Offset.Zero, Offset.Zero, factor = 2f, fingerCount = 2)
        assertEquals(500, page.value)
        assertEquals(300, table.value)
    }

    @Test
    fun liftingOneFingerOfAPinchDoesNotJump() {
        val page = ScrollState(500)
        val controller = ZoomController(ZoomBounds(Size(1000f, 2000f)), page, blocks(overview = 0.5f))
        controller.transform(Offset.Zero, Offset.Zero, factor = 0.8f, fingerCount = 2)
        val position = page.value

        // The centroid moves to the remaining finger without anything having been dragged.
        controller.transform(Offset(200f, 600f), Offset.Zero, factor = 1f, fingerCount = 1)
        assertEquals(position, page.value)
    }

    @Test
    fun doubleTapReturnsFromTheOverviewToFit() {
        assertZoom(1f, 0f, 0f, ZoomBounds(Size(1000f, 2000f)).doubleTap(Zoom(0.4f), Offset(100f, 100f)))
    }

    @Test
    fun overviewScaleFitsTheWidestBlock() {
        assertEquals(0.5f, overviewScale(viewport = 1000f, laidOut = 1000f, overflow = 1000f), 0.001f)
        // Once spread far enough that nothing overflows, there is nothing further to zoom out to.
        assertEquals(0.5f, overviewScale(viewport = 1000f, laidOut = 2000f, overflow = 0f), 0.001f)
        assertEquals(1f, overviewScale(viewport = 1000f, laidOut = 1000f, overflow = 0f), 0.001f)
        assertEquals(0.08f, overviewScale(viewport = 1000f, laidOut = 1000f, overflow = 100_000f), 0.001f)
    }
}
