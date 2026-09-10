package com.ledgerflow.app;

import android.content.pm.PackageInfo;
import android.os.Build;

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

            // The Android package metadata is the authoritative installed version.
            // Never substitute the bundled web/release metadata here: an APK can contain
            // newer web assets while still being an older native build, and vice versa.
            String installedVersion = packageInfo.versionName == null ? "" : packageInfo.versionName.trim();

            JSObject result = new JSObject();
            result.put("version", installedVersion);
            result.put("installedVersion", installedVersion);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? packageInfo.getLongVersionCode()
                    : packageInfo.versionCode;
            result.put("build", versionCode);
            result.put("versionCode", versionCode);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read the installed app version.", error);
        }
    }
}
