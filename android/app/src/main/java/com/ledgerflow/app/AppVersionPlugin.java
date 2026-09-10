package com.ledgerflow.app;

import android.content.pm.PackageInfo;
import android.os.Build;
import java.io.InputStream;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.PluginMethod;

@CapacitorPlugin(name = "AppVersion")
public class AppVersionPlugin extends Plugin {
    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo packageInfo;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageInfo = getContext().getPackageManager().getPackageInfo(
                        getContext().getPackageName(),
                        android.content.pm.PackageManager.PackageInfoFlags.of(0)
                );
            } else {
                packageInfo = getContext().getPackageManager().getPackageInfo(
                        getContext().getPackageName(),
                        0
                );
            }

            String installedVersion = packageInfo.versionName == null ? "" : packageInfo.versionName;
            String releaseVersion = readBundledReleaseVersion();
            String effectiveVersion = releaseVersion.isEmpty() ? installedVersion : releaseVersion;

            JSObject result = new JSObject();
            result.put("version", effectiveVersion);
            result.put("installedVersion", installedVersion);
            result.put("build", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? packageInfo.getLongVersionCode()
                    : packageInfo.versionCode);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read the installed app version.", error);
        }
    }
    private String readBundledReleaseVersion() {
        try (InputStream input = getContext().getAssets().open("public/app-update.json")) {
            java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            org.json.JSONObject json = new org.json.JSONObject(output.toString("UTF-8"));
            return json.optString("version", "").trim();
        } catch (Exception ignored) {
            return "";
        }
    }

}
