/* Music 安卓端自定义音源运行时（LX Music 风格脚本沙箱）
 * 桌面端在 Node vm 里运行音源脚本；安卓端没有 Node，这里在 WebView 中用受控函数作用域执行脚本，
 * 通过 lx 兼容层把网络请求 / 加解密 / 压缩交给原生桥（EchoBridge）完成，行为与桌面端 sourceRuntime.js 对齐。
 * 仅在安卓 WebView 中生效，桌面端会直接跳过。 */
(function () {
  'use strict';
  if (!window.__ECHO_MOBILE__ || typeof window.__echoNativeInvoke !== 'function') return;

  var EVENTS = {
    request: 'request', inited: 'inited', updateAlert: 'updateAlert', showUpdateAlert: 'showUpdateAlert',
    getSetting: 'getSetting', saveSetting: 'saveSetting', openDevTools: 'openDevTools', dialog: 'dialog',
  };
  var LS_SOURCES = 'music.sources.v1';
  var LS_CODES = 'music.sourceCodes.v1';
  var LS_META = 'music.sources.meta.v1';
  var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

  /* ============================== 字节 / 编码工具（Buffer 兼容层） ============================== */

  function utf8Encode(str) { return new TextEncoder().encode(String(str)); }
  function utf8Decode(u8) { return new TextDecoder('utf-8').decode(u8); }

  var B64 = {
    encode: function (u8) {
      var s = '', CH = 0x8000;
      for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return btoa(s);
    },
    decode: function (str) {
      var bin = atob(String(str || '').replace(/[^A-Za-z0-9+/=]/g, ''));
      var u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    },
  };
  function hexEncode(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i++) s += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
    return s;
  }
  function hexDecode(str) {
    str = String(str || '');
    var out = new Uint8Array(Math.floor(str.length / 2));
    for (var i = 0; i < out.length; i++) out[i] = parseInt(str.substr(i * 2, 2), 16) || 0;
    return out;
  }
  function charsetEncode(str, enc) {
    enc = String(enc || 'utf8').toLowerCase().replace(/[-_]/g, '');
    if (enc === 'base64') return B64.decode(str);
    if (enc === 'hex') return hexDecode(str);
    if (enc === 'binary' || enc === 'latin1' || enc === 'ascii') {
      var u = new Uint8Array(str.length);
      for (var i = 0; i < str.length; i++) u[i] = str.charCodeAt(i) & 255;
      return u;
    }
    return utf8Encode(str);
  }
  function charsetDecode(u8, enc) {
    enc = String(enc || 'utf8').toLowerCase().replace(/[-_]/g, '');
    if (enc === 'base64') return B64.encode(u8);
    if (enc === 'hex') return hexEncode(u8);
    if (enc === 'binary' || enc === 'latin1' || enc === 'ascii') {
      var s = '', CH = 0x8000;
      for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return s;
    }
    return utf8Decode(u8);
  }

  class Buf extends Uint8Array {
    static from(value, enc) {
      if (typeof value === 'string') return new Buf(charsetEncode(value, enc));
      if (value instanceof Uint8Array) return new Buf(value);
      if (value instanceof ArrayBuffer) return new Buf(new Uint8Array(value));
      if (Array.isArray(value)) return new Buf(Uint8Array.from(value));
      if (value && value.type === 'Buffer' && Array.isArray(value.data)) return new Buf(Uint8Array.from(value.data));
      return new Buf(0);
    }
    static alloc(size, fill) {
      var b = new Buf(size || 0);
      if (typeof fill === 'number') b.fill(fill & 255);
      else if (typeof fill === 'string' && fill) {
        var f = charsetEncode(fill, 'utf8');
        for (var i = 0; i < b.length; i++) b[i] = f[i % f.length];
      }
      return b;
    }
    static allocUnsafe(size) { return new Buf(size || 0); }
    static isBuffer(v) { return v instanceof Buf; }
    static concat(list, total) {
      list = list || [];
      var len = 0, i;
      for (i = 0; i < list.length; i++) if (list[i]) len += list[i].length;
      var out = new Buf(total || len), off = 0;
      for (i = 0; i < list.length; i++) {
        var x = list[i];
        if (!x) continue;
        var u = x instanceof Uint8Array ? x : (typeof x === 'string' ? charsetEncode(x, 'utf8') : new Uint8Array(x));
        if (off + u.length > out.length) u = u.subarray(0, Math.max(0, out.length - off));
        out.set(u, off);
        off += u.length;
      }
      return out;
    }
    static byteLength(v, enc) {
      if (typeof v === 'string') return charsetEncode(v, enc).length;
      return v ? v.length : 0;
    }
    static compare(a, b) {
      a = a instanceof Uint8Array ? a : charsetEncode(String(a), 'utf8');
      b = b instanceof Uint8Array ? b : charsetEncode(String(b), 'utf8');
      var n = Math.min(a.length, b.length);
      for (var i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
      return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
    }
  }
  Buf.prototype.toString = function (enc, start, end) {
    var u = (start !== undefined || end !== undefined) ? this.subarray(start || 0, end === undefined ? this.length : end) : this;
    return charsetDecode(u, enc);
  };
  Buf.prototype.toJSON = function () { return { type: 'Buffer', data: Array.prototype.slice.call(this) }; };
  Buf.prototype.equals = function (other) {
    if (!other || other.length !== this.length) return false;
    for (var i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
    return true;
  };
  Buf.prototype.copy = function (target, targetStart, sourceStart, sourceEnd) {
    targetStart = targetStart || 0;
    sourceStart = sourceStart || 0;
    sourceEnd = sourceEnd === undefined ? this.length : sourceEnd;
    var slice = this.subarray(sourceStart, sourceEnd);
    var dst = target instanceof Uint8Array ? target : new Uint8Array(target);
    dst.set(slice, targetStart);
    return slice.length;
  };
  Buf.prototype.write = function (str, offset, length, enc) {
    if (typeof offset === 'string') { enc = offset; offset = 0; }
    offset = offset || 0;
    var u = charsetEncode(String(str), enc || 'utf8');
    if (length !== undefined) u = u.subarray(0, length);
    if (offset + u.length > this.length) u = u.subarray(0, Math.max(0, this.length - offset));
    this.set(u, offset);
    return u.length;
  };
  Buf.prototype.indexOf = function (val, byteOffset) {
    var off = byteOffset || 0, i, j;
    if (typeof val === 'number') {
      for (i = off; i < this.length; i++) if (this[i] === (val & 255)) return i;
      return -1;
    }
    var s = val instanceof Uint8Array ? val : charsetEncode(String(val), 'utf8');
    outer: for (i = off; i <= this.length - s.length; i++) {
      for (j = 0; j < s.length; j++) if (this[i + j] !== s[j]) continue outer;
      return i;
    }
    return -1;
  };
  Buf.prototype.includes = function (val, off) { return this.indexOf(val, off) !== -1; };
  function dataViewOf(b) { return new DataView(b.buffer, b.byteOffset, b.byteLength); }
  Buf.prototype.readUInt8 = function (off) { return this[off || 0]; };
  Buf.prototype.readUInt16BE = function (off) { return dataViewOf(this).getUint16(off || 0, false); };
  Buf.prototype.readUInt16LE = function (off) { return dataViewOf(this).getUint16(off || 0, true); };
  Buf.prototype.readUInt32BE = function (off) { return dataViewOf(this).getUint32(off || 0, false); };
  Buf.prototype.readUInt32LE = function (off) { return dataViewOf(this).getUint32(off || 0, true); };
  Buf.prototype.readInt32BE = function (off) { return dataViewOf(this).getInt32(off || 0, false); };
  Buf.prototype.readInt32LE = function (off) { return dataViewOf(this).getInt32(off || 0, true); };

  function toBuf(v, enc) {
    if (v instanceof Buf) return v;
    if (v instanceof Uint8Array) return new Buf(v);
    return Buf.from(String(v == null ? '' : v), enc || 'utf8');
  }
  function keyBuf(k) {
    if (k instanceof Buf) return k;
    if (k instanceof Uint8Array) return new Buf(k);
    if (k && k.type === 'Buffer' && Array.isArray(k.data)) return Buf.from(k.data);
    return Buf.from(String(k), 'utf8');
  }

  /* ============================== 原生同步能力：摘要 / AES / RSA / 压缩 ============================== */

  function syncCall(op, payload) {
    var raw = window.EchoNative.syncCall(String(op), JSON.stringify(payload || {}));
    var res = JSON.parse(raw);
    if (!res || !res.ok) throw new Error((res && res.error) || ('原生能力调用失败：' + op));
    return res.data || '';
  }

  var cryptoUtils = {
    md5: function (data) { return syncCall('hash', { algo: 'md5', data: B64.encode(toBuf(data)) }); },
    sha1: function (data) { return syncCall('hash', { algo: 'sha1', data: B64.encode(toBuf(data)) }); },
    sha256: function (data) { return syncCall('hash', { algo: 'sha256', data: B64.encode(toBuf(data)) }); },
    randomBytes: function (size) { return Buf.from(syncCall('random', { size: size || 8 }), 'base64'); },
    aesEncrypt: function (buffer, mode, key, iv) {
      return Buf.from(syncCall('aes', {
        enc: true, mode: String(mode || 'aes-128-cbc'),
        key: B64.encode(keyBuf(key)), iv: iv ? B64.encode(keyBuf(iv)) : '',
        data: B64.encode(toBuf(buffer)),
      }), 'base64');
    },
    aesDecrypt: function (buffer, mode, key, iv) {
      return Buf.from(syncCall('aes', {
        enc: false, mode: String(mode || 'aes-128-cbc'),
        key: B64.encode(keyBuf(key)), iv: iv ? B64.encode(keyBuf(iv)) : '',
        data: B64.encode(toBuf(buffer)),
      }), 'base64');
    },
    rsaEncrypt: function (buffer, key, padding) {
      return Buf.from(syncCall('rsa', {
        data: B64.encode(toBuf(buffer)), key: String(key),
        padding: (padding === 'none' || padding === 3) ? 'none' : 'pkcs1',
      }), 'base64');
    },
    base64Encode: function (data) { return toBuf(data).toString('base64'); },
    base64Decode: function (str) { return Buf.from(String(str || ''), 'base64').toString('utf8'); },
  };
  var bufferUtils = {
    from: function (data, enc) { return Buf.from(data, enc || 'utf8'); },
    bufToString: function (buf, format) { return toBuf(buf).toString(format || 'utf8'); },
    concat: function (list) { return Buf.concat((list || []).map(function (x) { return toBuf(x); })); },
  };
  var zipUtils = {
    inflate: function (d) { return Buf.from(syncCall('zip', { op: 'inflate', data: B64.encode(toBuf(d)) }), 'base64'); },
    deflate: function (d) { return Buf.from(syncCall('zip', { op: 'deflate', data: B64.encode(toBuf(d)) }), 'base64'); },
    unzip: function (d) { return Buf.from(syncCall('zip', { op: 'unzip', data: B64.encode(toBuf(d)) }), 'base64'); },
    gzip: function (d) { return Buf.from(syncCall('zip', { op: 'gzip', data: B64.encode(toBuf(d)) }), 'base64'); },
  };

  /* ============================== lx.request（走原生 HTTP 代理，绕过 CORS） ============================== */

  function hasHeader(headers, name) {
    name = name.toLowerCase();
    for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === name) return k;
    return '';
  }
  function doRequest(url, options) {
    var method = String(options.method || 'GET').toUpperCase();
    var headers = Object.assign({}, options.headers || {});
    var bodyText = null, bodyBinary = false;
    if (options.form && typeof options.form === 'object') {
      var qs = new URLSearchParams();
      Object.keys(options.form).forEach(function (k) {
        var v = options.form[k];
        if (Array.isArray(v)) v.forEach(function (x) { qs.append(k, String(x)); });
        else if (v !== undefined && v !== null) qs.append(k, String(v));
      });
      bodyText = qs.toString();
      if (!hasHeader(headers, 'Content-Type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (options.body !== undefined && options.body !== null) {
      if (options.body instanceof Uint8Array) {
        bodyText = B64.encode(options.body);
        bodyBinary = true;
      } else if (typeof options.body === 'object') {
        bodyText = JSON.stringify(options.body);
        if (!hasHeader(headers, 'Content-Type')) headers['Content-Type'] = 'application/json';
      } else {
        bodyText = String(options.body);
      }
    }
    // 原生端只解 gzip/deflate：去掉 br，并默认请求压缩
    var aeKey = hasHeader(headers, 'Accept-Encoding');
    if (aeKey) {
      var cleaned = String(headers[aeKey]).replace(/\bbr\b\s*,?/gi, '').replace(/,\s*$/, '').trim();
      headers[aeKey] = cleaned || 'gzip, deflate';
    } else {
      headers['Accept-Encoding'] = 'gzip, deflate';
    }
    var timeout = Math.max(3000, Math.min(60000, Number(options.timeout) || 15000));
    return window.__echoNativeInvoke('sources:http', {
      url: String(url), method: method, headers: headers, body: bodyText, bodyBinary: bodyBinary, timeout: timeout,
    }).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '请求失败');
      var raw = r.bodyBase64 ? Buf.from(r.bodyBase64, 'base64') : new Buf(0);
      var respHeaders = r.headers || {};
      var ct = String(r.contentType || respHeaders['content-type'] || '');
      var isBinary = /^(image|audio|video|application\/octet-stream|application\/pdf)/i.test(ct);
      var body = raw.toString('utf8');
      return {
        resp: {
          statusCode: r.status,
          statusMessage: r.statusMessage || '',
          headers: respHeaders,
          body: isBinary ? raw : body,
          raw: raw,
        },
        body: body,
      };
    });
  }
  function lxRequest(url, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    options = options || {};
    var p = doRequest(url, options);
    if (typeof callback === 'function') {
      p.then(function (r) { callback(null, r.resp, r.body); }, function (err) { callback(err); });
      return;
    }
    return p;
  }

  /* ============================== 脚本元信息解析 ============================== */

  function parseScriptMeta(code, fallbackName) {
    var meta = { name: fallbackName || '未命名音源', description: '', version: '', author: '', homepage: '' };
    var head = String(code || '').slice(0, 2000);
    var block = head.match(/\/\*[\s\S]*?\*\//);
    if (block) {
      block[0].split(/\r?\n/).forEach(function (raw) {
        var line = raw.replace(/^\s*\/?\*+\/?\s?/, '').replace(/\*\/\s*$/, '').trim();
        var m = line.match(/^@?(name|description|desc|version|author|homepage|website)(?:\s*[:：]\s*|\s+)(.+)$/i);
        if (!m) return;
        var key = m[1].toLowerCase(), val = m[2].trim();
        if (key === 'name') meta.name = val;
        else if (key === 'desc' || key === 'description') meta.description = val;
        else if (key === 'version') meta.version = val;
        else if (key === 'author') meta.author = val;
        else if (key === 'homepage' || key === 'website') meta.homepage = val;
      });
    }
    return meta;
  }

  /* ============================== 持久化 ============================== */

  var state = { records: [], instances: new Map(), bootPromise: null };
  var builtinCache = null;
  // 当前保留的内置音源均已实测可用，全部默认启用
  var DISABLED_BUILTIN_IDS = {};

  function readJSON(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v === null ? fallback : v; } catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 存储空间不足时忽略 */ }
  }
  function loadRecords() { var v = readJSON(LS_SOURCES, null); return Array.isArray(v) ? v : null; }
  function saveRecords() {
    writeJSON(LS_SOURCES, state.records.map(function (r) {
      return {
        id: r.id, name: r.name, description: r.description || '', version: r.version || '', author: r.author || '',
        homepage: r.homepage || '', origin: r.origin, enabled: !!r.enabled, subscriptionUrl: r.subscriptionUrl || '',
        platforms: r.platforms || {}, addedAt: r.addedAt, error: r.error || '',
      };
    }));
  }
  function loadCodes() { var v = readJSON(LS_CODES, {}); return (v && typeof v === 'object') ? v : {}; }
  function loadMeta() { var v = readJSON(LS_META, {}); return (v && typeof v === 'object') ? v : {}; }

  /* ============================== 脚本实例（沙箱） ============================== */

  function withTimeout(promise, ms, message) {
    var timer = null;
    var p = Promise.resolve(promise);
    return Promise.race([
      p,
      new Promise(function (_, rej) { timer = setTimeout(function () { rej(new Error(message)); }, ms); }),
    ]).then(
      function (v) { if (timer) clearTimeout(timer); return v; },
      function (e) { if (timer) clearTimeout(timer); throw e; }
    );
  }

  function createInstance(rec, code) {
    var handlers = {};
    var timers = new Set();
    var resolveInit, rejectInit;
    var initedPromise = new Promise(function (res, rej) { resolveInit = res; rejectInit = rej; });
    initedPromise.catch(function () { /* 避免未处理的 rejection 警告 */ });
    var inited = false;

    var lx = {
      EVENT_NAMES: EVENTS,
      env: 'desktop',
      version: '2.0.0',
      currentScriptInfo: {
        name: rec.name || '', description: rec.description || '', version: rec.version || '',
        author: rec.author || '', homepage: rec.homepage || '', rawScript: code,
      },
      on: function (eventName, handler) {
        if (typeof handler !== 'function') return;
        (handlers[eventName] = handlers[eventName] || []).push(handler);
      },
      send: function (eventName, data) {
        if (eventName === EVENTS.inited || eventName === 'inited') {
          if (!inited) { inited = true; resolveInit(data || {}); }
        }
      },
      request: lxRequest,
      utils: {
        crypto: cryptoUtils,
        buffer: bufferUtils,
        zip: zipUtils,
        str2b64: function (s) { return Buf.from(String(s), 'utf8').toString('base64'); },
        b642str: function (s) { return Buf.from(String(s), 'base64').toString('utf8'); },
      },
    };

    var tag = '[source:' + rec.id + ']';
    var log = function () {
      try { console.log.apply(console, [tag].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* ignore */ }
    };
    var warn = function () {
      try { console.warn.apply(console, [tag].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* ignore */ }
    };
    var consoleShim = { log: log, info: log, warn: warn, error: warn, debug: log };
    var setTimeoutShim = function (fn, ms) {
      var args = Array.prototype.slice.call(arguments, 2);
      var id = setTimeout(function () {
        timers.delete(id);
        try { fn.apply(null, args); } catch (e) { warn('timer error', e && e.message); }
      }, ms || 0);
      timers.add(id);
      return id;
    };
    var clearTimeoutShim = function (id) { timers.delete(id); clearTimeout(id); };
    var setIntervalShim = function (fn, ms) {
      var args = Array.prototype.slice.call(arguments, 2);
      var id = setInterval(function () {
        try { fn.apply(null, args); } catch (e) { /* ignore */ }
      }, ms || 0);
      timers.add(id);
      return id;
    };
    var clearIntervalShim = function (id) { timers.delete(id); clearInterval(id); };
    var performanceShim = (window.performance && typeof window.performance.now === 'function') ? window.performance : { now: function () { return Date.now(); } };

    var globalObj = {
      lx: lx, Buffer: Buf, console: consoleShim,
      setTimeout: setTimeoutShim, clearTimeout: clearTimeoutShim, setInterval: setIntervalShim, clearInterval: clearIntervalShim,
      queueMicrotask: function (fn) { Promise.resolve().then(fn); },
      URL: URL, URLSearchParams: URLSearchParams, TextEncoder: TextEncoder, TextDecoder: TextDecoder,
      atob: function (s) { return atob(s); }, btoa: function (s) { return btoa(s); },
      performance: performanceShim,
    };
    globalObj.globalThis = globalObj;
    globalObj.window = globalObj;
    globalObj.self = globalObj;

    var error = null;
    try {
      // 受控作用域执行：脚本只能看到上面注入的 LX 兼容对象，拿不到 Android 桥与页面 DOM
      var fn = new Function(
        'lx', 'Buffer', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
        'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'performance', 'globalThis', 'window', 'self',
        code
      );
      fn.call(
        globalObj, lx, Buf, consoleShim, setTimeoutShim, clearTimeoutShim, setIntervalShim, clearIntervalShim,
        globalObj.queueMicrotask, URL, URLSearchParams, TextEncoder, TextDecoder,
        globalObj.atob, globalObj.btoa, performanceShim, globalObj, globalObj, globalObj
      );
    } catch (e) {
      error = e;
    }

    var cleanup = function () {
      timers.forEach(function (id) { clearTimeout(id); clearInterval(id); });
      timers.clear();
    };
    if (error) {
      cleanup();
      rejectInit(error);
      return { handlers: handlers, ready: initedPromise, cleanup: cleanup, failed: error };
    }
    return { handlers: handlers, ready: initedPromise, cleanup: cleanup };
  }

  function stopInstance(id) {
    var inst = state.instances.get(id);
    if (inst) {
      try { inst.cleanup(); } catch (e) { /* ignore */ }
      state.instances.delete(id);
    }
  }

  async function invokeSource(rec, payload, timeoutMs) {
    var inst = state.instances.get(rec.id);
    if (!inst) throw new Error('音源未启用或未加载');
    var list = inst.handlers[EVENTS.request] || [];
    if (!list.length) throw new Error('音源没有注册 request 处理器');
    var lastErr = null;
    var timeout = timeoutMs || 20000;
    for (var i = 0; i < list.length; i++) {
      var handler = list[i];
      try {
        var sent = false, sentVal;
        var send = function (v) { sent = true; if (sentVal === undefined) sentVal = v; };
        var r = await withTimeout(Promise.resolve().then(function () { return handler(payload, send); }), timeout, '音源响应超时');
        var result = (r !== undefined && r !== null) ? r : (sent ? sentVal : undefined);
        if (result !== undefined && result !== null) return result;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error((lastErr && lastErr.message) || '音源未返回有效结果');
  }

  /* ============================== 音源加载与启动 ============================== */

  async function ensureBuiltin() {
    if (builtinCache) return builtinCache;
    builtinCache = {};
    try {
      var r = await window.__echoNativeInvoke('sources:builtin');
      if (r && r.ok && Array.isArray(r.list)) {
        r.list.forEach(function (x) { if (x && x.id) builtinCache[x.id] = x; });
      }
    } catch (e) { /* 原生未实现该通道时保持为空，后续走内置直连兜底 */ }
    return builtinCache;
  }

  async function getCode(rec) {
    if (rec.origin === 'builtin') {
      await ensureBuiltin();
      var info = builtinCache[rec.id];
      if (!info || !info.code) throw new Error('内置音源脚本缺失');
      return info.code;
    }
    var code = loadCodes()[rec.id] || '';
    if (!code) throw new Error('源脚本文件缺失');
    return code;
  }

  async function loadInstance(rec) {
    stopInstance(rec.id);
    rec.error = '';
    rec.loaded = false;
    rec.platforms = {};
    var code;
    try {
      code = await getCode(rec);
    } catch (e) {
      rec.error = (e && e.message) || String(e);
      if (rec.origin !== 'builtin') rec.enabled = false;
      return false;
    }
    var inst = createInstance(rec, code);
    try {
      var data = await withTimeout(inst.ready, 15000, '音源初始化超时：脚本未发送 inited 事件');
      if (data && data.status === false) throw new Error('音源脚本上报初始化失败 (status=false)');
      inst.platforms = (data && data.sources) || {};
      state.instances.set(rec.id, inst);
      rec.platforms = inst.platforms;
      rec.error = '';
      rec.loaded = true;
      return true;
    } catch (e) {
      try { inst.cleanup(); } catch (e2) { /* ignore */ }
      var msg = (e && e.message) || String(e);
      rec.error = msg.indexOf('加载音源失败') === 0 ? msg : '加载音源失败：' + msg;
      // 内置音源因运行环境/网络暂时失败时保持启用，下次启动自动重试；用户手动停用的不受影响
      if (rec.origin !== 'builtin') rec.enabled = false;
      return false;
    }
  }

  async function boot() {
    await ensureBuiltin();
    var saved = loadRecords() || [];
    // 已从内置清单移除的失效音源，同步从旧数据中清掉，避免残留卡片与回退时报“音源脚本缺失”
    if (Object.keys(builtinCache).length) {
      saved = saved.filter(function (r) { return !(r && r.origin === 'builtin' && !builtinCache[r.id]); });
    }
    state.records = saved;
    var meta = loadMeta();
    var removed = meta.builtinRemoved || {};
    // 把随 APK 打包的内置音源全部登记进来（保持原生返回顺序 = 默认回退顺序），已删除的内置源不再加回
    Object.keys(builtinCache).forEach(function (id) {
      if (removed[id]) return;
      if (state.records.some(function (r) { return r.id === id; })) return;
      var info = builtinCache[id] || {};
      var pm = parseScriptMeta(info.code || '', info.name || id);
      state.records.push({
        id: id, name: pm.name || info.name || id, description: pm.description || info.description || '',
        version: pm.version || info.version || '', author: pm.author || info.author || '', homepage: pm.homepage || info.homepage || '',
        origin: 'builtin', enabled: !DISABLED_BUILTIN_IDS[id], subscriptionUrl: info.subscriptionUrl || '', platforms: {}, addedAt: Date.now(), error: '',
      });
    });
    // 原生返回顺序即最新回退顺序：已有记录中的内置音源按该顺序重排，自定义源位置不动
    var builtinOrder = Object.keys(builtinCache);
    var slots = [];
    for (var si = 0; si < state.records.length; si++) {
      var sr = state.records[si];
      if (sr && sr.origin === 'builtin' && builtinOrder.indexOf(sr.id) >= 0) slots.push(si);
    }
    if (slots.length > 1) {
      var orderedBuiltins = slots.map(function (i) { return state.records[i]; })
        .sort(function (a, b) { return builtinOrder.indexOf(a.id) - builtinOrder.indexOf(b.id); });
      slots.forEach(function (slot, i) { state.records[slot] = orderedBuiltins[i]; });
    }
    var pending = [];
    for (var i = 0; i < state.records.length; i++) {
      var rec = state.records[i];
      if (rec.origin === 'builtin' && DISABLED_BUILTIN_IDS[rec.id]) rec.enabled = false;
      // 旧版本加载失败时会把内置源写成 enabled=false 并持久化错误，这里自动恢复（用户手动停用的没有 error）
      if (rec.origin === 'builtin' && rec.error && !rec.enabled && !DISABLED_BUILTIN_IDS[rec.id]) {
        rec.enabled = true;
        rec.error = '';
      }
      rec.platforms = rec.platforms || {};
      rec.loaded = false;
      if (rec.enabled) pending.push(loadInstance(rec));
    }
    // 各音源实例互相隔离，并行初始化可缩短启动等待
    if (pending.length) await Promise.all(pending);
    saveRecords();
  }

  function ensureBooted() {
    if (!state.bootPromise) state.bootPromise = boot().catch(function (e) {
      try { console.warn('[sources] boot failed:', e && e.message); } catch (e2) { /* ignore */ }
    });
    return state.bootPromise;
  }

  function publicRecord(rec) {
    return {
      id: rec.id, name: rec.name, description: rec.description || '', version: rec.version || '', author: rec.author || '',
      homepage: rec.homepage || '', origin: rec.origin, enabled: !!rec.enabled, subscriptionUrl: rec.subscriptionUrl || '',
      platforms: rec.platforms || {}, addedAt: rec.addedAt, error: rec.error || '',
      loaded: state.instances.has(rec.id) && !!rec.loaded,
    };
  }

  function enabledSourceCandidates(platform, action, exclude) {
    var out = [];
    var skip = Array.isArray(exclude) ? exclude : [];
    for (var i = 0; i < state.records.length; i++) {
      var rec = state.records[i];
      if (!rec.enabled || !rec.loaded || rec.error) continue;
      if (skip.indexOf(rec.id) !== -1) continue;
      var p = rec.platforms && rec.platforms[platform];
      if (!p) continue;
      if (action && Array.isArray(p.actions) && !p.actions.includes(action)) continue;
      if (!state.instances.has(rec.id)) continue;
      out.push(rec);
    }
    return out;
  }

  function firstEnabledSource(platform, action, exclude) {
    return enabledSourceCandidates(platform, action, exclude)[0] || null;
  }

  /* ============================== 结果归一化（与桌面端一致） ============================== */

  function fixCover(u) {
    if (typeof u !== 'string' || !u) return '';
    if (u.indexOf('//') === 0) return 'https:' + u;
    return u;
  }
  function normalizeSearchItem(item, platform) {
    if (!item || typeof item !== 'object') return null;
    var id = item.id != null ? String(item.id) : (item.songmid != null ? String(item.songmid) : '');
    if (!id) return null;
    var info = Object.assign({}, item, item.raw || {}, {
      songmid: id, id: id, source: platform,
      name: item.name || item.title || '', singer: item.singer || item.artist || '',
    });
    var albumText = item.albumName || (typeof item.album === 'string' ? item.album : '') || (typeof info.albumName === 'string' ? info.albumName : '');
    info.albumName = albumText;
    var cover = fixCover(item.img || item.cover || item.pic || info.img || info.pic || '');
    var url = fixCover(item.url || '');
    var duration = Number(item.duration || item.intervalMs || info.duration || 0) || 0;
    if (duration && duration < 1000) duration = duration * 1000;
    return {
      key: platform + ':' + id, source: platform, id: id, name: item.name || item.title || '未知歌曲',
      artist: item.singer || item.artist || '未知歌手', album: albumText,
      duration: duration, cover: cover, url: url || undefined, info: info,
    };
  }

  /* ============================== 通道处理 ============================== */

  async function listSources() {
    await ensureBooted();
    var demo = null;
    try {
      var native = await window.__echoNativeInvoke('sources:list');
      if (Array.isArray(native)) demo = native.find(function (r) { return r && r.id === 'demo'; }) || null;
    } catch (e) { /* ignore */ }
    var out = [];
    if (demo) out.push(demo);
    state.records.forEach(function (rec) { out.push(publicRecord(rec)); });
    return out;
  }

  async function localSearch(data) {
    await ensureBooted();
    var platform = String(data.platform || '');
    var keyword = String(data.keyword || '').trim();
    var limit = Math.max(1, Math.min(50, Number(data.limit) || 30));
    var page = Math.max(1, Number(data.page) || 1);
    if (platform === 'demo' || platform === 'local' || !keyword) return window.__echoNativeInvoke('sources:search', data);
    var exclude = Array.isArray(data.excludeKeys) ? data.excludeKeys : [];
    var excludeSet = {};
    for (var ei = 0; ei < exclude.length && ei < 2000; ei++) excludeSet[String(exclude[ei])] = true;
    // 按启用顺序尝试所有支持搜索的音源，报错或无新结果立刻试下一个；翻页时优先沿用上一页的音源
    var candidates = enabledSourceCandidates(platform, 'search');
    var preferId = String(data.preferSourceId || '');
    if (preferId) {
      candidates = candidates.filter(function (r) { return r.id === preferId; })
        .concat(candidates.filter(function (r) { return r.id !== preferId; }));
    }
    var srcErr = '';
    var lastSrc = null;
    for (var ci = 0; ci < candidates.length; ci++) {
      var rec = candidates[ci];
      try {
        var res = await invokeSource(rec, { source: platform, action: 'search', info: { text: keyword, keyword: keyword, page: page, limit: limit } }, 8000);
        var rawList = Array.isArray(res) ? res : (res && Array.isArray(res.list) ? res.list : []);
        var all = rawList.map(function (it) { return normalizeSearchItem(it, platform); }).filter(Boolean);
        var list = all.filter(function (t) { return !excludeSet[t.key]; });
        var total = res && typeof res.total === 'number' ? res.total : 0;
        var isEnd = !!(res && res.isEnd);
        var hasMore = total > 0 ? page * limit < total : (!isEnd && rawList.length >= Math.min(limit, 20));
        lastSrc = { sourceId: rec.id, sourceName: rec.name, total: total };
        if (list.length) {
          return {
            ok: true, list: list, mode: 'source', sourceId: rec.id, sourceName: rec.name,
            page: page, hasMore: hasMore, total: total || undefined,
          };
        }
      } catch (e) {
        srcErr = (e && e.message) || String(e);
      }
    }
    try {
      var nativeData = Object.assign({}, data, { page: page, limit: limit });
      var fb = await window.__echoNativeInvoke('sources:search', nativeData);
      if (fb && fb.ok && Array.isArray(fb.list)) {
        var fbList = fb.list.filter(function (t) { return t && t.key && !excludeSet[t.key]; });
        if (fbList.length) return Object.assign({}, fb, { list: fbList, page: page, hasMore: true });
        return Object.assign({}, fb, { list: [], page: page, hasMore: false });
      }
      if (lastSrc && !srcErr) {
        return { ok: true, list: [], mode: 'source', sourceId: lastSrc.sourceId, sourceName: lastSrc.sourceName, page: page, hasMore: false };
      }
      return { ok: false, list: [], error: srcErr ? ('音源搜索失败：' + srcErr) : ((fb && fb.error) || '搜索失败') };
    } catch (e) {
      return { ok: false, list: [], error: '音源搜索失败：' + (srcErr || (e && e.message) || '未知错误') };
    }
  }

  async function localResolve(data) {
    await ensureBooted();
    var platform = String(data.platform || '');
    var info = data.info || {};
    if (platform === 'demo' || platform === 'local') return window.__echoNativeInvoke('sources:resolveUrl', data);
    var quality = data.quality || '128k';
    var exclude = Array.isArray(data.exclude) ? data.exclude : [];
    // 命中安卓本地音频缓存时直接播放本地文件，无需再次联网解析
    try {
      var cachedHit = await window.__echoNativeInvoke('audio:cacheLookup', data);
      if (cachedHit && cachedHit.ok && cachedHit.hit && cachedHit.url) return cachedHit;
    } catch (e) { /* 老版本无缓存能力时继续正常解析 */ }
    // 逐个源尝试（短路返回）：某个源解析失败/超时/返回空链接时，立刻尝试下一个源
    var candidates = enabledSourceCandidates(platform, 'musicUrl', exclude);
    var failures = [];
    var startedAt = Date.now();
    for (var ci = 0; ci < candidates.length; ci++) {
      var rec = candidates[ci];
      var remaining = 30000 - (Date.now() - startedAt);
      if (remaining < 1200) { failures.push(rec.name + '：总等待超时'); break; }
      try {
        var res = await invokeSource(rec, { source: platform, action: 'musicUrl', info: { type: quality, quality: quality, musicInfo: info } }, Math.min(9000, remaining));
        var url = typeof res === 'string' ? res : (res && (res.url || res.musicUrl || res.data)) || '';
        if (url && typeof url === 'string') {
          var finalUrl = url.trim();
          try {
            // 后台写入安卓本地音频缓存，下次播放/切歌可直接命中本地文件
            var warm = window.__echoNativeInvoke('audio:cacheWarm', Object.assign({}, data, {
              url: finalUrl, sourceId: rec.id, sourceName: rec.name,
            }));
            if (warm && warm.catch) warm.catch(function () {});
          } catch (e2) { /* ignore */ }
          return { ok: true, url: finalUrl, sourceId: rec.id, sourceName: rec.name, tried: failures.length };
        }
        failures.push(rec.name + '：没有返回可用的播放链接');
      } catch (e) {
        failures.push(rec.name + '：' + ((e && e.message) || String(e)));
      }
    }
    var srcErr = failures.length
      ? (exclude.length ? '已尝试所有可用音源，均无法播放该歌曲（' : '所有可用音源解析失败（共尝试 ' + failures.length + ' 个）：') + failures.slice(0, 4).join('；') + (failures.length > 4 ? '…' : '') + (exclude.length ? '）' : '')
      : '当前没有已启用的音源支持解析该平台播放链接';
    try {
      var fb = await window.__echoNativeInvoke('sources:resolveUrl', data);
      if (fb && fb.ok) return fb;
      return { ok: false, error: failures.length ? srcErr : ('音源解析失败：' + (srcErr || (fb && fb.error) || '未知错误')) };
    } catch (e) {
      return { ok: false, error: failures.length ? srcErr : ('音源解析失败：' + (srcErr || (e && e.message) || '未知错误')) };
    }
  }

  // 预加载：先解析地址，再交给安卓原生下载并写入本地音频缓存，返回可直接播放的本地地址
  async function localAudioPrefetch(data) {
    var platform = String(data.platform || '');
    if (platform === 'demo' || platform === 'local') return { ok: false, cached: false, error: '该音源无需预加载' };
    var res = await localResolve(data);
    if (!res || !res.ok || !res.url) return { ok: false, cached: false, error: (res && res.error) || '无法获取播放链接' };
    if (res.audioCached) return Object.assign({ cached: true }, res);
    if (typeof window.__echoNativeInvoke !== 'function') return Object.assign({ cached: false }, res);
    try {
      var cached = await window.__echoNativeInvoke('audio:prefetch', Object.assign({}, data, {
        url: res.url, sourceId: res.sourceId || '', sourceName: res.sourceName || '',
      }));
      if (cached && cached.ok && cached.url) return cached;
    } catch (e) { /* 预下载失败时退回仅解析地址 */ }
    return Object.assign({ cached: false }, res);
  }

  async function localLyric(data) {
    await ensureBooted();
    var platform = String(data.platform || '');
    var info = data.info || {};
    if (platform === 'demo' || platform === 'local') return window.__echoNativeInvoke('sources:lyric', data);
    // 按启用顺序尝试支持歌词的音源，失败或空歌词则换下一个
    var candidates = enabledSourceCandidates(platform, 'lyric');
    for (var ci = 0; ci < candidates.length; ci++) {
      var rec = candidates[ci];
      try {
        var res = await invokeSource(rec, { source: platform, action: 'lyric', info: { type: data.quality || '128k', quality: data.quality || '128k', musicInfo: info } }, 8000);
        var out = null;
        if (typeof res === 'string' && res.trim()) out = { lyric: res, tlyric: '' };
        else if (res && typeof res === 'object') {
          out = {
            lyric: res.lyric || res.lrc || '', tlyric: res.tlyric || '',
            romalrc: res.romalrc || res.rlyric || res.roma || '',
            yrc: res.yrc || '', ytlrc: res.ytlrc || '', yrlrc: res.yrlrc || '',
          };
        }
        if (out && (out.lyric || out.tlyric)) return Object.assign({ ok: true, sourceId: rec.id }, out);
      } catch (e) { /* 尝试下一个音源 */ }
    }
    return window.__echoNativeInvoke('sources:lyric', data);
  }

  async function setEnabled(data) {
    await ensureBooted();
    var rec = state.records.find(function (r) { return r.id === data.id; });
    if (!rec) return { ok: false, error: '音源不存在' };
    if (data.enabled) {
      rec.enabled = true;
      var ok = await loadInstance(rec);
      saveRecords();
      return { ok: ok, record: publicRecord(rec), error: rec.error || '' };
    }
    stopInstance(rec.id);
    rec.enabled = false;
    rec.error = '';
    rec.loaded = false;
    rec.platforms = {};
    saveRecords();
    return { ok: true, record: publicRecord(rec) };
  }

  async function reloadSource(data) {
    await ensureBooted();
    var rec = state.records.find(function (r) { return r.id === data.id; });
    if (!rec) return { ok: false, error: '音源不存在' };
    rec.enabled = true;
    var ok = await loadInstance(rec);
    saveRecords();
    return { ok: ok, record: publicRecord(rec), error: rec.error || '' };
  }

  async function removeSource(data) {
    await ensureBooted();
    var id = String(data.id || '');
    if (id === 'demo') return { ok: false, error: '内置示例源不可删除' };
    var idx = state.records.findIndex(function (r) { return r.id === id; });
    if (idx < 0) return { ok: false, error: '音源不存在' };
    var rec = state.records[idx];
    stopInstance(id);
    if (rec.origin === 'builtin') {
      var meta = loadMeta();
      if (!meta.builtinRemoved || typeof meta.builtinRemoved !== 'object') meta.builtinRemoved = {};
      meta.builtinRemoved[id] = true;
      if (id === 'fish_music') meta.fishRemoved = true;
      writeJSON(LS_META, meta);
    } else {
      var codes = loadCodes();
      delete codes[id];
      writeJSON(LS_CODES, codes);
    }
    state.records.splice(idx, 1);
    saveRecords();
    return { ok: true };
  }

  async function renameSource(data) {
    await ensureBooted();
    var rec = state.records.find(function (r) { return r.id === data.id; });
    if (!rec) return { ok: false, error: '音源不存在' };
    var name = String(data.name || '').trim();
    if (!name) return { ok: false, error: '名称不能为空' };
    rec.name = name;
    saveRecords();
    return { ok: true, record: publicRecord(rec) };
  }

  /* ------------------------------ 导入脚本 ------------------------------ */

  function randomId() {
    var s = '';
    try {
      var b = Buf.from(syncCall('random', { size: 5 }), 'base64');
      s = hexEncode(b);
    } catch (e) {
      s = Math.random().toString(16).slice(2, 12);
    }
    return 'src_' + s.slice(0, 10);
  }

  async function importSourceCode(opts) {
    var code = String(opts.code || '');
    if (!code.trim()) throw new Error('源脚本内容为空');
    if (code.length > 2 * 1024 * 1024) throw new Error('源脚本过大（超过 2MB）');
    var fallbackName = opts.filename ? String(opts.filename).replace(/\.[^.]+$/, '') : '自定义音源';
    var meta = parseScriptMeta(code, opts.name || fallbackName);
    var id = randomId();
    var codes = loadCodes();
    codes[id] = code;
    try { writeJSON(LS_CODES, codes); } catch (e) { throw new Error('保存脚本失败：本地存储空间不足'); }
    var rec = {
      id: id, name: meta.name || fallbackName, description: meta.description || '', version: meta.version || '',
      author: meta.author || '', homepage: meta.homepage || '', origin: opts.origin || 'file', enabled: true,
      subscriptionUrl: opts.subscriptionUrl || '', platforms: {}, addedAt: Date.now(), error: '',
    };
    state.records.push(rec);
    var ok = await loadInstance(rec);
    saveRecords();
    return { ok: ok, record: publicRecord(rec), error: rec.error || '' };
  }

  function pickScriptFile() {
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = '.js,text/javascript,application/javascript,text/plain';
      input.style.display = 'none';
      (document.body || document.documentElement).appendChild(input);
      var settled = false;
      var finish = function (v) {
        if (settled) return;
        settled = true;
        try { input.remove(); } catch (e) { /* ignore */ }
        resolve(v);
      };
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) { finish({ ok: false, cancelled: true }); return; }
        var reader = new FileReader();
        reader.onload = function () { finish({ ok: true, code: String(reader.result || ''), name: f.name || '自定义音源.js' }); };
        reader.onerror = function () { finish({ ok: false, error: '读取脚本文件失败' }); };
        reader.readAsText(f, 'utf-8');
      });
      // 部分 WebView 在用户取消选择时不会触发 change，用窗口重新聚焦兜底
      window.addEventListener('focus', function onFocus() {
        window.removeEventListener('focus', onFocus);
        setTimeout(function () {
          if (!settled && (!input.files || !input.files.length)) finish({ ok: false, cancelled: true });
        }, 900);
      }, { once: true });
      try { input.click(); } catch (e) { finish({ ok: false, error: '无法打开文件选择器' }); }
    });
  }

  async function importFile() {
    await ensureBooted();
    var picked = await pickScriptFile();
    if (!picked.ok) return picked.error ? { ok: false, error: picked.error } : { ok: false, cancelled: true };
    try {
      return await importSourceCode({ code: picked.code, origin: 'file', filename: picked.name });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  async function fetchScriptText(url) {
    var r = await doRequest(url, { headers: { 'User-Agent': UA, 'Accept': '*/*' }, timeout: 20000 });
    if (r.resp.statusCode < 200 || r.resp.statusCode >= 400) throw new Error('拉取订阅失败，HTTP ' + r.resp.statusCode);
    return r.body;
  }

  async function importUrl(data) {
    await ensureBooted();
    var url = String(data.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '订阅地址需以 http(s):// 开头' };
    try {
      var text = await fetchScriptText(url);
      var finalUrl = url;
      // 兼容 {"url":"…"} 形式的订阅跳转
      if (/^\s*\{/.test(text)) {
        try {
          var j = JSON.parse(text);
          if (j && typeof j.url === 'string' && /^https?:\/\//i.test(j.url)) {
            finalUrl = j.url;
            text = await fetchScriptText(j.url);
          }
        } catch (e) { /* 不是 JSON，按脚本处理 */ }
      }
      return await importSourceCode({ code: text, origin: 'url', subscriptionUrl: finalUrl });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /* ============================== 注册本地通道拦截 ============================== */

  window.__echoLocalInvoke = function (channel, data) {
    data = data || {};
    switch (channel) {
      case 'sources:list': return listSources();
      case 'sources:search': return localSearch(data);
      case 'sources:resolveUrl': return localResolve(data);
      case 'audio:prefetch': return localAudioPrefetch(data);
      case 'sources:lyric': return localLyric(data);
      case 'sources:setEnabled': return setEnabled(data);
      case 'sources:reload': return reloadSource(data);
      case 'sources:remove': return removeSource(data);
      case 'sources:rename': return renameSource(data);
      case 'sources:importFile': return importFile();
      case 'sources:importUrl': return importUrl(data);
      default: return undefined;
    }
  };

  // 页面空闲后预热音源（首次进入自定义源页面时无需再等待）
  var kick = function () { ensureBooted(); };
  if (document.readyState === 'complete') setTimeout(kick, 600);
  else window.addEventListener('load', function () { setTimeout(kick, 600); }, { once: true });
})();
