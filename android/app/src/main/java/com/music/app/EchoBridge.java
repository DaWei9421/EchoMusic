package com.music.app;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Insets;
import android.graphics.Rect;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.Deflater;
import java.util.zip.DeflaterOutputStream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 渲染层 IPC 通道的安卓原生实现：对应桌面端 main.js 中的 ipcMain.handle 路由。
 * 渲染层调用 window.echoAPI.invoke(channel, data) → EchoNative.call(id, channel, dataJson)
 * → 本类处理后在主线程回调 window.__echoBridge._resolve(id, result)。
 */
public class EchoBridge {
    private static final String VERSION = BuildConfig.VERSION_NAME;
    private static final String ASSET_BASE = "file:///android_asset/www/";

    private final Activity act;
    private final WebView web;
    private final File storeFile;
    private final File coversDir;
    private final File musicDir;
    private final File audioCacheDir;
    private final Object storeLock = new Object();
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private static final int CACHE_LIMIT_DEFAULT_MB = 300;
    private static final int CACHE_LIMIT_MAX_MB = 102400;
    private final ScheduledExecutorService cacheGuard = Executors.newSingleThreadScheduledExecutor();

    private static final Set<String> AUDIO_EXT = new HashSet<>();
    static {
        for (String e : new String[]{".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".wma", ".ape", ".aiff", ".aif"}) AUDIO_EXT.add(e);
    }

    public EchoBridge(Activity act, WebView web) {
        this.act = act;
        this.web = web;
        this.storeFile = new File(act.getFilesDir(), "echo-store.json");
        File ext = act.getExternalFilesDir(Environment.DIRECTORY_MUSIC);
        this.musicDir = ext != null ? ext : new File(act.getFilesDir(), "Music");
        if (!this.musicDir.exists()) this.musicDir.mkdirs();
        this.coversDir = new File(act.getFilesDir(), "covers");
        if (!this.coversDir.exists()) this.coversDir.mkdirs();
        this.audioCacheDir = new File(act.getCacheDir(), "audio");
        if (!this.audioCacheDir.exists()) this.audioCacheDir.mkdirs();
        cleanupAudioParts(); // 启动即恢复清理上次异常退出遗留的 .part 临时文件
        PlaybackService.setBridge(this);
        // 启动时清掉上次更新留下的旧 APK（新版本已生效，旧安装包不再需要）
        cleanUpdatesDir(null);
        cacheGuard.scheduleWithFixedDelay(() -> {
            try { enforceCacheLimit(); } catch (Throwable t) { /* ignore */ }
        }, 60, 24 * 60 * 60, TimeUnit.SECONDS);
    }

    /* ------------------------------ 桥接调度 ------------------------------ */

    @JavascriptInterface
    public void call(final String id, final String channel, final String dataJson) {
        pool.execute(() -> {
            String out;
            try {
                JSONObject data = (dataJson == null || dataJson.isEmpty() || "null".equals(dataJson)) ? new JSONObject() : new JSONObject(dataJson);
                Object res = handle(channel, data);
                if (res == null) out = "null";
                else if (res instanceof String) out = JSONObject.quote((String) res);
                else if (res instanceof Boolean || res instanceof Number) out = String.valueOf(res);
                else out = res.toString();
            } catch (Throwable t) {
                JSONObject err = new JSONObject();
                try {
                    err.put("ok", false);
                    err.put("error", friendlyError(t));
                } catch (Exception e) { /* ignore */ }
                out = err.toString();
            }
            deliver(id, out);
        });
    }

    private void deliver(final String id, final String resultJson) {
        final String js = "window.__echoBridge&&window.__echoBridge._resolve(" + JSONObject.quote(id) + "," + resultJson + ")";
        web.post(() -> {
            try { web.evaluateJavascript(js, null); } catch (Exception e) { /* ignore */ }
        });
    }

    private void emit(String channel, JSONObject payload) {
        final String js = "window.__echoBridge&&window.__echoBridge._emit(" + JSONObject.quote(channel) + "," + payload.toString() + ")";
        web.post(() -> {
            try { web.evaluateJavascript(js, null); } catch (Exception e) { /* ignore */ }
        });
    }

    /** 原生通知栏 / 锁屏媒体按钮 → 渲染层 media:key 事件 */
    public void emitMediaKey(final String action) {
        if (web == null) return;
        final String js = "window.__echoBridge&&window.__echoBridge._emit('media:key'," + JSONObject.quote(action) + ")";
        web.post(() -> {
            try { web.evaluateJavascript(js, null); } catch (Exception e) { /* ignore */ }
        });
    }

    /**
     * 计算状态栏 / 导航栏与 WebView 的实际重叠量（CSS px），供前端设置安全区留白。
     * 兼容 edge-to-edge（WebView 顶到屏幕最上沿）与普通窗口（WebView 已在状态栏下方）两种模式。
     */
    private Object uiInsets() {
        final JSONObject o = ok();
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            act.runOnUiThread(() -> {
                try {
                    if (web == null || web.getHeight() <= 0) return;
                    int[] loc = new int[2];
                    web.getLocationOnScreen(loc);
                    float density = act.getResources().getDisplayMetrics().density;
                    if (density <= 0) density = 1f;
                    int screenH;
                    int statusH = 0, navH = 0;
                    if (Build.VERSION.SDK_INT >= 30) {
                        WindowManager wm = act.getWindowManager();
                        Rect bounds = wm.getCurrentWindowMetrics().getBounds();
                        screenH = bounds.height();
                        WindowInsets wi = wm.getCurrentWindowMetrics().getWindowInsets();
                        Insets sb = wi.getInsets(WindowInsets.Type.statusBars());
                        Insets nb = wi.getInsets(WindowInsets.Type.navigationBars());
                        statusH = sb.top;
                        navH = nb.bottom;
                    } else {
                        android.util.DisplayMetrics dm = act.getResources().getDisplayMetrics();
                        screenH = dm.heightPixels;
                        WindowInsets wi = act.getWindow().getDecorView().getRootWindowInsets();
                        if (wi != null) {
                            statusH = wi.getSystemWindowInsetTop();
                            navH = wi.getSystemWindowInsetBottom();
                        }
                    }
                    int webTop = loc[1];
                    int webBottom = webTop + web.getHeight();
                    int topOverlap = Math.max(0, statusH - Math.max(0, webTop));
                    int bottomGap = Math.max(0, screenH - webBottom);
                    int bottomOverlap = Math.max(0, navH - bottomGap);
                    o.put("top", Math.round(topOverlap / density));
                    o.put("bottom", Math.round(bottomOverlap / density));
                    o.put("statusBar", Math.round(statusH / density));
                    o.put("navBar", Math.round(navH / density));
                    o.put("webTop", Math.round(webTop / density));
                    o.put("screenH", Math.round(screenH / density));
                    o.put("density", density);
                } catch (Throwable t) { /* ignore */ }
                finally { latch.countDown(); }
            });
            latch.await(800, TimeUnit.MILLISECONDS);
        } catch (Throwable t) { /* ignore */ }
        return o;
    }

    /* ------------------------------ 同步能力（音源脚本的摘要 / 加解密 / 压缩） ------------------------------ */

    /**
     * 供 WebView 中的自定义音源运行时同步调用（对应桌面端 lx.utils.crypto / zip）。
     * op: hash | random | aes | rsa | zip；返回 {"ok":true,"data":"..."} 或 {"ok":false,"error":"..."}。
     */
    @JavascriptInterface
    public String syncCall(String op, String payloadJson) {
        JSONObject res = new JSONObject();
        try {
            JSONObject payload = (payloadJson == null || payloadJson.isEmpty() || "null".equals(payloadJson))
                    ? new JSONObject() : new JSONObject(payloadJson);
            String data;
            String o = op == null ? "" : op;
            switch (o) {
                case "hash": data = opHash(payload); break;
                case "random": data = b64e(opRandom(payload)); break;
                case "aes": data = opAes(payload); break;
                case "rsa": data = opRsa(payload); break;
                case "zip": data = opZip(payload); break;
                default: throw new IllegalArgumentException("不支持的同步能力：" + o);
            }
            res.put("ok", true);
            res.put("data", data);
        } catch (Throwable t) {
            try { res.put("ok", false); res.put("error", friendlyError(t)); } catch (Exception e) { /* ignore */ }
        }
        return res.toString();
    }

    private static byte[] b64d(String s) {
        if (s == null || s.isEmpty()) return new byte[0];
        return Base64.decode(s, Base64.DEFAULT);
    }

    private static String b64e(byte[] b) {
        return b == null ? "" : Base64.encodeToString(b, Base64.NO_WRAP);
    }

    private static String opHash(JSONObject p) throws Exception {
        String algo = p.optString("algo", "md5").toLowerCase(Locale.ROOT);
        String jca;
        if ("md5".equals(algo)) jca = "MD5";
        else if ("sha1".equals(algo)) jca = "SHA-1";
        else if ("sha256".equals(algo)) jca = "SHA-256";
        else if ("sha512".equals(algo)) jca = "SHA-512";
        else throw new IllegalArgumentException("不支持的摘要算法：" + algo);
        MessageDigest md = MessageDigest.getInstance(jca);
        byte[] out = md.digest(b64d(p.optString("data", "")));
        StringBuilder sb = new StringBuilder(out.length * 2);
        for (byte x : out) sb.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return sb.toString();
    }

    private static byte[] opRandom(JSONObject p) {
        int size = p.optInt("size", 8);
        if (size < 1) size = 8;
        if (size > 4096) size = 4096;
        byte[] b = new byte[size];
        new SecureRandom().nextBytes(b);
        return b;
    }

    private static String opAes(JSONObject p) throws Exception {
        boolean enc = p.optBoolean("enc", true);
        String mode = p.optString("mode", "aes-128-cbc").toLowerCase(Locale.ROOT);
        byte[] key = b64d(p.optString("key", ""));
        if (key.length != 16 && key.length != 24 && key.length != 32) throw new IllegalArgumentException("AES 密钥长度无效（需 16/24/32 字节）");
        byte[] data = b64d(p.optString("data", ""));
        byte[] iv = b64d(p.optString("iv", ""));
        SecretKeySpec ks = new SecretKeySpec(key, "AES");
        Cipher c;
        if (mode.contains("ecb")) c = Cipher.getInstance("AES/ECB/PKCS5Padding");
        else if (mode.contains("gcm")) c = Cipher.getInstance("AES/GCM/NoPadding");
        else if (mode.contains("ctr")) c = Cipher.getInstance("AES/CTR/NoPadding");
        else c = Cipher.getInstance("AES/CBC/PKCS5Padding");
        int op = enc ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE;
        String alg = c.getAlgorithm().toUpperCase(Locale.ROOT);
        if (alg.startsWith("AES/ECB")) c.init(op, ks);
        else if (alg.startsWith("AES/GCM")) c.init(op, ks, new GCMParameterSpec(128, iv));
        else c.init(op, ks, new IvParameterSpec(iv));
        return b64e(c.doFinal(data));
    }

    private static String opRsa(JSONObject p) throws Exception {
        String keyText = p.optString("key", "");
        byte[] der;
        if (keyText.contains("-----BEGIN")) {
            der = Base64.decode(keyText.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s+", ""), Base64.DEFAULT);
        } else {
            der = Base64.decode(keyText.replaceAll("\\s+", ""), Base64.DEFAULT);
        }
        PublicKey pub = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(der));
        boolean noPad = "none".equalsIgnoreCase(p.optString("padding", "pkcs1"));
        Cipher c = Cipher.getInstance(noPad ? "RSA/ECB/NoPadding" : "RSA/ECB/PKCS1Padding");
        c.init(Cipher.ENCRYPT_MODE, pub);
        return b64e(c.doFinal(b64d(p.optString("data", ""))));
    }

    private static String opZip(JSONObject p) throws Exception {
        String op = p.optString("op", "inflate").toLowerCase(Locale.ROOT);
        byte[] in = b64d(p.optString("data", ""));
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        if ("unzip".equals(op)) {
            try (GZIPInputStream is = new GZIPInputStream(new ByteArrayInputStream(in))) { copyStream(is, bos); }
        } else if ("gzip".equals(op)) {
            try (GZIPOutputStream os = new GZIPOutputStream(bos)) { os.write(in); }
        } else if ("inflate".equals(op)) {
            try {
                Inflater inf = new Inflater();
                try (InflaterInputStream is = new InflaterInputStream(new ByteArrayInputStream(in), inf)) { copyStream(is, bos); }
                finally { inf.end(); }
            } catch (IOException e) {
                // 兼容无 zlib 头的原始 deflate 数据
                bos.reset();
                Inflater inf = new Inflater(true);
                try (InflaterInputStream is = new InflaterInputStream(new ByteArrayInputStream(in), inf)) { copyStream(is, bos); }
                finally { inf.end(); }
            }
        } else if ("deflate".equals(op)) {
            Deflater def = new Deflater();
            try (DeflaterOutputStream os = new DeflaterOutputStream(bos, def)) { os.write(in); }
            finally { def.end(); }
        } else {
            throw new IllegalArgumentException("不支持的压缩操作：" + op);
        }
        return b64e(bos.toByteArray());
    }

    private static void copyStream(InputStream is, OutputStream os) throws IOException {
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
    }

    private static byte[] readAll(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        copyStream(is, bos);
        return bos.toByteArray();
    }

    static String friendlyError(Throwable t) {
        if (t == null) return "未知错误";
        if (t instanceof SocketTimeoutException) return "请求超时，请检查网络后重试";
        if (t instanceof UnknownHostException) return "网络不可用或域名无法解析，请检查网络连接";
        if (t instanceof ConnectException) return "无法连接服务器，请检查网络连接";
        String msg = t.getMessage();
        if (msg == null || msg.isEmpty()) return t.getClass().getSimpleName();
        if (msg.startsWith("HTTP ")) return "音源接口返回异常（" + msg + "），请稍后重试";
        if (msg.contains("Unable to resolve host") || msg.contains("Failed to connect")) return "网络不可用，请检查网络连接";
        return msg;
    }

    /* ------------------------------ 路由分发 ------------------------------ */

    private Object handle(String channel, JSONObject data) throws Exception {
        switch (channel) {
            case "store:load": return loadStore();
            case "store:save": return saveStore(data);
            case "secret:get": return secretGet(data.optString("key", ""));
            case "secret:set": return secretSet(data.optString("key", ""), data.optString("value", ""));
            case "secret:delete": return secretDelete(data.optString("key", ""));
            case "app:info": return appInfo();
            case "win:control":
                try { act.moveTaskToBack(true); } catch (Exception e) { /* ignore */ }
                return ok();
            case "win:isMaximized": return false;
            case "win:setMini": {
                JSONObject o = ok();
                o.put("on", false);
                return o;
            }
            case "tray:state": {
                boolean playing = data.optBoolean("playing", false);
                String title = data.optString("title", "");
                String artist = data.optString("artist", "");
                PlaybackService.update(act, playing, title, artist);
                return ok();
            }
            case "ui:insets": return uiInsets();
            case "ui:theme": {
                if (act instanceof MainActivity) {
                    ((MainActivity) act).applyStatusBarStyle(data.optBoolean("dark", false));
                }
                return ok();
            }
            case "lyricwin:toggle": return fail("安卓端暂不支持桌面悬浮歌词");
            case "lyricwin:update": return true;
            case "lyric:search": return lyricSearch(data);
            case "sources:list": return sourcesList();
            case "sources:builtin": return sourcesBuiltin();
            case "sources:http": return sourcesHttp(data);
            case "sources:health": return sourcesHealth(data);
            case "sources:search": return sourcesSearch(data);
            case "app:checkUpdate": return appCheckUpdate();
            case "app:openExternal": return appOpenExternal(data);
            case "app:downloadUpdate": return appDownloadUpdate(data);
            case "app:updateStatus": return appUpdateStatus();
            case "app:installUpdate": return appInstallUpdate(data);
            case "app:cacheInfo": return appCacheInfo();
            case "app:clearCache": return appClearCache();
            case "app:setCacheLimit": return appSetCacheLimit(data);
            case "sources:resolveUrl": return sourcesResolve(data);
            case "audio:prefetch": return audioPrefetch(data);
            case "audio:cacheLookup": return audioCacheLookup(data);
            case "audio:cacheWarm": return audioCacheWarm(data);
            case "sources:lyric": return sourcesLyric(data);
            case "sources:importFile":
            case "sources:importUrl":
            case "sources:reload":
            case "sources:setEnabled":
            case "sources:rename":
            case "sources:remove":
                return fail("自定义音源运行时未就绪，请重新打开应用后再试");
            case "recommend:realtime": return recommendRealtime(data);
            case "recommend:chart": return recommendChart(data);
            case "playlist:exportM3u": return exportM3u(data);
            case "playlist:importM3u": return fail("安卓端暂不支持导入 M3U 文件");
            case "dialog:pickFolder": return musicDir.getAbsolutePath();
            case "local:scan": return localScan(data);
            case "local:read": return localRead(data.optString("file", data.optString("path", "")));
            case "local:lyric": return localLyric(data.optString("file", data.optString("path", "")));
            case "shell:openPath":
            case "shell:showItem": {
                JSONObject o = ok();
                o.put("ok", true);
                return o;
            }
            case "download:start": return downloadStart(data);
            case "data:export": return exportData();
            case "data:import": return fail("安卓端暂不支持从备份文件恢复，请使用桌面端完成恢复");
            default: return fail("安卓端未实现的接口：" + channel);
        }
    }

    private static JSONObject ok() {
        JSONObject o = new JSONObject();
        try { o.put("ok", true); } catch (Exception e) { /* ignore */ }
        return o;
    }

    private static JSONObject fail(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("ok", false); o.put("error", msg); } catch (Exception e) { /* ignore */ }
        return o;
    }

    /* ------------------------------ 存储与信息 ------------------------------ */

    private Object loadStore() {
        synchronized (storeLock) {
            try {
                if (!storeFile.exists() || storeFile.length() == 0) return null;
                String text = new String(Files.readAllBytes(storeFile.toPath()), StandardCharsets.UTF_8);
                if (text.startsWith("\uFEFF")) text = text.substring(1);
                return new JSONObject(text);
            } catch (Exception e) {
                return null;
            }
        }
    }

    private Object saveStore(JSONObject data) {
        synchronized (storeLock) {
            try {
                File tmp = new File(storeFile.getParentFile(), storeFile.getName() + ".tmp");
                byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(bytes);
                    fos.getFD().sync();
                }
                if (!tmp.renameTo(storeFile)) {
                    try (FileOutputStream fos = new FileOutputStream(storeFile)) { fos.write(bytes); }
                    tmp.delete();
                }
                return ok();
            } catch (Exception e) {
                return fail("保存数据失败：" + friendlyError(e));
            }
        }
    }

    /* ------------------------------ 系统密钥安全存储（Android Keystore AES-GCM） ------------------------------ */

    private static final String SECURE_PREFS = "echo_secure";
    private static final String SECURE_ALIAS = "echo_secret_store_v1";

    private SecretKey secureKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(SECURE_ALIAS)) {
            java.security.Key k = ks.getKey(SECURE_ALIAS, null);
            if (k instanceof SecretKey) return (SecretKey) k;
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(SECURE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private Object secretSet(String key, String value) {
        if (key == null || key.isEmpty()) return fail("缺少密钥名称");
        try {
            SecretKey sk = secureKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, sk);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal((value == null ? "" : value).getBytes(StandardCharsets.UTF_8));
            byte[] out = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(ct, 0, out, iv.length, ct.length);
            SharedPreferences sp = act.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            boolean committed = sp.edit().putString(key, Base64.encodeToString(out, Base64.NO_WRAP)).commit();
            if (!committed) return fail("写入安全存储失败");
            return ok();
        } catch (Exception e) {
            return fail("加密保存失败：" + friendlyError(e));
        }
    }

    private Object secretGet(String key) {
        if (key == null || key.isEmpty()) return fail("缺少密钥名称");
        try {
            SharedPreferences sp = act.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            String blob = sp.getString(key, null);
            if (blob == null) {
                JSONObject o = ok();
                o.put("value", JSONObject.NULL);
                return o;
            }
            byte[] all = Base64.decode(blob, Base64.NO_WRAP);
            if (all.length < 13) return fail("安全存储数据已损坏");
            SecretKey sk = secureKey();
            byte[] iv = new byte[12];
            System.arraycopy(all, 0, iv, 0, 12);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(128, iv));
            byte[] pt = cipher.doFinal(all, 12, all.length - 12);
            JSONObject o = ok();
            o.put("value", new String(pt, StandardCharsets.UTF_8));
            return o;
        } catch (Exception e) {
            return fail("读取安全存储失败：" + friendlyError(e));
        }
    }

    private Object secretDelete(String key) {
        if (key == null || key.isEmpty()) return fail("缺少密钥名称");
        try {
            SharedPreferences sp = act.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            sp.edit().remove(key).commit();
            return ok();
        } catch (Exception e) {
            return fail("删除安全存储失败：" + friendlyError(e));
        }
    }

    private Object appInfo() {
        JSONObject o = new JSONObject();
        try {
            o.put("appTitle", "Music");
            o.put("name", "Music");
            o.put("version", VERSION);
            o.put("platform", "android");
            o.put("isPackaged", true);
            o.put("userData", act.getFilesDir().getAbsolutePath());
            o.put("coversDir", coversDir.getAbsolutePath());
            o.put("defaultDownloadDir", musicDir.getAbsolutePath());
            o.put("downloadDir", musicDir.getAbsolutePath());
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    /* ------------------------------ 音源健康检测 与 应用更新 ------------------------------ */

    private static final String RELEASE_PAGE_URL = "https://github.com/DaWei9421/EchoMusic/releases/latest";
    private static final String UPDATE_API_URL = "https://api.github.com/repos/DaWei9421/EchoMusic/releases/latest";
    private static final String RELEASES_ATOM_URL = "https://github.com/DaWei9421/EchoMusic/releases.atom";

    private static String platformDisplayName(String p) {
        if ("wy".equals(p)) return "网易云";
        if ("kw".equals(p)) return "酷我";
        if ("tx".equals(p)) return "QQ音乐";
        if ("kg".equals(p)) return "酷狗";
        if ("mg".equals(p)) return "咪咕";
        return p;
    }

    private Object sourcesHealth(JSONObject data) {
        final String kwRaw = data.optString("keyword", "").trim();
        final String keyword = kwRaw.isEmpty() ? "周杰伦" : kwRaw;
        JSONArray req = data.optJSONArray("platforms");
        final List<String> want = new ArrayList<>();
        if (req != null && req.length() > 0) {
            for (int i = 0; i < req.length(); i++) {
                String p = req.optString(i, "");
                if (!p.isEmpty()) want.add(p);
            }
        }
        if (want.isEmpty()) {
            want.add("kw"); want.add("tx"); want.add("kg"); want.add("mg"); want.add("wy");
        }
        final JSONObject[] out = new JSONObject[want.size()];
        final CountDownLatch latch = new CountDownLatch(want.size());
        ExecutorService ex = Executors.newFixedThreadPool(Math.min(5, Math.max(1, want.size())));
        for (int i = 0; i < want.size(); i++) {
            final int idx = i;
            final String p = want.get(i);
            JSONObject pending = new JSONObject();
            try {
                pending.put("platform", p);
                pending.put("name", platformDisplayName(p));
                pending.put("status", "fail");
                pending.put("ms", 15000);
                pending.put("count", 0);
                pending.put("error", "检测超时");
            } catch (Exception e) { /* ignore */ }
            out[idx] = pending;
            ex.execute(() -> {
                JSONObject item = new JSONObject();
                long t0 = System.currentTimeMillis();
                String status = "fail", error = "";
                int count = 0;
                try {
                    JSONArray list;
                    if ("wy".equals(p)) list = OnlineApi.neteaseSearch(keyword, 3, 0);
                    else if ("kw".equals(p)) list = OnlineApi.kuwoSearch(keyword, 3, 1);
                    else if ("tx".equals(p)) list = OnlineApi.qqSearch(keyword, 3, 1);
                    else if ("kg".equals(p)) list = OnlineApi.kugouSearch(keyword, 3, 1);
                    else if ("mg".equals(p)) list = OnlineApi.miguSearch(keyword, 3, 1);
                    else throw new IllegalArgumentException("不支持的平台");
                    count = list == null ? 0 : list.length();
                    if (count > 0) status = (System.currentTimeMillis() - t0) > 3000 ? "slow" : "ok";
                    else error = "无检索结果";
                } catch (Throwable t) {
                    error = friendlyError(t);
                }
                long ms = System.currentTimeMillis() - t0;
                try {
                    item.put("platform", p);
                    item.put("name", platformDisplayName(p));
                    item.put("status", status);
                    item.put("ms", ms);
                    item.put("count", count);
                    item.put("error", error);
                } catch (Exception e) { /* ignore */ }
                out[idx] = item;
                latch.countDown();
            });
        }
        try { latch.await(15, TimeUnit.SECONDS); } catch (InterruptedException ignored) { /* ignore */ }
        ex.shutdownNow();
        JSONArray items = new JSONArray();
        for (JSONObject it : out) if (it != null) items.put(it);
        JSONObject o = ok();
        try {
            o.put("items", items);
            o.put("keyword", keyword);
            o.put("checkedAt", System.currentTimeMillis());
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    private static int parseVerPart(String s) {
        try { return Integer.parseInt(s.replaceAll("[^0-9].*$", "")); } catch (Exception e) { return 0; }
    }

    private static int compareVersion(String a, String b) {
        String[] x = String.valueOf(a == null ? "" : a).replaceFirst("^[vV]", "").split("[.\\-+]");
        String[] y = String.valueOf(b == null ? "" : b).replaceFirst("^[vV]", "").split("[.\\-+]");
        int n = Math.max(x.length, y.length);
        for (int i = 0; i < n; i++) {
            int xv = i < x.length ? parseVerPart(x[i]) : 0;
            int yv = i < y.length ? parseVerPart(y[i]) : 0;
            if (xv != yv) return xv > yv ? 1 : -1;
        }
        return 0;
    }

    private static String httpGetText(String urlStr, String accept, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(urlStr);
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", accept);
            conn.setRequestProperty("User-Agent", "EchoMusic");
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("GitHub 返回 HTTP " + code);
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String decodeHtmlEntities(String s) {
        return String.valueOf(s == null ? "" : s)
            .replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
            .replace("&#39;", "'").replace("&apos;", "'").replace("&amp;", "&");
    }

    private static String atomTagBlock(String xml, String tag) {
        Matcher m = Pattern.compile("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">", Pattern.CASE_INSENSITIVE).matcher(xml);
        return m.find() ? m.group(1) : "";
    }

    private static String parseLatestAtom(String xml) throws Exception {
        String entry = atomTagBlock(xml, "entry");
        if (entry.isEmpty()) throw new IOException("无法解析 GitHub Releases 信息");
        String tag = decodeHtmlEntities(atomTagBlock(entry, "title")).trim();
        if (tag.isEmpty()) throw new IOException("无法解析 GitHub 版本号");
        Matcher lm = Pattern.compile("<link[^>]*href=\"([^\"]+)\"", Pattern.CASE_INSENSITIVE).matcher(entry);
        String link = lm.find() ? decodeHtmlEntities(lm.group(1)).trim() : "";
        String updated = atomTagBlock(entry, "updated").trim();
        String content = decodeHtmlEntities(atomTagBlock(entry, "content"))
            .replaceAll("(?i)</(p|li|h[1-6])>", "\n")
            .replaceAll("(?i)<br\\s*/?>", "\n")
            .replaceAll("<[^>]+>", "")
            .replaceAll("\\n{3,}", "\n\n")
            .trim();
        if (content.length() > 1200) content = content.substring(0, 1200);
        String latest = tag.replaceFirst("^[vV]", "");
        String latestTag = (tag.startsWith("v") || tag.startsWith("V")) ? tag : ("v" + latest);
        String assetName = "Music-v" + latest + "-android.apk";
        String downloadUrl = "https://github.com/DaWei9421/EchoMusic/releases/download/" + latestTag + "/" + assetName;
        String htmlUrl = link.isEmpty() ? ("https://github.com/DaWei9421/EchoMusic/releases/tag/" + latestTag) : link;
        JSONObject o = new JSONObject();
        o.put("ok", true);
        o.put("current", VERSION);
        o.put("latest", latest);
        o.put("hasUpdate", compareVersion(latest, VERSION) > 0);
        o.put("htmlUrl", htmlUrl);
        o.put("downloadUrl", downloadUrl);
        o.put("assetName", assetName);
        o.put("notes", content);
        o.put("publishedAt", updated);
        o.put("via", "atom");
        return o.toString();
    }

    private Object appCheckUpdate() {
        String current = VERSION;
        JSONObject o = new JSONObject();
        String apiError = "";
        try {
            String text = httpGetText(UPDATE_API_URL, "application/vnd.github+json", 8000, 12000);
            JSONObject data = new JSONObject(text);
            String tag = data.optString("tag_name", data.optString("name", "")).trim();
            String latest = tag.replaceFirst("^[vV]", "");
            if (latest.isEmpty()) latest = current;
            JSONArray assets = data.optJSONArray("assets");
            String assetName = "";
            String downloadUrl = "";
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.optJSONObject(i);
                    if (a == null) continue;
                    String nm = a.optString("name", "");
                    if (nm.toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        assetName = nm;
                        downloadUrl = a.optString("browser_download_url", "");
                        break;
                    }
                }
            }
            String htmlUrl = data.optString("html_url", RELEASE_PAGE_URL);
            if (downloadUrl.isEmpty()) downloadUrl = htmlUrl;
            String notes = data.optString("body", "");
            if (notes.length() > 1200) notes = notes.substring(0, 1200);
            o.put("ok", true);
            o.put("current", current);
            o.put("latest", latest);
            o.put("hasUpdate", compareVersion(latest, current) > 0);
            o.put("htmlUrl", htmlUrl);
            o.put("downloadUrl", downloadUrl);
            o.put("assetName", assetName);
            o.put("notes", notes);
            o.put("publishedAt", data.optString("published_at", ""));
            return o;
        } catch (Throwable t) {
            apiError = t.getMessage() == null ? "网络不可用" : t.getMessage();
        }
        // GitHub API 未登录限流 60 次/小时，共享 IP 容易返回 403；回退到不限额的 Releases Atom 源
        try {
            String xml = httpGetText(RELEASES_ATOM_URL, "application/atom+xml,text/html;q=0.9,*/*;q=0.8", 8000, 14000);
            return new JSONObject(parseLatestAtom(xml));
        } catch (Throwable t) {
            String atomError = t.getMessage() == null ? "网络不可用" : t.getMessage();
            try {
                String msg = apiError.contains("403")
                    ? "GitHub 接口访问受限（403），备用通道也失败：" + atomError
                    : "获取更新失败：" + apiError + "；备用通道：" + atomError;
                o = fail(msg);
                o.put("current", current);
                o.put("htmlUrl", RELEASE_PAGE_URL);
                o.put("downloadUrl", RELEASE_PAGE_URL);
            } catch (Exception e) { /* ignore */ }
            return o;
        }
    }

    private Object appOpenExternal(JSONObject data) {
        String url = data.optString("url", "");
        if (url.isEmpty()) return fail("缺少链接地址");
        if (!(url.startsWith("http://") || url.startsWith("https://"))) return fail("仅支持打开 http/https 链接");
        try {
            final Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            act.runOnUiThread(() -> {
                try { act.startActivity(intent); } catch (Throwable t) { /* ignore */ }
            });
            return ok();
        } catch (Throwable t) {
            return fail(friendlyError(t));
        }
    }

    /* ------------------------------ 缓存占用与上限 ------------------------------ */

    private static long dirSizeBytes(File f) {
        long sum = 0;
        if (f == null) return 0;
        try {
            if (f.isDirectory()) {
                File[] list = f.listFiles();
                if (list != null) for (File c : list) sum += dirSizeBytes(c);
            } else {
                sum += f.length();
            }
        } catch (Throwable t) { /* ignore */ }
        return sum;
    }

    private File webViewCacheDir() { return new File(act.getCacheDir(), "WebView"); }
    private File updateCacheDir() { return new File(act.getCacheDir(), "updates"); }

    private long cacheUsageBytes() {
        return dirSizeBytes(webViewCacheDir()) + dirSizeBytes(updateCacheDir()) + dirSizeBytes(audioCacheDir);
    }

    private int readCacheLimitMB() {
        try {
            int v = act.getSharedPreferences("echo_cache", Activity.MODE_PRIVATE).getInt("limitMB", CACHE_LIMIT_DEFAULT_MB);
            return Math.max(0, v);
        } catch (Throwable t) { return CACHE_LIMIT_DEFAULT_MB; }
    }

    private void writeCacheLimitMB(int mb) {
        try {
            act.getSharedPreferences("echo_cache", Activity.MODE_PRIVATE).edit().putInt("limitMB", mb).apply();
        } catch (Throwable t) { /* ignore */ }
    }

    private boolean isUpdateDownloading() {
        synchronized (updateLock) { return "downloading".equals(updateState); }
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        try {
            if (f.isDirectory()) {
                File[] list = f.listFiles();
                if (list != null) for (File c : list) deleteRecursive(c);
            }
            f.delete();
        } catch (Throwable t) { /* ignore */ }
    }

    private void cleanUpdatesDir(File keep) {
        try {
            File dir = updateCacheDir();
            if (!dir.exists()) return;
            File[] list = dir.listFiles();
            if (list == null) return;
            String keepPath = keep == null ? "" : keep.getAbsolutePath();
            for (File f : list) {
                if (f == null) continue;
                if (!keepPath.isEmpty() && keepPath.equals(f.getAbsolutePath())) continue;
                deleteRecursive(f);
            }
        } catch (Throwable t) { /* ignore */ }
    }

    private void clearWebViewHttpCache() {
        try {
            final CountDownLatch latch = new CountDownLatch(1);
            act.runOnUiThread(() -> {
                try { if (web != null) web.clearCache(true); } catch (Throwable t) { /* ignore */ } finally { latch.countDown(); }
            });
            latch.await(3, TimeUnit.SECONDS);
        } catch (Throwable t) { /* ignore */ }
        for (String sub : new String[]{"Default/HTTP Cache", "Default/Code Cache"}) {
            try {
                File dir = new File(webViewCacheDir(), sub);
                File[] list = dir.exists() ? dir.listFiles() : null;
                if (list != null) for (File f : list) deleteRecursive(f);
            } catch (Throwable t) { /* ignore */ }
        }
    }

    private JSONObject appCacheInfo() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("bytes", cacheUsageBytes());
            o.put("limitMB", readCacheLimitMB());
            o.put("defaultLimitMB", CACHE_LIMIT_DEFAULT_MB);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    private File pendingInstaller() {
        synchronized (updateLock) {
            if ("done".equals(updateState) && updatePath != null && !updatePath.isEmpty()) return new File(updatePath);
        }
        return null;
    }

    private long wipeCache() {
        long before = cacheUsageBytes();
        clearWebViewHttpCache();
        cleanUpdatesDir(pendingInstaller());
        audioCacheClear();
        return Math.max(0, before - cacheUsageBytes());
    }

    private Object appClearCache() {
        if (isUpdateDownloading()) return fail("正在下载更新包，暂不能清理缓存");
        long freed = wipeCache();
        JSONObject o = appCacheInfo();
        try {
            o.put("freed", freed);
            o.put("cleared", true);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    private Object appSetCacheLimit(JSONObject data) {
        int mb = data.optInt("limitMB", CACHE_LIMIT_DEFAULT_MB);
        if (mb < 0) mb = 0;
        if (mb > CACHE_LIMIT_MAX_MB) mb = CACHE_LIMIT_MAX_MB;
        writeCacheLimitMB(mb);
        long freed = 0;
        boolean cleared = false;
        try {
            if (mb > 0 && cacheUsageBytes() > mb * 1048576L && !isUpdateDownloading()) {
                freed = wipeCache();
                cleared = freed > 0;
            }
        } catch (Throwable t) { /* ignore */ }
        JSONObject o = appCacheInfo();
        try {
            o.put("freed", freed);
            o.put("cleared", cleared);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    private void enforceCacheLimit() {
        int limit = readCacheLimitMB();
        if (limit <= 0) return;
        if (cacheUsageBytes() <= limit * 1048576L) return;
        if (isUpdateDownloading()) return;
        wipeCache();
    }

    /* ------------------------------ 应用内更新下载与安装 ------------------------------ */

    private final Object updateLock = new Object();
    private String updateState = "idle";
    private int updatePercent = 0;
    private long updateReceived = 0;
    private long updateTotal = 0;
    private long updateSize = 0;
    private String updateName = "";
    private String updateVersion = "";
    private String updatePath = "";
    private String updateError = "";

    private JSONObject updateSnapshot() {
        JSONObject o = new JSONObject();
        synchronized (updateLock) {
            try {
                o.put("ok", true);
                o.put("state", updateState);
                o.put("percent", updatePercent);
                o.put("received", updateReceived);
                o.put("total", updateTotal);
                o.put("size", updateSize);
                o.put("name", updateName);
                o.put("version", updateVersion);
                o.put("path", updatePath);
                o.put("file", updatePath);
                if (updateError != null && !updateError.isEmpty()) o.put("error", updateError);
            } catch (Exception e) { /* ignore */ }
        }
        return o;
    }

    private static String sanitizeApkName(String raw, String version) {
        String base = raw == null ? "" : raw.trim();
        int cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (cut >= 0) base = base.substring(cut + 1);
        base = base.replaceAll("[^A-Za-z0-9._-]", "_").replaceAll("^[.]+", "");
        if (base.isEmpty()) {
            String v = version == null ? "" : version.trim().replaceAll("[^A-Za-z0-9._-]", "_");
            base = "Music-v" + (v.isEmpty() ? "update" : v) + "-android.apk";
        }
        if (!base.toLowerCase(Locale.ROOT).endsWith(".apk")) base = base + ".apk";
        return base;
    }

    private Object appUpdateStatus() {
        return updateSnapshot();
    }

    private Object appDownloadUpdate(JSONObject data) {
        String url = data.optString("url", "").trim();
        if (!(url.startsWith("http://") || url.startsWith("https://"))) return fail("仅支持 http/https 更新地址");
        synchronized (updateLock) {
            if ("downloading".equals(updateState)) {
                JSONObject o = fail("已有更新包正在下载，请稍候");
                try { o.put("busy", true); } catch (Exception e) { /* ignore */ }
                return o;
            }
        }
        String version = data.optString("version", "").trim();
        String name = sanitizeApkName(data.optString("assetName", data.optString("name", "")), version);
        File dir = new File(act.getCacheDir(), "updates");
        if (!dir.exists()) dir.mkdirs();
        final File file = new File(dir, name);
        try { if (file.exists()) file.delete(); } catch (Exception e) { /* ignore */ }
        final String downloadUrl = url;
        synchronized (updateLock) {
            updateState = "downloading";
            updatePercent = 0;
            updateReceived = 0;
            updateTotal = 0;
            updateSize = 0;
            updateName = name;
            updateVersion = version;
            updatePath = file.getAbsolutePath();
            updateError = "";
        }
        emit("update:progress", updateSnapshot());
        Thread th = new Thread(() -> runUpdateDownload(downloadUrl, file, version, name), "echo-update-download");
        th.setDaemon(true);
        th.start();
        try {
            JSONObject o = ok();
            o.put("started", true);
            o.put("name", name);
            o.put("path", file.getAbsolutePath());
            return o;
        } catch (Exception e) {
            return fail(friendlyError(e));
        }
    }

    private String friendlyUpdateError(Throwable t) {
        if (t instanceof SocketTimeoutException) return "下载超时，请检查网络后重试";
        if (t instanceof UnknownHostException || t instanceof ConnectException) return "网络不可用，请检查网络后重试";
        String msg = t.getMessage();
        return (msg == null || msg.isEmpty()) ? "下载失败，请重试" : msg;
    }

    private void cleanupOldUpdateFiles(File keep) {
        try {
            File dir = keep.getParentFile();
            if (dir == null) return;
            File[] list = dir.listFiles();
            if (list == null) return;
            for (File f : list) {
                if (f == null || !f.isFile()) continue;
                if (f.getAbsolutePath().equals(keep.getAbsolutePath())) continue;
                try { f.delete(); } catch (Exception e) { /* ignore */ }
            }
        } catch (Exception e) { /* ignore */ }
    }

    private HttpURLConnection openUpdateConnection(String rawUrl) throws IOException {
        String current = rawUrl;
        for (int i = 0; i < 6; i++) {
            URL u = new URL(current);
            String proto = u.getProtocol();
            if (!("http".equals(proto) || "https".equals(proto))) throw new IOException("不支持的下载协议");
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "EchoMusic-Android");
            c.setRequestProperty("Accept", "application/octet-stream,*/*");
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                try { c.disconnect(); } catch (Exception e) { /* ignore */ }
                if (loc == null || loc.isEmpty()) throw new IOException("下载地址重定向无效");
                current = new URL(u, loc).toString();
                continue;
            }
            if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL) {
                try { c.disconnect(); } catch (Exception e) { /* ignore */ }
                throw new IOException("下载失败，HTTP " + code);
            }
            return c;
        }
        throw new IOException("下载地址重定向次数过多");
    }

    private void runUpdateDownload(String url, File file, String version, String name) {
        File tmp = new File(file.getAbsolutePath() + ".part");
        HttpURLConnection conn = null;
        InputStream in = null;
        FileOutputStream out = null;
        try {
            conn = openUpdateConnection(url);
            long total = conn.getContentLengthLong();
            in = conn.getInputStream();
            out = new FileOutputStream(tmp);
            byte[] buf = new byte[65536];
            long received = 0;
            long lastEmit = 0;
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                received += n;
                int pct = total > 0 ? (int) Math.min(99, received * 100 / total) : 0;
                synchronized (updateLock) {
                    updateReceived = received;
                    updateTotal = total;
                    updatePercent = pct;
                }
                long now = System.currentTimeMillis();
                if (now - lastEmit >= 220) {
                    lastEmit = now;
                    emit("update:progress", updateSnapshot());
                }
            }
            out.flush();
            try { out.getFD().sync(); } catch (Exception e) { /* ignore */ }
            out.close();
            out = null;
            in.close();
            in = null;
            if (tmp.length() < 100 * 1024) throw new IOException("安装包不完整，请重试");
            if (file.exists()) file.delete();
            if (!tmp.renameTo(file)) throw new IOException("保存安装包失败");
            synchronized (updateLock) {
                updateState = "done";
                updatePercent = 100;
                updateReceived = file.length();
                updateTotal = file.length();
                updateSize = file.length();
                updateName = file.getName();
                updateVersion = version;
                updatePath = file.getAbsolutePath();
                updateError = "";
            }
            cleanupOldUpdateFiles(file);
            emit("update:progress", updateSnapshot());
        } catch (Throwable t) {
            try { if (out != null) out.close(); } catch (Exception e) { /* ignore */ }
            try { if (tmp.exists()) tmp.delete(); } catch (Exception e) { /* ignore */ }
            synchronized (updateLock) {
                updateState = "error";
                updatePercent = 0;
                updateReceived = 0;
                updateTotal = 0;
                updateSize = 0;
                updateName = name;
                updateVersion = version;
                updatePath = file.getAbsolutePath();
                updateError = friendlyUpdateError(t);
            }
            emit("update:progress", updateSnapshot());
        } finally {
            try { if (in != null) in.close(); } catch (Exception e) { /* ignore */ }
            try { if (out != null) out.close(); } catch (Exception e) { /* ignore */ }
            if (conn != null) try { conn.disconnect(); } catch (Exception e) { /* ignore */ }
        }
    }

    private void startActivitySync(final Intent intent) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            act.startActivity(intent);
            return;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final Throwable[] err = new Throwable[1];
        act.runOnUiThread(() -> {
            try { act.startActivity(intent); }
            catch (Throwable t) { err[0] = t; }
            finally { latch.countDown(); }
        });
        if (!latch.await(6, TimeUnit.SECONDS)) throw new IOException("打开系统界面超时");
        if (err[0] != null) {
            if (err[0] instanceof Exception) throw (Exception) err[0];
            throw new IOException(err[0].getMessage() == null ? "打开系统界面失败" : err[0].getMessage());
        }
    }

    private Object appInstallUpdate(JSONObject data) {
        String name = data.optString("name", "").trim();
        String rawPath = data.optString("path", data.optString("file", "")).trim();
        if (name.isEmpty() && !rawPath.isEmpty()) {
            try { name = new File(rawPath).getName(); } catch (Exception e) { name = ""; }
        }
        name = sanitizeApkName(name, "");
        if (name.isEmpty()) return fail("缺少安装包名称，请重新下载");
        File dir = new File(act.getCacheDir(), "updates");
        File apk = new File(dir, name);
        try {
            String canonicalDir = dir.getCanonicalPath() + File.separator;
            if (!apk.getCanonicalPath().startsWith(canonicalDir)) return fail("安装包路径无效");
        } catch (Exception e) {
            return fail("安装包路径无效");
        }
        if (!apk.isFile() || apk.length() <= 0) return fail("安装包不存在，请重新下载");
        if (!act.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.getPackageName()));
                perm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivitySync(perm);
            } catch (Throwable t) {
                return fail("请在系统设置中允许本应用安装未知应用：" + friendlyError(t));
            }
            JSONObject o = fail("请先允许本应用安装未知应用，返回后再次点击「立即安装」");
            try { o.put("needPermission", true); } catch (Exception e) { /* ignore */ }
            return o;
        }
        try {
            Uri uri = Uri.parse("content://" + UpdateFileProvider.AUTHORITY + "/" + Uri.encode(apk.getName()));
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivitySync(intent);
            return ok();
        } catch (Throwable t) {
            return fail("无法启动系统安装器：" + friendlyError(t));
        }
    }

    /* ------------------------------ 内置示例源 + 音源列表 ------------------------------ */

    private static final String[][] DEMO_TRACKS = {
            {"night-radio", "凌晨三点的城市", "深夜电台", "回声·夜间频道", "59343", "#3a1d5c"},
            {"paper-plane", "纸飞机飞过夏天", "林间雾", "夏日备忘录", "56540", "#39a0ed"},
            {"tide-letter", "潮汐来信", "海岸线计划", "写给海的第七封信", "55533", "#1e7f8f"},
            {"rain-lamp", "雨夜便利店", "回声音乐人", "城市慢速带", "59042", "#2c3550"},
    };

    private static final Map<String, String> DEMO_LYRICS = new HashMap<>();
    static {
        DEMO_LYRICS.put("night-radio", "[00:00.50]凌晨三点的城市\n[00:04.20]路灯把影子拉得很长\n[00:08.40]便利店的灯还亮着\n[00:12.60]像一封没寄出的信\n[00:17.00]我数着窗外的车声\n[00:21.20]每一辆都开往别处\n[00:25.60]电台里有人在说晚安\n[00:29.80]可我还醒在这座城\n[00:34.20]凌晨三点 城市醒着\n[00:38.60]霓虹是它浅浅的呼吸\n[00:43.00]我把心事调成静音\n[00:47.20]等天亮 等一场好梦\n[00:51.60]晚安 未眠的人\n[00:55.20]晚安 这座城市");
        DEMO_LYRICS.put("paper-plane", "[00:00.50]折一架纸飞机\n[00:04.00]写下整个夏天的名字\n[00:08.20]风从操场的尽头吹来\n[00:12.40]把它带向更高的云\n[00:16.80]纸飞机飞过夏天\n[00:21.00]飞过蝉鸣和汽水味的风\n[00:25.40]我们追着它跑过操场\n[00:29.60]跑过还没说出口的再见\n[00:34.00]阳光落在课桌的边角\n[00:38.20]粉笔灰慢慢落下\n[00:42.60]纸飞机飞过夏天\n[00:46.80]把年少轻轻放在风里\n[00:51.20]等多年以后 再想起\n[00:54.50]那个追着风的自己");
        DEMO_LYRICS.put("tide-letter", "[00:00.50]潮汐来信\n[00:04.40]写在没有地址的信笺\n[00:08.80]海浪一行一行地读\n[00:13.20]又一行一行地藏起\n[00:17.80]我把思念折成小船\n[00:22.20]放进月色铺成的海\n[00:26.60]它漂过很远的灯塔\n[00:31.00]漂向你说过的那片岸\n[00:35.60]潮来的时候 我想你\n[00:40.00]潮退的时候 我等你\n[00:44.40]这封没有落款的信\n[00:48.80]海会替我轻轻递给你\n[00:53.20]听 那是海的回声");
        DEMO_LYRICS.put("rain-lamp", "[00:00.50]雨下了一整夜\n[00:04.20]把街道洗成一面镜子\n[00:08.60]便利店的屋檐下\n[00:12.80]站着几个等雨停的人\n[00:17.20]关东煮冒着白色的气\n[00:21.40]收音机放着旧歌\n[00:25.80]玻璃窗上的雨滴\n[00:30.00]一颗一颗 慢慢滑落\n[00:34.40]雨夜便利店 亮着暖色的灯\n[00:38.80]收留所有晚归的灵魂\n[00:43.20]买一杯热咖啡 听雨声\n[00:47.40]等这场雨 慢慢停\n[00:51.80]等明天 慢慢来\n[00:55.40]晚安 雨夜");
    }

    private JSONObject demoTrack(String[] d) throws Exception {
        JSONObject t = new JSONObject();
        String id = d[0];
        t.put("key", "demo:" + id);
        t.put("source", "demo");
        t.put("id", id);
        t.put("name", d[1]);
        t.put("artist", d[2]);
        t.put("album", d[3]);
        t.put("duration", Long.parseLong(d[4]));
        t.put("cover", ASSET_BASE + "demo/covers/" + id + ".svg");
        t.put("url", ASSET_BASE + "demo/music/" + id + ".mp3");
        t.put("color", d[5]);
        JSONObject info = new JSONObject();
        info.put("songmid", id);
        info.put("id", id);
        info.put("source", "demo");
        info.put("name", d[1]);
        info.put("singer", d[2]);
        info.put("albumName", d[3]);
        info.put("duration", Long.parseLong(d[4]));
        info.put("img", ASSET_BASE + "demo/covers/" + id + ".svg");
        t.put("info", info);
        return t;
    }

    private JSONArray demoSongs(String keyword) throws Exception {
        String kw = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        JSONArray arr = new JSONArray();
        for (String[] d : DEMO_TRACKS) {
            if (!kw.isEmpty() && !d[1].toLowerCase(Locale.ROOT).contains(kw) && !d[2].toLowerCase(Locale.ROOT).contains(kw) && !d[3].toLowerCase(Locale.ROOT).contains(kw)) continue;
            arr.put(demoTrack(d));
        }
        return arr;
    }

    /* ------------------------------ 自定义音源：内置脚本 / HTTP 代理 ------------------------------ */

    private String readAssetText(String assetPath) {
        try (InputStream is = act.getAssets().open(assetPath)) {
            String s = new String(readAll(is), StandardCharsets.UTF_8);
            if (s.startsWith("\uFEFF")) s = s.substring(1);
            return s;
        } catch (Exception e) {
            return "";
        }
    }

    // 内置音源顺序与桌面端 main.js 保持一致（同时是默认回退顺序）
    private static final String[] BUILTIN_SOURCE_IDS = {
        "fish_music", "sanyuan_v999", "molan_v240", "xinghai_v3223", "huibi_agg", "jiexiang_v230",
        "xingchen_v110", "qixian_dev112", "yezi_qingming", "kulao_v310", "dujia_v9", "anni_v7", "hyw_music", "hw_midautumn"
    };

    private Object sourcesBuiltin() {
        JSONArray list = new JSONArray();
        try {
            for (String id : BUILTIN_SOURCE_IDS) {
                String code = readAssetText("www/sources/" + id + ".js");
                if (code == null || code.isEmpty()) continue;
                JSONObject s = new JSONObject();
                s.put("id", id);
                s.put("name", id);
                s.put("origin", "builtin");
                if ("fish_music".equals(id)) s.put("subscriptionUrl", "https://m-api.ceseet.me/script");
                s.put("code", code);
                list.put(s);
            }
            JSONObject o = ok();
            o.put("list", list);
            return o;
        } catch (Exception e) {
            JSONObject o = fail(friendlyError(e));
            try { o.put("list", list); } catch (Exception ex) { /* ignore */ }
            return o;
        }
    }

    private static byte[] decompressHttp(byte[] raw, String enc) {
        if (enc == null || enc.isEmpty() || raw.length == 0) return raw;
        try {
            if (enc.contains("gzip")) {
                try (GZIPInputStream is = new GZIPInputStream(new ByteArrayInputStream(raw))) { return readAll(is); }
            }
            if (enc.contains("deflate")) {
                try {
                    Inflater inf = new Inflater();
                    try (InflaterInputStream is = new InflaterInputStream(new ByteArrayInputStream(raw), inf)) { return readAll(is); }
                    finally { inf.end(); }
                } catch (IOException e) {
                    Inflater inf = new Inflater(true);
                    try (InflaterInputStream is = new InflaterInputStream(new ByteArrayInputStream(raw), inf)) { return readAll(is); }
                    finally { inf.end(); }
                }
            }
        } catch (Exception e) { /* 解压失败时返回原始数据 */ }
        return raw;
    }

    /**
     * 自定义音源脚本的 lx.request 代理：绕过 WebView CORS，支持重定向、gzip/deflate 解压与二进制请求体。
     * 入参 {url, method, headers, body, bodyBinary, timeout}；
     * 返回 {ok, status, statusMessage, headers, contentType, bodyBase64}（任意 HTTP 状态均视为成功返回）。
     */
    private Object sourcesHttp(JSONObject data) {
        String url = data.optString("url", "").trim();
        if (url.isEmpty()) return fail("请求地址为空");
        String method = data.optString("method", "GET").trim().toUpperCase(Locale.ROOT);
        if (method.isEmpty()) method = "GET";
        int timeout = data.optInt("timeout", 15000);
        if (timeout < 3000) timeout = 3000;
        if (timeout > 60000) timeout = 60000;
        JSONObject headers = data.optJSONObject("headers");
        String bodyText = data.optString("body", "");
        boolean bodyBinary = data.optBoolean("bodyBinary", false);
        byte[] body = null;
        if (bodyText != null && !bodyText.isEmpty()) {
            try {
                body = bodyBinary ? Base64.decode(bodyText, Base64.DEFAULT) : bodyText.getBytes(StandardCharsets.UTF_8);
            } catch (Exception e) {
                return fail("请求体编码无效");
            }
        }
        try {
            for (int redirects = 0; ; redirects++) {
                HttpURLConnection conn = null;
                try {
                    URL u = new URL(url);
                    String proto = u.getProtocol().toLowerCase(Locale.ROOT);
                    if (!"http".equals(proto) && !"https".equals(proto)) return fail("仅支持 http/https 请求");
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(Math.min(timeout, 15000));
                    conn.setReadTimeout(timeout);
                    conn.setUseCaches(false);
                    conn.setRequestMethod(method);
                    if (headers != null) {
                        Iterator<String> it = headers.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            if (k == null || k.isEmpty()) continue;
                            String kl = k.toLowerCase(Locale.ROOT);
                            if ("host".equals(kl) || "connection".equals(kl) || "content-length".equals(kl)
                                    || "transfer-encoding".equals(kl) || "expect".equals(kl) || "upgrade".equals(kl)) continue;
                            String v = headers.optString(k, "");
                            if (v.isEmpty()) continue;
                            try { conn.setRequestProperty(k, v); } catch (Exception e) { /* 忽略非法请求头 */ }
                        }
                    }
                    boolean wantsBody = "POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method);
                    if (body != null && !"GET".equals(method) && !"HEAD".equals(method)) {
                        conn.setDoOutput(true);
                        conn.setFixedLengthStreamingMode(body.length);
                        try (OutputStream os = conn.getOutputStream()) { os.write(body); }
                    } else if (wantsBody) {
                        conn.setDoOutput(true);
                        conn.setFixedLengthStreamingMode(0);
                        try (OutputStream os = conn.getOutputStream()) { /* 空请求体 */ }
                    }
                    int status = conn.getResponseCode();
                    String loc = conn.getHeaderField("Location");
                    if ((status == 301 || status == 302 || status == 303 || status == 307 || status == 308)
                            && loc != null && !loc.isEmpty() && redirects < 6) {
                        url = new URL(u, loc).toString();
                        if (status == 303) { method = "GET"; body = null; }
                        continue;
                    }
                    Map<String, String> respHeaders = new LinkedHashMap<>();
                    JSONArray respSetCookies = new JSONArray();
                    Map<String, List<String>> rawHeaders = conn.getHeaderFields();
                    if (rawHeaders != null) {
                        for (Map.Entry<String, List<String>> en : rawHeaders.entrySet()) {
                            if (en.getKey() == null) continue;
                            List<String> vals = en.getValue();
                            StringBuilder vb = new StringBuilder();
                            if (vals != null) {
                                for (int i = 0; i < vals.size(); i++) {
                                    if (i > 0) vb.append(", ");
                                    vb.append(vals.get(i));
                                }
                            }
                            respHeaders.put(en.getKey().toLowerCase(Locale.ROOT), vb.toString());
                            if ("set-cookie".equalsIgnoreCase(en.getKey()) && vals != null) {
                                for (String cv : vals) respSetCookies.put(cv);
                            }
                        }
                    }
                    String contentType = conn.getContentType();
                    if (contentType == null) contentType = "";
                    InputStream is = null;
                    if (status < 400) {
                        try { is = conn.getInputStream(); } catch (Exception e) { is = conn.getErrorStream(); }
                    } else {
                        is = conn.getErrorStream();
                    }
                    byte[] raw = new byte[0];
                    if (is != null) {
                        try { raw = readAll(is); } finally { try { is.close(); } catch (Exception e) { /* ignore */ } }
                    }
                    String enc = respHeaders.get("content-encoding");
                    byte[] decoded = decompressHttp(raw, enc == null ? "" : enc.toLowerCase(Locale.ROOT));
                    JSONObject o = ok();
                    o.put("status", status);
                    String msg = conn.getResponseMessage();
                    o.put("statusMessage", msg == null ? "" : msg);
                    JSONObject h = new JSONObject();
                    for (Map.Entry<String, String> en : respHeaders.entrySet()) h.put(en.getKey(), en.getValue());
                    o.put("headers", h);
                    o.put("setCookie", respSetCookies);
                    o.put("contentType", contentType);
                    o.put("bodyBase64", b64e(decoded));
                    return o;
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        } catch (Exception e) {
            return fail(friendlyError(e));
        }
    }

    private JSONArray sourcesList() throws Exception {
        JSONArray arr = new JSONArray();
        JSONObject demo = new JSONObject();
        demo.put("id", "demo");
        demo.put("name", "示例音源");
        demo.put("origin", "demo");
        demo.put("enabled", true);
        demo.put("loaded", true);
        demo.put("version", "1.0");
        demo.put("author", "Music");
        demo.put("description", "安卓端内置的离线示例歌曲（4 首原创演示曲目），无需联网即可体验播放、歌词与下载");
        JSONObject dp = new JSONObject();
        JSONObject d1 = new JSONObject();
        d1.put("name", "示例歌曲");
        d1.put("actions", new JSONArray(new String[]{"musicUrl", "search", "lyric"}));
        d1.put("qualitys", new JSONArray(new String[]{"128k"}));
        dp.put("demo", d1);
        demo.put("platforms", dp);
        arr.put(demo);

        String[][] plats = {
                {"wy", "网易云音乐", "musicUrl,search,lyric,flac"},
                {"tx", "QQ音乐", "musicUrl,search,lyric"},
                {"kw", "酷我音乐", "musicUrl,search,lyric"},
                {"kg", "酷狗音乐", "musicUrl,search,lyric"},
                {"mg", "咪咕音乐", "search,lyric"},
        };
        for (String[] p : plats) {
            JSONObject s = new JSONObject();
            s.put("id", "builtin_" + p[0]);
            s.put("name", "内置音源 · " + p[1]);
            s.put("origin", "builtin");
            s.put("enabled", true);
            s.put("loaded", true);
            s.put("version", VERSION);
            s.put("author", "Music");
            s.put("description", "安卓端内置公开检索接口（搜索 / 歌词 / 解析），无需导入脚本");
            JSONObject pl = new JSONObject();
            pl.put("name", p[1]);
            JSONArray acts = new JSONArray();
            for (String a : p[2].split(",")) {
                if ("flac".equals(a)) continue;
                acts.put(a);
            }
            pl.put("actions", acts);
            pl.put("qualitys", "wy".equals(p[0]) ? new JSONArray(new String[]{"128k", "320k", "flac"}) : new JSONArray(new String[]{"128k", "320k"}));
            JSONObject platsObj = new JSONObject();
            platsObj.put(p[0], pl);
            s.put("platforms", platsObj);
            arr.put(s);
        }
        return arr;
    }

    private Object sourcesSearch(JSONObject data) throws Exception {
        String platform = data.optString("platform", "");
        String keyword = data.optString("keyword", "");
        int limit = data.optInt("limit", 30);
        if (limit < 1) limit = 30;
        if (limit > 50) limit = 50;
        int page = Math.max(1, data.optInt("page", 1));
        JSONObject o = ok();
        if ("demo".equals(platform)) {
            JSONArray list = demoSongs(keyword);
            o.put("list", list);
            o.put("mode", keyword.trim().isEmpty() ? "all" : "search");
            return o;
        }
        String kw = keyword.trim();
        if (kw.isEmpty()) {
            o.put("list", new JSONArray());
            o.put("mode", "empty");
            return o;
        }
        JSONArray list;
        String fallback = "";
        if ("wy".equals(platform)) {
            list = OnlineApi.neteaseSearch(kw, limit, (page - 1) * limit);
            if (list == null || list.length() == 0) {
                list = OnlineApi.kuwoSearch(kw, limit, page);
                if (list != null && list.length() > 0) fallback = "kw";
            }
        }
        else if ("kw".equals(platform)) list = OnlineApi.kuwoSearch(kw, limit, page);
        else if ("tx".equals(platform)) list = OnlineApi.qqSearch(kw, limit, page);
        else if ("kg".equals(platform)) list = OnlineApi.kugouSearch(kw, limit, page);
        else if ("mg".equals(platform)) list = OnlineApi.miguSearch(kw, limit, page);
        else return fail("不支持的平台：" + platform);
        o.put("list", list);
        o.put("mode", "search");
        o.put("page", page);
        if (!fallback.isEmpty()) o.put("fallback", fallback);
        return o;
    }

    /* ------------------------------ 音频磁盘缓存 ------------------------------ */

    private static final long AUDIO_MAX_BYTES = 100L * 1024 * 1024;
    private static final int AUDIO_MAX_REDIRECTS = 5;
    private static final long AUDIO_MIN_BYTES = 4096;      // 过小文件（错误页 / 提示音）不落盘
    private static final int AUDIO_PREFIX_BYTES = 512;     // 用于嗅探 HTML/JSON 的前缀长度
    private final Map<String, Integer> audioLeases = new HashMap<>(); // 正在播放的缓存租约
    private String activeAudioLease = "";

    private void cleanupAudioParts() {
        try {
            File[] list = audioCacheDir.listFiles();
            if (list == null) return;
            for (File f : list) {
                if (f != null && f.isFile() && f.getName().endsWith(".part")) {
                    try { f.delete(); } catch (Throwable t) { /* ignore */ }
                }
            }
        } catch (Throwable t) { /* ignore */ }
    }

    private boolean isRejectedAudioContentType(String ct) {
        if (ct == null) return false;
        String s = ct.trim().toLowerCase(Locale.US);
        if (s.isEmpty()) return false;
        return s.startsWith("text/html") || s.startsWith("application/xhtml") || s.startsWith("application/json")
            || s.startsWith("text/plain") || s.startsWith("text/xml") || s.startsWith("application/xml")
            || s.startsWith("image/") || s.startsWith("font/");
    }

    private boolean looksLikeNonAudio(byte[] prefix) {
        if (prefix == null || prefix.length == 0) return true;
        int i = 0;
        if (prefix.length >= 3 && (prefix[0] & 0xFF) == 0xEF && (prefix[1] & 0xFF) == 0xBB && (prefix[2] & 0xFF) == 0xBF) i = 3;
        while (i < prefix.length && (prefix[i] == 0x20 || prefix[i] == 0x09 || prefix[i] == 0x0A || prefix[i] == 0x0D)) i++;
        if (i >= prefix.length) return true;
        int end = Math.min(prefix.length, i + 64);
        String head = new String(prefix, i, end - i, StandardCharsets.UTF_8).toLowerCase(Locale.US);
        if (head.startsWith("<!doctype") || head.startsWith("<html") || head.startsWith("<?xml")) return true;
        if (head.startsWith("<")) return true;
        if (head.charAt(0) == '{') {
            int j = 1;
            while (j < head.length() && Character.isWhitespace(head.charAt(j))) j++;
            if (j < head.length() && (head.charAt(j) == '"' || head.charAt(j) == '}')) return true;
        }
        return false;
    }

    private void noteAudioLease(String key) {
        if (key == null || key.isEmpty()) return;
        synchronized (audioLeases) {
            if (key.equals(activeAudioLease)) return;
            if (activeAudioLease != null && !activeAudioLease.isEmpty()) {
                Integer n = audioLeases.get(activeAudioLease);
                if (n != null) {
                    if (n <= 1) audioLeases.remove(activeAudioLease);
                    else audioLeases.put(activeAudioLease, n - 1);
                }
            }
            Integer cur = audioLeases.get(key);
            audioLeases.put(key, cur == null ? 1 : cur + 1);
            activeAudioLease = key;
        }
    }

    private void dropAudioLease(String key) {
        if (key == null || key.isEmpty()) return;
        synchronized (audioLeases) {
            Integer n = audioLeases.get(key);
            if (n != null) {
                if (n <= 1) audioLeases.remove(key);
                else audioLeases.put(key, n - 1);
            }
            if (key.equals(activeAudioLease)) activeAudioLease = "";
        }
    }

    private String audioCacheId(JSONObject info) {
        if (info == null) return "";
        String v = info.optString("songmid", "");
        if (!v.isEmpty()) return v;
        v = info.optString("id", "");
        if (!v.isEmpty()) return v;
        v = info.optString("hash", "");
        if (!v.isEmpty()) return v;
        return info.optString("copyrightId", "");
    }

    private String audioCacheKey(String platform, JSONObject info, String quality) {
        String q = (quality == null || quality.isEmpty()) ? "320k" : quality;
        return platform + "|" + audioCacheId(info) + "|" + q;
    }

    private String sha1Hex(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.US, "%02x", b & 0xff));
            return sb.toString();
        } catch (Throwable t) { return Integer.toHexString(s.hashCode()); }
    }

    private File audioCacheFile(String key) { return new File(audioCacheDir, sha1Hex(key) + ".audio"); }
    private File audioCacheMetaFile(String key) { return new File(audioCacheDir, sha1Hex(key) + ".json"); }

    private JSONObject audioCacheMeta(String key) {
        try {
            File f = audioCacheMetaFile(key);
            if (!f.isFile()) return new JSONObject();
            String raw = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
            return new JSONObject(raw);
        } catch (Throwable t) { return new JSONObject(); }
    }

    private File audioCacheHit(String key) {
        try {
            File f = audioCacheFile(key);
            if (!f.isFile() || f.length() <= 0) return null;
            f.setLastModified(System.currentTimeMillis()); // 命中刷新访问时间，用于 LRU 淘汰
            return f;
        } catch (Throwable t) { return null; }
    }

    private void audioCacheRemove(String key) {
        dropAudioLease(key);
        try { File f = audioCacheFile(key); if (f.exists()) f.delete(); } catch (Throwable t) { /* ignore */ }
        try { File m = audioCacheMetaFile(key); if (m.exists()) m.delete(); } catch (Throwable t) { /* ignore */ }
    }

    private void audioCacheClear() {
        synchronized (audioLeases) { audioLeases.clear(); activeAudioLease = ""; }
        try { deleteRecursive(audioCacheDir); } catch (Throwable t) { /* ignore */ }
        try { audioCacheDir.mkdirs(); } catch (Throwable t) { /* ignore */ }
    }

    private boolean isCacheableAudioUrl(String url) {
        String s = url == null ? "" : url.trim();
        if (!s.startsWith("http://") && !s.startsWith("https://")) return false;
        String lower = s.toLowerCase(Locale.US);
        return !lower.matches(".*\\.(m3u8|m3u)(\\?.*|#.*|$)");
    }

    private final Map<String, Object> audioDownloadLocks = new HashMap<>();

    private File audioCacheDownload(String url, String key, JSONObject meta) throws Exception {
        if (key == null || key.isEmpty()) throw new IOException("缺少缓存键");
        Object lock;
        synchronized (audioDownloadLocks) {
            lock = audioDownloadLocks.get(key);
            if (lock == null) { lock = new Object(); audioDownloadLocks.put(key, lock); }
        }
        synchronized (lock) {
            // 复用并发下载：同一缓存键的请求排队后直接命中已写好的文件
            File hit = audioCacheHit(key);
            if (hit != null && hit.length() > 0) return hit;
            return audioCacheDownloadLocked(url, key, meta);
        }
    }

    private File audioCacheDownloadLocked(String url, String key, JSONObject meta) throws Exception {
        if (key == null || key.isEmpty()) throw new IOException("缺少缓存键");
        if (!isCacheableAudioUrl(url)) throw new IOException("仅缓存 http(s) 音频链接");
        String current = url;
        for (int hop = 0; hop <= AUDIO_MAX_REDIRECTS; hop++) {
            URL u = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(25000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) EchoMusic");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) throw new IOException("音频下载重定向地址为空");
                current = new URL(u, loc).toString();
                continue;
            }
            if (code != 200 && code != 206) {
                conn.disconnect();
                throw new IOException("音频下载失败：HTTP " + code);
            }
            long declared = conn.getContentLengthLong();
            if (declared > AUDIO_MAX_BYTES) {
                conn.disconnect();
                throw new IOException("音频文件过大，已跳过缓存");
            }
            // 缓存准入（响应头阶段）：HTML/JSON 错误页与明显过小文件直接拒绝
            String contentType = conn.getContentType();
            if (isRejectedAudioContentType(contentType)) {
                conn.disconnect();
                throw new IOException("响应不是音频内容（Content-Type: " + (contentType == null ? "" : contentType) + "），已跳过缓存");
            }
            if (declared > 0 && declared < AUDIO_MIN_BYTES) {
                conn.disconnect();
                throw new IOException("音频文件过小，已跳过缓存");
            }
            if (!audioCacheDir.exists()) audioCacheDir.mkdirs();
            File dest = audioCacheFile(key);
            File tmp = new File(audioCacheDir, dest.getName() + "." + System.nanoTime() + ".part");
            long bytes = 0;
            InputStream in = null;
            OutputStream out = null;
            boolean success = false;
            ByteArrayOutputStream prefix = new ByteArrayOutputStream();
            try {
                in = conn.getInputStream();
                out = new FileOutputStream(tmp);
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) {
                    bytes += n;
                    if (bytes > AUDIO_MAX_BYTES) throw new IOException("音频文件过大，已跳过缓存");
                    if (prefix.size() < AUDIO_PREFIX_BYTES) {
                        int rem = AUDIO_PREFIX_BYTES - prefix.size();
                        prefix.write(buf, 0, Math.min(rem, n));
                    }
                    out.write(buf, 0, n);
                }
                out.flush();
                success = true;
            } finally {
                try { if (out != null) out.close(); } catch (Throwable t) { /* ignore */ }
                try { if (in != null) in.close(); } catch (Throwable t) { /* ignore */ }
                conn.disconnect();
                if (!success) tmp.delete();
            }
            if (bytes <= 0) { tmp.delete(); throw new IOException("音频内容为空"); }
            // 缓存准入（内容阶段）：过小文件 / HTML/JSON 错误页不落盘
            if (bytes < AUDIO_MIN_BYTES) { tmp.delete(); throw new IOException("音频文件过小（疑似错误页或提示音），已跳过缓存"); }
            if (looksLikeNonAudio(prefix.toByteArray())) { tmp.delete(); throw new IOException("响应内容不是音频（疑似 HTML/JSON 错误页），已跳过缓存"); }
            if (dest.exists()) dest.delete();
            if (!tmp.renameTo(dest)) { tmp.delete(); throw new IOException("写入音频缓存失败"); }
            try {
                JSONObject full = meta == null ? new JSONObject() : new JSONObject(meta.toString());
                full.put("bytes", bytes);
                full.put("key", key);
                full.put("cachedAt", System.currentTimeMillis());
                Files.write(audioCacheMetaFile(key).toPath(), full.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Throwable t) { /* ignore */ }
            return dest;
        }
        throw new IOException("音频下载重定向过多");
    }

    private void pruneAudioCache() {
        try {
            int limitMB = readCacheLimitMB();
            if (limitMB <= 0) return;
            long maxBytes = limitMB * 1048576L;
            File[] list = audioCacheDir.listFiles();
            if (list == null) return;
            List<File> audios = new ArrayList<>();
            long total = 0;
            for (File f : list) {
                if (f != null && f.isFile() && f.getName().endsWith(".audio")) {
                    audios.add(f);
                    total += f.length();
                }
            }
            if (total <= maxBytes) return;
            final Set<String> pinned = new HashSet<>();
            synchronized (audioLeases) {
                for (String k : audioLeases.keySet()) pinned.add(sha1Hex(k) + ".audio");
            }
            java.util.Collections.sort(audios, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (File f : audios) {
                if (total <= maxBytes) break;
                if (pinned.contains(f.getName())) continue; // 正在播放的缓存文件不参与淘汰
                long sz = f.length();
                if (f.delete()) total -= sz;
                String metaName = f.getName().replace(".audio", ".json");
                File m = new File(audioCacheDir, metaName);
                if (m.exists()) m.delete();
            }
        } catch (Throwable t) { /* ignore */ }
    }

    private void cacheAudioInBackground(final String platform, final JSONObject info, final String quality, final String url, final String sourceId, final String sourceName) {
        if (!isCacheableAudioUrl(url)) return;
        final String key = audioCacheKey(platform, info, quality);
        try {
            pool.execute(() -> {
                try {
                    JSONObject meta = new JSONObject();
                    meta.put("platform", platform);
                    meta.put("quality", quality);
                    meta.put("sourceId", sourceId == null ? "" : sourceId);
                    meta.put("sourceName", sourceName == null ? "" : sourceName);
                    audioCacheDownload(url, key, meta);
                    pruneAudioCache();
                } catch (Throwable t) { /* ignore */ }
            });
        } catch (Throwable t) { /* ignore */ }
    }

    private Object audioCacheLookup(JSONObject data) {
        JSONObject o = new JSONObject();
        try {
            String platform = data.optString("platform", "");
            String quality = data.optString("quality", "320k");
            JSONObject info = data.optJSONObject("info");
            if (info == null) info = new JSONObject();
            o.put("ok", true);
            o.put("hit", false);
            if (platform.isEmpty() || "local".equals(platform) || "demo".equals(platform)) return o;
            Set<String> excluded = new HashSet<>();
            JSONArray ex = data.optJSONArray("exclude");
            if (ex != null) for (int i = 0; i < ex.length(); i++) excluded.add(ex.optString(i, ""));
            String key = audioCacheKey(platform, info, quality);
            File hit = audioCacheHit(key);
            if (hit == null) return o;
            JSONObject meta = audioCacheMeta(key);
            String sid = meta.optString("sourceId", "");
            if (!sid.isEmpty() && excluded.contains(sid)) {
                audioCacheRemove(key); // 该音源缓存文件播放失败：删除后重新解析
                return o;
            }
            noteAudioLease(key);
            o.put("hit", true);
            o.put("url", Uri.fromFile(hit).toString());
            o.put("sourceId", sid);
            o.put("sourceName", meta.optString("sourceName", ""));
            o.put("cached", true);
            o.put("audioCached", true);
            o.put("bytes", hit.length());
        } catch (Throwable t) { /* ignore */ }
        return o;
    }

    private Object audioCacheWarm(JSONObject data) {
        try {
            String platform = data.optString("platform", "");
            String quality = data.optString("quality", "320k");
            String url = data.optString("url", "");
            JSONObject info = data.optJSONObject("info");
            if (info == null) info = new JSONObject();
            if (!platform.isEmpty() && !"local".equals(platform) && !"demo".equals(platform) && isCacheableAudioUrl(url)) {
                cacheAudioInBackground(platform, info, quality, url, data.optString("sourceId", ""), data.optString("sourceName", ""));
            }
            JSONObject o = ok();
            o.put("warmed", true);
            return o;
        } catch (Throwable t) { return fail(friendlyError(t)); }
    }

    private Object audioPrefetch(JSONObject data) {
        try {
            String platform = data.optString("platform", "");
            String quality = data.optString("quality", "320k");
            JSONObject info = data.optJSONObject("info");
            if (info == null) info = new JSONObject();
            if ("local".equals(platform) || "demo".equals(platform)) {
                JSONObject o = fail("该音源无需预加载");
                o.put("cached", false);
                return o;
            }
            Set<String> excluded = new HashSet<>();
            JSONArray ex = data.optJSONArray("exclude");
            if (ex != null) for (int i = 0; i < ex.length(); i++) excluded.add(ex.optString(i, ""));
            String key = audioCacheKey(platform, info, quality);
            File hit = audioCacheHit(key);
            if (hit != null) {
                JSONObject meta = audioCacheMeta(key);
                String sid = meta.optString("sourceId", "");
                if (sid.isEmpty() || !excluded.contains(sid)) {
                    JSONObject o = ok();
                    o.put("cached", true);
                    o.put("audioCached", true);
                    o.put("url", Uri.fromFile(hit).toString());
                    o.put("sourceId", sid);
                    o.put("sourceName", meta.optString("sourceName", ""));
                    o.put("bytes", hit.length());
                    return o;
                }
                audioCacheRemove(key);
            }
            String url = data.optString("url", "");
            String sid = data.optString("sourceId", "");
            String sname = data.optString("sourceName", "");
            if (url.isEmpty()) {
                JSONObject r = OnlineApi.resolveUrl(platform, info, quality);
                url = r.optString("url", "");
                sid = r.optString("sourceId", "");
                sname = r.optString("sourceName", "");
            }
            JSONObject o = ok();
            o.put("url", url);
            o.put("sourceId", sid);
            o.put("sourceName", sname);
            o.put("cached", false);
            if (!isCacheableAudioUrl(url)) return o;
            try {
                JSONObject meta = new JSONObject();
                meta.put("platform", platform);
                meta.put("quality", quality);
                meta.put("sourceId", sid);
                meta.put("sourceName", sname);
                File f = audioCacheDownload(url, key, meta);
                pruneAudioCache();
                o.put("url", Uri.fromFile(f).toString());
                o.put("audioCached", true);
                o.put("bytes", f.length());
            } catch (Throwable t) {
                o.put("audioCached", false);
                o.put("cacheError", friendlyError(t));
            }
            return o;
        } catch (Throwable t) {
            JSONObject o = fail(friendlyError(t));
            try { o.put("cached", false); } catch (Exception e) { /* ignore */ }
            return o;
        }
    }

    private Object sourcesResolve(JSONObject data) throws Exception {
        String platform = data.optString("platform", "");
        String quality = data.optString("quality", "128k");
        JSONObject info = data.optJSONObject("info");
        if (info == null) info = new JSONObject();
        String url = "";
        if ("demo".equals(platform)) {
            String id = info.optString("id", info.optString("songmid", ""));
            url = ASSET_BASE + "demo/music/" + id + ".mp3";
            JSONObject o = ok();
            o.put("url", url);
            o.put("sourceId", "demo");
            o.put("sourceName", "示例音源");
            return o;
        }
        if ("local".equals(platform)) {
            String p = info.optString("localPath", info.optString("url", ""));
            if (p.startsWith("file://")) url = p;
            else if (!p.isEmpty()) url = Uri.fromFile(new File(p)).toString();
            if (url.isEmpty()) return fail("本地文件路径无效");
            JSONObject o = ok();
            o.put("url", url);
            o.put("sourceId", "local");
            o.put("sourceName", "本地");
            return o;
        }
        // 音频磁盘缓存优先：命中后直接返回本地文件，切歌/重播无需联网
        Set<String> excluded = new HashSet<>();
        JSONArray exArr = data.optJSONArray("exclude");
        if (exArr != null) for (int i = 0; i < exArr.length(); i++) excluded.add(exArr.optString(i, ""));
        String key = audioCacheKey(platform, info, quality);
        File cached = audioCacheHit(key);
        if (cached != null) {
            JSONObject meta = audioCacheMeta(key);
            String sid = meta.optString("sourceId", "");
            if (sid.isEmpty() || !excluded.contains(sid)) {
                noteAudioLease(key);
                JSONObject o = ok();
                o.put("url", Uri.fromFile(cached).toString());
                o.put("sourceId", sid);
                o.put("sourceName", meta.optString("sourceName", ""));
                o.put("cached", true);
                o.put("audioCached", true);
                return o;
            }
            audioCacheRemove(key); // 该音源缓存文件播放失败：删除后重新解析
        }
        JSONObject r = OnlineApi.resolveUrl(platform, info, quality);
        r.put("ok", true);
        cacheAudioInBackground(platform, info, quality, r.optString("url", ""), r.optString("sourceId", ""), r.optString("sourceName", ""));
        return r;
    }

    private Object sourcesLyric(JSONObject data) {
        String platform = data.optString("platform", "");
        JSONObject info = data.optJSONObject("info");
        if (info == null) info = new JSONObject();
        JSONObject r;
        if ("demo".equals(platform)) {
            String id = info.optString("id", info.optString("songmid", data.optString("id", "")));
            r = new JSONObject();
            try {
                r.put("lyric", DEMO_LYRICS.containsKey(id) ? DEMO_LYRICS.get(id) : "");
                r.put("tlyric", "");
            } catch (Exception e) { /* ignore */ }
        } else {
            r = OnlineApi.lyric(platform, info);
        }
        try { r.put("ok", true); } catch (Exception e) { /* ignore */ }
        return r;
    }

    private Object lyricSearch(JSONObject data) {
        String kw = data.optString("keyword", "").trim();
        if (kw.isEmpty()) return fail("请输入歌曲名或歌手");
        try {
            JSONArray found = OnlineApi.qqSearch(kw, 8, 1);
            JSONArray out = new JSONArray();
            for (int i = 0; i < found.length() && i < 8; i++) {
                JSONObject t = found.optJSONObject(i);
                if (t == null) continue;
                JSONObject lr = OnlineApi.qqLyric(t.optString("id", ""));
                String lyric = lr.optString("lyric", "");
                JSONObject it = new JSONObject();
                it.put("mid", t.optString("id", ""));
                it.put("source", "tx");
                it.put("name", t.optString("name", ""));
                it.put("artist", t.optString("artist", ""));
                it.put("album", t.optString("album", ""));
                it.put("duration", t.optLong("duration", 0));
                it.put("cover", t.optString("cover", ""));
                it.put("hasLyric", !lyric.isEmpty());
                it.put("lyric", lyric);
                it.put("tlyric", lr.optString("tlyric", ""));
                out.put(it);
            }
            JSONObject o = ok();
            o.put("list", out);
            return o;
        } catch (Exception e) {
            return fail(friendlyError(e));
        }
    }

    private Object recommendRealtime(JSONObject data) {
        int limit = data.optInt("limit", 24);
        try {
            JSONObject r = OnlineApi.realtime(limit);
            r.put("ok", true);
            return r;
        } catch (Exception e) {
            JSONObject o = fail(friendlyError(e));
            try { o.put("list", new JSONArray()); o.put("keywords", new JSONArray()); } catch (Exception ex) { /* ignore */ }
            return o;
        }
    }

    private Object recommendChart(JSONObject data) {
        String source = data.optString("source", "");
        int id = data.optInt("id", 0);
        int limit = Math.max(1, Math.min(50, data.optInt("limit", 30)));
        try {
            JSONArray list;
            if ("tx".equals(source) && (id == 26 || id == 4 || id == 27)) list = OnlineApi.qqTopList(id, limit);
            else if ("kw".equals(source) && (id == 16 || id == 93)) list = OnlineApi.kuwoBang(id, limit);
            else if ("kg".equals(source) && (id == 8888 || id == 6666)) list = OnlineApi.kugouRank(id, limit);
            else if ("wy".equals(source) && (id == 3778678 || id == 19723756 || id == 3779629 || id == 2884035)) list = OnlineApi.neteaseTopList(id, limit);
            else return fail("不支持的榜单");
            JSONObject o = ok();
            o.put("list", list);
            return o;
        } catch (Exception e) {
            JSONObject o = fail(friendlyError(e));
            try { o.put("list", new JSONArray()); } catch (Exception ex) { /* ignore */ }
            return o;
        }
    }

    /* ------------------------------ 导出 / 下载 ------------------------------ */

    private String safeName(String name, String fallback) {
        String n = name == null ? "" : name.trim().replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]", "_");
        if (n.isEmpty()) n = fallback;
        if (n.length() > 120) n = n.substring(0, 120);
        return n;
    }

    private Object exportM3u(JSONObject data) {
        try {
            String name = safeName(data.optString("name", "Music歌单"), "Music歌单");
            JSONArray tracks = data.optJSONArray("tracks");
            if (tracks == null) tracks = new JSONArray();
            StringBuilder sb = new StringBuilder("#EXTM3U\n");
            sb.append("#PLAYLIST:").append(name).append("\n");
            int count = 0;
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject t = tracks.optJSONObject(i);
                if (t == null) continue;
                long sec = Math.round(t.optLong("duration", 0) / 1000.0);
                String loc = t.optString("url", "");
                if (loc.isEmpty()) loc = t.optString("localPath", "");
                if (loc.isEmpty()) loc = t.optString("key", "");
                sb.append("#EXTINF:").append(sec).append(",").append(t.optString("artist", "")).append(" - ").append(t.optString("name", "")).append("\n");
                sb.append(loc).append("\n");
                count++;
            }
            File f = new File(musicDir, name + ".m3u");
            try (FileOutputStream fos = new FileOutputStream(f)) {
                fos.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            }
            JSONObject o = ok();
            o.put("path", f.getAbsolutePath());
            o.put("count", count);
            return o;
        } catch (Exception e) {
            return fail("导出失败：" + friendlyError(e));
        }
    }

    private Object exportData() {
        try {
            Object store = loadStore();
            JSONObject backup = new JSONObject();
            backup.put("app", "Music");
            backup.put("version", VERSION);
            backup.put("platform", "android");
            backup.put("exportedAt", System.currentTimeMillis());
            backup.put("store", store == null ? new JSONObject() : store);
            String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new java.util.Date());
            File f = new File(musicDir, "Music-backup-" + stamp + ".json");
            byte[] bytes = backup.toString(2).getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream fos = new FileOutputStream(f)) { fos.write(bytes); }
            JSONObject o = ok();
            o.put("path", f.getAbsolutePath());
            o.put("size", (long) bytes.length);
            return o;
        } catch (Exception e) {
            return fail("备份失败：" + friendlyError(e));
        }
    }

    private Object downloadStart(JSONObject data) {
        String url = data.optString("url", "").trim();
        String fileName = safeName(data.optString("fileName", ""), "music_" + System.currentTimeMillis() + ".mp3");
        String destDir = data.optString("destDir", "");
        if (!fileName.toLowerCase(Locale.ROOT).matches(".*\\.(mp3|flac|m4a|aac|ogg|opus|wav)$")) fileName += ".mp3";
        if (url.isEmpty()) return fail("下载链接为空");
        File dir = (destDir == null || destDir.isEmpty()) ? musicDir : new File(destDir);
        if (!dir.exists()) dir.mkdirs();
        File target = new File(dir, fileName);
        HttpURLConnection conn = null;
        try {
            if (url.startsWith("file://")) {
                File src = new File(Uri.parse(url).getPath());
                Files.copy(src.toPath(), target.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                JSONObject o = ok();
                o.put("path", target.getAbsolutePath());
                o.put("name", fileName);
                o.put("size", target.length());
                return o;
            }
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(25000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", OnlineApi.UA);
            conn.setRequestProperty("Accept", "*/*");
            int code = conn.getResponseCode();
            if (code >= 400) throw new IOException("HTTP " + code);
            long total = conn.getContentLengthLong();
            InputStream is = conn.getInputStream();
            long received = 0, lastEmit = 0;
            byte[] buf = new byte[16384];
            try (OutputStream os = new FileOutputStream(target)) {
                int n;
                while ((n = is.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit > 350) {
                        lastEmit = now;
                        JSONObject p = new JSONObject();
                        p.put("received", received);
                        p.put("total", total);
                        emit("download:progress", p);
                    }
                }
            }
            is.close();
            if (received <= 0 || (total > 0 && received < total)) throw new IOException("下载内容不完整");
            JSONObject p = new JSONObject();
            p.put("received", received);
            p.put("total", total > 0 ? total : received);
            emit("download:progress", p);
            JSONObject o = ok();
            o.put("path", target.getAbsolutePath());
            o.put("name", fileName);
            o.put("size", received);
            return o;
        } catch (Exception e) {
            try { if (target.exists()) target.delete(); } catch (Exception ex) { /* ignore */ }
            return fail("下载失败：" + friendlyError(e));
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /* ------------------------------ 本地音乐 ------------------------------ */

    private String localId(File f) {
        String base = OnlineApi.md5Hex(f.getAbsolutePath().toLowerCase(Locale.ROOT)).substring(0, 12);
        return base + "_" + Long.toString(Math.max(1, f.length()), 36);
    }

    private JSONObject buildLocalTrack(File f, String title, String artist, String album, long duration, String cover) throws Exception {
        String id = localId(f);
        JSONObject t = new JSONObject();
        t.put("key", "local:" + id);
        t.put("source", "local");
        t.put("id", id);
        String fn = f.getName();
        String base = fn.contains(".") ? fn.substring(0, fn.lastIndexOf('.')) : fn;
        String name = (title != null && !title.trim().isEmpty()) ? title.trim() : base.replaceFirst("^\\d+\\s*[-.、_]\\s*", "").trim();
        if (name.isEmpty()) name = base;
        String ar = (artist == null || artist.trim().isEmpty() || "<unknown>".equalsIgnoreCase(artist.trim())) ? "未知歌手" : artist.trim();
        String al = (album == null || album.trim().isEmpty()) ? "未知专辑" : album.trim();
        t.put("name", name);
        t.put("artist", ar);
        t.put("album", al);
        t.put("duration", Math.max(0, duration));
        t.put("cover", cover == null ? "" : cover);
        t.put("localPath", f.getAbsolutePath());
        t.put("url", Uri.fromFile(f).toString());
        String ext = fn.contains(".") ? fn.substring(fn.lastIndexOf('.') + 1).toUpperCase(Locale.ROOT) : "";
        t.put("format", ext);
        t.put("bitrate", 0);
        t.put("size", f.length());
        t.put("mtime", f.lastModified());
        t.put("addedAt", System.currentTimeMillis());
        return t;
    }

    private JSONObject probeFile(File f, boolean withCover) throws Exception {
        String title = null, artist = null, album = null;
        long duration = 0;
        String cover = "";
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(f.getAbsolutePath());
            title = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
            artist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
            if (artist == null || artist.isEmpty()) artist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST);
            album = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
            String d = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (d != null) { try { duration = Long.parseLong(d); } catch (Exception e) { duration = 0; } }
            if (withCover) {
                try {
                    byte[] pic = mmr.getEmbeddedPicture();
                    if (pic != null && pic.length > 64) {
                        String id = localId(f).replaceAll("[^a-z0-9_]", "");
                        boolean png = pic.length > 8 && (pic[0] & 0xFF) == 0x89 && pic[1] == 'P';
                        File cf = new File(coversDir, "local_" + id + (png ? ".png" : ".jpg"));
                        if (!cf.exists() || cf.length() < 16) {
                            try (FileOutputStream fos = new FileOutputStream(cf)) { fos.write(pic); }
                        }
                        cover = Uri.fromFile(cf).toString();
                    }
                } catch (Exception e) { /* no cover */ }
            }
        } catch (Exception e) {
            // 元数据读取失败时回退到文件名
        } finally {
            try { mmr.release(); } catch (Exception e) { /* ignore */ }
        }
        return buildLocalTrack(f, title, artist, album, duration, cover);
    }

    private void walkDir(File dir, int depth, List<File> out) {
        if (depth > 8 || dir == null) return;
        File[] files;
        try { files = dir.listFiles(); } catch (Exception e) { return; }
        if (files == null) return;
        for (File f : files) {
            if (f.isDirectory()) {
                String n = f.getName();
                if (n.startsWith(".") || "Android".equalsIgnoreCase(n) || "node_modules".equalsIgnoreCase(n)) continue;
                walkDir(f, depth + 1, out);
            } else if (f.isFile()) {
                String n = f.getName().toLowerCase(Locale.ROOT);
                int dot = n.lastIndexOf('.');
                if (dot > 0 && AUDIO_EXT.contains(n.substring(dot))) out.add(f);
            }
        }
    }

    private void scanMediaStore(List<File> files, Set<String> seen, List<JSONObject> quickTracks) {
        try {
            String perm = android.os.Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
            if (act.checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) return;
            ContentResolver cr = act.getContentResolver();
            Uri uri = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String[] proj = {
                    MediaStore.Audio.Media.DATA,
                    MediaStore.Audio.Media.TITLE,
                    MediaStore.Audio.Media.ARTIST,
                    MediaStore.Audio.Media.ALBUM,
                    MediaStore.Audio.Media.DURATION
            };
            Cursor c = cr.query(uri, proj, MediaStore.Audio.Media.IS_MUSIC + " != 0", null, null);
            if (c == null) return;
            try {
                while (c.moveToNext()) {
                    String path = c.getString(0);
                    if (path == null || path.isEmpty()) continue;
                    File f = new File(path);
                    if (!f.exists() || !f.isFile()) continue;
                    String kp = path.toLowerCase(Locale.ROOT);
                    if (seen.contains(kp)) continue;
                    seen.add(kp);
                    try {
                        quickTracks.add(buildLocalTrack(f, c.getString(1), c.getString(2), c.getString(3), c.getLong(4), ""));
                    } catch (Exception e) { /* skip */ }
                }
            } finally {
                c.close();
            }
        } catch (Exception e) { /* permission revoked or provider unavailable */ }
    }

    private Object localScan(JSONObject data) {
        List<File> files = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        JSONArray folders = data.optJSONArray("folders");
        List<String> dirs = new ArrayList<>();
        if (folders != null) {
            for (int i = 0; i < folders.length(); i++) {
                String d = folders.optString(i, "");
                if (!d.isEmpty()) dirs.add(d);
            }
        }
        if (dirs.isEmpty()) dirs.add(musicDir.getAbsolutePath());
        for (String d : dirs) {
            File dir = new File(d);
            if (!dir.exists() || !dir.isDirectory()) continue;
            if (dir.isFile()) continue;
            // 避免把整个存储根目录当作音乐文件夹做全盘递归
            List<File> tmp = new ArrayList<>();
            walkDir(dir, 0, tmp);
            for (File f : tmp) {
                String kp = f.getAbsolutePath().toLowerCase(Locale.ROOT);
                if (seen.add(kp)) files.add(f);
            }
        }
        List<JSONObject> quick = new ArrayList<>();
        scanMediaStore(files, seen, quick);

        JSONArray tracks = new JSONArray();
        JSONArray failed = new JSONArray();
        for (JSONObject q : quick) tracks.put(q);
        int total = files.size();
        for (int i = 0; i < total; i++) {
            File f = files.get(i);
            try {
                JSONObject t = probeFile(f, true);
                tracks.put(t);
                JSONObject prog = new JSONObject();
                prog.put("current", i + 1);
                prog.put("total", total);
                prog.put("file", f.getName());
                emit("local:scan-progress", prog);
            } catch (Exception e) {
                failed.put(f.getAbsolutePath());
            }
        }
        JSONObject o = new JSONObject();
        try {
            o.put("tracks", tracks);
            o.put("failed", failed);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    private Object localRead(String file) {
        try {
            if (file == null || file.isEmpty()) return fail("文件路径为空");
            File f = new File(file.startsWith("file://") ? Uri.parse(file).getPath() : file);
            if (!f.exists()) return fail("文件不存在：" + file);
            return probeFile(f, true);
        } catch (Exception e) {
            return fail("读取本地歌曲失败：" + friendlyError(e));
        }
    }

    private String localLyric(String file) {
        try {
            if (file == null || file.isEmpty()) return "";
            File f = new File(file);
            String path = f.getAbsolutePath();
            int dot = path.lastIndexOf('.');
            String base = dot > 0 ? path.substring(0, dot) : path;
            for (String ext : new String[]{".lrc", ".LRC", ".txt"}) {
                File lf = new File(base + ext);
                if (lf.exists() && lf.isFile() && lf.length() < 2 * 1024 * 1024) {
                    String text = new String(Files.readAllBytes(lf.toPath()), StandardCharsets.UTF_8);
                    if (text.startsWith("\uFEFF")) text = text.substring(1);
                    return text;
                }
            }
        } catch (Exception e) { /* ignore */ }
        return "";
    }
}
