package io.github.spysyweeb.atpg;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

/**
 * Receives the result of an update install started by UpdaterPlugin. When
 * Android wants the user to confirm, its dialog is opened. On success Android
 * replaces the app and this process ends, so there is nothing to report.
 */
public class UpdateReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        UpdaterPlugin plugin = UpdaterPlugin.instance;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        switch (status) {
            case PackageInstaller.STATUS_PENDING_USER_ACTION:
                Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.<Intent>getParcelableExtra(Intent.EXTRA_INTENT);
                try {
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    if (plugin != null) plugin.installResult("confirm", "Confirm the update in Android's prompt.");
                } catch (RuntimeException error) {
                    // The dialog cannot open (for example the app is in the background): drop the attempt.
                    int id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
                    if (id >= 0) {
                        try {
                            context.getPackageManager().getPackageInstaller().abandonSession(id);
                        } catch (Exception ignored) {}
                    }
                    if (plugin != null) plugin.installResult("failed", "Android's install prompt could not open. Tap Install to try again.");
                }
                break;
            case PackageInstaller.STATUS_SUCCESS:
                break;
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                if (plugin != null) plugin.installResult("failed", "The update was not installed. Tap Install to try again.");
                break;
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                if (plugin != null) plugin.installResult("failed", "Not enough free space to install the update. Free some space, then tap Install.");
                break;
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                if (plugin != null) plugin.installResult("failed", "Android blocked the update. Tap Install to try again.");
                break;
            default:
                if (plugin != null) plugin.installResult("failed", "The update could not be installed. Tap Install to try again.");
                break;
        }
    }
}
