'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/renderer/js/lyric-engine.js');

test('标准 LRC：offset、多时间标签、翻译合并与旧字段兼容', () => {
  const lrc = [
    '[ti:Test Song]',
    '[ar:Tester]',
    '[offset:100]',
    '[00:01.00]第一句',
    '[00:03.50][00:10.00]重复句',
    '[00:06.00]第三句',
  ].join('\n');
  const tl = '[00:01.00]Translation 1\n[00:03.55]Translation 2\n[00:06.00]Trans 3';
  const lines = engine.parse(lrc, tl);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map(l => l.time), [900, 3400, 5900, 9900]);
  assert.equal(lines[0].text, '第一句');
  assert.equal(lines[0].trans, 'Translation 1');
  assert.equal(lines[1].trans, 'Translation 2');
  assert.equal(lines[2].trans, 'Trans 3');
  assert.equal(lines[3].text, '重复句');
  // 六轨结构完整
  for (const l of lines) {
    assert.ok(l.tracks && l.tracks.original && l.tracks.translation && l.tracks.romanization);
    assert.ok('standard' in l.tracks.original && 'enhanced' in l.tracks.original);
    assert.ok('standard' in l.tracks.translation && 'enhanced' in l.tracks.translation);
    assert.ok('standard' in l.tracks.romanization && 'enhanced' in l.tracks.romanization);
  }
});

test('增强 LRC：逐字时间戳、词间空格与游标定位', () => {
  const lrc = '[00:01.00]<00:01.00>Hello <00:01.50>world\n[00:03.00]<00:03.00>你好 <00:03.60>世界';
  const roma = '[00:01.00]Hello romaji\n[00:03.00]ni hao shi jie';
  const lines = engine.parse(lrc, '', { romalrc: roma });
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'Hello world');
  assert.equal(lines[0].enhanced, true);
  assert.equal(lines[0].roman, 'Hello romaji');
  assert.deepEqual(
    lines[0].words.map(w => [w.start, w.end, w.text]),
    [[1000, 1500, 'Hello '], [1500, 3000, 'world']]
  );
  assert.equal(engine.hasEnhanced(lines), true);

  const c1 = engine.locate(lines, 1200);
  assert.equal(c1.index, 0);
  assert.equal(c1.wordIndex, 0);
  assert.ok(Math.abs(c1.progress - 0.4) < 1e-9);

  const c2 = engine.locate(lines, 2500);
  assert.equal(c2.index, 0);
  assert.equal(c2.wordIndex, 1);
  assert.ok(Math.abs(c2.progress - (1000 / 1500)) < 1e-9);

  const states = engine.wordStates(lines[0], 1600);
  assert.deepEqual(states.map(s => s.state), ['past', 'active']);
});

test('YRC：逐字解析、翻译与罗马音合并', () => {
  const yrc = '[1000,2000](1000,500,0)你(1500,500,0)好(2000,1000,0)世界';
  const lines = engine.parse('', '[00:01.00]你好世界翻译', {
    yrc,
    romalrc: '[00:01.00]ni hao shi jie',
  });
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.equal(l.time, 1000);
  assert.equal(l.endTime, 3000);
  assert.equal(l.text, '你好世界');
  assert.equal(l.trans, '你好世界翻译');
  assert.equal(l.roman, 'ni hao shi jie');
  assert.deepEqual(l.words.map(w => [w.start, w.end, w.text]), [
    [1000, 1500, '你'],
    [1500, 2000, '好'],
    [2000, 3000, '世界'],
  ]);
  const c = engine.locate(lines, 1600);
  assert.equal(c.wordIndex, 1);
  assert.ok(Math.abs(c.progress - 0.2) < 1e-9);
});

test('QRC：词级时间戳解析', () => {
  const qrc = '[1000,2000]你(1000,500)好(1500,500)世界(2000,1000)';
  const lines = engine.parse(qrc, '');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, '你好世界');
  assert.deepEqual(lines[0].words.map(w => [w.start, w.end, w.text]), [
    [1000, 1500, '你'],
    [1500, 2000, '好'],
    [2000, 3000, '世界'],
  ]);
});

test('findIndex / locate：边界时间与容差', () => {
  const lines = engine.parse('[00:01.00]a\n[00:03.00]b', '');
  assert.equal(engine.findIndex(lines, 500), -1);
  assert.equal(engine.findIndex(lines, 1020), 0);
  assert.equal(engine.findIndex(lines, 2000), 0);
  assert.equal(engine.findIndex(lines, 3000), 1);
  assert.equal(engine.findIndex(lines, 9999), 1);
  assert.equal(engine.locate(lines, 0).index, -1);
  assert.equal(engine.parse('', '').length, 0);
});

test('纯文本歌词：无时间轴时回退为全部点亮且不可定位', () => {
  const plain = '[ti:标题]\n第一行纯文本\n\n第二行纯文本';
  const lines = engine.parse(plain, '');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, '第一行纯文本');
  assert.equal(lines[0].plain, true);
  assert.equal(engine.findIndex(lines, 5000), -1);
  assert.equal(engine.locate(lines, 5000).index, -1);
  assert.equal(engine.hasEnhanced(lines), false);
});
