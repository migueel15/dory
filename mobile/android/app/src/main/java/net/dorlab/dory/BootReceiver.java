package net.dorlab.dory;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Reconnects to the mesh after a reboot or an app update, and deletes the dictations older than 24 hours. */
public class BootReceiver extends BroadcastReceiver {
    static final String PURGE_DICTATIONS = "net.dorlab.dory.dictation.PURGE";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        // Alarms do not survive a reboot or an update, so those set the next one too.
        DeviceDictation.INSTANCE.purge(context);
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) NoticeService.start(context);
    }
}
