const { app, BrowserWindow, ipcMain, dialog, shell, session, screen, Tray, Menu, nativeImage, globalShortcut, protocol, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pathToFileURL, fileURLToPath } = require('url');

const { JsonStore } = require('./src/main/store');
const localMusic = require('./src/main/localMusic');
const { SourceManager, parseScriptMeta } = require('./src/main/sourceRuntime');
const online = require('./src/main/online');
const { createSessionCodec } = require('./src/main/session-codec');
const { createAudioCache, cacheKeyFor } = require('./src/main/audio-cache');
const { createLogger, createDiagnostics } = require('./src/main/logger');
const loudness = require('./src/renderer/js/loudness.js');

const APP_DIR = __dirname;
const PRELOAD = path.join(APP_DIR, 'preload.js');
const ICON = path.join(APP_DIR, 'assets', 'icon.ico');
const DEMO_SCRIPT = path.join(APP_DIR, 'assets', 'sources', 'demo-source.js');
const BUILTIN_DIR = path.join(APP_DIR, 'assets', 'sources');

/* 默认禁用的内置音源：三音源融合内嵌的 HelloWorld 后端会返回 TTS 警告音频，不再参与解析 */
const DISABLED_BUILTIN_SOURCE_IDS = new Set(['sanyuan_v999']);

/* 内置音源清单：随应用打包，自动登记并默认启用；每个脚本在独立 vm 上下文中运行，互不冲突。
 * 数组顺序即默认回退顺序：前一个源解析失败时，会立刻尝试后一个源。 */
const BUILTIN_SOURCE_DEFS = [
  {
    id: 'fish_music', name: 'fish_music', description: '落雪音乐（LX Music）全五源聚合音源：酷我 / 网易云 / 酷狗 / QQ音乐 / 咪咕，解析播放链接并支持无损音质。',
    version: '1.10.0', author: '大鱼吃小鱼', homepage: 'https://m-api.ceseet.me/',
    scriptFile: 'fish_music.js', subscriptionUrl: 'https://m-api.ceseet.me/script',
  },
  { id: 'sanyuan_v999', name: '三音源融合', description: '墨澜 / HelloWorld / 星海 融合音源：平台级路由、静默降级，支持 QQ / 网易云 / 酷狗 / 酷我 / 咪咕 / 汽水。', version: '9.9.9', author: '三源融合', homepage: '', scriptFile: 'sanyuan_v999.js' },
  { id: 'molan_v240', name: '墨澜聚合音源', description: '全平台支持 flac，QQ / 网易云 / 酷我 / 酷狗 / 咪咕支持母带，含汽水音乐。', version: '2.4.0', author: '白姬9527', homepage: 'https://github.com/baiji6/molanyinyueyuan', scriptFile: 'molan_v240.js' },
  { id: 'xinghai_v3223', name: '星海音乐源', description: 'GDAPI | 聚合 | 全平台支持 24bit FLAC。', version: 'v3.2.23', author: '万去了了 / 科学大魔王', homepage: 'https://zddyr.top/', scriptFile: 'xinghai_v3223.js' },
  { id: 'huibi_agg', name: '回避聚合', description: '融合多源，全平台母带/全景声，智能缓存 + 并发/顺序回退，支持酷我代理解密。', version: '0.0.1', author: '回避', homepage: '', scriptFile: 'huibi_agg.js' },
  { id: 'jiexiang_v230', name: '杰翔聚合音源', description: '全平台支持 flac，网易云 / QQ / 酷我 / 酷狗支持母带。', version: '2.3.0', author: '杰翔', homepage: 'https://github.com/haonanren118/jiexiang-Music-Source', scriptFile: 'jiexiang_v230.js' },
  { id: 'xingchen_v110', name: '星尘音乐源', description: '全平台多源音源，多接口竞速、校验、缓存、打分。', version: '1.1.0', author: '', homepage: '', scriptFile: 'xingchen_v110.js' },
  { id: 'qixian_dev112', name: '栖弦Dev1.1.2蛊', description: '全平台多源音源。', version: '1.1.2', author: '', homepage: '', scriptFile: 'qixian_dev112.js' },
  { id: 'yezi_qingming', name: '椰子音源 春·清明', description: '聚合五平台与 MF 转 LX 上游的自定义音源（春·清明版）。', version: '春·清明', author: '椰椰', homepage: 'https://github.com/Miao-moe/Coconut-Music-Source', scriptFile: 'yezi_qingming.js' },
  { id: 'kulao_v310', name: '裤佬SVIP音源(二改整合版)', description: '基于安妮独家音源 v4 + 星海音乐源重构，支持搜索 / 播放 / 歌词 / 封面。', version: 'v3.1.0', author: '裤佬 | 安妮 | 星海 | 墨澜', homepage: 'https://Jsnzkpg.github.io', scriptFile: 'kulao_v310.js' },
  { id: 'dujia_v9', name: '独家音源', description: '全平台（酷我 / 酷狗 / QQ / 网易云 / 咪咕 / 本地）播放链接解析。', version: '9', author: 'w', homepage: '', scriptFile: 'dujia_v9.js' },
  { id: 'anni_v7', name: '安妮独家音源 v7 洛雪版', description: '安妮独家音源 V7 洛雪兼容版（修复 QQ 音乐取链）。', version: '7.0.1', author: '电狗 / 移植：风宝', homepage: '', scriptFile: 'anni_v7.js' },
  { id: 'hyw_music', name: 'HYWmusic_公益版', description: '公益版音源，支持酷我 / QQ / 网易云 / 咪咕 / 汽水 / 哔哩 / 油管 / 酷狗。', version: 'v1.3.0', author: 'Ryn', homepage: 'https://github.com/Macrohard0001/HYWmusic_source', scriptFile: 'hyw_music.js' },
  { id: 'hw_midautumn', name: 'HelloWorld音源(中秋快乐)', description: 'HelloWorld 音源（中秋快乐版），支持酷我 / 酷狗 / QQ / 网易云 / 咪咕。', version: '260925', author: 'hello world', homepage: '', scriptFile: 'hw_midautumn.js' },
];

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
let audioCacheDir = '';
let audioCache = null;
let logger = null;
let activeAudioLease = ''; // 当前播放曲目的音频缓存租约键
let scriptsDir = '';
let manager = null;
let lastLyricPayload = {};
const urlCache = new Map(); // 播放链接解析缓存：key -> { url, sourceId, sourceName, at }
const RESOLVE_TTL = 20 * 60 * 1000;
const RESOLVE_ATTEMPT_TIMEOUT = 9000;   // 单个音源解析超时
const RESOLVE_TOTAL_BUDGET = 30000;     // 一次换源链的总等待预算，避免所有源都卡住时无限等待
const SEARCH_SOURCE_TIMEOUT = 8000;     // 单个音源搜索超时

function sourceScriptDir() { return scriptsDir; }
function persist() { if (store) store.flush(); }

function normalizeAssetUrl(u) {
  if (typeof u !== 'string' || !u) return u;
  if (u.startsWith('assets/')) return pathToFileURL(path.join(APP_DIR, u)).href;
  return u;
}

/* ------------------------------ sources ------------------------------ */
function builtinRecord(def) {
  return Object.assign({
    description: '', version: '', author: '', homepage: '', origin: 'builtin',
    enabled: !DISABLED_BUILTIN_SOURCE_IDS.has(def.id),
    addedAt: Date.now(), platforms: {}, error: '',
  }, def);
}

function defaultSources() {
  return [
    {
      id: 'demo', name: '内置示例音源', description: '应用自带的离线示例音源（4 首原创演示曲目），遵循 LX Music 自定义源接口，可用于体验搜索、播放、歌词与下载流程。',
      version: '1.0.0', author: 'Music', homepage: '', origin: 'demo', enabled: true,
      scriptFile: 'demo-source.js', addedAt: Date.now(), platforms: {}, error: '',
    },
  ].concat(BUILTIN_SOURCE_DEFS.map(builtinRecord));
}

function readSourceCode(rec) {
  if (rec.origin === 'demo') return fs.readFileSync(DEMO_SCRIPT, 'utf8');
  if (rec.origin === 'builtin') return fs.readFileSync(path.join(BUILTIN_DIR, rec.scriptFile), 'utf8');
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
  const removed = store.data.builtinRemoved || (store.data.builtinRemoved = {});
  if (store.data.fishRemoved) removed.fish_music = true;
  for (const def of BUILTIN_SOURCE_DEFS) {
    if (removed[def.id]) continue;
    const existing = store.data.sources.find(r => r.id === def.id);
    if (!existing) {
      store.data.sources.push(builtinRecord(def));
    } else if (existing.origin === 'builtin') {
      // 保留用户的启停/重命名状态，元数据与脚本文件名随版本更新
      existing.scriptFile = def.scriptFile;
      existing.description = def.description;
      existing.version = def.version;
      existing.author = def.author;
      existing.homepage = def.homepage;
      if (DISABLED_BUILTIN_SOURCE_IDS.has(def.id)) existing.enabled = false;
    }
  }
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
  const pending = [];
  for (const rec of recs) {
    if (!rec.enabled) { rec.platforms = {}; continue; }
    if (rec.origin !== 'demo' && rec.origin !== 'builtin' && !fs.existsSync(path.join(scriptsDir, rec.scriptFile))) { rec.enabled = false; rec.error = '源脚本文件缺失'; continue; }
    pending.push(loadRecord(rec));
  }
  // 各音源运行在独立 vm 上下文，并行初始化：启动耗时只取决于最慢的一个源，而不是逐个串行累加
  await Promise.all(pending);
  persist();
}

function enabledSourceCandidates(platform, action) {
  const out = [];
  for (const rec of getRecords()) {
    if (!rec.enabled) continue;
    const p = rec.platforms && rec.platforms[platform];
    if (!p) continue;
    if (action && Array.isArray(p.actions) && !p.actions.includes(action)) continue;
    if (!manager.has(rec.id)) continue;
    out.push(rec);
  }
  return out;
}

function firstEnabledSource(platform, action) {
  return enabledSourceCandidates(platform, action)[0] || null;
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

async function doSearch({ platform, keyword, limit, page, excludeKeys, preferSourceId }) {
  keyword = String(keyword || '').trim();
  if (!keyword && platform !== 'demo') return { list: [], mode: 'empty' };
  limit = Math.max(1, Math.min(50, Number(limit) || 30));
  page = Math.max(1, Number(page) || 1);
  const excludeSet = new Set(Array.isArray(excludeKeys) ? excludeKeys.slice(0, 2000).map(String) : []);
  // 按启用顺序尝试所有支持搜索的音源：某个源报错或无新结果时立刻换下一个；翻页时优先沿用上一页的音源
  let candidates = enabledSourceCandidates(platform, 'search');
  if (preferSourceId) {
    candidates = candidates.filter(s => s.id === preferSourceId).concat(candidates.filter(s => s.id !== preferSourceId));
  }
  let lastErr = null, hadOk = false, lastId = '', lastName = '';
  for (const src of candidates) {
    lastId = src.id; lastName = src.name;
    try {
      const res = await manager.invoke(src.id, { source: platform, action: 'search', info: { text: keyword, keyword, page, limit } }, SEARCH_SOURCE_TIMEOUT);
      const rawList = Array.isArray(res) ? res : (res && Array.isArray(res.list) ? res.list : []);
      const all = rawList.map(it => normalizeSearchItem(it, platform)).filter(Boolean);
      const list = all.filter(t => !excludeSet.has(t.key));
      const total = res && typeof res.total === 'number' ? res.total : 0;
      const isEnd = !!(res && res.isEnd);
      const hasMore = total > 0 ? page * limit < total : (!isEnd && rawList.length >= Math.min(limit, 20));
      hadOk = true;
      if (list.length) return { list, mode: 'source', sourceId: src.id, sourceName: src.name, page, hasMore, total: total || undefined };
    } catch (e) { lastErr = e; }
  }
  const builtinSearch = { wy: online.neteaseSearch, kw: online.kuwoSearch, tx: online.qqSearch, kg: online.kugouSearch, mg: online.miguSearch };
  if (builtinSearch[platform]) {
    const callBuiltin = (p, kw) => (p === 'wy' ? builtinSearch.wy(kw, limit, (page - 1) * limit) : builtinSearch[p](kw, limit, page));
    let firstErr = null, list = [];
    try { list = await callBuiltin(platform, keyword); } catch (e) { firstErr = e; }
    const fresh = list.filter(t => t && t.key && !excludeSet.has(t.key));
    if (fresh.length) return { list: fresh, mode: 'online', page, hasMore: true };
    if (page > 1) {
      if (firstErr) throw firstErr;
      return { list: [], mode: 'online', page, hasMore: false };
    }
    // 当前平台无结果或接口受限时，自动回退其他内置平台，避免搜常见歌名直接空结果
    for (const p of ['kw', 'tx', 'kg', 'mg', 'wy']) {
      if (p === platform) continue;
      try {
        const alt = await callBuiltin(p, keyword);
        const altFresh = alt.filter(t => t && t.key && !excludeSet.has(t.key));
        if (altFresh.length) return { list: altFresh, mode: 'online', fallback: p, page, hasMore: true };
      } catch (e) { /* 尝试下一个平台 */ }
    }
    if (firstErr) throw firstErr;
    return { list: [], mode: 'online', page, hasMore: false };
  }
  if (hadOk) return { list: [], mode: 'source', sourceId: lastId, sourceName: lastName, page, hasMore: false };
  if (candidates.length) throw new Error('所有可用音源搜索均失败：' + ((lastErr && lastErr.message) || '未知错误'));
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

function resolveAudioCacheKey(platform, info, quality) {
  return cacheKeyFor(platform, info || {}, quality || '320k');
}
function audioCacheAllowed(platform) {
  return !!audioCache && platform !== 'local' && platform !== 'demo';
}
function isCacheableAudioUrl(url) {
  const s = String(url || '');
  if (!/^https?:\/\//i.test(s)) return false;
  return !/\.(m3u8|m3u)(\?|#|$)/i.test(s);
}
function pruneAudioCache() {
  if (!audioCache) return null;
  const limit = readCacheLimitMB();
  if (limit <= 0) return null;
  try { return audioCache.prune(limit * 1024 * 1024); } catch (e) { return null; }
}
// 读取音频文件的 ReplayGain 元数据（用于响度归一化；失败返回 null）
async function readGainFromFile(file) {
  try {
    const mm = require('music-metadata');
    const res = await mm.parseFile(file, { duration: false, skipCovers: true });
    return loudness.parseGainMetadata(res.common || {}, res.native || null);
  } catch (e) { return null; }
}
// 播放中的缓存文件持有租约，避免在预加载触发淘汰时被删除
function noteAudioLease(audioKey) {
  if (!audioCache || !audioKey) return;
  if (activeAudioLease === audioKey) return;
  if (activeAudioLease) audioCache.release(activeAudioLease);
  audioCache.acquire(audioKey);
  activeAudioLease = audioKey;
}
function dropAudioLease(audioKey) {
  if (audioCache && audioKey) audioCache.release(audioKey);
  if (activeAudioLease === audioKey) activeAudioLease = '';
}
// 解析出远端链接后在后台缓存音频文件，已缓存/并发下载由 audio-cache 内部去重
function cacheAudioInBackground(platform, info, quality, url, sourceId, sourceName) {
  if (!audioCacheAllowed(platform) || !isCacheableAudioUrl(url)) return;
  const key = resolveAudioCacheKey(platform, info, quality);
  audioCache.download(url, key, {
    platform: platform, quality: quality || '320k', sourceId: sourceId || '', sourceName: sourceName || '',
  }).then(async dl => {
    try {
      const gain = await readGainFromFile(dl && dl.path);
      if (gain) audioCache.updateMeta(key, { gain });
    } catch (e) { /* 元数据解析失败不影响缓存 */ }
    const pruned = pruneAudioCache();
    if (pruned && pruned.removed > 0 && logger) {
      logger.info('audio.cache.pruned', { removed: pruned.removed, freedBytes: pruned.freedBytes, pinned: pruned.pinned || 0 });
    }
  }).catch(err => {
    if (logger) logger.warn('audio.cache.download.failed', { platform, quality: quality || '320k', url, reason: (err && err.message) || String(err) });
  });
}

async function resolvePlayUrl({ platform, info, quality, exclude }) {
  const cacheKey = resolveCacheKey(platform, info, quality);
  const excluded = new Set(Array.isArray(exclude) ? exclude : []);
  // 音频磁盘缓存优先：命中后直接返回本地文件，切歌/重播无需联网
  if (audioCacheAllowed(platform)) {
    const audioKey = resolveAudioCacheKey(platform, info, quality);
    const local = audioCache.get(audioKey);
    if (local) {
      const meta = local.meta || {};
      const sid = meta.sourceId || '';
      if (!sid || !excluded.has(sid)) {
        noteAudioLease(audioKey);
        return { url: local.fileUrl, sourceId: sid, sourceName: meta.sourceName || '', cached: true, audioCached: true, gain: meta.gain || null };
      }
      // 该音源的缓存文件播放失败：释放租约、删除后重新解析其他音源
      dropAudioLease(audioKey);
      audioCache.remove(audioKey);
    }
  }
  // 再查内存中的地址缓存：已解析过的曲目直接命中，避免切歌/重播时重复等待音源解析
  const hit = urlCache.get(cacheKey);
  if (hit && Date.now() - hit.at < RESOLVE_TTL) {
    if (!excluded.has(hit.sourceId)) return { url: hit.url, sourceId: hit.sourceId, sourceName: hit.sourceName, cached: true };
    urlCache.delete(cacheKey); // 调用方告知该源播放失败：立刻让这条缓存失效，继续找其他源
  }
  // 逐个源尝试（短路返回）：某个源解析失败/超时/返回空链接时，立刻尝试下一个源
  const candidates = enabledSourceCandidates(platform, 'musicUrl').filter(r => !excluded.has(r.id));
  if (!candidates.length) {
    if (excluded.size) throw new Error('已尝试所有可用音源，均无法播放该歌曲');
    if (platform === 'local' || platform === 'demo') throw new Error('未找到可用的播放源');
    throw new Error('没有已启用的自定义源支持解析该平台链接，请到「自定义源」导入并启用对应音源');
  }
  const startedAt = Date.now();
  const failures = [];
  for (const rec of candidates) {
    const remaining = RESOLVE_TOTAL_BUDGET - (Date.now() - startedAt);
    if (remaining < 1200) { failures.push(rec.name + '：总等待超时'); break; }
    try {
      const res = await manager.invoke(rec.id, {
        source: platform, action: 'musicUrl', info: { type: quality || '128k', quality: quality || '128k', musicInfo: info },
      }, Math.min(RESOLVE_ATTEMPT_TIMEOUT, remaining));
      let url = typeof res === 'string' ? res : (res && (res.url || res.musicUrl || res.data)) || '';
      if (!url || typeof url !== 'string') throw new Error('没有返回可用的播放链接');
      url = normalizeAssetUrl(url.trim());
      urlCache.set(cacheKey, { url, sourceId: rec.id, sourceName: rec.name, at: Date.now() });
      pruneUrlCache();
      cacheAudioInBackground(platform, info, quality, url, rec.id, rec.name);
      if (logger) logger.info('source.resolve.ok', { platform, quality: quality || '320k', sourceId: rec.id, tried: failures.length, url });
      return { url, sourceId: rec.id, sourceName: rec.name, tried: failures.length };
    } catch (e) {
      failures.push(rec.name + '：' + ((e && e.message) ? e.message : String(e)));
      if (logger) logger.warn('source.attempt.failed', { platform, sourceId: rec.id, error: (e && e.message) || String(e) });
    }
  }
  const detail = failures.slice(0, 4).join('；') + (failures.length > 4 ? '…' : '');
  const errMsg = '所有可用音源解析失败（共尝试 ' + failures.length + ' 个）：' + detail;
  if (logger) logger.error('source.resolve.failed', { platform, quality: quality || '320k', tried: failures.length, error: errMsg });
  throw new Error(errMsg);
}

// 预加载：解析并下载音频到本地缓存，返回可直接播放的本地文件地址
async function prefetchAudio({ platform, info, quality, exclude }) {
  if (!audioCache) return { ok: false, cached: false, error: '音频缓存不可用' };
  if (platform === 'local' || platform === 'demo') return { ok: false, cached: false, error: '该音源无需预加载' };
  const excluded = new Set(Array.isArray(exclude) ? exclude : []);
  const key = resolveAudioCacheKey(platform, info, quality);
  const local = audioCache.get(key);
  if (local) {
    const meta = local.meta || {};
    const sid = meta.sourceId || '';
    if (!sid || !excluded.has(sid)) {
      return { ok: true, cached: true, audioCached: true, url: local.fileUrl, sourceId: sid, sourceName: meta.sourceName || '', bytes: local.size, gain: meta.gain || null };
    }
    dropAudioLease(key);
    audioCache.remove(key);
  }
  let res = null;
  try { res = await resolvePlayUrl({ platform, info, quality, exclude }); }
  catch (e) { return { ok: false, cached: false, error: (e && e.message) || String(e) }; }
  if (!res || !res.url) return { ok: false, cached: false, error: '无法获取播放链接' };
  if (res.audioCached) return Object.assign({ ok: true, cached: true }, res);
  const sid = res.sourceId || '', sname = res.sourceName || '';
  if (!isCacheableAudioUrl(res.url)) {
    return { ok: true, cached: false, url: res.url, sourceId: sid, sourceName: sname };
  }
  try {
    const dl = await audioCache.download(res.url, key, {
      platform: platform, quality: quality || '320k', sourceId: sid, sourceName: sname,
    });
    let gain = null;
    try {
      gain = await readGainFromFile(dl.path);
      if (gain) audioCache.updateMeta(key, { gain });
    } catch (e2) { /* ignore */ }
    const pruned = pruneAudioCache();
    if (pruned && pruned.removed > 0 && logger) {
      logger.info('audio.cache.pruned', { removed: pruned.removed, freedBytes: pruned.freedBytes, pinned: pruned.pinned || 0 });
    }
    return { ok: true, cached: false, audioCached: true, url: dl.fileUrl, sourceId: sid, sourceName: sname, bytes: dl.bytes, gain };
  } catch (e) {
    if (logger) logger.warn('audio.cache.download.failed', { platform, quality: quality || '320k', url: res.url, reason: (e && e.message) || String(e), viaPrefetch: true });
    return { ok: true, cached: false, url: res.url, sourceId: sid, sourceName: sname, cacheError: (e && e.message) || String(e) };
  }
}

async function fetchLyric({ platform, info }) {
  // 按启用顺序尝试支持歌词的音源，失败或返回空歌词则换下一个
  for (const src of enabledSourceCandidates(platform, 'lyric')) {
    try {
      const res = await manager.invoke(src.id, { source: platform, action: 'lyric', info: { musicInfo: info || {} } }, SEARCH_SOURCE_TIMEOUT);
      if (typeof res === 'string' && res.trim()) return { lyric: res, tlyric: '', romalrc: '', yrc: '', ytlrc: '', yrlrc: '', sourceId: src.id };
      if (res && typeof res === 'object') {
        const lyric = res.lyric || res.lrc || '';
        if (lyric && String(lyric).trim()) {
          return {
            lyric, tlyric: res.tlyric || '',
            romalrc: res.romalrc || res.rlyric || res.roma || '',
            yrc: res.yrc || '', ytlrc: res.ytlrc || '', yrlrc: res.yrlrc || '',
            sourceId: src.id,
          };
        }
      }
    } catch (e) { /* 尝试下一个音源 */ }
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
  limit = Math.max(6, Math.min(200, Number(limit) || 24));
  const per = Math.max(16, Math.min(40, Math.ceil(limit / 4) + 10));
  const [tx, kw, kg, wy, hot] = await Promise.all([
    online.qqTopList(4, per).catch(() => []),
    online.kuwoBang(93, per).catch(() => []),
    online.kugouRank(6666, per).catch(() => []),
    online.neteaseTopList(3778678, per).catch(() => []),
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
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true },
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
function syncMainWindowThrottle() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const hidden = !mainWindow.isVisible() || mainWindow.isMinimized();
  // 后台播放且开启桌面歌词时需要保持高频刷新歌词进度；其余后台场景交给 Chromium 节流以降低 CPU/内存占用
  const keepSmooth = hidden && trayState.playing && !!currentSettings().desktopLyric;
  try { mainWindow.webContents.setBackgroundThrottling(!keepSmooth); } catch (e) { /* ignore */ }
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
  syncMainWindowThrottle();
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
        return new Response(fs.readFileSync(dataFile), { headers: { 'Content-Type': mime, 'Cache-Control': 'max-age=604800', 'Access-Control-Allow-Origin': '*' } });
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
      return new Response(buf, { headers: { 'Content-Type': mime, 'Cache-Control': 'max-age=604800', 'Access-Control-Allow-Origin': '*' } });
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

function buildDiagnosticsBundle() {
  const recs = getRecords();
  const sources = recs.map(rec => ({
    id: rec.id, name: rec.name, enabled: !!rec.enabled,
    loaded: !!(manager && manager.has(rec.id)),
    platforms: Object.keys(rec.platforms || {}),
    error: rec.error || '',
  }));
  let cache = null;
  try {
    const st = audioCache ? audioCache.stats() : null;
    if (st) cache = { count: st.count, bytes: st.bytes, dirName: path.basename(st.dir), limitMB: readCacheLimitMB() };
  } catch (e) { /* ignore */ }
  return createDiagnostics({
    version: app.getVersion(), platform: process.platform, arch: process.arch, versions: process.versions,
    sources,
    recentErrors: logger ? logger.getRecentErrors(30) : [],
    cache,
    settings: currentSettings(),
    logTail: logger ? logger.getLogTail(80) : [],
  });
}

async function handleExportDiagnostics() {
  try {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出诊断包',
      defaultPath: path.join(app.getPath('documents'), 'echo-diagnostics-' + stamp + '.json'),
      filters: [{ name: 'EchoMusic 诊断包', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    const bundle = buildDiagnosticsBundle();
    fs.writeFileSync(res.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    const size = fs.statSync(res.filePath).size;
    if (logger) logger.info('diagnostics.exported', { size, file: path.basename(res.filePath) });
    return { ok: true, path: res.filePath, size };
  } catch (e) {
    if (logger) logger.error('diagnostics.export.failed', { error: (e && e.message) || String(e) });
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
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: true },
  });
  mainWindow.loadFile(path.join(APP_DIR, 'src', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('show', syncMainWindowThrottle);
  mainWindow.on('hide', syncMainWindowThrottle);
  mainWindow.on('minimize', syncMainWindowThrottle);
  mainWindow.on('restore', syncMainWindowThrottle);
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

/* ------------------------------ 网易云账号（weapi + 会话存储） ------------------------------ */
const WY_PRESET_KEY = '0CoJUm6Qyw8W8jud';
const WY_IV = '0102030405060708';
const WY_PUBKEY = '010001';
const WY_MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const WY_BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const WY_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function wyAesEncrypt(text, key) {
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(WY_IV, 'utf8'));
  return Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]).toString('base64');
}
function wyModPow(base, exp, mod) {
  let result = BigInt(1);
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}
function wyRsaEncrypt(secKey) {
  const rev = Buffer.from(secKey, 'utf8').reverse().toString('hex');
  const out = wyModPow(BigInt('0x' + rev), BigInt('0x' + WY_PUBKEY), BigInt('0x' + WY_MODULUS)).toString(16);
  return out.padStart(256, '0');
}
async function wyWeapiRequest(path, data, cookie) {
  const json = JSON.stringify(data || {});
  let secKey = '';
  for (let i = 0; i < 16; i++) secKey += WY_BASE62[Math.floor(Math.random() * 62)];
  const params = wyAesEncrypt(wyAesEncrypt(json, WY_PRESET_KEY), secKey);
  const body = new URLSearchParams({ params: params, encSecKey: wyRsaEncrypt(secKey) }).toString();
  const res = await fetch('https://music.163.com/weapi/' + String(path || '').replace(/^\/+/, ''), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': WY_UA,
      'Referer': 'https://music.163.com/',
      'Origin': 'https://music.163.com',
      'Cookie': cookie || 'os=pc',
    },
    body: body,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let setCookie = [];
  try {
    if (typeof res.headers.getSetCookie === 'function') setCookie = res.headers.getSetCookie();
    else {
      const sc = res.headers.get('set-cookie');
      if (sc) setCookie = [sc];
    }
  } catch (e) { /* ignore */ }
  return { ok: true, status: res.status, text: text, setCookie: setCookie };
}
function wySessionFile() { return path.join(userDataDir, 'netease-session.json'); }
let wySessionCodecInstance = null;
function wySessionCodec() {
  if (!wySessionCodecInstance) {
    wySessionCodecInstance = createSessionCodec({
      isEncryptionAvailable: () => {
        try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); } catch (e) { return false; }
      },
      encryptString: s => safeStorage.encryptString(s),
      decryptString: b => safeStorage.decryptString(b),
    });
  }
  return wySessionCodecInstance;
}
function writeWySessionFile(payload) {
  const file = wySessionFile();
  fs.writeFileSync(file, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  try { if (process.platform !== 'win32') fs.chmodSync(file, 0o600); } catch (e) { /* ignore */ }
}
function wySessionGet() {
  try {
    const file = wySessionFile();
    if (!fs.existsSync(file)) return null;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { raw = null; }
    const codec = wySessionCodec();
    const decoded = codec.decode(raw);
    if (!decoded || !decoded.data) return null;
    // 旧版明文数据：系统密钥存储可用时立刻迁移为加密持久化
    if (decoded.needsMigration && codec.isEncryptionAvailable()) {
      try { writeWySessionFile(codec.encode(decoded.data)); } catch (e2) { /* 迁移失败不影响本次读取 */ }
    }
    return decoded.data;
  } catch (e) { return null; }
}
function wySessionSet(data) {
  try {
    const obj = (data && typeof data === 'object') ? data : {};
    writeWySessionFile(wySessionCodec().encode(obj));
    return { ok: true };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}
function wySessionClear() {
  try { const file = wySessionFile(); if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e) { /* ignore */ }
  return { ok: true };
}

/* ------------------------------ 更新检查 与 音源健康检测 ------------------------------ */
const UPDATE_REPO = 'DaWei9421/EchoMusic';
const RELEASE_PAGE_URL = `https://github.com/${UPDATE_REPO}/releases/latest`;
const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const RELEASES_ATOM_URL = `https://github.com/${UPDATE_REPO}/releases.atom`;
const HEALTH_PLATFORM_NAMES = { wy: '网易云', kw: '酷我', tx: 'QQ音乐', kg: '酷狗', mg: '咪咕' };
const HEALTH_PLATFORMS = ['kw', 'tx', 'kg', 'mg', 'wy'];

function parseVersion(v) {
  return String(v || '').replace(/^v/i, '').split(/[.\-+]/).map(x => parseInt(x, 10) || 0);
}
function compareVersion(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
async function fetchJsonWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 10000);
  try {
    const resp = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EchoMusic' },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error('GitHub 返回 HTTP ' + resp.status);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}
async function fetchTextWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 12000);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'EchoMusic', Accept: 'application/atom+xml,text/html;q=0.9,*/*;q=0.8' },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error('GitHub 返回 HTTP ' + resp.status);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}
function decodeHtmlText(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}
function parseLatestAtomRelease(xml) {
  const entry = (/<entry>([\s\S]*?)<\/entry>/i.exec(String(xml || '')) || [])[1];
  if (!entry) return null;
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry) || [])[1] || '';
  const link = (/<link[^>]*href="([^"]+)"/i.exec(entry) || [])[1] || '';
  const updated = (/<updated>([\s\S]*?)<\/updated>/i.exec(entry) || [])[1] || '';
  const content = (/<content[^>]*>([\s\S]*?)<\/content>/i.exec(entry) || [])[1] || '';
  const notes = decodeHtmlText(content)
    .replace(/<\/(p|li|h\d)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  return { tag: decodeHtmlText(title).trim(), link: decodeHtmlText(link).trim(), updated: updated.trim(), notes };
}
async function checkAppUpdateViaAtom(current) {
  const xml = await fetchTextWithTimeout(RELEASES_ATOM_URL, 12000);
  const atom = parseLatestAtomRelease(xml);
  if (!atom || !atom.tag) throw new Error('无法解析 GitHub Releases 信息');
  const latest = atom.tag.replace(/^v/i, '') || current;
  const tag = atom.tag.startsWith('v') ? atom.tag : `v${latest}`;
  const assetName = process.platform === 'win32' ? `Music-Setup-${latest}.exe` : `Music-v${latest}-android.apk`;
  const fallbackHtml = `https://github.com/${UPDATE_REPO}/releases/tag/${tag}`;
  return {
    ok: true,
    current,
    latest,
    hasUpdate: compareVersion(latest, current) > 0,
    htmlUrl: atom.link || fallbackHtml,
    downloadUrl: `https://github.com/${UPDATE_REPO}/releases/download/${tag}/${assetName}`,
    assetName,
    notes: String(atom.notes || '').slice(0, 1200),
    publishedAt: atom.updated || '',
    assets: [],
    via: 'atom',
  };
}
async function checkAppUpdate() {
  const current = app.getVersion();
  let apiError = '';
  try {
    const data = await fetchJsonWithTimeout(UPDATE_API_URL, 10000);
    const tag = String((data && (data.tag_name || data.name)) || '').trim();
    const latest = tag.replace(/^v/i, '') || current;
    const assets = Array.isArray(data && data.assets) ? data.assets : [];
    const picked = process.platform === 'win32'
      ? (assets.find(a => /\.exe$/i.test(a.name || '')) || null)
      : (assets.find(a => /\.(dmg|zip|AppImage)$/i.test(a.name || '')) || null);
    return {
      ok: true,
      current,
      latest,
      hasUpdate: compareVersion(latest, current) > 0,
      htmlUrl: (data && data.html_url) || RELEASE_PAGE_URL,
      downloadUrl: (picked && picked.browser_download_url) || (data && data.html_url) || RELEASE_PAGE_URL,
      assetName: (picked && picked.name) || '',
      notes: String((data && data.body) || '').slice(0, 1200),
      publishedAt: (data && data.published_at) || '',
      assets: assets.map(a => ({ name: a.name, url: a.browser_download_url, size: a.size })),
    };
  } catch (e) {
    apiError = (e && e.message) || String(e);
  }
  // GitHub API 未登录限流 60 次/小时，共享 IP 容易返回 403；回退到不限额的 Releases Atom 源
  try {
    return await checkAppUpdateViaAtom(current);
  } catch (e) {
    const atomError = (e && e.message) || String(e);
    const msg = /403/.test(apiError)
      ? `GitHub 接口访问受限（403），备用通道也失败：${atomError}`
      : `获取更新失败：${apiError}；备用通道：${atomError}`;
    return { ok: false, current, error: msg, htmlUrl: RELEASE_PAGE_URL, downloadUrl: RELEASE_PAGE_URL };
  }
}
async function checkSourceHealth(payload) {
  payload = payload || {};
  const keyword = String(payload.keyword || '').trim() || '周杰伦';
  const want = Array.isArray(payload.platforms) && payload.platforms.length ? payload.platforms : HEALTH_PLATFORMS;
  const table = {
    wy: (kw, limit) => online.neteaseSearch(kw, limit, 0),
    kw: (kw, limit) => online.kuwoSearch(kw, limit, 1),
    tx: (kw, limit) => online.qqSearch(kw, limit, 1),
    kg: (kw, limit) => online.kugouSearch(kw, limit, 1),
    mg: (kw, limit) => online.miguSearch(kw, limit, 1),
  };
  const items = await Promise.all(want.map(async p => {
    const t0 = Date.now();
    let status = 'fail', ms = 0, error = '', count = 0;
    try {
      if (!table[p]) throw new Error('不支持的平台');
      const list = await Promise.race([
        Promise.resolve().then(() => table[p](keyword, 3)),
        new Promise((_, reject) => setTimeout(() => reject(new Error('检测超时')), 15000)),
      ]);
      ms = Date.now() - t0;
      count = Array.isArray(list) ? list.length : 0;
      if (count > 0) status = ms > 3000 ? 'slow' : 'ok';
      else error = '无检索结果';
    } catch (e) {
      ms = Date.now() - t0;
      error = (e && e.message) || String(e);
    }
    return { platform: p, name: HEALTH_PLATFORM_NAMES[p] || p, status, ms, count, error };
  }));
  return { ok: true, items, keyword, checkedAt: Date.now() };
}

/* ------------------------------ 应用内更新 ------------------------------ */
let desktopUpdateState = { state: 'idle' };

function updateDownloadDir() {
  const dir = path.join(app.getPath('userData'), 'updates');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizeUpdateName(name, fallback) {
  let base = path.basename(String(name || '').trim());
  base = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '');
  return base || fallback || 'Music-Setup-update.exe';
}

function sendUpdateProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('update:progress', payload); } catch (e) { /* ignore */ }
  }
}

function updateStatusSnapshot() {
  return { ok: true, ...desktopUpdateState };
}

function startDesktopUpdateDownload(payload) {
  payload = payload || {};
  const url = String(payload.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '仅支持 http/https 更新地址' };
  if (desktopUpdateState.state === 'downloading') {
    return { ok: false, busy: true, error: '已有更新包正在下载，请稍候', state: desktopUpdateState };
  }
  const version = String(payload.version || '');
  const fallback = `Music-Setup-${version || 'update'}.exe`;
  const name = sanitizeUpdateName(payload.assetName || payload.name, fallback);
  const fileName = /\.exe$/i.test(name) ? name : name + '.exe';
  const dir = updateDownloadDir();
  const filePath = path.join(dir, fileName);
  try { fs.rmSync(filePath, { force: true }); } catch (e) { /* ignore */ }
  desktopUpdateState = { state: 'downloading', percent: 0, received: 0, total: 0, name: fileName, version, path: filePath, file: filePath, size: 0, error: '' };
  sendUpdateProgress(updateStatusSnapshot());
  downloadFile(url, dir, fileName, (received, total) => {
    if (desktopUpdateState.state !== 'downloading' || desktopUpdateState.name !== fileName) return;
    const percent = total > 0 ? Math.min(99, Math.floor(received * 100 / total)) : 0;
    desktopUpdateState = { ...desktopUpdateState, percent, received, total };
    sendUpdateProgress(updateStatusSnapshot());
  }).then(res => {
    if (desktopUpdateState.name !== fileName) return;
    desktopUpdateState = {
      state: 'done', percent: 100, received: res.size, total: res.size, name: fileName, version,
      path: res.path, file: res.path, size: res.size, error: '',
    };
    sendUpdateProgress(updateStatusSnapshot());
  }).catch(err => {
    if (desktopUpdateState.name !== fileName) return;
    const msg = (err && err.message) || String(err);
    try { fs.rmSync(filePath, { force: true }); } catch (e) { /* ignore */ }
    desktopUpdateState = { state: 'error', percent: 0, received: 0, total: 0, name: fileName, version, path: filePath, file: filePath, size: 0, error: msg };
    sendUpdateProgress(updateStatusSnapshot());
  });
  return { ok: true, started: true, state: desktopUpdateState, name: fileName, path: filePath };
}

async function installDesktopUpdate(payload) {
  payload = payload || {};
  const dir = updateDownloadDir();
  const rawPath = String(payload.path || payload.file || '');
  let installerPath = rawPath ? path.resolve(rawPath) : path.join(dir, sanitizeUpdateName(payload.name, ''));
  if (!fs.existsSync(installerPath)) {
    const fallbackName = sanitizeUpdateName(payload.name, '');
    if (fallbackName) installerPath = path.join(dir, fallbackName);
  }
  const checkDir = path.resolve(dir);
  if (!installerPath || path.dirname(path.resolve(installerPath)).toLowerCase() !== checkDir.toLowerCase()) return { ok: false, error: '更新包路径无效' };
  if (!fs.existsSync(installerPath)) return { ok: false, error: '更新包不存在，请重新下载' };
  if (!/\.exe$/i.test(installerPath)) return { ok: false, error: '桌面端仅支持 exe 安装包更新' };
  if (!app.isPackaged) {
    try { shell.showItemInFolder(installerPath); } catch (e) { /* ignore */ }
    return { ok: false, error: '当前为开发模式，不执行安装；已打开安装包所在文件夹' };
  }
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(installerPath, ['/S', '--updated', '--force-run'], {
        cwd: dir, detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', reject);
    });
    setTimeout(() => { try { app.quit(); } catch (e) { /* ignore */ } }, 900);
    return { ok: true, prepared: true, willRestart: true, version: String(payload.version || desktopUpdateState.version || '') };
  } catch (e) {
    return { ok: false, error: '启动安装程序失败：' + ((e && e.message) || String(e)) };
  }
}

/* ------------------------------ 缓存管理与上限 ------------------------------ */
const CACHE_LIMIT_DEFAULT_MB = 300;
const CACHE_LIMIT_MAX_MB = 102400;
// 仅清理可再生的播放/请求缓存，不动 store.json、covers、sources 与登录态
const CACHE_DIR_NAMES = ['Cache', 'audio-cache'];
let cacheGuardTimer = null;

function cacheLimitFile() { return path.join(userDataDir, 'cache-limit.json'); }

function readCacheLimitMB() {
  try {
    const j = JSON.parse(fs.readFileSync(cacheLimitFile(), 'utf8'));
    const n = Number(j && j.limitMB);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  } catch (e) { /* ignore */ }
  return CACHE_LIMIT_DEFAULT_MB;
}

function writeCacheLimitMB(mb) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(cacheLimitFile(), JSON.stringify({ limitMB: mb }, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
}

function dirSizeBytes(dir) {
  let total = 0;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      try {
        if (ent.isDirectory()) total += dirSizeBytes(p);
        else total += fs.statSync(p).size;
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
  return total;
}

function cacheUsageBytes() {
  let total = 0;
  for (const name of CACHE_DIR_NAMES) total += dirSizeBytes(path.join(userDataDir, name));
  total += dirSizeBytes(updateDownloadDir());
  return total;
}

function isUpdateDownloading() { return !!(desktopUpdateState && desktopUpdateState.state === 'downloading'); }

function cacheInfoPayload() {
  return { ok: true, bytes: cacheUsageBytes(), limitMB: readCacheLimitMB(), defaultLimitMB: CACHE_LIMIT_DEFAULT_MB };
}

async function clearAppCache() {
  const before = cacheUsageBytes();
  const downloading = isUpdateDownloading();
  try { await session.defaultSession.clearCache(); } catch (e) { /* ignore */ }
  if (audioCache) { try { audioCache.clear(); activeAudioLease = ''; } catch (e) { /* ignore */ } }
  if (!downloading) {
    try { fs.rmSync(updateDownloadDir(), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  const after = cacheUsageBytes();
  return { before, after, freed: Math.max(0, before - after) };
}

async function enforceCacheLimit() {
  const limit = readCacheLimitMB();
  if (limit <= 0) return null;
  if (cacheUsageBytes() <= limit * 1024 * 1024) return null;
  if (isUpdateDownloading()) return null;
  return clearAppCache();
}

function startCacheGuard() {
  setTimeout(() => { enforceCacheLimit().catch(() => {}); }, 8000);
  if (cacheGuardTimer) clearInterval(cacheGuardTimer);
  cacheGuardTimer = setInterval(() => { enforceCacheLimit().catch(() => {}); }, 24 * 60 * 60 * 1000);
  if (cacheGuardTimer.unref) cacheGuardTimer.unref();
}

/* ------------------------------ IPC ------------------------------ */
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(), userData: userDataDir, coversDir, scriptsDir,
    defaultDownloadDir: path.join(app.getPath('music'), 'Music下载'), platform: process.platform, appTitle: APP_TITLE,
  }));
  ipcMain.handle('app:checkUpdate', () => checkAppUpdate());
  ipcMain.handle('app:downloadUpdate', (_e, payload) => {
    try { return startDesktopUpdateDownload(payload || {}); }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('app:updateStatus', () => updateStatusSnapshot());
  ipcMain.handle('app:installUpdate', async (_e, payload) => {
    try { return await installDesktopUpdate(payload || {}); }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('app:cacheInfo', () => {
    try { return cacheInfoPayload(); }
    catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('app:clearCache', async () => {
    try {
      if (isUpdateDownloading()) return { ok: false, error: '正在下载更新包，暂不能清理缓存' };
      const res = await clearAppCache();
      return { ...cacheInfoPayload(), freed: res.freed, cleared: true };
    } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('app:setCacheLimit', async (_e, payload) => {
    try {
      const raw = Number(payload && payload.limitMB);
      const mb = Math.max(0, Math.min(CACHE_LIMIT_MAX_MB, Math.round(Number.isFinite(raw) ? raw : CACHE_LIMIT_DEFAULT_MB)));
      writeCacheLimitMB(mb);
      let freed = 0;
      let cleared = false;
      if (mb > 0 && cacheUsageBytes() > mb * 1024 * 1024 && !isUpdateDownloading()) {
        const res = await clearAppCache();
        freed = res.freed;
        cleared = freed > 0;
      }
      return { ...cacheInfoPayload(), freed, cleared };
    } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('app:openExternal', (_e, payload) => {
    const url = typeof payload === 'string' ? payload : (payload && payload.url) || '';
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '仅支持打开 http/https 链接' };
    try { shell.openExternal(url); return { ok: true }; } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  });
  ipcMain.handle('sources:health', async (_e, payload) => {
    try { return await checkSourceHealth(payload || {}); }
    catch (e) { return { ok: false, items: [], error: (e && e.message) || String(e) }; }
  });

  ipcMain.handle('netease:weapi', async (_e, payload) => {
    payload = payload || {};
    try {
      return await wyWeapiRequest(payload.path, payload.data, payload.cookie);
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle('netease:sessionGet', () => wySessionGet());
  ipcMain.handle('netease:sessionSet', (_e, data) => wySessionSet(data));
  ipcMain.handle('netease:sessionClear', () => wySessionClear());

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
    if (prev.builtinRemoved) next.builtinRemoved = prev.builtinRemoved;
    store.set(next);
    applyMediaKeys();
    syncMainWindowThrottle();
    return true;
  });

  ipcMain.handle('win:setMini', (_e, payload) => setMiniMode(!!(payload && payload.on)));
  ipcMain.handle('tray:state', (_e, st) => { updateTrayState(st); return true; });
  ipcMain.handle('playlist:exportM3u', (_e, payload) => handleExportM3u(payload || {}));
  ipcMain.handle('playlist:importM3u', () => handleImportM3u());
  ipcMain.handle('data:export', () => handleExportData());
  ipcMain.handle('data:import', () => handleImportData());
  ipcMain.handle('diagnostics:export', () => handleExportDiagnostics());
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
    if (rec.origin === 'builtin') {
      store.data.builtinRemoved = store.data.builtinRemoved || {};
      store.data.builtinRemoved[id] = true;
      if (id === 'fish_music') store.data.fishRemoved = true;
    }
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
  ipcMain.handle('audio:prefetch', async (_e, payload) => {
    try { return await prefetchAudio(payload || {}); } catch (e) { return { ok: false, cached: false, error: (e && e.message) || String(e) }; }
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
    audioCacheDir = path.join(userDataDir, 'audio-cache');
    logger = createLogger({ dir: path.join(userDataDir, 'logs'), console: !app.isPackaged });
    logger.info('app.start', { version: app.getVersion(), platform: process.platform, arch: process.arch, electron: process.versions.electron });
    audioCache = createAudioCache({ dir: audioCacheDir });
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
    // 启动时清掉上次更新留下的安装包（此时没有进行中的下载/安装）
    try { fs.rmSync(updateDownloadDir(), { recursive: true, force: true }); } catch (e) { /* ignore */ }

    manager = new SourceManager({
      onEvent: (type, data) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('source:event', { type, data }); },
    });
    await initSources();
    if (logger) {
      try {
        const recs = getRecords();
        const failed = recs.filter(r => r.enabled && r.error);
        logger.info('sources.ready', {
          enabled: recs.filter(r => r.enabled).length,
          loaded: recs.filter(r => manager.has(r.id)).length,
          failed: failed.map(r => r.id).join(','),
        });
        failed.forEach(r => logger.warn('source.init.failed', { sourceId: r.id, error: r.error }));
      } catch (e) { /* ignore */ }
    }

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
    startCacheGuard();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (logger) { try { logger.info('app.quit', {}); } catch (e) { /* ignore */ } }
    if (audioCache) { try { audioCache.cleanup(); } catch (e) { /* ignore */ } }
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
