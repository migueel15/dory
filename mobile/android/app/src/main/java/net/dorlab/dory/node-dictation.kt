package net.dorlab.dory

import android.content.Context
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONObject

/** All requests go to the paired node that served the page, even for a thread on another node. */
internal class NodeDictation(context: Context, private val pin: String) {
    private val node = CaptureNodes.byPin(context, pin) ?: throw DictationException("unpaired")
    private val base = "https://" + node.getString("address") + "/api/"
    private val token = node.getString("token")

    private fun open(path: String) = Pin.open(base + path, pin, null).apply {
        instanceFollowRedirects = false
        setRequestProperty("Authorization", "Bearer $token")
    }

    private fun get(path: String): JSONObject {
        val connection = open(path)
        try {
            return JSONObject(DoryPlugin.send(connection, "GET", token, null))
        } finally {
            connection.disconnect()
        }
    }

    /** Resolve once per recording. Never substitute another model from the catalog. */
    fun selected(): String {
        val id = get("nodes/local/settings").getJSONObject("input").getJSONObject("dictation").getString("model")
        require(id.matches(Regex("[a-zA-Z0-9_-][a-zA-Z0-9._-]*")))
        val models = get("dictation/models").getJSONArray("models")
        for (i in 0 until models.length()) {
            val model = models.getJSONObject(i)
            if (model.getString("id") == id && model.getString("status") == "installed") return id
        }
        throw DictationException("unavailable")
    }

    /** The existing four-minute pieces fit in the node's 12 MiB multipart request limit. */
    fun batch(model: String, pcm: ByteArray): String {
        val connection = open("dictation/models/$model/transcribe")
        try {
            val boundary = java.util.UUID.randomUUID().toString()
            val header = ("--$boundary\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n" +
                "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dictation.wav\"\r\n" +
                "Content-Type: audio/wav\r\n\r\n").toByteArray()
            val end = "\r\n--$boundary--\r\n".toByteArray()
            val wav = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
                .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
                .putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
                .put("data".toByteArray()).putInt(pcm.size).array()
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.readTimeout = 120_000
            connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            connection.setFixedLengthStreamingMode(header.size + wav.size + pcm.size + end.size)
            connection.outputStream.use { it.write(header); it.write(wav); it.write(pcm); it.write(end) }
            check(connection.responseCode in 200..299)
            val reply = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            return (reply.get("text") as String).trim()
        } finally {
            connection.disconnect()
        }
    }
}
