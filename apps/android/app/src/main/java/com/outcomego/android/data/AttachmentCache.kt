package com.outcomego.android.data

import java.io.File
import java.net.URLDecoder

/**
 * Downloaded attachments live at `attachments/<key>/<original file name>`. The key keeps same-named
 * attachments apart; the file name is what Android shows when the file is shared or opened elsewhere.
 */
internal object AttachmentCache {
    private const val MAX_NAME_BYTES = 255
    private val encodedName = Regex("filename\\*=UTF-8''([^;]+)", RegexOption.IGNORE_CASE)
    private val plainName = Regex("filename=\"([^\"]*)\"", RegexOption.IGNORE_CASE)

    fun write(cacheDir: File, key: String, contentDisposition: String?, bytes: ByteArray): File {
        val directory = directory(cacheDir, key)
        // Earlier versions stored the bytes directly at `attachments/<key>`.
        if (directory.isFile) directory.delete()
        directory.mkdirs()
        directory.listFiles()?.forEach { it.delete() }
        return File(directory, fileName(contentDisposition) ?: key).apply { writeBytes(bytes) }
    }

    fun find(cacheDir: File, key: String): File? =
        directory(cacheDir, key).listFiles()?.firstOrNull { it.isFile && it.length() > 0L }

    private fun directory(cacheDir: File, key: String) = File(File(cacheDir, "attachments"), key)

    private fun fileName(contentDisposition: String?): String? {
        val header = contentDisposition ?: return null
        val raw = encodedName.find(header)?.groupValues?.get(1)
            ?.let { runCatching { URLDecoder.decode(it.trim(), "UTF-8") }.getOrNull() }
            ?: plainName.find(header)?.groupValues?.get(1)
        val leaf = raw?.substringAfterLast('/')?.substringAfterLast('\\')?.replace("\u0000", "")
        return leaf?.takeUnless { it.isBlank() || it == "." || it == ".." }?.let(::fitToFileSystem)
    }

    /** Shortens the stem, not the extension, when a long (typically CJK) name exceeds the limit. */
    private fun fitToFileSystem(name: String): String {
        if (name.toByteArray().size <= MAX_NAME_BYTES) return name
        val dot = name.lastIndexOf('.')
        val extension = if (dot > 0 && name.length - dot <= 16) name.substring(dot) else ""
        var stem = name.dropLast(extension.length)
        while ((stem + extension).toByteArray().size > MAX_NAME_BYTES) {
            stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
        }
        return stem + extension
    }
}
