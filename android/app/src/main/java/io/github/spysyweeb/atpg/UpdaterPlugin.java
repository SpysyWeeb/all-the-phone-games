package io.github.spysyweeb.atpg;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads a release APK from this project's GitHub releases and hands it to
 * Android's installer. Android itself checks that the APK is signed with the
 * same key as the installed app before replacing it.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String ALLOWED_PREFIX =
        "https://github.com/SpysyWeeb/all-the-phone-games/releases/download/";

    private volatile boolean downloading = false;

    private File apkFile() {
        return new File(new File(getContext().getCacheDir(), "updates"), "update.apk");
    }

    @PluginMethod
    public void download(final PluginCall call) {
        final String url = call.getString("url");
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
                target.getParentFile().mkdirs();
                target.delete();

                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(30000);
                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new java.io.IOException("Server answered " + status);
                }

                long total = Math.max(connection.getContentLengthLong(), 0);
                long received = 0;
                long lastReport = 0;
                byte[] buffer = new byte[64 * 1024];
                try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(partial)) {
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        out.write(buffer, 0, count);
                        received += count;
                        long now = System.currentTimeMillis();
                        if (now - lastReport >= 100) {
                            lastReport = now;
                            report(received, total);
                        }
                    }
                }
                if (total > 0 && received != total) {
                    throw new java.io.IOException("Download was cut short");
                }
                if (!partial.renameTo(target)) {
                    throw new java.io.IOException("Could not save the download");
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

    @PluginMethod
    public void install(PluginCall call) {
        Context context = getContext();
        File apk = apkFile();
        if (!apk.exists()) {
            call.reject("Nothing has been downloaded");
            return;
        }

        // Android 8+ asks the user once to let this app install apps.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(settings);
            call.reject("Permission to install apps is needed", "NEEDS_PERMISSION");
            return;
        }

        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open the installer: " + error.getMessage(), error);
        }
    }
}
