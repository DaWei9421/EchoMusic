const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const mm = require('music-metadata');
const loudness = require('../renderer/js/loudness.js');

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.wma', '.ape', '.aiff', '.aif']);
const SKIP_DIRS = new Set(['node_modules', '$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)', 'programdata', 'appdata']);

function hashId(str) {
  return crypto.createHash('md5').update(String(str).toLowerCase()).digest('hex').slice(0, 12);
}

function normalizeArtist(a) {
  if (!a) return '未知歌手';
  if (Array.isArray(a)) return a.map(x => (typeof x === 'string' ? x : x && x.name)).filter(Boolean).join(' / ') || '未知歌手';
  if (typeof a === 'object' && a.name) return a.name;
  return String(a);
}

function titleFromFile(file) {
  return path.basename(file, path.extname(file)).replace(/^\d+\s*[-.、_]\s*/, '').trim() || path.basename(file);
}

function walk(dir, out, depth) {
  if (depth > 12) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name.toLowerCase())) continue;
      walk(full, out, depth + 1);
    } else if (ent.isFile() && AUDIO_EXT.has(path.extname(ent.name).toLowerCase())) {
      out.push(full);
    }
  }
}

function saveCover(mm, coversDir, id) {
  try {
    const pic = mm.common.picture && mm.common.picture[0];
    if (!pic || !pic.data) return '';
    const ext = (pic.format || 'image/jpeg').includes('png') ? '.png' : '.jpg';
    const file = path.join(coversDir, id + ext);
    if (!fs.existsSync(file) || fs.statSync(file).size < 16) fs.writeFileSync(file, Buffer.from(pic.data));
    return pathToFileURL(file).href;
  } catch (e) { return ''; }
}

async function parseTrack(file, coversDir) {
  const stat = fs.statSync(file);
  const id = hashId(file) + '_' + stat.size.toString(36);
  let common = {}, format = {}, native = null;
  try {
    const res = await mm.parseFile(file, { duration: true, skipCovers: false });
    common = res.common || {};
    format = res.format || {};
    native = res.native || null;
  } catch (e) {
    try {
      const res = await mm.parseFile(file, { duration: true });
      common = res.common || {};
      format = res.format || {};
      native = res.native || null;
    } catch (e2) { /* fall back to filename */ }
  }
  const gain = loudness.parseGainMetadata(common, native) || undefined;
  const duration = Math.round(format.duration ? format.duration * 1000 : (common.duration || 0));
  let lyric = '';
  const ul = common.lyrics || common.unsynchronisedLyrics || common.unsyncLyrics;
  if (Array.isArray(ul) && ul[0]) {
    const first = ul[0];
    lyric = (first.syncText && first.syncText.map(l => `[${String(Math.floor((l.timestamp || 0) / 60000)).padStart(2, '0')}:${String(Math.floor(((l.timestamp || 0) % 60000) / 1000)).padStart(2, '0')}.00]${l.text || ''}`).join('\n')) || first.text || '';
  }
  return {
    key: 'local:' + id,
    source: 'local',
    id,
    name: common.title || titleFromFile(file),
    artist: normalizeArtist(common.artist || common.albumartist),
    album: common.album || '未知专辑',
    duration,
    cover: saveCover({ common }, coversDir, id),
    localPath: file,
    url: pathToFileURL(file).href,
    format: (format.container || path.extname(file).replace('.', '') || '').toUpperCase(),
    bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : 0,
    size: stat.size,
    mtime: stat.mtimeMs,
    lyric: lyric || undefined,
    gain,
    addedAt: Date.now(),
  };
}

async function scanFolders(folders, coversDir, onProgress) {
  fs.mkdirSync(coversDir, { recursive: true });
  const files = [];
  for (const dir of folders || []) {
    if (dir && fs.existsSync(dir)) walk(dir, files, 0);
  }
  const unique = Array.from(new Set(files.map(f => path.resolve(f))));
  const tracks = [];
  const failed = [];
  for (let i = 0; i < unique.length; i++) {
    const f = unique[i];
    try {
      tracks.push(await parseTrack(f, coversDir));
    } catch (e) {
      failed.push(f);
    }
    if (typeof onProgress === 'function') {
      try { onProgress({ current: i + 1, total: unique.length, file: path.basename(f), track: tracks[tracks.length - 1] }); } catch (e) { /* ignore */ }
    }
  }
  return { tracks, failed };
}

async function readTrack(file, coversDir) {
  fs.mkdirSync(coversDir, { recursive: true });
  return parseTrack(file, coversDir);
}

module.exports = { scanFolders, readTrack, parseTrack, hashId, AUDIO_EXT };
