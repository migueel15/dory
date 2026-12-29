package net.dorlab.dory

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper

/**
 * Tells Dory Dev while Dory Prueba is on screen, so its tunnel and the
 * environment stay up for as long as the trial app is in use.
 */
class TrialApp : Application(), Application.ActivityLifecycleCallbacks {
    private val handler = Handler(Looper.getMainLooper())
    private var started = 0

    private val ping = object : Runnable {
        override fun run() {
            val intent = Intent(TrialHandoffActivity.ACTION_TRIAL_VISIBLE).setPackage(TrialHandoffActivity.DEV_PACKAGE)
            sendBroadcast(intent, null)
            handler.postDelayed(this, PING_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(this)
    }

    override fun onActivityStarted(activity: Activity) {
        if (started++ == 0) handler.post(ping)
    }

    override fun onActivityStopped(activity: Activity) {
        if (--started == 0) handler.removeCallbacks(ping)
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}

    private companion object {
        const val PING_MS = 60_000L
    }
}
