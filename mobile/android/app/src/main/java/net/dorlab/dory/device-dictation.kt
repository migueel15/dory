package net.dorlab.dory

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Resources
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Log
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.common.GenAiException
import com.google.mlkit.genai.common.audio.AudioSource
import com.google.mlkit.genai.speechrecognition.SpeechRecognition
import com.google.mlkit.genai.speechrecognition.SpeechRecognizer
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerResponse
import com.google.mlkit.genai.speechrecognition.speechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.speechRecognizerRequest
import java.util.Locale
import kotlin.math.log10
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * DeviceDictation transcribes the composer's dictation on the phone with ML Kit
 * GenAI Speech Recognition (ADR-049): the microphone audio never leaves it.
 * Every result goes to the page through events as one JSON event.
 */
internal class DeviceDictation(private val context: Context, private val events: Events) {
    fun interface Events { fun emit(event: JSONObject) }

    private class Session(val id: String) {
        @Volatile var stopping = false
        var job: Job? = null
    }

    /** The engine chosen before recording, so availability and capture cannot disagree. */
    private sealed class Engine {
        object Nano : Engine()
        class Native(val recognizer: SpeechRecognizer) : Engine()
    }

    private fun emit(event: JSONObject) = events.emit(event)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private var session: Session? = null

    fun check() {
        scope.launch { emit(JSONObject().put("type", "availability").put("available", available())) }
    }

    fun start(id: String) {
        val next = Session(id)
        val previous = synchronized(lock) { session.also { session = next } }
        previous?.job?.cancel()
        next.job = scope.launch {
            try {
                previous?.job?.join()
                val text = run(next)
                // A blocked transcription cannot be cancelled mid-call; stop here
                // instead of inserting text after a cancel or a move to background.
                currentCoroutineContext().ensureActive()
                emit(event(next, "final").put("text", text))
            } catch (_: CancellationException) {
                emit(event(next, "error").put("code", "cancelled"))
            } catch (error: Throwable) {
                Log.e("DeviceDictation", "Dictation failed", error)
                emit(event(next, "error").put("code", code(error)).put("message", message(error)))
            } finally {
                synchronized(lock) { if (session === next) session = null }
            }
        }
    }

    /** stop ends the capture; the recognizer finishes the audio it already has. */
    fun stop(id: String) {
        synchronized(lock) { session?.takeIf { it.id == id } }?.stopping = true
    }

    fun cancel(id: String?) {
        synchronized(lock) { session?.takeIf { id == null || it.id == id } }?.job?.cancel()
    }

    fun close() = scope.cancel()

    private fun event(session: Session, type: String) = JSONObject().put("id", session.id).put("type", type)

    // The shared dictation preference decides this once for the composer and the
    // voice assistant: Cohere Nano only when the user chose it and it is installed.
    private fun nanoSelected(): Boolean =
        AssistantModels.COHERE_NANO == AssistantModels.selected(context) && CohereNanoEngine.isInstalled(context)

    private suspend fun available(): Boolean {
        if (nanoSelected()) return true
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        for (mode in modes) {
            val usable = client(mode).use { client ->
                try { client.checkStatus() != FeatureStatus.UNAVAILABLE } catch (_: GenAiException) { false }
            }
            if (usable) return true
        }
        return false
    }

    /**
     * Resolves the engine once, before the microphone opens: the user's explicit
     * choice when it is usable, otherwise Android's native dictation, the only
     * automatic fallback. The microphone never starts for an engine that cannot finish.
     */
    private suspend fun resolve(session: Session): Engine {
        if (nanoSelected()) return Engine.Nano
        return Engine.Native(prepare(session))
    }

    // prepare returns the first native mode whose model is on the phone, downloading it once if needed.
    private suspend fun prepare(session: Session): SpeechRecognizer {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) throw DictationException("unavailable")
        for (mode in modes) {
            val client = client(mode)
            try {
                var status = client.checkStatus()
                if (status == FeatureStatus.DOWNLOADABLE || status == FeatureStatus.DOWNLOADING) {
                    emit(event(session, "downloading"))
                    val result = client.download().first { it is DownloadStatus.DownloadCompleted || it is DownloadStatus.DownloadFailed }
                    if (result is DownloadStatus.DownloadFailed) throw result.e
                    status = client.checkStatus()
                }
                if (status == FeatureStatus.AVAILABLE) return client
            } catch (error: GenAiException) {
                if (error.errorCode !in unavailableCodes) { client.close(); throw error }
            } catch (error: Throwable) {
                client.close()
                throw error
            }
            client.close()
        }
        throw DictationException("unavailable")
    }

    private suspend fun run(session: Session): String = when (val engine = resolve(session)) {
        Engine.Nano -> runCohereNano(session)
        is Engine.Native -> runNative(session, engine.recognizer)
    }

    @SuppressLint("MissingPermission") // MainActivity starts a session only with RECORD_AUDIO granted.
    private suspend fun runNative(session: Session, recognizer: SpeechRecognizer): String {
        val capacity = maxOf(32000, AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT))
        val microphone = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, capacity)
        val pipe = ParcelFileDescriptor.createPipe()
        try {
            if (microphone.state != AudioRecord.STATE_INITIALIZED) throw DictationException("microphone")
            val request = speechRecognizerRequest { audioSource = AudioSource.fromPfd(pipe[0], AudioSource.Mode.STREAMING) }
            return coroutineScope {
                val chunks = Channel<ByteArray>(maxQueuedChunks)
                microphone.startRecording()
                if (microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw DictationException("microphone")
                emit(event(session, "recording"))
                launch { capture(session, microphone, chunks) }
                // The recognizer reads the pipe at its own pace; closing it marks the end of
                // the audio. Non-blocking writes keep the session cancellable if it stalls.
                launch {
                    Os.fcntlInt(pipe[1].fileDescriptor, OsConstants.F_SETFL, OsConstants.O_NONBLOCK)
                    for (chunk in chunks) write(pipe[1], chunk)
                    pipe[1].close()
                }
                val text = StringBuilder()
                var partial = ""
                var completed = false
                recognizer.startRecognition(request).collect { response ->
                    when (response) {
                        is SpeechRecognizerResponse.FinalTextResponse -> { text.append(response.text); partial = "" }
                        is SpeechRecognizerResponse.PartialTextResponse -> partial = response.text
                        is SpeechRecognizerResponse.ErrorResponse -> throw response.e
                        is SpeechRecognizerResponse.CompletedResponse -> completed = true
                        else -> Unit
                    }
                    emit(event(session, "partial").put("text", (text.toString() + partial).trim()))
                }
                if (!completed) throw DictationException("incomplete")
                (text.toString() + partial).trim()
            }
        } finally {
            withContext(NonCancellable) { runCatching { recognizer.stopRecognition() } }
            runCatching { if (microphone.recordingState == AudioRecord.RECORDSTATE_RECORDING) microphone.stop() }
            microphone.release()
            recognizer.close()
            pipe.forEach { runCatching { it.close() } }
        }
    }

    private suspend fun write(pipe: ParcelFileDescriptor, chunk: ByteArray) {
        var offset = 0
        var waited = 0
        while (offset < chunk.size) {
            try {
                offset += Os.write(pipe.fileDescriptor, chunk, offset, chunk.size - offset)
                waited = 0
            } catch (error: ErrnoException) {
                if (error.errno != OsConstants.EAGAIN) throw DictationException("incomplete")
                if (++waited > 500) throw DictationException("incomplete") // 5 s without reading
                delay(10)
            }
        }
    }

    // capture reads the microphone until stop or the time limit, then drains what it still holds.
    private suspend fun capture(session: Session, microphone: AudioRecord, chunks: Channel<ByteArray>) {
        val buffer = ByteArray(3200) // 100 ms
        var bytes = 0L
        try {
            while (true) {
                currentCoroutineContext().ensureActive()
                val draining = session.stopping || bytes >= maxBytes
                val count = microphone.read(buffer, 0, buffer.size, if (draining) AudioRecord.READ_NON_BLOCKING else AudioRecord.READ_BLOCKING)
                if (count < 0) throw DictationException("microphone")
                if (count == 0) { if (draining) break else continue }
                if (!chunks.trySend(buffer.copyOf(count)).isSuccess) throw DictationException("overflow")
                bytes += count
                emit(event(session, "level").put("level", level(buffer, count)))
            }
            microphone.stop()
        } finally {
            chunks.close()
        }
        emit(event(session, "finishing"))
    }

    private fun level(buffer: ByteArray, count: Int): Double {
        var energy = 0.0
        for (i in 0 until count - 1 step 2) {
            val sample = ((buffer[i].toInt() and 255) or (buffer[i + 1].toInt() shl 8)).toShort() / 32768.0
            energy += sample * sample
        }
        val decibels = 20 * log10(sqrt(energy / (count / 2).coerceAtLeast(1)).coerceAtLeast(1e-9))
        return ((decibels + 48) / 30).coerceIn(0.0, 1.0)
    }

    private fun client(mode: Int) = SpeechRecognition.getClient(speechRecognizerOptions {
        locale = speechLocale(Resources.getSystem().configuration.locales[0])
        preferredMode = mode
    })

    @SuppressLint("MissingPermission")
    private suspend fun runCohereNano(session: Session): String {
        val capacity = maxOf(32000, AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT))
        val microphone = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, capacity)
        if (microphone.state != AudioRecord.STATE_INITIALIZED) {
            microphone.release()
            throw DictationException("microphone")
        }
        val chunks = ArrayList<ShortArray>()
        var totalSamples = 0
        val buf = ShortArray(1600)
        try {
            microphone.startRecording()
            if (microphone.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw DictationException("microphone")
            emit(event(session, "recording"))
            while (!session.stopping && totalSamples < rate * 300) {
                currentCoroutineContext().ensureActive()
                val read = microphone.read(buf, 0, buf.size)
                if (read < 0) throw DictationException("microphone")
                if (read > 0) {
                    val copy = buf.copyOf(read)
                    chunks.add(copy)
                    totalSamples += read
                    var energy = 0.0
                    for (s in copy) {
                        val f = s / 32768.0
                        energy += f * f
                    }
                    val db = 20.0 * log10(sqrt(energy / copy.size))
                    val level = ((db + 48.0) / 30.0).coerceIn(0.0, 1.0)
                    emit(event(session, "level").put("level", level))
                }
            }
        } finally {
            try { microphone.stop() } catch (_: Exception) {}
            microphone.release()
        }
        currentCoroutineContext().ensureActive()
        emit(event(session, "finishing"))
        val pcm = FloatArray(totalSamples)
        var offset = 0
        for (c in chunks) {
            for (s in c) pcm[offset++] = s / 32768f
        }
        val text = CohereNanoEngine.transcribe(context, pcm)
        currentCoroutineContext().ensureActive()
        return text
    }

    private class DictationException(val code: String) : Exception(code)

    private fun code(error: Throwable): String = when (error) {
        is DictationException -> error.code
        is SecurityException -> "permission"
        is GenAiException -> when {
            error.message.orEmpty().contains("NO_SPEECH_DETECTED") -> "no-speech"
            error.errorCode == GenAiException.ErrorCode.NOT_ENOUGH_DISK_SPACE -> "storage"
            error.errorCode == GenAiException.ErrorCode.PER_APP_BATTERY_USE_QUOTA_EXCEEDED -> "quota"
            error.errorCode == GenAiException.ErrorCode.BUSY -> "busy"
            error.errorCode == GenAiException.ErrorCode.AUDIO_BUFFER_OVERFLOW -> "overflow"
            error.errorCode == GenAiException.ErrorCode.NEEDS_SYSTEM_UPDATE || error.errorCode == GenAiException.ErrorCode.AICORE_INCOMPATIBLE -> "needs-update"
            error.message.orEmpty().contains("DOWNLOAD_ERROR") -> "download"
            else -> "failed"
        }
        else -> "failed"
    }

    private fun message(error: Throwable) = when (code(error)) {
        "unavailable" -> "El dictado en el móvil no está disponible para el idioma de este dispositivo."
        "permission" -> "Dory necesita permiso de micrófono para dictar."
        "microphone" -> "No se pudo usar el micrófono del móvil."
        "no-speech" -> "No se detectó voz. Vuelve a dictar."
        "storage" -> "No hay espacio para el modelo de dictado. Libera almacenamiento y vuelve a intentarlo."
        "quota" -> "Android limitó el dictado en el móvil por uso de batería. Espera o carga el móvil y vuelve a intentarlo."
        "busy" -> "El reconocimiento de voz del móvil está ocupado. Espera y vuelve a intentarlo."
        "overflow", "incomplete" -> "El reconocimiento no procesó toda la grabación. No se añadió texto."
        "needs-update" -> "Actualiza Android y sus servicios de voz para dictar en el móvil."
        "download" -> "No se pudo descargar el modelo de dictado. Comprueba la conexión y vuelve a intentarlo."
        else -> "Falló el dictado en el móvil."
    }

    private companion object {
        const val rate = 16000
        const val maxBytes = rate * 2L * 300 // 5 minutes of 16-bit mono audio
        const val maxQueuedChunks = 600 // 60 s the recognizer may fall behind the microphone
        val modes = listOf(SpeechRecognizerOptions.Mode.MODE_ADVANCED, SpeechRecognizerOptions.Mode.MODE_BASIC)
        val unavailableCodes = setOf(
            GenAiException.ErrorCode.NOT_AVAILABLE,
            GenAiException.ErrorCode.NOT_SUPPORTED,
            GenAiException.ErrorCode.AICORE_INCOMPATIBLE,
            GenAiException.ErrorCode.NEEDS_SYSTEM_UPDATE,
        )
    }
}

// ML Kit reports every mode unavailable for tags with Unicode extensions
// (es-ES-u-mu-celsius) and accepts Simplified Chinese only as cmn-Hans-CN.
internal fun speechLocale(system: Locale): Locale {
    val locale = system.stripExtensions()
    val simplified = locale.language == "zh" && (locale.script == "Hans" || (locale.script.isEmpty() && locale.country == "CN"))
    return if (simplified) Locale.forLanguageTag("cmn-Hans-CN") else locale
}
