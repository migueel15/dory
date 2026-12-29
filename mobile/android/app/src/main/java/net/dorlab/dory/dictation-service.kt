package net.dorlab.dory

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * DictationService keeps [DeviceDictation] alive with the screen off or another
 * app in front, and shows it: a notification with the time and its buttons,
 * which Android 16 also promotes to a chip in the status bar (ADR-063).
 */
class DictationService : Service() {
    private var foreground = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        channels(this)
    }

    override fun onDestroy() {
        if (running === this) running = null
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getStringExtra(EXTRA_ID)
        if (id != null) when (intent.action) {
            PAUSE -> DeviceDictation.pause(this, id, true)
            RESUME -> DeviceDictation.pause(this, id, false)
            FINISH -> DeviceDictation.finish(id)
            SEND -> DeviceDictation.send(this, id)
            RETRY -> {
                NotificationManagerCompat.from(this).cancel(id.hashCode())
                DeviceDictation.retry(this, id)
            }
        }
        show(DeviceDictation.status(this), intent?.action == RETRY)
        return START_NOT_STICKY
    }

    /** Shows the dictation in progress, or ends when there is none. */
    private fun show(status: DeviceDictation.Status?, starting: Boolean = false) {
        // Android demands a notification from every service it starts, even one that ends at once.
        if (status != null || !foreground) promote(ongoing(this, status), status?.session != null)
        if (status != null || starting) return
        stopForeground(STOP_FOREGROUND_REMOVE)
        foreground = false
        stopSelf()
    }

    private fun promote(notification: Notification, recording: Boolean) {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                // The microphone type stays for the whole life of a service that
                // recorded: it may already be in the background when it transcribes.
                val type = if (recording || foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE != 0)
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                startForeground(ONGOING, notification, type)
            } else {
                startForeground(ONGOING, notification)
            }
            foreground = true
        } catch (error: RuntimeException) {
            // Not allowed from the background: the work goes on while the process lives,
            // and the saved audio is picked up again later.
            Log.w(TAG, "No foreground service", error)
        }
    }

    companion object {
        private const val TAG = "DictationService"
        private const val CHANNEL = "dictation"
        private const val RESULTS = "dictation-results"
        private const val ONGOING = 9
        private const val EXTRA_ID = "id"
        private const val PAUSE = "net.dorlab.dory.dictation.PAUSE"
        private const val RESUME = "net.dorlab.dory.dictation.RESUME"
        private const val FINISH = "net.dorlab.dory.dictation.FINISH"
        private const val SEND = "net.dorlab.dory.dictation.SEND"
        private const val RETRY = "net.dorlab.dory.dictation.RETRY"
        private val main = Handler(Looper.getMainLooper())
        @Volatile private var running: DictationService? = null

        /** Matches the service and its notification to what [DeviceDictation] is doing. */
        @JvmStatic
        fun refresh(context: Context) {
            val app = context.applicationContext
            main.post {
                val status = DeviceDictation.status(app)
                val service = running
                if (service != null) { service.show(status); return@post }
                if (status == null) return@post
                try {
                    ContextCompat.startForegroundService(app, Intent(app, DictationService::class.java))
                } catch (error: IllegalStateException) {
                    Log.w(TAG, "Android did not start the service from the background", error)
                }
            }
        }

        /** Tells how a dictation ended when nobody is looking at Dory. */
        internal fun result(context: Context, id: String) {
            if (MainActivity.visible) return
            val record = DictationStore.read(context, id) ?: return
            val place = record.optString("title")
            val failed = record.optString("state") == DictationStore.FAILED
            val builder = NotificationCompat.Builder(context, RESULTS)
                .setSmallIcon(R.drawable.ic_stat_dory).setAutoCancel(true).setContentIntent(open(context, record))
            val error = record.optString("error")
            when {
                record.optString("state") == DictationStore.SENT ->
                    builder.setContentTitle("Mensaje enviado").setContentText(place).setTimeoutAfter(10_000)
                record.optString("wait") == "foreground" ->
                    builder.setContentTitle("Dictado guardado").setContentText(DictationEngine.message("background"))
                failed -> builder.setContentTitle("El dictado no terminó").setContentText(error).setStyle(NotificationCompat.BigTextStyle().bigText(error))
                    .addAction(0, "Reintentar", action(context, id, RETRY, true))
                error.isNotEmpty() -> builder.setContentTitle("Dictado terminado").setContentText(error)
                else -> builder.setContentTitle("Dictado listo").setContentText(if (place.isEmpty()) "El texto está guardado en Dory." else "El texto está en el borrador de «$place».")
            }
            channels(context)
            try {
                NotificationManagerCompat.from(context).notify(id.hashCode(), builder.build())
            } catch (_: SecurityException) {
                // The user hid the notifications; the history still has it.
            }
        }

        private fun ongoing(context: Context, status: DeviceDictation.Status?): Notification {
            val record = status?.record
            val live = status?.session
            val id = record?.optString("id").orEmpty()
            val place = record?.optString("title").orEmpty()
            val builder = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_dory).setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setRequestPromotedOngoing(true)
                .setShowWhen(false)
            if (record != null) builder.setContentIntent(open(context, record))
            var title = "Preparando el dictado"
            if (live != null) {
                val stopped = live.paused || live.silenced
                val time = "%d:%02d".format(live.elapsed / 60_000, live.elapsed / 1000 % 60)
                when {
                    live.silenced -> { title = "Dictado en espera"; builder.setShortCriticalText("Espera").setSubText(time) }
                    live.paused -> { title = "Dictado en pausa"; builder.setShortCriticalText("Pausa").setSubText(time) }
                    live.recording -> {
                        title = "Dictando"
                        // The system runs the clock, also in the chip.
                        builder.setShowWhen(true).setUsesChronometer(true).setWhen(System.currentTimeMillis() - live.elapsed)
                    }
                }
                if (live.silenced) builder.setContentText("Otra app usa el micrófono.")
                else if (place.isNotEmpty()) builder.setContentText(place)
                if (live.recording && !live.stopping) {
                    if (live.paused) builder.addAction(0, "Reanudar", action(context, id, RESUME))
                    else if (!stopped) builder.addAction(0, "Pausar", action(context, id, PAUSE))
                    builder.addAction(0, "Terminar", action(context, id, FINISH))
                    if (record?.has("outbound") == true) builder.addAction(0, "Enviar", action(context, id, SEND))
                }
            } else if (record != null) {
                val sending = record.optString("state") == DictationStore.SENDING
                val progress = record.optInt("progress")
                title = when {
                    sending -> "Enviando el dictado"
                    record.optBoolean("onNode") -> "Transcribiendo en el nodo"
                    record.optBoolean("fallback") -> "El nodo falló. Transcribiendo en el móvil"
                    else -> "Transcribiendo en el móvil"
                }
                builder.setProgress(100, progress, sending || progress == 0)
                builder.setShortCriticalText(if (sending) "Envío" else if (progress > 0) "$progress %" else "Texto")
                if (place.isNotEmpty()) builder.setContentText(place)
            }
            builder.setContentTitle(title)
            // A locked phone that hides private content still shows the state, not the thread.
            builder.setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_stat_dory).setContentTitle(title).build())
            return builder.build()
        }

        private fun action(context: Context, id: String, name: String, start: Boolean = false): PendingIntent {
            val intent = Intent(context, DictationService::class.java).setAction(name).putExtra(EXTRA_ID, id)
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            return if (start && Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(context, id.hashCode(), intent, flags)
                else PendingIntent.getService(context, id.hashCode(), intent, flags)
        }

        /** Opens the place the dictation belongs to. */
        private fun open(context: Context, record: JSONObject): PendingIntent {
            val url = record.optString("url")
            val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            CaptureNodes.byPin(context, record.optString("node"))?.let {
                intent.putExtra(MainActivity.NOTICE_NODE, it.toString()).putExtra(MainActivity.NOTICE_DICTATION, true)
                    .putExtra(MainActivity.NOTICE_URL, if (url.startsWith("/")) url else "/")
            }
            return PendingIntent.getActivity(context, record.optString("id").hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }

        private fun channels(context: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val manager = context.getSystemService(NotificationManager::class.java)
            // Android only promotes to the chip a channel the user can notice; the
            // notification itself never sounds.
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Dictado en curso", NotificationManager.IMPORTANCE_DEFAULT).apply { setSound(null, null); setShowBadge(false) })
            manager.createNotificationChannel(NotificationChannel(RESULTS, "Dictados terminados", NotificationManager.IMPORTANCE_DEFAULT))
        }
    }
}
