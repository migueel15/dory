package net.dorlab.dory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DevStoreTest {
    @Test
    fun portAllocatorAssignsFixedPortInRangeAndReusesIt() {
        val kv = InMemoryKeyValueStore()
        val store = DevStore(kv)

        val p1 = store.portFor("wt-alpha")
        val p2 = store.portFor("wt-beta")
        assertTrue(p1 in DevStore.PORT_MIN..DevStore.PORT_MAX)
        assertTrue(p2 in DevStore.PORT_MIN..DevStore.PORT_MAX)
        assertNotEquals(p1, p2)

        // Same worktree returns same port even across store instances sharing storage.
        val reloaded = DevStore(kv)
        assertEquals(p1, reloaded.portFor("wt-alpha"))
        assertEquals(p2, reloaded.portFor("wt-beta"))
    }

    @Test(expected = IllegalStateException::class)
    fun portAllocatorFailsWhenRangeExhausted() {
        val store = DevStore(InMemoryKeyValueStore())
        for (i in DevStore.PORT_MIN..DevStore.PORT_MAX) {
            store.portFor("wt-$i")
        }
        store.portFor("wt-overflow")
    }

    @Test
    fun nodeSwitcherFallsBackToFirstHealthyNodeAndPromotesIt() {
        val store = DevStore(InMemoryKeyValueStore())
        val n1 = store.addOrUpdate(DevNode("n1", "One", "10.0.0.1:7710", "p1", "t1"))
        val n2 = store.addOrUpdate(DevNode("n2", "Two", "10.0.0.2:7710", "p2", "t2"))
        val n3 = store.addOrUpdate(DevNode("n3", "Three", "10.0.0.3:7710", "p3", "t3"))

        assertEquals(n1.id, store.activeNode()?.id)

        val probed = mutableListOf<String>()
        val result = NodeSwitcher.callWithFailover(
            store = store,
            probe = { node ->
                probed.add(node.id)
                if (node.id == n2.id) throw RuntimeException("n2 offline")
            },
            action = { node ->
                if (node.id == n1.id) throw RuntimeException("n1 offline")
                "ok-${node.id}"
            }
        )

        assertEquals("ok-${n3.id}", result)
        assertEquals(listOf(n2.id, n3.id), probed)
        assertEquals(n3.id, store.activeNode()?.id)
    }

    @Test
    fun forgetPromotesNextNodeWhenActiveRemoved() {
        val store = DevStore(InMemoryKeyValueStore())
        store.addOrUpdate(DevNode("n1", "One", "10.0.0.1:7710", "p1", "t1"))
        store.addOrUpdate(DevNode("n2", "Two", "10.0.0.2:7710", "p2", "t2"))

        store.forget("n1")
        assertEquals("n2", store.activeNode()?.id)
        assertTrue(store.activeNode()!!.active)
    }
}
