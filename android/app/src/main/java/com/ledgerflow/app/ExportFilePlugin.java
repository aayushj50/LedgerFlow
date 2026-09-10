package com.ledgerflow.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import android.util.Base64;

/**
 * Native Android export bridge for files generated inside the LedgerFlow WebView.
 * Blob/object-URL downloads are not reliable inside Android WebView, so exports
 * are written directly to the user's Downloads collection.
 */
@CapacitorPlugin(name = "LedgerFlowExport")
public class ExportFilePlugin extends Plugin {
    private WebView activePrintWebView;

    private static final String DOWNLOADS_RELATIVE_PATH = Environment.DIRECTORY_DOWNLOADS + "/LedgerFlow";

    @PluginMethod
    public void saveBase64(PluginCall call) {
        String filename = sanitizeFilename(call.getString("filename", "LedgerFlow-export.txt"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String data = call.getString("data", "");

        if (data.isEmpty()) {
            call.reject("Export data is empty.");
            return;
        }

        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            Uri uri = writeToDownloads(filename, mimeType, bytes);
            JSObject result = new JSObject();
            result.put("uri", uri.toString());
            result.put("filename", filename);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Unable to save the exported file.", error);
        }
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String html = call.getString("html", "");
        String title = call.getString("title", "LedgerFlow Report");
        if (html.isEmpty()) {
            call.reject("Report content is empty.");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                if (activePrintWebView != null) {
                    try { activePrintWebView.destroy(); } catch (Exception ignored) {}
                }
                WebView printWebView = new WebView(getContext());
                activePrintWebView = printWebView;
                printWebView.getSettings().setJavaScriptEnabled(false);
                printWebView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
                printWebView.setWebViewClient(new android.webkit.WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            PrintManager printManager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) {
                                call.reject("Android printing is unavailable.");
                                return;
                            }
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(title);
                            printManager.print(title, adapter, new PrintAttributes.Builder().build());
                            JSObject result = new JSObject();
                            result.put("opened", true);
                            call.resolve(result);
                        } catch (Exception error) {
                            call.reject("Unable to open the PDF export dialog.", error);
                        }
                    }
                });
            } catch (Exception error) {
                call.reject("Unable to prepare the PDF export.", error);
            }
        });
    }

    private Uri writeToDownloads(String filename, String mimeType, byte[] bytes) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, DOWNLOADS_RELATIVE_PATH);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IllegalStateException("Android could not create the export file.");
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("Android could not open the export file.");
                out.write(bytes);
                out.flush();
            } catch (Exception error) {
                resolver.delete(uri, null, null);
                throw error;
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri;
        }

        File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File folder = new File(downloads, "LedgerFlow");
        if (!folder.exists() && !folder.mkdirs()) {
            throw new IllegalStateException("Unable to create the LedgerFlow downloads folder.");
        }
        File file = new File(folder, filename);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
            out.flush();
        }
        return Uri.fromFile(file);
    }

    @Override
    protected void handleOnDestroy() {
        if (activePrintWebView != null) {
            try { activePrintWebView.destroy(); } catch (Exception ignored) {}
            activePrintWebView = null;
        }
        super.handleOnDestroy();
    }

    private String sanitizeFilename(String filename) {
        String safe = filename.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        return safe.isEmpty() ? "LedgerFlow-export.txt" : safe;
    }
}
