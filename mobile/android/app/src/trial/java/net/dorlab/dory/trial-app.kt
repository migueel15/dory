package net.dorlab.dory

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Tells Dory Dev while Dory Prueba is on screen, so its tunnel and the
 * environment stay up for as long as the trial app is in use. Also polls the
 * hub's live `mobile/www` while the external screen (not an open node) is shown.
 */
class TrialApp : Application(), Application.ActivityLifecycleCallbacks {
    private val handler = Handler(Looper.getMainLooper())
    private val syncExecutor = Executors.newSingleThreadExecutor()
    private val syncing = AtomicBoolean(false)
    private var started = 0
    private var activeMain: WeakReference<MainActivity>? = null
    private var sync: LiveWwwSync? = null
    private var syncKey: String? = null
    private var appliedBridge = WeakReference<Any>(null)
    private var appliedHash: String? = null

    private val ping = object : Runnable {
        override fun run() {
            val intent = Intent(TrialHandoffActivity.ACTION_TRIAL_VISIBLE).setPackage(TrialHandoffActivity.DEV_PACKAGE)
            sendBroadcast(intent, null)
            handler.postDelayed(this, PING_MS)
        }
    }

    private val wwwPoll = object : Runnable {
        override fun run() {
            val activity = activeMain?.get()
            if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
                if (isShowingExternalScreen(activity)) {
                    pollLiveWww(activity)
                }
                handler.postDelayed(this, WWW_POLL_MS)
            }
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

    override fun onActivityResumed(activity: Activity) {
        if (activity is MainActivity) {
            activeMain = WeakReference(activity)
            handler.removeCallbacks(wwwPoll)
            handler.post(wwwPoll)
        }
    }

    override fun onActivityPaused(activity: Activity) {
        if (activity is MainActivity && activeMain?.get() === activity) {
            activeMain = null
            handler.removeCallbacks(wwwPoll)
        }
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}

    private fun isShowingExternalScreen(activity: MainActivity): Boolean {
        val bridge = activity.bridge ?: return false
        val localUrl = bridge.localUrl ?: return false
        val currentUrl = bridge.webView?.url ?: return false
        return currentUrl.startsWith(localUrl)
    }

    private fun pollLiveWww(activity: MainActivity) {
        val port = hubPort
        val worktree = worktreeId
        if (port !in 1..65535 || worktree.isEmpty()) return
        if (!syncing.compareAndSet(false, true)) return

        val key = "$port:$worktree"
        if (sync == null || syncKey != key) {
            syncKey = key
            sync = LiveWwwSync(
                baseDir = File(filesDir, "live-www"),
                fetchManifest = { LiveWwwSync.fetchManifestHttp(port, worktree) },
                downloadFile = { path -> LiveWwwSync.downloadFileHttp(port, worktree, path) },
                seedDir = { target -> LiveWwwSync.copyApkPublicAssets(assets, "public", target) }
            )
        }
        val activeSync = sync ?: run {
            syncing.set(false)
            return
        }

        syncExecutor.execute {
            try {
                activeSync.syncOnce()
                // Applied apart from the download: a recreated activity, or one that
                // left the external screen meanwhile, still gets the latest version.
                handler.post { applyLiveWww(activeSync) }
            } finally {
                syncing.set(false)
            }
        }
    }

    private fun applyLiveWww(activeSync: LiveWwwSync) {
        val hash = activeSync.currentHash ?: return
        val target = activeMain?.get() ?: return
        if (target.isFinishing || target.isDestroyed || !isShowingExternalScreen(target)) return
        if (appliedBridge.get() === target.bridge && appliedHash == hash) return
        appliedBridge = WeakReference<Any>(target.bridge)
        appliedHash = hash
        target.bridge.setServerBasePath(activeSync.activeDir.absolutePath)
    }

    companion object {
        private const val PING_MS = 60_000L
        private const val WWW_POLL_MS = 1_000L

        @Volatile
        private var hubPort: Int = 0

        @Volatile
        private var worktreeId: String = ""

        fun configureLiveWww(port: Int, worktree: String) {
            hubPort = port
            worktreeId = worktree
        }
    }
}
