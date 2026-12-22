package net.dorlab.dory

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import org.json.JSONObject

/**
 * DictationStore keeps every dictation of the last 24 hours on the phone: one
 * JSON file with its state and one with its audio (raw 16 kHz mono PCM), written
 * while the user speaks. It lives outside Android's cloud backup (ADR-063).
 *
 * The JSON is what the page reads. Its fields:
 *  - id, created (ms), origin (host:port of the node page) and node (its id)
 *  - target, url, title, draft: where the text belongs, opaque to the phone
 *  - outbound: the request "Enviar" makes; its body.text is before + speech + after
 *  - send: the user asked to send it; consumed: its box already has the text
 *  - state, text, error, duration (ms) and, internally, offset, attempts and wait
 */
internal object DictationStore {
    const val KEEP_MS = 24L * 60 * 60 * 1000

    const val RECORDING = "recording"
    const val PAUSED = "paused"
    const val RECORDED = "recorded"
    const val TRANSCRIBING = "transcribing"
    const val SENDING = "sending"
    const val DONE = "done"
    const val SENT = "sent"
    const val FAILED = "failed"
    const val CANCELLED = "cancelled"

    /** States that still have work to do once the recording ended. */
    val unfinished = setOf(RECORDING, PAUSED, RECORDED, TRANSCRIBING, SENDING)

    private val ids = Regex("[A-Za-z0-9-]{8,64}")

    fun validId(id: String?) = id != null && ids.matches(id)

    private fun directory(context: Context) = File(context.noBackupFilesDir, "dictations").apply { mkdirs() }
    private fun meta(context: Context, id: String) = AtomicFile(File(directory(context), "$id.json"))
    fun audio(context: Context, id: String) = File(directory(context), "$id.pcm")

    @Synchronized
    fun create(context: Context, record: JSONObject) = write(context, record)

    @Synchronized
    fun read(context: Context, id: String): JSONObject? {
        if (!validId(id)) return null
        return try { JSONObject(String(meta(context, id).readFully())) } catch (_: Exception) { null }
    }

    /** Changes a stored dictation; returns it, or null when it was deleted meanwhile. */
    @Synchronized
    fun update(context: Context, id: String, change: (JSONObject) -> Unit): JSONObject? {
        val record = read(context, id) ?: return null
        change(record)
        write(context, record)
        return record
    }

    @Synchronized
    fun list(context: Context): List<JSONObject> =
        directory(context).listFiles { file -> file.name.endsWith(".json") }.orEmpty()
            .mapNotNull { read(context, it.name.removeSuffix(".json")) }
            .sortedBy { it.optLong("created") }

    @Synchronized
    fun delete(context: Context, id: String) {
        if (!validId(id)) return
        meta(context, id).delete()
        audio(context, id).delete()
    }

    /** Deletes what is older than 24 hours, except [keep], the one being recorded. */
    @Synchronized
    fun purge(context: Context, keep: String?, now: Long = System.currentTimeMillis()) {
        for (record in list(context)) {
            val id = record.optString("id")
            if (id != keep && expired(record.optLong("created"), now)) delete(context, id)
        }
        // Audio whose JSON never got written has no other owner.
        directory(context).listFiles().orEmpty()
            .filter { it.name.substringBefore('.') != keep && expired(it.lastModified(), now) }
            .forEach { it.delete() }
    }

    fun expired(created: Long, now: Long) = now - created >= KEEP_MS

    private fun write(context: Context, record: JSONObject) {
        val file = meta(context, record.getString("id"))
        var out: FileOutputStream? = null
        try {
            out = file.startWrite()
            out.write(record.toString().toByteArray())
            file.finishWrite(out)
        } catch (error: Exception) {
            if (out != null) file.failWrite(out)
            throw error
        }
    }

    /** Reads [length] bytes of the audio from [offset]; shorter at the end of the file. */
    fun readAudio(context: Context, id: String, offset: Long, length: Int): ByteArray {
        RandomAccessFile(audio(context, id), "r").use { file ->
            val size = (file.length() - offset).coerceIn(0, length.toLong()).toInt() and 1.inv()
            val bytes = ByteArray(size)
            file.seek(offset)
            file.readFully(bytes)
            return bytes
        }
    }
}

/** What the text of a message is once the speech is known. */
internal fun messageText(before: String, speech: String, after: String) = (before + speech.trim() + after).trim()

private const val FRAME = 3200 // 100 ms of 16-bit audio at 16 kHz

/**
 * segmentEnd cuts long audio in pieces a recognizer takes whole: it returns
 * where the first piece of [pcm] ends, at the quietest moment of its last
 * [search] bytes, or its whole size when it fits in [maximum].
 */
internal fun segmentEnd(pcm: ByteArray, maximum: Int, search: Int): Int {
    if (pcm.size <= maximum) return pcm.size
    var best = maximum
    var lowest = Double.POSITIVE_INFINITY
    var start = ((maximum - search).coerceAtLeast(FRAME) / FRAME) * FRAME
    while (start + FRAME <= maximum) {
        val energy = energy(pcm, start, FRAME)
        if (energy < lowest) { lowest = energy; best = start + FRAME / 2 }
        start += FRAME
    }
    return best
}

/** Mean energy of 16-bit little-endian samples, from 0 to 1. */
internal fun energy(pcm: ByteArray, from: Int, count: Int): Double {
    var sum = 0.0
    var i = from
    while (i + 1 < from + count) {
        val sample = ((pcm[i].toInt() and 255) or (pcm[i + 1].toInt() shl 8)).toShort() / 32768.0
        sum += sample * sample
        i += 2
    }
    return sum / (count / 2).coerceAtLeast(1)
}
