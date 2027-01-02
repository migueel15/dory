package net.dorlab.dory;

import android.net.Uri;
import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.webkit.JavascriptInterface;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.http.SslError;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import android.view.View;
import android.view.WindowManager;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public class MainActivity extends BridgeActivity {
    /** Whether the app is on screen; then notices show inside the interface. */
    static volatile boolean visible;
    static final String NOTICE_NODE = "notice-node", NOTICE_URL = "notice-url", NOTICE_DICTATION = "notice-dictation";
    private PermissionRequest pendingPermission;
    private boolean mediaPromptOpen;
    /** Whether this activity start may open a paired node on its own, once. */
    final AtomicBoolean autoOpen = new AtomicBoolean(true);
    /** Pairing link that started the activity, consumed once by the page. */
    final AtomicReference<Uri> pairLink = new AtomicReference<>();
    /** A tapped notice already chose the node to open. */
    volatile boolean noticeOpened = false;
    private final ActivityResultLauncher<String[]> mediaPermissions = registerForActivityResult(
        new ActivityResultContracts.RequestMultiplePermissions(), this::finishMediaPermission);

    private final ActivityResultLauncher<String> notificationPermission = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(), granted -> { });

    private PageFiles pageFiles;
    private String pendingDictation, pendingDetails;
    private final DeviceDictation.Page dictationPage = this::sendDictation;
    private final ActivityResultLauncher<String> dictationPermission = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(), this::finishDictationPermission);

    /** What the interface of a paired node may ask of the phone. */
    private class PageBridge {
        @JavascriptInterface
        public void capture() {
            runOnUiThread(() -> captureWindow());
        }

        /** The clock and the system icons lie over the page: they follow its theme. */
        @JavascriptInterface
        public void pageTheme(boolean dark) {
            runOnUiThread(() -> { pageDark = dark; paintBars(); });
        }

        /**
         * Shows a system notification while the interface is open but without
         * focus. Android's WebView has no Notification API or Web Push.
         */
        @JavascriptInterface
        public void notify(String title, String body, String tag) {
            runOnUiThread(() -> showNotice(title, body, tag));
        }

        /** Does "save", "share" or "copy" with the file the page offers (PageFiles). */
        @JavascriptInterface
        public void takeFile(String use) {
            FileUse known = FileUse.Companion.of(use);
            if (known != null) runOnUiThread(() -> pageFiles.take(known));
        }

        // Android recording (ADR-063, ADR-072): events come back through
        // window.__doryDictation. The page only sees the dictations of its node.
        @JavascriptInterface
        public void dictationCheck() {
            onDictation(DeviceDictation.INSTANCE::check);
        }

        /** Pages older than this app start without saying where the text belongs. */
        @JavascriptInterface
        public void dictationStart(String id) {
            onDictation(node -> startDictation(id, null, node));
        }

        @JavascriptInterface
        public void dictationBegin(String id, String details) {
            onDictation(node -> startDictation(id, details, node));
        }

        @JavascriptInterface
        public void dictationDetails(String id, String details) {
            onDictation(node -> {
                org.json.JSONObject parsed = json(details);
                if (parsed != null) DeviceDictation.INSTANCE.details(MainActivity.this, node, id, parsed);
            });
        }

        @JavascriptInterface
        public void dictationStop(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.finish(id));
        }

        @JavascriptInterface
        public void dictationSend(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.send(MainActivity.this, id));
        }

        @JavascriptInterface
        public void dictationPause(String id, boolean paused) {
            onDictation(node -> DeviceDictation.INSTANCE.pause(MainActivity.this, id, paused));
        }

        @JavascriptInterface
        public void dictationCancel(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.cancel(id));
        }

        @JavascriptInterface
        public void dictationSync() {
            onDictation(node -> DeviceDictation.INSTANCE.sync(MainActivity.this, node));
        }

        @JavascriptInterface
        public void dictationConsume(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.consume(MainActivity.this, node, id));
        }

        @JavascriptInterface
        public void dictationRetry(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.retry(MainActivity.this, node, id));
        }

        @JavascriptInterface
        public void dictationDelete(String id) {
            onDictation(node -> DeviceDictation.INSTANCE.delete(MainActivity.this, node, id));
        }

        /**
         * Authorizes a connector in the system browser (Google refuses OAuth
         * inside a WebView) and relays the loopback callback to the node.
         * Returns false when the app cannot take the flow.
         */
        @JavascriptInterface
        public boolean connectorAuth(String authUrl) {
            if (authUrl == null) return false;
            Uri auth = Uri.parse(authUrl);
            String redirect = auth.getQueryParameter("redirect_uri");
            int port = redirect == null ? -1 : OAuthRelay.loopbackPort(redirect);
            if (!"https".equals(auth.getScheme()) || port <= 0) return false;
            // The WebView may only be read on the UI thread.
            runOnUiThread(() -> {
                String page = bridge.getWebView().getUrl();
                if (page == null || !trustedOrigin(Uri.parse(page))) return;
                Uri node = Uri.parse(page);
                String address = node.getHost() + ":" + (node.getPort() == -1 ? 443 : node.getPort());
                String pin = Pin.byHost.get(address);
                if (pin == null) return;
                try {
                    OAuthRelay.start(port, address, pin);
                    startActivity(new Intent(Intent.ACTION_VIEW, auth));
                } catch (Exception e) {
                    android.widget.Toast.makeText(MainActivity.this, "No se pudo iniciar la conexión: " + e.getMessage(), android.widget.Toast.LENGTH_LONG).show();
                }
            });
            return true;
        }

        /** Returns from a node's interface to the list of environments. */
        @JavascriptInterface
        public void showNodes() {
            runOnUiThread(() -> {
                String page = bridge.getWebView().getUrl();
                Uri node = page == null ? null : Uri.parse(page);
                // The page may come back because the node refused its session.
                if (node != null && node.getHost() != null)
                    DoryPlugin.dropSession(node.getHost() + ":" + (node.getPort() == -1 ? 443 : node.getPort()));
                bridge.getWebView().loadUrl(bridge.getLocalUrl());
            });
        }
    }

    // PixelCopy reads only this activity, including hardware-rendered content.
    // Deliver to the top-level paired page, never to a calling iframe.
    private void captureWindow() {
        if (!visible || !pairedPage() || Build.VERSION.SDK_INT < 26) return;
        WebView web = bridge.getWebView();
        String url = web.getUrl();
        View view = getWindow().getDecorView();
        int w = view.getWidth(), h = view.getHeight();
        if (w <= 0 || h <= 0 || (long) w * h > 16000000) return;
        android.graphics.Bitmap image = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888);
        try {
            android.view.PixelCopy.request(getWindow(), image, result -> {
                if (result != android.view.PixelCopy.SUCCESS) { image.recycle(); return; }
                new Thread(() -> {
                    java.io.ByteArrayOutputStream data = new java.io.ByteArrayOutputStream();
                    image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, data);
                    image.recycle();
                    if (data.size() > 12 * 1024 * 1024) return;
                    String png = android.util.Base64.encodeToString(data.toByteArray(), android.util.Base64.NO_WRAP);
                    runOnUiThread(() -> {
                        if (visible && pairedPage() && url.equals(web.getUrl()))
                            web.evaluateJavascript("window.__doryCapture?.('" + png + "')", null);
                    });
                }).start();
            }, new android.os.Handler(getMainLooper()));
        } catch (IllegalArgumentException ex) { image.recycle(); }
    }

    private boolean pairedPage() {
        String url = bridge.getWebView().getUrl();
        return url != null && trustedOrigin(Uri.parse(url));
    }

    /** Key of the paired node on screen, or null for any other page. */
    private String pageNode() {
        if (!pairedPage()) return null;
        return Pin.of(bridge.getWebView().getCertificate());
    }

    private void onDictation(java.util.function.Consumer<String> action) {
        runOnUiThread(() -> {
            String node = pageNode();
            if (node != null) action.accept(node);
        });
    }

    private static org.json.JSONObject json(String text) {
        try {
            return text == null ? null : new org.json.JSONObject(text);
        } catch (org.json.JSONException e) {
            return null;
        }
    }

    private void startDictation(String id, String details, String node) {
        if (id == null) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            DeviceDictation.INSTANCE.start(this, id, node, json(details));
            return;
        }
        pendingDictation = id;
        pendingDetails = details;
        dictationPermission.launch(Manifest.permission.RECORD_AUDIO);
    }

    private void finishDictationPermission(boolean granted) {
        String id = pendingDictation, details = pendingDetails, node = pageNode();
        pendingDictation = pendingDetails = null;
        if (id == null || node == null) return;
        if (granted) { DeviceDictation.INSTANCE.start(this, id, node, json(details)); return; }
        try {
            sendDictation(node, new org.json.JSONObject().put("id", id).put("type", "error").put("code", "permission")
                .put("message", "Dory necesita permiso de micrófono para dictar."));
        } catch (org.json.JSONException ignored) {
            // put with a non-null string key cannot fail.
        }
    }

    /** Only the page of the node a dictation belongs to hears about it. */
    private void sendDictation(String node, org.json.JSONObject event) {
        runOnUiThread(() -> {
            if (!isDestroyed() && node.equals(pageNode()))
                bridge.getWebView().evaluateJavascript("window.__doryDictation&&__doryDictation(" + event + ")", null);
        });
    }

    private void showNotice(String title, String body, String tag) {
        Uri page = Uri.parse(bridge.getWebView().getUrl() == null ? "" : bridge.getWebView().getUrl());
        int port = page.getPort() == -1 ? 443 : page.getPort();
        // Only the interface of a node this phone paired with may notify.
        if (!"https".equalsIgnoreCase(page.getScheme()) || page.getHost() == null || !Pin.byHost.containsKey(page.getHost() + ":" + port)) return;
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(
                new NotificationChannel("notices", "Avisos", NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationManagerCompat.from(this).notify(tag == null ? 0 : tag.hashCode(), new NotificationCompat.Builder(this, "notices")
            .setSmallIcon(R.drawable.ic_stat_dory).setContentTitle(title).setContentText(body).setAutoCancel(true).setContentIntent(tap).build());
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
        DeviceDictation.INSTANCE.visible(this, true);
    }

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }

    // A dictation goes on without the activity: DictationService keeps it alive.
    @Override
    public void onStop() {
        DeviceDictation.INSTANCE.visible(this, false);
        super.onStop();
    }

    @Override
    public void onDestroy() {
        if (DeviceDictation.INSTANCE.getPage() == dictationPage) DeviceDictation.INSTANCE.setPage(null);
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (storePairLink(intent)) {
            bridge.getWebView().loadUrl(bridge.getLocalUrl());
            return;
        }
        openNotice(intent);
    }

    /**
     * Keeps a dorydev://pair link for the trial app only, limited to the
     * emulator's view of the host so a web page cannot pair another node.
     */
    private boolean storePairLink(Intent intent) {
        if (intent == null || !isTrialPairLink(getPackageName(), intent.getAction(), intent.getFlags(), intent.getData())) return false;
        pairLink.set(intent.getData());
        autoOpen.set(false);
        intent.setData(null);
        return true;
    }

    static boolean isTrialPairLink(String packageName, String action, int flags, Uri data) {
        if (packageName == null || !packageName.endsWith(".prueba")) return false;
        if ((flags & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        if (!Intent.ACTION_VIEW.equals(action)) return false;
        if (data == null || !data.isHierarchical()) return false;
        if (!"dorydev".equalsIgnoreCase(data.getScheme()) || !"pair".equals(data.getHost())) return false;
        String address = data.getQueryParameter("address"), code = data.getQueryParameter("code");
        if (address == null || address.isEmpty() || code == null || code.isEmpty()) return false;
        Uri target = Uri.parse("http://" + address);
        int port = target.getPort();
        return "10.0.2.2".equals(target.getHost()) && port > 0 && port <= 65535
            && address.equals("10.0.2.2:" + port);
    }

    /** A tapped notice opens its node, with a fresh session, on the page it points to. */
    private void openNotice(Intent intent) {
        String raw = intent == null ? null : intent.getStringExtra(NOTICE_NODE);
        if (raw == null) return;
        autoOpen.set(false);
        noticeOpened = true;
        String path = intent.getStringExtra(NOTICE_URL);
        boolean dictated = intent.getBooleanExtra(NOTICE_DICTATION, false);
        intent.removeExtra(NOTICE_NODE);
        // Coming back to a dictation keeps the open page: it moves by itself.
        org.json.JSONObject target = json(raw);
        String id = intent.getStringExtra("notice-id");
        if (target != null && id != null && !id.isEmpty()) {
            new Thread(() -> {
                try {
                    NoticeService.request(target, "/api/notices/read", new org.json.JSONObject().put("ids", new org.json.JSONArray().put(id)));
                } catch (Exception ignored) {
                    // Opening the conversation can still acknowledge it on reconnect.
                }
            }, "notice-read").start();
        }
        String here = pageNode();
        if (dictated && here != null && target != null && here.equals(target.optString("pin"))) {
            bridge.getWebView().evaluateJavascript("window.__doryOpen?(__doryOpen(" + org.json.JSONObject.quote(path == null ? "/" : path) + "),1):0", done -> {
                if (!"1".equals(done)) openNode(raw, path);
            });
            return;
        }
        openNode(raw, path);
    }

    private void openNode(String raw, String path) {
        new Thread(() -> {
            try {
                org.json.JSONObject node = new org.json.JSONObject(raw);
                String origin = DoryPlugin.session(node.getString("address"), node.getString("pin"), node.getString("token"));
                runOnUiThread(() -> bridge.getWebView().loadUrl(origin + (path == null || !path.startsWith("/") ? "/" : path)));
            } catch (Exception ignored) {
                // Unreachable node: the app stays on the list of environments.
            }
        }).start();
    }

    private boolean trustedOrigin(Uri origin) {
        if (origin == null || !"https".equalsIgnoreCase(origin.getScheme()) || origin.getHost() == null) return false;
        Uri page = Uri.parse(bridge.getWebView().getUrl() == null ? "" : bridge.getWebView().getUrl());
        int port = origin.getPort() == -1 ? 443 : origin.getPort();
        int pagePort = page.getPort() == -1 ? 443 : page.getPort();
        String pin = Pin.byHost.get(origin.getHost() + ":" + port);
        return "https".equalsIgnoreCase(page.getScheme()) && origin.getHost().equalsIgnoreCase(page.getHost())
            && port == pagePort && pin != null && pin.equals(Pin.of(bridge.getWebView().getCertificate()));
    }

    private void finishMediaPermission(Map<String, Boolean> ignored) {
        mediaPromptOpen = false;
        PermissionRequest request = pendingPermission;
        pendingPermission = null;
        if (request == null) return;
        if (!trustedOrigin(request.getOrigin())) { request.deny(); return; }
        for (String resource : request.getResources()) {
            String permission = resource.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE) ? Manifest.permission.RECORD_AUDIO : Manifest.permission.CAMERA;
            if (ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED) { request.deny(); return; }
        }
        request.grant(request.getResources());
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (savedInstanceState == null) storePairLink(getIntent());
        registerPlugin(DoryPlugin.class);
        super.onCreate(savedInstanceState);
        getLifecycle().addObserver(new DictationScreen(this, true));
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        bridge.getWebView().setBackgroundColor(night ? Color.parseColor("#07090d") : Color.parseColor("#f8fafc"));
        DeviceDictation.INSTANCE.setPage(dictationPage);
        pageFiles = new PageFiles(this, bridge.getWebView(), this::pairedPage);
        bridge.getWebView().addJavascriptInterface(new PageBridge(), "DoryAndroid");
        followKeyboard();
        // Posted: Capacitor paints its own background from a posted task too.
        getWindow().getDecorView().post(this::paintBars);
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
        NoticeService.start(this);
        openNotice(getIntent());
        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (mediaPromptOpen || !trustedOrigin(request.getOrigin())) { request.deny(); return; }
                ArrayList<String> permissions = new ArrayList<>();
                for (String resource : request.getResources()) {
                    if (resource.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) permissions.add(Manifest.permission.RECORD_AUDIO);
                    else if (resource.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) permissions.add(Manifest.permission.CAMERA);
                    else { request.deny(); return; }
                }
                if (permissions.isEmpty()) { request.deny(); return; }
                pendingPermission = request;
                mediaPromptOpen = true;
                mediaPermissions.launch(permissions.toArray(new String[0]));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermission == request) pendingPermission = null;
            }
        });
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            // A node's self-signed certificate is accepted only if its key is
            // the one pinned when the phone paired with it.
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                Uri u = Uri.parse(error.getUrl());
                String want = Pin.byHost.get(u.getHost() + ":" + u.getPort());
                if (want != null && want.equals(Pin.of(error.getCertificate()))) handler.proceed();
                else handler.cancel();
            }

            // Serve immutable Vite /assets/* from local disk cache (WebView
            // skips its own HTTP cache on self-signed certs).
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse cached = AssetCache.intercept(MainActivity.this, request);
                if (cached != null) return cached;
                return super.shouldInterceptRequest(view, request);
            }

            // Links inside an open node stay in the app.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (Pin.byHost.containsKey(u.getHost() + ":" + u.getPort())) return false;
                return super.shouldOverrideUrlLoading(view, request);
            }
        });
        // Back on the first page of a node returns to the list of environments.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView w = bridge.getWebView();
                if (w.canGoBack()) w.goBack();
                else if (!bridge.getLocalUrl().equals(w.getUrl()) && !w.getUrl().startsWith(bridge.getLocalUrl())) w.loadUrl(bridge.getLocalUrl());
                else finish();
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        paintBars();
    }

    // The theme of the page, once it says it; until then the system's applies.
    private Boolean pageDark;

    /**
     * Paints behind the system bars, seen only where the WebView does not draw
     * under them, and sets the colour of their icons. Capacitor's SystemBars
     * takes both from the system theme at start and on every configuration
     * change (split screen, rotation).
     */
    private void paintBars() {
        View decor = getWindow().getDecorView();
        if (pageDark == null) {
            decor.setBackgroundColor(ContextCompat.getColor(this, R.color.canvas));
            return;
        }
        decor.setBackgroundColor(Color.parseColor(pageDark ? "#07090d" : "#f8fafc"));
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), decor);
        bars.setAppearanceLightStatusBars(!pageDark);
        bars.setAppearanceLightNavigationBars(!pageDark);
    }

    private int lastIme = -1;

    // followKeyboard lets the keyboard overlay the WebView instead of resizing
    // it, and passes the page the height it covers on every frame of its
    // animation; the page's screens shrink from the bottom with it.
    private void followKeyboard() {
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        View decor = getWindow().getDecorView();
        ViewCompat.setWindowInsetsAnimationCallback(decor, new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            @Override
            public WindowInsetsCompat onProgress(WindowInsetsCompat insets, List<WindowInsetsAnimationCompat> running) {
                sendIme(imeHeight(decor, insets));
                return insets;
            }

            @Override
            public void onEnd(WindowInsetsAnimationCompat animation) {
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(decor);
                if (insets != null) sendIme(imeHeight(decor, insets));
            }
        });
    }

    private void sendIme(int css) {
        if (css == lastIme) return;
        lastIme = css;
        bridge.getWebView().evaluateJavascript("window.__doryKeyboard&&__doryKeyboard(" + css + ")", null);
    }

    // imeHeight is how much of the WebView the keyboard covers, in CSS pixels.
    private int imeHeight(View decor, WindowInsetsCompat insets) {
        // The decor view may already be padded above the navigation bar.
        int px = Math.max(0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom - decor.getPaddingBottom());
        return Math.round(px / getResources().getDisplayMetrics().density);
    }
}
