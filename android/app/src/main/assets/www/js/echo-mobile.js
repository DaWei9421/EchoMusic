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
