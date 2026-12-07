package net.dorlab.dory;

import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

/**
 * Native-app loopback flow (RFC 8252) for connector OAuth. The node registers
 * http://127.0.0.1:<port>/api/connectors/oauth/callback; on the phone that
 * address is the phone itself, so the app listens there for one request while
 * the system browser authorizes, and relays the query to the node over the
 * pinned HTTPS connection. The node's answer goes back to the browser.
 */
final class OAuthRelay {
    private static final int WAIT_MS = 10 * 60 * 1000;
    private static final String PATH = "/api/connectors/oauth/callback";
    private static ServerSocket current;

    private OAuthRelay() {}

    /** Returns the loopback port of a callback URI, or -1 if it is not one. */
    static int loopbackPort(String redirect) {
        Uri u = Uri.parse(redirect);
        if (!"http".equals(u.getScheme()) || !"127.0.0.1".equals(u.getHost()) || !PATH.equals(u.getPath())) return -1;
        return u.getPort();
    }

    /** Listens on 127.0.0.1:port for one callback and relays it to the node. */
    static synchronized void start(int port, String node, String pin) throws Exception {
        if (current != null) try { current.close(); } catch (Exception ignored) {}
        ServerSocket server = new ServerSocket(port, 1, InetAddress.getByName("127.0.0.1"));
        server.setSoTimeout(WAIT_MS);
        current = server;
        new Thread(() -> {
            try (ServerSocket s = server) {
                while (true) {
                    try (Socket client = s.accept()) {
                        if (relay(client, node, pin)) return;
                    }
                }
            } catch (Exception ignored) {
                // Timed out, replaced by a newer flow, or the browser went away.
            } finally {
                synchronized (OAuthRelay.class) { if (current == server) current = null; }
            }
        }, "oauth-relay").start();
    }

    /** Relays one request; true once the callback has been delivered. */
    private static boolean relay(Socket client, String node, String pin) throws Exception {
        client.setSoTimeout(15000);
        String line = readLine(client.getInputStream());
        String[] parts = line.split(" ");
        OutputStream out = client.getOutputStream();
        if (parts.length < 2 || !"GET".equals(parts[0]) || !parts[1].startsWith(PATH + "?")) {
            write(out, 404, "text/plain; charset=utf-8", "not found".getBytes(StandardCharsets.UTF_8));
            return false;
        }
        HttpsURLConnection c = Pin.open("https://" + node + parts[1], pin, null);
        try {
            int status = c.getResponseCode();
            InputStream body = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String type = c.getContentType();
            write(out, status, type == null ? "text/html; charset=utf-8" : type, body == null ? new byte[0] : readAll(body));
        } finally {
            c.disconnect();
        }
        return true;
    }

    private static String readLine(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int ch; (ch = in.read()) != -1 && ch != '\n' && b.size() < 8192; ) if (ch != '\r') b.write(ch);
        return b.toString("UTF-8");
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) != -1; ) b.write(buf, 0, n);
        return b.toByteArray();
    }

    private static void write(OutputStream out, int status, String type, byte[] body) throws Exception {
        String head = "HTTP/1.1 " + status + " OK\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
            + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }
}
