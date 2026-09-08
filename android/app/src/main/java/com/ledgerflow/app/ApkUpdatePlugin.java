package com.ledgerflow.app;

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
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * Downloads a LedgerFlow APK directly inside the Android application and opens
 * Android's package installer. The user still has to approve installation,
 * because Android does not allow third-party apps to silently install APKs.
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdatePlugin extends Plugin {
    private static final int CONNECT_TIMEOUT_MS = 30_000;
    private static final int READ_TIMEOUT_MS = 180_000;

    @PluginMethod
    public void installFromUrl(PluginCall call) {
        final String rawUrl = call.getString("url");
        final String expectedSha256 = call.getString("sha256", "").replaceAll("[^A-Fa-f0-9]", "");

        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Update URL is required");
            return;
        }

        // Android 8+ requires this per-app permission before the package
        // installer can be launched. Open the exact settings page and return a
        // structured result so the WebView can automatically retry when the
        // user returns to LedgerFlow.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent settingsIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settingsIntent);

                JSObject result = new JSObject();
                result.put("started", false);
                result.put("permissionRequired", true);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("LedgerFlow could not open the Android install permission settings.", error);
            }
            return;
        }

        call.setKeepAlive(true);
        new Thread(() -> downloadAndInstall(call, rawUrl.trim(), expectedSha256)).start();
    }

    @PluginMethod
    public void getInstallPermissionStatus(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    private void downloadAndInstall(PluginCall call, String rawUrl, String expectedSha256) {
        HttpURLConnection connection = null;
        File apk = null;
        try {
            URL url = new URL(rawUrl);
            connection = (HttpURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*");
            connection.setRequestProperty("Cache-Control", "no-cache, no-store, max-age=0");
            connection.setRequestProperty("Pragma", "no-cache");
            connection.connect();

            int responseCode = connection.getResponseCode();
            if (responseCode < 200 || responseCode >= 300) {
                throw new Exception("Update download failed (HTTP " + responseCode + ")");
            }

            String contentType = connection.getContentType();
            if (contentType != null && contentType.toLowerCase().contains("text/html")) {
                throw new Exception("The update server returned a web page instead of the APK");
            }

            File baseDir = getContext().getExternalCacheDir();
            if (baseDir == null) baseDir = getContext().getCacheDir();
            File updateDir = new File(baseDir, "updates");
            if (!updateDir.exists() && !updateDir.mkdirs()) {
                throw new Exception("Unable to create the update download folder");
            }

            apk = new File(updateDir, "LedgerFlow-update.apk");
            if (apk.exists() && !apk.delete()) {
                throw new Exception("Unable to replace the previous update file");
            }

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream input = connection.getInputStream();
                 FileOutputStream output = new FileOutputStream(apk)) {
                byte[] buffer = new byte[32 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                    total += count;
                }
                output.flush();
            }

            if (total < 100_000) {
                throw new Exception("The downloaded update is unexpectedly small and may not be a valid APK");
            }

            if (!expectedSha256.isEmpty()) {
                String actual = toHex(digest.digest());
                if (!actual.equalsIgnoreCase(expectedSha256)) {
                    throw new Exception("Update verification failed");
                }
            }

            Uri apkUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apk
            );

            Intent installIntent = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(apkUri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);

            getContext().startActivity(installIntent);

            JSObject result = new JSObject();
            result.put("started", true);
            result.put("bytesDownloaded", total);
            call.resolve(result);
        } catch (Exception error) {
            if (apk != null && apk.exists()) apk.delete();
            String message = error.getMessage();
            call.reject(message == null || message.trim().isEmpty()
                    ? "Unable to download and install the update"
                    : message, error);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private String toHex(byte[] bytes) {
        StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) value.append(String.format("%02x", b));
        return value.toString();
    }
}
