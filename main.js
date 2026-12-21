const { app, BrowserWindow, ipcMain, dialog, shell, session, screen, Tray, Menu, nativeImage, globalShortcut, protocol } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');

const { JsonStore } = require('./src/main/store');
const localMusic = require('./src/main/localMusic');
const { SourceManager, parseScriptMeta } = require('./src/main/sourceRuntime');
const online = require('./src/main/online');

const APP_DIR = __dirname;
const PRELOAD = path.join(APP_DIR, 'preload.js');
const ICON = path.join(APP_DIR, 'assets', 'icon.ico');
const DEMO_SCRIPT = path.join(APP_DIR, 'assets', 'sources', 'demo-source.js');
const FISH_SCRIPT = path.join(APP_DIR, 'assets', 'sources', 'fish_music.js');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.music.desktop');
// 封面本地磁盘缓存协议：echoimg://c/<encodeURIComponent(封面地址)>
protocol.registerSchemesAsPrivileged([{ scheme: 'echoimg', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }]);

const APP_TITLE = 'Music';
let mainWindow = null;
let lyricWindow = null;
let tray = null;
let trayState = { playing: false, title: '' };
let miniMode = false;
let miniSaved = null;
let isQuitting = false;
let store = null;
let userDataDir = '';
let coversDir = '';
let scriptsDir = '';
let manager = null;
let lastLyricPayload = {};
const urlCache = new Map(); // 播放链接解析缓存：key -> { url, sourceId, sourceName, at }
const RESOLVE_TTL = 20 * 60 * 1000;

function sourceScriptDir() { return scriptsDir; }
function persist() { if (store) store.flush(); }

function normalizeAssetUrl(u) {
  if (typeof u !== 'string' || !u) return u;
  if (u.startsWith('assets/')) return pathToFileURL(path.join(APP_DIR, u)).href;
  return u;
}

/* ------------------------------ sources ------------------------------ */
function defaultSources() {
  return [
    {
      id: 'demo', name: '内置示例音源', description: '应用自带的离线示例音源（4 首原创演示曲目），遵循 LX Music 自定义源接口，可用于体验搜索、播放、歌词与下载流程。',
      version: '1.0.0', author: 'Music', homepage: '', origin: 'demo', enabled: true,
      scriptFile: 'demo-source.js', addedAt: Date.now(), platforms: {}, error: '',
    },
    {
      id: 'fish_music', name: 'fish_music', description: '落雪音乐（LX Music）全五源聚合音源：酷我 / 网易云 / 酷狗 / QQ音乐 / 咪咕，解析播放链接并支持无损音质。',
      version: '1.10.0', author: '大鱼吃小鱼', homepage: 'https://m-api.ceseet.me/', origin: 'builtin', enabled: true,
      scriptFile: 'fish_music.js', subscriptionUrl: 'https://m-api.ceseet.me/script', addedAt: Date.now(), platforms: {}, error: '',
    },
  ];
}

function fishSourceRecord() {
  const rec = Object.assign({}, defaultSources()[1]);
  rec.addedAt = Date.now();
  return rec;
}

function readSourceCode(rec) {
  if (rec.origin === 'demo') return fs.readFileSync(DEMO_SCRIPT, 'utf8');
  if (rec.origin === 'builtin') return fs.readFileSync(FISH_SCRIPT, 'utf8');
  return fs.readFileSync(path.join(scriptsDir, rec.scriptFile), 'utf8');
}

function publicSource(rec) {
  return {
    id: rec.id, name: rec.name, description: rec.description || '', version: rec.version || '', author: rec.author || '',
    homepage: rec.homepage || '', origin: rec.origin, enabled: !!rec.enabled, subscriptionUrl: rec.subscriptionUrl || '',
    platforms: rec.platforms || {}, addedAt: rec.addedAt, error: rec.error || '', loaded: manager.has(rec.id),
  };
}

function getRecords() {
  if (!Array.isArray(store.data.sources)) store.data.sources = defaultSources();
  if (!store.data.sources.some(r => r.id === 'demo')) store.data.sources.unshift(defaultSources()[0]);
  if (!store.data.fishRemoved && !store.data.sources.some(r => r.id === 'fish_music')) store.data.sources.push(fishSourceRecord());
  return store.data.sources;
}

async function loadRecord(rec) {
  try {
    const code = readSourceCode(rec);
    const res = await manager.load({ id: rec.id, name: rec.name, description: rec.description, version: rec.version, author: rec.author, homepage: rec.homepage, code });
    rec.platforms = res.platforms || {};
    rec.error = '';
    return true;
  } catch (e) {
    rec.error = (e && e.message) || String(e);
    rec.enabled = false;
    try { manager.stop(rec.id); } catch (e2) { /* ignore */ }
    return false;
  }
}

async function initSources() {
  const recs = getRecords();
  for (const rec of recs) {
    if (!rec.enabled) { rec.platforms = {}; continue; }
    if (rec.origin !== 'demo' && rec.origin !== 'builtin' && !fs.existsSync(path.join(scriptsDir, rec.scriptFile))) { rec.enabled = false; rec.error = '源脚本文件缺失'; continue; }
    await loadRecord(rec);
  }
  persist();
}

function firstEnabledSource(platform, action) {
  for (const rec of getRecords()) {
    if (!rec.enabled) continue;
    const p = rec.platforms && rec.platforms[platform];
    if (!p) continue;
    if (action && Array.isArray(p.actions) && !p.actions.includes(action)) continue;
    if (!manager.has(rec.id)) continue;
    return rec;
  }
  return null;
}

function normalizeSearchItem(item, platform) {
  if (!item || typeof item !== 'object') return null;
  const id = item.id != null ? String(item.id) : (item.songmid != null ? String(item.songmid) : '');
  if (!id) return null;
  const info = Object.assign({}, item.raw || {}, {
    songmid: id, id, source: platform,
    name: item.name || item.title || '', singer: item.singer || item.artist || '', albumName: item.albumName || item.album || '',
  });
  let cover = item.img || item.cover || info.img || '';
  cover = normalizeAssetUrl(cover);
  let url = item.url || '';
  url = normalizeAssetUrl(url);
  return {
    key: platform + ':' + id, source: platform, id, name: item.name || item.title || '未知歌曲',
    artist: item.singer || item.artist || '未知歌手', album: item.albumName || item.album || '',
    duration: item.duration || item.intervalMs || (info.duration || 0), cover, url: url || undefined, info,
  };
}

async function doSearch({ platform, keyword, limit }) {
  keyword = String(keyword || '').trim();
  if (!keyword && platform !== 'demo') return { list: [], mode: 'empty' };
  const src = firstEnabledSource(platform, 'search');
  if (src) {
    const res = await manager.invoke(src.id, { source: platform, action: 'search', info: { keyword, page: 1, limit: limit || 30 } });
    const rawList = Array.isArray(res) ? res : (res && Array.isArray(res.list) ? res.list : []);
    return { list: rawList.map(it => normalizeSearchItem(it, platform)).filter(Boolean), mode: 'source', sourceId: src.id };
  }
  const builtinSearch = { wy: online.neteaseSearch, kw: online.kuwoSearch, tx: online.qqSearch, kg: online.kugouSearch, mg: online.miguSearch };
  if (builtinSearch[platform]) {
    const list = await builtinSearch[platform](keyword, limit || 30, 1);
    return { list, mode: 'online' };
  }
  const platName = { kw: '酷我', kg: '酷狗', tx: 'QQ音乐', mg: '咪咕', demo: '示例' }[platform] || platform;
  const enabled = getRecords().filter(r => r.enabled).map(r => r.name);
  throw new Error(`当前没有支持「${platName}」搜索的已启用音源。${enabled.length ? '已启用：' + enabled.join('、') : '请先在「自定义源」中导入并启用音源'}；也可以切换到「示例」或「网易云」平台。`);
}

function resolveCacheKey(platform, info, quality) {
  const inf = info || {};
  const id = inf.songmid || inf.id || inf.hash || inf.copyrightId || '';
  return platform + '|' + id + '|' + (quality || '320k');
}
function pruneUrlCache() {
  const now = Date.now();
  for (const [k, v] of urlCache) { if (now - v.at > RESOLVE_TTL) urlCache.delete(k); }
  while (urlCache.size > 500) { const first = urlCache.keys().next().value; urlCache.delete(first); }
}

async function resolvePlayUrl({ platform, info, quality }) {
  // 先查缓存：已解析过的曲目直接命中，避免切歌/重播时重复等待音源解析
  const cacheKey = resolveCacheKey(platform, info, quality);
  const hit = urlCache.get(cacheKey);
  if (hit && Date.now() - hit.at < RESOLVE_TTL) {
    return { url: hit.url, sourceId: hit.sourceId, sourceName: hit.sourceName, cached: true };
  }
  const rec = firstEnabledSource(platform, 'musicUrl');
  if (!rec) {
    if (platform === 'local' || platform === 'demo') throw new Error('未找到可用的播放源');
    throw new Error('没有已启用的自定义源支持解析该平台链接，请到「自定义源」导入并启用对应音源');
  }
  let res;
  try {
    res = await manager.invoke(rec.id, { source: platform, action: 'musicUrl', info: { type: quality || '128k', quality: quality || '128k', musicInfo: info } });
  } catch (e) {
    throw new Error('音源解析失败：' + (e && e.message ? e.message : e));
  }
  let url = typeof res === 'string' ? res : (res && (res.url || res.musicUrl || res.data)) || '';
  if (!url || typeof url !== 'string') throw new Error('音源没有返回可用的播放链接（可能受版权限制或该音质不可用）');
  url = normalizeAssetUrl(url);
  urlCache.set(cacheKey, { url, sourceId: rec.id, sourceName: rec.name, at: Date.now() });
  pruneUrlCache();
  return { url, sourceId: rec.id, sourceName: rec.name };
}

async function fetchLyric({ platform, info }) {
  const src = firstEnabledSource(platform, 'lyric');
  if (src) {
    try {
      const res = await manager.invoke(src.id, { source: platform, action: 'lyric', info: { musicInfo: info || {} } });
      if (typeof res === 'string' && res.trim()) return { lyric: res, tlyric: '' };
      if (res && typeof res === 'object') return { lyric: res.lyric || res.lrc || '', tlyric: res.tlyric || '' };
    } catch (e) { /* fall through */ }
  }
  if (platform === 'wy') {
    const id = info && (info.songmid || info.id);
    return await online.neteaseLyric(id);
  }
  if (platform === 'kw') {
    const r = await online.kuwoLyric(info && (info.songmid || info.id));
    if (r.lyric) return r;
    return await online.fallbackLyricBySearch(info && info.name, info && info.singer);
  }
  if (platform === 'tx') return await online.qqLyric(info && (info.songmid || info.id));
  if (platform === 'kg') return await online.kugouLyric(info && (info.hash || info.songmid || info.id));
  if (platform === 'mg') return await online.miguLyric(info && info.lyricUrl);
  return { lyric: '', tlyric: '' };
}

/* ------------------------------ 推荐：榜单 / 全网实时 ------------------------------ */
async function fetchChart({ source, id, limit }) {
  limit = Math.max(1, Math.min(50, Number(limit) || 30));
  if (source === 'tx' && [26, 4, 27].includes(Number(id))) return await online.qqTopList(Number(id), limit);
  if (source === 'kw' && [16, 93].includes(Number(id))) return await online.kuwoBang(Number(id), limit);
  if (source === 'kg' && [8888, 6666].includes(Number(id))) return await online.kugouRank(Number(id), limit);
  if (source === 'wy' && [3778678, 19723756, 3779629, 2884035].includes(Number(id))) return await online.neteaseTopList(Number(id), limit);
  throw new Error('不支持的榜单');
}

function dedupeTracks(list) {
  const seenKeys = new Set(), seenNames = new Set(), out = [];
  for (const t of list || []) {
    if (!t || !t.key) continue;
    const norm = (String(t.name || '') + '|' + String(t.artist || '').split(' / ')[0]).toLowerCase().replace(/\s+/g, '');
    if (seenKeys.has(t.key) || seenNames.has(norm)) continue;
    seenKeys.add(t.key); seenNames.add(norm); out.push(t);
  }
  return out;
}

async function fetchRealtime(limit) {
  limit = Math.max(6, Math.min(40, Number(limit) || 24));
  const [tx, kw, kg, wy, hot] = await Promise.all([
    online.qqTopList(4, 16).catch(() => []),
    online.kuwoBang(93, 16).catch(() => []),
    online.kugouRank(6666, 16).catch(() => []),
    online.neteaseTopList(3778678, 16).catch(() => []),
    online.qqHotKey().catch(() => []),
  ]);
  if (!tx.length && !kw.length && !kg.length && !wy.length) throw new Error('实时榜单暂时不可用，请检查网络后重试');
  const merged = [];
  const max = Math.max(tx.length, kw.length, kg.length, wy.length);
  for (let i = 0; i < max; i++) {
    [tx, kw, kg, wy].forEach(arr => { if (arr[i]) merged.push(arr[i]); });
  }
  return {
    list: dedupeTracks(merged).slice(0, limit),
    keywords: hot.slice(0, 10),
    updatedAt: Date.now(),
  };
}

async function importSourceCode({ code, name, origin, subscriptionUrl, filename }) {
  code = String(code || '');
  if (!code.trim()) throw new Error('源脚本内容为空');
  if (code.length > 2 * 1024 * 1024) throw new Error('源脚本过大（超过 2MB）');
  const meta = parseScriptMeta(code, name || (filename ? path.basename(filename, path.extname(filename)) : '自定义音源'));
  const id = 'src_' + crypto.randomBytes(5).toString('hex');
  const scriptFile = id + '.js';
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, scriptFile), code, 'utf8');
  const rec = {
    id, name: meta.name || name || '自定义音源', description: meta.description || '', version: meta.version || '',
    author: meta.author || '', homepage: meta.homepage || '', origin, enabled: true, scriptFile, subscriptionUrl: subscriptionUrl || '',
    platforms: {}, addedAt: Date.now(), error: '',
  };
  getRecords().push(rec);
  const ok = await loadRecord(rec);
  persist();
  return { ok, record: publicSource(rec), error: rec.error };
}

function downloadFile(url, destDir, fileName, onProgress) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('无效的下载地址')); }
    if (u.protocol === 'file:') {
      try {
        fs.mkdirSync(destDir, { recursive: true });
        const src = fileURLToPath(url);
        const base = fileName || path.basename(src, path.extname(src));
        const dest = path.join(destDir, base + (path.extname(base) ? '' : (path.extname(src) || '.mp3')));
        fs.copyFileSync(src, dest);
        return resolve({ path: dest, size: fs.statSync(dest).size });
      } catch (e) { return reject(e); }
    }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('不支持的下载协议'));
    const headers = { 'User-Agent': online.UA };
    if (/music\.126\.net|music\.163\.com/.test(u.hostname)) headers.Referer = 'https://music.163.com/';
    const doGet = (target, redirects) => {
      const lib = target.protocol === 'https:' ? https : http;
      const req = lib.get({ hostname: target.hostname, port: target.port || undefined, path: target.pathname + target.search, headers }, res => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects < 6) {
          res.resume();
          return doGet(new URL(res.headers.location, target), redirects + 1);
        }
        if (status !== 200) { res.resume(); return reject(new Error('下载失败，HTTP ' + status)); }
        fs.mkdirSync(destDir, { recursive: true });
        let dest = path.join(destDir, fileName);
        const ext = path.extname(new URL(target).pathname) || '';
        if (!path.extname(dest) && ext) dest += ext;
        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        const file = fs.createWriteStream(dest);
        let received = 0, lastEmit = 0;
        res.on('data', chunk => {
          received += chunk.length;
          const now = Date.now();
          if (onProgress && now - lastEmit > 120) { lastEmit = now; onProgress(received, total); }
        });
        res.pipe(file);
        file.on('finish', () => { file.close(() => { if (onProgress) onProgress(received, total || received); resolve({ path: dest, size: received }); }); });
        file.on('error', err => { reject(err); });
        res.on('error', err => { reject(err); });
      });
      req.on('error', reject);
      req.setTimeout(120000, () => req.destroy(new Error('下载超时')));
    };
    doGet(u, 0);
  });
}

/* ------------------------------ lyric window ------------------------------ */
function closeLyricWindow() {
  if (lyricWindow) { const w = lyricWindow; lyricWindow = null; try { w.close(); } catch (e) { /* ignore */ } }
}
function setLyricWindow(enabled, payload) {
  if (payload) lastLyricPayload = payload;
  if (!enabled) { closeLyricWindow(); return false; }
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    if (payload) lyricWindow.webContents.send('lyric:data', lastLyricPayload);
    return true;
  }
  const { workArea } = screen.getPrimaryDisplay();
  const w = 960, h = 200;
  lyricWindow = new BrowserWindow({
    width: w, height: h, x: Math.round(workArea.x + (workArea.width - w) / 2), y: workArea.y + workArea.height - h - 80,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  lyricWindow.setAlwaysOnTop(true, 'screen-saver');
  lyricWindow.loadFile(path.join(APP_DIR, 'src', 'renderer', 'lyrics.html'));
  lyricWindow.once('ready-to-show', () => {
    if (!lyricWindow) return;
    lyricWindow.showInactive();
    lyricWindow.webContents.send('lyric:data', lastLyricPayload || {});
  });
  lyricWindow.on('closed', () => {
    lyricWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:closed');
  });
  return true;
}

/* ------------------------------ 设置 / 托盘 / 迷你模式 / 媒体键 ------------------------------ */
function currentSettings() { return (store && store.data && store.data.settings) || {}; }
function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createMainWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const MEDIA_KEY_MAP = { MediaPlayPause: 'playpause', MediaNextTrack: 'next', MediaPreviousTrack: 'prev', MediaStop: 'stop' };
function applyMediaKeys() {
  if (!app.isReady()) return;
  const on = currentSettings().mediaKeys !== false;
  for (const acc of Object.keys(MEDIA_KEY_MAP)) {
    try {
      if (on && !globalShortcut.isRegistered(acc)) globalShortcut.register(acc, () => sendToRenderer('media:key', MEDIA_KEY_MAP[acc]));
      if (!on && globalShortcut.isRegistered(acc)) globalShortcut.unregister(acc);
    } catch (e) { /* 某些环境可能注册失败，忽略 */ }
  }
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '显示 Music', click: () => showMainWindow() },
    { type: 'separator' },
    { label: trayState.playing ? '暂停' : '播放', click: () => sendToRenderer('tray:action', 'toggle') },
    { label: '上一首', click: () => sendToRenderer('tray:action', 'prev') },
    { label: '下一首', click: () => sendToRenderer('tray:action', 'next') },
    { label: '心动模式', click: () => sendToRenderer('tray:action', 'heart') },
    { type: 'separator' },
    { label: miniMode ? '退出迷你模式' : '迷你模式', click: () => { showMainWindow(); setMiniMode(!miniMode); } },
    { type: 'separator' },
    { label: '退出 Music', click: () => { isQuitting = true; app.quit(); } },
  ]);
}

function createTray() {
  if (tray) return;
  try {
    let img = nativeImage.createFromPath(path.join(APP_DIR, 'assets', 'tray.png'));
    if (img.isEmpty()) img = nativeImage.createFromPath(path.join(APP_DIR, 'assets', 'icon-64.png'));
    tray = new Tray(img);
    tray.setToolTip(APP_TITLE);
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (e) {
    tray = null;
  }
}

function updateTrayState(st) {
  if (!st || typeof st !== 'object') return;
  trayState = { playing: !!st.playing, title: String(st.title || '') };
  if (!tray) return;
  try {
    tray.setToolTip(trayState.title ? (trayState.playing ? '▶ ' : '⏸ ') + trayState.title + ' - ' + APP_TITLE : APP_TITLE);
    tray.setContextMenu(buildTrayMenu());
  } catch (e) { /* ignore */ }
}

function setMiniMode(on) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  on = !!on;
  if (on === miniMode) { sendToRenderer('win:mini-state', miniMode); return miniMode; }
  try {
    if (on) {
      miniSaved = mainWindow.getBounds();
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      miniMode = true;
      mainWindow.setResizable(true);
      mainWindow.setMinimumSize(420, 140);
      mainWindow.setBounds({ x: miniSaved.x, y: miniSaved.y, width: 500, height: 148 }, true);
      mainWindow.setResizable(false);
      mainWindow.setAlwaysOnTop(true, 'floating');
    } else {
      miniMode = false;
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setResizable(true);
      mainWindow.setMinimumSize(1080, 680);
      if (miniSaved) { mainWindow.setBounds(miniSaved); miniSaved = null; }
      else mainWindow.setSize(1380, 880, true);
    }
  } catch (e) { /* ignore */ }
  sendToRenderer('win:mini-state', miniMode);
  if (tray) { try { tray.setContextMenu(buildTrayMenu()); } catch (e) { /* ignore */ } }
  return miniMode;
}

/* ------------------------------ 封面磁盘缓存协议 ------------------------------ */
function registerCoverProtocol() {
  protocol.handle('echoimg', async (request) => {
    let target = '';
    try { target = decodeURIComponent(String(request.url || '').replace(/^echoimg:\/\/c\//i, '').split(/[?#]/)[0]); } catch (e) { /* ignore */ }
    if (!/^https?:\/\//i.test(target)) return new Response('bad request', { status: 400 });
    try {
      const hash = crypto.createHash('sha1').update(target).digest('hex');
      const dataFile = path.join(coversDir, hash + '.img');
      const metaFile = path.join(coversDir, hash + '.meta');
      if (fs.existsSync(dataFile)) {
        let mime = 'image/jpeg';
        try { mime = JSON.parse(fs.readFileSync(metaFile, 'utf8')).mime || mime; } catch (e) { /* ignore */ }
        return new Response(fs.readFileSync(dataFile), { headers: { 'Content-Type': mime, 'Cache-Control': 'max-age=604800' } });
      }
      let referer = '';
      try {
        const host = new URL(target).hostname;
        if (/qq\.com/.test(host)) referer = 'https://y.qq.com/';
        else if (/126\.net/.test(host)) referer = 'https://music.163.com/';
        else if (/kuwo\.cn/.test(host)) referer = 'https://www.kuwo.cn/';
        else if (/kugou\.com/.test(host)) referer = 'https://www.kugou.com/';
        else if (/migu\.cn|migu\.com/.test(host)) referer = 'https://music.migu.cn/';
      } catch (e) { /* ignore */ }
      const r = await fetch(target, {
        headers: Object.assign({ 'User-Agent': online.UA }, referer ? { Referer: referer } : {}),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) return Response.redirect(target, 302);
      const mime = (r.headers.get('content-type') || '').split(';')[0].trim() || 'image/jpeg';
      if (!/^image\//i.test(mime)) return Response.redirect(target, 302);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 0 && buf.length < 6 * 1024 * 1024) {
        try {
          fs.writeFileSync(dataFile, buf);
          fs.writeFileSync(metaFile, JSON.stringify({ url: target, mime, at: Date.now() }));
        } catch (e) { /* 磁盘缓存失败不影响显示 */ }
      }
      return new Response(buf, { headers: { 'Content-Type': mime, 'Cache-Control': 'max-age=604800' } });
    } catch (e) {
      try { return Response.redirect(target, 302); } catch (e2) { return new Response('', { status: 502 }); }
    }
  });
}

/* ------------------------------ 歌单导入导出 / 数据备份恢复 ------------------------------ */
function slimTrackForMeta(t) {
  return {
    key: t.key, source: t.source, id: t.id, name: t.name || '未知歌曲', artist: t.artist || '', album: t.album || '',
    duration: t.duration || 0, cover: t.cover || '', localPath: t.localPath || '',
    url: t.url || '', info: t.info || {},
  };
}

async function handleExportM3u({ name, tracks }) {
  try {
    const safe = String(name || '歌单').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '歌单';
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出 M3U 播放列表', defaultPath: path.join(app.getPath('music'), safe + '.m3u'),
      filters: [{ name: 'M3U 播放列表', extensions: ['m3u'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    const lines = ['#EXTM3U'];
    let count = 0;
    for (const t of tracks || []) {
      if (!t || !t.key) continue;
      const meta = slimTrackForMeta(t);
      if (t.reason) delete meta.reason;
      lines.push('#EXTINF:-1,' + (t.artist ? t.artist + ' - ' : '') + (t.name || '未知歌曲'));
      lines.push('#ECHO-META:' + Buffer.from(JSON.stringify(meta), 'utf8').toString('base64'));
      let loc = t.localPath || '';
      if (!loc && t.url && /^file:/i.test(t.url)) { try { loc = fileURLToPath(t.url); } catch (e) { loc = ''; } }
      if (!loc) loc = 'echo://' + encodeURIComponent(t.source || 'tx') + '/' + encodeURIComponent(t.id || '');
      lines.push(loc);
      count++;
    }
    fs.writeFileSync(res.filePath, lines.join('\r\n') + '\r\n', 'utf8');
    return { ok: true, path: res.filePath, count };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function handleImportM3u() {
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '导入 M3U 播放列表', properties: ['openFile'],
      filters: [{ name: 'M3U 播放列表', extensions: ['m3u', 'm3u8', 'txt'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
    const file = res.filePaths[0];
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const tracks = [];
    let pendingName = '';
    let pendingMeta = null;
    const pushLocal = (loc, title) => {
      let p = loc;
      if (!path.isAbsolute(p)) p = path.join(path.dirname(file), p);
      if (!fs.existsSync(p)) return;
      let nm = path.basename(p).replace(/\.[^.]+$/, ''), ar = '';
      if (title) { const i = title.indexOf(' - '); if (i > 0) { ar = title.slice(0, i).trim(); nm = title.slice(i + 3).trim(); } else nm = title.trim(); }
      const id = crypto.createHash('md5').update(p.toLowerCase()).digest('hex').slice(0, 16);
      tracks.push({
        key: 'local:' + id, source: 'local', id, name: nm || '未知歌曲', artist: ar || '未知歌手', album: '',
        duration: 0, cover: '', localPath: p, url: pathToFileURL(p).href, info: { filePath: p },
      });
    };
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF:')) {
        const idx = line.indexOf(',');
        pendingName = idx >= 0 ? line.slice(idx + 1).trim() : '';
        continue;
      }
      if (line.startsWith('#ECHO-META:')) {
        try { pendingMeta = JSON.parse(Buffer.from(line.slice(11).trim(), 'base64').toString('utf8')); } catch (e) { pendingMeta = null; }
        continue;
      }
      if (line.startsWith('#')) continue;
      if (pendingMeta && pendingMeta.key) {
        const t = pendingMeta;
        t.reason = undefined;
        if (t.source === 'local' && t.localPath && fs.existsSync(t.localPath)) t.url = pathToFileURL(t.localPath).href;
        if (!t.url && t.localPath && fs.existsSync(t.localPath)) t.url = pathToFileURL(t.localPath).href;
        tracks.push(t);
        pendingMeta = null; pendingName = '';
        continue;
      }
      if (/^[a-zA-Z]:[\\/]/.test(line) || /^\\\\/.test(line) || /^\//.test(line) || /\.(mp3|flac|wav|m4a|aac|ogg|ape|wma)$/i.test(line)) {
        pushLocal(line, pendingName);
      } else if (/^https?:\/\//i.test(line)) {
        let nm = pendingName || line.split('/').pop() || '网络音频', ar = '未知歌手';
        if (nm.includes(' - ')) { const i = nm.indexOf(' - '); ar = nm.slice(0, i).trim(); nm = nm.slice(i + 3).trim(); }
        const id = crypto.createHash('md5').update(line).digest('hex').slice(0, 16);
        tracks.push({ key: 'local:url_' + id, source: 'local', id: 'url_' + id, name: nm, artist: ar, album: '', duration: 0, cover: '', url: line, info: {} });
      }
      pendingMeta = null; pendingName = '';
    }
    return { ok: true, name: path.basename(file).replace(/\.[^.]+$/, ''), tracks };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function handleExportData() {
  try {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '备份 Music 数据', defaultPath: path.join(app.getPath('documents'), 'Music-backup-' + new Date().toISOString().slice(0, 10) + '.json'),
      filters: [{ name: 'Music 备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    const data = Object.assign({}, store.get() || {});
    const scripts = {};
    for (const rec of (data.sources || [])) {
      if ((rec.origin === 'file' || rec.origin === 'url') && rec.scriptFile) {
        try { scripts[rec.scriptFile] = fs.readFileSync(path.join(scriptsDir, rec.scriptFile)).toString('base64'); } catch (e) { /* ignore */ }
      }
    }
    const backup = { app: 'Music', format: 1, exportedAt: Date.now(), version: app.getVersion(), data, scripts };
    fs.writeFileSync(res.filePath, JSON.stringify(backup), 'utf8');
    return { ok: true, path: res.filePath, size: fs.statSync(res.filePath).size };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function handleImportData() {
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '恢复 Music 数据', properties: ['openFile'], filters: [{ name: 'Music 备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
    const backup = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    if (!backup || backup.app !== 'Music' || !backup.data || typeof backup.data !== 'object') throw new Error('这不是有效的 Music 备份文件');
    const nextData = Object.assign({}, backup.data);
    for (const [fn, b64] of Object.entries(backup.scripts || {})) {
      if (/^[A-Za-z0-9_.-]+\.js$/.test(fn)) fs.writeFileSync(path.join(scriptsDir, fn), Buffer.from(String(b64), 'base64'));
    }
    if (manager) manager.stopAll();
    store.set(nextData);
    store.flush();
    await initSources();
    applyMediaKeys();
    const d = Object.assign({}, store.get() || {});
    delete d.sources;
    return { ok: true, data: d, sources: getRecords().map(publicSource) };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function handleLyricSearch(keyword) {
  try {
    const kw = String(keyword || '').trim();
    if (!kw) throw new Error('请输入歌曲名或歌手');
    const list = await online.qqSearch(kw, 6, 1);
    const out = [];
    for (const t of list.slice(0, 5)) {
      let lyr = { lyric: '', tlyric: '' };
      try { lyr = await online.qqLyric(t.id); } catch (e) { /* ignore */ }
      out.push({ mid: t.id, source: 'tx', name: t.name, artist: t.artist, album: t.album, duration: t.duration, cover: t.cover, hasLyric: !!(lyr.lyric && lyr.lyric.trim()), lyric: lyr.lyric || '', tlyric: lyr.tlyric || '' });
    }
    if (!out.some(x => x.hasLyric)) {
      try {
        const kw2 = await online.kuwoSearch(kw, 3, 1);
        for (const t of kw2.slice(0, 2)) {
          const l = await online.kuwoLyric(t.id);
          if (l.lyric) out.push({ mid: '', source: 'kw', name: t.name, artist: t.artist, album: t.album, duration: t.duration, cover: t.cover, hasLyric: true, lyric: l.lyric, tlyric: '' });
        }
      } catch (e) { /* ignore */ }
    }
    return { ok: true, list: out };
  } catch (e) {
    return { ok: false, list: [], error: (e && e.message) || String(e) };
  }
}

/* ------------------------------ main window ------------------------------ */
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1380, height: 880, minWidth: 1080, minHeight: 680, frame: false, show: false,
    backgroundColor: '#f6f6f6', icon: ICON, title: APP_TITLE,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false },
  });
  mainWindow.loadFile(path.join(APP_DIR, 'src', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  const sendState = () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('win:state', { maximized: mainWindow.isMaximized() }); };
  mainWindow.on('maximize', sendState);
  mainWindow.on('unmaximize', sendState);
  // 最小化到托盘（可选）
  mainWindow.on('minimize', (e) => {
    if (tray && currentSettings().minimizeToTray) {
      try { e.preventDefault(); } catch (e2) { /* ignore */ }
      try { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.hide(); } catch (e2) { /* ignore */ }
    }
  });
  // 关闭到托盘继续播放（默认开启，可在设置中关闭）
  mainWindow.on('close', (e) => {
    if (isQuitting || !tray || currentSettings().closeToTray === false) return;
    e.preventDefault();
    mainWindow.hide();
    if (!global.__musicTrayTipShown) {
      global.__musicTrayTipShown = true;
      try { tray.displayBalloon({ iconType: 'info', title: 'Music 仍在后台播放', content: '窗口已最小化到系统托盘；右键托盘图标可控制播放或退出。' }); } catch (e2) { /* ignore */ }
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    closeLyricWindow();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

/* ------------------------------ IPC ------------------------------ */
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(), userData: userDataDir, coversDir, scriptsDir,
    defaultDownloadDir: path.join(app.getPath('music'), 'Music下载'), platform: process.platform, appTitle: APP_TITLE,
  }));

  ipcMain.handle('store:load', () => {
    const d = Object.assign({}, store.get() || {});
    delete d.sources;
    return d;
  });
  ipcMain.handle('store:save', (_e, data) => {
    data = data && typeof data === 'object' ? data : {};
    const prev = store.get() || {};
    const next = Object.assign({}, data);
    if (Array.isArray(prev.sources)) next.sources = prev.sources;
    if (prev.fishRemoved) next.fishRemoved = true;
    store.set(next);
    applyMediaKeys();
    return true;
  });

  ipcMain.handle('win:setMini', (_e, payload) => setMiniMode(!!(payload && payload.on)));
  ipcMain.handle('tray:state', (_e, st) => { updateTrayState(st); return true; });
  ipcMain.handle('playlist:exportM3u', (_e, payload) => handleExportM3u(payload || {}));
  ipcMain.handle('playlist:importM3u', () => handleImportM3u());
  ipcMain.handle('data:export', () => handleExportData());
  ipcMain.handle('data:import', () => handleImportData());
  ipcMain.handle('lyric:search', (_e, payload) => handleLyricSearch(payload && payload.keyword));

  ipcMain.handle('win:control', (_e, action) => {
    if (!mainWindow) return false;
    if (action === 'minimize') { if (tray && currentSettings().minimizeToTray) mainWindow.hide(); else mainWindow.minimize(); }
    else if (action === 'maximize') { mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); }
    else if (action === 'close') mainWindow.close();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('win:isMaximized', () => !!(mainWindow && mainWindow.isMaximized()));

  ipcMain.handle('dialog:pickFolder', async (_e, opts) => {
    const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'], title: (opts && opts.title) || '选择文件夹', defaultPath: opts && opts.defaultPath });
    return res.canceled ? '' : res.filePaths[0];
  });
  ipcMain.handle('dialog:pickFiles', async (_e, opts) => {
    const res = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', ...(opts && opts.multi ? ['multiSelections'] : [])], title: (opts && opts.title) || '选择文件', filters: (opts && opts.filters) || undefined });
    return res.canceled ? [] : res.filePaths;
  });
  ipcMain.handle('shell:openPath', (_e, p) => { if (p) shell.openPath(p); return true; });
  ipcMain.handle('shell:showItem', (_e, p) => { if (p) shell.showItemInFolder(p); return true; });

  ipcMain.handle('local:scan', async (_e, { folders }) => {
    const res = await localMusic.scanFolders(folders || [], coversDir, info => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('local:scan-progress', info);
    });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('local:scan-progress', { done: true });
    return res;
  });
  ipcMain.handle('local:read', async (_e, file) => localMusic.readTrack(file, coversDir));
  ipcMain.handle('local:lyric', async (_e, filePath) => {
    try {
      const base = String(filePath || '').replace(/\.[^.\\/]+$/, '');
      for (const cand of [base + '.lrc', base + '.LRC']) {
        if (fs.existsSync(cand)) {
          const buf = fs.readFileSync(cand);
          let text = buf.toString('utf8');
          if (text.includes('\uFFFD')) { try { text = new TextDecoder('gbk').decode(buf); } catch (e) { /* ignore */ } }
          return text.replace(/^\uFEFF/, '');
        }
      }
    } catch (e) { /* ignore */ }
    return '';
  });

  ipcMain.handle('sources:list', async () => {
    getRecords();
    return getRecords().map(publicSource);
  });
  ipcMain.handle('sources:importFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, { title: '导入音源脚本', properties: ['openFile'], filters: [{ name: '音源脚本', extensions: ['js'] }] });
    if (res.canceled || !res.filePaths[0]) return { cancelled: true };
    const file = res.filePaths[0];
    try {
      const code = fs.readFileSync(file, 'utf8');
      return await importSourceCode({ code, origin: 'file', filename: file });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle('sources:importUrl', async (_e, { url }) => {
    try {
      let target = String(url || '').trim();
      if (!/^https?:\/\//i.test(target)) throw new Error('订阅地址需以 http(s):// 开头');
      let text = '';
      for (let i = 0; i < 2; i++) {
        const r = await fetch(target, { headers: { 'User-Agent': online.UA, Accept: '*/*' }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
        if (!r.ok) throw new Error('拉取订阅失败，HTTP ' + r.status);
        text = await r.text();
        if (text.trim().startsWith('{')) {
          try { const j = JSON.parse(text); if (j && typeof j.url === 'string') { target = j.url; continue; } } catch (e) { /* not json */ }
        }
        break;
      }
      let fileName = '自定义音源';
      try { const bn = path.basename(new URL(target).pathname); fileName = decodeURIComponent(bn).replace(/\.[^.]+$/, '') || fileName; } catch (e) { /* ignore */ }
      return await importSourceCode({ code: text, origin: 'url', subscriptionUrl: target, filename: fileName + '.js' });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle('sources:setEnabled', async (_e, { id, enabled }) => {
    const rec = getRecords().find(r => r.id === id);
    if (!rec) return { ok: false, error: '音源不存在' };
    if (enabled) {
      rec.enabled = true;
      const ok = await loadRecord(rec);
      persist();
      return { ok, record: publicSource(rec), error: rec.error };
    }
    manager.stop(id);
    rec.enabled = false;
    rec.error = '';
    persist();
    return { ok: true, record: publicSource(rec) };
  });
  ipcMain.handle('sources:remove', async (_e, { id }) => {
    const recs = getRecords();
    const rec = recs.find(r => r.id === id);
    if (!rec || rec.origin === 'demo') return { ok: false, error: '内置示例源不可删除' };
    manager.stop(id);
    if (rec.origin !== 'builtin') { try { fs.unlinkSync(path.join(scriptsDir, rec.scriptFile)); } catch (e) { /* ignore */ } }
    if (id === 'fish_music') store.data.fishRemoved = true;
    store.data.sources = recs.filter(r => r.id !== id);
    persist();
    return { ok: true };
  });
  ipcMain.handle('sources:rename', async (_e, { id, name }) => {
    const rec = getRecords().find(r => r.id === id);
    if (!rec) return { ok: false };
    rec.name = String(name || '').trim().slice(0, 40) || rec.name;
    persist();
    return { ok: true, record: publicSource(rec) };
  });
  ipcMain.handle('sources:reload', async (_e, { id }) => {
    const rec = getRecords().find(r => r.id === id);
    if (!rec) return { ok: false, error: '音源不存在' };
    rec.enabled = true;
    const ok = await loadRecord(rec);
    persist();
    return { ok, record: publicSource(rec), error: rec.error };
  });
  ipcMain.handle('sources:search', async (_e, payload) => {
    try { return { ok: true, ...(await doSearch(payload || {})) }; } catch (e) { return { ok: false, error: (e && e.message) || String(e), list: [] }; }
  });
  ipcMain.handle('sources:resolveUrl', async (_e, payload) => {
    try { return { ok: true, ...(await resolvePlayUrl(payload || {})) }; } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('sources:lyric', async (_e, payload) => {
    try { return { ok: true, ...(await fetchLyric(payload || {})) }; } catch (e) { return { ok: false, lyric: '', tlyric: '', error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('recommend:chart', async (_e, payload) => {
    try { return { ok: true, list: await fetchChart(payload || {}) }; } catch (e) { return { ok: false, list: [], error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('recommend:realtime', async (_e, payload) => {
    try { return { ok: true, ...(await fetchRealtime(payload && payload.limit)) }; } catch (e) { return { ok: false, list: [], keywords: [], error: (e && e.message) || String(e) }; }
  });

  ipcMain.handle('download:start', async (_e, { url, destDir, fileName }) => {
    const dir = destDir || (store.data.settings && store.data.settings.downloadDir) || path.join(app.getPath('music'), 'Music下载');
    try {
      const res = await downloadFile(url, dir, fileName || ('echo_' + Date.now() + '.mp3'), (received, total) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('download:progress', { received, total });
      });
      return { ok: true, ...res };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  });

  ipcMain.handle('lyricwin:toggle', (_e, { enabled, payload }) => setLyricWindow(!!enabled, payload));
  ipcMain.handle('lyricwin:update', (_e, payload) => {
    lastLyricPayload = payload || {};
    if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.webContents.send('lyric:data', lastLyricPayload);
    return true;
  });
}

/* ------------------------------ bootstrap ------------------------------ */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    userDataDir = app.getPath('userData');
    coversDir = path.join(userDataDir, 'covers');
    scriptsDir = path.join(userDataDir, 'sources');
    // 从旧品牌「回声音乐」迁移用户数据（歌单/喜欢/设置/自定义源脚本）
    try {
      if (!fs.existsSync(path.join(userDataDir, 'store.json'))) {
        const appData = app.getPath('appData');
        for (const oldDir of [path.join(appData, '回声音乐'), path.join(appData, 'echo-music')]) {
          if (oldDir !== userDataDir && fs.existsSync(path.join(oldDir, 'store.json'))) {
            fs.mkdirSync(userDataDir, { recursive: true });
            fs.cpSync(oldDir, userDataDir, { recursive: true });
            break;
          }
        }
      }
    } catch (e) { /* 迁移失败不影响启动 */ }
    fs.mkdirSync(coversDir, { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });
    registerCoverProtocol();
    // 清理过期的封面缓存（超过 45 天）
    try {
      const cutoff = Date.now() - 45 * 24 * 3600 * 1000;
      for (const fn of fs.readdirSync(coversDir)) {
        if (!/\.(img|meta)$/.test(fn)) continue;
        const fp = path.join(coversDir, fn);
        try { if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    store = new JsonStore(path.join(userDataDir, 'store.json'));

    manager = new SourceManager({
      onEvent: (type, data) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('source:event', { type, data }); },
    });
    await initSources();

    try {
      session.defaultSession.webRequest.onBeforeSendHeaders((details, cb) => {
        const h = details.requestHeaders;
        try {
          if (/^https?:/.test(details.url) && !h.Referer && !h.referer) {
            const host = new URL(details.url).hostname;
            if (/music\.126\.net|music\.163\.com/.test(host)) h.Referer = 'https://music.163.com/';
            else if (/kuwo\.cn/.test(host)) h.Referer = 'http://www.kuwo.cn/';
            else if (/kugou\.com/.test(host)) h.Referer = 'https://www.kugou.com/';
            else if (/qq\.com/.test(host)) h.Referer = 'https://y.qq.com/';
            else if (/migu\.cn|migu\.com/.test(host)) h.Referer = 'https://music.migu.cn/';
          }
        } catch (e) { /* ignore */ }
        cb({ requestHeaders: h });
      });
    } catch (e) { /* ignore */ }

    registerIpc();
    createMainWindow();
    createTray();
    applyMediaKeys();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (store) store.flush();
    if (manager) manager.stopAll();
    try { globalShortcut.unregisterAll(); } catch (e) { /* ignore */ }
    if (tray) { try { tray.destroy(); } catch (e) { /* ignore */ } tray = null; }
  });

  app.on('window-all-closed', () => {
    // 启用「关闭到托盘」时，窗口关闭后继续在托盘运行
    if (tray && currentSettings().closeToTray !== false) return;
    app.quit();
  });
}
