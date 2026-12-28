/* 桌面端音频磁盘缓存（主进程使用）
 * - 以下载到本地的音频文件作为播放源，重复播放/预加载命中时无需再次联网
 * - 缓存准入：拒绝 HTML/JSON 错误页、非音频 Content-Type 与过小文件，避免坏文件落盘
 * - 崩溃恢复：启动与退出时清理遗留的 .part 临时文件
 * - 并发去重：同一缓存键的并发下载复用同一任务
 * - 淘汰策略：按最近访问时间（mtime）最久未使用优先；正在播放（持有租约）的文件不参与淘汰
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { URL, pathToFileURL } = require('url');

const MAX_AUDIO_BYTES = 100 * 1024 * 1024; // 单个音频文件下载上限 100MB
const MIN_AUDIO_BYTES = 4096;              // 过小文件（错误页 / 提示音）不落盘
const PREFIX_BYTES = 512;                  // 用于嗅探 HTML/JSON 的前缀长度
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 20000;

function cacheKeyFor(platform, info, quality) {
  const it = info || {};
  const pick = v => (v != null && v !== '');
  const id = pick(it.songmid) ? it.songmid
    : (pick(it.id) ? it.id
      : (pick(it.hash) ? it.hash : (pick(it.copyrightId) ? it.copyrightId : '')));
  const q = quality || '320k';
  return String(platform || '') + '|' + String(id) + '|' + String(q);
}

function hashKey(key) {
  return crypto.createHash('sha1').update(String(key || '')).digest('hex');
}

// 响应 Content-Type 明显不是音频时拒绝缓存
function isRejectedContentType(contentType) {
  const s = String(contentType || '').trim().toLowerCase();
  if (!s) return false;
  if (/^(text\/html|application\/xhtml\+xml|application\/json|text\/plain|text\/xml|application\/xml)/.test(s)) return true;
  if (s.startsWith('image/') || s.startsWith('font/')) return true;
  return false;
}

// 通过文件头前缀判断是否疑似 HTML / JSON / XML 错误页
function looksLikeNonAudio(prefix) {
  const buf = Buffer.isBuffer(prefix) ? prefix : Buffer.from(prefix || '');
  if (!buf.length) return true;
  let i = 0;
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) i = 3;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0A || buf[i] === 0x0D)) i++;
  if (i >= buf.length) return true;
  const head = buf.slice(i, i + 64).toString('utf8').toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml')) return true;
  if (head.startsWith('<')) return true;
  if (/^\{[\s\r\n]*["}]/.test(head)) return true;
  return false;
}

function planEviction(entries, maxBytes, pinned) {
  const list = Array.isArray(entries) ? entries.slice() : [];
  const limit = Number(maxBytes) || 0;
  const total = list.reduce((s, e) => s + (Number(e.size) || 0), 0);
  if (limit <= 0 || total <= limit) {
    return { keep: list, evict: [], freedBytes: 0 };
  }
  const isPinned = typeof pinned === 'function'
    ? pinned
    : (pinned instanceof Set ? e => pinned.has(e.name) : null);
  const evictable = list
    .filter(e => !(isPinned && isPinned(e)))
    .sort((a, b) => (Number(a.mtimeMs) || 0) - (Number(b.mtimeMs) || 0) || String(a.name || '').localeCompare(String(b.name || '')));
  const evict = [];
  const evictedNames = new Set();
  let freed = 0;
  let remaining = total;
  for (const e of evictable) {
    if (remaining <= limit) break;
    evict.push(e);
    evictedNames.add(e.name);
    const sz = Number(e.size) || 0;
    freed += sz;
    remaining -= sz;
  }
  return { keep: list.filter(e => !evictedNames.has(e.name)), evict: evict, freedBytes: freed };
}

function createAudioCache(opts) {
  const options = opts || {};
  const dir = options.dir;
  if (!dir) throw new Error('缺少缓存目录');
  const maxFileBytes = Number(options.maxFileBytes) > 0 ? Number(options.maxFileBytes) : MAX_AUDIO_BYTES;
  const minFileBytes = Number.isFinite(Number(options.minFileBytes))
    ? Math.max(0, Number(options.minFileBytes)) : MIN_AUDIO_BYTES;
  const inflight = new Map();
  const leases = new Map(); // 缓存键 -> 租约计数（正在播放 / 即将播放）

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function filePath(key) {
    return path.join(dir, hashKey(key) + '.audio');
  }
  function metaPath(key) {
    return path.join(dir, hashKey(key) + '.json');
  }

  function readMeta(key) {
    try {
      const raw = fs.readFileSync(metaPath(key), 'utf8');
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : {};
    } catch (e) { return {}; }
  }

  function writeMeta(key, meta) {
    try {
      fs.writeFileSync(metaPath(key), JSON.stringify(meta || {}), 'utf8');
    } catch (e) { /* ignore */ }
  }

  function updateMeta(key, patch) {
    if (!key || !patch || typeof patch !== 'object') return {};
    const merged = Object.assign({}, readMeta(key), patch);
    writeMeta(key, merged);
    return merged;
  }

  function get(key) {
    try {
      const file = filePath(key);
      const st = fs.statSync(file);
      if (!st.isFile() || st.size <= 0) return null;
      // 命中即刷新访问时间，用于 LRU 淘汰
      try { const now = new Date(); fs.utimesSync(file, now, now); } catch (e2) { /* ignore */ }
      return { path: file, fileUrl: pathToFileURL(file).href, size: st.size, meta: readMeta(key) };
    } catch (e) { return null; }
  }

  function remove(key) {
    leases.delete(key);
    try { fs.unlinkSync(filePath(key)); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(metaPath(key)); } catch (e) { /* ignore */ }
  }

  // 打开租约：避免正在播放的文件被 LRU 淘汰（删除）
  function acquire(key) {
    if (!key) return 0;
    const n = (leases.get(key) || 0) + 1;
    leases.set(key, n);
    return n;
  }
  function release(key) {
    if (!key) return 0;
    const n = leases.get(key) || 0;
    if (n <= 1) leases.delete(key); else leases.set(key, n - 1);
    return Math.max(0, n - 1);
  }
  function isLeased(key) {
    return !!key && (leases.get(key) || 0) > 0;
  }
  function pinnedNames() {
    const names = new Set();
    for (const key of leases.keys()) names.add(hashKey(key) + '.audio');
    return names;
  }

  function clear() {
    leases.clear();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { ensureDir(); } catch (e) { /* ignore */ }
  }

  // 清理遗留的 .part 临时文件（崩溃恢复 / 退出清理）
  function cleanupParts() {
    let removed = 0;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.part')) continue;
        try { fs.unlinkSync(path.join(dir, name)); removed++; } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    return removed;
  }

  function scan() {
    const entries = [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return entries; }
    for (const name of names) {
      if (!name.endsWith('.audio')) continue;
      try {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (!st.isFile() || st.size <= 0) continue;
        entries.push({ name: name, path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch (e) { /* ignore */ }
    }
    return entries;
  }

  function prune(maxBytes) {
    ensureDir();
    const entries = scan();
    const pinned = pinnedNames();
    const plan = planEviction(entries, maxBytes, pinned);
    for (const e of plan.evict) {
      try { fs.unlinkSync(e.path); } catch (err) { /* ignore */ }
      try { fs.unlinkSync(e.path.replace(/\.audio$/, '.json')); } catch (err2) { /* ignore */ }
    }
    // 顺带清理没有对应音频文件的孤立元数据
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const audioName = name.replace(/\.json$/, '.audio');
        if (!fs.existsSync(path.join(dir, audioName))) {
          try { fs.unlinkSync(path.join(dir, name)); } catch (e3) { /* ignore */ }
        }
      }
    } catch (e4) { /* ignore */ }
    return {
      removed: plan.evict.length,
      freedBytes: plan.freedBytes,
      pinned: pinned.size,
      remaining: scan().reduce((s, e) => s + e.size, 0),
    };
  }

  function stats() {
    const list = scan();
    return { count: list.length, bytes: list.reduce((s, e) => s + e.size, 0), dir: dir, leases: leases.size };
  }

  function downloadOnce(urlStr, key, meta, redirectsLeft) {
    return new Promise((resolve, reject) => {
      let parsed;
      try { parsed = new URL(urlStr); } catch (e) { reject(new Error('无效的音频链接')); return; }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reject(new Error('仅支持 http(s) 音频链接'));
        return;
      }
      const lib = parsed.protocol === 'https:' ? https : http;
      const req = lib.get(parsed, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EchoMusic' },
      }, res => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) { reject(new Error('音频下载重定向过多')); return; }
          let nextUrl;
          try { nextUrl = new URL(res.headers.location, parsed).toString(); } catch (e) { reject(new Error('无效的重定向地址')); return; }
          downloadOnce(nextUrl, key, meta, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status !== 200 && status !== 206) {
          res.resume();
          reject(new Error('音频下载失败：HTTP ' + status));
          return;
        }
        // 缓存准入（响应头阶段）：HTML/JSON 错误页直接拒绝
        const contentType = String(res.headers['content-type'] || '');
        if (isRejectedContentType(contentType)) {
          res.resume();
          reject(new Error('响应不是音频内容（Content-Type: ' + contentType.slice(0, 40) + '），已跳过缓存'));
          return;
        }
        const declared = Number(res.headers['content-length']) || 0;
        if (declared > maxFileBytes) {
          res.destroy();
          reject(new Error('音频文件过大，已跳过缓存'));
          return;
        }
        if (minFileBytes > 0 && declared > 0 && declared < minFileBytes) {
          res.resume();
          reject(new Error('音频文件过小，已跳过缓存'));
          return;
        }
        ensureDir();
        const tmp = filePath(key) + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8) + '.part';
        const out = fs.createWriteStream(tmp);
        let bytes = 0;
        let failed = false;
        let prefix = Buffer.alloc(0);
        const fail = err => {
          if (failed) return;
          failed = true;
          try { out.destroy(); } catch (e) { /* ignore */ }
          try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
          reject(err);
        };
        res.on('data', chunk => {
          bytes += chunk.length;
          if (prefix.length < PREFIX_BYTES) {
            const need = PREFIX_BYTES - prefix.length;
            prefix = Buffer.concat([prefix, chunk.length > need ? chunk.slice(0, need) : chunk]);
          }
          if (bytes > maxFileBytes) {
            try { req.destroy(); } catch (e) { /* ignore */ }
            fail(new Error('音频文件过大，已跳过缓存'));
          }
        });
        res.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          if (failed) return;
          if (bytes <= 0) { fail(new Error('音频内容为空')); return; }
          // 缓存准入（内容阶段）：过小文件 / HTML/JSON 错误页不落盘
          if (minFileBytes > 0 && bytes < minFileBytes) {
            fail(new Error('音频文件过小（疑似错误页或提示音），已跳过缓存'));
            return;
          }
          if (looksLikeNonAudio(prefix)) {
            fail(new Error('响应内容不是音频（疑似 HTML/JSON 错误页），已跳过缓存'));
            return;
          }
          try {
            fs.renameSync(tmp, filePath(key));
            const fullMeta = Object.assign({}, meta || {}, { bytes: bytes, key: key, cachedAt: Date.now() });
            writeMeta(key, fullMeta);
            resolve({ ok: true, bytes: bytes, path: filePath(key), fileUrl: pathToFileURL(filePath(key)).href, meta: fullMeta });
          } catch (e) { fail(e); }
        });
        res.pipe(out);
      });
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        try { req.destroy(new Error('音频下载超时')); } catch (e) { /* ignore */ }
      });
      req.on('error', err => reject(err || new Error('音频下载失败')));
    });
  }

  function download(urlStr, key, meta) {
    if (!key) return Promise.reject(new Error('缺少缓存键'));
    if (inflight.has(key)) return inflight.get(key);
    const p = downloadOnce(urlStr, key, meta, MAX_REDIRECTS)
      .finally(() => { inflight.delete(key); });
    inflight.set(key, p);
    return p;
  }

  ensureDir();
  cleanupParts(); // 启动即恢复上次异常退出遗留的临时文件

  return {
    dir: dir,
    filePath: filePath,
    metaPath: metaPath,
    get: get,
    remove: remove,
    clear: clear,
    prune: prune,
    stats: stats,
    download: download,
    updateMeta: updateMeta,
    cleanup: cleanupParts,
    acquire: acquire,
    release: release,
    isLeased: isLeased,
  };
}

module.exports = {
  createAudioCache, planEviction, cacheKeyFor, hashKey,
  isRejectedContentType, looksLikeNonAudio,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES,
};
