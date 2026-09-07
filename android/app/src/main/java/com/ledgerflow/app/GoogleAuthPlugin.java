package com.ledgerflow.app;

import android.content.Intent;
import android.net.Uri;

import androidx.annotation.Nullable;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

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
            Intent intent = new Intent(
                Intent.ACTION_VIEW,
                Uri.parse(url)
            );

            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject(
                "Google authorization could not be opened.",
                error
            );
        }
    }

    @PluginMethod
    public void getPendingCallback(PluginCall call) {
        Intent currentIntent = getActivity().getIntent();
        JSObject callback = parseCallback(currentIntent);

        if (callback == null) {
            call.resolve(new JSObject());
            return;
        }

        call.resolve(callback);

        Intent clearedIntent = new Intent(currentIntent);
        clearedIntent.setData(null);

        getActivity().setIntent(clearedIntent);
    }

    @Nullable
    private JSObject parseCallback(@Nullable Intent intent) {
        if (intent == null) {
            return null;
        }

        if (!Intent.ACTION_VIEW.equals(intent.getAction())) {
            return null;
        }

        Uri uri = intent.getData();

        if (uri == null) {
            return null;
        }

        if (!CALLBACK_SCHEME.equals(uri.getScheme())) {
            return null;
        }

        if (!CALLBACK_HOST.equals(uri.getHost())) {
            return null;
        }

        if (!CALLBACK_PATH.equals(uri.getPath())) {
            return null;
        }

        JSObject result = new JSObject();

        String session = uri.getQueryParameter("session");
        String email = uri.getQueryParameter("email");
        String error = uri.getQueryParameter("error");
        String message = uri.getQueryParameter("message");

        if (session != null && !session.isEmpty()) {
            result.put("session", session);
        }

        if (email != null && !email.isEmpty()) {
            result.put("email", email);
        }

        if (error != null && !error.isEmpty()) {
            result.put("error", error);
        }

        if (message != null && !message.isEmpty()) {
            result.put("message", message);
        }

        return result;
    }
}