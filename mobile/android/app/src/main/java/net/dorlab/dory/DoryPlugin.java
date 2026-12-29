package net.dorlab.dory;

import android.content.Context;
import android.content.Intent;
import android.app.role.RoleManager;
import android.provider.Settings;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.InetAddress;
import java.net.MulticastSocket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** Native side of the launcher: discovery, pairing and opening a node. */
@CapacitorPlugin(name = "Dory")
public class DoryPlugin extends Plugin {
    private volatile Thread listener;
    private boolean downloadingAssistantModel;
    private boolean downloadingUpdate;
    private PluginCall assistantModelCall;
    private WifiManager.MulticastLock lock;

    @Override
    public void load() {
        new Thread(() -> AppUpdate.clean(getContext()), "app-update-clean").start();
    }

    /** Listens for the UDP beacon every node sends on the local network. */
    @PluginMethod
    public void startDiscovery(PluginCall call) {
        if (listener != null) { call.resolve(); return; }
        WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        lock = wifi.createMulticastLock("dory");
        lock.setReferenceCounted(false);
        lock.acquire();
        listener = new Thread(() -> {
            try (MulticastSocket s = new MulticastSocket(7711)) {
                s.joinGroup(InetAddress.getByName("239.255.77.10"));
                byte[] buf = new byte[1024];
                while (!Thread.currentThread().isInterrupted()) {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    s.receive(p);
                    JSONObject b = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                    boolean dev = "dory-dev".equals(b.optString("app")) && !devKey().isEmpty();
                    if (!dev && !"dory".equals(b.optString("app"))) continue;
                    JSObject ev = new JSObject();
                    ev.put("id", b.optString("node"));
                    ev.put("name", b.optString("name"));
                    ev.put("dev", dev);
                    ev.put("address", p.getAddress().getHostAddress() + ":" + b.optInt("port", 7710));
                    notifyListeners("found", ev);
                }
            } catch (Exception ignored) {
            }
        });
        listener.setDaemon(true);
        listener.start();
        call.resolve();
    }

    /** Pairs with a node using the code it shows in Environments. */
    @PluginMethod
    public void pair(PluginCall call) {
        String address = call.getString("address"), code = call.getString("code"), name = call.getString("name", Build.MODEL);
        new Thread(() -> {
            try {
                String[] seen = new String[1];
                JSONObject body = new JSONObject().put("code", code).put("name", name);
                JSONObject out = new JSONObject(send(Pin.open("https://" + address + "/device/v1/pair", null, seen), "POST", null, body.toString()));
                String pin = seen[0];
                if (!out.optString("proof").equals(proof(code, pin + "|device")) || !pin.equals(out.optString("pin"))) {
                    call.reject("El nodo no demostró conocer el código: puede haber alguien en medio.");
                    return;
                }
                JSObject r = new JSObject();
                r.put("id", out.optString("node_id"));
                r.put("name", out.optString("name"));
                r.put("address", address);
                r.put("pin", pin);
                r.put("token", out.optString("token"));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(message(e));
            }
        }).start();
    }

    /** The key of the machine that built Dory Dev; the stable app has none. */
    @android.annotation.SuppressLint("DiscouragedApi") // the resource only exists in devserver
    private String devKey() {
        int id = getContext().getResources().getIdentifier("dev_app_key", "string", getContext().getPackageName());
        return id == 0 ? "" : getContext().getString(id);
    }

    /**
     * Enters a development node with the key of the app instead of a code. The
     * proof is bound to the certificate seen, so a false node cannot reuse it.
     */
    @PluginMethod
    public void pairDev(PluginCall call) {
        String address = call.getString("address"), key = devKey();
        if (key.isEmpty()) { call.reject("Esta app no tiene clave de desarrollo."); return; }
        new Thread(() -> {
            try {
                String[] seen = new String[1];
                String url = "https://" + address;
                send(Pin.open(url + "/api/health", null, seen), "HEAD", null, null);
                String pin = seen[0];
                JSONObject body = new JSONObject().put("name", Build.MODEL).put("proof", proof(key, "app|" + pin));
                JSONObject out = new JSONObject(send(Pin.open(url + "/device/v1/pair-app", pin, null), "POST", null, body.toString()));
                if (!out.optString("proof").equals(proof(key, pin + "|device"))) {
                    call.reject("El entorno no demostró tener la clave de esta app.");
                    return;
                }
                JSObject r = new JSObject();
                r.put("id", out.optString("node_id"));
                r.put("name", out.optString("name"));
                r.put("address", address);
                r.put("pin", pin);
                r.put("token", out.optString("token"));
                r.put("dev", true);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(message(e));
            }
        }).start();
    }

    /** Calls the API of a paired node with its token (e.g. /api/mesh). */
    @PluginMethod
    public void get(PluginCall call) {
        String address = call.getString("address"), pin = call.getString("pin"), token = call.getString("token"), path = call.getString("path");
        new Thread(() -> {
            try {
                JSObject r = new JSObject();
                r.put("body", send(Pin.open("https://" + address + path, pin, null), "GET", token, null));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(message(e));
            }
        }).start();
    }

    private static final long SESSION_FRESH_MS = 6L * 60 * 60 * 1000;
    private static final ConcurrentHashMap<String, Long> sessionAt = new ConcurrentHashMap<>();
    /** Token each session came from: a recreated node keeps its address but not its sessions. */
    private static final ConcurrentHashMap<String, String> sessionToken = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Object> sessionLocks = new ConcurrentHashMap<>();

    private static boolean isSessionFresh(String address, String pin, String token) {
        if (address == null || pin == null || token == null) return false;
        Long at = sessionAt.get(address);
        return at != null
            && System.currentTimeMillis() - at < SESSION_FRESH_MS
            && token.equals(sessionToken.get(address))
            && pin.equals(Pin.byHost.get(address));
    }

    /** Makes the next opening of a node ask for a new session. */
    static void dropSession(String address) {
        sessionAt.remove(address);
    }

    /** Trades the device token for a web session cookie and returns the node origin. */
    static String session(String address, String pin, String token) throws Exception {
        Object lock = sessionLocks.computeIfAbsent(address, k -> new Object());
        synchronized (lock) {
            if (isSessionFresh(address, pin, token)) return "https://" + address;
            HttpsURLConnection c = Pin.open("https://" + address + "/device/v1/session", pin, null);
            try {
                send(c, "POST", token, "");
                String origin = "https://" + address;
                CookieManager cm = CookieManager.getInstance();
                Map<String, List<String>> headers = c.getHeaderFields();
                List<String> cookies = headers.get("Set-Cookie");
                if (cookies == null) cookies = headers.get("set-cookie");
                if (cookies != null) for (String v : cookies) cm.setCookie(origin, v);
                Pin.byHost.put(address, pin);
                sessionToken.put(address, token);
                sessionAt.put(address, System.currentTimeMillis());
                // setCookie is immediately visible to the WebView; persist to disk asynchronously.
                new Thread(cm::flush, "cookie-flush").start();
                return origin;
            } finally {
                c.disconnect();
            }
        }
    }

    /** Pre-warms a node's session cookie in the background so tapping it opens immediately. */
    @PluginMethod
    public void warm(PluginCall call) {
        String address = call.getString("address"), pin = call.getString("pin"), token = call.getString("token");
        if (isSessionFresh(address, pin, token)) { call.resolve(); return; }
        new Thread(() -> {
            try {
                session(address, pin, token);
                call.resolve();
            } catch (Exception e) {
                call.reject(message(e));
            }
        }, "session-warm").start();
    }

    /** True only for the first call of this activity start, and never after a notice. */
    @PluginMethod
    public void takeAutoOpen(PluginCall call) {
        JSObject result = new JSObject();
        result.put("open", getActivity() instanceof MainActivity && ((MainActivity) getActivity()).autoOpen.getAndSet(false));
        call.resolve(result);
    }

    /** Returns the pairing link that started the dev activity once. */
    @PluginMethod
    public void takePairLink(PluginCall call) {
        JSObject result = new JSObject();
        Uri link = getActivity() instanceof MainActivity ? ((MainActivity) getActivity()).pairLink.getAndSet(null) : null;
        if (link != null) {
            result.put("address", link.getQueryParameter("address"));
            result.put("code", link.getQueryParameter("code"));
        }
        call.resolve(result);
    }

    /** Trades the token for a session and shows the node in the web view. */
    @PluginMethod
    public void open(PluginCall call) {
        String address = call.getString("address"), pin = call.getString("pin"), token = call.getString("token");
        boolean auto = call.getBoolean("auto", false);
        if (auto && openedFromNotice()) { call.reject("Abierto desde una notificación"); return; }
        if (isSessionFresh(address, pin, token)) {
            String origin = "https://" + address;
            getActivity().runOnUiThread(() -> getBridge().getWebView().loadUrl(origin + "/"));
            call.resolve();
            return;
        }
        new Thread(() -> {
            try {
                String origin = session(address, pin, token);
                if (auto && openedFromNotice()) { call.reject("Abierto desde una notificación"); return; }
                getActivity().runOnUiThread(() -> getBridge().getWebView().loadUrl(origin + "/"));
                call.resolve();
            } catch (Exception e) {
                call.reject(message(e));
            }
        }, "session-open").start();
    }

    /** A tapped notice picked the node already; the launcher must not override it. */
    private boolean openedFromNotice() {
        return getActivity() instanceof MainActivity && ((MainActivity) getActivity()).noticeOpened;
    }

    @PluginMethod
    public void forget(PluginCall call) {
        String address = call.getString("address");
        if (address != null) {
            Pin.byHost.remove(address);
            sessionAt.remove(address);
        }
        call.resolve();
    }

    @PluginMethod
    public void saveCaptureSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Uri page = Uri.parse(String.valueOf(getBridge().getWebView().getUrl()));
            Uri launcher = Uri.parse(getBridge().getLocalUrl());
            if (!launcher.getScheme().equals(page.getScheme()) || !launcher.getAuthority().equals(page.getAuthority())) {
                call.reject("Abre el selector de entornos de Dory.");
                return;
            }
            JSONArray nodes = call.getArray("nodes");
            if (nodes == null || !CaptureNodes.save(getContext(), nodes, call.getString("destination", ""))) {
                call.reject("No se pudo guardar el nodo de captura.");
                return;
            }
            NoticeService.start(getContext());
            call.resolve();
        });
    }

    private boolean isLauncher() {
        Uri page = Uri.parse(String.valueOf(getBridge().getWebView().getUrl()));
        Uri launcher = Uri.parse(getBridge().getLocalUrl());
        return launcher.getScheme().equals(page.getScheme()) && launcher.getAuthority().equals(page.getAuthority());
    }

    @PluginMethod
    public void openAssistantSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            try {
                // Apps cannot request ROLE_ASSISTANT; open the system digital assistant screen instead.
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_VOICE_INPUT_SETTINGS));
                    call.resolve();
                    return;
                } catch (Exception ignored) {
                }
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS));
                call.resolve();
            } catch (Exception e) {
                call.reject("No se pudo abrir la configuración del asistente.");
            }
        });
    }

    @PluginMethod
    public void appVersion(PluginCall call) {
        try {
            android.content.pm.PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("name", info.versionName);
            result.put("build", Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode);
            result.put("updatable", AppUpdate.updatable(getContext()));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("No se pudo leer la versión.");
        }
    }

    @PluginMethod
    public void assistantModels(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            new Thread(() -> {
                JSObject result = new JSObject();
                result.put("supported", Build.VERSION.SDK_INT >= 26);
                result.put("selected", AssistantModels.selected(getContext()));
                result.put("dictation", AssistantModels.dictationModel(getContext()));
                result.put("mlKitSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S);
                result.put("tiny", AssistantModels.installed(getContext(), AssistantModels.TINY));
                result.put("small", AssistantModels.installed(getContext(), AssistantModels.SMALL));
                result.put("cohereNano", AssistantModels.installed(getContext(), AssistantModels.COHERE_NANO));
                call.resolve(result);
            }, "assistant-model-status").start();
        });
    }

    @PluginMethod
    public void selectAssistantModel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            String id = call.getString("model", "");
            boolean dictation = call.getBoolean("dictation", false);
            new Thread(() -> {
                try {
                    if (dictation) AssistantModels.selectDictation(getContext(), id);
                    else AssistantModels.select(getContext(), id);
                    call.resolve();
                } catch (Exception e) { call.reject(message(e)); }
            }, "assistant-model-select").start();
        });
    }

    @PluginMethod
    public void downloadAssistantModel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            String id = call.getString("model", "");
            if (Build.VERSION.SDK_INT < 26) { call.reject("Moonshine requiere Android 8 o posterior."); return; }
            if (!AssistantModels.TINY.equals(id) && !AssistantModels.SMALL.equals(id) && !AssistantModels.COHERE_NANO.equals(id)) {
                call.reject("Modelo desconocido."); return;
            }
            if (downloadingAssistantModel) { call.reject("Ya hay una descarga en curso."); return; }
            downloadingAssistantModel = true;
            if (AssistantModels.COHERE_NANO.equals(id)) {
                downloadCohereNano(call);
                return;
            }
            new Thread(() -> {
                try {
                    new ai.moonshine.voice.AssetDownloader().ensureModelPresent(
                        AssistantModels.directory(getContext(), id), AssistantModels.spec(id),
                        (path, index, total, done, size) -> {
                            JSObject progress = new JSObject();
                            progress.put("model", id);
                            progress.put("file", index);
                            progress.put("files", total);
                            progress.put("percent", size > 0 ? (int) (100 * done / size) : -1);
                            notifyListeners("assistantModelProgress", progress);
                        });
                    call.resolve();
                } catch (Exception e) { call.reject(message(e)); }
                finally { getActivity().runOnUiThread(() -> downloadingAssistantModel = false); }
            }, "assistant-model-download").start();
        });
    }

    /** The weights go through a foreground service so a backgrounded app does not cut them. */
    private void downloadCohereNano(PluginCall call) {
        assistantModelCall = call;
        AssistantModelService.start(getContext(), new AssistantModelService.Listener() {
            @Override
            public void progress(String file, int index, int total, long done, long size) {
                getActivity().runOnUiThread(() -> {
                    JSObject event = new JSObject();
                    event.put("model", AssistantModels.COHERE_NANO);
                    event.put("file", index);
                    event.put("files", total);
                    event.put("percent", size > 0 ? (int) (100 * done / size) : -1);
                    notifyListeners("assistantModelProgress", event);
                });
            }

            @Override
            public void finished() {
                finishCohereNano(null);
            }

            @Override
            public void cancelled() {
                finishCohereNano("Descarga cancelada.");
            }

            @Override
            public void failed(String error) {
                finishCohereNano(error);
            }
        });
    }

    private void finishCohereNano(String error) {
        getActivity().runOnUiThread(() -> {
            PluginCall pending = assistantModelCall;
            assistantModelCall = null;
            downloadingAssistantModel = false;
            AssistantModelService.clear();
            if (pending == null) return;
            if (error == null) pending.resolve();
            else pending.reject(error);
        });
    }

    @PluginMethod
    public void cancelAssistantModelDownload(PluginCall call) {
        AssistantModelService.cancel(getContext());
        call.resolve();
    }

    /** Downloads the APK of the release android-N and checks its SHA-256. */
    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            if (downloadingUpdate) { call.reject("Ya hay una descarga en curso."); return; }
            String tag = call.getString("tag", "");
            String sha256 = call.getString("sha256", "");
            downloadingUpdate = true;
            new Thread(() -> {
                try {
                    AppUpdate.download(getContext(), tag, sha256, (done, total) -> {
                        JSObject progress = new JSObject();
                        progress.put("done", done);
                        progress.put("total", total);
                        notifyListeners("updateProgress", progress);
                    });
                    call.resolve();
                } catch (Exception e) { call.reject(message(e)); }
                finally { getActivity().runOnUiThread(() -> downloadingUpdate = false); }
            }, "app-update-download").start();
        });
    }

    /** Opens the system installer, or the permission it needs first. */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!isLauncher()) { call.reject("Abre el selector de entornos."); return; }
            try {
                JSObject result = new JSObject();
                result.put("needsPermission", !AppUpdate.install(getContext(), call.getString("tag", "")));
                call.resolve(result);
            } catch (Exception e) { call.reject(message(e)); }
        });
    }

    static String send(HttpsURLConnection c, String method, String token, String body) throws Exception {
        c.setRequestMethod(method);
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        }
        int status = c.getResponseCode();
        InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) { byte[] b = new byte[8192]; int n; while ((n = in.read(b)) > 0) buf.write(b, 0, n); in.close(); }
        String text = buf.toString("UTF-8");
        if (status == 401 || status == 403) throw new Exception(status == 403 ? "Código incorrecto o caducado." : "El nodo ya no reconoce este móvil: empareja de nuevo.");
        if (status >= 400) throw new Exception("El nodo respondió " + status + ": " + text.trim());
        return text;
    }

    /** Same HMAC the node computes: hex(HMAC-SHA256(code, pin|device)). */
    private static String proof(String code, String msg) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(code.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        StringBuilder sb = new StringBuilder();
        for (byte b : mac.doFinal(msg.getBytes(StandardCharsets.UTF_8))) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static String message(Exception e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }

    @Override
    protected void handleOnDestroy() {
        if (listener != null) listener.interrupt();
        if (lock != null && lock.isHeld()) lock.release();
    }
}
