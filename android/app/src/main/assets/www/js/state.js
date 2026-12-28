(function () {
  window.E = window.E || {};
  const U = E.util;

  const ACCENTS = [
    { name: '经典红', value: '#ec4141' },
    { name: '落日橙', value: '#f56c3c' },
    { name: '琥珀黄', value: '#e09a12' },
    { name: '青柠绿', value: '#2fa85a' },
    { name: '湖水青', value: '#10a9a6' },
    { name: '天空蓝', value: '#2f8fff' },
    { name: '靛蓝', value: '#5a67f2' },
    { name: '紫罗兰', value: '#8b5cf6' },
    { name: '樱粉', value: '#ff5c8a' },
    { name: '石墨灰', value: '#5b6472' },
  ];
  const QUALITIES = [
    { id: '128k', label: '标准', desc: '128kbps · 体积小，省空间' },
    { id: '320k', label: '较高', desc: '320kbps · 音质与体积均衡' },
    { id: 'flac', label: '无损', desc: 'FLAC · 无损音质，需音源支持' },
  ];
  const MODES = ['loop', 'one', 'shuffle', 'order'];
  const MODE_META = {
    loop: { icon: 'loop', label: '列表循环' },
    one: { icon: 'loop-one', label: '单曲循环' },
    shuffle: { icon: 'shuffle', label: '随机播放' },
    order: { icon: 'order', label: '顺序播放' },
  };

  function defaults() {
    return {
      settings: {
        theme: 'light', accent: '#ec4141', playQuality: '320k', downloadQuality: '320k', downloadDir: '',
        desktopLyric: false, volume: 0.8, muted: false, mode: 'loop', searchPlatform: 'wy', heartMode: false,
        closeToTray: true, minimizeToTray: false, mediaKeys: true,
        playbackRate: 1, lyricOffsetMs: 0, eqPreset: 'off', loudnessNormalize: true,
        lyricFontSize: 34, lyricFontWeight: 700, lyricAlign: 'auto',
        coverTint: true, playerBg: 'flow',
        autoSwitchSource: true, updateCheckedAt: 0,
      },
      liked: [], recent: [], playlists: [], localFolders: [], localTracks: [], downloads: [],
      wyLiked: [], wyLikedPid: '', wyLikedAt: 0, wyTotal: 0,
      disliked: [], customLyrics: {}, stats: { plays: 0, seconds: 0, daily: {}, dailySec: {}, tracks: {} },
      queue: [], currentIndex: -1, currentKey: '', position: 0,
    };
  }
  const S = defaults();
  let saveTimer = null;
  const listeners = {};

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function emit(evt, data) {
    (listeners[evt] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
  }

  /** 持久化的精简曲目（去除运行期字段） */
  function slim(t) {
    if (!t || typeof t !== 'object') return null;
    const o = {
      key: t.key, source: t.source, id: t.id, name: t.name || '未知歌曲', artist: t.artist || '未知歌手',
      album: t.album || '', duration: t.duration || 0, cover: t.cover || '', info: t.info || null,
    };
    if (t.source === 'local') { o.url = t.url; o.localPath = t.localPath; o.format = t.format || ''; o.bitrate = t.bitrate || 0; o.size = t.size || 0; o.lyric = t.lyric || undefined; o.gain = t.gain || undefined; o.addedAt = t.addedAt || 0; }
    if (t.source === 'demo' && t.url) o.url = t.url;
    return o;
  }

  function snapshot() {
    return {
      settings: Object.assign({}, S.settings),
      liked: S.liked, recent: S.recent, playlists: S.playlists, localFolders: S.localFolders,
      localTracks: S.localTracks.map(slim), downloads: S.downloads.map(slim),
      disliked: S.disliked, customLyrics: S.customLyrics, stats: S.stats,
      wyLiked: S.wyLiked, wyLikedPid: S.wyLikedPid, wyLikedAt: S.wyLikedAt, wyTotal: S.wyTotal,
      queue: S.queue.map(slim), currentIndex: S.currentIndex, currentKey: S.currentKey, position: S.position,
    };
  }
  function saveNow() {
    if (!window.echoAPI) return;
    try { window.echoAPI.invoke('store:save', snapshot()); } catch (e) { /* ignore */ }
  }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 260); }

  function init(data) {
    const d = defaults();
    data = data && typeof data === 'object' ? data : {};
    Object.assign(S.settings, d.settings, data.settings || {});
    ['liked', 'recent', 'playlists', 'localFolders', 'localTracks', 'downloads', 'queue'].forEach(k => {
      S[k] = Array.isArray(data[k]) ? data[k].filter(Boolean) : [];
    });
    S.playlists.forEach(p => { if (!p.id) p.id = U.uid('pl'); if (!Array.isArray(p.tracks)) p.tracks = []; if (!p.createdAt) p.createdAt = Date.now(); });
    S.liked = S.liked.filter(t => t && t.key);
    S.wyLiked = Array.isArray(data.wyLiked) ? data.wyLiked.filter(t => t && t.key) : [];
    S.wyLikedPid = data.wyLikedPid ? String(data.wyLikedPid) : '';
    S.wyLikedAt = Number(data.wyLikedAt) || 0;
    S.wyTotal = Number(data.wyTotal) || 0;
    S.recent = S.recent.filter(t => t && t.key);
    S.queue = S.queue.filter(t => t && t.key);
    S.disliked = Array.isArray(data.disliked) ? data.disliked.filter(x => typeof x === 'string') : [];
    S.customLyrics = data.customLyrics && typeof data.customLyrics === 'object' ? data.customLyrics : {};
    const st = data.stats && typeof data.stats === 'object' ? data.stats : {};
    S.stats = {
      plays: Number(st.plays) || 0, seconds: Number(st.seconds) || 0,
      daily: st.daily && typeof st.daily === 'object' ? st.daily : {},
      dailySec: st.dailySec && typeof st.dailySec === 'object' ? st.dailySec : {},
      tracks: st.tracks && typeof st.tracks === 'object' ? st.tracks : {},
    };
    S.currentIndex = Number.isInteger(data.currentIndex) ? data.currentIndex : -1;
    if (S.currentIndex >= S.queue.length) S.currentIndex = S.queue.length ? 0 : -1;
    S.currentKey = data.currentKey || '';
    S.position = Number(data.position) || 0;
    if (!MODES.includes(S.settings.mode)) S.settings.mode = 'loop';
    S.settings.volume = Math.max(0, Math.min(1, Number(S.settings.volume)));
    if (!S.settings.accent) S.settings.accent = '#ec4141';
    applyTheme();
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const fn = () => { if (S.settings.theme === 'auto') { applyTheme(); emit('theme'); } };
      if (mq.addEventListener) mq.addEventListener('change', fn); else if (mq.addListener) mq.addListener(fn);
    }
    window.addEventListener('beforeunload', () => { clearTimeout(saveTimer); saveNow(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
  }

  function resolvedTheme() {
    const m = S.settings.theme;
    if (m === 'auto') return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    return m === 'dark' ? 'dark' : 'light';
  }
  function applyTheme() {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme();
    root.style.setProperty('--accent', S.settings.accent || '#ec4141');
  }
  function setTheme(mode) { if (!['light', 'dark', 'auto'].includes(mode)) return; S.settings.theme = mode; applyTheme(); save(); emit('theme'); }
  function setAccent(hex) { if (!/^#[0-9a-fA-F]{6}$/.test(String(hex || ''))) return; S.settings.accent = hex.toLowerCase(); applyTheme(); save(); emit('theme'); }

  /* ---------- 曲库操作 ---------- */
  function isLiked(key) { return S.liked.some(t => t.key === key); }
  function toggleLike(track) {
    if (!track || !track.key) return false;
    const i = S.liked.findIndex(t => t.key === track.key);
    let liked;
    if (i >= 0) { S.liked.splice(i, 1); liked = false; }
    else { S.liked.unshift(slim(track)); liked = true; }
    save(); emit('liked', { track, liked });
    return liked;
  }
  function pushRecent(track) {
    if (!track || !track.key) return;
    const i = S.recent.findIndex(t => t.key === track.key);
    if (i >= 0) S.recent.splice(i, 1);
    S.recent.unshift(slim(track));
    if (S.recent.length > 100) S.recent.length = 100;
    save(); emit('recent');
  }
  function findInLibrary(key) {
    if (!key) return null;
    const pools = [S.queue, S.liked, S.recent, S.localTracks, S.downloads];
    S.playlists.forEach(p => pools.push(p.tracks));
    for (const pool of pools) { const t = pool.find(x => x && x.key === key); if (t) return t; }
    return null;
  }
  function createPlaylist(name) {
    const pl = { id: U.uid('pl'), name: String(name || '').trim().slice(0, 40) || '新建歌单', tracks: [], createdAt: Date.now() };
    S.playlists.push(pl); save(); emit('playlists');
    return pl;
  }
  function renamePlaylist(id, name) {
    const pl = S.playlists.find(p => p.id === id);
    if (!pl) return false;
    pl.name = String(name || '').trim().slice(0, 40) || pl.name; save(); emit('playlists'); return true;
  }
  function deletePlaylist(id) {
    const i = S.playlists.findIndex(p => p.id === id);
    if (i < 0) return false;
    S.playlists.splice(i, 1); save(); emit('playlists'); return true;
  }
  function playlistAdd(id, track) {
    const pl = S.playlists.find(p => p.id === id);
    if (!pl || !track) return 'missing';
    if (pl.tracks.some(t => t.key === track.key)) return 'dup';
    pl.tracks.push(slim(track)); save(); emit('playlists'); return 'ok';
  }
  function playlistRemove(id, key) {
    const pl = S.playlists.find(p => p.id === id);
    if (!pl) return false;
    const i = pl.tracks.findIndex(t => t.key === key);
    if (i < 0) return false;
    pl.tracks.splice(i, 1); save(); emit('playlists'); return true;
  }

  /* ---------- 不感兴趣 / 听歌统计 / 自定义歌词 ---------- */
  function isDisliked(key) { return !!key && S.disliked.includes(key); }
  function toggleDislike(track) {
    if (!track || !track.key) return false;
    const i = S.disliked.indexOf(track.key);
    let disliked;
    if (i >= 0) { S.disliked.splice(i, 1); disliked = false; }
    else {
      S.disliked.unshift(track.key); disliked = true;
      const li = S.liked.findIndex(t => t.key === track.key);
      if (li >= 0) { S.liked.splice(li, 1); emit('liked', { track, liked: false }); }
    }
    if (S.disliked.length > 300) S.disliked.length = 300;
    save(); emit('disliked', { track, disliked });
    return disliked;
  }
  function dayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function bumpPlay(track) {
    if (!S.stats || typeof S.stats !== 'object') S.stats = { plays: 0, seconds: 0, daily: {}, tracks: {} };
    S.stats.plays = (S.stats.plays || 0) + 1;
    const day = dayKey();
    S.stats.daily[day] = (S.stats.daily[day] || 0) + 1;
    if (track && track.key) {
      const e = S.stats.tracks[track.key] || { name: track.name || '', artist: track.artist || '', count: 0 };
      e.count = (e.count || 0) + 1;
      e.name = track.name || e.name; e.artist = track.artist || e.artist; e.source = track.source || '';
      S.stats.tracks[track.key] = e;
      const keys = Object.keys(S.stats.tracks);
      if (keys.length > 300) {
        keys.sort((a, b) => (S.stats.tracks[a].count || 0) - (S.stats.tracks[b].count || 0));
        for (let i = 0; i < keys.length - 300; i++) delete S.stats.tracks[keys[i]];
      }
    }
    save(); emit('stats');
  }
  function addListenSeconds(sec) {
    if (!(sec > 0)) return;
    if (!S.stats || typeof S.stats !== 'object') return;
    S.stats.seconds = (S.stats.seconds || 0) + sec;
    if (!S.stats.dailySec || typeof S.stats.dailySec !== 'object') S.stats.dailySec = {};
    const day = dayKey();
    S.stats.dailySec[day] = (S.stats.dailySec[day] || 0) + sec;
    if (Math.floor((S.stats.seconds || 0) / 10) !== Math.floor(((S.stats.seconds || 0) - sec) / 10)) save();
  }
  function setCustomLyric(key, data) {
    if (!key) return;
    if (data) S.customLyrics[key] = data; else delete S.customLyrics[key];
    save();
  }

  E.state = {
    S, ACCENTS, QUALITIES, MODES, MODE_META, on, emit, slim, snapshot, init, save, saveNow,
    resolvedTheme, applyTheme, setTheme, setAccent,
    isLiked, toggleLike, pushRecent, findInLibrary,
    createPlaylist, renamePlaylist, deletePlaylist, playlistAdd, playlistRemove,
    isDisliked, toggleDislike, dayKey, bumpPlay, addListenSeconds, setCustomLyric,
  };
})();
