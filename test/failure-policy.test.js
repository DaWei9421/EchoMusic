'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fp = require('../src/renderer/js/failure-policy.js');

test('网络错误：停留当前歌曲且不累计连续失败', () => {
  const r = fp.decide({ consecutiveFailures: 2 }, { message: '网络连接失败', auto: true, canSkip: true });
  assert.equal(r.action, 'stay');
  assert.equal(r.reason, 'network');
  assert.equal(r.consecutiveFailures, 2);
  assert.equal(fp.isNetworkError('request timed out'), true);
  assert.equal(fp.isNetworkError('所有可用音源解析失败'), false);
});

test('手动选歌失败：停留，不自动切歌也不累计计数', () => {
  const r = fp.decide({ consecutiveFailures: 0 }, { message: '所有可用音源解析失败', auto: false, canSkip: true });
  assert.equal(r.action, 'stay');
  assert.equal(r.reason, 'manual');
  assert.equal(r.consecutiveFailures, 0);
});

test('单曲循环 / 无下一首：停留', () => {
  const single = fp.decide({ consecutiveFailures: 1 }, { message: '解析失败', auto: true, canSkip: true, mode: 'one' });
  assert.equal(single.action, 'stay');
  assert.equal(single.reason, 'single_repeat');
  const noNext = fp.decide({ consecutiveFailures: 1 }, { message: '解析失败', auto: true, canSkip: false, mode: 'order' });
  assert.equal(noNext.action, 'stay');
  assert.equal(noNext.reason, 'no_next');
});

test('自动播放连续失败：前 4 次跳过，第 5 次停止并清零', () => {
  const policy = fp.createPolicy();
  const actions = [];
  for (let i = 0; i < 4; i++) {
    const r = policy.decide({ message: '所有可用音源解析失败', auto: true, canSkip: true, mode: 'order' });
    actions.push([r.action, r.consecutiveFailures]);
  }
  assert.deepEqual(actions, [['skip', 1], ['skip', 2], ['skip', 3], ['skip', 4]]);
  const fifth = policy.decide({ message: '所有可用音源解析失败', auto: true, canSkip: true, mode: 'order' });
  assert.equal(fifth.action, 'stop');
  assert.equal(fifth.reason, 'limit');
  assert.equal(fifth.limit, 5);
  assert.equal(fifth.consecutiveFailures, 0);
  // 停止后重新计数
  const after = policy.decide({ message: '所有可用音源解析失败', auto: true, canSkip: true, mode: 'order' });
  assert.equal(after.action, 'skip');
  assert.equal(after.consecutiveFailures, 1);
});

test('播放成功重置连续失败计数', () => {
  const policy = fp.createPolicy({ maxConsecutiveFailures: 5 });
  policy.decide({ message: '失败', auto: true, canSkip: true });
  policy.decide({ message: '失败', auto: true, canSkip: true });
  assert.equal(policy.getConsecutiveFailures(), 2);
  policy.onSuccess();
  assert.equal(policy.getConsecutiveFailures(), 0);
  const r = policy.decide({ message: '失败', auto: true, canSkip: true });
  assert.equal(r.consecutiveFailures, 1);
});

test('自定义上限', () => {
  const r = fp.decide({ consecutiveFailures: 1 }, { message: '失败', auto: true, canSkip: true }, 3);
  assert.equal(r.action, 'skip');
  assert.equal(r.consecutiveFailures, 2);
  const stop = fp.decide({ consecutiveFailures: 2 }, { message: '失败', auto: true, canSkip: true }, 3);
  assert.equal(stop.action, 'stop');
});
