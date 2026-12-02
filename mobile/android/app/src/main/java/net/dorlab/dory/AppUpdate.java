package net.dorlab.dory;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Downloads the APK of a GitHub release android-N, checks it against the
 * SHA-256 GitHub publishes and hands it to the system installer. Android
 * always asks the user to confirm, and only accepts an APK signed with the
 * same key as the installed app.
 */
final class AppUpdate {
    static final String REPO = "migueel15/dory";
    private static final Pattern TAG = Pattern.compile("android-(\\d+)-\\d+");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");

    interface Progress { void update(long done, long total); }

    private AppUpdate() {}

    static long installedBuild(Context context) throws Exception {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    /** Release builds of CI update themselves; the dev variant and local builds do not. */
    static boolean updatable(Context context) throws Exception {
        return !context.getPackageName().endsWith(".dev") && installedBuild(context) > 1;
    }

    private static File dir(Context context) { return new File(context.getCacheDir(), "updates"); }

    private static File apk(Context context, long build) { return new File(dir(context), "dory-android-" + build + ".apk"); }

    /** Removes downloads the installed version already includes. */
    static void clean(Context context) {
        File[] files = dir(context).listFiles();
        if (files == null) return;
        try {
            long installed = installedBuild(context);
            for (File f : files) {
                Matcher m = Pattern.compile("dory-android-(\\d+)\\.apk").matcher(f.getName());
                if (!m.matches() || Long.parseLong(m.group(1)) <= installed) f.delete();
            }
        } catch (Exception ignored) {}
    }

    /** Downloads android-N once; a cached APK with the right hash is reused. */
    static File download(Context context, String tag, String sha256, Progress progress) throws Exception {
        Matcher m = TAG.matcher(tag);
        if (!m.matches()) throw new Exception("Versión desconocida.");
        if (!SHA256.matcher(sha256).matches()) throw new Exception("La versión no publica su huella SHA-256.");
        long build = Long.parseLong(m.group(1));
        if (!updatable(context)) throw new Exception("Esta compilación no se actualiza desde la app.");
        if (build <= installedBuild(context)) throw new Exception("Ya tienes esta versión.");
        File target = apk(context, build);
        if (target.exists() && sha256.equals(hash(target))) return target;
        File parent = dir(context);
        if (!parent.isDirectory() && !parent.mkdirs()) throw new Exception("No se pudo preparar la descarga.");
        File part = new File(parent, target.getName() + ".part");
        URL url = new URL("https://github.com/" + REPO + "/releases/download/" + tag + "/dory-android.apk");
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        try {
            int status = c.getResponseCode();
            if (status != 200) throw new Exception("GitHub respondió " + status + " al descargar la actualización.");
            long total = c.getContentLengthLong();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                long done = 0, reported = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    digest.update(buf, 0, n);
                    done += n;
                    if (done - reported >= 512 * 1024 || done == total) { reported = done; progress.update(done, total); }
                }
            }
            if (!sha256.equals(hex(digest.digest()))) {
                part.delete();
                throw new Exception("La descarga no coincide con la versión publicada. No se instalará.");
            }
            if (!part.renameTo(target)) throw new Exception("No se pudo guardar la actualización.");
            return target;
        } finally {
            c.disconnect();
            part.delete();
        }
    }

    /** Without permission to install apps, opens its setting and returns false. */
    static boolean install(Context context, String tag) throws Exception {
        Matcher m = TAG.matcher(tag);
        if (!m.matches()) throw new Exception("Versión desconocida.");
        long build = Long.parseLong(m.group(1));
        File file = apk(context, build);
        if (!file.exists()) throw new Exception("Descarga primero la actualización.");
        PackageInfo info = context.getPackageManager().getPackageArchiveInfo(file.getPath(), 0);
        long archived = info == null ? -1 : Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        if (info == null || !context.getPackageName().equals(info.packageName) || archived != build) {
            file.delete();
            throw new Exception("La APK descargada no es una versión de Dory.");
        }
        if (Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(settings);
            return false;
        }
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
        return true;
    }

    private static String hash(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
