/*
 * 响度归一化纯逻辑（UMD，渲染进程与主进程测试共用）
 *
 * 规则（对齐调研报告）：
 * - ReplayGain 2 以 -18 LUFS 为基准；播放时在曲目增益上统一再提升 4 dB；
 * - 若曲目带峰值（peak），增益不超过 1 / peak，避免削波；
 * - 没有增益数据时保持 1（不影响原始音量）；
 * - 最终增益限制在 0.01 ~ 10 倍。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) { root.E = root.E || {}; root.E.loudness = api; }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const MIN_GAIN = 0.01;
  const MAX_GAIN = 10;
  const BOOST_DB = 4;

  function parseNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const n = parseNumber(value[i]);
        if (n != null) return n;
      }
      return null;
    }
    if (typeof value === 'string') {
      const m = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(value.trim());
      if (!m) return null;
      const n = Number(m[0]);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function dbToLinear(db) {
    return Math.pow(10, db / 20);
  }

  function clampGain(gain) {
    if (!Number.isFinite(gain) || gain <= 0) return 1;
    return Math.max(MIN_GAIN, Math.min(MAX_GAIN, gain));
  }

  // 从 music-metadata 的 common / native 对象（或扁平标签字典）中读取 ReplayGain 信息
  function parseGainMetadata(common, native) {
    const dict = {};
    if (common && typeof common === 'object') {
      const keys = Object.keys(common);
      for (let i = 0; i < keys.length; i++) dict[keys[i]] = common[keys[i]];
    }
    if (native && typeof native === 'object') {
      const groups = Array.isArray(native) ? native : Object.keys(native).map(k => native[k]);
      for (let i = 0; i < groups.length; i++) {
        const arr = groups[i];
        if (!Array.isArray(arr)) continue;
        for (let j = 0; j < arr.length; j++) {
          const tag = arr[j];
          if (!tag || tag.id == null) continue;
          const id = String(tag.id);
          // TXXX:REPLAYGAIN_TRACK_GAIN / Vorbis REPLAYGAIN_TRACK_GAIN 等统一成小写键
          const norm = id.replace(/^TXXX:/i, '').toLowerCase().replace(/[\s-]+/g, '_');
          if (dict[norm] == null && tag.value != null) dict[norm] = tag.value;
        }
      }
    }
    if (!Object.keys(dict).length) return null;
    const pick = (names) => {
      for (let i = 0; i < names.length; i++) {
        const v = dict[names[i]];
        if (v == null) continue;
        const n = parseNumber(v);
        if (n != null) return n;
      }
      return null;
    };
    const gainDb = pick([
      'replaygain_track_gain', 'REPLAYGAIN_TRACK_GAIN', 'replaygain-track-gain',
      'replaygain_album_gain', 'REPLAYGAIN_ALBUM_GAIN', 'trackGain', 'gainDb',
    ]);
    const peak = pick([
      'replaygain_track_peak', 'REPLAYGAIN_TRACK_PEAK', 'replaygain-track-peak',
      'replaygain_album_peak', 'REPLAYGAIN_ALBUM_PEAK', 'trackPeak', 'peak',
    ]);
    if (gainDb == null && peak == null) return null;
    const out = { gainDb: gainDb == null ? null : Math.round(gainDb * 100) / 100, peak: 0 };
    if (peak != null && peak > 0) out.peak = Math.round(peak * 10000) / 10000;
    return out;
  }

  // 计算归一化线性增益倍数；无增益数据返回 1
  function computeGain(options) {
    const opts = options || {};
    if (opts.enabled === false) return 1;
    const meta = opts.gain || opts.metadata || opts.meta || opts;
    const gainDb = parseNumber(meta.gainDb != null ? meta.gainDb : meta.gain);
    if (gainDb == null) return 1;
    let gain = dbToLinear(gainDb + BOOST_DB);
    const peak = parseNumber(meta.peak);
    if (peak != null && peak > 0) gain = Math.min(gain, 1 / peak);
    return clampGain(gain);
  }

  function gainForTrack(track, options) {
    const opts = options || {};
    if (!track || opts.enabled === false) return 1;
    const meta = track.gain || track.replayGain || null;
    if (!meta) return 1;
    return computeGain({ gain: meta, enabled: true });
  }

  return {
    MIN_GAIN, MAX_GAIN, BOOST_DB,
    parseNumber, dbToLinear, clampGain, parseGainMetadata, computeGain, gainForTrack,
  };
});
