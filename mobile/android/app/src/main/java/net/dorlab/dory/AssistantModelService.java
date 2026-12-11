package net.dorlab.dory;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.util.concurrent.CancellationException;

/**
 * Downloads the Cohere Nano weights in a foreground service so Android does not
 * stop them when the launcher goes to the background, and reports progress.
 * Only one download runs at a time.
 */
public class AssistantModelService extends Service {
    static final String ACTION_START = "net.dorlab.dory.model.START";
    static final String ACTION_CANCEL = "net.dorlab.dory.model.CANCEL";
    private static final String CHANNEL = "model-download";
    private static final int NOTIFICATION_ID = 8;

    interface Listener {
        void progress(String file, int index, int total, long done, long size);
        void finished();
        void cancelled();
        void failed(String message);
    }

    private static volatile Listener listener;

    private volatile boolean cancelled;
    private Thread worker;
    private long lastNotified;
    private int lastPercent = -1;
    private int lastIndex = -1;

    static void start(Context context, Listener sink) {
        listener = sink;
        ContextCompat.startForegroundService(context, new Intent(context, AssistantModelService.class).setAction(ACTION_START));
    }

    static void cancel(Context context) {
        context.startService(new Intent(context, AssistantModelService.class).setAction(ACTION_CANCEL));
    }

    static void clear() {
        listener = null;
    }



    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CANCEL.equals(intent.getAction())) {
            cancelled = true;
            CohereNanoEngine.abort();
            if (worker == null || !worker.isAlive()) stopSelf(startId);
            return START_NOT_STICKY;
        }
        channel();
        startForegroundCompat(notification("Preparando descarga…", -1));
        if (worker == null || !worker.isAlive()) {
            cancelled = false;
            worker = new Thread(this::download, "cohere-nano-download");
            worker.start();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        cancelled = true;
        CohereNanoEngine.abort();
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void download() {
        try {
            CohereNanoEngine.download(this, this::reportProgress, () -> cancelled);
            if (cancelled) deliverCancelled();
            else deliverFinished();
        } catch (CancellationException e) {
            deliverCancelled();
        } catch (Throwable e) {
            if (cancelled) {
                deliverCancelled();
            } else {
                String message = e.getMessage();
                deliverFailed(message == null || message.isEmpty() ? e.getClass().getSimpleName() : message);
            }
        } finally {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
    }

    private void deliverFinished() {
        Listener sink = listener;
        if (sink != null) sink.finished();
    }

    private void deliverCancelled() {
        Listener sink = listener;
        if (sink != null) sink.cancelled();
    }

    private void deliverFailed(String message) {
        Listener sink = listener;
        if (sink != null) sink.failed(message);
    }

    private void channel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager m = getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel(CHANNEL, "Descarga de modelos", NotificationManager.IMPORTANCE_LOW));
    }

    private void startForegroundCompat(Notification ongoing) {
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, ongoing);
        }
    }

    private Notification notification(String text, int percent) {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_dory)
            .setContentTitle("Descargando Cohere Nano")
            .setContentText(text)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, "Cancelar", cancelIntent());
        if (percent >= 0) builder.setProgress(100, percent, false);
        else builder.setProgress(0, 0, true);
        return builder.build();
    }

    private PendingIntent cancelIntent() {
        Intent stop = new Intent(this, AssistantModelService.class).setAction(ACTION_CANCEL);
        return PendingIntent.getService(this, 0, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void reportProgress(String file, int index, int total, long done, long size) {
        int percent = size > 0 ? (int) Math.min(100, 100 * done / size) : -1;
        boolean end = size > 0 && done >= size;
        long now = System.currentTimeMillis();
        if (index == lastIndex && percent == lastPercent && !end && now - lastNotified < 500) return;
        lastIndex = index;
        lastPercent = percent;
        lastNotified = now;
        Listener sink = listener;
        if (sink != null) sink.progress(file, index, total, done, size);
        String text = "Archivo " + index + " de " + total + (percent >= 0 ? " · " + percent + "%" : "");
        try {
            NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification(text, percent));
        } catch (SecurityException ignored) {
            // The user hid notifications; the download still runs.
        }
    }
}
