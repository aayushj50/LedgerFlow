package com.ledgerflow.app;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.PluginMethod;

@CapacitorPlugin(name = "SmsDetection", permissions = { @Permission(alias = "sms", strings = { Manifest.permission.RECEIVE_SMS }) })
public class SmsDetectionPlugin extends Plugin {
    @PluginMethod public void requestPermission(PluginCall call) {
        if (getPermissionState("sms") == com.getcapacitor.PermissionState.GRANTED) { JSObject o=new JSObject(); o.put("granted",true); call.resolve(o); return; }
        requestPermissionForAlias("sms", call, "permissionResult");
    }
    @PluginMethod public void permissionResult(PluginCall call) { JSObject o=new JSObject(); o.put("granted", getPermissionState("sms") == com.getcapacitor.PermissionState.GRANTED); call.resolve(o); }
    @PluginMethod public void getPendingSms(PluginCall call) { String sms=getContext().getSharedPreferences("ledgerflow_sms",Context.MODE_PRIVATE).getString("pending_sms",""); JSObject o=new JSObject();o.put("text",sms);call.resolve(o); }
    @PluginMethod public void clearPendingSms(PluginCall call) { getContext().getSharedPreferences("ledgerflow_sms",Context.MODE_PRIVATE).edit().remove("pending_sms").apply(); call.resolve(); }
    @PluginMethod public void getStatus(PluginCall call) {
        boolean granted = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean enabled = getContext().getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE).getBoolean("enabled", false);
        boolean notifications = getContext().getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE).getBoolean("notifications", true);
        JSObject o=new JSObject(); o.put("granted",granted); o.put("enabled",enabled); o.put("notifications",notifications); call.resolve(o);
    }
    @PluginMethod public void setEnabled(PluginCall call) {
        boolean enabled=call.getBoolean("enabled", false);
        getContext().getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE).edit().putBoolean("enabled",enabled).apply();
        JSObject o=new JSObject();o.put("enabled",enabled);call.resolve(o);
    }
    @PluginMethod public void setNotificationsEnabled(PluginCall call) {
        boolean enabled=call.getBoolean("enabled", true);
        getContext().getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE).edit().putBoolean("notifications",enabled).apply();
        JSObject o=new JSObject();o.put("enabled",enabled);call.resolve(o);
    }
}
