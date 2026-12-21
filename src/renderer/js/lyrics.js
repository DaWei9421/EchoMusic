(function () {
  var wrap = document.getElementById('wrap');
  var song = document.getElementById('lw-song');
  var line = document.getElementById('lw-line');
  var trans = document.getElementById('lw-trans');
  var next = document.getElementById('lw-next');
  var fill = document.getElementById('lw-bar-fill');
  var state = { line: '', next: '', trans: '', title: '', playing: false, hasLyric: false };

  function apply(p) {
    p = p || {};
    state.title = p.title || '';
    state.playing = !!p.playing;
    state.hasLyric = !!p.hasLyric;
    state.line = p.line || '';
    state.trans = p.trans || '';
    state.next = p.next || '';

    if (p.accent) {
      document.documentElement.style.setProperty('--accent', p.accent);
      document.documentElement.style.setProperty('--accent-light', 'color-mix(in srgb, ' + p.accent + ' 68%, #fff)');
    }
    wrap.classList.toggle('playing', state.playing && state.hasLyric && !!state.line);
    if (!state.title) {
      wrap.classList.add('idle');
      song.textContent = 'Music · 桌面歌词';
      line.textContent = '等待播放';
      trans.className = 'lw-trans';
      trans.textContent = '';
      next.textContent = '';
      fill.style.width = '0%';
      return;
    }
    wrap.classList.remove('idle');
    song.textContent = (state.playing ? '正在播放' : '已暂停') + ' · ' + state.title + (p.artist ? ' - ' + p.artist : '');
    if (state.hasLyric) {
      line.textContent = state.line || '♪';
      if (state.trans) { trans.textContent = state.trans; trans.className = 'lw-trans show'; }
      else { trans.textContent = ''; trans.className = 'lw-trans'; }
      next.textContent = state.next || '';
    } else {
      line.textContent = state.line || state.title;
      trans.className = 'lw-trans';
      trans.textContent = '';
      next.textContent = p.hasLyric === false ? '纯音乐，请静心聆听' : '';
    }
    var pct = typeof p.progress === 'number' ? Math.max(0, Math.min(100, p.progress)) : 0;
    fill.style.width = pct.toFixed(1) + '%';
  }

  if (window.echoAPI) {
    window.echoAPI.on('lyric:data', apply);
  }
  apply({});
})();
