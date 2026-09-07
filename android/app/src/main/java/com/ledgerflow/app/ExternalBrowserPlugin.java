package com.ledgerflow.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.PluginMethod;

@CapacitorPlugin(name = "ExternalBrowser")
public class ExternalBrowserPlugin extends Plugin {
    private static final String CHROME_PACKAGE = "com.android.chrome";

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (url.isEmpty()) {
            call.reject("A URL is required.");
            return;
        }

        Uri uri;
        try {
            uri = Uri.parse(url);
            if (uri.getScheme() == null || uri.getHost() == null) {
                call.reject("A valid absolute URL is required.");
                return;
            }
        } catch (Exception error) {
            call.reject("The URL could not be parsed.", error);
            return;
        }

        Intent chromeIntent = new Intent(Intent.ACTION_VIEW, uri);
        chromeIntent.setPackage(CHROME_PACKAGE);
        chromeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            getContext().startActivity(chromeIntent);
            call.resolve();
            return;
        } catch (ActivityNotFoundException ignored) {
            // Chrome is unavailable. Fall back to the user's normal browser.
        } catch (Exception error) {
            call.reject("The browser could not be opened.", error);
            return;
        }

        try {
            Intent browserIntent = new Intent(Intent.ACTION_VIEW, uri);
            browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(browserIntent);
            call.resolve();
        } catch (Exception error) {
            call.reject("No browser is available to open the download page.", error);
        }
    }
}
