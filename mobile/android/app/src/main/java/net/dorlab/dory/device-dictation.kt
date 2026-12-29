package net.dorlab.dory

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.PowerManager
import android.util.Log
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.Executor
import javax.net.ssl.HttpsURLConnection
import kotlin.math.log10
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * DeviceDictation records on the phone and routes recognition per pairing.
 * It belongs to the process, not to the activity or the page: the audio is
 * written to [DictationStore] while the user speaks, and [DictationService] keeps
 * the process alive, so leaving the thread or the app loses nothing (ADR-063).
 *
 * The page follows it through events: "record" carries the state of one
 * dictation and "records" all of them; "level" and "partial" only matter live.
 */
internal object DeviceDictation {
    fun interface Page { fun emit(node: String, event: JSONObject) }

    class Session(val id: String, val node: String) {
        @Volatile var stopping = false
        @Volatile var cancelled = false
        @Volatile var paused = false
        /** Another app, such as a phone call, has the microphone. */
        @Volatile var silenced = false
        @Volatile var recording = false
        @Volatile var bytes = 0L
        var job: Job? = null
        val elapsed get() = bytes * 1000 / DictationEngine.BYTES_PER_SECOND
    }

    /** What the ongoing notification shows. */
    class Status(val record: JSONObject, val session: Session?)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private val work = Mutex()
    private var session: Session? = null
    private val processing = LinkedHashSet<String>()

    @Volatile var page: Page? = null
    @Volatile private var visible = false

    // Read the current owner on the main thread: late callbacks from an old
    // session must never clear the flag of a newer recording.
    private val screens = mutableSetOf<DictationScreen>()

    fun watchScreen(screen: DictationScreen, resumed: Boolean) {
        if (resumed) {
            screens.add(screen)
            screen.listening(listening())
        } else screens.remove(screen)
    }

    private fun listening() = active()?.run { recording && !paused && !silenced && !stopping && !cancelled } == true

    private fun refreshScreens() {
        scope.launch(Dispatchers.Main.immediate) {
            val listening = listening()
            screens.forEach { it.listening(listening) }
        }
    }

    // ---- what the page and the notification ask for

    fun check(node: String) {
        // Even when local speech is unavailable, Android must own the mic.
        // Deferring to the browser would upload audio in mobile-only mode.
        page?.emit(node, JSONObject().put("type", "availability").put("available", true))
    }

    /** Sends the page every dictation of its node kept on the phone. */
    fun sync(context: Context, node: String) {
        val app = context.applicationContext
        scope.launch {
            DictationStore.purge(app, active()?.id)
            val records = JSONArray()
            DictationStore.list(app).filter { it.optString("node") == node }.forEach { records.put(shown(it)) }
            page?.emit(node, JSONObject().put("type", "records").put("records", records))
        }
    }

    /**
     * Starts recording. [details] says where the text belongs; without it the page
     * is older than the app and only follows the live events.
     */
    fun start(context: Context, id: String, node: String, details: JSONObject?) {
        val app = context.applicationContext
        if (!DictationStore.validId(id)) return
        val next = Session(id, node)
        val busy = synchronized(lock) { if (session == null) { session = next; false } else true }
        if (busy) { page?.emit(node, failure(id, "occupied")); return }
        next.job = scope.launch {
            try {
                val record = JSONObject().put("id", id).put("node", node).put("created", System.currentTimeMillis())
                    .put("state", DictationStore.RECORDING).put("legacy", details == null)
                val onNode = CaptureNodes.byPin(app, node)?.optBoolean("dictateOnNode") == true
                record.put("onNode", onNode)
                if (details != null) describe(record, details)
                DictationStore.purge(app, id)
                DictationStore.create(app, record)
                DictationService.refresh(app)
                record(app, next, onNode)
            } finally {
                release(app, next)
            }
        }
    }

    /** Updates where the text belongs and what Enviar would send. */
    fun details(context: Context, node: String, id: String, details: JSONObject) {
        owned(context, node, id) { app -> DictationStore.update(app, id) { describe(it, details) }; DictationService.refresh(app) }
    }

    /** Ends the recording; the text goes to the draft of its box. */
    fun finish(id: String) {
        val live = active(id) ?: return
        live.stopping = true
        refreshScreens()
    }

    /** Ends the recording and sends the message as soon as there is text. */
    fun send(context: Context, id: String) {
        val app = context.applicationContext
        scope.launch {
            val record = DictationStore.update(app, id) { if (it.has("outbound")) it.put("send", true) } ?: return@launch
            val live = active(id)
            if (live != null) { finish(id); return@launch }
            if (record.optString("state") == DictationStore.DONE && record.optBoolean("send")) retry(app, id)
        }
    }

    fun pause(context: Context, id: String, paused: Boolean) {
        val live = active(id) ?: return
        if (live.stopping || live.paused == paused) return
        live.paused = paused
        refreshScreens()
        val app = context.applicationContext
        scope.launch {
            // Finishing meanwhile already moved the state on.
            save(app, id) { if (it.optString("state") in setOf(DictationStore.RECORDING, DictationStore.PAUSED)) it.put("state", if (live.paused) DictationStore.PAUSED else DictationStore.RECORDING) }
            DictationService.refresh(app)
        }
    }

    /** Stops without sending or filling any box; the audio stays 24 hours in the history. */
    fun cancel(id: String) {
        val live = active(id) ?: return
        live.cancelled = true
        live.stopping = true
        refreshScreens()
        if (!live.recording) live.job?.cancel()
    }

    /** The box already has the text. */
    fun consume(context: Context, node: String, id: String) =
        owned(context, node, id) { app -> save(app, id) { it.put("consumed", true) } }

    fun delete(context: Context, node: String, id: String) = owned(context, node, id) { app ->
        if (active(id) != null) return@owned
        DictationStore.delete(app, id)
        page?.emit(node, JSONObject().put("type", "deleted").put("id", id))
    }

    fun retry(context: Context, id: String) {
        val app = context.applicationContext
        scope.launch {
            if (active(id) != null) return@launch
            save(app, id) {
                // Both recognizers failed. A manual retry can use the original
                // node again. Never repeat recognition on a delivery failure.
                if (it.optBoolean("fallback") && it.optLong("offset") < DictationStore.audio(app, id).length()) {
                    it.put("onNode", true).put("offset", 0).put("text", "")
                    it.remove("fallback")
                    it.remove("speechModel")
                }
                it.put("state", DictationStore.RECORDED).put("attempts", 0)
                it.remove("wait")
                it.remove("error")
            }
                ?: return@launch DictationService.refresh(app)
            process(app, id)
        }
    }

    fun retry(context: Context, node: String, id: String) = owned(context, node, id) { app -> retry(app, id) }

    /** The app came to the screen or left it. ML Kit only works on screen. */
    fun visible(context: Context, now: Boolean) {
        visible = now
        if (now) resume(context)
    }

    /** Continues what a closed app, a reboot or a lost connection left half done. */
    fun resume(context: Context) {
        val app = context.applicationContext
        scope.launch {
            DictationStore.purge(app, active()?.id)
            schedulePurge(app)
            for (record in DictationStore.list(app)) {
                val id = record.getString("id")
                if (active(id) != null || synchronized(lock) { id in processing }) continue
                val state = record.optString("state")
                val wait = record.optString("wait")
                if (state !in DictationStore.unfinished && !(state == DictationStore.FAILED && wait == "network")) continue
                if (wait == "foreground" && !visible && !DictationEngine.nano(app)) continue
                if (DictationStore.audio(app, id).length() < MIN_BYTES) { DictationStore.delete(app, id); continue }
                process(app, id)
            }
        }
    }

    fun status(context: Context): Status? {
        val live = active()
        val id = live?.id ?: synchronized(lock) { processing.firstOrNull() } ?: return null
        return DictationStore.read(context, id)?.let { Status(it, live) }
    }

    // ---- recording

    private fun active(id: String? = null) = synchronized(lock) { session?.takeIf { id == null || it.id == id } }

    private fun release(app: Context, ended: Session) {
        synchronized(lock) { if (session === ended) session = null }
        DictationService.refresh(app)
    }

    private suspend fun record(app: Context, live: Session, onNode: Boolean) {
        val id = live.id
        var preview: Deferred<String?>? = null
        try {
            // Node mode must work without any speech model installed on Android.
            val recognizer = if (onNode || DictationEngine.nano(app)) null
                else DictationEngine.prepare { page?.emit(live.node, event(id, "downloading")) }
            val chunks = recognizer?.let { Channel<ByteArray>(MAX_QUEUED_CHUNKS) }
            if (recognizer != null && chunks != null) preview = scope.async {
                try {
                    DictationEngine.recognize(recognizer, chunks) { text -> if (visible) page?.emit(live.node, event(id, "partial").put("text", text)) }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    // The recording goes on: its text comes from the saved audio at the end.
                    Log.w(TAG, "Live recognition stopped", error)
                    chunks.cancel()
                    null
                }
            }
            capture(app, live, chunks)
        } catch (error: Throwable) {
            preview?.cancel()
            preview = null
            if (error is CancellationException || live.bytes < MIN_BYTES) {
                DictationStore.delete(app, id)
                page?.emit(live.node, failure(id, if (error is CancellationException) "cancelled" else DictationEngine.code(error)))
                if (error is CancellationException) throw error
                Log.e(TAG, "Dictation failed", error)
                return
            }
            Log.w(TAG, "Recording interrupted; keeping what it has", error)
        }
        if (live.cancelled) {
            preview?.cancel()
            if (live.bytes < MIN_BYTES) DictationStore.delete(app, id)
            else save(app, id) { it.put("state", DictationStore.CANCELLED).put("duration", live.elapsed) }
            page?.emit(live.node, failure(id, "cancelled"))
            schedulePurge(app)
            return
        }
        save(app, id) { it.put("state", DictationStore.RECORDED).put("duration", live.elapsed) }
        schedulePurge(app)
        page?.emit(live.node, event(id, "finishing"))
        process(app, id, preview)
    }

    @SuppressLint("MissingPermission") // MainActivity starts a session only with RECORD_AUDIO granted.
    private suspend fun capture(app: Context, live: Session, chunks: Channel<ByteArray>?) {
        val capacity = maxOf(32000, AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT))
        val microphone = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, capacity)
        val watch = watchSilence(app, live)
        try {
            if (microphone.state != AudioRecord.STATE_INITIALIZED) throw DictationException("microphone")
            if (watch != null && Build.VERSION.SDK_INT >= 29) microphone.registerAudioRecordingCallback(Executor { it.run() }, watch)
            listen(microphone)
            live.recording = true
            refreshScreens()
            page?.emit(live.node, event(live.id, "recording"))
            emitRecord(app, live.id)
            DictationService.refresh(app)
            FileOutputStream(DictationStore.audio(app, live.id)).use { file ->
                val buffer = ByteArray(3200) // 100 ms
                var synced = 0L
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val draining = live.stopping || live.bytes >= MAX_BYTES
                    if (live.paused && !draining) {
                        if (microphone.recordingState == AudioRecord.RECORDSTATE_RECORDING) microphone.stop()
                        delay(100)
                        continue
                    }
                    if (microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                        if (draining) break
                        listen(microphone)
                    }
                    val count = microphone.read(buffer, 0, buffer.size, if (draining) AudioRecord.READ_NON_BLOCKING else AudioRecord.READ_BLOCKING)
                    if (count < 0) throw DictationException("microphone")
                    if (count == 0) { if (draining) break else continue }
                    if (live.silenced) { if (draining) break else continue }
                    file.write(buffer, 0, count)
                    live.bytes += count
                    // Written audio outlives the process; syncing it also outlives a power cut.
                    if (live.bytes - synced >= SYNC_BYTES) { file.fd.sync(); synced = live.bytes }
                    if (chunks != null && !chunks.isClosedForSend && !chunks.trySend(buffer.copyOf(count)).isSuccess) chunks.close(DictationException("overflow"))
                    if (visible) page?.emit(live.node, event(live.id, "level").put("level", level(buffer, count)))
                }
                file.fd.sync()
            }
        } finally {
            live.recording = false
            refreshScreens()
            chunks?.close()
            if (watch != null && Build.VERSION.SDK_INT >= 29) runCatching { microphone.unregisterAudioRecordingCallback(watch) }
            runCatching { if (microphone.recordingState == AudioRecord.RECORDSTATE_RECORDING) microphone.stop() }
            microphone.release()
        }
    }

    private fun listen(microphone: AudioRecord) {
        microphone.startRecording()
        if (microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw DictationException("microphone")
    }

    // Android gives silence to an app while a call or another app has the
    // microphone: that time is left out and the dictation goes on afterwards.
    private fun watchSilence(app: Context, live: Session): AudioManager.AudioRecordingCallback? {
        if (Build.VERSION.SDK_INT < 29) return null
        return object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                val silenced = configs.any { it.isClientSilenced }
                if (silenced == live.silenced) return
                live.silenced = silenced
                refreshScreens()
                emitRecord(app, live.id)
                DictationService.refresh(app)
            }
        }
    }

    private fun level(buffer: ByteArray, count: Int): Double {
        val decibels = 20 * log10(sqrt(energy(buffer, 0, count)).coerceAtLeast(1e-9))
        return ((decibels + 48) / 30).coerceIn(0.0, 1.0)
    }

    // ---- transcribing and sending

    private fun process(app: Context, id: String, preview: Deferred<String?>? = null) {
        synchronized(lock) { if (!processing.add(id)) return }
        DictationService.refresh(app)
        scope.launch {
            val awake = (app.getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "dory:dictation").apply { setReferenceCounted(false) }
            try {
                work.withLock {
                    awake.acquire(30 * 60 * 1000L)
                    if (preview != null) {
                        val text = withTimeoutOrNull(60_000) { preview.await() }
                        if (text == null) preview.cancel()
                        else DictationStore.update(app, id) { it.put("text", text).put("offset", DictationStore.audio(app, id).length()) }
                    }
                    transcribe(app, id)
                }
            } catch (error: Throwable) {
                Log.e(TAG, "Transcription failed", error)
                val code = DictationEngine.code(error)
                val pending = DictationStore.read(app, id)
                if (!visible && pending?.optString("state") == DictationStore.TRANSCRIBING &&
                    !pending.optBoolean("onNode") && !DictationEngine.nano(app)) hold(app, id)
                else fail(app, id, code)
            } finally {
                if (awake.isHeld) awake.release()
                synchronized(lock) { processing.remove(id) }
                DictationService.refresh(app)
            }
        }
    }

    private suspend fun transcribe(app: Context, id: String) {
        var record = DictationStore.read(app, id) ?: return
        val size = DictationStore.audio(app, id).length() and 1L.inv()
        while (record.optLong("offset") < size) {
            // A phone that dies on this audio must not try it for ever.
            if (record.optInt("attempts") >= MAX_ATTEMPTS) { fail(app, id, "failed"); return }
            save(app, id) {
                it.put("state", DictationStore.TRANSCRIBING).put("duration", size * 1000 / DictationEngine.BYTES_PER_SECOND)
                    .put("progress", 100 * it.optLong("offset") / size).put("attempts", it.optInt("attempts") + 1)
                it.remove("wait")
            } ?: return
            DictationService.refresh(app)
            val pcm = DictationStore.readAudio(app, id, record.optLong("offset"), PIECE_BYTES + PIECE_SEARCH)
            val end = segmentEnd(pcm, PIECE_BYTES, PIECE_SEARCH)
            val text = if (record.optBoolean("onNode")) {
                try {
                    val node = NodeDictation(app, record.getString("node"))
                    val model = record.optString("speechModel").ifEmpty {
                        val modelId = node.selected()
                        DictationStore.update(app, id) { it.put("speechModel", modelId) } ?: return
                        modelId
                    }
                    node.batch(model, pcm.copyOf(end))
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    // Start again from the original PCM, never mix partial results
                    // or change the preference of this pairing.
                    Log.w(TAG, "Node transcription failed (${error.javaClass.simpleName}), using phone for this recording")
                    record = save(app, id) {
                        it.put("onNode", false).put("fallback", true).put("text", "").put("offset", 0)
                            .put("attempts", 0).put("progress", 0)
                    } ?: return
                    continue
                }
            } else DictationEngine.transcribe(app, pcm.copyOf(end))
            record = DictationStore.update(app, id) {
                it.put("text", "${it.optString("text")} $text".trim()).put("offset", it.optLong("offset") + end).put("attempts", 0)
            } ?: return
        }
        record = DictationStore.read(app, id) ?: return
        if (record.optBoolean("send") && record.has("outbound")) deliver(app, record) else done(app, id, if (record.optString("text").isEmpty()) "no-speech" else null)
    }

    private suspend fun deliver(app: Context, record: JSONObject) {
        val id = record.getString("id")
        val outbound = record.getJSONObject("outbound")
        val body = JSONObject(outbound.getJSONObject("body").toString())
        val text = messageText(outbound.optString("before"), record.optString("text"), outbound.optString("after"))
        if (text.isEmpty() && (body.optJSONArray("files")?.length() ?: 0) == 0) { done(app, id, "no-speech"); return }
        body.put("text", text)
        save(app, id) { it.put("state", DictationStore.SENDING); it.remove("progress") } ?: return
        DictationService.refresh(app)
        for (pause in RETRY_MS) {
            delay(pause)
            val status = try {
                post(app, record.getString("node"), outbound.getString("path"), body)
            } catch (error: IOException) {
                Log.w(TAG, "Send failed", error)
                continue
            }
            when {
                status in 200..299 -> {
                    // A new thread opens where the message went, not where it was dictated.
                    save(app, id) {
                        it.put("state", DictationStore.SENT); it.remove("wait")
                        if (outbound.has("url")) it.put("url", outbound.getString("url"))
                    }
                    DictationService.result(app, id)
                    return
                }
                status == 401 || status == 403 -> { fail(app, id, "unpaired"); return }
                status == 408 || status == 429 || status >= 500 -> continue
                // The node refuses this message, for example in an archived thread:
                // the text goes to the draft.
                else -> { done(app, id, "refused"); return }
            }
        }
        fail(app, id, "network")
    }

    /** Posts to the paired node and returns the status; every body names its message, so repeating it is safe. */
    private fun post(app: Context, node: String, path: String, body: JSONObject): Int {
        val paired = CaptureNodes.byPin(app, node) ?: return 401
        if (!path.startsWith("/api/threads") && !path.startsWith("/api/nodes/")) return 400
        val connection: HttpsURLConnection = Pin.open("https://" + paired.getString("address") + path, node, null)
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 120_000 // the node answers once the agent starts
        try {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Authorization", "Bearer " + paired.getString("token"))
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray()) }
            return connection.responseCode
        } finally {
            connection.disconnect()
        }
    }

    private fun done(app: Context, id: String, code: String?) {
        val record = save(app, id) {
            it.put("state", DictationStore.DONE).put("send", false)
            it.remove("wait")
            it.remove("progress")
            if (code == null) it.remove("error") else it.put("error", if (code == "refused") "El nodo no aceptó el mensaje. El texto está guardado." else DictationEngine.message(code))
            if (it.optBoolean("legacy")) it.put("consumed", true)
        } ?: return
        page?.emit(record.optString("node"), event(id, "final").put("text", record.optString("text")))
        DictationService.result(app, id)
    }

    private fun fail(app: Context, id: String, code: String) {
        val record = save(app, id) {
            it.put("state", DictationStore.FAILED).put("error", DictationEngine.message(code))
            it.remove("progress")
            if (code == "network") it.put("wait", "network") else it.remove("wait")
        } ?: return
        page?.emit(record.optString("node"), failure(id, code))
        DictationService.result(app, id)
    }

    /** Leaves the audio for when the app is on screen again. */
    private fun hold(app: Context, id: String) {
        save(app, id) {
            it.put("state", DictationStore.RECORDED).put("wait", "foreground").put("attempts", 0)
            it.remove("progress")
        } ?: return
        DictationService.result(app, id)
    }

    // ---- records and events

    private fun describe(record: JSONObject, details: JSONObject) {
        for (key in listOf("target", "url", "title", "draft", "outbound")) {
            if (details.isNull(key)) record.remove(key) else record.put(key, details.get(key))
        }
    }

    private fun owned(context: Context, node: String, id: String, action: (Context) -> Unit) {
        val app = context.applicationContext
        scope.launch { if (DictationStore.read(app, id)?.optString("node") == node) action(app) }
    }

    private fun save(app: Context, id: String, change: (JSONObject) -> Unit): JSONObject? =
        DictationStore.update(app, id, change)?.also { emitRecord(it) }

    private fun emitRecord(app: Context, id: String) { DictationStore.read(app, id)?.let { emitRecord(it) } }

    private fun emitRecord(record: JSONObject) {
        page?.emit(record.optString("node"), JSONObject().put("type", "record").put("record", shown(record)))
    }

    /** A record as the page sees it. */
    private fun shown(record: JSONObject): JSONObject {
        val copy = JSONObject(record.toString())
        for (key in listOf("node", "outbound", "offset", "attempts", "legacy", "onNode", "speechModel", "fallback")) copy.remove(key)
        active(record.optString("id"))?.let { copy.put("duration", it.elapsed).put("silenced", it.silenced) }
        return copy
    }

    private fun event(id: String, type: String) = JSONObject().put("id", id).put("type", type)
    private fun failure(id: String, code: String) = event(id, "error").put("code", code).put("message", DictationEngine.message(code))

    /** Wakes the app once when the oldest dictation turns 24 hours, to delete it. */
    private fun schedulePurge(app: Context) {
        val oldest = DictationStore.list(app).firstOrNull()?.optLong("created") ?: return
        val intent = PendingIntent.getBroadcast(app, 0, Intent(app, BootReceiver::class.java).setAction(BootReceiver.PURGE_DICTATIONS),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        (app.getSystemService(Context.ALARM_SERVICE) as AlarmManager).set(AlarmManager.RTC, oldest + DictationStore.KEEP_MS, intent)
    }

    fun purge(context: Context) {
        val app = context.applicationContext
        DictationStore.purge(app, active()?.id)
        schedulePurge(app)
    }

    private const val TAG = "DeviceDictation"
    private const val RATE = 16000
    private const val MAX_BYTES = DictationEngine.BYTES_PER_SECOND * 60L * 30
    private const val MIN_BYTES = DictationEngine.BYTES_PER_SECOND / 4L
    private const val SYNC_BYTES = DictationEngine.BYTES_PER_SECOND * 5L
    // Each piece reaches the recognizer whole; ML Kit was tried with up to 5 minutes.
    private const val PIECE_BYTES = DictationEngine.BYTES_PER_SECOND * 60 * 4
    private const val PIECE_SEARCH = DictationEngine.BYTES_PER_SECOND * 20
    private const val MAX_QUEUED_CHUNKS = 600 // 60 s the recognizer may fall behind the microphone
    private const val MAX_ATTEMPTS = 3
    private val RETRY_MS = longArrayOf(0, 3_000, 10_000, 30_000)
}
