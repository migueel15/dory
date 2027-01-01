package net.dorlab.dory

import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.MimeTypeMap
import android.webkit.WebView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

private const val MAX_BYTES = 200L * 1024 * 1024
private const val KEEP_MS = 60L * 60 * 1000

/** A file name that stays inside its folder and that any file system takes. */
internal fun safeFileName(name: String): String {
    val clean = name.substringAfterLast('/').substringAfterLast('\\')
        .replace(Regex("[\\p{Cntrl}:*?\"<>|]"), " ").trim().trimStart('.').trim()
    if (clean.isEmpty()) return "archivo"
    val extension = clean.substringAfterLast('.', "").take(10)
    return if (clean.length <= 120) clean
    else clean.take(119 - extension.length) + if (extension.isEmpty()) "" else ".$extension"
}

/**
 * Saves in Downloads, or shares, the file that the page offers in
 * window.__doryFile: without arguments it describes the file, and with a number
 * it gives that piece in Base64, empty after the last one. The app asks the
 * top-level page for it, so an iframe of an agent cannot hand over a file.
 */
internal class PageFiles(
    private val activity: AppCompatActivity,
    private val web: WebView,
    private val trusted: () -> Boolean
) {
    private val disk = Executors.newSingleThreadExecutor()
    private var busy = false

    /** Runs on the main thread. */
    fun take(share: Boolean) {
        if (busy || !trusted()) return
        busy = true
        ask("") { info ->
            val offer = try { JSONObject(info ?: "") } catch (_: JSONException) { return@ask fail(share) }
            if (offer.optLong("size") > MAX_BYTES) return@ask fail(share)
            val name = safeFileName(offer.optString("name"))
            val mime = offer.optString("mime").takeIf { it.matches(Regex("[\\w.+-]+/[\\w.+-]+")) }
                ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
                ?: "application/octet-stream"
            onDisk(share, {
                val root = File(activity.cacheDir, "shared")
                // The app that got an earlier file may still be reading it.
                root.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > KEEP_MS }?.forEach { it.deleteRecursively() }
                val folder = File(root, System.nanoTime().toString())
                if (!folder.mkdirs()) throw IOException("cache")
                File(folder, name)
            }) { pull(it, mime, share, 0) }
        }
    }

    private fun pull(file: File, mime: String, share: Boolean, piece: Int) {
        if (!trusted()) return fail(share)
        ask(piece.toString()) { data ->
            when {
                data == null -> fail(share)
                data.isEmpty() && piece > 0 -> finish(file, mime, share)
                else -> onDisk(share, {
                    file.appendBytes(Base64.decode(data, Base64.DEFAULT))
                    if (file.length() > MAX_BYTES) throw IOException("size")
                }) { pull(file, mime, share, piece + 1) }
            }
        }
    }

    private fun finish(file: File, mime: String, share: Boolean) {
        // Before Android 10, Downloads needs a permission: the share menu can save too.
        if (share || Build.VERSION.SDK_INT < 29) {
            try {
                val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
                val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                send.clipData = ClipData.newRawUri(file.name, uri)
                activity.startActivity(Intent.createChooser(send, null))
                busy = false
            } catch (_: RuntimeException) { fail(share) }
            return
        }
        onDisk(share, {
            val resolver = activity.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, file.name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IOException("downloads")
            try {
                (resolver.openOutputStream(uri) ?: throw IOException("downloads")).use { out -> file.inputStream().use { it.copyTo(out) } }
                resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
            file.parentFile?.deleteRecursively()
        }) {
            busy = false
            say("Guardado en Descargas")
        }
    }

    /** The answer of the page: a string, or null when it offers nothing. */
    private fun ask(argument: String, answer: (String?) -> Unit) =
        web.evaluateJavascript("window.__doryFile?.($argument)") { json ->
            answer(try { JSONTokener(json ?: "null").nextValue() as? String } catch (_: JSONException) { null })
        }

    private fun <T> onDisk(share: Boolean, work: () -> T, then: (T) -> Unit) = disk.execute {
        val result = runCatching(work)
        activity.runOnUiThread { result.fold(then) { fail(share) } }
    }

    private fun fail(share: Boolean) {
        busy = false
        say(if (share) "No se pudo compartir el archivo" else "No se pudo guardar el archivo")
    }

    private fun say(text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
}
