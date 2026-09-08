package com.ledgerflow.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Native bridge for optional automatic transaction detection from incoming SMS. */
@CapacitorPlugin(
        name = "SmsDetection",
        permissions = {
                @Permission(alias = "sms", strings = {Manifest.permission.RECEIVE_SMS})
        }
)
public class SmsDetectionPlugin extends Plugin {

    private static final String PREFS = "ledgerflow_sms";
    private static final String SMS_PERMISSION_ALIAS = "sms";

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (isSmsPermissionGranted()) {
            resolvePermission(call, true);
            return;
        }

        // Capacitor 7 routes the result to this explicitly annotated callback.
        // Keeping the callback name unique avoids collisions with other plugins.
        requestPermissionForAlias(SMS_PERMISSION_ALIAS, call, "smsPermissionCallback");
    }

    @PermissionCallback
    public void smsPermissionCallback(PluginCall call) {
        resolvePermission(call, isSmsPermissionGranted());
    }

    @PluginMethod
    public void openPermissionSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to open Android app permission settings.", error);
        }
    }

    private boolean isSmsPermissionGranted() {
        return ContextCompat.checkSelfPermission(
                getContext(),
                Manifest.permission.RECEIVE_SMS
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private void resolvePermission(PluginCall call, boolean granted) {
        JSObject result = new JSObject();
        result.put("granted", granted);
        result.put("canAskAgain", !granted && getPermissionState(SMS_PERMISSION_ALIAS) != PermissionState.DENIED);
        call.resolve(result);
    }

    @PluginMethod
    public void getPendingSms(PluginCall call) {
        String sms = preferences().getString("pending_sms", "");
        JSObject result = new JSObject();
        result.put("text", sms);
        call.resolve(result);
    }

    @PluginMethod
    public void clearPendingSms(PluginCall call) {
        preferences().edit().remove("pending_sms").apply();
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        boolean granted = isSmsPermissionGranted();
        JSObject result = new JSObject();
        result.put("granted", granted);
        result.put("enabled", preferences().getBoolean("enabled", false));
        result.put("notifications", preferences().getBoolean("notifications", true));
        result.put("canAskAgain", !granted && getPermissionState(SMS_PERMISSION_ALIAS) != PermissionState.DENIED);
        call.resolve(result);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        if (enabled && !isSmsPermissionGranted()) {
            call.reject("SMS permission must be granted before detection can be enabled.");
            return;
        }
        preferences().edit().putBoolean("enabled", enabled).apply();
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        call.resolve(result);
    }

    @PluginMethod
    public void setNotificationsEnabled(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", true);
        preferences().edit().putBoolean("notifications", enabled).apply();
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        call.resolve(result);
    }

    private android.content.SharedPreferences preferences() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
