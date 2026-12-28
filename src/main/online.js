const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// 统一的请求重试：网络抖动/超时/5xx 时自动重试一次，错误信息更友好
async function requestWithRetry(url, opts, asJSON) {
  const timeout = opts.timeout || 12000;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: opts.method || 'GET',
        headers: Object.assign({ 'User-Agent': UA, Accept: 'application/json, text/plain, */*' }, asJSON ? { Referer: 'https://music.163.com/' } : {}, opts.headers || {}),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      const text = await res.text();
      if (!asJSON) return text;
      try { return JSON.parse(text); } catch (e) { throw new Error('接口返回格式异常'); }
    } catch (e) {
      lastErr = e;
      const retriable = !e.status || e.status >= 500 || e.status === 429;
      if (!retriable) break;
      if (attempt === 0) await new Promise(r => setTimeout(r, 300));
    }
  }
  if (lastErr) {
    if (lastErr.name === 'TimeoutError' || lastErr.name === 'AbortError') throw new Error('请求超时，请检查网络后重试');
    throw lastErr;
  }
  throw new Error('请求失败');
}

async function fetchJSON(url, opts = {}) {
  return await requestWithRetry(url, opts, true);
}

async function fetchText(url, opts = {}) {
  return await requestWithRetry(url, opts, false);
}

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return m; } })
    .trim();
}

function fmtInterval(ms) {
  const s = Math.round((ms || 0) / 1000);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

/* ------------------------------ 网易云 ------------------------------ */
async function neteaseSearch(keyword, limit = 30, offset = 0) {
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}&offset=${offset}`;
  let data;
  try {
    data = await fetchJSON(url);
  } catch (e) {
    throw new Error('在线搜索失败（网络不可用或接口受限）：' + e.message);
  }
  if (data && data.code != null && Number(data.code) !== 200) {
    const code = Number(data.code);
    if (code === -462) throw new Error('网易云搜索触发安全验证（-462），该源暂时不可用');
    throw new Error('网易云搜索接口返回异常（code=' + code + '）');
  }
  const songs = (data && data.result && data.result.songs) || [];
  return songs.map(s => {
    const artist = (s.ar || []).map(a => a.name).filter(Boolean).join(' / ') || '未知歌手';
    const album = (s.al && s.al.name) || '';
    let cover = (s.al && s.al.picUrl) || '';
    if (cover) cover = cover.replace(/^http:/, 'https:') + '?param=240y240';
    const info = {
      songmid: String(s.id), songId: s.id, id: s.id, name: s.name, singer: artist, albumName: album,
      albumId: s.al && s.al.id, interval: fmtInterval(s.dt), img: cover, source: 'wy',
    };
    return {
      key: 'wy:' + s.id, source: 'wy', id: String(s.id), name: s.name, artist, album,
      duration: s.dt || 0, cover, info, fee: s.fee,
    };
  });
}

async function neteaseLyric(id) {
  if (!id) return { lyric: '', tlyric: '', romalrc: '', yrc: '', ytlrc: '', yrlrc: '' };
  try {
    const data = await fetchJSON(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1&yv=1&rv=1`);
    return {
      lyric: (data && data.lrc && data.lrc.lyric) || '',
      tlyric: (data && data.tlyric && data.tlyric.lyric) || '',
      romalrc: (data && data.romalrc && data.romalrc.lyric) || '',
      yrc: (data && data.yrc && data.yrc.yrc) || '',
      ytlrc: (data && data.ytlrc && data.ytlrc.lyric) || '',
      yrlrc: (data && data.yrlrc && data.yrlrc.lyric) || '',
    };
  } catch (e) {
    return { lyric: '', tlyric: '', romalrc: '', yrc: '', ytlrc: '', yrlrc: '' };
  }
}

/* ------------------------------ 酷我 ------------------------------ */
async function kuwoSearch(keyword, limit = 30, page = 1) {
  const url = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(keyword)}&pn=${Math.max(0, page - 1)}&rn=${limit}&uid=0&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1`;
  let data;
  try { data = await fetchJSON(url, { headers: { Referer: 'http://www.kuwo.cn/' } }); } catch (e) { throw new Error('在线搜索失败（网络不可用或接口受限）：' + e.message); }
  const list = (data && data.abslist) || [];
  return list.map(it => {
    const id = String(it.DC_TARGETID || (it.MUSICRID || '').replace(/^MUSIC_/, '') || '');
    if (!id) return null;
    const name = decodeEntities(it.SONGNAME) || '未知歌曲';
    const artist = decodeEntities(it.ARTIST) || '未知歌手';
    const album = decodeEntities(it.ALBUM);
    const dur = (parseInt(it.DURATION, 10) || 0) * 1000;
    const cover = it.web_albumpic_short ? 'https://img4.kuwo.cn/star/albumcover/' + it.web_albumpic_short : '';
    const info = {
      songmid: id, id, source: 'kw', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      albumId: it.ALBUMID || '', duration: dur, format: it.FORMAT || '',
    };
    return { key: 'kw:' + id, source: 'kw', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean);
}

async function kuwoLyric(id) {
  if (!id) return { lyric: '', tlyric: '' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (attempt) await sleep(350 * attempt);
      const token = Math.random().toString(36).slice(2, 10).toUpperCase() + Math.random().toString(36).slice(2, 10).toUpperCase();
      const raw = await fetchText(`https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}&httpsStatus=1`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          Referer: 'https://m.kuwo.cn/newh5app/play_detail/' + encodeURIComponent(id),
          Cookie: 'kw_token=' + token,
        },
        timeout: 8000,
      });
      const m = raw.match(/\{[\s\S]*\}$/);
      const data = JSON.parse(m ? m[0] : raw);
      const list = (data && data.data && data.data.lrclist) || [];
      if (!list.length) continue;
      const lines = list.map(x => {
        const t = Number(x.time) || 0;
        const mm = Math.floor(t / 60), ss = (t % 60).toFixed(2).padStart(5, '0');
        return `[${String(mm).padStart(2, '0')}:${ss}]${decodeEntities(x.lineLyric || '')}`;
      });
      return { lyric: lines.join('\n'), tlyric: '' };
    } catch (e) { /* retry */ }
  }
  return { lyric: '', tlyric: '' };
}

async function fallbackLyricBySearch(name, singer) {
  if (!name) return { lyric: '', tlyric: '' };
  try {
    const list = await qqSearch((name + ' ' + (singer || '')).trim(), 1, 1);
    if (list[0] && list[0].info && list[0].info.songmid) return await qqLyric(list[0].info.songmid);
  } catch (e) { /* ignore */ }
  return { lyric: '', tlyric: '' };
}

/* ------------------------------ QQ音乐 ------------------------------ */
// QQ 音乐接口在不同地区/运营商线路差异较大：单次短超时依次尝试多个域名与备用路径，避免一个节点慢导致整体失效
async function qqFetchAny(urls, opts = {}) {
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: Object.assign({ 'User-Agent': UA, Accept: 'application/json, text/plain, */*' }, opts.headers || {}),
        signal: AbortSignal.timeout(opts.timeout || 4500),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      try { return JSON.parse(text); } catch (e) { throw new Error('接口返回格式异常'); }
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr && (lastErr.name === 'TimeoutError' || lastErr.name === 'AbortError')) throw new Error('请求超时，请检查网络后重试');
  throw lastErr || new Error('请求失败');
}
async function qqSearch(keyword, limit = 30, page = 1) {
  const qs = `w=${encodeURIComponent(keyword)}&p=${Math.max(1, page)}&n=${limit}&format=json&cr=1&new_json=1`;
  const urls = [
    `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?${qs}`,
    `https://c6.y.qq.com/soso/fcgi-bin/client_search_cp?${qs}`,
    `https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?${qs}`,
  ];
  let data;
  try { data = await qqFetchAny(urls, { headers: { Referer: 'https://y.qq.com/' } }); } catch (e) { throw new Error('在线搜索失败（网络不可用或接口受限）：' + e.message); }
  const list = (data && data.data && data.data.song && data.data.song.list) || [];
  return list.map(s => {
    const id = String(s.mid || '');
    if (!id) return null;
    const name = decodeEntities(s.name || s.title) || '未知歌曲';
    const artist = (s.singer || []).map(a => a.name).filter(Boolean).join(' / ') || '未知歌手';
    const album = (s.album && s.album.name) || '';
    const dur = (parseInt(s.interval, 10) || 0) * 1000;
    const albumMid = (s.album && s.album.mid) || '';
    const cover = albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg` : '';
    const mediaMid = (s.file && s.file.media_mid) || s.strMediaMid || s.media_mid || '';
    const info = {
      songmid: id, id, source: 'tx', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      strMediaMid: mediaMid, media_mid: mediaMid, songId: s.id, albumId: s.album && s.album.id, albumMid, duration: dur,
    };
    return { key: 'tx:' + id, source: 'tx', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean);
}

async function qqLyric(mid) {
  if (!mid) return { lyric: '', tlyric: '' };
  const dec = s => String(s || '').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, n) => { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return m; } });
  try {
    const qs = `songmid=${encodeURIComponent(mid)}&format=json&nobase64=1&g_tk=5381`;
    const data = await qqFetchAny([
      `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${qs}`,
      `https://c6.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${qs}`,
    ], { headers: { Referer: 'https://y.qq.com/portal/player.html' } });
    return { lyric: dec(data && data.lyric), tlyric: dec(data && data.trans) };
  } catch (e) {
    return { lyric: '', tlyric: '' };
  }
}

/* ------------------------------ 酷狗 ------------------------------ */
async function kugouSearch(keyword, limit = 30, page = 1) {
  const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(keyword)}&page=${Math.max(1, page)}&pagesize=${limit}&showtype=1`;
  let data;
  try { data = await fetchJSON(url, { headers: { Referer: 'https://m.kugou.com/' } }); } catch (e) { throw new Error('在线搜索失败（网络不可用或接口受限）：' + e.message); }
  const list = (data && data.data && data.data.info) || [];
  return list.map(k => {
    const id = String(k.hash || '');
    if (!id) return null;
    const name = decodeEntities(k.songname) || '未知歌曲';
    const artist = decodeEntities(k.singername) || '未知歌手';
    const album = decodeEntities(k.album_name) || '';
    const dur = (parseInt(k.duration, 10) || 0) * 1000;
    let cover = (k.trans_param && k.trans_param.union_cover) || '';
    if (cover) cover = cover.replace('{size}', '400').replace(/^http:/, 'https:');
    const info = {
      hash: id, songmid: id, id, source: 'kg', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      albumId: k.album_id || '', albumAudioId: k.album_audio_id, audioId: k.audio_id, duration: dur,
      hash320: k['320hash'] || '', sqhash: k.sqhash || '', filename: k.filename || '',
    };
    return { key: 'kg:' + id, source: 'kg', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean);
}

async function kugouLyric(hash) {
  if (!hash) return { lyric: '', tlyric: '' };
  try {
    const s = await fetchJSON(`http://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=${encodeURIComponent(hash)}`, { headers: { Referer: 'https://m.kugou.com/' } });
    const c = s && s.candidates && s.candidates[0];
    if (!c) return { lyric: '', tlyric: '' };
    const d = await fetchJSON(`http://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(c.id)}&accesskey=${encodeURIComponent(c.accesskey)}&fmt=lrc&charset=utf8`, { headers: { Referer: 'https://m.kugou.com/' } });
    const text = d && d.content ? Buffer.from(String(d.content), 'base64').toString('utf8') : '';
    return { lyric: text, tlyric: '' };
  } catch (e) {
    return { lyric: '', tlyric: '' };
  }
}

/* ------------------------------ 咪咕 ------------------------------ */
async function miguSearch(keyword, limit = 30, page = 1) {
  const sw = encodeURIComponent(JSON.stringify({ song: 1, album: 0, singer: 0, tagSong: 1, mv: 0, playlist: 0, manSong: 0 }));
  const url = `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?text=${encodeURIComponent(keyword)}&pageNo=${Math.max(1, page)}&pageSize=${limit}&searchSwitch=${sw}`;
  let data;
  try { data = await fetchJSON(url, { headers: { Referer: 'https://music.migu.cn/' } }); } catch (e) { throw new Error('在线搜索失败（网络不可用或接口受限）：' + e.message); }
  const list = (data && data.songResultData && data.songResultData.result) || [];
  return list.map(m => {
    const copyrightId = String(m.copyrightId || '');
    if (!copyrightId) return null;
    const name = decodeEntities(m.name) || '未知歌曲';
    const artist = (m.singers || []).map(x => x.name).filter(Boolean).join(' / ') || '未知歌手';
    const album = (m.albums && m.albums[0] && m.albums[0].name) || '';
    const imgs = m.imgItems || [];
    const img = imgs.find(x => x.imgSizeType === '02') || imgs[0] || {};
    const cover = img.img || '';
    const dur = miguDuration(m);
    const info = {
      copyrightId, songmid: copyrightId, id: copyrightId, source: 'mg', name, singer: artist, albumName: album,
      img: cover, mgId: m.id, contentId: m.contentId || '', albumId: (m.albums && m.albums[0] && m.albums[0].id) || '',
      lyricUrl: m.lyricUrl || '', duration: dur, interval: fmtInterval(dur),
    };
    return { key: 'mg:' + copyrightId, source: 'mg', id: copyrightId, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean);
}

// 咪咕搜索接口不直接返回时长，但会返回各音质文件大小；已知 LQ=64kbps / PQ=128kbps / HQ=320kbps
// 时长(ms) = size(bytes) * 8 / kbps，与真实时长误差约 1 秒内
function miguDuration(m) {
  const formats = Array.isArray(m && m.rateFormats) ? m.rateFormats : [];
  const kbpsMap = { LQ: 64, PQ: 128, HQ: 320 };
  for (const f of formats) {
    const kbps = kbpsMap[f && f.formatType];
    const size = parseInt(f && f.size, 10);
    if (!kbps || !size) continue;
    const ms = Math.round(size * 8 / kbps);
    if (ms > 15000 && ms < 30 * 60 * 1000) return ms;
  }
  return 0;
}

async function miguLyric(lyricUrl) {
  if (!lyricUrl) return { lyric: '', tlyric: '' };
  try {
    const text = await fetchText(lyricUrl, { timeout: 10000 });
    return { lyric: text || '', tlyric: '' };
  } catch (e) {
    return { lyric: '', tlyric: '' };
  }
}

/* ------------------------------ 榜单与热搜 ------------------------------ */
// QQ 音乐榜单：26 热歌 / 4 飙升 / 27 新歌
async function qqTopList(topId = 26, limit = 30) {
  const qs = `topid=${encodeURIComponent(topId)}&format=json&page=detail&num=${Math.max(1, Math.min(60, limit))}&song_begin=0&tpl=3&type=top&cr=1&new_json=1`;
  let data;
  try {
    data = await qqFetchAny([
      `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?${qs}`,
      `https://c6.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?${qs}`,
    ], { headers: { Referer: 'https://y.qq.com/' } });
  } catch (e) { throw new Error('榜单获取失败：' + e.message); }
  const list = (data && data.songlist) || [];
  return list.map(it => {
    const s = (it && it.data) || it || {};
    const id = String(s.songmid || s.mid || '');
    if (!id) return null;
    const name = decodeEntities(s.songname || s.title) || '未知歌曲';
    const artist = (Array.isArray(s.singer) ? s.singer.map(x => (x && x.name) || '').filter(Boolean).join(' / ') : '') || '未知歌手';
    const album = decodeEntities(s.albumname) || '';
    const albumMid = s.albummid || '';
    const dur = (parseInt(s.interval, 10) || 0) * 1000;
    const cover = albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg` : '';
    const mediaMid = s.strMediaMid || s.media_mid || '';
    const info = {
      songmid: id, id, source: 'tx', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      strMediaMid: mediaMid, media_mid: mediaMid, songId: s.songid || s.id, albumId: s.albumid, albumMid, duration: dur,
    };
    return { key: 'tx:' + id, source: 'tx', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean).slice(0, Math.max(1, limit));
}

async function qqHotKey() {
  try {
    const qs = 'format=json&g_tk=5381';
    const data = await qqFetchAny([
      `https://c.y.qq.com/splcloud/fcgi-bin/gethotkey.fcg?${qs}`,
      `https://c6.y.qq.com/splcloud/fcgi-bin/gethotkey.fcg?${qs}`,
    ], { headers: { Referer: 'https://y.qq.com/' } });
    const list = (data && data.data && data.data.hotkey) || [];
    return list.map(x => decodeEntities(String((x && x.k) || '')).trim()).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// 酷我榜单：16 热歌 / 93 飙升
async function kuwoBang(bangId = 16, limit = 30) {
  const url = `http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=${Math.max(1, Math.min(60, limit))}&type=bang&data=content&id=${encodeURIComponent(bangId)}&show_copyright_off=0&pcmp4=1&vipver=1&encoding=utf8`;
  let data;
  try { data = await fetchJSON(url, { headers: { Referer: 'http://www.kuwo.cn/' } }); } catch (e) { throw new Error('榜单获取失败：' + e.message); }
  const list = (data && data.musiclist) || [];
  return list.map(it => {
    const id = String(it.id || '');
    if (!id) return null;
    const name = decodeEntities(it.name) || '未知歌曲';
    const artist = decodeEntities(it.artist) || '未知歌手';
    const album = decodeEntities(it.album) || '';
    const dur = (parseInt(it.song_duration, 10) || 0) * 1000;
    const cover = it.web_albumpic_short ? 'https://img4.kuwo.cn/star/albumcover/' + it.web_albumpic_short : '';
    const info = {
      songmid: id, id, source: 'kw', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      albumId: it.albumid || '', duration: dur, format: 'MP3',
    };
    return { key: 'kw:' + id, source: 'kw', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean).slice(0, Math.max(1, limit));
}

// 酷狗榜单：8888 TOP500 / 6666 飙升
async function kugouRank(rankId = 6666, limit = 30) {
  const url = `http://mobilecdn.kugou.com/api/v3/rank/song?rankid=${encodeURIComponent(rankId)}&page=1&pagesize=${Math.max(1, Math.min(60, limit))}&format=json`;
  let data;
  try { data = await fetchJSON(url, { headers: { Referer: 'https://m.kugou.com/' } }); } catch (e) { throw new Error('榜单获取失败：' + e.message); }
  const list = (data && data.data && data.data.info) || [];
  return list.map(k => {
    const id = String(k.hash || '');
    if (!id) return null;
    const name = decodeEntities(k.songname) || '未知歌曲';
    let artist = decodeEntities(k.singername) || '';
    if (!artist && Array.isArray(k.authors)) artist = k.authors.map(a => (a && a.author_name) || '').filter(Boolean).join(' / ');
    if (!artist && k.filename && k.filename.indexOf(' - ') > 0) artist = k.filename.split(' - ')[0].trim();
    artist = artist || '未知歌手';
    const album = decodeEntities(k.album_name || k.remark) || '';
    const dur = (parseInt(k.duration, 10) || 0) * 1000;
    let cover = (k.trans_param && k.trans_param.union_cover) || k.album_sizable_cover || '';
    if (cover) cover = cover.replace('{size}', '400').replace(/^http:/, 'https:');
    const info = {
      hash: id, songmid: id, id, source: 'kg', name, singer: artist, albumName: album, interval: fmtInterval(dur), img: cover,
      albumId: k.album_id || '', albumAudioId: k.album_audio_id, audioId: k.audio_id, duration: dur,
      hash320: k['320hash'] || '', sqhash: k.sqhash || '', filename: k.filename || '',
    };
    return { key: 'kg:' + id, source: 'kg', id, name, artist, album, duration: dur, cover, info };
  }).filter(Boolean).slice(0, Math.max(1, limit));
}

/* ------------------------------ 网易云榜单 ------------------------------ */
// 网易云榜单：3778678 热歌 / 19723756 飙升 / 3779629 新歌 / 2884035 原创
async function neteaseTopList(topId = 3778678, limit = 30) {
  const url = `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(topId)}`;
  let data;
  try { data = await fetchJSON(url, { timeout: 10000 }); } catch (e) { throw new Error('榜单获取失败：' + e.message); }
  const tracks = (data && data.result && data.result.tracks) || [];
  return tracks.slice(0, Math.max(1, limit)).map(s => {
    if (!s || !s.id) return null;
    const name = decodeEntities(s.name) || '未知歌曲';
    const artist = (s.artists || s.ar || []).map(a => a.name).filter(Boolean).join(' / ') || '未知歌手';
    const albumObj = s.album || s.al || {};
    const album = decodeEntities(albumObj.name) || '';
    const dur = s.duration || s.dt || 0;
    let cover = albumObj.picUrl || '';
    if (cover) cover = cover.replace(/^http:/, 'https:') + '?param=300y300';
    const info = {
      songmid: String(s.id), songId: s.id, id: s.id, name, singer: artist, albumName: album,
      albumId: albumObj.id, interval: fmtInterval(dur), img: cover, source: 'wy', duration: dur,
    };
    return { key: 'wy:' + s.id, source: 'wy', id: String(s.id), name, artist, album, duration: dur, cover, info };
  }).filter(Boolean);
}

module.exports = {
  neteaseSearch, neteaseLyric,
  kuwoSearch, kuwoLyric, fallbackLyricBySearch,
  qqSearch, qqLyric,
  kugouSearch, kugouLyric,
  miguSearch, miguLyric,
  qqTopList, qqHotKey, kuwoBang, kugouRank, neteaseTopList,
  UA,
};
