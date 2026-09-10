package com.ledgerflow.app;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;

/**
 * Native Android APK updater.
 *
 * Flow:
 * WebView Update Now -> DownloadManager -> APK download completes -> Android
 * package installer opens -> user confirms installation.
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdatePlugin extends Plugin {
    private String apkFileName = "LedgerFlow-update.apk";

    private DownloadManager downloadManager;
    private BroadcastReceiver downloadReceiver;
    private long activeDownloadId = -1L;

    @Override
    public void load() {
        super.load();
        downloadManager = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
    }

    @PluginMethod
    public void installFromUrl(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        if (rawUrl.isEmpty()) {
            call.reject("Update URL is required.");
            return;
        }

        Uri apkUri = Uri.parse(rawUrl);
        if (!"https".equalsIgnoreCase(apkUri.getScheme()) && !"http".equalsIgnoreCase(apkUri.getScheme())) {
            call.reject("The update URL must use HTTP or HTTPS.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);

                JSObject result = new JSObject();
                result.put("started", false);
                result.put("permissionRequired", true);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Unable to open the Android installation permission settings.", error);
            }
            return;
        }

        if (downloadManager == null) {
            call.reject("Android Download Manager is unavailable.");
            return;
        }

        cancelActiveDownload();

        try {
            String requestedVersion = call.getString("version", "latest").trim().replaceAll("[^0-9A-Za-z._-]", "_");
            apkFileName = "LedgerFlow-update-" + (requestedVersion.isEmpty() ? "latest" : requestedVersion) + ".apk";
            File destinationFile = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), apkFileName);
            if (destinationFile.exists() && !destinationFile.delete()) {
                call.reject("Unable to replace the previous update file.");
                return;
            }
            DownloadManager.Request request = new DownloadManager.Request(apkUri);
            request.setTitle("LedgerFlow update");
            request.setDescription("Downloading the latest LedgerFlow version…");
            request.setMimeType("application/vnd.android.package-archive");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(false);
            request.setDestinationInExternalFilesDir(
                    getContext(),
                    Environment.DIRECTORY_DOWNLOADS,
                    APK_FILE_NAME
            );

            activeDownloadId = downloadManager.enqueue(request);
            registerDownloadReceiver();

            JSObject result = new JSObject();
            result.put("started", true);
            result.put("downloading", true);
            result.put("downloadId", activeDownloadId);
            call.resolve(result);
        } catch (Exception error) {
            clearActiveState();
            call.reject("Unable to start the update download.", error);
        }
    }

    @PluginMethod
    public void getInstallPermissionStatus(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    private void registerDownloadReceiver() {
        unregisterDownloadReceiver();
        downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
                long completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                if (completedId != activeDownloadId) return;
                handleDownloadComplete(completedId);
            }
        };

        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            getContext().registerReceiver(downloadReceiver, filter);
        }
    }

    private void validateDownloadedApk(File apkFile) throws Exception {
        PackageManager packageManager = getContext().getPackageManager();
        PackageInfo installed = packageManager.getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        PackageInfo downloaded;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            downloaded = packageManager.getPackageArchiveInfo(apkFile.getAbsolutePath(), PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES));
        } else {
            downloaded = packageManager.getPackageArchiveInfo(apkFile.getAbsolutePath(), PackageManager.GET_SIGNATURES);
        }
        if (downloaded == null) throw new IllegalStateException("Downloaded file is not a readable Android APK.");
        if (!getContext().getPackageName().equals(downloaded.packageName)) {
            throw new IllegalStateException("Downloaded APK belongs to a different application.");
        }
        long installedCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? installed.getLongVersionCode() : installed.versionCode;
        long downloadedCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? downloaded.getLongVersionCode() : downloaded.versionCode;
        if (downloadedCode <= installedCode) {
            throw new IllegalStateException("Downloaded APK version code (" + downloadedCode + ") is not newer than the installed version (" + installedCode + " ).");
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            android.content.pm.SigningInfo installedSigning = installed.signingInfo;
            android.content.pm.SigningInfo downloadedSigning = downloaded.signingInfo;
            Signature[] installedSignatures = installedSigning.hasMultipleSigners() ? installedSigning.getApkContentsSigners() : installedSigning.getSigningCertificateHistory();
            Signature[] downloadedSignatures = downloadedSigning.hasMultipleSigners() ? downloadedSigning.getApkContentsSigners() : downloadedSigning.getSigningCertificateHistory();
            if (!sameSignature(installedSignatures, downloadedSignatures)) {
                throw new IllegalStateException("The update was signed with a different signing key and cannot replace the installed LedgerFlow app.");
            }
        }
    }

    private boolean sameSignature(Signature[] first, Signature[] second) {
        if (first == null || second == null || first.length == 0 || second.length == 0) return false;
        for (Signature a : first) {
            for (Signature b : second) {
                if (a.equals(b)) return true;
            }
        }
        return false;
    }

    private void handleDownloadComplete(long downloadId) {
        try {
            DownloadManager.Query query = new DownloadManager.Query().setFilterById(downloadId);
            try (Cursor cursor = downloadManager.query(query)) {
                if (cursor == null || !cursor.moveToFirst()) {
                    throw new IllegalStateException("Android could not find the downloaded update.");
                }

                int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                if (status != DownloadManager.STATUS_SUCCESSFUL) {
                    int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                    throw new IllegalStateException("Update download failed (reason " + reason + ").");
                }
            }

            File apkFile = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), apkFileName);
            if (!apkFile.isFile() || apkFile.length() < 100_000L) {
                throw new IllegalStateException("The downloaded update is not a valid APK file.");
            }

            validateDownloadedApk(apkFile);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settingsIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settingsIntent);
                return;
            }

            Uri contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apkFile
            );

            Intent installIntent = new Intent(Intent.ACTION_INSTALL_PACKAGE)
                    .setDataAndType(contentUri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);

            getContext().startActivity(installIntent);

        } catch (Exception error) {
            android.util.Log.e("LedgerFlow", "APK update download/install failed", error);
        } finally {
            clearActiveState();
        }
    }

    private void cancelActiveDownload() {
        if (downloadManager != null && activeDownloadId != -1L) {
            try {
                downloadManager.remove(activeDownloadId);
            } catch (Exception ignored) {
            }
        }
        clearActiveState();
    }

    private void clearActiveState() {
        activeDownloadId = -1L;
        unregisterDownloadReceiver();
    }

    private void unregisterDownloadReceiver() {
        if (downloadReceiver != null) {
            try {
                getContext().unregisterReceiver(downloadReceiver);
            } catch (Exception ignored) {
            }
            downloadReceiver = null;
        }
    }

}
