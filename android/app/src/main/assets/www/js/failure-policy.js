/* 连续播放失败跳过策略（纯逻辑，可被桌面端/安卓端与 Node 单元测试共用）
 * 语义参考 CirrusMusic listening_session：
 * - 可跳过（歌曲不可播放且还有下一首）→ 自动跳到下一首
 * - 停留（网络错误 / 手动选歌失败 / 没有下一首 / 单曲循环）→ 不自动切歌，避免误跳或空转
 * - 连续失败达到上限（默认 5 首）→ 停止自动切歌并提示，防止死循环
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.E = root.E || {};
    root.E.failurePolicy = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const MAX_CONSECUTIVE_FAILURES = 5;
  const ACTIONS = { STAY: 'stay', SKIP: 'skip', STOP: 'stop' };

  const NETWORK_RE = /网络|断网|离线|offline|network|timeout|timed?\s*out|超时|ERR_(?:INTERNET|NETWORK|CONNECTION)|Failed to fetch|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up|net::/i;

  function isNetworkError(message) {
    return NETWORK_RE.test(String(message || ''));
  }

  /**
   * 纯决策函数，不修改入参。
   * @param {{consecutiveFailures:number}} state 当前连续失败计数
   * @param {{message?:string, kind?:string, auto?:boolean, canSkip?:boolean, mode?:string}} input
   * @param {number} [maxFailures] 连续失败上限
   * @returns {{action:string, reason:string, consecutiveFailures:number, limit:number}}
   */
  function decide(state, input, maxFailures) {
    const limit = (Number(maxFailures) > 0) ? Math.floor(Number(maxFailures)) : MAX_CONSECUTIVE_FAILURES;
    const cur = Math.max(0, Math.floor(Number(state && state.consecutiveFailures) || 0));
    const inp = input || {};
    const kind = inp.kind || (isNetworkError(inp.message) ? 'network' : 'unplayable');

    if (kind === 'network') {
      return { action: ACTIONS.STAY, reason: 'network', consecutiveFailures: cur, limit: limit };
    }
    if (!inp.auto) {
      return { action: ACTIONS.STAY, reason: 'manual', consecutiveFailures: cur, limit: limit };
    }
    if (inp.mode === 'one') {
      return { action: ACTIONS.STAY, reason: 'single_repeat', consecutiveFailures: cur, limit: limit };
    }
    if (!inp.canSkip) {
      return { action: ACTIONS.STAY, reason: 'no_next', consecutiveFailures: cur, limit: limit };
    }

    const next = cur + 1;
    if (next >= limit) {
      return { action: ACTIONS.STOP, reason: 'limit', consecutiveFailures: 0, limit: limit };
    }
    return { action: ACTIONS.SKIP, reason: 'unplayable', consecutiveFailures: next, limit: limit };
  }

  function createPolicy(opts) {
    const limit = (opts && Number(opts.maxConsecutiveFailures) > 0)
      ? Math.floor(Number(opts.maxConsecutiveFailures))
      : MAX_CONSECUTIVE_FAILURES;
    let consecutiveFailures = 0;
    return {
      decide: function (input) {
        const res = decide({ consecutiveFailures: consecutiveFailures }, input, limit);
        consecutiveFailures = res.consecutiveFailures;
        return res;
      },
      onSuccess: function () { consecutiveFailures = 0; },
      reset: function () { consecutiveFailures = 0; },
      getConsecutiveFailures: function () { return consecutiveFailures; },
      getLimit: function () { return limit; },
    };
  }

  return {
    MAX_CONSECUTIVE_FAILURES: MAX_CONSECUTIVE_FAILURES,
    ACTIONS: ACTIONS,
    isNetworkError: isNetworkError,
    decide: decide,
    createPolicy: createPolicy,
  };
});
