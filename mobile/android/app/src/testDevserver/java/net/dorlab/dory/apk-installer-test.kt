package net.dorlab.dory

import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkInstallerTest {
    @Test
    fun copyAndHashStreamsFileAndReportsProgress() {
        val payload = "contenido-falso-de-apk-".repeat(1024).toByteArray()
        val expectedSha = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }

        val temp = File.createTempFile("apk-test-", ".apk")
        temp.deleteOnExit()
        val progress = mutableListOf<Int>()

        val actualSha = ApkDownloadVerifier.copyAndHash(
            input = ByteArrayInputStream(payload),
            target = temp,
            expectedBytes = payload.size.toLong()
        ) { pct -> progress.add(pct) }

        assertEquals(expectedSha, actualSha)
        assertEquals(expectedSha, ApkDownloadVerifier.sha256Hex(temp))
        assertEquals(payload.size.toLong(), temp.length())
        assertTrue(ApkDownloadVerifier.verify(actualSha, expectedSha))
        assertTrue(ApkDownloadVerifier.verify(actualSha, expectedSha.uppercase()))
        assertFalse(ApkDownloadVerifier.verify(actualSha, "0".repeat(64)))
        assertTrue(progress.isNotEmpty())
        assertEquals(100, progress.last())
    }
}
