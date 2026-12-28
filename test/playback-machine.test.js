'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaybackMachine } = require('../src/renderer/js/playback-machine.js');

test('播放状态机：初始状态与 LOAD 进入解析', () => {
  const m = createPlaybackMachine();
  assert.deepEqual(
    { state: m.getState(), token: m.getToken(), loading: m.isLoading(), playing: m.isPlaying() },
    { state: 'idle', token: 0, loading: false, playing: false }
  );
  const r = m.send({ type: 'LOAD', token: 1, trackKey: 'a', autoplay: true });
  assert.equal(r.state, 'resolving');
  assert.equal(r.changed, true);
  assert.deepEqual(r.actions, ['resolve']);
  assert.equal(m.isLoading(), true);
  assert.equal(m.getSnapshot().wantPlay, true);
  assert.equal(m.getSnapshot().loaded, false);
});

test('播放状态机：旧令牌事件被忽略，不污染新一次加载', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 2, trackKey: 'b', autoplay: true });
  const stale = m.send({ type: 'PLAYING', token: 1 });
  assert.equal(stale.ignored, true);
  assert.equal(stale.changed, false);
  assert.equal(m.getState(), 'resolving');
  const staleErr = m.send({ type: 'ERROR', token: 1, message: '旧错误' });
  assert.equal(staleErr.ignored, true);
  assert.equal(m.getState(), 'resolving');
});

test('播放状态机：正常链路 resolving → buffering → playing', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 1, trackKey: 'a', autoplay: true });
  const resolved = m.send({ type: 'RESOLVED', token: 1, sourceId: 's1' });
  assert.equal(resolved.state, 'buffering');
  assert.deepEqual(resolved.actions, ['attach-audio']);
  assert.equal(m.getSnapshot().loaded, true);
  assert.equal(m.getSnapshot().metaReady, false);
  assert.equal(m.getSnapshot().sourceId, 's1');

  const meta = m.send({ type: 'METADATA', token: 1 });
  assert.equal(meta.changed, true);
  assert.equal(m.getSnapshot().metaReady, true);
  assert.equal(m.getState(), 'buffering');

  const playing = m.send({ type: 'PLAYING', token: 1 });
  assert.equal(playing.state, 'playing');
  assert.deepEqual(playing.actions, ['prefetch']);
  assert.equal(m.isPlaying(), true);
  assert.equal(m.isLoading(), false);
  assert.equal(m.getSnapshot().wantPlay, true);
});

test('播放状态机：非自动播放加载在 CANPLAY 后停在 paused', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 1, trackKey: 'a', autoplay: false });
  assert.equal(m.getSnapshot().wantPlay, false);
  m.send({ type: 'RESOLVED', token: 1 });
  assert.equal(m.getState(), 'buffering');
  const canplay = m.send({ type: 'CANPLAY', token: 1 });
  assert.equal(canplay.state, 'paused');
  assert.equal(m.isLoading(), false);
  assert.equal(m.isPlaying(), false);
});

test('播放状态机：暂停、恢复、缓冲与播放阻塞', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 1, trackKey: 'a', autoplay: true });
  m.send({ type: 'RESOLVED', token: 1 });
  m.send({ type: 'PLAYING', token: 1 });

  const waiting = m.send({ type: 'WAITING', token: 1 });
  assert.equal(waiting.state, 'buffering');
  assert.equal(m.isLoading(), true);
  assert.equal(m.isPlaying(), false);
  m.send({ type: 'PLAYING', token: 1 });
  assert.equal(m.getState(), 'playing');

  const paused = m.send({ type: 'PAUSE' });
  assert.equal(paused.state, 'paused');
  assert.deepEqual(paused.actions, ['pause']);
  assert.equal(m.getSnapshot().wantPlay, false);

  const play = m.send({ type: 'PLAY_INTENT' });
  assert.equal(play.state, 'buffering');
  assert.deepEqual(play.actions, ['play']);
  assert.equal(m.getSnapshot().wantPlay, true);

  const blocked = m.send({ type: 'PLAY_BLOCKED' });
  assert.equal(blocked.state, 'paused');
  assert.equal(m.getSnapshot().wantPlay, false);
});

test('播放状态机：播放错误、换源、换源并发保护与恢复', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 1, trackKey: 'a', autoplay: true });
  m.send({ type: 'RESOLVED', token: 1, sourceId: 's1' });
  m.send({ type: 'PLAYING', token: 1 });

  const err = m.send({ type: 'ERROR', token: 1, message: '音频加载失败' });
  assert.equal(err.state, 'error');
  assert.deepEqual(err.actions, ['recover']);
  assert.equal(m.getSnapshot().error, '音频加载失败');
  assert.equal(m.getSnapshot().wantPlay, true);

  const sw = m.send({ type: 'SOURCE_SWITCH_START', token: 1 });
  assert.equal(sw.state, 'resolving');
  assert.equal(m.getSnapshot().switchInFlight, true);
  assert.deepEqual(sw.actions, ['resolve']);

  const dup = m.send({ type: 'SOURCE_SWITCH_START', token: 1 });
  assert.equal(dup.ignored, true);
  assert.equal(dup.changed, false);

  const ok = m.send({ type: 'RESOLVED', token: 1, sourceId: 's2' });
  assert.equal(ok.state, 'buffering');
  assert.equal(m.getSnapshot().switchInFlight, false);
  assert.equal(m.getSnapshot().sourceId, 's2');
  assert.equal(m.getSnapshot().wantPlay, true);
});

test('播放状态机：解析失败、播放结束与停止/恢复', () => {
  const m = createPlaybackMachine();
  m.send({ type: 'LOAD', token: 3, trackKey: 'a', autoplay: true });
  const failed = m.send({ type: 'RESOLVE_FAILED', token: 3, error: '所有音源解析失败' });
  assert.equal(failed.state, 'error');
  assert.deepEqual(failed.actions, ['handle-failure']);
  assert.equal(m.getSnapshot().loaded, false);
  assert.equal(m.getSnapshot().error, '所有音源解析失败');

  m.send({ type: 'LOAD', token: 4, trackKey: 'b', autoplay: true });
  m.send({ type: 'RESOLVED', token: 4 });
  m.send({ type: 'PLAYING', token: 4 });
  const ended = m.send({ type: 'ENDED', token: 4 });
  assert.equal(ended.state, 'ended');
  assert.deepEqual(ended.actions, ['advance']);
  assert.equal(m.getSnapshot().wantPlay, false);

  const restored = m.send({ type: 'RESTORE', trackKey: 'old' });
  assert.equal(restored.state, 'paused');
  assert.equal(m.getSnapshot().trackKey, 'old');
  assert.equal(m.getSnapshot().loaded, false);
  assert.equal(m.getSnapshot().wantPlay, false);

  const stopped = m.send({ type: 'STOP', token: 9 });
  assert.equal(stopped.state, 'idle');
  assert.equal(m.getToken(), 9);
  assert.equal(m.getSnapshot().trackKey, '');
  assert.equal(m.isLoading(), false);
});
