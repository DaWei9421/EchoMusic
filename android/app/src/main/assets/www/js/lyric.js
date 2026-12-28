(function () {
  window.E = window.E || {};
  const engine = window.E.lyricEngine;
  if (!engine) { console.error('[lyric] 未找到六轨歌词引擎 lyric-engine.js'); return; }
  // 兼容旧接口：E.lyric.parse / E.lyric.findIndex，同时暴露六轨游标能力
  E.lyric = {
    parse: engine.parse,
    findIndex: engine.findIndex,
    locate: engine.locate,
    wordStates: engine.wordStates,
    hasEnhanced: engine.hasEnhanced,
    engine: engine,
  };
})();
