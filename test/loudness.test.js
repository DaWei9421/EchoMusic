'use strict';
const test = require('node:test');
const assert = require('node:assert');
const loudness = require('../src/renderer/js/loudness.js');

test('无增益数据时保持原样（增益 1）', () => {
  assert.strictEqual(loudness.computeGain({}), 1);
  assert.strictEqual(loudness.computeGain({ gainDb: null }), 1);
  assert.strictEqual(loudness.computeGain({ gain: { peak: 0.8 } }), 1);
  assert.strictEqual(loudness.gainForTrack(null), 1);
  assert.strictEqual(loudness.gainForTrack({}), 1);
});

test('关闭开关时始终返回 1', () => {
  assert.strictEqual(loudness.computeGain({ enabled: false, gain: { gainDb: -6 } }), 1);
  assert.strictEqual(loudness.gainForTrack({ gain: { gainDb: -6 } }, { enabled: false }), 1);
});

test('ReplayGain 基准 -18 LUFS 统一提升 4 dB', () => {
  // -4 dB 增益（曲目约 -14 LUFS）+ 4 dB = 0 dB → 1
  assert.ok(Math.abs(loudness.computeGain({ gainDb: -4 }) - 1) < 1e-9);
  // -10 dB + 4 dB = -6 dB
  assert.ok(Math.abs(loudness.computeGain({ gainDb: -10 }) - Math.pow(10, -6 / 20)) < 1e-9);
  // 字符串带单位
  assert.ok(Math.abs(loudness.computeGain({ gain: { gainDb: '-10.0 dB', peak: 0 } }) - Math.pow(10, -6 / 20)) < 1e-9);
});

test('峰值信息用 1 / peak 限幅', () => {
  // 增益提升 2.0 倍，但 peak=0.8 最多 1.25 倍
  const gain = loudness.computeGain({ gainDb: 6, peak: 0.8 });
  assert.ok(Math.abs(gain - 1.25) < 1e-9);
  // peak 足够低时不触发限幅
  const gain2 = loudness.computeGain({ gainDb: 0, peak: 0.2 });
  assert.ok(Math.abs(gain2 - Math.pow(10, 4 / 20)) < 1e-9);
});

test('最终增益限制在 0.01 ~ 10', () => {
  assert.strictEqual(loudness.computeGain({ gainDb: 80 }), 10);
  assert.strictEqual(loudness.computeGain({ gainDb: -120 }), 0.01);
  assert.strictEqual(loudness.clampGain(0), 1);
  assert.strictEqual(loudness.clampGain(100), 10);
});

test('从 music-metadata common 对象解析 ReplayGain 标签', () => {
  const meta = loudness.parseGainMetadata({
    replaygain_track_gain: '-7.25 dB',
    replaygain_track_peak: '0.95',
  });
  assert.deepStrictEqual(meta, { gainDb: -7.25, peak: 0.95 });
  assert.strictEqual(loudness.parseGainMetadata({}), null);
  assert.strictEqual(loudness.parseGainMetadata(null), null);
  const onlyGain = loudness.parseGainMetadata({ REPLAYGAIN_TRACK_GAIN: -3.5 });
  assert.deepStrictEqual(onlyGain, { gainDb: -3.5, peak: 0 });
  // Vorbis / ID3 TXXX 等原生标签
  const nativeMeta = loudness.parseGainMetadata({}, {
    vorbis: [
      { id: 'REPLAYGAIN_TRACK_GAIN', value: '-8.10 dB' },
      { id: 'REPLAYGAIN_TRACK_PEAK', value: '0.876' },
    ],
  });
  assert.deepStrictEqual(nativeMeta, { gainDb: -8.1, peak: 0.876 });
  const id3Meta = loudness.parseGainMetadata({}, {
    'ID3v2.3': [{ id: 'TXXX:REPLAYGAIN_TRACK_GAIN', value: '+2.00 dB' }],
  });
  assert.deepStrictEqual(id3Meta, { gainDb: 2, peak: 0 });
});

test('gainForTrack 读取 track.gain / replayGain', () => {
  const g = loudness.gainForTrack({ gain: { gainDb: -4, peak: 0 } });
  assert.ok(Math.abs(g - 1) < 1e-9);
  const g2 = loudness.gainForTrack({ replayGain: { gainDb: -10, peak: 0.8 } });
  assert.ok(g2 <= 1.25 + 1e-9);
});
