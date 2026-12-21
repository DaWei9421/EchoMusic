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
      const desc = '网易云账号已连接' + (p.uid ? '（UID ' + p.uid + '）' : '') + '，心动模式将优先使用网易云心动推荐';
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
      ? '登录凭据已过期，请重新扫码登录；失效期间心动模式会回退为本地推荐'
      : '扫码登录后，心动模式将优先使用网易云心动推荐接口；未登录或接口不可用时自动回退为本地推荐';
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

    el.innerHTML = '<div class="view-inner">' + head + intro + '<div class="src-list">' + cards + '</div>' + help + '</div>';
    const root = el.querySelector('.view-inner');

    root.addEventListener('click', async e => {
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
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">歌词偏移</div><div class="set-row-desc">歌词整体提前或延后（毫秒）；歌词比声音慢就填正数，比声音快就填负数</div></div>' +
              '<div class="set-row-ctrl"><input class="input" type="number" id="set-lyric-offset" min="-10000" max="10000" step="100" style="width:120px" value="' + lyricOffset + '"><span class="set-unit">ms</span>' +
                '<button class="btn sm ghost" data-set="reset-lyric-offset">' + icon('refresh') + '归零</button></div></div>' +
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
              '<div style="flex:1;min-width:0"><div class="about-name">Music</div><div class="about-ver">版本 v' + esc(info.version || '1.3.2') + ' · 黑胶质感音乐播放器 · 本地优先 · 无社交 / 无云村</div></div></div>' +
            '<div class="set-row"><div class="set-row-info"><div class="set-row-label">数据目录</div><div class="set-row-desc">歌单、收藏、播放记录、本地曲库索引与音源脚本都保存在这里</div></div>' +
              '<div class="set-row-ctrl"><span class="path-chip" title="' + esc(info.userData || '') + '">' + esc(info.userData || '—') + '</span><button class="btn sm ghost" data-set="open-userdata">' + icon('folder') + '打开</button></div></div>' +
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
        const ok = await U.confirmDialog({ title: '退出网易云登录', message: '退出后将无法使用网易云心动推荐，心动模式会回退为本地推荐。确定退出登录吗？', okText: '退出登录', cancelText: '取消', danger: true, icon: 'warn' });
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
  };
})();
