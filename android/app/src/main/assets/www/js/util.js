(function () {
  window.E = window.E || {};

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function icon(name, cls) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '"><use href="#i-' + name + '"/></svg>';
  }
  function fmtTime(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const m = Math.floor(total / 60), s = total % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }
  function hashStr(s) {
    let h = 2166136261;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function debounce(fn, wait) {
    let t = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), wait);
    };
  }
  function sanitizeFileName(s) {
    return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名';
  }

  const SRC_NAMES = { wy: '网易云', kw: '酷我', kg: '酷狗', tx: 'QQ音乐', mg: '咪咕', demo: '示例', local: '本地', qs: '汽水音乐', sd: '汽水音乐', joox: 'JOOX', bili: '哔哩哔哩', ytb: 'YouTube', xm: '喜马拉雅' };
  const PLATFORMS = [
    { id: 'wy', name: '网易云', hint: '内置公开检索接口' },
    { id: 'demo', name: '示例', hint: '离线示例音源' },
    { id: 'kw', name: '酷我', hint: '需启用支持该平台的音源' },
    { id: 'kg', name: '酷狗', hint: '需启用支持该平台的音源' },
    { id: 'tx', name: 'QQ音乐', hint: '需启用支持该平台的音源' },
    { id: 'mg', name: '咪咕', hint: '需启用支持该平台的音源' },
  ];
  function srcName(s) { return SRC_NAMES[s] || s || '未知'; }
  function srcBadge(s) { return '<span class="src-badge ' + esc(s) + '">' + esc(srcName(s)) + '</span>'; }

  /* ---------- 原创抽象封面（SVG data URL，无版权素材） ---------- */
  function coverArt(seed, label) {
    const h = hashStr(seed);
    const hue1 = h % 360, hue2 = (hue1 + 35 + ((h >> 4) % 90)) % 360;
    const variant = (h >> 9) % 4;
    const ch = Array.from(String(label || '回').trim())[0] || '回';
    const c1 = 'hsl(' + hue1 + ',64%,54%)', c2 = 'hsl(' + hue2 + ',70%,40%)', c3 = 'hsl(' + ((hue1 + 180) % 360) + ',85%,72%)';
    let deco = '';
    if (variant === 0) {
      deco = '<circle cx="318" cy="86" r="150" fill="rgba(255,255,255,.10)"/><circle cx="318" cy="86" r="106" fill="none" stroke="rgba(255,255,255,.38)" stroke-width="10"/><circle cx="318" cy="86" r="64" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="8"/><circle cx="70" cy="360" r="130" fill="rgba(0,0,0,.14)"/>';
    } else if (variant === 1) {
      deco = '<circle cx="300" cy="104" r="62" fill="rgba(255,255,255,.85)"/><circle cx="326" cy="88" r="58" fill="' + c1 + '"/><path d="M0 320 Q100 250 200 310 T400 290 V400 H0Z" fill="rgba(0,0,0,.2)"/><path d="M0 356 Q120 300 230 350 T400 336 V400 H0Z" fill="rgba(0,0,0,.24)"/>';
    } else if (variant === 2) {
      deco = '<circle cx="200" cy="200" r="150" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="26"/><circle cx="200" cy="200" r="98" fill="rgba(0,0,0,.16)"/><circle cx="112" cy="96" r="18" fill="rgba(255,255,255,.6)"/><circle cx="316" cy="300" r="9" fill="rgba(255,255,255,.7)"/><circle cx="290" cy="70" r="6" fill="rgba(255,255,255,.6)"/><circle cx="86" cy="300" r="5" fill="rgba(255,255,255,.55)"/>';
    } else {
      deco = '<path d="M-20 400 L140 160 L260 320 L340 200 L430 400 Z" fill="rgba(0,0,0,.2)"/><path d="M-20 400 L90 250 L210 400 Z" fill="rgba(255,255,255,.14)"/><circle cx="96" cy="92" r="34" fill="' + c3 + '" opacity=".85"/><path d="M0 60 H400 M0 130 H400" stroke="rgba(255,255,255,.08)" stroke-width="2"/>';
    }
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient>' +
      '<radialGradient id="v" cx=".5" cy=".42" r=".8"><stop offset=".55" stop-color="rgba(0,0,0,0)"/><stop offset="1" stop-color="rgba(0,0,0,.34)"/></radialGradient></defs>' +
      '<rect width="400" height="400" fill="url(#g)"/>' + deco +
      '<rect width="400" height="400" fill="url(#v)"/>' +
      '<text x="200" y="214" text-anchor="middle" dominant-baseline="middle" font-family="Microsoft YaHei,PingFang SC,sans-serif" font-size="150" font-weight="800" fill="rgba(255,255,255,.92)" style="paint-order:stroke" stroke="rgba(0,0,0,.12)" stroke-width="2">' + esc(ch) + '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function trackCover(t) {
    if (!t) return coverArt('music', 'M');
    if (t.cover) {
      const c = String(t.cover);
      // http(s) 封面走主进程磁盘缓存协议（echoimg://），避免重复下载与裂图；安卓 WebView 直接加载原图
      if (/^https?:\/\//i.test(c)) return window.__ECHO_MOBILE__ ? c : 'echoimg://c/' + encodeURIComponent(c);
      return c;
    }
    if (t.source === 'demo') return coverArt('demo-' + (t.id || t.name), t.name);
    return coverArt((t.source || '') + '-' + (t.id || t.name), t.name || 'M');
  }
  function fmtCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + ' 亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(n);
  }

  /* ---------- Toast ---------- */
  function toast(msg, type, dur) {
    const root = $('#toast-root');
    if (!root) return;
    type = type || 'info';
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    const ic = type === 'success' ? 'check' : (type === 'error' ? 'warn' : 'spark');
    el.innerHTML = icon(ic) + '<span>' + esc(msg) + '</span>';
    root.appendChild(el);
    while (root.children.length > 4) root.removeChild(root.firstChild);
    const life = dur || (type === 'error' ? 4200 : 2600);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 240); }, life);
  }

  /* ---------- 模态框 ---------- */
  function openModal(opts) {
    opts = opts || {};
    const root = $('#modal-root');
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    const actions = opts.actions || [];
    const footHtml = actions.length
      ? '<div class="modal-foot">' + actions.map((a, i) => '<button class="btn ' + (a.kind === 'primary' ? 'primary' : (a.kind === 'danger' ? 'danger' : 'ghost')) + '" data-act="' + i + '">' + esc(a.label) + '</button>').join('') + '</div>'
      : '';
    mask.innerHTML =
      '<div class="modal' + (opts.wide ? ' wide' : '') + '" role="dialog">' +
      '<div class="modal-head"><div class="modal-title">' + (opts.icon ? icon(opts.icon) : '') + '<span>' + esc(opts.title || '') + '</span></div>' +
      '<button class="modal-close" data-close="1" title="关闭">' + icon('close') + '</button></div>' +
      '<div class="modal-body">' + (opts.body || '') + '</div>' + footHtml + '</div>';
    root.appendChild(mask);
    let closed = false;
    function close(result) {
      if (closed) return; closed = true;
      document.removeEventListener('keydown', onKey, true);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      if (opts.onClose) opts.onClose(result);
    }
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
    document.addEventListener('keydown', onKey, true);
    mask.addEventListener('mousedown', e => { if (e.target === mask && !opts.sticky) close(); });
    $$('[data-close]', mask).forEach(b => b.addEventListener('click', () => close()));
    $$('[data-act]', mask).forEach(b => b.addEventListener('click', async () => {
      const a = actions[Number(b.dataset.act)];
      if (!a) return;
      b.disabled = true;
      try {
        // 未提供 onClick 的按钮（如「取消」「关闭」）只负责关闭弹窗
        const r = typeof a.onClick === 'function' ? await a.onClick(close, mask, b) : undefined;
        if (r !== false && a.closeAfter !== false) close();
      } catch (e) {
        toast((e && e.message) || String(e), 'error');
      } finally { b.disabled = false; }
    }));
    const modal = { close: close, el: mask, root: mask };
    if (opts.onMount) { try { opts.onMount(mask.querySelector('.modal-body'), close, mask); } catch (e) { console.error(e); } }
    const firstInput = mask.querySelector('.input:not([readonly])');
    if (firstInput) setTimeout(() => { firstInput.focus(); if (firstInput.select) firstInput.select(); }, 30);
    return modal;
  }
  function confirmDialog(o) {
    return new Promise(resolve => {
      let done = false;
      openModal({
        title: o.title || '确认操作', icon: o.icon || 'warn', body: '<p>' + esc(o.message || '') + '</p>',
        sticky: true,
        actions: [
          { label: o.cancelText || '取消', onClick: () => { done = true; resolve(false); } },
          { label: o.okText || '确定', kind: o.danger ? 'danger' : 'primary', onClick: () => { done = true; resolve(true); } },
        ],
        onClose: () => { if (!done) resolve(false); },
      });
    });
  }
  function promptDialog(o) {
    return new Promise(resolve => {
      let done = false;
      openModal({
        title: o.title || '请输入', icon: o.icon || 'edit',
        body: '<label class="m-label">' + esc(o.label || '') + '</label><input class="input" id="_prompt_input" maxlength="' + (o.maxlength || 60) + '" placeholder="' + esc(o.placeholder || '') + '" value="' + esc(o.value || '') + '">',
        sticky: true,
        actions: [
          { label: '取消', onClick: () => { done = true; resolve(null); } },
          { label: o.okText || '确定', kind: 'primary', onClick: (close, mask) => {
              const v = (mask.querySelector('#_prompt_input').value || '').trim();
              if (!v && o.required !== false) { toast(o.emptyHint || '内容不能为空', 'error'); return false; }
              done = true; resolve(v); return true;
            } },
        ],
        onMount: (body, close) => {
          const inp = body.querySelector('#_prompt_input');
          inp.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); const ok = body.parentNode.querySelector('[data-act="1"]'); if (ok) ok.click(); }
          });
        },
        onClose: () => { if (!done) resolve(null); },
      });
    });
  }

  /* ---------- 右键菜单 ---------- */
  let ctxEl = null;
  function closeContextMenu() {
    if (ctxEl && ctxEl.parentNode) ctxEl.parentNode.removeChild(ctxEl);
    ctxEl = null;
  }
  document.addEventListener('mousedown', e => { if (ctxEl && !ctxEl.contains(e.target)) closeContextMenu(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeContextMenu(); });
  window.addEventListener('blur', closeContextMenu);
  function contextMenu(x, y, items) {
    closeContextMenu();
    const root = $('#ctx-root');
    const el = document.createElement('div');
    el.className = 'ctx-menu';
    items.forEach((it, idx) => {
      if (it === '-' || it.type === 'sep') { const s = document.createElement('div'); s.className = 'ctx-sep'; el.appendChild(s); return; }
      if (it.type === 'label') { const l = document.createElement('div'); l.className = 'ctx-label'; l.textContent = it.label; el.appendChild(l); return; }
      const d = document.createElement('div');
      d.className = 'ctx-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '');
      d.innerHTML = icon(it.icon || 'right') + '<span>' + esc(it.label) + '</span>';
      d.addEventListener('click', () => { closeContextMenu(); if (!it.disabled && it.onClick) it.onClick(); });
      el.appendChild(d);
    });
    root.appendChild(el);
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    let left = x, top = y;
    if (left + r.width > vw - 8) left = Math.max(8, x - r.width);
    if (top + r.height > vh - 8) top = Math.max(8, vh - r.height - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    ctxEl = el;
  }

  /* ---------- 滑块 ---------- */
  function bindSlider(el, opts) {
    opts = opts || {};
    if (!el) return { set() {}, setBuf() {}, isDragging() { return false; } };
    const fill = el.querySelector('.slider-fill');
    const buf = el.querySelector('.slider-buf');
    const thumb = el.querySelector('.slider-thumb');
    let value = opts.value || 0, dragging = false;
    function render() {
      const pct = Math.max(0, Math.min(1, value)) * 100;
      if (fill) fill.style.width = pct + '%';
      if (thumb) thumb.style.left = pct + '%';
    }
    function pos(e) {
      const r = el.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    }
    el.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;
      dragging = true; el.classList.add('dragging');
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      value = pos(e); render();
      if (opts.onInput) opts.onInput(value);
      e.preventDefault();
    });
    el.addEventListener('pointermove', e => {
      if (!dragging) return;
      value = pos(e); render();
      if (opts.onInput) opts.onInput(value);
    });
    function end(e) {
      if (!dragging) return;
      dragging = false; el.classList.remove('dragging');
      try { el.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (opts.onChange) opts.onChange(value);
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    render();
    return {
      set(v) { if (dragging) return; value = v; render(); },
      setBuf(v) { if (buf) buf.style.width = (Math.max(0, Math.min(1, v)) * 100) + '%'; },
      isDragging() { return dragging; },
      get() { return value; },
    };
  }

  E.util = {
    $, $$, esc, icon, fmtTime, fmtBytes, fmtCount, hashStr, uid, debounce, sanitizeFileName,
    SRC_NAMES, PLATFORMS, srcName, srcBadge, coverArt, trackCover,
    toast, openModal, confirmDialog, promptDialog, contextMenu, closeContextMenu, bindSlider,
  };
})();
