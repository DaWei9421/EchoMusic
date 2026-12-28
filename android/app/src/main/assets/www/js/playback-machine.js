/* 播放状态机（纯逻辑，桌面端/安卓端与 Node 单元测试共用）
 * 状态：idle / resolving / buffering / playing / paused / ended / error
 * 通过令牌（token）丢弃过期异步事件；每个事件返回 { state, changed, ignored, actions, previous }。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.E = root.E || {};
    root.E.playbackMachine = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const STATES = {
    IDLE: 'idle',
    RESOLVING: 'resolving',
    BUFFERING: 'buffering',
    PLAYING: 'playing',
    PAUSED: 'paused',
    ENDED: 'ended',
    ERROR: 'error',
  };

  const TOKEN_FREE_EVENTS = {
    LOAD: true, STOP: true, RESTORE: true, PAUSE: true, PLAY_INTENT: true, PLAY_BLOCKED: true,
  };

  function createPlaybackMachine(initial) {
    const init = initial || {};
    const ctx = {
      state: init.state || STATES.IDLE,
      token: Number(init.token) || 0,
      trackKey: init.trackKey || '',
      wantPlay: !!init.wantPlay,
      loaded: !!init.loaded,
      metaReady: !!init.metaReady,
      sourceId: init.sourceId || '',
      error: init.error || '',
      switchInFlight: !!init.switchInFlight,
    };

    function getSnapshot() {
      return {
        state: ctx.state,
        token: ctx.token,
        trackKey: ctx.trackKey,
        wantPlay: ctx.wantPlay,
        loaded: ctx.loaded,
        metaReady: ctx.metaReady,
        sourceId: ctx.sourceId,
        error: ctx.error,
        switchInFlight: ctx.switchInFlight,
      };
    }

    function result(prev, changed, actions, ignored) {
      return {
        changed: !!changed,
        ignored: !!ignored,
        state: ctx.state,
        previous: prev,
        actions: actions || [],
        snapshot: getSnapshot(),
      };
    }

    function send(evt) {
      const ev = evt || {};
      const type = ev.type;
      const prev = ctx.state;
      if (!type) return result(prev, false, [], true);

      if (!TOKEN_FREE_EVENTS[type] && ev.token != null && Number(ev.token) !== ctx.token) {
        return result(prev, false, [], true);
      }

      switch (type) {
        case 'LOAD': {
          ctx.token = ev.token != null ? Number(ev.token) : ctx.token + 1;
          ctx.trackKey = ev.trackKey || '';
          ctx.wantPlay = ev.autoplay !== false;
          ctx.loaded = false;
          ctx.metaReady = false;
          ctx.sourceId = '';
          ctx.error = '';
          ctx.switchInFlight = false;
          ctx.state = STATES.RESOLVING;
          return result(prev, true, ['resolve']);
        }
        case 'RESOLVED': {
          if (ctx.state !== STATES.RESOLVING) return result(prev, false, [], true);
          ctx.state = STATES.BUFFERING;
          ctx.loaded = true;
          ctx.metaReady = false;
          ctx.error = '';
          ctx.switchInFlight = false;
          if (ev.sourceId != null) ctx.sourceId = String(ev.sourceId);
          return result(prev, true, ['attach-audio']);
        }
        case 'RESOLVE_FAILED': {
          ctx.state = STATES.ERROR;
          ctx.loaded = false;
          ctx.metaReady = false;
          ctx.error = ev.error ? String(ev.error) : '';
          ctx.switchInFlight = false;
          return result(prev, true, ['handle-failure']);
        }
        case 'SOURCE_SWITCH_START': {
          if (ctx.switchInFlight) return result(prev, false, [], true);
          ctx.switchInFlight = true;
          ctx.state = STATES.RESOLVING;
          ctx.metaReady = false;
          ctx.error = '';
          return result(prev, true, ['resolve']);
        }
        case 'METADATA': {
          const changed = !ctx.metaReady;
          ctx.metaReady = true;
          return result(prev, changed, []);
        }
        case 'PLAYING': {
          ctx.state = STATES.PLAYING;
          ctx.loaded = true;
          ctx.metaReady = true;
          ctx.wantPlay = true;
          ctx.error = '';
          ctx.switchInFlight = false;
          return result(prev, true, ['prefetch']);
        }
        case 'WAITING': {
          if (ctx.state === STATES.PLAYING) {
            ctx.state = STATES.BUFFERING;
            return result(prev, true, ['buffering']);
          }
          if (ctx.state === STATES.BUFFERING) return result(prev, false, []);
          return result(prev, false, [], true);
        }
        case 'CANPLAY': {
          if (ctx.state === STATES.BUFFERING && !ctx.wantPlay) {
            ctx.state = STATES.PAUSED;
            return result(prev, true, []);
          }
          return result(prev, false, []);
        }
        case 'PLAY_INTENT': {
          const prevWant = ctx.wantPlay;
          ctx.wantPlay = true;
          let changed = !prevWant;
          if (ctx.state === STATES.PAUSED || ctx.state === STATES.ENDED) {
            ctx.state = STATES.BUFFERING;
            changed = true;
          }
          return result(prev, changed, ['play']);
        }
        case 'PLAY_BLOCKED': {
          const prevWant = ctx.wantPlay;
          ctx.wantPlay = false;
          let changed = prevWant;
          if (ctx.state === STATES.PLAYING || ctx.state === STATES.BUFFERING || ctx.state === STATES.RESOLVING) {
            ctx.state = ctx.loaded ? STATES.PAUSED : STATES.IDLE;
            changed = true;
          }
          return result(prev, changed, ['pause']);
        }
        case 'PAUSE': {
          const prevWant = ctx.wantPlay;
          ctx.wantPlay = false;
          let changed = prevWant;
          if (ctx.state === STATES.PLAYING || ctx.state === STATES.BUFFERING) {
            ctx.state = ctx.loaded ? STATES.PAUSED : STATES.IDLE;
            changed = true;
          }
          return result(prev, changed, ['pause']);
        }
        case 'ENDED': {
          ctx.state = STATES.ENDED;
          ctx.wantPlay = false;
          return result(prev, true, ['advance']);
        }
        case 'ERROR': {
          ctx.state = STATES.ERROR;
          ctx.error = ev.message ? String(ev.message) : '';
          return result(prev, true, ['recover']);
        }
        case 'STOP': {
          ctx.token = ev.token != null ? Number(ev.token) : ctx.token + 1;
          ctx.state = STATES.IDLE;
          ctx.trackKey = '';
          ctx.wantPlay = false;
          ctx.loaded = false;
          ctx.metaReady = false;
          ctx.sourceId = '';
          ctx.error = '';
          ctx.switchInFlight = false;
          return result(prev, true, ['stop']);
        }
        case 'RESTORE': {
          ctx.state = STATES.PAUSED;
          ctx.trackKey = ev.trackKey || '';
          ctx.wantPlay = false;
          ctx.loaded = false;
          ctx.metaReady = false;
          ctx.sourceId = '';
          ctx.error = '';
          ctx.switchInFlight = false;
          return result(prev, true, []);
        }
        default:
          return result(prev, false, [], true);
      }
    }

    return {
      send: send,
      getSnapshot: getSnapshot,
      getState: function () { return ctx.state; },
      getToken: function () { return ctx.token; },
      isPlaying: function () { return ctx.state === STATES.PLAYING; },
      isLoading: function () { return ctx.state === STATES.RESOLVING || ctx.state === STATES.BUFFERING; },
      hasSource: function () { return ctx.loaded && ctx.metaReady; },
      wantsPlay: function () { return ctx.wantPlay; },
    };
  }

  return { STATES: STATES, createPlaybackMachine: createPlaybackMachine };
});
