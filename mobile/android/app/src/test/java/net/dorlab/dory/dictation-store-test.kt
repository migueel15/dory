package net.dorlab.dory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DictationStoreTest {
    private fun tone(bytes: Int) = ByteArray(bytes) { i -> if (i % 2 == 0) 0 else if (i / 2 % 2 == 0) 32 else -32 }

    @Test
    fun keepsShortAudioWhole() {
        assertEquals(64000, segmentEnd(tone(64000), 64000, 32000))
        assertEquals(0, segmentEnd(ByteArray(0), 64000, 32000))
    }

    @Test
    fun cutsLongAudioInTheQuietestMoment() {
        val pcm = tone(96000)
        pcm.fill(0, 48000, 51200)
        val end = segmentEnd(pcm, 64000, 32000)
        assertTrue("cut at $end", end in 48000..51200)
        assertEquals("a cut never splits a sample", 0, end % 2)
    }

    @Test
    fun neverCutsPastWhatTheRecognizerTakes() {
        val end = segmentEnd(tone(200000), 64000, 32000)
        assertTrue("cut at $end", end in 32000..64000)
    }

    @Test
    fun joinsTheSpeechWithWhatWasWritten() {
        assertEquals("Hola qué tal, adiós", messageText("Hola ", " qué tal ", ", adiós"))
        assertEquals("Hola", messageText("Hola ", "", ""))
        assertEquals("", messageText("", " ", ""))
    }

    @Test
    fun expiresAfterADay() {
        val day = 24L * 60 * 60 * 1000
        assertFalse(DictationStore.expired(1000, 1000 + day - 1))
        assertTrue(DictationStore.expired(1000, 1000 + day))
    }

    @Test
    fun rejectsIdsThatAreNotNames() {
        assertTrue(DictationStore.validId("0b0f8d5e-91b8-4a43-9d6b-4b1c6cf0a001"))
        assertFalse(DictationStore.validId("../../secreto"))
        assertFalse(DictationStore.validId(null))
    }
}
