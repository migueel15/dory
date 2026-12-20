package net.dorlab.dory

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.CancellationException
import java.util.zip.GZIPInputStream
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
    private const val DEFAULT_BLOCK_BYTES = 1024 * 1024
    private const val MARKER = ".complete"

    @Volatile private var active: HttpURLConnection? = null

    fun interface Progress {
        fun onProgress(file: String, index: Int, total: Int, done: Long, size: Long)
    }

    fun interface Cancellation {
        fun isCancelled(): Boolean
    }

    /** Unblocks a read in progress when the user cancels the download. */
    @JvmStatic
    fun abort() {
        active?.disconnect()
    }

    private class Entry(
        val name: String,
        val bytes: Long,
        val sha256: String,
        val asset: String,
        val assetSha256: String,
        val encoding: String,
    )

    @JvmStatic
    fun directory(context: Context): File =
        AssistantModels.directory(context, AssistantModels.COHERE_NANO)

    /**
     * True only after a verified download wrote [MARKER]. The marker avoids
     * treating a partial install or a corrupted same-size file as complete.
     */
    @JvmStatic
    fun isInstalled(context: Context): Boolean {
        val dir = directory(context)
        val config = File(dir, "config.json")
        if (!config.isFile || config.length() == 0L) return false
        val entries = try { bundleEntries(dir) } catch (_: Throwable) { return false }
        if (entries.isEmpty()) return false
        if (entries.any { !sizeMatches(File(dir, it.name), it) }) return false
        val expected = try { stamp(config, entries) } catch (_: Throwable) { return false }
        val marker = File(dir, MARKER)
        return marker.isFile && runCatching { marker.readText().trim() }.getOrNull() == expected
    }

    @JvmStatic
    fun download(context: Context, progress: Progress?) = download(context, progress, null)

    /**
     * Downloads or repairs the bundle. Existing files are re-verified by SHA-256,
     * so a corrupted file of the right size is replaced instead of skipped.
     */
    @JvmStatic
    fun download(context: Context, progress: Progress?, cancelled: Cancellation?) {
        val dir = directory(context)
        if (!dir.exists() && !dir.mkdirs()) {
            throw IllegalStateException("No se pudo crear la carpeta del modelo.")
        }

        val configFile = File(dir, "config.json")
        if (!configFile.isFile || configFile.length() == 0L) {
            downloadRaw("config.json", configFile, cancelled) { done, size ->
                progress?.onProgress("config.json", 1, 0, done, size)
            }
        }
        val entries = bundleEntries(dir)
        if (entries.isEmpty()) throw IllegalStateException("config.json no declara archivos.")
        val blockBytes = JSONObject(configFile.readText())
            .getJSONObject("onnx_bundle").optInt("storage_block_bytes", DEFAULT_BLOCK_BYTES)
        val total = entries.size + 1
        progress?.onProgress("config.json", 1, total, configFile.length(), configFile.length())

        var changed = false
        entries.forEachIndexed { idx, entry ->
            checkCancelled(cancelled)
            val step = idx + 2
            val dest = File(dir, entry.name)
            if (!matches(dest, entry)) {
                // A crash in the middle must not leave the old marker claiming success.
                if (!changed) File(dir, MARKER).delete()
                changed = true
                dest.parentFile?.mkdirs()
                if (entry.encoding == "raw") {
                    downloadRaw(entry.asset, dest, cancelled) { done, size ->
                        progress?.onProgress(entry.name, step, total, done, size)
                    }
                } else if (entry.encoding == "byte-shuffle-gzip-v1") {
                    val packed = File(dest.parentFile, "${dest.name}.bsgz.part")
                    val unpacked = File(dest.parentFile, "${dest.name}.unpack")
                    try {
                        downloadRaw(entry.asset, packed, cancelled) { done, size ->
                            progress?.onProgress(entry.name, step, total, done, size)
                        }
                        if (entry.assetSha256.isNotEmpty() && !sha256(packed).equals(entry.assetSha256, ignoreCase = true)) {
                            throw IllegalStateException("Checksum SHA-256 incorrecto para ${entry.asset}")
                        }
                        unpackByteShuffleGzip(packed, unpacked, entry.bytes, blockBytes, entry.sha256, cancelled)
                        if (dest.exists()) dest.delete()
                        if (!unpacked.renameTo(dest)) {
                            throw IllegalStateException("No se pudo guardar ${entry.name}")
                        }
                    } catch (e: Throwable) {
                        unpacked.delete()
                        throw e
                    } finally {
                        packed.delete()
                    }
                } else {
                    throw IllegalStateException("Codificación no soportada: ${entry.encoding}")
                }
            }
            if (!matches(dest, entry)) {
                dest.delete()
                throw IllegalStateException("Verificación incorrecta para ${entry.name}")
            }
            progress?.onProgress(entry.name, step, total, entry.bytes, entry.bytes)
        }
        File(dir, MARKER).writeText(stamp(configFile, entries))
    }

    private fun bundleEntries(dir: File): List<Entry> {
        val filesObj = JSONObject(File(dir, "config.json").readText())
            .getJSONObject("onnx_bundle").getJSONObject("files")
        val out = ArrayList<Entry>()
        val keys = filesObj.keys()
        while (keys.hasNext()) {
            val name = keys.next()
            val obj = filesObj.getJSONObject(name)
            out.add(Entry(
                name = name,
                bytes = obj.getLong("bytes"),
                sha256 = obj.optString("sha256", ""),
                asset = obj.getString("asset"),
                assetSha256 = obj.optString("asset_sha256", ""),
                encoding = obj.optString("encoding", "raw"),
            ))
        }
        return out
    }

    private fun sizeMatches(file: File, entry: Entry) =
        file.isFile && file.length() == entry.bytes

    private fun matches(file: File, entry: Entry): Boolean {
        if (!sizeMatches(file, entry)) return false
        return entry.sha256.isEmpty() || sha256(file).equals(entry.sha256, ignoreCase = true)
    }

    /** Binds the marker to this bundle: any change in the manifest invalidates it. */
    private fun stamp(config: File, entries: List<Entry>): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(config).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
        }
        for (entry in entries) {
            digest.update(entry.name.toByteArray())
            digest.update(entry.bytes.toString().toByteArray())
            digest.update(entry.sha256.toByteArray())
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun checkCancelled(cancelled: Cancellation?) {
        if (cancelled?.isCancelled() == true) throw CancellationException("Descarga cancelada")
    }

    private fun downloadRaw(
        relPath: String,
        dest: File,
        cancelled: Cancellation?,
        onProgress: (Long, Long) -> Unit,
    ) {
        dest.parentFile?.mkdirs()
        val part = File(dest.parentFile, "${dest.name}.part")
        val url = URL("https://huggingface.co/$HF_REPO/resolve/$HF_REV/$relPath")
        checkCancelled(cancelled)
        val conn = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 20_000
            readTimeout = 60_000
            instanceFollowRedirects = true
        }
        active = conn
        try {
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                throw IllegalStateException("Hugging Face respondió HTTP ${conn.responseCode} para $relPath")
            }
            val size = conn.contentLengthLong
            var done = 0L
            conn.inputStream.use { input ->
                FileOutputStream(part).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        checkCancelled(cancelled)
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, size)
                    }
                }
            }
            if (dest.exists()) dest.delete()
            if (!part.renameTo(dest)) {
                throw IllegalStateException("No se pudo guardar $relPath")
            }
        } catch (e: Throwable) {
            part.delete()
            throw e
        } finally {
            if (active === conn) active = null
            conn.disconnect()
        }
    }

    internal fun unpackByteShuffleGzip(
        source: File,
        target: File,
        expectedBytes: Long,
        blockBytes: Int,
        expectedSha256: String = "",
        cancelled: Cancellation? = null,
    ) {
        val digest = if (expectedSha256.isNotEmpty()) MessageDigest.getInstance("SHA-256") else null
        val block = ByteArray(blockBytes)
        val restored = ByteArray(blockBytes)
        GZIPInputStream(BufferedInputStream(FileInputStream(source), 64 * 1024)).use { gzip ->
            BufferedOutputStream(FileOutputStream(target), 64 * 1024).use { out ->
                var remaining = expectedBytes
                while (remaining > 0L) {
                    checkCancelled(cancelled)
                    val count = min(remaining, blockBytes.toLong()).toInt()
                    var readTotal = 0
                    while (readTotal < count) {
                        val n = gzip.read(block, readTotal, count - readTotal)
                        if (n < 0) throw IllegalStateException("Archivo comprimido truncado: ${source.name}")
                        readTotal += n
                    }
                    unshuffleBlock(block, restored, count)
                    out.write(restored, 0, count)
                    digest?.update(restored, 0, count)
                    remaining -= count
                }
                if (gzip.read() != -1) {
                    throw IllegalStateException("Archivo comprimido con datos extra: ${source.name}")
                }
            }
        }
        if (target.length() != expectedBytes) {
            throw IllegalStateException("Tamaño restaurado incorrecto para ${target.name}")
        }
        if (digest != null) {
            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (!actualSha.equals(expectedSha256, ignoreCase = true)) {
                throw IllegalStateException("Checksum SHA-256 incorrecto para ${target.name}")
            }
        }
    }

    internal fun unshuffleBlock(src: ByteArray, dst: ByteArray, count: Int) {
        val aligned = (count / 4) * 4
        val stride = aligned / 4
        for (i in 0 until stride) {
            val base = i * 4
            dst[base] = src[i]
            dst[base + 1] = src[stride + i]
            dst[base + 2] = src[2 * stride + i]
            dst[base + 3] = src[3 * stride + i]
        }
        for (i in aligned until count) {
            dst[i] = src[i]
        }
    }

    /**
     * Transcribes 16 kHz mono float32 PCM using the installed ONNX encoder/cache_init/decoder.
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
        val dir = directory(context)
        val bundle = JSONObject(File(dir, "config.json").readText()).getJSONObject("onnx_bundle")
        val hopSize = bundle.optInt("hop_size", 160)
        if (pcm16k.size < 2 * hopSize) return ""

        val config = BundleConfig.fromJson(bundle)
        val tables = loadFrontendTables(File(dir, "frontend.f32"))
        val vocab = loadVocab(File(dir, "tokenizer.json"))
        val lang = if (config.prompts.containsKey(language)) language else "auto"
        val mode = if (clean) "clean" else "verbatim"
        val prompt = config.prompts[lang]?.get(mode)
            ?: config.prompts["auto"]?.get(mode)
            ?: throw IllegalStateException("No se encontró prompt para $lang/$mode")

        val env = OrtEnvironment.getEnvironment()
        val threads = max(2, Runtime.getRuntime().availableProcessors() / 2)
        val encOpts = sessionOptions(threads, arena = false)
        val decOpts = sessionOptions(threads, arena = true)

        try {
            env.createSession(File(dir, "encoder/model.onnx").absolutePath, encOpts).use { encoder ->
                env.createSession(File(dir, "cache_init/model.onnx").absolutePath, encOpts).use { cacheInit ->
                    env.createSession(File(dir, "decoder/model.onnx").absolutePath, decOpts).use { decoder ->
                        val parts = mutableListOf<String>()
                        for (chunk in splitChunks(pcm16k, config)) {
                            if (chunk.size < 2 * config.hopSize) continue
                            val text = transcribeChunk(env, encoder, cacheInit, decoder, chunk, config, tables, vocab, prompt)
                            if (text.isNotEmpty()) parts.add(text)
                        }
                        return parts.joinToString(" ").trim()
                    }
                }
            }
        } finally {
            encOpts.close()
            decOpts.close()
        }
    }

    private fun sessionOptions(threads: Int, arena: Boolean): OrtSession.SessionOptions =
        OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(threads)
            setInterOpNumThreads(1)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            setCPUArenaAllocator(arena)
        }

    private fun canonical(name: String): String =
        name.removePrefix("input.").removePrefix("output.")

    private fun transcribeChunk(
        env: OrtEnvironment,
        encoder: OrtSession,
        cacheInit: OrtSession,
        decoder: OrtSession,
        audio: FloatArray,
        config: BundleConfig,
        tables: FloatArray,
        vocab: Vocab,
        prompt: List<Int>,
    ): String {
        val feat = computeFeatures(audio, tables, config)
        val featTensor = OnnxTensor.createTensor(
            env,
            FloatBuffer.wrap(feat.values),
            longArrayOf(1L, feat.nFrames.toLong(), config.featureBins.toLong()),
        )
        val maskTensor = OnnxTensor.createTensor(env, arrayOf(feat.mask))
        val encInputs = buildInputMap(encoder, mapOf(
            "input_features" to featTensor,
            "attention_mask" to maskTensor,
        ))
        try {
            encoder.run(encInputs).use { encOut ->
                val encMap = outputMap(encoder, encOut)
                val lastHidden = encMap["last_hidden_state"] as OnnxTensor
                val encMask = encMap["attention_mask"] as OnnxTensor
                val initInputs = buildInputMap(cacheInit, mapOf(
                    "encoder_outputs.last_hidden_state" to lastHidden,
                    "encoder_outputs.attention_mask" to encMask,
                ))
                cacheInit.run(initInputs).use { cacheOut ->
                    val cacheMap = outputMap(cacheInit, cacheOut)
                    val generated = if (decoder.inputNames.contains("position_ids")) {
                        decodeMerged(env, decoder, cacheMap, encMask, prompt, config)
                    } else {
                        decodeSingleToken(env, decoder, cacheMap, encMask, prompt, config)
                    }
                    return vocab.decode(generated).trim()
                }
            }
        } finally {
            featTensor.close()
            maskTensor.close()
        }
    }

    private fun buildInputMap(session: OrtSession, values: Map<String, OnnxTensor>): Map<String, OnnxTensor> {
        val out = LinkedHashMap<String, OnnxTensor>()
        for (name in session.inputNames) {
            val tensor = values[canonical(name)]
                ?: throw IllegalStateException("Falta la entrada ONNX: $name")
            out[name] = tensor
        }
        return out
    }

    private fun outputMap(session: OrtSession, result: OrtSession.Result): Map<String, Any> {
        val out = LinkedHashMap<String, Any>()
        val names = session.outputNames.toList()
        for (i in names.indices) {
            out[canonical(names[i])] = result[i]
        }
        return out
    }

    internal fun crossAttentionBias(mask: Any): FloatArray {
        // The encoder accepts BOOL but exports INT32 after subsampling.
        // Each chunk has one row, with zero marking padded frames.
        return when (val row = (mask as? Array<*>)?.singleOrNull()) {
            is IntArray -> FloatArray(row.size) { if (row[it] != 0) 0f else -1e4f }
            is BooleanArray -> FloatArray(row.size) { if (row[it]) 0f else -1e4f }
            else -> error("Se esperaba una máscara de atención INT32 o BOOL de forma [1, frames].")
        }
    }

    private fun decodeMerged(
        env: OrtEnvironment,
        decoder: OrtSession,
        cache: Map<String, Any>,
        encMask: OnnxTensor,
        prompt: List<Int>,
        config: BundleConfig,
    ): List<Int> {
        val owned = mutableListOf<OnnxTensor>()
        val values = HashMap<String, OnnxTensor>()
        for ((k, v) in cache) {
            if (v is OnnxTensor) values[k] = v
        }
        val bias = crossAttentionBias(encMask.value)
        val crossBias = OnnxTensor.createTensor(
            env,
            FloatBuffer.wrap(bias),
            longArrayOf(1L, 1L, 1L, bias.size.toLong()),
        )
        owned.add(crossBias)
        values["cross_bias"] = crossBias

        for ((name, info) in decoder.inputInfo) {
            if (name.startsWith("past_key_values.")) {
                val shape = (info.info as TensorInfo).shape
                val empty = OnnxTensor.createTensor(
                    env,
                    FloatBuffer.allocate(0),
                    longArrayOf(1L, shape[1], 0L, shape[3]),
                )
                owned.add(empty)
                values[name] = empty
            }
        }

        val stepResults = mutableListOf<OrtSession.Result>()
        val generated = mutableListOf<Int>()
        try {
            var tokens = prompt
            var position = 0
            val maxSteps = max(0, config.maxLength - prompt.size)
            for (step in 0 until maxSteps) {
                val ids = LongArray(tokens.size) { tokens[it].toLong() }
                val pos = LongArray(tokens.size) { (position + it).toLong() }
                val idTensor = OnnxTensor.createTensor(env, LongBuffer.wrap(ids), longArrayOf(1L, ids.size.toLong()))
                val posTensor = OnnxTensor.createTensor(env, LongBuffer.wrap(pos), longArrayOf(1L, pos.size.toLong()))
                values["input_ids"] = idTensor
                values["position_ids"] = posTensor
                val result = try {
                    decoder.run(buildInputMap(decoder, values))
                } finally {
                    idTensor.close()
                    posTensor.close()
                }
                stepResults.add(result)
                val outMap = outputMap(decoder, result)
                val logitsTensor = outMap["logits"] as OnnxTensor
                @Suppress("UNCHECKED_CAST")
                val logits = logitsTensor.value as Array<Array<FloatArray>>
                val last = logits[0][logits[0].size - 1]
                val next = argmax(last)
                if (next == config.eosTokenId) break
                generated.add(next)
                position += tokens.size
                tokens = listOf(next)
                for ((name, value) in outMap) {
                    if (name.startsWith("present.") && value is OnnxTensor) {
                        values["past_key_values." + name.removePrefix("present.")] = value
                    }
                }
            }
            return generated
        } finally {
            for (r in stepResults) runCatching { r.close() }
            for (t in owned) runCatching { t.close() }
        }
    }

    private fun decodeSingleToken(
        env: OrtEnvironment,
        decoder: OrtSession,
        cache: Map<String, Any>,
        encMask: OnnxTensor,
        prompt: List<Int>,
        config: BundleConfig,
    ): List<Int> {
        val owned = mutableListOf<OnnxTensor>()
        val values = HashMap<String, OnnxTensor>()
        for ((k, v) in cache) {
            if (v is OnnxTensor) values[k] = v
        }
        values["encoder_outputs.attention_mask"] = encMask
        for ((name, info) in decoder.inputInfo) {
            if (name.contains("self_attention_cache")) {
                val shape = (info.info as TensorInfo).shape
                val empty = OnnxTensor.createTensor(
                    env,
                    FloatBuffer.allocate(0),
                    longArrayOf(1L, shape[1], 0L, shape[3]),
                )
                owned.add(empty)
                values[canonical(name)] = empty
            }
        }
        val stepResults = mutableListOf<OrtSession.Result>()
        fun step(token: Int): Int {
            val idTensor = OnnxTensor.createTensor(env, LongBuffer.wrap(longArrayOf(token.toLong())), longArrayOf(1L, 1L))
            values["decoder_input_ids"] = idTensor
            val result = try {
                decoder.run(buildInputMap(decoder, values))
            } finally {
                idTensor.close()
            }
            stepResults.add(result)
            val outMap = outputMap(decoder, result)
            for ((k, v) in outMap) {
                if (k.startsWith("cache.") && v is OnnxTensor) values[k] = v
            }
            val logitsTensor = outMap["logits"] as OnnxTensor
            val buf = logitsTensor.floatBuffer
            val arr = FloatArray(buf.remaining())
            buf.get(arr)
            return argmax(arr)
        }
        val generated = mutableListOf<Int>()
        try {
            var nextToken = config.eosTokenId
            for (t in prompt) nextToken = step(t)
            val maxSteps = max(0, config.maxLength - prompt.size)
            for (i in 0 until maxSteps) {
                if (nextToken == config.eosTokenId) break
                generated.add(nextToken)
                nextToken = step(nextToken)
            }
            return generated
        } finally {
            for (r in stepResults) runCatching { r.close() }
            for (t in owned) runCatching { t.close() }
        }
    }

    private fun loadFrontendTables(file: File): FloatArray {
        val bytes = file.readBytes()
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        val out = FloatArray(buf.remaining())
        buf.get(out)
        return out
    }

    private class Features(val values: FloatArray, val mask: BooleanArray, val nFrames: Int)

    private fun computeFeatures(audio: FloatArray, tables: FloatArray, config: BundleConfig): Features {
        val count = audio.size
        val hopSize = config.hopSize
        val winSize = config.windowSize
        val fftSize = config.fftSize
        val nMels = config.featureBins
        val validFrames = count / hopSize
        val nFrames = count / hopSize + 1
        val bins = fftSize / 2 + 1

        val wave = FloatArray(count)
        wave[0] = audio[0]
        val pre = config.preemphasis
        for (i in 1 until count) {
            wave[i] = audio[i] - pre * audio[i - 1]
        }

        val padLeft = (fftSize - winSize) / 2
        val halfFft = fftSize / 2
        val re = DoubleArray(fftSize)
        val im = DoubleArray(fftSize)
        val power = DoubleArray(bins)
        val values = FloatArray(nFrames * nMels)
        val eps = 1.0 / (1 shl 24)

        for (f in 0 until nFrames) {
            val frameStart = f * hopSize - halfFft
            for (i in 0 until fftSize) {
                val wIdx = i - padLeft
                val s = if (wIdx in 0 until winSize) {
                    val srcIdx = frameStart + i
                    if (srcIdx in 0 until count) wave[srcIdx] * tables[wIdx] else 0f
                } else {
                    0f
                }
                re[i] = s.toDouble()
                im[i] = 0.0
            }
            fft(re, im)
            for (b in 0 until bins) {
                power[b] = re[b] * re[b] + im[b] * im[b]
            }
            val rowOffset = f * nMels
            for (m in 0 until nMels) {
                val melOffset = winSize + m * bins
                var sum = 0.0
                for (b in 0 until bins) {
                    sum += tables[melOffset + b] * power[b]
                }
                values[rowOffset + m] = ln(sum + eps).toFloat()
            }
        }

        val mask = BooleanArray(nFrames) { it < validFrames }
        for (m in 0 until nMels) {
            var sum = 0.0
            for (f in 0 until validFrames) sum += values[f * nMels + m]
            val mean = sum / validFrames
            var varSum = 0.0
            for (f in 0 until validFrames) {
                val d = values[f * nMels + m] - mean
                varSum += d * d
            }
            val denom = sqrt(varSum / (validFrames - 1)) + 1e-5
            for (f in 0 until validFrames) {
                values[f * nMels + m] = ((values[f * nMels + m] - mean) / denom).toFloat()
            }
            for (f in validFrames until nFrames) {
                values[f * nMels + m] = 0f
            }
        }
        return Features(values, mask, nFrames)
    }

    private fun splitChunks(audio: FloatArray, config: BundleConfig): List<FloatArray> {
        val out = mutableListOf<FloatArray>()
        var start = 0
        val maximum = config.maxChunkSamples
        val window = config.energyWindowSamples
        while (start < audio.size) {
            var end = min(start + maximum, audio.size)
            if (end < audio.size) {
                val searchStart = max(start, end - config.boundarySearchSamples)
                var bestEnd = (searchStart + end) / 2
                var bestEnergy = Double.POSITIVE_INFINITY
                var offset = searchStart
                while (offset < end - window) {
                    var e = 0.0
                    for (i in offset until offset + window) {
                        val s = audio[i].toDouble()
                        e += s * s
                    }
                    if (e < bestEnergy) {
                        bestEnergy = e
                        bestEnd = offset
                    }
                    offset += window
                }
                end = bestEnd
            }
            out.add(audio.copyOfRange(start, end))
            start = end
        }
        return out
    }

    private class BundleConfig(
        val featureBins: Int,
        val fftSize: Int,
        val windowSize: Int,
        val hopSize: Int,
        val preemphasis: Float,
        val maxChunkSamples: Int,
        val boundarySearchSamples: Int,
        val energyWindowSamples: Int,
        val eosTokenId: Int,
        val maxLength: Int,
        val prompts: Map<String, Map<String, List<Int>>>,
    ) {
        companion object {
            fun fromJson(obj: JSONObject): BundleConfig {
                val prompts = HashMap<String, Map<String, List<Int>>>()
                val pObj = obj.getJSONObject("prompts")
                val langs = pObj.keys()
                while (langs.hasNext()) {
                    val lang = langs.next()
                    val modesObj = pObj.getJSONObject(lang)
                    val modeMap = HashMap<String, List<Int>>()
                    val modes = modesObj.keys()
                    while (modes.hasNext()) {
                        val mode = modes.next()
                        val arr = modesObj.getJSONArray(mode)
                        modeMap[mode] = List(arr.length()) { arr.getInt(it) }
                    }
                    prompts[lang] = modeMap
                }
                return BundleConfig(
                    featureBins = obj.optInt("feature_bins", 128),
                    fftSize = obj.optInt("fft_size", 512),
                    windowSize = obj.optInt("window_size", 400),
                    hopSize = obj.optInt("hop_size", 160),
                    preemphasis = obj.optDouble("preemphasis", 0.97).toFloat(),
                    maxChunkSamples = obj.optInt("max_chunk_samples", 560000),
                    boundarySearchSamples = obj.optInt("boundary_search_samples", 80000),
                    energyWindowSamples = obj.optInt("energy_window_samples", 1600),
                    eosTokenId = obj.optInt("eos_token_id", 3),
                    maxLength = obj.optInt("max_length", 512),
                    prompts = prompts,
                )
            }
        }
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

    private class Vocab(
        private val idToToken: Map<Int, String>,
        private val specialIds: Set<Int>,
    ) {
        fun decode(ids: List<Int>): String {
            val sb = StringBuilder()
            for (id in ids) {
                if (id in specialIds) continue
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
        val specialIds = HashSet<Int>()
        val modelVocab = root.optJSONObject("model")?.optJSONObject("vocab")
        if (modelVocab != null) {
            val keys = modelVocab.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                idToToken[modelVocab.getInt(k)] = k
            }
        }
        val added = root.optJSONArray("added_tokens")
        if (added != null) {
            for (i in 0 until added.length()) {
                val item = added.getJSONObject(i)
                val id = item.getInt("id")
                idToToken[id] = item.getString("content")
                if (item.optBoolean("special", false)) specialIds.add(id)
            }
        }
        return Vocab(idToToken, specialIds)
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
        if (samples.isEmpty()) return 0f
        var sum = 0.0
        for (s in samples) {
            val f = s / 32768.0
            sum += f * f
        }
        val db = 20.0 * log10(sqrt(sum / samples.size))
        return ((db + 48.0) / 30.0).toFloat().coerceIn(0f, 1f)
    }
}
