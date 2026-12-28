/* 页面视图：发现 / 搜索 / 我喜欢 / 最近播放 / 本地音乐 / 歌单 */
(function () {
  'use strict';
  window.E = window.E || {};
  const U = E.util, St = E.state, P = E.player, S = St.S, V = E.views;
  const { esc, icon } = U;

  let localTab = 'local';
  V.resetLocalTab = function () { localTab = 'local'; };

  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function cardRoute(pl) {
    if (pl === 'demo') return { name: 'playlist', params: { id: 'demo' } };
    if (pl === 'liked') return { name: 'liked' };
    if (pl === 'recent') return { name: 'recent' };
    return { name: 'local' };
  }

  /** 已登录且已同步网易云喜欢时：网易云歌单为主，本机独有的喜欢追加在后面 */
  function likedRemoteActive() {
    const ne = window.EchoNetEase;
    return !!(ne && ne.isLoggedIn && ne.isLoggedIn() && Array.isArray(S.wyLiked) && S.wyLiked.length);
  }
  function likedDisplayList() {
    const local = S.liked.slice();
    if (!likedRemoteActive()) return local;
    const remote = S.wyLiked;
    const seen = new Set(remote.map(t => t.key));
    const extras = local.filter(t => t && !seen.has(t.key));
    return extras.length ? remote.concat(extras) : remote.slice();
  }
  V.likedDisplayList = likedDisplayList;

  /** 同步网易云「我喜欢的音乐」歌单歌曲信息（并发去重；force=false 时 60 秒内复用缓存） */
  V.wyLikedSync = null;
  V.syncWyLiked = async function (force) {
    const ne = window.EchoNetEase;
    if (!ne || !ne.isLoggedIn || !ne.isLoggedIn()) return { ok: false, needLogin: true, error: '尚未登录网易云账号' };
    if (V.wyLikedSync) return V.wyLikedSync;
    const now = Date.now();
    if (!force && S.wyLiked && S.wyLiked.length && now - (S.wyLikedAt || 0) < 60000) {
      return { ok: true, cached: true, tracks: S.wyLiked };
    }
    const st = ne.status ? ne.status() : {};
    const pid = st.pid || '';
    V.wyLikedSync = (async () => {
      let res;
      try { res = await ne.likedTracks({ limit: 1000 }); }
      catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
      if (res && res.ok && Array.isArray(res.tracks)) {
        S.wyLiked = res.tracks.map(t => St.slim(t)).filter(Boolean);
        S.wyLikedAt = Date.now();
        const latestPid = (ne.status && ne.status().pid) || pid || S.wyLikedPid || '';
        S.wyLikedPid = latestPid;
        S.wyTotal = (res.total || S.wyLiked.length);
        St.save();
        St.emit('wyLiked', { count: S.wyLiked.length, total: S.wyTotal });
      }
      return res || { ok: false, error: '同步失败' };
    })();
    try { return await V.wyLikedSync; } finally { V.wyLikedSync = null; }
  };

  function listByKey(pl, demo) {
    if (pl === 'demo') return demo || V.demoCache || [];
    if (pl === 'liked') return likedDisplayList();
    if (pl === 'recent') return S.recent;
    if (pl === 'local') return S.localTracks.concat(S.downloads);
    return [];
  }

  function playNamed(pl, demo) {
    const list = listByKey(pl, demo);
    if (!list.length) {
      const names = {
        liked: '还没有喜欢的歌曲，点击歌曲旁的爱心收藏吧',
        recent: '还没有播放记录，去听一首歌吧',
        local: '本地曲库为空，请先到「本地音乐」添加文件夹',
        demo: '示例音源暂不可用',
      };
      U.toast(names[pl] || '列表为空', 'info');
      return;
    }
    P.playList(list, 0, { restart: true });
  }

  /* ============ M3U 导出 / 导入 ============ */
  V.exportM3u = async function (name, tracks) {
    if (!tracks || !tracks.length) { U.toast('列表为空，没有可导出的歌曲', 'info'); return; }
    let res;
    try { res = await window.echoAPI.invoke('playlist:exportM3u', { name, tracks }); }
    catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (!res || res.cancelled) return;
    if (res.ok) U.toast('已导出 ' + res.count + ' 首到：' + res.path, 'success', 3400);
    else U.toast('导出失败：' + ((res && res.error) || '未知错误'), 'error', 2600);
  };

  V.importM3u = async function () {
    let res;
    try { res = await window.echoAPI.invoke('playlist:importM3u'); }
    catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (!res || res.cancelled) return;
    if (!res.ok) { U.toast('导入失败：' + ((res && res.error) || '未知错误'), 'error', 2600); return; }
    const tracks = res.tracks || [];
    if (!tracks.length) { U.toast('这个 M3U 文件里没有可识别的歌曲', 'info', 2600); return; }
    const pl = St.createPlaylist(res.name || '导入的歌单');
    let added = 0;
    tracks.forEach(t => { if (St.playlistAdd(pl.id, t) === 'ok') added++; });
    U.toast('已导入歌单「' + pl.name + '」，共 ' + added + ' 首', 'success', 2600);
    if (E.app && E.app.refreshSidebar) E.app.refreshSidebar();
    E.app.navigate({ name: 'playlist', params: { id: pl.id } });
  };

  function m3uListForKind(kind) {
    if (kind === 'liked') return { name: '我喜欢的音乐', tracks: likedDisplayList() };
    if (kind === 'recent') return { name: '最近播放', tracks: S.recent.slice() };
    if (kind === 'local') return { name: '本地音乐', tracks: S.localTracks.slice() };
    if (kind === 'downloads') return { name: '已下载', tracks: S.downloads.slice() };
    if (kind === 'demo') return { name: '示例精选', tracks: (V.demoCache || []).slice() };
    if (kind.startsWith('pl:')) {
      const pl = S.playlists.find(p => p.id === kind.slice(3));
      if (pl) return { name: pl.name, tracks: pl.tracks.slice() };
    }
    return null;
  }

  document.addEventListener('click', e => {
    const ex = e.target.closest('[data-export-m3u]');
    if (ex) {
      e.preventDefault();
      const info = m3uListForKind(ex.dataset.exportM3u);
      if (info) V.exportM3u(info.name, info.tracks);
      return;
    }
    if (e.target.closest('[data-import-m3u]')) { e.preventDefault(); V.importM3u(); }
  });

  /* ============ 推荐音乐：数据与逻辑 ============ */
  const RECO_TABS = [
    { id: 'taste', label: '猜你喜欢', icon: 'heart',
      desc: '根据听歌爱好推荐：综合「我喜欢的音乐」「最近播放」中的歌手与风格（民谣 / 摇滚 / 说唱 / 电子 / 粤语经典等 12 类），并结合实际播放次数按时间衰减加权；被标记「不感兴趣」的歌曲及其歌手的推荐会被剔除，每首歌都会标注推荐理由。' },
    { id: 'random', label: '随机推荐', icon: 'shuffle',
      desc: '随机推荐：从你的常听歌手和热门风格词（华语流行、经典老歌、民谣、摇滚、说唱、电子、R&B、粤语经典、日系、欧美流行、轻音乐、古风）中随机抽取 3 个种子，随机分配平台检索后打乱顺序合并去重，最多返回 100 首；每次点「换一批」都会重新抽取。' },
    { id: 'live', label: '全网实时', icon: 'globe',
      desc: '根据全网实时音乐推荐：聚合 QQ音乐、酷我、酷狗、网易云音乐飙升榜的实时上榜歌曲，按平台交错混排并去重，最多返回 120 首；同时展示 QQ音乐实时热搜词，点击热搜词可直接跳转搜索。' },
    { id: 'chart', label: '榜单推荐', icon: 'list',
      desc: '根据榜单推荐：切换平台与榜单查看排行，覆盖 QQ音乐（热歌榜 / 飙升榜 / 新歌榜）、酷我（热歌榜 / 飙升榜）、酷狗（TOP500 / 飙升榜）、网易云音乐（热歌榜 / 新歌榜 / 飙升榜 / 原创榜）。每张榜单取前 50 首，可直接播放全部或随机播放。' },
  ];
  const RECO_CHARTS = [
    { key: 'tx_hot', source: 'tx', id: 26, name: 'QQ音乐热歌榜' },
    { key: 'tx_rise', source: 'tx', id: 4, name: 'QQ音乐飙升榜' },
    { key: 'tx_new', source: 'tx', id: 27, name: 'QQ音乐新歌榜' },
    { key: 'kw_hot', source: 'kw', id: 16, name: '酷我热歌榜' },
    { key: 'kw_rise', source: 'kw', id: 93, name: '酷我飙升榜' },
    { key: 'kg_top500', source: 'kg', id: 8888, name: '酷狗TOP500' },
    { key: 'kg_rise', source: 'kg', id: 6666, name: '酷狗飙升榜' },
    { key: 'wy_hot', source: 'wy', id: 3778678, name: '网易云热歌榜' },
    { key: 'wy_new', source: 'wy', id: 3779629, name: '网易云新歌榜' },
    { key: 'wy_rise', source: 'wy', id: 19723756, name: '网易云飙升榜' },
    { key: 'wy_origin', source: 'wy', id: 2884035, name: '网易云原创榜' },
  ];
  const RECO_PLATFORMS = ['tx', 'kw', 'kg', 'wy', 'mg'];
  const RECO_STYLES = ['华语流行', '经典老歌', '民谣', '摇滚', '说唱', '电子', 'R&B', '粤语经典', '日系', '欧美流行', '轻音乐', '古风'];
  // 发现页顶部推荐卡片：流派 / 歌手 / 曲风
  const DISC_CARDS = {
    genre: {
      label: '流派推荐', icon: 'disc', sub: '流行 · 摇滚 · 民谣 · 说唱',
      items: ['华语流行', '经典老歌', '摇滚', '民谣', '说唱', '电子', 'R&B', '轻音乐', '古风', '粤语经典', '欧美流行', '日系', '爵士', '金属'],
    },
    artist: {
      label: '歌手推荐', icon: 'music', sub: '热门歌手 · 直达歌手页',
      items: ['周杰伦', '陈奕迅', '林俊杰', '邓紫棋', '薛之谦', '李荣浩', '毛不易', '周深', '五月天', '告五人', '许嵩', '孙燕姿', '王菲', '陶喆', '林宥嘉', '邓丽君'],
    },
    style: {
      label: '曲风推荐', icon: 'spark', sub: '治愈 · 伤感 · 深夜 · 怀旧',
      items: ['治愈', '伤感', '怀旧', '浪漫', '安静', '深夜', '清新', '快乐', '孤独', '运动', '思念', '青春', '温暖', '放松'],
    },
  };
  const DISC_CARD_ORDER = ['genre', 'artist', 'style'];
  const RECO_STORE_KEY = 'music.reco.v1';
  const RECO_CACHE_VER = 2;
  const RECO_TTL = { taste: 2 * 3600 * 1000, random: 24 * 3600 * 1000, live: 10 * 60 * 1000, chart: 30 * 60 * 1000 };
  const reco = { tab: 'taste', chartKey: 'tx_hot', cache: {} };
  V.reco = reco;

  function recoHydrate() {
    try {
      const raw = localStorage.getItem(RECO_STORE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return;
      if (d.tab && RECO_TABS.some(t => t.id === d.tab)) reco.tab = d.tab;
      if (d.chartKey && RECO_CHARTS.some(c => c.key === d.chartKey)) reco.chartKey = d.chartKey;
      if (d.cache && typeof d.cache === 'object' && d.ver === RECO_CACHE_VER) {
        Object.keys(d.cache).forEach(k => {
          const v = d.cache[k];
          if (!v || !Array.isArray(v.list)) return;
          if ((k === 'taste' || k === 'random') && !v.list.length) return;
          reco.cache[k] = v;
        });
      }
    } catch (e) { /* ignore */ }
  }
  function recoPersist() {
    try {
      const cache = {};
      Object.keys(reco.cache).forEach(k => {
        const v = reco.cache[k];
        if (v && Array.isArray(v.list) && v.list.length) cache[k] = Object.assign({}, v, { list: v.list.slice(0, 100) });
      });
      localStorage.setItem(RECO_STORE_KEY, JSON.stringify({ ver: RECO_CACHE_VER, tab: reco.tab, chartKey: reco.chartKey, cache }));
    } catch (e) { /* ignore */ }
  }
  recoHydrate();

  function recoNameKey(t) {
    const name = String((t && t.name) || '').toLowerCase().replace(/[\s\-_·'’"“”()（）\[\]【】]/g, '');
    const artist = String((t && t.artist) || '').split(/[\/、,，&]/)[0].toLowerCase().replace(/[\s\-_·'’"“”]/g, '');
    return name + '|' + artist;
  }
  function recoShuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function fmtClock(ts) {
    if (!ts) return '--:--';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  const RECO_STYLE_HINTS = [
    { style: '古风', re: /古风|国风|戏腔|江湖|长安|青花|琵琶|禅/i },
    { style: '民谣', re: /民谣|吉他|远方|南方|北方|旅人|姑娘|小酒馆/i },
    { style: '摇滚', re: /摇滚|乐队|rock|live|燃烧|呐喊/i },
    { style: '说唱', re: /说唱|rap|hip[- ]?hop|flow|押韵|trap|diss/i },
    { style: '电子', re: /电子|edm|电音|舞曲|remix|house|techno/i },
    { style: 'R&B', re: /r&b|rnb|灵魂乐|soul|蓝调|爵士|jazz|blues/i },
    { style: '粤语经典', re: /粤语|港乐|香港|tvb|beyond|张国荣|谭咏麟|梅艳芳|陈奕迅|李克勤|杨千嬅/i },
    { style: '日系', re: /日系|日语|j-?pop|acg|二次元|动漫|初音|米津|yoasobi|宇多田/i },
    { style: '欧美流行', re: /欧美|英文歌|billboard|taylor|swift|ed sheeran|adele|bruno|weeknd/i },
    { style: '轻音乐', re: /轻音乐|钢琴|纯音乐|piano|助眠|白噪音|lo-?fi|治愈/i },
    { style: '经典老歌', re: /经典|老歌|怀旧|邓丽君|张学友|刘德华|周华健|罗大佑|李宗盛|王杰|齐秦/i },
    { style: '华语流行', re: /华语|流行|国语|情歌|抖音|热歌/i },
  ];
  const RECO_STYLE_QUERY = { '日系': '日语', '欧美流行': '欧美流行', 'R&B': 'R&B', '粤语经典': '粤语经典' };
  function trackStyleHints(t) {
    const text = [t && t.name, t && t.artist, t && t.album].map(x => String(x || '')).join(' ');
    const out = [];
    RECO_STYLE_HINTS.forEach(h => { if (h.re.test(text)) out.push(h.style); });
    return out;
  }

  function tasteSeeds() {
    const artists = {}, styles = {};
    const disliked = new Set(S.disliked || []);
    const addArtist = (artist, w) => {
      String(artist || '').split(/\s*\/\s*/).forEach(a => {
        a = a.trim();
        if (!a || a === '未知歌手') return;
        const k = a.replace(/[（(【\[].*?[)）\]】]/g, '').trim().toLowerCase();
        if (!k) return;
        if (!artists[k]) artists[k] = { artist: a, score: 0 };
        artists[k].score += w;
      });
    };
    const addStyles = (t, w) => {
      trackStyleHints(t).forEach(st => { styles[st] = (styles[st] || 0) + w * 0.55; });
    };
    S.liked.forEach((t, i) => {
      if (!t || disliked.has(t.key)) return;
      const w = 4 + Math.max(0, 2 - i * 0.06);
      addArtist(t.artist, w); addStyles(t, w);
    });
    S.recent.forEach((t, i) => {
      if (!t || disliked.has(t.key)) return;
      const w = 1.5 + Math.max(0, 1.8 - i * 0.045);
      addArtist(t.artist, w); addStyles(t, w);
    });
    const statTracks = (S.stats && S.stats.tracks) || {};
    Object.keys(statTracks).forEach(k => {
      if (disliked.has(k)) return;
      const e = statTracks[k];
      const w = Math.min(10, Number(e && e.count) || 0) * 0.5;
      if (!(w > 0)) return;
      addArtist(e.artist, w); addStyles(e, w);
    });
    const seeds = Object.keys(artists).sort((a, b) => artists[b].score - artists[a].score).slice(0, 4)
      .map(k => ({ artist: artists[k].artist, score: artists[k].score, kind: 'artist' }));
    const styleKey = Object.keys(styles).sort((a, b) => styles[b] - styles[a])[0];
    if (styleKey && styles[styleKey] >= 2.2) {
      seeds.push({ artist: styleKey, style: styleKey, score: styles[styleKey], kind: 'style' });
    }
    return seeds;
  }

  async function recoSearch(platform, keyword, limit) {
    try {
      const payload = { platform, keyword, limit: limit || 50 };
      const res = (window.EchoNetEase && EchoNetEase.searchSongs)
        ? await EchoNetEase.searchSongs(payload)
        : await window.echoAPI.invoke('sources:search', payload);
      return res && res.ok && Array.isArray(res.list) ? res.list : [];
    } catch (e) { return []; }
  }

  async function buildTasteList() {
    const seeds = tasteSeeds();
    if (!seeds.length) return { seeds: [], list: [] };
    const disliked = new Set(S.disliked || []);
    const history = new Set(), seenK = new Set(), seenN = new Set();
    S.liked.concat(S.recent).forEach(t => {
      if (!t || !t.key) return;
      history.add(t.key); seenN.add(recoNameKey(t));
    });
    (S.disliked || []).forEach(k => history.add(k));
    const groups = await Promise.all(seeds.map((s, i) => {
      const isStyle = s.kind === 'style';
      const kw = isStyle ? (RECO_STYLE_QUERY[s.style] || s.style) : s.artist;
      const reason = isStyle ? '偏爱 ' + s.style + ' 风格' : '因为喜欢 ' + s.artist;
      return recoSearch(RECO_PLATFORMS[i % RECO_PLATFORMS.length], kw, 50)
        .then(list => list.map(t => Object.assign({}, t, { reason })));
    }));
    const list = [];
    const max = Math.max(0, ...groups.map(g => g.length));
    for (let i = 0; i < max && list.length < 100; i++) {
      for (const g of groups) {
        const t = g[i];
        if (!t || !t.key || history.has(t.key) || disliked.has(t.key)) continue;
        const nk = recoNameKey(t);
        if (seenK.has(t.key) || seenN.has(nk)) continue;
        seenK.add(t.key); seenN.add(nk);
        list.push(t);
        if (list.length >= 100) break;
      }
    }
    return { seeds, list };
  }

  async function buildRandomList() {
    const pool = tasteSeeds().map(s => s.artist).concat(RECO_STYLES);
    const seeds = [], rest = pool.slice();
    while (seeds.length < 3 && rest.length) seeds.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
    const picks = seeds.map(kw => ({ kw, platform: RECO_PLATFORMS[Math.floor(Math.random() * RECO_PLATFORMS.length)] }));
    picks.forEach((p, i) => {
      if (!i || !picks.slice(0, i).some(x => x.platform === p.platform)) return;
      const cands = RECO_PLATFORMS.filter(pl => !picks.slice(0, i).some(x => x.platform === pl));
      if (cands.length) p.platform = cands[Math.floor(Math.random() * cands.length)];
    });
    const groups = await Promise.all(picks.map(p => recoSearch(p.platform, p.kw, 50)));
    const disliked = new Set(S.disliked || []);
    const seenK = new Set(), seenN = new Set(), all = [];
    groups.forEach((g, gi) => g.forEach(t => {
      if (!t || !t.key || seenK.has(t.key) || disliked.has(t.key)) return;
      const nk = recoNameKey(t);
      if (seenN.has(nk)) return;
      seenK.add(t.key); seenN.add(nk);
      all.push(Object.assign({}, t, { reason: '随机种子：' + picks[gi].kw }));
    }));
    return { seeds: picks, list: recoShuffle(all).slice(0, 100), at: Date.now() };
  }

  function tasteEmptyHtml() {
    return '<div class="empty"><div class="empty-icon">' + icon('heart') + '</div>' +
      '<div class="empty-title">还没有足够的听歌记录</div>' +
      '<div class="empty-sub">先去搜索并播放几首歌、给喜欢的歌点个爱心；也可以先试试随机推荐或全网实时。</div>' +
      '<div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;justify-content:center">' +
        '<button class="btn primary" data-reco-tab="random">' + icon('shuffle') + '试试随机推荐</button>' +
        '<button class="btn ghost" data-reco-tab="live">' + icon('globe') + '看看全网实时</button>' +
      '</div></div>';
  }

  /* ============ 发现页 ============ */
  V.pages.discover = async function (el, params, my) {
    if (my !== V.token) return;
    const demo = [];
    const playing = P.isPlaying();
    const heartOn = P.isHeartMode();
    const likedList = likedDisplayList();
    const cards = [
      { pl: 'liked', name: '我喜欢的音乐', meta: likedRemoteActive() ? '网易云同步' : '我的收藏', count: likedList.length, cover: likedList[0] ? U.trackCover(likedList[0]) : '', icon: 'heart-fill', bg: 'linear-gradient(140deg,#ff8a9b,#e0356b)' },
      { pl: 'recent', name: '最近播放', meta: '播放记录', count: S.recent.length, cover: S.recent[0] ? U.trackCover(S.recent[0]) : '', icon: 'clock', bg: 'linear-gradient(140deg,#7aa2ff,#4a5cf0)' },
      { pl: 'local', name: '本地音乐', meta: '我的本地曲库', count: S.localTracks.length + S.downloads.length, cover: ((S.localTracks[0] || S.downloads[0]) ? U.trackCover(S.localTracks[0] || S.downloads[0]) : ''), icon: 'folder', bg: 'linear-gradient(140deg,#5fd39a,#1c8a5b)' },
    ];
    const cardHtml = cards.map(c =>
      '<div class="pl-card" data-pl="' + c.pl + '">' +
        '<div class="pl-cover" style="background:' + c.bg + '">' +
          (c.cover ? '<img class="pl-bg" src="' + esc(c.cover) + '" alt="" draggable="false">' : '') +
          '<div class="pl-overlay"></div>' +
          (c.cover ? '' : '<div class="pl-big-icon">' + icon(c.icon) + '</div>') +
          '<span class="pl-count">' + icon('play') + c.count + '</span>' +
          '<button class="pl-play" data-pl-play="' + c.pl + '" title="播放">' + icon('play') + '</button>' +
        '</div>' +
        '<div class="pl-name">' + esc(c.name) + '</div>' +
        '<div class="pl-meta">' + esc(c.meta) + '</div>' +
        '<div class="m-pl-mini">' +
          '<span class="m-pl-ic">' + icon(c.icon) + '</span>' +
          '<span class="m-pl-text"><strong>' + esc(c.name.replace('我喜欢的音乐', '我喜欢的').replace('本地音乐', '本地音乐')) + '</strong><em>' + c.count + ' 首</em></span>' +
          '<span class="m-pl-arrow">' + icon('right') + '</span>' +
        '</div>' +
      '</div>'
    ).join('');

    const heartLabel = heartOn ? '心动模式 · 已开启' : '开启心动模式';
    const heroTrack = P.getCurrent() || likedList[0] || S.recent[0] || S.localTracks[0] || null;
    const heroCover = heroTrack ? U.trackCover(heroTrack) : '';
    const heroVinyl = '<div class="hero-vinyl' + (heroCover ? ' has-cover' : '') + '">' +
      (heroCover ? '<img class="hero-cover" src="' + esc(heroCover) + '" alt="" draggable="false">' : '') + '</div>';

    el.innerHTML =
      '<div class="view-inner">' +
        '<section class="hero">' +
          '<div class="hero-text">' +
            '<div class="hero-kicker">Music · 为你营造</div>' +
            '<h1 class="hero-title">懂你的听歌口味<span class="d-only">，也带你发现新声音</span><span class="m-only"><br>也带你发现新声音</span></h1>' +
            '<p class="hero-sub">基于 ' + likedList.length + ' 首红心歌曲' +
              (S.recent.length ? ' · 最近播放 ' + S.recent.length + ' 首' : '') +
              ((S.localTracks.length + S.downloads.length) ? ' · 本地曲库 ' + (S.localTracks.length + S.downloads.length) + ' 首' : '') +
              '，持续更新的专属推荐</p>' +
            '<div class="hero-actions">' +
              '<button class="btn lg white" data-action="go-reco">' + icon('play') + '开始随心喜欢' + icon('right', 'm-hero-arrow') + '</button>' +
              '<button class="btn lg glass' + (heartOn ? ' on' : '') + '" data-action="toggle-heart" data-heart-toggle>' + icon('heart-pulse') + '<span data-heart-label>' + heartLabel + '</span></button>' +
            '</div>' +
          '</div>' +
          '<div class="hero-art' + (playing ? ' playing' : '') + '">' + heroVinyl + '<div class="hero-note">' + icon('music') + '</div></div>' +
        '</section>' +
        '<section class="section" id="pl-section">' +
          '<div class="section-head"><h2 class="section-title">' + icon('playlist') + '<span class="d-only">推荐歌单</span><span class="m-only">我的音乐</span></h2>' +
            '<span class="section-more m-only">常用入口 ' + icon('right') + '</span></div>' +
          '<div class="pl-grid">' + cardHtml + '</div>' +
        '</section>' +
        '<section class="section" id="reco-section">' +
          '<div class="m-reco-head m-only">' +
            '<button class="m-reco-back" type="button" data-m-reco-close aria-label="返回">' + icon('back') + '</button>' +
            '<div class="m-reco-title">推荐音乐</div>' +
            '<button class="m-reco-refresh" type="button" data-reco-refresh="1">' + icon('refresh') + '重新分析</button>' +
          '</div>' +
          '<div class="section-head"><h2 class="section-title">' + icon('spark') + '<span class="d-only">推荐音乐</span><span class="m-only">为你推荐</span></h2>' +
            '<button class="section-more d-only" type="button" data-action="go-reco">查看全部 ' + icon('right') + '</button>' +
            '<button class="section-more m-only m-more-btn" type="button" data-m-reco-open>查看全部 ' + icon('right') + '</button></div>' +
          '<div class="d-reco-head">' +
            '<div class="d-reco-head-left"><button class="d-reco-back" type="button" data-action="reco-close" title="返回发现页">' + icon('back') + '</button><strong>推荐音乐</strong></div>' +
            '<button class="d-reco-reseed" type="button" data-reco-refresh="1">' + icon('refresh') + '重新分析</button>' +
          '</div>' +
          '<div class="reco-tabs" id="reco-tabs">' + RECO_TABS.map(t =>
            '<button class="reco-tab" data-tab="' + t.id + '">' + icon(t.icon) + esc(t.label) + '</button>').join('') + '</div>' +
          '<div class="reco-desc" id="reco-desc"></div>' +
          '<div class="reco-tools" id="reco-tools"></div>' +
          '<div class="reco-body" id="reco-body"><div class="loading-box"><div class="spinner"></div><span>正在准备推荐…</span></div></div>' +
        '</section>' +
        '<section class="section" id="disc-section">' +
          '<div class="section-head"><h2 class="section-title">' + icon('spark') + '发现灵感</h2>' +
            '<span class="section-more">按流派 / 歌手 / 曲风快速发现</span></div>' +
          '<div class="disc-card-grid">' + DISC_CARD_ORDER.map(k => {
            const c = DISC_CARDS[k];
            return '<button class="disc-card dc-' + k + '" type="button" data-disc-card="' + k + '">' +
              '<span class="disc-card-ic">' + icon(c.icon) + '</span>' +
              '<span class="disc-card-text"><strong>' + esc(c.label) + '</strong><em>' + esc(c.sub) + '</em></span>' +
              '<span class="disc-card-go">' + icon('right') + '</span>' +
            '</button>';
          }).join('') + '</div>' +
          '<div class="disc-panel" id="disc-panel" hidden></div>' +
        '</section>' +
      '</div>';

    const root = el.querySelector('.view-inner');
    const recoDesc = el.querySelector('#reco-desc');
    const recoTools = el.querySelector('#reco-tools');
    const recoBody = el.querySelector('#reco-body');
    let recoTok = 0;
    let discCard = '';

    function discPlatform() { return (V.search && V.search.platform) || S.settings.searchPlatform || 'wy'; }

    function paintDiscPanel() {
      const panel = el.querySelector('#disc-panel');
      if (!panel) return;
      el.querySelectorAll('[data-disc-card]').forEach(b => b.classList.toggle('active', b.dataset.discCard === discCard));
      if (!discCard || !DISC_CARDS[discCard]) {
        panel.hidden = true;
        panel.innerHTML = '';
        return;
      }
      const cfg = DISC_CARDS[discCard];
      let items = cfg.items.slice();
      if (discCard === 'artist') {
        // 把用户常听歌手排到前面
        try {
          tasteSeeds().filter(s => s.kind === 'artist' && s.artist).forEach(s => {
            if (items.indexOf(s.artist) < 0) items.unshift(s.artist);
          });
        } catch (e) { /* ignore */ }
      }
      panel.hidden = false;
      panel.innerHTML =
        '<div class="disc-panel-head"><strong>' + esc(cfg.label) + '</strong>' +
          '<span>' + (discCard === 'artist' ? '点击进入歌手页' : '点击查看对应歌曲') + '</span>' +
          '<button class="disc-panel-close" type="button" data-disc-close="1" title="收起">' + icon('close') + '</button></div>' +
        '<div class="disc-chips">' + items.map(x =>
          '<button class="disc-chip" type="button" data-disc-item="' + esc(x) + '">' + esc(x) + '</button>').join('') + '</div>';
    }

    function openDiscItem(value) {
      const v = String(value || '').trim();
      if (!v) return;
      if (discCard === 'artist') E.app.navigate({ name: 'artist', params: { name: v, platform: discPlatform() } });
      else E.app.search(v, discPlatform());
    }

    function recoSig() { return S.liked.length + ':' + S.recent.length; }
    function recoTabMeta() { return RECO_TABS.find(t => t.id === reco.tab) || RECO_TABS[0]; }
    function recoChartMeta() { return RECO_CHARTS.find(c => c.key === reco.chartKey) || RECO_CHARTS[0]; }

    function paintRecoHead() {
      el.querySelectorAll('.reco-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === reco.tab));
      recoDesc.innerHTML = icon('spark') + '<span>' + esc(recoTabMeta().desc) + '</span>';
      let html = '';
      if (reco.tab === 'chart') {
        html += '<div class="reco-chips">' + RECO_CHARTS.map(c =>
          '<button class="reco-chip' + (c.key === reco.chartKey ? ' active' : '') + '" data-chart="' + c.key + '">' + esc(c.name) + '</button>').join('') + '</div>' +
          '<span class="reco-refresh" data-reco-refresh="1">' + icon('refresh') + '刷新</span>';
      } else if (reco.tab === 'taste') {
        const d = reco.cache.taste;
        if (d && d.seeds && d.seeds.length) {
          html += '<div class="reco-seeds">' + icon('heart-fill') + '口味种子：' + d.seeds.map(s =>
            '<span class="seed-tag' + (s.kind === 'style' ? ' style' : '') + '">' + esc(s.kind === 'style' ? '风格 · ' + s.artist : s.artist) + '</span>').join('') + '</div>' +
            '<span class="reco-refresh" data-reco-refresh="1">' + icon('refresh') + '重新分析</span>';
        }
      } else if (reco.tab === 'random') {
        const d = reco.cache.random;
        if (d && d.seeds) {
          html += '<div class="reco-seeds">' + icon('shuffle') + '本次种子：' + d.seeds.map(s =>
            '<span class="seed-tag">' + esc(s.kw) + ' · ' + esc(U.srcName(s.platform)) + '</span>').join('') + '</div>';
        }
        html += '<span class="reco-refresh" data-reco-refresh="1">' + icon('refresh') + '换一批</span>';
      } else if (reco.tab === 'live') {
        const d = reco.cache.live;
        if (d && d.keywords && d.keywords.length) {
          html += '<div class="reco-hotwords">' + icon('spark') + '实时热搜：' + d.keywords.map(k =>
            '<button class="hot-word" data-word="' + esc(k) + '">' + esc(k) + '</button>').join('') + '</div>';
        }
        html += '<span class="reco-refresh" data-reco-refresh="1">' + icon('refresh') + '刷新</span>';
      }
      recoTools.innerHTML = html;
    }

    function recoMetaText(list, extra) {
      return '<div class="reco-meta">' + icon('music') + '<span>共 ' + list.length + ' 首' + (extra ? ' · ' + esc(extra) : '') + '</span></div>';
    }

    function paintRecoList(list, meta) {
      if (!list || !list.length) {
        recoBody.innerHTML = '<div class="reco-panel">' + (meta || '') + tasteEmptyHtml() + '</div>';
        return;
      }
      recoBody.innerHTML = '<div class="reco-panel">' + (meta || '') +
        '<div class="list-actions" style="margin-bottom:12px">' + V.listActionsHtml(list, {}) + '</div>' +
        V.trackTableHtml(list, {}) + '</div>';
      const panel = recoBody.querySelector('.reco-panel');
      V.wireListActions(panel, list, {});
      V.wireTrackTable(panel.querySelector('.track-table'), list, {});
    }

    async function loadReco(force) {
      const tab = reco.tab;
      const myTok = ++recoTok;
      const stale = () => my !== V.token || myTok !== recoTok;

      if (tab === 'taste') {
        const sig = recoSig();
        let d = reco.cache.taste;
        if (!force && d && d.sig === sig && Date.now() - d.at < RECO_TTL.taste) {
          paintRecoHead();
          if (!d.list.length) { paintRecoList([], ''); return; }
          paintRecoList(d.list, recoMetaText(d.list, '根据听歌爱好生成 · ' + fmtClock(d.at)));
          return;
        }
        if (!tasteSeeds().length) {
          reco.cache.taste = { sig, seeds: [], list: [], at: Date.now() };
          recoPersist();
          paintRecoHead();
          paintRecoList([], '');
          return;
        }
        paintRecoHead();
        recoBody.innerHTML = '<div class="loading-box"><div class="spinner"></div><span>正在分析听歌爱好并检索相似歌曲…</span></div>';
        const res = await buildTasteList();
        if (stale()) return;
        if (!res.list.length) {
          paintRecoHead();
          recoBody.innerHTML = '<div class="reco-panel">' + V.emptyHtml('warn', '相似歌曲获取失败', '网络异常或音源暂时不可用，请稍后重试',
            '<div style="margin-top:16px"><button class="btn primary" data-reco-refresh="1">' + icon('refresh') + '立即重试</button></div>') + '</div>';
          return;
        }
        d = { sig, seeds: res.seeds, list: res.list, at: Date.now() };
        reco.cache.taste = d;
        recoPersist();
        paintRecoHead();
        paintRecoList(d.list, recoMetaText(d.list, '根据听歌爱好生成 · ' + fmtClock(d.at)));
        return;
      }

      if (tab === 'random') {
        let d = reco.cache.random;
        if (!force && d && d.list && d.at && Date.now() - d.at < RECO_TTL.random) {
          paintRecoHead();
          paintRecoList(d.list, recoMetaText(d.list, '随机推荐 · ' + fmtClock(d.at)));
          return;
        }
        recoBody.innerHTML = '<div class="loading-box"><div class="spinner"></div><span>正在随机抽取种子并检索歌曲…</span></div>';
        d = await buildRandomList();
        if (stale()) return;
        reco.cache.random = d;
        recoPersist();
        paintRecoHead();
        paintRecoList(d.list, recoMetaText(d.list, '随机推荐 · ' + fmtClock(d.at)));
        return;
      }

      if (tab === 'live') {
        let d = reco.cache.live;
        const fresh = d && d.list && (Date.now() - (d.updatedAt || d.at || 0) < RECO_TTL.live);
        if (force || !fresh) {
          if (!d || !d.list || !d.list.length) {
            recoBody.innerHTML = '<div class="loading-box"><div class="spinner"></div><span>正在聚合全网实时榜单与热搜…</span></div>';
          }
          let res;
          try { res = await window.echoAPI.invoke('recommend:realtime', { limit: 120 }); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
          if (stale()) return;
          if (!res || !res.ok) {
            if (!d || !d.list || !d.list.length) {
              reco.cache.live = null;
              recoPersist();
              paintRecoHead();
              recoBody.innerHTML = '<div class="reco-panel">' + V.emptyHtml('warn', '实时推荐获取失败', (res && res.error) || '请检查网络后重试',
                '<div style="margin-top:16px"><button class="btn primary" data-reco-refresh="1">' + icon('refresh') + '立即重试</button></div>') + '</div>';
            } else {
              U.toast((res && res.error) || '实时推荐刷新失败，已保留上次结果', 'error');
              paintRecoHead();
              paintRecoList(d.list, recoMetaText(d.list, '全网实时 · 更新于 ' + fmtClock(d.updatedAt)));
            }
            return;
          }
          d = reco.cache.live = { list: res.list || [], keywords: res.keywords || [], updatedAt: res.updatedAt || Date.now() };
          recoPersist();
        }
        paintRecoHead();
        paintRecoList(d.list, recoMetaText(d.list, 'QQ / 酷我 / 酷狗 / 网易云飙升榜混排 · 更新于 ' + fmtClock(d.updatedAt)));
        return;
      }

      if (tab === 'chart') {
        const c = recoChartMeta();
        const ck = 'chart:' + c.key;
        let d = reco.cache[ck];
        const fresh = d && d.list && (Date.now() - d.at < RECO_TTL.chart);
        if (force || !fresh) {
          paintRecoHead();
          if (!d) recoBody.innerHTML = '<div class="loading-box"><div class="spinner"></div><span>正在获取「' + esc(c.name) + '」…</span></div>';
          let res;
          try { res = await window.echoAPI.invoke('recommend:chart', { source: c.source, id: c.id, limit: 50 }); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
          if (stale()) return;
          if (!res || !res.ok) {
            if (d && d.list && d.list.length) {
              U.toast((res && res.error) || '榜单刷新失败，已保留上次结果', 'error');
              paintRecoList(d.list, recoMetaText(d.list, c.name + ' · ' + fmtClock(d.at)));
              return;
            }
            reco.cache[ck] = null;
            recoPersist();
            paintRecoHead();
            recoBody.innerHTML = '<div class="reco-panel">' + V.emptyHtml('warn', '榜单获取失败', (res && res.error) || '请稍后重试',
              '<div style="margin-top:16px"><button class="btn primary" data-reco-refresh="1">' + icon('refresh') + '立即重试</button></div>') + '</div>';
            return;
          }
          d = reco.cache[ck] = { list: res.list || [], at: Date.now() };
          recoPersist();
        }
        paintRecoHead();
        paintRecoList(d.list, recoMetaText(d.list, c.name + ' · ' + fmtClock(d.at)));
      }
    }

    root.addEventListener('click', e => {
      const discCardBtn = e.target.closest('[data-disc-card]');
      if (discCardBtn) {
        const k = discCardBtn.dataset.discCard;
        discCard = discCard === k ? '' : k;
        paintDiscPanel();
        return;
      }
      const discClose = e.target.closest('[data-disc-close]');
      if (discClose) { discCard = ''; paintDiscPanel(); return; }
      const discItem = e.target.closest('[data-disc-item]');
      if (discItem) { openDiscItem(discItem.dataset.discItem); return; }
      const tabBtn = e.target.closest('.reco-tab');
      if (tabBtn) {
        if (reco.tab !== tabBtn.dataset.tab) { reco.tab = tabBtn.dataset.tab; recoPersist(); paintRecoHead(); loadReco(false); }
        return;
      }
      const jumpTab = e.target.closest('[data-reco-tab]');
      if (jumpTab) { reco.tab = jumpTab.dataset.recoTab; recoPersist(); paintRecoHead(); loadReco(false); return; }
      const chartBtn = e.target.closest('[data-chart]');
      if (chartBtn) { if (reco.chartKey !== chartBtn.dataset.chart) { reco.chartKey = chartBtn.dataset.chart; recoPersist(); paintRecoHead(); loadReco(false); } return; }
      const refreshBtn = e.target.closest('[data-reco-refresh]');
      if (refreshBtn) { loadReco(true); return; }
      const wordBtn = e.target.closest('.hot-word');
      if (wordBtn) { E.app.search(wordBtn.dataset.word, 'tx'); return; }
      const playBtn = e.target.closest('[data-pl-play]');
      if (playBtn) { playNamed(playBtn.dataset.plPlay, demo); return; }
      const card = e.target.closest('.pl-card');
      if (card) { E.app.navigate(cardRoute(card.dataset.pl)); return; }
      const act = e.target.closest('[data-action]');
      if (act) {
        const action = act.dataset.action;
        if (action === 'play-demo') playNamed('demo', demo);
        else if (action === 'go-sources') E.app.navigate({ name: 'sources' });
        else if (action === 'toggle-heart') P.toggleHeartMode();
        else if (action === 'go-reco') {
          reco.tab = 'taste';
          paintRecoHead();
          loadReco(false);
          if (!document.documentElement.classList.contains('mobile')) {
            const inner = el.querySelector('.view-inner');
            if (inner) inner.classList.add('reco-focus');
            const view = document.querySelector('#view');
            if (view) view.scrollTop = 0;
            return;
          }
          const sec = el.querySelector('#reco-section');
          if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        else if (action === 'reco-close') {
          const inner = el.querySelector('.view-inner');
          if (inner) inner.classList.remove('reco-focus');
        }
        return;
      }
      const duo = e.target.closest('.duo-item');
      if (duo) {
        const idx = Number(duo.dataset.idx);
        const t = demo[idx];
        if (!t) return;
        if (e.target.closest('.like-btn')) {
          V.toggleLikeSync(t, { btn: e.target.closest('.like-btn') });
          return;
        }
        P.playList(demo, idx);
      }
    });
    root.addEventListener('contextmenu', e => {
      const duo = e.target.closest('.duo-item');
      if (!duo) return;
      e.preventDefault();
      const idx = Number(duo.dataset.idx);
      const t = demo[idx];
      if (t) V.openTrackMenu(e.clientX, e.clientY, t, demo, idx, {});
    });

    paintRecoHead();
    loadReco(false);
  };

  /* ============ 歌手聚合 / 音源状态工具 ============ */
  function splitArtists(s) {
    return String(s || '').split(/[\/、,，&;；]/).map(x => x.trim()).filter(Boolean);
  }
  function normArtist(s) {
    return String(s || '').toLowerCase().replace(/[\s\-_·'’"“”()（）\[\]【】]/g, '');
  }
  function searchNameKey(t) {
    const name = String((t && t.name) || '').toLowerCase().replace(/[\s\-_·'’"“”()（）\[\]【】]/g, '');
    const artist = String((t && t.artist) || '').split(/[\/、,，&]/)[0].toLowerCase().replace(/[\s\-_·'’"“”]/g, '');
    return name + '|' + artist;
  }
  function artistMatchesTrack(t, targetNorm) {
    if (!targetNorm) return false;
    const tokens = splitArtists(t && t.artist).map(normArtist);
    if (tokens.some(a => a === targetNorm || a.includes(targetNorm))) return true;
    return normArtist(t && t.artist).includes(targetNorm);
  }
  /** 从搜索结果里找出与关键词对应的歌手（直接匹配歌手名，或该歌手占结果显著比例） */
  function findSearchArtist(list, q) {
    const qNorm = normArtist(q);
    if (!list || !list.length || !qNorm) return null;
    const map = new Map();
    list.forEach(t => {
      const seen = new Set();
      splitArtists(t && t.artist).forEach(name => {
        const n = normArtist(name);
        if (!n || seen.has(n)) return;
        seen.add(n);
        const rec = map.get(n) || { name: name, norm: n, count: 0 };
        rec.count++;
        map.set(n, rec);
      });
    });
    let direct = null;
    map.forEach(rec => {
      if (rec.norm === qNorm || rec.norm.includes(qNorm) || qNorm.includes(rec.norm)) {
        if (rec.norm === qNorm) { direct = rec; return; }
        if (!direct || rec.count > direct.count) direct = rec;
      }
    });
    if (direct && direct.count >= 2) return direct;
    let top = null;
    map.forEach(rec => { if (!top || rec.count > top.count) top = rec; });
    if (top && top.count >= 3 && top.count / list.length >= 0.35) {
      if (!direct || top.count > direct.count) return top;
    }
    return direct && direct.count >= 2 ? direct : null;
  }
  function artistCardHtml(rec) {
    if (!rec) return '';
    const cover = U.coverArt('artist-' + rec.norm, rec.name);
    return '<button class="artist-card" type="button" data-artist-go="' + esc(rec.name) + '">' +
      '<img class="artist-avatar" src="' + cover + '" alt="' + esc(rec.name) + '">' +
      '<div class="artist-card-info">' +
        '<div class="artist-card-kicker">' + icon('music') + '歌手聚合</div>' +
        '<div class="artist-card-name">' + esc(rec.name) + '</div>' +
        '<div class="artist-card-sub">本页匹配到 ' + rec.count + ' 首歌曲 · 点击进入歌手页查看全部</div>' +
      '</div>' +
      '<span class="artist-card-go">' + icon('right') + '</span>' +
    '</button>';
  }
  function healthTimeText(ts) {
    if (!ts) return '未检测';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function nextMore(res, platformId, rawLen) {
    if (!rawLen) return false;
    const minSize = platformId === 'mg' ? 20 : (platformId === 'kg' ? 30 : 50);
    if (res.hasMore === undefined) return rawLen >= minSize;
    return !!res.hasMore;
  }
  function searchSrcLabel(res, basePlat) {
    if (res.mode === 'source') {
      const rec = (V.sourcesCache || []).find(r => r.id === res.sourceId);
      return '音源：' + (rec ? rec.name : (res.sourceId || '自定义源'));
    }
    if (res.mode === 'netease') {
      return '来源：网易云网页检索（匿名会话）';
    }
    if (res.mode === 'online' || res.mode === 'search' || !res.mode) {
      const disp = res.fallback || basePlat;
      const rec = (V.sourcesCache || []).find(r => r.enabled && r.platforms && r.platforms[disp]);
      return '来源：内置在线检索（' + (U.srcName(disp) || disp) + '接口）' + (disp !== 'wy' && rec ? ' · 播放解析：' + rec.name : '');
    }
    return '—';
  }
  function healthStripHtml(platforms, currentId) {
    return '<div class="src-health-strip" id="search-health">' +
      '<div class="src-health-chips">' + V.healthChipsHtml(platforms, currentId, {}) + '</div>' +
      '<div class="src-health-strip-right">' +
        '<span class="src-health-time">最近检测 ' + healthTimeText(V.sourceHealth.at) + '</span>' +
        '<button class="src-health-refresh" type="button" data-health-refresh="1" title="重新检测各音源状态">' + icon('refresh') + '刷新</button>' +
      '</div>' +
    '</div>';
  }
  function refreshHealthStrip(el, platforms, getCur) {
    const strip = el.querySelector('#search-health');
    if (!strip) return;
    const chips = strip.querySelector('.src-health-chips');
    if (chips) chips.innerHTML = V.healthChipsHtml(platforms, getCur(), {});
    const time = strip.querySelector('.src-health-time');
    if (time) time.textContent = '最近检测 ' + healthTimeText(V.sourceHealth.at);
  }
  function wireHealthStrip(el, platforms, getCur, onRefresh) {
    const strip = el.querySelector('#search-health');
    if (!strip) return;
    strip.addEventListener('click', async e => {
      const refreshBtn = e.target.closest('[data-health-refresh]');
      if (refreshBtn) {
        if (refreshBtn.disabled) return;
        refreshBtn.disabled = true;
        await V.checkSourceHealth(true);
        refreshHealthStrip(el, platforms, getCur);
        refreshBtn.disabled = false;
        if (onRefresh) onRefresh();
        return;
      }
      const chip = e.target.closest('.src-health-chip[data-platform]');
      if (chip) {
        const id = chip.dataset.platform;
        if (id && id !== getCur()) E.app.navigate({ name: 'search', params: { q: (V.search && V.search.q) || '', platform: id } });
      }
    });
  }

  /* ============ 搜索页 ============ */
  function wireSearchShell(el, platform) {
    const tabs = el.querySelector('#search-tabs');
    if (!tabs) return;
    tabs.addEventListener('click', e => {
      const tab = e.target.closest('.search-tab');
      if (!tab) return;
      const np = tab.dataset.platform;
      if (np === platform) return;
      E.app.navigate({ name: 'search', params: { q: V.search.q, platform: np } });
    });
  }

  V.pages.search = async function (el, params, my) {
    const q = String(params.q || '').trim();
    let platform = params.platform || S.settings.searchPlatform || 'wy';
    const platforms = await V.getPlatforms();
    if (my !== V.token) return;
    if (!platforms.some(p => p.id === platform)) platform = 'wy';
    V.search = { q, platform };
    if (S.settings.searchPlatform !== platform) { S.settings.searchPlatform = platform; St.save(); }
    const dispName = id => {
      const p = platforms.find(x => x.id === id);
      return p ? p.name : (U.srcName(id) || id);
    };

    const head = '<div class="page-head"><div><h1 class="page-title">搜索</h1><p class="page-sub">在顶部搜索框输入关键词后按回车；各平台使用内置公开检索接口，播放链接由已启用的自定义音源解析</p></div></div>';
    const tabsHtml = '<div class="m-scope-label m-only"><span>搜索范围</span><em>选择音源后进行检索</em></div><div class="search-tabs" id="search-tabs">' + platforms.map(p =>
      '<button class="search-tab' + (p.id === platform ? ' active' : '') + '" data-platform="' + esc(p.id) + '">' + icon(p.id === 'demo' ? 'spark' : 'globe') + esc(p.name) + '</button>'
    ).join('') + '</div>';
    const healthBar = platform === 'demo' ? '' : healthStripHtml(platforms, platform);

    if (!q) {
      if (platform === 'demo') {
        const demo = await V.loadDemo();
        if (my !== V.token) return;
        el.innerHTML = '<div class="view-inner">' + head + tabsHtml +
          '<div class="search-meta">' + icon('spark') + '示例音源 · 共 ' + demo.length + ' 首 · 离线可用，可直接播放体验</div>' +
          (demo.length ? V.trackTableHtml(demo, {}) : V.emptyHtml('music', '示例音源暂无歌曲', '')) + '</div>';
      } else {
        const suggestions = ['凌晨三点的城市', '晚风飞过夏天', '来份乐队', '周杰伦 晴天', '海阔天空', '夜曲', '梁博'];
        el.innerHTML = '<div class="view-inner">' + head + tabsHtml + healthBar +
          V.emptyHtml('search', '输入歌名、歌手或专辑开始搜索', '在顶部搜索框输入关键词后按回车；也可以点击下方推荐词快速搜索') +
          '<div class="search-suggest"><div class="section-title" style="font-size:15px">' + icon('spark') + '试试搜索</div><div class="suggest-chips">' +
          suggestions.map(s => '<button class="suggest-chip" data-q="' + esc(s) + '">' + icon('search') + esc(s) + '</button>').join('') +
          '</div></div></div>';
        wireHealthStrip(el, platforms, () => platform);
        V.checkSourceHealth(false).then(() => { if (my === V.token) refreshHealthStrip(el, platforms, () => platform); });
      }
      wireSearchShell(el, platform);
      const chips = el.querySelector('.suggest-chips');
      if (chips) chips.addEventListener('click', e => {
        const chip = e.target.closest('.suggest-chip');
        if (chip) E.app.search(chip.dataset.q, platform);
      });
      const table = el.querySelector('.track-table');
      if (table) V.wireTrackTable(table, V.demoCache || [], {});
      return;
    }

    el.innerHTML = '<div class="view-inner">' + head + tabsHtml + healthBar +
      '<div class="search-meta" id="search-meta">' + icon('search') + '正在搜索「' + esc(q) + '」…</div>' +
      '<div id="search-body"><div class="loading-box"><div class="spinner"></div><span>正在搜索…</span></div></div></div>';
    wireSearchShell(el, platform);

    const metaEl = el.querySelector('#search-meta');
    const bodyEl = el.querySelector('#search-body');
    if (!metaEl || !bodyEl) return;

    const PAGE_SIZE = 50;
    const state = { list: [], page: 0, seen: new Set(), seenNames: new Set(), hasMore: true, loading: false, sourceId: '', srcLabel: '—', reqPlatform: platform, switchNote: '' };
    const tried = new Set([platform]);

    wireHealthStrip(el, platforms, () => state.reqPlatform);
    V.checkSourceHealth(false).then(() => { if (my === V.token) refreshHealthStrip(el, platforms, () => state.reqPlatform); });

    bodyEl.addEventListener('click', e => {
      const go = e.target.closest('[data-artist-go]');
      if (go) {
        const nm = go.dataset.artistGo;
        if (nm) E.app.navigate({ name: 'artist', params: { name: nm, platform: state.reqPlatform || platform } });
      }
    });

    function renderSearchError(err) {
      metaEl.innerHTML = icon('warn') + '搜索未成功';
      bodyEl.innerHTML = '<div class="search-error">' + icon('warn') + '<div><strong>无法完成搜索</strong>' + esc(err) +
        '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
          '<button class="btn sm primary" id="se-go-sources" type="button">' + icon('plug') + '前往自定义源</button>' +
          '<button class="btn sm ghost" id="se-switch-demo" type="button">' + icon('spark') + '改用示例音源</button>' +
        '</div></div></div>';
      const b1 = bodyEl.querySelector('#se-go-sources');
      if (b1) b1.addEventListener('click', () => E.app.navigate({ name: 'sources' }));
      const b2 = bodyEl.querySelector('#se-switch-demo');
      if (b2) b2.addEventListener('click', () => E.app.navigate({ name: 'search', params: { q, platform: 'demo' } }));
    }

    function renderSearch() {
      const list = state.list;
      metaEl.innerHTML = icon('search') + '关键词「' + esc(q) + '」· ' +
        (state.hasMore ? '已加载 ' + list.length + ' 首' : '共 ' + list.length + ' 首') + ' · ' + esc(state.srcLabel) +
        (state.switchNote ? ' · <span class="search-switch-note">' + icon('spark') + esc(state.switchNote) + '</span>' : '');
      if (!list.length) {
        bodyEl.innerHTML = V.emptyHtml('search', '没有找到「' + q + '」相关的歌曲', '换个关键词试试，或切换其他平台 / 音源');
        return;
      }
      const rec = findSearchArtist(list, q);
      bodyEl.innerHTML = artistCardHtml(rec) +
        '<div class="list-actions" id="search-actions" style="margin-bottom:12px">' + V.listActionsHtml(list, {}) + '</div>' +
        V.trackTableHtml(list, {}) +
        '<div class="search-more" style="display:flex;justify-content:center;align-items:center;padding:18px 0 8px">' +
          (state.hasMore
            ? '<button class="btn ghost" id="se-more-btn" type="button"' + (state.loading ? ' disabled' : '') + '>' +
              icon(state.loading ? 'refresh' : 'down') + (state.loading ? '正在加载更多…' : '加载更多') + '</button>'
            : '<span style="color:var(--text-3);font-size:13px">已经到底了，共 ' + list.length + ' 首</span>') +
        '</div>';
      const actionsEl = bodyEl.querySelector('#search-actions');
      if (actionsEl) V.wireListActions(actionsEl, list, {});
      V.wireTrackTable(bodyEl.querySelector('.track-table'), list, {});
      const moreBtn = bodyEl.querySelector('#se-more-btn');
      if (moreBtn) moreBtn.addEventListener('click', () => loadSearchPage(false));
    }

    async function invokeSearch(platformId, page) {
      const payload = { platform: platformId, keyword: q, limit: PAGE_SIZE, page };
      if (state.sourceId) payload.preferSourceId = state.sourceId;
      if (state.seen.size) payload.excludeKeys = Array.from(state.seen).slice(0, 1500);
      try {
        const res = (window.EchoNetEase && EchoNetEase.searchSongs)
          ? await EchoNetEase.searchSongs(payload)
          : await window.echoAPI.invoke('sources:search', payload);
        return res || { ok: false, error: '搜索失败，请稍后重试', list: [] };
      } catch (e) {
        return { ok: false, error: (e && e.message) || String(e), list: [] };
      }
    }

    function applyResult(res, basePlat) {
      const raw = res.list || [];
      let added = 0;
      raw.forEach(t => {
        if (!t || !t.key || state.seen.has(t.key)) return;
        const nk = searchNameKey(t);
        if (nk && state.seenNames.has(nk)) return;
        state.seen.add(t.key);
        if (nk) state.seenNames.add(nk);
        state.list.push(t);
        added++;
      });
      if (res.sourceId) state.sourceId = res.sourceId;
      if (res.fallback && res.fallback !== state.reqPlatform) state.reqPlatform = res.fallback;
      state.srcLabel = searchSrcLabel(res, basePlat);
      state.hasMore = nextMore(res, state.reqPlatform, raw.length);
      return added;
    }

    async function tryFallback(reason) {
      if (!V.autoSwitchOn()) return null;
      const order = await V.healthFallbackOrder(Array.from(tried));
      for (const pid of order) {
        if (tried.has(pid)) continue;
        tried.add(pid);
        const res = await invokeSearch(pid, 1);
        if (my !== V.token) return { cancelled: true };
        if (res && res.ok && Array.isArray(res.list) && res.list.length) {
          state.list.length = 0;
          state.seen.clear();
          state.seenNames.clear();
          state.sourceId = '';
          state.page = 0;
          state.hasMore = true;
          state.reqPlatform = res.fallback || pid;
          applyResult(res, pid);
          state.page = 1;
          state.switchNote = '已自动切换到 ' + dispName(pid);
          U.toast(reason + '，已自动切换到 ' + dispName(pid), 'info', 2800);
          return { platform: pid, res };
        }
      }
      return null;
    }

    async function loadSearchPage(first) {
      if (state.loading) return;
      state.loading = true;
      if (!first) renderSearch();
      let rounds = 0;
      while (rounds < 3) {
        const page = state.page + 1;
        const basePlat = state.reqPlatform;
        const res = await invokeSearch(basePlat, page);
        if (my !== V.token) { state.loading = false; return; }
        if (!res.ok) {
          if (first) {
            const sw = await tryFallback('原平台不可用');
            if (my !== V.token) { state.loading = false; return; }
            if (sw) break;
            state.loading = false;
            renderSearchError(res.error || '搜索失败，请稍后重试');
            return;
          }
          state.loading = false;
          U.toast(res.error || '加载更多失败，请稍后重试', 'error');
          renderSearch();
          return;
        }
        let added = applyResult(res, basePlat);
        state.page = page;

        if (first && !state.list.length) {
          const sw = await tryFallback('「' + dispName(platform) + '」无结果');
          if (my !== V.token) { state.loading = false; return; }
          if (sw) break;
          state.hasMore = false;
          break;
        }

        if (res.fallback && basePlat !== res.fallback) {
          const note = '已自动切换到 ' + dispName(res.fallback);
          if (state.switchNote !== note) {
            state.switchNote = note;
            U.toast((U.srcName(basePlat) || basePlat) + '无结果，已自动切换到 ' + dispName(res.fallback), 'info', 2600);
          }
        }

        if (added || !state.hasMore) break;
        rounds++;
      }
      state.loading = false;
      if (my === V.token) renderSearch();
    }

    await loadSearchPage(true);
  };

  /* ============ 歌手聚合页 ============ */
  V.pages.artist = async function (el, params, my) {
    const name = String(params.name || '').trim();
    let platform = params.platform || S.settings.searchPlatform || 'wy';
    const platforms = await V.getPlatforms();
    if (my !== V.token) return;
    if (!platforms.some(p => p.id === platform)) platform = 'wy';
    if (!name) {
      el.innerHTML = '<div class="view-inner">' + V.emptyHtml('warn', '缺少歌手名', '请从搜索结果或歌曲列表中点击歌手名进入') + '</div>';
      return;
    }
    const targetNorm = normArtist(name);
    const dispName = id => {
      const p = platforms.find(x => x.id === id);
      return p ? p.name : (U.srcName(id) || id);
    };
    const tabsHtml = '<div class="search-tabs" id="artist-tabs">' + platforms.map(p =>
      '<button class="search-tab' + (p.id === platform ? ' active' : '') + '" data-platform="' + esc(p.id) + '">' + icon(p.id === 'demo' ? 'spark' : 'globe') + esc(p.name) + '</button>'
    ).join('') + '</div>';
    const healthBar = platform === 'demo' ? '' : healthStripHtml(platforms, platform);
    const cover = U.coverArt('artist-' + targetNorm, name);

    el.innerHTML = '<div class="view-inner">' +
      '<div class="page-head"><div><h1 class="page-title">歌手</h1><p class="page-sub">聚合该歌手的歌曲，支持播放全部 / 随机播放，并可继续加载更多</p></div>' +
      '<button class="btn sm ghost" type="button" data-artist-back="1">' + icon('back') + '返回</button></div>' +
      tabsHtml + healthBar +
      '<div class="artist-hero">' +
        '<img class="artist-hero-avatar" src="' + cover + '" alt="' + esc(name) + '">' +
        '<div class="artist-hero-info">' +
          '<div class="artist-card-kicker">' + icon('music') + '歌手聚合</div>' +
          '<div class="artist-hero-name">' + esc(name) + '</div>' +
          '<div class="artist-hero-meta" id="artist-meta">正在搜索「' + esc(name) + '」相关歌曲…</div>' +
          '<div class="list-actions artist-hero-actions" id="artist-actions" style="display:none"></div>' +
        '</div>' +
      '</div>' +
      '<div id="artist-body"><div class="loading-box"><div class="spinner"></div><span>正在加载歌手歌曲…</span></div></div>' +
    '</div>';

    const metaEl = el.querySelector('#artist-meta');
    const bodyEl = el.querySelector('#artist-body');
    const actionsEl = el.querySelector('#artist-actions');
    if (!metaEl || !bodyEl || !actionsEl) return;

    const PAGE_SIZE = 50;
    const MAX_PAGES_PER_ROUND = 6;
    const state = { list: [], seen: new Set(), seenNames: new Set(), page: 0, hasMore: true, loading: false, sourceId: '', srcLabel: '—', reqPlatform: platform, switchNote: '' };
    const tried = new Set([platform]);

    const tabs = el.querySelector('#artist-tabs');
    if (tabs) tabs.addEventListener('click', e => {
      const tab = e.target.closest('.search-tab');
      if (!tab) return;
      const np = tab.dataset.platform;
      if (np === platform) return;
      E.app.navigate({ name: 'artist', params: { name: name, platform: np } }, { replace: true });
    });
    const backBtn = el.querySelector('[data-artist-back]');
    if (backBtn) backBtn.addEventListener('click', () => E.app.back());
    wireHealthStrip(el, platforms, () => state.reqPlatform);
    V.checkSourceHealth(false).then(() => { if (my === V.token) refreshHealthStrip(el, platforms, () => state.reqPlatform); });
    V.wireListActions(actionsEl, state.list, {});

    function renderArtistError(err) {
      metaEl.innerHTML = icon('warn') + '加载未成功';
      actionsEl.style.display = 'none';
      bodyEl.innerHTML = '<div class="search-error">' + icon('warn') + '<div><strong>无法加载歌手歌曲</strong>' + esc(err) +
        '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
          '<button class="btn sm primary" id="artist-retry" type="button">' + icon('refresh') + '重试</button>' +
          '<button class="btn sm ghost" id="artist-go-sources" type="button">' + icon('plug') + '前往自定义源</button>' +
          '<button class="btn sm ghost" id="artist-switch-demo" type="button">' + icon('spark') + '改用示例音源</button>' +
        '</div></div></div>';
      const b0 = bodyEl.querySelector('#artist-retry');
      if (b0) b0.addEventListener('click', () => loadArtist(true));
      const b1 = bodyEl.querySelector('#artist-go-sources');
      if (b1) b1.addEventListener('click', () => E.app.navigate({ name: 'sources' }));
      const b2 = bodyEl.querySelector('#artist-switch-demo');
      if (b2) b2.addEventListener('click', () => E.app.navigate({ name: 'artist', params: { name: name, platform: 'demo' } }, { replace: true }));
    }

    function bindMore() {
      const b = bodyEl.querySelector('#artist-more-btn');
      if (b) b.addEventListener('click', () => loadArtist(false));
    }

    function renderArtist() {
      const list = state.list;
      metaEl.innerHTML = '歌手「' + esc(name) + '」· ' + (state.hasMore ? '已加载 ' : '共 ') + list.length + ' 首 · ' + esc(state.srcLabel) +
        (state.switchNote ? ' · <span class="search-switch-note">' + icon('spark') + esc(state.switchNote) + '</span>' : '');
      if (list.length) {
        actionsEl.style.display = '';
        actionsEl.innerHTML = V.listActionsHtml(list, {});
        bodyEl.innerHTML = V.trackTableHtml(list, {}) +
          '<div class="search-more" style="display:flex;justify-content:center;align-items:center;padding:18px 0 8px">' +
            (state.hasMore
              ? '<button class="btn ghost" id="artist-more-btn" type="button"' + (state.loading ? ' disabled' : '') + '>' +
                icon(state.loading ? 'refresh' : 'down') + (state.loading ? '正在加载更多…' : '加载更多歌手歌曲') + '</button>'
              : '<span style="color:var(--text-3);font-size:13px">已加载该歌手 ' + list.length + ' 首歌曲</span>') +
          '</div>';
        V.wireTrackTable(bodyEl.querySelector('.track-table'), list, {});
      } else {
        actionsEl.style.display = 'none';
        actionsEl.innerHTML = '';
        bodyEl.innerHTML = V.emptyHtml('search', '没有找到「' + name + '」的相关歌曲', '可以切换上方其他平台，或继续加载更多搜索结果') +
          (state.hasMore
            ? '<div style="display:flex;justify-content:center;padding:8px 0 18px"><button class="btn ghost" id="artist-more-btn" type="button"' + (state.loading ? ' disabled' : '') + '>' +
              icon(state.loading ? 'refresh' : 'down') + (state.loading ? '正在加载…' : '继续加载搜索页') + '</button></div>'
            : '');
      }
      bindMore();
    }

    async function fetchPage(plat, page, preferSourceId) {
      const payload = { platform: plat, keyword: name, limit: PAGE_SIZE, page };
      if (preferSourceId) payload.preferSourceId = preferSourceId;
      try {
        const res = (window.EchoNetEase && EchoNetEase.searchSongs)
          ? await EchoNetEase.searchSongs(payload)
          : await window.echoAPI.invoke('sources:search', payload);
        return res || { ok: false, error: '搜索失败，请稍后重试', list: [] };
      } catch (e) {
        return { ok: false, error: (e && e.message) || String(e), list: [] };
      }
    }

    function collect(raw) {
      let added = 0;
      (raw || []).forEach(t => {
        if (!t || !t.key) return;
        if (!artistMatchesTrack(t, targetNorm)) return;
        if (state.seen.has(t.key)) return;
        const nk = searchNameKey(t);
        if (nk && state.seenNames.has(nk)) return;
        state.seen.add(t.key);
        if (nk) state.seenNames.add(nk);
        state.list.push(t);
        added++;
      });
      return added;
    }

    async function tryFallback(reason) {
      if (!V.autoSwitchOn()) return null;
      const order = await V.healthFallbackOrder(Array.from(tried));
      for (const pid of order) {
        if (tried.has(pid)) continue;
        tried.add(pid);
        const res = await fetchPage(pid, 1, '');
        if (my !== V.token) return { cancelled: true };
        if (!res || !res.ok || !Array.isArray(res.list) || !res.list.length) continue;
        state.list.length = 0;
        state.seen.clear();
        state.seenNames.clear();
        state.sourceId = res.sourceId || '';
        state.page = 0;
        state.hasMore = true;
        state.reqPlatform = res.fallback || pid;
        const added = collect(res.list);
        state.page = 1;
        state.srcLabel = searchSrcLabel(res, pid);
        state.hasMore = nextMore(res, state.reqPlatform, res.list.length);
        if (!added) {
          state.list.length = 0;
          state.seen.clear();
          state.seenNames.clear();
          state.page = 0;
          state.hasMore = true;
          continue;
        }
        state.switchNote = '已自动切换到 ' + dispName(pid);
        U.toast(reason + '，已自动切换到 ' + dispName(pid), 'info', 2800);
        return { platform: pid, res: res };
      }
      return null;
    }

    async function loadArtist(first) {
      if (state.loading) return;
      state.loading = true;
      if (!first) renderArtist();
      const startCount = state.list.length;
      let pages = 0;
      let hardError = '';
      while (pages < MAX_PAGES_PER_ROUND && state.hasMore) {
        const page = state.page + 1;
        const basePlat = state.reqPlatform;
        const res = await fetchPage(basePlat, page, state.sourceId);
        if (my !== V.token) { state.loading = false; return; }
        if (!res || !res.ok) {
          if (first && !state.list.length) {
            const sw = await tryFallback('原平台不可用');
            if (my !== V.token) { state.loading = false; return; }
            if (sw) break;
            hardError = (res && res.error) || '加载歌手歌曲失败';
            break;
          }
          U.toast((res && res.error) || '加载更多失败，请稍后重试', 'error');
          break;
        }
        const raw = res.list || [];
        state.page = page;
        if (res.sourceId) state.sourceId = res.sourceId;
        if (res.fallback && res.fallback !== state.reqPlatform) state.reqPlatform = res.fallback;
        state.srcLabel = searchSrcLabel(res, basePlat);
        state.hasMore = nextMore(res, state.reqPlatform, raw.length);
        collect(raw);
        pages++;
        if (res.fallback && basePlat !== res.fallback) {
          const note = '已自动切换到 ' + dispName(res.fallback);
          if (state.switchNote !== note) {
            state.switchNote = note;
            U.toast((U.srcName(basePlat) || basePlat) + '无结果，已自动切换到 ' + dispName(res.fallback), 'info', 2600);
          }
        }
        if (state.list.length - startCount >= 40) break;
        if (!state.hasMore) break;
      }

      if (first && !state.list.length && !hardError) {
        const sw = await tryFallback('「' + dispName(platform) + '」未找到该歌手歌曲');
        if (my !== V.token) { state.loading = false; return; }
        if (!sw && state.hasMore) {
          // 没找到匹配但平台仍有更多页：允许点击“继续加载”
        }
      }

      state.loading = false;
      if (my !== V.token) return;
      if (hardError) renderArtistError(hardError);
      else renderArtist();
    }

    await loadArtist(true);
  };

  /* ============ 我喜欢的音乐 ============ */
  V.pages.liked = function (el, params, my) {
    const ne = window.EchoNetEase;
    const loggedIn = !!(ne && ne.isLoggedIn && ne.isLoggedIn());
    let syncErr = '';
    let syncing = false;

    const render = () => {
      const remote = loggedIn ? (S.wyLiked || []) : [];
      const remoteSet = new Set(remote.map(t => t.key));
      const local = S.liked.slice();
      const extras = remote.length ? local.filter(t => t && !remoteSet.has(t.key)) : [];
      const list = remote.length ? remote.concat(extras) : local;
      const cover = list[0] ? U.trackCover(list[0]) : '';
      const pid = loggedIn && ne && ne.status ? (ne.status().pid || S.wyLikedPid || '') : '';
      let kicker, meta, syncBtn = '';
      if (loggedIn) {
        kicker = icon('heart-fill') + '网易云「我喜欢的音乐」';
        if (remote.length) {
          const total = Math.max(Number(S.wyTotal || 0) || 0, remote.length);
          meta = '共 ' + remote.length + ' 首' +
            (total > remote.length ? '（网易云歌单共 ' + total + ' 首，已同步前 ' + remote.length + ' 首）' : '') +
            (pid ? ' · 歌单 ID ' + esc(pid) : '') +
            (extras.length ? ' · 另有本机喜欢 ' + extras.length + ' 首' : '') +
            ' · 点红心可直接写回网易云 · 播放时自动使用已启用音源解析';
        } else if (syncErr) {
          meta = '同步失败：' + esc(syncErr) + (pid ? ' · 歌单 ID ' + esc(pid) : '') + ' · 点红心可直接写回网易云';
        } else {
          meta = '正在从网易云同步喜欢的歌曲…' + (pid ? '（歌单 ID ' + esc(pid) + '）' : '') + ' · 点红心可直接写回网易云';
        }
        syncBtn = '<button class="btn ghost" data-liked-sync="1">' + icon('refresh') + (remote.length ? '同步网易云' : '重试同步') + '</button>';
      } else {
        kicker = icon('heart-fill') + '我的收藏';
        meta = '共 ' + list.length + ' 首 · 登录网易云后点红心可直接写回网易云';
      }
      const hero =
        '<div class="list-hero">' +
          '<div class="list-cover" style="background:linear-gradient(150deg,#ff7a8f,#e0356b)">' +
            (cover ? '<img src="' + esc(cover) + '" alt="" draggable="false">' : '') +
            '<div class="list-cover-shade"></div>' +
            (cover ? '' : '<div class="list-cover-ic">' + icon('heart-fill') + '</div>') +
          '</div>' +
          '<div class="list-info">' +
            '<div class="list-kicker">' + kicker + '</div>' +
            '<h1 class="list-name">我喜欢的音乐</h1>' +
            '<div class="list-meta">' + meta + '</div>' +
            '<div class="list-actions">' + V.listActionsHtml(list, {}) +
              (list.length ? '<button class="btn ghost" data-export-m3u="liked">' + icon('export') + '导出 M3U</button>' : '') +
              syncBtn +
            '</div>' +
          '</div>' +
        '</div>';
      let body;
      if (list.length) {
        body = V.trackTableHtml(list, { isLiked: t => (loggedIn && t.source === 'wy') ? remoteSet.has(t.key) : St.isLiked(t.key) });
      } else if (loggedIn && !syncErr) {
        body = '<div class="loading-box"><div class="spinner"></div><span>正在同步网易云「我喜欢的音乐」歌单…</span></div>';
      } else if (loggedIn) {
        body = V.emptyHtml('heart', '同步网易云喜欢列表失败', (syncErr || '请稍后重试') + '；确认已在设置页登录网易云账号后，点击右上角「重试同步」');
      } else {
        body = V.emptyHtml('heart', '还没有喜欢的歌曲', '在歌曲上点击爱心，或在播放条点击喜欢按钮，就能把歌曲收藏到这里');
      }
      el.innerHTML = '<div class="view-inner">' + hero + body + '</div>';
      const root = el.querySelector('.view-inner');
      if (!root) return;
      V.wireListActions(root, list, {});
      // 红心与「从我喜欢中移除」统一走网易云写回：成功后才更新本地列表与数量，失败保持原状并提示原因
      V.wireTrackTable(root.querySelector('.track-table'), list, {
        isLiked: t => (loggedIn && t.source === 'wy') ? remoteSet.has(t.key) : St.isLiked(t.key),
        onLike: (t, btn) => { V.toggleLikeSync(t, { btn }); },
        removeLabel: '从我喜欢中移除',
        onRemove: t => { V.toggleLikeSync(t, { action: 'unlike' }); },
      });
      const btn = root.querySelector('[data-liked-sync]');
      if (btn) btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        U.toast('正在同步网易云「我喜欢的音乐」…', 'info', 1400);
        try {
          const res = await V.syncWyLiked(true);
          if (res && res.ok) {
            const n = (res.tracks && res.tracks.length) || (S.wyLiked || []).length;
            U.toast('已同步网易云「我喜欢的音乐」：' + n + ' 首', 'success', 2200);
            if (V.route && V.route.name === 'liked') V.rerender();
            return;
          }
          syncErr = (res && res.error) || '同步失败';
          if (res && res.needLogin) {
            U.toast(syncErr, 'error', 2600);
            if (V.route && V.route.name === 'liked') V.rerender();
            return;
          }
          U.toast('同步失败：' + syncErr, 'error', 2600);
          syncing = false;
          render();
        } catch (e) {
          syncErr = (e && e.message) || String(e);
          U.toast('同步失败：' + syncErr, 'error', 2600);
          syncing = false;
          render();
        } finally {
          if (document.body.contains(btn)) { btn.disabled = false; }
        }
      });
    };

    render();
    if (!loggedIn) return;
    const hasCache = !!(S.wyLiked && S.wyLiked.length);
    const stale = !hasCache || (Date.now() - (S.wyLikedAt || 0) > 60000);
    if (!stale) return;
    syncing = true;
    // 无缓存时先展示加载态；有缓存则先展示旧列表并后台刷新
    V.syncWyLiked(false).then(res => {
      if (my !== V.token) return;
      if (res && res.ok) {
        if (V.route && V.route.name === 'liked') V.rerender();
        return;
      }
      if (res && res.needLogin) {
        U.toast((res.error || '网易云登录状态已失效，请重新登录'), 'error', 2600);
        if (V.route && V.route.name === 'liked') V.rerender();
        return;
      }
      syncErr = (res && res.error) || '同步失败';
      syncing = false;
      render();
    }).catch(e => {
      if (my !== V.token) return;
      syncErr = (e && e.message) || String(e);
      syncing = false;
      render();
    });
  };

  /* ============ 最近播放 ============ */
  V.pages.recent = function (el, params, my) {
    const list = S.recent.slice();
    const head =
      '<div class="page-head"><div><h1 class="page-title">最近播放</h1><p class="page-sub">最近播放过的 ' + list.length + ' 首歌曲，最新播放的排在最前面，最多保留 100 首</p></div>' +
      '<div class="page-actions">' + V.listActionsHtml(list, {}) +
        (list.length ? '<button class="btn ghost" data-export-m3u="recent">' + icon('export') + '导出 M3U</button>' : '') +
        (list.length ? '<button class="btn ghost" data-recent="clear">' + icon('trash') + '清空记录</button>' : '') +
      '</div></div>';
    el.innerHTML = '<div class="view-inner">' + head +
      (list.length ? V.trackTableHtml(list, {}) : V.emptyHtml('clock', '还没有播放记录', '去发现页听一首歌，播放过的歌曲会自动出现在这里')) + '</div>';
    const root = el.querySelector('.view-inner');
    V.wireListActions(root, list, {});
    V.wireTrackTable(root.querySelector('.track-table'), list, {
      removeLabel: '从最近播放中移除',
      onRemove: t => {
        S.recent = S.recent.filter(x => x.key !== t.key);
        St.save(); St.emit('recent');
        U.toast('已从最近播放中移除', 'info', 1400);
      },
    });
    const clearBtn = root.querySelector('[data-recent="clear"]');
    if (clearBtn) clearBtn.addEventListener('click', async () => {
      const ok = await U.confirmDialog({ title: '清空最近播放', message: '确定要清空最近播放记录吗？此操作不会影响歌单与收藏。', okText: '清空', cancelText: '取消', danger: true, icon: 'trash' });
      if (!ok) return;
      S.recent = []; St.save(); St.emit('recent');
      U.toast('已清空最近播放', 'success', 1600);
    });
  };

  /* ============ 本地音乐 ============ */
  V.addLocalFolder = async function () {
    const dir = await window.echoAPI.invoke('dialog:pickFolder', { title: '选择音乐文件夹' });
    if (!dir) return;
    if (S.localFolders.includes(dir)) { U.toast('该文件夹已经添加过了', 'info'); return; }
    S.localFolders.push(dir);
    St.save();
    U.toast('已添加文件夹，开始扫描…', 'success', 1600);
    await V.rescanLocal();
  };

  V.removeLocalFolder = async function (dir) {
    const ok = await U.confirmDialog({ title: '移除文件夹', message: '从本地曲库中移除该文件夹及其中的歌曲？不会删除磁盘上的文件。', okText: '移除', cancelText: '取消', danger: true, icon: 'folder' });
    if (!ok) return;
    S.localFolders = S.localFolders.filter(x => x !== dir);
    const prefix = dir.replace(/[\\/]+$/, '');
    S.localTracks = S.localTracks.filter(t => !(t.localPath && (t.localPath === prefix || t.localPath.startsWith(prefix + '\\') || t.localPath.startsWith(prefix + '/'))));
    St.save();
    U.toast('已移除文件夹', 'success', 1600);
    V.rerender();
  };

  V.rescanLocal = async function () {
    const folders = (S.localFolders || []).slice();
    if (!folders.length) {
      S.localTracks = []; St.save();
      U.toast('还没有添加本地音乐文件夹', 'info');
      V.rerender();
      return;
    }
    V.onScanProgress({ current: 0, total: 0, file: '准备中…' });
    try {
      const res = await window.echoAPI.invoke('local:scan', { folders });
      const tracks = (res && res.tracks) || [];
      const failed = (res && res.failed) || [];
      S.localTracks = tracks;
      St.save();
      U.toast('扫描完成：共 ' + tracks.length + ' 首' + (failed.length ? '，' + failed.length + ' 个文件读取失败' : ''), failed.length ? 'info' : 'success', 3200);
    } catch (e) {
      U.toast('扫描失败：' + ((e && e.message) || e), 'error');
    } finally {
      V.onScanProgress(null);
    }
    const r = V.route && V.route.name;
    if (r === 'local' || r === 'discover' || r === 'settings') V.rerender();
  };

  V.downloadDir = function () {
    return S.settings.downloadDir || (E.app && E.app.info && E.app.info.defaultDownloadDir) || '';
  };

  V.openDownloadDir = function () {
    const dir = V.downloadDir();
    if (!dir) { U.toast('还没有设置下载目录', 'info'); return; }
    window.echoAPI.invoke('shell:openPath', dir);
  };

  V.pages.local = function (el, params, my) {
    const hasFolders = S.localFolders.length > 0;
    const scanning = V.scan;
    const folderChips = hasFolders
      ? '<div class="src-plats" style="margin:-4px 0 14px">' + S.localFolders.map(f => '<span class="src-plat" title="' + esc(f) + '">' + icon('folder') + '<span style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(f) + '</span></span>').join('') + '</div>'
      : '';
    const head =
      '<div class="page-head"><div><h1 class="page-title">本地音乐</h1><p class="page-sub">导入电脑里的音乐文件夹，自动读取内嵌封面、歌词与歌曲信息；支持 mp3 / flac / m4a / aac / ogg / opus / wav / wma / ape / aiff</p></div>' +
      '<div class="page-actions">' +
        '<button class="btn primary" data-act="add-folder">' + icon('folder') + '添加文件夹</button>' +
        '<button class="btn ghost" data-act="rescan">' + icon('refresh') + '重新扫描</button>' +
        '<button class="btn ghost" data-import-m3u="1">' + icon('import') + '导入 M3U</button>' +
      '</div></div>' +
      folderChips +
      (scanning ? '<div class="scan-bar" id="scan-bar"><div class="spinner"></div><span id="scan-text">正在扫描…</span>' +
        '<div style="flex:1;height:4px;border-radius:2px;background:var(--bg-3);overflow:hidden;max-width:200px;margin-left:auto"><div id="scan-fill" style="height:100%;width:0;background:var(--accent);transition:width .15s"></div></div></div>' : '');
    const tabs =
      '<div class="list-tabs">' +
        '<button class="list-tab' + (localTab === 'local' ? ' active' : '') + '" data-tab="local">' + icon('folder') + '本地音乐 <em>' + S.localTracks.length + '</em></button>' +
        '<button class="list-tab' + (localTab === 'dl' ? ' active' : '') + '" data-tab="dl">' + icon('download') + '已下载 <em>' + S.downloads.length + '</em></button>' +
      '</div>';

    let body = '';
    let tableList = null;
    let tableOpts = {};
    if (localTab === 'local') {
      if (!hasFolders) {
        body = V.emptyHtml('folder', '还没有添加本地音乐文件夹', '点击「添加文件夹」选择一个存放音乐的目录，自动导入其中的全部音频文件',
          '<button class="btn primary" data-act="add-folder" style="margin-top:16px">' + icon('plus') + '添加文件夹</button>');
      } else if (!S.localTracks.length) {
        body = V.emptyHtml('music', scanning ? '正在扫描本地文件…' : '没有在已添加的文件夹中发现音频文件', '支持 mp3 / flac / m4a / aac / ogg / opus / wav / wma / ape / aiff，添加文件夹时会自动扫描',
          '<button class="btn ghost" data-act="rescan" style="margin-top:16px">' + icon('refresh') + '重新扫描</button>');
      } else {
        tableList = S.localTracks.slice();
        body = (tableList.length ? '<div class="list-actions" style="margin-bottom:12px">' + V.listActionsHtml(tableList, {}) +
          '<button class="btn ghost" data-export-m3u="local">' + icon('export') + '导出 M3U</button></div>' : '') + V.trackTableHtml(tableList, {});
      }
    } else {
      if (!S.downloads.length) {
        body = V.emptyHtml('download', '还没有下载的歌曲', '在歌曲上打开「更多 → 下载」，下载完成的歌曲会出现在这里',
          '<button class="btn ghost" data-act="open-dl-dir" style="margin-top:16px">' + icon('folder') + '打开下载目录</button>');
      } else {
        tableList = S.downloads.slice();
        body = '<div class="list-actions" style="margin-bottom:12px">' + V.listActionsHtml(tableList, {}) +
          '<button class="btn ghost" data-export-m3u="downloads">' + icon('export') + '导出 M3U</button>' +
          '<button class="btn ghost" data-act="open-dl-dir">' + icon('folder') + '打开下载目录</button></div>' + V.trackTableHtml(tableList, {});
      }
    }

    el.innerHTML = '<div class="view-inner">' + head + tabs + body + '</div>';
    const root = el.querySelector('.view-inner');
    V.wireListActions(root, tableList || [], {});
    V.wireTrackTable(root.querySelector('.track-table'), tableList || [], tableOpts);
    root.addEventListener('click', e => {
      if (e.target.closest('.track-table') && !e.target.closest('[data-act="open-dl-dir"]')) return;
      const tab = e.target.closest('[data-tab]');
      if (tab) { localTab = tab.dataset.tab; V.rerender(); return; }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      if (a === 'add-folder') V.addLocalFolder();
      else if (a === 'rescan') V.rescanLocal();
      else if (a === 'open-dl-dir') V.openDownloadDir();
    });
  };

  /* ============ 歌单页 ============ */
  V.pages.playlist = async function (el, params, my) {
    const id = params.id || 'demo';

    if (id === 'demo') {
      if (!V.demoCache) {
        el.innerHTML = '<div class="view-inner"><div class="loading-box"><div class="spinner"></div><span>正在加载示例歌单…</span></div></div>';
      }
      const demo = await V.loadDemo();
      if (my !== V.token) return;
      const cover = demo[0] ? U.trackCover(demo[0]) : '';
      const hero =
        '<div class="list-hero">' +
          '<div class="list-cover" style="background:linear-gradient(150deg,#ff7a6b,#ec4141)">' +
            (cover ? '<img src="' + esc(cover) + '" alt="" draggable="false">' : '') +
            '<div class="list-cover-shade"></div>' + (cover ? '' : '<div class="list-cover-ic">' + icon('disc') + '</div>') +
          '</div>' +
          '<div class="list-info">' +
            '<div class="list-kicker">' + icon('disc') + '示例歌单 · 内置示例音源</div>' +
            '<h1 class="list-name">示例精选 · Music 电台</h1>' +
            '<div class="list-meta">共 ' + demo.length + ' 首 · 离线示例歌曲，支持 128k / 320k / FLAC 选档与滚动歌词，用来体验完整播放流程</div>' +
            '<div class="list-actions">' + V.listActionsHtml(demo, {}) +
              (demo.length ? '<button class="btn ghost" data-export-m3u="demo">' + icon('export') + '导出 M3U</button>' : '') +
            '</div>' +
          '</div>' +
        '</div>';
      el.innerHTML = '<div class="view-inner">' + hero + (demo.length ? V.trackTableHtml(demo, {}) : V.emptyHtml('music', '示例音源暂无歌曲', '前往「自定义源」检查示例音源是否已启用')) + '</div>';
      const root = el.querySelector('.view-inner');
      V.wireListActions(root, demo, {});
      V.wireTrackTable(root.querySelector('.track-table'), demo, {});
      return;
    }

    const pl = S.playlists.find(p => p.id === id);
    if (!pl) {
      el.innerHTML = '<div class="view-inner">' + V.emptyHtml('playlist', '歌单不存在', '这个歌单可能已经被删除了',
        '<button class="btn primary" data-go="discover" style="margin-top:16px">' + icon('play') + '返回发现页</button>') + '</div>';
      const b = el.querySelector('[data-go]');
      if (b) b.addEventListener('click', () => E.app.navigate({ name: 'discover' }));
      return;
    }
    const list = pl.tracks.slice();
    const cover = list[0] ? U.trackCover(list[0]) : '';
    const hero =
      '<div class="list-hero">' +
        '<div class="list-cover" style="background:linear-gradient(150deg,var(--accent),var(--accent-strong))">' +
          (cover ? '<img src="' + esc(cover) + '" alt="" draggable="false">' : '') +
          '<div class="list-cover-shade"></div>' + (cover ? '' : '<div class="list-cover-ic">' + icon('playlist') + '</div>') +
        '</div>' +
        '<div class="list-info">' +
          '<div class="list-kicker">' + icon('playlist') + '创建的歌单</div>' +
          '<h1 class="list-name">' + esc(pl.name) + '</h1>' +
          '<div class="list-meta">共 ' + list.length + ' 首 · 创建于 ' + fmtDate(pl.createdAt) + '</div>' +
          '<div class="list-actions">' + V.listActionsHtml(list, {}) +
            (list.length ? '<button class="btn ghost" data-export-m3u="pl:' + esc(pl.id) + '">' + icon('export') + '导出 M3U</button>' : '') +
            '<button class="btn ghost" data-pl-act="rename">' + icon('edit') + '重命名</button>' +
            '<button class="btn ghost danger" data-pl-act="delete">' + icon('trash') + '删除歌单</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    el.innerHTML = '<div class="view-inner">' + hero +
      (list.length ? V.trackTableHtml(list, {}) : V.emptyHtml('music', '歌单里还没有歌曲', '在任意歌曲上右键，或点击「⋯ → 添加到歌单」，把喜欢的歌收进来')) + '</div>';
    const root = el.querySelector('.view-inner');
    V.wireListActions(root, list, {});
    V.wireTrackTable(root.querySelector('.track-table'), list, {
      removeLabel: '从歌单中移除',
      onRemove: t => { if (St.playlistRemove(pl.id, t.key)) U.toast('已从歌单移除', 'info', 1400); },
    });
    root.addEventListener('click', async e => {
      if (e.target.closest('.track-table')) return;
      const btn = e.target.closest('[data-pl-act]');
      if (!btn) return;
      if (btn.dataset.plAct === 'rename') {
        const name = await U.promptDialog({ title: '重命名歌单', label: '歌单名称', value: pl.name, placeholder: '输入新的歌单名称', okText: '保存', icon: 'edit' });
        if (!name || name === pl.name) return;
        St.renamePlaylist(pl.id, name);
        U.toast('歌单已重命名', 'success', 1500);
        V.rerender();
      } else if (btn.dataset.plAct === 'delete') {
        const ok = await U.confirmDialog({ title: '删除歌单', message: '确定要删除歌单「' + pl.name + '」吗？歌单中的歌曲不会被删除，只移除歌单本身。', okText: '删除', cancelText: '取消', danger: true, icon: 'trash' });
        if (!ok) return;
        St.deletePlaylist(pl.id);
        U.toast('歌单已删除', 'success', 1600);
        E.app.navigate({ name: 'discover' });
      }
    });
  };
})();
