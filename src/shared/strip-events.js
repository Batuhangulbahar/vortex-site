'use strict';
// strip: the status strip is a thin coloured line along the bottom of the closed pill that reports
// what happened while the island was closed. This file is the pure model: which renderer signal
// colours the strip, a reducer that lets a newer event win, and the 30 s expiry. Shared by the
// renderer (<script>, exposes window.VortexStripEvents) and the tests (require). No Electron,
// no DOM, no clock of its own: callers pass `now`.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexStripEvents = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  // strip: owner's decision: a colour holds 30 s or until the island opens (opening resets it).
  const STRIP_HOLD_MS = 30000;
  const COLORS = ['idle', 'green', 'red', 'blue', 'amber', 'accent'];

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isColor(c) {
    return typeof c === 'string' && COLORS.includes(c);
  }

  // Maps a renderer signal to a strip event { color, source }, or null when the signal does not
  // colour the strip.
  //   done → green; error → red; message → blue; update (phase 'available') → blue;
  //   permission → null (the live pending state paints amber; storing it would outlive the request)
  //   notification → null (the peek is suppressed in focus mode; main sends an explicit `strip`
  //                        signal for every PC notification instead)
  //   strip → its own colour and source, when the colour is known
  //   timer finished → accent (late or not); screenshot → blue; phone upload-done → blue
  //   everything else (working, volume, limit, renew, renewed, launch, other phone phases) → null
  function stripEventFor(signal) {
    if (!isObj(signal) || typeof signal.type !== 'string') return null;
    switch (signal.type) {
      case 'done':
        return { color: 'green', source: 'agent-done' };
      case 'error':
        return { color: 'red', source: 'agent-error' };
      case 'message':
        return { color: 'blue', source: 'agent-message' };
      case 'strip':
        if (!isColor(signal.color) || signal.color === 'idle') return null;
        return { color: signal.color, source: typeof signal.source === 'string' ? signal.source : 'strip' };
      case 'timer':
        return signal.phase === 'finished' ? { color: 'accent', source: 'timer' } : null;
      case 'screenshot':
        return { color: 'blue', source: 'screenshot' };
      case 'phone':
        return signal.phase === 'upload-done' ? { color: 'blue', source: 'phone' } : null;
      case 'update':
        return signal.phase === 'available' ? { color: 'blue', source: 'update' } : null;
      default:
        return null;
    }
  }

  // Pure reducer: state = { color, source, since } | null. A newer event always wins (it
  // overrides whatever colour was showing) and restarts the hold. An invalid event keeps the state.
  function reduceStrip(state, event, now) {
    const prev = isObj(state) && isColor(state.color) ? state : null;
    if (!isObj(event) || !isColor(event.color) || event.color === 'idle') return prev;
    const at = Number.isFinite(now) ? now : Date.now();
    return {
      color: event.color,
      source: typeof event.source === 'string' ? event.source : '',
      since: at
    };
  }

  // The state unchanged while the hold lasts, null once `now - since >= STRIP_HOLD_MS` (or when
  // the state is not a valid strip state). A clock that went backwards keeps the colour.
  function expireStrip(state, now) {
    if (!isObj(state) || !isColor(state.color) || !Number.isFinite(state.since)) return null;
    const at = Number.isFinite(now) ? now : Date.now();
    if (at - state.since >= STRIP_HOLD_MS) return null;
    return state;
  }

  return { STRIP_HOLD_MS, COLORS, stripEventFor, reduceStrip, expireStrip };
});
