package net.dorlab.dory

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LiveWwwTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun syncUpdatesWhenHashChangesAndPreservesCapacitorFiles() {
        val baseDir = tmp.newFolder("live-www")
        val indexBytes = "<html>v1</html>".toByteArray()
        val appBytes = "console.log('v1')".toByteArray()
        var manifest = WwwManifest(
            hash = "hash-1",
            files = listOf(
                WwwFile("index.html", sha256(indexBytes)),
                WwwFile("js/app.js", sha256(appBytes))
            )
        )
        var downloads = 0
        val files = mutableMapOf(
            "index.html" to indexBytes,
            "js/app.js" to appBytes
        )
        val sync = LiveWwwSync(
            baseDir = baseDir,
            fetchManifest = { manifest },
            downloadFile = { path ->
                downloads++
                ByteArrayInputStream(files.getValue(path))
            },
            seedDir = { target ->
                File(target, "cordova.js").writeText("// capacitor")
            }
        )

        val first = sync.syncOnce()
        assertNotNull(first)
        assertEquals("<html>v1</html>", File(first!!, "index.html").readText())
        assertEquals("console.log('v1')", File(first, "js/app.js").readText())
        assertEquals("// capacitor", File(first, "cordova.js").readText())
        assertEquals("hash-1", sync.currentHash)
        assertEquals(2, downloads)

        // Same hash does not re-download.
        assertNull(sync.syncOnce())
        assertEquals(2, downloads)

        // New hash downloads and replaces active directory.
        val indexV2 = "<html>v2</html>".toByteArray()
        files["index.html"] = indexV2
        manifest = WwwManifest(
            hash = "hash-2",
            files = listOf(WwwFile("index.html", sha256(indexV2)))
        )
        val second = sync.syncOnce()
        assertNotNull(second)
        assertEquals("<html>v2</html>", File(second!!, "index.html").readText())
        assertEquals("// capacitor", File(second, "cordova.js").readText())
        assertEquals("hash-2", sync.currentHash)
    }

    @Test
    fun partialDownloadFailureKeepsPreviousVersionAndCleansStaging() {
        val baseDir = tmp.newFolder("live-www")
        val v1 = "v1".toByteArray()
        var manifest = WwwManifest("h1", listOf(WwwFile("index.html", sha256(v1))))
        var failSecond = false

        val sync = LiveWwwSync(
            baseDir = baseDir,
            fetchManifest = { manifest },
            downloadFile = { path ->
                if (failSecond && path == "app.js") throw IOException("connection reset")
                ByteArrayInputStream(v1)
            }
        )

        assertNotNull(sync.syncOnce())
        assertEquals("h1", sync.currentHash)

        val v2 = "v2".toByteArray()
        failSecond = true
        manifest = WwwManifest(
            "h2",
            listOf(
                WwwFile("index.html", sha256(v2)),
                WwwFile("app.js", sha256(v2))
            )
        )

        assertNull(sync.syncOnce())
        assertEquals("h1", sync.currentHash)
        assertEquals("v1", File(sync.activeDir, "index.html").readText())
        assertTrue(baseDir.listFiles()?.none { it.name.startsWith("staging-") } == true)
    }

    @Test
    fun wrongSha256IsRejectedAndPreviousVersionStays() {
        val baseDir = tmp.newFolder("live-www")
        val v1 = "v1".toByteArray()
        var manifest = WwwManifest("h1", listOf(WwwFile("index.html", sha256(v1))))
        var payload = v1

        val sync = LiveWwwSync(
            baseDir = baseDir,
            fetchManifest = { manifest },
            downloadFile = { ByteArrayInputStream(payload) }
        )

        assertNotNull(sync.syncOnce())

        payload = "tampered".toByteArray()
        manifest = WwwManifest("h2", listOf(WwwFile("index.html", sha256("expected".toByteArray()))))

        assertNull(sync.syncOnce())
        assertEquals("h1", sync.currentHash)
        assertEquals("v1", File(sync.activeDir, "index.html").readText())
        assertTrue(baseDir.listFiles()?.none { it.name.startsWith("staging-") } == true)
    }

    @Test
    fun offlineReturnsNullWithoutThrowing() {
        val baseDir = tmp.newFolder("live-www")
        val sync = LiveWwwSync(
            baseDir = baseDir,
            fetchManifest = { throw IOException("unreachable") },
            downloadFile = { error("must not be called") }
        )

        assertNull(sync.syncOnce())
        assertNull(sync.currentHash)
        assertFalse(sync.activeDir.exists())
    }

    @Test
    fun rejectsUnsafeRelativePaths() {
        assertTrue(LiveWwwSync.isSafeRelativePath("index.html"))
        assertTrue(LiveWwwSync.isSafeRelativePath("assets/app.js"))
        assertFalse(LiveWwwSync.isSafeRelativePath(""))
        assertFalse(LiveWwwSync.isSafeRelativePath("/etc/passwd"))
        assertFalse(LiveWwwSync.isSafeRelativePath("../evil.js"))
        assertFalse(LiveWwwSync.isSafeRelativePath("assets/../evil.js"))
        assertFalse(LiveWwwSync.isSafeRelativePath("assets\\evil.js"))
        assertFalse(LiveWwwSync.isSafeRelativePath("a\u0000b.js"))
    }

    private fun sha256(bytes: ByteArray): String {
        return MessageDigest.getInstance("SHA-256")
            .digest(bytes)
            .joinToString("") { "%02x".format(it) }
    }
}
