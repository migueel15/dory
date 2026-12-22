package net.dorlab.dory

import android.content.Context
import android.content.res.Resources
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal class DictationException(val code: String) : Exception(code)

/**
 * DictationEngine turns speech into text on the phone, with Cohere Nano when
 * the user chose it and ML Kit GenAI Speech Recognition otherwise (ADR-049):
 * the audio never leaves the phone.
 */
internal object DictationEngine {
    // The shared dictation preference decides this once for the composer and the
    // voice assistant: Cohere Nano only when the user chose it and it is installed.
    fun nano(context: Context): Boolean =
        AssistantModels.COHERE_NANO == AssistantModels.selected(context) && CohereNanoEngine.isInstalled(context)

    suspend fun available(context: Context): Boolean {
        if (nano(context)) return true
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        for (mode in modes) {
            val usable = client(mode).use { client ->
                try { client.checkStatus() != FeatureStatus.UNAVAILABLE } catch (_: GenAiException) { false }
            }
            if (usable) return true
        }
        return false
    }

    /** The first ML Kit mode whose model is on the phone, downloading it once if needed. */
    suspend fun prepare(downloading: () -> Unit = {}): SpeechRecognizer {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) throw DictationException("unavailable")
        for (mode in modes) {
            val client = client(mode)
            try {
                var status = client.checkStatus()
                if (status == FeatureStatus.DOWNLOADABLE || status == FeatureStatus.DOWNLOADING) {
                    downloading()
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

    /**
     * Recognizes the audio that arrives through [chunks] until it is closed.
     * It throws when the recognizer stops before the end, so a cut text never
     * passes for the whole one. [paced] feeds the audio at the speed it was spoken.
     */
    suspend fun recognize(recognizer: SpeechRecognizer, chunks: ReceiveChannel<ByteArray>, paced: Boolean = false, partial: (String) -> Unit = {}): String {
        val pipe = ParcelFileDescriptor.createPipe()
        try {
            val request = speechRecognizerRequest { audioSource = AudioSource.fromPfd(pipe[0], AudioSource.Mode.STREAMING) }
            return coroutineScope {
                // The recognizer reads the pipe at its own pace; closing it marks the end of
                // the audio. Non-blocking writes keep the session cancellable if it stalls.
                val writer = launch {
                    Os.fcntlInt(pipe[1].fileDescriptor, OsConstants.F_SETFL, OsConstants.O_NONBLOCK)
                    for (chunk in chunks) {
                        write(pipe[1], chunk)
                        if (paced) delay(chunk.size * 1000L / BYTES_PER_SECOND)
                    }
                    pipe[1].close()
                }
                val text = StringBuilder()
                var pending = ""
                var completed = false
                recognizer.startRecognition(request).collect { response ->
                    when (response) {
                        is SpeechRecognizerResponse.FinalTextResponse -> { text.append(response.text); pending = "" }
                        is SpeechRecognizerResponse.PartialTextResponse -> pending = response.text
                        is SpeechRecognizerResponse.ErrorResponse -> throw response.e
                        is SpeechRecognizerResponse.CompletedResponse -> completed = true
                        else -> Unit
                    }
                    partial((text.toString() + pending).trim())
                }
                if (!completed || withTimeoutOrNull(1000) { writer.join() } == null) throw DictationException("incomplete")
                (text.toString() + pending).trim()
            }
        } finally {
            withContext(NonCancellable) { runCatching { recognizer.stopRecognition() } }
            recognizer.close()
            pipe.forEach { runCatching { it.close() } }
        }
    }

    /** Transcribes one piece of recorded audio; silence gives an empty text. */
    suspend fun transcribe(context: Context, pcm: ByteArray): String {
        if (nano(context)) {
            val samples = FloatArray(pcm.size / 2) { i -> ((pcm[2 * i].toInt() and 255) or (pcm[2 * i + 1].toInt() shl 8)).toShort() / 32768f }
            return CohereNanoEngine.transcribe(context, samples)
        }
        return try {
            recorded(pcm, false)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            when (code(error)) {
                "no-speech" -> ""
                // The recognizer could not take it that fast: once more as it was spoken.
                "overflow", "incomplete" -> recorded(pcm, true)
                else -> throw error
            }
        }
    }

    private suspend fun recorded(pcm: ByteArray, paced: Boolean): String = coroutineScope {
        val recognizer = prepare()
        val chunks = Channel<ByteArray>()
        val feed = launch {
            for (start in pcm.indices step CHUNK) chunks.send(pcm.copyOfRange(start, minOf(start + CHUNK, pcm.size)))
            chunks.close()
        }
        try { recognize(recognizer, chunks, paced) } finally { feed.cancel() }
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

    private fun client(mode: Int) = SpeechRecognition.getClient(speechRecognizerOptions {
        locale = speechLocale(Resources.getSystem().configuration.locales[0])
        preferredMode = mode
    })

    fun code(error: Throwable): String = when (error) {
        is DictationException -> error.code
        is SecurityException -> "permission"
        is GenAiException -> when {
            error.message.orEmpty().contains("NO_SPEECH_DETECTED") -> "no-speech"
            error.errorCode == GenAiException.ErrorCode.BACKGROUND_USE_BLOCKED -> "background"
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

    fun message(code: String) = when (code) {
        "unavailable" -> "El dictado en el móvil no está disponible para el idioma de este dispositivo."
        "permission" -> "Dory necesita permiso de micrófono para dictar."
        "microphone" -> "No se pudo usar el micrófono del móvil."
        "occupied" -> "Ya hay un dictado en marcha. Termínalo antes de empezar otro."
        "no-speech" -> "No se detectó voz. Vuelve a dictar."
        "background" -> "Abre Dory para terminar la transcripción."
        "storage" -> "No hay espacio para el modelo de dictado. Libera almacenamiento y vuelve a intentarlo."
        "quota" -> "Android limitó el dictado en el móvil por uso de batería. El audio está guardado: reinténtalo más tarde."
        "busy" -> "El reconocimiento de voz del móvil está ocupado. El audio está guardado: vuelve a intentarlo."
        "overflow", "incomplete" -> "El reconocimiento no procesó toda la grabación. El audio está guardado."
        "needs-update" -> "Actualiza Android y sus servicios de voz para dictar en el móvil."
        "download" -> "No se pudo descargar el modelo de dictado. Comprueba la conexión y vuelve a intentarlo."
        "network" -> "Sin conexión con el nodo. El mensaje se enviará al recuperarla."
        "unpaired" -> "El nodo ya no reconoce este móvil. Vuelve a emparejarlo y reintenta el envío."
        else -> "Falló el dictado en el móvil."
    }

    const val BYTES_PER_SECOND = 32000
    private const val CHUNK = 3200
    private val modes = listOf(SpeechRecognizerOptions.Mode.MODE_ADVANCED, SpeechRecognizerOptions.Mode.MODE_BASIC)
    private val unavailableCodes = setOf(
        GenAiException.ErrorCode.NOT_AVAILABLE,
        GenAiException.ErrorCode.NOT_SUPPORTED,
        GenAiException.ErrorCode.AICORE_INCOMPATIBLE,
        GenAiException.ErrorCode.NEEDS_SYSTEM_UPDATE,
    )
}

// ML Kit reports every mode unavailable for tags with Unicode extensions
// (es-ES-u-mu-celsius) and accepts Simplified Chinese only as cmn-Hans-CN.
internal fun speechLocale(system: Locale): Locale {
    val locale = system.stripExtensions()
    val simplified = locale.language == "zh" && (locale.script == "Hans" || (locale.script.isEmpty() && locale.country == "CN"))
    return if (simplified) Locale.forLanguageTag("cmn-Hans-CN") else locale
}
