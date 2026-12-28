/* 网易云账号：扫码登录 + 心动模式接口（weapi），桌面端与安卓 WebView 共用
 * - 桌面端：加密与请求由主进程 netease:weapi 通道完成，会话通过 netease:session* 通道加密保存
 * - 安卓端：渲染层用 EchoNative.syncCall('aes') + BigInt RSA 构造 weapi 参数，经 sources:http 发送，会话存 Android Keystore 加密存储
 */
(function () {
  'use strict';
  window.E = window.E || {};

  const SESSION_KEY = 'music.netease.session.v1';
  const API_BASE = 'https://music.163.com/weapi/';
  const PRESET_KEY = '0CoJUm6Qyw8W8jud';
  const IV = '0102030405060708';
  const PUBKEY = '010001';
  const MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
  const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const COOKIE_ATTRS = { path: 1, domain: 1, expires: 1, 'max-age': 1, secure: 1, httponly: 1, samesite: 1, priority: 1, version: 1, comment: 1 };

  let session = null; // { anon, cookie, profile:{uid,nickname,avatarUrl}, pid, invalid, updatedAt }
  let changeListeners = [];
  let readyResolve = null;

  /* ------------------------------ 基础工具 ------------------------------ */
  function isMobile() {
    return !!(window.__ECHO_MOBILE__ || window.EchoNative);
  }
  function randomString(n, alphabet) {
    let out = '';
    const arr = new Uint8Array(n);
    try { (window.crypto || window.msCrypto).getRandomValues(arr); } catch (e) { for (let i = 0; i < n; i++) arr[i] = Math.floor(Math.random() * 256); }
    for (let i = 0; i < n; i++) out += alphabet[arr[i] % alphabet.length];
    return out;
  }
  function randomHex(len) {
    return randomString(len, '0123456789abcdef');
  }
  function utf8Bytes(str) {
    return new TextEncoder().encode(String(str));
  }
  function bytesToB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function b64ToBytes(b64) {
    const s = atob(String(b64 || ''));
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }
  function b64ToUtf8(b64) {
    return new TextDecoder('utf-8').decode(b64ToBytes(b64));
  }
  function parseCookie(str) {
    const map = {};
    String(str || '').split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i <= 0) return;
      const k = p.slice(0, i).trim();
      const v = p.slice(i + 1).trim();
      if (k && !COOKIE_ATTRS[k.toLowerCase()]) map[k] = v;
    });
    return map;
  }
  function joinCookie(map) {
    return Object.keys(map).map(k => k + '=' + map[k]).join('; ');
  }
  function takeCookie(str, map) {
    String(str || '').split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i <= 0) return;
      const k = p.slice(0, i).trim();
      const v = p.slice(i + 1).trim();
      if (!k || COOKIE_ATTRS[k.toLowerCase()]) return;
      if (v) map[k] = v; else delete map[k];
    });
  }
  function applyCookieUpdates(baseCookie, setCookies, extra) {
    const map = parseCookie(baseCookie);
    (setCookies || []).forEach(sc => takeCookie(String(sc).split(';')[0], map));
    if (Array.isArray(extra)) extra.forEach(x => takeCookie(x, map));
    else if (extra) takeCookie(extra, map);
    return joinCookie(map);
  }
  function buildCookieHeader() {
    const map = Object.assign({}, parseCookie(session && session.anon), parseCookie(session && session.cookie));
    return joinCookie(map);
  }

  /* ---------------------------------- MD5（用于申请匿名 token） ---------------------------------- */
  function md5Bytes(bytes) {
    const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    const data = Array.from(bytes || []);
    const bitLen = data.length * 8;
    data.push(0x80);
    while (data.length % 64 !== 56) data.push(0);
    const lo = bitLen >>> 0, hi = Math.floor(bitLen / 4294967296) >>> 0;
    data.push(lo & 255, (lo >>> 8) & 255, (lo >>> 16) & 255, (lo >>> 24) & 255, hi & 255, (hi >>> 8) & 255, (hi >>> 16) & 255, (hi >>> 24) & 255);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < data.length; off += 64) {
      const M = new Uint32Array(16);
      for (let i = 0; i < 16; i++) M[i] = (data[off + i * 4] | (data[off + i * 4 + 1] << 8) | (data[off + i * 4 + 2] << 16) | (data[off + i * 4 + 3] << 24)) >>> 0;
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16);
    [a0, b0, c0, d0].forEach((v, i) => {
      out[i * 4] = v & 255; out[i * 4 + 1] = (v >>> 8) & 255; out[i * 4 + 2] = (v >>> 16) & 255; out[i * 4 + 3] = (v >>> 24) & 255;
    });
    return out;
  }

  /* 申请匿名 token（MUSIC_A）：没有它时扫码状态接口会被风控拦截（-462 / 请完成验证操作） */
  function hasGuestToken() {
    return /(?:^|;\s*)MUSIC_A=/.test((session && session.anon) || '');
  }
  async function ensureGuestToken() {
    if (!session) session = {};
    if (!session.anon) session.anon = makeAnonCookie();
    if (hasGuestToken()) return;
    const XOR = '3go8&$8*3*3h0k(2)2';
    let last = null;
    // 接口偶发返回 code=400（频率限制），换一个设备号重试几次
    for (let attempt = 0; attempt < 4; attempt++) {
      const deviceId = randomHex(52).toUpperCase();
      const devBytes = utf8Bytes(deviceId);
      let xored = '';
      for (let i = 0; i < devBytes.length; i++) xored += String.fromCharCode(devBytes[i] ^ XOR.charCodeAt(i % XOR.length));
      const encodedId = bytesToB64(utf8Bytes(deviceId + ' ' + bytesToB64(md5Bytes(utf8Bytes(xored)))));
      const r = await request('register/anonimous', { username: encodedId }, session.anon || '');
      const j = r.json || {};
      last = j;
      const merged = applyCookieUpdates(session.anon, r.setCookie, j.cookie);
      if (/(?:^|;\s*)MUSIC_A=/.test(merged)) {
        session.anon = merged;
        await persist();
        return;
      }
      await new Promise(res => setTimeout(res, 900));
    }
    throw new Error((last && (last.message || last.msg)) || ('申请匿名访问凭据失败（code=' + (last && last.code) + '）'));
  }

  /* 匿名设备 cookie：缺少这些字段时网易云会以 -462 风控拒绝下发二维码 */
  function makeAnonCookie() {
    const nuid = randomHex(32).toUpperCase();
    const now = Date.now();
    return [
      'os=pc',
      'appver=3.0.18.203152',
      'osver=Microsoft-Windows-10-Professional-build-22631-64bit',
      'channel=netease',
      '_ntes_nuid=' + nuid,
      '_ntes_nnid=' + nuid + ',' + now,
      'WNMCID=' + randomString(6, 'abcdefghijklmnopqrstuvwxyz') + '.' + now + '.01.0',
      'WEVNSM=1.0.0',
      'NMTID=' + randomHex(32),
    ].join('; ');
  }

  function status() {
    const ck = (session && session.cookie) || '';
    const hasU = /(?:^|;\s*)MUSIC_U=/.test(ck);
    const invalid = !!(session && session.invalid);
    const loggedIn = hasU && !invalid;
    return {
      loggedIn: loggedIn,
      invalid: invalid && hasU,
      profile: loggedIn && session.profile ? session.profile : null,
      pid: loggedIn && session.pid ? String(session.pid) : '',
    };
  }
  function isLoggedIn() { return status().loggedIn; }
  function notify() {
    changeListeners.forEach(fn => { try { fn(status()); } catch (e) { /* ignore */ } });
  }
  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    changeListeners.push(fn);
    return function () { changeListeners = changeListeners.filter(x => x !== fn); };
  }

  /* ------------------------------ 安卓端安全存储（Android Keystore AES-GCM） ------------------------------ */
  function mobileSecretInvoke(op, key, value) {
    if (!(window.echoAPI && window.echoAPI.invoke)) return Promise.resolve(null);
    const payload = { key: key };
    if (value !== undefined) payload.value = value;
    return window.echoAPI.invoke('secret:' + op, payload).catch(() => null);
  }
  async function mobileSecretSet(key, value) {
    const r = await mobileSecretInvoke('set', key, value);
    return !!(r && r.ok);
  }
  async function mobileSecretGet(key) {
    const r = await mobileSecretInvoke('get', key);
    return (r && r.ok && typeof r.value === 'string') ? r.value : null;
  }
  async function mobileSecretDelete(key) {
    const r = await mobileSecretInvoke('delete', key);
    return !!(r && r.ok);
  }

  async function persist() {
    try {
      const payload = JSON.stringify(session || {});
      if (isMobile()) {
        const saved = await mobileSecretSet(SESSION_KEY, payload);
        try {
          if (saved) localStorage.removeItem(SESSION_KEY);
          else localStorage.setItem(SESSION_KEY, payload); // Keystore 不可用时退回旧存储，避免登录态丢失
        } catch (e2) { /* ignore */ }
      } else if (window.echoAPI && window.echoAPI.invoke) {
        await window.echoAPI.invoke('netease:sessionSet', session || {});
      }
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------ weapi 加密（安卓端本地完成） ------------------------------ */
  function modPow(base, exp, mod) {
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
  function rsaEncrypt(secKey) {
    if (typeof BigInt === 'undefined') throw new Error('当前系统 WebView 版本过低，请升级 Android System WebView 后重试');
    const rev = BufferLikeReverseHex(secKey);
    const m = BigInt('0x' + (rev || '0'));
    const out = modPow(m, BigInt('0x' + PUBKEY), BigInt('0x' + MODULUS)).toString(16);
    return out.padStart(256, '0');
  }
  function BufferLikeReverseHex(str) {
    const bytes = utf8Bytes(str);
    let hex = '';
    for (let i = bytes.length - 1; i >= 0; i--) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return hex;
  }
  function aesEncryptMobile(text, keyStr) {
    const payload = {
      enc: true,
      mode: 'aes-128-cbc',
      key: bytesToB64(utf8Bytes(keyStr)),
      iv: bytesToB64(utf8Bytes(IV)),
      data: bytesToB64(utf8Bytes(text)),
    };
    const raw = window.EchoNative.syncCall('aes', JSON.stringify(payload));
    let r = null;
    try { r = JSON.parse(raw); } catch (e) { r = null; }
    if (!r || !r.ok) throw new Error((r && r.error) || 'AES 加密失败');
    return r.data;
  }
  async function mobileWeapi(path, data, cookieOverride) {
    const json = JSON.stringify(data || {});
    const secKey = randomString(16, BASE62);
    const params = aesEncryptMobile(aesEncryptMobile(json, PRESET_KEY), secKey);
    const encSecKey = rsaEncrypt(secKey);
    const body = 'params=' + encodeURIComponent(params) + '&encSecKey=' + encodeURIComponent(encSecKey);
    const res = await window.__echoNativeInvoke('sources:http', {
      url: API_BASE + String(path || '').replace(/^\/+/, ''),
      method: 'POST',
      timeout: 15000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
        'Referer': 'https://music.163.com/',
        'Origin': 'https://music.163.com',
        'Cookie': cookieOverride != null ? cookieOverride : buildCookieHeader(),
      },
      body: body,
    });
    if (!res || !res.ok) throw new Error((res && res.error) || '网络请求失败');
    const text = res.bodyBase64 ? b64ToUtf8(res.bodyBase64) : '';
    return { status: res.status, text: text, setCookie: Array.isArray(res.setCookie) ? res.setCookie : [] };
  }
  async function desktopWeapi(path, data, cookieOverride) {
    const res = await window.echoAPI.invoke('netease:weapi', {
      path: String(path || '').replace(/^\/+/, ''),
      data: data || {},
      cookie: cookieOverride != null ? cookieOverride : buildCookieHeader(),
    });
    if (!res || !res.ok) throw new Error((res && res.error) || '网络请求失败');
    return { status: res.status, text: res.text || '', setCookie: Array.isArray(res.setCookie) ? res.setCookie : [] };
  }
  async function request(path, data, cookieOverride) {
    const res = isMobile() ? await mobileWeapi(path, data, cookieOverride) : await desktopWeapi(path, data, cookieOverride);
    let json = null;
    try { json = res.text ? JSON.parse(res.text) : null; } catch (e) { json = null; }
    return { status: res.status, text: res.text, json: json || {}, setCookie: res.setCookie || [] };
  }

  /* ------------------------------ 会话加载 / 登录 / 资料 ------------------------------ */
  async function fetchProfile() {
    const r = await request('w/nuser/account/get', {});
    const j = r.json || {};
    const p = j.profile || (j.data && j.data.profile) || null;
    if (!p) {
      if (j.code === 301 || j.code === 302) {
        session.invalid = true;
        await persist();
      }
      return null;
    }
    const uid = p.userId != null ? p.userId : p.uid;
    let avatar = String(p.avatarUrl || '');
    if (avatar) {
      avatar = avatar.replace(/^http:/, 'https:');
      if (!/[?]/.test(avatar)) avatar += '?param=120y120';
    }
    session.invalid = false;
    return {
      uid: uid != null ? String(uid) : '',
      nickname: p.nickname || '',
      avatarUrl: avatar,
    };
  }

  async function loadInitial() {
    try {
      if (isMobile()) {
        const raw = await mobileSecretGet(SESSION_KEY);
        if (raw) {
          try { session = JSON.parse(raw); } catch (e2) { session = null; }
        } else {
          // 首启迁移：把旧版 localStorage 中的明文会话搬进 Android Keystore 并删除旧键
          let legacy = null;
          try { legacy = localStorage.getItem(SESSION_KEY); } catch (e3) { legacy = null; }
          if (legacy) {
            try {
              session = JSON.parse(legacy);
              const migrated = await mobileSecretSet(SESSION_KEY, legacy);
              if (migrated) { try { localStorage.removeItem(SESSION_KEY); } catch (e4) { /* ignore */ } }
            } catch (e5) { session = null; }
          }
        }
      } else if (window.echoAPI && window.echoAPI.invoke) {
        session = await window.echoAPI.invoke('netease:sessionGet');
      }
    } catch (e) { session = null; }
    try {
      if (!session || typeof session !== 'object') session = null;
      const hasCred = !!(session && session.cookie && /(?:^|;\s*)MUSIC_U=/.test(session.cookie));
      // 已有登录凭据但缺少昵称等资料时补拉一次
      if (hasCred && !session.profile) {
        try {
          const p = await fetchProfile();
          if (p) { session.profile = p; await persist(); }
        } catch (e) { /* ignore */ }
      }
      // 启动时若还没记录「我喜欢的音乐」歌单 ID，主动拉取一次并持久化
      if (isLoggedIn() && !session.pid) {
        try { await getPlaylistId(); } catch (e) { /* ignore */ }
      }
    } finally {
      if (readyResolve) { readyResolve(status()); readyResolve = null; }
      if (status().loggedIn || status().invalid) notify();
    }
  }
  const ready = new Promise(res => { readyResolve = res; });

  function makeQrSvg(text) {
    try {
      if (typeof window.qrcode !== 'function') return '';
      const qr = window.qrcode(0, 'M');
      qr.addData(String(text));
      qr.make();
      return qr.createSvgTag({ cellSize: 5, margin: 6, scalable: true });
    } catch (e) { return ''; }
  }

  /* 获取扫码登录二维码：返回 { key, qrurl, qrImage(svg) } */
  async function loginQrStart() {
    await ready;
    if (!session) session = {};
    if (!session.anon) { session.anon = makeAnonCookie(); await persist(); }
    await ensureGuestToken();
    const r = await request('login/qrcode/unikey', { type: 3 });
    const j = r.json || {};
    // 合并服务端下发的匿名 cookie（如 __csrf / NMTID），保证后续轮询携带同一套匿名身份
    if (r.setCookie && r.setCookie.length) {
      const merged = applyCookieUpdates(session.anon || '', r.setCookie, j.cookie);
      if (merged && merged !== session.anon) { session.anon = merged; await persist(); }
    }
    if (Number(j.code) !== 200) {
      if (Number(j.code) === -462) throw new Error('网易云接口触发网络风控（-462），请稍后再试；若持续失败可尝试切换网络');
      throw new Error(j.message || j.msg || ('获取二维码失败（code=' + j.code + '）'));
    }
    const key = j.unikey || (j.data && j.data.unikey);
    if (!key) throw new Error('二维码 key 为空，请重试');
    const qrurl = 'https://music.163.com/login?codekey=' + encodeURIComponent(key);
    return { key: key, qrurl: qrurl, qrImage: makeQrSvg(qrurl) };
  }

  /* 轮询扫码状态：返回 { code: 800/801/802/803, message, ok?, profile?, needLogin? }
   * 800 二维码过期 | 801 等待扫码 | 802 已扫码待确认 | 803 登录成功 */
  async function loginQrPoll(key) {
    await ready;
    if (!key) return { code: 800, message: '二维码已失效' };
    const r = await request('login/qrcode/client/login', { key: key, type: 3, timestamp: Date.now() });
    const j = r.json || {};
    let code = Number(j.code);
    if (!code && j.success === true) code = 803;
    if (code !== 803) {
      // 轮询过程中服务端也会刷新匿名 cookie，合并后继续使用
      if (r.setCookie && r.setCookie.length && session) {
        const merged = applyCookieUpdates(session.anon || '', r.setCookie, j.cookie);
        if (merged && merged !== session.anon) { session.anon = merged; await persist(); }
      }
      if (code === -462) {
        return { code: -462, message: (j.message || j.data && j.data.blockText || '触发网易云安全验证') + '，正在重试…' };
      }
      return { code: code || 801, message: j.message || j.msg || '' };
    }
    if (!session) session = {};
    let cookieStr = applyCookieUpdates(session.cookie || '', r.setCookie, j.cookie);
    // 部分情况下登录凭据只在响应头里：-462 或没有 MUSIC_U 时视为失败，避免误报成功
    if (!/(?:^|;\s*)MUSIC_U=/.test(cookieStr)) {
      return { code: 800, ok: false, message: '登录响应中没有获取到凭据（MUSIC_U），请刷新二维码重试' };
    }
    session.cookie = cookieStr;
    session.invalid = false;
    session.pid = '';
    session.profile = null;
    await persist();
    let profile = null;
    try { profile = await fetchProfile(); } catch (e) { profile = null; }
    if (profile) {
      session.profile = profile;
      // 登录完成后立刻获取「我喜欢的音乐」歌单 ID，随会话保存
      try { await getPlaylistId(true); } catch (e) { /* ignore */ }
    }
    session.updatedAt = Date.now();
    await persist();
    notify();
    return { code: 803, ok: true, profile: profile || session.profile || null, pid: session.pid || '', message: j.message || '登录成功' };
  }

  async function logout() {
    await ready;
    const anon = session && session.anon;
    session = anon ? { anon: anon } : null;
    if (isMobile()) {
      try { await mobileSecretDelete(SESSION_KEY); } catch (e) { /* ignore */ }
      try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
      if (session) await persist();
    } else if (window.echoAPI && window.echoAPI.invoke) {
      try { await window.echoAPI.invoke('netease:sessionClear'); } catch (e) { /* ignore */ }
      if (session) { try { await window.echoAPI.invoke('netease:sessionSet', session); } catch (e) { /* ignore */ } }
    }
    notify();
  }

  async function refreshAccount() {
    await ready;
    if (!isLoggedIn()) return status();
    try {
      const p = await fetchProfile();
      if (p) { session.profile = p; await persist(); }
    } catch (e) { /* ignore */ }
    try { if (isLoggedIn()) await getPlaylistId(true); } catch (e) { /* ignore */ }
    notify();
    return status();
  }

  /* ------------------------------ 匿名网页搜索 ------------------------------ */
  // 只使用匿名设备凭据（MUSIC_A）走网页版同款 weapi 搜索，不携带登录账号 Cookie，避免与账户绑定
  async function searchTracks(keyword, limit, offset) {
    keyword = String(keyword == null ? '' : keyword).trim();
    if (!keyword) return { ok: false, error: '缺少搜索关键词', list: [], tracks: [], total: 0, hasMore: false };
    await ready;
    limit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 30)));
    offset = Math.max(0, Math.floor(Number(offset) || 0));
    try {
      if (!session) session = {};
      if (!/(?:^|;\s*)MUSIC_A=/.test(session.anon || '')) {
        await ensureGuestToken();
      }
      const guestCookie = (session && session.anon) || '';
      if (!/(?:^|;\s*)MUSIC_A=/.test(guestCookie)) {
        return { ok: false, error: '获取网易云匿名访问凭据失败', list: [], tracks: [], total: 0, hasMore: false };
      }
      const r = await request('search/get/web', {
        s: keyword, type: 1, limit: limit, offset: offset, total: true,
      }, guestCookie);
      const j = r.json || {};
      const code = Number(j.code);
      if (code !== 200) {
        if (code === -462) return { ok: false, error: '网易云搜索触发安全验证（-462），该源暂时不可用', list: [], tracks: [], total: 0, hasMore: false };
        return { ok: false, error: j.message || j.msg || ('网易云搜索接口返回异常（code=' + code + '）'), list: [], tracks: [], total: 0, hasMore: false };
      }
      const result = j.result || {};
      const songs = (Array.isArray(result.songs) ? result.songs : []).map(normalizeSong).filter(Boolean);
      // 网页搜索接口不返回封面，用同一匿名会话批量补全歌曲详情
      if (songs.some(s => !s.cover)) {
        try {
          const ids = songs.filter(s => !s.cover && /^\d+$/.test(s.id)).slice(0, 50).map(s => s.id);
          if (ids.length) {
            const c = '[' + ids.map(id => '{"id":' + id + '}').join(',') + ']';
            const dr = await request('v3/song/detail', { c: c }, guestCookie);
            const dj = dr.json || {};
            const dl = Array.isArray(dj.songs) ? dj.songs : ((dj.data && Array.isArray(dj.data.songs)) ? dj.data.songs : []);
            const map = {};
            dl.forEach(raw => { const n = normalizeSong(raw); if (n) map[n.id] = n; });
            songs.forEach(s => {
              const full = map[s.id];
              if (!full) return;
              if (!s.cover) s.cover = full.cover;
              if (!s.album) s.album = full.album;
              if (!s.albumId) s.albumId = full.albumId;
              if (!s.dt) s.dt = full.dt;
            });
          }
        } catch (e) { /* 封面补全失败不影响搜索 */ }
      }
      const tracks = songs.map(toTrack);
      const total = Number(result.songCount) || 0;
      const hasMore = total > 0 ? (offset + songs.length < total) : (songs.length >= limit);
      return { ok: true, list: tracks, tracks: tracks, total: total, hasMore: hasMore };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), list: [], tracks: [], total: 0, hasMore: false };
    }
  }

  async function searchSongs(payload) {
    const p = payload || {};
    if ((p.platform || 'wy') === 'wy') {
      const limit = Math.max(1, Math.min(50, Math.floor(Number(p.limit) || 30)));
      const page = Math.max(1, Math.floor(Number(p.page) || 1));
      const r = await searchTracks(p.keyword, limit, (page - 1) * limit);
      if (r && r.ok) {
        const ex = new Set((Array.isArray(p.excludeKeys) ? p.excludeKeys : []).map(String));
        const list = (r.list || []).filter(t => t && t.key && !ex.has(t.key));
        return { ok: true, list: list, mode: 'netease', page: page, hasMore: r.hasMore, total: r.total || undefined };
      }
    }
    try {
      return await window.echoAPI.invoke('sources:search', p);
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), list: [] };
    }
  }

  /* ------------------------------ 心动模式接口 ------------------------------ */
  function fmtInterval(ms) {
    const s = Math.round((Number(ms) || 0) / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.min(59, s % 60)).padStart(2, '0');
  }
  function normalizeSong(s) {
    if (!s || typeof s !== 'object') return null;
    // 心动接口返回的是 { id, songInfo: { id, name, ar, al, dt, ... } } 结构，需要展开 songInfo
    const info = (s.songInfo && typeof s.songInfo === 'object') ? s.songInfo
      : ((s.simpleSong && typeof s.simpleSong === 'object') ? s.simpleSong : s);
    const rawId = info.id != null ? info.id : (s.id != null ? s.id : (s.songId != null ? s.songId : (s.simpleSong && s.simpleSong.id)));
    if (rawId == null) return null;
    const id = String(rawId);
    const ar = Array.isArray(info.ar) ? info.ar : (Array.isArray(info.artists) ? info.artists : []);
    const al = info.al || info.album || {};
    const dt = Number(info.dt || info.duration || 0);
    const name = String(info.name || '');
    const artist = ar.map(a => (a && a.name) || '').filter(Boolean).join(' / ');
    const album = (al && al.name) || '';
    let cover = (al && al.picUrl) || '';
    if (cover) {
      cover = String(cover).replace(/^http:/, 'https:');
      if (!/[?]/.test(cover)) cover += '?param=240y240';
    }
    return { id: id, name: name, artist: artist, album: album, dt: dt, cover: cover, albumId: al && al.id };
  }
  function toTrack(s) {
    const id = String(s.id);
    const artist = s.artist || '未知歌手';
    const info = {
      songmid: id, songId: Number(id), id: Number(id), name: s.name, singer: artist,
      albumName: s.album || '', albumId: s.albumId, interval: fmtInterval(s.dt), img: s.cover || '', source: 'wy',
    };
    return {
      key: 'wy:' + id, source: 'wy', id: id, name: s.name || '未知歌曲', artist: artist,
      album: s.album || '', duration: s.dt || 0, cover: s.cover || '', info: info,
    };
  }
  async function fillSongDetails(songs) {
    const need = songs.filter(s => !s.name || !s.dt).map(s => s.id).filter(id => /^\d+$/.test(id));
    if (!need.length) return songs;
    try {
      const c = '[' + need.map(id => '{"id":' + id + '}').join(',') + ']';
      const r = await request('v3/song/detail', { c: c });
      const j = r.json || {};
      const list = Array.isArray(j.songs) ? j.songs : ((j.data && Array.isArray(j.data.songs)) ? j.data.songs : []);
      const map = {};
      list.forEach(raw => { const n = normalizeSong(raw); if (n) map[n.id] = n; });
      return songs.map(s => {
        const full = map[s.id];
        if (!full) return s;
        if (!s.name) s.name = full.name;
        if (!s.artist) s.artist = full.artist;
        if (!s.album) { s.album = full.album; s.albumId = full.albumId; }
        if (!s.dt) s.dt = full.dt;
        if (!s.cover) s.cover = full.cover;
        return s;
      }).filter(s => s.name);
    } catch (e) { return songs.filter(s => s.name); }
  }
  async function getPlaylistId(force) {
    if (!force && session && session.pid) return String(session.pid);
    const uid = session && session.profile && session.profile.uid;
    if (!uid) return '';
    try {
      const r = await request('user/playlist', { uid: uid, limit: 100, offset: 0, includeVideo: true });
      const j = r.json || {};
      const code = Number(j.code);
      if (code === 301 || code === 302) {
        session.invalid = true;
        await persist();
        notify();
        return '';
      }
      const list = Array.isArray(j.playlist) ? j.playlist : ((j.data && Array.isArray(j.data.playlist)) ? j.data.playlist : []);
      const liked = list.find(p => Number(p.specialType) === 5) || list.find(p => p && p.name === '我喜欢的音乐');
      if (liked && liked.id != null) {
        session.pid = String(liked.id);
        await persist();
        return session.pid;
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  async function fetchSongDetailsByIds(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const c = '[' + chunk.map(id => '{"id":' + id + '}').join(',') + ']';
      const r = await request('v3/song/detail', { c: c });
      const j = r.json || {};
      const list = Array.isArray(j.songs) ? j.songs : ((j.data && Array.isArray(j.data.songs)) ? j.data.songs : []);
      const map = {};
      list.forEach(raw => { const n = normalizeSong(raw); if (n) map[n.id] = n; });
      chunk.forEach(id => { if (map[id]) out.push(map[id]); });
    }
    return out;
  }

  /**
   * 拉取网易云账号「我喜欢的音乐」歌单曲目（仅元数据：歌名/歌手/专辑/封面，播放仍由内置音源解析）
   * opts.limit 最多拉取首数（默认 1000，上限 2000）
   * 返回 { ok, tracks:[app 曲目格式], total, source:'netease', error?, needLogin? }
   */
  async function likedTracks(opts) {
    opts = opts || {};
    await ready;
    if (!isLoggedIn()) return { ok: false, needLogin: true, error: '尚未登录网易云账号', tracks: [] };
    const limit = Math.max(1, Math.min(2000, Number(opts.limit) || 1000));
    try {
      const pid = await getPlaylistId();
      if (!pid) return { ok: false, error: '未能获取「我喜欢的音乐」歌单 ID，请到设置页刷新资料后重试', tracks: [] };
      let songs = [];
      let total = 0;
      let lastErr = '';
      const expireIfNeed = async (code) => {
        if (code === 301 || code === 302) {
          session.invalid = true;
          await persist();
          notify();
          return true;
        }
        return code === 401;
      };
      // 首选 v6/playlist/detail：返回 trackIds 与部分 tracks，按需用 v3/song/detail 补齐
      try {
        const r = await request('v6/playlist/detail', { id: Number(pid), n: 100000, s: 8 });
        const j = r.json || {};
        const code = Number(j.code);
        if (await expireIfNeed(code)) {
          return { ok: false, needLogin: true, error: '网易云登录状态已失效，请重新扫码登录', tracks: [] };
        }
        const pl = j.playlist || (j.data && j.data.playlist);
        if (code === 200 && pl) {
          const tracked = Array.isArray(pl.tracks) ? pl.tracks : [];
          const ids = Array.isArray(pl.trackIds)
            ? pl.trackIds.map(x => String(x && x.id != null ? x.id : x)).filter(Boolean)
            : [];
          const map = {};
          tracked.forEach(raw => { const n = normalizeSong(raw); if (n && n.name) map[n.id] = n; });
          const order = ids.length ? ids : tracked.map(x => String(x && x.id != null ? x.id : '')).filter(Boolean);
          total = Number(pl.trackCount) || order.length;
          const picks = order.slice(0, limit);
          const need = picks.filter(id => !map[id]);
          if (need.length) {
            const filled = await fetchSongDetailsByIds(need);
            filled.forEach(s => { if (s && s.name) map[s.id] = s; });
          }
          songs = picks.map(id => map[id]).filter(Boolean);
        } else {
          lastErr = j.message || j.msg || ('v6/playlist/detail 返回 code=' + code);
        }
      } catch (e) {
        lastErr = (e && e.message) || String(e);
      }
      // 回退 playlist/detail（result 结构）：匿名/风控时通常仍可用，返回完整 tracks
      if (!songs.length) {
        try {
          const r2 = await request('playlist/detail', { id: Number(pid), n: 100000, s: 8 });
          const j2 = r2.json || {};
          const code2 = Number(j2.code);
          if (await expireIfNeed(code2)) {
            return { ok: false, needLogin: true, error: '网易云登录状态已失效，请重新扫码登录', tracks: [] };
          }
          const pl2 = j2.result || j2.playlist || (j2.data && (j2.data.playlist || j2.data)) || null;
          if (code2 === 200 && pl2) {
            const tracked2 = Array.isArray(pl2.tracks) ? pl2.tracks : [];
            const map2 = {};
            tracked2.forEach(raw => { const n = normalizeSong(raw); if (n) map2[n.id] = n; });
            const ids2 = Array.isArray(pl2.trackIds)
              ? pl2.trackIds.map(x => String(x && x.id != null ? x.id : x)).filter(Boolean)
              : [];
            const order2 = ids2.length ? ids2 : tracked2.map(x => String(x && x.id != null ? x.id : '')).filter(Boolean);
            total = Number(pl2.trackCount) || order2.length;
            const picks2 = order2.slice(0, limit);
            const need2 = picks2.filter(id => !map2[id] || !map2[id].name);
            if (need2.length) {
              const filled2 = await fetchSongDetailsByIds(need2);
              filled2.forEach(s => { if (s && s.name) map2[s.id] = s; });
            }
            songs = picks2.map(id => map2[id]).filter(s => s && s.name);
          } else if (!lastErr) {
            lastErr = j2.message || j2.msg || ('playlist/detail 返回 code=' + code2);
          }
        } catch (e) {
          if (!lastErr) lastErr = (e && e.message) || String(e);
        }
      }
      // 去重并保持歌单顺序
      const seen = {};
      songs = songs.filter(s => { if (!s || seen[s.id]) return false; seen[s.id] = true; return true; });
      if (!songs.length) return { ok: false, error: lastErr || '网易云「我喜欢的音乐」暂无歌曲或接口返回为空', tracks: [], total: total };
      return { ok: true, tracks: songs.map(toTrack), total: Math.max(total || 0, songs.length), fetched: songs.length, source: 'netease' };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), tracks: [] };
    }
  }

  /**
   * 网易云红心/取消红心：POST /weapi/radio/like
   * 成功返回 { ok:true, liked, songId }；需登录，可能触发风控
   */
  async function likeTrack(id, like) {
    await ready;
    if (!isLoggedIn()) return { ok: false, needLogin: true, error: '尚未登录网易云账号' };
    const tid = String(id == null ? '' : id).trim();
    if (!/^\d+$/.test(tid)) return { ok: false, error: '歌曲 ID 无效，无法写回网易云' };
    const want = !!like;
    try {
      const r = await request('radio/like', { alg: 'itembased', trackId: Number(tid), like: want, time: 3 });
      const j = r.json || {};
      const code = Number(j.code);
      if (code === 301 || code === 302 || code === 401) {
        if (code === 301 || code === 302) {
          session.invalid = true;
          await persist();
          notify();
        }
        return { ok: false, needLogin: true, error: '网易云登录状态已失效，请重新扫码登录' };
      }
      if (code === 200) return { ok: true, liked: want, songId: tid, code: 200 };
      if (code === -460 || code === -462) {
        const label = code === -462 ? '安全验证' : '网络环境风险验证';
        return { ok: false, error: '网易云触发' + label + '（' + code + '），暂未写回，请稍后重试或到网易云音乐操作' };
      }
      return { ok: false, error: j.message || j.msg || ('网易云接口返回异常（code=' + code + '）') };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /**
   * 网易云心动模式推荐：GET /weapi/playmode/intelligence/list
   * opts.id 为种子歌曲的网易云数字 ID（当前播放歌曲）
   * 返回 { ok, tracks:[app 曲目格式], error?, needLogin? }
   */
  async function heartTracks(opts) {
    opts = opts || {};
    await ready;
    if (!isLoggedIn()) return { ok: false, needLogin: true, error: '尚未登录网易云账号', tracks: [] };
    const seed = opts.songId != null ? opts.songId : opts.id;
    if (seed == null || seed === '') return { ok: false, error: '缺少种子歌曲', tracks: [] };
    const startSeed = opts.startMusicId != null ? opts.startMusicId : (opts.startId != null ? opts.startId : seed);
    const count = Math.max(1, Math.min(20, Math.floor(Number(opts.count) || 10)));
    try {
      const pid = await getPlaylistId();
      const toParamId = v => {
        const n = Number(v);
        return Number.isFinite(n) && String(n) === String(v).trim() ? n : v;
      };
      const safeSeed = toParamId(seed);
      const safeStart = toParamId(startSeed);
      const r = await request('playmode/intelligence/list', {
        songId: safeSeed,
        type: 'fromPlayOne',
        playlistId: pid ? Number(pid) : 0,
        startMusicId: safeStart,
        count: count,
      });
      const j = r.json || {};
      const code = Number(j.code);
      if (code === 301 || code === 302 || code === 401) {
        if (code === 301 || code === 302) {
          session.invalid = true;
          await persist();
          notify();
        }
        return { ok: false, needLogin: true, error: '网易云登录状态已失效，请重新扫码登录', tracks: [] };
      }
      if (code !== 200) {
        if (code === -462) return { ok: false, error: '网易云接口触发网络风控（-462），请稍后再试', tracks: [] };
        return { ok: false, error: j.message || j.msg || ('心动接口返回异常（code=' + j.code + '）'), tracks: [] };
      }
      const rawList = Array.isArray(j.data) ? j.data : (Array.isArray(j.songs) ? j.songs : (Array.isArray(j.recommend) ? j.recommend : []));
      let songs = rawList.map(normalizeSong).filter(Boolean);
      // 按 ID 与「歌名 + 主歌手」去重，避免同曲不同版本重复出现
      const seen = {};
      const seenNames = {};
      songs = songs.filter(s => {
        if (seen[s.id]) return false;
        const nk = (String(s.name || '') + '|' + String(s.artist || '').split(' / ')[0]).toLowerCase().replace(/\s+/g, '');
        if (nk && seenNames[nk]) return false;
        seen[s.id] = true;
        if (nk) seenNames[nk] = true;
        return true;
      });
      if (!songs.length) return { ok: true, tracks: [], source: 'netease' };
      songs = await fillSongDetails(songs);
      return { ok: true, tracks: songs.map(toTrack), source: 'netease' };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), tracks: [] };
    }
  }

  /* 网易云每日推荐（需登录）：心动模式新鲜度不足时作为补充，仍属网易云推荐体系 */
  async function dailyTracks() {
    await ready;
    if (!isLoggedIn()) return { ok: false, needLogin: true, tracks: [] };
    try {
      const r = await request('v2/discovery/recommend/songs', {});
      const j = r.json || {};
      const data = j.data || j;
      const rawList = Array.isArray(data.dailySongs) ? data.dailySongs : (Array.isArray(data.recommend) ? data.recommend : (Array.isArray(j.recommend) ? j.recommend : []));
      let songs = rawList.map(normalizeSong).filter(Boolean);
      songs = await fillSongDetails(songs);
      return { ok: true, tracks: songs.map(toTrack), source: 'netease' };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), tracks: [] };
    }
  }

  /* 网易云推荐新音乐（无需登录）：心动模式新鲜度不足时作为补充 */
  async function newSongs(limit) {
    await ready;
    try {
      const r = await request('personalized/newsong', { limit: Math.max(1, Math.min(50, Math.floor(Number(limit) || 20))) });
      const j = r.json || {};
      const rawList = Array.isArray(j.result) ? j.result : (Array.isArray(j.data) ? j.data : []);
      let songs = rawList.map(x => normalizeSong((x && x.song) || x)).filter(Boolean);
      songs = await fillSongDetails(songs);
      return { ok: true, tracks: songs.map(toTrack), source: 'netease' };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), tracks: [] };
    }
  }

  /* ------------------------------ 扫码登录弹窗 ------------------------------ */
  function openLogin(opts) {
    opts = opts || {};
    const U = E.util;
    if (!U || !U.openModal) return;
    if (isLoggedIn()) {
      U.toast('已登录网易云账号' + (status().profile && status().profile.nickname ? '：' + status().profile.nickname : ''), 'info', 1600);
      if (opts.onLogin) { try { opts.onLogin(status().profile); } catch (e) { /* ignore */ } }
      return;
    }
    let pollTimer = null;
    let stopped = false;
    let curKey = '';
    const body =
      '<div style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center">' +
        '<div id="wy-qr" style="width:224px;height:224px;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:12px;padding:8px;box-sizing:border-box;box-shadow:0 2px 10px rgba(0,0,0,.08)"></div>' +
        '<div id="wy-qr-tip" style="font-size:13px;color:var(--text-2);line-height:1.6;min-height:20px">正在获取登录二维码…</div>' +
        '<button class="btn sm ghost" id="wy-qr-refresh" style="display:none">' + U.icon('refresh') + '刷新二维码</button>' +
        '<div style="font-size:12px;color:var(--text-3);line-height:1.7;max-width:320px">使用网易云音乐手机 App 扫描二维码，并在手机上确认登录。<br>登录凭据仅保存在本机，用于获取网易云心动模式推荐；可随时在设置中退出登录。</div>' +
      '</div>';
    U.openModal({
      title: '网易云扫码登录',
      icon: 'music',
      body: body,
      onClose: () => { stopped = true; clearTimeout(pollTimer); },
      onMount: (modalBody, close) => {
        const qrEl = modalBody.querySelector('#wy-qr');
        const tipEl = modalBody.querySelector('#wy-qr-tip');
        const refreshBtn = modalBody.querySelector('#wy-qr-refresh');
        const setTip = html => { tipEl.innerHTML = html; };
        const esc = U.esc;

        function schedulePoll() {
          clearTimeout(pollTimer);
          if (stopped) return;
          pollTimer = setTimeout(pollOnce, 1800);
        }
        async function pollOnce() {
          if (stopped || !curKey) return;
          try {
            const r = await loginQrPoll(curKey);
            if (stopped) return;
            if (r.code === 800) {
              if (r.ok === false) { setTip('<span style="color:var(--danger,#e5484d)">' + esc(r.message || '二维码已失效') + '</span>'); }
              else setTip('二维码已过期，请点击下方按钮刷新');
              refreshBtn.style.display = '';
              return;
            }
            if (r.code === 801) { setTip('等待扫码…'); schedulePoll(); return; }
            if (r.code === 802) { setTip('已扫码，请在手机上确认登录'); schedulePoll(); return; }
            if (r.code === 803) {
              const nick = r.profile && r.profile.nickname ? '：' + esc(r.profile.nickname) : '';
              setTip('登录成功' + nick + '，正在同步账号信息…');
              refreshBtn.style.display = 'none';
              U.toast('网易云登录成功', 'success', 1800);
              if (opts.onLogin) { try { opts.onLogin(r.profile); } catch (e) { /* ignore */ } }
              setTimeout(() => { try { close(); } catch (e) { /* ignore */ } }, 700);
              return;
            }
            setTip(r.message ? esc(r.message) : '等待扫码…');
            schedulePoll();
          } catch (e) {
            if (stopped) return;
            setTip('获取登录状态失败：' + esc((e && e.message) || String(e)) + '，正在重试…');
            schedulePoll();
          }
        }
        async function start() {
          clearTimeout(pollTimer);
          refreshBtn.style.display = 'none';
          curKey = '';
          setTip('正在获取登录二维码…');
          qrEl.innerHTML = '<div class="spinner"></div>';
          try {
            const r = await loginQrStart();
            if (stopped) return;
            curKey = r.key;
            if (r.qrImage) qrEl.innerHTML = r.qrImage;
            else qrEl.innerHTML = '<div style="font-size:11px;color:#333;word-break:break-all;padding:6px">二维码组件未加载，请复制链接手动打开：' + esc(r.qrurl) + '</div>';
            const svg = qrEl.querySelector('svg');
            if (svg) { svg.style.width = '100%'; svg.style.height = '100%'; svg.style.display = 'block'; }
            setTip('等待扫码…');
            schedulePoll();
          } catch (e) {
            if (stopped) return;
            setTip('<span style="color:var(--danger,#e5484d)">' + esc((e && e.message) || String(e)) + '</span>');
            refreshBtn.style.display = '';
          }
        }
        refreshBtn.addEventListener('click', () => { start(); });
        start();
      },
    });
  }

  window.EchoNetEase = {
    ready: ready,
    status: status,
    isLoggedIn: isLoggedIn,
    onChange: onChange,
    loginQrStart: loginQrStart,
    loginQrPoll: loginQrPoll,
    logout: logout,
    refreshAccount: refreshAccount,
    getPlaylistId: getPlaylistId,
    likedTracks: likedTracks,
    likeTrack: likeTrack,
    heartTracks: heartTracks,
    dailyTracks: dailyTracks,
    newSongs: newSongs,
    searchTracks: searchTracks,
    searchSongs: searchSongs,
    openLogin: openLogin,
  };

  loadInitial();
})();
