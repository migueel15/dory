package net.dorlab.dory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class AssetCacheTest {
    @Test
    fun cachesStandardAssetsInAllPackages() {
        assertEquals("index-abc123.js", AssetCache.cacheKey("net.dorlab.dory", "/assets/index-abc123.js", null))
        assertEquals("index-abc123.js", AssetCache.cacheKey("net.dorlab.dory.dev", "/assets/index-abc123.js", null))
        assertEquals("index-abc123.js", AssetCache.cacheKey("net.dorlab.dory.prueba", "/assets/index-abc123.js", null))
        assertNull(AssetCache.cacheKey("net.dorlab.dory", "/assets/../secret.js", null))
    }

    @Test
    fun cachesViteDepsOnlyInDevAndTrialPackages() {
        assertNull(AssetCache.cacheKey("net.dorlab.dory", "/node_modules/.vite/deps/react.js", "1234abcd"))
        assertNotNull(AssetCache.cacheKey("net.dorlab.dory.dev", "/node_modules/.vite/deps/react.js", "1234abcd"))
        assertNotNull(AssetCache.cacheKey("net.dorlab.dory.prueba", "/node_modules/.vite/deps/react.js", "1234abcd"))
        assertNull(AssetCache.cacheKey("net.dorlab.dory.dev", "/node_modules/.vite/deps/react.js", null))
        assertNull(AssetCache.cacheKey("net.dorlab.dory.prueba", "/node_modules/.vite/deps/react.js", ""))
        assertNull(AssetCache.cacheKey("net.dorlab.dory.dev", "/node_modules/.vite/deps/../evil.js", "1234abcd"))
    }
}
