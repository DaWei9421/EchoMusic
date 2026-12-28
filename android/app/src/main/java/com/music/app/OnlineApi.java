package com.music.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.zip.GZIPInputStream;

/**
 * 安卓端在线音源实现：逐接口移植自桌面版 src/main/online.js，
 * 仅依赖 HttpURLConnection + org.json，无第三方库。
 */
public class OnlineApi {
    public static final String UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    private static final int TIMEOUT = 12000;

    /* ------------------------------ 基础工具 ------------------------------ */

    public static class Resp {
        public int code;
        public String body;
        public String url;
    }

    public static String enc(String s) {
        try {
            return URLEncoder.encode(s == null ? "" : s, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            return s == null ? "" : s;
        }
    }

    public static String md5Hex(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("MD5");
            byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.US, "%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return String.format(Locale.US, "%016x", System.nanoTime());
        }
    }

    private static byte[] readAll(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    private static byte[] gunzip(byte[] data) {
        try {
            InputStream is = new GZIPInputStream(new java.io.ByteArrayInputStream(data));
            return readAll(is);
        } catch (Exception e) {
            return data;
        }
    }

    public static Resp request(String urlStr, String method, String referer, String cookie, String body, String contentType, int timeoutMs) throws IOException {
        return requestWithAttempts(urlStr, method, referer, cookie, body, contentType, timeoutMs, 2);
    }

    public static Resp requestOnce(String urlStr, String method, String referer, String cookie, String body, String contentType, int timeoutMs) throws IOException {
        return requestWithAttempts(urlStr, method, referer, cookie, body, contentType, timeoutMs, 1);
    }

    private static Resp requestWithAttempts(String urlStr, String method, String referer, String cookie, String body, String contentType, int timeoutMs, int attempts) throws IOException {
        IOException last = null;
        for (int attempt = 0; attempt < attempts; attempt++) {
            HttpURLConnection conn = null;
            try {
                URL u = new URL(urlStr);
                conn = (HttpURLConnection) u.openConnection();
                conn.setRequestMethod(method);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Accept", "*/*");
                if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
                if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
                if (body != null) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", contentType != null ? contentType : "application/json");
                    byte[] b = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(b.length);
                    OutputStream os = conn.getOutputStream();
                    os.write(b);
                    os.flush();
                    os.close();
                }
                int code = conn.getResponseCode();
                InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                byte[] buf = is == null ? new byte[0] : readAll(is);
                if (is != null) is.close();
                String enc = conn.getContentEncoding();
                if ("gzip".equalsIgnoreCase(enc)) buf = gunzip(buf);
                Resp r = new Resp();
                r.code = code;
                r.body = new String(buf, StandardCharsets.UTF_8);
                r.url = conn.getURL().toString();
                return r;
            } catch (IOException e) {
                last = e;
                try { Thread.sleep(300); } catch (InterruptedException ie) { break; }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        throw last != null ? last : new IOException("网络请求失败");
    }

    public static String get(String url, String referer) throws Exception {
        Resp r = request(url, "GET", referer, null, null, null, TIMEOUT);
        if (r.code >= 400) throw new IOException("HTTP " + r.code);
        return r.body;
    }

    /** 去掉 JSONP 包裹，截取最外层 JSON 对象 */
    public static JSONObject wrapObj(String text) {
        if (text == null) return new JSONObject();
        String s = text.trim();
        if (s.startsWith("\uFEFF")) s = s.substring(1).trim();
        if (!s.startsWith("{")) {
            int a = s.indexOf('{');
            int b = s.lastIndexOf('}');
            if (a >= 0 && b > a) s = s.substring(a, b + 1);
        } else {
            int b = s.lastIndexOf('}');
            if (b >= 0 && b < s.length() - 1) s = s.substring(0, b + 1);
        }
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static String decodeEntities(String s) {
        if (s == null) return "";
        String t = s.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
                .replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'");
        StringBuilder out = new StringBuilder();
        int i = 0;
        while (i < t.length()) {
            char c = t.charAt(i);
            if (c == '&' && i + 3 < t.length() && t.charAt(i + 1) == '#') {
                int semi = t.indexOf(';', i + 2);
                if (semi > 0 && semi - i <= 10) {
                    String num = t.substring(i + 2, semi);
                    try {
                        int cp = num.startsWith("x") || num.startsWith("X") ? Integer.parseInt(num.substring(1), 16) : Integer.parseInt(num);
                        out.appendCodePoint(cp);
                        i = semi + 1;
                        continue;
                    } catch (Exception e) { /* keep literal */ }
                }
            }
            out.append(c);
            i++;
        }
        return out.toString();
    }

    public static String fmtInterval(long ms) {
        long s = Math.max(0, ms) / 1000;
        return String.format(Locale.US, "%02d:%02d", s / 60, s % 60);
    }

    static String joinNames(JSONArray arr, String key, String sep) {
        if (arr == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < arr.length(); i++) {
            Object o = arr.opt(i);
            String name = "";
            if (o instanceof JSONObject) name = ((JSONObject) o).optString(key, "");
            else if (o != null) name = String.valueOf(o);
            if (name == null || name.isEmpty()) continue;
            if (sb.length() > 0) sb.append(sep);
            sb.append(name);
        }
        return sb.toString();
    }

    static JSONObject lyricObj(String lyric, String tlyric) {
        JSONObject o = new JSONObject();
        try {
            o.put("lyric", lyric == null ? "" : lyric);
            o.put("tlyric", tlyric == null ? "" : tlyric);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    static JSONObject lyricObj(String lyric, String tlyric, String romalrc, String yrc, String ytlrc, String yrlrc) {
        JSONObject o = lyricObj(lyric, tlyric);
        try {
            o.put("romalrc", romalrc == null ? "" : romalrc);
            o.put("yrc", yrc == null ? "" : yrc);
            o.put("ytlrc", ytlrc == null ? "" : ytlrc);
            o.put("yrlrc", yrlrc == null ? "" : yrlrc);
        } catch (Exception e) { /* ignore */ }
        return o;
    }

    static JSONObject track(String platform, String id, String name, String artist, String album, long duration, String cover, JSONObject info) {
        JSONObject t = new JSONObject();
        try {
            t.put("key", platform + ":" + id);
            t.put("source", platform);
            t.put("id", id == null ? "" : id);
            t.put("name", name == null ? "" : name);
            t.put("artist", artist == null ? "" : artist);
            t.put("album", album == null ? "" : album);
            t.put("duration", duration);
            t.put("cover", cover == null ? "" : cover);
            t.put("info", info == null ? new JSONObject() : info);
        } catch (Exception e) { /* ignore */ }
        return t;
    }

    static JSONArray toArray(List<JSONObject> list) {
        JSONArray arr = new JSONArray();
        for (JSONObject o : list) arr.put(o);
        return arr;
    }

    static String httpsCover(String url) {
        if (url == null) return "";
        String u = url.trim();
        if (u.startsWith("http://")) u = "https://" + u.substring(7);
        return u;
    }

    /* ------------------------------ 网易云 ------------------------------ */

    public static JSONArray neteaseSearch(String kw, int limit, int offset) throws Exception {
        String url = "https://music.163.com/api/cloudsearch/pc?s=" + enc(kw) + "&type=1&limit=" + limit + "&offset=" + offset;
        JSONObject j = wrapObj(get(url, "https://music.163.com/"));
        int wyCode = j.optInt("code", 0);
        if (wyCode != 0 && wyCode != 200) {
            if (wyCode == -462) throw new Exception("网易云搜索触发安全验证（-462），该源暂时不可用");
            throw new Exception("网易云搜索接口返回异常（code=" + wyCode + "）");
        }
        JSONObject result = j.optJSONObject("result");
        JSONArray songs = result != null ? result.optJSONArray("songs") : null;
        List<JSONObject> out = new ArrayList<>();
        if (songs == null) return toArray(out);
        for (int i = 0; i < songs.length(); i++) {
            JSONObject s = songs.optJSONObject(i);
            if (s == null) continue;
            long id = s.optLong("id", 0);
            String name = s.optString("name", "");
            String artist = joinNames(s.optJSONArray("ar"), "name", " / ");
            JSONObject al = s.optJSONObject("al");
            if (al == null) al = new JSONObject();
            String album = al.optString("name", "");
            String cover = httpsCover(al.optString("picUrl", ""));
            if (!cover.isEmpty() && !cover.contains("param=")) cover += "?param=240y240";
            long dur = s.optLong("dt", 0);
            JSONObject info = new JSONObject();
            info.put("songmid", String.valueOf(id));
            info.put("songId", id);
            info.put("id", id);
            info.put("name", name);
            info.put("singer", artist);
            info.put("albumName", album);
            info.put("albumId", al.optLong("id", 0));
            info.put("interval", fmtInterval(dur));
            info.put("img", cover);
            info.put("source", "wy");
            info.put("fee", s.optLong("fee", 0));
            info.put("duration", dur);
            out.add(track("wy", String.valueOf(id), name, artist, album, dur, cover, info));
        }
        return toArray(out);
    }

    public static JSONObject neteaseLyric(Object id) {
        try {
            String sid = String.valueOf(id);
            JSONObject j = wrapObj(get("https://music.163.com/api/song/lyric?id=" + enc(sid) + "&lv=1&kv=1&tv=-1&yv=1&rv=1", "https://music.163.com/"));
            JSONObject l = j.optJSONObject("lrc");
            JSONObject tl = j.optJSONObject("tlyric");
            JSONObject rl = j.optJSONObject("romalrc");
            JSONObject y = j.optJSONObject("yrc");
            JSONObject yt = j.optJSONObject("ytlrc");
            JSONObject yr = j.optJSONObject("yrlrc");
            return lyricObj(
                    l != null ? l.optString("lyric", "") : "",
                    tl != null ? tl.optString("tlyric", "") : "",
                    rl != null ? rl.optString("lyric", "") : "",
                    y != null ? y.optString("yrc", "") : "",
                    yt != null ? yt.optString("lyric", "") : "",
                    yr != null ? yr.optString("lyric", "") : "");
        } catch (Exception e) {
            return lyricObj("", "");
        }
    }

    public static JSONArray neteaseTopList(int topId, int limit) throws Exception {
        JSONObject j = wrapObj(get("https://music.163.com/api/playlist/detail?id=" + topId, "https://music.163.com/"));
        JSONObject result = j.optJSONObject("result");
        JSONArray tracks = result != null ? result.optJSONArray("tracks") : null;
        List<JSONObject> out = new ArrayList<>();
        if (tracks == null) return toArray(out);
        for (int i = 0; i < tracks.length() && out.size() < limit; i++) {
            JSONObject s = tracks.optJSONObject(i);
            if (s == null) continue;
            long id = s.optLong("id", 0);
            String name = s.optString("name", "");
            JSONArray ar = s.optJSONArray("artists");
            if (ar == null) ar = s.optJSONArray("ar");
            String artist = joinNames(ar, "name", " / ");
            JSONObject al = s.optJSONObject("album");
            if (al == null) al = s.optJSONObject("al");
            if (al == null) al = new JSONObject();
            String album = al.optString("name", "");
            String cover = httpsCover(al.optString("picUrl", ""));
            if (!cover.isEmpty() && !cover.contains("param=")) cover += "?param=300y300";
            long dur = s.optLong("duration", s.optLong("dt", 0));
            JSONObject info = new JSONObject();
            info.put("songmid", String.valueOf(id));
            info.put("songId", id);
            info.put("id", id);
            info.put("name", name);
            info.put("singer", artist);
            info.put("albumName", album);
            info.put("albumId", al.optLong("id", 0));
            info.put("interval", fmtInterval(dur));
            info.put("img", cover);
            info.put("source", "wy");
            info.put("duration", dur);
            out.add(track("wy", String.valueOf(id), name, artist, album, dur, cover, info));
        }
        return toArray(out);
    }

    /* ------------------------------ 酷我 ------------------------------ */

    static JSONArray kuwoList(JSONArray abs) throws Exception {
        List<JSONObject> out = new ArrayList<>();
        if (abs == null) return toArray(out);
        for (int i = 0; i < abs.length(); i++) {
            JSONObject it = abs.optJSONObject(i);
            if (it == null) continue;
            String rid = it.optString("DC_TARGETID", "");
            if (rid.isEmpty()) rid = it.optString("MUSICRID", "").replaceFirst("^MUSIC_", "");
            if (rid.isEmpty()) rid = it.optString("id", "");
            if (rid.isEmpty()) continue;
            String name = decodeEntities(it.optString("SONGNAME", it.optString("name", "")));
            String artist = decodeEntities(it.optString("ARTIST", it.optString("artist", "")));
            String album = decodeEntities(it.optString("ALBUM", it.optString("album", "")));
            String durStr = it.optString("DURATION", it.optString("duration", "0"));
            long dur = 0;
            try { dur = (long) (Double.parseDouble(durStr) * 1000); } catch (Exception e) { dur = it.optLong("song_duration", 0) * 1000; }
            if (dur > 100000000L) dur = dur / 1000; // 部分接口直接返回毫秒
            String webpic = it.optString("web_albumpic_short", "");
            String cover = webpic.isEmpty() ? "" : "https://img4.kuwo.cn/star/albumcover/" + webpic.replaceFirst("^/", "");
            JSONObject info = new JSONObject();
            info.put("songmid", rid);
            info.put("id", rid);
            info.put("source", "kw");
            info.put("name", name);
            info.put("singer", artist);
            info.put("albumName", album);
            info.put("interval", fmtInterval(dur));
            info.put("img", cover);
            info.put("albumId", it.optString("ALBUMID", it.optString("albumid", "")));
            info.put("duration", dur);
            info.put("format", it.optString("FORMAT", "MP3"));
            out.add(track("kw", rid, name, artist, album, dur, cover, info));
        }
        return toArray(out);
    }

    public static JSONArray kuwoSearch(String kw, int limit, int page) throws Exception {
        String url = "http://search.kuwo.cn/r.s?client=kt&all=" + enc(kw) + "&pn=" + Math.max(0, page - 1) + "&rn=" + limit
                + "&uid=0&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1";
        JSONObject j = wrapObj(get(url, "http://www.kuwo.cn/"));
        return kuwoList(j.optJSONArray("abslist"));
    }

    public static JSONObject kuwoLyric(String id) {
        for (int attempt = 0; attempt < 4; attempt++) {
            try {
                String token = md5Hex(String.valueOf(System.currentTimeMillis() + attempt)).substring(0, 16);
                Resp r = request("https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=" + enc(id) + "&httpsStatus=1", "GET",
                        "https://m.kuwo.cn/newh5app/play_detail/" + id, "kw_token=" + token, null, null, TIMEOUT);
                if (r.code < 400) {
                    JSONObject j = wrapObj(r.body);
                    JSONObject d = j.optJSONObject("data");
                    if (d != null) {
                        JSONObject dd = d.optJSONObject("data");
                        if (dd == null && d.optJSONArray("lrclist") != null) dd = d;
                        JSONArray lrc = dd != null ? dd.optJSONArray("lrclist") : null;
                        if (lrc != null && lrc.length() > 0) {
                            StringBuilder sb = new StringBuilder();
                            for (int i = 0; i < lrc.length(); i++) {
                                JSONObject line = lrc.optJSONObject(i);
                                if (line == null) continue;
                                double t;
                                try { t = Double.parseDouble(line.optString("time", "0")); } catch (Exception e) { t = 0; }
                                if (t > 3600) t = t / 1000.0;
                                long mm = (long) (t / 60);
                                double ss = t - mm * 60;
                                sb.append(String.format(Locale.US, "[%02d:%05.2f]", mm, ss)).append(line.optString("lineLyric", "")).append("\n");
                            }
                            String lyric = sb.toString().trim();
                            if (!lyric.isEmpty()) return lyricObj(lyric, "");
                        }
                    }
                }
            } catch (Exception e) { /* retry */ }
            try { Thread.sleep(220); } catch (InterruptedException ie) { break; }
        }
        return lyricObj("", "");
    }

    public static JSONArray kuwoBang(int bangId, int limit) throws Exception {
        String url = "http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=" + limit + "&type=bang&data=content&id=" + bangId
                + "&show_copyright_off=0&pcmp4=1&vipver=1&encoding=utf8";
        JSONObject j = wrapObj(get(url, "http://www.kuwo.cn/"));
        JSONArray list = j.optJSONArray("musiclist");
        List<JSONObject> out = new ArrayList<>();
        if (list == null) return toArray(out);
        for (int i = 0; i < list.length() && out.size() < limit; i++) {
            JSONObject it = list.optJSONObject(i);
            if (it == null) continue;
            String id = it.optString("id", it.optString("rid", ""));
            if (id.isEmpty()) continue;
            String name = decodeEntities(it.optString("name", ""));
            String artist = decodeEntities(it.optString("artist", ""));
            String album = decodeEntities(it.optString("album", ""));
            long dur = it.optLong("song_duration", it.optLong("duration", 0)) * 1000;
            String webpic = it.optString("web_albumpic_short", "");
            String cover = webpic.isEmpty() ? "" : "https://img4.kuwo.cn/star/albumcover/" + webpic.replaceFirst("^/", "");
            JSONObject info = new JSONObject();
            info.put("songmid", id);
            info.put("id", id);
            info.put("source", "kw");
            info.put("name", name);
            info.put("singer", artist);
            info.put("albumName", album);
            info.put("interval", fmtInterval(dur));
            info.put("img", cover);
            info.put("albumId", it.optString("albumid", ""));
            info.put("duration", dur);
            info.put("format", "MP3");
            out.add(track("kw", id, name, artist, album, dur, cover, info));
        }
        return toArray(out);
    }

    /* ------------------------------ QQ 音乐 ------------------------------ */

    static JSONObject qqSongToTrack(JSONObject s) throws Exception {
        String mid = s.optString("mid", s.optString("songmid", ""));
        if (mid.isEmpty()) return null;
        String name = decodeEntities(s.optString("name", s.optString("title", s.optString("songname", ""))));
        JSONArray singers = s.optJSONArray("singer");
        if (singers == null) singers = s.optJSONArray("singer_list");
        String artist = joinNames(singers, "name", " / ");
        JSONObject albumObj = s.optJSONObject("album");
        String album = albumObj != null ? albumObj.optString("name", "") : s.optString("albumname", "");
        String albumMid = albumObj != null ? albumObj.optString("mid", "") : s.optString("albummid", "");
        String albumId = albumObj != null ? albumObj.optString("id", "") : s.optString("albumid", "");
        long dur = s.optLong("interval", 0) * 1000;
        String mediaMid = "";
        JSONObject file = s.optJSONObject("file");
        if (file != null) mediaMid = file.optString("media_mid", "");
        if (mediaMid.isEmpty()) mediaMid = s.optString("strMediaMid", s.optString("media_mid", ""));
        long songId = s.optLong("id", 0);
        String cover = albumMid.isEmpty() ? "" : "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + albumMid + ".jpg";
        JSONObject info = new JSONObject();
        info.put("songmid", mid);
        info.put("id", mid);
        info.put("source", "tx");
        info.put("name", name);
        info.put("singer", artist);
        info.put("albumName", album);
        info.put("interval", fmtInterval(dur));
        info.put("img", cover);
        info.put("strMediaMid", mediaMid);
        info.put("media_mid", mediaMid);
        info.put("songId", songId);
        info.put("albumId", albumId);
        info.put("albumMid", albumMid);
        info.put("duration", dur);
        return track("tx", mid, name, artist, album, dur, cover, info);
    }

    /** QQ 音乐接口在不同地区/运营商线路差异较大：单次短超时依次尝试多个域名与备用路径 */
    private static String qqGetAny(String[] urls, String referer) throws Exception {
        Exception last = null;
        for (String url : urls) {
            try {
                Resp r = requestOnce(url, "GET", referer, null, null, null, 4500);
                if (r.code >= 400) throw new IOException("HTTP " + r.code);
                if (r.body != null && !r.body.trim().isEmpty()) return r.body;
                throw new IOException("接口返回为空");
            } catch (Exception e) {
                last = e;
            }
        }
        if (last != null) throw last;
        throw new IOException("QQ音乐请求失败");
    }

    public static JSONArray qqSearch(String kw, int limit, int page) throws Exception {
        String qs = "w=" + enc(kw) + "&p=" + page + "&n=" + limit + "&format=json&cr=1&new_json=1";
        String[] urls = new String[] {
                "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?" + qs,
                "https://c6.y.qq.com/soso/fcgi-bin/client_search_cp?" + qs,
                "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?" + qs
        };
        JSONObject j = wrapObj(qqGetAny(urls, "https://y.qq.com/"));
        JSONArray list = null;
        JSONObject data = j.optJSONObject("data");
        if (data != null) {
            JSONObject song = data.optJSONObject("song");
            if (song != null) list = song.optJSONArray("list");
            if (list == null) {
                JSONObject d2 = data.optJSONObject("data");
                JSONObject song2 = d2 != null ? d2.optJSONObject("song") : null;
                if (song2 != null) list = song2.optJSONArray("list");
            }
        }
        List<JSONObject> out = new ArrayList<>();
        if (list == null) return toArray(out);
        for (int i = 0; i < list.length(); i++) {
            JSONObject s = list.optJSONObject(i);
            if (s == null) continue;
            JSONObject t = qqSongToTrack(s);
            if (t != null) out.add(t);
        }
        return toArray(out);
    }

    public static JSONObject qqLyric(String mid) {
        try {
            String qs = "songmid=" + enc(mid) + "&format=json&nobase64=1&g_tk=5381";
            JSONObject j = wrapObj(qqGetAny(new String[] {
                    "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?" + qs,
                    "https://c6.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?" + qs
            }, "https://y.qq.com/portal/player.html"));
            String lyric = decodeEntities(j.optString("lyric", ""));
            String trans = decodeEntities(j.optString("trans", ""));
            return lyricObj(lyric, trans);
        } catch (Exception e) {
            return lyricObj("", "");
        }
    }

    public static JSONArray qqTopList(int topId, int limit) throws Exception {
        String qs = "topid=" + topId + "&format=json&page=detail&num=" + limit
                + "&song_begin=0&tpl=3&type=top&cr=1&new_json=1";
        JSONObject j = wrapObj(qqGetAny(new String[] {
                "https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?" + qs,
                "https://c6.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?" + qs
        }, "https://y.qq.com/"));
        JSONArray songlist = j.optJSONArray("songlist");
        List<JSONObject> out = new ArrayList<>();
        if (songlist == null) return toArray(out);
        for (int i = 0; i < songlist.length() && out.size() < limit; i++) {
            JSONObject wrapper = songlist.optJSONObject(i);
            if (wrapper == null) continue;
            JSONObject d = wrapper.optJSONObject("data");
            if (d == null) d = wrapper;
            JSONObject t = qqSongToTrack(d);
            if (t != null) out.add(t);
        }
        return toArray(out);
    }

    public static JSONArray qqHotKey() {
        List<String> out = new ArrayList<>();
        try {
            JSONObject j = wrapObj(qqGetAny(new String[] {
                    "https://c.y.qq.com/splcloud/fcgi-bin/gethotkey.fcg?format=json&inCharset=utf8&outCharset=utf-8",
                    "https://c6.y.qq.com/splcloud/fcgi-bin/gethotkey.fcg?format=json&inCharset=utf8&outCharset=utf-8"
            }, "https://y.qq.com/"));
            JSONObject data = j.optJSONObject("data");
            JSONArray hk = data != null ? data.optJSONArray("hotkey") : null;
            if (hk != null) {
                for (int i = 0; i < hk.length(); i++) {
                    JSONObject o = hk.optJSONObject(i);
                    if (o == null) continue;
                    String k = o.optString("k", "");
                    if (!k.isEmpty()) out.add(k);
                }
            }
        } catch (Exception e) { /* ignore */ }
        JSONArray arr = new JSONArray();
        for (String s : out) arr.put(s);
        return arr;
    }

    /* ------------------------------ 酷狗 ------------------------------ */

    static JSONArray kugouList(JSONArray info, boolean rankMode) throws Exception {
        List<JSONObject> out = new ArrayList<>();
        if (info == null) return toArray(out);
        for (int i = 0; i < info.length(); i++) {
            JSONObject k = info.optJSONObject(i);
            if (k == null) continue;
            String hash = k.optString("hash", "");
            if (hash.isEmpty()) continue;
            String name = decodeEntities(k.optString("songname", k.optString("filename", "")));
            String artist = decodeEntities(k.optString("singername", ""));
            String album = k.optString("album_name", "");
            if (rankMode) {
                if (artist.isEmpty()) {
                    String fn = k.optString("filename", "");
                    int di = fn.indexOf(" - ");
                    if (di > 0) artist = decodeEntities(fn.substring(0, di).trim());
                }
                if (artist.isEmpty()) artist = joinNames(k.optJSONArray("authors"), "author_name", " / ");
                if (artist.isEmpty()) {
                    String fn = k.optString("filename", "");
                    int di = fn.indexOf(" - ");
                    if (di > 0) artist = decodeEntities(fn.substring(di + 3).trim());
                }
                if (name.isEmpty()) {
                    String fn = k.optString("filename", "");
                    int di = fn.indexOf(" - ");
                    if (di > 0) name = decodeEntities(fn.substring(di + 3).trim());
                }
                if (album.isEmpty()) album = k.optString("remark", "");
            }
            if (name.isEmpty()) continue;
            long dur = k.optLong("duration", 0) * 1000;
            JSONObject tp = k.optJSONObject("trans_param");
            String cover = tp != null ? tp.optString("union_cover", "") : "";
            if (cover.isEmpty()) cover = k.optString("album_sizable_cover", "");
            if (!cover.isEmpty()) {
                cover = cover.replace("{size}", "400");
                if (cover.startsWith("http://")) cover = "https://" + cover.substring(7);
            }
            JSONObject jinfo = new JSONObject();
            jinfo.put("hash", hash);
            jinfo.put("songmid", hash);
            jinfo.put("id", hash);
            jinfo.put("source", "kg");
            jinfo.put("name", name);
            jinfo.put("singer", artist);
            jinfo.put("albumName", album);
            jinfo.put("interval", fmtInterval(dur));
            jinfo.put("img", cover);
            jinfo.put("albumId", k.optString("album_id", ""));
            jinfo.put("albumAudioId", k.optString("album_audio_id", ""));
            jinfo.put("audioId", k.optString("audio_id", ""));
            jinfo.put("duration", dur);
            jinfo.put("hash320", k.optString("320hash", ""));
            jinfo.put("sqhash", k.optString("sqhash", ""));
            jinfo.put("filename", k.optString("filename", ""));
            out.add(track("kg", hash, name, artist, album, dur, cover, jinfo));
        }
        return toArray(out);
    }

    public static JSONArray kugouSearch(String kw, int limit, int page) throws Exception {
        String url = "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=" + enc(kw) + "&page=" + page + "&pagesize=" + limit + "&showtype=1";
        JSONObject j = wrapObj(get(url, "https://m.kugou.com/"));
        JSONObject d = j.optJSONObject("data");
        return kugouList(d != null ? d.optJSONArray("info") : null, false);
    }

    public static JSONArray kugouRank(int rankId, int limit) throws Exception {
        String url = "http://mobilecdn.kugou.com/api/v3/rank/song?rankid=" + rankId + "&page=1&pagesize=" + limit + "&format=json";
        JSONObject j = wrapObj(get(url, "https://m.kugou.com/"));
        JSONObject d = j.optJSONObject("data");
        return kugouList(d != null ? d.optJSONArray("info") : null, true);
    }

    public static JSONObject kugouLyric(String hash) {
        try {
            JSONObject j = wrapObj(get("http://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=" + enc(hash), null));
            JSONArray cands = j.optJSONArray("candidates");
            if (cands == null || cands.length() == 0) return lyricObj("", "");
            JSONObject c = cands.optJSONObject(0);
            if (c == null) return lyricObj("", "");
            String id = c.optString("id", "");
            String key = c.optString("accesskey", "");
            String d = get("http://lyrics.kugou.com/download?ver=1&client=pc&id=" + enc(id) + "&accesskey=" + enc(key) + "&fmt=lrc&charset=utf8", null);
            JSONObject dj = wrapObj(d);
            String content = dj.optString("content", "");
            if (content.isEmpty()) return lyricObj("", "");
            byte[] raw = java.util.Base64.getDecoder().decode(content);
            return lyricObj(new String(raw, StandardCharsets.UTF_8).replace("\uFEFF", ""), "");
        } catch (Exception e) {
            return lyricObj("", "");
        }
    }

    /* ------------------------------ 咪咕 ------------------------------ */

    public static JSONArray miguSearch(String kw, int limit, int page) throws Exception {
        String sw = "{\"song\":1,\"album\":0,\"singer\":0,\"tagSong\":1,\"mv\":0,\"playlist\":0,\"manSong\":0}";
        String url = "https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?text=" + enc(kw) + "&pageNo=" + page + "&pageSize=" + limit + "&searchSwitch=" + enc(sw);
        JSONObject j = wrapObj(get(url, "https://music.migu.cn/"));
        JSONObject d = j.optJSONObject("songResultData");
        JSONArray res = d != null ? d.optJSONArray("result") : null;
        List<JSONObject> out = new ArrayList<>();
        if (res == null) return toArray(out);
        for (int i = 0; i < res.length() && out.size() < limit; i++) {
            JSONObject m = res.optJSONObject(i);
            if (m == null) continue;
            String cid = m.optString("copyrightId", "");
            if (cid.isEmpty()) cid = m.optString("contentId", "");
            if (cid.isEmpty()) continue;
            String name = m.optString("name", "");
            String artist = joinNames(m.optJSONArray("singers"), "name", " / ");
            JSONArray albums = m.optJSONArray("albums");
            JSONObject al = albums != null && albums.length() > 0 ? albums.optJSONObject(0) : null;
            String album = al != null ? al.optString("name", "") : "";
            String albumId = al != null ? al.optString("id", "") : "";
            // 封面：优先 imgSizeType=02，否则取第一张
            String cover = "";
            JSONArray imgs = m.optJSONArray("imgItems");
            if (imgs != null) {
                for (int k = 0; k < imgs.length(); k++) {
                    JSONObject im = imgs.optJSONObject(k);
                    if (im == null) continue;
                    String u = im.optString("img", "");
                    if (u.isEmpty()) continue;
                    if (cover.isEmpty()) cover = u;
                    if ("02".equals(im.optString("imgSizeType", ""))) { cover = u; break; }
                }
            }
            // 时长：由各码率文件大小估算
            long dur = 0;
            JSONArray rates = m.optJSONArray("rateFormats");
            if (rates != null) {
                for (int k = 0; k < rates.length(); k++) {
                    JSONObject rf = rates.optJSONObject(k);
                    if (rf == null) continue;
                    String ft = rf.optString("formatType", rf.optString("rate", ""));
                    long kbps = "LQ".equals(ft) ? 64 : ("PQ".equals(ft) ? 128 : ("HQ".equals(ft) ? 320 : ("SQ".equals(ft) ? 1000 : 0)));
                    if (kbps == 0) continue;
                    double size = 0;
                    try { size = Double.parseDouble(rf.optString("size", "0")); } catch (Exception e) { size = 0; }
                    long ms = Math.round(size * 8 / kbps);
                    if (ms > 15000 && ms < 1800000) { dur = ms; break; }
                }
            }
            JSONObject info = new JSONObject();
            info.put("copyrightId", cid);
            info.put("songmid", cid);
            info.put("id", cid);
            info.put("source", "mg");
            info.put("name", name);
            info.put("singer", artist);
            info.put("albumName", album);
            info.put("img", cover);
            info.put("mgId", m.optString("id", ""));
            info.put("contentId", m.optString("contentId", ""));
            info.put("albumId", albumId);
            info.put("lyricUrl", m.optString("lyricUrl", ""));
            info.put("duration", dur);
            info.put("interval", fmtInterval(dur));
            out.add(track("mg", cid, name, artist, album, dur, cover, info));
        }
        return toArray(out);
    }

    public static JSONObject miguLyric(String lyricUrl) {
        try {
            if (lyricUrl == null || lyricUrl.isEmpty()) return lyricObj("", "");
            String text = get(lyricUrl, "https://music.migu.cn/");
            return lyricObj(text, "");
        } catch (Exception e) {
            return lyricObj("", "");
        }
    }

    /* ------------------------------ 聚合：实时热榜 ------------------------------ */

    public static JSONObject realtime(int limit) throws Exception {
        limit = Math.max(6, Math.min(200, limit <= 0 ? 24 : limit));
        final int per = Math.max(16, Math.min(40, (limit + 3) / 4 + 10));
        ExecutorService pool = Executors.newFixedThreadPool(5);
        try {
            List<Future<JSONArray>> fs = new ArrayList<>();
            fs.add(pool.submit(() -> qqTopList(4, per)));
            fs.add(pool.submit(() -> kuwoBang(93, per)));
            fs.add(pool.submit(() -> kugouRank(6666, per)));
            fs.add(pool.submit(() -> neteaseTopList(3778678, per)));
            fs.add(pool.submit(() -> qqHotKey()));
            JSONArray[] arrs = new JSONArray[4];
            for (int i = 0; i < 4; i++) {
                try { arrs[i] = fs.get(i).get(); } catch (Exception e) { arrs[i] = new JSONArray(); }
            }
            JSONArray keywords = new JSONArray();
            try { keywords = fs.get(4).get(); } catch (Exception e) { /* ignore */ }
            int total = 0;
            for (JSONArray a : arrs) total = Math.max(total, a.length());
            if (total == 0) throw new IOException("实时榜单暂时不可用，请检查网络后重试");
            List<JSONObject> merged = new ArrayList<>();
            for (int i = 0; i < total; i++) {
                for (JSONArray a : arrs) {
                    JSONObject t = a.optJSONObject(i);
                    if (t != null) merged.add(t);
                }
            }
            JSONArray list = new JSONArray();
            Set<String> seenKey = new HashSet<>();
            Set<String> seenName = new HashSet<>();
            for (JSONObject t : merged) {
                String key = t.optString("key", "");
                if (key.isEmpty()) continue;
                String norm = (t.optString("name", "") + "|" + t.optString("artist", "").split(" / ")[0]).toLowerCase().replaceAll("\\s+", "");
                if (seenKey.contains(key) || seenName.contains(norm)) continue;
                seenKey.add(key);
                seenName.add(norm);
                list.put(t);
                if (list.length() >= limit) break;
            }
            JSONArray kw = new JSONArray();
            for (int i = 0; i < keywords.length() && i < 10; i++) kw.put(keywords.optString(i, ""));
            JSONObject out = new JSONObject();
            out.put("list", list);
            out.put("keywords", kw);
            out.put("updatedAt", System.currentTimeMillis());
            return out;
        } finally {
            pool.shutdownNow();
        }
    }

    /* ------------------------------ 播放链接解析 ------------------------------ */

    static String wyUrl(String id, int br) {
        try {
            String body = get("https://music.163.com/api/song/enhance/player/url?ids=[" + id + "]&br=" + br, "https://music.163.com/");
            JSONObject j = wrapObj(body);
            JSONArray data = j.optJSONArray("data");
            if (data != null && data.length() > 0) {
                JSONObject o = data.optJSONObject(0);
                String u = o != null ? o.optString("url", "") : "";
                if (u.startsWith("http")) {
                    if (u.startsWith("http://")) u = "https://" + u.substring(7);
                    return u;
                }
            }
        } catch (Exception e) { /* ignore */ }
        return "";
    }

    static String resolveWy(JSONObject info, String quality) {
        String id = info.optString("songmid", info.optString("id", ""));
        if (id.isEmpty()) return "";
        int br = ("flac".equalsIgnoreCase(quality) || "sq".equalsIgnoreCase(quality)) ? 999000 : ("320k".equalsIgnoreCase(quality) ? 320000 : 128000);
        String u = wyUrl(id, br);
        if (u.isEmpty() && br != 128000) u = wyUrl(id, 128000);
        if (u.isEmpty()) u = "https://music.163.com/song/media/outer/url?id=" + id + ".mp3";
        return u;
    }

    static String resolveKw(JSONObject info) {
        String rid = info.optString("songmid", info.optString("id", ""));
        if (rid.isEmpty()) return "";
        try {
            String t = get("https://antiserver.kuwo.cn/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_" + rid, "http://www.kuwo.cn/").trim();
            if (t.startsWith("http")) return t;
        } catch (Exception e) { /* fallback */ }
        try {
            String t = get("http://nmobi.kuwo.cn/mobi.s?f=web&source=jiakong&type=convert_url_with_sign&br=128kmp3&rid=" + rid, "http://www.kuwo.cn/").trim();
            JSONObject j = wrapObj(t);
            String u = j.optString("url", "");
            if (u.startsWith("http")) {
                if (u.startsWith("http://")) u = "https://" + u.substring(7);
                return u;
            }
        } catch (Exception e) { /* fallback */ }
        return "";
    }

    static String resolveTx(JSONObject info) {
        String mid = info.optString("songmid", info.optString("id", ""));
        if (mid.isEmpty()) mid = info.optString("strMediaMid", info.optString("media_mid", ""));
        if (mid.isEmpty()) return "";
        String guid = String.valueOf(1000000000L + (long) (Math.random() * 899999999L));
        String body = "{\"req_0\":{\"module\":\"vkey.GetVkeyServer\",\"method\":\"CgiGetVkey\",\"param\":{\"guid\":\""
                + guid + "\",\"songmid\":[\"" + mid + "\"],\"songtype\":[0],\"uin\":\"0\",\"loginflag\":1,\"platform\":\"20\"}},\"comm\":{\"uin\":0,\"format\":\"json\",\"ct\":24,\"cv\":0}}";
        try {
            Resp r = request("https://u.y.qq.com/cgi-bin/musicu.fcg", "POST", "https://y.qq.com/", null, body, "application/json", TIMEOUT);
            JSONObject j = wrapObj(r.body);
            JSONObject req0 = j.optJSONObject("req_0");
            JSONObject data = req0 != null ? req0.optJSONObject("data") : null;
            if (data != null) {
                JSONArray sip = data.optJSONArray("sip");
                String base = sip != null && sip.length() > 0 ? sip.optString(0, "") : "https://isure.stream.qqmusic.qq.com/";
                JSONArray mi = data.optJSONArray("midurlinfo");
                if (mi != null && mi.length() > 0) {
                    JSONObject first = mi.optJSONObject(0);
                    String purl = first != null ? first.optString("purl", "") : "";
                    if (!purl.isEmpty()) {
                        if (purl.startsWith("http")) return purl;
                        return base + purl;
                    }
                }
            }
        } catch (Exception e) { /* fallthrough */ }
        return "";
    }

    static String resolveKg(JSONObject info) {
        String hash = info.optString("hash", info.optString("songmid", info.optString("id", "")));
        if (hash.isEmpty()) return "";
        String midHex = md5Hex(String.valueOf(System.currentTimeMillis()) + Math.random());
        try {
            String url = "https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=" + hash + "&mid=" + midHex + "&platid=4&album_id="
                    + enc(info.optString("albumId", "")) + "&_=" + System.currentTimeMillis();
            Resp r = request(url, "GET", "https://www.kugou.com/", "kg_mid=" + midHex, null, null, TIMEOUT);
            JSONObject j = wrapObj(r.body);
            JSONObject data = j.optJSONObject("data");
            if (data != null) {
                String u = data.optString("url", "");
                if (u.isEmpty()) u = data.optString("play_url", "");
                if (u.startsWith("http")) {
                    if (u.startsWith("http://")) u = "https://" + u.substring(7);
                    return u;
                }
            }
        } catch (Exception e) { /* fallback */ }
        try {
            String body = get("http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=" + hash, "https://m.kugou.com/");
            JSONObject j = wrapObj(body);
            String u = j.optString("url", "");
            if (u.startsWith("http://")) u = "https://" + u.substring(7);
            if (u.startsWith("http")) return u;
        } catch (Exception e) { /* ignore */ }
        return "";
    }

    public static JSONObject resolveUrl(String platform, JSONObject info, String quality) throws Exception {
        if (info == null) info = new JSONObject();
        String url = "";
        if ("wy".equals(platform)) url = resolveWy(info, quality);
        else if ("kw".equals(platform)) url = resolveKw(info);
        else if ("tx".equals(platform)) url = resolveTx(info);
        else if ("kg".equals(platform)) url = resolveKg(info);
        else if ("mg".equals(platform)) throw new IOException("咪咕音源安卓端暂不支持解析播放链接");
        else throw new IOException("不支持的播放平台：" + platform);
        if (url == null || url.isEmpty()) throw new IOException("音源没有返回可用的播放链接（可能受版权限制或该音质不可用）");
        JSONObject out = new JSONObject();
        out.put("url", url);
        out.put("sourceId", platform);
        out.put("sourceName", platformName(platform));
        return out;
    }

    public static String platformName(String p) {
        if ("wy".equals(p)) return "网易云";
        if ("tx".equals(p)) return "QQ音乐";
        if ("kw".equals(p)) return "酷我";
        if ("kg".equals(p)) return "酷狗";
        if ("mg".equals(p)) return "咪咕";
        if ("demo".equals(p)) return "示例音源";
        if ("local".equals(p)) return "本地";
        return p;
    }

    /* ------------------------------ 歌词统一入口 ------------------------------ */

    public static JSONObject lyric(String platform, JSONObject info) {
        if (info == null) info = new JSONObject();
        try {
            if ("wy".equals(platform)) return neteaseLyric(info.optString("songmid", info.optString("id", "")));
            if ("tx".equals(platform)) return qqLyric(info.optString("songmid", info.optString("id", "")));
            if ("kg".equals(platform)) return kugouLyric(info.optString("hash", info.optString("songmid", info.optString("id", ""))));
            if ("mg".equals(platform)) return miguLyric(info.optString("lyricUrl", ""));
            if ("kw".equals(platform)) {
                JSONObject r = kuwoLyric(info.optString("songmid", info.optString("id", "")));
                if (!r.optString("lyric", "").isEmpty()) return r;
                // 回退：按歌名+歌手搜索 QQ 音乐取第一首歌词
                try {
                    String kw = (info.optString("name", "") + " " + info.optString("singer", "")).trim();
                    if (!kw.isEmpty()) {
                        JSONArray list = qqSearch(kw, 1, 1);
                        if (list.length() > 0) {
                            JSONObject t = list.optJSONObject(0);
                            return qqLyric(t.optString("id", ""));
                        }
                    }
                } catch (Exception e) { /* ignore */ }
            }
        } catch (Exception e) { /* ignore */ }
        return lyricObj("", "");
    }
}
