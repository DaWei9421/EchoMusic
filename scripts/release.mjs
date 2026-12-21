#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ANDROID = path.join(ROOT, 'android');
const WWW = path.join(ANDROID, 'app', 'src', 'main', 'assets', 'www');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const ASSETS = path.join(ROOT, 'assets');
const IS_WIN = process.platform === 'win32';

function log(msg) { console.log(`[release] ${msg}`); }
function fail(msg) { throw new Error(msg); }

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (res.error) fail(`${cmd} 执行失败：${res.error.message}`);
  if (res.status !== 0) fail(`${cmd} 退出码 ${res.status}`);
  return res;
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (res.error) fail(`${cmd} 执行失败：${res.error.message}`);
  if (res.status !== 0) fail(`${cmd} 退出码 ${res.status}：${(res.stderr || res.stdout || '').trim()}`);
  return (res.stdout || '').trim();
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function readVersion() {
  const version = String(readJson(path.join(ROOT, 'package.json')).version || '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`package.json version 不是 x.y.z 格式：${version}`);
  return version;
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) fail(`版本号必须是 x.y.z 格式：${v}`);
  return m.slice(1).map(Number);
}

function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

function walkFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walkFiles(full, base, out);
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

function mirrorDir(src, dst, changed = []) {
  fs.mkdirSync(dst, { recursive: true });
  const srcNames = new Set(fs.readdirSync(src));
  for (const name of srcNames) {
    const s = path.join(src, name), d = path.join(dst, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) {
      mirrorDir(s, d, changed);
    } else {
      const same = fs.existsSync(d) && fs.statSync(d).isFile() && fs.readFileSync(s).equals(fs.readFileSync(d));
      if (!same) {
        fs.copyFileSync(s, d);
        changed.push(path.relative(ROOT, d));
      }
    }
  }
  for (const name of fs.readdirSync(dst)) {
    if (srcNames.has(name)) continue;
    const d = path.join(dst, name);
    fs.rmSync(d, { recursive: true, force: true });
    changed.push(`${path.relative(ROOT, d)}（已删除多余文件）`);
  }
  return changed;
}

function syncAndroidAssets() {
  const changed = [];
  for (const name of fs.readdirSync(RENDERER)) {
    const s = path.join(RENDERER, name), d = path.join(WWW, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) mirrorDir(s, d, changed);
    else {
      const same = fs.existsSync(d) && fs.readFileSync(s).equals(fs.readFileSync(d));
      if (!same) {
        fs.copyFileSync(s, d);
        changed.push(path.relative(ROOT, d));
      }
    }
  }
  mirrorDir(path.join(ASSETS, 'sources'), path.join(WWW, 'sources'), changed);
  mirrorDir(path.join(ASSETS, 'demo'), path.join(WWW, 'demo'), changed);
  log(changed.length ? `安卓资源已同步，更新 ${changed.length} 个文件：\n  - ${changed.join('\n  - ')}` : '安卓资源已是最新，无需同步');
  return changed;
}

function mirrorDiff(src, dst) {
  const srcFiles = walkFiles(src);
  const dstFiles = walkFiles(dst);
  const srcSet = new Set(srcFiles), dstSet = new Set(dstFiles);
  const diffs = [];
  for (const rel of srcFiles) {
    const s = path.join(src, rel), d = path.join(dst, rel);
    if (!dstSet.has(rel)) diffs.push(`缺少 ${path.relative(ROOT, d)}`);
    else if (!fs.readFileSync(s).equals(fs.readFileSync(d))) diffs.push(`内容不一致 ${path.relative(ROOT, d)}`);
  }
  for (const rel of dstFiles) {
    if (!srcSet.has(rel)) diffs.push(`多余 ${path.relative(ROOT, path.join(dst, rel))}`);
  }
  return diffs;
}

function checkAndroidAssets() {
  const diffs = [];
  for (const name of fs.readdirSync(RENDERER)) {
    const s = path.join(RENDERER, name), d = path.join(WWW, name);
    if (fs.statSync(s).isDirectory()) diffs.push(...mirrorDiff(s, d));
    else if (!fs.existsSync(d)) diffs.push(`缺少 ${path.relative(ROOT, d)}`);
    else if (!fs.readFileSync(s).equals(fs.readFileSync(d))) diffs.push(`内容不一致 ${path.relative(ROOT, d)}`);
  }
  diffs.push(...mirrorDiff(path.join(ASSETS, 'sources'), path.join(WWW, 'sources')));
  diffs.push(...mirrorDiff(path.join(ASSETS, 'demo'), path.join(WWW, 'demo')));
  return diffs;
}

function bumpVersion(nextVersion) {
  const current = readVersion();
  parseSemver(nextVersion);
  if (nextVersion === current) fail(`当前已经是 v${current}，无需重复升级`);
  if (compareSemver(nextVersion, current) <= 0) fail(`新版本 ${nextVersion} 必须大于当前版本 ${current}`);

  const pkgPath = path.join(ROOT, 'package.json');
  const pkg = readJson(pkgPath);
  pkg.version = nextVersion;
  writeJson(pkgPath, pkg);

  const lockPath = path.join(ROOT, 'package-lock.json');
  const lock = readJson(lockPath);
  lock.version = nextVersion;
  if (lock.packages && lock.packages['']) lock.packages[''].version = nextVersion;
  writeJson(lockPath, lock);

  for (const name of ['README.md', '使用说明.txt']) {
    const file = path.join(ROOT, name);
    const before = fs.readFileSync(file, 'utf8');
    const after = before.split(current).join(nextVersion);
    if (after !== before) fs.writeFileSync(file, after, 'utf8');
  }
  log(`版本号已从 ${current} 升级到 ${nextVersion}（package.json / package-lock.json / README / 使用说明）`);
  syncAndroidAssets();
  log('提醒：请检查 README.md 中版本更新说明文字是否需要补充本次改动');
}

function checkProject() {
  const version = readVersion();
  const problems = [];

  const gradle = fs.readFileSync(path.join(ANDROID, 'app', 'build.gradle'), 'utf8');
  if (!gradle.includes("rootProject.file('../package.json')")) problems.push('android/app/build.gradle 未从 package.json 读取版本号');
  if (!/versionName\s+appVersionName\b/.test(gradle)) problems.push('android/app/build.gradle 的 versionName 未使用 appVersionName');
  if (!/versionCode\s+appVersionCode\b/.test(gradle)) problems.push('android/app/build.gradle 的 versionCode 未使用 appVersionCode');

  const bridge = fs.readFileSync(path.join(ANDROID, 'app', 'src', 'main', 'java', 'com', 'music', 'app', 'EchoBridge.java'), 'utf8');
  if (!bridge.includes('BuildConfig.VERSION_NAME')) problems.push('EchoBridge.java 未使用 BuildConfig.VERSION_NAME');
  if (/String\s+VERSION\s*=\s*"/.test(bridge)) problems.push('EchoBridge.java 仍存在硬编码版本号');

  const admin = fs.readFileSync(path.join(RENDERER, 'js', 'views-admin.js'), 'utf8');
  if (/info\.version\s*\|\|\s*['"]\d+\.\d+\.\d+['"]/.test(admin)) problems.push('views-admin.js 仍存在硬编码版本号回退值');

  const lock = readJson(path.join(ROOT, 'package-lock.json'));
  if (lock.version !== version) problems.push(`package-lock.json version=${lock.version} 与 package.json ${version} 不一致`);
  if (lock.packages && lock.packages[''] && lock.packages[''].version !== version) problems.push('package-lock.json packages[""].version 与 package.json 不一致');

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  if (!readme.includes(`Music-v${version}-win32-x64.zip`)) problems.push(`README.md 未包含 Music-v${version}-win32-x64.zip`);
  if (!readme.includes(`Music-v${version}-android.apk`)) problems.push(`README.md 未包含 Music-v${version}-android.apk`);
  if (!readme.includes(`v${version}`)) problems.push(`README.md 未包含 v${version}`);

  const guide = fs.readFileSync(path.join(ROOT, '使用说明.txt'), 'utf8');
  if (!guide.includes(`v${version}`)) problems.push(`使用说明.txt 未包含 v${version}`);
  if (!guide.includes(`Music-v${version}-win32-x64.zip`)) problems.push(`使用说明.txt 未包含 Music-v${version}-win32-x64.zip`);
  if (!guide.includes(`Music-v${version}-android.apk`)) problems.push(`使用说明.txt 未包含 Music-v${version}-android.apk`);

  const assetDiffs = checkAndroidAssets();
  if (assetDiffs.length) problems.push(`安卓资源未同步（${assetDiffs.length} 项），请运行 npm run sync:android：\n    - ${assetDiffs.slice(0, 8).join('\n    - ')}${assetDiffs.length > 8 ? '\n    - ...' : ''}`);

  if (problems.length) {
    fail(`版本/资源检查未通过：\n  - ${problems.join('\n  - ')}`);
  }
  log(`检查通过：版本 v${version}，安卓资源、Gradle 版本、桌面回退值与文档一致`);
  return version;
}

function findElectronZipDir(electronVersion) {
  const cacheRoot = process.env.ELECTRON_CACHE || path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local'), 'electron', 'Cache');
  const wanted = `electron-v${electronVersion}-win32-x64.zip`;
  if (!fs.existsSync(cacheRoot)) return null;
  const stack = [cacheRoot];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === wanted) return dir;
    }
  }
  return null;
}

function zipDirectory(srcDir, zipFile) {
  if (fs.existsSync(zipFile)) fs.rmSync(zipFile, { force: true });
  const esc = (s) => s.replace(/'/g, "''");
  const cmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${esc(srcDir)}', '${esc(zipFile)}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`;
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { cwd: ROOT });
}

function buildWindows(version) {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  const electronVersion = pkg.devDependencies && pkg.devDependencies.electron;
  if (!electronVersion) fail('package.json 缺少 devDependencies.electron');
  const cli = path.join(ROOT, 'node_modules', '@electron', 'packager', 'bin', 'electron-packager.js');
  if (!fs.existsSync(cli)) fail('未找到 electron-packager，请先执行 npm install');
  const args = [
    cli, '.', 'Music',
    '--platform=win32', '--arch=x64',
    `--icon=${path.join(ROOT, 'assets', 'icon.ico')}`,
    '--out=dist', '--overwrite', '--asar',
    '--ignore=^/(dist|android|scripts|tools|\\.screenshots|\\.git)',
  ];
  const zipDir = findElectronZipDir(electronVersion);
  if (zipDir) {
    args.push(`--electron-zip-dir=${zipDir}`);
    log(`Windows 打包使用本地 Electron 缓存：${zipDir}`);
  } else {
    log(`未找到本地 Electron v${electronVersion} 缓存，将由 packager 自行下载`);
  }
  log(`构建 Windows 便携版 v${version} ...`);
  run(process.execPath, args, { cwd: ROOT });

  const outDir = path.join(DIST, 'Music-win32-x64');
  const exe = path.join(outDir, 'Music.exe');
  if (!fs.existsSync(exe)) fail('Windows 打包失败：未生成 dist/Music-win32-x64/Music.exe');
  fs.copyFileSync(path.join(ROOT, '使用说明.txt'), path.join(DIST, '使用说明.txt'));
  fs.copyFileSync(path.join(ROOT, '使用说明.txt'), path.join(outDir, '使用说明.txt'));

  const zipPath = path.join(DIST, `Music-v${version}-win32-x64.zip`);
  log('压缩 Windows 便携包 ...');
  zipDirectory(outDir, zipPath);
  if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size < 1024 * 1024) fail('Windows 压缩包生成失败');
  log(`Windows 便携包：${path.relative(ROOT, zipPath)}（${(fs.statSync(zipPath).size / 1048576).toFixed(1)} MB）`);
}

function buildAndroid(version) {
  const apk = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  if (fs.existsSync(apk)) fs.rmSync(apk, { force: true });
  log(`构建安卓 APK v${version} ...`);
  run('gradle', ['assembleDebug', '--console=plain', '-q'], { cwd: ANDROID, shell: IS_WIN });
  if (!fs.existsSync(apk)) fail('安卓构建失败：未生成 app-debug.apk');
  const out = path.join(DIST, `Music-v${version}-android.apk`);
  fs.mkdirSync(DIST, { recursive: true });
  fs.copyFileSync(apk, out);
  log(`安卓 APK：${path.relative(ROOT, out)}（${(fs.statSync(out).size / 1048576).toFixed(2)} MB）`);
}

function pruneOldArtifacts(version) {
  if (!fs.existsSync(DIST)) return;
  for (const name of fs.readdirSync(DIST)) {
    const m = /^Music-v(\d+\.\d+\.\d+)-(win32-x64\.zip|android\.apk)$/.exec(name);
    if (m && m[1] !== version) {
      fs.rmSync(path.join(DIST, name), { force: true });
      log(`已清理旧版本产物：dist/${name}`);
    }
  }
  const legacy = path.join(DIST, 'Music-android.apk');
  if (fs.existsSync(legacy)) {
    fs.rmSync(legacy, { force: true });
    log('已清理旧的未带版本号副本：dist/Music-android.apk');
  }
}

function buildAll(version) {
  syncAndroidAssets();
  checkProject();
  fs.mkdirSync(DIST, { recursive: true });
  buildAndroid(version);
  buildWindows(version);
  pruneOldArtifacts(version);
  log(`构建完成：v${version}`);
}

function git(args, opts = {}) {
  return runCapture('git', args, opts);
}

function gitStatusPorcelain() {
  return git(['status', '--porcelain']);
}

function assertClean(reason) {
  const dirty = gitStatusPorcelain();
  if (dirty) fail(`${reason || '发布前'}工作区必须干净，请先提交或暂存改动：\n${dirty}`);
}

function assertMainBranch() {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') fail(`发布只允许在 main 分支执行，当前分支：${branch}`);
}

function assertGithubOrigin() {
  const url = git(['remote', 'get-url', 'origin']);
  if (!/github\.com[:/]/i.test(url)) fail(`origin 不是 GitHub 仓库：${url}`);
  return url;
}

function tagExists(tag) {
  const res = spawnSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: ROOT, encoding: 'utf8' });
  return res.status === 0;
}

function ensureTag(version) {
  const tag = `v${version}`;
  const head = git(['rev-parse', 'HEAD']);
  if (tagExists(tag)) {
    const tagged = git(['rev-parse', `${tag}^{commit}`]);
    if (tagged !== head) fail(`tag ${tag} 已存在且不指向当前 HEAD（${tagged.slice(0, 7)} != ${head.slice(0, 7)}），请检查后再发布`);
    log(`tag ${tag} 已存在并指向当前提交`);
  } else {
    git(['tag', '-a', tag, '-m', `v${version}`]);
    log(`已创建 tag ${tag}`);
  }
}

function commitRelease(version) {
  git(['add', '-A']);
  const staged = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: ROOT });
  if (staged.status === 0) {
    log('没有需要提交的改动');
    return;
  }
  git(['commit', '-m', `chore(release): v${version}`]);
  log(`已提交发布版本 v${version}`);
}

function pushGithub(version) {
  assertMainBranch();
  assertGithubOrigin();
  git(['push', 'origin', 'HEAD:main']);
  const tag = `v${version}`;
  const remoteTag = spawnSync('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { cwd: ROOT, encoding: 'utf8' });
  if (remoteTag.status === 0 && remoteTag.stdout.trim()) {
    const localHash = git(['rev-parse', tag]);
    const remoteHashLine = remoteTag.stdout.trim().split(/\s+/)[0];
    // annotated tag 的对象 hash 与本地一致时无需重复推送
    if (remoteHashLine !== localHash) git(['push', 'origin', `refs/tags/${tag}`]);
  } else {
    git(['push', 'origin', `refs/tags/${tag}`]);
  }
  log('已推送 main 与 tag 到 GitHub origin');
}

function githubToken() {
  const res = spawnSync('git', ['credential', 'fill'], {
    cwd: ROOT, encoding: 'utf8', input: 'protocol=https\nhost=github.com\n\n',
  });
  if (res.status !== 0) fail('无法从 git credential 获取 GitHub 凭据，请先登录 GitHub');
  const line = (res.stdout || '').split(/\r?\n/).find((l) => l.startsWith('password='));
  if (!line) fail('git credential 未返回 GitHub token');
  return line.slice('password='.length);
}

function repoSlug() {
  const url = assertGithubOrigin();
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(url);
  if (!m) fail(`无法解析 GitHub 仓库地址：${url}`);
  return `${m[1]}/${m[2]}`;
}

async function githubFetch(url, options, token) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'EchoMusic-Release',
      ...(options && options.headers ? options.headers : {}),
    },
  });
  return res;
}

function defaultReleaseNotes(version) {
  let prev = '';
  try {
    const tags = git(['tag', '--sort=-v:refname']).split(/\r?\n/).filter((t) => /^v\d+\.\d+\.\d+$/.test(t) && t !== `v${version}`);
    prev = tags[0] || '';
    const commits = prev ? git(['log', `${prev}..HEAD`, '--pretty=format:- %s']) : git(['log', '-15', '--pretty=format:- %s']);
    const lines = commits.split(/\r?\n/).filter((l) => l && !l.includes('chore(release):'));
    if (lines.length) return `## Music v${version}\n\n${lines.join('\n')}`;
  } catch (e) { /* ignore */ }
  return `## Music v${version}\n\n- Windows: Music-v${version}-win32-x64.zip\n- Android: Music-v${version}-android.apk`;
}

async function createGithubRelease(version, notes) {
  const token = githubToken();
  const slug = repoSlug();
  const tag = `v${version}`;
  const base = `https://api.github.com/repos/${slug}`;

  let release = null;
  let res = await githubFetch(`${base}/releases/tags/${tag}`, { method: 'GET' }, token);
  if (res.status === 200) {
    release = await res.json();
    log(`GitHub Release ${tag} 已存在（id=${release.id}），将更新说明并补传资源`);
    const patch = await githubFetch(`${base}/releases/${release.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: tag, body: notes, draft: false, prerelease: false }),
    }, token);
    if (!patch.ok) fail(`更新 Release 失败：HTTP ${patch.status} ${await patch.text()}`);
    release = await patch.json();
  } else if (res.status === 404) {
    res = await githubFetch(`${base}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: tag, body: notes, draft: false, prerelease: false }),
    }, token);
    if (!res.ok) fail(`创建 Release 失败：HTTP ${res.status} ${await res.text()}`);
    release = await res.json();
    log(`已创建 GitHub Release ${tag}（id=${release.id}）`);
  } else {
    fail(`查询 Release 失败：HTTP ${res.status} ${await res.text()}`);
  }

  const artifacts = [
    { name: `Music-v${version}-win32-x64.zip`, type: 'application/zip' },
    { name: `Music-v${version}-android.apk`, type: 'application/vnd.android.package-archive' },
  ];
  const assetsRes = await githubFetch(`${base}/releases/${release.id}/assets?per_page=100`, { method: 'GET' }, token);
  if (!assetsRes.ok) fail(`查询 Release 资产失败：HTTP ${assetsRes.status}`);
  const existing = await assetsRes.json();
  for (const asset of artifacts) {
    const file = path.join(DIST, asset.name);
    if (!fs.existsSync(file)) fail(`缺少构建产物：dist/${asset.name}，请先执行 npm run release:build`);
    const old = existing.find((a) => a.name === asset.name);
    if (old) {
      const del = await githubFetch(`${base}/releases/assets/${old.id}`, { method: 'DELETE' }, token);
      if (!del.ok && del.status !== 404) fail(`删除旧资产 ${asset.name} 失败：HTTP ${del.status}`);
      log(`已移除同名旧资产：${asset.name}`);
    }
    const size = fs.statSync(file).size;
    log(`上传 ${asset.name}（${(size / 1048576).toFixed(1)} MB）...`);
    const stream = fs.createReadStream(file);
    const upload = await githubFetch(`https://uploads.github.com/repos/${slug}/releases/${release.id}/assets?name=${encodeURIComponent(asset.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': asset.type, 'Content-Length': String(size) },
      body: Readable.toWeb(stream),
      duplex: 'half',
    }, token);
    if (!upload.ok) fail(`上传 ${asset.name} 失败：HTTP ${upload.status} ${await upload.text()}`);
    const data = await upload.json();
    log(`已上传 ${asset.name}（asset id=${data.id}, state=${data.state}）`);
  }
  log(`GitHub Release：https://github.com/${slug}/releases/tag/${tag}`);
}

async function publishVersion(version, options = {}) {
  assertClean('发布前');
  assertMainBranch();
  assertGithubOrigin();
  const zip = path.join(DIST, `Music-v${version}-win32-x64.zip`);
  const apk = path.join(DIST, `Music-v${version}-android.apk`);
  if (!fs.existsSync(zip) || !fs.existsSync(apk)) fail(`缺少 v${version} 的本地构建产物，请先执行 npm run release -- ${version} 或 npm run release:build`);
  ensureTag(version);
  pushGithub(version);
  let notes = options.notes || '';
  if (options.notesFile) notes = fs.readFileSync(path.resolve(ROOT, options.notesFile), 'utf8').trim();
  if (!notes) notes = defaultReleaseNotes(version);
  await createGithubRelease(version, notes);
  log(`发布完成：v${version}`);
}

function parseArgs(argv) {
  const options = { positional: [], flags: new Set(), notes: '', notesFile: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--notes') { options.notes = argv[++i] || ''; }
    else if (a === '--notes-file') { options.notesFile = argv[++i] || ''; }
    else if (a.startsWith('--notes-file=')) { options.notesFile = a.slice('--notes-file='.length); }
    else if (a.startsWith('--')) options.flags.add(a.slice(2));
    else options.positional.push(a);
  }
  return options;
}

function printHelp() {
  console.log(`Music 版本与发布脚本

用法：
  node scripts/release.mjs check
  node scripts/release.mjs sync
  node scripts/release.mjs bump <version>
  node scripts/release.mjs build
  node scripts/release.mjs release <version> [--publish] [--notes-file <file>]
  node scripts/release.mjs publish [--notes-file <file>]

说明：
  check    检查版本号、文档、安卓资源是否一致
  sync     同步 src/renderer 与 assets/{sources,demo} 到安卓 assets/www
  bump     仅升级版本号并替换文档版本引用（唯一来源 package.json）
  build    按当前 package.json 版本构建 Windows 便携包与安卓 APK
  release  升版本并构建（工作区需干净）；加 --publish 会自动提交、打 tag、推送 GitHub 并发布 Release
  publish  发布当前已构建版本（需工作区干净，自动创建/校验 tag 并上传 GitHub Release）
`);
}

async function main() {
  const cmd = process.argv[2] || 'help';
  const options = parseArgs(process.argv.slice(3));
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') return printHelp();
  if (cmd === 'check') { checkProject(); return; }
  if (cmd === 'sync') { syncAndroidAssets(); return; }
  if (cmd === 'bump') {
    const next = options.positional[0];
    if (!next) fail('请提供版本号，例如：npm run release -- 1.3.5');
    bumpVersion(next);
    return;
  }
  if (cmd === 'build') {
    buildAll(readVersion());
    return;
  }
  if (cmd === 'release') {
    const next = options.positional[0];
    if (!next) fail('请提供版本号，例如：npm run release -- 1.3.5');
    parseSemver(next);
    const current = readVersion();
    const publish = options.flags.has('publish');
    if (next !== current) {
      assertClean('升级版本前');
      bumpVersion(next);
    } else {
      if (publish) assertClean('发布前');
      log(`版本已是 v${current}，跳过版本号替换，直接构建`);
    }
    buildAll(next);
    if (publish) {
      commitRelease(next);
      assertClean('发布前');
      ensureTag(next);
      pushGithub(next);
      let notes = options.notes || '';
      if (options.notesFile) notes = fs.readFileSync(path.resolve(ROOT, options.notesFile), 'utf8').trim();
      if (!notes) notes = defaultReleaseNotes(next);
      await createGithubRelease(next, notes);
      log(`发布完成：v${next}`);
    } else {
      log(`构建完成但未发布。确认产物并提交改动后执行：npm run release:publish -- --notes-file <发布说明文件>`);
    }
    return;
  }
  if (cmd === 'publish') {
    await publishVersion(readVersion(), options);
    return;
  }
  fail(`未知命令：${cmd}（可用命令见 node scripts/release.mjs help）`);
}

main().catch((err) => {
  console.error(`[release] 失败：${err.message}`);
  process.exit(1);
});
