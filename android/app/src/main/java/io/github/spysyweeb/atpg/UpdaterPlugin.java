package io.github.spysyweeb.atpg;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

/**
 * Downloads a release APK from this project's GitHub releases and installs it
 * with Android's package installer. Android only replaces the app with an APK
 * signed by the same key; the checks here exist to fail early with a clear
 * message. On Android 12+ an update over a version this app installed itself
 * needs no confirmation.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String ALLOWED_PREFIX =
        "https://github.com/SpysyWeeb/all-the-phone-games/releases/download/";

    /** The live plugin, so UpdateReceiver can report how an install ended. */
    static volatile UpdaterPlugin instance;

    private volatile boolean downloading = false;

    @Override
    public void load() {
        instance = this;
    }

    private File apkFile() {
        return new File(new File(getContext().getCacheDir(), "updates"), "update.apk");
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte b : bytes) text.append(String.format("%02x", b));
        return text.toString();
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[64 * 1024];
        try (InputStream in = new FileInputStream(file)) {
            int count;
            while ((count = in.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        return hex(digest.digest());
    }

    @PluginMethod
    public void isUnmetered(PluginCall call) {
        boolean unmetered = false;
        try {
            ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            unmetered = manager != null && manager.getActiveNetwork() != null && !manager.isActiveNetworkMetered();
        } catch (Exception ignored) {
            // Unknown network: treat it as metered.
        }
        JSObject result = new JSObject();
        result.put("unmetered", unmetered);
        call.resolve(result);
    }

    /** Options: url, and optionally sha256 (hex) that the file must match. */
    @PluginMethod
    public void download(final PluginCall call) {
        final String url = call.getString("url");
        final String expected = call.getString("sha256");
        if (url == null || !url.startsWith(ALLOWED_PREFIX)) {
            call.reject("Not a release download link");
            return;
        }
        if (downloading) {
            call.reject("A download is already running");
            return;
        }
        downloading = true;

        new Thread(() -> {
            File target = apkFile();
            File partial = new File(target.getPath() + ".part");
            HttpURLConnection connection = null;
            try {
                // A file from an earlier launch is reused when it is the right one.
                if (expected != null && target.exists() && expected.equalsIgnoreCase(sha256(target))) {
                    report(target.length(), target.length());
                    call.resolve();
                    return;
                }
                target.getParentFile().mkdirs();
                target.delete();

                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(30000);
                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new IOException("Server answered " + status);
                }

                long total = Math.max(connection.getContentLengthLong(), 0);
                long received = 0;
                long lastReport = 0;
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[64 * 1024];
                try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(partial)) {
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        out.write(buffer, 0, count);
                        digest.update(buffer, 0, count);
                        received += count;
                        long now = System.currentTimeMillis();
                        if (now - lastReport >= 100) {
                            lastReport = now;
                            report(received, total);
                        }
                    }
                }
                if (total > 0 && received != total) {
                    throw new IOException("Download was cut short");
                }
                if (expected != null && !expected.equalsIgnoreCase(hex(digest.digest()))) {
                    partial.delete();
                    call.reject("The download was damaged", "DAMAGED");
                    return;
                }
                if (!partial.renameTo(target)) {
                    throw new IOException("Could not save the download");
                }
                report(received, total > 0 ? total : received);
                call.resolve();
            } catch (Exception error) {
                partial.delete();
                call.reject("Download failed: " + error.getMessage(), error);
            } finally {
                if (connection != null) connection.disconnect();
                downloading = false;
            }
        })
            .start();
    }

    private void report(long received, long total) {
        JSObject data = new JSObject();
        data.put("received", received);
        data.put("total", total);
        notifyListeners("progress", data);
    }

    /** Null when the file is this app, newer, and signed like the installed one. */
    private String problemWith(File apk) {
        try {
            Context context = getContext();
            PackageManager manager = context.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : 0;
            PackageInfo theirs = manager.getPackageArchiveInfo(apk.getPath(), flags);
            PackageInfo mine = manager.getPackageInfo(context.getPackageName(), flags);
            if (theirs == null || !context.getPackageName().equals(theirs.packageName)) {
                return "The download is not this app.";
            }
            if (PackageInfoCompat.getLongVersionCode(theirs) <= PackageInfoCompat.getLongVersionCode(mine)) {
                return "The download is not newer than the installed version.";
            }
            // Some devices do not report an archive's signers; Android checks them on install anyway.
            if (Build.VERSION.SDK_INT >= 28 && theirs.signingInfo != null && mine.signingInfo != null) {
                Set<String> installed = new HashSet<>();
                for (Signature signature : mine.signingInfo.getApkContentsSigners()) installed.add(signature.toCharsString());
                Set<String> downloaded = new HashSet<>();
                for (Signature signature : theirs.signingInfo.getApkContentsSigners()) downloaded.add(signature.toCharsString());
                if (!installed.equals(downloaded)) return "The download is not signed like this app.";
            }
            return null;
        } catch (Exception error) {
            return "The download could not be read.";
        }
    }

    @PluginMethod
    public void install(PluginCall call) {
        Context context = getContext();
        File apk = apkFile();
        if (!apk.exists()) {
            call.reject("Nothing has been downloaded", "UNUSABLE");
            return;
        }
        String problem = problemWith(apk);
        if (problem != null) {
            apk.delete();
            call.reject(problem, "UNUSABLE");
            return;
        }

        // Android 8+ asks the user once to let this app install apps.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent settings = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
                );
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(settings);
            } catch (Exception ignored) {
                // The message below still tells the user what is needed.
            }
            call.reject("Permission to install apps is needed", "NEEDS_PERMISSION");
            return;
        }

        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        int id = -1;
        try {
            // A session left over from an earlier attempt goes first.
            for (PackageInstaller.SessionInfo old : installer.getMySessions()) {
                try {
                    installer.abandonSession(old.getSessionId());
                } catch (Exception ignored) {}
            }
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL
            );
            params.setAppPackageName(context.getPackageName());
            params.setSize(apk.length());
            if (Build.VERSION.SDK_INT >= 31) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            }
            id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("atpg.apk", 0, apk.length())) {
                    byte[] buffer = new byte[64 * 1024];
                    int count;
                    while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                    session.fsync(out);
                }
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                Intent result = new Intent(context, UpdateReceiver.class).setPackage(context.getPackageName());
                session.commit(PendingIntent.getBroadcast(context, id, result, flags).getIntentSender());
            }
            call.resolve();
        } catch (Exception error) {
            if (id >= 0) {
                try {
                    installer.abandonSession(id);
                } catch (Exception ignored) {}
            }
            call.reject("Could not start the install: " + error.getMessage(), error);
        }
    }

    /** Called by UpdateReceiver. `status` is "confirm" or "failed". */
    void installResult(String status, String message) {
        JSObject data = new JSObject();
        data.put("status", status);
        data.put("message", message);
        notifyListeners("installResult", data);
    }
}
