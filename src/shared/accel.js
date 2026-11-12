'use strict';
// shot: keyboard accelerators for the configurable capture key. Shared by the renderer
// (<script>, exposes window.VortexAccel) and main/tests (require). No Electron, no DOM.
//
//   accelFromEvent(e)   a keydown → 'Control+Alt+S' | null   (key part from e.code, never e.key:
//                       on the Turkish Q layout the key right of U yields key 'ı', which Electron
//                       cannot register)
//   normalizeAccel(v)   a stored/typed accelerator → canonical form, '' (off) or null (invalid)
//   accelLabel(accel)   'Control+Alt+S' → 'Ctrl+Alt+S' (mirrors the renderer's shortcutLabel);
//                       equal labels mean the same key, so 'Ctrl+Alt+V' == 'Control+Alt+V'
//   sameAccel(a, b)     accelLabel equality after normalisation
//   isAltGrCombo(accel) Ctrl+Alt (no Shift) with Q, E, T or I: AltGr types @ € ₺ ı/İ on TR-Q

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexAccel = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_LENGTH = 64; // config.js keeps the same cap for `shortcut`
  const MODIFIER_ORDER = ['Control', 'Shift', 'Alt'];
  const ALTGR_KEYS = ['Q', 'E', 'T', 'I'];

  // Electron modifier spellings → canonical name; Super/Meta/Command (the Win key) → null:
  // Win combinations are reserved by Windows and register unreliably.
  const MODIFIERS = {
    control: 'Control',
    ctrl: 'Control',
    commandorcontrol: 'Control',
    cmdorctrl: 'Control',
    alt: 'Alt',
    option: 'Alt',
    altgr: 'Alt',
    shift: 'Shift',
    super: null,
    meta: null,
    command: null,
    cmd: null,
    win: null
  };

  // Named keys the recorder accepts (e.code → accelerator key part).
  const NAMED_CODES = {
    Space: 'Space',
    Insert: 'Insert',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    PrintScreen: 'PrintScreen',
    Backquote: '`',
    Minus: '-',
    Equal: '='
  };
  const NAMED_KEYS = new Map(Object.values(NAMED_CODES).map((k) => [k.toLowerCase(), k]));

  // The accelerator key part for a KeyboardEvent code, or null for codes that have no reliable
  // Electron name (IntlBackslash, Semicolon, …).
  function keyFromCode(code) {
    if (typeof code !== 'string') return null;
    let m = /^Key([A-Z])$/.exec(code);
    if (m) return m[1];
    m = /^Digit([0-9])$/.exec(code);
    if (m) return m[1];
    m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
    if (m) return 'F' + m[1];
    return Object.prototype.hasOwnProperty.call(NAMED_CODES, code) ? NAMED_CODES[code] : null;
  }

  // A typed/stored key token → canonical key part, or null.
  function normalizeKey(token) {
    if (typeof token !== 'string') return null;
    const k = token.trim();
    if (/^[A-Za-z]$/.test(k)) return k.toUpperCase();
    if (/^[0-9]$/.test(k)) return k;
    const f = /^[Ff]([1-9]|1[0-9]|2[0-4])$/.exec(k);
    if (f) return 'F' + f[1];
    return NAMED_KEYS.get(k.toLowerCase()) || null;
  }

  function build(mods, key) {
    const parts = MODIFIER_ORDER.filter((m) => mods.has(m));
    parts.push(key);
    return parts.join('+');
  }

  // { key, code, ctrlKey, altKey, shiftKey, metaKey } → 'Control+Alt+S' | null.
  // Needs at least one of Ctrl/Alt/Shift and a non-modifier key; the Win key is refused.
  function accelFromEvent(e) {
    if (!e || typeof e !== 'object') return null;
    if (e.metaKey) return null;
    const mods = new Set();
    if (e.ctrlKey) mods.add('Control');
    if (e.altKey) mods.add('Alt');
    if (e.shiftKey) mods.add('Shift');
    if (mods.size === 0) return null;
    const key = keyFromCode(e.code);
    if (!key) return null;
    return build(mods, key);
  }

  // 'ctrl + alt + s' → 'Control+Alt+S'; '' → '' (the key is off); anything else → null.
  function normalizeAccel(v) {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (s === '') return '';
    if (s.length > MAX_LENGTH) return null;
    const tokens = s.split('+').map((t) => t.trim());
    if (tokens.some((t) => t === '')) return null;
    const mods = new Set();
    let key = null;
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(MODIFIERS, lower)) {
        const mod = MODIFIERS[lower];
        if (mod === null || mods.has(mod)) return null;
        mods.add(mod);
        continue;
      }
      if (key !== null) return null; // two keys
      key = normalizeKey(token);
      if (key === null) return null;
    }
    if (key === null || mods.size === 0) return null;
    return build(mods, key);
  }

  // Display form, mirroring island.js shortcutLabel(): Control → Ctrl, Super → Win.
  function accelLabel(accel) {
    return String(accel || '')
      .split('+')
      .map((k) => ({ Control: 'Ctrl', CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Super: 'Win' }[k] || k))
      .join('+');
  }

  // True when both name the same key (spelling and order ignored). Two empty values are not "the
  // same key": nothing is registered for them.
  function sameAccel(a, b) {
    const na = normalizeAccel(a);
    const nb = normalizeAccel(b);
    if (na && nb) return na === nb;
    return accelLabel(a) === accelLabel(b) && accelLabel(a) !== '';
  }

  // Ctrl+Alt without Shift plus Q, E, T or I: on Windows Ctrl+Alt doubles as AltGr, and on the
  // Turkish Q layout those keys type @ € ₺ and ı/İ, so typing the character would take a screenshot.
  function isAltGrCombo(accel) {
    const n = normalizeAccel(accel);
    if (!n) return false;
    const parts = n.split('+');
    const key = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));
    return mods.has('Control') && mods.has('Alt') && !mods.has('Shift') && ALTGR_KEYS.includes(key);
  }

  return { accelFromEvent, normalizeAccel, accelLabel, sameAccel, isAltGrCombo, keyFromCode, MAX_LENGTH, ALTGR_KEYS };
});
