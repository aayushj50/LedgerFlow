package com.ledgerflow.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.PluginMethod;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdatePlugin extends Plugin {
    @PluginMethod
    public void installFromUrl(PluginCall call) {
        String url = call.getString("url");
        String expectedSha256 = call.getString("sha256", "");
        if (url == null || url.trim().isEmpty()) { call.reject("Update URL is required"); return; }
        new Thread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                    settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(settings);
                    call.reject("Allow LedgerFlow to install unknown apps, then tap Update Now again.");
                    return;
                }
                File dir = new File(getContext().getExternalCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot create update directory");
                File apk = new File(dir, "LedgerFlow-update.apk");
                HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(60000);
                connection.setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*");
                connection.connect();
                int responseCode = connection.getResponseCode();
                if (responseCode < 200 || responseCode >= 300) throw new Exception("Download failed: HTTP " + responseCode);
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                call.setKeepAlive(true);
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(apk)) {
                    byte[] buffer = new byte[8192]; int count;
                    while ((count = input.read(buffer)) != -1) { output.write(buffer, 0, count); digest.update(buffer, 0, count); }
                }
                if (!expectedSha256.trim().isEmpty()) {
                    StringBuilder actual = new StringBuilder(); for (byte b : digest.digest()) actual.append(String.format("%02x", b));
                    if (!actual.toString().equalsIgnoreCase(expectedSha256.replaceAll("[^A-Fa-f0-9]", ""))) { apk.delete(); throw new Exception("Update verification failed"); }
                }
                Uri apkUri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(apkUri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(install);
                JSObject result = new JSObject(); result.put("started", true); call.resolve(result);
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        }).start();
    }
}
