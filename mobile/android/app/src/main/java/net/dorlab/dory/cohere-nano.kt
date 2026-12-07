package net.dorlab.dory

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import org.json.JSONObject

/**
 * CohereNanoEngine runs Cohere Transcribe 2 Nano (450M) on-device on Android
 * using ONNX Runtime. Audio stays on the phone; no node connection is needed.
 */
object CohereNanoEngine {
    private const val HF_REPO = "whisperian/cohere-transcribe-2.0-nano-onnx"
    private const val HF_REV = "main"
    private const val SAMPLE_RATE = 16000
    private const val MAX_TOKENS = 448

    private val REQUIRED_FILES = listOf(
        "manifest.json",
        "tokenizer.json",
        "encoder/model.onnx",
        "cache_init/model.onnx",
        "decoder/model.onnx",
    )

    fun interface Progress {
        fun onProgress(file: String, index: Int, total: Int, done: Long, size: Long)
    }

    @JvmStatic
    fun directory(context: Context): File =
        AssistantModels.directory(context, AssistantModels.COHERE_NANO)

    @JvmStatic
    fun isInstalled(context: Context): Boolean {
        val dir = directory(context)
        return REQUIRED_FILES.all { rel ->
            val f = File(dir, rel)
            f.isFile && f.length() > 0
        }
    }

    @JvmStatic
    fun download(context: Context, progress: Progress?) {
        val dir = directory(context)
        if (!dir.exists() && !dir.mkdirs()) {
            throw IllegalStateException("No se pudo crear la carpeta del modelo.")
        }
        val total = REQUIRED_FILES.size
        REQUIRED_FILES.forEachIndexed { idx, rel ->
            val dest = File(dir, rel)
            if (dest.isFile && dest.length() > 0) {
                progress?.onProgress(rel, idx + 1, total, dest.length(), dest.length())
                return@forEachIndexed
            }
            dest.parentFile?.mkdirs()
            val part = File(dest.parentFile, "${dest.name}.part")
            val url = URL("https://huggingface.co/$HF_REPO/resolve/$HF_REV/$rel")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = true
            }
            try {
                if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                    throw IllegalStateException("Hugging Face respondió HTTP ${conn.responseCode} para $rel")
                }
                val size = conn.contentLengthLong
                var done = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(part).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            progress?.onProgress(rel, idx + 1, total, done, size)
                        }
                    }
                }
                if (!part.renameTo(dest)) {
                    throw IllegalStateException("No se pudo guardar $rel")
                }
            } catch (e: Throwable) {
                part.delete()
                throw e
            } finally {
                conn.disconnect()
            }
        }
    }

    /**
     * Transcribes 16 kHz mono float32 PCM using the installed ONNX encoder/decoder.
     * Supports 14 languages (defaults to device language when supported, else auto)
     * and clean vs verbatim transcript style.
     */
    @JvmStatic
    fun transcribe(
        context: Context,
        pcm16k: FloatArray,
        language: String = deviceLanguage(),
        clean: Boolean = true,
    ): String {
        if (!isInstalled(context)) {
            throw IllegalStateException("Descarga primero Cohere Transcribe 2 Nano.")
        }
        if (pcm16k.size < 320) return ""
        val dir = directory(context)
        val env = OrtEnvironment.getEnvironment()
        val opts = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(max(2, Runtime.getRuntime().availableProcessors() / 2))
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        }
        val vocab = loadVocab(File(dir, "tokenizer.json"))
        val features = logMelSpectrogram(pcm16k)
        val nFrames = features[0].size
        val nMels = features.size

        env.createSession(File(dir, "encoder/model.onnx").absolutePath, opts).use { encoder ->
            val flat = FloatArray(nMels * nFrames)
            for (m in 0 until nMels) {
                System.arraycopy(features[m], 0, flat, m * nFrames, nFrames)
            }
            val melTensor = OnnxTensor.createTensor(
                env,
                FloatBuffer.wrap(flat),
                longArrayOf(1, nMels.toLong(), nFrames.toLong()),
            )
            val lenTensor = OnnxTensor.createTensor(
                env,
                LongBuffer.wrap(longArrayOf(nFrames.toLong())),
                longArrayOf(1),
            )
            melTensor.use { mel ->
                lenTensor.use { len ->
                    val encInputs = mutableMapOf<String, OnnxTensor>()
                    val names = encoder.inputNames.toList()
                    encInputs[names[0]] = mel
                    if (names.size > 1) encInputs[names[1]] = len
                    encoder.run(encInputs).use { encOut ->
                        val encHidden = encOut[0] as OnnxTensor
                        return decodeAutoregressive(env, opts, dir, encHidden, vocab, language, clean)
                    }
                }
            }
        }
    }

    private fun decodeAutoregressive(
        env: OrtEnvironment,
        opts: OrtSession.SessionOptions,
        dir: File,
        encHidden: OnnxTensor,
        vocab: Vocab,
        language: String,
        clean: Boolean,
    ): String {
        val prompt = buildPromptTokens(vocab, language, clean)
        val generated = mutableListOf<Int>()
        env.createSession(File(dir, "decoder/model.onnx").absolutePath, opts).use { decoder ->
            val tokens = prompt.toMutableList()
            for (step in 0 until MAX_TOKENS) {
                val ids = LongArray(tokens.size) { tokens[it].toLong() }
                val idTensor = OnnxTensor.createTensor(
                    env,
                    LongBuffer.wrap(ids),
                    longArrayOf(1, ids.size.toLong()),
                )
                idTensor.use { tIds ->
                    val inputs = mutableMapOf<String, OnnxTensor>()
                    val names = decoder.inputNames.toList()
                    inputs[names[0]] = tIds
                    if (names.size > 1) inputs[names[1]] = encHidden
                    decoder.run(inputs).use { out ->
                        @Suppress("UNCHECKED_CAST")
                        val logits = out[0].value as Array<Array<FloatArray>>
                        val last = logits[0][logits[0].size - 1]
                        val next = argmax(last)
                        if (next == vocab.eosId || next == vocab.eotId) break
                        tokens.add(next)
                        generated.add(next)
                    }
                }
            }
        }
        return vocab.decode(generated).trim()
    }

    private fun deviceLanguage(): String {
        val code = Locale.getDefault().language.lowercase(Locale.ROOT)
        return if (code in SUPPORTED_LANGUAGES) code else "auto"
    }

    private val SUPPORTED_LANGUAGES = setOf(
        "en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"
    )

    private fun argmax(values: FloatArray): Int {
        var bestIdx = 0
        var bestVal = Float.NEGATIVE_INFINITY
        for (i in values.indices) {
            if (values[i] > bestVal) {
                bestVal = values[i]
                bestIdx = i
            }
        }
        return bestIdx
    }

    private fun buildPromptTokens(vocab: Vocab, language: String, clean: Boolean): List<Int> {
        val out = mutableListOf<Int>()
        vocab.tokenId("<|startoftranscript|>")?.let(out::add)
        val langTok = if (language in SUPPORTED_LANGUAGES) "<|$language|>" else "<|unklang|>"
        vocab.tokenId(langTok)?.let(out::add)
        val styleTok = if (clean) "<|clean|>" else "<|verbatim|>"
        vocab.tokenId(styleTok)?.let(out::add)
        vocab.tokenId("<|transcribe|>")?.let(out::add)
        return if (out.isNotEmpty()) out else listOf(vocab.bosId)
    }

    private class Vocab(
        private val idToToken: Map<Int, String>,
        private val tokenToId: Map<String, Int>,
    ) {
        val bosId: Int = tokenToId["<|startoftranscript|>"] ?: tokenToId["<s>"] ?: 1
        val eosId: Int = tokenToId["<|endoftext|>"] ?: tokenToId["</s>"] ?: 2
        val eotId: Int = tokenToId["<|endoftranscript|>"] ?: eosId

        fun tokenId(token: String): Int? = tokenToId[token]

        fun decode(ids: List<Int>): String {
            val sb = StringBuilder()
            for (id in ids) {
                val tok = idToToken[id] ?: continue
                if (tok.startsWith("<|") && tok.endsWith("|>")) continue
                sb.append(tok.replace("▁", " ").replace("Ġ", " "))
            }
            return sb.toString()
        }
    }

    private fun loadVocab(file: File): Vocab {
        val root = JSONObject(file.readText())
        val idToToken = HashMap<Int, String>()
        val tokenToId = HashMap<String, Int>()
        val modelVocab = root.optJSONObject("model")?.optJSONObject("vocab")
        if (modelVocab != null) {
            val keys = modelVocab.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val id = modelVocab.getInt(k)
                idToToken[id] = k
                tokenToId[k] = id
            }
        }
        val added = root.optJSONArray("added_tokens")
        if (added != null) {
            for (i in 0 until added.length()) {
                val item = added.getJSONObject(i)
                val id = item.getInt("id")
                val content = item.getString("content")
                idToToken[id] = content
                tokenToId[content] = id
            }
        }
        return Vocab(idToToken, tokenToId)
    }

    // 128-bin log-Mel spectrogram at 16 kHz (25 ms window, 10 ms hop) for FastConformer.
    private fun logMelSpectrogram(pcm: FloatArray): Array<FloatArray> {
        val nFft = 512
        val winLen = 400
        val hopLen = 160
        val nMels = 128
        val nFrames = max(1, (pcm.size - winLen) / hopLen + 1)
        val window = FloatArray(winLen) { i -> (0.5 - 0.5 * cos(2.0 * PI * i / winLen)).toFloat() }
        val bins = nFft / 2 + 1
        val out = Array(nMels) { FloatArray(nFrames) }
        val re = DoubleArray(nFft)
        val im = DoubleArray(nFft)
        val power = DoubleArray(bins)

        for (f in 0 until nFrames) {
            val offset = f * hopLen
            for (i in 0 until nFft) {
                val s = if (i < winLen && offset + i < pcm.size) pcm[offset + i] * window[i] else 0f
                re[i] = s.toDouble()
                im[i] = 0.0
            }
            fft(re, im)
            for (b in 0 until bins) {
                power[b] = re[b] * re[b] + im[b] * im[b]
            }
            for (m in 0 until nMels) {
                val binIdx = min(bins - 1, (m * bins) / nMels)
                out[m][f] = ln(max(1e-10, power[binIdx])).toFloat()
            }
        }
        return out
    }

    private fun fft(re: DoubleArray, im: DoubleArray) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) {
                j = j xor bit
                bit = bit shr 1
            }
            j = j xor bit
            if (i < j) {
                val tr = re[i]; re[i] = re[j]; re[j] = tr
                val ti = im[i]; im[i] = im[j]; im[j] = ti
            }
        }
        var len = 2
        while (len <= n) {
            val ang = -2.0 * PI / len
            val wlenRe = cos(ang)
            val wlenIm = sin(ang)
            var i = 0
            while (i < n) {
                var wRe = 1.0
                var wIm = 0.0
                for (k in 0 until len / 2) {
                    val uRe = re[i + k]
                    val uIm = im[i + k]
                    val vRe = re[i + k + len / 2] * wRe - im[i + k + len / 2] * wIm
                    val vIm = re[i + k + len / 2] * wIm + im[i + k + len / 2] * wRe
                    re[i + k] = uRe + vRe
                    im[i + k] = uIm + vIm
                    re[i + k + len / 2] = uRe - vRe
                    im[i + k + len / 2] = uIm - vIm
                    val nextRe = wRe * wlenRe - wIm * wlenIm
                    wIm = wRe * wlenIm + wIm * wlenRe
                    wRe = nextRe
                }
                i += len
            }
            len = len shl 1
        }
    }
}

/**
 * CohereNanoCapture records 16 kHz mono audio for IdeaCaptureActivity (voice assistant)
 * and transcribes it on-device with CohereNanoEngine when stopped.
 */
internal class CohereNanoCapture(
    private val context: Context,
    private val listener: Listener,
) {
    interface Listener {
        fun onReady()
        fun onLevel(level: Float)
        fun onFinal(text: String)
        fun onError(message: String)
    }

    @Volatile private var recording = false
    @Volatile private var cancelled = false
    private var thread: Thread? = null

    @SuppressLint("MissingPermission")
    fun start() {
        recording = true
        cancelled = false
        thread = Thread({
            val minBuf = AudioRecord.getMinBufferSize(
                16000,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            val recorder = AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                16000,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                max(minBuf * 2, 6400),
            )
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                listener.onError("No se pudo abrir el micrófono.")
                return@Thread
            }
            val chunks = ArrayList<ShortArray>()
            var totalSamples = 0
            val buf = ShortArray(1600)
            try {
                recorder.startRecording()
                listener.onReady()
                while (recording && !cancelled && totalSamples < 16000 * 300) {
                    val read = recorder.read(buf, 0, buf.size)
                    if (read > 0) {
                        val copy = buf.copyOf(read)
                        chunks.add(copy)
                        totalSamples += read
                        listener.onLevel(rmsLevel(copy))
                    }
                }
            } finally {
                try { recorder.stop() } catch (_: Exception) {}
                recorder.release()
            }
            if (cancelled) return@Thread
            val pcm = FloatArray(totalSamples)
            var offset = 0
            for (c in chunks) {
                for (s in c) pcm[offset++] = s / 32768f
            }
            try {
                val text = CohereNanoEngine.transcribe(context, pcm)
                listener.onFinal(text)
            } catch (e: Throwable) {
                listener.onError(e.message ?: "No se pudo transcribir el audio.")
            }
        }, "cohere-nano-capture").apply { start() }
    }

    fun stop() {
        recording = false
    }

    fun cancel() {
        cancelled = true
        recording = false
    }

    private fun rmsLevel(samples: ShortArray): Float {
        var energy = 0.0
        for (s in samples) {
            val f = s / 32768.0
            energy += f * f
        }
        val db = 20.0 * log10(sqrt(energy / max(1, samples.size)))
        return ((db + 48.0) / 30.0).toFloat().coerceIn(0f, 1f)
    }
}
