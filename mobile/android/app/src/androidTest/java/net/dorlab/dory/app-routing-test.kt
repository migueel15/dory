package net.dorlab.dory

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppRoutingTest {
    @Test
    fun launcherOpensDory() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("net.dorlab.dory", app.packageName)
        val launch = app.packageManager.getLaunchIntentForPackage(app.packageName)
        assertEquals(MainActivity::class.java.name, launch?.component?.className)
    }

    @Test
    fun onlyLocalOAuthCallbacksProvideARelayPort() {
        val path = "/api/connectors/oauth/callback"
        assertEquals(8765, OAuthRelay.loopbackPort("http://127.0.0.1:8765$path"))
        assertEquals(-1, OAuthRelay.loopbackPort("http://example.com:8765$path"))
        assertEquals(-1, OAuthRelay.loopbackPort("https://127.0.0.1:8765$path"))
        assertEquals(-1, OAuthRelay.loopbackPort("http://127.0.0.1:8765/other"))
        assertEquals(-1, OAuthRelay.loopbackPort("http://127.0.0.1$path"))
    }
}
