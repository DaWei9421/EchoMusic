/* 共享六轨歌词引擎（桌面端与安卓 WebView 共用，同时支持 Node 单元测试）
 * 六轨模型：原文 / 翻译 / 罗马音 各有 standard（行级）与 enhanced（逐字时间戳）两条轨道。
 * 支持格式：标准 LRC（多时间标签、[offset:]）、增强 LRC（<mm:ss.xx> 逐字）、
 * YRC（[start,duration](start,dur,?)word）、QRC（[start,duration]word(start,dur)）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.E = root.E || {};
    root.E.lyricEngine = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const WORD_TAG_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
  const YRC_LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
  const YRC_WORD_RE = /\((\d+),(\d+)(?:,\d+)?\)([^(]*)/g;
  const QRC_WORD_RE = /([^()]*)\((\d+),(\d+)\)/g;

  function toMs(min, sec, frac) {
    const f = frac ? Number(String(frac).padEnd(3, '0').slice(0, 3)) : 0;
    return (Number(min) || 0) * 60000 + (Number(sec) || 0) * 1000 + f;
  }
  function safeTime(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  }
  function cleanText(s) {
    return String(s == null ? '' : s).replace(/\u200b/g, '').trim();
  }
  // 逐字片段保留英文词间空格，只清理零宽字符与不换行空格
  function cleanWordText(s) {
    return String(s == null ? '' : s).replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
  }
  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  /** 解析单轨文本，自动识别 YRC / 增强 LRC / 标准 LRC */
  function parseTrack(text) {
    const out = [];
    if (!text) return out;
    const src = String(text);
    // YRC：[start,duration](start,dur,?)word...(整体格式)
    if (/^\[\d+,\d+\]\s*\(/m.test(src)) {
      const rows = src.split(/\r?\n/);
      for (const raw of rows) {
        const m = YRC_LINE_RE.exec(raw.trim());
        if (!m) continue;
        const start = safeTime(m[1]);
        const dur = safeTime(m[2]);
        const body = m[3] || '';
        if (!/^\s*\(\d+,\d+/.test(body)) continue;
        const words = [];
        YRC_WORD_RE.lastIndex = 0;
        let wm;
        while ((wm = YRC_WORD_RE.exec(body))) {
          const ws = safeTime(wm[1]);
          const wd = safeTime(wm[2]);
          const wt = cleanWordText(wm[3]);
          if (!wt.trim()) continue;
          words.push({ start: ws, end: ws + Math.max(1, wd), text: wt });
        }
        const plain = cleanText(words.length ? words.map(w => w.text).join('') : body.replace(/\([^)]*\)/g, ''));
        if (!plain) continue;
        out.push({
          time: start,
          endTime: start + Math.max(1, dur),
          text: plain,
          words: words.length ? words : null,
        });
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    }
    // QRC：[start,duration]word(start,dur)... 交由 parseQrcTrack 统一处理
    if (/^\[\d+,\d+\]/m.test(src)) return [];

    const rows = src.split(/\r?\n/);
    let offset = 0;
    for (const raw of rows) {
      const om = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i.exec(raw);
      if (om) { offset = Number(om[1]) || 0; continue; }
      const lineTimeOffset = offset;
      TIME_TAG_RE.lastIndex = 0;
      const times = [];
      let m;
      while ((m = TIME_TAG_RE.exec(raw))) {
        times.push(toMs(m[1], m[2], m[3]));
      }
      if (!times.length) continue;
      let body = raw.replace(TIME_TAG_RE, '').replace(/\[[a-zA-Z#]+:[^\]]*\]/g, '').trim();
      if (!body) continue;

      // 增强 LRC：<mm:ss.xx>word<mm:ss.xx>word
      let words = null;
      if (/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/.test(body)) {
        words = [];
        const marks = [];
        WORD_TAG_RE.lastIndex = 0;
        let wm;
        while ((wm = WORD_TAG_RE.exec(body))) {
          marks.push({ at: toMs(wm[1], wm[2], wm[3]), from: wm.index, to: wm.index + wm[0].length });
        }
        for (let i = 0; i < marks.length; i++) {
          const cur = marks[i];
          const endIdx = i + 1 < marks.length ? marks[i + 1].from : body.length;
          const wt = cleanWordText(body.slice(cur.to, endIdx).replace(WORD_TAG_RE, '').replace(/\[[a-zA-Z#]+:[^\]]*\]/g, ''));
          if (!wt.trim()) continue;
          words.push({ start: Math.max(0, cur.at - lineTimeOffset), end: 0, text: wt });
        }
        body = cleanText(body.replace(WORD_TAG_RE, ''));
        if (!words.length) words = null;
      }
      const plain = cleanText(body);
      if (!plain && !(words && words.length)) continue;
      for (const t of times) {
        const adjusted = Math.max(0, t - lineTimeOffset);
        out.push({
          time: adjusted,
          text: plain || words.map(w => w.text).join(''),
          words: words ? words.map(w => ({ start: Math.max(0, w.start), end: 0, text: w.text })) : null,
        });
      }
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  /** 解析 QRC 单轨（[start,duration]word(start,dur)word(start,dur)） */
  function parseQrcTrack(text) {
    const out = [];
    if (!text) return out;
    const rows = String(text).split(/\r?\n/);
    for (const raw of rows) {
      const m = YRC_LINE_RE.exec(raw.trim());
      if (!m) continue;
      const start = safeTime(m[1]);
      const dur = safeTime(m[2]);
      const body = m[3] || '';
      if (/^\(\d+,\d+/.test(body)) continue; // YRC 行，交由 parseTrack 处理
      const words = [];
      QRC_WORD_RE.lastIndex = 0;
      let wm;
      while ((wm = QRC_WORD_RE.exec(body))) {
        const wt = cleanWordText(wm[1]);
        const wsRaw = safeTime(wm[2]);
        const wd = safeTime(wm[3]);
        if (!wt.trim()) continue;
        let ws = wsRaw;
        if (start > 0 && ws < start - 500) ws += start;
        words.push({ start: ws, end: ws + Math.max(1, wd), text: wt });
      }
      const plain = cleanText(words.length ? words.map(w => w.text).join('') : body.replace(/\([^)]*\)/g, ''));
      if (!plain) continue;
      out.push({
        time: start,
        endTime: start + Math.max(1, dur),
        text: plain,
        words: words.length ? words : null,
      });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  function parseAny(text) {
    if (!text) return [];
    let lines = parseTrack(text);
    if (!lines.length) lines = parseQrcTrack(text);
    return lines;
  }

  // 纯文本歌词（无时间轴）：所有行全部点亮、不可跳转，仅作展示
  function parsePlainText(text) {
    const out = [];
    if (!text) return out;
    const rows = String(text).split(/\r?\n/);
    for (const raw of rows) {
      const s = raw.trim();
      if (!s) continue;
      // 跳过 [ti:] / [ar:] / [al:] / [by:] / [offset:] 等元数据标签行
      if (/^\[[a-zA-Z#]+:[^\]]*\]$/.test(s)) continue;
      const body = cleanText(s.replace(TIME_TAG_RE, ''));
      if (!body) continue;
      out.push({
        time: 0,
        endTime: 0,
        duration: 0,
        text: body,
        trans: '',
        roman: '',
        words: null,
        transWords: null,
        romanWords: null,
        enhanced: false,
        plain: true,
        tracks: {
          original: { standard: body, enhanced: null },
          translation: { standard: '', enhanced: null },
          romanization: { standard: '', enhanced: null },
        },
      });
    }
    return out;
  }

  // 将辅助轨（翻译 / 罗马音）按时间就近匹配到主轨行
  function matchAux(mainLines, auxLines, tolerance) {
    const tol = tolerance == null ? 200 : tolerance;
    if (!mainLines.length || !auxLines.length) return mainLines.map(() => null);
    const out = new Array(mainLines.length);
    let j = 0;
    for (let i = 0; i < mainLines.length; i++) {
      const t = mainLines[i].time;
      while (j < auxLines.length - 1 && auxLines[j + 1].time <= t) j++;
      let best = -1;
      let bestDiff = tol + 1;
      for (let k = Math.max(0, j - 1); k <= Math.min(auxLines.length - 1, j + 2); k++) {
        const d = Math.abs(auxLines[k].time - t);
        if (d < bestDiff) { bestDiff = d; best = k; }
      }
      out[i] = (best >= 0 && bestDiff <= tol) ? auxLines[best] : null;
    }
    return out;
  }

  function finalizeWords(words, lineStart, lineEnd) {
    if (!words || !words.length) return null;
    const list = words
      .map(w => ({ start: safeTime(w.start), end: w.end ? safeTime(w.end) : 0, text: cleanWordText(w.text) }))
      .filter(w => !!(w.text && w.text.trim()))
      .sort((a, b) => a.start - b.start);
    if (!list.length) return null;
    for (let i = 0; i < list.length; i++) {
      if (!list[i].end || list[i].end <= list[i].start) {
        const nextStart = i + 1 < list.length ? list[i + 1].start : lineEnd;
        list[i].end = Math.max(list[i].start + 1, nextStart > list[i].start ? nextStart : lineEnd);
      }
      if (list[i].end <= list[i].start) list[i].end = list[i].start + 1;
    }
    return list;
  }

  /**
   * 解析六轨歌词。
   * @param {string} lrc 原文（标准/增强 LRC 或 YRC）
   * @param {string} tlyric 翻译歌词（LRC）
   * @param {object|string} opts { romalrc, rlyric, yrc, ytlrc, yrlrc }；传字符串时等价于 { romalrc }
   * @returns {Array} 歌词行数组，保持旧版 { time, text, trans } 兼容
   */
  function parse(lrc, tlyric, opts) {
    if (typeof opts === 'string') opts = { romalrc: opts };
    opts = opts || {};
    const yrcText = opts.yrc ? String(opts.yrc) : '';
    const lrcText = lrc ? String(lrc) : '';
    let main = [];
    if (yrcText) main = parseAny(yrcText);
    if (!main.length && lrcText) main = parseAny(lrcText);
    if (!main.length) {
      // 没有任何时间标签时回退为纯文本歌词（全部点亮、不参与定位与跳转）
      if (lrcText) return parsePlainText(lrcText);
      if (yrcText) return parsePlainText(yrcText);
      return [];
    }

    // 主轨若用 YRC 解析，但翻译/罗马音是按 LRC 行时间给的，用 350ms 容差兜底匹配
    const tol = yrcText && main.length ? 350 : 200;

    const transStd = parseAny(tlyric || '');
    const transEnh = parseAny(opts.ytlrc || '');
    const transAux = transStd.length ? transStd : transEnh;
    const transEnhAux = transEnh.length ? transEnh : null;

    const romaStd = parseAny(opts.romalrc || opts.rlyric || '');
    const romaEnh = parseAny(opts.yrlrc || '');
    const romaAux = romaStd.length ? romaStd : romaEnh;
    const romaEnhAux = romaEnh.length ? romaEnh : null;

    const transMatch = matchAux(main, transAux, tol);
    const transEnhMatch = transEnhAux ? matchAux(main, transEnhAux, tol) : null;
    const romaMatch = matchAux(main, romaAux, tol);
    const romaEnhMatch = romaEnhAux ? matchAux(main, romaEnhAux, tol) : null;

    const out = [];
    for (let i = 0; i < main.length; i++) {
      const m = main[i];
      const nextTime = i + 1 < main.length ? main[i + 1].time : 0;
      let end = m.endTime || (nextTime > m.time ? nextTime : 0);
      if (!end) {
        const lastWordEnd = m.words && m.words.length ? Math.max.apply(null, m.words.map(w => w.end || w.start)) : 0;
        end = Math.max(m.time + 1000, lastWordEnd || 0, m.time + 4000);
      }
      if (end <= m.time) end = m.time + 1000;
      const words = finalizeWords(m.words, m.time, end);
      const tl = transMatch[i];
      const te = transEnhMatch ? transEnhMatch[i] : null;
      const rl = romaMatch[i];
      const re = romaEnhMatch ? romaEnhMatch[i] : null;
      const transText = tl ? tl.text : (te ? te.text : '');
      const romanText = rl ? rl.text : (re ? re.text : '');
      const transWords = te && te.words ? finalizeWords(te.words, m.time, end) : null;
      const romanWords = re && re.words ? finalizeWords(re.words, m.time, end) : null;
      out.push({
        time: m.time,
        endTime: end,
        duration: end - m.time,
        text: m.text,
        trans: transText,
        roman: romanText,
        words: words,
        transWords: transWords,
        romanWords: romanWords,
        enhanced: !!(words && words.length),
        tracks: {
          original: { standard: m.text, enhanced: words },
          translation: { standard: transText, enhanced: transWords },
          romanization: { standard: romanText, enhanced: romanWords },
        },
      });
    }
    return out;
  }

  /** 二分查找当前时间对应的歌词行（最后一条 time <= ms + tolerance）；纯文本歌词无时间轴，返回 -1 */
  function findIndex(lines, ms, tolerance) {
    if (!lines || !lines.length) return -1;
    if (lines[0] && lines[0].plain) return -1;
    const tol = tolerance == null ? 80 : tolerance;
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= ms + tol) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  /** 六轨游标定位：返回当前行、当前词与词内进度 */
  function locate(lines, ms, tolerance) {
    const idx = findIndex(lines, ms, tolerance);
    if (idx < 0) return { index: -1, line: null, wordIndex: -1, word: null, progress: 0 };
    const line = lines[idx];
    const words = line && line.words;
    if (words && words.length) {
      let wi = -1;
      for (let i = 0; i < words.length; i++) {
        if (words[i].start <= ms + 20) wi = i;
        else break;
      }
      if (wi < 0) return { index: idx, line: line, wordIndex: -1, word: null, progress: 0 };
      const w = words[wi];
      const span = Math.max(1, (w.end || w.start + 1) - w.start);
      return {
        index: idx, line: line, wordIndex: wi, word: w,
        progress: clamp01((ms - w.start) / span),
      };
    }
    const span = Math.max(1, (line.endTime || line.time + 1) - line.time);
    return {
      index: idx, line: line, wordIndex: -1, word: null,
      progress: clamp01((ms - line.time) / span),
    };
  }

  /** 返回当前行每个词的填充状态，用于逐字渲染 */
  function wordStates(line, ms) {
    if (!line || !line.words || !line.words.length) return [];
    return line.words.map(w => {
      const span = Math.max(1, (w.end || w.start + 1) - w.start);
      let state = 'future';
      let progress = 0;
      if (ms >= (w.end || w.start + 1)) { state = 'past'; progress = 1; }
      else if (ms >= w.start) { state = 'active'; progress = clamp01((ms - w.start) / span); }
      return { text: w.text, start: w.start, end: w.end, state: state, progress: progress };
    });
  }

  function hasEnhanced(lines) {
    return !!(lines && lines.some(l => l && ((l.words && l.words.length) || (l.transWords && l.transWords.length) || (l.romanWords && l.romanWords.length))));
  }

  return {
    parse: parse,
    parseTrack: parseTrack,
    parseQrcTrack: parseQrcTrack,
    findIndex: findIndex,
    locate: locate,
    wordStates: wordStates,
    hasEnhanced: hasEnhanced,
  };
});
