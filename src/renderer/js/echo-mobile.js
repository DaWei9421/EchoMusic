/* Music 安卓端桥接层：在 WebView 中补齐与桌面端 preload 相同的 window.echoAPI 接口。
 * 仅当页面里没有由 Electron preload 注入的 echoAPI 时生效，桌面端会直接跳过本文件。 */
(function () {
  if (window.echoAPI && typeof window.echoAPI.invoke === 'function') return;
  window.__ECHO_MOBILE__ = true;

  // 手机端界面适配：viewport + 移动端样式表 + html.mobile 作用域
  try {
    const doc = document;
    doc.documentElement.classList.add('mobile');
    const meta = doc.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
    (doc.head || doc.documentElement).appendChild(meta);
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/mobile.css';
    (doc.head || doc.documentElement).appendChild(link);
  } catch (e) { /* ignore */ }

  // 安卓返回键：优先收起浮层，否则由原生退到后台
  window.__echoMobileBack = function () {
    try {
      const lp = document.getElementById('lyric-page');
      if (lp && lp.classList.contains('open')) { const b = document.getElementById('lp-close'); if (b) { b.click(); return true; } }
      const modal = document.querySelector('.modal-mask');
      if (modal) { const c = modal.querySelector('.modal-close'); if (c) { c.click(); return true; } }
      const qd = document.getElementById('queue-drawer');
      if (qd && qd.classList.contains('open')) { const c = document.getElementById('qd-close'); if (c) { c.click(); return true; } }
      const ctx = document.getElementById('ctx-root');
      if (ctx && ctx.innerHTML.trim()) { ctx.innerHTML = ''; return true; }
    } catch (e) { /* ignore */ }
    return false;
  };

  const pending = new Map();
  const listeners = {};
  let seq = 0;

  window.__echoBridge = {
    _resolve: function (id, result) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p(result);
    },
    _emit: function (ch, data) {
      (listeners[ch] || []).forEach(function (fn) { try { fn(data); } catch (e) { /* ignore */ } });
    },
  };

  function invokeNative(channel, data) {
    return new Promise(function (resolve) {
      const id = String(++seq);
      pending.set(id, resolve);
      try {
        const payload = data === undefined ? null : data;
        window.EchoNative.call(id, String(channel), JSON.stringify(payload));
      } catch (e) {
        pending.delete(id);
        resolve({ ok: false, error: '原生桥调用失败：' + (e && e.message ? e.message : e) });
      }
    });
  }
  // 供安卓端自定义音源运行时绕过本地拦截、直接走原生通道
  window.__echoNativeInvoke = invokeNative;

  window.echoAPI = {
    invoke: function (channel, data) {
      // 安卓端自定义音源（fish_music / 用户导入脚本）在 WebView 沙箱里运行，相关通道先交给本地运行时处理
      try {
        if (typeof window.__echoLocalInvoke === 'function') {
          const r = window.__echoLocalInvoke(channel, data);
          if (r && typeof r.then === 'function') return r;
        }
      } catch (e) { /* 本地运行时异常时回退原生 */ }
      return invokeNative(channel, data);
    },
    on: function (channel, cb) {
      if (typeof cb !== 'function') return;
      (listeners[channel] = listeners[channel] || []).push(cb);
    },
    assetUrl: function (rel) {
      return 'file:///android_asset/www/' + String(rel || '').replace(/^\/+/, '');
    },
    fileUrl: function (p) {
      p = String(p || '');
      if (/^(file|content|https?):/i.test(p)) return p;
      return 'file://' + p;
    },
  };
})();

/* ============ 移动端界面外壳（网易云音乐手机版风格） ============ */
(function () {
  if (!window.__ECHO_MOBILE__) return;
  if (window.__echoMobileUI) return;
  const ROOT_TABS = ['discover', 'search', 'liked', 'mine'];
  const ui = { inited: false, lpSlider: null, lastRoute: '', timer: 0, suppressClick: false };
  window.__echoMobileUI = ui;

  function q(sel, root) {
    try { return (root || document).querySelector(sel); } catch (e) { return null; }
  }
  function qa(sel, root) {
    try { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); } catch (e) { return []; }
  }
  function curRoute() {
    const v = window.E && E.views;
    return (v && v.route && v.route.name) || 'discover';
  }
  function isRoot(name) { return ROOT_TABS.indexOf(name) >= 0; }
  function esc(s) {
    const U = window.E && E.util;
    return U && U.esc ? U.esc(String(s == null ? '' : s)) : String(s == null ? '' : s);
  }
  function icon(n, c) {
    const U = window.E && E.util;
    return U && U.icon ? U.icon(n, c) : '';
  }

  /* ---------- 返回键路由处理 ---------- */
  ui.handleBack = function () {
    if (isRoot(curRoute())) return false;
    const nb = q('#nav-back');
    if (nb && !nb.disabled && window.E.app && E.app.back) { E.app.back(); return true; }
    if (window.E.app && E.app.navigate) { E.app.navigate({ name: 'discover' }); return true; }
    return false;
  };
  const prevBack = window.__echoMobileBack;
  window.__echoMobileBack = function () {
    try {
      const root = document.documentElement;
      if (root.classList.contains('m-reco-open')) {
        root.classList.remove('m-reco-open');
        const v = document.getElementById('view');
        if (v) { try { v.scrollTo({ top: 0, behavior: 'auto' }); } catch (err) { v.scrollTop = 0; } }
        return true;
      }
    } catch (e) { /* ignore */ }
    try { if (prevBack && prevBack()) return true; } catch (e) { /* ignore */ }
    try { return !!ui.handleBack(); } catch (e) { return false; }
  };

  function addSymbol(id, inner) {
    if (document.getElementById(id)) return;
    const ref = document.getElementById('i-music') || document.getElementById('i-search');
    const svg = ref && ref.ownerSVGElement;
    if (!svg) return;
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
    s.setAttribute('id', id);
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = inner;
    svg.appendChild(s);
  }

  /* ---------- 原生安全区（状态栏 / 导航栏与 WebView 的实际重叠量） ---------- */
  ui.applyInsets = function () {
    if (!window.echoAPI || typeof window.echoAPI.invoke !== 'function') return;
    try {
      Promise.resolve(window.echoAPI.invoke('ui:insets', {})).then(function (r) {
        if (!r || r.ok === false) return;
        const root = document.documentElement;
        const top = Math.max(0, Math.round(Number(r.top) || 0));
        const bottom = Math.max(0, Math.round(Number(r.bottom) || 0));
        root.style.setProperty('--m-safe-top', top + 'px');
        root.style.setProperty('--m-safe-bottom', bottom + 'px');
      }).catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  };

  /* ---------- 底部迷你播放条：左右滑动切歌 ---------- */
  function bindPlayerSwipe(pb) {
    const THRESHOLD = 48; // 触发切歌的最小横向位移（px）
    let sx = 0, sy = 0, dx = 0, active = false, dragging = false, pid = -1, st = 0;
    const reset = function () {
      pb.classList.remove('m-swiping');
      pb.style.transform = '';
      active = false; dragging = false; pid = -1;
    };
    pb.addEventListener('touchstart', function (e) {
      if (!e.touches || e.touches.length !== 1) { reset(); return; }
      const t = e.touches[0];
      sx = t.clientX; sy = t.clientY; dx = 0; st = Date.now();
      active = true; dragging = false; pid = t.identifier;
    }, { passive: true });
    pb.addEventListener('touchmove', function (e) {
      if (!active) return;
      let t = null;
      for (let i = 0; i < e.touches.length; i++) {
        if (e.touches[i].identifier === pid) { t = e.touches[i]; break; }
      }
      if (!t) return;
      const mx = t.clientX - sx, my = t.clientY - sy;
      if (!dragging) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        if (Math.abs(mx) <= Math.abs(my)) { active = false; return; } // 纵向滑动交给页面滚动
        dragging = true;
        pb.classList.add('m-swiping');
      }
      if (e.cancelable) e.preventDefault();
      dx = Math.max(-96, Math.min(96, mx));
      pb.style.transform = 'translateX(' + (dx * 0.55).toFixed(1) + 'px)';
    }, { passive: false });
    const finish = function () {
      if (!active) { reset(); return; }
      const wasDrag = dragging;
      const delta = dx;
      const elapsed = Date.now() - st;
      reset();
      if (!wasDrag) return;
      ui.suppressClick = true;
      setTimeout(function () { ui.suppressClick = false; }, 360);
      const fast = elapsed < 260 && Math.abs(delta) > 24;
      if (Math.abs(delta) < THRESHOLD && !fast) return;
      const P = window.E && E.player;
      if (!P) return;
      try {
        if (delta < 0) P.next();      // 左滑：下一首
        else P.prev(true);            // 右滑：上一首
      } catch (err) { /* ignore */ }
    };
    pb.addEventListener('touchend', finish, { passive: true });
    pb.addEventListener('touchcancel', finish, { passive: true });
    pb.addEventListener('click', function (e) {
      if (!ui.suppressClick) return;
      ui.suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }

  /* ---------- 顶部返回 / 底部 Tab / 播放条增强 / 歌词页进度 ---------- */
  function buildChrome() {
    const tb = q('#titlebar');
    if (tb && !q('#m-back', tb)) {
      const back = document.createElement('button');
      back.id = 'm-back';
      back.className = 'm-back';
      back.type = 'button';
      back.setAttribute('aria-label', '返回');
      back.innerHTML = '<svg class="icon"><use href="#i-back"></use></svg>';
      tb.insertBefore(back, tb.firstChild);
      back.addEventListener('click', function () {
        if (!isRoot(curRoute())) {
          const nb = q('#nav-back');
          if (nb && !nb.disabled && E.app && E.app.back) E.app.back();
          else if (E.app && E.app.navigate) E.app.navigate({ name: 'discover' });
        }
      });
    }
    if (!q('.m-head', tb)) {
      const head = document.createElement('div');
      head.className = 'm-head';
      const h = new Date().getHours();
      const greet = h < 6 ? '夜深了，听点安静的吧' : (h < 12 ? '早上好，今天想听点什么？' : (h < 18 ? '下午好，来点喜欢的音乐' : '晚上好，今天想听点什么？'));
      head.innerHTML =
        '<span class="m-head-logo">' + icon('music') + '</span>' +
        '<span class="m-head-text"><strong>发现音乐</strong><em>' + greet + '</em></span>' +
        '<button type="button" class="m-avatar" data-m-avatar aria-label="我的">M</button>';
      const sw = q('.search-wrap', tb);
      tb.insertBefore(head, sw || tb.firstChild);
      if (sw && !q('.m-search-cancel', tb)) {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'm-search-cancel';
        cancel.textContent = '取消';
        tb.insertBefore(cancel, sw.nextSibling);
      }
    }
    if (!q('#m-tabbar')) {
      const nav = document.createElement('nav');
      nav.id = 'm-tabbar';
      nav.setAttribute('role', 'tablist');
      nav.innerHTML = [
        ['discover', 'disc', '发现'],
        ['search', 'search', '搜索'],
        ['liked', 'heart', '喜欢'],
        ['mine', 'user', '我的'],
      ].map(function (t) {
        return '<button type="button" class="m-tab" role="tab" data-tab="' + t[0] + '">' + icon(t[1]) + '<span>' + t[2] + '</span></button>';
      }).join('');
      document.body.appendChild(nav);
      nav.addEventListener('click', function (e) {
        const b = e.target.closest && e.target.closest('.m-tab');
        if (!b) return;
        const name = b.dataset.tab;
        if (curRoute() === name) {
          const v = q('#view');
          if (v) { try { v.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { v.scrollTop = 0; } }
          return;
        }
        if (E.app && E.app.navigate) E.app.navigate({ name: name });
      });
    }
    // 将全屏层提升到 body 直属，避免被 #app 的层叠上下文压在悬浮导航栏下方
    ['lyric-page', 'queue-drawer'].forEach(function (id) {
      const el = q('#' + id);
      if (el && el.parentNode !== document.body) document.body.appendChild(el);
    });
    const pb = q('#playerbar');
    if (pb && !q('#m-mini-prog', pb)) {
      const prog = document.createElement('div');
      prog.id = 'm-mini-prog';
      prog.innerHTML = '<i></i>';
      pb.appendChild(prog);
    }
    const pbLeft = q('#playerbar .pb-left');
    if (pbLeft && !pbLeft.dataset.mBound) {
      pbLeft.dataset.mBound = '1';
      pbLeft.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('#pb-like')) return;
        if (E.app && E.app.openLyricPage) E.app.openLyricPage();
      });
    }
    if (pb && !pb.dataset.mSwipeBound) {
      pb.dataset.mSwipeBound = '1';
      bindPlayerSwipe(pb);
    }
    const left = q('#lyric-page .lp-left');
    if (left && !q('#lp-mprog')) {
      const box = document.createElement('div');
      box.id = 'lp-mprog';
      box.className = 'lp-mprog';
      box.innerHTML =
        '<div class="slider" id="lp-slider">' +
          '<div class="slider-track"><div class="slider-buf"></div><div class="slider-fill"></div></div>' +
          '<div class="slider-thumb"></div>' +
        '</div>' +
        '<div class="lp-mtimes"><span id="lp-cur">00:00</span><span id="lp-dur">00:00</span></div>';
      const artist = q('#lp-artist', left);
      const controls = q('.lp-controls', left);
      if (artist && artist.parentNode) artist.parentNode.insertBefore(box, artist.nextSibling);
      else if (controls && controls.parentNode) controls.parentNode.insertBefore(box, controls);
      else left.appendChild(box);
    }
  }

  function bindSliders() {
    if (ui.lpSlider) return;
    const E = window.E;
    if (!E || !E.util || !E.player) return;
    const el = q('#lp-slider');
    if (!el || !E.util.bindSlider) return;
    const U = E.util, P = E.player;
    ui.lpSlider = U.bindSlider(el, {
      value: 0,
      onInput: function (v) {
        const d = P.getDuration() || 0;
        const c = q('#lp-cur');
        if (c) c.textContent = U.fmtTime(v * d);
      },
      onChange: function (v) {
        const d = P.getDuration() || 0;
        if (d > 0) { try { P.seek(v * d); } catch (e) { /* ignore */ } }
      },
    });
  }

  function centerActive(boxSel, itemSel) {
    const box = q(boxSel), item = q(itemSel);
    if (!box || !item) return;
    const ir = item.getBoundingClientRect(), br = box.getBoundingClientRect();
    if (!br.width || !ir.width) return;
    if (ir.left < br.left + 2 || ir.right > br.right - 2) {
      box.scrollLeft += (ir.left - br.left) - (br.width - ir.width) / 2;
    }
  }

  function syncChrome() {
    const route = curRoute();
    if (ui.lastRoute !== route) {
      ui.lastRoute = route;
      const root = document.documentElement;
      if (root.getAttribute('data-m-route') !== route) root.setAttribute('data-m-route', route);
      if (route !== 'discover') root.classList.remove('m-reco-open');
      try { if (window.E && E.util && E.util.closeContextMenu) E.util.closeContextMenu(); } catch (e) { /* ignore */ }
    }
    const tab = isRoot(route) ? route : 'mine';
    qa('#m-tabbar .m-tab').forEach(function (b) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const tb = q('#titlebar');
    if (tb) tb.classList.toggle('has-back', !isRoot(route));
    // 顶栏问候语 / 头像随路由与登录状态更新
    const ne = window.EchoNetEase;
    const st = (ne && ne.status) ? ne.status() : {};
    const nick = st && st.loggedIn && st.profile ? (st.profile.nickname || '') : '';
    const av = q('#titlebar .m-avatar');
    if (av) av.textContent = ((nick || 'M').trim().slice(0, 1) || 'M').toUpperCase();
    const headTitle = q('#titlebar .m-head-text strong');
    const headSub = q('#titlebar .m-head-text em');
    if (headTitle && headSub) {
      if (route === 'liked') {
        const n = (window.E && E.views && E.views.likedDisplayList) ? E.views.likedDisplayList().length : 0;
        headTitle.textContent = '我喜欢的音乐';
        headSub.textContent = '共 ' + n + ' 首喜欢的歌曲';
      } else {
        const h = new Date().getHours();
        headTitle.textContent = '发现音乐';
        headSub.textContent = h < 6 ? '夜深了，听点安静的吧' : (h < 12 ? '早上好，今天想听点什么？' : (h < 18 ? '下午好，来点喜欢的音乐' : '晚上好，今天想听点什么？'));
      }
    }
    const center = function () {
      centerActive('#search-tabs', '#search-tabs .search-tab.active');
      centerActive('#view .list-tabs', '#view .list-tabs .list-tab.active');
      const sub = q('#view .empty-sub');
      if (sub && sub.textContent.indexOf('右键') >= 0) {
        sub.textContent = '点击歌曲右侧「⋯」并选择「添加到歌单」，把喜欢的歌收进来';
      }
    };
    if (window.requestAnimationFrame) requestAnimationFrame(center); else setTimeout(center, 30);
  }

  function observeView() {
    const view = q('#view');
    if (!view || !window.MutationObserver) return;
    const mo = new MutationObserver(function () { syncChrome(); });
    mo.observe(view, { childList: true });
  }

  function observeCtx() {
    const root = q('#ctx-root');
    if (!root || !window.MutationObserver) return;
    const upd = function () {
      document.documentElement.classList.toggle('m-sheet-open', !!(root.children && root.children.length));
    };
    new MutationObserver(upd).observe(root, { childList: true });
    upd();
  }

  function syncPlayerUI() {
    const E = window.E;
    if (!E || !E.player) return;
    const P = E.player, U = E.util;
    let pos = 0, dur = 0, playing = false;
    try {
      pos = Number(P.getPosition()) || 0;
      dur = Number(P.getDuration()) || 0;
      playing = !!P.isPlaying();
    } catch (e) { return; }
    const pct = dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0;
    const fill = q('#m-mini-prog > i');
    if (fill) fill.style.width = (pct * 100).toFixed(2) + '%';
    const bar = q('#playerbar');
    if (bar) bar.classList.toggle('m-playing', playing);
    const page = q('#lyric-page');
    if (page && page.classList.contains('open')) {
      if (ui.lpSlider && !ui.lpSlider.isDragging()) ui.lpSlider.set(pct);
      if (ui.lpSlider && ui.lpSlider.setBuf) {
        try { ui.lpSlider.setBuf(P.getBuffered()); } catch (e) { /* ignore */ }
      }
      const cur = q('#lp-cur');
      if (cur && U && U.fmtTime) cur.textContent = U.fmtTime(pos);
      const d = q('#lp-dur');
      if (d && U && U.fmtTime) d.textContent = U.fmtTime(dur);
    }
  }

  /* ---------- “我的”页面 ---------- */
  function mineHtml() {
    const E = window.E;
    const U = E.util, St = E.state, S = St.S, V = E.views;
    const ne = window.EchoNetEase;
    const st = (ne && ne.status) ? ne.status() : { loggedIn: false };
    const p = (st && st.profile) || {};
    const loggedIn = !!(st && st.loggedIn);
    const likedLen = V.likedDisplayList ? V.likedDisplayList().length : ((S.liked || []).length);
    const recentLen = (S.recent || []).length;
    const localLen = (S.localTracks || []).length + (S.downloads || []).length;
    const pls = S.playlists || [];
    const avatar = loggedIn && p.avatarUrl
      ? '<img class="mine-avatar-img" src="' + esc(p.avatarUrl) + '" alt="" onerror="this.remove()">'
      : '';
    const initial = loggedIn ? String(p.nickname || 'M').trim().slice(0, 1).toUpperCase() : 'M';
    const topBar =
      '<div class="mine-topbar">' +
        '<div class="mine-topbar-title">我的</div>' +
        '<button type="button" class="mine-topbar-btn" data-m-nav="settings" aria-label="设置">' + icon('gear') + '</button>' +
      '</div>';
    const head =
      '<div class="mine-profile-card' + (loggedIn ? ' logged' : '') + '" data-m-login="1">' +
        '<div class="mine-avatar">' + (avatar || '<span class="mine-avatar-initial">' + esc(initial) + '</span>') + '</div>' +
        '<div class="mine-user">' +
          '<div class="mine-name">' + esc(loggedIn ? (p.nickname || '网易云用户') : '点击登录网易云账号') + '</div>' +
          '<div class="mine-sub">' + (loggedIn ? ('UID ' + esc(p.uid || '—')) : '登录后同步红心与心动推荐') + '</div>' +
        '</div>' +
        '<span class="mine-chev">' + icon('right') + '</span>' +
      '</div>' +
      '<div class="mine-sync-row">' +
        '<span class="mine-sync-left">' + icon('heart') + '红心与网易云同步</span>' +
        '<span class="mine-sync-state' + (loggedIn ? ' on' : '') + '">' + (loggedIn ? '✓ 已连接' : '未登录') + '</span>' +
      '</div>';
    const stat = function (nav, label, count) {
      return '<button type="button" class="mine-stat" data-m-nav="' + nav + '">' +
        '<strong>' + esc(count) + '</strong><em>' + esc(label) + '</em>' +
      '</button>';
    };
    const stats =
      '<div class="mine-stats">' +
        stat('liked', '我喜欢的', likedLen) +
        stat('recent', '最近播放', recentLen) +
        stat('local', '本地下载', localLen) +
      '</div>';
    const plRows = pls.map(function (pl) {
      const first = pl.tracks && pl.tracks[0];
      const cover = first ? U.trackCover(first) : '';
      const cnt = (pl.tracks || []).length;
      return '<div class="mine-pl" data-m-pl="' + esc(pl.id) + '">' +
        '<div class="mine-pl-cover">' + (cover ? '<img src="' + esc(cover) + '" alt="">' : icon('playlist')) + '</div>' +
        '<div class="mine-pl-info"><div class="mine-pl-name">' + esc(pl.name || '未命名歌单') + '</div>' +
        '<div class="mine-pl-meta">' + cnt + ' 首</div></div>' +
        '<span class="mine-chev">' + icon('right') + '</span>' +
      '</div>';
    }).join('');
    const emptyCard =
      '<div class="mine-empty-card">' +
        '<span class="mine-empty-ic">' + icon('playlist') + '</span>' +
        '<strong>还没有歌单</strong>' +
        '<p>把喜欢的歌收进一张歌单，随时都能听</p>' +
        '<button type="button" class="mine-empty-btn" data-m-new="1">' + icon('plus') + '创建歌单</button>' +
      '</div>';
    const sec =
      '<div class="mine-sec-head">' +
        '<div class="mine-sec-title">创建的歌单<em>' + pls.length + '</em></div>' +
        '<div class="mine-sec-acts">' +
          '<button type="button" class="mine-mini-btn" data-m-import="1">' + icon('import') + '导入</button>' +
          '<button type="button" class="mine-mini-btn primary" data-m-new="1">' + icon('plus') + '新建</button>' +
        '</div>' +
      '</div>' +
      '<div class="mine-playlists">' + (plRows || emptyCard) + '</div>';
    const setRow = function (nav, ic, title, desc) {
      return '<button type="button" class="mine-set-row" data-m-nav="' + nav + '">' +
        '<span class="mine-set-ic">' + icon(ic) + '</span>' +
        '<span class="mine-set-text"><strong>' + esc(title) + '</strong><em>' + esc(desc) + '</em></span>' +
        '<span class="mine-chev">' + icon('right') + '</span>' +
      '</button>';
    };
    const settings =
      '<div class="mine-sec-head mine-set-head"><div class="mine-sec-title">设置</div></div>' +
      '<div class="mine-set-card">' +
        setRow('sources', 'plug', '自定义音源', '管理搜索平台与音源脚本') +
        setRow('settings', 'gear', '设置', '播放、下载、缓存与账号') +
      '</div>';
    const info = (E.app && E.app.info) || {};
    const foot = '<div class="mine-foot">Music' + (info.version ? ' v' + esc(info.version) : '') + '</div>';
    return topBar + head + stats + sec + settings + foot;
  }

  function onMineLogin() {
    const E = window.E;
    const ne = window.EchoNetEase;
    if (!ne) { E.app.navigate({ name: 'settings' }); return; }
    const st = ne.status ? ne.status() : {};
    if (st && st.loggedIn) { E.app.navigate({ name: 'settings' }); return; }
    if (typeof ne.openLogin !== 'function') { E.app.navigate({ name: 'settings' }); return; }
    ne.openLogin({
      onLogin: function () {
        Promise.resolve()
          .then(function () { return ne.refreshAccount ? ne.refreshAccount() : null; })
          .catch(function () {})
          .then(function () { return E.views.syncWyLiked ? E.views.syncWyLiked(true) : null; })
          .catch(function () {})
          .then(function () {
            if (curRoute() === 'mine') E.views.rerender();
            if (E.util && E.util.toast) E.util.toast('网易云账号已登录', 'success');
          });
      },
    });
  }

  function registerMinePage() {
    const E = window.E;
    E.views.pages.mine = function (el) {
      el.innerHTML = '<div class="view-inner mine-page">' + mineHtml() + '</div>';
      const root = el.querySelector('.mine-page');
      if (!root) return;
      root.addEventListener('click', function (e) {
        const t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('[data-m-login]')) { onMineLogin(); return; }
        const navEl = t.closest('[data-m-nav]');
        if (navEl) { E.app.navigate({ name: navEl.dataset.mNav }); return; }
        const plEl = t.closest('[data-m-pl]');
        if (plEl) { E.app.navigate({ name: 'playlist', params: { id: plEl.dataset.mPl } }); return; }
        if (t.closest('[data-m-new]')) {
          const b = document.getElementById('btn-new-playlist');
          if (b) b.click();
          return;
        }
        if (t.closest('[data-m-import]')) {
          if (E.views.importM3u) E.views.importM3u();
        }
      });
    };
  }

  let mineReloadTimer = 0;
  function scheduleMineReload() {
    if (curRoute() !== 'mine') return;
    clearTimeout(mineReloadTimer);
    mineReloadTimer = setTimeout(function () {
      const E = window.E;
      if (curRoute() === 'mine' && E && E.views && E.views.rerender) E.views.rerender();
    }, 120);
  }
  function bindMineEvents() {
    const E = window.E;
    ['playlists', 'liked', 'recent', 'wyLiked'].forEach(function (evt) {
      try { if (E.state && E.state.on) E.state.on(evt, scheduleMineReload); } catch (e) { /* ignore */ }
    });
    const ne = window.EchoNetEase;
    if (ne && ne.ready && typeof ne.ready.then === 'function') {
      ne.ready.then(scheduleMineReload).catch(function () {});
    }
  }

  function init() {
    const E = window.E;
    if (!E || !E.util || !E.views || !E.player || !E.state || !E.app) return;
    if (ui.inited) return;
    ui.inited = true;
    addSymbol('i-user', '<circle cx="12" cy="8.2" r="3.7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.6 19.6c.9-3.4 3.9-5.3 7.4-5.3s6.5 1.9 7.4 5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>');
    buildChrome();
    bindSliders();
    registerMinePage();
    bindMineEvents();
    observeView();
    observeCtx();
    if (!ui.mobileClicksBound) {
      ui.mobileClicksBound = true;
      document.addEventListener('click', function (e) {
        const t = e.target;
        if (!t || !t.closest) return;
        const root = document.documentElement;
        const scrollTop = function () {
          const v = q('#view');
          if (v) { try { v.scrollTo({ top: 0, behavior: 'auto' }); } catch (err) { v.scrollTop = 0; } }
        };
        if (t.closest('[data-m-reco-open]') || t.closest('[data-action="go-reco"]')) {
          if (curRoute() === 'discover') {
            root.classList.add('m-reco-open');
            setTimeout(scrollTop, 40);
          }
          return;
        }
        if (t.closest('[data-m-reco-close]')) {
          root.classList.remove('m-reco-open');
          scrollTop();
          return;
        }
        if (t.closest('[data-m-avatar]')) {
          if (E.app && E.app.navigate) E.app.navigate({ name: 'mine' });
          return;
        }
        if (t.closest('.m-search-cancel')) {
          const inp = q('#search-input');
          if (inp) { inp.value = ''; try { inp.blur(); } catch (err) { /* ignore */ } }
          if (E.app && E.app.navigate) E.app.navigate({ name: 'discover' });
        }
      }, true);
    }
    syncChrome();
    syncPlayerUI();
    ui.applyInsets();
    [120, 500, 1200].forEach(function (ms) { setTimeout(function () { ui.applyInsets(); }, ms); });
    window.addEventListener('resize', function () { ui.applyInsets(); });
    window.addEventListener('orientationchange', function () { setTimeout(function () { ui.applyInsets(); }, 260); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) ui.applyInsets(); });
    ui.timer = setInterval(function () {
      syncPlayerUI();
      if (ui.lastRoute !== curRoute()) syncChrome();
    }, 400);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else setTimeout(init, 0);
})();
