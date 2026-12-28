'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createAudioCache, planEviction, cacheKeyFor, isRejectedContentType, looksLikeNonAudio } = require('../src/main/audio-cache.js');

test('缓存淘汰计划：按最久未使用优先移除，直到不超过上限', () => {
  const entries = [
    { name: 'a', size: 100, mtimeMs: 1 },
    { name: 'b', size: 200, mtimeMs: 2 },
    { name: 'c', size: 300, mtimeMs: 3 },
  ];
  const plan = planEviction(entries, 350);
  assert.deepEqual(plan.evict.map(e => e.name), ['a', 'b']);
  assert.deepEqual(plan.keep.map(e => e.name), ['c']);
  assert.equal(plan.freedBytes, 300);
  const unlimited = planEviction(entries, 0);
  assert.equal(unlimited.evict.length, 0);
  assert.equal(unlimited.freedBytes, 0);
  const all = planEviction(entries, 10);
  assert.equal(all.evict.length, 3);
  assert.equal(all.keep.length, 0);
  // 持有租约（正在播放）的文件不参与淘汰
  const pinnedPlan = planEviction(entries, 350, new Set(['a']));
  assert.deepEqual(pinnedPlan.evict.map(e => e.name), ['b', 'c']);
  assert.deepEqual(pinnedPlan.keep.map(e => e.name), ['a']);
  assert.equal(pinnedPlan.freedBytes, 500);
});

test('缓存准入判断：HTML/JSON/过小文件识别', () => {
  assert.equal(isRejectedContentType('text/html; charset=utf-8'), true);
  assert.equal(isRejectedContentType('application/json'), true);
  assert.equal(isRejectedContentType('image/png'), true);
  assert.equal(isRejectedContentType('audio/mpeg'), false);
  assert.equal(isRejectedContentType('application/octet-stream'), false);
  assert.equal(isRejectedContentType(''), false);
  assert.equal(looksLikeNonAudio(Buffer.from('\n<!DOCTYPE html><html>')), true);
  assert.equal(looksLikeNonAudio(Buffer.from('  <html>error</html>')), true);
  assert.equal(looksLikeNonAudio(Buffer.from('{"code":-1,"msg":"denied"}')), true);
  assert.equal(looksLikeNonAudio(Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00])), false); // ID3
  assert.equal(looksLikeNonAudio(Buffer.from([0x66, 0x4C, 0x61, 0x43])), false); // fLaC
  assert.equal(looksLikeNonAudio(Buffer.alloc(0)), true);
});

test('缓存键：platform + 曲目 id + 音质', () => {
  assert.equal(cacheKeyFor('wy', { id: 123, songmid: 456 }, '320k'), 'wy|456|320k');
  assert.equal(cacheKeyFor('tx', { songmid: 'abc' }, ''), 'tx|abc|320k');
  assert.equal(cacheKeyFor('wy', { songmid: 456 }, '320k'), 'wy|456|320k');
});

test('音频缓存：下载、重定向、命中、删除与清空', async () => {
  const payload = Buffer.alloc(8192, 7);
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/song.mp3' });
      res.end();
      return;
    }
    if (req.url === '/song.mp3') {
      hits++;
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(payload.length) });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-audio-cache-'));
  try {
    const cache = createAudioCache({ dir });
    const key = 'wy|100|320k';
    assert.equal(cache.get(key), null);

    const r = await cache.download(`http://127.0.0.1:${port}/redirect`, key, { sourceId: 's1', sourceName: '源一' });
    assert.equal(r.ok, true);
    assert.equal(r.bytes, payload.length);
    assert.ok(r.fileUrl.startsWith('file://'));
    assert.equal(fs.readFileSync(r.path).length, payload.length);

    const hit = cache.get(key);
    assert.ok(hit);
    assert.equal(hit.fileUrl, r.fileUrl);
    assert.equal(hit.meta.sourceId, 's1');
    assert.equal(hit.meta.sourceName, '源一');
    assert.equal(hit.size, payload.length);

    // 并发下载同一 key 复用同一次请求
    hits = 0;
    const [d1, d2] = await Promise.all([
      cache.download(`http://127.0.0.1:${port}/song.mp3`, 'wy|200|320k', { sourceId: 's2', sourceName: '源二' }),
      cache.download(`http://127.0.0.1:${port}/song.mp3`, 'wy|200|320k', { sourceId: 's2', sourceName: '源二' }),
    ]);
    assert.equal(d1.bytes, payload.length);
    assert.equal(d2.bytes, payload.length);
    assert.equal(hits, 1);

    cache.remove(key);
    assert.equal(cache.get(key), null);
    assert.equal(fs.existsSync(r.path), false);

    cache.clear();
    assert.equal(cache.get('wy|200|320k'), null);
    assert.equal(fs.existsSync(dir), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});

test('音频缓存：拒绝非 http(s) 链接与清理孤立文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-audio-cache2-'));
  try {
    const cache = createAudioCache({ dir });
    await assert.rejects(() => cache.download('ftp://example.com/a.mp3', 'wy|1|320k', {}), /http/i);

    const a = cache.filePath('wy|1|320k');
    const b = cache.filePath('wy|2|320k');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(a, Buffer.alloc(500, 1));
    fs.writeFileSync(b, Buffer.alloc(500, 2));
    const old = new Date(Date.now() - 100000);
    fs.utimesSync(a, old, old);
    const removed = cache.prune(600);
    assert.equal(removed.removed, 1);
    assert.equal(fs.existsSync(a), false);
    assert.equal(fs.existsSync(b), true);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});

test('音频缓存：准入拒绝 HTML/JSON 错误页与过小文件，不留下 .part', async () => {
  const goodPayload = Buffer.alloc(8192, 0x33);
  const server = http.createServer((req, res) => {
    if (req.url === '/html-type') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>blocked</body></html>');
      return;
    }
    if (req.url === '/html-body') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end('\n<!DOCTYPE html><html><body>error page</body></html>');
      return;
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"code":403,"msg":"denied"}');
      return;
    }
    if (req.url === '/tiny') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '100' });
      res.end(Buffer.alloc(100, 1));
      return;
    }
    if (req.url === '/tiny-body') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end(Buffer.alloc(100, 1));
      return;
    }
    if (req.url === '/good') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(goodPayload.length) });
      res.end(goodPayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-audio-admit-'));
  try {
    const cache = createAudioCache({ dir });
    const cases = [
      ['/html-type', /不是音频/],
      ['/html-body', /不是音频|过小/],
      ['/json', /不是音频/],
      ['/tiny', /过小/],
      ['/tiny-body', /过小/],
    ];
    for (const [route, pattern] of cases) {
      const key = 'wy|' + route.slice(1) + '|320k';
      await assert.rejects(() => cache.download(`http://127.0.0.1:${port}${route}`, key, {}), pattern);
      assert.equal(cache.get(key), null, route + ' 不应落盘');
    }
    const parts = fs.readdirSync(dir).filter(n => n.endsWith('.part'));
    assert.equal(parts.length, 0, '失败下载的 .part 应被清理');

    const ok = await cache.download(`http://127.0.0.1:${port}/good`, 'wy|good|320k', {});
    assert.equal(ok.ok, true);
    assert.equal(ok.bytes, goodPayload.length);
    const updated = cache.updateMeta('wy|good|320k', { gain: { gainDb: -6, peak: 0.9 } });
    assert.equal(updated.gain.gainDb, -6);
    assert.equal(cache.get('wy|good|320k').meta.gain.peak, 0.9);
  } finally {
    await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});

test('音频缓存：启动与退出清理遗留 .part，打开租约保护正在播放的文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-audio-lease-'));
  try {
    fs.writeFileSync(path.join(dir, 'crash-old.part'), Buffer.from('partial'));
    fs.writeFileSync(path.join(dir, 'crash-old2.part'), Buffer.from('partial'));
    const cache = createAudioCache({ dir });
    assert.equal(fs.existsSync(path.join(dir, 'crash-old.part')), false, '启动应恢复清理遗留 .part');
    assert.equal(fs.existsSync(path.join(dir, 'crash-old2.part')), false);

    const a = cache.filePath('wy|1|320k');
    const b = cache.filePath('wy|2|320k');
    fs.writeFileSync(a, Buffer.alloc(500, 1));
    fs.writeFileSync(b, Buffer.alloc(500, 2));
    const old = new Date(Date.now() - 100000);
    fs.utimesSync(a, old, old);

    // 正在播放（持有租约）的 a 即使最旧也不被淘汰
    cache.acquire('wy|1|320k');
    assert.equal(cache.isLeased('wy|1|320k'), true);
    const r1 = cache.prune(600);
    assert.equal(r1.removed, 1);
    assert.equal(r1.pinned, 1);
    assert.equal(fs.existsSync(a), true);
    assert.equal(fs.existsSync(b), false);
    // 剩余仍超上限也不淘汰已租约文件
    const r2 = cache.prune(100);
    assert.equal(r2.removed, 0);
    assert.equal(fs.existsSync(a), true);

    cache.release('wy|1|320k');
    assert.equal(cache.isLeased('wy|1|320k'), false);
    const r3 = cache.prune(100);
    assert.equal(r3.removed, 1);
    assert.equal(fs.existsSync(a), false);

    // 退出清理：新产生的 .part 由 cleanup() 删除
    fs.writeFileSync(path.join(dir, 'x.part'), Buffer.from('partial'));
    assert.equal(cache.cleanup(), 1);
    assert.equal(fs.existsSync(path.join(dir, 'x.part')), false);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});
