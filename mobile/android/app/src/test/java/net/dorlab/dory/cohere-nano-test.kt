package net.dorlab.dory

import org.junit.Assert.assertArrayEquals
import org.junit.Test

class CohereNanoTest {
    @Test
    fun masksOnlyPaddedFramesInEncoderOutput() {
        val mask = arrayOf(intArrayOf(1, 1, 0))
        assertArrayEquals(floatArrayOf(0f, 0f, -1e4f), CohereNanoEngine.crossAttentionBias(mask), 0f)
    }

    @Test
    fun acceptsBooleanMasks() {
        val mask = arrayOf(booleanArrayOf(true, false))
        assertArrayEquals(floatArrayOf(0f, -1e4f), CohereNanoEngine.crossAttentionBias(mask), 0f)
    }
}
