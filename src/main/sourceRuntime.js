const vm = require('vm');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const { URL } = require('url');

const EVENTS = {
  request: 'request', inited: 'inited', updateAlert: 'updateAlert', showUpdateAlert: 'showUpdateAlert',
  getSetting: 'getSetting', saveSetting: 'saveSetting', openDevTools: 'openDevTools', dialog: 'dialog',
};

/* ------------------------------ lx.request ------------------------------ */
function rawRequest(urlStr, options, redirects) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new Error('无效的请求地址: ' + urlStr)); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('仅支持 http/https 请求'));
    const method = String(options.method || 'GET').toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    let bodyBuf = null;
    if (options.form && typeof options.form === 'object') {
      const qs = new URLSearchParams();
      for (const k of Object.keys(options.form)) {
        const v = options.form[k];
        if (Array.isArray(v)) v.forEach(x => qs.append(k, String(x)));
        else if (v !== undefined && v !== null) qs.append(k, String(v));
      }
      bodyBuf = Buffer.from(qs.toString());
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (options.body !== undefined && options.body !== null) {
      if (Buffer.isBuffer(options.body)) bodyBuf = options.body;
      else if (typeof options.body === 'object') {
        bodyBuf = Buffer.from(JSON.stringify(options.body));
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
      } else bodyBuf = Buffer.from(String(options.body));
    }
    if (bodyBuf) headers['Content-Length'] = bodyBuf.length;
    if (!headers['Accept-Encoding'] && !headers['accept-encoding']) headers['Accept-Encoding'] = 'gzip, deflate, br';
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined,
      path: u.pathname + u.search, method, headers,
    }, res => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && (redirects || 0) < 6) {
        res.resume();
        let next = new URL(res.headers.location, u).toString();
        const nextOpt = Object.assign({}, options);
        if (status === 303) { nextOpt.method = 'GET'; nextOpt.body = undefined; nextOpt.form = undefined; }
        return rawRequest(next, nextOpt, (redirects || 0) + 1).then(resolve, reject);
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      stream.on('data', c => chunks.push(c));
      stream.on('end', () => {
        const buf = Buffer.concat(chunks);
        const isBinary = /^(image|audio|video|application\/octet-stream|application\/pdf)/i.test(String(res.headers['content-type'] || ''));
        const body = buf.toString('utf8');
        resolve({
          resp: { statusCode: status, statusMessage: res.statusMessage || '', headers: res.headers, body: isBinary ? buf : body, raw: buf },
          body,
        });
      });
      stream.on('error', reject);
    });
    req.setTimeout(options.timeout || 15000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function lxRequest(url, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  options = options || {};
  const p = rawRequest(url, options, 0).then(r => r);
  if (typeof callback === 'function') {
    p.then(r => callback(null, r.resp, r.body), err => callback(err));
    return;
  }
  return p;
}

/* ------------------------------ lx.utils ------------------------------ */
function toBuf(v, enc) {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  return Buffer.from(String(v == null ? '' : v), enc || 'utf8');
}
function keyBuf(k) {
  if (Buffer.isBuffer(k)) return k;
  if (k && k.type === 'Buffer' && Array.isArray(k.data)) return Buffer.from(k.data);
  return Buffer.from(String(k), 'utf8');
}
const cryptoUtils = {
  md5(data) { return crypto.createHash('md5').update(toBuf(data)).digest('hex'); },
  sha1(data) { return crypto.createHash('sha1').update(toBuf(data)).digest('hex'); },
  sha256(data) { return crypto.createHash('sha256').update(toBuf(data)).digest('hex'); },
  randomBytes(size) { return crypto.randomBytes(size || 8); },
  aesEncrypt(buffer, mode, key, iv) {
    const m = String(mode || 'aes-128-cbc').toLowerCase();
    const algo = /^aes-\d+/.test(m) ? m : 'aes-128-' + m.replace(/^aes-/, '');
    const cipher = crypto.createCipheriv(algo, keyBuf(key), iv ? keyBuf(iv) : null);
    return Buffer.concat([cipher.update(toBuf(buffer)), cipher.final()]);
  },
  aesDecrypt(buffer, mode, key, iv) {
    const m = String(mode || 'aes-128-cbc').toLowerCase();
    const algo = /^aes-\d+/.test(m) ? m : 'aes-128-' + m.replace(/^aes-/, '');
    const decipher = crypto.createDecipheriv(algo, keyBuf(key), iv ? keyBuf(iv) : null);
    return Buffer.concat([decipher.update(toBuf(buffer)), decipher.final()]);
  },
  rsaEncrypt(buffer, key, padding) {
    const pad = padding === 'none' || padding === 3 ? crypto.constants.RSA_NO_PADDING : crypto.constants.RSA_PKCS1_PADDING;
    const pem = String(key).includes('BEGIN') ? key : `-----BEGIN PUBLIC KEY-----\n${String(key).replace(/(.{64})/g, '$1\n')}\n-----END PUBLIC KEY-----`;
    return crypto.publicEncrypt({ key: pem, padding: pad }, toBuf(buffer));
  },
  base64Encode(data) { return toBuf(data).toString('base64'); },
  base64Decode(str) { return Buffer.from(String(str || ''), 'base64').toString('utf8'); },
};
const bufferUtils = {
  from(data, enc) { return Buffer.from(data, enc || 'utf8'); },
  bufToString(buf, format) { return toBuf(buf).toString(format || 'utf8'); },
  concat(list) { return Buffer.concat((list || []).map(x => toBuf(x))); },
};

/* ------------------------------ manager ------------------------------ */
class SourceManager {
  constructor({ onEvent } = {}) {
    this.instances = new Map();
    this.onEvent = onEvent || (() => {});
  }

  _createInstance(def) {
    const manager = this;
    const handlers = {};
    const timers = new Set();
    let resolveInited, rejectInited;
    const initedPromise = new Promise((res, rej) => { resolveInited = res; rejectInited = rej; });
    let inited = false;

    const emit = (type, data) => { try { manager.onEvent(type, data); } catch (e) { /* ignore */ } };
    const lx = {
      EVENT_NAMES: EVENTS,
      env: 'desktop',
      version: '2.0.0',
      currentScriptInfo: {
        name: def.name || '', description: def.description || '', version: def.version || '',
        author: def.author || '', homepage: def.homepage || '', rawScript: def.code || '',
      },
      on(eventName, handler) {
        if (typeof handler !== 'function') return;
        (handlers[eventName] = handlers[eventName] || []).push(handler);
      },
      send(eventName, data) {
        if (eventName === EVENTS.inited) {
          if (!inited) { inited = true; resolveInited(data || {}); }
        } else if (eventName === EVENTS.updateAlert) {
          emit('alert', { id: def.id, data });
        }
      },
      request: lxRequest,
      utils: {
        crypto: cryptoUtils,
        buffer: bufferUtils,
        zip: { inflate: zlib.inflateSync, deflate: zlib.deflateSync, unzip: zlib.gunzipSync, gzip: zlib.gzipSync },
        str2b64: s => Buffer.from(String(s), 'utf8').toString('base64'),
        b642str: s => Buffer.from(String(s), 'base64').toString('utf8'),
      },
    };
    const sandbox = {
      lx,
      console: (() => {
        const tag = '[source:' + def.id + ']';
        const noop = () => {};
        const out = (...a) => console.log(tag, ...a);
        const err = (...a) => console.warn(tag, ...a);
        return {
          log: out, info: out, debug: out, warn: err, error: err,
          group: out, groupCollapsed: out, groupEnd: noop, table: out,
          time: noop, timeEnd: noop, trace: out, dir: out, count: noop, assert: noop,
        };
      })(),
      Buffer, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, performance,
      setTimeout: (fn, ms, ...args) => { const id = setTimeout(() => { timers.delete(id); try { fn(...args); } catch (e) { console.warn('[source] timer error', e.message); } }, ms); timers.add(id); return id; },
      clearTimeout: id => { timers.delete(id); clearTimeout(id); },
      setInterval: (fn, ms, ...args) => { const id = setInterval(() => { try { fn(...args); } catch (e) { /* ignore */ } }, ms); timers.add(id); return id; },
      clearInterval: id => { timers.delete(id); clearInterval(id); },
      queueMicrotask,
      globalThis: null,
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    let error = null;
    try {
      vm.runInContext(def.code, ctx, { filename: (def.name || def.id || 'source') + '.js', timeout: 8000 });
    } catch (e) {
      error = e;
    }
    const cleanup = () => { for (const id of timers) { clearTimeout(id); clearInterval(id); } timers.clear(); };
    if (error) { cleanup(); return { def, handlers, ready: Promise.reject(error), cleanup }; }

    const ready = Promise.race([
      initedPromise.then(data => {
        if (data && data.status === false) throw new Error('音源脚本上报初始化失败 (status=false)');
        return data || {};
      }),
      new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('音源初始化超时：脚本未发送 inited 事件')), 9000); t.unref && t.unref(); }),
    ]).catch(err => { cleanup(); throw err; });

    return { def, handlers, ready, cleanup };
  }

  async load(def) {
    this.stop(def.id);
    const inst = this._createInstance(def);
    let initedData;
    try {
      initedData = await inst.ready;
    } catch (e) {
      throw new Error('加载音源失败：' + (e && e.message ? e.message : e));
    }
    inst.inited = initedData || {};
    inst.platforms = (initedData && initedData.sources) || {};
    this.instances.set(def.id, inst);
    return { platforms: inst.platforms };
  }

  stop(id) {
    const inst = this.instances.get(id);
    if (inst) { try { inst.cleanup(); } catch (e) { /* ignore */ } this.instances.delete(id); }
  }

  stopAll() {
    for (const id of Array.from(this.instances.keys())) this.stop(id);
  }

  has(id) { return this.instances.has(id); }

  info(id) {
    const inst = this.instances.get(id);
    return inst ? { platforms: inst.platforms || {} } : null;
  }

  async invoke(id, payload, timeout) {
    const inst = this.instances.get(id);
    if (!inst) throw new Error('音源未启用或未加载');
    const list = inst.handlers[EVENTS.request] || [];
    if (!list.length) throw new Error('音源没有注册 request 处理器');
    let lastErr = null;
    const timeoutMs = timeout || 20000;
    for (const handler of list) {
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => handler(payload)),
          new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('音源响应超时')), timeoutMs); t.unref && t.unref(); }),
        ]);
        if (result !== undefined && result !== null) return result;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error((lastErr && lastErr.message) || '音源未返回有效结果');
  }
}

function parseScriptMeta(code, fallbackName) {
  const meta = { name: fallbackName || '未命名音源', description: '', version: '', author: '', homepage: '' };
  const head = String(code || '').slice(0, 2000);
  const block = head.match(/\/\*[\s\S]*?\*\//);
  if (block) {
    for (const raw of block[0].split(/\r?\n/)) {
      const line = raw.replace(/^\s*\/?\*+\/?\s?/, '').replace(/\*\/\s*$/, '').trim();
      const m = line.match(/^@?(name|description|desc|version|author|homepage|website)(?:\s*[:：]\s*|\s+)(.+)$/i);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key === 'name') meta.name = val;
      else if (key === 'desc' || key === 'description') meta.description = val;
      else if (key === 'version') meta.version = val;
      else if (key === 'author') meta.author = val;
      else if (key === 'homepage' || key === 'website') meta.homepage = val;
    }
  }
  return meta;
}

module.exports = { SourceManager, EVENTS, parseScriptMeta };
