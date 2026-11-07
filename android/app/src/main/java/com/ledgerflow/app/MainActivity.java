package com.ledgerflow.app;

import android.content.Intent;
import android.net.Uri;
import java.io.InputStream;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int SYSTEM_BAR_COLOR = Color.rgb(15, 23, 42);
    private static final int STARTUP_COLOR = Color.rgb(5, 150, 105);
    private static final long CONTENT_POLL_INTERVAL_MS = 100L;
    private static final long OVERLAY_EXIT_DELAY_MS = 220L;

    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private View startupOverlay;
    private boolean startupOverlayHidden = false;

    private final Runnable startupContentProbe = new Runnable() {
        @Override
        public void run() {
            if (startupOverlayHidden || getBridge() == null || getBridge().getWebView() == null) {
                return;
            }

            final WebView webView = getBridge().getWebView();
            webView.evaluateJavascript(
                "(function(){"
                    + "var panel=document.getElementById('panel-dashboard');"
                    + "return document.readyState==='complete'&&!!panel&&!panel.classList.contains('hidden');"
                    + "})()",
                value -> {
                    if ("true".equals(value)) {
                        // Leave the native overlay up briefly after the dashboard is
                        // actually ready. The web startup splash underneath uses the
                        // same logo and color, so the logo never disappears between
                        // Android's system splash and the first app frame.
                        startupHandler.postDelayed(MainActivity.this::hideStartupOverlay, OVERLAY_EXIT_DELAY_MS);
                    } else if (!startupOverlayHidden) {
                        startupHandler.postDelayed(startupContentProbe, CONTENT_POLL_INTERVAL_MS);
                    }
                }
            );
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GoogleAuthPlugin.class);
        registerPlugin(AppVersionPlugin.class);
        registerPlugin(ExternalBrowserPlugin.class);
        registerPlugin(SmsDetectionPlugin.class);
        registerPlugin(ApkUpdatePlugin.class);
        registerPlugin(ExportFilePlugin.class);
        super.onCreate(savedInstanceState);
        deliverSharedContent(getIntent());

        startupOverlay = findViewById(R.id.native_startup_overlay);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.setBackgroundColor(STARTUP_COLOR);
            webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
            webView.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_DEFAULT);
        }

        final Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, true);
        window.setStatusBarColor(SYSTEM_BAR_COLOR);
        window.setNavigationBarColor(SYSTEM_BAR_COLOR);

        final WindowInsetsControllerCompat insetsController =
                WindowCompat.getInsetsController(window, window.getDecorView());
        insetsController.setAppearanceLightStatusBars(false);
        insetsController.setAppearanceLightNavigationBars(false);

        // Start probing after Capacitor has attached the WebView to the bridge.
        startupHandler.postDelayed(startupContentProbe, 100L);
    }


    /**
     * Handle Android Back inside the WebView first. Legal pages explicitly return
     * to the LedgerFlow app root because Capacitor's remote-server navigation does
     * not always expose a native WebView history entry for these document routes.
     */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            String currentUrl = webView.getUrl();
            if (currentUrl != null
                    && (currentUrl.contains("/privacy.html") || currentUrl.contains("/terms.html"))) {
                webView.evaluateJavascript(
                    "window.location.assign('https://ledgerflow-pink.vercel.app/');",
                    null
                );
                return;
            }

            if (webView.canGoBack()) {
                webView.goBack();
                return;
            }
        }

        super.onBackPressed();
    }

    private void hideStartupOverlay() {
        if (startupOverlayHidden) return;
        startupOverlayHidden = true;

        if (startupOverlay != null) {
            startupOverlay.animate()
                .alpha(0f)
                .setDuration(120L)
                .withEndAction(() -> {
                    startupOverlay.setVisibility(View.GONE);
                    startupOverlay.setAlpha(1f);
                })
                .start();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        deliverSharedContent(intent);
    }

    /** Receives Android ACTION_SEND text and forwards it to LedgerFlow's
     * transaction import center. The payload is escaped through JSON-style
     * quoting so arbitrary SMS/payment text cannot break the injected script. */
    private void deliverSharedContent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String type = intent.getType();
        if (type == null) return;
        if (type.startsWith("text/")) {
            CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (shared == null || shared.length() == 0) return;
            String escaped = org.json.JSONObject.quote(shared.toString());
            startupHandler.postDelayed(() -> sendToWeb("{text:" + escaped + "}"), 800L);
            return;
        }
        if ("application/pdf".equalsIgnoreCase(type) || type.startsWith("image/")) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri == null) return;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) return;
                byte[] bytes = in.readAllBytes();
                if (bytes.length > 15 * 1024 * 1024) { return; }
                String encoded = Base64.encodeToString(bytes, Base64.NO_WRAP);
                String name = uri.getLastPathSegment();
                String payload = type.startsWith("image/") ? "{imageBase64:" + org.json.JSONObject.quote(encoded) + ",mimeType:" + org.json.JSONObject.quote(type) + ",name:" + org.json.JSONObject.quote(name == null ? "shared-receipt" : name) + "}" : "{pdfBase64:" + org.json.JSONObject.quote(encoded) + ",name:" + org.json.JSONObject.quote(name == null ? "shared-statement.pdf" : name) + "}";
                startupHandler.postDelayed(() -> sendToWeb(payload), 800L);
            } catch (Exception ignored) { }
        }
    }


    private void sendToWeb(String detail) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript(
            "(function(){var d=" + detail + ";window.dispatchEvent(new CustomEvent('ledgerflow-share',{detail:d}));})()", null);
    }

    @Override
    public void onDestroy() {
        startupHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
