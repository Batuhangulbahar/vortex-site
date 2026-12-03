'use strict';

// Persisted settings for Vortex. Electron-free: main passes app.getPath('userData').

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'config.json';

// Open-panel sizes. Settings always opens larger; this picks the size of every other view.
const ISLAND_SIZES = ['classic', 'large'];
const DEFAULT_ISLAND_SIZE = 'classic';
// scale: the whole island (pill, panel, Settings) is zoomed by this percentage.
const UI_SCALES = [100, 115, 130, 150];
const DEFAULT_UI_SCALE = 100;

// What the idle closed pill shows next to the clock: a date in one of four formats, the
// weather (the earlier look) or the countdown to the nearest limit renewal.
const PILL_DATES = ['short', 'weekday', 'numeric', 'weekdayOnly', 'weather', 'countdown'];
const DEFAULT_PILL_DATE = 'short';

// limits: three warning levels (yellow, orange, red) and Lumo's sleep threshold.
const DEFAULT_LIMIT_THRESHOLDS = [60, 80, 90];
const DEFAULT_LUMO_SLEEP_AT = 90;

// theme: 'formal' (shown as Classic: pure black, graphite surfaces, one monochrome accent; the
// default), 'vivid' (deep navy with a soft coloured glow) or 'calm' (the soft periwinkle look).
const THEMES = ['formal', 'vivid', 'calm'];
const DEFAULT_THEME = 'formal';
// theme: the Vivid accent, one of four soft colours.
const THEME_ACCENTS = ['azure', 'violet', 'teal', 'rose'];
const DEFAULT_THEME_ACCENT = 'azure';
// looks (Vortex2): how the Limits page draws each window: 'gauge' (a rev-counter dial, the
// default) or 'bars' (the older thin bars).
const LIMIT_STYLES = ['gauge', 'bars'];
const DEFAULT_LIMIT_STYLE = 'gauge';
// looks (Vortex2): the Home page: 'dials' (rev counters for music, Claude's 5-hour limit and the
// focus timer; the default), 'colours' (three slabs of light) or 'classic' (weather, mini player
// and notifications).
const HOME_STYLES = ['dials', 'colours', 'classic'];
// ask (Vortex2): the model the Ask tab runs `claude -p` with; 'default' passes no --model.
const ASK_MODELS = ['default', 'fable', 'opus', 'sonnet', 'haiku'];
const DEFAULT_ASK_MODEL = 'default';
const DEFAULT_HOME_STYLE = 'dials';

// clipboard: when unpinned clipboard history items are cleared on their own.
const CLIPBOARD_AUTO_CLEAR = ['never', '1h', '24h', 'exit'];

// tabs: the dock tabs in order (island.js TABS); every one except Home can be hidden.
const TAB_IDS = ['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer'];
const HIDEABLE_TABS = TAB_IDS.filter((id) => id !== 'home');

// renew: the reminder days validator lives next to the engine that reads them.
const { isLimitRenewDays, normalizeRenewDays, RENEW_DAYS_DEFAULT } = require('./limit-renew');

function defaultConfig() {
  return {
    language: null, // null = auto from OS locale
    sound: true,
    notifications: true,
    answerPermissions: true,
    permissionWaitSeconds: 120,
    port: 47941,
    token: generateToken(),
    hooksInstalled: false,
    codexHooksInstalled: false, // Codex: set by connect / disconnect, never from the renderer
    launchAtLogin: false,
    shortcut: 'Control+Alt+V',
    // shot: the screenshot key ('' = off), changed or turned off in Settings › General
    screenshotShortcut: 'Control+Alt+S',
    // v0.2
    weatherCity: null, // {name, country, latitude, longitude}
    weatherAutoLocation: true,
    pcNotifications: true,
    notificationContent: true,
    // focus: one switch that silences PC notification peeks and agent done / error sounds and toasts;
    // permission requests and the last limit warning still come through. Replaces doNotDisturb.
    focusMode: false,
    // timer: turn focus mode on while the focus timer runs (and off again when it ends or is reset)
    timerFocus: false,
    // clipboard: the Pause toggle on the Clipboard tab, and when unpinned items are cleared
    clipboardPaused: false,
    clipboardAutoClear: 'never',
    // tabs: dock tabs the user hid (Settings › General › Hide tabs); Home can never be hidden
    hiddenTabs: [],
    // phone: the LAN address the phone share last used (null = the first Wi-Fi / Ethernet IPv4)
    phoneAdapter: null,
    // battery: the battery glyph on the closed pill and the Home chip (low-battery strip warnings stay on)
    batteryIndicator: true,
    // update: ask GitHub for a newer release 30 s after start and every 6 h (nothing is downloaded unasked)
    autoUpdateCheck: false, // Vortex2: no own release feed yet; never pulls Vortex releases
    mutedApps: [],
    ytmusicClientId: null,
    ytmusicToken: null, // written by ytmusic.js, encrypted with safeStorage ("safe:<base64>")
    spotifyClientId: '',
    spotifyRefresh: null, // written by spotify.js, encrypted with safeStorage ("safe:<base64>")
    // v0.4
    effects: true, // WebGL light behind the island (renderer/shader.js)
    // motion: true keeps Vortex's animations on even when the system asks for reduced motion
    // (KDE with animations off reports that to Chromium); false follows the system.
    alwaysAnimate: true,
    // v0.5
    uiScale: DEFAULT_UI_SCALE, // scale: 100 | 115 | 130 | 150 (%)
    islandSize: DEFAULT_ISLAND_SIZE, // 'classic' (smaller, narrower) or 'large' (the 560 x 218 panel)
    pillDate: DEFAULT_PILL_DATE, // next to the clock on the closed pill: a date format or 'weather'
    // limits
    limitAlerts: true, // sound, toast and island attention when usage crosses a threshold
    limitThresholds: DEFAULT_LIMIT_THRESHOLDS.slice(),
    lumoSleepAt: DEFAULT_LUMO_SLEEP_AT,
    // renew: days before the weekly renewal to remind on (descending), and the optional 5-hour
    // "renews in 1 hour" reminder
    limitRenewDays: RENEW_DAYS_DEFAULT.slice(),
    limitRenewHourAlert: false,
    codexUsage: true, // read Codex limits through codex app-server every 10 minutes
    // launch: a short usage card on the island each time Vortex starts
    launchSummary: true,
    statuslineTapInstalled: false, // set by the status-line connect / disconnect, never from the renderer
    // theme
    theme: DEFAULT_THEME,
    themeAccent: DEFAULT_THEME_ACCENT,
    limitStyle: DEFAULT_LIMIT_STYLE, // looks (Vortex2)
    homeStyle: DEFAULT_HOME_STYLE, // looks (Vortex2)
    askModel: DEFAULT_ASK_MODEL, // ask (Vortex2)
    lux: true, // lux (Vortex2): Classic's colour-as-light, the hop when done and the knock when asking
    // theme: the older one-time move (0.5, to Vivid) counts as done for a brand-new config, so a
    // 0.5 build reading this file never moves it either.
    themeMigratedVivid: true,
    // theme: a brand-new config already starts on Classic (formal); an older file is moved there once
    // (see createConfig) and the flag keeps any later choice from being overridden again.
    themeMigratedClassic: true,
    // tour (Vortex2): the first-run welcome tour shows until finished or skipped
    tourDone: false
  };
}

function isUiScale(value) {
  return UI_SCALES.includes(value);
}

function isIslandSize(value) {
  return ISLAND_SIZES.includes(value);
}

function isPillDate(value) {
  return PILL_DATES.includes(value);
}

// limits: three integers, each 5..100, strictly ascending.
function isLimitThresholds(value) {
  return Array.isArray(value) && value.length === 3 &&
    value.every((n, i) => Number.isInteger(n) && n >= 5 && n <= 100 && (i === 0 || n > value[i - 1]));
}

function isTheme(value) {
  return THEMES.includes(value);
}

function isThemeAccent(value) {
  return THEME_ACCENTS.includes(value);
}

function isLimitStyle(value) {
  return LIMIT_STYLES.includes(value);
}

function isAskModel(value) {
  return ASK_MODELS.includes(value);
}

function isHomeStyle(value) {
  return HOME_STYLES.includes(value);
}

function isClipboardAutoClear(value) {
  return CLIPBOARD_AUTO_CLEAR.includes(value);
}

// tabs: any short list of strings is accepted; normalizeHiddenTabs keeps only the hideable tab ids,
// once each, in dock order (so ['home'] becomes []).
function isHiddenTabs(value) {
  return Array.isArray(value) && value.length <= 32 && value.every((v) => typeof v === 'string' && v.length <= 32);
}

function normalizeHiddenTabs(value) {
  const list = Array.isArray(value) ? value : [];
  return HIDEABLE_TABS.filter((id) => list.includes(id));
}

function isLumoSleepAt(value) {
  return Number.isInteger(value) && value >= 50 && value <= 100;
}

// Keys limited to a fixed list of choices: a bad value is refused by set() and falls back to the
// default when read from disk.
const CHOICES = {
  islandSize: { valid: isIslandSize, fallback: DEFAULT_ISLAND_SIZE },
  uiScale: { valid: isUiScale, fallback: DEFAULT_UI_SCALE },
  pillDate: { valid: isPillDate, fallback: DEFAULT_PILL_DATE },
  limitThresholds: { valid: isLimitThresholds, fallback: DEFAULT_LIMIT_THRESHOLDS },
  lumoSleepAt: { valid: isLumoSleepAt, fallback: DEFAULT_LUMO_SLEEP_AT },
  // renew: stored descending ([2, 1]); `normalize` fixes the order of a valid value.
  limitRenewDays: { valid: isLimitRenewDays, fallback: RENEW_DAYS_DEFAULT, normalize: normalizeRenewDays },
  theme: { valid: isTheme, fallback: DEFAULT_THEME },
  themeAccent: { valid: isThemeAccent, fallback: DEFAULT_THEME_ACCENT },
  limitStyle: { valid: isLimitStyle, fallback: DEFAULT_LIMIT_STYLE }, // looks (Vortex2)
  homeStyle: { valid: isHomeStyle, fallback: DEFAULT_HOME_STYLE }, // looks (Vortex2)
  askModel: { valid: isAskModel, fallback: DEFAULT_ASK_MODEL }, // ask (Vortex2)
  clipboardAutoClear: { valid: isClipboardAutoClear, fallback: 'never' }, // clipboard:
  hiddenTabs: { valid: isHiddenTabs, fallback: [], normalize: normalizeHiddenTabs } // tabs:
};

// Config keys that hold secrets. They never reach the renderer.
const SECRET_KEYS = ['token', 'ytmusicToken', 'spotifyRefresh'];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

function backupCorrupt(file) {
  for (let n = 1; n < 1000; n += 1) {
    const target = `${file}.corrupt-${n}`;
    if (!fs.existsSync(target)) {
      fs.copyFileSync(file, target);
      return target;
    }
  }
  return null;
}

function readFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { data: null, corrupt: false };
    throw err;
  }
  try {
    const data = JSON.parse(raw.replace(/^﻿/, ''));
    if (!isPlainObject(data)) return { data: null, corrupt: true };
    return { data, corrupt: false };
  } catch {
    return { data: null, corrupt: true };
  }
}

function createConfig(dir) {
  const file = path.join(dir, FILE_NAME);
  let current = defaultConfig();
  let lastError = null;
  let dirty = true;

  try {
    fs.mkdirSync(dir, { recursive: true });
    const { data, corrupt } = readFile(file);
    if (corrupt) {
      backupCorrupt(file);
    } else if (data) {
      // Unknown keys are preserved; known keys fall back to defaults when missing.
      const hasToken = typeof data.token === 'string' && data.token.length >= 16;
      current = { ...current, ...data };
      if (!hasToken) current.token = generateToken();
      // A hand-edited or future value falls back to the default instead of breaking the layout.
      let badChoice = false;
      for (const [key, rule] of Object.entries(CHOICES)) {
        if (rule.valid(current[key])) {
          if (rule.normalize) {
            const fixed = rule.normalize(current[key]);
            if (JSON.stringify(fixed) !== JSON.stringify(current[key])) badChoice = true;
            current[key] = fixed;
          }
          continue;
        }
        current[key] = clone(rule.fallback);
        if (key in data) badChoice = true;
      }
      // focus: the old "Do not disturb" switch becomes focus mode, and its key leaves the file.
      let migrated = false;
      if (Object.hasOwn(data, 'doNotDisturb')) {
        if (!Object.hasOwn(data, 'focusMode') && data.doNotDisturb === true) current.focusMode = true;
        delete current.doNotDisturb;
        migrated = true;
      }
      if (typeof current.focusMode !== 'boolean') {
        current.focusMode = false;
        migrated = true;
      }
      // theme: one-time move to Classic (formal). Any file written before this release (no
      // themeMigratedClassic flag) moves to Classic once, whatever it was on — Vivid (the 0.5 default),
      // Calm, or Formal. The older Vivid flag is marked done at the same time, so the 0.5 rule
      // (formal → vivid when themeMigratedVivid is missing) can never undo this move, and both flags
      // then stay true: a later choice of Vivid or Calm is never overridden.
      if (data.themeMigratedClassic !== true) {
        current.theme = 'formal';
        current.themeMigratedClassic = true;
        current.themeMigratedVivid = true;
        migrated = true;
      } else if (data.themeMigratedVivid !== true) {
        // Already moved: never touch the theme again; only write back the Vivid flag that a hand edit
        // removed. Test the FILE (`data`), not `current`: `current` is `{ ...defaultConfig(), ...data }`
        // and the defaults already hold both flags as true, so a check on `current` could never fire.
        current.themeMigratedVivid = true;
        migrated = true;
      }
      dirty = !hasToken || badChoice || migrated;
    }
  } catch (err) {
    lastError = err;
  }

  function save() {
    try {
      writeAtomic(file, JSON.stringify(current, null, 2) + '\n');
      lastError = null;
      return true;
    } catch (err) {
      lastError = err;
      return false;
    }
  }

  if (dirty) save();

  return {
    path: file,
    get() {
      return clone(current);
    },
    set(partial) {
      if (isPlainObject(partial)) {
        for (const [key, value] of Object.entries(partial)) {
          if (value === undefined) continue;
          // focus: the old key is an alias that sets focus mode.
          if (key === 'doNotDisturb') {
            if (typeof value === 'boolean') current.focusMode = value;
            continue;
          }
          // Own keys only: 'constructor' or 'toString' must not reach Object.prototype.
          const rule = Object.hasOwn(CHOICES, key) ? CHOICES[key] : null;
          if (rule && !rule.valid(value)) continue;
          current[key] = rule && rule.normalize ? rule.normalize(clone(value)) : clone(value);
        }
        save();
      }
      return clone(current);
    },
    get lastError() {
      return lastError;
    }
  };
}

// The settings object the renderer may see (secrets removed).
function publicView(cfg) {
  const out = { ...cfg };
  for (const key of SECRET_KEYS) delete out[key];
  return out;
}

module.exports = {
  createConfig, defaultConfig, generateToken, publicView, isIslandSize, isUiScale, UI_SCALES, DEFAULT_UI_SCALE, isPillDate, isLimitThresholds, isLumoSleepAt,
  isLimitRenewDays, normalizeRenewDays, RENEW_DAYS_DEFAULT,
  isTheme, isThemeAccent, isLimitStyle, LIMIT_STYLES, DEFAULT_LIMIT_STYLE, isHomeStyle, HOME_STYLES, DEFAULT_HOME_STYLE, isAskModel, ASK_MODELS, DEFAULT_ASK_MODEL, SECRET_KEYS, ISLAND_SIZES, DEFAULT_ISLAND_SIZE, PILL_DATES, DEFAULT_PILL_DATE,
  DEFAULT_LIMIT_THRESHOLDS, DEFAULT_LUMO_SLEEP_AT, THEMES, DEFAULT_THEME, THEME_ACCENTS, DEFAULT_THEME_ACCENT,
  CLIPBOARD_AUTO_CLEAR, isClipboardAutoClear,
  TAB_IDS, HIDEABLE_TABS, isHiddenTabs, normalizeHiddenTabs
};
