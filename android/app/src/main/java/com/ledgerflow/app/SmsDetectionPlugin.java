package com.ledgerflow.app;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Native bridge for optional automatic transaction detection from incoming SMS.
 * The permission flow intentionally uses Capacitor's permission API so the
 * asynchronous result is routed back to the original JavaScript PluginCall.
 */
@CapacitorPlugin(
        name = "SmsDetection",
        permissions = {
                @Permission(
                        alias = "sms",
                        strings = {Manifest.permission.RECEIVE_SMS}
                )
        }
)
public class SmsDetectionPlugin extends Plugin {

    private static final String PREFS = "ledgerflow_sms";
    private static final String SMS_PERMISSION_ALIAS = "sms";

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState(SMS_PERMISSION_ALIAS) == PermissionState.GRANTED) {
            resolvePermission(call);
            return;
        }

        // The callback name must exactly match the method annotated with
        // @PermissionCallback below. Keeping a dedicated, unique callback name
        // prevents Capacitor from attempting to route this result to a stale or
        // non-registered callback.
        requestPermissionForAlias(
                SMS_PERMISSION_ALIAS,
                call,
                "smsPermissionCallback"
        );
    }

    @PermissionCallback
    public void smsPermissionCallback(PluginCall call) {
        resolvePermission(call);
    }

    private void resolvePermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put(
                "granted",
                ContextCompat.checkSelfPermission(
                        getContext(),
                        Manifest.permission.RECEIVE_SMS
                ) == PackageManager.PERMISSION_GRANTED
        );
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
        boolean granted = ContextCompat.checkSelfPermission(
                getContext(),
                Manifest.permission.RECEIVE_SMS
        ) == PackageManager.PERMISSION_GRANTED;

        JSObject result = new JSObject();
        result.put("granted", granted);
        result.put("enabled", preferences().getBoolean("enabled", false));
        result.put("notifications", preferences().getBoolean("notifications", true));
        call.resolve(result);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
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
