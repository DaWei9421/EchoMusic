/* 管理类视图：自定义源 / 设置 */
(function () {
  'use strict';
  window.E = window.E || {};
  const U = E.util, St = E.state, P = E.player, S = St.S, V = E.views;
  const { esc, icon } = U;

  function qualityLabel(id) {
    const q = St.QUALITIES.find(x => x.id === id);
    return q ? q.label + '（' + (id === 'flac' ? 'FLAC' : id.toUpperCase()) + '）' : id;
  }

  /* ============ 应用更新 / 音源健康 共用 ============ */
  const RELEASE_URL = 'https://github.com/DaWei9421/EchoMusic/releases/latest';
  let updDl = { state: 'idle' };
  let cacheInfo = null;
  const SRC_HEALTH_ORDER = [
    { id: 'wy', name: '网易云' }, { id: 'kw', name: '酷我' }, { id: 'kg', name: '酷狗' },
    { id: 'tx', name: 'QQ音乐' }, { id: 'mg', name: '咪咕' },
  ];

  function fmtHealthTime(ts) {
    if (!ts) return '未检测';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  async function openExternalUrl(url) {
    if (!url) return;
    try {
      const res = await window.echoAPI.invoke('app:openExternal', { url: url });
      if (res && res.ok === false) U.toast('打开链接失败：' + (res.error || '未知错误'), 'error');
    } catch (e) {
      U.toast('打开链接失败：' + ((e && e.message) || String(e)), 'error');
    }
  }

  function healthPanelHtml() {
    const cur = S.settings.searchPlatform || 'wy';
    const rows = SRC_HEALTH_ORDER.map(p => {
      const h = V.healthItem(p.id);
      const status = h ? h.status : 'unknown';
      const cls = V.healthStatusClass(status);
      const ms = h && h.ms ? h.ms + ' ms' : '—';
      return '<button class="src-health-item' + (p.id === cur ? ' current' : '') + (cls === 'fail' ? ' fail' : '') + '" type="button" data-health-pick="' + p.id + '" title="点击设为优先搜索源">' +
        '<span class="src-health-dot ' + cls + '"></span>' +
        '<span class="src-health-name">' + esc(p.name) + '</span>' +
        '<span class="src-health-state ' + cls + '">' + V.healthLabel(status) + '</span>' +
        '<span class="src-health-ms">' + ms + '</span>' +
        '<span class="src-health-cur">' + (p.id === cur ? icon('check') + '当前优先' : '') + '</span>' +
        (h && h.status === 'fail' && h.error ? '<span class="src-health-reason">' + esc(h.error) + '</span>' : '') +
      '</button>';
    }).join('');
    return '<div class="src-health-card" id="src-health-card">' +
      '<div class="src-health-head">' +
        '<div><div class="src-health-title">' + icon('globe') + '音源状态与自动换源</div>' +
        '<div class="src-health-sub">实测各平台检索是否可用与耗时；当前优先搜索源：<strong>' + esc(U.srcName(cur) || cur) + '</strong> · 最近检测：' + esc(fmtHealthTime(V.sourceHealth.at)) + '</div></div>' +
        '<div class="src-health-actions"><button class="btn sm ghost" type="button" data-health-refresh="1">' + icon('refresh') + '重新检测</button></div>' +
      '</div>' +
      '<div class="src-health-list">' + rows + '</div>' +
      '<div class="src-health-foot">' +
        '<label class="switch"><input type="checkbox" id="src-auto-switch"' + (V.autoSwitchOn() ? ' checked' : '') + '><span class="switch-ui"></span></label>' +
        '<span>搜索失败或无结果时，自动切换到其他可用平台并提示</span>' +
      '</div>' +
    '</div>';
  }

  function fmtUpdSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '—';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function refreshUpdateCard() {
    const root = document.querySelector('.view-inner');
    if (!root || !root.querySelector('#upd-card')) return;
    replaceBlock(root, '#upd-card', updateBlockHtml());
  }

  function updateBlockHtml() {
    const info = (E.app && E.app.info) || {};
    const cur = info.version || '未知';
    const isAndroid = !!window.EchoNative;
    const u = V.updateInfo;
    let body;
    if (!u) {
      body = '<div class="upd-line">当前版本 <strong>v' + esc(cur) + '</strong> · 点击右上角「检查更新」获取 GitHub Releases 最新版本</div>';
    } else if (u.hasUpdate) {
      const sameVer = updDl && updDl.version && String(updDl.version) === String(u.latest || '');
      const dl = sameVer && updDl.state && updDl.state !== 'idle' ? updDl : null;
      let dlHtml = '';
      let downloadBtn = '';
      if (dl && dl.state === 'downloading') {
        const pct = Math.max(0, Math.min(100, Number(dl.percent) || 0));
        const sizeInfo = dl.total > 0 ? '（' + fmtUpdSize(dl.received) + ' / ' + fmtUpdSize(dl.total) + '）' : (dl.received > 0 ? '（' + fmtUpdSize(dl.received) + '）' : '');
        dlHtml = '<div class="upd-progress"><div class="upd-progress-bar" style="width:' + pct + '%"></div></div>' +
          '<div class="upd-progress-text">' + icon('download') + '正在应用内下载 ' + esc(dl.name || u.assetName || '安装包') + ' · ' + pct + '%' + sizeInfo + '</div>';
        downloadBtn = '<button class="btn sm primary" type="button" disabled>' + icon('download') + '下载中 ' + pct + '%</button>';
      } else if (dl && dl.state === 'done') {
        dlHtml = '<div class="upd-progress"><div class="upd-progress-bar" style="width:100%"></div></div>' +
          '<div class="upd-progress-text ok">' + icon('check') + '安装包已下载完成（' + fmtUpdSize(dl.size || dl.received) + '）· ' +
          (isAndroid ? '点击「安装更新」调起系统安装器' : '点击「安装更新」后应用会自动退出并静默安装、重启') + '</div>';
        downloadBtn = '<button class="btn sm primary" type="button" data-set="install-update">' + icon('download') + '安装更新</button>' +
          '<button class="btn sm ghost" type="button" data-set="download-update">' + icon('refresh') + '重新下载</button>';
      } else if (dl && dl.state === 'error') {
        dlHtml = '<div class="upd-progress"><div class="upd-progress-bar" style="width:0%"></div></div>' +
          '<div class="upd-progress-text err">' + icon('warn') + '下载失败：' + esc(dl.error || '请重试') + '</div>';
        downloadBtn = '<button class="btn sm primary" type="button" data-set="download-update">' + icon('refresh') + '重试下载</button>';
      } else if (u.downloadUrl && /^https?:\/\//i.test(u.downloadUrl)) {
        downloadBtn = '<button class="btn sm primary" type="button" data-set="download-update">' + icon('download') + (u.assetName ? '应用内下载 ' + esc(u.assetName) : '应用内下载更新') + '</button>';
      } else if (u.downloadUrl) {
        downloadBtn = '<button class="btn sm primary" type="button" data-set="download-update">' + icon('download') + '下载安装包</button>';
      }
      body = '<div class="upd-line">当前版本 <strong>v' + esc(cur) + '</strong> → 最新版本 <strong class="upd-new">v' + esc(u.latest || '') + '</strong></div>' +
        (u.notes ? '<div class="upd-notes">' + esc(String(u.notes).slice(0, 500)) + '</div>' : '') +
        dlHtml +
        '<div class="upd-actions">' +
          downloadBtn +
          '<button class="btn sm ghost" type="button" data-set="open-release">' + icon('globe') + '前往 GitHub 发布页</button>' +
        '</div>';
    } else if (u.ok) {
      body = '<div class="upd-line">当前版本 <strong>v' + esc(cur) + '</strong> · 已是最新版本' + (u.latest ? '（最新 v' + esc(u.latest) + '）' : '') + '</div>' +
        '<div class="upd-actions"><button class="btn sm ghost" type="button" data-set="open-release">' + icon('globe') + '前往 GitHub 发布页</button></div>';
    } else {
      body = '<div class="upd-line">当前版本 <strong>v' + esc(cur) + '</strong> · 检查失败：' + esc(u.error || '无法访问 GitHub') + '</div>' +
        '<div class="upd-actions"><button class="btn sm ghost" type="button" data-set="open-release">' + icon('globe') + '前往 GitHub 发布页</button></div>';
    }
    return '<div class="upd-card" id="upd-card">' +
      '<div class="upd-head"><div class="src-health-title">' + icon('spark') + '应用更新</div>' +
      '<button class="btn sm primary" type="button" data-set="check-update" id="upd-check-btn">' + icon('refresh') + (u ? '重新检查' : '检查更新') + '</button></div>' +
      '<div class="upd-body">' + body + '</div>' +
    '</div>';
  }

  function replaceBlock(root, selector, html) {
    const old = root.querySelector(selector);
    if (!old) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const next = tmp.firstElementChild;
    if (next) old.replaceWith(next);
  }

  /* ============ 缓存管理 ============ */
  function fmtCacheSize(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function cacheBlockHtml() {
    const c = cacheInfo || {};
    const loading = !cacheInfo;
    const limit = c.limitMB != null ? Number(c.limitMB) : 300;
    const def = Number(c.defaultLimitMB) || 300;
    return '<div id="cache-block">' +
      '<div class="set-row"><div class="set-row-info"><div class="set-row-label">播放缓存</div>' +
        '<div class="set-row-desc">当前占用：<b>' + (loading ? '统计中…' : esc(fmtCacheSize(c.bytes))) + '</b>。主要是播放音频与加载封面产生的临时缓存，清理不会影响歌单、收藏、播放记录、本地曲库与音源脚本</div></div>' +
        '<div class="set-row-ctrl"><button class="btn sm ghost" type="button" data-set="clear-cache"' + (loading ? ' disabled' : '') + '>' + icon('trash') + '清理缓存</button></div></div>' +
      '<div class="set-row"><div class="set-row-info"><div class="set-row-label">缓存上限</div>' +
        '<div class="set-row-desc">缓存超过上限时自动清理；填 0 表示不限制（默认 ' + def + ' MB）</div></div>' +
        '<div class="set-row-ctrl"><input class="input" type="number" id="set-cache-limit" min="0" max="102400" step="50" style="width:110px" value="' + esc(String(limit)) + '"><span class="set-unit">MB</span>' +
          '<button class="btn sm ghost" type="button" data-set="save-cache-limit">保存</button></div></div>' +
    '</div>';
  }

  async function syncUpdateStatus(fallback) {
    let st = null;
    try {
      if (window.echoAPI && window.echoAPI.invoke) st = await window.echoAPI.invoke('app:updateStatus');
    } catch (e) { /* ignore */ }
    if (st && st.ok !== false && st.state && st.state !== 'idle') updDl = st;
    else if (fallback) updDl = fallback;
    refreshUpdateCard();
    return updDl;
  }

  if (window.echoAPI && typeof window.echoAPI.on === 'function') {
    window.echoAPI.on('update:progress', payload => {
      if (!payload || typeof payload !== 'object') return;
      updDl = payload;
      refreshUpdateCard();
    });
  }

  /* ============ 网易云账号（设置页） ============ */
  function wyAccountHtml() {
    const ne = window.EchoNetEase;
    const st = ne && ne.status ? ne.status() : { loggedIn: false, invalid: false };
    if (st.loggedIn) {
      const p = st.profile || {};
      const avatar = p.avatarUrl
        ? '<img src="' + esc(p.avatarUrl) + '" alt="" style="width:38px;height:38px;border-radius:50%;object-fit:cover;flex:none;background:var(--bg-3,#eee)" onerror="this.style.visibility=\'hidden\'">'
        : '<div style="width:38px;height:38px;border-radius:50%;background:var(--bg-3,#eee);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)">' + icon('music') + '</div>';
      const name = p.nickname || '已登录网易云';
      const pid = st.pid ? String(st.pid) : '';
      const desc = '网易云账号已连接' + (p.uid ? '（UID ' + p.uid + '）' : '') + '，心动模式使用网易云心动推荐';
      const pidLine = pid
        ? '「我喜欢的音乐」歌单 ID：<b style="color:var(--text-1,inherit)">' + esc(pid) + '</b>'
        : '「我喜欢的音乐」歌单 ID：尚未获取（点击右侧「刷新资料」或在心动模式下自动获取）';
      return '<div style="display:flex;align-items:center;gap:12px;min-width:0">' + avatar +
        '<div style="min-width:0"><div class="set-row-label" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' + esc(name) +
          '<span class="chip green" style="display:inline-flex;align-items:center;gap:3px">' + icon('check') + '已登录</span></div>' +
        '<div class="set-row-desc">' + esc(desc) + '</div>' +
        '<div class="set-row-desc">' + pidLine + '</div></div></div>';
    }
    const label = st.invalid ? '网易云登录已失效' : '未登录网易云账号';
    const desc = st.invalid
      ? '登录凭据已过期，请重新扫码登录；失效期间无法使用心动模式'
      : '扫码登录后可使用网易云心动模式（纯网易云心动推荐，推荐持续滚动且会话内不重复）；未登录时无法开启心动模式';
    return '<div class="set-row-label">' + esc(label) + '</div><div class="set-row-desc">' + esc(desc) + '</div>';
  }

  function wyActionsHtml() {
    const ne = window.EchoNetEase;
    const st = ne && ne.status ? ne.status() : { loggedIn: false, invalid: false };
    if (st.loggedIn) {
      return '<button class="btn sm ghost" data-set="netease-refresh">' + icon('refresh') + '刷新资料</button>' +
        '<button class="btn sm ghost danger" data-set="netease-logout">' + icon('close') + '退出登录</button>';
    }
    return '<button class="btn sm primary" data-set="netease-login">' + icon('music') + (st.invalid ? '重新登录' : '扫码登录') + '</button>';
  }

  /* ============ 自定义源 ============ */
  async function importSourceFile() {
    const res = await window.echoAPI.invoke('sources:importFile');
    if (!res || res.cancelled) return;
    if (res.ok) U.toast('已导入音源：' + ((res.record && res.record.name) || ''), 'success');
    else U.toast('导入失败：' + ((res && res.error) || '未知错误'), 'error');
    await V.getSources(true);
    if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
    V.rerender();
  }

  function openImportUrl() {
    const body =
      '<label class="m-label">订阅链接</label>' +
      '<input class="input" id="src-url-input" placeholder="https://example.com/my-source.js" spellcheck="false">' +
      '<div style="margin-top:10px;font-size:12px;color:var(--text-3);line-height:1.7">填写可直接获取音源脚本的链接（http/https）。若链接返回 <code>{"url":"…"}</code> 形式的 JSON，会自动跳转获取真实脚本。脚本会下载到本地数据目录后加载，可随时停用或删除。</div>';
    U.openModal({
      title: '添加订阅链接', icon: 'link', body,
      actions: [
        { label: '取消' },
        {
          label: '添加并加载', kind: 'primary',
          onClick: async (close, mask, btn) => {
            const input = mask.querySelector('#src-url-input');
            const url = (input.value || '').trim();
            if (!url) { U.toast('请输入订阅链接', 'error'); return false; }
            if (!/^https?:\/\//i.test(url)) { U.toast('订阅地址需以 http(s):// 开头', 'error'); return false; }
            btn.textContent = '正在获取…';
            const res = await window.echoAPI.invoke('sources:importUrl', { url });
            if (res && res.ok) {
              U.toast('已添加音源：' + ((res.record && res.record.name) || ''), 'success');
              await V.getSources(true);
              if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
              V.rerender();
              return true;
            }
            U.toast('添加失败：' + ((res && res.error) || '未知错误'), 'error');
            btn.textContent = '添加并加载';
            return false;
          },
        },
      ],
      onMount: (b) => {
        const input = b.querySelector('#src-url-input');
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); const ok = b.parentNode.querySelector('[data-act="1"]'); if (ok) ok.click(); }
        });
      },
    });
  }

  function sourceCardHtml(r) {
    const originLabel = r.origin === 'demo' ? '内置示例' : (r.origin === 'builtin' ? '内置音源' : (r.origin === 'file' ? '本地脚本' : '订阅链接'));
    const originIcon = r.origin === 'demo' ? 'spark' : (r.origin === 'file' ? 'note' : (r.origin === 'builtin' ? 'plug' : 'link'));
    const originChip = r.origin === 'demo' ? 'accent' : (r.origin === 'file' ? '' : 'green');
    const plats = r.platforms || {};
    const platsHtml = Object.keys(plats).map(k => {
      const p = plats[k] || {};
      const acts = Array.isArray(p.actions) ? p.actions : [];
      const actLabel = acts.map(a => a === 'musicUrl' ? '播放' : (a === 'search' ? '搜索' : (a === 'lyric' ? '歌词' : a))).join(' / ') || '播放';
      const qs = Array.isArray(p.qualitys) ? p.qualitys.map(q => String(q).toLowerCase()) : [];
      const lossless = (qs.includes('flac') || qs.includes('hires')) ? ' · 含无损' : '';
      return '<span class="src-plat">' + icon('check') + '<b>' + esc(p.name || U.srcName(k)) + '</b>' + esc(actLabel + lossless) + '</span>';
    }).join('');
    const metaBits = [originLabel, r.version ? 'v' + r.version : '', r.author ? '作者：' + r.author : ''].filter(Boolean);
    const stateText = r.error ? '加载失败' : (r.enabled ? (r.loaded ? '运行中' : '待加载') : '已停用');
    const stateChip = (r.enabled && r.loaded && !r.error) ? 'green' : (r.error ? 'red' : '');
    return '<div class="src-card' + (r.enabled ? '' : ' disabled') + (r.error ? ' has-error' : '') + '" data-id="' + esc(r.id) + '">' +
      '<div class="src-head">' +
        '<div class="src-avatar">' + icon(r.origin === 'demo' ? 'spark' : 'plug') + '</div>' +
        '<div class="src-title">' +
          '<div class="src-name">' + esc(r.name || '未命名音源') +
            '<span class="chip ' + originChip + '">' + icon(originIcon) + esc(originLabel) + '</span>' +
            '<span class="chip ' + stateChip + '">' + esc(stateText) + '</span>' +
          '</div>' +
          '<div class="src-sub">' + metaBits.map(esc).join('<span class="dot"></span>') + (r.homepage ? '<span class="dot"></span>' + esc(r.homepage) : '') + '</div>' +
        '</div>' +
        '<label class="switch" title="' + (r.enabled ? '点击停用' : '点击启用') + '"><input type="checkbox" data-src="toggle"' + (r.enabled ? ' checked' : '') + '><span class="switch-ui"></span></label>' +
      '</div>' +
      (r.description ? '<p class="src-desc">' + esc(r.description) + '</p>' : '') +
      '<div class="src-plats">' + (platsHtml || '<span class="src-plat">' + icon('warn') + '未声明任何平台能力</span>') + '</div>' +
      (r.error ? '<div class="src-err">' + icon('warn') + '<span>' + esc(r.error) + '</span></div>' : '') +
      '<div class="src-foot"><div class="src-foot-actions">' +
        '<button class="btn sm ghost" data-src="reload">' + icon('refresh') + '重新加载</button>' +
        '<button class="btn sm ghost" data-src="rename">' + icon('edit') + '重命名</button>' +
        (r.origin === 'demo' ? '' : '<button class="btn sm ghost danger" data-src="remove">' + icon('trash') + '删除</button>') +
      '</div></div>' +
    '</div>';
  }

  V.pages.sources = async function (el, params, my) {
    if (!V.sourcesCache) {
      el.innerHTML = '<div class="view-inner"><div class="loading-box"><div class="spinner"></div><span>正在读取音源列表…</span></div></div>';
    }
    const list = await V.getSources(true);
    if (my !== V.token) return;
    if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();

    const info = (E.app && E.app.info) || {};
    const head =
      '<div class="page-head"><div><h1 class="page-title">自定义源</h1><p class="page-sub">导入 LX Music 风格音源脚本或订阅链接，听什么由你决定；不包含任何社交与云村功能</p></div>' +
      '<div class="page-actions">' +
        '<button class="btn primary" data-src-top="import-file">' + icon('plus') + '导入脚本</button>' +
        '<button class="btn ghost" data-src-top="import-url">' + icon('link') + '添加订阅链接</button>' +
      '</div></div>';
    const intro =
      '<div class="src-intro">' + icon('shield') +
      '<div><strong>关于自定义音源</strong>：各平台（网易云 / 酷我 / 酷狗 / QQ音乐 / 咪咕）的搜索与歌词由应用内置公开检索接口完成；播放地址按顺序由已启用、且声明支持该平台的音源解析。应用已内置 fish_music 五源聚合音源，也可自行导入 LX Music 风格脚本。脚本只在本机沙箱内运行。</div></div>';
    const cards = list.map(sourceCardHtml).join('') || V.emptyHtml('plug', '还没有可用的音源', '点击右上角「导入脚本」或「添加订阅链接」');
    const sample =
      'lx.send(inited, {\n' +
      '  status: true,\n' +
      '  sources: {\n' +
      "    tx: { name: '我的音源', type: 'music', actions: ['musicUrl', 'search', 'lyric'], qualitys: ['128k', '320k', 'flac'] }\n" +
      '  }\n' +
      '});\n\n' +
      "lx.on('request', async (data, send) => {\n" +
      "  if (data.action === 'musicUrl') return send('https://example.com/song.mp3');\n" +
      "  if (data.action === 'search') return send({ list: [{ id: '1', name: '歌名', singer: '歌手', albumName: '专辑', duration: 240000 }] });\n" +
      "  if (data.action === 'lyric') return send({ lyric: '[00:00.00]歌词', tlyric: '' });\n" +
      '});';
    const help =
      '<div class="src-help">' +
        '<h4>' + icon('note') + '音源脚本接口说明</h4>' +
        '<p>兼容 LX Music 风格音源脚本：脚本通过 <code>lx.send(inited, { status: true, sources: { … } })</code> 上报平台与能力，并监听 <code>lx.on(\'request\', …)</code> 处理 <code>musicUrl</code>（播放地址解析）。在此基础上额外支持 <code>search</code>（搜索）与 <code>lyric</code>（歌词）两个动作，让每个平台都能搜索与显示歌词。</p>' +
        '<pre>' + esc(sample) + '</pre>' +
        '<ul>' +
          '<li>脚本目录：<code>' + esc(info.scriptsDir || '—') + '</code>；订阅链接若返回 <code>{"url":"…"}</code> 形式的 JSON 会自动跳转获取真实脚本。</li>' +
          '<li>内置「示例音源」为离线原创示例，可直接体验完整播放流程，不可删除。</li>' +
          '<li>脚本在独立的 Node <code>vm</code> 沙箱中运行，仅暴露 <code>lx</code> 接口（<code>on / send / request / utils</code> 等），不授予文件系统权限。</li>' +
          '<li>音源的可用性与合法性由你自行判断，请仅使用你有权访问的音乐来源。</li>' +
        '</ul>' +
      '</div>';

    el.innerHTML = '<div class="view-inner">' + head + healthPanelHtml() + intro + '<div class="src-list">' + cards + '</div>' + help + '</div>';
    const root = el.querySelector('.view-inner');
    V.checkSourceHealth(false).then(() => {
      if (my !== V.token) return;
      replaceBlock(root, '#src-health-card', healthPanelHtml());
    });

    root.addEventListener('click', async e => {
      const hRefresh = e.target.closest('[data-health-refresh]');
      if (hRefresh) {
        if (hRefresh.disabled) return;
        hRefresh.disabled = true;
        await V.checkSourceHealth(true);
        if (my !== V.token) return;
        replaceBlock(root, '#src-health-card', healthPanelHtml());
        U.toast('音源状态已刷新', 'success', 1600);
        return;
      }
      const hPick = e.target.closest('[data-health-pick]');
      if (hPick) {
        const pid = hPick.dataset.healthPick;
        if (!pid) return;
        S.settings.searchPlatform = pid;
        St.save();
        replaceBlock(root, '#src-health-card', healthPanelHtml());
        U.toast('已设为优先搜索源：' + (U.srcName(pid) || pid), 'success', 1600);
        return;
      }
      const top = e.target.closest('[data-src-top]');
      if (top) {
        if (top.dataset.srcTop === 'import-file') importSourceFile();
        else openImportUrl();
        return;
      }
      const card = e.target.closest('.src-card');
      if (!card) return;
      const btn = e.target.closest('[data-src]');
      if (!btn) return;
      const id = card.dataset.id;
      const act = btn.dataset.src;
      if (btn.tagName === 'INPUT') return;
      if (act === 'reload') {
        btn.disabled = true;
        const res = await window.echoAPI.invoke('sources:reload', { id });
        if (res && res.ok) U.toast('已重新加载：' + ((res.record && res.record.name) || ''), 'success');
        else U.toast('加载失败：' + ((res && res.error) || '未知错误'), 'error');
        if (id === 'demo') V.demoCache = null;
        await V.getSources(true);
        if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
        V.rerender();
        return;
      }
      if (act === 'rename') {
        const cur = list.find(r => r.id === id);
        const name = await U.promptDialog({ title: '重命名音源', label: '显示名称', value: (cur && cur.name) || '', placeholder: '输入新的名称', okText: '保存', icon: 'edit' });
        if (!name) return;
        const res = await window.echoAPI.invoke('sources:rename', { id, name });
        if (res && res.ok) U.toast('已重命名', 'success', 1500);
        else U.toast('重命名失败', 'error');
        await V.getSources(true);
        V.rerender();
        return;
      }
      if (act === 'remove') {
        const cur = list.find(r => r.id === id);
        const ok = await U.confirmDialog({ title: '删除音源', message: '确定要删除音源「' + ((cur && cur.name) || '') + '」吗？本地保存的脚本文件会一并删除。', okText: '删除', cancelText: '取消', danger: true, icon: 'trash' });
        if (!ok) return;
        const res = await window.echoAPI.invoke('sources:remove', { id });
        if (res && res.ok) {
          U.toast('音源已删除', 'success', 1500);
          if (id === 'demo') V.demoCache = null;
        } else {
          U.toast((res && res.error) || '删除失败', 'error');
        }
        await V.getSources(true);
        if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
        V.rerender();
      }
    });

    root.addEventListener('change', async e => {
      if (e.target && e.target.id === 'src-auto-switch') {
        S.settings.autoSwitchSource = !!e.target.checked;
        St.save();
        U.toast(e.target.checked ? '已开启搜索失败时自动换源' : '已关闭搜索自动换源', 'info', 1600);
        return;
      }
      const sw = e.target.closest('input[data-src="toggle"]');
      if (!sw) return;
      const card = sw.closest('.src-card');
      const id = card && card.dataset.id;
      if (!id) return;
      const res = await window.echoAPI.invoke('sources:setEnabled', { id, enabled: sw.checked });
      if (!res || !res.ok) {
        U.toast((res && res.error) || (sw.checked ? '启用失败' : '停用失败'), 'error');
      } else {
        U.toast((sw.checked ? '已启用：' : '已停用：') + ((res.record && res.record.name) || ''), sw.checked ? 'success' : 'info', 1600);
      }
      await V.getSources(true);
      if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
      V.rerender();
    });
  };

  /* ============ 设置 ============ */
  function themeCardHtml(mode, iconName, label) {
    const active = S.settings.theme === mode;
    return '<div class="theme-card' + (active ? ' active' : '') + '" data-mode="' + mode + '">' +
      '<div class="theme-preview"><div class="tp-side"></div><div class="tp-main"><div class="tp-dot"></div><div class="tp-bar"></div><div class="tp-bar short"></div></div></div>' +
      '<span>' + icon(iconName) + esc(label) + '</span>' +
    '</div>';
  }

  /* ============ 听歌报告 ============ */
  function statsHtml() {
    const st = (S.stats && typeof S.stats === 'object') ? S.stats : { plays: 0, seconds: 0, daily: {}, tracks: {} };
    const plays = Number(st.plays) || 0;
    const seconds = Number(st.seconds) || 0;
    const hours = (seconds / 3600).toFixed(1);
    const tracks = st.tracks && typeof st.tracks === 'object' ? st.tracks : {};
    const top = Object.keys(tracks).map(k => Object.assign({ key: k }, tracks[k] || {}))
      .filter(x => x && x.name && (Number(x.count) || 0) > 0)
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0)).slice(0, 8);
    // 最近 7 天柱状图
    const days = [];
    const now = new Date();
    let maxSec = 0;
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      const item = (st.dailySec && st.dailySec[key]) || 0;
      const sec = Number(item) || 0;
      if (sec > maxSec) maxSec = sec;
      days.push({ key, label: (d.getMonth() + 1) + '/' + d.getDate(), sec });
    }
    const bars = days.map(d => {
      const h = maxSec > 0 ? Math.max(3, Math.round((d.sec / maxSec) * 100)) : 3;
      const mins = Math.round(d.sec / 60);
      return '<div class="stat-bar-col" title="' + esc(d.key + ' · ' + (d.sec ? mins + ' 分钟' : '没有播放')) + '">' +
        '<div class="stat-bar-val">' + (d.sec ? mins + '′' : '') + '</div>' +
        '<div class="stat-bar-track"><div class="stat-bar-fill" style="height:' + h + '%"></div></div>' +
        '<div class="stat-bar-label">' + esc(d.label) + '</div>' +
      '</div>';
    }).join('');
    const topHtml = top.length
      ? top.map((t, i) => '<div class="stat-track"><span class="stat-rank">' + (i + 1) + '</span><span class="stat-name" title="' + esc(t.name) + '">' + esc(t.name) + '</span><span class="stat-artist" title="' + esc(t.artist || '') + '">' + esc(t.artist || '—') + '</span><span class="stat-count">' + (Number(t.count) || 0) + ' 次</span></div>').join('')
      : '<div class="stat-empty">还没有播放记录，听几首歌之后这里会显示你的常听歌曲</div>';
    return '<div class="stats-wrap">' +
        '<div class="stats-cards">' +
          '<div class="stat-card"><div class="stat-num">' + U.fmtCount(plays) + '</div><div class="stat-cap">累计播放次数</div></div>' +
          '<div class="stat-card"><div class="stat-num">' + hours + '<small> 小时</small></div><div class="stat-cap">累计收听时长</div></div>' +
          '<div class="stat-card"><div class="stat-num">' + top.length + '</div><div class="stat-cap">上榜常用歌曲</div></div>' +
        '</div>' +
        '<div class="stats-cols">' +
          '<div class="stats-col"><div class="stats-sub">' + icon('stats') + '近 7 天收听时长</div><div class="stat-bars">' + bars + '</div></div>' +
          '<div class="stats-col"><div class="stats-sub">' + icon('music') + '最常听歌曲</div><div class="stat-tracks">' + topHtml + '</div></div>' +
        '</div>' +
      '</div>';
  }

  V.pages.settings = function (el, params, my) {
    const info = (E.app && E.app.info) || {};
    const s = S.settings;
    const accent = String(s.accent || '').toLowerCase();
    const isPreset = St.ACCENTS.some(a => a.value.toLowerCase() === accent);

    const accentHtml = St.ACCENTS.map(a =>
      '<span class="accent-dot' + (a.value.toLowerCase() === accent ? ' active' : '') + '" data-accent="' + a.value + '" title="' + esc(a.name) + '" style="background:' + a.value + '"></span>'
    ).join('') +
      '<label class="accent-custom' + (isPreset ? '' : ' active') + '" title="自定义主题色">' + icon('plus') + '<input type="color" id="accent-custom-input" value="' + esc(/^#[0-9a-f]{6}$/i.test(accent) ? accent : '#ec4141') + '"></label>';

    const qOptions = (cur) => St.QUALITIES.map(q => '<option value="' + q.id + '"' + (q.id === cur ? ' selected' : '') + '>' + esc(q.label) + ' · ' + (q.id === 'flac' ? 'FLAC 无损' : q.id.toUpperCase()) + '</option>').join('');
    const RATES = [0.75, 1, 1.25, 1.5, 2];
    const curRate = Number(s.playbackRate) || 1;
    const rateOpts = RATES.map(r => '<option value="' + r + '"' + (Math.abs(r - curRate) < 0.001 ? ' selected' : '') + '>' + (r === 1 ? '1.0× 原速' : r + '×') + '</option>').join('');
    const eqLabels = P.EQ_LABELS || { off: '关闭' };
    const eqOpts = Object.keys(eqLabels).map(k => '<option value="' + esc(k) + '"' + ((s.eqPreset || 'off') === k ? ' selected' : '') + '>' + esc(eqLabels[k]) + '</option>').join('');
    const lyricOffset = Math.round(Number(s.lyricOffsetMs) || 0);
    const lyricSize = Math.max(16, Math.min(96, Math.round(Number(s.lyricFontSize) || 34)));
    const lyricWeight = Math.max(100, Math.min(900, Math.round((Number(s.lyricFontWeight) || 700) / 100) * 100));
    const lyricAlign = (s.lyricAlign === 'left' || s.lyricAlign === 'center' || s.lyricAlign === 'right')
      ? s.lyricAlign : 'auto';
    const weightOpts = [100, 200, 300, 400, 500, 600, 700, 800, 900].map(w =>
      '<option value="' + w + '"' + (w === lyricWeight ? ' selected' : '') + '>' + w + (w === 400 ? ' 常规' : (w === 700 ? ' 加粗' : '')) + '</option>'
    ).join('');
    const alignOpts = [['auto', '自动（默认）'], ['left', '左对齐'], ['center', '居中'], ['right', '右对齐']].map(a =>
      '<option value="' + a[0] + '"' + (a[0] === lyricAlign ? ' selected' : '') + '>' + a[1] + '</option>'
    ).join('');
    const playerBg = ['flow', 'blur', 'solid'].includes(s.playerBg) ? s.playerBg : 'flow';
    const bgOpts = [['flow', '流光背景（封面色 + 光斑）'], ['blur', '模糊封面'], ['solid', '纯色渐变']].map(a =>
      '<option value="' + a[0] + '"' + (a[0] === playerBg ? ' selected' : '') + '>' + a[1] + '</option>'
    ).join('');
    const dlDir = V.downloadDir();
    const isDefaultDir = !s.downloadDir;

    const foldersHtml = S.localFolders.length
      ? S.localFolders.map(f => '<div class="folder-item">' + icon('folder') + '<span title="' + esc(f) + '">' + esc(f) + '</span><button class="icon-btn" data-folder-remove="' + esc(f) + '" title="移除">' + icon('close') + '</button></div>').join('')
      : '<div class="folder-item" style="color:var(--text-3)">' + icon('folder') + '<span>还没有添加本地音乐文件夹</span></div>';

    const html =
      '<div class="view-inner">' +
        '<div class="page-head"><div><h1 class="page-title">设置</h1><p class="page-sub">外观、播放、下载与本地曲库</p></div></div>' +
        '<div class="set-wrap">' +

          '<div class="set-group"><div class="set-group-title">' + icon('music') + '网易云账号</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info" id="wy-account-box">' + wyAccountHtml() + '</div>' +
              '<div class="set-row-ctrl" id="wy-account-ctrl">' + wyActionsHtml() + '</div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-desc">登录凭据仅保存在本机（桌面端加密存储），仅用于获取网易云心动推荐，可随时退出登录；本应用不会上传你的账号信息。</div></div></div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('sun') + '外观</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">主题模式</div><div class="set-row-desc">浅色、深色，或跟随系统自动切换</div></div>' +
              '<div class="set-row-ctrl"><div class="theme-cards">' +
                themeCardHtml('light', 'sun', '浅色') + themeCardHtml('dark', 'moon', '深色') + themeCardHtml('auto', 'monitor', '跟随系统') +
              '</div></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">主题色</div><div class="set-row-desc">按钮、进度条、高亮等强调色会随之变化，当前：' + esc(accent) + '</div></div>' +
              '<div class="set-row-ctrl"><div class="accent-swatches">' + accentHtml + '</div></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">封面取色</div><div class="set-row-desc">从当前歌曲封面提取主色，驱动歌词播放页背景、进度条与播放按钮；取色失败时回退主题色</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-cover-tint"' + (s.coverTint !== false ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">播放页背景</div><div class="set-row-desc">沉浸歌词页的背景呈现方式：流光光斑、模糊封面或纯色渐变</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-player-bg">' + bgOpts + '</select></div></div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('music') + '播放</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">默认播放音质</div><div class="set-row-desc">解析播放地址时优先请求的音质档位；若音源不支持该档位，会自动回退</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-play-quality">' + qOptions(s.playQuality) + '</select></div></div>' +
            '<div class="set-row desk-only"><div class="set-row-info"><div class="set-row-label">桌面歌词</div><div class="set-row-desc">在桌面显示置顶的悬浮歌词窗口，播放时同步高亮当前歌词</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-desk-lyric"' + (s.desktopLyric ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">播放速度</div><div class="set-row-desc">变速不变调，适合听播客、有声书或练习跟唱；仅对本地与已下载歌曲生效</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-rate">' + rateOpts + '</select></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">均衡器</div><div class="set-row-desc">流行 / 摇滚 / 爵士 / 古典 / 重低音 / 人声等预设，仅对本地与已下载歌曲生效（在线音源受跨域限制）</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-eq">' + eqOpts + '</select></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">响度归一化</div><div class="set-row-desc">按曲目 ReplayGain 元数据自动平衡音量，统一提升 4 dB 并用峰值限幅防止削波；无增益数据时保持原样（仅对本地与已缓存音频生效）</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-loudness"' + (s.loudnessNormalize !== false ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">歌词偏移</div><div class="set-row-desc">歌词整体提前或延后（毫秒）；歌词比声音慢就填正数，比声音快就填负数</div></div>' +
              '<div class="set-row-ctrl"><input class="input" type="number" id="set-lyric-offset" min="-10000" max="10000" step="100" style="width:120px" value="' + lyricOffset + '"><span class="set-unit">ms</span>' +
                '<button class="btn sm ghost" data-set="reset-lyric-offset">' + icon('refresh') + '归零</button></div></div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('note') + '歌词显示</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">歌词字号</div><div class="set-row-desc">当前高亮行字号，范围 16–96；未高亮行按比例缩小</div></div>' +
              '<div class="set-row-ctrl"><input type="range" id="set-lyric-size" min="16" max="96" step="1" value="' + lyricSize + '" style="width:150px"><span class="set-unit" id="set-lyric-size-val">' + lyricSize + 'px</span></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">歌词字重</div><div class="set-row-desc">字重范围 100–900，数值越大越粗</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-lyric-weight">' + weightOpts + '</select></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">歌词对齐</div><div class="set-row-desc">左对齐、居中或右对齐；未手动选择时桌面端左对齐、移动端居中</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-lyric-align">' + alignOpts + '</select></div></div>' +
          '</div></div>' +

          '<div class="set-group desk-only"><div class="set-group-title">' + icon('mini') + '桌面与托盘</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">关闭窗口时最小化到托盘</div><div class="set-row-desc">点关闭按钮不退出程序，而是隐藏到系统托盘继续播放；在托盘菜单里选择「退出」才会真正退出</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-close-tray"' + (s.closeToTray !== false ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">最小化到托盘</div><div class="set-row-desc">点最小化按钮时隐藏到托盘，不在任务栏保留窗口</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-min-tray"' + (s.minimizeToTray ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">键盘媒体键</div><div class="set-row-desc">响应键盘或耳机的 播放/暂停、上一首、下一首 按键（全局生效，可在后台控制）</div></div>' +
              '<div class="set-row-ctrl"><label class="switch"><input type="checkbox" id="set-media-keys"' + (s.mediaKeys !== false ? ' checked' : '') + '><span class="switch-ui"></span></label></div></div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('download') + '下载</div><div class="set-card">' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">下载音质</div><div class="set-row-desc">下载歌曲时默认选择的音质档位</div></div>' +
              '<div class="set-row-ctrl"><select class="select" id="set-dl-quality">' + qOptions(s.downloadQuality) + '</select></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">下载目录</div><div class="set-row-desc" title="' + esc(dlDir) + '">' + esc(dlDir || '—') + (isDefaultDir ? '（默认）' : '') + '</div></div>' +
              '<div class="set-row-ctrl">' +
                '<button class="btn sm ghost" data-set="open-dl-dir">' + icon('folder') + '打开</button>' +
                '<button class="btn sm ghost" data-set="pick-dl-dir">' + icon('edit') + '更改</button>' +
                (isDefaultDir ? '' : '<button class="btn sm ghost" data-set="reset-dl-dir">' + icon('refresh') + '默认</button>') +
              '</div></div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('folder') + '本地音乐</div><div class="set-card">' +
            '<div class="set-row" style="flex-direction:column;align-items:stretch;gap:12px">' +
              '<div class="set-row-info"><div class="set-row-label">音乐文件夹</div><div class="set-row-desc">已添加 ' + S.localFolders.length + ' 个文件夹，曲库中共 ' + S.localTracks.length + ' 首本地歌曲（已下载 ' + S.downloads.length + ' 首）</div></div>' +
              '<div class="folder-list">' + foldersHtml + '</div>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
                '<button class="btn sm primary" data-set="add-folder">' + icon('plus') + '添加文件夹</button>' +
                '<button class="btn sm ghost" data-set="rescan">' + icon('refresh') + '重新扫描全部</button>' +
              '</div>' +
            '</div>' +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('stats') + '听歌报告</div><div class="set-card">' +
            statsHtml() +
          '</div></div>' +

          '<div class="set-group"><div class="set-group-title">' + icon('shield') + '数据与关于</div><div class="set-card">' +
            '<div class="about-card"><div class="about-logo">' + icon('music') + '</div>' +
              '<div style="flex:1;min-width:0"><div class="about-name">Music</div><div class="about-ver">版本 v' + esc(info.version || '未知') + ' · 黑胶质感音乐播放器 · 本地优先 · 无社交 / 无云村</div></div></div>' +
            updateBlockHtml() +
            cacheBlockHtml() +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">数据目录</div><div class="set-row-desc">歌单、收藏、播放记录、本地曲库索引与音源脚本都保存在这里</div></div>' +
              '<div class="set-row-ctrl"><span class="path-chip" title="' + esc(info.userData || '') + '">' + esc(info.userData || '—') + '</span><button class="btn sm ghost" data-set="open-userdata">' + icon('folder') + '打开</button></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">导出诊断包</div><div class="set-row-desc">导出应用版本、平台、音源状态摘要、最近错误与音频缓存统计为一个 JSON 文件，便于排查问题；不包含 Cookie、Token、账号凭据与带路径的完整 URL</div></div>' +
              '<div class="set-row-ctrl"><button class="btn sm ghost" data-set="export-diagnostics">' + icon('export') + '导出诊断包</button></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">备份与恢复</div><div class="set-row-desc">将所有歌单、收藏、播放记录、设置、音源脚本导出为一个 JSON 备份文件；恢复后会覆盖当前数据并重新载入界面</div></div>' +
              '<div class="set-row-ctrl">' +
                '<button class="btn sm ghost" data-set="export-data">' + icon('export') + '备份数据</button>' +
                '<button class="btn sm ghost" data-set="import-data">' + icon('import') + '恢复数据</button>' +
              '</div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">恢复默认设置</div><div class="set-row-desc">将主题、主题色、音质、播放模式、下载目录等恢复为默认值；不会删除歌单、收藏与本地曲库</div></div>' +
              '<div class="set-row-ctrl"><button class="btn sm ghost danger" data-set="reset-settings">' + icon('refresh') + '恢复默认</button></div></div>' +
          '</div></div>' +

        '</div>' +
      '</div>';

    el.innerHTML = html;
    const root = el.querySelector('.view-inner');

    // 网易云会话在启动后异步载入，载入完成后再刷新一次账号区域
    if (window.EchoNetEase && window.EchoNetEase.ready && window.EchoNetEase.ready.then) {
      window.EchoNetEase.ready.then(() => {
        const box = root.querySelector('#wy-account-box');
        const ctrl = root.querySelector('#wy-account-ctrl');
        if (!box || !document.body.contains(box)) return;
        box.innerHTML = wyAccountHtml();
        if (ctrl) ctrl.innerHTML = wyActionsHtml();
      });
    }

    // 若启动静默检查尚未完成或尚未检查，打开设置页时自动补一次检查并刷新卡片
    if (!V.updateInfo && E.app && E.app.checkUpdate) {
      E.app.checkUpdate(false).then(res => {
        if (my !== V.token || !res) return;
        replaceBlock(root, '#upd-card', updateBlockHtml());
      });
    }
    // 恢复后台可能正在进行的更新下载状态（页面重建或事件遗漏时兜底）
    if (window.echoAPI && window.echoAPI.invoke) {
      window.echoAPI.invoke('app:updateStatus').then(st => {
        if (my !== V.token) return;
        if (st && st.ok !== false && st.state && st.state !== 'idle') {
          updDl = st;
          replaceBlock(root, '#upd-card', updateBlockHtml());
        }
      }).catch(() => {});
      window.echoAPI.invoke('app:cacheInfo').then(res => {
        if (my !== V.token || !res || res.ok === false) return;
        cacheInfo = res;
        replaceBlock(root, '#cache-block', cacheBlockHtml());
      }).catch(() => {});
    }

    root.addEventListener('click', async e => {
      const tc = e.target.closest('.theme-card');
      if (tc) { St.setTheme(tc.dataset.mode); V.rerender(); return; }
      const dot = e.target.closest('.accent-dot');
      if (dot) { St.setAccent(dot.dataset.accent); V.rerender(); return; }
      const fr = e.target.closest('[data-folder-remove]');
      if (fr) { V.removeLocalFolder(fr.dataset.folderRemove); return; }
      const btn = e.target.closest('[data-set]');
      if (!btn) return;
      const act = btn.dataset.set;
      if (act === 'check-update') {
        if (btn.disabled) return;
        btn.disabled = true;
        const oldHtml = btn.innerHTML;
        btn.innerHTML = icon('refresh') + '检查中…';
        let res;
        try {
          if (E.app && E.app.checkUpdate) res = await E.app.checkUpdate(true);
          else res = await window.echoAPI.invoke('app:checkUpdate');
        } catch (err) {
          res = { ok: false, error: (err && err.message) || String(err) };
        }
        if (res && typeof res === 'object') V.updateInfo = res;
        replaceBlock(root, '#upd-card', updateBlockHtml());
        if (res && res.ok && res.hasUpdate) {
          // 发现新版本的 toast 已由 checkUpdate 统一提示
        } else if (res && res.ok) {
          U.toast('当前已是最新版本', 'success', 1800);
        } else {
          U.toast('检查更新失败：' + ((res && res.error) || '无法访问 GitHub'), 'error', 2800);
        }
        if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = oldHtml; }
        return;
      }
      if (act === 'download-update') {
        const u = V.updateInfo || {};
        const url = u.downloadUrl || '';
        if (!url || !/^https?:\/\//i.test(url) || !window.echoAPI || !window.echoAPI.invoke) {
          openExternalUrl(url || u.htmlUrl || RELEASE_URL);
          return;
        }
        if (updDl && updDl.state === 'downloading') return;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          const res = await window.echoAPI.invoke('app:downloadUpdate', { url: url, assetName: u.assetName || '', version: u.latest || '' });
          if (res && res.ok === false) {
            if (!res.busy) U.toast('开始下载失败：' + (res.error || '未知错误'), 'error', 2800);
            else U.toast(res.error || '已有更新包正在下载', 'info', 2200);
            await syncUpdateStatus();
            return;
          }
          await syncUpdateStatus({ state: 'downloading', percent: 0, received: 0, total: 0, name: (res && res.name) || u.assetName || '', version: u.latest || '', path: (res && res.path) || '', size: 0 });
          U.toast('已开始应用内下载，可在本页查看进度', 'info', 2000);
        } catch (err) {
          U.toast('开始下载失败：' + ((err && err.message) || String(err)), 'error', 2800);
          if (btn && document.body.contains(btn)) btn.disabled = false;
        }
        return;
      }
      if (act === 'install-update') {
        const u = V.updateInfo || {};
        const dl = updDl || {};
        if (!window.echoAPI || !window.echoAPI.invoke) {
          U.toast('当前环境不支持应用内安装', 'error');
          return;
        }
        if (btn.disabled) return;
        btn.disabled = true;
        const oldHtml = btn.innerHTML;
        btn.innerHTML = icon('refresh') + '正在准备安装…';
        let res;
        try {
          res = await window.echoAPI.invoke('app:installUpdate', {
            path: dl.path || dl.file || '', file: dl.path || dl.file || '',
            name: dl.name || u.assetName || '', version: dl.version || u.latest || '',
          });
        } catch (err) {
          res = { ok: false, error: (err && err.message) || String(err) };
        }
        if (res && res.ok) {
          if (res.willRestart) U.toast('更新已准备完成，应用即将退出并自动更新重启…', 'success', 3200);
          else U.toast('正在调起系统安装器，请按系统提示完成安装', 'success', 3000);
          if (!res.willRestart) refreshUpdateCard();
        } else if (res && res.needPermission) {
          U.toast(res.error || '请先允许本应用安装未知应用，返回后再次点击「安装更新」', 'info', 4400);
          if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = oldHtml; }
        } else {
          U.toast((res && res.error) || '安装失败，请重试', 'error', 3600);
          if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = oldHtml; }
        }
        return;
      }
      if (act === 'open-release') {
        const u = V.updateInfo || {};
        openExternalUrl(u.htmlUrl || RELEASE_URL);
        return;
      }
      if (act === 'netease-login') {
        if (!window.EchoNetEase) { U.toast('网易云模块未加载', 'error'); return; }
        window.EchoNetEase.openLogin({
          onLogin: async () => {
            try { await window.EchoNetEase.refreshAccount(); } catch (err) { /* ignore */ }
            let likedN = -1;
            try {
              const r = V.syncWyLiked ? await V.syncWyLiked(true) : null;
              if (r && r.ok) likedN = (r.tracks && r.tracks.length) || 0;
            } catch (err) { /* ignore */ }
            const box = root.querySelector('#wy-account-box');
            const ctrl = root.querySelector('#wy-account-ctrl');
            if (box) box.innerHTML = wyAccountHtml();
            if (ctrl) ctrl.innerHTML = wyActionsHtml();
            const st = window.EchoNetEase.status ? window.EchoNetEase.status() : {};
            if (st && st.loggedIn) {
              U.toast('已登录并关联「我喜欢的音乐」' + (st.pid ? '歌单 ID：' + st.pid : '') +
                (likedN >= 0 ? '，已同步喜欢歌曲 ' + likedN + ' 首' : ''), 'success', 3000);
              if (V.route && V.route.name === 'liked') V.rerender();
            }
          },
        });
        return;
      }
      if (act === 'netease-refresh') {
        if (!window.EchoNetEase) return;
        btn.disabled = true;
        try {
          const st = await window.EchoNetEase.refreshAccount();
          const box = root.querySelector('#wy-account-box');
          const ctrl = root.querySelector('#wy-account-ctrl');
          if (box) box.innerHTML = wyAccountHtml();
          if (ctrl) ctrl.innerHTML = wyActionsHtml();
          if (st && st.loggedIn) {
            let likedRes = null;
            try { likedRes = V.syncWyLiked ? await V.syncWyLiked(true) : null; } catch (err) { /* ignore */ }
            const likedOk = !!(likedRes && likedRes.ok);
            const likedN = likedOk ? ((likedRes.tracks && likedRes.tracks.length) || 0) : 0;
            const tail = likedOk ? ('，已同步喜欢歌曲 ' + likedN + ' 首') : ('，喜欢列表同步失败：' + ((likedRes && likedRes.error) || '未知错误'));
            U.toast((st.pid ? ('已刷新，喜欢歌单 ID：' + st.pid) : '已刷新，但未获取到「我喜欢的音乐」歌单 ID') + tail, likedOk ? 'success' : 'info', 3200);
            if (V.route && V.route.name === 'liked') V.rerender();
          } else {
            U.toast('网易云登录已失效，请重新扫码登录', 'error');
          }
        } finally { btn.disabled = false; }
        return;
      }
      if (act === 'netease-logout') {
        if (!window.EchoNetEase) return;
        const ok = await U.confirmDialog({ title: '退出网易云登录', message: '退出后将无法使用心动模式（纯网易云心动推荐）。确定退出登录吗？', okText: '退出登录', cancelText: '取消', danger: true, icon: 'warn' });
        if (!ok) return;
        await window.EchoNetEase.logout();
        S.wyLiked = []; S.wyLikedAt = 0; S.wyLikedPid = ''; S.wyTotal = 0;
        St.save();
        const box = root.querySelector('#wy-account-box');
        const ctrl = root.querySelector('#wy-account-ctrl');
        if (box) box.innerHTML = wyAccountHtml();
        if (ctrl) ctrl.innerHTML = wyActionsHtml();
        if (V.route && V.route.name === 'liked') V.rerender();
        U.toast('已退出网易云账号', 'success', 1500);
        return;
      }
      if (act === 'add-folder') { V.addLocalFolder(); return; }
      if (act === 'rescan') { V.rescanLocal(); return; }
      if (act === 'open-dl-dir') { V.openDownloadDir(); return; }
      if (act === 'pick-dl-dir') {
        const dir = await window.echoAPI.invoke('dialog:pickFolder', { title: '选择下载保存目录', defaultPath: s.downloadDir || dlDir || undefined });
        if (!dir) return;
        S.settings.downloadDir = dir; St.save();
        U.toast('下载目录已更新', 'success', 1500);
        V.rerender();
        return;
      }
      if (act === 'reset-dl-dir') {
        S.settings.downloadDir = ''; St.save();
        U.toast('已恢复默认下载目录', 'success', 1500);
        V.rerender();
        return;
      }
      if (act === 'clear-cache') {
        btn.disabled = true;
        const res = await window.echoAPI.invoke('app:clearCache');
        btn.disabled = false;
        if (!res || res.ok === false) { U.toast('清理缓存失败：' + ((res && res.error) || '未知错误'), 'error', 2400); return; }
        cacheInfo = res;
        replaceBlock(root, '#cache-block', cacheBlockHtml());
        U.toast('已清理缓存 ' + fmtCacheSize(res.freed || 0), 'success', 1800);
        return;
      }
      if (act === 'save-cache-limit') {
        const inp = root.querySelector('#set-cache-limit');
        const raw = inp ? Number(inp.value) : NaN;
        if (!Number.isFinite(raw) || raw < 0) { U.toast('请输入不小于 0 的缓存上限（MB）', 'error', 2000); return; }
        btn.disabled = true;
        const res = await window.echoAPI.invoke('app:setCacheLimit', { limitMB: Math.round(raw) });
        btn.disabled = false;
        if (!res || res.ok === false) { U.toast('保存缓存上限失败：' + ((res && res.error) || '未知错误'), 'error', 2400); return; }
        cacheInfo = res;
        replaceBlock(root, '#cache-block', cacheBlockHtml());
        if (res.cleared) U.toast('缓存上限已设为 ' + res.limitMB + ' MB，已自动清理 ' + fmtCacheSize(res.freed || 0), 'success', 2200);
        else U.toast('缓存上限已设为 ' + (res.limitMB > 0 ? res.limitMB + ' MB' : '不限制'), 'success', 1800);
        return;
      }
      if (act === 'open-userdata') {
        if (info.userData) window.echoAPI.invoke('shell:openPath', info.userData);
        return;
      }
      if (act === 'reset-lyric-offset') {
        S.settings.lyricOffsetMs = 0; St.save();
        if (P.setLyricOffset) P.setLyricOffset(0);
        const inp = root.querySelector('#set-lyric-offset');
        if (inp) inp.value = '0';
        U.toast('歌词偏移已归零', 'success', 1400);
        return;
      }
      if (act === 'export-data') {
        btn.disabled = true;
        const res = await window.echoAPI.invoke('data:export');
        btn.disabled = false;
        if (!res || res.cancelled) return;
        if (res.ok) U.toast('已备份到：' + res.path + '（' + Math.max(1, Math.round((res.size || 0) / 1024)) + ' KB）', 'success', 3400);
        else U.toast('备份失败：' + ((res && res.error) || '未知错误'), 'error', 2600);
        return;
      }
      if (act === 'export-diagnostics') {
        btn.disabled = true;
        let res;
        try { res = await window.echoAPI.invoke('diagnostics:export'); }
        catch (err) { res = { ok: false, error: (err && err.message) || String(err) }; }
        btn.disabled = false;
        if (!res || res.cancelled) return;
        if (res.ok) U.toast('诊断包已导出：' + res.path + '（' + Math.max(1, Math.round((res.size || 0) / 1024)) + ' KB）', 'success', 3600);
        else U.toast('导出诊断包失败：' + ((res && res.error) || '未知错误'), 'error', 2800);
        return;
      }
      if (act === 'import-data') {
        const ok = await U.confirmDialog({ title: '恢复数据', message: '恢复备份会覆盖当前的歌单、收藏、播放记录、设置与自定义音源，确定继续吗？', okText: '选择备份文件', danger: true, icon: 'import' });
        if (!ok) return;
        const res = await window.echoAPI.invoke('data:import');
        if (!res || res.cancelled) return;
        if (!res.ok) { U.toast('恢复失败：' + ((res && res.error) || '未知错误'), 'error', 2800); return; }
        U.toast('数据已恢复，界面即将重新载入…', 'success', 1800);
        setTimeout(() => location.reload(), 700);
        return;
      }
      if (act === 'reset-settings') {
        const ok = await U.confirmDialog({ title: '恢复默认设置', message: '将主题、主题色、音质、播放模式、音量、下载目录、桌面歌词等设置恢复为默认值，并重新载入界面。歌单、收藏与本地曲库不会受影响。', okText: '恢复默认', cancelText: '取消', danger: true, icon: 'refresh' });
        if (!ok) return;
        if (E.app && E.app.setDesktopLyric) E.app.setDesktopLyric(false);
        Object.assign(S.settings, {
          theme: 'light', accent: '#ec4141', playQuality: '320k', downloadQuality: '320k', downloadDir: '',
          desktopLyric: false, volume: 0.8, muted: false, mode: 'loop', searchPlatform: 'wy',
          closeToTray: true, minimizeToTray: false, mediaKeys: true, playbackRate: 1, lyricOffsetMs: 0, eqPreset: 'off',
          loudnessNormalize: true, lyricFontSize: 34, lyricFontWeight: 700, lyricAlign: 'auto',
          coverTint: true, playerBg: 'flow',
        });
        St.applyTheme();
        St.save();
        setTimeout(() => location.reload(), 80);
      }
    });

    root.addEventListener('change', e => {
      const t = e.target;
      if (t.matches('#set-play-quality')) {
        S.settings.playQuality = t.value; St.save();
        U.toast('默认播放音质已设为 ' + qualityLabel(t.value), 'success', 1600);
      } else if (t.matches('#set-dl-quality')) {
        S.settings.downloadQuality = t.value; St.save();
        U.toast('下载音质已设为 ' + qualityLabel(t.value), 'success', 1600);
      } else if (t.matches('#set-desk-lyric')) {
        if (E.app && E.app.setDesktopLyric) E.app.setDesktopLyric(t.checked);
      } else if (t.matches('#set-rate')) {
        const r = Number(t.value) || 1;
        S.settings.playbackRate = r; St.save();
        if (P.setRate) P.setRate(r);
        U.toast('播放速度已设为 ' + r + '×', 'success', 1400);
      } else if (t.matches('#set-eq')) {
        S.settings.eqPreset = t.value; St.save();
        if (P.setEqPreset) P.setEqPreset(t.value);
        U.toast('均衡器已切换为「' + ((P.EQ_LABELS && P.EQ_LABELS[t.value]) || t.value) + '」' + (t.value !== 'off' ? '（仅对本地 / 已下载歌曲生效）' : ''), 'success', 1800);
      } else if (t.matches('#set-loudness')) {
        S.settings.loudnessNormalize = t.checked; St.save();
        if (P.setLoudnessNormalize) P.setLoudnessNormalize(t.checked);
        U.toast(t.checked ? '已开启响度归一化（无增益数据时保持原样）' : '已关闭响度归一化', 'info', 1800);
      } else if (t.matches('#set-cover-tint')) {
        S.settings.coverTint = t.checked; St.save();
        if (E.cirrus && E.cirrus.refresh) E.cirrus.refresh();
        U.toast(t.checked ? '已开启封面取色' : '已关闭封面取色，回退主题色', 'info', 1600);
      } else if (t.matches('#set-player-bg')) {
        S.settings.playerBg = ['flow', 'blur', 'solid'].includes(t.value) ? t.value : 'flow'; St.save();
        if (E.cirrus && E.cirrus.refresh) E.cirrus.refresh();
        U.toast('播放页背景已切换', 'success', 1400);
      } else if (t.matches('#set-lyric-weight')) {
        S.settings.lyricFontWeight = Math.max(100, Math.min(900, Number(t.value) || 700)); St.save();
        if (E.app && E.app.applyLyricStyle) E.app.applyLyricStyle();
      } else if (t.matches('#set-lyric-align')) {
        S.settings.lyricAlign = (t.value === 'center' || t.value === 'right' || t.value === 'left') ? t.value : 'auto'; St.save();
        if (E.app && E.app.applyLyricStyle) E.app.applyLyricStyle();
        U.toast('歌词对齐已更新', 'success', 1400);
      } else if (t.matches('#set-lyric-offset')) {
        let ms = Math.round(Number(t.value) || 0);
        ms = Math.max(-10000, Math.min(10000, ms));
        t.value = String(ms);
        S.settings.lyricOffsetMs = ms; St.save();
        if (P.setLyricOffset) P.setLyricOffset(ms);
        U.toast('歌词偏移已设为 ' + (ms > 0 ? '+' : '') + ms + ' ms', 'success', 1400);
      } else if (t.matches('#set-close-tray')) {
        S.settings.closeToTray = t.checked; St.save();
        U.toast(t.checked ? '关闭窗口时将最小化到托盘继续播放' : '关闭窗口时将直接退出程序', 'info', 1800);
      } else if (t.matches('#set-min-tray')) {
        S.settings.minimizeToTray = t.checked; St.save();
      } else if (t.matches('#set-media-keys')) {
        S.settings.mediaKeys = t.checked; St.save();
        U.toast(t.checked ? '已启用键盘媒体键' : '已关闭键盘媒体键', 'info', 1600);
      } else if (t.matches('#accent-custom-input')) {
        St.setAccent(t.value);
        V.rerender();
      }
    });

    root.addEventListener('input', e => {
      const t = e.target;
      if (t.matches('#set-lyric-size')) {
        const v = Math.max(16, Math.min(96, Math.round(Number(t.value) || 34)));
        S.settings.lyricFontSize = v; St.save();
        const lab = root.querySelector('#set-lyric-size-val');
        if (lab) lab.textContent = v + 'px';
        if (E.app && E.app.applyLyricStyle) E.app.applyLyricStyle();
      }
    });
  };
})();
