package com.ledgerflow.app;

import android.content.Intent;
import android.net.Uri;

import androidx.annotation.Nullable;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.PluginMethod;

@CapacitorPlugin(name = "GoogleAuth")
public class GoogleAuthPlugin extends Plugin {
    private static final String CALLBACK_SCHEME = "com.ledgerflow.app";
    private static final String CALLBACK_HOST = "oauth";
    private static final String CALLBACK_PATH = "/callback";

    @PluginMethod
    public void open(PluginCall call) {
        final String url = call.getString("url", "");
        if (url.isEmpty()) {
            call.reject("A Google authorization URL is required.");
            return;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Google authorization could not be opened.", error);
        }
    }

    @PluginMethod
    public void getPendingCallback(PluginCall call) {
        final JSObject callback = parseCallback(getActivity().getIntent());
        if (callback == null) {
            call.resolve(new JSObject());
            return;
        }

        call.resolve(callback);
        getActivity().setIntent(new Intent(getActivity().getIntent()).setData(null));
    }

    @Nullable
    private JSObject parseCallback(@Nullable Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        final Uri uri = intent.getData();
        if (uri == null) return null;
        if (!CALLBACK_SCHEME.equals(uri.getScheme())) return null;
        if (!CALLBACK_HOST.equals(uri.getHost())) return null;
        if (!CALLBACK_PATH.equals(uri.getPath())) return null;

        final JSObject result = new JSObject();
        final String session = uri.getQueryParameter("session");
        final String email = uri.getQueryParameter("email");
        final String error = uri.getQueryParameter("error");
        final String message = uri.getQueryParameter("message");

        if (session != null && !session.isEmpty()) result.put("session", session);
        if (email != null && !email.isEmpty()) result.put("email", email);
        if (error != null && !error.isEmpty()) result.put("error", error);
        if (message != null && !message.isEmpty()) result.put("message", message);

        return result;
    }
}
