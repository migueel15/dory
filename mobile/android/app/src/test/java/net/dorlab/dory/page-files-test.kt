package net.dorlab.dory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PageFilesTest {
    @Test
    fun keepsNormalNames() {
        assertEquals("robot tomando café.png", safeFileName("robot tomando café.png"))
    }

    @Test
    fun neverLeavesTheFolder() {
        assertEquals("passwd", safeFileName("../../etc/passwd"))
        assertEquals("b.txt", safeFileName("C:\\a\\b.txt"))
        assertEquals("archivo", safeFileName(".."))
        assertEquals("archivo", safeFileName(""))
        assertEquals("a b.png", safeFileName("a\nb.png"))
    }

    @Test
    fun cutsLongNamesAndKeepsTheExtension() {
        val name = safeFileName("a".repeat(300) + ".png")
        assertTrue(name.length <= 120)
        assertTrue(name.endsWith(".png"))
    }
}
