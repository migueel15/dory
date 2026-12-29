package net.dorlab.dory

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import java.util.concurrent.Executors

/**
 * Foreground service (`specialUse`) that keeps a worktree tunnel alive while an
 * environment is open. Sends hub keepalive every minute only while the app is
 * on screen and stops itself 10 minutes after the last visible keepalive.
 */
class TunnelService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private var lastVisibleAt = 0L
    private var threadId: String? = null
    private var worktreeId: String? = null

    private val tick = object : Runnable {
        override fun run() {
            val now = System.currentTimeMillis()
            if (MainActivity.visible || isTrialVisible(now)) {
                lastVisibleAt = now
                sendKeepalive()
            } else if (now - lastVisibleAt >= IDLE_STOP_MS) {
                stopSelf()
                return
            }
            handler.postDelayed(this, KEEPALIVE_INTERVAL_MS)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        threadId = intent?.getStringExtra(EXTRA_THREAD_ID) ?: threadId
        worktreeId = intent?.getStringExtra(EXTRA_WORKTREE_ID) ?: worktreeId
        lastVisibleAt = System.currentTimeMillis()
        startForeground(NOTIFICATION_ID, buildNotification())
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, KEEPALIVE_INTERVAL_MS)
        return START_NOT_STICKY
    }

    private fun sendKeepalive() {
        val tId = threadId ?: return
        val wtId = worktreeId ?: return
        executor.execute {
            try {
                DevPlugin.sendHubRequest(
                    context = applicationContext,
                    threadId = tId,
                    method = "POST",
                    path = "/v1/worktrees/$wtId/keepalive",
                    body = null
                )
            } catch (_: Exception) {
                // Keep trying while the app stays in foreground.
            }
        }
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= 26) {
            val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Túnel de desarrollo",
                NotificationManager.IMPORTANCE_LOW
            )
            mgr.createNotificationChannel(channel)
        }
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(R.drawable.ic_stat_dory)
            .setContentTitle("Dory Dev")
            .setContentText("Túnel de desarrollo activo")
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        executor.shutdownNow()
        DevPlugin.closeWorktreeTunnel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val CHANNEL_ID = "dory-dev-tunnel"
        const val NOTIFICATION_ID = 7730
        const val KEEPALIVE_INTERVAL_MS = 60_000L
        const val IDLE_STOP_MS = 10 * 60_000L
        const val EXTRA_THREAD_ID = "thread_id"
        const val EXTRA_WORKTREE_ID = "worktree_id"
        private const val TRIAL_VISIBLE_GRACE_MS = 2 * 60_000L

        @Volatile
        private var lastTrialVisibleAt = 0L

        fun markTrialVisible() {
            lastTrialVisibleAt = System.currentTimeMillis()
        }

        fun isTrialVisible(now: Long = System.currentTimeMillis()): Boolean {
            return lastTrialVisibleAt > 0L && (now - lastTrialVisibleAt) < TRIAL_VISIBLE_GRACE_MS
        }

        fun start(context: Context, threadId: String, worktreeId: String) {
            val intent = Intent(context, TunnelService::class.java)
                .putExtra(EXTRA_THREAD_ID, threadId)
                .putExtra(EXTRA_WORKTREE_ID, worktreeId)
            if (Build.VERSION.SDK_INT >= 26) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, TunnelService::class.java))
        }
    }
}
