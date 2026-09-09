package com.ledgerflow.app;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native Android updater: download the APK, then open Android's installer. */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdatePlugin extends Plugin {
    private static final String APK_FILE_NAME = "LedgerFlow-update.apk";
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 60_000;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void installFromUrl(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        String expectedSha256 = call.getString("sha256", "").trim();
        if (rawUrl.isEmpty()) {
            call.reject("Update URL is required.");
            return;
        }

        Uri uri = Uri.parse(rawUrl);
        if (!"https".equalsIgnoreCase(uri.getScheme()) && !"http".equalsIgnoreCase(uri.getScheme())) {
            call.reject("The update URL must use HTTP or HTTPS.");
            return;
        }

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
                call.reject("Unable to open Android installation permission settings.", error);
            }
            return;
        }

        final File apkFile = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), APK_FILE_NAME);
        executor.execute(() -> {
            try {
                downloadApk(uri.toString(), apkFile, expectedSha256);
                getActivity().runOnUiThread(() -> {
                    try {
                        openInstaller(apkFile);
                    } catch (Exception error) {
                        Toast.makeText(getContext(), "Unable to open the APK installer: " + error.getMessage(), Toast.LENGTH_LONG).show();
                    }
                });
            } catch (Exception error) {
                getActivity().runOnUiThread(() -> Toast.makeText(
                        getContext(),
                        "LedgerFlow update download failed: " + error.getMessage(),
                        Toast.LENGTH_LONG
                ).show());
            }
        });

        JSObject result = new JSObject();
        result.put("started", true);
        result.put("downloading", true);
        call.resolve(result);
    }

    @PluginMethod
    public void getInstallPermissionStatus(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    private void downloadApk(String urlString, File destination, String expectedSha256) throws Exception {
        File parent = destination.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            throw new IllegalStateException("Unable to create the update download folder.");
        }

        File temp = new File(parent, APK_FILE_NAME + ".part");
        if (temp.exists() && !temp.delete()) {
            throw new IllegalStateException("Unable to clear the previous update download.");
        }

        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlString);
            connection = (HttpURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*");
            connection.setRequestProperty("Cache-Control", "no-cache");
            connection.setRequestProperty("Pragma", "no-cache");
            connection.connect();

            int response = connection.getResponseCode();
            if (response < 200 || response >= 300) {
                throw new IllegalStateException("Server returned HTTP " + response + ".");
            }

            long contentLength = connection.getContentLengthLong();
            try (InputStream input = new BufferedInputStream(connection.getInputStream());
                 FileOutputStream output = new FileOutputStream(temp)) {
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                    total += read;
                    if (contentLength > 0 && total > contentLength + (1024L * 1024L)) {
                        throw new IllegalStateException("Downloaded file size is invalid.");
                    }
                }
                output.flush();
            }

            if (!temp.isFile() || temp.length() < 100_000L) {
                throw new IllegalStateException("The downloaded file is not a valid APK.");
            }

            String digest = sha256(temp);
            if (!expectedSha256.isEmpty() && !digest.equalsIgnoreCase(expectedSha256)) {
                throw new SecurityException("The downloaded update failed its SHA-256 verification.");
            }

            if (destination.exists() && !destination.delete()) {
                throw new IllegalStateException("Unable to replace the previous update file.");
            }
            if (!temp.renameTo(destination)) {
                throw new IllegalStateException("Unable to finalize the downloaded update.");
            }
        } finally {
            if (connection != null) connection.disconnect();
            if (temp.exists()) temp.delete();
        }
    }

    private String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) digest.update(buffer, 0, read);
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte value : digest.digest()) hex.append(String.format(Locale.US, "%02x", value));
        return hex.toString();
    }

    private void openInstaller(File apkFile) {
        if (!apkFile.isFile()) throw new IllegalStateException("Update APK is missing.");
        Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apkFile
        );

        Intent installer = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(contentUri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);

        PackageManager packageManager = getContext().getPackageManager();
        if (installer.resolveActivity(packageManager) == null) {
            throw new IllegalStateException("No Android package installer is available.");
        }
        getContext().startActivity(installer);
    }

    @Override
    public void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
