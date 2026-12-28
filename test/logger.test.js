'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../src/main/logger.js');

test('URL 脱敏只保留 host，不泄漏路径、查询与凭据', () => {
  assert.equal(logger.redactUrl('https://user:pass@music.example.com/a/b/song.mp3?token=abc&x=1#frag'), 'music.example.com');
  assert.equal(logger.redactUrl('http://127.0.0.1:8080/api/secret?k=v'), '127.0.0.1:8080');
  assert.equal(logger.redactUrl('file:///C:/Users/Alice/Music/a.mp3'), '[url]');
  assert.equal(logger.redactUrl('not a url'), '[invalid-url]');
});

test('消息脱敏去除 URL 路径与 key=value 敏感值，并截断长度', () => {
  const msg = '下载失败 https://cdn.example.com/private/path/song.flac?token=SECRET&a=1 cookie=abc123 password:xyz ' + 'x'.repeat(600);
  const out = logger.redactText(msg, 100);
  assert.ok(out.includes('https://cdn.example.com/…'));
  assert.ok(!out.includes('/private/path'));
  assert.ok(!out.includes('SECRET'));
  assert.ok(!out.includes('abc123'));
  assert.ok(out.length <= 101);
});

test('字段脱敏剔除敏感键、处理嵌套与错误对象', () => {
  const clean = logger.sanitizeFields({
    url: 'https://cdn.example.com/secret/a.mp3?token=1',
    cookie: 'SID=abc',
    token: 't',
    Authorization: 'Bearer x',
    password: 'p',
    nested: { refreshToken: 'r', ok: 1, href: 'https://a.com/x' },
    err: new Error('请求 https://a.com/secret/path?q=1 失败'),
    list: [1, 'https://b.com/x/y'],
  });
  assert.equal(clean.url, 'cdn.example.com');
  assert.equal(clean.cookie, '[redacted]');
  assert.equal(clean.token, '[redacted]');
  assert.equal(clean.Authorization, '[redacted]');
  assert.equal(clean.password, '[redacted]');
  assert.equal(clean.nested.refreshToken, '[redacted]');
  assert.equal(clean.nested.ok, 1);
  assert.equal(clean.nested.href, 'a.com');
  assert.ok(!JSON.stringify(clean).includes('/secret/path'));
  assert.ok(!JSON.stringify(clean).includes('q=1'));
  assert.equal(clean.list[1], 'b.com');
});

test('路径脱敏：已知根目录转为相对路径，其余只留文件名', () => {
  const root = path.join('C:', 'Users', 'Alice', 'AppData');
  assert.equal(logger.redactPath(path.join(root, 'EchoMusic', 'audio', 'a.audio'), [root]), 'EchoMusic/audio/a.audio');
  assert.equal(logger.redactPath(path.join('D:', 'Music', 'song.mp3'), [root]), 'song.mp3');
  assert.equal(logger.hashAccount('123456', 'salt').length, 12);
});

test('结构化日志：稳定事件名 + 有序 key=value，写入文件且自动滚动', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-log-'));
  const log = logger.createLogger({ dir, maxBytes: 1024, maxFiles: 2 });
  log.info('app.ready', { version: '1.0.0', platform: 'win32' });
  for (let i = 0; i < 25; i++) log.warn('source.resolve.failed', { attempt: i, url: 'https://cdn.example.com/' + 'long/'.repeat(12) + '?token=SECRET' });
  log.error('audio.cache.download.failed', { cookie: 'SID=xyz', message: 'HTTP 403 https://cdn.example.com/private/a.mp3' });

  const lines = fs.readFileSync(log.filePath, 'utf8').trim().split(/\r?\n/);
  const archived = ['.1', '.2'].map(s => log.filePath + s).filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8')).join('\n');
  const all = archived + '\n' + lines.join('\n');
  assert.ok(all.includes('app.ready'));
  assert.ok(all.includes('attempt=0'));
  assert.ok(lines.some(l => /^\S+ ERROR audio\.cache\.download\.failed /.test(l)));
  assert.ok(!all.includes('SECRET'));
  assert.ok(!all.includes('/private/'));
  assert.ok(!all.includes('SID=xyz'));
  assert.ok(all.includes('cdn.example.com'));
  assert.ok(fs.existsSync(log.filePath + '.1'), '超过上限应滚动出历史文件');
  assert.ok(Array.isArray(log.getRecentErrors(5)) && log.getRecentErrors(5).length > 0);
  assert.ok(log.getLogTail(5).length <= 5);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('诊断包：包含版本/平台/音源/缓存摘要，不含凭据与完整路径', () => {
  const diag = logger.createDiagnostics({
    version: '1.3.21', platform: 'win32', arch: 'x64', versions: { electron: '30.0.0', chrome: '124', node: '20' },
    sources: [{ id: 'wy', name: '网易云', enabled: true, loaded: true, platforms: ['wy'], error: 'GET https://api.example.com/secret?token=abc 失败' }],
    recentErrors: [{ event: 'source.resolve.failed', url: 'https://cdn.example.com/secret/a.mp3', token: 'abc' }],
    cache: { count: 3, bytes: 123456, dirName: 'C:\\Users\\Alice\\AppData\\EchoMusic\\audio-cache', limitMB: 1024 },
    settings: { theme: 'light', loudnessNormalize: true, lyricFontSize: 36, cookie: 'SID=abc', downloadDir: 'C:\\Users\\Alice\\Downloads' },
    logTail: ['2026-01-01T00:00:00.000Z INFO x url=https://a.com/secret/path'],
    now: Date.UTC(2026, 0, 1),
  });
  const json = JSON.stringify(diag);
  assert.equal(diag.schema, 'echo-diagnostics/v1');
  assert.equal(diag.app.version, '1.3.21');
  assert.equal(diag.sources.length, 1);
  assert.equal(diag.cache.count, 3);
  assert.equal(diag.cache.dirName, 'audio-cache');
  assert.equal(diag.settings.loudnessNormalize, true);
  assert.equal(diag.settings.cookie, undefined);
  assert.equal(diag.settings.downloadDir, undefined);
  assert.ok(!json.includes('SID=abc'));
  assert.ok(!json.includes('/secret'));
  assert.ok(!json.includes('Alice'));
  assert.ok(!json.includes('token=abc'));
});
