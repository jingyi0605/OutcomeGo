package com.outcomego.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachmentCacheTest {
    @get:Rule val folder = TemporaryFolder()

    @Test
    fun keepsTheOriginalNameAndExtension() {
        val header = "attachment; filename=\"____ v2+.docx\"; filename*=UTF-8''%E5%B9%B4%E5%BA%A6%E6%8A%A5%E5%91%8A%20v2%2B.docx"
        val file = AttachmentCache.write(folder.root, "asset-1", header, byteArrayOf(1))

        assertEquals("年度报告 v2+.docx", file.name)
        assertEquals(file, AttachmentCache.find(folder.root, "asset-1"))
    }

    @Test
    fun replacesTheNamelessFileCachedByEarlierVersions() {
        val legacy = folder.newFolder("attachments").resolve("asset-1").apply { writeBytes(byteArrayOf(1)) }
        assertNull(AttachmentCache.find(folder.root, "asset-1"))

        val file = AttachmentCache.write(folder.root, "asset-1", "attachment; filename=\"a.docx\"", byteArrayOf(2))

        assertTrue(legacy.isDirectory)
        assertEquals("a.docx", file.name)
    }

    @Test
    fun shortensLongNamesWithoutLosingTheExtension() {
        val header = "attachment; filename*=UTF-8''" + "%E4%B8%AD".repeat(120) + ".docx"
        val file = AttachmentCache.write(folder.root, "asset-1", header, byteArrayOf(1))

        assertTrue(file.name.endsWith(".docx"))
        assertTrue(file.name.toByteArray().size <= 255)
    }

    @Test
    fun fallsBackToTheKeyAndNeverLeavesTheDirectory() {
        assertEquals("asset-1", AttachmentCache.write(folder.root, "asset-1", null, byteArrayOf(1)).name)
        val file = AttachmentCache.write(folder.root, "asset-2", "attachment; filename*=UTF-8''..%2F..%2Fx.txt", byteArrayOf(1))

        assertEquals("x.txt", file.name)
        assertEquals("asset-2", file.parentFile?.name)
    }
}
