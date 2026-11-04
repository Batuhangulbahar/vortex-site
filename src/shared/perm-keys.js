'use strict';
// Keyboard answers for permission cards: Y allows, N denies, only while the island window has focus.
// Pure, no DOM: island.js passes in what it knows about the key event and the oldest pending card.
// Shared by the renderer (<script>, exposes window.VortexPermKeys) and the tests (require).
// Vortex never registers Y or N as a global shortcut; these keys only reach the island when the
// user has given it focus (a click, or Ctrl+Alt+V while a request is pending).

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexPermKeys = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const EDITABLE_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];

  // 'allow' for y / Y, 'deny' for n / N, else null. Compared in an English lower case, so a Turkish
  // keyboard's dotted/dotless i rules never matter.
  function keyIntent(key) {
    if (typeof key !== 'string' || key.length !== 1) return null;
    const k = key.toLocaleLowerCase('en');
    if (k === 'y') return 'allow';
    if (k === 'n') return 'deny';
    return null;
  }

  // Everything except "is Allow possible": modifiers, auto-repeat, typing into a field, nothing
  // pending, no window focus, the card still arming, or the card busy / expired.
  function passesGate(o) {
    if (!o || typeof o !== 'object') return false;
    if (o.repeat || o.ctrl || o.alt || o.meta) return false;
    if (o.targetEditable) return false;
    if (typeof o.targetTag === 'string' && EDITABLE_TAGS.includes(o.targetTag.toUpperCase())) return false;
    if (!o.hasPending || !o.focused || !o.armed) return false;
    if (o.locked) return false;
    return true;
  }

  // keyDecision({key, repeat, ctrl, alt, meta, shift, targetTag, targetEditable, armed,
  //   allowDisabled, hasPending, focused, locked}) -> 'allow' | 'deny' | null
  // `locked`: the card is sending or has expired, so neither button works.
  function keyDecision(o) {
    const intent = keyIntent(o && o.key);
    if (!intent || !passesGate(o)) return null;
    if (intent === 'allow' && o.allowDisabled) return null;
    return intent;
  }

  // True when the key would have allowed but Allow is locked (the input is cut off or contains
  // suspicious characters): the card shakes and stays undecided.
  function blockedAllow(o) {
    return keyIntent(o && o.key) === 'allow' && passesGate(o) && Boolean(o.allowDisabled);
  }

  return { keyDecision, blockedAllow, keyIntent };
});
