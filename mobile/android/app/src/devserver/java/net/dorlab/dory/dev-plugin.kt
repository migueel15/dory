package net.dorlab.dory

import android.content.Context
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/**
 * Capacitor plugin for Dory Dev: manages paired nodes in `dory-dev`, proxies
 * requests to the hub over the core's WebSocket tunnel, and opens worktrees.
 */
@CapacitorPlugin(name = "DoryDev")
class DevPlugin : Plugin() {
    private val store: DevStore get() = DevStore.from(context)

    @PluginMethod
    fun nodes(call: PluginCall) {
        val items = JSArray()
        store.nodes().forEach { items.put(it.toPublicJson()) }
        call.resolve(JSObject().put("items", items))
    }

    @PluginMethod
    fun pair(call: PluginCall) {
        val address = call.getString("address")?.trim().orEmpty()
        val code = call.getString("code")?.trim().orEmpty()
        val name = call.getString("name", Build.MODEL).orEmpty()
        if (address.isEmpty() || code.isEmpty()) {
            call.reject("Dirección y código son obligatorios.")
            return
        }
        Thread {
            try {
                val seen = arrayOfNulls<String>(1)
                val body = JSONObject().put("code", code).put("name", name)
                val conn = Pin.open("https://$address/device/v1/pair", null, seen)
                val out = JSONObject(DoryPlugin.send(conn, "POST", null, body.toString()))
                val pin = seen[0] ?: throw IllegalStateException("No se recibió certificado del nodo.")
                if (out.optString("proof") != proof(code, "$pin|device") || pin != out.optString("pin")) {
                    call.reject("El nodo no demostró conocer el código: puede haber alguien en medio.")
                    return@Thread
                }
                val saved = store.addOrUpdate(
                    DevNode(
                        id = out.optString("node_id"),
                        name = out.optString("name", address),
                        address = address,
                        pin = pin,
                        token = out.optString("token")
                    )
                )
                call.resolve(JSObject(saved.toPublicJson().toString()))
            } catch (e: Exception) {
                call.reject(spanishMessage(e, "No se pudo emparejar el nodo."))
            }
        }.start()
    }

    @PluginMethod
    fun forget(call: PluginCall) {
        val id = call.getString("id")?.trim().orEmpty()
        if (id.isNotEmpty()) {
            store.forget(id)
        }
        call.resolve()
    }

    @PluginMethod
    fun api(call: PluginCall) {
        val path = call.getString("path")?.trim().orEmpty()
        if (path.isEmpty()) {
            call.reject("Falta la ruta de la API.")
            return
        }
        Thread {
            try {
                val raw = NodeSwitcher.callWithFailover(
                    store = store,
                    probe = { node ->
                        DoryPlugin.send(Pin.open("https://${node.address}/api/mesh", node.pin, null), "GET", node.token, null)
                    },
                    action = { node ->
                        DoryPlugin.send(Pin.open("https://${node.address}$path", node.pin, null), "GET", node.token, null)
                    }
                )
                val trimmed = raw.trim()
                if (trimmed.startsWith("[")) {
                    call.resolve(JSObject().put("items", JSArray(trimmed)))
                } else if (trimmed.startsWith("{")) {
                    call.resolve(JSObject(trimmed))
                } else {
                    call.resolve(JSObject().put("value", trimmed))
                }
            } catch (e: Exception) {
                call.reject(spanishMessage(e, "No se pudo consultar el nodo activo."))
            }
        }.start()
    }

    @PluginMethod
    fun hub(call: PluginCall) {
        val threadId = call.getString("threadId")?.trim().orEmpty()
        val method = call.getString("method", "GET")!!.uppercase()
        val path = call.getString("path")?.trim().orEmpty()
        val bodyObj = call.data.opt("body")
        val bodyText = when (bodyObj) {
            null, JSONObject.NULL -> null
            is String -> bodyObj
            else -> bodyObj.toString()
        }
        if (threadId.isEmpty() || path.isEmpty()) {
            call.reject("Faltan parámetros para contactar con el hub.")
            return
        }
        Thread {
            try {
                val res = sendHubRequest(context, threadId, method, path, bodyText)
                val out = JSObject().put("status", res.first)
                val trimmed = res.second.trim()
                when {
                    trimmed.isEmpty() -> out.put("body", JSONObject.NULL)
                    trimmed.startsWith("{") -> out.put("body", JSONObject(trimmed))
                    trimmed.startsWith("[") -> out.put("body", JSONArray(trimmed))
                    else -> out.put("body", trimmed)
                }
                call.resolve(out)
            } catch (e: Exception) {
                call.reject(spanishMessage(e, "No se pudo contactar con el hub de desarrollo."))
            }
        }.start()
    }

    @PluginMethod
    fun open(call: PluginCall) {
        val threadId = call.getString("threadId")?.trim().orEmpty()
        val worktree = call.getString("worktree")?.trim().orEmpty()
        if (threadId.isEmpty() || worktree.isEmpty()) {
            call.reject("Faltan parámetros para abrir el entorno.")
            return
        }
        Thread {
            try {
                // The thread's node may not be paired: the active node forwards
                // over the mesh to whichever node owns the thread.
                val listRes = sendHubRequest(context, threadId, "GET", "/v1/worktrees", null)
                val worktrees = JSONObject(listRes.second).optJSONArray("worktrees") ?: JSONArray()
                var meshPort = 0
                for (i in 0 until worktrees.length()) {
                    val w = worktrees.getJSONObject(i)
                    if (w.optString("id") == worktree) {
                        meshPort = w.optInt("mesh_port", 0)
                        break
                    }
                }
                if (meshPort <= 0) {
                    throw IllegalStateException("El entorno aún no tiene puerto activo.")
                }

                val node = store.activeNode()
                    ?: throw IllegalStateException("No hay ningún nodo emparejado.")
                val localPort = store.portFor(worktree)
                val address = "127.0.0.1:$localPort"
                openWorktreeTunnel(node, threadId, meshPort, localPort)

                var session = store.worktreeSession(worktree)
                var origin: String? = null
                if (session != null) {
                    try {
                        origin = DoryPlugin.session(address, session.pin, session.token)
                    } catch (_: Exception) {
                        session = null
                    }
                }
                if (origin == null) {
                    val pairHubRes = sendHubRequest(context, threadId, "POST", "/v1/worktrees/$worktree/pair", null)
                    val code = JSONObject(pairHubRes.second).optString("code")
                    if (code.isEmpty()) {
                        throw IllegalStateException("El hub no devolvió código de emparejamiento.")
                    }
                    val seen = arrayOfNulls<String>(1)
                    val reqBody = JSONObject().put("code", code).put("name", Build.MODEL).toString()
                    val pairRes = JSONObject(DoryPlugin.send(Pin.open("https://$address/device/v1/pair", null, seen), "POST", null, reqBody))
                    val pin = seen[0] ?: throw IllegalStateException("No se recibió certificado del entorno.")
                    val token = pairRes.optString("token")
                    if (token.isEmpty()) {
                        throw IllegalStateException("El entorno no devolvió token de sesión.")
                    }
                    session = WorktreeSession(token = token, pin = pin)
                    store.saveWorktreeSession(worktree, session)
                    origin = DoryPlugin.session(address, pin, token)
                }

                session?.let { setNoticeNode(context, address, it.pin, it.token, worktree) }
                TunnelService.start(context, threadId, worktree)
                val targetUrl = "$origin/"
                activity.runOnUiThread {
                    bridge.webView.loadUrl(targetUrl)
                }
                call.resolve()
            } catch (e: Exception) {
                call.reject(spanishMessage(e, "No se pudo abrir el entorno."))
            }
        }.start()
    }

    @PluginMethod
    fun install(call: PluginCall) {
        val threadId = call.getString("threadId")?.trim().orEmpty()
        val worktree = call.getString("worktree")?.trim().orEmpty()
        if (threadId.isEmpty() || worktree.isEmpty()) {
            call.reject("Faltan parámetros para instalar Dory Prueba.")
            return
        }
        activePlugin = this
        Thread {
            try {
                installOrUpdateApk(
                    call = call,
                    threadId = threadId,
                    worktreeId = worktree,
                    buildPath = "/v1/worktrees/$worktree/apk",
                    downloadPathPrefix = "/v1/worktrees/$worktree/apk",
                    expectedPackage = ApkInstallReceiver.TRIAL_PACKAGE,
                    launchTrialAfter = true
                )
            } catch (e: Exception) {
                val msg = spanishMessage(e, "No se pudo instalar Dory Prueba.")
                emitProgress(worktree, "error", 0, msg)
                call.reject(msg)
            }
        }.start()
    }

    @PluginMethod
    fun updateSelf(call: PluginCall) {
        val threadId = call.getString("threadId")?.trim().orEmpty()
        if (threadId.isEmpty()) {
            call.reject("Faltan parámetros para actualizar Dory Dev.")
            return
        }
        activePlugin = this
        Thread {
            try {
                installOrUpdateApk(
                    call = call,
                    threadId = threadId,
                    worktreeId = "dev-app",
                    buildPath = "/v1/dev-app",
                    downloadPathPrefix = "/v1/dev-app",
                    expectedPackage = ApkInstallReceiver.DEV_PACKAGE,
                    launchTrialAfter = false
                )
            } catch (e: Exception) {
                val msg = spanishMessage(e, "No se pudo actualizar Dory Dev.")
                emitProgress("dev-app", "error", 0, msg)
                call.reject(msg)
            }
        }.start()
    }

    @PluginMethod
    fun installed(call: PluginCall) {
        val devFp = ApkInstallReceiver.readFingerprint(context, ApkInstallReceiver.DEV_PACKAGE)
        val trialFp = ApkInstallReceiver.readFingerprint(context, ApkInstallReceiver.TRIAL_PACKAGE)
        val out = JSObject()
            .put("dev", devFp ?: JSONObject.NULL)
            .put("trial", trialFp ?: JSONObject.NULL)
        call.resolve(out)
    }

    @PluginMethod
    fun resetTrial(call: PluginCall) {
        try {
            ApkInstallReceiver.openTrialSettings(context)
            call.resolve()
        } catch (e: Exception) {
            call.reject(spanishMessage(e, "No se pudieron abrir los ajustes de Dory Prueba."))
        }
    }

    private fun installOrUpdateApk(
        call: PluginCall,
        threadId: String,
        worktreeId: String,
        buildPath: String,
        downloadPathPrefix: String,
        expectedPackage: String,
        launchTrialAfter: Boolean
    ) {
        if (!ApkInstallReceiver.canRequestInstalls(context)) {
            ApkInstallReceiver.openInstallPermissionSettings(context)
            val msg = "Activa el permiso para instalar aplicaciones y vuelve a intentarlo."
            emitProgress(worktreeId, "error", 0, msg)
            call.reject(msg)
            return
        }

        emitProgress(worktreeId, "build", 0, "Preparando la compilación de la APK...")
        val startedAt = System.currentTimeMillis()
        var fingerprint = ""
        var sha256 = ""
        var size = 0L
        while (true) {
            if (System.currentTimeMillis() - startedAt > BUILD_TIMEOUT_MS) {
                throw IllegalStateException("La compilación tardó demasiado.")
            }
            val res = sendHubRequest(context, threadId, "POST", buildPath, null)
            val json = JSONObject(res.second.ifBlank { "{}" })
            val error = json.optJSONObject("error")
            // Only "busy" is worth waiting for: another APK is compiling.
            if (res.first >= 400 && error?.optString("code") != "busy") {
                throw IllegalStateException(error?.optString("message")?.ifBlank { null } ?: "El hub devolvió HTTP ${res.first}.")
            }
            val state = json.optString("state")
            when (state) {
                "ready" -> {
                    fingerprint = json.optString("fingerprint")
                    sha256 = json.optString("sha256")
                    size = json.optLong("size", 0L)
                    break
                }
                "failed" -> {
                    val err = json.optString("error").ifBlank { "Falló la compilación de la APK." }
                    throw IllegalStateException(err)
                }
                else -> {
                    emitProgress(worktreeId, "build", 10, "Compilando APK en el servidor...")
                    Thread.sleep(BUILD_POLL_MS)
                }
            }
        }

        if (fingerprint.isEmpty()) {
            throw IllegalStateException("El servidor no devolvió la huella de la APK.")
        }

        val currentFp = ApkInstallReceiver.readFingerprint(context, expectedPackage)
        if (currentFp != null && currentFp == fingerprint) {
            if (launchTrialAfter) {
                emitProgress(worktreeId, "open", 100, "Esta versión ya está instalada. Abriendo Dory Prueba...")
                pairAndLaunchTrial(context, threadId, worktreeId)
            }
            call.resolve(JSObject().put("skipped", true).put("fingerprint", fingerprint))
            return
        }

        val apkFile = File(context.cacheDir, "apk-downloads/$expectedPackage-$fingerprint.apk")
        emitProgress(worktreeId, "download", 0, "Descargando APK...")
        val actualSha = downloadHubToFile(
            context = context,
            threadId = threadId,
            path = "$downloadPathPrefix/$fingerprint",
            target = apkFile,
            expectedBytes = size
        ) { pct ->
            emitProgress(worktreeId, "download", pct, "Descargando APK ($pct%)...")
        }

        if (!ApkDownloadVerifier.verify(actualSha, sha256)) {
            apkFile.delete()
            throw IllegalStateException("La descarga no coincide con la suma SHA-256 esperada.")
        }
        if (!ApkInstallReceiver.verifyApkPackageName(context, apkFile, expectedPackage)) {
            apkFile.delete()
            throw IllegalStateException("El paquete de la APK descargada no es $expectedPackage.")
        }

        emitProgress(worktreeId, "install", 100, "Abriendo el instalador de Android...")
        ApkInstallReceiver.installApk(context, apkFile, expectedPackage, worktreeId, threadId)
        call.resolve(JSObject().put("skipped", false).put("fingerprint", fingerprint))
    }

    companion object {
        const val HUB_PORT = 7730
        private const val BUILD_POLL_MS = 2_000L
        private const val BUILD_TIMEOUT_MS = 20 * 60_000L

        @Volatile
        private var activePlugin: DevPlugin? = null

        @Volatile
        private var currentWorktreeTunnel: LocalTunnel? = null

        @Volatile
        private var currentHubTunnel: LocalTunnel? = null

        fun emitProgress(worktreeId: String, phase: String, percent: Int, message: String) {
            val plugin = activePlugin ?: return
            val data = JSObject()
                .put("worktreeId", worktreeId)
                .put("phase", phase)
                .put("percent", percent)
                .put("message", message)
            plugin.notifyListeners("progress", data)
        }

        fun setNoticeNode(context: Context, address: String, pin: String, token: String, name: String) {
            val node = JSONObject()
                .put("address", address)
                .put("pin", pin)
                .put("token", token)
                .put("name", name)
            val prefs = context.getSharedPreferences("idea-capture", Context.MODE_PRIVATE)
            prefs.edit().putString("nodes", JSONArray().put(node).toString()).apply()
            NoticeService.start(context)
        }

        fun pairAndLaunchTrial(context: Context, threadId: String, worktreeId: String) {
            val pairRes = sendHubRequest(context, threadId, "POST", "/v1/worktrees/$worktreeId/pair", null)
            val json = JSONObject(pairRes.second)
            val code = json.optString("code")
            val meshPort = json.optInt("mesh_port", 0)
            if (code.isEmpty() || meshPort <= 0) {
                throw IllegalStateException("El hub no devolvió código ni puerto para Dory Prueba.")
            }
            val store = DevStore.from(context)
            val node = store.activeNode()
                ?: throw IllegalStateException("No hay ningún nodo emparejado.")
            val localPort = store.portFor(worktreeId)
            openWorktreeTunnel(node, threadId, meshPort, localPort)
            val hubTunnel = openHubTunnel(node, threadId)
            TunnelService.markTrialVisible()
            TunnelService.start(context, threadId, worktreeId)
            ApkInstallReceiver.launchTrialHandoff(
                context,
                "127.0.0.1:$localPort",
                code,
                hubTunnel.boundPort,
                worktreeId
            )
        }

        fun downloadHubToFile(
            context: Context,
            threadId: String,
            path: String,
            target: File,
            expectedBytes: Long,
            onProgress: (percent: Int) -> Unit
        ): String {
            val node = DevStore.from(context).activeNode()
                ?: throw IllegalStateException("No hay ningún nodo emparejado.")
            val url = LocalTunnel.tunnelUrl(node.address, threadId, HUB_PORT)
            val tunnel = LocalTunnel(localPort = 0, wsUrl = url, token = node.token, pin = node.pin)
            tunnel.start()
            try {
                val conn = URL("http://127.0.0.1:${tunnel.boundPort}$path").openConnection() as HttpURLConnection
                conn.requestMethod = "GET"
                conn.connectTimeout = 10_000
                conn.readTimeout = 60_000
                conn.setRequestProperty("Host", "127.0.0.1")
                conn.setRequestProperty("X-Dory-Dev", "1")
                val status = conn.responseCode
                if (status != 200) {
                    throw IllegalStateException("El servidor devolvió HTTP $status al descargar la APK.")
                }
                val totalBytes = if (expectedBytes > 0) expectedBytes else conn.contentLengthLong
                return conn.inputStream.use { input ->
                    ApkDownloadVerifier.copyAndHash(input, target, totalBytes, onProgress)
                }
            } finally {
                tunnel.close()
            }
        }

        fun openWorktreeTunnel(node: DevNode, threadId: String, remotePort: Int, localPort: Int): LocalTunnel {
            closeWorktreeTunnel()
            val url = LocalTunnel.tunnelUrl(node.address, threadId, remotePort)
            val tunnel = LocalTunnel(localPort = localPort, wsUrl = url, token = node.token, pin = node.pin)
            tunnel.start()
            currentWorktreeTunnel = tunnel
            return tunnel
        }

        fun openHubTunnel(node: DevNode, threadId: String): LocalTunnel {
            currentHubTunnel?.close()
            val url = LocalTunnel.tunnelUrl(node.address, threadId, HUB_PORT)
            val tunnel = LocalTunnel(localPort = 0, wsUrl = url, token = node.token, pin = node.pin)
            tunnel.start()
            currentHubTunnel = tunnel
            return tunnel
        }

        fun closeWorktreeTunnel() {
            currentWorktreeTunnel?.close()
            currentWorktreeTunnel = null
            currentHubTunnel?.close()
            currentHubTunnel = null
        }

        fun sendHubRequest(
            context: Context,
            threadId: String,
            method: String,
            path: String,
            body: String?
        ): Pair<Int, String> {
            val node = DevStore.from(context).activeNode()
                ?: throw IllegalStateException("No hay ningún nodo emparejado.")
            val url = LocalTunnel.tunnelUrl(node.address, threadId, HUB_PORT)
            val tunnel = LocalTunnel(localPort = 0, wsUrl = url, token = node.token, pin = node.pin)
            tunnel.start()
            try {
                val conn = URL("http://127.0.0.1:${tunnel.boundPort}$path").openConnection() as HttpURLConnection
                conn.requestMethod = method
                conn.connectTimeout = 5000
                conn.readTimeout = 30000
                conn.setRequestProperty("Host", "127.0.0.1")
                conn.setRequestProperty("X-Dory-Dev", "1")
                if (body != null) {
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    conn.outputStream.use { os: OutputStream ->
                        os.write(body.toByteArray(StandardCharsets.UTF_8))
                    }
                }
                val status = conn.responseCode
                val stream: InputStream? = if (status < 400) conn.inputStream else conn.errorStream
                val text = if (stream != null) {
                    stream.use { s ->
                        val out = ByteArrayOutputStream()
                        val buf = ByteArray(8192)
                        var n: Int
                        while (s.read(buf).also { n = it } > 0) out.write(buf, 0, n)
                        out.toString("UTF-8")
                    }
                } else {
                    ""
                }
                conn.disconnect()
                return status to text
            } finally {
                tunnel.close()
            }
        }

        private fun proof(code: String, msg: String): String {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(code.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
            return mac.doFinal(msg.toByteArray(StandardCharsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
        }

        private fun spanishMessage(e: Exception, fallback: String): String {
            val m = e.message
            return if (m.isNullOrBlank()) fallback else m
        }
    }
}
