(function () {
  window.E = window.E || {};
  const U = E.util, St = E.state, S = St.S;
  /* ---------- 音频元素：普通元素 + 均衡器元素（仅本地音源启用 EQ 时使用） ---------- */
  function makeAudio() { const a = new Audio(); a.preload = 'auto'; return a; }
  const plainAudio = makeAudio();
  let eqAudio = null, eqCtx = null, eqBands = null;
  let audio = plainAudio;            // 当前活动的音频元素
  const EQ_FREQS = [60, 230, 910, 3600, 12000];
  const EQ_PRESETS = {
    off: [0, 0, 0, 0, 0], pop: [-1, 2, 4, 3, 0], rock: [4, 2, -1, 2, 3],
    jazz: [3, 1, 0, 1, 3], classical: [3, 1, -1, 1, 3], bass: [6, 4, 1, 0, 0], vocal: [-1, 1, 3, 3, 1],
  };
  const EQ_LABELS = { off: '关闭', pop: '流行', rock: '摇滚', jazz: '爵士', classical: '古典', bass: '重低音', vocal: '人声' };
  const audioHandlers = {};
  function bind(name, fn) {
    const wrapped = ev => { if (ev && ev.target && ev.target !== audio) return; fn(ev); };
    audioHandlers[name] = wrapped;
    plainAudio.addEventListener(name, wrapped);
  }
  function bindAll(el) { Object.keys(audioHandlers).forEach(n => el.addEventListener(n, audioHandlers[n])); }

  let current = null;          // 当前曲目（S.queue 中的对象引用）
  let token = 0;               // 播放加载令牌，防竞态
  let hasLoaded = false;       // 是否已为当前曲目设置音源
  let metaReady = false;       // 元数据是否就绪
  let restoredPos = 0;         // 未加载时的续播位置（ms）
  let loading = false;         // 正在解析/缓冲
  let recentPushed = false;
  let lyricLines = [], lyricIndex = -1, lyricState = 'none', lyricToken = 0;
  let lastSavedSec = -1;
  let heartBatch = [];              // 心动模式待播推荐（网易云心动接口）
  let heartPending = null;          // 心动模式后台预取任务
  let heartAdvancing = null;        // 心动模式切歌任务（避免快速滑动并发取歌）
  let heartSeenKeys = new Set();    // 本次心动会话已推荐过的歌曲 key（严格去重）
  let heartSeenNames = new Set();   // 本次心动会话已推荐过的「歌名 + 主歌手」
  let heartSeedId = '';             // 当前心动请求的起始种子（跟随正在播放的歌曲）
  let heartStartToken = 0;          // 开启心动模式后自动起播的竞态令牌
  const heartSeedCache = new Map(); // 非网易云歌曲 -> 网易云歌曲 ID 缓存
  // 心动模式已播/已推荐历史（跨会话持久化，避免反复推荐听过的歌）
  const HEART_HISTORY_KEY = 'echo.heart.history.v2';
  const HEART_HISTORY_MAX = 400;
  let heartHistoryKeys = new Set();
  let heartHistoryNames = new Set();
  let heartHistoryLoaded = false;
  const prefetchingKeys = new Set(); // 正在预解析播放地址的曲目 key
  let failStreak = 0, failTimer = null, prewarmedKey = '', lastTickAt = 0;
  let failTriedKey = '', failTried = new Set(); // 当前曲目已失败（已排除）的音源 id
  let activeSourceId = '', activeSourceName = ''; // 当前播放链接对应的音源
  let switchInFlight = false;                   // 防止多个失败事件并发触发换源
  let wantPlay = true;                          // 用户/流程是否希望继续播放（用于换源后恢复播放）
  const listeners = {};

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function emit(evt, data) {
    (listeners[evt] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
  }
  function quality() { return S.settings.playQuality || '320k'; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* ---------- 曲目加载与播放 ---------- */
  function hardStop() {
    token++;
    loading = false;
    try { audio.pause(); } catch (e) { /* ignore */ }
    try { audio.removeAttribute('src'); audio.load(); } catch (e) { /* ignore */ }
    hasLoaded = false; metaReady = false; restoredPos = 0; current = null; recentPushed = false;
    heartBatch = [];
    heartSeenKeys.clear(); heartSeenNames.clear(); heartSeedId = '';
    failTried = new Set(); failTriedKey = ''; activeSourceId = ''; activeSourceName = ''; switchInFlight = false; wantPlay = false;
    lyricToken++; lyricLines = []; lyricIndex = -1; lyricState = 'none';
    S.position = 0; S.currentKey = ''; lastSavedSec = -1;
  }

  function resume() {
    if (!current) return;
    wantPlay = true;
    applyRate();
    const p = audio.play();
    if (p && p.catch) {
      p.catch(e => {
        if (!e || e.name === 'AbortError') return;
        if (e.name === 'NotAllowedError') { loading = false; emit('state'); U.toast('播放被系统拦截，请再点一次播放', 'info'); return; }
        if (current) handleAudioFailure('播放失败：' + ((e && e.message) || e), current);
      });
    }
  }

  async function load(track, autoplay, keepPosMs) {
    if (!track || !track.key) return;
    const my = ++token;
    current = track;
    if (failTriedKey !== track.key) { failTriedKey = track.key; failTried = new Set(); }
    activeSourceId = track._srcId || ''; activeSourceName = track._srcName || '';
    switchInFlight = false;
    wantPlay = autoplay !== false;
    hasLoaded = false; metaReady = false; restoredPos = keepPosMs > 0 ? keepPosMs : 0; recentPushed = false; loading = true; prewarmedKey = '';
    S.currentKey = track.key; if (!(keepPosMs > 0)) S.position = 0; lastSavedSec = -1;
    clearTimeout(failTimer);
    try { audio.pause(); } catch (e) { /* ignore */ }
    if (audio !== plainAudio) { try { plainAudio.pause(); } catch (e) { /* ignore */ } }
    lyricLines = []; lyricIndex = -1; lyricState = 'loading';
    emit('track', { track: track });
    emit('state');
    emit('lyric', { track: track, lines: [], state: 'loading' });
    loadLyric(track);
    St.save();
    if (S.settings.heartMode) prewarmHeart();

    let url = track.url || track._preUrl || '';
    if (!track.url && url) {
      // 使用后台预解析好的播放地址，切歌时无需再等待解析
      track.url = url;
      track._srcId = track._preSrcId || '';
      track._srcName = track._preSrcName || '';
      activeSourceId = track._srcId; activeSourceName = track._srcName;
    }
    delete track._preUrl; delete track._preSrcId; delete track._preSrcName;
    try {
      if (!url) {
        emit('stage', { text: '正在解析音源…', track: track });
        const res = await window.echoAPI.invoke('sources:resolveUrl', {
          platform: track.source, info: track.info || { id: track.id, songmid: track.id }, quality: quality(),
          exclude: Array.from(failTried),
        });
        if (my !== token) return;
        if (!res || !res.ok || !res.url) throw new Error((res && res.error) || '无法获取播放链接');
        url = res.url;
        track.url = url; // 运行期缓存
        track._srcId = res.sourceId || ''; track._srcName = res.sourceName || '';
        activeSourceId = track._srcId; activeSourceName = track._srcName;
      }
    } catch (e) {
      if (my !== token) return;
      emit('stage', { text: '', track: track });
      onPlayFailure((e && e.message) || String(e), track);
      return;
    }
    if (my !== token) return;
    emit('stage', { text: '正在缓冲音频…', track: track });
    hasLoaded = true;
    pickAudioElement(url);
    audio.src = url;
    try { audio.load(); } catch (e) { /* ignore */ }
    if (autoplay !== false) resume();
    else { loading = false; emit('state'); }
    prefetchUpcoming();
  }

  // 后台预解析某首歌的播放地址（只缓存地址，不改变队列与播放状态）
  function prefetchTrackUrl(track) {
    if (!track || !track.key || track.url || track._preUrl || prefetchingKeys.has(track.key)) return;
    const key = track.key;
    prefetchingKeys.add(key);
    try {
      Promise.resolve(window.echoAPI.invoke('sources:resolveUrl', {
        platform: track.source, info: track.info || { id: track.id, songmid: track.id }, quality: quality(), exclude: [],
      })).then(res => {
        if (res && res.ok && res.url) {
          track._preUrl = res.url;
          track._preSrcId = res.sourceId || '';
          track._preSrcName = res.sourceName || '';
        }
      }).catch(() => {}).finally(() => prefetchingKeys.delete(key));
    } catch (e) { prefetchingKeys.delete(key); }
  }

  // 预解析「下一首」的播放地址：心动模式优先下一首推荐，否则取队列下一首
  function prefetchUpcoming() {
    if (!current) return;
    if (isHeartMode() && heartBatch.length) {
      prefetchTrackUrl(heartBatch[0]);
      return;
    }
    const next = S.queue[S.currentIndex + 1];
    if (next && next.key !== current.key) prefetchTrackUrl(next);
  }

  /**
   * 以给定列表作为播放队列并播放第 index 首。
   * opts.restart: 同一首时从头播放；opts.autoplay === false 时只加载不播放。
   */
  function playList(list, index, opts) {
    opts = opts || {};
    list = (Array.isArray(list) ? list : []).filter(Boolean);
    if (!list.length) { U.toast('播放列表为空', 'info'); return; }
    index = clamp(Number(index) || 0, 0, list.length - 1);
    const t = list[index];
    const sameList = S.queue.length === list.length && S.queue.every((x, i) => x && x.key === list[i].key);
    const sameCur = !!(current && hasLoaded && current.key === t.key && S.currentKey === t.key);
    S.queue = sameList ? S.queue.slice() : list.slice();
    if (!sameList) heartBatch = [];
    if (S.settings.heartMode && !sameCur) {
      // 手动选择新歌曲时，以该歌曲重新开始心动会话
      heartBatch = [];
      heartSeenKeys.clear(); heartSeenNames.clear();
      heartSeedId = '';
      heartStartToken++;
    }
    S.currentIndex = index;
    if (sameCur) {
      S.queue[index] = current;
      St.save(); emit('queue');
      if (opts.restart) { try { audio.currentTime = 0; } catch (e) { /* ignore */ } if (audio.paused) resume(); }
      else if (audio.paused) resume();
      else { wantPlay = false; audio.pause(); }
      return;
    }
    St.save(); emit('queue');
    load(S.queue[index], opts.autoplay === false ? false : true);
  }

  function playSingle(track, opts) {
    if (!track) return;
    opts = opts || {};
    let idx = S.queue.findIndex(t => t && t.key === track.key);
    if (idx < 0) { S.queue.unshift(track); idx = 0; }
    playList(S.queue, idx, { restart: true, autoplay: opts.autoplay });
  }

  function enqueueNext(track) {
    if (!track) return;
    if (current && current.key === track.key) { U.toast('这首歌正在播放', 'info', 1600); return; }
    const exists = S.queue.findIndex(t => t && t.key === track.key);
    if (exists >= 0) {
      S.queue.splice(exists, 1);
      if (exists < S.currentIndex) S.currentIndex--;
    }
    const pos = (current && S.currentIndex >= 0) ? S.currentIndex + 1 : 0;
    S.queue.splice(pos, 0, track);
    St.save(); emit('queue');
    U.toast('已添加到下一首播放：' + track.name, 'success', 1800);
  }

  function removeAt(i) {
    const q = S.queue;
    if (i < 0 || i >= q.length) return;
    const wasCur = i === S.currentIndex;
    const wasPlaying = !audio.paused && hasLoaded;
    q.splice(i, 1);
    if (wasCur) {
      hardStop();
      if (q.length) {
        S.currentIndex = Math.min(i, q.length - 1);
        if (wasPlaying) { St.save(); emit('queue'); load(q[S.currentIndex], true); return; }
        current = q[S.currentIndex]; hasLoaded = false; restoredPos = 0;
        S.currentKey = current.key; lyricState = 'loading';
        emit('queue'); emit('track', { track: current, restored: true }); emit('state'); emit('lyric', { track: current, lines: [], state: 'loading' });
        loadLyric(current);
      } else {
        S.currentIndex = -1;
        emit('queue'); emit('track', { track: null }); emit('state'); emit('lyric', { track: null, lines: [], state: 'none' });
      }
    } else if (i < S.currentIndex) S.currentIndex--;
    St.save(); emit('queue');
  }

  function clearQueue() {
    hardStop();
    S.queue = []; S.currentIndex = -1;
    St.save();
    emit('queue'); emit('track', { track: null }); emit('state'); emit('lyric', { track: null, lines: [], state: 'none' });
  }

  function toggle() {
    if (!current) {
      if (S.queue.length) { playList(S.queue, Math.max(0, S.currentIndex >= 0 ? S.currentIndex : 0), { restart: true }); }
      else U.toast('播放队列为空，先去发现页挑一首歌吧', 'info');
      return;
    }
    if (!hasLoaded) { load(current, true); return; }
    if (audio.paused) resume(); else { wantPlay = false; audio.pause(); }
  }

  function nextNormal(auto) {
    const q = S.queue;
    if (!q.length) return;
    const mode = S.settings.mode;
    let idx;
    if (mode === 'shuffle') {
      if (q.length === 1) idx = 0;
      else { do { idx = Math.floor(Math.random() * q.length); } while (idx === S.currentIndex); }
    } else {
      idx = S.currentIndex + 1;
      if (idx >= q.length) {
        if (auto && mode === 'order') { try { audio.pause(); audio.currentTime = 0; } catch (e) { /* ignore */ } emit('state'); return; }
        idx = 0;
      }
    }
    S.currentIndex = idx;
    St.save(); emit('queue');
    load(q[idx], true);
  }

  /* ---------- 心动模式：纯网易云心动推荐（需登录网易云账号） ---------- */
  const HEART_REQ_COUNT = 20;     // 单次向网易云请求的推荐数量（接口通常返回整池候选，过滤已听后仍有充足余量）
  const HEART_BATCH_TARGET = 12;  // 库存低于该值时后台补货，保证滑动顺滑
  const HEART_BATCH_MAX = 60;     // 内存中最多缓存的推荐数量

  function isHeartMode() { return !!S.settings.heartMode; }

  function heartNameKey(t) {
    return (String((t && t.name) || '') + '|' + String((t && t.artist) || '').split(' / ')[0]).toLowerCase().replace(/\s+/g, '');
  }

  // 曲目对应的网易云歌曲 ID（非网易云曲目返回空）
  function heartNeteaseId(t) {
    if (!t) return '';
    if (t.source === 'wy' && t.id) return String(t.id);
    const m = /^wy:(\d+)$/.exec(String(t.key || ''));
    return m ? m[1] : '';
  }

  function markHeartSeen(t) {
    if (!t) return;
    if (t.key) heartSeenKeys.add(t.key);
    heartSeenNames.add(heartNameKey(t));
  }

  /* ---------- 心动历史持久化：跨会话排除已听/已推荐歌曲 ---------- */
  function loadHeartHistory() {
    if (heartHistoryLoaded) return;
    heartHistoryLoaded = true;
    try {
      const raw = localStorage.getItem(HEART_HISTORY_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.keys)) d.keys.forEach(k => { if (k) heartHistoryKeys.add(String(k)); });
      if (d && Array.isArray(d.names)) d.names.forEach(n => { if (n) heartHistoryNames.add(String(n)); });
    } catch (e) { /* ignore */ }
  }

  function persistHeartHistory() {
    try {
      const keys = Array.from(heartHistoryKeys).slice(-HEART_HISTORY_MAX);
      const names = Array.from(heartHistoryNames).slice(-HEART_HISTORY_MAX);
      localStorage.setItem(HEART_HISTORY_KEY, JSON.stringify({ keys: keys, names: names }));
    } catch (e) { /* ignore */ }
  }

  function rememberHeartHistory(t) {
    if (!t) return;
    loadHeartHistory();
    let changed = false;
    if (t.key && !heartHistoryKeys.has(t.key)) { heartHistoryKeys.add(t.key); changed = true; }
    const nk = heartNameKey(t);
    if (nk && !heartHistoryNames.has(nk)) { heartHistoryNames.add(nk); changed = true; }
    if (heartHistoryKeys.size > HEART_HISTORY_MAX) heartHistoryKeys = new Set(Array.from(heartHistoryKeys).slice(-HEART_HISTORY_MAX));
    if (heartHistoryNames.size > HEART_HISTORY_MAX) heartHistoryNames = new Set(Array.from(heartHistoryNames).slice(-HEART_HISTORY_MAX));
    if (changed) persistHeartHistory();
  }

  // 心动推荐排除集合：当前歌曲 + 播放队列 + 最近播放 + 喜欢 + 不喜欢 + 本次会话已推荐 + 历史已推荐
  function heartExclusionSets(track) {
    loadHeartHistory();
    const keys = new Set();
    const names = new Set();
    const add = t => {
      if (!t) return;
      if (t.key) keys.add(t.key);
      const nk = heartNameKey(t);
      if (nk) names.add(nk);
    };
    add(track);
    S.queue.forEach(add);
    S.recent.forEach(add);
    S.liked.forEach(add);
    S.wyLiked.forEach(add);
    S.disliked.forEach(k => { if (k) keys.add(k); });
    heartSeenKeys.forEach(k => keys.add(k));
    heartSeenNames.forEach(n => names.add(n));
    heartHistoryKeys.forEach(k => keys.add(k));
    heartHistoryNames.forEach(n => names.add(n));
    return { keys: keys, names: names };
  }

  function isHeartExcluded(t, ex) {
    if (!t || !t.key) return true;
    if (ex.keys.has(t.key)) return true;
    return ex.names.has(heartNameKey(t));
  }

  // 备用网易云种子：当前歌曲取不到新歌时，从喜欢/最近里挑几首继续请求
  function pickSpareHeartSeeds(exceptId) {
    const pool = [];
    if (Array.isArray(S.wyLiked)) pool.push(...S.wyLiked);
    if (Array.isArray(S.liked)) pool.push(...S.liked);
    if (Array.isArray(S.recent)) pool.push(...S.recent);
    const out = [];
    pool.forEach(t => {
      const id = heartNeteaseId(t);
      if (!id || id === exceptId) return;
      if (out.indexOf(id) >= 0) return;
      out.push(id);
    });
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out.slice(0, 4);
  }

  // 解析当前曲目对应的网易云歌曲 ID：网易云曲目直接使用；其他平台仅接受「歌名 + 歌手」严格匹配
  async function resolveNeteaseSeed(track) {
    if (!track) return '';
    if (track.source === 'wy' && track.id) return String(track.id);
    if (track.key && heartSeedCache.has(track.key)) return heartSeedCache.get(track.key);
    const artist = String(track.artist || '').split(' / ')[0].trim();
    const keyword = [track.name, artist && artist !== '未知歌手' ? artist : ''].filter(Boolean).join(' ').trim();
    if (!keyword) return '';
    try {
      const payload = { platform: 'wy', keyword, limit: 8 };
      const res = (window.EchoNetEase && EchoNetEase.searchSongs)
        ? await EchoNetEase.searchSongs(payload)
        : await window.echoAPI.invoke('sources:search', payload);
      const list = res && res.ok && Array.isArray(res.list) ? res.list : [];
      if (!list.length) return '';
      const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
      const splitArtists = s => String(s || '').toLowerCase().split(/[\/、,&，]+/).map(x => x.trim()).filter(Boolean);
      const wantName = norm(track.name);
      const wantArtists = splitArtists(artist);
      const exact = list.find(t => {
        if (!t || !t.id) return false;
        if (norm(t.name) !== wantName) return false;
        if (!wantArtists.length) return true;
        const cand = splitArtists(t.artist);
        return cand.some(a => wantArtists.some(w => a === w || a.includes(w) || w.includes(a)));
      });
      if (!exact) return '';
      const id = String(exact.id);
      if (track.key) heartSeedCache.set(track.key, id);
      return id;
    } catch (e) { return ''; }
  }

  // 单次请求网易云心动接口；fatal 表示网络层失败，继续换种子也没有意义
  async function requestHeartTracks(songId, startId) {
    const ne = window.EchoNetEase;
    if (!ne || !ne.isLoggedIn || !ne.isLoggedIn()) return { tracks: [], needLogin: true };
    let res = null;
    try { res = await ne.heartTracks({ id: songId, startId: startId || songId, count: HEART_REQ_COUNT }); } catch (e) { res = null; }
    if (!res) return { tracks: [], fatal: true };
    if (res.needLogin) return { tracks: [], needLogin: true };
    if (!res.ok) return { tracks: [], fatal: /风控|-462/.test(String(res.error || '')) };
    return { tracks: Array.isArray(res.tracks) ? res.tracks : [] };
  }

  /**
   * 从网易云取一批新推荐：
   * 以正在播放的歌曲作为心动种子（保持准确），本地按历史/最近/喜欢/队列严格去重；
   * 心动接口候选不足时用网易云每日推荐 / 推荐新音乐补充新鲜度，全程不提示失败、不退出心动模式。
   */
  async function buildHeartBatch(track) {
    if (!track) return [];
    let seedId = '';
    try { seedId = await resolveNeteaseSeed(track); } catch (e) { seedId = ''; }
    if (!seedId) return [];
    if (!heartSeedId) heartSeedId = seedId;
    const ex = heartExclusionSets(track);
    const starts = [];
    const pushStart = (songId, startId) => {
      if (!songId || !startId) return;
      const sig = songId + '|' + startId;
      if (starts.some(x => x.sig === sig)) return;
      starts.push({ sig: sig, songId: songId, startId: startId });
    };
    pushStart(seedId, heartSeedId || seedId);
    pushStart(seedId, seedId);
    pickSpareHeartSeeds(seedId).forEach(id => pushStart(id, id));

    const fresh = [];
    let needLogin = false;
    const take = t => {
      if (!t || fresh.length >= HEART_BATCH_MAX) return false;
      if (isHeartExcluded(t, ex)) return false;
      ex.keys.add(t.key); ex.names.add(heartNameKey(t));
      markHeartSeen(t);
      fresh.push(t);
      return true;
    };

    // 先走网易云心动接口，够一批新鲜候选就停止请求
    for (let i = 0; i < starts.length && fresh.length < 6; i++) {
      const at = starts[i];
      const r = await requestHeartTracks(at.songId, at.startId);
      if (r.needLogin) { needLogin = true; break; }
      if (r.fatal) break;
      (r.tracks || []).forEach(take);
    }
    if (needLogin) return [];

    // 心动接口返回的候选大多已听过：用网易云每日推荐 / 推荐新音乐补齐，保证不重复且新鲜
    const ne = window.EchoNetEase;
    if (fresh.length < 6 && ne && ne.dailyTracks) {
      try {
        const d = await ne.dailyTracks();
        if (d && d.ok && Array.isArray(d.tracks)) d.tracks.forEach(take);
      } catch (e) { /* ignore */ }
    }
    if (fresh.length < 6 && ne && ne.newSongs) {
      try {
        const d = await ne.newSongs(20);
        if (d && d.ok && Array.isArray(d.tracks)) d.tracks.forEach(take);
      } catch (e) { /* ignore */ }
    }
    return fresh;
  }

  function disableHeartModeSilently() {
    if (!S.settings.heartMode) return;
    S.settings.heartMode = false;
    heartBatch = [];
    heartSeenKeys.clear(); heartSeenNames.clear();
    heartSeedId = '';
    heartStartToken++;
    St.save();
    emit('heart', false);
    emit('state');
  }

  function prewarmHeart() {
    if (!isHeartMode() || !current || heartPending) return;
    if (heartBatch.length >= HEART_BATCH_TARGET) { prefetchUpcoming(); return; }
    heartPending = buildHeartBatch(current)
      .then(batch => {
        if (!isHeartMode() || !batch || !batch.length) return;
        const haveKeys = new Set(heartBatch.map(t => t && t.key));
        const add = batch.filter(t => t && !haveKeys.has(t.key));
        if (add.length) heartBatch = heartBatch.concat(add).slice(0, HEART_BATCH_MAX);
        prefetchUpcoming();
      })
      .catch(() => {})
      .finally(() => { heartPending = null; emit('state'); });
  }

  // 下一首：优先消费缓存；缓存空了就现场取一批；取不到时静默等待，不提示失败也不退出心动模式
  async function heartNext(auto) {
    if (!current) { nextNormal(auto); return; }
    if (heartAdvancing) { try { await heartAdvancing; } catch (e) { /* ignore */ } }
    if (!isHeartMode()) { nextNormal(auto); return; }
    const run = (async () => {
      const cur = current;
      if (!heartBatch.length && heartPending) { try { await heartPending; } catch (e) { /* ignore */ } }
      let track = heartBatch.shift() || null;
      if (!track) {
        const batch = await buildHeartBatch(cur);
        if (current !== cur) return false; // 期间用户手动切歌，放弃本次推荐
        if (batch.length) { track = batch.shift(); heartBatch = heartBatch.concat(batch).slice(0, HEART_BATCH_MAX); }
      }
      if (!track) return false;
      queueHeartTrack(track);
      return true;
    })();
    heartAdvancing = run;
    try { await run; } finally { if (heartAdvancing === run) heartAdvancing = null; }
    prewarmHeart();
  }

  // 把心动推荐插入当前曲目之后并立即播放
  function queueHeartTrack(track) {
    markHeartSeen(track);
    rememberHeartHistory(track); // 记录已播，跨会话不再重复推荐
    // 起始种子跟随实际播放的歌曲，下一轮以这首歌为基础继续推荐
    const playedId = heartNeteaseId(track);
    if (playedId) heartSeedId = playedId;
    const q = S.queue;
    const exist = q.findIndex(t => t && t.key === track.key);
    if (exist >= 0) {
      if (exist <= S.currentIndex) S.currentIndex--;
      q.splice(exist, 1);
    }
    const pos = Math.min(q.length, Math.max(0, S.currentIndex + 1));
    q.splice(pos, 0, track);
    S.currentIndex = pos;
    // 防止心动模式队列无限增长：超过上限时丢弃当前曲目之前的旧条目
    const HEART_QUEUE_MAX = 40;
    while (q.length > HEART_QUEUE_MAX && S.currentIndex > 0) { q.shift(); S.currentIndex--; }
    St.save(); emit('queue'); emit('state');
    load(track, true);
  }

  // 开启心动模式后自动播放心动歌曲：有当前曲目时以它为种子；没有时从喜欢/最近/队列里选种子
  async function autoStartHeart() {
    if (!isHeartMode()) return;
    const my = ++heartStartToken;
    const hadCurrent = !!current;
    if (!current) {
      const pool = [];
      if (Array.isArray(S.wyLiked)) pool.push(...S.wyLiked);
      if (Array.isArray(S.liked)) pool.push(...S.liked);
      if (Array.isArray(S.recent)) pool.push(...S.recent);
      if (Array.isArray(S.queue)) pool.push(...S.queue);
      const seed = pool.find(t => t && t.key && t.name) || null;
      if (!seed) {
        disableHeartModeSilently();
        U.toast('先播放或喜欢几首歌，心动模式才能为你推荐', 'info', 2200);
        return;
      }
      const qi = S.queue.findIndex(t => t && t.key === seed.key);
      if (qi >= 0) S.currentIndex = qi;
      else { S.queue.unshift(seed); S.currentIndex = 0; St.save(); emit('queue'); }
      current = seed;
      S.currentKey = seed.key;
      emit('track', { track: seed, restored: true });
      emit('state');
    }
    const seedTrack = current;
    let batch = [];
    try { batch = await buildHeartBatch(seedTrack); } catch (e) { batch = []; }
    if (my !== heartStartToken || !isHeartMode() || current !== seedTrack) return;
    const first = batch[0];
    if (!first) {
      // 暂时取不到推荐：保持心动模式继续播放当前歌曲，等下一轮补货，不弹失败提示
      if (!hadCurrent) { try { load(seedTrack, true); } catch (e) { /* ignore */ } }
      prewarmHeart();
      return;
    }
    heartBatch = batch.slice(1);
    queueHeartTrack(first);
  }

  function next(auto) {
    if (isHeartMode() && S.settings.mode !== 'one') { heartNext(auto); return; }
    nextNormal(auto);
  }

  function setHeartMode(on) {
    on = on === undefined ? !S.settings.heartMode : !!on;
    if (S.settings.heartMode === on) return on;
    if (on) {
      const loggedIn = !!(window.EchoNetEase && window.EchoNetEase.isLoggedIn && window.EchoNetEase.isLoggedIn());
      if (!loggedIn) {
        U.toast('心动模式仅使用网易云心动推荐，请先在「设置 → 网易云账号」扫码登录', 'info', 3000);
        return false;
      }
    }
    S.settings.heartMode = on;
    heartBatch = [];
    heartSeenKeys.clear();
    heartSeenNames.clear();
    heartSeedId = '';
    heartStartToken++;
    St.save();
    if (on) {
      U.toast('心动模式已开启：使用网易云心动推荐', 'success', 2200);
      autoStartHeart();
    } else {
      U.toast('已关闭心动模式', 'info', 1400);
    }
    emit('heart', on);
    emit('state');
    return on;
  }
  function toggleHeartMode() { return setHeartMode(); }

  function prev(force) {
    const q = S.queue;
    if (!q.length) return;
    if (!force && current && hasLoaded && getPosition() > 3000) { seek(0); return; }
    const mode = S.settings.mode;
    let idx;
    if (mode === 'shuffle') {
      if (q.length === 1) idx = 0;
      else { do { idx = Math.floor(Math.random() * q.length); } while (idx === S.currentIndex); }
    } else {
      idx = S.currentIndex - 1;
      if (idx < 0) idx = q.length - 1;
    }
    const wasActive = !audio.paused || loading;
    S.currentIndex = idx;
    St.save(); emit('queue');
    load(q[idx], wasActive);
  }

  function cycleMode() {
    const order = St.MODES;
    const i = order.indexOf(S.settings.mode);
    S.settings.mode = order[(i + 1) % order.length];
    St.save();
    emit('mode', S.settings.mode);
    emit('state');
    U.toast('播放模式：' + St.MODE_META[S.settings.mode].label, 'info', 1400);
  }

  function seek(ms) {
    ms = Math.max(0, Number(ms) || 0);
    if (!current) return;
    const dur = getDuration();
    if (dur > 0) ms = Math.min(ms, dur - 50);
    if (hasLoaded && metaReady) { try { audio.currentTime = ms / 1000; } catch (e) { /* ignore */ } }
    else restoredPos = ms;
    S.position = ms;
    updateLyricIndex(false);
    emit('state');
  }

  function setVolume(v) {
    v = clamp(Number(v) || 0, 0, 1);
    S.settings.volume = v;
    if (v > 0 && S.settings.muted) S.settings.muted = false;
    applyVolume(); St.save(); emit('state');
  }
  function toggleMute() {
    S.settings.muted = !S.settings.muted;
    applyVolume(); St.save(); emit('state');
  }
  function applyVolume() {
    audio.volume = clamp(S.settings.volume, 0, 1);
    audio.muted = !!S.settings.muted;
  }

  /* ---------- 歌词 ---------- */
  async function loadLyric(track) {
    const my = ++lyricToken;
    lyricLines = []; lyricIndex = -1;
    let lrc = '', tlrc = '';
    const custom = S.customLyrics && S.customLyrics[track.key];
    try {
      if (custom && custom.lyric) {
        lrc = custom.lyric; tlrc = custom.tlyric || '';
      } else if (track.source === 'local') {
        lrc = track.lyric || '';
        if (!lrc && track.localPath) {
          try { lrc = (await window.echoAPI.invoke('local:lyric', track.localPath)) || ''; } catch (e) { lrc = ''; }
        }
      } else {
        const res = await window.echoAPI.invoke('sources:lyric', { platform: track.source, info: track.info || { id: track.id, songmid: track.id } });
        if (res && res.lyric) { lrc = res.lyric; tlrc = res.tlyric || ''; }
      }
    } catch (e) { lrc = ''; }
    if (my !== lyricToken) return;
    const lines = E.lyric.parse(lrc, tlrc);
    if (my !== lyricToken) return;
    lyricLines = lines;
    lyricIndex = -1;
    lyricState = lines.length ? 'ok' : 'empty';
    track.hasLyric = lines.length > 0;
    emit('lyric', { track: track, lines: lyricLines, state: lyricState });
    updateLyricIndex(true);
  }

  function updateLyricIndex(force) {
    if (!lyricLines.length) {
      if (lyricIndex !== -1) { lyricIndex = -1; }
      if (force) emit('lyricline', { index: -1, line: null });
      return;
    }
    const pos = getPosition() + (Number(S.settings.lyricOffsetMs) || 0);
    const idx = E.lyric.findIndex(lyricLines, pos);
    if (idx !== lyricIndex || force) {
      lyricIndex = idx;
      emit('lyricline', { index: idx, line: idx >= 0 ? lyricLines[idx] : null });
    }
  }

  function getDesktopPayload() {
    const pos = getPosition(), dur = getDuration();
    const line = lyricIndex >= 0 ? lyricLines[lyricIndex] : null;
    const nextLine = lyricLines.length ? lyricLines[Math.min(lyricIndex + 1, lyricLines.length - 1)] : null;
    return {
      title: current ? current.name : '', artist: current ? current.artist : '',
      line: line ? line.text : '', trans: line ? line.trans : '',
      next: (nextLine && nextLine !== line) ? nextLine.text : '',
      playing: isPlaying(), hasLyric: lyricLines.length > 0 && lyricState === 'ok',
      progress: dur > 0 ? clamp(pos / dur * 100, 0, 100) : 0,
      accent: S.settings.accent || '#ec4141', loading: lyricState === 'loading',
    };
  }

  /* ---------- 音频事件（bind 会自动过滤非活动元素的残留事件） ---------- */
  bind('playing', () => {
    loading = false; failStreak = 0;
    emit('stage', { text: '', track: current });
    if (!recentPushed && current) {
      recentPushed = true;
      St.pushRecent(current);
      St.bumpPlay(current);
      if (!prewarmedKey) { prewarmedKey = current.key; prewarmNextUrl(); }
    }
    lastTickAt = Date.now();
    emit('state');
  });
  bind('play', () => emit('state'));
  bind('pause', () => {
    if (current && metaReady && isFinite(audio.currentTime)) { S.position = audio.currentTime * 1000; St.save(); }
    emit('state');
  });
  bind('waiting', () => { loading = true; emit('state'); });
  bind('canplay', () => { if (loading) { loading = false; emit('state'); } });
  bind('loadedmetadata', () => {
    metaReady = true;
    applyRate();
    // 咪咕等平台搜索结果可能缺少时长：用真实音频时长回填
    const durMs = Math.round((Number(audio.duration) || 0) * 1000);
    if (current && isFinite(audio.duration) && durMs > 15000 && (!current.duration || current.duration < 15000)) {
      current.duration = durMs;
      emit('track', { track: current, durationFixed: true });
    }
    if (restoredPos > 0) {
      try { audio.currentTime = restoredPos / 1000; } catch (e) { /* ignore */ }
      restoredPos = 0;
    }
    emit('state');
  });
  bind('timeupdate', () => {
    if (!metaReady) return;
    S.position = audio.currentTime * 1000;
    const now = Date.now();
    if (lastTickAt && !audio.paused) {
      const dt = (now - lastTickAt) / 1000;
      if (dt > 0 && dt < 3) St.addListenSeconds(dt);
    }
    lastTickAt = now;
    const sec = Math.floor(audio.currentTime);
    if (sec !== lastSavedSec) { lastSavedSec = sec; }
  });
  bind('ended', () => {
    if (S.settings.mode === 'one') { try { audio.currentTime = 0; } catch (e) { /* ignore */ } resume(); }
    else next(true);
  });
  bind('error', () => {
    if (!audio.getAttribute('src') || !current) return;
    if (loading || hasLoaded) {
      const code = audio.error && audio.error.code;
      handleAudioFailure(code === 4 ? '音频格式不受支持或链接已失效' : '音频加载失败，链接可能已失效或网络异常', current);
    }
  });

  /* ---------- 状态读取 ---------- */
  function getCurrent() { return current; }
  function isPlaying() { return !!(current && hasLoaded && !audio.paused && !audio.ended); }
  function isLoading() { return loading; }
  function hasSource() { return !!(current && hasLoaded && metaReady); }
  function getPosition() {
    if (hasLoaded && metaReady && isFinite(audio.currentTime)) return audio.currentTime * 1000;
    return restoredPos;
  }
  function getDuration() {
    if (hasLoaded && metaReady && isFinite(audio.duration) && audio.duration > 0) return audio.duration * 1000;
    return (current && current.duration) || 0;
  }
  function getBuffered() {
    try {
      if (hasLoaded && metaReady && audio.buffered.length && isFinite(audio.duration) && audio.duration > 0) {
        return clamp(audio.buffered.end(audio.buffered.length - 1) / audio.duration, 0, 1);
      }
    } catch (e) { /* ignore */ }
    return 0;
  }
  function getLyric() { return { lines: lyricLines, index: lyricIndex, state: lyricState }; }

  /* ---------- 音源缓存预热 / 失败自动切歌 ---------- */
  function prewarmNextUrl() {
    setTimeout(() => {
      try {
        if (!current || isHeartMode()) return;
        const q = S.queue, ni = S.currentIndex + 1;
        if (ni >= q.length) return;
        const nt = q[ni];
        if (!nt || nt.url || nt.source === 'local' || nt.source === 'demo') return;
        // 提前让主进程解析并缓存下一首的播放链接，切歌时直接命中缓存
        window.echoAPI.invoke('sources:resolveUrl', {
          platform: nt.source, info: nt.info || { id: nt.id, songmid: nt.id }, quality: quality(),
        }).catch(() => {});
      } catch (e) { /* ignore */ }
    }, 1200);
  }

  // 音频加载/播放失败：立刻排除当前音源，带 exclude 让主进程解析下一个可用音源；全部失败才跳歌
  async function handleAudioFailure(msg, track) {
    if (!track || !track.key) return;
    if (switchInFlight) return;
    if (failTriedKey !== track.key) { failTriedKey = track.key; failTried = new Set(); }
    const my = token;
    const failedId = (track && track._srcId) || activeSourceId;
    if (failedId) failTried.add(failedId);
    // 本地/示例源没有其他可切换的音源
    if (track.source === 'local' || track.source === 'demo') { onPlayFailure(msg, track); return; }
    // 让运行期缓存失效：下次重新解析，不再复用这条坏链接
    track.url = '';
    delete track._srcId; delete track._srcName;
    activeSourceId = ''; activeSourceName = '';
    switchInFlight = true;
    loading = true; emit('state');
    emit('stage', { text: '当前音源不可用，正在切换其他音源…', track });
    let res = null;
    try {
      res = await window.echoAPI.invoke('sources:resolveUrl', {
        platform: track.source, info: track.info || { id: track.id, songmid: track.id }, quality: quality(),
        exclude: Array.from(failTried),
      });
    } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    switchInFlight = false;
    if (my !== token || current !== track) return;
    if (!res || !res.ok || !res.url) {
      emit('stage', { text: '', track });
      loading = false;
      onPlayFailure((res && res.error) || msg, track);
      return;
    }
    // 换源成功：装载新链接，保持原播放意图（播放 / 暂停）
    failStreak = 0;
    track.url = res.url;
    track._srcId = res.sourceId || ''; track._srcName = res.sourceName || '';
    activeSourceId = track._srcId; activeSourceName = track._srcName;
    hasLoaded = true; metaReady = false; loading = true;
    emit('stage', { text: '正在缓冲音频…', track });
    pickAudioElement(res.url);
    audio.src = res.url;
    try { audio.load(); } catch (e) { /* ignore */ }
    U.toast('当前音源播放失败，已自动切换音源：' + (res.sourceName || res.sourceId || '其他音源'), 'info', 2200);
    if (wantPlay) resume(); else { loading = false; emit('state'); }
  }

  function onPlayFailure(msg, track) {
    const t = track || current;
    loading = false; emit('state');
    failStreak++;
    emit('error', { message: msg, track: t });
    if (failStreak >= 3) {
      failStreak = 0;
      U.toast(msg + '（连续多首播放失败，已暂停自动切歌，请检查网络或音源）', 'error', 5000);
      return;
    }
    const canSkip = S.queue.length > 1 && t && t.key;
    U.toast(msg + (canSkip ? '，即将自动播放下一首' : ''), 'error', 3600);
    if (!canSkip) return;
    clearTimeout(failTimer);
    const key = t.key;
    failTimer = setTimeout(() => {
      if (!current || current.key !== key) return;
      if (isHeartMode() && S.settings.mode !== 'one') next(true); else nextNormal(true);
    }, 1000);
  }

  /* ---------- 均衡器（仅本地 file/data/blob 音源，经 WebAudio 处理） ---------- */
  function ensureEqAudio() {
    if (!eqAudio) { eqAudio = makeAudio(); bindAll(eqAudio); }
    return eqAudio;
  }
  function startEqGraph() {
    if (!eqAudio) return;
    if (!eqCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      eqCtx = new AC();
      const src = eqCtx.createMediaElementSource(eqAudio);
      const bands = EQ_FREQS.map((f, i) => {
        const b = eqCtx.createBiquadFilter();
        b.type = i === 0 ? 'lowshelf' : (i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking');
        b.frequency.value = f;
        if (b.type === 'peaking') b.Q.value = 1.1;
        return b;
      });
      let node = src;
      bands.forEach(b => { node.connect(b); node = b; });
      node.connect(eqCtx.destination);
      eqBands = bands;
      applyEqGains();
    }
    if (eqCtx.state === 'suspended') { try { eqCtx.resume(); } catch (e) { /* ignore */ } }
  }
  function applyEqGains() {
    if (!eqBands) return;
    const g = EQ_PRESETS[S.settings.eqPreset || 'off'] || EQ_PRESETS.off;
    eqBands.forEach((b, i) => { try { b.gain.value = g[i] || 0; } catch (e) { /* ignore */ } });
  }
  function pickAudioElement(url) {
    const preset = S.settings.eqPreset || 'off';
    const localish = /^(file:|data:|blob:)/i.test(String(url || ''));
    const hasAC = typeof (window.AudioContext || window.webkitAudioContext) === 'function';
    const wantEq = preset !== 'off' && localish && hasAC;
    const target = wantEq ? ensureEqAudio() : plainAudio;
    if (target === eqAudio && wantEq) startEqGraph();
    if (audio !== target) {
      const prev = audio;
      try { prev.pause(); } catch (e) { /* ignore */ }
      audio = target;
      if (prev !== plainAudio) { try { prev.removeAttribute('src'); prev.load(); } catch (e) { /* ignore */ } }
      applyVolume(); applyRate();
    }
    return target;
  }
  function setEqPreset(preset) {
    if (!EQ_PRESETS[preset]) preset = 'off';
    S.settings.eqPreset = preset; St.save();
    applyEqGains();
    const cur = current;
    if (cur && (hasLoaded || loading) && cur.url && /^(file:|data:|blob:)/i.test(cur.url)) {
      const pos = getPosition();
      const wasActive = !audio.paused || loading;
      load(cur, wasActive, pos);
    }
    emit('state');
    return preset;
  }
  function applyRate() {
    const r = clamp(Number(S.settings.playbackRate) || 1, 0.5, 2);
    try { audio.defaultPlaybackRate = r; audio.playbackRate = r; audio.preservesPitch = true; } catch (e) { /* ignore */ }
  }
  function setRate(rate) {
    rate = clamp(Number(rate) || 1, 0.5, 2);
    S.settings.playbackRate = rate; St.save();
    applyRate(); emit('state');
    return rate;
  }
  function setLyricOffset(ms) {
    S.settings.lyricOffsetMs = clamp(Math.round(Number(ms) || 0), -10000, 10000);
    St.save(); updateLyricIndex(true); emit('state');
    return S.settings.lyricOffsetMs;
  }
  function applyCustomLyric(track, lyric, label) {
    const t = track || current;
    if (!t || !t.key) return false;
    if (!lyric || !String(lyric).trim()) return false;
    const lines = E.lyric.parse(String(lyric), '');
    if (!lines || !lines.length) { U.toast('歌词内容无法解析，请确认是 LRC 格式歌词', 'error'); return false; }
    St.setCustomLyric(t.key, { lyric: String(lyric), label: label || '手动匹配', at: Date.now() });
    if (t.key === current?.key) loadLyric(t);
    U.toast('已应用歌词：' + (label || '手动匹配'), 'success', 2000);
    return true;
  }
  function clearCustomLyric(track) {
    const t = track || current;
    if (!t || !t.key) return;
    St.setCustomLyric(t.key, null);
    if (t.key === current?.key) loadLyric(t);
  }

  function restore() {
    applyVolume();
    applyRate();
    if (S.queue.length && S.currentIndex >= 0 && S.queue[S.currentIndex]) {
      current = S.queue[S.currentIndex];
      restoredPos = Math.max(0, S.position || 0);
      hasLoaded = false; metaReady = false;
      lyricState = 'loading';
      emit('track', { track: current, restored: true });
      emit('state');
      loadLyric(current);
    }
  }

  E.player = {
    on, emit, restore, load, playList, playSingle, enqueueNext, removeAt, clearQueue,
    toggle, next, prev, cycleMode, seek, setVolume, toggleMute, loadLyric,
    setHeartMode, toggleHeartMode, isHeartMode,
    setRate, setEqPreset, setLyricOffset, applyCustomLyric, clearCustomLyric,
    EQ_PRESETS, EQ_LABELS,
    getCurrent, isPlaying, isLoading, hasSource, getPosition, getDuration, getBuffered,
    getLyric, getDesktopPayload, updateLyricIndex,
  };
})();
