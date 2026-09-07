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
    private static final long OVERLAY_EXIT_DELAY_MS = 350L;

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
                    + "return document.readyState==='complete'&&!!panel&&!panel.classList.contains('hidden')&&panel.getBoundingClientRect().height>0;"
                    + "})()",
                value -> {
                    if ("true".equals(value)) {
                        // Leave the native overlay up briefly after the dashboard is
                        // actually ready and has a measurable layout height. The native overlay
                        // remains the only splash surface until the first app frame is ready.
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
            // Remove the complete native surface in one frame. Fading only the
            // logo can briefly expose the same green background without a logo.
            startupOverlay.animate().cancel();
            startupOverlay.setAlpha(1f);
            startupOverlay.setVisibility(View.GONE);
        };

        final WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            finishOverlay.run();
            return;
        }

        // The native overlay is the only startup surface used by the Android app.
        // Keeping its logo visible until the dashboard has completed layout prevents
        // the green screen from ever appearing without the LedgerFlow logo.
        webView.evaluateJavascript(
            "(function(){"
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
