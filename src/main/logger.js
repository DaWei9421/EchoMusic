'use strict';
/*
 * 结构化日志、脱敏与诊断包工具（主进程使用，纯 Node，可单测）
 * 约定：
 * - 事件名稳定且语义化（如 source.resolve.failed），字段以 key=value 输出；
 * - URL 只记录 host（不含路径、查询串与凭据）；
 * - Cookie / Token / 授权头 / 密码等敏感字段统一剔除为 [redacted]；
 * - 异常消息先去除 URL 路径与敏感键值，再截断长度。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SENSITIVE_KEY_RE = /(cookie|token|authorization|password|passwd|secret|session|credential|phone|mobile|email|e-mail|csrf|api[_-]?key|uin|msisdn|^sid$)/i;
const URL_KEY_RE = /^(url|href|uri|src|link|referer|redirect|location|downloadurl|htmlurl)$/i;
const DEFAULT_MAX_TEXT = 500;

function redactUrl(value) {
  const raw = String(value == null ? '' : value).trim();
  try {
    const u = new URL(raw);
    if (!/^(https?|wss?):$/i.test(u.protocol)) return '[url]';
    return u.host;
  } catch (e) {
    const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i.exec(raw);
    return m ? m[1] : '[invalid-url]';
  }
}

function stripUrlPaths(text) {
  return String(text == null ? '' : text).replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s"'`<>]+)/gi, (full, scheme) => {
    const host = redactUrl(full);
    return host.startsWith('[') ? host : scheme + host + '/…';
  });
}

function redactText(text, maxLen) {
  let s = stripUrlPaths(String(text == null ? '' : text));
  s = s.replace(/\b(cookie|token|authorization|password|passwd|secret|session|csrf|api[_-]?key|uin|phone|email)\s*[:=]\s*([^\s;,&"']+)/gi, (m, k) => k + '=[redacted]');
  const limit = maxLen == null ? DEFAULT_MAX_TEXT : maxLen;
  if (s.length > limit) s = s.slice(0, limit) + '…';
  return s;
}

function redactPath(p, knownRoots) {
  const raw = String(p == null ? '' : p);
  if (!raw) return '';
  const norm = raw.replace(/\\/g, '/');
  const roots = Array.isArray(knownRoots) ? knownRoots : [];
  for (let i = 0; i < roots.length; i++) {
    const root = String(roots[i] || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!root) continue;
    if (norm.toLowerCase().startsWith((root + '/').toLowerCase())) return norm.slice(root.length + 1);
  }
  return path.basename(raw);
}

function hashAccount(id, salt) {
  if (id == null || id === '') return '';
  return crypto.createHash('sha256').update(String(salt || 'echo') + '|' + String(id)).digest('hex').slice(0, 12);
}

function sanitizeValue(value, depth, maxDepth) {
  const d = depth || 0;
  const limitDepth = maxDepth == null ? 3 : maxDepth;
  if (value == null) return '';
  const type = typeof value;
  if (type === 'string') {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim())) return redactUrl(value);
    return redactText(value);
  }
  if (type === 'number') return Number.isFinite(value) ? value : 0;
  if (type === 'boolean') return value;
  if (type === 'bigint') return String(value);
  if (value instanceof Error) {
    const out = { name: value.name || 'Error', message: redactText(value.message || '') };
    if (value.code != null) out.code = value.code;
    return out;
  }
  if (Array.isArray(value)) {
    if (d >= limitDepth) return '[array]';
    return value.slice(0, 20).map(v => sanitizeValue(v, d + 1, limitDepth));
  }
  if (type === 'object') {
    if (d >= limitDepth) return '[object]';
    const out = {};
    const keys = Object.keys(value).slice(0, 30);
    for (const k of keys) {
      if (SENSITIVE_KEY_RE.test(k)) { out[k] = '[redacted]'; continue; }
      const v = value[k];
      if (URL_KEY_RE.test(k) && typeof v === 'string') { out[k] = redactUrl(v); continue; }
      out[k] = sanitizeValue(v, d + 1, limitDepth);
    }
    return out;
  }
  return '[skipped]';
}

function sanitizeFields(fields) {
  if (!fields) return {};
  if (fields instanceof Error) {
    return { error: redactText(fields.message || ''), errorName: fields.name || 'Error' };
  }
  if (typeof fields !== 'object' || Array.isArray(fields)) return { value: sanitizeValue(fields, 0, 2) };
  const out = {};
  const keys = Object.keys(fields).slice(0, 40);
  for (const k of keys) {
    if (SENSITIVE_KEY_RE.test(k)) { out[k] = '[redacted]'; continue; }
    const v = fields[k];
    if (URL_KEY_RE.test(k) && typeof v === 'string') { out[k] = redactUrl(v); continue; }
    out[k] = sanitizeValue(v, 0, 3);
  }
  return out;
}

function formatFieldValue(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') return JSON.stringify(value);
  const s = value == null ? '' : String(value);
  if (s === '' || /[\s"'=]/.test(s)) return JSON.stringify(s);
  return s;
}

function formatLine(level, event, fields, time) {
  const t = time instanceof Date ? time : new Date(time == null ? Date.now() : time);
  const parts = [t.toISOString(), String(level || 'INFO').toUpperCase(), String(event || 'event')];
  const clean = fields && typeof fields === 'object' ? fields : {};
  Object.keys(clean).sort().forEach(k => {
    parts.push(k + '=' + formatFieldValue(clean[k]));
  });
  return parts.join(' ') + '\n';
}

function createLogger(options) {
  const opts = options || {};
  const dir = opts.dir || path.join(process.cwd(), 'logs');
  const fileName = opts.fileName || 'echo.log';
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || 2 * 1024 * 1024);
  const maxFiles = Math.max(1, Number(opts.maxFiles) || 3);
  const echoConsole = opts.console === true;
  const filePath = path.join(dir, fileName);
  let recentErrors = [];

  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }

  function rotateIfNeeded(nextLen) {
    try {
      if (!fs.existsSync(filePath)) return;
      const st = fs.statSync(filePath);
      if (!st || st.size + nextLen <= maxBytes) return;
      try { fs.unlinkSync(filePath + '.' + maxFiles); } catch (e) { /* ignore */ }
      for (let i = maxFiles - 1; i >= 1; i--) {
        const from = filePath + '.' + i;
        if (!fs.existsSync(from)) continue;
        try { fs.renameSync(from, filePath + '.' + (i + 1)); } catch (e) { /* ignore */ }
      }
      try { fs.renameSync(filePath, filePath + '.1'); } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
  }

  function write(level, event, fields) {
    const lv = String(level || 'INFO').toUpperCase();
    const clean = sanitizeFields(fields);
    const line = formatLine(lv, event, clean, Date.now());
    if (lv === 'ERROR' || lv === 'WARN') {
      recentErrors.push({ at: new Date().toISOString(), level: lv, event: String(event || ''), fields: clean });
      if (recentErrors.length > 50) recentErrors = recentErrors.slice(-50);
    }
    try {
      rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(filePath, line, 'utf8');
    } catch (e) { /* 日志失败不影响主流程 */ }
    if (echoConsole) {
      try {
        const text = line.trimEnd();
        if (lv === 'ERROR') console.error(text); else if (lv === 'WARN') console.warn(text); else console.log(text);
      } catch (e) { /* ignore */ }
    }
    return line;
  }

  function getLogTail(maxLines) {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf8');
      const rows = raw.split(/\r?\n/).filter(Boolean);
      const n = Math.max(1, Number(maxLines) || 100);
      return rows.slice(-n).map(line => redactText(line, 400));
    } catch (e) { return []; }
  }

  return {
    dir, filePath, maxBytes, maxFiles,
    write,
    info: (event, fields) => write('INFO', event, fields),
    warn: (event, fields) => write('WARN', event, fields),
    error: (event, fields) => write('ERROR', event, fields),
    debug: (event, fields) => write('DEBUG', event, fields),
    getRecentErrors: (limit) => recentErrors.slice(-Math.max(1, Number(limit) || 30)),
    getLogTail,
  };
}

const DIAGNOSTIC_SETTING_KEYS = [
  'theme', 'playQuality', 'downloadQuality', 'eqPreset', 'playbackRate', 'lyricOffsetMs',
  'loudnessNormalize', 'lyricFontSize', 'lyricFontWeight', 'lyricAlign', 'desktopLyric',
  'autoSwitchSource', 'mode', 'heartMode', 'mediaKeys', 'closeToTray', 'minimizeToTray',
];

function createDiagnostics(input) {
  const src = input || {};
  const settings = {};
  const rawSettings = src.settings && typeof src.settings === 'object' ? src.settings : {};
  DIAGNOSTIC_SETTING_KEYS.forEach(k => {
    if (rawSettings[k] !== undefined) settings[k] = sanitizeValue(rawSettings[k], 0, 2);
  });
  const sources = Array.isArray(src.sources) ? src.sources.slice(0, 60).map(s => ({
    id: String((s && s.id) || ''),
    name: redactText((s && s.name) || '', 60),
    enabled: !!(s && s.enabled),
    loaded: !!(s && s.loaded),
    platforms: Array.isArray(s && s.platforms) ? s.platforms.slice(0, 20).map(p => String(p)) : [],
    error: s && s.error ? redactText(s.error, 200) : '',
  })) : [];
  const recentErrors = Array.isArray(src.recentErrors) ? src.recentErrors.slice(-30).map(e => sanitizeFields(e)) : [];
  const cache = src.cache && typeof src.cache === 'object' ? {
    count: Number(src.cache.count) || 0,
    bytes: Number(src.cache.bytes) || 0,
    dirName: redactPath(src.cache.dirName || 'audio-cache'),
    limitMB: Number(src.cache.limitMB) || 0,
  } : null;
  const logTail = Array.isArray(src.logTail) ? src.logTail.slice(-80).map(l => redactText(l, 400)) : [];
  const app = {
    version: redactText(src.version || '', 40),
    platform: redactText(src.platform || process.platform, 40),
    arch: redactText(src.arch || process.arch, 40),
    electron: redactText((src.versions && src.versions.electron) || '', 40),
    chrome: redactText((src.versions && src.versions.chrome) || '', 40),
    node: redactText((src.versions && src.versions.node) || '', 40),
  };
  return {
    schema: 'echo-diagnostics/v1',
    generatedAt: new Date(src.now || Date.now()).toISOString(),
    app,
    sources,
    recentErrors,
    cache,
    settings,
    logTail,
    notes: '诊断包不包含 Cookie、Token、账号凭据、完整 URL 路径与本机用户名路径。',
  };
}

module.exports = {
  SENSITIVE_KEY_RE,
  redactUrl,
  redactText,
  redactPath,
  hashAccount,
  sanitizeValue,
  sanitizeFields,
  formatLine,
  createLogger,
  createDiagnostics,
};
