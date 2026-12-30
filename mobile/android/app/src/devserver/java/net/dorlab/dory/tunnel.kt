package net.dorlab.dory

import java.io.Closeable
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

/**
 * Local TCP listener on 127.0.0.1 that tunnels each connection over a WebSocket
 * to `/api/threads/{threadId}/browser/tunnel?port={remotePort}` on a paired node.
 */
class LocalTunnel(
    val localPort: Int,
    private val wsUrl: String,
    private val token: String?,
    private val pin: String?,
    private val client: OkHttpClient = pinnedClient(pin),
    private val maxQueueBytes: Long = MAX_QUEUE_BYTES,
    private val queuePollMs: Long = 10L
) : Closeable {
    private val server = ServerSocket(localPort, 50, InetAddress.getByName("127.0.0.1"))
    private val running = AtomicBoolean(true)
    private val pool = Executors.newCachedThreadPool()
    private val activeSockets: MutableSet<Socket> = Collections.synchronizedSet(mutableSetOf())
    private val activeWebSockets: MutableSet<WebSocket> = Collections.synchronizedSet(mutableSetOf())

    /** Actual bound port (useful when [localPort] is 0 for ephemeral hub tunnels). */
    val boundPort: Int get() = server.localPort

    fun start() {
        pool.execute {
            while (running.get()) {
                val socket = try {
                    server.accept()
                } catch (_: Exception) {
                    break
                }
                activeSockets.add(socket)
                pool.execute { bridge(socket) }
            }
        }
    }

    private fun bridge(socket: Socket) {
        val closed = AtomicBoolean(false)
        val openLatch = CountDownLatch(1)
        val failed = AtomicBoolean(false)
        val socketOut = try {
            socket.getOutputStream()
        } catch (_: Exception) {
            closeQuietly(socket)
            activeSockets.remove(socket)
            return
        }

        val requestBuilder = Request.Builder().url(wsUrl)
        if (!token.isNullOrEmpty()) {
            requestBuilder.header("Authorization", "Bearer $token")
        }

        var wsRef: WebSocket? = null
        val closeBoth = {
            if (closed.compareAndSet(false, true)) {
                openLatch.countDown()
                wsRef?.let {
                    activeWebSockets.remove(it)
                    try {
                        it.close(1000, "closed")
                    } catch (_: Exception) {
                    }
                }
                activeSockets.remove(socket)
                closeQuietly(socket)
            }
        }

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                openLatch.countDown()
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                try {
                    socketOut.write(bytes.toByteArray())
                    socketOut.flush()
                } catch (_: Exception) {
                    closeBoth()
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                closeBoth()
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                closeBoth()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                failed.set(true)
                closeBoth()
            }
        }

        val ws = client.newWebSocket(requestBuilder.build(), listener)
        wsRef = ws
        activeWebSockets.add(ws)

        try {
            if (!openLatch.await(15, TimeUnit.SECONDS) || failed.get() || closed.get()) {
                closeBoth()
                return
            }
            copySocketToWebSocket(
                input = socket.getInputStream(),
                webSocket = ws,
                isClosed = { closed.get() || !running.get() },
                maxQueueBytes = maxQueueBytes,
                pollMs = queuePollMs
            )
        } catch (_: Exception) {
            // Connection dropped or interrupted.
        } finally {
            closeBoth()
        }
    }

    override fun close() {
        if (!running.compareAndSet(true, false)) return
        try {
            server.close()
        } catch (_: Exception) {
        }
        synchronized(activeWebSockets) {
            activeWebSockets.forEach {
                try {
                    it.cancel()
                } catch (_: Exception) {
                }
            }
            activeWebSockets.clear()
        }
        synchronized(activeSockets) {
            activeSockets.forEach { closeQuietly(it) }
            activeSockets.clear()
        }
        pool.shutdownNow()
    }

    companion object {
        const val MAX_QUEUE_BYTES = 1024L * 1024L // 1 MB backpressure limit (OkHttp closes at 16 MB).
        private const val CHUNK_SIZE = 32 * 1024

        /** Matches Pin.of(X509Certificate): SHA-256 of SPKI encoded as base64url without padding. */
        fun pinOf(cert: X509Certificate): String {
            val sum = MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded)
            return Base64.getUrlEncoder().withoutPadding().encodeToString(sum)
        }

        fun tunnelUrl(address: String, threadId: String, remotePort: Int, scheme: String = "wss"): String {
            return "$scheme://$address/api/threads/$threadId/browser/tunnel?port=$remotePort"
        }

        fun pinnedSocketFactory(wantPin: String?): Pair<SSLSocketFactory, X509TrustManager> {
            val tm = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                    if (wantPin == null) return
                    if (chain.isNullOrEmpty()) {
                        throw CertificateException("El nodo no presentó certificado")
                    }
                    val got = pinOf(chain[0])
                    if (got != wantPin) {
                        throw CertificateException("La clave del nodo no es la emparejada")
                    }
                }

                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val ctx = SSLContext.getInstance("TLS")
            ctx.init(null, arrayOf<TrustManager>(tm), SecureRandom())
            return ctx.socketFactory to tm
        }

        fun pinnedClient(wantPin: String?): OkHttpClient {
            val builder = OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
            if (wantPin != null) {
                val (factory, tm) = pinnedSocketFactory(wantPin)
                builder.sslSocketFactory(factory, tm)
                builder.hostnameVerifier { _, _ -> true }
            }
            return builder.build()
        }

        /**
         * Reads from [input] and sends binary WebSocket frames, pausing while
         * OkHttp's outgoing queue exceeds [maxQueueBytes].
         */
        internal fun copySocketToWebSocket(
            input: InputStream,
            webSocket: WebSocket,
            isClosed: () -> Boolean,
            maxQueueBytes: Long = MAX_QUEUE_BYTES,
            pollMs: Long = 10L
        ) {
            val buf = ByteArray(CHUNK_SIZE)
            while (!isClosed()) {
                while (webSocket.queueSize() > maxQueueBytes) {
                    if (isClosed()) return
                    Thread.sleep(pollMs)
                }
                val n = input.read(buf)
                if (n < 0) break
                if (n > 0) {
                    if (!webSocket.send(buf.toByteString(0, n))) {
                        break
                    }
                }
            }
        }

        private fun closeQuietly(c: Closeable?) {
            try {
                c?.close()
            } catch (_: Exception) {
            }
        }
    }
}
