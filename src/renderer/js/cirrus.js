/* ============================================================
   Cirrus-inspired visual layer for EchoMusic desktop
   - collapsible sidebar
   - cover palette extraction (coverTint)
   - immersive player background modes
   - cover flight transition
   All behaviour is desktop-only; mobile markup is left untouched.
   ============================================================ */
(function () {
  window.E = window.E || {};
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const root = document.documentElement;

  const SIDE_KEY = 'echo.sideCollapsed';
  const BG_LABEL = { flow: '流光背景', blur: '模糊封面', solid: '纯色背景' };
  const CV_VARS = [
    '--cv-primary', '--cv-on-primary', '--cv-secondary', '--cv-tertiary',
    '--cv-lp-surface', '--cv-lp-surface-light', '--cv-container', '--cv-on-container',
  ];

  let curSrc = '';
  let paletteToken = 0;
  const paletteCache = new Map();

  /* ------------------------------ settings helpers ------------------------------ */
  function settings() {
    const st = window.E.state;
    return (st && st.S && st.S.settings) || {};
  }
  function coverTintOn() {
    const s = settings();
    return s.coverTint !== false;
  }
  function playerBgMode() {
    const s = settings();
    return BG_LABEL[s.playerBg] ? s.playerBg : 'flow';
  }

  /* ------------------------------ sidebar ------------------------------ */
  function isCollapsed() {
    try { return localStorage.getItem(SIDE_KEY) === '1'; } catch (e) { return false; }
  }
  function setCollapsed(v, persist) {
    root.classList.toggle('side-collapsed', !!v);
    const btn = $('#side-toggle');
    if (btn) {
      btn.title = v ? '展开侧栏' : '收起侧栏';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-expanded', v ? 'false' : 'true');
    }
    if (persist) {
      try { localStorage.setItem(SIDE_KEY, v ? '1' : '0'); } catch (e) { /* ignore */ }
    }
    refreshSideTitles();
  }
  function refreshSideTitles() {
    const sidebar = $('#sidebar');
    if (!sidebar) return;
    $$('.side-item', sidebar).forEach(el => {
      const label = $('.side-label', el);
      const text = (label && label.textContent.trim()) || el.textContent.trim().replace(/\s+/g, ' ');
      if (text) el.title = text;
    });
    $$('.side-pl', sidebar).forEach(el => {
      const name = $('.side-pl-name', el) || $('span:nth-child(2)', el);
      if (name && name.textContent.trim()) el.title = name.textContent.trim();
    });
    const add = $('.side-add', sidebar);
    if (add) add.title = add.title || '新建歌单';
  }
  function bindSidebar() {
    const btn = $('#side-toggle');
    if (btn && !btn._cirrusBound) {
      btn._cirrusBound = true;
      btn.addEventListener('click', () => setCollapsed(!root.classList.contains('side-collapsed'), true));
    }
    const sidebar = $('#sidebar');
    if (sidebar && !sidebar._cirrusObs) {
      sidebar._cirrusObs = true;
      let raf = 0;
      const obs = new MutationObserver(() => {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; refreshSideTitles(); });
      });
      obs.observe(sidebar, { childList: true, subtree: true, characterData: true });
    }
    setCollapsed(isCollapsed(), false);
  }

  /* ------------------------------ colour utils ------------------------------ */
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    const d = max - min;
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = ((b - r) / d + 2);
      else h = ((r - g) / d + 4);
      h *= 60;
    }
    return { h: h, s: s, l: l };
  }
  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
  }
  function hslCss(h, s, l) {
    const c = hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
    return '#' + [c.r, c.g, c.b].map(v => v.toString(16).padStart(2, '0')).join('');
  }
  function relLum(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 0;
    const n = parseInt(m[1], 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function hexToHsl(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return { h: 355, s: 0.82, l: 0.59 };
    const n = parseInt(m[1], 16);
    return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
  }

  /* ------------------------------ palette extraction ------------------------------ */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const needsCors = /^(echoimg:|https?:)/i.test(src);
      if (needsCors) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('cover load failed'));
      img.src = src;
    });
  }

  function extractPalette(img) {
    const size = 48;
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = size;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no 2d context');
    const sw = img.naturalWidth || img.width || 1;
    const sh = img.naturalHeight || img.height || 1;
    const side = Math.min(sw, sh);
    ctx.drawImage(img, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    const bins = {};
    let lumSum = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 180) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const h = rgbToHsl(r, g, b);
      lumSum += h.l * 0.6 + (h.s > 0.3 ? 0.4 * (1 - Math.abs(h.l - 0.5) * 1.2) : 0);
      count++;
      if (h.l < 0.06 || h.l > 0.96) continue;
      if (h.s < 0.1) continue;
      const bin = Math.floor(h.h / 15) % 24;
      const w = 0.25 + h.s * h.s * 1.6;
      if (!bins[bin]) bins[bin] = { w: 0, r: 0, g: 0, b: 0, s: 0, n: 0 };
      const cur = bins[bin];
      cur.w += w; cur.r += r * w; cur.g += g * w; cur.b += b * w; cur.s += h.s * w; cur.n++;
    }
    const list = Object.keys(bins).map(k => {
      const v = bins[k];
      if (!v.n || v.w <= 0) return null;
      const hsl = rgbToHsl(v.r / v.w, v.g / v.w, v.b / v.w);
      return { h: hsl.h, s: v.s / v.w, l: hsl.l, score: v.w * (0.55 + hsl.s) };
    }).filter(Boolean).sort((a, b) => b.score - a.score);

    const avgL = count ? lumSum / count : 0.5;
    if (!list.length) return null;
    const primary = list[0];
    // pick distinct secondary / tertiary hues when available
    let secondary = list.find(c => {
      const d = Math.abs(((c.h - primary.h + 540) % 360) - 180);
      return c !== primary && d > 28 && c.s > 0.18;
    });
    if (!secondary) secondary = { h: primary.h + 36, s: Math.max(0.3, primary.s * 0.85), l: 0.52 };
    let tertiary = list.find(c => {
      if (c === primary || c === secondary) return false;
      const d1 = Math.abs(((c.h - primary.h + 540) % 360) - 180);
      const d2 = Math.abs(((c.h - secondary.h + 540) % 360) - 180);
      return d1 > 28 && d2 > 28 && c.s > 0.16;
    });
    if (!tertiary) tertiary = { h: primary.h - 40, s: Math.max(0.26, primary.s * 0.7), l: 0.56 };

    const pS = clamp(primary.s, 0.5, 0.78);
    const pH = primary.h;
    const pL = 0.46 * (0.85 + (1 - pS) * 0.22) * (0.92 + avgL * 0.16);
    const primaryHex = hslCss(pH, pS, clamp(pL, 0.36, 0.52));
    const onPrimary = relLum(primaryHex) > 0.44 ? '#1c1017' : '#ffffff';
    const secHex = hslCss(secondary.h, clamp(secondary.s, 0.34, 0.7), 0.52);
    const terHex = hslCss(tertiary.h, clamp(tertiary.s, 0.3, 0.68), 0.56);
    const containerHex = hslCss(pH, clamp(pS * 0.72, 0.34, 0.62), 0.9);
    const onContainerHex = hslCss(pH, clamp(pS * 0.55, 0.26, 0.5), 0.22);
    const lpDark = hslCss(pH, clamp(0.22 + pS * 0.12, 0.2, 0.34), 0.11);
    const lpLight = hslCss(pH, clamp(0.26 + pS * 0.16, 0.24, 0.42), 0.955);
    return {
      '--cv-primary': primaryHex,
      '--cv-on-primary': onPrimary,
      '--cv-secondary': secHex,
      '--cv-tertiary': terHex,
      '--cv-lp-surface': lpDark,
      '--cv-lp-surface-light': lpLight,
      '--cv-container': containerHex,
      '--cv-on-container': onContainerHex,
    };
  }

  function applyVars(vars) {
    if (!vars) {
      CV_VARS.forEach(k => root.style.removeProperty(k));
      root.classList.remove('cover-skin');
      return;
    }
    if (!coverTintOn()) {
      CV_VARS.forEach(k => root.style.removeProperty(k));
      root.classList.remove('cover-skin');
      return;
    }
    CV_VARS.forEach(k => { if (vars[k]) root.style.setProperty(k, vars[k]); });
    root.classList.add('cover-skin');
  }

  function fallbackPalette() {
    const s = settings();
    const base = hexToHsl(s.accent || '#ec4141');
    const pH = base.s < 0.08 ? 355 : base.h;
    const pS = base.s < 0.08 ? 0.66 : clamp(base.s, 0.5, 0.78);
    const primaryHex = hslCss(pH, pS, 0.48);
    return {
      '--cv-primary': primaryHex,
      '--cv-on-primary': relLum(primaryHex) > 0.44 ? '#1c1017' : '#ffffff',
      '--cv-secondary': hslCss(pH + 36, clamp(pS * 0.86, 0.36, 0.7), 0.52),
      '--cv-tertiary': hslCss(pH - 40, clamp(pS * 0.7, 0.3, 0.68), 0.56),
      '--cv-lp-surface': hslCss(pH, 0.3, 0.11),
      '--cv-lp-surface-light': hslCss(pH, 0.36, 0.955),
      '--cv-container': hslCss(pH, 0.55, 0.9),
      '--cv-on-container': hslCss(pH, 0.44, 0.22),
    };
  }

  function applyPalette(src) {
    if (!src) {
      curSrc = '';
      applyVars(null);
      return;
    }
    curSrc = src;
    if (!coverTintOn()) { applyVars(null); return; }
    const token = ++paletteToken;
    if (paletteCache.has(src)) {
      applyVars(paletteCache.get(src));
      return;
    }
    loadImage(src).then(img => {
      let vars = null;
      try { vars = extractPalette(img); } catch (e) { vars = null; }
      if (!vars) vars = fallbackPalette();
      paletteCache.set(src, vars);
      if (token !== paletteToken || src !== curSrc || !coverTintOn()) return;
      applyVars(vars);
    }).catch(() => {
      if (token !== paletteToken || src !== curSrc) return;
      applyVars(fallbackPalette());
    });
  }

  function refreshPalette(force) {
    if (!coverTintOn()) { applyVars(null); return; }
    if (!force && curSrc) {
      const cached = paletteCache.get(curSrc);
      if (cached) { applyVars(cached); return; }
    }
    const cur = window.E.player && E.player.getCurrent ? E.player.getCurrent() : null;
    const src = cur && window.E.util ? E.util.trackCover(cur) : '';    if (src) applyPalette(src);
    else applyVars(fallbackPalette());
  }

  /* ------------------------------ background mode ------------------------------ */
  function applyBgMode() {
    const mode = playerBgMode();
    root.dataset.playerBg = mode;
    const lab = $('#lp-bg-mode-label');
    if (lab) lab.textContent = BG_LABEL[mode] || BG_LABEL.flow;
    const btn = $('#lp-bg-cycle');
    if (btn) btn.title = '切换播放页背景（当前：' + (BG_LABEL[mode] || BG_LABEL.flow) + '）';
  }
  function cycleBgMode() {
    const order = ['flow', 'blur', 'solid'];
    const cur = playerBgMode();
    const next = order[(order.indexOf(cur) + 1) % order.length];
    const st = window.E.state;
    if (st && st.S) {
      st.S.settings.playerBg = next;
      if (st.save) st.save();
    }
    applyBgMode();
    if (window.E.util) E.util.toast('播放页背景：' + BG_LABEL[next], 'info', 1300);
  }
  function bindBgCycle() {
    const btn = $('#lp-bg-cycle');
    if (btn && !btn._cirrusBound) {
      btn._cirrusBound = true;
      btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); cycleBgMode(); });
    }
  }

  /* ------------------------------ playing state ------------------------------ */
  function syncPlaying() {
    const P = window.E.player;
    const playing = !!(P && P.isPlaying && P.isPlaying());
    $$('.hero-art').forEach(el => el.classList.toggle('playing', playing));
  }
  function bindViewObserver() {
    const view = $('#view');
    if (!view || view._cirrusObs) return;
    view._cirrusObs = true;
    let raf = 0;
    const obs = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; syncPlaying(); refreshSideTitles(); });
    });
    obs.observe(view, { childList: true, subtree: true });
  }

  /* ------------------------------ cover flight ------------------------------ */
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function coverFlight(fromEl, toEl, src) {
    if (!fromEl || !toEl || !src || reduceMotion()) return;
    try {
      const a = fromEl.getBoundingClientRect();
      const b = toEl.getBoundingClientRect();
      if (!a.width || !b.width || b.width < 4) return;
      const img = document.createElement('img');
      img.className = 'cover-flight';
      img.src = src;
      img.alt = '';
      img.style.left = a.left + 'px';
      img.style.top = a.top + 'px';
      img.style.width = a.width + 'px';
      img.style.height = a.height + 'px';
      document.body.appendChild(img);
      const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
      const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
      const scale = Math.max(0.2, Math.min(4, b.width / a.width));
      const anim = img.animate([
        { transform: 'translate3d(0,0,0) scale(1)', opacity: 1, offset: 0 },
        { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + scale + ')', opacity: 1, offset: 0.82 },
        { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + (scale * 1.03) + ')', opacity: 0, offset: 1 },
      ], { duration: 460, easing: 'cubic-bezier(.2,0,0,1)' });
      const done = () => { try { img.remove(); } catch (e) { /* ignore */ } };
      anim.onfinish = done;
      anim.oncancel = done;
      setTimeout(done, 800);
    } catch (e) { /* flight is decoration only */ }
  }
  function onPlayerOpen() {
    const srcImg = $('#pb-cover-img');
    const src = srcImg && srcImg.getAttribute('src');
    const disc = $('#lyric-page .lp-disc');
    coverFlight($('#playerbar .pb-cover'), disc, src);
    requestAnimationFrame(() => syncPlaying());
  }
  function onPlayerClose() {
    const disc = $('#lyric-page .lp-disc');
    const img = $('#lp-cover');
    const src = (img && img.getAttribute('src')) || ($('#pb-cover-img') && $('#pb-cover-img').getAttribute('src'));
    coverFlight(disc, $('#playerbar .pb-cover'), src);
  }

  /* ------------------------------ lifecycle ------------------------------ */
  function refresh() {
    applyBgMode();
    refreshPalette(true);
  }

  function init() {
    bindSidebar();
    bindBgCycle();
    applyBgMode();
    bindViewObserver();
    syncPlaying();
    refreshSideTitles();

    const P = window.E.player;
    if (P && P.on) {
      P.on('track', e => {
        const tr = e && e.track;
        if (tr && window.E.util) applyPalette(E.util.trackCover(tr));
        else applyPalette('');
        syncPlaying();
        refreshSideTitles();
      });
      P.on('state', () => syncPlaying());
    }
    if (window.E.state && E.state.on) {
      E.state.on('theme', () => { if (coverTintOn()) refreshPalette(false); });
    }
    // initial palette (restored track or nothing)
    setTimeout(() => refreshPalette(true), 60);
    setTimeout(() => refreshPalette(true), 520);
  }

  E.cirrus = {
    init: init,
    refresh: refresh,
    applyBgMode: applyBgMode,
    applyPalette: applyPalette,
    refreshPalette: refreshPalette,
    setSidebarCollapsed: setCollapsed,
    onPlayerOpen: onPlayerOpen,
    onPlayerClose: onPlayerClose,
  };
})();
