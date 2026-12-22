package com.music.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * 安卓前台播放服务：保持进程存活、持有 WakeLock、提供通知栏 / 锁屏媒体控制。
 * 真正的音频解码仍在 WebView 的 HTML5 Audio 中，本服务通过 EchoBridge 向页面派发 media:key 事件。
 */
public class PlaybackService extends Service {
    private static final String CHANNEL_ID = "echo_playback";
    private static final int NOTIF_ID = 0xEC40;
    // 暂停后保留通知/前台服务的宽限期：覆盖切歌加载的短暂 playing=false，也方便用户从通知栏恢复
    private static final long PAUSE_GRACE_MS = 10 * 60 * 1000L;

    public static final String ACTION_UPDATE = "com.music.app.action.PLAYBACK_UPDATE";
    public static final String ACTION_PLAY = "com.music.app.action.PLAYBACK_PLAY";
    public static final String ACTION_PAUSE = "com.music.app.action.PLAYBACK_PAUSE";
    public static final String ACTION_NEXT = "com.music.app.action.PLAYBACK_NEXT";
    public static final String ACTION_PREV = "com.music.app.action.PLAYBACK_PREV";
    public static final String ACTION_STOP = "com.music.app.action.PLAYBACK_STOP";

    private static final Object LOCK = new Object();
    private static PlaybackService instance;
    private static EchoBridge sBridge;
    private static boolean sPlaying = false;
    private static String sTitle = "";
    private static String sArtist = "";

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private NotificationManager nm;
    private boolean fgStarted = false;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private final Runnable stopTask = new Runnable() {
        @Override
        public void run() {
            boolean playing;
            synchronized (LOCK) { playing = sPlaying; }
            if (playing) return;
            releaseWake();
            try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Throwable t) { /* ignore */ }
            stopSelf();
        }
    };

    /* ------------------------------ 静态入口 ------------------------------ */

    public static void setBridge(EchoBridge b) {
        synchronized (LOCK) { sBridge = b; }
    }

    /** 由渲染层 tray:state 调用：同步播放状态 / 歌曲信息，必要时拉起前台服务 */
    public static void update(Context ctx, boolean playing, String title, String artist) {
        PlaybackService svc;
        synchronized (LOCK) {
            sPlaying = playing;
            sTitle = title == null ? "" : title;
            sArtist = artist == null ? "" : artist;
            svc = instance;
        }
        if (svc != null) {
            svc.handler.post(svc::applyState);
            return;
        }
        if (!playing) return; // 未在播放且服务未运行：不需要拉起
        try {
            Intent i = new Intent(ctx, PlaybackService.class).setAction(ACTION_UPDATE);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable t) {
            // Android 12+ 后台启动前台服务受限时忽略，WebView 仍会继续播放
        }
    }

    /** Activity 销毁时停止服务，避免通知栏残留 */
    public static void shutdown() {
        PlaybackService svc;
        synchronized (LOCK) { svc = instance; }
        if (svc == null) return;
        svc.handler.post(() -> {
            svc.releaseWake();
            try { svc.stopForeground(STOP_FOREGROUND_REMOVE); } catch (Throwable t) { /* ignore */ }
            svc.stopSelf();
        });
    }

    /* ------------------------------ 生命周期 ------------------------------ */

    @Override
    public void onCreate() {
        super.onCreate();
        synchronized (LOCK) { instance = this; }
        nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        ensureChannel();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "EchoMusic:playback");
            wakeLock.setReferenceCounted(false);
        }
        session = new MediaSession(this, "EchoMusic");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { sendKey("play", true); }
            @Override public void onPause() { sendKey("pause", false); }
            @Override public void onSkipToNext() { sendKey("next", null); }
            @Override public void onSkipToPrevious() { sendKey("prev", null); }
            @Override public void onStop() { sendKey("stop", false); }
        });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_PLAY.equals(action)) {
            sendKey("play", true);
        } else if (ACTION_PAUSE.equals(action)) {
            sendKey("pause", false);
        } else if (ACTION_NEXT.equals(action)) {
            sendKey("next", null);
        } else if (ACTION_PREV.equals(action)) {
            sendKey("prev", null);
        } else if (ACTION_STOP.equals(action)) {
            sendKey("stop", false);
        } else {
            applyState();
        }
        return START_NOT_STICKY;
    }

    @Override
    public android.os.IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        releaseWake();
        try {
            if (session != null) {
                session.setActive(false);
                session.release();
            }
        } catch (Throwable t) { /* ignore */ }
        session = null;
        synchronized (LOCK) {
            if (instance == this) instance = null;
        }
        super.onDestroy();
    }

    /* ------------------------------ 状态同步 ------------------------------ */

    private void sendKey(String action, Boolean playingHint) {
        if (playingHint != null) {
            synchronized (LOCK) { sPlaying = playingHint; }
            applyState();
        }
        EchoBridge b;
        synchronized (LOCK) { b = sBridge; }
        if (b != null) b.emitMediaKey(action);
    }

    private void applyState() {
        handler.removeCallbacks(stopTask);
        boolean playing;
        String title, artist;
        synchronized (LOCK) {
            playing = sPlaying;
            title = sTitle;
            artist = sArtist;
        }
        Notification n = buildNotification(playing, title, artist);
        if (playing) {
            acquireWake();
            try {
                if (!fgStarted) {
                    if (Build.VERSION.SDK_INT >= 29) {
                        startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                    } else {
                        startForeground(NOTIF_ID, n);
                    }
                    fgStarted = true;
                } else {
                    nm.notify(NOTIF_ID, n);
                }
            } catch (Throwable t) { /* ignore */ }
        } else {
            releaseWake();
            if (!fgStarted) {
                // 由 startForegroundService 拉起后立即暂停：仍需满足 5 秒内 startForeground 的限制
                try {
                    if (Build.VERSION.SDK_INT >= 29) {
                        startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                    } else {
                        startForeground(NOTIF_ID, n);
                    }
                    fgStarted = true;
                } catch (Throwable t) { /* ignore */ }
            } else {
                try { nm.notify(NOTIF_ID, n); } catch (Throwable t) { /* ignore */ }
            }
            handler.postDelayed(stopTask, PAUSE_GRACE_MS);
        }
        updateSession(playing, title, artist);
    }

    private void updateSession(boolean playing, String title, String artist) {
        if (session == null) return;
        try {
            MediaMetadata md = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                    .build();
            session.setMetadata(md);
            PlaybackState.Builder sb = new PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT
                            | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP);
            sb.setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                    PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f);
            session.setPlaybackState(sb.build());
        } catch (Throwable t) { /* ignore */ }
    }

    private void acquireWake() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(12 * 60 * 60 * 1000L);
        } catch (Throwable t) { /* ignore */ }
    }

    private void releaseWake() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable t) { /* ignore */ }
    }

    /* ------------------------------ 通知与通道 ------------------------------ */

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26 || nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "播放控制", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("显示正在播放的歌曲并提供上一首 / 播放暂停 / 下一首控制");
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private PendingIntent serviceIntent(String action, int reqCode) {
        Intent i = new Intent(this, PlaybackService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private Notification buildNotification(boolean playing, String title, String artist) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent content = PendingIntent.getActivity(this, 0, open, flags);

        PendingIntent prev = serviceIntent(ACTION_PREV, 1);
        PendingIntent toggle = serviceIntent(playing ? ACTION_PAUSE : ACTION_PLAY, 2);
        PendingIntent next = serviceIntent(ACTION_NEXT, 3);
        PendingIntent del = serviceIntent(ACTION_STOP, 4);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_music)
                .setContentTitle(title == null || title.isEmpty() ? "Echo Music" : title)
                .setContentText(artist == null || artist.isEmpty() ? "正在播放" : artist)
                .setContentIntent(content)
                .setDeleteIntent(del)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(playing)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "上一首", prev).build())
                .addAction(new Notification.Action.Builder(
                        playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                        playing ? "暂停" : "播放", toggle).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "下一首", next).build());
        try {
            if (session != null) {
                b.setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
            }
        } catch (Throwable t) { /* ignore */ }
        return b.build();
    }
}
