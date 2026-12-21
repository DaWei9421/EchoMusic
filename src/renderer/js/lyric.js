(function () {
  window.E = window.E || {};
  const TIME_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  function parseOne(text) {
    const out = [];
    if (!text) return out;
    const rows = String(text).split(/\r?\n/);
    let offset = 0;
    for (const raw of rows) {
      const om = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i);
      if (om) { offset = Number(om[1]) || 0; continue; }
      TIME_RE.lastIndex = 0;
      const times = [];
      let m;
      while ((m = TIME_RE.exec(raw))) {
        const min = Number(m[1]) || 0, sec = Number(m[2]) || 0;
        const frac = m[3] ? Number(String(m[3]).padEnd(3, '0')) : 0;
        times.push(min * 60000 + sec * 1000 + frac);
      }
      if (!times.length) continue;
      let lineText = raw.replace(TIME_RE, '').replace(/\[[a-zA-Z]+:[^\]]*\]/g, '').trim();
      if (!lineText) continue;
      for (const t of times) out.push({ time: Math.max(0, t - offset), text: lineText });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  /** 解析 LRC 与翻译歌词，合并为 [{time,text,trans}] */
  function parse(lrc, tlyric) {
    const main = parseOne(lrc);
    const trans = parseOne(tlyric);
    if (!trans.length) return main.map(l => ({ time: l.time, text: l.text, trans: '' }));
    let j = 0;
    for (let i = 0; i < main.length; i++) {
      const t = main[i].time;
      while (j < trans.length - 1 && trans[j + 1].time <= t + 30) j++;
      let best = -1, bestDiff = 1e9;
      for (let k = Math.max(0, j - 2); k <= Math.min(trans.length - 1, j + 2); k++) {
        const d = Math.abs(trans[k].time - t);
        if (d < bestDiff) { bestDiff = d; best = k; }
      }
      if (best >= 0 && bestDiff <= 150) main[i].trans = trans[best].text;
      else main[i].trans = '';
    }
    return main;
  }

  /** 二分查找当前时间对应的歌词行（最后一条 time <= ms） */
  function findIndex(lines, ms) {
    if (!lines || !lines.length) return -1;
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= ms + 80) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  E.lyric = { parse, findIndex };
})();
