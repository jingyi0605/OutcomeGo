package com.outcomego.features

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Paint
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.structuralEqualityPolicy
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.toOffset
import kotlin.math.min
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

private const val PREVIEW_IMAGE_PX = 2048
private const val TILE_PX = 1024
private const val TILE_CACHE_BYTES = 48 * 1024 * 1024

/** A downsampled decode of the image at [path], which is [sourceSize] pixels at full resolution. */
internal class PreviewImage(val path: String, val bitmap: ImageBitmap, val sourceSize: IntSize)

/** Decodes a local image, downsampled to roughly [maxSizePx] on its longest edge. Blocks; null if unreadable. */
internal fun decodePreviewImage(context: Context, path: String, maxSizePx: Int): PreviewImage? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    openBitmapStream(context, path).use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSizePx) sample *= 2
    openBitmapStream(context, path).use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    }?.let { PreviewImage(path, it.asImageBitmap(), IntSize(bounds.outWidth, bounds.outHeight)) }
}.getOrNull()

/** The image to show full screen, decoded off the main thread. */
@Composable
internal fun rememberPreviewImage(path: String?): PreviewImage? {
    val context = LocalContext.current
    val image by produceState<PreviewImage?>(null, path) {
        value = path?.let { withContext(Dispatchers.IO) { decodePreviewImage(context, it, PREVIEW_IMAGE_PX) } }
    }
    return image?.takeIf { it.path == path }
}

/** A part of the full image, decoded to one pixel for every [sample] source pixels along each axis. */
internal data class ImageTile(val sample: Int, val region: IntRect)

/**
 * The tiles that draw the [visible] source pixels sharply when each covers [screenPerSource] screen pixels,
 * nearest the middle first. None are needed while the preview, [previewWidth] pixels wide, is sharp enough.
 */
internal fun detailTiles(source: IntSize, previewWidth: Int, visible: Rect, screenPerSource: Float): List<ImageTile> {
    if (visible.isEmpty || screenPerSource * source.width <= previewWidth) return emptyList()
    var sample = 1
    while (sample * 2 * screenPerSource <= 1f) sample *= 2
    val columns = tileSpans(source.width, sample, visible.left, visible.right)
    val rows = tileSpans(source.height, sample, visible.top, visible.bottom)
    return rows.flatMap { (top, bottom) -> columns.map { (left, right) -> ImageTile(sample, IntRect(left, top, right, bottom)) } }
        .sortedBy { (it.region.center.toOffset() - visible.center).getDistanceSquared() }
}

/** The start and end of the tiles along one axis that overlap [from] to [to]. A short side stays whole. */
private fun tileSpans(length: Int, sample: Int, from: Float, to: Float): List<Pair<Int, Int>> {
    val decoded = length / sample
    val count = if (decoded <= TILE_PX * 2) 1 else (decoded + TILE_PX - 1) / TILE_PX
    // Edges fall on whole decoded pixels, so neighbouring tiles meet exactly.
    val size = ((length + count - 1) / count + sample - 1) / sample * sample
    return (0 until length step size)
        .map { it to min(it + size, length) }
        .filter { (start, end) -> end > from && start < to }
}

/** A fitted image that can be zoomed, and stays sharp when a large one is zoomed into. */
@Composable
internal fun ZoomableImage(
    image: PreviewImage,
    contentDescription: String,
    modifier: Modifier = Modifier,
    onTap: (() -> Unit)? = null,
) {
    val source = Size(image.sourceSize.width.toFloat(), image.sourceSize.height.toFloat())
    ZoomableViewport(image, modifier, contentSize = source, yieldsSideSwipes = true, onTap = onTap) { controller ->
        Image(image.bitmap, contentDescription, Modifier.fillMaxSize())
        if (image.sourceSize.width > image.bitmap.width) ImageDetail(image, controller)
    }
}

/** Draws tiles of the full image over the preview, for the part that is zoomed into. */
@Composable
private fun ImageDetail(image: PreviewImage, controller: ZoomController) {
    val context = LocalContext.current
    // A tile that cannot be decoded is kept as null, so it is not tried over and over.
    val tiles = remember(image) { mutableStateMapOf<ImageTile, Bitmap?>() }
    val wanted = remember(image, controller) {
        derivedStateOf(structuralEqualityPolicy()) {
            val visible = controller.visibleContent()
            // A margin around the screen, so that short drags land on tiles that are already there.
            val margin = visible.minDimension / 8
            detailTiles(image.sourceSize, image.bitmap.width, visible.inflate(margin), controller.screenPixelsPerContentPixel())
        }
    }
    val detailed by remember(wanted) { derivedStateOf { wanted.value.isNotEmpty() } }
    LaunchedEffect(image, controller) {
        // The decoder holds a copy of the file, so it is only opened once detail is first needed.
        snapshotFlow { detailed }.first { it }
        val decoder = withContext(Dispatchers.IO) { openRegionDecoder(context, image.path) } ?: return@LaunchedEffect
        try {
            while (true) {
                // One tile at a time, always the most central one still missing from the current view.
                val tile = snapshotFlow { wanted.value.firstOrNull { it !in tiles } }.filterNotNull().first()
                tiles[tile] = withContext(Dispatchers.IO) { decoder.decode(tile) }
                trimTiles(tiles, wanted.value.toSet())
            }
        } finally {
            decoder.recycle()
        }
    }
    val paint = remember { Paint(Paint.FILTER_BITMAP_FLAG) }
    Canvas(Modifier.fillMaxSize()) {
        if (!detailed) return@Canvas
        val source = image.sourceSize
        val fit = min(size.width / source.width, size.height / source.height)
        translate((size.width - source.width * fit) / 2, (size.height - source.height * fit) / 2) {
            scale(fit, fit, pivot = Offset.Zero) {
                drawIntoCanvas { canvas ->
                    // Coarse tiles first, so that finer ones end up on top.
                    tiles.entries.sortedByDescending { it.key.sample }.forEach { (tile, bitmap) ->
                        val region = tile.region
                        if (bitmap != null) {
                            canvas.nativeCanvas.drawBitmap(
                                bitmap,
                                null,
                                android.graphics.Rect(region.left, region.top, region.right, region.bottom),
                                paint,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Drops tiles that have left the view once the cache outgrows its budget. */
private fun trimTiles(tiles: MutableMap<ImageTile, Bitmap?>, wanted: Set<ImageTile>) {
    var bytes = tiles.values.sumOf { it?.allocationByteCount ?: 0 }
    tiles.keys.filter { it !in wanted }.forEach { tile ->
        if (bytes <= TILE_CACHE_BYTES) return
        bytes -= tiles.remove(tile)?.allocationByteCount ?: 0
    }
}

@Suppress("DEPRECATION") // The replacement needs API 31.
private fun openRegionDecoder(context: Context, path: String): BitmapRegionDecoder? = runCatching {
    openBitmapStream(context, path).use { BitmapRegionDecoder.newInstance(it, false) }
}.getOrNull()

private fun BitmapRegionDecoder.decode(tile: ImageTile): Bitmap? = runCatching {
    val region = tile.region
    decodeRegion(
        android.graphics.Rect(region.left, region.top, region.right, region.bottom),
        BitmapFactory.Options().apply { inSampleSize = tile.sample },
    )
}.getOrNull()
