(function () {
  var wrap = document.getElementById('wrap');
  var song = document.getElementById('lw-song');
  var line = document.getElementById('lw-line');
  var roman = document.getElementById('lw-roman');
  var trans = document.getElementById('lw-trans');
  var next = document.getElementById('lw-next');
  var fill = document.getElementById('lw-bar-fill');
  var state = { line: '', next: '', trans: '', title: '', playing: false, hasLyric: false };
  var wordsKey = '';
  var wordEls = [];

  function renderWords(words, key) {
    if (wordsKey === key && wordEls.length) return;
    wordsKey = key;
    wordEls = [];
    line.innerHTML = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i] || {};
      var sp = document.createElement('span');
      sp.className = 'lw-word';
      sp.dataset.s = String(w.start || 0);
      sp.dataset.e = String(w.end || w.start || 0);
      sp.textContent = w.text || '';
      line.appendChild(sp);
      wordEls.push(sp);
    }
    line.classList.add('has-words');
  }

  function clearWords(text) {
    wordsKey = '';
    wordEls = [];
    line.classList.remove('has-words');
    line.textContent = text;
  }

  function applyWordProgress(pos) {
    for (var i = 0; i < wordEls.length; i++) {
      var el = wordEls[i];
      var s = Number(el.dataset.s) || 0;
      var e = Number(el.dataset.e) || s;
      var pct = 0;
      if (pos >= e) pct = 100;
      else if (pos > s) pct = (pos - s) / Math.max(1, e - s) * 100;
      el.style.setProperty('--p', pct.toFixed(1) + '%');
    }
  }

  function hideAux() {
    if (roman) { roman.textContent = ''; roman.className = 'lw-roman'; }
    trans.textContent = '';
    trans.className = 'lw-trans';
  }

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
      clearWords('等待播放');
      hideAux();
      next.textContent = '';
      fill.style.width = '0%';
      return;
    }
    wrap.classList.remove('idle');
    song.textContent = (state.playing ? '正在播放' : '已暂停') + ' · ' + state.title + (p.artist ? ' - ' + p.artist : '');
    if (state.hasLyric) {
      var words = Array.isArray(p.words) && p.words.length ? p.words : null;
      if (words) {
        renderWords(words, state.title + '|' + state.line);
        applyWordProgress(Number(p.pos) || 0);
      } else {
        clearWords(state.line || '♪');
      }
      if (p.roman) { roman.textContent = p.roman; roman.className = 'lw-roman show'; }
      else { roman.textContent = ''; roman.className = 'lw-roman'; }
      if (state.trans) { trans.textContent = state.trans; trans.className = 'lw-trans show'; }
      else { trans.textContent = ''; trans.className = 'lw-trans'; }
      next.textContent = state.next || '';
    } else {
      clearWords(state.line || state.title);
      hideAux();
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
