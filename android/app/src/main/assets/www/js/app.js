(function () {
  'use strict';
  window.E = window.E || {};
  const U = E.util, St = E.state, P = E.player, V = E.views, S = St.S;
  const { $, $$, esc, icon } = U;

  /* ---------- 运行期状态 ---------- */
  const hist = [];
  let histIdx = -1;
  let progSlider = null;
  let volSlider = null;
  let lpProgSlider = null;
  let lyricOpen = false;
  let queueOpen = false;
  let lastPayloadStr = '';
  let lyricLines = [];
  let lyricIndex = -1;
  let lyricState = 'none';
  let lyricBrowsing = false;     // 歌词双态：false=跟随播放，true=用户浏览（暂停自动滚动）
  let lyricPlain = false;        // 纯文本歌词：全部点亮、不可跳转
  let searchInput = null;
  let booted = false;
  let lastRouteName = '';
  let stageText = '';
  let lastMediaKey = '';
  let traySent = '';
  let lastMediaAt = 0;

  /* 媒体键 / 系统媒体控制 / 托盘菜单的统一入口（300ms 去重，避免双通道重复触发） */
  function mediaAction(action) {
    if (!action) return;
    const now = Date.now();
    if (now - lastMediaAt < 300) return;
    lastMediaAt = now;
    if (action === 'playpause' || action === 'toggle') P.toggle();
    else if (action === 'play') { if (!P.isPlaying()) P.toggle(); }
    else if (action === 'pause') { if (P.isPlaying()) P.toggle(); }
    else if (action === 'next') P.next();
    else if (action === 'prev') P.prev();
    else if (action === 'stop') { if (P.isPlaying()) P.toggle(); }
    else if (action === 'heart') P.toggleHeartMode();
  }
  function bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (e) { /* ignore */ } };
    set('play', () => mediaAction('play'));
    set('pause', () => mediaAction('pause'));
    set('stop', () => mediaAction('stop'));
    set('previoustrack', () => mediaAction('prev'));
    set('nexttrack', () => mediaAction('next'));
    set('seekto', d => { if (d && d.seekTime != null) P.seek(d.seekTime * 1000); });
    set('seekbackward', () => P.seek(Math.max(0, P.getPosition() - 10000)));
    set('seekforward', () => P.seek(P.getPosition() + 10000));
  }
  function updateMediaSession(playing) {
    if (!('mediaSession' in navigator)) return;
    const cur = P.getCurrent();
    try { navigator.mediaSession.playbackState = cur ? (playing ? 'playing' : 'paused') : 'none'; } catch (e) { /* ignore */ }
    if (!cur || lastMediaKey === cur.key) return;
    lastMediaKey = cur.key;
    try {
      const art = U.trackCover(cur);
      const md = { title: cur.name || '未知歌曲', artist: cur.artist || '未知歌手', album: cur.album || 'Music' };
      if (/^https?:\/\//i.test(cur.cover || '')) md.artwork = [{ src: cur.cover, sizes: '300x300' }];
      else if (/^(data:|blob:)/i.test(art)) md.artwork = [{ src: art, sizes: '300x300', type: art.indexOf('data:') === 0 ? 'image/svg+xml' : 'image/jpeg' }];
      navigator.mediaSession.metadata = new window.MediaMetadata(md);
    } catch (e) { /* ignore */ }
  }

  /* ============================================================
   *  路由与历史
   * ============================================================ */
  function normalizeRoute(r) {
    if (!r) return { name: 'discover', params: {} };
    if (typeof r === 'string') r = { name: r };
    const name = r.name && V.pages[r.name] ? r.name : 'discover';
    const params = (r.params && typeof r.params === 'object') ? Object.assign({}, r.params) : {};
    return { name: name, params: params };
  }
  function routeKey(r) { return r.name + '|' + JSON.stringify(r.params || {}); }

  function updateHistoryButtons() {
    const b = $('#nav-back'), f = $('#nav-fwd');
    if (b) b.disabled = histIdx <= 0;
    if (f) f.disabled = histIdx >= hist.length - 1;
  }

  function updateSidebar(route) {
    route = route || {};
    const name = route.name || '';
    $$('#sidebar .side-item[data-nav]').forEach(el => el.classList.toggle('active', el.dataset.nav === name));
    const pid = route.name === 'playlist' && route.params ? route.params.id : '';
    $$('#side-playlists .side-pl').forEach(el => el.classList.toggle('active', el.dataset.plId === pid));
  }

  function closeOverlays() {
    closeLyricPage();
    toggleQueue(false);
  }

  async function applyRoute(route) {
    closeOverlays();
    if (route.name === 'local' && lastRouteName !== 'local' && V.resetLocalTab) V.resetLocalTab();
    lastRouteName = route.name;
    updateSidebar(route);
    if (route.name === 'search' && searchInput) {
      const q = (route.params && route.params.q) || '';
      if (searchInput.value !== q) searchInput.value = q;
      updateClear();
    }
    updateHistoryButtons();
    await V.render(route);
    V.updateActive();
    V.updateLikes();
  }

  function navigate(route, opts) {
    opts = opts || {};
    route = normalizeRoute(route);
    if (!opts.fromHistory) {
      const key = routeKey(route);
      if (histIdx >= 0 && routeKey(hist[histIdx]) === key) {
        hist[histIdx] = route;
      } else if (opts.replace && histIdx >= 0) {
        // 同页内切换（如歌手页切换平台）替换当前历史项，避免「返回」退回上一个平台
        hist[histIdx] = route;
        hist.splice(histIdx + 1);
      } else {
        hist.splice(histIdx + 1);
        hist.push(route);
        histIdx = hist.length - 1;
      }
    }
    return applyRoute(route);
  }

  function back() {
    if (histIdx <= 0) return;
    histIdx--;
    applyRoute(hist[histIdx]);
  }
  function fwd() {
    if (histIdx >= hist.length - 1) return;
    histIdx++;
    applyRoute(hist[histIdx]);
  }

  /* ============================================================
   *  搜索
   * ============================================================ */
  function currentSearchPlatform() {
    return (V.search && V.search.platform) || S.settings.searchPlatform || 'wy';
  }
  function updateClear() {
    const c = $('#search-clear');
    if (c && searchInput) c.hidden = !searchInput.value;
  }
  function search(q, platform) {
    q = String(q == null ? '' : q).trim();
    platform = platform || currentSearchPlatform();
    if (!U.SRC_NAMES[platform]) platform = 'wy';
    if (searchInput) {
      searchInput.value = q;
      updateClear();
      try { searchInput.blur(); } catch (e) { /* ignore */ }
    }
    return navigate({ name: 'search', params: { q: q, platform: platform } });
  }

  /* ============================================================
   *  侧边栏：歌单列表与音源计数
   * ============================================================ */
  function renderSidePlaylists() {
    const root = $('#side-playlists');
    if (!root) return;
    if (!S.playlists.length) {
      root.innerHTML = '<div class="side-empty">还没有歌单，点右上角 + 新建</div>';
      return;
    }
    root.innerHTML = S.playlists.map(pl => {
      const first = Array.isArray(pl.tracks) && pl.tracks[0];
      const cover = first
        ? '<img src="' + esc(U.trackCover(first)) + '" alt="">'
        : icon('playlist');
      return '<div class="side-pl" data-pl-id="' + esc(pl.id) + '" title="' + esc(pl.name) + '">' +
        '<span class="side-pl-cover">' + cover + '</span>' +
        '<span>' + esc(pl.name) + '</span></div>';
    }).join('');
  }

  function updateSideCounts() {
    const set = (id, n) => { const el = $('#' + id); if (el) el.textContent = n > 999 ? '999+' : String(n || 0); };
    set('side-liked-count', V.likedDisplayList ? V.likedDisplayList().length : (S.liked || []).length);
    set('side-recent-count', (S.recent || []).length);
    set('side-local-count', (S.localTracks || []).length + (S.downloads || []).length);
  }

  async function refreshSidebar() {
    updateSideCounts();
    renderSidePlaylists();
    updateSidebar(V.route);
    try {
      const list = await V.getSources(true);
      const n = list.filter(r => r.enabled && r.loaded).length;
      const badge = $('#side-source-count');
      if (badge) {
        badge.textContent = n ? String(n) : '';
        badge.title = '已启用 ' + n + ' 个音源';
      }
    } catch (e) { /* ignore */ }
  }

  async function newPlaylist() {
    const name = await U.promptDialog({
      title: '新建歌单', label: '歌单名称', placeholder: '例如：深夜循环', okText: '创建', icon: 'playlist', maxlength: 40,
    });
    if (name == null) return;
    const pl = St.createPlaylist(name);
    U.toast('已创建歌单：' + pl.name, 'success', 1600);
    navigate({ name: 'playlist', params: { id: pl.id } });
  }

  function bindSidebar() {
    const side = $('#sidebar');
    if (!side) return;
    side.addEventListener('click', e => {
      if (e.target.closest('#btn-new-playlist')) { newPlaylist(); return; }
      const pl = e.target.closest('.side-pl');
      if (pl) { navigate({ name: 'playlist', params: { id: pl.dataset.plId } }); return; }
      const item = e.target.closest('.side-item[data-nav]');
      if (item) navigate({ name: item.dataset.nav });
    });
    side.addEventListener('contextmenu', e => {
      const plEl = e.target.closest('.side-pl');
      if (!plEl) return;
      e.preventDefault();
      const id = plEl.dataset.plId;
      const pl = S.playlists.find(p => p.id === id);
      if (!pl) return;
      U.contextMenu(e.clientX, e.clientY, [
        {
          label: '播放歌单', icon: 'play', disabled: !pl.tracks.length,
          onClick: () => { if (pl.tracks.length) P.playList(pl.tracks.slice(), 0, { restart: true }); },
        },
        { type: 'sep' },
        {
          label: '重命名', icon: 'edit',
          onClick: async () => {
            const n = await U.promptDialog({ title: '重命名歌单', label: '歌单名称', value: pl.name, okText: '保存', icon: 'edit', maxlength: 40 });
            if (n == null) return;
            St.renamePlaylist(id, n);
            U.toast('已重命名', 'success', 1500);
          },
        },
        {
          label: '删除歌单', icon: 'trash', danger: true,
          onClick: async () => {
            const ok = await U.confirmDialog({ title: '删除歌单', message: '确定删除歌单「' + pl.name + '」吗？此操作不可恢复。', okText: '删除', danger: true, icon: 'trash' });
            if (!ok) return;
            St.deletePlaylist(id);
            U.toast('已删除歌单', 'success', 1500);
            if (V.route && V.route.name === 'playlist' && V.route.params && V.route.params.id === id) navigate({ name: 'discover' });
          },
        },
      ]);
    });
  }

  /* ============================================================
   *  标题栏与窗口控制
   * ============================================================ */
  function applyWinState(max) {
    const b = $('#win-max');
    if (!b) return;
    b.title = max ? '还原' : '最大化';
    const use = b.querySelector('use');
    if (use) use.setAttribute('href', max ? '#i-restore' : '#i-max');
  }

  function bindTitlebar() {
    const api = window.echoAPI;
    $('#win-min').addEventListener('click', () => api.invoke('win:control', 'minimize'));
    $('#win-max').addEventListener('click', () => api.invoke('win:control', 'maximize'));
    $('#win-close').addEventListener('click', () => api.invoke('win:control', 'close'));
    $('#titlebar').addEventListener('dblclick', e => {
      if (e.target.closest('button, input, .search-box')) return;
      api.invoke('win:control', 'maximize');
    });
    $('#nav-back').addEventListener('click', back);
    $('#nav-fwd').addEventListener('click', fwd);

    searchInput = $('#search-input');
    searchInput.addEventListener('input', updateClear);
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        search(searchInput.value, currentSearchPlatform());
      } else if (e.key === 'Escape') {
        searchInput.blur();
      }
    });
    $('#search-clear').addEventListener('click', () => {
      searchInput.value = '';
      updateClear();
      searchInput.focus();
    });
  }

  /* ============================================================
   *  播放条
   * ============================================================ */
  function refreshPlayer() {
    const cur = P.getCurrent();
    const playing = P.isPlaying();
    const loading = P.isLoading();

    const img = $('#pb-cover-img');
    if (img) {
      if (cur) {
        const src = U.trackCover(cur);
        if (img.getAttribute('src') !== src) img.src = src;
        img.hidden = false;
      } else {
        img.hidden = true;
        img.removeAttribute('src');
      }
    }
    const title = $('#pb-title');
    if (title) title.textContent = cur ? cur.name : '未在播放';
    const artist = $('#pb-artist');
    if (artist) {
      artist.textContent = cur ? (stageText || cur.artist || '未知歌手') : '挑一首歌，开始播放';
      artist.classList.toggle('is-stage', !!cur && !!stageText);
    }
    const srcEl = $('#pb-src');
    if (srcEl) srcEl.innerHTML = cur ? U.srcBadge(cur.source) : '';

    const like = $('#pb-like');
    if (like) {
      const liked = !!(cur && V.isTrackLiked(cur));
      like.classList.toggle('liked', liked);
      like.innerHTML = icon(liked ? 'heart-fill' : 'heart');
      like.title = liked ? '取消喜欢' : '喜欢';
      like.style.visibility = cur ? '' : 'hidden';
    }

    const play = $('#pb-play');
    if (play) {
      play.innerHTML = icon(playing ? 'pause' : 'play');
      play.title = playing ? '暂停' : '播放';
      play.classList.toggle('loading', !!cur && loading);
    }

    const mode = $('#pb-mode');
    if (mode) {
      const meta = St.MODE_META[S.settings.mode] || St.MODE_META.loop;
      mode.innerHTML = icon(meta.icon);
      mode.title = '播放模式：' + meta.label;
    }

    const heartOn = !!S.settings.heartMode;
    const heartBtn = $('#pb-heart');
    if (heartBtn) {
      heartBtn.classList.toggle('active', heartOn);
      heartBtn.title = heartOn ? '心动模式已开启（点击关闭）' : '心动模式：网易云心动推荐（需登录网易云账号）';
      heartBtn.innerHTML = icon(heartOn ? 'heart-fill' : 'heart-pulse');
    }
    document.querySelectorAll('[data-heart-label]').forEach(n => { n.textContent = heartOn ? '心动模式 · 已开启' : '开启心动模式'; });
    document.querySelectorAll('[data-heart-toggle]').forEach(n => n.classList.toggle('on', heartOn));

    const desk = $('#pb-desk');
    if (desk) desk.classList.toggle('active', !!S.settings.desktopLyric);

    const dur = $('#pb-dur');
    if (dur) dur.textContent = U.fmtTime(P.getDuration() || 0);

    const volBtn = $('#pb-volume');
    if (volBtn) {
      const muted = !!S.settings.muted || S.settings.volume <= 0.0001;
      volBtn.innerHTML = icon(muted ? 'mute' : 'volume');
      volBtn.title = muted ? '取消静音' : '静音';
      volBtn.classList.toggle('active', muted);
    }
    if (volSlider) volSlider.set(S.settings.muted ? 0 : S.settings.volume);

    updateMediaSession(playing);
    const tkey = (playing ? '1' : '0') + '|' + (cur ? cur.name : '') + '|' + (cur ? (cur.artist || '') : '');
    if (traySent !== tkey) {
      traySent = tkey;
      try { window.echoAPI.invoke('tray:state', { playing: playing, title: cur ? cur.name : '', artist: cur ? (cur.artist || '') : '' }); } catch (e) { /* ignore */ }
    }

    refreshLyricPageState();
    updateSideCounts();
  }

  function refreshLyricPageState() {
    const playing = P.isPlaying();
    const cur = P.getCurrent();
    const page = $('#lyric-page');
    if (!page) return;
    page.classList.toggle('playing', playing);
    const playIcons = [$('#lp-play'), $('#lp-dock-play')];
    playIcons.forEach(el => { if (el) el.innerHTML = icon(playing ? 'pause' : 'play'); });
    const disc = $('#lp-disc');
    if (disc) disc.classList.toggle('spinning', playing);

    const mode = $('#lp-mode');
    if (mode) {
      const meta = St.MODE_META[S.settings.mode] || St.MODE_META.loop;
      mode.innerHTML = icon(meta.icon);
      mode.title = '播放模式：' + meta.label;
    }
    const like = $('#lp-like');
    const dockLike = $('#lp-dock-like');
    const liked = !!(cur && V.isTrackLiked(cur));
    if (like) {
      like.innerHTML = icon(liked ? 'heart-fill' : 'heart');
      like.classList.toggle('liked', liked);
      like.title = liked ? '取消喜欢' : '喜欢';
      like.style.visibility = cur ? '' : 'hidden';
    }
    if (dockLike) {
      dockLike.innerHTML = icon(liked ? 'heart-fill' : 'heart');
      dockLike.classList.toggle('liked', liked);
      dockLike.title = liked ? '取消喜欢' : '喜欢';
      dockLike.setAttribute('aria-label', liked ? '取消喜欢' : '喜欢');
      dockLike.style.visibility = cur ? '' : 'hidden';
    }
    const volBtn = $('#lp-volume');
    if (volBtn) {
      const muted = !!S.settings.muted || S.settings.volume <= 0.0001;
      volBtn.innerHTML = icon(muted ? 'mute' : 'volume');
      volBtn.title = muted ? '取消静音' : '静音';
    }
    const volFill = $('#lp-vol-fill');
    if (volFill) volFill.style.width = (S.settings.muted ? 0 : S.settings.volume) * 100 + '%';
  }

  function tick() {
    if (!booted) return;
    const cur = P.getCurrent();
    const dur = P.getDuration();
    const pos = P.getPosition();
    if (progSlider && !progSlider.isDragging()) {
      progSlider.set(dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0);
      progSlider.setBuf(P.getBuffered());
      const c = $('#pb-cur');
      if (c) c.textContent = U.fmtTime(pos || 0);
      const d = $('#pb-dur');
      if (d) d.textContent = U.fmtTime(dur || 0);
    }
    updateLyricProgress(pos, dur);
    if (cur) P.updateLyricIndex();
    if (lyricOpen) syncLyricWordProgress();
    pushDesktopLyric(false);
  }

  function updateLyricProgress(pos, dur) {
    const ratio = dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0;
    const cur = U.fmtTime(pos || 0);
    const d = U.fmtTime(dur || 0);
    const set = (id, text) => { const el = $('#' + id); if (el) el.textContent = text; };
    set('lp-time-cur', cur); set('lp-time-dur', d);
    set('lp-dock-cur', cur); set('lp-dock-dur', d);
    const fill = $('#lp-dock-fill');
    if (fill) fill.style.width = ratio * 100 + '%';
    if (lpProgSlider && !lpProgSlider.isDragging()) lpProgSlider.set(ratio);
  }

  let tickTimer = null;
  function scheduleTick(delay) {
    if (tickTimer) clearTimeout(tickTimer);
    const wait = typeof delay === 'number' ? delay : (P.isPlaying() ? 250 : (document.hidden ? 3000 : 750));
    tickTimer = setTimeout(() => { tick(); scheduleTick(); }, wait);
  }

  function bindPlayerBar() {
    progSlider = U.bindSlider($('#pb-prog'), {
      value: 0,
      onInput(v) {
        const dur = P.getDuration();
        const c = $('#pb-cur');
        if (c) c.textContent = U.fmtTime(dur > 0 ? v * dur : 0);
      },
      onChange(v) {
        const dur = P.getDuration();
        if (dur > 0) P.seek(v * dur);
      },
    });
    volSlider = U.bindSlider($('#pb-vol'), {
      value: S.settings.muted ? 0 : S.settings.volume,
      onInput(v) { P.setVolume(v); },
      onChange(v) { P.setVolume(v); },
    });

    $('#pb-cover').addEventListener('click', openLyricPage);
    $('#pb-lyric-btn').addEventListener('click', openLyricPage);
    $('#pb-prev').addEventListener('click', () => P.prev());
    $('#pb-play').addEventListener('click', () => P.toggle());
    $('#pb-next').addEventListener('click', () => P.next());
    $('#pb-mode').addEventListener('click', () => P.cycleMode());
    $('#pb-heart').addEventListener('click', () => P.toggleHeartMode());
    $('#pb-like').addEventListener('click', () => {
      const cur = P.getCurrent();
      if (!cur) { U.toast('当前没有播放中的歌曲', 'info', 1400); return; }
      V.toggleLikeSync(cur, { btn: $('#pb-like') });
    });
    $('#pb-desk').addEventListener('click', () => setDesktopLyric(!S.settings.desktopLyric));
    $('#pb-mini').addEventListener('click', () => {
      const on = !document.body.classList.contains('mini');
      window.echoAPI.invoke('win:setMini', { on }).catch(() => {});
    });
    $('#pb-queue-btn').addEventListener('click', () => toggleQueue());
    $('#pb-volume').addEventListener('click', () => {
      if (!S.settings.muted && S.settings.volume <= 0.0001) { P.setVolume(0.6); return; }
      P.toggleMute();
    });
  }

  /* ============================================================
   *  播放队列抽屉
   * ============================================================ */
  function toggleQueue(force) {
    const el = $('#queue-drawer');
    if (!el) return;
    queueOpen = typeof force === 'boolean' ? force : !el.classList.contains('open');
    el.classList.toggle('open', queueOpen);
    el.classList.toggle('above-lyric', queueOpen && lyricOpen);
    const btn = $('#pb-queue-btn');
    if (btn) btn.classList.toggle('active', queueOpen);
    if (queueOpen) renderQueue();
  }

  function renderQueue() {
    const count = $('#qd-count');
    const list = $('#qd-list');
    if (!list) return;
    const q = S.queue || [];
    if (count) count.textContent = q.length;
    if (!q.length) {
      list.innerHTML = '<div class="qd-empty">播放列表还是空的<br>去发现页挑几首歌吧</div>';
      return;
    }
    const cur = P.getCurrent();
    const playing = P.isPlaying();
    list.innerHTML = q.map((t, i) => {
      const on = !!cur && cur.key === t.key;
      const num = on ? icon(playing ? 'volume' : 'pause') : String(i + 1);
      return '<div class="qd-item' + (on ? ' active' : '') + '" data-idx="' + i + '" data-key="' + esc(t.key) + '">' +
        '<span class="qd-num">' + num + '</span>' +
        '<div class="qd-cover"><img src="' + esc(U.trackCover(t)) + '" alt=""></div>' +
        '<div class="qd-info"><div class="qd-name">' + esc(t.name || '未知歌曲') + '</div>' +
        '<div class="qd-artist">' + esc(t.artist || '未知歌手') + '</div></div>' +
        '<span class="qd-dur">' + U.fmtTime(t.duration || 0) + '</span>' +
        '<button class="qd-del" title="从列表移除">' + icon('close') + '</button>' +
        '</div>';
    }).join('');
  }

  function bindQueue() {
    $('#qd-close').addEventListener('click', () => toggleQueue(false));
    $('#qd-clear').addEventListener('click', async () => {
      if (!S.queue.length) { U.toast('播放列表已经是空的', 'info', 1400); return; }
      const ok = await U.confirmDialog({ title: '清空播放列表', message: '将停止播放并清空当前播放列表，确定继续吗？', okText: '清空', danger: true, icon: 'trash' });
      if (!ok) return;
      P.clearQueue();
      U.toast('已清空播放列表', 'success', 1500);
    });
    $('#qd-list').addEventListener('click', e => {
      const item = e.target.closest('.qd-item');
      if (!item) return;
      const idx = Number(item.dataset.idx);
      if (e.target.closest('.qd-del')) {
        e.stopPropagation();
        P.removeAt(idx);
        return;
      }
      P.playList(S.queue.slice(), idx, { restart: true });
    });
  }

  /* ============================================================
   *  歌词页与桌面歌词
   * ============================================================ */
  function syncLyricMeta() {
    const L = P.getLyric();
    lyricLines = L.lines || [];
    lyricIndex = L.index;
    lyricState = L.state || 'none';
  }

  // 应用歌词排版设置：字号 16–96、字重 100–900、对齐三档
  function applyLyricStyle() {
    const page = $('#lyric-page');
    if (!page) return;
    const s = S.settings;
    const fs = Math.max(16, Math.min(96, Math.round(Number(s.lyricFontSize) || 34)));
    const fwRaw = Number(s.lyricFontWeight) || 700;
    const fw = Math.max(100, Math.min(900, Math.round(fwRaw / 100) * 100));
    const rawAlign = s.lyricAlign;
    const isMobile = document.documentElement.classList.contains('mobile');
    const align = (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right')
      ? rawAlign : (isMobile ? 'center' : 'left');
    page.style.setProperty('--lp-fs', fs + 'px');
    page.style.setProperty('--lp-fw', String(fw));
    page.style.setProperty('--lp-text-align', align);
    page.style.setProperty('--lp-align-items', align === 'center' ? 'center' : (align === 'right' ? 'flex-end' : 'flex-start'));
    page.style.setProperty('--lp-origin', align === 'center' ? 'center' : (align === 'right' ? 'right center' : 'left center'));
  }

  function syncFollowUi() {
    const page = $('#lyric-page');
    const btn = $('#lp-follow');
    const browsing = !!lyricBrowsing && !lyricPlain;
    if (page) page.classList.toggle('lp-browsing', browsing);
    if (btn) btn.hidden = !browsing;
  }

  function setLyricBrowsing(on, opts) {
    const next = !!on && !lyricPlain;
    lyricBrowsing = next;
    syncFollowUi();
    if (!next && lyricOpen) highlightLyricLine(lyricIndex, !(opts && opts.instant));
  }

  function highlightLyricLine(idx, smooth) {
    const box = $('#lp-lyrics');
    const inner = $('#lp-inner');
    if (!box || !inner) return;
    if (lyricPlain) {
      $$('.l-line', inner).forEach(el => {
        el.classList.add('lit');
        el.classList.remove('active', 'past');
      });
      return;
    }
    $$('.l-line', inner).forEach(el => {
      const i = Number(el.dataset.i);
      el.classList.toggle('active', i === idx);
      el.classList.toggle('past', i < idx);
    });
    syncLyricWordProgress();
    if (lyricBrowsing) return; // 用户浏览中：暂停自动滚动，不强制回弹
    if (idx < 0) {
      box.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
      return;
    }
    const line = inner.querySelector('.l-line[data-i="' + idx + '"]');
    if (!line) return;
    const boxRect = box.getBoundingClientRect();
    const r = line.getBoundingClientRect();
    const top = box.scrollTop + (r.top - boxRect.top) - box.clientHeight / 2 + r.height / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  // 逐字歌词填充：按当前播放时间更新当前行每个词的 --p（0%~100%）
  function syncLyricWordProgress() {
    if (!lyricOpen || lyricIndex < 0) return;
    const inner = $('#lp-inner');
    if (!inner) return;
    const lineEl = inner.querySelector('.l-line[data-i="' + lyricIndex + '"]');
    if (!lineEl) return;
    const words = $$('.l-word', lineEl);
    if (!words.length) return;
    const pos = P.getPosition() + (Number(S.settings.lyricOffsetMs) || 0);
    for (const w of words) {
      const s = Number(w.dataset.s) || 0;
      const e = Number(w.dataset.e) || s;
      let pct = 0;
      if (pos >= e) pct = 100;
      else if (pos > s) pct = Math.max(0, Math.min(100, (pos - s) / Math.max(1, e - s) * 100));
      w.style.setProperty('--p', pct.toFixed(1) + '%');
    }
  }

  function renderLyricPage() {
    const cur = P.getCurrent();
    const title = $('#lp-title'), artist = $('#lp-artist');
    if (title) title.textContent = cur ? cur.name : '未在播放';
    if (artist) artist.textContent = cur ? (cur.artist || '未知歌手') : '挑一首歌，开始播放';
    const dockTitle = $('#lp-dock-title'), dockArtist = $('#lp-dock-artist');
    if (dockTitle) dockTitle.textContent = cur ? cur.name : '未在播放';
    if (dockArtist) dockArtist.textContent = cur ? (cur.artist || '未知歌手') : '挑一首歌，开始播放';

    const cover = $('#lp-cover');
    const dockCover = $('#lp-dock-cover');
    const bg = $('#lp-bg');
    if (cur) {
      const src = U.trackCover(cur);
      if (cover) { cover.src = src; cover.hidden = false; }
      if (dockCover) dockCover.src = src;
      if (bg) bg.style.backgroundImage = 'url("' + String(src).replace(/"/g, '%22') + '")';
    } else {
      if (cover) { cover.hidden = true; cover.removeAttribute('src'); }
      if (dockCover) dockCover.removeAttribute('src');
      if (bg) bg.style.backgroundImage = '';
    }
    refreshLyricPageState();

    const box = $('#lp-lyrics');
    const inner = $('#lp-inner');
    const empty = $('#lp-empty');
    const page = $('#lyric-page');
    if (!inner || !empty) return;

    lyricPlain = lyricLines.length > 0 && lyricLines.every(l => l && l.plain);
    if (page) page.classList.toggle('lp-plain', lyricPlain);
    if (lyricPlain) lyricBrowsing = false;
    syncFollowUi();

    if (lyricLines.length) {
      empty.hidden = true;
      const pad = box ? Math.max(0, Math.round(box.clientHeight / 2 - 56)) : 160;
      inner.style.padding = pad + 'px 0';
      inner.innerHTML = lyricLines.map((l, i) => {
        const words = !lyricPlain && l.words && l.words.length ? l.words : null;
        const orig = words
          ? '<span class="l-orig">' + words.map(w =>
              '<span class="l-word" data-s="' + w.start + '" data-e="' + w.end + '">' + esc(w.text) + '</span>'
            ).join('') + '</span>'
          : '<span class="l-orig">' + esc(l.text || '') + '</span>';
        const roman = !lyricPlain && l.roman ? '<span class="l-roman">' + esc(l.roman) + '</span>' : '';
        const trans = !lyricPlain && l.trans ? '<span class="l-trans">' + esc(l.trans) + '</span>' : '';
        return '<div class="l-line' + (words ? ' has-words' : '') + (lyricPlain ? ' plain' : '') + '" data-i="' + i + '">' + orig + roman + trans + '</div>';
      }).join('');
      highlightLyricLine(lyricIndex, false);
      if (lyricPlain && box) box.scrollTo({ top: 0, behavior: 'auto' });
    } else {
      empty.hidden = false;
      inner.innerHTML = '';
      const t = $('#lp-empty .lp-empty-title'), s = $('#lp-empty .lp-empty-sub');
      if (t && s) {
        if (!cur) { t.textContent = '还没有播放歌曲'; s.textContent = '挑一首歌，开始播放'; }
        else if (lyricState === 'loading') { t.textContent = '歌词加载中…'; s.textContent = ''; }
        else { t.textContent = '暂无歌词'; s.textContent = '纯音乐，请静心聆听'; }
      }
    }
  }

  function openLyricPage() {
    const page = $('#lyric-page');
    if (!page) return;
    if (queueOpen) toggleQueue(false);
    lyricOpen = true;
    lyricBrowsing = false; // 每次打开歌词页都从跟随播放开始
    document.documentElement.classList.add('m-player-open');
    if (E.cirrus && E.cirrus.onPlayerOpen) E.cirrus.onPlayerOpen();
    page.classList.remove('lp-focus');
    page.classList.add('open');
    applyLyricStyle();
    syncLyricMeta();
    syncFocusUi();
    renderLyricPage();
    requestAnimationFrame(() => { if (lyricOpen) renderLyricPage(); });
  }

  function closeLyricPage() {
    const page = $('#lyric-page');
    lyricOpen = false;
    document.documentElement.classList.remove('m-player-open');
    if (E.cirrus && E.cirrus.onPlayerClose) E.cirrus.onPlayerClose();
    const qd = $('#queue-drawer');
    if (qd) qd.classList.remove('above-lyric');
    if (page) { page.classList.remove('open'); page.classList.remove('lp-focus'); syncFocusUi(); }
  }

  function syncFocusUi() {
    const page = $('#lyric-page');
    const on = !!(page && page.classList.contains('lp-focus'));
    const btn1 = $('#lp-focus'), btn2 = $('#lp-focus2');
    if (btn1) btn1.classList.toggle('on', on);
    if (btn2) btn2.classList.toggle('on', on);
    if (btn2) btn2.textContent = on ? '返回唱片' : '专注';
  }

  function toggleLyricFocus(force) {
    const page = $('#lyric-page');
    if (!page) return;
    const on = typeof force === 'boolean' ? force : !page.classList.contains('lp-focus');
    page.classList.toggle('lp-focus', on);
    syncFocusUi();
    requestAnimationFrame(() => { if (lyricOpen) highlightLyricLine(lyricIndex, false); });
  }

  function syncDeskUi() {
    const on = !!S.settings.desktopLyric;
    const desk = $('#pb-desk');
    if (desk) desk.classList.toggle('active', on);
    const lpDesk = $('#lp-desk');
    if (lpDesk) lpDesk.checked = on;
    const setDesk = $('#set-desk-lyric');
    if (setDesk) setDesk.checked = on;
  }

  async function setDesktopLyric(enabled) {
    enabled = !!enabled;
    S.settings.desktopLyric = enabled;
    St.save();
    const payload = P.getDesktopPayload();
    lastPayloadStr = JSON.stringify(payload);
    try { await window.echoAPI.invoke('lyricwin:toggle', { enabled: enabled, payload: payload }); } catch (e) { /* ignore */ }
    syncDeskUi();
  }

  function pushDesktopLyric(force) {
    if (!S.settings.desktopLyric) return;
    const payload = P.getDesktopPayload();
    const s = JSON.stringify(payload);
    if (!force && s === lastPayloadStr) return;
    lastPayloadStr = s;
    try { window.echoAPI.invoke('lyricwin:update', payload); } catch (e) { /* ignore */ }
  }

  async function doLyricSearch(inputEl, listEl, cur) {
    const kw = (inputEl.value || '').trim();
    if (!kw) { U.toast('请输入歌曲名或歌手', 'error'); return; }
    listEl.innerHTML = '<div class="ls-tip">正在检索歌词…</div>';
    let res;
    try { res = await window.echoAPI.invoke('lyric:search', { keyword: kw }); }
    catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (!res || !res.ok) {
      listEl.innerHTML = '<div class="ls-tip ls-err">' + U.icon('warn') + '检索失败：' + U.esc((res && res.error) || '网络异常') + '</div>';
      return;
    }
    const list = res.list || [];
    if (!list.length) { listEl.innerHTML = '<div class="ls-tip">没有找到相关歌词，换个关键词试试</div>'; return; }
    listEl.__items = list;
    listEl.innerHTML = list.map((it, i) =>
      '<div class="ls-item" data-ls-idx="' + i + '">' +
        '<div class="ls-item-main"><div class="ls-item-name">' + U.esc(it.name) + '</div>' +
        '<div class="ls-item-sub">' + U.esc(it.artist || '—') + (it.album ? ' · ' + U.esc(it.album) : '') + (it.duration ? ' · ' + U.fmtTime(it.duration) : '') + '</div></div>' +
        '<span class="chip ' + (it.hasLyric ? 'green' : '') + '">' + (it.hasLyric ? '有歌词' : '无歌词') + '</span>' +
        '<button class="btn sm primary" data-ls-apply="' + i + '"' + (it.hasLyric && P.getCurrent() ? '' : ' disabled') + '>' + U.icon('check') + '应用</button>' +
      '</div>').join('');
  }

  function openLyricSearch() {
    const cur = P.getCurrent();
    const preset = cur ? ((cur.name || '') + ' ' + String(cur.artist || '').split(' / ')[0]).trim() : '';
    const body =
      '<div class="ls-wrap">' +
        '<div class="ls-bar"><input class="input" id="ls-input" placeholder="输入歌名或歌手，例如：晴天 周杰伦" spellcheck="false" value="' + U.esc(preset) + '">' +
          '<button class="btn primary" id="ls-go">' + U.icon('search') + '搜索</button></div>' +
        '<div class="ls-hint">' + (cur ? '当前歌曲：' + U.esc(cur.name) + ' - ' + U.esc(cur.artist || '') + '。选择一条结果点「应用」，会用该歌词替换当前歌曲的在线歌词（仅保存在本机）。' : '当前没有正在播放的歌曲，请先播放一首歌再应用歌词。') + '</div>' +
        '<div class="ls-list" id="ls-list"><div class="ls-tip">输入关键词后点击「搜索」</div></div>' +
      '</div>';
    U.openModal({
      title: '搜索并匹配歌词', icon: 'note', body, wide: true,
      actions: [
        { label: '清除当前歌曲的自定义歌词', closeAfter: false, onClick: () => {
            const t = P.getCurrent();
            if (!t) { U.toast('当前没有正在播放的歌曲', 'info'); return; }
            if (!S.customLyrics || !S.customLyrics[t.key]) { U.toast('当前歌曲没有自定义歌词', 'info'); return; }
            P.clearCustomLyric(t);
            U.toast('已恢复为自动匹配的歌词', 'success', 1800);
          } },
        { label: '关闭' },
      ],
      onMount: (b, close) => {
        const inp = b.querySelector('#ls-input');
        const listEl = b.querySelector('#ls-list');
        const go = () => doLyricSearch(inp, listEl, cur);
        b.querySelector('#ls-go').addEventListener('click', go);
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
        b.addEventListener('click', e => {
          const btn = e.target.closest('[data-ls-apply]');
          if (!btn || btn.disabled) return;
          const items = listEl.__items || [];
          const it = items[Number(btn.dataset.lsApply)];
          if (!it) return;
          if (!it.hasLyric || !it.lyric) { U.toast('这条结果没有可用歌词', 'info'); return; }
          const t = P.getCurrent();
          if (!t) { U.toast('当前没有正在播放的歌曲', 'info'); return; }
          const ok = P.applyCustomLyric(t, it.lyric, it.name + ' - ' + (it.artist || ''));
          if (ok) close();
        });
      },
    });
  }

  function bindLyricPage() {
    const page = $('#lyric-page');
    if (!page) return;
    const closeBtn = $('#lp-close');
    if (closeBtn) closeBtn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); closeLyricPage(); });

    lpProgSlider = U.bindSlider($('#lp-prog'), {
      value: 0,
      onInput(v) {
        const dur = P.getDuration();
        const c = $('#lp-time-cur');
        if (c) c.textContent = U.fmtTime(dur > 0 ? v * dur : 0);
      },
      onChange(v) {
        const dur = P.getDuration();
        if (dur > 0) P.seek(v * dur);
      },
    });

    page.addEventListener('click', e => {
      if (e.target.closest('#lp-close')) { closeLyricPage(); return; }
      const act = e.target.closest('[data-lp]');
      if (act) {
        const a = act.dataset.lp;
        if (a === 'prev') P.prev();
        else if (a === 'next') P.next();
        return;
      }
      if (e.target.closest('#lp-prev')) { P.prev(); return; }
      if (e.target.closest('#lp-next')) { P.next(); return; }
      if (e.target.closest('#lp-play, #lp-dock-play')) { P.toggle(); return; }
      if (e.target.closest('#lp-mode')) { P.cycleMode(); return; }
      if (e.target.closest('#lp-search, #lp-search2')) { openLyricSearch(); return; }
      if (e.target.closest('#lp-queue, #lp-queue-chip')) { toggleQueue(); return; }
      if (e.target.closest('#lp-focus-back')) { toggleLyricFocus(false); return; }
      if (e.target.closest('#lp-focus, #lp-focus2')) { toggleLyricFocus(); return; }
      if (e.target.closest('#lp-follow')) { setLyricBrowsing(false); return; }
      if (e.target.closest('#lp-trans')) {
        const on = page.classList.toggle('lp-hide-trans');
        const btn = $('#lp-trans');
        if (btn) btn.classList.toggle('on', !on);
        return;
      }
      if (e.target.closest('#lp-volume')) {
        if (!S.settings.muted && S.settings.volume <= 0.0001) { P.setVolume(0.6); return; }
        P.toggleMute();
        refreshLyricPageState();
        return;
      }
      const likeBtn = e.target.closest('#lp-like, #lp-dock-like');
      if (likeBtn) {
        const cur = P.getCurrent();
        if (!cur) { U.toast('当前没有播放中的歌曲', 'info', 1400); return; }
        V.toggleLikeSync(cur, { btn: likeBtn });
        return;
      }
      const line = e.target.closest('.l-line[data-i]');
      if (line) {
        if (lyricPlain) return; // 纯文本歌词不可跳转
        const i = Number(line.dataset.i);
        const l = lyricLines[i];
        if (l) {
          P.seek(l.time + 0.15);
          setLyricBrowsing(false);
        }
      }
    });

    // 双态歌词：滚轮 / 触摸拖动 / 拖动滚动条（明确用户操作）进入“用户浏览”，暂停自动滚动；
    // 不监听 scroll，避免程序化平滑滚动或布局变化触发的滚动事件误判为浏览。
    const box = $('#lp-lyrics');
    if (box) {
      const enterBrowseFromUser = () => {
        if (!lyricOpen || lyricPlain || lyricBrowsing) return;
        lyricBrowsing = true;
        syncFollowUi();
      };
      box.addEventListener('wheel', () => { if (lyricOpen && !lyricPlain) enterBrowseFromUser(); }, { passive: true });
      box.addEventListener('touchmove', () => { if (lyricOpen && !lyricPlain) enterBrowseFromUser(); }, { passive: true });
      box.addEventListener('pointerdown', e => { if (e.target === box) enterBrowseFromUser(); }, { passive: true });
    }

    const desk = $('#lp-desk');
    if (desk) desk.addEventListener('change', e => setDesktopLyric(e.target.checked));
    const trans = $('#lp-trans');
    if (trans) trans.classList.add('on');
  }

  /* ============================================================
   *  键盘快捷键
   * ============================================================ */
  function bindKeyboard() {
    document.addEventListener('keydown', e => {
      const target = e.target;
      const tag = target && target.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(target && target.isContentEditable);
      const modalOpen = !!document.querySelector('#modal-root .modal-mask');

      if (e.key === 'Escape') {
        if (modalOpen) return;
        if (queueOpen) { toggleQueue(false); return; }
        if (lyricOpen) { closeLyricPage(); return; }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'f') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }
      if (typing || modalOpen) return;
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        P.toggle();
      }
    });
  }

  /* ============================================================
   *  事件订阅
   * ============================================================ */
  function bindStateEvents() {
    St.on('liked', () => {
      V.updateLikes();
      refreshPlayer();
      if (V.route && V.route.name === 'liked') V.rerender();
    });
    St.on('playlists', () => {
      renderSidePlaylists();
      updateSidebar(V.route);
      if (V.route && V.route.name === 'playlist') V.rerender();
    });
    St.on('recent', () => {
      updateSideCounts();
      if (V.route && (V.route.name === 'recent' || V.route.name === 'discover')) V.rerender();
    });
    St.on('theme', () => {
      lastPayloadStr = '';
      pushDesktopLyric(true);
      syncNativeTheme();
    });
  }

  // 安卓端：同步状态栏/导航栏图标明暗，适配浅色/深色主题
  function syncNativeTheme() {
    if (!window.__ECHO_MOBILE__) return;
    try {
      const dark = document.documentElement.dataset.theme === 'dark';
      window.echoAPI.invoke('ui:theme', { dark: dark });
    } catch (e) { /* ignore */ }
  }

  function bindPlayerEvents() {
    P.on('track', () => {
      V.updateActive();
      refreshPlayer();
      lyricBrowsing = false; // 切歌后恢复跟随播放
      syncFollowUi();
      syncLyricMeta();
      if (queueOpen) renderQueue();
      if (lyricOpen) renderLyricPage();
      lastPayloadStr = '';
      pushDesktopLyric(true);
    });
    P.on('state', () => {
      refreshPlayer();
      V.updateActive();
      if (queueOpen) renderQueue();
      pushDesktopLyric(false);
      scheduleTick();
    });
    P.on('queue', () => {
      const count = $('#qd-count');
      if (count) count.textContent = S.queue.length;
      if (queueOpen) renderQueue();
    });
    P.on('mode', () => refreshPlayer());
    P.on('heart', () => refreshPlayer());
    P.on('lyric', ev => {
      lyricLines = (ev && ev.lines) || [];
      lyricIndex = -1;
      lyricState = (ev && ev.state) || 'none';
      lyricBrowsing = false;
      syncFollowUi();
      if (lyricOpen) renderLyricPage();
      lastPayloadStr = '';
      pushDesktopLyric(true);
    });
    P.on('lyricline', ev => {
      lyricIndex = ev && typeof ev.index === 'number' ? ev.index : -1;
      if (lyricOpen) highlightLyricLine(lyricIndex, true);
      pushDesktopLyric(false);
    });
    P.on('error', () => refreshPlayer());
    P.on('stage', ev => {
      stageText = (ev && ev.text) || '';
      refreshPlayer();
    });
  }

  function bindIpcEvents() {
    const api = window.echoAPI;
    api.on('win:state', p => applyWinState(!!(p && p.maximized)));
    api.on('local:scan-progress', info => {
      if (info && info.done) {
        V.onScanProgress(null);
        const r = V.route && V.route.name;
        if (r === 'local' || r === 'discover' || r === 'settings') V.rerender();
        return;
      }
      V.onScanProgress(info);
    });
    api.on('download:progress', p => V.onDownloadProgress(p));
    api.on('source:event', ev => {
      if (!ev) return;
      if (ev.type === 'alert') {
        // sourceRuntime 上报的 alert 结构为 { id, data }，data 可能是字符串或 { log, updateUrl } 对象
        let raw = ev.data;
        if (raw && typeof raw === 'object' && 'data' in raw) raw = raw.data;
        let text = '';
        if (typeof raw === 'string') text = raw;
        else if (raw && typeof raw === 'object') text = String(raw.log || raw.message || raw.msg || raw.text || '');
        else if (raw != null) text = String(raw);
        if (text.trim()) U.toast(text.trim(), 'info', 3200);
      }
    });
    api.on('lyric:closed', () => {
      if (S.settings.desktopLyric) { S.settings.desktopLyric = false; St.save(); }
      syncDeskUi();
    });
    api.on('media:key', action => mediaAction(action));
    api.on('tray:action', action => mediaAction(action));
    api.on('win:mini-state', on => {
      document.body.classList.toggle('mini', !!on);
      refreshPlayer();
    });
  }

  /* ---------- 应用内更新检查（GitHub Releases） ---------- */
  const UPDATE_INTERVAL = 12 * 3600 * 1000;
  function checkUpdate(force) {
    if (V.updatePromise) return V.updatePromise;
    V.updatePromise = window.echoAPI.invoke('app:checkUpdate')
      .then(res => {
        if (res && typeof res === 'object') {
          V.updateInfo = res;
          if (res.ok) {
            S.settings.updateCheckedAt = Date.now();
            St.save();
            if (res.hasUpdate) {
              U.toast('发现新版本 v' + (res.latest || '') + '，可在「设置 → 数据与关于」查看', 'info', 4000);
            }
          }
          St.emit('update', res);
        }
        return res || { ok: false };
      })
      .catch(() => null)
      .then(r => { V.updatePromise = null; return r; });
    return V.updatePromise;
  }
  function maybeCheckUpdate() {
    if (Date.now() - Number(S.settings.updateCheckedAt || 0) < UPDATE_INTERVAL) return;
    checkUpdate(false);
  }

  /* ============================================================
   *  启动
   * ============================================================ */
  async function boot() {
    let data = null, info = {};
    try {
      const res = await Promise.all([
        window.echoAPI.invoke('store:load'),
        window.echoAPI.invoke('app:info'),
      ]);
      data = res[0];
      info = res[1] || {};
    } catch (e) {
      console.error('[boot]', e);
    }
    E.app.info = info;

    St.init(data);
    V.init();
    applyLyricStyle();
    bindTitlebar();
    bindSidebar();
    bindPlayerBar();
    bindQueue();
    bindLyricPage();
    bindKeyboard();
    bindStateEvents();
    bindPlayerEvents();
    bindIpcEvents();
    bindMediaSession();

    booted = true;
    P.restore();
    syncNativeTheme();
    renderSidePlaylists();
    refreshPlayer();
    navigate({ name: 'discover' });
    refreshSidebar();
    if (E.cirrus && E.cirrus.init) E.cirrus.init();
    window.echoAPI.invoke('win:isMaximized').then(applyWinState).catch(() => {});
    document.addEventListener('visibilitychange', () => scheduleTick());
    scheduleTick();
    maybeCheckUpdate();
    if (S.settings.desktopLyric) setDesktopLyric(true);
    // 已登录网易云时，后台自动同步「我喜欢的音乐」歌单（仅元数据，播放仍走内置音源）
    if (window.EchoNetEase && window.EchoNetEase.ready) {
      window.EchoNetEase.ready.then(() => {
        if (!window.EchoNetEase.isLoggedIn || !window.EchoNetEase.isLoggedIn()) return;
        if (!V.syncWyLiked) return;
        V.syncWyLiked(false).then(res => {
          if (!res || !res.ok) return;
          if (V.route && V.route.name === 'liked') V.rerender();
          else refreshSidebar();
        }).catch(() => {});
      });
    }
  }

  E.app = {
    init: boot,
    navigate: navigate,
    back: back,
    fwd: fwd,
    search: search,
    doSearch: search,
    refreshSidebar: refreshSidebar,
    refreshPlayer: refreshPlayer,
    refreshView: () => V.rerender(),
    openLyricPage: openLyricPage,
    closeLyricPage: closeLyricPage,
    setDesktopLyric: setDesktopLyric,
    applyLyricStyle: applyLyricStyle,
    toggleQueue: toggleQueue,
    checkUpdate: checkUpdate,
    info: {},
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
