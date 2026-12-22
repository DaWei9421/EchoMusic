package com.music.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsetsController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final int REQ_AUDIO_PERMISSION = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;
    private WebView web;
    private ValueCallback<Uri[]> fileChooserCallback;
    private boolean darkTheme = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        web.setBackgroundColor(0xFF1C1C24);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);

        // 支持页面里的 <input type="file">（导入自定义音源脚本时选择 .js 文件）
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) {
                    try { fileChooserCallback.onReceiveValue(null); } catch (Exception e) { /* ignore */ }
                }
                fileChooserCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    startActivityForResult(Intent.createChooser(intent, "选择音源脚本"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    fileChooserCallback = null;
                    return false;
                }
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }
        });
        WebView.setWebContentsDebuggingEnabled(true);

        web.addJavascriptInterface(new EchoBridge(this, web), "EchoNative");
        setContentView(web);
        web.loadUrl("file:///android_asset/www/index.html");
        requestAudioPermission();
        applyStatusBarStyle(false);
    }

    private void requestAudioPermission() {
        String perm = Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_AUDIO
                : Manifest.permission.READ_EXTERNAL_STORAGE;
        java.util.List<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) need.add(perm);
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!need.isEmpty()) {
            requestPermissions(need.toArray(new String[0]), REQ_AUDIO_PERMISSION);
        }
    }

    /** 根据页面浅色/深色主题切换状态栏、导航栏图标明暗（避免浅色背景上白图标看不清） */
    public void applyStatusBarStyle(final boolean dark) {
        darkTheme = dark;
        runOnUiThread(() -> {
            try {
                int barColor = dark ? 0xFF101012 : 0xFFF6F7F9;
                getWindow().setStatusBarColor(barColor);
                getWindow().setNavigationBarColor(barColor);
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController c = getWindow().getInsetsController();
                    if (c != null) {
                        int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                        c.setSystemBarsAppearance(dark ? 0 : mask, mask);
                    }
                } else {
                    View decor = getWindow().getDecorView();
                    int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    int flags = decor.getSystemUiVisibility();
                    flags = dark ? (flags & ~light) : (flags | light);
                    decor.setSystemUiVisibility(flags);
                }
            } catch (Throwable t) { /* ignore */ }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE_CHOOSER) return;
        ValueCallback<Uri[]> cb = fileChooserCallback;
        fileChooserCallback = null;
        if (cb == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            result = new Uri[]{data.getData()};
        }
        cb.onReceiveValue(result);
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        // 先让页面收起浮层（歌词页/弹窗/队列/菜单），未处理时退到后台而不退出播放
        web.evaluateJavascript(
                "(function(){try{return window.__echoMobileBack?String(!!window.__echoMobileBack()):'false'}catch(e){return 'false'}})()",
                value -> {
                    boolean handled = "true".equals(value) || "\"true\"".equals(value);
                    if (!handled) {
                        moveTaskToBack(true);
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (!isChangingConfigurations()) {
            PlaybackService.setBridge(null);
            PlaybackService.shutdown();
        }
        if (web != null) {
            web.removeJavascriptInterface("EchoNative");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
