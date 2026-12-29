package net.dorlab.dory

import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okio.ByteString
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TunnelTest {
    @Test
    fun tunnelCopiesBytesBothWaysAgainstFakeWebSocketServer() {
        val server = FakeEchoWebSocketServer()
        server.start()
        val client = OkHttpClient()
        val tunnel = LocalTunnel(
            localPort = 0,
            wsUrl = "ws://127.0.0.1:${server.port}/api/threads/t1/browser/tunnel?port=7730",
            token = "secret-token",
            pin = null,
            client = client
        )
        tunnel.start()
        try {
            Socket("127.0.0.1", tunnel.boundPort).use { sock ->
                sock.soTimeout = 3000
                val payload = "hola túnel android".toByteArray()
                sock.getOutputStream().write(payload)
                sock.getOutputStream().flush()

                val received = ByteArray(payload.size)
                DataInputStream(sock.getInputStream()).readFully(received)
                assertArrayEquals(payload, received)
                assertEquals("Bearer secret-token", server.seenAuth)
            }
        } finally {
            tunnel.close()
            server.close()
        }
    }

    @Test
    fun tunnelClosesLocalSocketWhenServerDropsConnection() {
        val server = FakeEchoWebSocketServer(closeAfterHandshake = true)
        server.start()
        val tunnel = LocalTunnel(
            localPort = 0,
            wsUrl = "ws://127.0.0.1:${server.port}/api/threads/t1/browser/tunnel?port=7730",
            token = null,
            pin = null,
            client = OkHttpClient()
        )
        tunnel.start()
        try {
            Socket("127.0.0.1", tunnel.boundPort).use { sock ->
                sock.soTimeout = 3000
                val eof = sock.getInputStream().read()
                assertEquals(-1, eof)
            }
        } finally {
            tunnel.close()
            server.close()
        }
    }

    @Test
    fun backpressurePausesReadingWhenQueueExceedsLimit() {
        val queueSize = AtomicLong(2L * 1024L * 1024L) // 2 MB > 1 MB limit
        val sentChunks = AtomicInteger(0)
        val released = CountDownLatch(1)

        val fakeWs = object : WebSocket {
            override fun request(): Request = Request.Builder().url("ws://127.0.0.1/").build()
            override fun queueSize(): Long = queueSize.get()
            override fun send(text: String): Boolean = true
            override fun send(bytes: ByteString): Boolean {
                sentChunks.incrementAndGet()
                return true
            }
            override fun close(code: Int, reason: String?): Boolean = true
            override fun cancel() {}
        }

        val worker = Thread {
            LocalTunnel.copySocketToWebSocket(
                input = ByteArrayInputStream("abc".toByteArray()),
                webSocket = fakeWs,
                isClosed = { false },
                maxQueueBytes = 1024L * 1024L,
                pollMs = 15L
            )
            released.countDown()
        }
        worker.start()

        Thread.sleep(60L)
        assertEquals(0, sentChunks.get())

        queueSize.set(0L)
        assertTrue(released.await(2, TimeUnit.SECONDS))
        assertEquals(1, sentChunks.get())
    }

    /** Minimal RFC 6455 binary echo server for JVM tests. */
    private class FakeEchoWebSocketServer(
        private val closeAfterHandshake: Boolean = false
    ) : AutoCloseable {
        private val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = server.localPort
        @Volatile var seenAuth: String? = null
        private var thread: Thread? = null

        fun start() {
            thread = Thread {
                try {
                    server.accept().use { sock ->
                        handleClient(sock)
                    }
                } catch (_: Exception) {
                }
            }.apply {
                isDaemon = true
                start()
            }
        }

        private fun handleClient(sock: Socket) {
            val input = sock.getInputStream()
            val out = sock.getOutputStream()
            val headers = readHeaders(input)
            seenAuth = headers["authorization"]
            val key = headers["sec-websocket-key"] ?: return
            val accept = Base64.getEncoder().encodeToString(
                MessageDigest.getInstance("SHA-1")
                    .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
            )
            val response = "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n"
            out.write(response.toByteArray())
            out.flush()

            if (closeAfterHandshake) {
                writeFrame(out, 0x8, ByteArray(0))
                return
            }

            while (true) {
                val b0 = input.read()
                if (b0 < 0) break
                val opcode = b0 and 0x0F
                val b1 = input.read()
                if (b1 < 0) break
                val masked = (b1 and 0x80) != 0
                var len = b1 and 0x7F
                if (len == 126) {
                    len = ((input.read() and 0xFF) shl 8) or (input.read() and 0xFF)
                }
                val mask = if (masked) ByteArray(4) else null
                if (mask != null) DataInputStream(input).readFully(mask)
                val payload = ByteArray(len)
                DataInputStream(input).readFully(payload)
                if (mask != null) {
                    for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                }
                if (opcode == 0x8) {
                    writeFrame(out, 0x8, ByteArray(0))
                    break
                }
                if (opcode == 0x2) {
                    writeFrame(out, 0x2, payload)
                }
            }
        }

        private fun readHeaders(input: java.io.InputStream): Map<String, String> {
            val sb = StringBuilder()
            while (true) {
                val c = input.read()
                if (c < 0) break
                sb.append(c.toChar())
                if (sb.endsWith("\r\n\r\n")) break
            }
            val map = LinkedHashMap<String, String>()
            sb.toString().split("\r\n").drop(1).forEach { line ->
                val idx = line.indexOf(':')
                if (idx > 0) {
                    map[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
                }
            }
            return map
        }

        private fun writeFrame(out: OutputStream, opcode: Int, payload: ByteArray) {
            out.write(0x80 or opcode)
            out.write(payload.size)
            out.write(payload)
            out.flush()
        }

        override fun close() {
            try {
                server.close()
            } catch (_: Exception) {
            }
        }
    }
}
