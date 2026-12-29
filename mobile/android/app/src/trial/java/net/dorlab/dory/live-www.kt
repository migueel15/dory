package net.dorlab.dory

import android.content.res.AssetManager
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import org.json.JSONObject

data class WwwFile(val path: String, val sha256: String)

data class WwwManifest(val hash: String, val files: List<WwwFile>)

/**
 * Polls the dev hub's `/v1/worktrees/{id}/www` endpoint over the loopback
 * tunnel and atomically replaces a private directory with verified files while
 * preserving Capacitor's generated APK assets.
 */
class LiveWwwSync(
    private val baseDir: File,
    private val fetchManifest: () -> WwwManifest,
    private val downloadFile: (path: String) -> InputStream,
    private val seedDir: (target: File) -> Unit = {}
) {
    @Volatile
    var currentHash: String? = null
        private set

    val activeDir: File get() = File(baseDir, "current")

    /**
     * Checks the hub manifest. Returns the updated [activeDir] only when a new
     * version was downloaded, verified, and swapped into place; returns `null`
     * when unchanged, offline, or rejected.
     */
    fun syncOnce(): File? {
        val manifest = try {
            fetchManifest()
        } catch (_: Exception) {
            return null
        }

        if (manifest.hash.isBlank() || manifest.hash == currentHash) {
            return null
        }

        for (file in manifest.files) {
            if (!isSafeRelativePath(file.path)) {
                return null
            }
        }

        val staging = File(baseDir, "staging-${System.nanoTime()}")
        if (staging.exists()) {
            staging.deleteRecursively()
        }
        if (!staging.mkdirs()) {
            return null
        }

        try {
            seedDir(staging)
            for (file in manifest.files) {
                val target = resolveSafeChild(staging, file.path) ?: return null
                target.parentFile?.mkdirs()
                val actualSha = downloadFile(file.path).use { input ->
                    copyAndHash(input, target)
                }
                if (!hashesEqual(actualSha, file.sha256)) {
                    return null
                }
            }

            val current = activeDir
            val backup = File(baseDir, "backup-${System.nanoTime()}")
            val hadCurrent = current.exists()
            if (hadCurrent && !current.renameTo(backup)) {
                return null
            }
            if (!staging.renameTo(current)) {
                if (hadCurrent) {
                    backup.renameTo(current)
                }
                return null
            }
            if (backup.exists()) {
                backup.deleteRecursively()
            }
            currentHash = manifest.hash
            return current
        } catch (_: Exception) {
            return null
        } finally {
            if (staging.exists()) {
                staging.deleteRecursively()
            }
        }
    }

    companion object {
        fun isSafeRelativePath(raw: String): Boolean {
            if (raw.isEmpty() || raw.contains('\u0000') || raw.contains('\\')) return false
            if (raw.startsWith("/")) return false
            val parts = raw.split('/')
            var hasSegment = false
            for (part in parts) {
                if (part.isEmpty() || part == ".") continue
                if (part == "..") return false
                hasSegment = true
            }
            return hasSegment
        }

        fun resolveSafeChild(parent: File, relativePath: String): File? {
            if (!isSafeRelativePath(relativePath)) return null
            val parentCanonical = parent.canonicalFile
            val child = File(parentCanonical, relativePath).canonicalFile
            val prefix = parentCanonical.path + File.separator
            if (!child.path.startsWith(prefix)) return null
            return child
        }

        fun parseManifest(jsonText: String): WwwManifest {
            val obj = JSONObject(jsonText)
            val hash = obj.optString("hash")
            val arr = obj.optJSONArray("files")
            val files = ArrayList<WwwFile>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.getJSONObject(i)
                    files.add(
                        WwwFile(
                            path = item.optString("path"),
                            sha256 = item.optString("sha256")
                        )
                    )
                }
            }
            return WwwManifest(hash = hash, files = files)
        }

        fun copyAndHash(input: InputStream, target: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            FileOutputStream(target).use { out ->
                val buf = ByteArray(16 * 1024)
                var n: Int
                while (input.read(buf).also { n = it } > 0) {
                    out.write(buf, 0, n)
                    digest.update(buf, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        fun hashesEqual(actual: String, expected: String): Boolean {
            val a = actual.trim().lowercase(Locale.ROOT)
            val e = expected.trim().lowercase(Locale.ROOT)
            return e.isNotEmpty() && a == e
        }

        fun fetchManifestHttp(hubPort: Int, worktreeId: String): WwwManifest {
            val conn = openHubGet(hubPort, "/v1/worktrees/$worktreeId/www")
            try {
                val status = conn.responseCode
                if (status != 200) {
                    throw IllegalStateException("HTTP $status")
                }
                val text = conn.inputStream.use { input ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8192)
                    var n: Int
                    while (input.read(buf).also { n = it } > 0) out.write(buf, 0, n)
                    out.toString("UTF-8")
                }
                return parseManifest(text)
            } finally {
                conn.disconnect()
            }
        }

        fun downloadFileHttp(hubPort: Int, worktreeId: String, relativePath: String): InputStream {
            if (!isSafeRelativePath(relativePath)) {
                throw IllegalArgumentException("Ruta no permitida: $relativePath")
            }
            val conn = openHubGet(hubPort, "/v1/worktrees/$worktreeId/www/$relativePath")
            val status = conn.responseCode
            if (status != 200) {
                conn.disconnect()
                throw IllegalStateException("HTTP $status")
            }
            return conn.inputStream
        }

        private fun openHubGet(hubPort: Int, path: String): HttpURLConnection {
            val conn = URL("http://127.0.0.1:$hubPort$path").openConnection() as HttpURLConnection
            conn.requestMethod = "GET"
            conn.connectTimeout = 2_000
            conn.readTimeout = 10_000
            conn.setRequestProperty("Host", "127.0.0.1")
            conn.setRequestProperty("X-Dory-Dev", "1")
            return conn
        }

        /** Recursively copies Capacitor's bundled `assets/public` into [target]. */
        fun copyApkPublicAssets(assets: AssetManager, assetPath: String, target: File) {
            val entries = assets.list(assetPath) ?: return
            if (entries.isEmpty()) {
                target.parentFile?.mkdirs()
                assets.open(assetPath).use { input ->
                    FileOutputStream(target).use { out ->
                        input.copyTo(out)
                    }
                }
                return
            }
            if (!target.exists()) {
                target.mkdirs()
            }
            for (entry in entries) {
                copyApkPublicAssets(assets, "$assetPath/$entry", File(target, entry))
            }
        }
    }
}
