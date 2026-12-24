/* 视图核心：路由分发、曲目表、右键菜单、添加到歌单、下载 */
(function () {
  'use strict';
  window.E = window.E || {};
  const U = E.util, St = E.state, P = E.player, S = St.S;
  const { esc, icon } = U;

  const V = (E.views = {
    pages: {},
    viewEl: null,
    route: null,
    token: 0,
    demoCache: null,
    demoPromise: null,
    sourcesCache: null,
    scan: null,
    download: null,
    search: { q: '', platform: '' },
  });

  V.init = function () { V.viewEl = document.getElementById('view'); };

  V.loadDemo = function (force) {
    if (V.demoCache && !force) return Promise.resolve(V.demoCache);
    if (V.demoPromise && !force) return V.demoPromise;
    V.demoPromise = window.echoAPI.invoke('sources:search', { platform: 'demo', keyword: '', limit: 50 })
      .then(res => {
        V.demoPromise = null;
        V.demoCache = (res && res.ok && Array.isArray(res.list)) ? res.list : [];
        return V.demoCache;
      })
      .catch(() => { V.demoPromise = null; V.demoCache = V.demoCache || []; return V.demoCache; });
    return V.demoPromise;
  };

  V.getSources = async function (force) {
    if (!force && V.sourcesCache) return V.sourcesCache;
    try {
      const list = await window.echoAPI.invoke('sources:list');
      V.sourcesCache = Array.isArray(list) ? list : [];
    } catch (e) {
      V.sourcesCache = V.sourcesCache || [];
    }
    return V.sourcesCache;
  };

  /* ---------- 音源健康状态（桌面 main.js / 安卓 EchoBridge 共用 sources:health） ---------- */
  V.updateInfo = null;
  V.sourceHealth = { at: 0, items: null, loading: null };
  V.HEALTH_TTL = 5 * 60 * 1000;
  V.healthLabel = function (status) {
    return status === 'ok' ? '可用' : status === 'slow' ? '较慢' : status === 'fail' ? '失效' : '未检测';
  };
  V.healthStatusClass = function (status) {
    return status === 'ok' || status === 'slow' || status === 'fail' ? status : 'unknown';
  };
  V.checkSourceHealth = function (force) {
    const st = V.sourceHealth;
    const now = Date.now();
    if (!force && st.items && now - st.at < V.HEALTH_TTL) return Promise.resolve(st.items);
    if (st.loading && !force) return st.loading;
    const p = window.echoAPI.invoke('sources:health', {})
      .then(async res => {
        if (res && res.ok && Array.isArray(res.items)) {
          st.items = res.items;
          st.at = res.checkedAt || Date.now();
          // 用匿名网页接口探测网易云搜索，不依赖登录账号
          if (window.EchoNetEase && EchoNetEase.searchTracks) {
            const wyItem = st.items.find(x => x && x.platform === 'wy');
            if (wyItem) {
              const t0 = Date.now();
              try {
                const pr = await EchoNetEase.searchTracks('周杰伦', 1, 0);
                const ms = Date.now() - t0;
                if (pr && pr.ok) Object.assign(wyItem, { status: ms > 3000 ? 'slow' : 'ok', ms: ms, count: (pr.list || []).length, error: '' });
                else if (pr && pr.error) Object.assign(wyItem, { status: 'fail', ms: ms, error: pr.error });
              } catch (e) { /* 保留服务端检测结果 */ }
            }
          }
          const switched = V.applyHealthAutoSwitch();
          if (switched) U.toast('当前优先源不可用，已自动切换到 ' + (U.srcName(switched) || switched), 'success', 2600);
        }
        st.loading = null;
        return st.items || [];
      })
      .catch(() => { st.loading = null; return st.items || []; });
    st.loading = p;
    return p;
  };
  V.healthItem = function (platformId) {
    const items = V.sourceHealth.items || [];
    return items.find(x => x && x.platform === platformId) || null;
  };
  V.autoSwitchOn = function () { return S.settings.autoSwitchSource !== false; };
  V.applyHealthAutoSwitch = function () {
    if (!V.autoSwitchOn()) return '';
    const items = V.sourceHealth.items || [];
    const cur = S.settings.searchPlatform || 'wy';
    const h = items.find(x => x && x.platform === cur);
    if (!h || h.status !== 'fail') return '';
    const rank = { ok: 0, slow: 1 };
    const cands = items.filter(x => x && x.platform !== cur && (x.status === 'ok' || x.status === 'slow'))
      .sort((a, b) => (rank[a.status] - rank[b.status]) || ((Number(a.ms) || 9999) - (Number(b.ms) || 9999)));
    if (!cands.length) return '';
    const best = cands[0].platform;
    S.settings.searchPlatform = best;
    if (V.search && V.search.platform === cur) V.search.platform = best;
    try { S.save(); } catch (e) { /* ignore */ }
    return best;
  };
  V.healthFallbackOrder = async function (exclude) {
    exclude = exclude || [];
    const platforms = await V.getPlatforms();
    let items = V.sourceHealth.items || [];
    if (!items.length) items = await V.checkSourceHealth(false);
    const rank = { ok: 0, slow: 1, unknown: 2, fail: 3 };
    const ids = platforms.map(p => p.id).filter(id => id !== 'demo' && id !== 'local' && exclude.indexOf(id) < 0);
    ids.sort((a, b) => {
      const ha = items.find(x => x && x.platform === a) || { status: 'unknown', ms: 9999 };
      const hb = items.find(x => x && x.platform === b) || { status: 'unknown', ms: 9999 };
      const ra = rank[ha.status] == null ? 2 : rank[ha.status];
      const rb = rank[hb.status] == null ? 2 : rank[hb.status];
      if (ra !== rb) return ra - rb;
      return (Number(ha.ms) || 9999) - (Number(hb.ms) || 9999);
    });
    return ids;
  };
  V.healthChipsHtml = function (platforms, currentId, opts) {
    opts = opts || {};
    const parts = [];
    (platforms || []).forEach(p => {
      const id = typeof p === 'string' ? p : p.id;
      const nm = typeof p === 'string' ? (U.srcName(id) || id) : (p.name || U.srcName(id) || id);
      if (id === 'demo' || id === 'local') return;
      const h = V.healthItem(id);
      const status = h ? h.status : 'unknown';
      const cls = V.healthStatusClass(status);
      const ms = h && h.ms ? ' · ' + h.ms + 'ms' : '';
      const title = nm + ' · ' + V.healthLabel(status) + ms + (h && h.error ? ' · ' + h.error : '');
      parts.push('<span class="src-health-chip' + (id === currentId ? ' current' : '') + (opts.itemClass ? ' ' + opts.itemClass : '') + '" data-platform="' + esc(id) + '" title="' + esc(title) + '">' +
        '<span class="src-health-dot ' + cls + '"></span>' + esc(nm) +
        (opts.showState ? '<span class="src-health-state ' + cls + '">' + V.healthLabel(status) + (h && h.ms ? ' ' + h.ms + 'ms' : '') + '</span>' : '') +
        '</span>');
    });
    return parts.join('');
  };
  function primaryArtist(s) {
    return String(s || '').split(/[\/、,，&;；]/)[0].trim();
  }
  V.primaryArtist = primaryArtist;

  const BUILTIN_SEARCH_PLATFORMS = ['kw', 'kg', 'tx', 'mg'];
  V.getPlatforms = async function () {
    const list = await V.getSources();
    const extra = [];
    list.forEach(r => {
      if (!r.enabled || !r.platforms) return;
      Object.keys(r.platforms).forEach(k => {
        if (k === 'wy' || k === 'demo' || BUILTIN_SEARCH_PLATFORMS.includes(k) || extra.includes(k)) return;
        const p = r.platforms[k];
        // 只有声明了 search 动作的扩展平台才显示搜索标签，避免出现点进去必然失败的平台
        if (p && Array.isArray(p.actions) && p.actions.includes('search')) extra.push(k);
      });
    });
    const hasPlatform = k => list.some(r => r.enabled && r.platforms && r.platforms[k]);
    const ids = ['wy', 'demo'].concat(BUILTIN_SEARCH_PLATFORMS.filter(hasPlatform)).concat(extra);
    return ids.map(id => ({ id, name: U.srcName(id) }));
  };

  V.emptyHtml = function (iconName, title, sub, extra) {
    return '<div class="empty"><div class="empty-icon">' + icon(iconName) + '</div>' +
      '<div class="empty-title">' + esc(title) + '</div>' +
      (sub ? '<div class="empty-sub">' + esc(sub) + '</div>' : '') +
      (extra || '') + '</div>';
  };

  V.isCurrent = function (token) { return token === V.token; };

  V.render = async function (route) {
    if (!V.viewEl) V.init();
    const el = V.viewEl;
    const my = ++V.token;
    V.route = route;
    const page = V.pages[route.name] || V.pages.discover;
    el.scrollTop = 0;
    try {
      await page(el, route.params || {}, my);
    } catch (e) {
      if (my !== V.token) return;
      console.error('[view]', e);
      el.innerHTML = '<div class="view-inner">' + V.emptyHtml('warn', '页面加载出错', (e && e.message) || String(e)) + '</div>';
    }
  };

  V.rerender = function () { return V.route ? V.render(V.route) : Promise.resolve(); };

  /* 同步列表高亮 / 播放动效 */
  V.updateActive = function () {
    const cur = P.getCurrent();
    const playing = P.isPlaying();
    document.querySelectorAll('#view .track-row, #view .duo-item').forEach(row => {
      const on = !!cur && row.dataset.key === cur.key;
      row.classList.toggle('active', on);
      row.classList.toggle('playing', on && playing);
    });
    const hero = document.querySelector('#view .hero-art');
    if (hero) hero.classList.toggle('playing', playing);
  };

  /* 同步喜欢按钮外观 */
  V.updateLikes = function () {
    const ne = window.EchoNetEase;
    const loggedIn = !!(ne && ne.isLoggedIn && ne.isLoggedIn());
    const remoteKeys = new Set((loggedIn && Array.isArray(S.wyLiked)) ? S.wyLiked.map(t => t && t.key) : []);
    document.querySelectorAll('#view .track-row, #view .duo-item').forEach(row => {
      const btn = row.querySelector('.like-btn');
      if (!btn) return;
      const key = row.dataset.key;
      const liked = (row.dataset.source === 'wy' && loggedIn) ? remoteKeys.has(key) : St.isLiked(key);
      btn.classList.toggle('liked', liked);
      btn.innerHTML = icon(liked ? 'heart-fill' : 'heart');
      btn.title = liked ? '取消喜欢' : '喜欢';
    });
  };

  /* ---------- 红心喜欢（网易云歌曲登录后写回网易云，失败不改本地列表） ---------- */
  const likePending = new Set();
  V.wyTrackId = function (track) {
    if (!track) return '';
    const raw = track.id != null ? track.id : ((track.info && (track.info.songId != null ? track.info.songId : track.info.id)) || '');
    return String(raw).replace(/^wy:/, '');
  };
  V.isRemoteLiked = function (track) {
    if (!track || track.source !== 'wy') return false;
    const ne = window.EchoNetEase;
    if (!ne || !ne.isLoggedIn || !ne.isLoggedIn()) return false;
    return !!(track.key && (S.wyLiked || []).some(x => x && x.key === track.key));
  };
  V.isTrackLiked = function (track) {
    if (!track) return false;
    const ne = window.EchoNetEase;
    if (track.source === 'wy' && ne && ne.isLoggedIn && ne.isLoggedIn()) return V.isRemoteLiked(track);
    return St.isLiked(track.key);
  };
  function refreshLikeUi() {
    V.updateLikes();
    try { if (E.app && typeof E.app.refreshPlayer === 'function') E.app.refreshPlayer(); } catch (e) { /* ignore */ }
    if (V.route && V.route.name === 'liked') {
      const view = V.viewEl;
      const top = view ? view.scrollTop : 0;
      Promise.resolve(V.rerender()).then(() => { if (view) view.scrollTop = top; });
    }
  }
  V.toggleLikeSync = async function (track, opts) {
    opts = opts || {};
    const btn = opts.btn || null;
    if (!track || !track.key) return false;
    if (likePending.has(track.key)) return false;
    const ne = window.EchoNetEase;
    const loggedIn = !!(ne && ne.isLoggedIn && ne.isLoggedIn());
    const isWy = track.source === 'wy';
    const remoteLiked = V.isRemoteLiked(track);
    const localLiked = St.isLiked(track.key);

    if (!isWy) {
      const liked = St.toggleLike(track);
      U.toast(liked ? '已添加到我喜欢的音乐' : '已取消喜欢', liked ? 'success' : 'info', 1400);
      return liked;
    }
    if (!ne) {
      U.toast('网易云模块不可用，无法写回「我喜欢的音乐」', 'error', 2400);
      return false;
    }
    if (!loggedIn) {
      const st = ne.status ? ne.status() : {};
      if (st && st.invalid) {
        U.toast('网易云登录状态已失效，请重新扫码登录', 'error', 2800);
      } else {
        U.toast('尚未登录网易云账号，请先在设置页登录后再点红心', 'error', 2800);
      }
      refreshLikeUi();
      return false;
    }

    // 网易云歌曲 + 已登录：红心以网易云为准，所有变更先写回网易云，失败不改本地列表
    const action = opts.action === 'like' || opts.action === 'unlike'
      ? opts.action
      : (remoteLiked ? 'unlike' : 'like');

    if (action === 'unlike' && !remoteLiked) {
      // 不在网易云「我喜欢的音乐」里（仅本机收藏）：直接移除本机收藏
      if (localLiked) {
        St.toggleLike(track);
        U.toast('已取消喜欢', 'info', 1400);
      }
      return true;
    }
    if (typeof ne.likeTrack !== 'function') {
      U.toast('当前版本不支持写回网易云，请更新应用后重试', 'error', 2400);
      return false;
    }
    const id = V.wyTrackId(track);
    if (!/^\d+$/.test(id)) {
      U.toast('歌曲 ID 无效，无法写回网易云', 'error', 2400);
      return false;
    }
    const wantLike = action === 'like';
    likePending.add(track.key);
    if (btn) btn.disabled = true;
    try {
      const res = await ne.likeTrack(id, wantLike);
      if (!res || !res.ok) {
        const msg = (res && res.needLogin)
          ? (res.error || '网易云登录状态已失效，请重新扫码登录')
          : ((wantLike ? '添加喜欢失败：' : '取消喜欢失败：') + ((res && res.error) || '未知错误'));
        U.toast(msg, 'error', 3000);
        if (res && res.needLogin) refreshLikeUi();
        return false;
      }
      if (wantLike) {
        const sl = St.slim(track);
        if (sl && !(S.wyLiked || []).some(x => x && x.key === sl.key)) {
          S.wyLiked = [sl].concat(S.wyLiked || []);
          S.wyTotal = (Number(S.wyTotal) || 0) + 1;
        }
        S.wyLikedAt = Date.now();
        if (!St.isLiked(track.key)) St.toggleLike(track);
        else St.save();
        St.emit('wyLiked', { count: (S.wyLiked || []).length, total: S.wyTotal });
        U.toast('已添加喜欢，并同步到网易云「我喜欢的音乐」', 'success', 2000);
      } else {
        S.wyLiked = (S.wyLiked || []).filter(x => !x || x.key !== track.key);
        S.wyTotal = Math.max(0, (Number(S.wyTotal) || 0) - 1);
        S.wyLikedAt = Date.now();
        if (St.isLiked(track.key)) St.toggleLike(track);
        else St.save();
        St.emit('wyLiked', { count: (S.wyLiked || []).length, total: S.wyTotal });
        U.toast('已取消喜欢，并同步到网易云「我喜欢的音乐」', 'success', 2000);
      }
      refreshLikeUi();
      return true;
    } catch (e) {
      U.toast((wantLike ? '添加喜欢失败：' : '取消喜欢失败：') + ((e && e.message) || String(e)), 'error', 2800);
      return false;
    } finally {
      likePending.delete(track.key);
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  };

  V.onScanProgress = function (info) {
    V.scan = info || null;
    const t = document.getElementById('scan-text');
    const f = document.getElementById('scan-fill');
    if (t) t.textContent = info ? ('正在扫描 (' + info.current + '/' + info.total + ')：' + (info.file || '')) : '扫描完成';
    if (f) f.style.width = info && info.total ? Math.round((info.current / info.total) * 100) + '%' : (info ? '0%' : '100%');
  };

  /* 列表通用操作按钮（播放全部 / 随机播放） */

  /* ---------- 曲目表 ---------- */
  V.trackTableHtml = function (tracks, opts) {
    opts = opts || {};
    const cur = P.getCurrent();
    const playing = P.isPlaying();
    const rows = tracks.map((t, i) => {
      const liked = typeof opts.isLiked === 'function' ? !!opts.isLiked(t) : V.isTrackLiked(t);
      const remoteOnly = liked && !St.isLiked(t.key);
      const active = !!cur && cur.key === t.key;
      const tags = (opts.hideSource ? '' : U.srcBadge(t.source)) + (t.source === 'local' && t.format ? '<span class="tr-fmt">' + esc(t.format) + '</span>' : '') +
        (t.reason ? '<span class="reason-tag" title="推荐理由">' + icon('spark') + esc(t.reason) + '</span>' : '');
      return '<div class="track-row' + (active ? ' active' : '') + (active && playing ? ' playing' : '') + '" data-key="' + esc(t.key) + '" data-source="' + esc(t.source || '') + '" data-idx="' + i + '"' + (remoteOnly ? ' data-remote-liked="1"' : '') + '>' +
        '<div class="tr-idx">' +
          '<span class="tr-num">' + String(i + 1).padStart(2, '0') + '</span>' +
          '<span class="tr-play">' + icon('play', 'use-play') + icon('pause', 'use-pause') + '</span>' +
          '<span class="eq"><i></i><i></i><i></i></span>' +
        '</div>' +
        '<div class="tr-main">' +
          '<div class="tr-cover"><img src="' + esc(U.trackCover(t)) + '" alt="" draggable="false" loading="lazy" decoding="async"></div>' +
          '<div class="tr-title-wrap"><div class="tr-name" title="' + esc(t.name) + '">' + esc(t.name) + '</div><div class="tr-martist">' + esc(t.artist || '') + '</div><div class="tr-tags">' + tags + '</div></div>' +
        '</div>' +
        '<div class="tr-artist" title="' + esc(t.artist || '') + '">' + esc(t.artist) + '</div>' +
        '<div class="tr-album" title="' + esc(t.album || '') + '">' + esc(t.album || '—') + '</div>' +
        '<div class="tr-dur">' + (t.duration ? U.fmtTime(t.duration) : '--:--') + '</div>' +
        '<div class="tr-actions">' +
          '<button class="icon-btn like-btn' + (liked ? ' liked' : '') + '" data-act="like" title="' + (liked ? '取消喜欢' : '喜欢') + '">' + icon(liked ? 'heart-fill' : 'heart') + '</button>' +
          '<button class="icon-btn dislike-btn' + (St.isDisliked(t.key) ? ' on' : '') + '" data-act="dislike" title="不感兴趣（减少同类推荐）">' + icon('dislike') + '</button>' +
          '<button class="icon-btn" data-act="next" title="下一首播放">' + icon('plus') + '</button>' +
          '<button class="icon-btn" data-act="more" title="更多">' + icon('more') + '</button>' +
        '</div>' +
      '</div>';
    }).join('');
    return '<div class="track-table"><div class="tt-head">' +
      '<div class="tt-col-idx">#</div><div>标题</div><div>歌手</div><div class="tt-col-album">专辑</div><div>时长</div><div class="tt-col-actions">操作</div>' +
      '</div>' + rows + '</div>';
  };

  V.wireTrackTable = function (table, tracks, opts) {
    if (!table) return;
    opts = opts || {};
    table.addEventListener('click', e => {
      const row = e.target.closest('.track-row');
      if (!row) return;
      const idx = Number(row.dataset.idx);
      const t = tracks[idx];
      if (!t) return;
      const btn = e.target.closest('[data-act]');
      if (btn) {
        const act = btn.dataset.act;
        if (act === 'like') {
          if (typeof opts.onLike === 'function') { opts.onLike(t, btn, row); return; }
          V.toggleLikeSync(t, { btn });
          return;
        }
        if (act === 'next') { P.enqueueNext(t); return; }
        if (act === 'dislike') {
          const d = St.toggleDislike(t);
          row.querySelectorAll('.dislike-btn').forEach(b => b.classList.toggle('on', d));
          U.toast(d ? '已标记「不感兴趣」，之后会减少同类推荐' : '已取消「不感兴趣」标记', d ? 'info' : 'info', 1600);
          return;
        }
        if (act === 'more') {
          const r = btn.getBoundingClientRect();
          V.openTrackMenu(r.right - 180, r.bottom + 4, t, tracks, idx, opts);
          return;
        }
      }
      P.playList(tracks, idx);
    });
    table.addEventListener('contextmenu', e => {
      const row = e.target.closest('.track-row');
      if (!row) return;
      e.preventDefault();
      const idx = Number(row.dataset.idx);
      const t = tracks[idx];
      if (t) V.openTrackMenu(e.clientX, e.clientY, t, tracks, idx, opts);
    });
  };

  V.listActionsHtml = function (list, opts) {
    opts = opts || {};
    if (!list.length) return '';
    return '<button class="btn primary" data-list-act="play-all">' + icon('play') + '播放全部</button>' +
      '<button class="btn ghost" data-list-act="play-shuffle">' + icon('shuffle') + '随机播放</button>';
  };

  V.wireListActions = function (root, list, opts) {
    if (!root) return;
    root.addEventListener('click', e => {
      const btn = e.target.closest('[data-list-act]');
      if (!btn || !list.length) return;
      if (btn.dataset.listAct === 'play-all') { P.playList(list, 0, { restart: true }); return; }
      if (btn.dataset.listAct === 'play-shuffle') {
        if (S.settings.mode !== 'shuffle') { S.settings.mode = 'shuffle'; St.save(); St.emit('mode'); }
        const start = Math.floor(Math.random() * list.length);
        P.playList(list, start, { restart: true });
      }
    });
  };

  /* ---------- 右键菜单 ---------- */
  V.openTrackMenu = function (x, y, track, list, index, opts) {
    opts = opts || {};
    const liked = typeof opts.isLiked === 'function' ? !!opts.isLiked(track) : V.isTrackLiked(track);
    const items = [
      { label: '立即播放', icon: 'play', onClick: () => P.playList(list || [track], index || 0, { restart: true }) },
      { label: '下一首播放', icon: 'plus', onClick: () => P.enqueueNext(track) },
      { type: 'sep' },
      { label: liked ? '取消喜欢' : '喜欢', icon: liked ? 'heart-fill' : 'heart', onClick: () => {
        if (typeof opts.onLike === 'function') opts.onLike(track);
        else V.toggleLikeSync(track);
      } },
      { label: St.isDisliked(track.key) ? '取消「不感兴趣」' : '不感兴趣（减少同类推荐）', icon: 'dislike', onClick: () => {
        const d = St.toggleDislike(track);
        U.toast(d ? '已标记「不感兴趣」，之后会减少同类推荐' : '已取消「不感兴趣」标记', 'info', 1600);
      } },
      { label: '添加到歌单', icon: 'playlist', onClick: () => V.openAddToPlaylist(track) },
      { label: '下载', icon: 'download', onClick: () => V.openDownloadDialog(track) },
    ];
    if (track.localPath) {
      items.push({ type: 'sep' }, { label: '在文件夹中显示', icon: 'folder', onClick: () => window.echoAPI.invoke('shell:showItem', track.localPath) });
    }
    if (typeof opts.onRemove === 'function') {
      items.push({ type: 'sep' }, { label: opts.removeLabel || '从歌单中移除', icon: 'trash', danger: true, onClick: () => opts.onRemove(track) });
    }
    U.contextMenu(x, y, items);
  };

  /* ---------- 添加到歌单 ---------- */
  V.openAddToPlaylist = function (track) {
    const listHtml = S.playlists.map(p =>
      '<div class="pl-mini-item" data-id="' + esc(p.id) + '">' + icon('playlist') + '<span>' + esc(p.name) + '</span><em class="pl-mini-count">' + p.tracks.length + ' 首</em></div>'
    ).join('');
    const body = '<div class="pl-mini-list" id="pl-pick-list">' + listHtml +
      '<div class="pl-mini-item" data-new="1">' + icon('plus') + '<span class="pl-mini-new">新建歌单并添加</span></div></div>';
    U.openModal({
      title: '添加到歌单', icon: 'playlist', body,
      onMount: (b, close) => {
        b.addEventListener('click', async e => {
          const item = e.target.closest('.pl-mini-item');
          if (!item) return;
          if (item.dataset.new) {
            const name = await U.promptDialog({ title: '新建歌单', label: '歌单名称', placeholder: '例如：深夜单曲循环', okText: '创建', icon: 'playlist' });
            if (!name) return;
            const pl = St.createPlaylist(name);
            St.playlistAdd(pl.id, track);
            U.toast('已添加到歌单「' + pl.name + '」', 'success');
            close();
            return;
          }
          const id = item.dataset.id;
          const r = St.playlistAdd(id, track);
          const pl = S.playlists.find(p => p.id === id);
          if (r === 'ok') U.toast('已添加到歌单「' + (pl ? pl.name : '') + '」', 'success');
          else if (r === 'dup') U.toast('这首歌已在该歌单中', 'info');
          else U.toast('歌单不存在', 'error');
          close();
        });
      },
    });
  };

  /* ---------- 下载 ---------- */
  V.onDownloadProgress = function (p) {
    const st = V.download;
    if (!st || !p) return;
    st.received = p.received || 0;
    st.total = p.total || 0;
    const fill = document.getElementById('dl-fill');
    const pct = document.getElementById('dl-pct');
    const txt = document.getElementById('dl-state');
    const pctNum = st.total ? Math.min(100, Math.round((st.received / st.total) * 100)) : 0;
    if (fill) fill.style.width = (st.total ? pctNum : 100) + '%';
    if (fill) fill.classList.toggle('indeterminate', !st.total);
    if (pct) pct.textContent = st.total ? pctNum + '%' : U.fmtBytes(st.received);
    if (txt) txt.textContent = st.total ? '正在下载… ' + U.fmtBytes(st.received) + ' / ' + U.fmtBytes(st.total) : '正在下载…';
  };

  V.openDownloadDialog = function (track) {
    const q0 = S.settings.downloadQuality || '320k';
    const info = (E.app && E.app.info) || {};
    const dir0 = S.settings.downloadDir || info.defaultDownloadDir || '';
    const body =
      '<div class="dl-track">' +
        '<img src="' + esc(U.trackCover(track)) + '" alt="">' +
        '<div class="dl-track-info"><div class="dl-track-name">' + esc(track.name) + '</div><div class="dl-track-artist">' + esc(track.artist) + (track.album ? ' · ' + esc(track.album) : '') + '</div></div>' +
      '</div>' +
      '<span class="m-label">下载音质</span>' +
      '<div class="pick-list" id="dl-quality">' +
        St.QUALITIES.map(x =>
          '<label class="pick-item' + (x.id === q0 ? ' active' : '') + '" data-q="' + x.id + '">' +
            '<input type="radio" name="dlq" value="' + x.id + '"' + (x.id === q0 ? ' checked' : '') + '>' +
            '<span class="pick-radio"></span>' +
            '<div class="pick-text"><div class="pick-name">' + esc(x.label) + '<span class="q-tag">' + (x.id === 'flac' ? 'FLAC' : x.id.toUpperCase()) + '</span></div><div class="pick-desc">' + esc(x.desc) + '</div></div>' +
          '</label>'
        ).join('') +
      '</div>' +
      '<span class="m-label">保存到</span>' +
      '<div class="field-row"><input class="input" id="dl-dir" readonly value="' + esc(dir0) + '"><button class="btn ghost" id="dl-pick-dir" type="button">更改</button></div>' +
      '<div class="dl-progress" id="dl-progress" hidden><div class="dl-bar"><div class="dl-fill" id="dl-fill"></div></div><div class="dl-status"><span id="dl-state">准备中…</span><span id="dl-pct">0%</span></div></div>' +
      '<div id="dl-result"></div>';

    U.openModal({
      title: '下载歌曲', icon: 'download', body, wide: true, sticky: true,
      actions: [
        { label: '关闭', onClick: () => { V.download = null; } },
        {
          label: '开始下载', kind: 'primary', closeAfter: false,
          onClick: async (close, mask, btn) => {
            const dir = (mask.querySelector('#dl-dir').value || '').trim();
            const activePick = mask.querySelector('#dl-quality .pick-item.active');
            const quality = (activePick && activePick.dataset.q) || q0;
            const resultEl = mask.querySelector('#dl-result');
            if (!dir) { U.toast('请先选择保存目录', 'error'); return false; }
            const st = { received: 0, total: 0 };
            V.download = st;
            mask.querySelector('#dl-progress').hidden = false;
            resultEl.innerHTML = '';
            btn.textContent = '下载中…';
            btn.disabled = true;
            try {
              let url = null;
              if ((track.source === 'local' || track.source === 'demo') && track.url) url = track.url;
              if (!url) {
                const res = await window.echoAPI.invoke('sources:resolveUrl', { platform: track.source, info: track.info || { id: track.id, songmid: track.id }, quality });
                if (!res || !res.ok || !res.url) throw new Error((res && res.error) || '无法解析下载地址');
                url = res.url;
              }
              const fileName = U.sanitizeFileName(track.artist + ' - ' + track.name);
              const r = await window.echoAPI.invoke('download:start', { url, destDir: dir, fileName });
              if (!r || !r.ok) throw new Error((r && r.error) || '下载失败');
              let item = null;
              try { item = await window.echoAPI.invoke('local:read', r.path); } catch (e) { item = null; }
              if (item) {
                item.addedAt = Date.now();
                if (!S.downloads.some(x => x.localPath === item.localPath)) S.downloads.unshift(St.slim(item));
                else { const i = S.downloads.findIndex(x => x.localPath === item.localPath); S.downloads[i] = St.slim(item); }
                St.save();
              }
              V.download = null;
              U.toast('下载完成：' + (item ? item.name : track.name), 'success');
              resultEl.innerHTML = '<div class="dl-result ok">' + icon('check') + '<div class="dl-ok-text"><b>下载完成</b><span>' + esc(r.path) + '</span></div>' +
                '<button class="btn sm ghost" id="dl-open-dir" type="button">打开文件夹</button></div>';
              const openBtn = resultEl.querySelector('#dl-open-dir');
              if (openBtn) openBtn.addEventListener('click', () => window.echoAPI.invoke('shell:showItem', r.path));
              btn.textContent = '再次下载';
              btn.disabled = false;
            } catch (e) {
              V.download = null;
              const msg = (e && e.message) || String(e);
              resultEl.innerHTML = '<div class="dl-result err">' + icon('warn') + '<div class="dl-ok-text"><b>下载失败</b><span>' + esc(msg) + '</span></div></div>';
              btn.textContent = '重试';
              btn.disabled = false;
            }
            return false;
          },
        },
      ],
      onMount: (b, close, mask) => {
        const qBox = mask.querySelector('#dl-quality');
        if (qBox) qBox.addEventListener('click', e => {
          const item = e.target.closest('.pick-item');
          if (!item) return;
          qBox.querySelectorAll('.pick-item').forEach(x => x.classList.remove('active'));
          item.classList.add('active');
          const radio = item.querySelector('input');
          if (radio) radio.checked = true;
        });
        const pickBtn = mask.querySelector('#dl-pick-dir');
        if (pickBtn) pickBtn.addEventListener('click', async () => {
          const dir = await window.echoAPI.invoke('dialog:pickFolder', { title: '选择下载保存目录', defaultPath: mask.querySelector('#dl-dir').value || undefined });
          if (dir) mask.querySelector('#dl-dir').value = dir;
        });
      },
      onClose: () => { V.download = null; },
    });
  };
})();
