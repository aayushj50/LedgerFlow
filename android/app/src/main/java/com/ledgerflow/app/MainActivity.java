package com.ledgerflow.app;

import android.content.Intent;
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
        super.onCreate(savedInstanceState);

        startupOverlay = findViewById(R.id.native_startup_overlay);

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(STARTUP_COLOR);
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

    private void hideStartupOverlay() {
        if (startupOverlayHidden) return;
        startupOverlayHidden = true;

        final Runnable finishOverlay = () -> {
            if (startupOverlay == null) return;
            startupOverlay.animate()
                .alpha(0f)
                .setDuration(120L)
                .withEndAction(() -> {
                    startupOverlay.setVisibility(View.GONE);
                    startupOverlay.setAlpha(1f);
                })
                .start();
        };

        final WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            finishOverlay.run();
            return;
        }

        // The WebView splash must be dismissed as part of the same hand-off as
        // the native overlay. Hiding it independently can create a green screen
        // without the logo between two splash surfaces.
        webView.evaluateJavascript(
            "(function(){"
                + "var splash=document.getElementById('startup-splash');"
                + "if(splash){splash.classList.add('lf-hidden');}"
                + "document.body&&document.body.classList.remove('lf-splashing');"
                + "return true;"
                + "})()",
            value -> finishOverlay.run()
        );
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    @Override
    public void onDestroy() {
        startupHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
