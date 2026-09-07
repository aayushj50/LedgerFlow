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

            JSObject result = new JSObject();
            result.put("version", packageInfo.versionName == null ? "" : packageInfo.versionName);
            result.put("build", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? packageInfo.getLongVersionCode()
                    : packageInfo.versionCode);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to read the installed app version.", error);
        }
    }
}
