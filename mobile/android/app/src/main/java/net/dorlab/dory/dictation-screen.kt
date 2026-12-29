package net.dorlab.dory

import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/** Only a resumed window follows the microphone. Recording may outlive that window. */
internal class DictationScreen(
    private val activity: AppCompatActivity,
    private val device: Boolean
) : DefaultLifecycleObserver {
    private var resumed = false
    private var listening = false

    override fun onResume(owner: LifecycleOwner) {
        resumed = true
        if (device) DeviceDictation.watchScreen(this, true)
        else update()
    }

    override fun onPause(owner: LifecycleOwner) {
        resumed = false
        if (device) DeviceDictation.watchScreen(this, false)
        update()
    }

    fun listening(active: Boolean) {
        listening = active
        update()
    }

    private fun update() {
        if (resumed && listening) activity.window.addFlags(FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(FLAG_KEEP_SCREEN_ON)
    }
}
