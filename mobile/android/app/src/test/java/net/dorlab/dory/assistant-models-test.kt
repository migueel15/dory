package net.dorlab.dory

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantModelsTest {
    @Test
    fun acceptsSupportedDictationModels() {
        for (id in listOf("android", "tiny", "small", "cohere-nano")) {
            assertTrue(id, AssistantModels.valid(id))
        }
    }

    @Test
    fun rejectsMissingOrUnknownSelections() {
        assertFalse(AssistantModels.valid(null))
        assertFalse(AssistantModels.valid(""))
        assertFalse(AssistantModels.valid("unknown"))
    }
}
