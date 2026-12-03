'use strict';
// Vortex main process: lifecycle, wiring between the hook server, session store, island window,
// tray, notifications and the Claude Code hook installer. Also hosts the VORTEX_SMOKE screenshot mode.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const electron = require('electron');

const { app, ipcMain, Notification, globalShortcut, screen, shell, net, safeStorage, nativeImage, clipboard, desktopCapturer, dialog } = electron;
// theme: the default theme (Classic, formal); smoke scenes return to it after a Vivid or Calm capture.
const { DEFAULT_THEME } = require('./config');
// timer: the focus timer's store (Electron-free); MAX_MS bounds the start duration.
const { createTimer, MAX_MS } = require('./timer');
// clipboard: the history store and poller (Electron-free); main supplies the clipboard reads.
const { createClipboardHistory, createClipboardPoller, htmlToText, sha1, hashImage, SENSITIVE_FORMATS, THUMB_MAX_CHARS } = require('./clipboard');
// notes: the quick notes store (Electron-free); MAX_TEXT bounds every note text from the page.
const { createNotes, MAX_TEXT: NOTES_MAX_TEXT } = require('./notes');
// shot: the screenshot service (Electron-free; main injects the capture) and the accelerator helpers
// shared with the renderer's capture-key recorder.
const { createScreenshotService, createCapture, createLinuxCapture } = require('./screenshot');
const Accel = require('../shared/accel');
// phone: the LAN share (Electron-free), the PC's Wi-Fi / Ethernet addresses and the QR modules.
const { createPhoneServer, lanAddresses, qrModules } = require('./phone-share');
const { createAsk, MAX_PROMPT: ASK_MAX_PROMPT } = require('./ask'); // ask (Vortex2): quick question / window question
const { createUpdater, isReleasePageUrl, INTERVAL_MS: UPDATE_INTERVAL_MS, RELEASE_DOWNLOAD_PREFIX } = require('./updater'); // update:
const { spawn } = require('node:child_process'); // update: the verified installer

const ROOT = path.join(__dirname, '..', '..');
const ICON_PATH = path.join(ROOT, 'assets', 'icon.png');
const LOCALES_DIR = path.join(ROOT, 'src', 'shared', 'locales');
const HELPERS_DIR = path.join(ROOT, 'src', 'helpers');
const BROADCAST_MS = 30;
const MEDIA_THROTTLE_MS = 500;
const YTM_POLL_MS = 30 * 1000;
const CLEAR_STALE_MS = 60 * 1000;
const LIMITS_TICK_MS = 60 * 1000; // limits: alert re-checks and window resets
const STATUSLINE_DEDUPE_MS = 30 * 1000;
const MAX_WAKE_TIMER_MS = 6 * 60 * 60 * 1000;
const NOTIFY_TYPES = new Set(['done', 'permission', 'error']);

// ---------- Mode / data directory (must run before app 'ready') ----------

// --demo: the smoke setup (fake data, temporary data folder, no services) with animations on and a
// scripted tour of the features, for recording a promo video. Scene times go to demo-out/markers.json.
const DEMO = process.argv.some((a) => a === '--demo' || a.startsWith('--demo='));
const DEMO_KIND = (process.argv.find((a) => a.startsWith('--demo=')) || '').slice(7) || 'tour';

function resolveSmokeDir() {
  if (DEMO) return path.resolve(process.cwd(), 'demo-out');
  if (process.env.VORTEX_SMOKE) return path.resolve(process.env.VORTEX_SMOKE);
  const flag = process.argv.find((a) => a === '--smoke' || a.startsWith('--smoke='));
  if (!flag) return null;
  const value = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : '';
  return path.resolve(value || path.join(process.cwd(), 'smoke-out'));
}

const SMOKE_DIR = resolveSmokeDir();
const SMOKE = Boolean(SMOKE_DIR);

if (process.env.VORTEX_DEV_DIR) {
  const dir = path.resolve(process.env.VORTEX_DEV_DIR);
  fs.mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
} else if (SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-smoke-')));
}
if (SMOKE && !process.env.VORTEX_CLAUDE_SETTINGS) {
  // Smoke runs must never read or write the real ~/.claude/settings.json.
  process.env.VORTEX_CLAUDE_SETTINGS = path.join(app.getPath('userData'), 'claude-settings.smoke.json');
}
if (SMOKE) {
  // Codex: never the real ~/.codex/hooks.json in smoke runs, whatever the environment says.
  process.env.VORTEX_CODEX_HOOKS = path.join(app.getPath('userData'), 'codex-hooks.smoke.json');
}

app.setAppUserModelId('com.batu.vortex2');

// safe graphics (Vortex2): the tray switch writes userData/graphics.json and restarts; read before
// the app is ready because hardware acceleration can only be turned off then.
const GRAPHICS_FILE = path.join(app.getPath('userData'), 'graphics.json');
function readSafeGraphics() {
  try {
    return JSON.parse(fs.readFileSync(GRAPHICS_FILE, 'utf8')).safe === true;
  } catch {
    return false;
  }
}
const SAFE_GRAPHICS = !SMOKE && readSafeGraphics();
if (SAFE_GRAPHICS) app.disableHardwareAcceleration();
function setSafeGraphics(on) {
  try {
    fs.mkdirSync(path.dirname(GRAPHICS_FILE), { recursive: true });
    fs.writeFileSync(GRAPHICS_FILE, JSON.stringify({ safe: on === true }) + '\n');
  } catch (err) {
    console.warn('[vortex] graphics.json not written:', errMessage(err));
    return;
  }
  app.relaunch();
  app.exit(0);
}

// Linux: under Wayland a window may not place itself, stay above others or pass clicks through, which
// the island needs (top-center, always on top, click-through outside the pill). Run on XWayland
// instead, unless VORTEX_WAYLAND=1 asks for native Wayland. Must happen before 'ready'.
// app.commandLine.appendSwitch('ozone-platform') comes too late (the window never maps), so without the
// flag on the real command line Vortex starts itself again with it and leaves.
const LINUX_NEEDS_X11 = process.platform === 'linux'
  && process.env.VORTEX_WAYLAND !== '1'
  && !!process.env.WAYLAND_DISPLAY
  && !process.argv.some((a) => /^--ozone-platform(=|$)/.test(a));
if (LINUX_NEEDS_X11) {
  // An AppImage is mounted only while its first process runs: start the .AppImage file again instead.
  if (process.env.APPIMAGE) app.relaunch({ execPath: process.env.APPIMAGE, args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  else app.relaunch({ args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
}

// ---------- Shared state ----------

const ctx = {
  config: null,
  installer: null,
  store: null,
  server: null,
  serverError: null, // the hook server could not start
  hookError: null, // the last automatic hook (re)install failed
  win: null,
  tray: null,
  i18n: null,
  expanded: false,
  visible: true,
  connection: { installed: false, upToDate: false, port: null, error: null, codex: null },
  // Codex: hooks.json installer, its last error, and the hook trust as Codex reports it
  codexInstaller: null,
  codexError: null,
  codexTrust: 'unknown', // 'trusted' | 'untrusted' | 'modified' | 'managed' | 'unknown' | 'codex-missing'
  codexTrustAt: 0,
  codexTrustBusy: null,
  shortcut: null,
  shortcutError: null, // 'taken' | 'invalid' | null (the renderer localizes it)
  shotShortcut: null, // shot: the screenshot accelerator registered right now
  screenshotShortcutError: null, // shot: 'taken' | 'invalid' | null for the screenshot key
  shot: null, // shot: the screenshot service (Pictures\Vortex; userData\pictures in smoke)
  shotBusy: false, // shot: a capture is running (a second press is ignored)
  shotError: null, // shot: the last capture's error code, shown in Settings (null after a success)
  loginItem: null, // startup: { supported, on, blocked, error }, Windows' real Run entry state (cached)
  loginItemError: null, // startup: 'failed' when the last change was not accepted
  quitting: false,
  timers: [],
  notifications: new Set(),
  readyResolve: null,
  ready: null,
  // v0.2 services (null in smoke mode or when a module is missing/failed)
  media: null,
  audio: null,
  pcNotify: null,
  weather: null,
  ytmusic: null,
  spotify: null,
  mediaSnapshot: { available: false, featured: null, sessions: [] },
  mediaAt: 0,
  mediaTimer: null,
  artSent: new Map(), // session id -> key of the art last sent on vortex:art
  lastVolume: null, // {level, muted} last seen, for the volume OSD signal
  ytmStatus: 'unknown',
  drawer: null, // file drawer store (references to dropped files)
  drawerIcons: new Map(), // drawer item path -> NativeImage (Windows file icon), for tiles and drags
  drawerTimer: null,
  launcher: null, // launcher: the quick launcher store (apps, shortcuts, folders, files)
  launcherIcons: new Map(), // launcher: entry path -> PNG data URL (Windows file icon)
  modalOpen: false, // launcher: a native dialog has focus; the blur handler must not collapse under it
  // limits: usage store, warning state, Codex poller, status-line tap
  usage: null,
  alertState: null,
  alertSaver: null,
  lastUsage: null, // celebrate: the usage of the previous runLimits() (null at start)
  codexPoller: null,
  statuslineError: null, // the last status-line tap install / remove failed
  statuslineNodePath: null, // the Node.js the tap command runs with (found at install / startup)
  statuslineSeen: new Map(), // session id -> {hash, at} of the last status-line payload
  wakeTimer: null,
  limitsKey: '',
  history: null, // history: usage samples behind the pace estimate and the 7-day chart
  summary: null, // the daily summary (sessions, Vortex decisions, active time per agent)
  midnightTimer: null,
  settingsQueue: Promise.resolve(), // settings.json edits (hooks + status line) run one at a time
  timer: null, // timer: the focus timer store (userData/timer.json; in memory only in smoke)
  clipboardHistory: null, // clipboard: the history store (userData/clipboard.json; in memory only in smoke)
  clipboardPoller: null, // clipboard: reads the system clipboard every ~700 ms (never in smoke)
  ask: null, // ask (Vortex2): the claude -p runner
  askImage: null, // ask (Vortex2): the last window screenshot waiting for a question
  notes: null, // notes: the quick notes store (userData/notes.json; in memory only in smoke)
  // phone: the LAN share server, whether its panel is open (a logical state that survives the island
  // collapsing), the last start error, the cached address list, Drawer evictions in the current
  // upload batch and the 30 s address watch
  phone: null,
  phoneOpen: false,
  phoneError: null,
  phoneAdapterCache: null,
  phoneEvicted: 0,
  phoneWatch: null,
  fake: null // smoke mode: fake v0.2 data
};
ctx.ready = new Promise((resolve) => {
  ctx.readyResolve = resolve;
});

function errMessage(err) {
  return (err && err.message) || String(err);
}

function winAlive() {
  return Boolean(ctx.win && !ctx.win.isDestroyed() && !ctx.win.webContents.isDestroyed());
}

function claudeSettingsPath() {
  return process.env.VORTEX_CLAUDE_SETTINGS || undefined;
}

function codexHooksPath() {
  return ctx.codexInstaller ? ctx.codexInstaller.defaultHooksPath() : undefined;
}

// Holds the port and token for the Codex hook commands (curl -K), so hooks.json never has to.
function codexCurlConfigPath() {
  return path.join(app.getPath('userData'), 'codex-hook.curl');
}

// ---------- i18n (shared module + locale JSON, with a safe English fallback) ----------

const SHELL_FALLBACK = {
  'tray.show': 'Show island',
  'tray.hide': 'Hide island',
  'tray.expand': 'Expand',
  'tray.settings': 'Settings',
  'tray.connect': 'Connect Claude Code',
  'tray.disconnect': 'Disconnect Claude Code',
  'tray.language': 'Language',
  'tray.languageAuto': 'Auto',
  'tray.quit': 'Quit Vortex',
  'agent.claude': 'Claude',
  'agent.codex': 'Codex',
  'notify.doneTitle': '{agent} is done',
  'notify.doneBody': '{project} finished.',
  'notify.permissionTitle': '{agent} needs your OK',
  'notify.permissionBody': '{project} wants to use {tool}.',
  'notify.errorTitle': '{agent} hit a problem',
  'notify.errorBody': '{project} stopped with an error.',
  'notify.limitTitle': '{agent} limit at {pct}%',
  'notify.limitBody': '{window} · resets {time}',
  // renew: the renewal reminder toast
  'notify.renewTitle': '{window} limit renews in {time}',
  'notify.renewBody': '{agent} · {pct}% left',
  'dur.days': '{n} days',
  'dur.dayOne': '1 day',
  'dur.hourOne': '1 hour',
  'notify.renewedTitle': '{window} limit renewed',
  'notify.renewedBody': '{agent} · {pct}% used',
  // timer: the focus timer's end
  'notify.timerTitle': "Time's up",
  'notify.timerBody': 'Your {duration} timer has finished.',
  'dur.min': '{n} min',
  'dur.hm': '{h} h {m} min',
  'limits.window.fiveHour': '5-hour',
  'limits.window.weekly': 'Weekly',
  'limits.window.days': '{n}-day',
  'limits.window.spend': 'Spend limit'
};

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function lookupKey(dict, key) {
  if (!dict || typeof dict !== 'object') return undefined;
  if (typeof dict[key] === 'string') return dict[key];
  let node = dict;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function interpolate(text, params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => (params[name] != null ? String(params[name]) : m));
}

function loadI18n() {
  const dicts = { en: readJson(path.join(LOCALES_DIR, 'en.json')) || {}, tr: readJson(path.join(LOCALES_DIR, 'tr.json')) || {} };
  let shared = null;
  let inst = null;
  try {
    shared = require('../shared/i18n');
    if (typeof shared.createI18n === 'function') inst = shared.createI18n(dicts);
  } catch (err) {
    console.warn('[vortex] i18n module unavailable, using fallback:', errMessage(err));
  }
  function t(lang, key, params) {
    if (inst && typeof inst.t === 'function') {
      try {
        const s = inst.t(lang, key, params);
        if (typeof s === 'string' && s && s !== key) return s;
      } catch {
        // fall through to the local lookup
      }
    }
    const raw = lookupKey(dicts[lang], key) || lookupKey(dicts.en, key) || SHELL_FALLBACK[key] || key;
    return interpolate(raw, params);
  }
  function resolve(setting, locale) {
    if (shared && typeof shared.resolveLanguage === 'function') {
      try {
        const lang = shared.resolveLanguage(setting, locale);
        if (lang === 'en' || lang === 'tr') return lang;
      } catch {
        // fall through
      }
    }
    if (setting === 'tr' || setting === 'en') return setting;
    return setting == null && /^tr/i.test(locale || '') ? 'tr' : 'en';
  }
  return { t, resolve, dicts };
}

function osLocale() {
  try {
    const langs = typeof app.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : [];
    return (langs && langs[0]) || app.getLocale() || 'en';
  } catch {
    return 'en';
  }
}

function currentLang() {
  return ctx.i18n.resolve(ctx.config.get().language, osLocale());
}

function t(key, params) {
  return ctx.i18n.t(currentLang(), key, params);
}

// timer: "25 min" / "1 h 30 min" in the current language (the same wording as the renderer).
const durationText = (ms) => require('../shared/limits-format').durationText(t, ms, { ceil: true });

// ---------- State broadcast ----------

function publicSettings() {
  return require('./config').publicView(ctx.config.get());
}

function buildState() {
  let s = {};
  try {
    s = ctx.store ? ctx.store.getState() : {};
  } catch (err) {
    console.error('[vortex] store.getState failed:', errMessage(err));
  }
  return {
    sessions: s.sessions || [],
    pending: s.pending || [],
    history: s.history || [],
    settings: publicSettings(),
    connection: { ...ctx.connection },
    expanded: ctx.expanded,
    visible: ctx.visible, // the renderer pauses its effects while the window is hidden
    // v0.2
    media: ctx.fake ? ctx.fake.media : ctx.mediaSnapshot,
    volume: volumeState(),
    weather: weatherState(),
    notifications: notificationsState(),
    ytmusic: { status: ctx.fake ? ctx.fake.ytmusic : ytmusicStatus() },
    spotify: spotifyState(),
    drawer: drawerState(),
    limits: limitsState(),
    timer: ctx.fake && ctx.fake.timer ? ctx.fake.timer : (ctx.timer ? ctx.timer.getState() : null), // timer:
    clipboard: ctx.fake && ctx.fake.clipboard ? ctx.fake.clipboard : clipboardState(), // clipboard:
    notes: ctx.fake && ctx.fake.notes ? ctx.fake.notes : notesState(), // notes:
    ask: ctx.fake && ctx.fake.ask ? ctx.fake.ask : askState(), // ask (Vortex2)
    replyWaiting: ctx.smokeReplyWaiting ? ctx.smokeReplyWaiting : ctx.fake && ctx.fake.replyWaiting ? ctx.fake.replyWaiting : safeCall(() => (ctx.server ? ctx.server.waitingReplies() : []), []), // reply (Vortex2)
    phone: ctx.fake && ctx.fake.phone ? ctx.fake.phone : phoneState(), // phone:
    launcher: ctx.fake && ctx.fake.launcher ? ctx.fake.launcher : launcherState(), // launcher:
    update: ctx.fake && ctx.fake.update ? ctx.fake.update : updateState(), // update:
    loginItem: ctx.loginItem || readLoginItem(), // startup: what Windows really does at sign-in
    // Extras (not required by the contract) so the renderer needs no file access:
    lang: currentLang(),
    locale: osLocale(),
    locales: ctx.i18n.dicts,
    shortcutError: ctx.shortcutError,
    // shot: both global shortcuts' registration errors, and the last screenshot error code
    shortcutErrors: { toggle: ctx.shortcutError, screenshot: ctx.screenshotShortcutError },
    shotError: ctx.shotError
  };
}

let broadcastTimer = null;

function sendStateNow() {
  if (broadcastTimer) {
    clearTimeout(broadcastTimer);
    broadcastTimer = null;
  }
  if (winAlive()) ctx.win.webContents.send('vortex:state', buildState());
}

function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    sendStateNow();
  }, BROADCAST_MS);
}

function sendCommand(name, extra) {
  if (winAlive()) ctx.win.webContents.send('vortex:command', { name, ...extra });
}

function updateTray() {
  if (ctx.tray) {
    try {
      ctx.tray.update();
    } catch (err) {
      console.warn('[vortex] tray update failed:', errMessage(err));
    }
  }
}

// ---------- Island visibility ----------

function showIsland() {
  if (!winAlive()) return;
  if (!ctx.win.isVisible()) ctx.win.showInactive();
  const was = ctx.visible;
  ctx.visible = true;
  updateTray();
  if (!was) sendStateNow();
}

function hideIsland() {
  if (!winAlive()) return;
  sendCommand('collapse');
  ctx.win.hide();
  ctx.visible = false;
  updateTray();
  sendStateNow();
}

function focusIsland() {
  if (!winAlive() || SMOKE) return;
  ctx.win.focus();
}

function expandIsland() {
  showIsland();
  sendCommand('expand');
  focusIsland();
}

function hasPendingPermission() {
  try {
    return Boolean(ctx.store && ctx.store.getState().pending.length);
  } catch {
    return false;
  }
}

function toggleIsland() {
  if (ctx.expanded && ctx.visible) {
    // A permission card opened itself without taking focus: the shortcut gives the island focus
    // (so the keyboard can answer) instead of closing it.
    if (hasPendingPermission() && winAlive() && !ctx.win.isFocused()) focusIsland();
    else sendCommand('collapse');
  } else {
    expandIsland();
  }
}

function openSettings() {
  showIsland();
  sendCommand('settings');
  focusIsland();
  refreshCodexTrust();
}

// ---------- Notifications ----------

function notifyFor(sig) {
  if (SMOKE || !sig || !NOTIFY_TYPES.has(sig.type)) return;
  const cfg = ctx.config.get();
  // An expanded island only counts as "seen" while it has focus: it may have opened itself for a
  // permission request while the user is away.
  if (!cfg.notifications) return;
  // focus: only permission requests still get a Windows toast.
  if (cfg.focusMode && sig.type !== 'permission') return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  if (!Notification.isSupported()) return;
  const agent = t(sig.agent === 'codex' ? 'agent.codex' : 'agent.claude');
  const project = sig.project || agent;
  let title;
  let body;
  if (sig.type === 'done') {
    title = t('notify.doneTitle', { agent });
    body = t('notify.doneBody', { project });
  } else if (sig.type === 'error') {
    title = t('notify.errorTitle', { agent });
    body = t('notify.errorBody', { project });
  } else {
    const pending = (buildState().pending || []).find((p) => p.sessionId === sig.sessionId);
    title = t('notify.permissionTitle', { agent });
    const tool = (pending && pending.tool) || sig.tool || agent;
    body = t('notify.permissionBody', { project, tool });
  }
  showToast(title, body);
}

function showToast(title, body) {
  try {
    const n = new Notification({ title, body, icon: ICON_PATH, silent: true });
    // Keep a reference so the click handler is not garbage-collected on Windows.
    ctx.notifications.add(n);
    if (ctx.notifications.size > 10) ctx.notifications.delete(ctx.notifications.values().next().value);
    const drop = () => ctx.notifications.delete(n);
    n.on('click', () => {
      drop();
      expandIsland();
    });
    n.on('close', drop);
    n.show();
  } catch (err) {
    console.warn('[vortex] notification failed:', errMessage(err));
  }
}

function onSignal(sig) {
  if (winAlive()) ctx.win.webContents.send('vortex:signal', sig);
  notifyFor(sig);
}

// Renderer-only signals (no Windows toast): {type:'notification', ...item} and {type:'volume', level, muted}.
function signalRenderer(sig) {
  if (winAlive()) ctx.win.webContents.send('vortex:signal', sig);
}

// ---------- v0.2 services: media, volume, PC notifications, weather, YouTube Music, Spotify ----------
// Each service module is optional: when it is missing or throws, its state reads as unavailable and
// the rest of Vortex keeps working. Services never run in smoke mode (fake data is used instead).

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function safeCall(fn, fallback) {
  try {
    const value = fn();
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function pickMethod(svc, names) {
  if (!svc) return null;
  for (const name of names) {
    if (typeof svc[name] === 'function') return svc[name].bind(svc);
  }
  return null;
}

// Calls the first method the service has. Errors are logged by label only (never with content).
async function callService(svc, names, args, label) {
  const fn = pickMethod(svc, names);
  if (!fn) return { error: 'unavailable' };
  try {
    const result = await fn(...(args || []));
    return result === undefined ? { ok: true } : result;
  } catch (err) {
    console.warn(`[vortex] ${label} failed:`, errMessage(err));
    return { error: 'failed' };
  }
}

function loadService(file, factoryNames, opts, events) {
  let mod;
  try {
    mod = require(`./${file}`);
  } catch (err) {
    console.warn(`[vortex] ${file} module unavailable:`, errMessage(err));
    return null;
  }
  const factory = factoryNames.map((n) => mod && mod[n]).find((f) => typeof f === 'function') ||
    (typeof mod === 'function' ? mod : null);
  if (!factory) {
    console.warn(`[vortex] ${file} module has no factory (${factoryNames.join(', ')})`);
    return null;
  }
  let svc;
  try {
    svc = factory(opts);
  } catch (err) {
    console.warn(`[vortex] ${file} could not be created:`, errMessage(err));
    return null;
  }
  if (!svc || typeof svc !== 'object') return null;
  if (typeof svc.on === 'function' && events) {
    for (const [name, fn] of Object.entries(events)) {
      try {
        svc.on(name, fn);
      } catch {
        // not an emitter for this event
      }
    }
  }
  return svc;
}

function startService(svc, label) {
  const fn = pickMethod(svc, ['start']);
  if (!fn) return;
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') {
      result.catch((err) => console.warn(`[vortex] ${label} start failed:`, errMessage(err)));
    }
  } catch (err) {
    console.warn(`[vortex] ${label} start failed:`, errMessage(err));
  }
}

function stopService(svc) {
  const fn = pickMethod(svc, ['stop', 'dispose', 'destroy']);
  if (!fn) return;
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // ignore: quitting
  }
}

const netFetch = (...args) => net.fetch(...args);

function openExternalSafe(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return Promise.resolve(false);
  }
  if (parsed.protocol !== 'https:') return Promise.resolve(false);
  return shell.openExternal(parsed.toString()).then(() => true, () => false);
}

function spotifyRedirectUri() {
  const port = serverPort();
  return port ? `http://127.0.0.1:${port}/spotify-callback` : null;
}

function serviceOptions(extra) {
  const userData = app.getPath('userData');
  return {
    userData,
    dataDir: userData,
    helpersDir: HELPERS_DIR,
    parentPid: process.pid,
    config: ctx.config,
    getConfig: () => ctx.config.get(),
    setConfig: (partial) => ctx.config.set(partial),
    safeStorage,
    fetch: netFetch,
    fetchImpl: netFetch,
    getLanguage: () => currentLang(),
    onChange: () => scheduleBroadcast(),
    ...extra
  };
}

// --- media (throttled to one state update per 500 ms; art goes out once per track) ---

function artFingerprint(dataUrl) {
  return `${dataUrl.length}:${dataUrl.slice(22, 86)}:${dataUrl.slice(-64)}`;
}

function sendArt(id, dataUrl) {
  if (typeof id !== 'string' || !id || id.length > 512) return;
  if (typeof dataUrl !== 'string' || dataUrl.length > 450 * 1024) return;
  if (!/^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(dataUrl)) return;
  const key = artFingerprint(dataUrl);
  if (ctx.artSent.get(id) === key) return;
  ctx.artSent.delete(id);
  ctx.artSent.set(id, key);
  if (ctx.artSent.size > 32) ctx.artSent.delete(ctx.artSent.keys().next().value);
  if (winAlive()) ctx.win.webContents.send('vortex:art', { id, dataUrl });
}

function withoutArt(session) {
  if (!isObj(session)) return null;
  const { artDataUrl, ...rest } = session;
  rest.hasArt = Boolean(rest.hasArt || (typeof artDataUrl === 'string' && artDataUrl.length > 0));
  return rest;
}

function normalizeMedia(raw) {
  const src = isObj(raw) ? raw : {};
  const sessions = Array.isArray(src.sessions) ? src.sessions.map(withoutArt).filter(Boolean) : [];
  let featured = null;
  if (isObj(src.featured)) {
    if (typeof src.featured.artDataUrl === 'string') sendArt(src.featured.id, src.featured.artDataUrl);
    featured = withoutArt(src.featured);
  }
  return { available: Boolean(src.available), featured, sessions };
}

function flushMedia() {
  if (ctx.mediaTimer) {
    clearTimeout(ctx.mediaTimer);
    ctx.mediaTimer = null;
  }
  ctx.mediaAt = Date.now();
  ctx.mediaSnapshot = normalizeMedia(safeCall(() => ctx.media && ctx.media.getState(), null));
  scheduleBroadcast();
}

function onMediaChange() {
  const wait = MEDIA_THROTTLE_MS - (Date.now() - ctx.mediaAt);
  if (wait <= 0) {
    flushMedia();
  } else if (!ctx.mediaTimer) {
    ctx.mediaTimer = setTimeout(flushMedia, wait);
  }
}

function onArtEvent(art) {
  if (isObj(art)) sendArt(art.id, art.dataUrl);
}

// --- volume ---

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function volumeState() {
  if (ctx.fake) return ctx.fake.volume;
  const raw = safeCall(() => ctx.audio && ctx.audio.getState(), null);
  const src = isObj(raw) ? raw : {};
  return {
    available: Boolean(src.available),
    level: clampInt(src.level, 0, 100, 0),
    muted: Boolean(src.muted),
    device: typeof src.device === 'string' ? src.device : null
  };
}

function onVolumeChange() {
  const v = volumeState();
  const prev = ctx.lastVolume;
  if (v.available) {
    ctx.lastVolume = { level: v.level, muted: v.muted };
    // The first reading is not a change; the OSD only shows for real changes.
    if (prev && (prev.level !== v.level || prev.muted !== v.muted)) {
      signalRenderer({ type: 'volume', level: v.level, muted: v.muted });
    }
  }
  scheduleBroadcast();
}

// --- PC notifications ---
// notifications.js applies pcNotifications / notificationContent / mutedApps / DND itself; main
// re-applies the visibility rules once more (defense in depth) and gates the peek signal.

function mutedSet(cfg) {
  return new Set(Array.isArray(cfg.mutedApps) ? cfg.mutedApps.filter((a) => typeof a === 'string') : []);
}

function presentNotification(item, cfg) {
  const out = { ...item };
  if (!cfg.notificationContent) {
    out.title = '';
    out.body = '';
    out.contentHidden = true;
  }
  return out;
}

function notificationsState() {
  if (ctx.fake) return ctx.fake.notifications;
  const cfg = ctx.config.get();
  const raw = ctx.pcNotify ? safeCall(() => ctx.pcNotify.getState(), null) : null;
  const src = isObj(raw) ? raw : {};
  const muted = mutedSet(cfg);
  const all = Array.isArray(src.items) ? src.items.filter(isObj) : [];
  const items = cfg.pcNotifications ? all.filter((n) => !muted.has(n.appId)).map((n) => presentNotification(n, cfg)) : [];
  const unread = items.some((n) => typeof n.read === 'boolean')
    ? items.filter((n) => n.read === false).length
    : Math.min(clampInt(src.unread, 0, 1e6, 0), items.length);
  return {
    available: Boolean(cfg.pcNotifications && ctx.pcNotify && src.available),
    access: typeof src.access === 'string' ? src.access : 'unknown',
    failed: Boolean(cfg.pcNotifications && ctx.pcNotify && src.failed === true),
    items,
    unread
  };
}

// A new PC notification: peek on the pill unless focus mode, muted, disabled or a permission card is up.
function onNotificationPeek(item) {
  scheduleBroadcast();
  if (!isObj(item)) return;
  const cfg = ctx.config.get();
  if (!cfg.pcNotifications || cfg.focusMode || mutedSet(cfg).has(item.appId)) return;
  const pending = safeCall(() => ctx.store.getState().pending, []);
  if (Array.isArray(pending) && pending.length) return;
  signalRenderer({ type: 'notification', ...presentNotification(item, cfg) });
}

// strip: every PC notification colours the closed pill's strip blue, also in focus mode and while a
// permission is pending (onNotificationPeek returns early in both cases, so the peek cannot be
// relied on). The renderer ignores the peek for the strip, so nothing is coloured twice.
function onNotificationArrive(item) {
  const cfg = ctx.config.get();
  if (!isObj(item) || !cfg.pcNotifications || mutedSet(cfg).has(item.appId)) return;
  signalRenderer({ type: 'strip', color: 'blue', source: 'pc-notification' });
}

function applyNotificationConfig() {
  if (!ctx.pcNotify) return;
  callService(ctx.pcNotify, ['applyConfig'], [], 'notifications config').then(() => scheduleBroadcast());
}

// --- weather ---

const WEATHER_STATUS = new Set(['ok', 'loading', 'no-location', 'error']);

function weatherState() {
  if (ctx.fake) return ctx.fake.weather;
  const raw = safeCall(() => ctx.weather && ctx.weather.getState(), null);
  const src = isObj(raw) ? raw : {};
  return {
    status: WEATHER_STATUS.has(src.status) ? src.status : ctx.weather ? 'loading' : 'error',
    updatedAt: Number.isFinite(src.updatedAt) ? src.updatedAt : null,
    stale: Boolean(src.stale),
    location: isObj(src.location) ? { name: src.location.name || '', country: src.location.country || '' } : null,
    current: isObj(src.current) ? src.current : null,
    daily: Array.isArray(src.daily) ? src.daily.filter(isObj) : []
  };
}

// --- YouTube Music ---

const YTM_STATUS = new Set(['connected', 'not-running', 'unauthorized', 'api-disabled', 'unknown']);

function normalizeYtmStatus(result) {
  if (typeof result === 'string') return result;
  if (!isObj(result)) return null;
  if (typeof result.status === 'string') return result.status;
  if (result.connected === true) return 'connected';
  if (typeof result.error === 'string') return result.error === 'failed' ? 'unknown' : result.error;
  return null;
}

function ytmusicStatus() {
  const getter = pickMethod(ctx.ytmusic, ['getStatus', 'getState']);
  const own = getter ? normalizeYtmStatus(safeCall(getter, null)) : null;
  const status = own || ctx.ytmStatus;
  return YTM_STATUS.has(status) ? status : 'unknown';
}

async function refreshYtm() {
  const fn = pickMethod(ctx.ytmusic, ['status']);
  if (!fn) return;
  try {
    const status = normalizeYtmStatus(await fn());
    if (status && status !== ctx.ytmStatus) {
      ctx.ytmStatus = status;
      scheduleBroadcast();
    }
  } catch {
    // keep the last known status
  }
}

function noteYtmResult(result) {
  const status = isObj(result) && typeof result.error === 'string' ? result.error : null;
  if (status && YTM_STATUS.has(status) && status !== ctx.ytmStatus) {
    ctx.ytmStatus = status;
    scheduleBroadcast();
  }
}

// --- Spotify ---

function spotifyState() {
  if (ctx.fake) return ctx.fake.spotify;
  const cfg = ctx.config.get();
  const raw = ctx.spotify && typeof ctx.spotify.getState === 'function' ? safeCall(() => ctx.spotify.getState(), null) : null;
  const src = isObj(raw) && typeof raw.then !== 'function' ? raw : {};
  const user = typeof src.user === 'string' || isObj(src.user) ? src.user : null;
  return {
    configured: typeof src.configured === 'boolean' ? src.configured : Boolean(cfg.spotifyClientId),
    connected: Boolean(src.connected),
    user,
    error: typeof src.error === 'string' ? src.error : null
  };
}

// --- search thumbnails ---
// The island's CSP only allows data: images, so YouTube Music / Spotify result thumbnails (https on
// their image CDNs) are fetched here and inlined. Only known image hosts, small images, short timeout.

const THUMB_HOSTS = /(^|\.)(ytimg\.com|googleusercontent\.com|ggpht\.com|scdn\.co|spotifycdn\.com)$/i;
const THUMB_MAX_BYTES = 200 * 1024;
const thumbCache = new Map(); // url -> { value: data URL or '', until: expiry ms }
const THUMB_RETRY_MS = 60 * 1000; // a timeout / network error / server error is only cached briefly

function rememberThumb(key, value, until) {
  thumbCache.delete(key);
  thumbCache.set(key, { value, until });
  if (thumbCache.size > 120) thumbCache.delete(thumbCache.keys().next().value);
}

async function thumbDataUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' || !THUMB_HOSTS.test(parsed.hostname)) return '';
  const key = parsed.toString();
  const hit = thumbCache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  let out = '';
  let transient = false;
  try {
    const res = await net.fetch(key, { signal: AbortSignal.timeout(3000) });
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (res.ok && /^image\/(jpeg|png|webp)$/.test(type)) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 0 && buf.length <= THUMB_MAX_BYTES) out = `data:${type};base64,${buf.toString('base64')}`;
    } else if (!res.ok && (res.status >= 500 || res.status === 429 || res.status === 408)) {
      transient = true;
    }
  } catch {
    out = '';
    transient = true; // offline, slow (timeout) or reset: try again on a later search
  }
  // Successes and permanent misses (wrong type, too big, 4xx) stay; transient misses expire.
  rememberThumb(key, out, transient ? Date.now() + THUMB_RETRY_MS : Infinity);
  return out;
}

async function inlineThumbs(result) {
  if (SMOKE) return result;
  const list = Array.isArray(result) ? result : isObj(result) && Array.isArray(result.items) ? result.items : null;
  if (!list) return result;
  const items = await Promise.all(list.slice(0, 10).map(async (r) => {
    if (!isObj(r)) return r;
    const src = typeof r.thumbnail === 'string' ? r.thumbnail : '';
    if (!src || src.startsWith('data:')) return r;
    return { ...r, thumbnail: await thumbDataUrl(src) };
  }));
  return Array.isArray(result) ? items : { ...result, items };
}

// Called by the hook server for GET /spotify-callback; spotify.js answers with its own page.
async function onSpotifyCallback(reqUrl) {
  const fn = pickMethod(ctx.spotify, ['handleCallback']);
  if (!fn) return { error: 'unavailable' };
  try {
    return await fn(reqUrl);
  } finally {
    scheduleBroadcast();
  }
}

// --- lifecycle ---

function startServices() {
  if (SMOKE) return;
  ctx.media = loadService('media', ['createMedia', 'createMediaService'],
    serviceOptions({ onChange: onMediaChange, onArt: onArtEvent }), { change: onMediaChange, art: onArtEvent });
  startService(ctx.media, 'media');
  flushMedia();

  ctx.audio = loadService('audio', ['createAudio', 'createAudioService'],
    serviceOptions({ onChange: onVolumeChange }), { change: onVolumeChange });
  startService(ctx.audio, 'audio');

  ctx.pcNotify = loadService('notifications', ['createNotifications', 'createNotificationService'],
    serviceOptions(), { change: () => scheduleBroadcast(), peek: onNotificationPeek, arrive: onNotificationArrive });
  startService(ctx.pcNotify, 'notifications'); // does nothing while pcNotifications is off

  ctx.weather = loadService('weather', ['createWeather', 'createWeatherService'],
    serviceOptions(), { change: () => scheduleBroadcast() });
  startService(ctx.weather, 'weather');

  ctx.ytmusic = loadService('ytmusic', ['createYtMusic', 'createYTMusic', 'createYtmusic', 'createYouTubeMusic'],
    serviceOptions({ openExternal: openExternalSafe }), { change: () => scheduleBroadcast() });
  startService(ctx.ytmusic, 'ytmusic');
  if (ctx.ytmusic) {
    // Read-only status check (never triggers Pear's allow dialog), so the Music tab stays current.
    refreshYtm();
    ctx.timers.push(setInterval(refreshYtm, YTM_POLL_MS));
  }

  ctx.spotify = loadService('spotify', ['createSpotify', 'createSpotifyService'],
    serviceOptions({ getRedirectUri: spotifyRedirectUri, getPort: serverPort, openExternal: openExternalSafe }),
    { change: () => scheduleBroadcast() });
  startService(ctx.spotify, 'spotify');
  if (spotifyState().connected) {
    // Fills in the profile name (and notices a revoked login) without opening anything.
    callService(ctx.spotify, ['refreshProfile'], [], 'spotify profile').then(() => scheduleBroadcast());
  }
  watchPower();
  scheduleBroadcast();
}

// Lock screen / sleep: notify.ps1 stops polling (each poll costs CPU), weather refreshes on wake.
function watchPower() {
  if (ctx.powerWatched || !electron.powerMonitor) return;
  ctx.powerWatched = true;
  const pm = electron.powerMonitor;
  const power = { locked: false, suspended: false };
  const applyPause = () => {
    // clipboard: no clipboard reads while the screen is locked or the PC sleeps.
    const poller = ctx.clipboardPoller;
    if (poller && !SMOKE) safeCall(() => (power.locked || power.suspended ? poller.stop() : poller.start()), null);
    const svc = ctx.pcNotify;
    if (!svc) return;
    const name = power.locked || power.suspended ? 'pause' : 'resume';
    if (typeof svc[name] === 'function') safeCall(() => svc[name](), null);
  };
  const wakeWeather = () => {
    if (ctx.weather) callService(ctx.weather, ['wake', 'refresh'], [], 'weather wake').then(() => scheduleBroadcast());
  };
  const on = (event, fn) => {
    try { pm.on(event, fn); } catch { /* event not supported on this platform */ }
  };
  on('lock-screen', () => { power.locked = true; applyPause(); });
  // timer: a countdown that ended under a closed lid fires once on wake (timers stall during sleep).
  const checkTimer = () => {
    if (ctx.timer) safeCall(() => ctx.timer.check(), false);
  };
  const wakeUpdater = () => {
    if (ctx.updater) safeCall(() => ctx.updater.wake(), null); // update: checks when the last one is 6 h old
  };
  on('unlock-screen', () => { power.locked = false; applyPause(); wakeWeather(); checkTimer(); wakeUpdater(); });
  on('suspend', () => { power.suspended = true; applyPause(); });
  on('resume', () => { power.suspended = false; applyPause(); wakeWeather(); checkTimer(); wakeUpdater(); });
}

function stopServices() {
  if (ctx.mediaTimer) {
    clearTimeout(ctx.mediaTimer);
    ctx.mediaTimer = null;
  }
  for (const key of ['media', 'audio', 'pcNotify', 'weather', 'ytmusic', 'spotify']) {
    const svc = ctx[key];
    ctx[key] = null;
    if (svc) stopService(svc);
  }
}

// ---------- Store + hook server ----------

function createPipeline(historyFile) {
  const { createSessionStore } = require('./sessions');
  const { createHookServer } = require('./hook-server');
  const store = createSessionStore({ historyFile });
  store.on('change', () => {
    if (store === ctx.store) scheduleBroadcast();
  });
  store.on('signal', (sig) => {
    if (store === ctx.store) onSignal(sig);
  });
  // The daily summary: sessions that got a prompt and the time spent working or waiting.
  store.on('prompt', (data) => {
    if (store === ctx.store && ctx.summary) ctx.summary.onEvent('prompt', data);
  });
  store.on('status', (data) => {
    if (store === ctx.store && ctx.summary) ctx.summary.onEvent('status', data);
  });
  const server = createHookServer({
    store,
    getConfig: () => ctx.config.get(),
    onReplyChange: () => scheduleBroadcast(), // reply (Vortex2)
    onSpotifyCallback,
    onStatusline: (body, raw) => {
      if (store === ctx.store) onStatusline(body, raw);
    },
    onHookEvent: (event) => {
      // limits: a finished Codex turn has changed Codex's usage; read it again soon.
      if (store === ctx.store && event && event.agent === 'codex' && ctx.codexPoller) {
        ctx.codexPoller.onHookEvent(event.hook_event_name);
      }
    },
    onDecision: (agent, behavior) => {
      if (store === ctx.store && ctx.summary) ctx.summary.onDecision(agent, behavior);
    },
    onDecisionNeeded: () => {
      if (store !== ctx.store) return;
      // Show Allow/Deny without stealing keyboard focus from the user's app. 'auto' lets the
      // renderer collapse again once the request is gone if the user never touched the panel.
      showIsland();
      sendCommand('expand', { auto: true });
    }
  });
  return { store, server };
}

async function startServer() {
  const cfg = ctx.config.get();
  try {
    const port = await ctx.server.start(cfg.port);
    ctx.serverError = null;
    if (port !== cfg.port) {
      ctx.config.set({ port });
      if (cfg.hooksInstalled && !SMOKE) {
        try {
          await withSettingsFile(() => ctx.installer.install({ settingsPath: claudeSettingsPath(), port, token: cfg.token }));
          ctx.hookError = null;
        } catch (err) {
          ctx.hookError = `Could not update Claude Code hooks for port ${port}: ${errMessage(err)}`;
        }
      }
      if (cfg.statuslineTapInstalled && !SMOKE) await healStatusline();
      if (cfg.codexHooksInstalled && !SMOKE) writeCodexCurlConfig(port);
    }
  } catch (err) {
    ctx.serverError = `Hook server failed to start: ${errMessage(err)}`;
    console.error('[vortex]', ctx.serverError);
  }
}

function serverPort() {
  return (ctx.server && ctx.server.port) || null;
}

async function refreshConnection(extraError = null, codexExtraError = null) {
  const cfg = ctx.config.get();
  const port = serverPort() || cfg.port;
  const next = { installed: false, upToDate: false, port, error: extraError || ctx.serverError || ctx.hookError || null };
  next.codex = codexConnection(port, codexExtraError);
  next.statusline = statuslineConnection(port);
  try {
    const st = await ctx.installer.status({ settingsPath: claudeSettingsPath(), port, token: cfg.token });
    next.installed = Boolean(st && st.installed);
    next.upToDate = Boolean(st && st.upToDate);
    if (st && st.error) next.error = next.error || errMessage(st.error);
  } catch (err) {
    next.error = next.error || errMessage(err);
  }
  ctx.connection = next;
  if (ctx.usage) ctx.usage.setClaudeTap(next.statusline.installed);
  updateTray();
  scheduleBroadcast();
  return { ...next };
}

// ---------- Codex hooks ----------

function codexConnection(port, extraError) {
  const cfg = ctx.config.get();
  const out = { installed: false, upToDate: false, trust: ctx.codexTrust, error: extraError || ctx.codexError || null };
  if (!ctx.codexInstaller) return out;
  try {
    const st = ctx.codexInstaller.status({
      hooksPath: codexHooksPath(), curlConfigPath: codexCurlConfigPath(), port, token: cfg.token
    });
    out.installed = Boolean(st.installed);
    out.upToDate = Boolean(st.upToDate);
    if (st.error) out.error = out.error || st.error;
  } catch (err) {
    out.error = out.error || errMessage(err);
  }
  return out;
}

function writeCodexCurlConfig(port) {
  try {
    ctx.codexInstaller.writeCurlConfig({ curlConfigPath: codexCurlConfigPath(), port, token: ctx.config.get().token });
    ctx.codexError = null;
  } catch (err) {
    ctx.codexError = `Could not update the Codex hook connection: ${errMessage(err)}`;
  }
}

// Asks Codex (hooks/list, no model call) whether the user trusted Vortex's hooks. Only after a
// connect or when Settings opens, at most once a minute; never in smoke runs.
function refreshCodexTrust({ force = false } = {}) {
  if (SMOKE || !ctx.codexInstaller) return Promise.resolve(ctx.codexTrust);
  if (ctx.codexTrustBusy) return ctx.codexTrustBusy;
  if (!ctx.config.get().codexHooksInstalled && !(ctx.connection.codex && ctx.connection.codex.installed)) {
    return Promise.resolve(ctx.codexTrust);
  }
  if (!force && Date.now() - ctx.codexTrustAt < 60 * 1000) return Promise.resolve(ctx.codexTrust);
  ctx.codexTrustAt = Date.now();
  const rpc = require('./codex-rpc');
  ctx.codexTrustBusy = rpc.codexHookTrust({ hooksPath: codexHooksPath() })
    .catch(() => 'unknown')
    .then((trust) => {
      ctx.codexTrust = trust;
      ctx.codexTrustBusy = null;
      if (ctx.connection.codex) ctx.connection = { ...ctx.connection, codex: { ...ctx.connection.codex, trust } };
      scheduleBroadcast();
      return trust;
    });
  return ctx.codexTrustBusy;
}

async function connectCodex() {
  try {
    const port = serverPort();
    if (!port) throw new Error(ctx.serverError || 'Hook server is not running.');
    ctx.codexInstaller.install({
      hooksPath: codexHooksPath(), curlConfigPath: codexCurlConfigPath(), port, token: ctx.config.get().token
    });
    ctx.config.set({ codexHooksInstalled: true });
    ctx.codexError = null;
    const result = await refreshConnection();
    refreshCodexTrust({ force: true });
    if (ctx.codexPoller) ctx.codexPoller.resume(); // Codex may have been installed since the last check
    return result;
  } catch (err) {
    const error = errMessage(err);
    await refreshConnection(null, error);
    return { error };
  }
}

async function disconnectCodex() {
  try {
    ctx.codexInstaller.uninstall({ hooksPath: codexHooksPath(), curlConfigPath: codexCurlConfigPath() });
    ctx.config.set({ codexHooksInstalled: false });
    ctx.codexError = null;
    ctx.codexTrust = 'unknown';
    return await refreshConnection();
  } catch (err) {
    const error = errMessage(err);
    await refreshConnection(null, error);
    return { error };
  }
}

// On startup: the curl config always gets the current port and token (no trust prompt). The hook
// definitions themselves are rewritten only when they differ for another reason, and never when
// that would move someone else's hook group (Codex would ask to trust that one again).
async function healCodex() {
  const cfg = ctx.config.get();
  if (SMOKE || !serverPort() || !ctx.codexInstaller) return;
  const codex = ctx.connection.codex || {};
  const ours = cfg.codexHooksInstalled || (!process.env.VORTEX_DEV_DIR && codex.installed);
  if (!ours || !codex.installed) return;
  writeCodexCurlConfig(serverPort());
  const opts = { hooksPath: codexHooksPath(), curlConfigPath: codexCurlConfigPath(), port: serverPort(), token: cfg.token };
  try {
    const st = ctx.codexInstaller.status(opts);
    if (st.installed && !st.upToDate && !st.error && !ctx.codexInstaller.hasForeignAfterOurs(opts)) {
      ctx.codexInstaller.install(opts);
    }
    if (!cfg.codexHooksInstalled) ctx.config.set({ codexHooksInstalled: true });
  } catch (err) {
    ctx.codexError = `Could not update Codex hooks: ${errMessage(err)}`;
  }
  await refreshConnection();
}

async function connectClaude() {
  try {
    const port = serverPort();
    if (!port) throw new Error(ctx.serverError || 'Hook server is not running.');
    await withSettingsFile(() => ctx.installer.install({ settingsPath: claudeSettingsPath(), port, token: ctx.config.get().token }));
    ctx.config.set({ hooksInstalled: true });
    ctx.hookError = null;
    return await refreshConnection();
  } catch (err) {
    const error = errMessage(err);
    await refreshConnection(error);
    return { error };
  }
}

async function disconnectClaude() {
  try {
    await withSettingsFile(() => ctx.installer.uninstall({ settingsPath: claudeSettingsPath() }));
    ctx.config.set({ hooksInstalled: false });
    ctx.hookError = null;
    return await refreshConnection();
  } catch (err) {
    const error = errMessage(err);
    await refreshConnection(error);
    return { error };
  }
}

// On startup: repair Vortex hooks that point at an old port/token. Hooks that exist although
// config says "not installed" mean config.json was lost (new token), so every hook would get 401;
// they are Vortex's own entries, so they are repaired too. A dev data dir never takes them over.
async function healHooks() {
  const cfg = ctx.config.get();
  if (SMOKE || !serverPort()) return;
  const ours = cfg.hooksInstalled || (!process.env.VORTEX_DEV_DIR && ctx.connection.installed);
  if (!ours || !ctx.connection.installed || ctx.connection.upToDate) return;
  try {
    await withSettingsFile(() => ctx.installer.install({ settingsPath: claudeSettingsPath(), port: serverPort(), token: cfg.token }));
    if (!cfg.hooksInstalled) ctx.config.set({ hooksInstalled: true });
    ctx.hookError = null;
    await refreshConnection();
  } catch (err) {
    ctx.hookError = `Could not update Claude Code hooks: ${errMessage(err)}`;
    await refreshConnection();
  }
}

// ---------- Limits: status-line tap, usage store, warnings, Codex poller ----------

// Claude Code's settings.json is edited by two installers (hooks and the status-line tap); their
// read-modify-write runs must never overlap.
function withSettingsFile(fn) {
  const run = ctx.settingsQueue.then(() => fn());
  ctx.settingsQueue = run.catch(() => {});
  return run;
}

function statuslineNode() {
  const { findNode } = require('./statusline-installer');
  return findNode({ execPath: process.execPath });
}

function statuslineConnection(port) {
  const out = { installed: false, upToDate: false, hadOriginal: false, error: ctx.statuslineError || null };
  try {
    const st = require('./statusline-installer').status({
      settingsPath: claudeSettingsPath(), port, token: ctx.config.get().token, nodePath: ctx.statuslineNodePath || undefined
    });
    out.installed = Boolean(st.installed);
    out.upToDate = Boolean(st.upToDate);
    out.hadOriginal = Boolean(st.hadOriginal);
    if (st.error) out.error = out.error || st.error;
  } catch (err) {
    out.error = out.error || errMessage(err);
  }
  return out;
}

function installStatusline({ allowNew = false } = {}) {
  const installer = require('./statusline-installer');
  const node = statuslineNode();
  ctx.statuslineNodePath = node.nodePath;
  return withSettingsFile(() => installer.install({
    settingsPath: claudeSettingsPath(),
    port: serverPort(),
    token: ctx.config.get().token,
    nodePath: node.nodePath,
    nodeIsElectron: node.nodeIsElectron,
    allowNew
  }));
}

// -> the refreshed connection plus {statuslineState}, or {error}. 'refused-no-statusline' asks the
// renderer to confirm adding a new status line (allowNew).
async function connectStatusline(allowNew = false) {
  try {
    if (!serverPort()) throw new Error(ctx.serverError || 'Hook server is not running.');
    const result = await installStatusline({ allowNew: allowNew === true });
    const ok = result.state === 'installed' || result.state === 'already-installed';
    if (ok) ctx.config.set({ statuslineTapInstalled: true });
    ctx.statuslineError = null;
    const connection = await refreshConnection();
    return { ...connection, statuslineState: result.state };
  } catch (err) {
    ctx.statuslineError = `Could not connect Claude limits: ${errMessage(err)}`;
    await refreshConnection();
    return { error: ctx.statuslineError };
  }
}

async function disconnectStatusline() {
  try {
    const installer = require('./statusline-installer');
    const result = await withSettingsFile(() => installer.uninstall({ settingsPath: claudeSettingsPath() }));
    ctx.config.set({ statuslineTapInstalled: false });
    ctx.statuslineError = null;
    const connection = await refreshConnection();
    return { ...connection, statuslineState: result.state };
  } catch (err) {
    ctx.statuslineError = `Could not disconnect Claude limits: ${errMessage(err)}`;
    await refreshConnection();
    return { error: ctx.statuslineError };
  }
}

// On startup (and after a port change): a tap that points at an old port, token, Node path or tap
// version is rewritten in place. A dev data dir never takes over the real install.
async function healStatusline() {
  const cfg = ctx.config.get();
  if (SMOKE || !serverPort()) return;
  ctx.statuslineNodePath = statuslineNode().nodePath;
  const st = statuslineConnection(serverPort());
  const ours = cfg.statuslineTapInstalled || (!process.env.VORTEX_DEV_DIR && st.installed);
  if (!ours || !st.installed || st.upToDate) return;
  try {
    await installStatusline();
    if (!cfg.statuslineTapInstalled) ctx.config.set({ statuslineTapInstalled: true });
    ctx.statuslineError = null;
  } catch (err) {
    ctx.statuslineError = `Could not update the Claude limits status line: ${errMessage(err)}`;
  }
  await refreshConnection();
}

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// One status-line payload from the tap (Claude Code sends one every few seconds per session).
function onStatusline(body, raw) {
  if (!isObj(body) || !ctx.usage) return;
  const now = Date.now();
  const sid = typeof body.session_id === 'string' ? body.session_id.slice(0, 200) : '';
  const hash = require('node:crypto').createHash('sha1').update(String(raw)).digest('hex');
  const seen = ctx.statuslineSeen.get(sid);
  if (seen && seen.hash === hash && now - seen.at < STATUSLINE_DEDUPE_MS) return;
  ctx.statuslineSeen.delete(sid);
  ctx.statuslineSeen.set(sid, { hash, at: now });
  while (ctx.statuslineSeen.size > 32) ctx.statuslineSeen.delete(ctx.statuslineSeen.keys().next().value);

  const usageChanged = ctx.usage.ingestClaude(body, now);
  if (sid) {
    const cw = isObj(body.context_window) ? body.context_window : {};
    const cost = isObj(body.cost) ? body.cost : {};
    ctx.store.setExtras(sid, {
      contextPct: finiteOrNull(cw.used_percentage),
      costUsd: finiteOrNull(cost.total_cost_usd),
      durationMs: finiteOrNull(cost.total_duration_ms)
    });
  }
  runLimits();
  if (usageChanged) scheduleBroadcast();
}

// The clock the limits are judged by (smoke scenes use a fixed one).
function limitsNow() {
  return ctx.fake && Number.isFinite(ctx.fake.now) ? ctx.fake.now : Date.now();
}

function currentUsage() {
  if (ctx.fake && ctx.fake.usage) return ctx.fake.usage;
  return ctx.usage ? ctx.usage.get() : require('./usage').emptyUsage();
}

function limitsState() {
  const U = require('./usage');
  const cfg = ctx.config.get();
  const now = limitsNow();
  const usage = currentUsage();
  return {
    usage,
    peak: U.peak(usage, now),
    sleep: U.sleepState(usage, { sleepAt: cfg.lumoSleepAt, now }),
    thresholds: Array.isArray(cfg.limitThresholds) ? cfg.limitThresholds.slice() : [60, 80, 90],
    sleepAt: cfg.lumoSleepAt,
    stale: { claude: U.isStale(usage.claude, now), codex: U.isStale(usage.codex, now) },
    today: todayState(),
    ...paceState(usage, now)
  };
}

// pace: the estimate and the 7-day chart of each agent's primary window (weekly, else N-day,
// else 5-hour) from the usage history. Smoke scenes hand in their own samples (ctx.fake.history)
// and never touch the real store.
function paceState(usage, now) {
  const P = require('../shared/pace');
  const { windowKey } = require('./limit-alerts');
  const pace = { claude: null, codex: null };
  const chart = { claude: null, codex: null };
  for (const agent of ['claude', 'codex']) {
    const w = P.primaryWindow(usage[agent]);
    if (!w) continue;
    const key = windowKey(agent, w);
    let samples = [];
    if (ctx.fake) samples = ctx.fake.history && Array.isArray(ctx.fake.history[key]) ? ctx.fake.history[key] : [];
    else if (ctx.history) samples = ctx.history.series(agent, w.kind, w.windowMins);
    pace[agent] = P.estimatePace(samples, w, now);
    chart[agent] = samples.length ? P.dailyUsage(samples, now) : null;
  }
  return { pace, chart };
}

// pace: the part of the pace that is worth a broadcast on its own (runsOutAt to the hour).
function paceKey(pace) {
  return ['claude', 'codex'].map((agent) => {
    const p = pace && pace[agent];
    if (!p) return [agent, null];
    return [agent, p.verdict, p.sparePct, p.runsOutAt == null ? null : Math.round(p.runsOutAt / 3600000)];
  });
}

// ---------- Daily summary ----------

const EMPTY_AGENT_DAY = Object.freeze({ sessions: 0, allowed: 0, denied: 0, activeMs: 0 });

// Smoke scenes show fixed numbers (ctx.fake.today, else an empty day) so screenshots never depend
// on how long the run took; the real summary still counts in the background.
function todayState() {
  if (ctx.fake) return ctx.fake.today || { claude: { ...EMPTY_AGENT_DAY }, codex: { ...EMPTY_AGENT_DAY } };
  if (!ctx.summary) return { claude: { ...EMPTY_AGENT_DAY }, codex: { ...EMPTY_AGENT_DAY } };
  return safeCall(() => ctx.summary.today(), { claude: { ...EMPTY_AGENT_DAY }, codex: { ...EMPTY_AGENT_DAY } });
}

function startSummary() {
  const { createDailySummary } = require('./daily-summary');
  // Smoke: memory only; the file is never read or written.
  const file = SMOKE ? null : path.join(app.getPath('userData'), 'daily-summary.json');
  ctx.summary = createDailySummary({ file, onChange: scheduleBroadcast });
  scheduleMidnight();
}

// A new local day is a new key: broadcast just after midnight so the Today card starts at zero.
function scheduleMidnight() {
  if (ctx.midnightTimer) clearTimeout(ctx.midnightTimer);
  const { nextLocalMidnight } = require('./daily-summary');
  const now = Date.now();
  const ms = Math.min(Math.max(1000, nextLocalMidnight(now) - now + 500), MAX_WAKE_TIMER_MS);
  ctx.midnightTimer = setTimeout(() => {
    ctx.midnightTimer = null;
    if (ctx.summary) safeCall(() => ctx.summary.tick(), false);
    scheduleBroadcast();
    scheduleMidnight();
  }, ms);
  if (ctx.midnightTimer.unref) ctx.midnightTimer.unref();
}

// What can change by the clock alone (a window resetting, data going stale, Lumo waking).
function limitsKey() {
  const s = limitsState();
  return JSON.stringify([s.peak, s.sleep, s.stale, paceKey(s.pace)]);
}

function windowLabel(kind, windowMins) {
  if (kind === 'fiveHour') return t('limits.window.fiveHour');
  if (kind === 'weekly') return t('limits.window.weekly');
  if (kind === 'spend') return t('limits.window.spend');
  return t('limits.window.days', { n: Math.max(1, Math.round((Number(windowMins) || 1440) / 1440)) });
}

// "16:40" within a day, "Wed 16:40" / "Çar 16:40" within six days, else "22 Nov 14:32": the same
// text the Limits page shows.
function resetTimeText(resetsAt) {
  return require('../shared/limits-format').clockText(resetsAt, Date.now(), currentLang());
}

// A warning the engine decided to deliver: the renderer plays its sound and draws the attention
// ring; Windows gets a toast when notifications are on.
function onLimitAlert(alert) {
  signalRenderer({
    type: 'limit', level: alert.level, agent: alert.agent, kind: alert.kind, windowMins: alert.windowMins,
    usedPct: alert.usedPct, resetsAt: alert.resetsAt
  });
  if (SMOKE) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || !Notification.isSupported()) return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  const agent = t(alert.agent === 'codex' ? 'agent.codex' : 'agent.claude');
  const windowName = windowLabel(alert.kind, alert.windowMins);
  const title = t('notify.limitTitle', { agent, pct: Math.round(alert.usedPct) });
  const body = alert.resetsAt ? t('notify.limitBody', { window: windowName, time: resetTimeText(alert.resetsAt) }) : windowName;
  showToast(title, body);
}

// renew: "2 days" / "1 day" / "1 hour" for a reminder step id.
function renewLeftText(left) {
  if (left === 'd1') return t('dur.dayOne');
  if (left === 'h1') return t('dur.hourOne');
  return t('dur.days', { n: left === 'd3' ? 3 : 2 });
}

// renew: a renewal reminder the engine decided to deliver: the renderer plays its sound and shows
// the card; Windows gets a toast when notifications are on.
function onRenewAlert(alert) {
  signalRenderer({
    type: 'renew', agent: alert.agent, kind: alert.windowKind, windowMins: alert.windowMins,
    usedPct: alert.usedPct, resetsAt: alert.resetsAt, left: alert.left
  });
  if (SMOKE) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || !Notification.isSupported()) return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  const agent = t(alert.agent === 'codex' ? 'agent.codex' : 'agent.claude');
  const title = t('notify.renewTitle', { window: windowLabel(alert.windowKind, alert.windowMins), time: renewLeftText(alert.left) });
  const body = t('notify.renewBody', { agent, pct: Math.max(0, 100 - Math.round(alert.usedPct)) });
  showToast(title, body);
}

// celebrate: a window renewed since the previous run. The renderer wakes Lumo, plays the cheer and
// shows the card; Windows gets a toast when notifications are on (never in smoke, never over a
// focused open island, never in focus mode).
function onRenewed(r) {
  signalRenderer({ type: 'renewed', agent: r.agent, kind: r.kind, windowMins: r.windowMins, usedPct: r.usedPct, resetsAt: r.resetsAt });
  if (SMOKE) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || !Notification.isSupported() || cfg.focusMode === true) return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  const agent = t(r.agent === 'codex' ? 'agent.codex' : 'agent.claude');
  showToast(t('notify.renewedTitle', { window: windowLabel(r.kind, r.windowMins) }), t('notify.renewedBody', { agent, pct: Math.round(r.usedPct) }));
}

// Runs the warning engine on the real usage, saves its state, delivers what passes the gate,
// re-arms Lumo's wake timer and broadcasts when the clock alone changed something.
function runLimits() {
  if (!ctx.usage) return;
  const { evaluate, shouldDeliver } = require('./limit-alerts');
  const { evaluateRenew } = require('./limit-renew');
  const cfg = ctx.config.get();
  const now = Date.now();
  const usage = ctx.usage.get();
  // history: a sample on every change and at least hourly (this runs on each ingest and the minute tick).
  if (ctx.history) {
    try {
      ctx.history.record(usage, now);
    } catch (err) {
      console.warn('[vortex] usage history failed:', errMessage(err));
    }
  }
  let result;
  let renew;
  try {
    result = evaluate(usage, ctx.alertState, { thresholds: cfg.limitThresholds, now });
    // renew: the reminders run on the threshold pass's state, so one save covers both.
    renew = evaluateRenew(usage, result.state, { days: cfg.limitRenewDays, hourAlert: cfg.limitRenewHourAlert === true, now });
  } catch (err) {
    console.warn('[vortex] limit check failed:', errMessage(err));
    return;
  }
  // celebrate: compare with the previous run's usage on the result state (reminders included).
  let renewed = [];
  try {
    const r = require('./limit-renew').detectRenewals(ctx.lastUsage, usage, renew.state, now);
    renew.state = r.state;
    renewed = r.renewed;
  } catch (err) {
    console.warn('[vortex] renewal check failed:', errMessage(err));
  }
  ctx.lastUsage = usage;
  if (JSON.stringify(renew.state) !== JSON.stringify(ctx.alertState)) {
    ctx.alertState = renew.state;
    if (ctx.alertSaver) ctx.alertSaver.schedule();
  }
  for (const alert of result.alerts) {
    if (shouldDeliver(alert, cfg)) onLimitAlert(alert);
  }
  for (const alert of renew.alerts) {
    if (shouldDeliver(alert, cfg)) onRenewAlert(alert);
  }
  for (const r of renewed) onRenewed(r);
  scheduleWake(usage, cfg, now);
  const key = limitsKey();
  if (key !== ctx.limitsKey) {
    ctx.limitsKey = key;
    scheduleBroadcast();
  }
}

// Lumo wakes 1 s after the latest reset of the windows that put it to sleep (the minute tick is
// the backup; long waits are re-armed in steps).
function scheduleWake(usage, cfg, now) {
  if (ctx.wakeTimer) clearTimeout(ctx.wakeTimer);
  ctx.wakeTimer = null;
  const sleep = require('./usage').sleepState(usage, { sleepAt: cfg.lumoSleepAt, now });
  if (!sleep.sleeping || sleep.wakeAt == null) return;
  const ms = Math.min(Math.max(0, sleep.wakeAt + 1000 - now), MAX_WAKE_TIMER_MS);
  ctx.wakeTimer = setTimeout(() => {
    ctx.wakeTimer = null;
    runLimits();
    scheduleBroadcast();
  }, ms);
  if (ctx.wakeTimer.unref) ctx.wakeTimer.unref();
}

function startLimits() {
  const { createUsageStore } = require('./usage');
  const { normalizeState, emptyState } = require('./limit-alerts');
  const { readJsonObject, createDebouncedSaver } = require('./json-store');
  const dir = app.getPath('userData');
  // Smoke: memory only; the files are never read or written.
  const usageFile = SMOKE ? null : path.join(dir, 'usage.json');
  const alertsFile = SMOKE ? null : path.join(dir, 'limit-alerts.json');
  ctx.usage = createUsageStore({ file: usageFile });
  ctx.alertState = alertsFile ? normalizeState(readJsonObject(alertsFile)) : emptyState();
  ctx.alertSaver = createDebouncedSaver({ file: alertsFile, delayMs: 2000, getData: () => ctx.alertState });
  // history: the samples behind the pace estimate and the 7-day chart (memory only in smoke).
  const { createUsageHistory } = require('./usage-history');
  ctx.history = createUsageHistory({ file: SMOKE ? null : path.join(dir, 'usage-history.json'), onChange: scheduleBroadcast });
  ctx.usage.setCodexEnabled(ctx.config.get().codexUsage);
}

function startCodexUsage() {
  if (SMOKE || ctx.codexPoller) return;
  const { createCodexPoller, readCodexLimits } = require('./codex-usage');
  ctx.codexPoller = createCodexPoller({
    read: () => readCodexLimits(),
    onResult: (result) => {
      if (!ctx.usage) return;
      if (ctx.usage.ingestCodex(result, Date.now())) scheduleBroadcast();
      runLimits();
    }
  });
  if (ctx.config.get().codexUsage) ctx.codexPoller.start();
}

function applyCodexUsage(on) {
  if (ctx.usage) ctx.usage.setCodexEnabled(on);
  if (!ctx.codexPoller) return;
  if (on) ctx.codexPoller.start();
  else ctx.codexPoller.stop();
}

// The Limits page opened or Refresh was pressed: read Codex again (main throttles to once a
// minute) and hand back the current limits.
async function usageRefresh() {
  if (ctx.codexPoller && ctx.config.get().codexUsage) {
    try {
      await ctx.codexPoller.refresh();
    } catch {
      // the poller never rejects; this is only a guard
    }
  }
  runLimits();
  return limitsState();
}

// ---------- launch: usage summary on every start ----------

const LAUNCH_WAIT_MS = 15000; // show the card no later than this after start, data or not

// Waits for the first fresh window from the usage store (or 15 s), then shows the card once.
function startLaunchSummary() {
  ctx.launchDone = false;
  const fire = () => {
    if (ctx.launchDone || ctx.quitting) return;
    ctx.launchDone = true;
    if (ctx.launchTimer) clearTimeout(ctx.launchTimer);
    ctx.launchTimer = null;
    try {
      showLaunchSummary();
    } catch (err) {
      console.warn('[vortex] launch summary failed:', errMessage(err));
    }
  };
  if (ctx.usage) {
    ctx.usage.on('change', (usage) => {
      if (ctx.launchDone) return;
      if (require('./usage').peak(usage, limitsNow())) fire();
    });
  }
  ctx.launchTimer = setTimeout(fire, LAUNCH_WAIT_MS);
  if (ctx.launchTimer.unref) ctx.launchTimer.unref();
  // The store may already hold a fresh window from the last run.
  if (ctx.usage && require('./usage').peak(currentUsage(), limitsNow())) fire();
}

// Sends the summary card to the island and, when notifications are on, a toast with the same line.
function showLaunchSummary() {
  const cfg = ctx.config.get();
  if (cfg.launchSummary === false) return null;
  const { buildLaunchSignal } = require('./launch-summary');
  const now = limitsNow();
  const sig = buildLaunchSignal(currentUsage(), now);
  if (!sig) return null;
  signalRenderer(sig);
  if (SMOKE) return sig;
  if (!cfg.notifications || !Notification.isSupported() || cfg.focusMode === true) return sig;
  showToast(t('notify.launchTitle'), launchLine(sig, now));
  return sig;
}

// "5-hour 12% · weekly 41% · renews Friday" with main's translator (the renderer prints its own copy).
function launchLine(sig, now) {
  return require('./launch-summary').launchLine(t, sig, currentLang(), now == null ? limitsNow() : now);
}

// ---------- Settings ----------

const isBool = (v) => typeof v === 'boolean';
const SETTABLE = {
  language: (v) => v === null || v === 'en' || v === 'tr',
  sound: isBool,
  notifications: isBool,
  answerPermissions: isBool,
  // Claude Code gives up on our PermissionRequest hook after 130 s, so waiting longer is useless.
  permissionWaitSeconds: (v) => Number.isInteger(v) && v >= 5 && v <= 125,
  launchAtLogin: isBool,
  shortcut: (v) => typeof v === 'string' && v.length <= 64,
  // shot: the screenshot key ('' = off), the same validator as the toggle shortcut
  screenshotShortcut: (v) => typeof v === 'string' && v.length <= 64,
  // v0.2
  weatherCity: (v) => v === null || validCity(v),
  weatherAutoLocation: isBool,
  pcNotifications: isBool,
  notificationContent: isBool,
  // focus: one switch for focus mode; doNotDisturb is kept one more release as an alias for it.
  focusMode: isBool,
  doNotDisturb: isBool,
  mutedApps: (v) => Array.isArray(v) && v.length <= 200 && v.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 512),
  // Spotify Client IDs are 32 hex characters; '' clears it.
  spotifyClientId: (v) => typeof v === 'string' && /^[A-Za-z0-9]{0,64}$/.test(v.trim()),
  // v0.4
  effects: isBool,
  alwaysAnimate: isBool,
  // v0.5: open-panel size ('classic' | 'large'), checked by config.js
  islandSize: (v) => require('./config').isIslandSize(v),
  uiScale: (v) => require('./config').isUiScale(v),
  // v0.5: what the idle pill shows next to the clock (a date format or 'weather'), checked by config.js
  pillDate: (v) => require('./config').isPillDate(v),
  // limits: warnings on/off, the three thresholds (5..100, ascending), Lumo's sleep threshold, and
  // the Codex limits poller
  limitAlerts: isBool,
  limitThresholds: (v) => require('./config').isLimitThresholds(v),
  lumoSleepAt: (v) => require('./config').isLumoSleepAt(v),
  // renew: days before the weekly renewal (1..3 unique) and the 5-hour "renews in 1 hour" reminder
  limitRenewDays: (v) => require('./limit-renew').isLimitRenewDays(v),
  limitRenewHourAlert: isBool,
  codexUsage: isBool,
  // launch: the usage card on every start
  launchSummary: isBool,
  // theme: 'vivid', 'formal' or 'calm', and the Vivid accent, both checked by config.js
  theme: (v) => require('./config').isTheme(v),
  themeAccent: (v) => require('./config').isThemeAccent(v),
  // looks (Vortex2): the Limits page style ('gauge' | 'bars'), checked by config.js
  limitStyle: (v) => require('./config').isLimitStyle(v),
  homeStyle: (v) => require('./config').isHomeStyle(v),
  // ask (Vortex2): the Ask tab's model ('default' | 'fable' | 'opus' | 'sonnet' | 'haiku')
  askModel: (v) => require('./config').isAskModel(v),
  // lux (Vortex2): Classic's light on / off
  lux: isBool,
  // timer: focus mode follows the focus timer
  timerFocus: isBool,
  // clipboard: the Pause toggle on the Clipboard tab, and when unpinned items are cleared
  clipboardPaused: isBool,
  clipboardAutoClear: (v) => require('./config').isClipboardAutoClear(v),
  // tabs: the dock tabs the user hid (config.js drops Home, unknown ids and duplicates)
  hiddenTabs: (v) => require('./config').isHiddenTabs(v),
  // phone: the remembered LAN address (main checks it against the PC's own addresses before use)
  phoneAdapter: (v) => v === null || (typeof v === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(v)),
  // battery: Settings › General › Show battery
  batteryIndicator: isBool,
  // update: Settings › About › Check for updates automatically
  autoUpdateCheck: isBool,
  // tour (Vortex2): the first-run welcome tour was finished or skipped
  tourDone: isBool
};

function validCity(v) {
  if (!isObj(v)) return false;
  const lat = Number(v.latitude);
  const lon = Number(v.longitude);
  return typeof v.name === 'string' && v.name.trim().length > 0 && v.name.length <= 120 &&
    (v.country == null || (typeof v.country === 'string' && v.country.length <= 120)) &&
    Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180;
}

// Stores only the fields Vortex uses, in a fixed shape.
const NORMALIZE = {
  weatherCity: (v) => (v === null ? null : {
    name: v.name.trim(),
    country: typeof v.country === 'string' ? v.country : '',
    latitude: Number(v.latitude),
    longitude: Number(v.longitude)
  }),
  mutedApps: (v) => [...new Set(v)],
  limitThresholds: (v) => v.slice(),
  // renew: stored descending ([3, 1])
  limitRenewDays: (v) => require('./limit-renew').normalizeRenewDays(v),
  spotifyClientId: (v) => v.trim()
};

// startup: the options that identify Vortex's Run entry. A dev run (npm start, Batu's install) is
// Electron's own exe with the project folder as its argument; the packaged app is its own exe.
function loginItemOptions() {
  return app.isPackaged ? {} : { path: process.execPath, args: [path.resolve(app.getAppPath())] };
}

// startup: the real state, read back from Windows (cached; refreshed at start, after a change and
// whenever the island opens).
// Linux: ~/.config/autostart/vortex.desktop (autostart-linux.js). Packaged as an AppImage the entry
// points at the AppImage file itself ($APPIMAGE), since the mounted path changes every run.
function linuxAutostart() {
  const exe = process.env.APPIMAGE || process.execPath;
  const args = app.isPackaged ? [] : [path.resolve(app.getAppPath())];
  return require('./autostart-linux').createAutostart({ command: [exe, '--ozone-platform=x11', ...args] });
}

function readLoginItem() {
  if (SMOKE) {
    ctx.loginItem = { supported: true, on: ctx.config.get().launchAtLogin === true, blocked: false, error: ctx.loginItemError || null };
    return ctx.loginItem;
  }
  if (process.platform === 'linux') {
    ctx.loginItem = { supported: true, on: linuxAutostart().read().on, blocked: false, error: ctx.loginItemError || null };
    return ctx.loginItem;
  }
  try {
    const s = app.getLoginItemSettings(loginItemOptions());
    const on = s.openAtLogin === true;
    // executableWillLaunchAtLogin is false when the Run entry exists but Windows has it disabled.
    ctx.loginItem = { supported: true, on, blocked: on && s.executableWillLaunchAtLogin === false, error: ctx.loginItemError || null };
  } catch (err) {
    console.warn('[vortex] could not read launch-at-login:', errMessage(err));
    ctx.loginItem = { supported: false, on: false, blocked: false, error: null };
  }
  return ctx.loginItem;
}

function applyLoginItem(on) {
  // startup: smoke never writes the registry, but the cached state must follow the config
  if (SMOKE) { readLoginItem(); return; }
  const want = Boolean(on);
  try {
    // startup: the same path/args as readLoginItem, or Windows compares another entry; enabled: true
    // because this runs only for an explicit toggle or to re-create a missing entry (see start()).
    if (process.platform === 'linux') linuxAutostart().set(want);
    else app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: want, enabled: true });
    ctx.loginItemError = null;
  } catch (err) {
    console.warn('[vortex] could not change launch-at-login:', errMessage(err));
    ctx.loginItemError = 'failed';
  }
  const now = readLoginItem();
  if (now.supported && now.on !== want) {
    ctx.loginItemError = 'failed';
    now.error = 'failed';
  }
}

// shot: the two global shortcuts, the island toggle and the screenshot key. These are the only
// globalShortcut.register calls. An empty value registers nothing; a screenshot key that names the
// same key as the toggle (Ctrl+Alt+V == Control+Alt+V) is refused as 'taken' before registering.
const SHORTCUTS = [
  { key: 'shortcut', registered: 'shortcut', errorField: 'shortcutError', action: () => toggleIsland() },
  { key: 'screenshotShortcut', registered: 'shotShortcut', errorField: 'screenshotShortcutError', action: () => takeScreenshot('key') }
];

function registerShortcuts() {
  for (const entry of SHORTCUTS) {
    if (ctx[entry.registered]) {
      try {
        globalShortcut.unregister(ctx[entry.registered]);
      } catch {
        // ignore
      }
      ctx[entry.registered] = null;
    }
    ctx[entry.errorField] = null;
  }
  const cfg = ctx.config.get();
  for (const entry of SHORTCUTS) {
    const accel = cfg[entry.key];
    if (!accel || typeof accel !== 'string') continue;
    if (entry.key === 'screenshotShortcut' && cfg.shortcut && Accel.sameAccel(accel, cfg.shortcut)) {
      ctx[entry.errorField] = 'taken';
      if (!SMOKE) console.warn(`[vortex] screenshot key ${accel} is the island shortcut`);
      continue;
    }
    if (SMOKE) continue; // smoke never registers a global key (the 'taken' check above still runs)
    try {
      if (globalShortcut.register(accel, entry.action)) {
        ctx[entry.registered] = accel;
      } else {
        ctx[entry.errorField] = 'taken';
        console.warn(`[vortex] shortcut ${accel} is already used by another app`);
      }
    } catch (err) {
      ctx[entry.errorField] = 'invalid';
      console.warn(`[vortex] invalid shortcut ${accel}: ${errMessage(err)}`);
    }
  }
}

// Old setting names that now set another key.
const ALIASES = { doNotDisturb: 'focusMode' };

// opts.fromTimer: the focus timer itself turns focus mode on or off (§3.4); any other change of
// focusMode is the user's own, and then the timer leaves focus mode alone at its end.
function setSettings(partial, opts) {
  const patch = {};
  if (partial && typeof partial === 'object') {
    for (const [key, value] of Object.entries(partial)) {
      if (Object.prototype.hasOwnProperty.call(SETTABLE, key) && SETTABLE[key](value)) {
        const name = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
        if (name !== key && Object.hasOwn(partial, name)) continue; // the real key wins
        patch[name] = NORMALIZE[key] ? NORMALIZE[key](value) : value;
      }
    }
  }
  if (Object.keys(patch).length) {
    ctx.config.set(patch);
    // timer: a manual focus toggle (either way) cancels the timer's restore.
    if ('focusMode' in patch && !(opts && opts.fromTimer === true) && ctx.timer) ctx.timer.setFocusRestore(null);
    if ('launchAtLogin' in patch) applyLoginItem(patch.launchAtLogin);
    // update: turning the automatic check back on checks now when the last check is 6 h old
    if (patch.autoUpdateCheck === true && ctx.updater) {
      const last = ctx.updater.getState().lastCheckAt;
      if (last === null || Date.now() - last >= UPDATE_INTERVAL_MS) ctx.updater.check({ manual: false }).then(() => scheduleBroadcast(), () => {});
    }
    if ('shortcut' in patch || 'screenshotShortcut' in patch) registerShortcuts(); // shot: both keys
    if ('language' in patch || 'focusMode' in patch) updateTray();
    if (('weatherCity' in patch || 'weatherAutoLocation' in patch) && ctx.weather) {
      callService(ctx.weather, ['applyConfig', 'refresh'], [], 'weather config').then(() => scheduleBroadcast());
    }
    if (['pcNotifications', 'notificationContent', 'focusMode', 'mutedApps'].some((k) => k in patch)) {
      applyNotificationConfig();
    }
    if ('codexUsage' in patch) applyCodexUsage(patch.codexUsage);
    if ('uiScale' in patch) applyUiScale();
    if ('alwaysAnimate' in patch) applyMotion();
    // A changed threshold may already be crossed: that fires on this evaluation, by design.
    if (['limitThresholds', 'lumoSleepAt', 'limitAlerts', 'limitRenewDays', 'limitRenewHourAlert'].some((k) => k in patch)) runLimits();
    scheduleBroadcast();
  }
  return publicSettings();
}

// ---------- IPC ----------

function fromIsland(event) {
  return winAlive() && event.sender === ctx.win.webContents;
}

function registerIpc() {
  ipcMain.on('vortex:ready', (event) => {
    if (!fromIsland(event)) return;
    sendStateNow();
    resendArt();
    ctx.readyResolve();
    // tour (Vortex2): the first start opens the island once so the welcome tour is seen.
    if (!SMOKE && !ctx.tourShown && ctx.config && ctx.config.get().tourDone !== true) {
      ctx.tourShown = true;
      setTimeout(() => { showIsland(); sendCommand('expand'); }, 1200);
    }
  });
  ipcMain.on('vortex:interactive', (event, on) => {
    if (!fromIsland(event)) return;
    if (process.platform === 'linux') return; // the window shape does the click-through (applyLinuxShape)
    if (on) ctx.win.setIgnoreMouseEvents(false);
    else ctx.win.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('vortex:hit-rects', (event, rects) => {
    if (!fromIsland(event) || !Array.isArray(rects)) return;
    if (process.platform !== 'linux') return;
    ctx.hitRects = rects.slice(0, 4).filter((r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite));
    applyLinuxShape();
  });
  ipcMain.on('vortex:expanded', (event, on) => {
    if (!fromIsland(event)) return;
    ctx.expanded = Boolean(on);
    // startup: a cheap registry read, so a change made in Task Manager while Vortex runs shows
    if (ctx.expanded) readLoginItem();
    // Until Codex reports the hooks as trusted, opening the island re-checks (rate-limited).
    if (ctx.expanded && !['trusted', 'managed'].includes(ctx.codexTrust)) refreshCodexTrust();
    watchDrawer(ctx.expanded);
    // launcher: re-check the entries when the island opens (off the main thread)
    if (ctx.expanded && ctx.launcher) ctx.launcher.refreshAsync().then((changed) => changed && scheduleBroadcast(), () => {});
    scheduleBroadcast();
  });
  // reply (Vortex2): text typed in the island for a session whose Stop hook waits for it.
  handleIsland('vortex:reply', (sessionId, text) => {
    if (typeof sessionId !== 'string' || typeof text !== 'string' || !text.trim() || text.length > 8000 || !ctx.server) return INVALID;
    return { ok: Boolean(ctx.server.reply(sessionId, text)) };
  });
  ipcMain.handle('vortex:decide', (event, id, behavior) => {
    if (!fromIsland(event) || typeof id !== 'string') return false;
    if (behavior !== 'allow' && behavior !== 'deny') return false;
    try {
      return Boolean(ctx.server.decide(id, behavior));
    } catch (err) {
      console.warn('[vortex] decide failed:', errMessage(err));
      return false;
    }
  });
  ipcMain.handle('vortex:set-settings', (event, partial) => {
    if (!fromIsland(event)) return publicSettings();
    return setSettings(partial);
  });
  ipcMain.handle('vortex:connect', (event) => (fromIsland(event) ? connectClaude() : { error: 'denied' }));
  ipcMain.handle('vortex:disconnect', (event) => (fromIsland(event) ? disconnectClaude() : { error: 'denied' }));
  registerIpcV2();
  registerIpcDrawer();
  registerIpcLauncher();
  registerIpcUpdate();
  handleIsland('vortex:codex-connect', () => connectCodex());
  handleIsland('vortex:codex-disconnect', () => disconnectCodex());
  // limits
  handleIsland('vortex:statusline-connect', (allowNew) => connectStatusline(allowNew === true));
  handleIsland('vortex:statusline-disconnect', () => disconnectStatusline());
  handleIsland('vortex:usage-refresh', () => usageRefresh());
  registerIpcTimer();
  registerIpcClipboard();
  registerIpcNotes();
  registerIpcAsk(); // ask (Vortex2)
  registerIpcScreenshot();
  registerIpcPhone();
}

// ---------- timer: the focus timer ----------

function registerIpcTimer() {
  handleIsland('vortex:timer-start', (ms) => {
    if (!Number.isInteger(ms) || ms < 5000 || ms > MAX_MS) return INVALID;
    if (!ctx.timer) return { error: 'unavailable' };
    if (ctx.timer.getState().status !== 'running') {
      onTimerStart();
      ctx.timer.start(ms);
    }
    return afterChange(ctx.timer.getState());
  });
  handleIsland('vortex:timer-pause', () => {
    if (!ctx.timer) return { error: 'unavailable' };
    ctx.timer.pause();
    return afterChange(ctx.timer.getState());
  });
  handleIsland('vortex:timer-resume', () => {
    if (!ctx.timer) return { error: 'unavailable' };
    ctx.timer.resume();
    return afterChange(ctx.timer.getState());
  });
  handleIsland('vortex:timer-reset', () => {
    if (!ctx.timer) return { error: 'unavailable' };
    ctx.timer.reset();
    restoreTimerFocus();
    return afterChange(ctx.timer.getState());
  });
  handleIsland('vortex:timer-ack', () => {
    if (!ctx.timer) return { error: 'unavailable' };
    ctx.timer.ack();
    return afterChange(ctx.timer.getState());
  });
}

// timer: "Turn on focus mode while the timer runs": main turns it on and remembers to turn it off
// again at the end (focusRestore false); when focus mode was already on there is nothing to restore.
function onTimerStart() {
  const cfg = ctx.config.get();
  if (cfg.timerFocus === true && cfg.focusMode !== true) {
    setSettings({ focusMode: true }, { fromTimer: true });
    ctx.timer.setFocusRestore(false);
  } else {
    ctx.timer.setFocusRestore(null);
  }
}

// timer: undo the timer's own focus mode (never one the user switched by hand meanwhile).
function restoreTimerFocus() {
  if (!ctx.timer) return;
  if (ctx.timer.getState().focusRestore === false && ctx.config.get().focusMode === true) {
    setSettings({ focusMode: false }, { fromTimer: true });
  }
  ctx.timer.setFocusRestore(null);
}

// timer: the end. It always gets through, focus mode or not (like a permission request): the
// renderer rings the alarm and main shows a Windows toast. A late end (it passed while Vortex was
// closed or asleep) is quiet in the renderer, and gets a toast only when it is at most 10 minutes old.
const TIMER_LATE_TOAST_MS = 10 * 60 * 1000;
function onTimerFinish({ durationMs, late, toast = true } = {}) {
  const finishedAt = ctx.timer ? ctx.timer.getState().finishedAt : null;
  const sig = { type: 'timer', phase: 'finished', durationMs, late: late === true, finishedAt };
  // At start the end may fire before the island page is listening: wait for its ready signal.
  ctx.ready.then(() => signalRenderer(sig));
  restoreTimerFocus();
  if (SMOKE || !toast) return;
  if (late === true && !(Number.isFinite(finishedAt) && Date.now() - finishedAt <= TIMER_LATE_TOAST_MS)) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || !Notification.isSupported()) return;
  showToast(t('notify.timerTitle'), t('notify.timerBody', { duration: durationText(durationMs) }));
}

// ---------- clipboard: the clipboard history ----------

const CLIP_ID = /^[0-9a-f]{12}$/;
const EMPTY_READ = Object.freeze({ text: null, image: null, sensitive: false });

// clipboard: one look at the system clipboard for the poller. Nothing is logged; a copy flagged by a
// password manager or a Windows credential field reads as sensitive and is never recorded. Images
// get a cheap key (size + a 64 px bitmap); the full PNG and the thumbnail are encoded only on demand.
function readClipboard() {
  try {
    const formats = clipboard.availableFormats(); // cheap; no read when nothing is there
    if (!formats.length) return EMPTY_READ;
    if (SENSITIVE_FORMATS.some((f) => formats.includes(f) || clipboard.has(f))) return { text: null, image: null, sensitive: true };
    let text = clipboard.readText();
    if (!text && formats.some((f) => f.startsWith('text/html'))) text = htmlToText(clipboard.readHTML());
    if (text && text.trim()) return { text, image: null, sensitive: false };
    if (!formats.some((f) => f.startsWith('image/'))) return EMPTY_READ;
    const img = clipboard.readImage();
    if (img.isEmpty()) return EMPTY_READ;
    const { width, height } = img.getSize();
    const key = sha1(`${width}x${height}`, img.resize({ width: 64 }).toBitmap());
    return {
      text: null,
      sensitive: false,
      image: {
        key,
        pixels: width * height,
        bytes: width * height * 4,
        png: () => img.toPNG(),
        thumb: () => clipboardThumbOf(img)
      }
    };
  } catch {
    return EMPTY_READ; // another app holds the clipboard open
  }
}

// clipboard: the 32 px tall JPEG data URL kept with an image item (null when it would be too big).
function clipboardThumbOf(img) {
  try {
    const data = img.resize({ height: 32 }).toJPEG(70);
    const url = 'data:image/jpeg;base64,' + data.toString('base64');
    return url.length <= THUMB_MAX_CHARS ? url : null;
  } catch {
    return null;
  }
}

function clipboardState() {
  if (!ctx.clipboardHistory) return { available: false, paused: false, items: [] };
  return safeCall(() => ctx.clipboardHistory.getState(), { available: false, paused: false, items: [] });
}

function startClipboard() {
  try {
    ctx.clipboardHistory = createClipboardHistory({
      dir: SMOKE ? null : app.getPath('userData'),
      getConfig: () => ctx.config.get(),
      onChange: scheduleBroadcast
    });
    ctx.clipboardPoller = createClipboardPoller({
      read: readClipboard,
      history: ctx.clipboardHistory,
      isPaused: () => ctx.config.get().clipboardPaused === true
    });
    // smoke shows fake rows instead and never reads the real clipboard
    if (!SMOKE) ctx.clipboardPoller.start();
    ctx.timers.push(setInterval(() => {
      if (ctx.clipboardHistory) safeCall(() => ctx.clipboardHistory.autoClear(Date.now()), false);
    }, LIMITS_TICK_MS));
  } catch (err) {
    console.warn('[vortex] clipboard history unavailable:', errMessage(err));
  }
}

function registerIpcClipboard() {
  const valid = (id) => typeof id === 'string' && CLIP_ID.test(id);
  handleIsland('vortex:clipboard-copy', (id) => {
    if (!valid(id) || !ctx.clipboardHistory) return INVALID;
    const item = ctx.clipboardHistory.get(id);
    if (!item) return INVALID;
    if (item.kind === 'text') {
      if (typeof item.text !== 'string') return INVALID;
      ctx.clipboardHistory.markOwnWrite(item.hash);
      clipboard.writeText(item.text);
    } else {
      if (!Buffer.isBuffer(item.png) || !item.png.length) return { error: 'missing' };
      const image = nativeImage.createFromBuffer(item.png);
      if (image.isEmpty()) return { error: 'missing' };
      ctx.clipboardHistory.markOwnWrite(item.hash);
      clipboard.writeImage(image);
    }
    return { ok: true };
  });
  handleIsland('vortex:clipboard-remove', (id) => {
    if (!valid(id) || !ctx.clipboardHistory) return INVALID;
    return afterChange({ ok: ctx.clipboardHistory.remove(id) });
  });
  handleIsland('vortex:clipboard-pin', (id, on) => {
    if (!valid(id) || typeof on !== 'boolean' || !ctx.clipboardHistory) return INVALID;
    return afterChange({ ok: ctx.clipboardHistory.pin(id, on) });
  });
  handleIsland('vortex:clipboard-clear', () => {
    if (!ctx.clipboardHistory) return { error: 'unavailable' };
    ctx.clipboardHistory.clear({ keepPinned: true });
    return afterChange({ ok: true });
  });
  handleIsland('vortex:clipboard-thumb', (id) => {
    if (!valid(id)) return INVALID;
    // smoke: the fake rows get a small generated picture
    if (ctx.fake && ctx.fake.clipboard) {
      const known = Array.isArray(ctx.fake.clipboard.items) && ctx.fake.clipboard.items.some((x) => x && x.id === id);
      return { thumb: known ? smokeClipThumb(id) : null };
    }
    if (!ctx.clipboardHistory) return { thumb: null };
    return { thumb: ctx.clipboardHistory.thumb(id) };
  });
}

// ---------- ask (Vortex2): quick question and window question ----------

function askState() {
  const base = ctx.ask ? safeCall(() => ctx.ask.state(), { busy: null, history: [] }) : { busy: null, history: [] };
  return Object.assign({}, base, { image: ctx.askImage ? { at: ctx.askImage.at } : null });
}

function startAsk() {
  ctx.ask = createAsk({ onChange: scheduleBroadcast });
}

// Takes a screenshot of the monitor under the pointer with KDE spectacle (-m). On Wayland
// spectacle's "window under cursor" mode waits for a click, so the whole monitor is taken and the
// drop point is passed to Claude, which looks at the window under it.
function captureMonitor(file) {
  return new Promise((resolve) => {
    const { execFile } = require('node:child_process');
    execFile('spectacle', ['-b', '-n', '-m', '-o', file], { timeout: 15000 }, (err) => {
      resolve(!err && fs.existsSync(file) ? 'ok' : (err && err.code === 'ENOENT' ? 'missing' : 'failed'));
    });
  });
}

// The drop point in the screenshot's pixels (spectacle saves physical pixels).
function dropPointInShot(file, point) {
  try {
    const size = nativeImage.createFromPath(file).getSize();
    const display = screen.getDisplayNearestPoint(point);
    const b = display.bounds;
    const sx = size.width / b.width;
    const sy = size.height / b.height;
    const x = Math.round((point.x - b.x) * sx);
    const y = Math.round((point.y - b.y) * sy);
    if (x < 0 || y < 0 || x > size.width || y > size.height) return null;
    return { x, y, width: size.width, height: size.height };
  } catch {
    return null;
  }
}

function registerIpcAsk() {
  handleIsland('vortex:ask', async (question, useImage) => {
    if (typeof question !== 'string' || question.length > ASK_MAX_PROMPT || !ctx.ask) return INVALID;
    if (!question.trim() && !(useImage === true && ctx.askImage)) return INVALID;
    const shot = useImage === true && ctx.askImage ? ctx.askImage : null;
    if (shot) ctx.askImage = null;
    const model = ctx.config ? ctx.config.get().askModel : 'default';
    const res = await ctx.ask.ask(question, { lang: currentLang() === 'tr' ? 'tr' : 'en', image: shot ? shot.file : null, point: shot ? shot.point : null, model });
    scheduleBroadcast();
    return res;
  });
  handleIsland('vortex:ask-cancel', () => ({ ok: Boolean(ctx.ask && ctx.ask.cancel()) }));
  handleIsland('vortex:ask-clear', () => {
    if (ctx.ask) ctx.ask.clear();
    return { ok: true };
  });
  handleIsland('vortex:ask-drop-image', () => {
    ctx.askImage = null;
    scheduleBroadcast();
    return { ok: true };
  });
  // Lumo was dragged out of the island and released over another window.
  handleIsland('vortex:ask-window', async (x, y) => {
    if (!ctx.ask || !winAlive() || !Number.isFinite(x) || !Number.isFinite(y)) return INVALID;
    if (SMOKE) {
      ctx.askImage = { file: '/smoke/shot.png', at: Date.now() };
      scheduleBroadcast();
      return { ok: true };
    }
    const dir = ctx.ask.makeShotDir();
    const file = path.join(dir, 'pencere.png');
    const opacity = ctx.win.getOpacity();
    ctx.win.setOpacity(0);
    await new Promise((r) => setTimeout(r, 180));
    let result = 'failed';
    try {
      result = await captureMonitor(file);
    } finally {
      if (winAlive()) ctx.win.setOpacity(opacity || 1);
    }
    if (result !== 'ok') return { error: result };
    ctx.askImage = { file, at: Date.now(), point: dropPointInShot(file, { x: Math.round(x), y: Math.round(y) }) };
    scheduleBroadcast();
    return { ok: true };
  });
}

// ---------- notes: quick notes ----------

function notesState() {
  if (!ctx.notes) return { items: [] };
  return safeCall(() => ctx.notes.getState(), { items: [] });
}

function startNotes() {
  try {
    ctx.notes = createNotes({ dir: SMOKE ? null : app.getPath('userData'), onChange: scheduleBroadcast });
  } catch (err) {
    console.warn('[vortex] notes unavailable:', errMessage(err));
  }
}

// notes: ids are hex (DRAWER_ID), texts at most NOTES_MAX_TEXT characters, a checkbox line 0..999 and
// its "rendered as" updatedAt a finite integer. Each call answers the changed note, { ok } for a
// restore, or { error } ('stale': the note changed since the page drew it).
function registerIpcNotes() {
  const validId = (id) => typeof id === 'string' && DRAWER_ID.test(id);
  const validText = (s) => typeof s === 'string' && s.length > 0 && s.length <= NOTES_MAX_TEXT;
  const result = (item) => afterChange(item || { error: 'invalid' });
  handleIsland('vortex:notes-add', (text) => {
    if (!validText(text) || !ctx.notes) return INVALID;
    return result(ctx.notes.add(text));
  });
  handleIsland('vortex:notes-update', (id, text) => {
    if (!validId(id) || !validText(text) || !ctx.notes) return INVALID;
    return result(ctx.notes.update(id, text));
  });
  handleIsland('vortex:notes-remove', (id) => {
    if (!validId(id) || !ctx.notes) return INVALID;
    return result(ctx.notes.remove(id));
  });
  handleIsland('vortex:notes-restore', (item) => {
    if (!isObj(item) || !validId(item.id) || !validText(item.text) || !ctx.notes) return INVALID;
    if (ctx.notes.get(item.id)) return INVALID; // an id that exists is never overwritten
    // notes.js sanitises the extras (pinned, times) and refuses an id that is not 12 hex.
    const restored = ctx.notes.add(item.text, { id: item.id, pinned: item.pinned, createdAt: item.createdAt, updatedAt: item.updatedAt });
    return restored ? afterChange({ ok: true }) : INVALID;
  });
  handleIsland('vortex:notes-pin', (id, on) => {
    if (!validId(id) || typeof on !== 'boolean' || !ctx.notes) return INVALID;
    return result(ctx.notes.pin(id, on));
  });
  handleIsland('vortex:notes-toggle', (id, line, expectedUpdatedAt) => {
    if (!validId(id) || !Number.isInteger(line) || line < 0 || line > 999 || !Number.isInteger(expectedUpdatedAt) || !ctx.notes) return INVALID;
    const out = ctx.notes.toggleLine(id, line, expectedUpdatedAt);
    if (out && out.error) return out;
    return result(out);
  });
}

// ---------- shot: screenshot ----------

function startScreenshot() {
  try {
    ctx.shot = createScreenshotService({
      picturesDir: SMOKE ? path.join(app.getPath('userData'), 'pictures') : app.getPath('pictures'),
      capture: SMOKE ? smokeShotCapture : (process.platform === 'linux' ? createLinuxCapture() : createCapture({ screen, desktopCapturer })),
      onSaved: onScreenshotSaved
    });
  } catch (err) {
    console.warn('[vortex] screenshot unavailable:', errMessage(err));
  }
}

// shot: the key or the Drawer's camera button. The island hides itself (opacity 0) so it is not in
// the picture; a second press while a capture runs is ignored. Resolves to { file, name } or { error }.
async function takeScreenshot(trigger) {
  if (!ctx.shot) return { error: 'unavailable' };
  if (ctx.shotBusy) return { error: 'busy' };
  ctx.shotBusy = true;
  let result;
  try {
    if (winAlive() && ctx.visible) {
      ctx.win.setOpacity(0);
      await delay(120);
    }
    result = await ctx.shot.take();
  } catch (err) {
    result = { error: 'capture-failed' };
    console.warn(`[vortex] screenshot (${trigger}) threw:`, errMessage(err));
  } finally {
    // Back to full opacity even when the island was hidden meanwhile: a hidden window stays hidden,
    // and showing it later must not bring back an invisible one.
    if (winAlive()) ctx.win.setOpacity(1);
    ctx.shotBusy = false;
  }
  if (!result || !result.file) {
    ctx.shotError = (result && result.error) || 'capture-failed';
    console.warn(`[vortex] screenshot (${trigger}) failed: ${ctx.shotError}`);
    signalRenderer({ type: 'strip', color: 'red', source: 'screenshot' });
    scheduleBroadcast();
    return { error: ctx.shotError };
  }
  return { file: result.file, name: result.name };
}

// shot: the saved PNG goes into the clipboard history first (flagged as a screenshot), then onto the
// system clipboard (marked as Vortex's own write so the poller does not record it a second time),
// then into the Drawer. Smoke never writes the real system clipboard.
function onScreenshotSaved({ file, name, png }) {
  ctx.shotError = null;
  let img = null;
  try {
    img = nativeImage.createFromBuffer(png);
    if (img.isEmpty()) img = null;
  } catch {
    img = null;
  }
  if (ctx.clipboardHistory) {
    safeCall(() => ctx.clipboardHistory.addImage(png, { thumb: img ? clipboardThumbOf(img) : null, source: 'screenshot' }), null);
  }
  if (img && !SMOKE) {
    try {
      if (ctx.clipboardHistory) {
        // The poller hashes what it reads back: the saved bytes, or the same pixels encoded again.
        ctx.clipboardHistory.markOwnWrite(hashImage(png));
        ctx.clipboardHistory.markOwnWrite(hashImage(img.toPNG()));
      }
      clipboard.writeImage(img);
    } catch (err) {
      console.warn('[vortex] screenshot clipboard write failed:', errMessage(err));
    }
  }
  if (ctx.drawer) safeCall(() => ctx.drawer.add([file]), null);
  signalRenderer({ type: 'screenshot', name, file });
  scheduleBroadcast();
}

function registerIpcScreenshot() {
  handleIsland('vortex:screenshot', async () => {
    const r = await takeScreenshot('button');
    return r && r.file ? { ok: true, name: r.name } : { error: (r && r.error) || 'capture-failed' };
  });
}

// ---------- phone: file share with a phone on the same network ----------
// The server binds one LAN IPv4 only, on a random port, under a random 128-bit token path. It runs
// while the phone panel is open (a logical state: the island collapsing on blur does not close it)
// and stops on Stop / the header chip, after 10 minutes without activity, when its address goes
// away, or on quit. The URL and the token are never logged; log lines name the port and reason only.

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const PHONE_ADAPTERS_MS = 30 * 1000;
const PHONE_WATCH_MS = 30 * 1000;

function startPhone() {
  try {
    ctx.phone = createPhoneServer({
      getFiles: () => (ctx.drawer ? ctx.drawer.list() : []),
      downloadsDir: SMOKE ? path.join(app.getPath('userData'), 'downloads', 'Vortex2') : path.join(app.getPath('downloads'), 'Vortex2'),
      onUpload: onPhoneUpload,
      onProgress: onPhoneProgress,
      onStop: onPhoneStop,
      onEvict: onPhoneBatchEnd
    });
  } catch (err) {
    console.warn('[vortex] phone share unavailable:', errMessage(err));
  }
}

// The PC's Wi-Fi / Ethernet IPv4 addresses, read at most every 30 s (force: now).
function phoneAdapters(force) {
  const now = Date.now();
  if (force || !ctx.phoneAdapterCache || now - ctx.phoneAdapterCache.at > PHONE_ADAPTERS_MS) {
    ctx.phoneAdapterCache = { at: now, list: safeCall(() => lanAddresses(), []) };
  }
  return ctx.phoneAdapterCache.list;
}

function phoneState() {
  const remembered = ctx.config ? ctx.config.get().phoneAdapter : null;
  if (!ctx.phone) {
    return { available: false, running: false, url: null, host: null, port: null, adapters: [], chosen: null, expiresAt: null, upload: null, requests: 0, error: null };
  }
  const s = safeCall(() => ctx.phone.getState(), { running: false, url: null, host: null, port: null, expiresAt: null, requests: 0, upload: null });
  return {
    available: true,
    running: s.running === true,
    url: s.running ? s.url : null,
    host: s.running ? s.host : null,
    port: s.running ? s.port : null,
    adapters: phoneAdapters(false),
    chosen: s.running ? s.host : (typeof remembered === 'string' ? remembered : null),
    expiresAt: s.expiresAt,
    upload: s.upload,
    requests: s.requests,
    error: s.running ? null : ctx.phoneError
  };
}

// The address to bind: the one asked for, else the remembered one, else the first; each only when
// it is one of the PC's own addresses right now.
function pickPhoneHost(address, adapters) {
  const known = (a) => typeof a === 'string' && adapters.some((x) => x.address === a);
  if (known(address)) return address;
  const remembered = ctx.config.get().phoneAdapter;
  if (known(remembered)) return remembered;
  return adapters.length ? adapters[0].address : null;
}

// The panel opened (or the adapter changed). Answers the state, the QR modules and the address list,
// or { error }. The same address while running keeps the running share (and its token); another
// address restarts it, unless an upload is still running.
async function startPhoneShare(address) {
  if (!ctx.phone) return { error: 'unavailable' };
  const adapters = phoneAdapters(true);
  const host = pickPhoneHost(address, adapters);
  if (!host) {
    ctx.phoneError = 'no-lan';
    scheduleBroadcast();
    return { error: 'no-lan', adapters };
  }
  if (ctx.phone.running) {
    const st = ctx.phone.getState();
    if (st.host !== host) {
      if (st.upload && st.upload.active) return { error: 'busy', adapters };
      await ctx.phone.stop('restart');
    }
  }
  if (!ctx.phone.running) {
    try {
      const info = await ctx.phone.start({ host });
      console.log(`[vortex] phone share listening on port ${info.port}`);
    } catch (err) {
      ctx.phoneError = 'listen-failed';
      console.warn(`[vortex] phone share could not start: ${(err && err.code) || 'error'}`);
      scheduleBroadcast();
      return { error: 'listen-failed', adapters };
    }
  }
  ctx.phoneError = null;
  ctx.phoneOpen = true;
  if (ctx.config.get().phoneAdapter !== host) ctx.config.set({ phoneAdapter: host });
  armPhoneWatch();
  scheduleBroadcast();
  const state = phoneState();
  let qr = null;
  try {
    qr = qrModules(state.url);
  } catch (err) {
    console.warn('[vortex] phone QR failed:', (err && err.name) || 'error');
  }
  return { ...state, qr, adapters };
}

// Every 30 s while the share runs: a bound address that went away (new Wi-Fi, new DHCP lease) stops
// it, so the panel says so instead of showing a QR that leads nowhere.
function armPhoneWatch() {
  clearInterval(ctx.phoneWatch);
  ctx.phoneWatch = setInterval(() => {
    if (!ctx.phone || !ctx.phone.running) {
      clearInterval(ctx.phoneWatch);
      ctx.phoneWatch = null;
      return;
    }
    const host = ctx.phone.getState().host;
    if (!phoneAdapters(true).some((a) => a.address === host)) {
      ctx.phoneError = 'address-lost';
      ctx.phone.stop('address-lost');
    }
  }, PHONE_WATCH_MS);
}

function stopPhoneShare(reason) {
  ctx.phoneOpen = false;
  if (ctx.phone && ctx.phone.running) return ctx.phone.stop(reason);
  return Promise.resolve(false);
}

// A file from the phone landed in Downloads\Vortex: into the Drawer (the drawer keeps 30 entries;
// the ones that leave are counted and reported once the batch is over), a renderer signal (pill
// flash, blue strip, sound) and a Windows toast unless focus mode or the open, focused island.
function onPhoneUpload(file) {
  const name = path.basename(file);
  if (ctx.drawer) {
    const before = ctx.drawer.list().map((it) => it.id);
    safeCall(() => ctx.drawer.add([file]), null);
    const after = new Set(ctx.drawer.list().map((it) => it.id));
    ctx.phoneEvicted += before.filter((id) => !after.has(id)).length;
  }
  signalRenderer({ type: 'phone', phase: 'upload-done', name });
  scheduleBroadcast();
  if (SMOKE) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || cfg.focusMode === true || !Notification.isSupported()) return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  showToast(t('notify.phoneTitle'), t('notify.phoneBody', { name }));
}

function onPhoneProgress(p) {
  if (!isObj(p)) return;
  signalRenderer({ type: 'phone', phase: p.received === 0 ? 'upload-start' : 'upload-progress', name: p.name, received: p.received, total: p.total });
  scheduleBroadcast();
}

// The upload batch is over (after the phone got its answer): one "older entries left" line.
function onPhoneBatchEnd() {
  const n = ctx.phoneEvicted;
  ctx.phoneEvicted = 0;
  if (n > 0) signalRenderer({ type: 'phone', phase: 'evicted', n });
  scheduleBroadcast();
}

function onPhoneStop(reason) {
  if (reason !== 'restart') ctx.phoneOpen = false;
  if (reason === 'address-lost') ctx.phoneError = 'address-lost';
  clearInterval(ctx.phoneWatch);
  ctx.phoneWatch = null;
  console.log(`[vortex] phone share stopped (${reason})`);
  signalRenderer({ type: 'phone', phase: 'stopped', reason });
  scheduleBroadcast();
}

function registerIpcPhone() {
  handleIsland('vortex:phone-start', (address) => {
    if (address !== null && address !== undefined && (typeof address !== 'string' || !IPV4.test(address))) return INVALID;
    return startPhoneShare(address || null);
  });
  handleIsland('vortex:phone-stop', async () => {
    await stopPhoneShare('user');
    scheduleBroadcast();
    return { ok: true };
  });
  handleIsland('vortex:phone-adapters', () => {
    const adapters = phoneAdapters(true);
    const st = ctx.phone ? ctx.phone.getState() : null;
    return { adapters, chosen: st && st.running ? st.host : pickPhoneHost(null, adapters) };
  });
}

// ---------- IPC v0.2 ----------

const INVALID = Object.freeze({ error: 'invalid' });
const MEDIA_CMDS = new Set(['play', 'pause', 'toggle', 'next', 'prev']);
const isId = (v, max = 512) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isQuery = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const VIDEO_ID = /^[A-Za-z0-9_-]{4,64}$/;
const SPOTIFY_URI = /^spotify:(track|episode):[A-Za-z0-9]{8,64}$/;

// Every v0.2 invoke: island webContents only, arguments validated, errors become {error}.
function handleIsland(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromIsland(event)) return { error: 'denied' };
    try {
      return await fn(...args);
    } catch (err) {
      console.warn(`[vortex] ${channel} failed:`, errMessage(err));
      return { error: 'failed' };
    }
  });
}

function resendArt() {
  ctx.artSent.clear();
  if (ctx.fake) {
    const f = ctx.fake.media && ctx.fake.media.featured;
    if (f && ctx.fake.art) sendArt(f.id, ctx.fake.art);
  } else if (ctx.media) {
    flushMedia();
  }
}

function afterChange(result) {
  scheduleBroadcast();
  return result;
}

// ---------- Update ----------
// update: asks GitHub for the latest release (updater.js); in a packaged build the verified
// installer can be downloaded and run. Unpackaged (npm start) only opens the release page.
const INSTALL_WATCH_MS = 2000;
// Linux click-through: XWayland only learns where the cursor is while it is over an X11 window that
// takes input, so an ignoring window can never notice the pointer arriving. Instead the window is
// cut to the shape of the pill / panel (plus room for the shadow): inside it takes clicks like any
// window, outside them clicks fall through to what is behind. Rects come from the renderer.
const SHAPE_PAD = 18;

// scale: Settings > Island scale zooms the page and grows the window by the same factor.
function uiScaleFactor() {
  const v = ctx.config ? ctx.config.get().uiScale : 100;
  return Number.isFinite(v) && v >= 50 && v <= 300 ? v / 100 : 1;
}

// motion: Chromium takes prefers-reduced-motion from the desktop (on Linux GTK's
// gtk-enable-animations, which KDE turns off with its animation speed at 0). With alwaysAnimate the
// island page is told "no preference" through the DevTools protocol, live, without a restart.
function applyMotion() {
  if (!winAlive() || SMOKE) return;
  const wc = ctx.win.webContents;
  const always = !ctx.config || ctx.config.get().alwaysAnimate !== false;
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: always ? 'no-preference' : '' }]
    }).catch((err) => console.warn('[vortex] motion override failed:', errMessage(err)));
  } catch (err) {
    console.warn('[vortex] motion override unavailable:', errMessage(err));
  }
}

function applyUiScale() {
  if (!winAlive()) return;
  const f = uiScaleFactor();
  const { positionWindow } = require('./window');
  positionWindow(ctx.win, f);
  ctx.win.webContents.setZoomFactor(f);
  ctx.linuxShapeKey = null;
  if (process.platform === 'linux') applyLinuxShape();
}
function applyLinuxShape() {
  const win = ctx.win;
  if (!win || win.isDestroyed() || typeof win.setShape !== 'function') return;
  const b = win.getBounds();
  const f = uiScaleFactor(); // renderer rects are CSS px; the shape is in window px
  const rects = (ctx.hitRects || []).map((r) => {
    // tuck (Vortex2): the thin line asks for no shadow room (pad 0), so clicks below it go through.
    const pad = Number.isFinite(r.pad) && r.pad >= 0 && r.pad <= SHAPE_PAD ? r.pad : SHAPE_PAD;
    const x = Math.max(0, Math.floor((r.x - pad) * f));
    const y = Math.max(0, Math.floor((r.y - pad) * f));
    return {
      x,
      y,
      width: Math.max(1, Math.min(b.width - x, Math.ceil((r.width + pad * 2) * f))),
      height: Math.max(1, Math.min(b.height - y, Math.ceil((r.height + pad * 2) * f)))
    };
  });
  if (rects.length === 0) return;
  const key = JSON.stringify(rects);
  if (key === ctx.linuxShapeKey) return;
  ctx.linuxShapeKey = key;
  win.setIgnoreMouseEvents(false);
  win.setShape(rects);
}

// Linux: the release carries a Windows installer, so an update only opens the release page there.
const CAN_SELF_INSTALL = app.isPackaged && process.platform === 'win32';

function startUpdater() {
  ctx.updater = createUpdater({
    currentVersion: app.getVersion(),
    fetch: (...a) => net.fetch(...a),
    dir: app.getPath('userData'),
    tmpDir: path.join(app.getPath('temp'), 'vortex2-update'),
    packaged: CAN_SELF_INSTALL,
    isEnabled: () => ctx.config.get().autoUpdateCheck !== false,
    onChange: scheduleBroadcast,
    onAvailable: (latest) => signalRenderer({ type: 'update', phase: 'available', version: latest.version }),
    log: (code) => console.warn(`[vortex] update check: ${code}`)
  });
  ctx.updater.start();
}

function updateState() {
  const enabled = ctx.config.get().autoUpdateCheck !== false;
  const base = ctx.updater
    ? ctx.updater.getState()
    : { current: app.getVersion(), packaged: app.isPackaged, phase: 'idle', lastCheckAt: null, latest: null, available: false, dismissed: false, progress: null, error: null };
  return { ...base, enabled, installing: Boolean(ctx.updateInstalling) };
}

// update: save everything first, run the verified installer detached (silent install, Vortex
// starts again), and quit only once the installer is clearly still running. Smart App Control
// can let the process start and kill it at once (exit status 0xC0E90002, seen on this PC with
// an unsigned compiler); 'spawn' alone would then quit Vortex with nothing installed.
function installUpdate() {
  const plan = CAN_SELF_INSTALL && ctx.updater ? ctx.updater.installable() : null;
  if (!plan) return INVALID;
  flushStores(); // the installer may close Vortex.exe before shutdown() runs
  ctx.updateInstalling = true;
  scheduleBroadcast();
  return new Promise((resolve) => {
    let child = null;
    let watch = null;
    let settled = false;
    const blocked = (why) => {
      if (settled) return;
      settled = true;
      clearTimeout(watch);
      ctx.updateInstalling = false;
      ctx.updater.markBlocked();
      console.warn('[vortex] update install blocked:', why);
      resolve(afterChange({ error: 'blocked' }));
    };
    const quitForInstall = () => {
      settled = true;
      clearTimeout(watch);
      resolve({ ok: true });
      ctx.quitting = true;
      app.quit();
    };
    try {
      child = spawn(plan.file, ['/S', '--force-run'], { detached: true, stdio: 'ignore' });
    } catch (err) {
      blocked(errMessage(err));
      return;
    }
    child.once('error', (err) => blocked(errMessage(err)));
    child.once('exit', (code, signal) => {
      if (settled) return;
      if (code === 0) { quitForInstall(); return; }
      blocked(`exit ${code === null ? signal : code}`);
    });
    child.once('spawn', () => {
      watch = setTimeout(() => {
        if (settled) return;
        child.unref();
        quitForInstall();
      }, INSTALL_WATCH_MS);
    });
  });
}

function registerIpcUpdate() {
  handleIsland('vortex:update-check', () => (ctx.updater ? ctx.updater.check({ manual: true }).then(afterChange) : INVALID));
  handleIsland('vortex:update-download', () => (CAN_SELF_INSTALL && ctx.updater ? ctx.updater.download().then(afterChange) : INVALID));
  handleIsland('vortex:update-install', () => installUpdate());
  handleIsland('vortex:update-open', (target) => {
    if (!ctx.updater) return INVALID;
    if (target === 'file') {
      const plan = ctx.updater.installable();
      if (!plan) return INVALID;
      shell.showItemInFolder(plan.file);
      return { ok: true };
    }
    const page = ctx.updater.pageUrl();
    if (!page || !isReleasePageUrl(page)) return INVALID;
    return shell.openExternal(page).then(() => ({ ok: true }), () => ({ error: 'failed' }));
  });
  handleIsland('vortex:update-dismiss', (version) => {
    const st = ctx.updater ? ctx.updater.getState() : null;
    if (!st || !st.latest || typeof version !== 'string' || version !== st.latest.version) return INVALID;
    ctx.updater.dismiss(version);
    return afterChange({ ok: true });
  });
}

function normalizePlaces(result) {
  if (!Array.isArray(result)) return isObj(result) && result.error ? { error: String(result.error) } : [];
  return result.filter(isObj).slice(0, 10).map((p) => ({
    ...p,
    name: String(p.name || ''),
    country: typeof p.country === 'string' ? p.country : '',
    latitude: Number(p.latitude),
    longitude: Number(p.longitude)
  })).filter((p) => p.name && Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
}

function registerIpcV2() {
  // media + volume
  handleIsland('vortex:media', (cmd, id) => {
    if (!MEDIA_CMDS.has(cmd) || (id != null && !isId(id))) return INVALID;
    return callService(ctx.media, ['control'], id == null ? [cmd] : [cmd, id], 'media control').then(afterChange);
  });
  handleIsland('vortex:seek', (id, position) => {
    if (!isId(id) || typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 86400) return INVALID;
    if (pickMethod(ctx.media, ['seek'])) return callService(ctx.media, ['seek'], [id, position], 'media seek').then(afterChange);
    return callService(ctx.media, ['control'], ['seek', id, position], 'media seek').then(afterChange);
  });
  handleIsland('vortex:set-volume', (level) => {
    if (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 100) return INVALID;
    return callService(ctx.audio, ['set', 'setLevel'], [Math.round(level)], 'volume set');
  });
  handleIsland('vortex:mute', (muted) => {
    if (typeof muted !== 'boolean') return INVALID;
    return callService(ctx.audio, ['mute', 'setMuted'], [muted], 'volume mute');
  });
  handleIsland('vortex:step-volume', (delta) => {
    if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) > 100) return INVALID;
    const step = Math.round(delta);
    if (!step) return INVALID;
    return callService(ctx.audio, ['step'], [step], 'volume step');
  });

  // weather
  handleIsland('vortex:weather-search', async (query) => {
    if (!isQuery(query, 100)) return INVALID;
    const result = await callService(ctx.weather, ['search'], [query.trim(), currentLang()], 'weather search');
    return normalizePlaces(result);
  });
  handleIsland('vortex:weather-refresh', () => callService(ctx.weather, ['refresh'], [], 'weather refresh').then(afterChange));

  // PC notifications
  handleIsland('vortex:notification-open', (id) => {
    if (!isId(id, 256)) return INVALID;
    return callService(ctx.pcNotify, ['open', 'openApp', 'activate'], [id], 'notification open').then(afterChange);
  });
  handleIsland('vortex:notification-dismiss', (id) => {
    if (!isId(id, 256)) return INVALID;
    return callService(ctx.pcNotify, ['dismiss', 'remove'], [id], 'notification dismiss').then(afterChange);
  });
  handleIsland('vortex:notifications-clear', () =>
    callService(ctx.pcNotify, ['clear', 'clearAll'], [], 'notifications clear').then(afterChange));
  handleIsland('vortex:notifications-mark-read', () =>
    callService(ctx.pcNotify, ['markRead', 'markAllRead'], [], 'notifications mark read').then(afterChange));

  // YouTube Music
  handleIsland('vortex:ytm-search', async (q) => {
    if (!isQuery(q)) return INVALID;
    const result = await callService(ctx.ytmusic, ['search'], [q.trim()], 'ytmusic search');
    noteYtmResult(result);
    return inlineThumbs(result);
  });
  handleIsland('vortex:ytm-play', async (videoId) => {
    if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId)) return INVALID;
    const result = await callService(ctx.ytmusic, ['play'], [videoId], 'ytmusic play');
    noteYtmResult(result);
    return result;
  });
  handleIsland('vortex:ytm-connect', async () => {
    const result = await callService(ctx.ytmusic, ['connect', 'auth', 'authorize'], [], 'ytmusic connect');
    noteYtmResult(result);
    await refreshYtm();
    return afterChange(result);
  });

  // Spotify
  handleIsland('vortex:spotify-connect', () => {
    if (!spotifyRedirectUri()) return { error: 'no-server' };
    return callService(ctx.spotify, ['connect'], [], 'spotify connect').then(afterChange);
  });
  handleIsland('vortex:spotify-disconnect', () =>
    callService(ctx.spotify, ['disconnect'], [], 'spotify disconnect').then(afterChange));
  handleIsland('vortex:spotify-search', async (q) => {
    if (!isQuery(q)) return INVALID;
    const result = await callService(ctx.spotify, ['search'], [q.trim()], 'spotify search');
    scheduleBroadcast(); // an expired login changes the Spotify state
    return inlineThumbs(result);
  });
  handleIsland('vortex:spotify-play', (uri) => {
    if (typeof uri !== 'string' || !SPOTIFY_URI.test(uri)) return INVALID;
    return callService(ctx.spotify, ['play'], [uri], 'spotify play').then(afterChange);
  });
}

// ---------- File drawer ----------
// Files dropped on the open island are remembered by reference (path, name, size, time added);
// nothing is copied. Paths only ever come from a real drop: the preload turns the dropped File
// objects into paths with webUtils.getPathForFile, and main checks every one again here.

const DRAWER_ID = /^[0-9a-f]{6,32}$/;
const DRAWER_REFRESH_MS = 5000;
// Programs, scripts and shortcuts are never run from the drawer (one click, or a click meant to
// start a drag, would launch them): their folder opens with the file selected instead.
const DRAWER_RUNNABLE = /\.(exe|msi|msp|bat|cmd|com|scr|pif|cpl|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|msix|msixbundle|appx|appxbundle|appref-ms|jar|reg|application|gadget|inf|scf)$/i;

function drawerState() {
  if (!ctx.drawer) return { available: false, items: [] };
  return {
    available: true,
    items: ctx.drawer.list().map(({ id, name, path: p, size, kind, addedAt, missing }) => ({ id, name, path: p, size, kind, addedAt, missing }))
  };
}

// While the panel is open the drawer re-checks its files now and then, so a file deleted or
// moved in Explorer turns grey without a restart.
function watchDrawer(on) {
  clearInterval(ctx.drawerTimer);
  ctx.drawerTimer = null;
  if (!on || !ctx.drawer) return;
  refreshDrawer();
  ctx.drawerTimer = setInterval(refreshDrawer, DRAWER_REFRESH_MS);
}

// The existence checks run off the main thread (a file on a sleeping network drive can make a
// stat hang); a check still running is joined, not repeated.
function refreshDrawer() {
  if (!ctx.drawer) return;
  ctx.drawer.refreshAsync().then(
    (changed) => {
      if (changed) scheduleBroadcast();
    },
    (err) => console.warn('[vortex] drawer check failed:', errMessage(err))
  );
}

// The Windows shell icon of a drawer file (cached per path); null when there is none.
async function drawerIcon(p) {
  if (ctx.drawerIcons.has(p)) return ctx.drawerIcons.get(p);
  let image = null;
  try {
    image = await app.getFileIcon(p, { size: 'large' });
    if (image && image.isEmpty()) image = null;
  } catch {
    image = null;
  }
  if (ctx.drawerIcons.size > 64) ctx.drawerIcons.clear();
  ctx.drawerIcons.set(p, image);
  return image;
}

let dragFallbackIcon = null;
function fallbackDragIcon() {
  if (!dragFallbackIcon) {
    try {
      dragFallbackIcon = nativeImage.createFromPath(ICON_PATH);
      if (!dragFallbackIcon.isEmpty()) dragFallbackIcon = dragFallbackIcon.resize({ width: 32, height: 32 });
    } catch {
      dragFallbackIcon = nativeImage.createEmpty();
    }
  }
  return dragFallbackIcon;
}

function registerIpcDrawer() {
  handleIsland('vortex:drawer-add', (paths) => {
    if (!ctx.drawer) return { error: 'unavailable' };
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 200) return INVALID;
    if (!paths.every((p) => typeof p === 'string')) return INVALID;
    const { added, skipped, evicted } = ctx.drawer.add(paths);
    return afterChange({ added: added.length, skipped: skipped.length, evicted: evicted || 0 });
  });
  handleIsland('vortex:drawer-remove', (id) => {
    if (!ctx.drawer || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    return afterChange({ ok: ctx.drawer.remove(id) });
  });
  handleIsland('vortex:drawer-clear', () => {
    if (!ctx.drawer) return INVALID;
    ctx.drawerIcons.clear();
    return afterChange({ ok: ctx.drawer.clear() });
  });
  handleIsland('vortex:drawer-open', async (id) => {
    if (!ctx.drawer || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    const item = await ctx.drawer.checkAsync(id);
    if (!item) return INVALID;
    if (item.missing) return afterChange({ error: 'missing' });
    if (item.kind === 'file' && DRAWER_RUNNABLE.test(item.path)) {
      shell.showItemInFolder(item.path);
      return { ok: true, revealed: true };
    }
    const failure = await shell.openPath(item.path);
    return failure ? { error: 'failed' } : { ok: true };
  });
  handleIsland('vortex:drawer-icon', async (id) => {
    if (!ctx.drawer || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    const item = ctx.drawer.get(id);
    if (!item || item.missing || item.kind === 'dir') return { dataUrl: null };
    const image = await drawerIcon(item.path);
    return { dataUrl: image ? image.toDataURL() : null };
  });
  // Dragging a tile out of the island: a native file drag Explorer and other apps accept.
  // ipcMain.on (not handle) so startDrag runs while the renderer's dragstart is still current.
  // The last known state is used (no blocking stat here); the background check catches up.
  // When the drag has ended (on Windows startDrag returns after the drop) the page is told, so
  // its "a tile is being dragged out" flag cannot refuse the next drop from Explorer.
  ipcMain.on('vortex:drawer-drag', (event, id) => {
    if (!fromIsland(event) || !ctx.drawer || typeof id !== 'string' || !DRAWER_ID.test(id)) return;
    const item = ctx.drawer.get(id);
    if (!item || item.missing) {
      sendCommand('drawer-drag-done');
      scheduleBroadcast();
      return;
    }
    const cached = ctx.drawerIcons.get(item.path);
    const icon = cached && !cached.isEmpty() ? cached : fallbackDragIcon();
    try {
      event.sender.startDrag({ file: item.path, icon });
    } catch (err) {
      console.warn('[vortex] drawer drag failed:', errMessage(err));
    }
    sendCommand('drawer-drag-done');
    refreshDrawer();
  });
}

// ---------- Launcher ----------
// launcher: apps, shortcuts, folders and files the user pinned. Paths come only from the native
// Open dialog or a real drop (preload); the page sends entry ids for everything else. Programs
// run without arguments through shell.openPath, which is the launcher's job.

const LAUNCHER_MAX = 24;

function launcherState() {
  if (!ctx.launcher) return { available: false, max: LAUNCHER_MAX, items: [] };
  return ctx.launcher.getState();
}

// The Start menu's Programs folder (where shortcuts live), else the home folder.
function startMenuDir() {
  const dir = path.join(process.env.ProgramData || 'C:\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  try {
    if (fs.statSync(dir).isDirectory()) return dir;
  } catch {
    // fall through
  }
  return app.getPath('home');
}

// launcher: a per-id coloured square for the smoke tiles (no shell icons in smoke).
function smokeLauncherIcon(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const palette = [[88, 101, 242], [0, 122, 204], [30, 215, 96], [236, 112, 99], [245, 166, 35], [155, 89, 182]];
  const [r, g, b] = palette[h % palette.length];
  return bitmapDataUrl(32, (x, y) => {
    const inside = x >= 3 && x <= 28 && y >= 3 && y <= 28;
    const corner = (x < 7 || x > 24) && (y < 7 || y > 24) && Math.hypot(x < 7 ? 7 - x : x - 24, y < 7 ? 7 - y : y - 24) > 4;
    if (!inside || corner) return [0, 0, 0, 0];
    const dot = Math.hypot(x - 15.5, y - 15.5) < 6;
    return dot ? [255, 255, 255, 235] : [r, g, b, 255];
  });
}

function launcherSkipFlags(skipped) {
  return {
    full: skipped.some((s) => s.reason === 'full'),
    duplicate: skipped.some((s) => s.reason === 'duplicate')
  };
}

function registerIpcLauncher() {
  handleIsland('vortex:launcher-add', (paths) => {
    if (!ctx.launcher) return { error: 'unavailable' };
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 200) return INVALID;
    if (!paths.every((p) => typeof p === 'string')) return INVALID;
    const { added, skipped } = ctx.launcher.add(paths);
    return afterChange({ added: added.length, skipped: skipped.length, ...launcherSkipFlags(skipped) });
  });
  handleIsland('vortex:launcher-pick', async (kind) => {
    if (!ctx.launcher) return { error: 'unavailable' };
    if (kind !== 'file' && kind !== 'folder') return INVALID;
    if (SMOKE) return { added: 0, smoke: true }; // smoke never opens a native dialog
    if (ctx.modalOpen) return { error: 'busy' };
    ctx.modalOpen = true;
    try {
      const res = await dialog.showOpenDialog(ctx.win, {
        title: t('launcher.pickTitle'),
        defaultPath: kind === 'file' ? startMenuDir() : app.getPath('home'),
        properties: kind === 'folder' ? ['openDirectory', 'multiSelections', 'dontAddToRecent'] : ['openFile', 'multiSelections', 'dontAddToRecent'],
        filters: kind === 'folder' ? undefined : [
          { name: t('launcher.filterApps'), extensions: ['exe', 'lnk', 'url', 'appref-ms'] },
          { name: t('launcher.filterAll'), extensions: ['*'] }
        ]
      });
      if (res.canceled || !res.filePaths.length) return { added: 0 };
      const { added, skipped } = ctx.launcher.add(res.filePaths.slice(0, 200));
      return afterChange({ added: added.length, skipped: skipped.length, ...launcherSkipFlags(skipped) });
    } finally {
      ctx.modalOpen = false;
    }
  });
  handleIsland('vortex:launcher-open', async (id) => {
    if (!ctx.launcher || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    const item = await ctx.launcher.checkAsync(id);
    if (!item) return INVALID;
    if (item.missing) return afterChange({ error: 'missing' });
    if (SMOKE) return { ok: true, smoke: true }; // smoke never starts programs
    const failure = await shell.openPath(item.path);
    return failure ? { error: 'failed' } : { ok: true };
  });
  handleIsland('vortex:launcher-remove', (id) => {
    if (!ctx.launcher || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    const item = ctx.launcher.get(id);
    if (item) ctx.launcherIcons.delete(item.path);
    return afterChange({ ok: ctx.launcher.remove(id) });
  });
  handleIsland('vortex:launcher-move', (id, index) => {
    if (!ctx.launcher || typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    if (!Number.isInteger(index) || index < 0 || index >= LAUNCHER_MAX) return INVALID;
    return afterChange({ ok: ctx.launcher.move(id, index) });
  });
  handleIsland('vortex:launcher-icon', async (id) => {
    if (typeof id !== 'string' || !DRAWER_ID.test(id)) return INVALID;
    if (SMOKE && ctx.fake && ctx.fake.launcher) {
      const fake = ctx.fake.launcher.items.find((it) => it.id === id);
      return { dataUrl: fake && fake.kind !== 'folder' && !fake.missing ? smokeLauncherIcon(id) : null };
    }
    if (!ctx.launcher) return INVALID;
    const item = ctx.launcher.get(id);
    if (!item || item.missing || item.kind === 'folder') return { dataUrl: null };
    if (ctx.launcherIcons.has(item.path)) return { dataUrl: ctx.launcherIcons.get(item.path) };
    let dataUrl = null;
    try {
      const image = await app.getFileIcon(item.path, { size: 'large' });
      if (image && !image.isEmpty()) dataUrl = image.toDataURL();
    } catch {
      dataUrl = null;
    }
    if (ctx.launcherIcons.size > 64) ctx.launcherIcons.clear();
    ctx.launcherIcons.set(item.path, dataUrl);
    return { dataUrl };
  });
}

// ---------- Window + tray ----------

function createWindow() {
  const { createIslandWindow, positionWindow } = require('./window');
  // theme: the stored theme goes in the query string so the page paints it from the first frame.
  // The demo / smoke flag stays a bare key (island.js tests location.search for it).
  const params = new URLSearchParams();
  const storedTheme = ctx.config && ctx.config.get().theme;
  if (typeof storedTheme === 'string') params.set('theme', storedTheme);
  const search = [DEMO ? 'demo' : SMOKE ? 'smoke' : '', params.toString()].filter(Boolean).join('&');
  const win = createIslandWindow({
    scale: uiScaleFactor(),
    search: search || undefined,
    onLoadError: (err) => {
      if (SMOKE) failSmoke(new Error(`island UI failed to load: ${errMessage(err)}`));
      else console.error('[vortex] island UI failed to load:', errMessage(err));
    }
  });
  ctx.win = win;

  win.once('ready-to-show', () => {
    if (ctx.visible) win.showInactive();
  });
  win.on('close', (e) => {
    if (!ctx.quitting) {
      e.preventDefault();
      hideIsland();
    }
  });
  win.on('blur', () => {
    if (!SMOKE && ctx.expanded && !ctx.modalOpen) sendCommand('collapse');
  });
  // A (re)loaded page starts compact and not interactive; the window must match, or a renderer
  // that died while the pointer was on the island leaves the whole window swallowing clicks.
  const resetInteraction = () => {
    if (!winAlive()) return;
    ctx.win.setIgnoreMouseEvents(true, { forward: true });
    ctx.linuxShapeKey = null;
    ctx.expanded = false;
    watchDrawer(false); // the new page starts closed and will not report it
  };
  win.webContents.on('did-finish-load', () => {
    resetInteraction();
    win.webContents.setZoomFactor(uiScaleFactor());
    applyMotion();
    ctx.artSent.clear();
    sendStateNow();
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = (details && details.reason) || 'unknown';
    if (SMOKE) return failSmoke(new Error(`renderer gone: ${reason}`));
    console.error('[vortex] renderer gone:', reason);
    resetInteraction();
    if (!ctx.quitting && reason !== 'clean-exit') {
      setTimeout(() => winAlive() && ctx.win.webContents.reload(), 1000);
    }
  });

  let recenterTimer = null;
  const recenter = () => {
    clearTimeout(recenterTimer);
    recenterTimer = setTimeout(() => positionWindow(ctx.win, uiScaleFactor()), 150);
  };
  screen.on('display-metrics-changed', recenter);
  screen.on('display-added', recenter);
  screen.on('display-removed', recenter);
}

function createAppTray() {
  const { createTray } = require('./tray');
  ctx.tray = createTray({
    t: (lang, key, params) => ctx.i18n.t(lang, key, params),
    getView: () => ({
      lang: currentLang(),
      visible: ctx.visible,
      installed: ctx.connection.installed,
      codexInstalled: Boolean(ctx.connection.codex && ctx.connection.codex.installed),
      focus: ctx.config.get().focusMode === true,
      safeGraphics: SAFE_GRAPHICS, // Vortex2
      language: ctx.config.get().language
    }),
    actions: {
      click: () => {
        if (!ctx.visible) showIsland();
        toggleIsland();
      },
      toggleVisible: () => (ctx.visible ? hideIsland() : showIsland()),
      expand: expandIsland,
      openSettings,
      connect: () => connectClaude(),
      disconnect: () => disconnectClaude(),
      codexConnect: () => connectCodex(),
      codexDisconnect: () => disconnectCodex(),
      toggleFocus: () => setSettings({ focusMode: ctx.config.get().focusMode !== true }),
      toggleSafeGraphics: () => setSafeGraphics(!SAFE_GRAPHICS), // Vortex2
      setLanguage: (language) => setSettings({ language }),
      quit: () => app.quit()
    }
  });
}

// ---------- Lifecycle ----------

async function start() {
  ctx.i18n = loadI18n();
  const { createConfig } = require('./config');
  ctx.installer = require('./hook-installer');
  ctx.codexInstaller = require('./codex-installer');
  ctx.config = createConfig(app.getPath('userData'));
  try {
    // No blocking existence check at start; the first one runs off the main thread.
    ctx.drawer = require('./drawer').createDrawer(app.getPath('userData'), { checkOnLoad: false });
    refreshDrawer();
  } catch (err) {
    console.warn('[vortex] file drawer unavailable:', errMessage(err));
  }
  try {
    // launcher: smoke keeps the list in memory
    ctx.launcher = require('./launcher').createLauncher({ dir: SMOKE ? null : app.getPath('userData'), onChange: scheduleBroadcast });
  } catch (err) {
    console.warn('[vortex] launcher unavailable:', errMessage(err));
  }
  if (SMOKE) {
    ctx.config.set({
      sound: false, notifications: false, hooksInstalled: false, codexHooksInstalled: false, launchAtLogin: false,
      statuslineTapInstalled: false, focusMode: false
    });
  }
  startLimits();
  startSummary();
  // timer: resumes a running countdown from userData/timer.json (smoke keeps it in memory only).
  ctx.timer = createTimer({ dir: SMOKE ? null : app.getPath('userData'), onChange: scheduleBroadcast, onFinish: onTimerFinish });
  // clipboard: the history (userData/clipboard.json; memory only in smoke) and its poller.
  startClipboard();
  // notes: userData/notes.json (memory only in smoke).
  startNotes();
  startAsk(); // ask (Vortex2)
  // shot: Pictures\Vortex (userData\pictures and a fake capture in smoke).
  startScreenshot();
  // phone: the LAN share; it only listens while the Drawer's phone panel is open.
  startPhone();

  const historyFile = SMOKE ? null : path.join(app.getPath('userData'), 'history.json');
  Object.assign(ctx, createPipeline(historyFile));

  registerIpc();
  createWindow();
  createAppTray();
  registerShortcuts();
  // startup: read the real state first. Re-create the Run entry only when it is missing (e.g. the
  // project folder moved); never re-enable an entry the user switched off in Task Manager or
  // Settings › Apps › Startup — Electron's set would silently rewrite the StartupApproved value.
  const login = readLoginItem();
  if (ctx.config.get().launchAtLogin && login.supported && !login.on) applyLoginItem(true);

  await startServer();
  await refreshConnection();
  await healHooks();
  await healStatusline();
  await healCodex();
  startCodexUsage();
  runLimits();
  startServices(); // after the server: Spotify's redirect URI needs its port
  // launch: the usage card once the store has data (smoke and demo drive it themselves)
  if (!SMOKE && !DEMO) startLaunchSummary();
  if (!SMOKE && !DEMO) startUpdater(); // update: never in smoke or demo runs

  ctx.timers.push(
    setInterval(() => {
      try {
        ctx.store.clearStale();
      } catch (err) {
        console.warn('[vortex] clearStale failed:', errMessage(err));
      }
    }, CLEAR_STALE_MS),
    setInterval(runLimits, LIMITS_TICK_MS),
    setInterval(() => {
      // A long session counts on the current day.
      if (ctx.summary) safeCall(() => ctx.summary.tick(), false);
    }, LIMITS_TICK_MS)
  );

  if (DEMO) require('./demo')[DEMO_KIND === 'reel' ? 'runReel' : 'runDemo'](demoApi()).catch(failSmoke);
  else if (SMOKE) runSmoke().catch(failSmoke);
}

// update: every store with a debounced saver, each guarded on its own. shutdown() and
// installUpdate() (the installer may close Vortex.exe before shutdown() runs) both call it.
function flushStores() {
  const flush = (fn) => safeCall(fn, null);
  flush(() => ctx.usage && ctx.usage.flush());
  flush(() => ctx.history && ctx.history.flush());
  flush(() => ctx.alertSaver && ctx.alertSaver.flush());
  flush(() => ctx.timer && ctx.timer.flush()); // timer:
  flush(() => ctx.clipboardHistory && ctx.clipboardHistory.flush()); // clipboard:
  flush(() => ctx.notes && ctx.notes.flush()); // notes:
  flush(() => ctx.launcher && ctx.launcher.flush()); // launcher:
  flush(() => ctx.updater && ctx.updater.flush()); // update:
  flush(() => {
    if (ctx.summary) {
      ctx.summary.tick();
      ctx.summary.flush();
    }
  });
}

function shutdown() {
  ctx.quitting = true;
  for (const timer of ctx.timers) clearInterval(timer);
  watchDrawer(false);
  if (ctx.launcher) safeCall(() => ctx.launcher.flush(), null); // launcher:
  stopServices();
  if (ctx.codexPoller) ctx.codexPoller.stop();
  if (ctx.wakeTimer) clearTimeout(ctx.wakeTimer);
  if (ctx.midnightTimer) clearTimeout(ctx.midnightTimer);
  if (ctx.launchTimer) clearTimeout(ctx.launchTimer); // launch:
  // phone: quitting ends the share (an upload in flight finishes first while the process lives)
  clearInterval(ctx.phoneWatch);
  if (ctx.phone && ctx.phone.running) safeCall(() => ctx.phone.stop('quit'), null);
  if (ctx.updater) ctx.updater.stop(); // update: aborts a running download (its .part is removed)
  if (ctx.clipboardPoller) safeCall(() => ctx.clipboardPoller.stop(), null); // clipboard: the 'exit' policy, then the file
  if (ctx.clipboardHistory) safeCall(() => ctx.clipboardHistory.onExit(), null);
  flushStores();
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
  try {
    if (ctx.server) ctx.server.stop();
  } catch {
    // ignore
  }
  if (ctx.tray) {
    ctx.tray.destroy();
    ctx.tray = null;
  }
}

process.on('uncaughtException', (err) => {
  if (SMOKE) return failSmoke(err);
  console.error('[vortex] uncaught exception:', err);
});
process.on('unhandledRejection', (err) => {
  if (SMOKE) return failSmoke(err);
  console.error('[vortex] unhandled rejection:', err);
});

if (LINUX_NEEDS_X11) {
  // Leaving: the copy started above with --ozone-platform=x11 takes the single-instance lock.
} else if (!app.requestSingleInstanceLock()) {
  if (SMOKE) {
    console.error('[vortex-smoke] FAILED: another Vortex instance uses the same data directory');
    app.exit(1);
  } else {
    app.quit();
  }
} else {
  app.on('second-instance', () => expandIsland());
  app.on('window-all-closed', () => {
    // Tray app: stay alive until Quit.
  });
  app.on('before-quit', shutdown);
  // Last resort: helper processes must never outlive Vortex.
  process.on('exit', stopServices);
  app.whenReady().then(start).catch((err) => {
    if (SMOKE) return failSmoke(err);
    console.error('[vortex] startup failed:', err);
    app.exit(1);
  });
}

// ---------- Smoke / screenshot mode ----------

const SMOKE_LANGS = ['en', 'tr'];
const SMOKE_TIMEOUT_MS = 480 * 1000; // the full run takes about 5 min (looks added ~1 min); each feature step adds scenes
const SETTLE_MS = 400;
let smokeFailed = false;

function failSmoke(err) {
  if (smokeFailed) return;
  smokeFailed = true;
  console.error(`[vortex-smoke] FAILED: ${(err && err.stack) || err}`);
  try {
    shutdown();
  } catch {
    // ignore
  }
  app.exit(1);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function waitForRenderer() {
  const loaded = new Promise((resolve) => {
    if (!ctx.win.webContents.isLoading()) resolve();
    else ctx.win.webContents.once('did-finish-load', resolve);
  });
  await withTimeout(loaded, 20000, 'island page load');
  // Prefer the renderer's own ready signal, but do not hang if it never sends one.
  await Promise.race([ctx.ready, delay(4000)]);
}

async function testHook(script) {
  try {
    return await ctx.win.webContents.executeJavaScript(script, true);
  } catch (err) {
    return { error: errMessage(err) };
  }
}

// Forces a renderer view through window.__vortexTest when the renderer provides it.
async function forceView(view) {
  const result = await testHook(`(() => {
    const t = window.__vortexTest;
    if (!t) return 'absent';
    const v = ${JSON.stringify(view)};
    for (const fn of ['setView', 'showView', 'forceView', 'view', 'show']) {
      if (typeof t[fn] === 'function') { t[fn](v); return fn; }
    }
    if (typeof t === 'function') { t(v); return 'call'; }
    return 'unsupported';
  })()`);
  return result;
}

async function setView(view) {
  if (view === 'compact') sendCommand('collapse');
  else if (view === 'expanded') sendCommand('expand');
  else if (view === 'settings') sendCommand('settings');
  await delay(60);
  await forceView(view);
}

// Captures the scene in the Classic size (the default; plain file name) and again in Large
// (file name + "-large"), then goes back to Classic.
async function captureSizes(state, lang, written) {
  await capture(state, lang, written);
  setSettings({ islandSize: 'large' });
  await capture(`${state}-large`, lang, written);
  setSettings({ islandSize: 'classic' });
}

async function capture(state, lang, written) {
  sendStateNow();
  await delay(SETTLE_MS);
  await testHook('window.__vortexTest && window.__vortexTest.settle ? window.__vortexTest.settle().then(() => true) : false');
  // Force a fresh frame; otherwise capturePage can return the previous state's frame.
  ctx.win.webContents.invalidate();
  await delay(120);
  if (process.env.VORTEX_SMOKE_DEBUG) {
    const rects = await testHook(`(() => {
      const r = (id) => { const n = document.getElementById(id) || document.querySelector(id); if (!n) return null; const b = n.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), Math.round(b.width)]; };
      return JSON.stringify({ win: [innerWidth, innerHeight], panel: r('panel'), main: r('viewMain'), set: r('viewSettings'), pill: r('pill') });
    })()`);
    console.log(`[vortex-smoke] ${state}-${lang} ${rects}`);
  }
  const image = await ctx.win.webContents.capturePage();
  if (!image || image.isEmpty()) throw new Error(`empty capture for ${state}-${lang}`);
  const file = path.join(SMOKE_DIR, `${state}-${lang}.png`);
  fs.writeFileSync(file, image.toPNG());
  const { width, height } = image.getSize();
  written.push(`${path.basename(file)} ${width}x${height}`);
}

function feed(event) {
  ctx.store.handle({ transcript_path: '', permission_mode: 'default', ...event });
}

function postHook(body, hookPath = '/vortex2-hook') {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: serverPort(),
        path: hookPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          'X-Vortex-Token': ctx.config.get().token
        }
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
      }
    );
    req.on('error', (error) => resolve({ error }));
    req.end(data);
  });
}

async function waitForPending(sessionId, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const found = (buildState().pending || []).find((p) => p.sessionId === sessionId);
    if (found) return found;
    await delay(50);
  }
  return null;
}

// Each language starts from a fresh store so both runs show identical scenes.
async function resetPipeline() {
  try {
    if (ctx.server) await ctx.server.stop();
  } catch {
    // ignore
  }
  Object.assign(ctx, createPipeline(null));
  await startServer();
  if (ctx.serverError) console.warn('[vortex-smoke]', ctx.serverError);
}

const SCENE = {
  en: {
    promptA: 'Add a dark mode toggle to the settings page',
    promptB: 'Fix the failing login tests',
    promptA2: 'Deploy the preview build',
    done: 'Dark mode toggle added to Settings; all 42 tests pass.'
  },
  tr: {
    promptA: 'Ayarlar sayfasına karanlık mod anahtarı ekle',
    promptB: 'Başarısız giriş testlerini düzelt',
    promptA2: 'Önizleme sürümünü yayınla',
    done: 'Ayarlar sayfasına karanlık mod anahtarı eklendi; 42 testin hepsi geçti.'
  }
};

async function smokeLanguage(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.config.set({ language: lang });
  updateTray();
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW); // date and time are the same in every capture
  const text = SCENE[lang];
  const A = `smoke-a-${lang}`;
  const B = `smoke-b-${lang}`;
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdB = 'C:\\dev\\api-server';

  await setView('compact');
  await setView('expanded');
  await captureSizes('empty-expanded', lang, written);
  await setView('compact');

  feed({ hook_event_name: 'SessionStart', session_id: A, cwd: cwdA, source: 'startup', model: 'claude-opus-5-5' });
  await capture('idle', lang, written);
  // theme: the same idle pill in Vivid, so the colour theme stays covered.
  await captureVivid('vivid-pill', lang, written);

  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: text.promptA });
  const readInput = { file_path: `${cwdA}\\src\\settings.js` };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_use_id: 'a1' });
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_response: {}, tool_use_id: 'a1' });
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a2' });
  await capture('working', lang, written);
  // theme: the same pill in the Calm theme, so the old look stays covered.
  await captureCalm('calm-compact', lang, written);

  feed({ hook_event_name: 'SessionStart', session_id: B, cwd: cwdB, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: B, cwd: cwdB, prompt: text.promptB });
  const bash = { command: 'npm test -- login', description: 'Run login tests' };
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_use_id: 'b1' });
  feed({ hook_event_name: 'PostToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_response: {}, tool_use_id: 'b1' });
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Grep', tool_input: { pattern: 'refreshToken' }, tool_use_id: 'b2' });
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_response: {}, tool_use_id: 'a2' });
  await setView('expanded');
  await captureSizes('expanded-sessions', lang, written);
  await captureCalm('calm-agents', lang, written);
  await setView('compact');

  // The permission request goes through the real hook server (which calls store.handle).
  const permission = {
    hook_event_name: 'PermissionRequest',
    session_id: A,
    cwd: cwdA,
    transcript_path: '',
    permission_mode: 'default',
    tool_name: 'Bash',
    tool_input: { command: 'git push origin main', description: 'Push to main' },
    tool_use_id: 'a3',
    permission_suggestions: []
  };
  let reply = Promise.resolve(null);
  let pending = null;
  let viaServer = false;
  if (serverPort()) {
    reply = postHook(permission);
    pending = await waitForPending(A, 3000);
    viaServer = Boolean(pending);
  }
  if (!pending) {
    console.warn('[vortex-smoke] hook server did not create a pending request; feeding the store directly');
    feed(permission);
    try {
      ctx.store.addPending(permission);
    } catch (err) {
      console.warn('[vortex-smoke] store.addPending failed:', errMessage(err));
    }
    pending = await waitForPending(A, 500);
  }
  await setView('compact');
  await capture('waiting', lang, written);
  await setView('expanded');
  await captureSizes('waiting-expanded', lang, written);
  if (pending) {
    try {
      if (viaServer) ctx.server.decide(pending.id, 'allow');
      else ctx.store.resolvePending(pending.id);
    } catch (err) {
      console.warn('[vortex-smoke] could not release the permission request:', errMessage(err));
    }
  }
  await withTimeout(reply, 5000, 'permission reply').catch((err) => console.warn('[vortex-smoke]', errMessage(err)));
  await setView('compact');

  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Bash', tool_input: permission.tool_input, tool_response: {}, tool_use_id: 'a3' });
  feed({ hook_event_name: 'Stop', session_id: B, cwd: cwdB, stop_hook_active: false, last_assistant_message: 'Login tests fixed.' });
  feed({ hook_event_name: 'SessionEnd', session_id: B, cwd: cwdB, reason: 'other' });
  feed({ hook_event_name: 'Stop', session_id: A, cwd: cwdA, stop_hook_active: false, last_assistant_message: text.done });
  await capture('done', lang, written);
  // reply (Vortex2): the finished session's card with the reply box (its Stop hook waits).
  ctx.smokeReplyWaiting = [A];
  await setView('expanded');
  await smokeTab('claude');
  await capture('reply-card', lang, written);
  ctx.smokeReplyWaiting = null;
  await setView('compact');

  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: text.promptA2 });
  feed({
    hook_event_name: 'StopFailure',
    session_id: A,
    cwd: cwdA,
    error: 'rate_limit',
    error_details: 'API Error: 429 Too Many Requests',
    last_assistant_message: ''
  });
  await capture('error', lang, written);

  await setView('settings');
  await captureSizes('settings', lang, written);
  // The settings rows changed in v0.3: Effects, the Claude Code connection, PC notifications and
  // the music connections that moved here from the Music tab.
  // v0.5: the Island size choice, shown in both sizes.
  await smokeScrollSettings('size');
  await captureSizes('settings-size', lang, written);
  for (const which of ['effects', 'claude', 'notifications', 'music']) {
    await smokeScrollSettings(which);
    await capture(`settings-${which}`, lang, written);
  }
  await smokeThemeChoice(lang, written);
  await setView('compact');
}

// theme: the scene in the Calm theme, then back to the default (Classic theme, formal).
async function captureCalm(state, lang, written) {
  setSettings({ theme: 'calm' });
  await capture(state, lang, written);
  setSettings({ theme: DEFAULT_THEME });
}

// theme: the scene in the Vivid theme (Azure accent), then back to the default (Classic theme, formal).
async function captureVivid(state, lang, written) {
  setSettings({ theme: 'vivid', themeAccent: 'azure' });
  await capture(state, lang, written);
  setSettings({ theme: DEFAULT_THEME });
}

// theme: Settings › General with the theme choice, after clicking every tile for real (renderer ->
// IPC -> config): Calm, then Vivid (with the Rose accent clicked for real and back to Azure), then
// Classic (formal) last, so the run continues in the default theme. Classic holds the Effects switch
// off and disabled but keeps the stored value and is the only theme without the light canvas; the
// accent row shows only in Vivid.
async function smokeThemeChoice(lang, written) {
  const probe = () => testHook(`(() => {
    const island = document.getElementById('island');
    const fx = document.querySelector('.sgroup[data-group="general"] .switch[data-setting="effects"]');
    const checked = [...document.querySelectorAll('#themeSeg button[aria-checked="true"]')].map((b) => b.dataset.themeChoice);
    const accents = [...document.querySelectorAll('#accentSeg button[aria-checked="true"]')].map((b) => b.dataset.accentChoice);
    const canvas = document.getElementById('fxPanel');
    const row = document.getElementById('accentRow');
    return JSON.stringify({
      order: [...document.querySelectorAll('#themeSeg [data-theme-choice]')].map((b) => b.dataset.themeChoice),
      island: island.dataset.theme, html: document.documentElement.dataset.theme, checked,
      accent: island.dataset.accent, htmlAccent: document.documentElement.dataset.accent, accents,
      accentRow: Boolean(row && !row.hidden && row.offsetHeight > 0),
      fxDisabled: fx.disabled, fxChecked: fx.getAttribute('aria-checked'),
      canvas: canvas ? getComputedStyle(canvas).display : null,
      hint: document.getElementById('effectsHint').textContent
    });
  })()`);
  const click = (value) => testHook(`(() => {
    const b = document.querySelector('#themeSeg button[data-theme-choice="${value}"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const clickAccent = (value) => testHook(`(() => {
    const b = document.querySelector('#accentSeg button[data-accent-choice="${value}"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const waitFor = async (key, value) => {
    const until = Date.now() + 3000;
    while (Date.now() < until && ctx.config.get()[key] !== value) await delay(40);
    sendStateNow();
    await delay(120);
  };
  const waitTheme = (value) => waitFor('theme', value);
  const effectsBefore = ctx.config.get().effects;
  await smokeScrollSettings('theme');
  if (!(await click('calm'))) throw new Error('the theme choice is missing');
  await waitTheme('calm');
  const calm = JSON.parse(await probe());
  if (ctx.config.get().theme !== 'calm' || calm.island !== 'calm' || calm.html !== 'calm' || calm.checked.join() !== 'calm' ||
    calm.fxDisabled || calm.canvas === 'none' || calm.accentRow) {
    throw new Error(`choosing Calm did not apply: ${JSON.stringify(calm)}`);
  }
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-settings-theme-calm', lang, []);
  await click('vivid');
  await waitTheme('vivid');
  const vivid = JSON.parse(await probe());
  if (ctx.config.get().theme !== 'vivid' || vivid.island !== 'vivid' || vivid.html !== 'vivid' || vivid.checked.join() !== 'vivid' ||
    vivid.fxDisabled || vivid.canvas === 'none' || !vivid.accentRow || vivid.accent !== 'azure' || vivid.htmlAccent !== 'azure' ||
    vivid.accents.join() !== 'azure') {
    throw new Error(`choosing Vivid did not apply: ${JSON.stringify(vivid)}`);
  }
  if (ctx.config.get().effects !== effectsBefore) throw new Error('switching themes changed the stored Effects value');
  // Settings › General in Vivid, so the colour theme stays covered.
  await capture('vivid-settings', lang, written);

  // The accent swatches (Vivid only): Rose clicked for real, captured, then back to Azure.
  await smokeScrollSettings('accent');
  if (!(await clickAccent('rose'))) throw new Error('the accent choice is missing');
  await waitFor('themeAccent', 'rose');
  const rose = JSON.parse(await probe());
  if (ctx.config.get().themeAccent !== 'rose' || rose.accent !== 'rose' || rose.htmlAccent !== 'rose' || rose.accents.join() !== 'rose') {
    throw new Error(`choosing the Rose accent did not apply: ${JSON.stringify(rose)}`);
  }
  await capture('vivid-accent-rose', lang, written);
  setSettings({ themeAccent: 'azure' });
  await waitFor('themeAccent', 'azure');
  console.log(`[vortex-smoke] accent (${lang}): Rose applied through Settings, back to Azure`);

  // Classic (formal) last: scroll back up first, the accent row disappears in Classic and the
  // layout jumps.
  await smokeScrollSettings('theme');
  await click('formal');
  await waitTheme('formal');
  await smokeScrollSettings('theme');
  const formal = JSON.parse(await probe());
  if (ctx.config.get().theme !== 'formal' || formal.island !== 'formal' || formal.html !== 'formal' || formal.checked.join() !== 'formal' ||
    !formal.fxDisabled || formal.fxChecked !== 'false' || formal.canvas !== 'none' || formal.accentRow) {
    throw new Error(`choosing Classic did not apply: ${JSON.stringify(formal)}`);
  }
  if (formal.order.join() !== 'formal,vivid,calm') throw new Error(`the theme tiles are out of order: ${formal.order.join()}`);
  if (ctx.config.get().effects !== effectsBefore) throw new Error('switching themes changed the stored Effects value');
  console.log(`[vortex-smoke] theme (${lang}): Calm, Vivid and Classic applied through Settings; Effects locked only in Classic (stored ${effectsBefore}); hint "${formal.hint}"`);
  // Settings › General in Classic, the default, with the theme row in view.
  await capture('settings-theme', lang, written);
}

// ---------- Smoke: v0.2 scenes (fake data only; no helper process, no network) ----------

const SMOKE_NOW = new Date(2026, 10, 1, 14, 32, 0).getTime(); // a fixed clock for stable screenshots

// A small BGRA bitmap rendered by `paint(x, y) -> [r, g, b, a]`, as a PNG data URL.
function bitmapDataUrl(size, paint) {
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const i = (y * size + x) * 4;
      buf[i] = b;
      buf[i + 1] = g;
      buf[i + 2] = r;
      buf[i + 3] = a;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size }).toDataURL();
}

// Fake album art: a violet-to-coral gradient with a soft sun.
function smokeArt() {
  const n = 96;
  return bitmapDataUrl(n, (x, y) => {
    const t = (x + y) / (2 * n);
    let r = Math.round(88 + (255 - 88) * t);
    let g = Math.round(60 + (120 - 60) * t);
    let b = Math.round(200 + (110 - 200) * t);
    const d = Math.hypot(x - n * 0.62, y - n * 0.42);
    if (d < n * 0.2) {
      r = 255;
      g = 214;
      b = 140;
    }
    if (y > n * 0.72) {
      r = Math.round(r * 0.55);
      g = Math.round(g * 0.55);
      b = Math.round(b * 0.7);
    }
    return [r, g, b, 255];
  });
}

// Fake app icon: a colored circle (generic, no real logos).
function smokeIcon([cr, cg, cb]) {
  const n = 32;
  return bitmapDataUrl(n, (x, y) => {
    const d = Math.hypot(x - 15.5, y - 15.5);
    const a = d <= 14 ? 255 : d <= 15 ? Math.round(255 * (15 - d)) : 0;
    return [cr, cg, cb, a];
  });
}

// clipboard: a fake 32 px thumbnail for the smoke rows: a soft landscape (sky, hill) whose tint follows the id.
function smokeClipThumb(id) {
  const n = 32;
  const warm = parseInt(String(id).slice(-2), 16) % 2 === 0;
  return bitmapDataUrl(n, (x, y) => {
    const hill = y > 20 - Math.round(4 * Math.sin((x / n) * Math.PI));
    if (hill) return warm ? [86, 120, 92, 255] : [70, 96, 128, 255];
    const t = y / n;
    return warm
      ? [Math.round(240 - 60 * t), Math.round(170 - 40 * t), Math.round(120 + 30 * t), 255]
      : [Math.round(120 + 40 * t), Math.round(160 + 30 * t), Math.round(220 - 20 * t), 255];
  });
}

function smokeWeather(lang) {
  const tr = lang === 'tr';
  const fake = {
    location: { name: tr ? 'İstanbul' : 'Istanbul', country: tr ? 'Türkiye' : 'Türkiye' },
    current: { temp: 14, feels: 12, code: 2, isDay: true, wind: 18, humidity: 72 },
    daily: [
      { date: '2026-11-01', code: 2, max: 16, min: 9 },
      { date: '2026-11-02', code: 61, max: 13, min: 8 },
      { date: '2026-11-03', code: 3, max: 12, min: 7 },
      { date: '2026-11-04', code: 0, max: 15, min: 6 }
    ],
    updatedAt: SMOKE_NOW - 5 * 60 * 1000
  };
  // Prefer the real module's shaping (icons derived from WMO codes) without starting it.
  try {
    const w = require('./weather').createWeather({ getConfig: () => ({}), getLanguage: () => lang });
    if (typeof w.setData === 'function') {
      w.setData(fake);
      const st = w.getState();
      if (st && st.status === 'ok') return { ...st, stale: false };
    }
  } catch (err) {
    console.warn('[vortex-smoke] weather module shaping unavailable:', errMessage(err));
  }
  const iconFor = (code, day) => ({ 0: day ? 'clear-day' : 'clear-night', 2: day ? 'partly-day' : 'partly-night', 3: 'cloudy', 61: 'rain' })[code] || 'cloudy';
  return {
    status: 'ok',
    updatedAt: fake.updatedAt,
    stale: false,
    location: fake.location,
    current: { ...fake.current, icon: iconFor(fake.current.code, true) },
    daily: fake.daily.map((d) => ({ ...d, icon: iconFor(d.code, true) }))
  };
}

// The state every smoke scene starts from: clock + weather, a volume reading, no music, no toasts.
function smokeBaseline(lang) {
  return {
    media: { available: true, featured: null, sessions: [] },
    volume: { available: true, level: 42, muted: false, device: lang === 'tr' ? 'Hoparlör (Realtek Audio)' : 'Speakers (Realtek Audio)' },
    weather: smokeWeather(lang),
    notifications: { available: true, access: 'Allowed', items: [], unread: 0 },
    ytmusic: 'connected',
    spotify: { configured: true, connected: true, user: 'Batu', error: null },
    art: null,
    // limits: fake usage below the first warning, judged by the fixed smoke clock (the limits
    // scenes swap in their own numbers)
    usage: smokeUsage('quiet'),
    now: SMOKE_NOW
  };
}

function smokeTrack(lang) {
  const tr = lang === 'tr';
  return {
    id: 'Spotify.exe',
    app: 'Spotify',
    title: tr ? 'Gece Yarısı Sahil Yolu' : 'Midnight Coastline Drive',
    artist: 'Lumo & The Night Owls',
    album: tr ? 'Mavi Saatler' : 'Blue Hours',
    status: 'playing',
    position: 72,
    duration: 214,
    updatedAt: Date.now(),
    canPrev: true,
    canNext: true,
    canPlayPause: true,
    canSeek: true,
    hasArt: true
  };
}

// Canned music search results (no network); the first one has a cover.
function smokeSearchResults(lang) {
  const tr = lang === 'tr';
  return [
    { videoId: 'smoke1', title: tr ? 'Gece Yarısı Sahil Yolu' : 'Midnight Coastline Drive', artist: 'Lumo & The Night Owls', duration: '3:34', thumbnail: ctx.fake && ctx.fake.art },
    { videoId: 'smoke2', title: tr ? 'Gece Treni' : 'Midnight Train', artist: 'Velvet Static', duration: '4:05' },
    { videoId: 'smoke3', title: tr ? 'Gece Mavisi' : 'Midnight Blue', artist: 'Mori & the Tide', duration: '2:48' },
    { videoId: 'smoke4', title: tr ? 'Gece Lambası' : 'Midnight Lamp', artist: 'Paper Lanterns', duration: '3:12' }
  ];
}

function smokeNotifications(lang) {
  const tr = lang === 'tr';
  // Ids differ per language (the renderer never peeks an id twice); times are relative to the real
  // clock because "6 min ago" is computed from it.
  const base = tr ? 9100 : 9000;
  const now = Date.now();
  const icon = {
    chat: smokeIcon([37, 211, 102]),
    voice: smokeIcon([88, 101, 242]),
    mail: smokeIcon([0, 120, 212])
  };
  return [
    {
      id: base + 3, appId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App', app: 'WhatsApp',
      title: 'Efe', body: tr ? 'Akşam maça geliyor musun? 7 gibi sahadayız.' : 'Coming to the match tonight? We will be at the pitch around 7.',
      time: now - 40 * 1000, icon: icon.chat, read: false
    },
    {
      id: base + 2, appId: 'com.squirrel.Discord.Discord', app: 'Discord',
      title: tr ? 'Selim • #proje' : 'Selim • #project', body: tr ? 'Yeni sürüm hazır, bir göz atar mısın?' : 'The new build is ready, can you take a look?',
      time: now - 6 * 60 * 1000, icon: icon.voice, read: false
    },
    {
      id: base + 1, appId: 'microsoft.windowscommunicationsapps_8wekyb3d8bbwe!microsoft.windowslive.mail', app: tr ? 'Posta' : 'Mail',
      title: tr ? 'Okul duyurusu' : 'School announcement', body: tr ? 'Proje teslim tarihi 22 Ekim Perşembe.' : 'The project is due on Thursday, 22 October.',
      time: now - 52 * 60 * 1000, icon: icon.mail, read: true
    }
  ];
}

// Real files in the smoke data folder, dropped into the real drawer store (as the preload would):
// a PDF, a picture, a folder and a document that is deleted afterwards so it shows as missing.
function smokeDrawerFiles(lang) {
  if (!ctx.drawer) return;
  const tr = lang === 'tr';
  const dir = path.join(app.getPath('userData'), 'smoke-drawer', lang);
  fs.mkdirSync(dir, { recursive: true });
  const file = (name, bytes) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.alloc(bytes, 32));
    return p;
  };
  const folder = path.join(dir, tr ? 'Sunum' : 'Slides');
  fs.mkdirSync(folder, { recursive: true });
  const gone = file(tr ? 'eski-taslak.docx' : 'old-draft.docx', 18 * 1024);
  ctx.drawer.add([
    file(tr ? 'Proje-raporu.pdf' : 'Project-report.pdf', 1370 * 1024),
    file(tr ? 'ekran-goruntusu.png' : 'screenshot.png', 248 * 1024),
    folder,
    gone
  ]);
  fs.unlinkSync(gone);
  ctx.drawer.refresh();
}

async function smokeTestHook(name, ...args) {
  return testHook(`(() => {
    const t = window.__vortexTest;
    const fn = t && t[${JSON.stringify(name)}];
    if (typeof fn !== 'function') return 'absent';
    const r = fn.apply(t, ${JSON.stringify(args)});
    return r && typeof r.then === 'function' ? r.then(() => 'ok') : 'ok';
  })()`);
}

// Switches the expanded panel's tab: the renderer hook when present, else a click on the tab button.
async function smokeTab(tab) {
  const via = await testHook(`(() => {
    const tab = ${JSON.stringify(tab)};
    const t = window.__vortexTest;
    if (t && typeof t.setTab === 'function') { t.setTab(tab); return 'setTab'; }
    const el = document.querySelector('[data-tab="' + tab + '"]');
    if (el) { el.click(); return 'click'; }
    return 'absent';
  })()`);
  if (via === 'absent') console.warn(`[vortex-smoke] no way to open the ${tab} tab (setTab hook / [data-tab])`);
  await delay(120);
}

async function smokeScrollSettings(which) {
  const via = await smokeTestHook('scrollSettings', which);
  if (via !== 'ok') console.warn(`[vortex-smoke] could not scroll settings to ${which} (${JSON.stringify(via)})`);
  await delay(120);
}

async function smokeScrollSettingsV2() {
  const via = await testHook(`(() => {
    const t = window.__vortexTest;
    if (t && typeof t.scrollSettings === 'function') { t.scrollSettings('v2'); return 'hook'; }
    const target = document.querySelector('[data-section="weather"], [data-settings-section="weather"], #settingsWeather');
    if (target) { target.scrollIntoView({ block: 'start' }); return 'section'; }
    const root = document.getElementById('viewSettings') || document.body;
    const all = [root, ...root.querySelectorAll('*')].filter((n) => n.scrollHeight > n.clientHeight + 4);
    if (!all.length) return 'none';
    const box = all.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
    box.scrollTop = box.scrollHeight;
    return 'bottom';
  })()`);
  if (via === 'none') console.warn('[vortex-smoke] settings view does not scroll; capturing as is');
  await delay(120);
}

// v0.5: the idle pill with each "Next to the clock" choice, on a Wednesday ("Çarşamba") and with the
// longest day names (Wednesday / Cumartesi), then the Settings row with its live samples.
const SMOKE_WEDNESDAY = new Date(2026, 10, 4, 15, 50, 0).getTime();
const SMOKE_SATURDAY = new Date(2026, 10, 7, 9, 5, 0).getTime();
const PILL_DATE_SHOTS = ['short', 'weekday', 'numeric', 'weekdayOnly', 'weather'];

async function smokePillDates(lang, written) {
  await smokeTestHook('setNow', SMOKE_WEDNESDAY);
  for (const format of PILL_DATE_SHOTS) {
    setSettings({ pillDate: format });
    await capture(`pill-date-${format}`, lang, written);
  }
  await smokeTestHook('setNow', SMOKE_SATURDAY);
  setSettings({ pillDate: 'weekdayOnly' });
  await capture('pill-date-weekdayOnly-sat', lang, written);
  setSettings({ pillDate: 'weekday' });
  await setView('settings');
  await smokeScrollSettings('pillDate');
  await capture('settings-pill-date', lang, written);
  await setView('compact');
  setSettings({ pillDate: 'short' });
  await smokeTestHook('setNow', SMOKE_NOW);
}

async function smokeV2(lang, written) {
  await resetPipeline(); // no Claude sessions: the v0.2 pills are not outranked by agent states
  ctx.fake = smokeBaseline(lang);
  ctx.artSent.clear();
  sendStateNow();
  await setView('compact');
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await capture('idle-clock', lang, written);
  await smokePillDates(lang, written);

  const track = smokeTrack(lang);
  ctx.fake.art = smokeArt();
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  sendArt(track.id, ctx.fake.art);
  await capture('music-pill', lang, written);

  ctx.fake.volume = { ...ctx.fake.volume, level: 64 };
  sendStateNow();
  signalRenderer({ type: 'volume', level: 64, muted: false });
  await capture('volume-osd', lang, written);
  await delay(1700); // let the 1.5 s OSD end so the peek is not hidden behind it

  const items = smokeNotifications(lang);
  const [latest, second] = items;
  ctx.fake.notifications = { available: true, access: 'Allowed', items: [latest, second], unread: 2 };
  sendStateNow();
  signalRenderer({ type: 'notification', ...second });
  signalRenderer({ type: 'notification', ...latest });
  await capture('notification-peek', lang, written);
  await smokeTestHook('clearPeek');

  ctx.fake.notifications = { available: true, access: 'Allowed', items, unread: 2 };
  await setView('expanded');
  await smokeTab('home');
  await captureSizes('home-tab', lang, written);
  await captureCalm('calm-home', lang, written);
  await captureVivid('vivid-home', lang, written);
  // theme: the other two Vivid accents on Home (not counted scenes).
  if (process.env.VORTEX_SMOKE_EXTRA) {
    for (const accent of ['violet', 'teal']) {
      setSettings({ theme: 'vivid', themeAccent: accent });
      await capture(`extra-vivid-accent-${accent}`, lang, []);
    }
    setSettings({ theme: DEFAULT_THEME, themeAccent: 'azure' });
  }
  await smokeTab('music');
  await captureSizes('music-tab', lang, written);
  // Effects: the still CSS fallback (as without WebGL), then the Effects switch off. Both in Vivid:
  // the Classic theme (the default) has no light, so there both would equal music-tab.
  setSettings({ theme: 'vivid' });
  await testHook("(() => { const i = document.getElementById('island'); i.classList.remove('fx-gl'); i.classList.add('fx-static'); return true; })()");
  await capture('music-fx-static', lang, written);
  await testHook("(() => { const i = document.getElementById('island'); i.classList.remove('fx-static'); i.classList.add('fx-gl'); return true; })()");
  setSettings({ effects: false });
  await capture('music-effects-off', lang, written);
  setSettings({ effects: true });
  setSettings({ theme: DEFAULT_THEME });
  await smokeTestHook('musicSourceMenu', true);
  await capture('music-sources', lang, written);
  await smokeTestHook('musicSourceMenu', false);
  await smokeTestHook('musicSearch', lang === 'tr' ? 'gece' : 'midnight', smokeSearchResults(lang));
  await captureSizes('music-search', lang, written);
  await smokeTestHook('musicSearchOff');
  await smokeTab('notifications');
  await captureSizes('notifications-tab', lang, written);
  if (ctx.drawer) ctx.drawer.clear();
  await smokeTab('drawer');
  await captureSizes('drawer-tab', lang, written);
  await smokeTestHook('drawerDragOver', true);
  await capture('drawer-dragover', lang, written);
  await smokeTestHook('drawerDragOver', false);
  smokeDrawerFiles(lang);
  sendStateNow();
  await delay(300); // the tiles ask main for their Windows file icons
  await captureSizes('drawer-files', lang, written);
  if (ctx.drawer) ctx.drawer.clear();
  ctx.fake.media = { available: true, featured: null, sessions: [] };
  sendStateNow();
  await smokeTab('music');
  await captureSizes('music-empty', lang, written);
  await smokeTab('home');

  await setView('settings');
  await smokeScrollSettingsV2();
  await capture('settings-v2', lang, written);
  await setView('compact');
}

// ---------- Smoke: Codex scenes ----------

const CODEX_SCENE = {
  en: { promptClaude: 'Add a dark mode toggle to the settings page', promptCodex: 'Release the preview build to staging' },
  tr: { promptClaude: 'Ayarlar sayfasına karanlık mod anahtarı ekle', promptCodex: 'Önizleme sürümünü test ortamına yayınla' }
};

// One working Claude Code session and one Codex session waiting on a Bash approval (badges on both
// cards), then the same Codex approval sent through the real hook server on /vortex-hook/codex.
async function smokeCodex(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  const { normalizeCodexEvent } = require('./codex-events');
  const text = CODEX_SCENE[lang];
  const A = `smoke-claude-${lang}`;
  const C = `smoke-codex-${lang}`;
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdC = 'C:\\dev\\web-shop';
  const codex = (event) => ctx.store.handle(normalizeCodexEvent({ session_id: C, cwd: cwdC, turn_id: 'turn-1', ...event }));
  const claude = (event) => feed({ session_id: A, cwd: cwdA, agent: 'claude', ...event });

  claude({ hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5' });
  claude({ hook_event_name: 'UserPromptSubmit', prompt: text.promptClaude });
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  claude({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a1' });

  codex({ hook_event_name: 'SessionStart', source: 'startup', model: 'gpt-6.1-sol' });
  codex({ hook_event_name: 'UserPromptSubmit', prompt: text.promptCodex });
  codex({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: 'c1' });
  codex({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: 'c1' });
  const deploy = { command: 'npm run deploy -- --env staging' };
  codex({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: deploy, tool_use_id: 'c2' });

  await setView('compact');
  sendStateNow();
  await delay(SETTLE_MS);
  const pill = await testHook("(() => { const n = document.getElementById('pillTitle'); const m = document.getElementById('pillSub'); return (n ? n.textContent : '') + ' | ' + (m ? m.textContent : ''); })()");
  console.log(`[vortex-smoke] codex pill (${lang}): ${JSON.stringify(pill)}`);
  if (typeof pill !== 'string' || !pill.includes('Codex · web-shop')) throw new Error(`pill does not name the agent: ${JSON.stringify(pill)}`);

  await setView('expanded');
  await smokeTab('claude');
  await capture('codex-cards', lang, written);
  await setView('compact');

  // The approval itself, through the real hook server on the Codex route.
  const permission = {
    hook_event_name: 'PermissionRequest', session_id: C, cwd: cwdC, turn_id: 'turn-1',
    transcript_path: '', permission_mode: 'default', tool_name: 'Bash', tool_input: deploy, tool_use_id: 'c2'
  };
  const reply = postHook(permission, '/vortex2-hook/codex');
  const pending = await waitForPending(C, 3000);
  if (!pending) throw new Error('the Codex route did not create a pending request');
  if (pending.agent !== 'codex') throw new Error(`pending request agent is ${pending.agent}`);
  await setView('expanded');
  await smokeTab('claude');
  await capture('codex-permission', lang, written);
  ctx.server.decide(pending.id, 'allow');
  const answer = await withTimeout(reply, 5000, 'Codex permission reply');
  const want = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
  if (!answer || answer.body !== want) throw new Error(`unexpected Codex decision body: ${JSON.stringify(answer)}`);
  await setView('compact');

  // Connect and disconnect Codex against the smoke copy of hooks.json (VORTEX_CODEX_HOOKS points
  // into the temporary data folder). VORTEX_SMOKE_EXTRA also captures the connected Settings row
  // (not one of the counted scenes).
  const connected = await connectCodex();
  if (!connected || connected.error || !connected.codex || !connected.codex.installed || !connected.codex.upToDate) {
    throw new Error(`Codex connect failed in smoke: ${JSON.stringify(connected)}`);
  }
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await setView('settings');
    await smokeScrollSettings('codex');
    await captureSizes('extra-settings-codex-connected', lang, []);
    // History rows with both agent badges.
    codex({ hook_event_name: 'Stop', last_assistant_message: 'Deployed to staging.' });
    codex({ hook_event_name: 'SessionEnd', reason: 'exit' });
    claude({ hook_event_name: 'Stop', last_assistant_message: 'Done.' });
    claude({ hook_event_name: 'SessionEnd', reason: 'other' });
    await setView('expanded');
    await smokeTab('claude');
    await captureSizes('extra-history', lang, []);
    await setView('compact');
  }
  const gone = await disconnectCodex();
  if (!gone || gone.error || gone.codex.installed) throw new Error(`Codex disconnect failed in smoke: ${JSON.stringify(gone)}`);
}

// ---------- Smoke: limits backend (no screenshots) ----------

// Fake limits, all judged at SMOKE_NOW. The default: Claude 5-hour 64 % and weekly 31 %, Codex on
// the free plan with one 30-day window at 8 %, all fresh. Variants: 'quiet' (5-hour at 24 %, below
// every warning; the baseline of the other scenes), 'alert' (5-hour at 80 %), 'sleep' (5-hour at
// 92 %, so Lumo sleeps), 'stale' (Claude last heard from 42 min ago, Codex signed out), 'renew'
// (weekly at 62 %, renewing in exactly two days: the renewal reminder scene) and 'fresh'
// (celebrate: 5-hour and weekly both at 3 %, the look right after a renewal).
function smokeUsage(variant) {
  const H = 60 * 60 * 1000;
  const five = { quiet: 24, alert: 80, sleep: 92, fresh: 3 }[variant] || 64;
  // pace: 'out' keeps the 5-hour at 64 % but the weekly at 70 %, so the estimate says it runs out.
  // renew: 'renew' puts the weekly 2 days before renewal so the reminder scene fires.
  const weekly = variant === 'renew'
    ? { kind: 'weekly', usedPct: 62, resetsAt: SMOKE_NOW + 2 * 24 * H, windowMins: 10080 }
    : variant === 'fresh'
      ? { kind: 'weekly', usedPct: 3, resetsAt: SMOKE_NOW + 7 * 24 * H, windowMins: 10080 }
      : { kind: 'weekly', usedPct: variant === 'out' ? 70 : 31, resetsAt: SMOKE_NOW + 3 * 24 * H + 5 * H, windowMins: 10080 };
  const usage = {
    claude: {
      agent: 'claude', source: 'statusline', status: 'ok', plan: null, blocked: false,
      fiveHour: { kind: 'fiveHour', usedPct: five, resetsAt: SMOKE_NOW + 2 * H + 18 * 60 * 1000, windowMins: 300 },
      weekly,
      other: [], updatedAt: SMOKE_NOW - 60 * 1000, checkedAt: SMOKE_NOW - 3000
    },
    codex: {
      agent: 'codex', source: 'app-server', status: 'ok', plan: 'free', blocked: false,
      fiveHour: null, weekly: null,
      other: [{ kind: 'days', usedPct: 8, resetsAt: SMOKE_NOW + 21 * 24 * H, windowMins: 43200 }],
      updatedAt: SMOKE_NOW - 4 * 60 * 1000, checkedAt: SMOKE_NOW - 4 * 60 * 1000
    }
  };
  if (variant === 'stale') {
    usage.claude.updatedAt = SMOKE_NOW - 42 * 60 * 1000;
    usage.claude.checkedAt = usage.claude.updatedAt;
    usage.codex = {
      agent: 'codex', source: 'app-server', status: 'not-logged-in', plan: null, blocked: false,
      fiveHour: null, weekly: null, other: [], updatedAt: null, checkedAt: SMOKE_NOW - 2 * 60 * 1000
    };
  }
  return usage;
}

// history: fake samples for the pace scenes, judged at SMOKE_NOW. Claude's weekly window (reset in
// 3 d 5 h, so it started 3 d 19 h ago) gets a sample every 6 h over the last six days, rising
// linearly to 31 % ('fits', about 43 % to spare) or to 70 % ('out': runs out about 1.6 days later,
// Tuesday morning). Days before the window start carry the previous window's reset time. Codex's
// 30-day window gets three flat samples at 8 %.
function smokeHistory(variant) {
  const H = 60 * 60 * 1000;
  const DAY = 24 * H;
  const u = smokeUsage(variant === 'out' ? 'out' : undefined);
  const weekly = u.claude.weekly;
  const windowStart = weekly.resetsAt - weekly.windowMins * 60 * 1000;
  const prevResetsAt = weekly.resetsAt - 7 * DAY;
  const prevStart = prevResetsAt - 7 * DAY;
  const claude = [];
  for (let t = SMOKE_NOW - 6 * DAY; t <= SMOKE_NOW; t += 6 * H) {
    if (t < windowStart) {
      // The previous window: 40 % at its start, climbing to 86 % just before it reset.
      const pct = 40 + 46 * (t - prevStart) / (7 * DAY);
      claude.push({ t, usedPct: Math.round(pct * 10) / 10, resetsAt: prevResetsAt });
    } else {
      const pct = weekly.usedPct * (t - windowStart) / (SMOKE_NOW - windowStart);
      claude.push({ t, usedPct: Math.round(pct * 10) / 10, resetsAt: weekly.resetsAt });
    }
  }
  const days = u.codex.other[0];
  const codex = [SMOKE_NOW - 2 * DAY, SMOKE_NOW - DAY, SMOKE_NOW].map((t) => ({ t, usedPct: days.usedPct, resetsAt: days.resetsAt }));
  return { 'claude:weekly:10080': claude, 'codex:days:43200': codex };
}

// pace: two captures of the Limits page scrolled to the 7-day chart, with the weekly estimate
// saying it fits (31 %) and that it runs out (70 %). The "runs out" line is checked by text.
async function smokePace(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.usage = smokeUsage();
  ctx.fake.history = smokeHistory('fits');
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('expanded');
  await smokeTab('usage');
  sendStateNow();
  await delay(120);
  const chartInfo = async () => testHook(`(() => {
    const charts = [...document.querySelectorAll('#viewUsage .uchart')];
    const pace = [...document.querySelectorAll('#viewUsage .urow__pace')].map((n) => n.textContent);
    const bars = charts.length ? charts[0].querySelectorAll('.uchart__bar').length : 0;
    const labels = charts.length ? [...charts[0].querySelectorAll('.uchart__label')].map((n) => n.textContent) : [];
    const title = charts.length ? (charts[0].querySelector('title') || {}).textContent : '';
    return JSON.stringify({ charts: charts.length, bars, labels, title, pace });
  })()`);
  const fitsScroll = await testHook("window.__vortexTest.scrollUsage('chart')");
  const fits = JSON.parse(await chartInfo());
  console.log(`[vortex-smoke] pace fits (${lang}): scroll ${fitsScroll} ${JSON.stringify(fits)}`);
  const fitsText = t('pace.fits', { pct: '\u0000' }).split('\u0000')[0];
  if (fits.charts !== 2 || fits.bars !== 7 || fits.labels.length !== 7 || !fits.title) throw new Error(`the 7-day chart is missing: ${JSON.stringify(fits)}`);
  if (!fits.pace.length || !fits.pace[0].startsWith(fitsText)) throw new Error(`the pace line does not say it fits: ${JSON.stringify(fits.pace)}`);
  await capture('usage-pace-fits', lang, written);

  ctx.fake.usage = smokeUsage('out');
  ctx.fake.history = smokeHistory('out');
  sendStateNow();
  await delay(120);
  await testHook("window.__vortexTest.scrollUsage('chart')");
  const out = JSON.parse(await chartInfo());
  console.log(`[vortex-smoke] pace out (${lang}): ${JSON.stringify(out)}`);
  const outText = t('pace.runsOut', { when: '\u0000', renew: '\u0000' }).split('\u0000')[0];
  if (!out.pace.length || !out.pace[0].startsWith(outText)) throw new Error(`the pace line does not say it runs out: ${JSON.stringify(out.pace)}`);
  await capture('usage-pace-out', lang, written);

  await setView('compact');
  ctx.fake.history = null;
  ctx.fake.usage = smokeUsage('quiet');
  sendStateNow();
}

function runShell(file, args, input, ms = 10000) {
  return new Promise((resolve) => {
    const { spawn } = require('node:child_process');
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    const timer = setTimeout(() => child.kill(), ms);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', () => {});
    child.on('error', () => resolve({ code: -1, stdout: '' }));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString('utf8') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// Connects the status-line tap to the smoke copy of Claude Code's settings.json, runs the real
// installed tap command through Git Bash with a status-line payload, checks the numbers arrive
// in the usage store and on the session, then disconnects and checks the file is byte-identical.
async function smokeLimits(lang) {
  const settingsPath = process.env.VORTEX_CLAUDE_SETTINGS;
  const userData = path.resolve(app.getPath('userData'));
  if (!settingsPath || !path.resolve(settingsPath).startsWith(userData + path.sep)) {
    console.warn('[vortex-smoke] VORTEX_CLAUDE_SETTINGS is outside the smoke folder; the status-line check is skipped');
    return;
  }
  const original = { type: 'command', command: 'echo vortex-smoke-status', refreshInterval: 3 };
  const fixture = JSON.stringify({ model: 'opus', statusLine: original, theme: 'dark' }, null, 2) + '\n';
  fs.writeFileSync(settingsPath, fixture);

  const on = await connectStatusline(false);
  if (!on || on.error || on.statuslineState !== 'installed' || !on.statusline.installed || !on.statusline.upToDate) {
    throw new Error(`status-line connect failed in smoke: ${JSON.stringify(on)}`);
  }
  if (!ctx.config.get().statuslineTapInstalled) throw new Error('statuslineTapInstalled was not set');

  const sid = `smoke-limits-${lang}`;
  feed({ hook_event_name: 'SessionStart', session_id: sid, cwd: 'C:\\dev\\vortex-demo', source: 'startup' });
  const { findBash } = require('./statusline-installer');
  const bash = findBash();
  const command = JSON.parse(fs.readFileSync(settingsPath, 'utf8')).statusLine.command;
  const resets = Math.round((Date.now() + 2 * 60 * 60 * 1000) / 1000);
  const payload = JSON.stringify({
    session_id: sid, model: { display_name: 'Opus' },
    context_window: { used_percentage: 41.6 },
    cost: { total_cost_usd: 1.8, total_duration_ms: 2520000, total_api_duration_ms: 600000 },
    rate_limits: { five_hour: { used_percentage: 12, resets_at: resets }, seven_day: { used_percentage: 7, resets_at: resets + 86400 } }
  });
  if (bash !== 'bash' && fs.existsSync(bash)) {
    const out = await runShell(bash, ['-c', command], payload);
    if (out.code !== 0 || out.stdout !== 'vortex-smoke-status\n') throw new Error(`tap output changed: ${JSON.stringify(out)}`);
  } else {
    console.warn('[vortex-smoke] Git Bash not found; posting the status line directly');
    postHook(JSON.parse(payload), '/vortex-statusline');
  }
  const until = Date.now() + 3000;
  let five = null;
  while (Date.now() < until) {
    five = ctx.usage.get().claude.fiveHour;
    if (five) break;
    await delay(30);
  }
  if (!five || five.usedPct !== 12 || five.windowMins !== 300) throw new Error(`status line did not reach the usage store: ${JSON.stringify(five)}`);
  const session = buildState().sessions.find((s) => s.id === sid);
  if (!session || session.contextPct !== 41.6 || session.costUsd !== 1.8 || session.durationMs !== 2520000) {
    throw new Error(`status-line extras missing on the session: ${JSON.stringify(session)}`);
  }
  console.log(`[vortex-smoke] status line (${lang}): tap ok, 5-hour ${five.usedPct}%, context ${session.contextPct}%`);

  const off = await disconnectStatusline();
  if (!off || off.error || off.statuslineState !== 'restored' || off.statusline.installed) {
    throw new Error(`status-line disconnect failed in smoke: ${JSON.stringify(off)}`);
  }
  if (fs.readFileSync(settingsPath, 'utf8') !== fixture) throw new Error('settings.json is not byte-identical after disconnect');
  feed({ hook_event_name: 'SessionEnd', session_id: sid });
  ctx.usage.clear();
  runLimits();
}

// ---------- Smoke: limits UI ----------

// A Claude Code session with status-line extras (context, time, cost) for the Agents tab, and one that
// finished with a Markdown reply (the last message preview).
const LIMITS_SCENE = {
  en: {
    prompt: 'Refactor the settings store',
    done: '## Summary\n- Moved the store to `settings-store.js`\n- **All 58 tests pass**, and the old cache is gone.\n\nNext: wire the new store into the tray.'
  },
  tr: {
    prompt: 'Ayar deposunu yeniden düzenle',
    done: '## Özet\n- Depo `settings-store.js` dosyasına taşındı\n- **58 testin hepsi geçti**, eski önbellek kaldırıldı.\n\nSıradaki: yeni depoyu tepsiye bağla.'
  }
};

// Seven captures: the Limits page fresh and stale, the pill badge at 64 % and at 92 % (Lumo asleep),
// a limit warning on the pill at 80 %, the Limits page with the sleep banner and Settings > Limits.
// Fake numbers only; the warning reaches the renderer the way main delivers a real one.
// Plus two (countdown / celebrate): the closed pill counting down to the 5-hour renewal, and the
// renewed card with a happy Lumo after a renewal signal.
// tabs: the number of tabs in the dock (7 with the timer; 8 with the clipboard, 9 with notes).
const EXPECTED_TABS = 11;

// tabs: the Compact dock holds its tabs: none cut or overflowing, clear of the speaker (right) and
// the gear (left), and no active label cut. Every shown tab is made active once, so each label is
// measured in the capsule; then the tab that was open comes back. `shown` = the visible tab count.
async function smokeDockCheck(lang, shown, size = 'classic') {
  const dock = await testHook(`(() => {
    const t = window.__vortexTest;
    const bar = document.getElementById('tabBar');
    const all = [...bar.querySelectorAll('[data-tab]')];
    const tabs = all.filter((b) => !b.hidden);
    const open = (bar.querySelector('[aria-selected="true"]') || tabs[0]).dataset.tab;
    const vol = document.getElementById('btnVolume').getBoundingClientRect();
    const gear = document.getElementById('dockSettings').getBoundingClientRect();
    const out = { tabs: all.length, shown: tabs.length, cut: 0, overflow: false, overlap: false, overlapLeft: false, labelCut: [], gearW: Math.round(gear.width), size: document.getElementById('island').dataset.size };
    for (const b of tabs) {
      t.setTab(b.dataset.tab);
      const r = bar.getBoundingClientRect(); // the strip is as wide as its tabs: measured per active tab
      const live = all.filter((x) => !x.hidden);
      out.cut += live.filter((x) => { const q = x.getBoundingClientRect(); return q.width < 20 || q.left < r.left - 1 || q.right > r.right + 1; }).length;
      out.overflow = out.overflow || bar.scrollWidth > bar.clientWidth + 1;
      out.overlap = out.overlap || live[live.length - 1].getBoundingClientRect().right > vol.left;
      out.overlapLeft = out.overlapLeft || live[0].getBoundingClientRect().left < gear.right;
      const label = b.querySelector('span:not(.tabs__badge)');
      if (!label || label.scrollWidth > label.clientWidth || label.getBoundingClientRect().width < 8) out.labelCut.push(b.dataset.tab);
    }
    t.setTab(open);
    return JSON.stringify(out);
  })()`);
  console.log(`[vortex-smoke] dock (${lang}): ${dock}`);
  const d = JSON.parse(dock);
  if (d.tabs !== EXPECTED_TABS || d.shown !== shown || d.cut || d.overflow || d.overlap || d.overlapLeft || d.labelCut.length || d.gearW < 20 || d.size !== size) {
    throw new Error(`the ${size} dock does not fit ${shown} of ${EXPECTED_TABS} tabs: ${dock}`);
  }
}

// ---------- Smoke: looks (Vortex2) ----------
// The TwoCode-style gauges: the Limits page in gauges (Compact and Large) and in bars, and, from
// the Home styles step on, each Home style.
async function smokeLooks(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.usage = smokeUsage();
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('expanded');
  await smokeTab('usage');
  const gauges = await testHook('document.querySelectorAll("#viewUsage .ug").length');
  if (gauges < 3) throw new Error(`the Limits page shows ${gauges} gauges, expected 3`);
  await capture('looks-limits', lang, written);
  setSettings({ islandSize: 'large' });
  await capture('looks-limits-large', lang, written);
  setSettings({ islandSize: 'classic', limitStyle: 'bars' });
  await delay(60);
  const bars = await testHook('document.querySelectorAll("#viewUsage .urow").length');
  if (bars < 3) throw new Error(`the bars style shows ${bars} rows, expected 3`);
  setSettings({ limitStyle: 'gauge' });
  await delay(60);

  // Home: Dials (the default), Colours and Classic, in both sizes for the two new ones, with a
  // song playing and the focus timer running (8 of 25 minutes gone).
  const track = smokeTrack(lang);
  ctx.fake.art = smokeArt();
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  sendArt(track.id, ctx.fake.art);
  ctx.fake.timer = { status: 'running', durationMs: 1500000, endAt: SMOKE_NOW + 1020000, remainingMs: 1020000, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: null };
  sendStateNow();
  await smokeTab('home');
  for (const style of ['dials', 'colours', 'classic']) {
    setSettings({ homeStyle: style });
    await delay(80);
    const shown = await testHook('document.getElementById("viewHome").dataset.homeStyle');
    if (shown !== style) throw new Error(`Home style ${style} not applied (${JSON.stringify(shown)})`);
    await capture('looks-home-' + style, lang, written);
    if (style !== 'classic') {
      setSettings({ islandSize: 'large' });
      await capture('looks-home-' + style + '-large', lang, written);
      setSettings({ islandSize: 'classic' });
    }
  }
  // Settings: the Home style choice clicked for real (renderer -> IPC -> config), then Limits look.
  await setView('settings');
  await smokeScrollSettings('homeStyle');
  const clicked = await testHook(`(() => {
    const b = document.querySelector('#homeStyleSeg button[data-looks-value="colours"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) throw new Error('the Home style choice is missing');
  const until = Date.now() + 3000;
  while (Date.now() < until && ctx.config.get().homeStyle !== 'colours') await delay(40);
  if (ctx.config.get().homeStyle !== 'colours') throw new Error('clicking Colours did not store homeStyle');
  setSettings({ homeStyle: 'dials' });
  await delay(120);
  await capture('looks-settings-home', lang, written);
  await smokeScrollSettings('limitStyle');
  await capture('looks-settings-limits', lang, written);
  delete ctx.fake.timer;

  // lux (Vortex2): Classic's light on the closed island: working, waiting (a permission prompt),
  // done, then a song (the cover's colours), and the open Home with the song's light behind it.
  await setView('compact');
  ctx.fake.media = { available: true, featured: null, sessions: [] };
  sendStateNow();
  const L = 'lux-session-1';
  const cwdL = lang === 'tr' ? '/home/batu/Projeler/vortex2' : '/home/you/projects/vortex2';
  feed({ hook_event_name: 'SessionStart', session_id: L, cwd: cwdL, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: L, cwd: cwdL, prompt: 'Make the limits page prettier' });
  const luxEdit = { file_path: cwdL + '/src/renderer/looks.css', old_string: 'a', new_string: 'b' };
  feed({ hook_event_name: 'PreToolUse', session_id: L, cwd: cwdL, tool_name: 'Edit', tool_input: luxEdit, tool_use_id: 'l1' });
  await delay(80);
  const lux = await testHook('JSON.stringify({ lux: document.getElementById("island").dataset.lux, light: document.getElementById("island").dataset.light })');
  if (lux !== JSON.stringify({ lux: 'on', light: 'claude' })) throw new Error(`lux while working: ${lux}`);
  await capture('looks-lux-working', lang, written);
  feed({ hook_event_name: 'Notification', session_id: L, cwd: cwdL, notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  await delay(80);
  await capture('looks-lux-waiting', lang, written);
  feed({ hook_event_name: 'PostToolUse', session_id: L, cwd: cwdL, tool_name: 'Edit', tool_input: luxEdit, tool_response: {}, tool_use_id: 'l1' });
  feed({ hook_event_name: 'Stop', session_id: L, cwd: cwdL, stop_hook_active: false, last_assistant_message: 'The limits page has gauges now.' });
  await delay(80);
  await capture('looks-lux-done', lang, written);
  feed({ hook_event_name: 'SessionEnd', session_id: L, cwd: cwdL, reason: 'other' });
  await resetPipeline();
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  sendArt(track.id, ctx.fake.art);
  sendStateNow();
  await delay(200); // the cover's colour is read from the art
  await capture('looks-lux-music', lang, written);
  await setView('expanded');
  await smokeTab('home');
  await capture('looks-lux-music-home', lang, written);
  sendStateNow();
  await delay(60);
}

async function smokeLimitsUi(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.usage = smokeUsage();
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');

  // The dock must hold every tab in the Compact size (internal id 'classic').
  await setView('expanded');
  await smokeTab('usage');
  await smokeDockCheck(lang, EXPECTED_TABS);
  await capture('usage-limits', lang, written);
  // theme: the Limits page in Vivid too.
  await captureVivid('vivid-limits', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    setSettings({ islandSize: 'large' });
    await capture('extra-usage-limits-large', lang, []);
    setSettings({ islandSize: 'classic' });
  }

  ctx.fake.usage = smokeUsage('stale');
  await capture('usage-stale', lang, written);

  await setView('compact');
  ctx.fake.usage = smokeUsage();
  await capture('pill-pct-64', lang, written);
  ctx.fake.usage = smokeUsage('sleep');
  await capture('pill-pct-92', lang, written);

  const alert = smokeUsage('alert');
  ctx.fake.usage = alert;
  sendStateNow();
  const five = alert.claude.fiveHour;
  signalRenderer({ type: 'limit', level: 2, agent: 'claude', kind: five.kind, windowMins: five.windowMins, usedPct: five.usedPct, resetsAt: five.resetsAt });
  await delay(60);
  const mode = await testHook('window.__vortexTest.getMode()');
  if (mode !== 'limit') throw new Error(`the warning did not put the pill in limit mode (${JSON.stringify(mode)})`);
  await capture('limit-alert', lang, written);
  await smokeTestHook('clearLimit');

  // renew: the weekly reminder two days before renewal, delivered the way main delivers a real one.
  const renew = smokeUsage('renew');
  ctx.fake.usage = renew;
  sendStateNow();
  const week = renew.claude.weekly;
  signalRenderer({ type: 'renew', agent: 'claude', kind: week.kind, windowMins: week.windowMins, usedPct: week.usedPct, resetsAt: week.resetsAt, left: 'd2' });
  await delay(60);
  const renewMode = await testHook('window.__vortexTest.getMode()');
  const renewAttr = await testHook('document.getElementById("island").dataset.alert || null');
  if (renewMode !== 'limit' || renewAttr !== 'renew') throw new Error(`the renewal reminder did not reach the pill (${JSON.stringify({ renewMode, renewAttr })})`);
  await capture('limit-renew', lang, written);
  await smokeTestHook('clearLimit');

  // countdown: "5h 2h 18m" / "5s 2sa 18dk" in the date's place, and six tiles in Settings.
  ctx.fake.usage = smokeUsage();
  sendStateNow();
  setSettings({ pillDate: 'countdown' });
  await delay(60);
  const cdText = await testHook('document.getElementById("pillDate").textContent');
  const cdWant = lang === 'tr' ? '5s 2sa 18dk' : '5h 2h 18m';
  if (cdText !== cdWant) throw new Error(`the countdown pill shows ${JSON.stringify(cdText)}, wanted ${JSON.stringify(cdWant)}`);
  await capture('pill-countdown', lang, written);
  setSettings({ pillDate: 'short' });
  const tiles = await testHook('[...document.querySelectorAll("#pillDateSeg button[data-pill-date]")].map((b) => b.dataset.pillDate).join(",")');
  if (tiles !== 'short,weekday,numeric,weekdayOnly,weather,countdown') throw new Error(`#pillDateSeg tiles: ${JSON.stringify(tiles)}`);

  // celebrate: the weekly window renewed (both windows fresh at 3 %).
  ctx.fake.usage = smokeUsage('fresh');
  sendStateNow();
  signalRenderer({ type: 'renewed', agent: 'claude', kind: 'weekly', windowMins: 10080, usedPct: 3, resetsAt: SMOKE_NOW + 7 * 24 * 60 * 60 * 1000 });
  await delay(60);
  const renewedState = await testHook(`JSON.stringify({
    mode: window.__vortexTest.getMode(),
    alert: document.getElementById('island').dataset.alert,
    happy: document.querySelector('#pillLumo svg').classList.contains('lumo--happy'),
    title: document.getElementById('pillTitle').textContent
  })`);
  const rs = JSON.parse(renewedState);
  if (rs.mode !== 'limit' || rs.alert !== 'renewed' || !rs.happy) throw new Error(`the renewal did not reach the pill: ${renewedState}`);
  console.log(`[vortex-smoke] renewed (${lang}): ${renewedState}`);
  await capture('limit-renewed', lang, written);
  await smokeTestHook('clearLimit');

  // launch: the "Usage at a glance" card, as showLaunchSummary() sends it on a real start.
  ctx.fake.usage = smokeUsage();
  sendStateNow();
  const launched = showLaunchSummary();
  if (!launched || launched.claude.weekly !== 31) throw new Error(`launch summary was not built: ${JSON.stringify(launched)}`);
  await delay(60);
  const launchMode = await testHook('window.__vortexTest.getMode()');
  if (launchMode !== 'summary') throw new Error(`the launch card did not put the pill in summary mode (${JSON.stringify(launchMode)})`);
  const launchText = await testHook('document.getElementById("pillSummaryLine").textContent');
  const weekday = new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-GB', { weekday: 'long' }).format(new Date(smokeUsage().claude.weekly.resetsAt));
  if (!String(launchText).includes('31') || !String(launchText).includes(weekday)) {
    throw new Error(`launch summary line is wrong (${lang}): ${JSON.stringify(launchText)}, expected 31 and ${weekday}`);
  }
  console.log(`[vortex-smoke] launch summary (${lang}): ${launchText}`);
  await capture('launch-summary', lang, written);
  await smokeTestHook('clearLimit');

  // Session cards with the status-line extras and a finished agent's preview on the Agents tab
  // (VORTEX_SMOKE_EXTRA captures it; not one of the counted scenes).
  ctx.fake.usage = smokeUsage('sleep');
  const text = LIMITS_SCENE[lang];
  const sid = `smoke-extras-${lang}`;
  const done = `smoke-done-${lang}`;
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdB = 'C:\\dev\\api-server';
  feed({ hook_event_name: 'SessionStart', session_id: sid, cwd: cwdA, source: 'startup' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: cwdA, prompt: text.prompt });
  feed({ hook_event_name: 'PreToolUse', session_id: sid, cwd: cwdA, tool_name: 'Read', tool_input: { file_path: `${cwdA}\\src\\settings.js` }, tool_use_id: 'x1' });
  ctx.store.setExtras(sid, { contextPct: 83.4, costUsd: 1.8, durationMs: 42 * 60 * 1000 });
  feed({ hook_event_name: 'SessionStart', session_id: done, cwd: cwdB, source: 'startup' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: done, cwd: cwdB, prompt: text.prompt });
  feed({ hook_event_name: 'Stop', session_id: done, cwd: cwdB, last_assistant_message: text.done });
  ctx.store.setExtras(done, { contextPct: 37, costUsd: 0.42, durationMs: 9 * 60 * 1000 });
  sendStateNow();
  const extras = buildState().sessions.find((x) => x.id === sid);
  if (!extras || extras.contextPct !== 83.4 || extras.costUsd !== 1.8) throw new Error(`session extras missing: ${JSON.stringify(extras)}`);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await setView('expanded');
    await smokeTab('claude');
    await captureSizes('extra-card-extras', lang, []);
    await setView('compact');
    await capture('extra-pill-pct-working', lang, []);
  }
  feed({ hook_event_name: 'SessionEnd', session_id: sid });
  feed({ hook_event_name: 'SessionEnd', session_id: done });
  sendStateNow();

  await setView('expanded');
  await smokeTab('usage');
  await capture('lumo-sleeping', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    setSettings({ islandSize: 'large' });
    await capture('extra-lumo-sleeping-large', lang, []);
    setSettings({ islandSize: 'classic' });
  }
  await setView('compact');

  ctx.fake.usage = smokeUsage();
  await setView('settings');
  await smokeScrollSettings('limits');
  await capture('settings-limits', lang, written);
  await smokeLimitControls(lang);
  await smokeRenewControls(lang);
  await smokeScrollSettings('renew');
  await capture('settings-renew', lang, written);
  setSettings({ limitRenewDays: [2, 1] });
  sendStateNow();
  await setView('compact');
  ctx.fake.usage = smokeUsage('quiet');
  sendStateNow();
}

// renew: Settings > Limits driven through the real controls: "3 days" makes [3, 1], the 1-day
// switch off makes [3]. The caller captures the result and restores [2, 1].
async function smokeRenewControls(lang) {
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const days = () => JSON.stringify(ctx.config.get().limitRenewDays);
  setSettings({ limitRenewDays: [2, 1] });
  sendStateNow();
  await delay(120);
  if (!(await click('#renewDaysSeg button[data-renew-days="3"]'))) throw new Error('the "3 days" choice is missing');
  await waitFor('renew days [3,1]', () => days() === '[3,1]');
  if (!(await click('#renewDayOne'))) throw new Error('the 1-day switch is missing or disabled');
  await waitFor('renew days [3]', () => days() === '[3]');
  console.log(`[vortex-smoke] renew controls (${lang}): 3 days -> [3,1], 1-day off -> [3]`);
}

async function waitFor(label, check, ms = 3000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`${label}: timed out`);
    await delay(40);
  }
}

// Settings > Limits driven through the real controls (no screenshots): a threshold step that would
// break the ascending order is refused and nothing reaches the config; a valid step is saved. Then
// the Claude limits button against the smoke copy of settings.json without a status line: the offer
// appears, "Add it" installs with allowNew, and disconnecting gives the file back byte-identical.
async function smokeLimitControls(lang) {
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const shown = (selector) => testHook(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); return Boolean(n && !n.hidden && n.offsetParent); })()`);

  setSettings({ limitThresholds: [60, 65, 90] });
  sendStateNow();
  await delay(120);
  if (!(await click('[data-stepper="threshold0"] .stepper__btn[data-step="5"]'))) throw new Error('threshold + button missing');
  await waitFor('threshold error', () => shown('.setting[data-threshold="0"] .setting__error'));
  if (JSON.stringify(ctx.config.get().limitThresholds) !== '[60,65,90]') throw new Error(`a refused step reached the config: ${JSON.stringify(ctx.config.get().limitThresholds)}`);
  await click('[data-stepper="threshold0"] .stepper__btn[data-step="-5"]');
  await waitFor('threshold saved', () => JSON.stringify(ctx.config.get().limitThresholds) === '[55,65,90]');
  if (await shown('.setting[data-threshold="0"] .setting__error')) throw new Error('the threshold error stayed after a valid step');
  setSettings({ limitThresholds: [60, 80, 90] });
  sendStateNow();

  const settingsPath = process.env.VORTEX_CLAUDE_SETTINGS;
  const userData = path.resolve(app.getPath('userData'));
  if (!settingsPath || !path.resolve(settingsPath).startsWith(userData + path.sep)) {
    console.warn('[vortex-smoke] VORTEX_CLAUDE_SETTINGS is outside the smoke folder; the Claude limits button check is skipped');
    return;
  }
  const bare = JSON.stringify({ model: 'opus', theme: 'dark' }, null, 2) + '\n';
  fs.writeFileSync(settingsPath, bare);
  await refreshConnection();
  sendStateNow();
  await delay(120);
  await smokeScrollSettings('claudeLimits');
  if (!(await click('#btnSl'))) throw new Error('Claude limits button missing');
  await waitFor('status line offer', () => shown('#slNew'));
  if (fs.readFileSync(settingsPath, 'utf8') !== bare) throw new Error('settings.json changed before the offer was accepted');
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-settings-limits-offer', lang, []);
  await click('#btnSlAdd');
  await waitFor('status line added', () => ctx.config.get().statuslineTapInstalled && JSON.parse(fs.readFileSync(settingsPath, 'utf8')).statusLine);
  await waitFor('connected row', () => testHook("(() => document.getElementById('slStatus').classList.contains('is-ok'))()"));
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-settings-limits-connected', lang, []);
  await click('#btnSl');
  await waitFor('status line removed', () => !ctx.config.get().statuslineTapInstalled && fs.readFileSync(settingsPath, 'utf8') === bare);
  console.log(`[vortex-smoke] limits settings (${lang}): threshold order kept, status line offer added and removed byte-identical`);
}

// ---------- Smoke: daily summary, keyboard Y / N, focus mode ----------

const SMOKE_TODAY = {
  claude: { sessions: 3, allowed: 5, denied: 1, activeMs: 72 * 60 * 1000 },
  codex: { sessions: 1, allowed: 0, denied: 0, activeMs: 18 * 60 * 1000 }
};

const KEYS_SCENE = {
  en: { prompt: 'Clean up the build folder' },
  tr: { prompt: 'Derleme klasörünü temizle' }
};

// Four captures: the Today card on the Limits page, focus mode on the idle pill and on the Home chip,
// and a permission card with its Y / N hints. Beyond the pictures: a finished agent does not flash
// the pill in focus mode, a Y typed into a text field answers nothing, and N pressed on the island
// really denies the request through the hook server and is counted by the daily summary.
async function smokeFocusKeys(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');

  ctx.fake.today = SMOKE_TODAY;
  await setView('expanded');
  await smokeTab('usage');
  sendStateNow();
  await delay(120);
  const scrolled = await testHook("window.__vortexTest.scrollUsage('today')");
  const today = await testHook(`(() => {
    const rows = [...document.querySelectorAll('#usageTodayRows .utoday__row')];
    const box = document.getElementById('viewUsage').getBoundingClientRect();
    const card = document.getElementById('usageToday').getBoundingClientRect();
    const cut = rows.some((r) => r.scrollWidth > r.clientWidth + 1);
    return JSON.stringify({ rows: rows.length, text: rows.map((r) => r.textContent), inView: card.bottom <= box.bottom + 1 && card.top >= box.top - 1, cut });
  })()`);
  console.log(`[vortex-smoke] today (${lang}): scroll ${scrolled} ${today}`);
  const td = JSON.parse(today);
  if (td.rows !== 2 || td.cut || !td.inView) throw new Error(`the Today card does not show both agents in view: ${today}`);
  await capture('usage-today', lang, written);
  ctx.fake.today = null;
  await setView('compact');

  // Focus mode: the ring on the idle pill and the chip on Home.
  setSettings({ focusMode: true });
  if (ctx.config.get().focusMode !== true) throw new Error('focusMode was not saved');
  await capture('focus-on-pill', lang, written);
  const glyph = await testHook("(() => { const n = document.getElementById('pillFocus'); return Boolean(n && !n.hidden && n.offsetWidth > 0); })()");
  if (!glyph) throw new Error('the focus glyph is not on the idle pill');
  await setView('expanded');
  await smokeTab('home');
  await capture('focus-on-home', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    setSettings({ islandSize: 'large' });
    await capture('extra-focus-on-home-large', lang, []);
    setSettings({ islandSize: 'classic' });
    await smokeTab('notifications');
    await capture('extra-focus-on-notifications', lang, []);
    await setView('settings');
    await smokeScrollSettings('focus');
    await capture('extra-settings-focus', lang, []);
  }
  await setView('compact');
  const quietId = `smoke-quiet-${lang}`;
  feed({ hook_event_name: 'SessionStart', session_id: quietId, cwd: 'C:\\dev\\api-server', source: 'startup' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: quietId, cwd: 'C:\\dev\\api-server', prompt: 'x' });
  feed({ hook_event_name: 'Stop', session_id: quietId, cwd: 'C:\\dev\\api-server', last_assistant_message: 'ok' });
  sendStateNow();
  await delay(120);
  const quietMode = await testHook('window.__vortexTest.getMode()');
  if (quietMode !== 'idle') throw new Error(`a finished agent flashed the pill in focus mode (${quietMode})`);
  feed({ hook_event_name: 'SessionEnd', session_id: quietId });
  setSettings({ doNotDisturb: false }); // the old name still switches focus mode
  if (ctx.config.get().focusMode !== false || 'doNotDisturb' in ctx.config.get()) throw new Error('the doNotDisturb alias did not set focusMode');

  // A permission card with the key hints, then the keys for real.
  const sid = `smoke-keys-${lang}`;
  const cwd = 'C:\\dev\\vortex-demo';
  const before = ctx.summary.today().claude;
  feed({ hook_event_name: 'SessionStart', session_id: sid, cwd, source: 'startup' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: KEYS_SCENE[lang].prompt });
  const permission = {
    hook_event_name: 'PermissionRequest', session_id: sid, cwd, transcript_path: '', permission_mode: 'default',
    tool_name: 'Bash', tool_input: { command: 'rm -rf build/', description: 'Remove the build folder' }, tool_use_id: 'k1'
  };
  const reply = postHook(permission);
  const pending = await waitForPending(sid, 3000);
  if (!pending) throw new Error('the keyboard scene got no pending request');
  await setView('expanded');
  await smokeTab('claude');
  const live = await testHook("window.__vortexTest.setKeyHints(true)");
  if (live !== true) throw new Error('the key hints did not show');
  await capture('perm-keys', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    setSettings({ islandSize: 'large' });
    await capture('extra-perm-keys-large', lang, []);
    setSettings({ islandSize: 'classic' });
  }
  await smokeTestHook('pressKey', 'y', '#searchInput');
  await delay(150);
  if (!buildState().pending.some((p) => p.id === pending.id)) throw new Error('a Y typed into a text field answered the request');
  await smokeTestHook('pressKey', 'n');
  const answer = await withTimeout(reply, 5000, 'keyboard permission reply');
  let behavior = null;
  try {
    behavior = JSON.parse(answer.body).hookSpecificOutput.decision.behavior;
  } catch {
    // reported below
  }
  if (behavior !== 'deny') throw new Error(`N did not deny the request: ${JSON.stringify(answer)}`);
  const after = ctx.summary.today().claude;
  if (after.denied !== before.denied + 1 || after.sessions !== before.sessions + 1) {
    throw new Error(`the daily summary did not count the keyboard answer: ${JSON.stringify({ before, after })}`);
  }
  console.log(`[vortex-smoke] keys (${lang}): Y in a text field ignored, N denied through the hook server; summary ${JSON.stringify(after)}`);
  await smokeTestHook('setKeyHints', false);
  feed({ hook_event_name: 'SessionEnd', session_id: sid });
  await setView('compact');
}

// strip: the status line on the closed pill (blue after a PC notification, dashed red after an
// agent error in focus mode, green and red in Formal), then the right-click toggle and its popover
// guard, checked for real through DOM events.
async function smokeStrip(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('compact');
  const getStrip = () => testHook('window.__vortexTest.getStrip()');
  const expectStrip = async (want, where) => {
    const got = await getStrip();
    if (got !== want) throw new Error(`${where}: expected the strip to be ${want}, got ${JSON.stringify(got)}`);
  };

  // 1. A PC notification arrives: main sends the peek (which focus mode or a pending request would
  //    suppress) and the explicit strip signal (always); the blue line stays after the peek has gone.
  signalRenderer({ type: 'notification', ...smokeNotifications(lang)[0] });
  signalRenderer({ type: 'strip', color: 'blue', source: 'pc-notification' });
  await delay(120);
  await smokeTestHook('clearPeek');
  await delay(60);
  await expectStrip('blue', 'strip-blue');
  const mode1 = await testHook('window.__vortexTest.getMode()');
  if (mode1 !== 'idle') throw new Error(`strip-blue: the pill is not idle after the peek was cleared (${mode1})`);
  await capture('strip-blue', lang, written);

  // 2. Focus mode: a failing agent flashes nothing on the pill, but the strip turns (dashed) red.
  setSettings({ focusMode: true });
  if (ctx.config.get().focusMode !== true) throw new Error('focusMode was not saved');
  const sid = `smoke-strip-${lang}`;
  const cwd = 'C:\\dev\\api-server';
  feed({ hook_event_name: 'SessionStart', session_id: sid, cwd, source: 'startup' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: 'x' });
  feed({ hook_event_name: 'StopFailure', session_id: sid, cwd, error: 'rate_limit', error_details: 'API Error: 429 Too Many Requests', last_assistant_message: '' });
  sendStateNow();
  await delay(150);
  await expectStrip('red', 'strip-red');
  const mode2 = await testHook('window.__vortexTest.getMode()');
  if (mode2 !== 'idle') throw new Error(`strip-red: a failed agent flashed the pill in focus mode (${mode2})`);
  await capture('strip-red', lang, written);
  feed({ hook_event_name: 'SessionEnd', session_id: sid });
  setSettings({ focusMode: false });
  sendStateNow();
  await delay(120);

  // 3-4. Vivid: a solid green line and the dashed red one on navy (strip-red above is Classic, on black).
  await smokeTestHook('setStrip', 'green');
  await expectStrip('green', 'strip-vivid');
  await captureVivid('strip-vivid', lang, written);
  await smokeTestHook('setStrip', 'red');
  await expectStrip('red', 'strip-red-vivid');
  await captureVivid('strip-red-vivid', lang, written);

  // Opening the island resets the strip to idle.
  await setView('expanded');
  await expectStrip('idle', 'after expand');
  await setView('compact');
  await expectStrip('idle', 'after collapse');

  // tuck (Vortex2): a right-click on the pill or the open panel hides the island to a thin line at the
  // top; Chromium's menu is suppressed. Opening the island (or a pending request) brings it back.
  const rightClick = (selector) => testHook(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return 'absent';
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    node.dispatchEvent(ev);
    return ev.defaultPrevented ? 'prevented' : 'default';
  })()`);
  const getView = () => testHook('window.__vortexTest.getView()');
  const getTuck = async () => JSON.parse(await testHook('JSON.stringify(window.__vortexTest.getTuck())'));
  let r = await rightClick('#pill');
  await delay(450);
  let view = await getView();
  let tk = await getTuck();
  if (r !== 'prevented' || view !== 'compact' || tk.tucked !== true || tk.color !== 'idle') throw new Error(`a right-click on the pill did not tuck the island (${r}, ${view}, ${JSON.stringify(tk)})`);
  await capture('tuck-line', lang, written);
  await smokeTestHook('setStrip', 'green');
  await delay(300);
  tk = await getTuck();
  if (tk.color !== 'green') throw new Error(`the tucked line did not turn green: ${JSON.stringify(tk)}`);
  await capture('tuck-line-green', lang, written);
  await smokeTestHook('setStrip', 'blue');
  await delay(300);
  if ((await getTuck()).color !== 'blue') throw new Error('the tucked line did not turn blue for a message');
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-tuck-line-blue', lang, []);
  await setView('expanded');
  await delay(200);
  tk = await getTuck();
  view = await getView();
  if (tk.tucked !== false || view !== 'expanded') throw new Error(`opening the island did not bring it back from the line (${view}, ${JSON.stringify(tk)})`);
  r = await rightClick('#panelHeader');
  await delay(300);
  view = await getView();
  tk = await getTuck();
  if (r !== 'prevented' || view !== 'compact' || tk.tucked !== true) throw new Error(`a right-click on the panel header did not tuck the island (${r}, ${view}, ${JSON.stringify(tk)})`);
  await testHook('window.__vortexTest.setTucked(false)');
  await delay(300);
  if ((await getTuck()).tucked !== false) throw new Error('the island did not come back from the line');

  // Popover guard: a right-click on an open popover closes just that, the island stays open.
  await setView('expanded');
  const opened = await testHook(`(() => { const b = document.getElementById('btnVolume'); if (!b) return 'absent'; b.click(); return !document.getElementById('volPop').hidden; })()`);
  if (opened !== true) throw new Error(`the volume popover did not open for the right-click guard (${JSON.stringify(opened)})`);
  r = await rightClick('#btnVolume');
  await delay(150);
  const guard = JSON.parse(await testHook(`JSON.stringify({ popHidden: document.getElementById('volPop').hidden, view: window.__vortexTest.getView() })`));
  if (r !== 'prevented' || guard.popHidden !== true || guard.view !== 'expanded') {
    throw new Error(`a right-click on the open volume popover misbehaved: ${JSON.stringify({ r, ...guard })}`);
  }
  console.log(`[vortex-smoke] strip (${lang}): blue / red / Formal green and red shown, right-click toggles, popover guard ok`);
  await setView('compact');
}

// timer: the focus timer tab (idle, both sizes), the countdown on the pill (alone and after a working
// agent's line), the "Time's up" card, the quiet late end, then the real store and controls driven
// through the DOM (presets, Start / Pause / Resume / Reset) and the focus-mode follow rule (not pictured).
async function smokeTimer(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  delete ctx.fake.timer;
  // A fresh in-memory store per language, so the tab starts at the default 0:25 again.
  ctx.timer = createTimer({ dir: null, onChange: scheduleBroadcast, onFinish: onTimerFinish });
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  const getTimer = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getTimer())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };
  const getMode = () => testHook('window.__vortexTest.getMode()');
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  // A control enables once the renderer has the new state (main broadcasts 30 ms after a change).
  const press = (selector) => waitFor(`click ${selector}`, () => click(selector));

  // 1. The tab, idle: the wheel at 0:25 and no end time yet.
  await setView('expanded');
  await smokeTab('focus');
  sendStateNow();
  await delay(120);
  const idle = await getTimer();
  const dash = '—';
  if (idle.status !== 'idle' || idle.wheel !== 25 || !idle.end.endsWith(dash)) throw new Error(`timer-tab: not idle at 0:25 with no end: ${JSON.stringify(idle)}`);
  const layout = await testHook(`(() => {
    const box = document.getElementById('timerBox').getBoundingClientRect();
    const view = document.getElementById('viewFocus').getBoundingClientRect();
    const parts = ['timerReset', 'timerWheel', 'timerStart', 'timerPresets', 'timerEnd'].map((id) => document.getElementById(id).getBoundingClientRect());
    const out = parts.filter((r) => r.width < 4 || r.left < view.left - 1 || r.right > view.right + 1 || r.bottom > view.bottom + 1).length;
    const chips = [...document.querySelectorAll('#timerPresets .pchip')];
    const cut = chips.filter((c) => c.scrollWidth > c.clientWidth + 1).length;
    const end = parts[4];
    const lastChip = chips.length ? chips[chips.length - 1].getBoundingClientRect() : null;
    return JSON.stringify({ chips: chips.length, out, cut, overlap: Boolean(lastChip && lastChip.right > end.left - 2), boxH: Math.round(box.height) });
  })()`);
  const lay = JSON.parse(layout);
  console.log(`[vortex-smoke] timer layout (${lang}): ${layout}`);
  if (lay.chips !== 4 || lay.out || lay.cut || lay.overlap) throw new Error(`timer-tab: the layout does not fit: ${layout}`);
  await captureSizes('timer-tab', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await captureVivid('extra-timer-tab-vivid', lang, []);
    await captureCalm('extra-timer-tab-calm', lang, []);
  }

  // 2. The countdown on the closed pill, 17:42 left of 25 minutes.
  await setView('compact');
  ctx.fake = smokeBaseline(lang);
  const left = 17 * 60000 + 42000;
  ctx.fake.timer = { status: 'running', durationMs: 1500000, endAt: SMOKE_NOW + left, remainingMs: left, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: null };
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await delay(120);
  const pill = await getTimer();
  // bubble (Vortex2): the countdown is in the small island beside the pill; the pill keeps its clock.
  if (pill.bubble !== '17:42' || pill.clock === '17:42' || pill.attr !== 'running' || (await getMode()) !== 'idle') throw new Error(`timer-pill: the countdown is not in the bubble: ${JSON.stringify(pill)}`);
  await capture('timer-pill', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) await captureVivid('extra-timer-pill-vivid', lang, []);

  // 3. A working agent takes the pill; the time left stays in the bubble beside it (Vortex2).
  const sid = `smoke-timer-${lang}`;
  const cwd = 'C:\\dev\\vortex-demo';
  feed({ hook_event_name: 'SessionStart', session_id: sid, cwd, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: SCENE[lang].promptA });
  const editInput = { file_path: `${cwd}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_input: editInput, tool_use_id: 't1' });
  sendStateNow();
  await delay(150);
  const working = await getTimer();
  const workingMode = await getMode();
  if (workingMode !== 'claude' || working.sub.endsWith('17:42') || working.bubble !== '17:42' || working.attr !== 'running') {
    throw new Error(`timer-pill-working: the countdown is not beside the agent pill: ${JSON.stringify({ workingMode, ...working })}`);
  }
  await capture('timer-pill-working', lang, written);
  feed({ hook_event_name: 'SessionEnd', session_id: sid });

  // 4. The end: "Time's up" with a happy Lumo and the timer colour on the strip; then the late end.
  delete ctx.fake.timer;
  sendStateNow();
  await delay(120);
  signalRenderer({ type: 'timer', phase: 'finished', durationMs: 1500000, late: false });
  await delay(150);
  const done = await getTimer();
  const doneMode = await getMode();
  const doneStrip = await testHook('window.__vortexTest.getStrip()');
  if (doneMode !== 'status' || doneStrip !== 'accent' || !/\blumo--happy\b/.test(done.lumo) || !done.alarm) {
    throw new Error(`timer-finished: ${JSON.stringify({ doneMode, doneStrip, ...done })}`);
  }
  await capture('timer-finished', lang, written);
  await smokeTestHook('clearLimit');
  signalRenderer({ type: 'timer', phase: 'finished', durationMs: 1500000, late: true, finishedAt: SMOKE_NOW - 20 * 60000 });
  await delay(150);
  const late = await getTimer();
  const lateMode = await getMode();
  if (lateMode !== 'status' || /\blumo--happy\b/.test(late.lumo) || late.celebrating || late.alarm) {
    throw new Error(`timer late end is not quiet: ${JSON.stringify({ lateMode, ...late })}`);
  }
  await smokeTestHook('clearLimit');
  await smokeTestHook('setStrip', 'idle');

  // The real store, not pictured: a 5 s start, then the controls through the DOM.
  delete ctx.fake.timer;
  if (typeof ctx.timer.check !== 'function') throw new Error('the timer store has no check()');
  ctx.timer.start(5000);
  await waitFor('timer running', () => buildState().timer.status === 'running');
  ctx.timer.reset();
  sendStateNow();
  await setView('expanded');
  await smokeTab('focus');
  await delay(120);
  // Main and the renderer both at a status, so the next click hits the right label.
  const settled = (status) => waitFor(`timer ${status}`, async () => ctx.timer.getState().status === status && (await getTimer()).status === status);
  await press('#timerPresets .pchip[data-preset="5"]');
  await waitFor('wheel at 0:05', async () => (await getTimer()).wheel === 5);
  await press('#timerStart');
  await settled('running');
  if (ctx.timer.getState().durationMs !== 5 * 60000) throw new Error(`the 5 min preset started ${ctx.timer.getState().durationMs} ms`);
  await smokeTestHook('setNow', null); // the live countdown follows the real clock from here
  await delay(150);
  const running = await getTimer();
  if (running.start !== t('timer.pause') || !/\d\d:\d\d$/.test(running.end)) throw new Error(`the running tab: ${JSON.stringify(running)}`);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-timer-running', lang, []);
  await press('#timerStart');
  await settled('paused');
  if ((await getTimer()).start !== t('timer.resume')) throw new Error('the paused tab does not offer Resume');
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-timer-paused', lang, []);
  await press('#timerStart');
  await settled('running');
  await press('#timerReset');
  await settled('idle');

  // Focus mode follows the timer when "Turn on focus mode while the timer runs" is on ...
  setSettings({ timerFocus: true, focusMode: false });
  sendStateNow();
  await delay(120);
  await press('#timerStart');
  await settled('running');
  if (ctx.config.get().focusMode !== true || ctx.timer.getState().focusRestore !== false) throw new Error('the timer did not turn focus mode on');
  await press('#timerReset');
  await settled('idle');
  if (ctx.config.get().focusMode !== false) throw new Error('the timer did not turn its focus mode off again');
  // ... and a manual toggle meanwhile cancels the restore.
  await press('#timerStart');
  await settled('running');
  if (ctx.config.get().focusMode !== true) throw new Error('the timer did not turn focus mode on (second run)');
  setSettings({ focusMode: false });
  setSettings({ focusMode: true });
  await press('#timerReset');
  await settled('idle');
  if (ctx.config.get().focusMode !== true) throw new Error('the timer turned off focus mode the user had switched on by hand');
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await setView('settings');
    await smokeScrollSettings('timerFocus');
    await capture('extra-settings-timer-focus', lang, []);
  }
  setSettings({ timerFocus: false, focusMode: false });
  await smokeTestHook('setNow', SMOKE_NOW);
  console.log(`[vortex-smoke] timer (${lang}): tab, pill, agent line, end and late end shown; presets, Start / Pause / Resume / Reset and focus follow ok`);
  delete ctx.fake.timer;
  await setView('compact');
}

// clipboard: fake history rows in the scene language (one pinned text, a screenshot, two texts and a
// copied image), newest first after the pinned one. Times are relative to the real clock (relTime).
function smokeClipItems(lang) {
  const tr = lang === 'tr';
  const now = Date.now();
  return [
    { id: 'a1c0ffee0001', kind: 'text', preview: tr ? 'Toplantı odası: B-204, Perşembe 14:00 · Wi-Fi şifresi panoda değil, resepsiyonda' : 'Meeting room: B-204, Thursday 2 pm · the Wi-Fi password is at the front desk', size: 82, pinned: true, createdAt: now - 3 * 3600000, hasThumb: false, source: 'clipboard' },
    { id: 'a1c0ffee0003', kind: 'image', preview: '1920×1080', size: 412 * 1024, pinned: false, createdAt: now - 2 * 60000, hasThumb: true, source: 'screenshot' },
    { id: 'a1c0ffee0002', kind: 'text', preview: tr ? 'Teşekkürler! Son taslağı bu akşam gönderiyorum, yorumlarını yarın birlikte konuşalım.' : "Thanks! I'll send the final draft tonight and we can go through your notes tomorrow.", size: 96, pinned: false, createdAt: now - 9 * 60000, hasThumb: false, source: 'clipboard' },
    { id: 'a1c0ffee0004', kind: 'text', preview: 'npx electron . --smoke=smoke-out', size: 32, pinned: false, createdAt: now - 26 * 60000, hasThumb: false, source: 'clipboard' },
    { id: 'a1c0ffee0005', kind: 'image', preview: '1280×720', size: 188 * 1024, pinned: false, createdAt: now - 2 * 3600000, hasThumb: true, source: 'clipboard' }
  ];
}

// clipboard: the history tab (both sizes), its empty state and Settings › Clipboard after a real click
// on "After 24 hours"; not pictured: the Pause chip, search, the two-click Clear all and the real
// in-memory store (a text added there reaches the state without any thumbnail bytes).
async function smokeClipboard(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.clipboard = { available: true, paused: false, items: smokeClipItems(lang) };
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  const getClip = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getClipboard())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);

  // 1. The tab with five rows; both image rows get their thumbnail through clipboardThumb.
  await setView('expanded');
  await smokeTab('clipboard');
  sendStateNow();
  await waitFor('clipboard thumbnails', async () => (await getClip()).thumbs === 2);
  const layout = await testHook(`(() => {
    const view = document.getElementById('viewClipboard').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#clipList .citem')];
    const out = rows.filter((li) => { const r = li.getBoundingClientRect(); return r.width < 40 || r.left < view.left - 1 || r.right > view.right + 1; }).length;
    const tools = rows.filter((li) => { const t = li.querySelector('.citem__tools').getBoundingClientRect(); const r = li.getBoundingClientRect(); return t.right > r.right + 1; }).length;
    const chips = ['chipClipPause', 'btnClipClear'].map((id) => { const b = document.getElementById(id); return b && getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 4; });
    const search = document.getElementById('clipSearch').getBoundingClientRect();
    return JSON.stringify({ rows: rows.length, out, tools, chips, searchW: Math.round(search.width), first: rows[0] && rows[0].classList.contains('is-pinned') });
  })()`);
  console.log(`[vortex-smoke] clipboard layout (${lang}): ${layout}`);
  const lay = JSON.parse(layout);
  if (lay.rows !== 5 || lay.out || lay.tools || !lay.chips.every(Boolean) || lay.searchW < 100 || !lay.first) {
    throw new Error(`clipboard-tab: the layout does not fit: ${layout}`);
  }
  await captureSizes('clipboard-tab', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await captureVivid('extra-clipboard-tab-vivid', lang, []);
    await captureCalm('extra-clipboard-tab-calm', lang, []);
    // The image rows (thumbnail, screenshot flag) at the end of the list.
    await testHook(`(() => { const l = document.getElementById('clipList'); l.scrollTop = l.scrollHeight; return l.scrollTop; })()`);
    await capture('extra-clipboard-images', lang, []);
    setSettings({ islandSize: 'large' });
    await testHook(`(() => { const l = document.getElementById('clipList'); l.scrollTop = l.scrollHeight; return l.scrollTop; })()`);
    await capture('extra-clipboard-images-large', lang, []);
    setSettings({ islandSize: 'classic' });
    await testHook(`(() => { document.getElementById('clipList').scrollTop = 0; return true; })()`);
  }
  // Clear all asks first: the trash chip turns red and the question sits on the status line.
  await click('#btnClipClear');
  const ask = await testHook(`(() => {
    const b = document.getElementById('btnClipClear');
    const s = document.getElementById('clipStatus');
    const view = document.getElementById('viewClipboard').getBoundingClientRect();
    const r = s.getBoundingClientRect();
    return JSON.stringify({ confirm: b.classList.contains('is-confirm'), label: b.getAttribute('aria-label'), status: s.hidden ? '' : s.textContent, cut: s.scrollWidth > s.clientWidth + 1, out: r.bottom > view.bottom + 1 || r.height < 4 });
  })()`);
  const askLay = JSON.parse(ask);
  const question = t('clip.clearConfirm');
  if (!askLay.confirm || askLay.label !== question || askLay.status !== question || askLay.cut || askLay.out) throw new Error(`the Clear all question: ${ask}`);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-clipboard-confirm', lang, []);
  if ((await getClip()).rows !== 5) throw new Error('the first Clear all click removed rows');
  await smokeTestHook('clipReset'); // drops the question

  // Search filters the previews (not pictured) and an empty result says so.
  await smokeTestHook('clipSearch', 'npx');
  if ((await getClip()).rows !== 1) throw new Error('clipboard search did not narrow the list to one row');
  await smokeTestHook('clipSearch', 'zzzz-none');
  const none = await getClip();
  if (none.rows !== 0 || !none.empty.includes('zzzz-none')) throw new Error(`clipboard search without a match: ${JSON.stringify(none)}`);
  await smokeTestHook('clipSearch', '');

  // The Pause chip, for real: the setting flips, the note shows, then it is restored.
  if (ctx.config.get().clipboardPaused !== false) throw new Error('clipboardPaused does not start false');
  await click('#chipClipPause');
  await waitFor('clipboard paused', () => ctx.config.get().clipboardPaused === true);
  sendStateNow();
  await waitFor('clipboard paused note', async () => (await getClip()).pausedNote === true);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-clipboard-paused', lang, []);
  await click('#chipClipPause');
  await waitFor('clipboard resumed', () => ctx.config.get().clipboardPaused === false);

  // 2. The empty state with its explanation.
  ctx.fake.clipboard = { available: true, paused: false, items: [] };
  sendStateNow();
  await waitFor('clipboard empty', async () => { const c = await getClip(); return c.rows === 0 && c.emptyShown; });
  await capture('clipboard-empty', lang, written);

  // 3. Settings › Clipboard: a real click on "After 24 hours".
  await setView('settings');
  await smokeScrollSettings('clipboard');
  await click('[data-clip-auto="24h"]');
  await waitFor('clipboardAutoClear 24h', () => ctx.config.get().clipboardAutoClear === '24h');
  sendStateNow();
  await waitFor('24h checked', async () => (await testHook(`document.querySelector('[data-clip-auto="24h"]').getAttribute('aria-checked')`)) === 'true');
  // The group list entry, as a user would: it scrolls there and keeps Clipboard lit (the short group
  // never reaches the middle of the view on its own).
  await click('.snav__item[data-group="clipboard"]');
  await delay(400);
  const lit = await testHook(`(() => { const b = document.querySelector('.snav__item[aria-current="true"]'); return b ? b.dataset.group : null; })()`);
  if (lit !== 'clipboard') throw new Error(`Settings › Clipboard is not the lit group: ${lit}`);
  await capture('clipboard-settings', lang, written);
  setSettings({ clipboardAutoClear: 'never' });

  // The real in-memory store: a text reaches the state, without any image data in it.
  delete ctx.fake.clipboard;
  if (!ctx.clipboardHistory) throw new Error('the clipboard history store did not start');
  ctx.clipboardHistory.addText('smoke-x');
  const real = buildState().clipboard;
  if (!real.items.length || real.items[0].preview !== 'smoke-x') throw new Error(`the store's text is not first in the state: ${JSON.stringify(real.items[0])}`);
  if (JSON.stringify(real).includes('data:image')) throw new Error('the clipboard state carries image data');
  // Clear all needs two clicks (the first one only asks).
  await setView('expanded');
  await smokeTab('clipboard');
  sendStateNow();
  await waitFor('the store row', async () => (await getClip()).rows === 1);
  await click('#btnClipClear');
  const asked = await getClip();
  if (!asked.confirm || ctx.clipboardHistory.list().length !== 1) throw new Error(`the first Clear all click did more than ask: ${JSON.stringify(asked)}`);
  await click('#btnClipClear');
  await waitFor('clipboard cleared', () => ctx.clipboardHistory.list().length === 0);
  console.log(`[vortex-smoke] clipboard (${lang}): tab, empty and settings shown; thumbnails, search, Pause, Clear all and the store ok`);
  delete ctx.fake.clipboard;
  await setView('compact');
}

// notes: fake notes in the scene language: a pinned shopping list with two checkbox lines (one
// checked), a plain two-line note and a long note. Times are relative to the real clock (relTime).
function smokeNoteItems(lang) {
  const tr = lang === 'tr';
  const now = Date.now();
  return [
    {
      id: 'b0a7e5000001', pinned: true, createdAt: now - 26 * 3600000, updatedAt: now - 40 * 60000,
      text: tr ? 'Market listesi\n[x] Süt\n[ ] Ekmek ve beyaz peynir' : 'Groceries\n[x] Milk\n[ ] Bread and cheese'
    },
    {
      id: 'b0a7e5000002', pinned: false, createdAt: now - 3 * 3600000, updatedAt: now - 12 * 60000,
      text: tr ? 'Perşembe toplantısı için Ayşe\'yi ara\nSunum dosyasını da gönder' : 'Call Ayşe about Thursday\'s meeting\nSend her the slides too'
    },
    {
      id: 'b0a7e5000003', pinned: false, createdAt: now - 3 * 86400000, updatedAt: now - 2 * 86400000,
      text: tr
        ? 'Hafta sonu fikirleri: sahilde kahvaltı, uzun bir yürüyüş ve akşam film. Pazar sabahı kitapçıya uğra, sonra annemlere geç.\nPazartesi için çantayı cumartesi hazırla.\nBisikletin lastiğine bak.\nFaturaları ödemeyi unutma.\nKütüphane kitaplarını iade et.'
        : 'Weekend ideas: breakfast by the sea, a long walk and a film in the evening. Drop by the bookshop on Sunday morning, then visit Mum.\nPack the bag for Monday on Saturday.\nCheck the bike tyre.\nDon\'t forget to pay the bills.\nReturn the library books.'
    }
  ];
}

// notes: the tab in both sizes and its empty state; not pictured: a real checkbox click, Enter in the
// new-note box, Esc in an inline edit (cancels, the island stays open) and delete + undo, all against
// the in-memory store.
// ask (Vortex2): the Ask tab with an answered question, a window screenshot attached and a question
// still running; then the first-run tour over the panel.
async function smokeAsk(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  const tr = lang === 'tr';
  ctx.fake.ask = {
    busy: { id: 'a2', question: tr ? 'Bu hata ne demek?' : 'What does this error mean?', hasImage: true, startedAt: SMOKE_NOW },
    history: [{
      id: 'a1',
      question: tr ? 'Python\'da liste nasıl ters çevrilir?' : 'How do I reverse a list in Python?',
      answer: tr ? 'İki yol var: liste.reverse() listeyi yerinde çevirir, liste[::-1] ise yeni bir kopya verir.' : 'Two ways: list.reverse() reverses in place, list[::-1] gives a new reversed copy.',
      error: null,
      hasImage: false,
      at: SMOKE_NOW - 60000
    }],
    image: { at: SMOKE_NOW }
  };
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('expanded');
  await smokeTab('ask');
  sendStateNow();
  await captureSizes('ask-tab', lang, written);
  // tour
  await testHook('(() => { window.__vortexTourDemo = true; return true; })()');
  await testHook('window.__vortexTest && window.__vortexTest.settle ? window.__vortexTest.settle().then(() => true) : false');
  sendStateNow();
  await capture('tour', lang, written);
  await testHook('(() => { window.__vortexTourDemo = false; return true; })()');
  sendStateNow();
  await setView('compact');
}

async function smokeNotes(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.notes = { items: smokeNoteItems(lang) };
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  const getNotes = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getNotes())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);

  // 1. The tab: the pinned list first with its two checkboxes, then the newest note.
  await setView('expanded');
  await smokeTab('notes');
  sendStateNow();
  await waitFor('three notes', async () => (await getNotes()).rows === 3);
  const layout = await testHook(`(() => {
    const view = document.getElementById('viewNotes').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#noteList .note')];
    const out = rows.filter((li) => { const r = li.getBoundingClientRect(); return r.width < 40 || r.left < view.left - 1 || r.right > view.right + 1; }).length;
    const tools = rows.filter((li) => { const t = li.querySelector('.note__tools').getBoundingClientRect(); const r = li.getBoundingClientRect(); return t.right > r.right + 1 || t.width < 20; }).length;
    const box = document.getElementById('noteNew').getBoundingClientRect();
    return JSON.stringify({ rows: rows.length, out, tools, boxW: Math.round(box.width), boxH: Math.round(box.height), placeholder: document.getElementById('noteNew').placeholder });
  })()`);
  console.log(`[vortex-smoke] notes layout (${lang}): ${layout}`);
  const lay = JSON.parse(layout);
  const n = await getNotes();
  if (lay.rows !== 3 || lay.out || lay.tools || lay.boxW < 200 || lay.boxH < 24 || lay.placeholder !== t('notes.placeholder') ||
    !n.pinnedFirst || n.first !== 'b0a7e5000001' || n.checks !== 2 || n.checked !== 1 || n.searchShown || n.emptyShown) {
    throw new Error(`notes-tab: the layout does not fit: ${layout} ${JSON.stringify(n)}`);
  }
  await captureSizes('notes-tab', lang, written);
  if (process.env.VORTEX_SMOKE_EXTRA) {
    await captureVivid('extra-notes-tab-vivid', lang, []);
    await captureCalm('extra-notes-tab-calm', lang, []);
    await testHook(`(() => { const l = document.getElementById('noteList'); l.scrollTop = l.scrollHeight; return l.scrollTop; })()`);
    await capture('extra-notes-long', lang, []);
    await testHook(`(() => { document.getElementById('noteList').scrollTop = 0; return true; })()`);
  }

  // 2. The empty state with its checkbox hint.
  ctx.fake.notes = { items: [] };
  sendStateNow();
  await waitFor('notes empty', async () => { const e = await getNotes(); return e.rows === 0 && e.emptyShown; });
  await capture('notes-empty', lang, written);

  // The real in-memory store (smoke keeps it in memory only).
  delete ctx.fake.notes;
  if (!ctx.notes) throw new Error('the notes store did not start');
  for (const item of smokeNoteItems(lang).reverse()) {
    if (!ctx.notes.add(item.text, { id: item.id, pinned: item.pinned, createdAt: item.createdAt, updatedAt: item.updatedAt })) {
      throw new Error(`the notes store refused ${item.id}`);
    }
  }
  sendStateNow();
  await waitFor('the store notes', async () => (await getNotes()).rows === 3);
  // A real click on the unchecked box rewrites that line in the store.
  if (!(await click('#noteList .note__check[aria-checked="false"]'))) throw new Error('no unchecked note box to click');
  await waitFor('the line is checked', () => ctx.notes.get('b0a7e5000001').text.split('\n')[2].startsWith('[x]'));
  sendStateNow();
  await waitFor('both boxes checked', async () => (await getNotes()).checked === 2);
  // Enter in the new-note box saves it (pressKey sends only a keydown; nothing is typed).
  await testHook("document.getElementById('noteNew').value = 'smoke note'");
  await smokeTestHook('pressKey', 'Enter', '#noteNew');
  await waitFor('the new note', () => ctx.notes.list().some((x) => x.text === 'smoke note'));
  if ((await testHook("document.getElementById('noteNew').value")) !== '') throw new Error('the new-note box was not cleared');
  sendStateNow();
  await waitFor('four notes', async () => (await getNotes()).rows === 4);
  // Esc in an inline edit cancels it: no save, and the island stays open.
  const before = ctx.notes.get('b0a7e5000002').text;
  if (!(await click('#noteList li[data-id="b0a7e5000002"] .note__body'))) throw new Error('no note body to click');
  if (!(await getNotes()).editing) throw new Error('a click on the note body did not open the inline edit');
  await testHook("(() => { const a = document.querySelector('#noteList .note__edit'); a.value = 'changed'; return true; })()");
  await smokeTestHook('pressKey', 'Escape', '#noteList .note__edit');
  await delay(200);
  const esc = await testHook(`JSON.stringify({ editing: Boolean(document.querySelector('#noteList .note__edit')), open: document.getElementById('island').classList.contains('is-expanded') })`);
  if (esc !== JSON.stringify({ editing: false, open: true }) || ctx.notes.get('b0a7e5000002').text !== before) {
    throw new Error(`Esc in the note edit: ${esc}, text ${JSON.stringify(ctx.notes.get('b0a7e5000002').text)}`);
  }
  // Delete offers Undo for 5 s; Undo brings the same note back.
  const smokeId = ctx.notes.list().find((x) => x.text === 'smoke note').id;
  if (!(await click(`#noteList li[data-id="${smokeId}"] [data-role="dismiss"]`))) throw new Error('no delete button on the smoke note');
  await waitFor('the note removed', () => !ctx.notes.get(smokeId));
  if (!(await getNotes()).undoShown) throw new Error('no undo line after a delete');
  await delay(100); // main's copy of the removed note reaches the undo line
  if (!(await click('#noteUndo'))) throw new Error('no Undo button');
  await waitFor('the note restored', () => Boolean(ctx.notes.get(smokeId)));
  console.log(`[vortex-smoke] notes (${lang}): tab and empty shown; checkbox, Enter, Esc in edit and undo ok`);
  for (const item of ctx.notes.list()) ctx.notes.remove(item.id);
  sendStateNow();
  await setView('compact');
}

// tabs: Settings › General › Hide tabs after real clicks on Music and Limits, then the dock without
// them (the check still passes) and a hidden tab that opens anyway shows its button while active.
async function smokeTabs(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const dockTabs = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getDock())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };

  // 1. Settings scrolled to Hide tabs, after real clicks on two chips.
  if (JSON.stringify(ctx.config.get().hiddenTabs) !== '[]') throw new Error('hiddenTabs does not start empty');
  await setView('settings');
  await smokeScrollSettings('tabs');
  const chips = await testHook(`JSON.stringify([...document.querySelectorAll('#hideTabs [data-hide-tab]')].map((b) => b.dataset.hideTab))`);
  if (chips !== JSON.stringify(['music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer'])) throw new Error(`the Hide tabs chips: ${chips}`);
  await click('#hideTabs [data-hide-tab="music"]');
  await waitFor('music hidden', () => (ctx.config.get().hiddenTabs || []).includes('music'));
  await click('#hideTabs [data-hide-tab="usage"]');
  await waitFor('music and limits hidden', () => JSON.stringify(ctx.config.get().hiddenTabs) === JSON.stringify(['music', 'usage']));
  sendStateNow();
  await waitFor('the chips checked', async () => (await testHook(`document.querySelectorAll('#hideTabs [aria-checked="true"]').length`)) === 2);
  const row = await testHook(`(() => {
    const box = document.getElementById('hideTabs');
    const view = document.getElementById('viewSettings').getBoundingClientRect();
    const r = box.getBoundingClientRect();
    const cut = [...box.children].filter((c) => { const q = c.getBoundingClientRect(); return q.right > r.right + 1 || c.scrollWidth > c.clientWidth + 1; }).length;
    return JSON.stringify({ inView: r.top >= view.top - 1 && r.top < view.bottom - 20, cut, gearOn: document.getElementById('dockSettings').getAttribute('aria-pressed') });
  })()`);
  const rowLay = JSON.parse(row);
  if (!rowLay.inView || rowLay.cut || rowLay.gearOn !== 'true') throw new Error(`settings-tabs: ${row}`);
  await capture('settings-tabs', lang, written);

  // 2. The dock without Music and Limits: Compact → expanded Home; the dock check still passes.
  await setView('compact');
  await setView('expanded');
  await smokeTab('home');
  const shown = await dockTabs();
  if (shown.includes('music') || shown.includes('usage') || shown.length !== EXPECTED_TABS - 2) throw new Error(`tabs-hidden: the dock shows ${JSON.stringify(shown)}`);
  await smokeDockCheck(lang, EXPECTED_TABS - 2);
  await smokeTab('home');
  await capture('tabs-hidden', lang, written);
  // A hidden tab that opens anyway (a signal, the pill) shows its button while it is the active view.
  await smokeTab('music');
  if (!(await dockTabs()).includes('music')) throw new Error('an open hidden tab has no button in the dock');
  await smokeTab('home');
  if ((await dockTabs()).includes('music')) throw new Error('the hidden tab stayed in the dock after leaving it');
  // The gear opens Settings, and goes back from there.
  await click('#dockSettings');
  await waitFor('the gear opens Settings', async () => (await testHook(`document.getElementById('island').dataset.tab`)) === 'settings');
  await click('#dockSettings');
  await waitFor('the gear goes back', async () => (await testHook(`document.getElementById('island').dataset.tab`)) === 'home');
  setSettings({ hiddenTabs: [] });
  sendStateNow();
  console.log(`[vortex-smoke] tabs (${lang}): Hide tabs, the dock without two tabs and the gear ok`);
  await setView('compact');
}

// shot: smoke's capture: a 64 x 64 picture (a small dawn over a hill), never the real screen.
async function smokeShotCapture() {
  const png = nativeImage.createFromDataURL(bitmapDataUrl(64, (x, y) => {
    if (y > 44 + Math.round(6 * Math.sin(x / 9))) return [44, 92, 70, 255];
    const sun = Math.hypot(x - 40, y - 26) < 9;
    return sun ? [253, 214, 120, 255] : [120 + y, 150 + Math.round(y / 2), 210, 255];
  })).toPNG();
  return { png, width: 64, height: 64 };
}

// shot: the camera path with the fake capture: the file under the smoke pictures folder, the
// clipboard history (the real in-memory store) and the drawer, the "Screenshot saved" pill with a
// blue strip; then Settings › General › Screenshot key with real clicks and key presses.
async function smokeScreenshot(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  if (!ctx.shot || !ctx.clipboardHistory || !ctx.drawer) throw new Error('the screenshot, clipboard or drawer store did not start');
  ctx.clipboardHistory.clear({ keepPinned: false });
  const getCapture = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getCapture())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const press = (init) => testHook(`(() => { document.getElementById('captureKey').dispatchEvent(new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, ${JSON.stringify(init)}))); return true; })()`);

  // 1. The closed pill right after a screenshot.
  await setView('compact');
  const shot = await takeScreenshot('button');
  if (!shot || !shot.file) throw new Error(`takeScreenshot failed: ${JSON.stringify(shot)}`);
  const name = path.basename(shot.file);
  if (!/^Ekran-\d{4}-\d{2}-\d{2}-\d{6}\.png$/.test(name)) throw new Error(`screenshot file name ${name}`);
  if (path.dirname(shot.file) !== path.join(app.getPath('userData'), 'pictures', 'Vortex2') || !fs.existsSync(shot.file)) {
    throw new Error(`screenshot file missing or outside the pictures folder: ${shot.file}`);
  }
  const top = buildState().clipboard.items[0];
  if (!top || top.kind !== 'image' || top.source !== 'screenshot' || top.preview !== '64×64') {
    throw new Error(`the clipboard history does not start with the screenshot: ${JSON.stringify(top)}`);
  }
  if (!buildState().drawer.items.some((it) => it.path === shot.file)) throw new Error('the drawer does not list the screenshot');
  if (ctx.shotError !== null) throw new Error(`shotError after a good capture: ${ctx.shotError}`);
  await waitFor('the status flash', async () => (await testHook('window.__vortexTest.getMode()')) === 'status');
  const strip = await testHook('window.__vortexTest.getStrip()');
  const flash = await getCapture();
  if (strip !== 'blue' || flash.flash !== 'shot' || flash.title !== t('shot.saved') || flash.sub !== name) {
    throw new Error(`screenshot-saved: strip ${strip}, ${JSON.stringify(flash)}`);
  }
  if (ctx.win.getOpacity() !== 1) throw new Error('the island stayed transparent after the capture');
  await capture('screenshot-saved', lang, written);
  await smokeTestHook('clearLimit');
  await smokeTestHook('setStrip', 'idle');

  // The drawer's camera chip: collapses, then main captures (and the island comes back).
  await setView('expanded');
  await smokeTab('drawer');
  const chip = await testHook(`(() => { const b = document.getElementById('chipShot'); const r = b.getBoundingClientRect(); return JSON.stringify({ shown: getComputedStyle(b).display !== 'none' && r.width > 4, label: b.getAttribute('aria-label') }); })()`);
  const chipLay = JSON.parse(chip);
  if (!chipLay.shown || chipLay.label !== t('shot.button')) throw new Error(`the camera chip: ${chip}`);
  const before = buildState().drawer.items.length;
  if (!(await click('#chipShot'))) throw new Error('no camera chip to click');
  await waitFor('the camera chip screenshot', () => buildState().drawer.items.length === before + 1 && !ctx.shotBusy, 4000);
  if ((await testHook(`document.getElementById('island').classList.contains('is-expanded')`)) !== false) throw new Error('the camera chip did not close the island');
  await smokeTestHook('clearLimit');
  await smokeTestHook('setStrip', 'idle');

  // A capture that cannot be matched to the screen under the cursor: red strip, never "saved".
  const good = ctx.shot;
  ctx.shot = createScreenshotService({
    picturesDir: path.join(app.getPath('userData'), 'pictures'),
    capture: async () => ({ error: 'display-mismatch' }),
    onSaved: onScreenshotSaved
  });
  const files = fs.readdirSync(path.join(app.getPath('userData'), 'pictures', 'Vortex2')).length;
  const bad = await takeScreenshot('key');
  ctx.shot = good;
  if (!bad || bad.error !== 'display-mismatch' || ctx.shotError !== 'display-mismatch') throw new Error(`a failed capture: ${JSON.stringify(bad)}`);
  if (fs.readdirSync(path.join(app.getPath('userData'), 'pictures', 'Vortex2')).length !== files) throw new Error('a failed capture wrote a file');
  await waitFor('the red strip', async () => (await testHook('window.__vortexTest.getStrip()')) === 'red');
  if ((await testHook('window.__vortexTest.getMode()')) === 'status') throw new Error('a failed capture shows the status flash');
  await smokeTestHook('setStrip', 'idle');

  // 2. Settings › General › Screenshot key (the failure line from above under the key's hint).
  await setView('settings');
  await smokeScrollSettings('capture');
  sendStateNow();
  const keyLabel = 'Ctrl+Alt+S';
  await waitFor('the capture row', async () => { const c = await getCapture(); return c.key === keyLabel && c.hint.length === 2; });
  const row = await testHook(`(() => {
    const key = document.getElementById('captureKey').getBoundingClientRect();
    const off = document.getElementById('btnCaptureOff').getBoundingClientRect();
    const rowBox = document.getElementById('captureKey').closest('.setting').getBoundingClientRect();
    const view = document.getElementById('viewSettings').getBoundingClientRect();
    const shortcutRow = document.getElementById('shortcutKey').closest('.setting').getBoundingClientRect();
    const hint = [...document.querySelectorAll('#captureHint > span')].map((n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= key.left + 1);
    return JSON.stringify({ inView: rowBox.top >= view.top - 1 && rowBox.bottom <= view.bottom + 1, keyIn: key.right <= rowBox.right + 1 && off.right <= rowBox.right + 1 && key.right <= off.left,
      afterShortcut: shortcutRow.bottom <= rowBox.top + 1, hint });
  })()`);
  const rowLay = JSON.parse(row);
  const shown = await getCapture();
  if (!rowLay.inView || !rowLay.keyIn || !rowLay.afterShortcut || rowLay.hint.some((ok) => !ok) ||
    shown.hint[0] !== t('settings.captureKeyHint', { key: keyLabel }) ||
    shown.hint[1] !== t('settings.captureFailed', { error: t('shot.errDisplay') }) || shown.warn !== 1 || shown.recording || shown.offDisabled) {
    throw new Error(`settings-capture-key: ${row} ${JSON.stringify(shown)}`);
  }
  await capture('settings-capture-key', lang, written);
  ctx.shotError = null;

  // Recording: a click waits for keys; Shift+S (it would type a capital S everywhere) and a bare
  // modifier are skipped, Ctrl+Shift+P becomes the key; Esc cancels and leaves the island open.
  if (!(await click('#captureKey'))) throw new Error('no capture key box');
  const rec = await getCapture();
  if (!rec.recording || rec.key !== t('settings.captureRecording') || rec.hint[0] !== t('settings.captureRecordingHint')) throw new Error(`recording: ${JSON.stringify(rec)}`);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-capture-recording', lang, []);
  await press({ key: 'S', code: 'KeyS', shiftKey: true });
  await press({ key: 'Control', code: 'ControlLeft', ctrlKey: true });
  if (!(await getCapture()).recording || ctx.config.get().screenshotShortcut !== 'Control+Alt+S') throw new Error('Shift+S or a bare Ctrl was taken as the key');
  await press({ key: 'p', code: 'KeyP', ctrlKey: true, shiftKey: true });
  await waitFor('the recorded key', () => ctx.config.get().screenshotShortcut === 'Control+Shift+P');
  if ((await getCapture()).recording) throw new Error('still recording after a key');
  await click('#captureKey');
  await press({ key: 'Escape', code: 'Escape' });
  await delay(150);
  const esc = await getCapture();
  const open = await testHook(`document.getElementById('island').classList.contains('is-expanded')`);
  if (esc.recording || open !== true || ctx.config.get().screenshotShortcut !== 'Control+Shift+P') throw new Error(`Esc while recording: ${JSON.stringify(esc)} open ${open}`);
  // The Turkish Q layout: the key right of U reads "ı" but records as I (from e.code), with the AltGr caution.
  await click('#captureKey');
  await press({ key: 'ı', code: 'KeyI', ctrlKey: true, altKey: true });
  await waitFor('Ctrl+Alt+I', () => ctx.config.get().screenshotShortcut === 'Control+Alt+I');
  sendStateNow();
  await waitFor('the AltGr line', async () => (await getCapture()).hint.length === 2);
  const altGr = await getCapture();
  if (altGr.hint[1] !== t('settings.captureAltGr', { key: 'I' }) || altGr.warn !== 1) throw new Error(`AltGr: ${JSON.stringify(altGr)}`);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-capture-altgr', lang, []);
  // The island's own key is refused as taken (before any registration).
  setSettings({ screenshotShortcut: 'Ctrl+Alt+V' });
  sendStateNow();
  await waitFor('taken', async () => (await getCapture()).hint[0] === t('settings.captureTaken', { key: 'Ctrl+Alt+V' }));
  if (ctx.screenshotShortcutError !== 'taken') throw new Error(`the island key as the screenshot key: ${ctx.screenshotShortcutError}`);
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-capture-taken', lang, []);
  // Off.
  if (!(await click('#btnCaptureOff'))) throw new Error('no Off button');
  await waitFor('the key off', () => ctx.config.get().screenshotShortcut === '');
  sendStateNow();
  await waitFor('the off hint', async () => { const c = await getCapture(); return c.hint[0] === t('settings.captureOff') && c.key === t('settings.captureOffKey') && c.offDisabled; });
  if (ctx.screenshotShortcutError !== null) throw new Error('an error stayed after Off');
  if (process.env.VORTEX_SMOKE_EXTRA) await capture('extra-capture-off', lang, []);
  setSettings({ screenshotShortcut: 'Control+Alt+S' });
  sendStateNow();
  console.log(`[vortex-smoke] screenshot (${lang}): ${name} in the pictures folder, the clipboard history and the drawer; camera chip, failure, recorder, AltGr, taken and Off ok`);
  ctx.clipboardHistory.clear({ keepPinned: false });
  const shotDir = path.join(app.getPath('userData'), 'pictures', 'Vortex2');
  for (const it of ctx.drawer.list()) if (path.dirname(it.path) === shotDir) ctx.drawer.remove(it.id);
  sendStateNow();
  await setView('compact');
}

// phone: one plain HTTP request to the smoke share on 127.0.0.1 (Node sets Host to host:port).
function smokeHttp(port, method, reqPath, headers, body) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', (error) => resolve({ status: 0, error: error.code || 'error', headers: {}, body: '' }));
    req.end(body);
  });
}

// phone: the real share on 127.0.0.1 (smoke never depends on the network): the page in the scene's
// language, an upload that lands in the Drawer with a blue strip and the "File received" pill, and a
// wrong token. Then the panel pictures with fake share states: the panel (also in Large), an upload
// in progress, no network, and the closed pill with the phone glyph. The link is never logged.
async function smokePhone(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  if (!ctx.phone || !ctx.drawer) throw new Error('the phone share or the drawer did not start');
  require('qrcode-generator'); // the app ships it as a dependency; a missing module fails the run here
  const getPhone = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getPhone())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };

  // The real server.
  await setView('compact');
  await smokeTestHook('setStrip', 'idle');
  const info = await ctx.phone.start({ host: '127.0.0.1' });
  if (!/^[0-9a-f]{32}$/.test(info.token) || !ctx.phone.running) throw new Error('the phone share did not start with a 32-hex token');
  const pagePath = `/s/${info.token}/`;
  const accept = { 'Accept-Language': lang === 'tr' ? 'tr-TR,tr;q=0.9,en;q=0.5' : 'en-US,en;q=0.9' };
  const page = await smokeHttp(info.port, 'GET', pagePath, accept);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  if (page.status !== 200 || !page.body.includes(`<html lang="${lang}"`) || !page.body.includes(esc(t('phone.page.files'))) || /<script/i.test(page.body)) {
    throw new Error(`phone page (${lang}): status ${page.status}`);
  }
  if (!String(page.headers['content-security-policy'] || '').includes("default-src 'none'") || page.headers['access-control-allow-origin'] !== undefined) {
    throw new Error('phone page headers: no strict CSP or a CORS header');
  }
  const fileName = lang === 'tr' ? 'telefondan-not.txt' : 'note-from-phone.txt';
  const boundary = 'vortexSmokeBoundary7d1';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="${fileName}"\r\nContent-Type: text/plain\r\n\r\n`),
    Buffer.from(lang === 'tr' ? 'Telefondan merhaba\n' : 'Hello from the phone\n'),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
  const up = await smokeHttp(info.port, 'POST', pagePath + 'u', { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.length), Accept: 'text/html' }, body);
  if (up.status !== 303 || !String(up.headers.location || '').endsWith('?done=1')) throw new Error(`phone upload: status ${up.status}`);
  const downloads = path.join(app.getPath('userData'), 'downloads', 'Vortex2');
  const top = buildState().drawer.items[0];
  if (!top || top.name !== fileName || path.dirname(top.path) !== downloads || !fs.existsSync(top.path)) {
    throw new Error(`the uploaded file is not first in the drawer: ${top ? top.name : 'none'}`);
  }
  if (fs.readdirSync(downloads).some((n) => n.endsWith('.part'))) throw new Error('a .part file was left behind');
  await waitFor('the blue strip', async () => (await testHook('window.__vortexTest.getStrip()')) === 'blue');
  await waitFor('the received flash', async () => (await testHook('window.__vortexTest.getMode()')) === 'status');
  const got = await getPhone();
  if (got.flash !== 'phone' || got.title !== t('phone.received') || got.sub !== fileName) throw new Error(`the received pill: ${JSON.stringify(got)}`);
  const listed = await smokeHttp(info.port, 'GET', pagePath, accept);
  if (!listed.body.includes(esc(fileName))) throw new Error('the page does not list the uploaded file');
  const wrong = await smokeHttp(info.port, 'GET', `/s/${'0'.repeat(32)}/`, accept);
  if (wrong.status !== 404 || wrong.body !== '') throw new Error(`a wrong token: status ${wrong.status}`);
  await ctx.phone.stop('user');
  const after = await smokeHttp(info.port, 'GET', pagePath, accept);
  if (ctx.phone.running || after.status === 200) throw new Error('the share still answers after Stop');
  for (const it of ctx.drawer.list()) if (path.dirname(it.path) === downloads) ctx.drawer.remove(it.id);
  await smokeTestHook('clearLimit');
  await smokeTestHook('setStrip', 'idle');

  // The pictures: fake share states (a fixed LAN address, port and token, never the real ones).
  const fakeUrl = 'http://192.168.1.24:51734/s/6d2f8a41c09b7e35f1a4d8c2b6e09f73/';
  const shared = () => ({
    available: true, running: true, url: fakeUrl, host: '192.168.1.24', port: 51734,
    adapters: [{ name: 'Wi-Fi', address: '192.168.1.24' }], chosen: '192.168.1.24',
    expiresAt: SMOKE_NOW + 9 * 60000 + 40000, requests: 3, upload: null, error: null
  });
  ctx.fake = smokeBaseline(lang);
  ctx.fake.phone = shared();
  sendStateNow();
  await setView('expanded');
  await smokeTab('drawer');
  await smokeTestHook('phonePanel', true, qrModules(fakeUrl));
  // Everything in the panel sits inside the view, nothing is cut, and the tiles are gone.
  const layout = () => testHook(`(() => {
    const v = document.getElementById('viewDrawer').getBoundingClientRect();
    const box = (id) => { const n = document.getElementById(id); const r = n && !n.hidden ? n.getBoundingClientRect() : null; return r && r.width > 0 ? r : null; };
    const inside = ['phoneQr', 'phoneUrl', 'phoneHint', 'phoneAdapterRow', 'phoneUpload', 'phoneStatus', 'phoneStop'].map(box).filter(Boolean)
      .every((r) => r.top >= v.top - 1 && r.bottom <= v.bottom + 1 && r.left >= v.left - 1 && r.right <= v.right + 1);
    const status = document.getElementById('phoneStatus');
    const clipped = !status.hidden && !status.classList.contains('is-long') && status.scrollWidth > status.clientWidth + 1;
    const tiles = getComputedStyle(document.querySelector('#viewDrawer .drawer')).display !== 'none';
    return JSON.stringify({ inside, clipped, tiles });
  })()`);
  const checkLayout = async (label) => {
    const lay = JSON.parse(await layout());
    if (!lay.inside || lay.clipped || lay.tiles) throw new Error(`${label}: ${JSON.stringify(lay)}`);
  };

  // 1. The panel (also in Large).
  await waitFor('the phone panel', async () => (await getPhone()).shown);
  const panel = await getPhone();
  if (!panel.tiles || panel.rects < 20 || panel.url !== fakeUrl || panel.status !== t('phone.stopsIn', { time: '9:40' }) ||
    panel.stop !== t('phone.stop') || panel.chip !== 'true') {
    throw new Error(`phone-panel: ${JSON.stringify(panel)}`);
  }
  await checkLayout('phone-panel');
  await capture('phone-panel', lang, written);
  setSettings({ islandSize: 'large' });
  await delay(60);
  await checkLayout('phone-panel-large');
  await capture('phone-panel-large', lang, written);
  setSettings({ islandSize: 'classic' });

  // 2. An upload in progress.
  const upName = lang === 'tr' ? 'tatil-fotoğrafı.jpg' : 'holiday-photo.jpg';
  ctx.fake.phone = { ...shared(), upload: { active: true, name: upName, received: 3200000, total: 8400000 } };
  sendStateNow();
  await waitFor('the upload line', async () => (await getPhone()).upload === t('phone.uploading', { name: upName, pct: 38 }));
  await checkLayout('phone-upload');
  await capture('phone-upload', lang, written);

  // Uncounted extras: two networks and the "no phone yet" hint; Vivid and Calm.
  if (process.env.VORTEX_SMOKE_EXTRA) {
    ctx.fake.phone = { ...shared(), requests: 0, expiresAt: SMOKE_NOW + 8 * 60000,
      adapters: [{ name: 'Ethernet', address: '10.0.0.7' }, { name: 'Wi-Fi', address: '192.168.1.24' }] };
    sendStateNow();
    await waitFor('the firewall hint', async () => (await getPhone()).status === t('phone.noRequestYet'));
    await checkLayout('extra-phone-quiet');
    await capture('extra-phone-quiet', lang, []);
    setSettings({ islandSize: 'large' });
    await delay(60);
    await checkLayout('extra-phone-quiet-large');
    await capture('extra-phone-quiet-large', lang, []);
    setSettings({ islandSize: 'classic' });
    ctx.fake.phone = shared();
    for (const theme of ['vivid', 'calm']) {
      setSettings({ theme });
      await capture(`extra-phone-panel-${theme}`, lang, []);
    }
    setSettings({ theme: DEFAULT_THEME });
  }

  // 3. No Wi-Fi or Ethernet address.
  ctx.fake.phone = { ...shared(), running: false, url: null, host: null, port: null, adapters: [], chosen: null, expiresAt: null, requests: 0, error: 'no-lan' };
  sendStateNow();
  await smokeTestHook('phonePanel', true, null);
  await waitFor('the no-network line', async () => (await getPhone()).status === t('phone.noLan'));
  const noLan = await getPhone();
  if (!noLan.warn || !noLan.qrEmpty || noLan.url !== '' || noLan.stop !== t('phone.closeBtn')) throw new Error(`phone-no-lan: ${JSON.stringify(noLan)}`);
  await checkLayout('phone-no-lan');
  await capture('phone-no-lan', lang, written);

  // 4. The closed pill while the share runs: the phone glyph, and a double-click opens the Drawer.
  ctx.fake.phone = shared();
  sendStateNow();
  await smokeTestHook('phonePanel', true, qrModules(fakeUrl));
  await setView('compact');
  await waitFor('the pill glyph', async () => (await getPhone()).pill);
  const ctxTab = await testHook('window.__vortexTest.contextTab()');
  const label = await testHook(`document.getElementById('pill').getAttribute('aria-label')`);
  if (ctxTab !== 'drawer' || !String(label).includes(t('phone.pillLabel'))) throw new Error(`phone-pill: tab ${ctxTab}, label ${label}`);
  await capture('phone-pill', lang, written);

  delete ctx.fake.phone;
  await smokeTestHook('phonePanel', false);
  sendStateNow();
  if (ctx.phone.running) await ctx.phone.stop('user');
  console.log(`[vortex-smoke] phone (${lang}): page, upload into the drawer, blue strip, wrong token, Stop, panel, upload, no network and pill ok`);
}

// battery: the glyph on the closed pill and Home (fake readings only; smoke never subscribes to
// the real Battery Status API), the low / critical strip, and Settings › General › Start with Windows.
async function smokeBattery(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('compact');
  await smokeTestHook('setStrip', 'idle');
  const click = (selector) => testHook(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const getBattery = async () => {
    const r = await testHook('JSON.stringify(window.__vortexTest.getBattery())');
    return typeof r === 'string' ? JSON.parse(r) : r;
  };
  const getStrip = () => testHook('window.__vortexTest.getStrip()');
  const pillLabel = () => testHook(`document.getElementById('pill').getAttribute('aria-label')`);
  const setBattery = async (reading) => {
    await smokeTestHook('setBattery', reading);
    await delay(60);
    return getBattery();
  };

  // The real battery never reaches a capture: nothing shows before the first fake reading.
  const before = await getBattery();
  if (before.shown || before.chip) throw new Error(`the real battery reached a smoke run: ${JSON.stringify(before)}`);

  // 1. The glyph and percent on the idle pill.
  const pill = await setBattery({ pct: 84, charging: false });
  const pct84 = t('battery.pct', { pct: 84 });
  if (!pill.shown || pill.text !== pct84 || pill.level !== 'ok' || pill.charging) throw new Error(`battery-pill: ${JSON.stringify(pill)}`);
  if (!String(await pillLabel()).includes(t('battery.label', { pct: 84 }))) throw new Error('battery-pill: the spoken label has no battery');
  if ((await getStrip()) !== 'idle') throw new Error('battery-pill: 84 % coloured the strip');
  await capture('battery-pill', lang, written);

  // 2. Below 20 %: an amber strip that names the battery, and an amber fill.
  const low = await setBattery({ pct: 18, charging: false });
  if ((await getStrip()) !== 'amber' || low.level !== 'low') throw new Error(`battery-low: strip ${await getStrip()}, ${JSON.stringify(low)}`);
  if (!String(await pillLabel()).includes(t('strip.batteryLow'))) throw new Error(`battery-low: the label does not name the battery: ${await pillLabel()}`);
  await capture('battery-low', lang, written);
  // Not pictured: below 10 % turns red; charging adds no new event and the fill is 'ok' again.
  const critical = await setBattery({ pct: 9, charging: false });
  if ((await getStrip()) !== 'red' || critical.level !== 'critical') throw new Error(`battery critical: strip ${await getStrip()}, ${JSON.stringify(critical)}`);
  if (!String(await pillLabel()).includes(t('strip.batteryCritical'))) throw new Error('battery critical: the label does not name the battery');
  const charging = await setBattery({ pct: 9, charging: true });
  if ((await getStrip()) !== 'red' || charging.level !== 'ok' || !charging.charging) throw new Error(`battery charging: strip ${await getStrip()}, ${JSON.stringify(charging)}`);
  // The same threshold does not fire twice: re-armed by the charge, 18 % fires amber once only.
  await setBattery({ pct: 18, charging: false });
  await smokeTestHook('setStrip', 'idle');
  await setBattery({ pct: 17, charging: false });
  if ((await getStrip()) !== 'idle') throw new Error('battery: 17 % after 18 % fired the low threshold again');
  await smokeTestHook('setStrip', 'idle');

  // 3. Home: the header chip with the bolt while charging (also in Large).
  await setView('expanded');
  await smokeTab('home');
  const home = await setBattery({ pct: 45, charging: true });
  const chipVisible = await testHook(`(() => { const n = document.getElementById('chipBattery'); const r = n.getBoundingClientRect(); const bolt = n.querySelector('.bat__bolt'); const glyph = n.querySelector('.bat').getBoundingClientRect(); return !n.hidden && r.width > 20 && glyph.left >= r.left && glyph.right <= r.right && getComputedStyle(bolt).display !== 'none'; })()`);
  if (!home.chip || home.chipLabel !== t('battery.charging', { pct: 45 }) || !home.chipCharging || !chipVisible) throw new Error(`battery-home: ${JSON.stringify(home)} visible ${chipVisible}`);
  await captureSizes('battery-home', lang, written);

  // 4. Settings › General › Start with Windows, switched on through the real switch.
  await setView('settings');
  await smokeScrollSettings('startup');
  const sw = '.switch[data-setting="launchAtLogin"]';
  const checked = () => testHook(`document.querySelector(${JSON.stringify(sw)}).getAttribute('aria-checked')`);
  if (ctx.config.get().launchAtLogin !== false || (await checked()) !== 'false') throw new Error('settings-startup: the switch is not off at the start');
  const label = await testHook(`document.querySelector('.setting [data-i18n="settings.launchAtLogin"]').textContent`);
  if (label !== t('settings.launchAtLogin')) throw new Error(`settings-startup: label ${JSON.stringify(label)}`);
  if (!(await click(sw))) throw new Error('settings-startup: the switch could not be clicked');
  await waitFor('Start with Windows in the config', async () => ctx.config.get().launchAtLogin === true);
  await waitFor('the switch reads on', async () => (await checked()) === 'true');
  const hint = await testHook(`(() => { const n = document.getElementById('launchAtLoginHint'); return JSON.stringify([n.textContent, n.classList.contains('is-warn')]); })()`);
  if (hint !== JSON.stringify([t('settings.launchAtLoginHint'), false])) throw new Error(`settings-startup: hint ${hint}`);
  await capture('settings-startup', lang, written);
  // Not pictured: the blocked and failed hints from Windows' state, then off again.
  ctx.loginItemError = 'failed';
  readLoginItem();
  sendStateNow();
  await waitFor('the failed hint', async () => (await testHook(`document.getElementById('launchAtLoginHint').textContent`)) === t('settings.launchAtLoginFailed'));
  ctx.loginItemError = null;
  if (!(await click(sw))) throw new Error('settings-startup: the switch could not be clicked off');
  await waitFor('Start with Windows off in the config', async () => ctx.config.get().launchAtLogin === false);
  await waitFor('the switch reads off', async () => (await checked()) === 'false');
  await waitFor('the plain hint', async () => (await testHook(`document.getElementById('launchAtLoginHint').textContent`)) === t('settings.launchAtLoginHint'));

  // Not pictured: Show battery off hides the glyph; null hides it; a crossing while open waits for collapse.
  await setView('compact');
  await smokeTestHook('setStrip', 'idle');
  await setBattery({ pct: 84, charging: false });
  setSettings({ batteryIndicator: false });
  await waitFor('Show battery off hides the glyph', async () => !(await getBattery()).shown);
  setSettings({ batteryIndicator: true });
  await waitFor('Show battery on brings it back', async () => (await getBattery()).shown);
  if ((await setBattery(null)).shown) throw new Error('battery: a null reading still shows');
  await setView('expanded');
  await setBattery({ pct: 18, charging: false });
  if ((await getStrip()) !== 'idle') throw new Error('battery: the strip changed while the island was open');
  await setView('compact');
  await waitFor('the kept crossing on collapse', async () => (await getStrip()) === 'amber');
  await smokeTestHook('setStrip', 'idle');

  // Crowded pill (not counted): focus mode, a full battery, the limit badge, the phone glyph and the
  // longest date-place texts; the percent gives way so nothing spills out of the pill.
  const crowded = async (name) => {
    await delay(80);
    const fit = JSON.parse(await testHook(`(() => {
      const island = document.getElementById('island');
      const body = document.getElementById('pillBody');
      return JSON.stringify({ scroll: body.scrollWidth, w: parseFloat(getComputedStyle(island).getPropertyValue('--pill-w')) });
    })()`));
    const b = await getBattery();
    if (!b.shown || fit.scroll > fit.w + 0.5) throw new Error(`${name}: the pill spills (${JSON.stringify(fit)}, ${JSON.stringify(b)})`);
    console.log(`[vortex-smoke] ${name}-${lang}: ${fit.scroll}/${fit.w} px, tight ${b.tight} out ${b.out}`);
    if (process.env.VORTEX_SMOKE_EXTRA) await capture(`extra-${name}`, lang, []);
  };
  ctx.fake = smokeBaseline(lang);
  ctx.fake.phone = { available: true, running: true, url: 'http://192.168.1.24:51734/s/6d2f8a41c09b7e35f1a4d8c2b6e09f73/', host: '192.168.1.24', port: 51734,
    adapters: [{ name: 'Wi-Fi', address: '192.168.1.24' }], chosen: '192.168.1.24', expiresAt: SMOKE_NOW + 9 * 60000, requests: 0, upload: null, error: null };
  ctx.fake.usage = smokeUsage('sleep');
  setSettings({ focusMode: true });
  sendStateNow();
  await setBattery({ pct: 100, charging: false });
  await crowded('pill-crowded');
  ctx.fake.usage = smokeUsage('alert');
  setSettings({ pillDate: 'countdown' });
  await crowded('pill-crowded-countdown');
  const left = 117 * 60000 + 42000;
  ctx.fake.timer = { status: 'running', durationMs: 7200000, endAt: SMOKE_NOW + left, remainingMs: left, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: null };
  sendStateNow();
  await crowded('pill-crowded-timer');
  setSettings({ focusMode: false, pillDate: 'short' });
  await smokeTestHook('setBattery', undefined);
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await delay(60);
  if ((await getBattery()).shown) throw new Error('battery: the baseline after the scene still shows a battery');
  console.log(`[vortex-smoke] battery (${lang}): pill, low and critical strip, charging, Home chip, Start with Windows, Show battery and crowded pill ok`);
}

// launcher: the grid with icons (also in Large), the empty state and the + menu (it flips up in
// Compact); then, not pictured, the real in-memory store: three seeded entries, a real click on a
// remove button, a move, and a pick that never opens a dialog.
function smokeLauncherItems(lang) {
  const tr = lang === 'tr';
  const base = tr ? 'C:\\Users\\Batu' : 'C:\\Users\\Alex';
  const item = (id, name, p, kind, missing = false) => ({ id, name, path: p, kind, missing });
  return [
    item('a1b2c3d4e5f6', 'Discord', `${base}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Discord Inc\\Discord.lnk`, 'shortcut'),
    item('b2c3d4e5f6a1', 'Visual Studio Code', `${base}\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe`, 'app'),
    item('c3d4e5f6a1b2', 'Spotify', `${base}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Spotify.lnk`, 'shortcut'),
    item('d4e5f6a1b2c3', tr ? 'Projeler' : 'Projects', `${base}\\Documents\\${tr ? 'Projeler' : 'Projects'}`, 'folder'),
    item('e5f6a1b2c3d4', tr ? 'Ders programı.pdf' : 'Timetable.pdf', `${base}\\Documents\\${tr ? 'Ders programı.pdf' : 'Timetable.pdf'}`, 'file'),
    item('f6a1b2c3d4e5', 'OBS Studio', 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe', 'app'),
    item('a6b5c4d3e2f1', tr ? 'Eski oyun' : 'Old game', 'D:\\Games\\Old\\game.exe', 'app', true)
  ];
}

async function smokeLauncher(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  ctx.fake.launcher = { available: true, max: 24, items: smokeLauncherItems(lang) };
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('expanded');
  await smokeTab('launcher');
  const grid = () => testHook(`JSON.stringify((() => {
    const g = document.getElementById('launcherGrid');
    return {
      tiles: g.querySelectorAll('.ltile:not(.ltile--add)').length,
      imgs: g.querySelectorAll('.ltile__img').length,
      add: Boolean(document.getElementById('launcherAdd')),
      missing: g.querySelectorAll('.ltile.is-missing').length,
      names: [...g.querySelectorAll('.ltile:not(.ltile--add) .ltile__name')].map((n) => n.textContent),
      emptyShown: !document.getElementById('launcherEmpty').hidden,
      raw: /launcher\\.|head\\.launcher|tab\\.launcher/.test(document.getElementById('viewLauncher').innerText + document.getElementById('tabBar').innerText)
    };
  })())`).then((r) => JSON.parse(r));
  await waitFor('the launcher icons', async () => (await grid()).imgs === 5, 4000);
  const g = await grid();
  if (g.tiles !== 7 || !g.add || g.missing !== 1 || g.emptyShown || g.raw) throw new Error(`launcher-tab: ${JSON.stringify(g)}`);
  // 1. The grid in Compact and Large; the ten-tab dock fits in both.
  await smokeDockCheck(lang, EXPECTED_TABS);
  await capture('launcher-tab', lang, written);
  setSettings({ islandSize: 'large' });
  await delay(120);
  await smokeDockCheck(lang, EXPECTED_TABS, 'large');
  await capture('launcher-tab-large', lang, written);
  setSettings({ islandSize: 'classic' });
  await delay(120);

  // 3. The + menu: both items visible and inside the view (it opens upward in Compact).
  const menuCheck = async (label) => {
    const r = JSON.parse(await testHook(`JSON.stringify((() => {
      const state = window.__vortexTest.launcherMenu(true);
      const m = document.getElementById('launcherMenu').getBoundingClientRect();
      const v = document.getElementById('viewLauncher').getBoundingClientRect();
      const items = [...document.querySelectorAll('#launcherMenu [data-launcher-pick]')].map((b) => { const q = b.getBoundingClientRect(); return q.width > 40 && q.height > 14 && q.top >= m.top - 1 && q.bottom <= m.bottom + 1; });
      return { ...state, inside: m.top >= v.top - 1 && m.bottom <= v.bottom + 1 && m.left >= v.left - 1 && m.right <= v.right + 1, items };
    })())`));
    if (!r.open || !r.inside || r.items.length !== 2 || r.items.includes(false)) throw new Error(`${label}: ${JSON.stringify(r)}`);
    return r;
  };
  const compactMenu = await menuCheck('launcher-menu');
  await capture('launcher-menu', lang, written);
  await smokeTestHook('launcherMenu', false);
  setSettings({ islandSize: 'large' });
  await delay(150);
  await menuCheck('launcher-menu (Large)');
  await smokeTestHook('launcherMenu', false);
  setSettings({ islandSize: 'classic' });
  await delay(120);

  // 2. The empty state.
  ctx.fake.launcher = { available: true, max: 24, items: [] };
  sendStateNow();
  await delay(120);
  const empty = await grid();
  if (!empty.emptyShown || empty.tiles !== 0) throw new Error(`launcher-empty: ${JSON.stringify(empty)}`);
  await capture('launcher-empty', lang, written);

  // Not pictured: the real in-memory store with real temp files.
  delete ctx.fake.launcher;
  if (!ctx.launcher) throw new Error('the launcher store did not start');
  const dir = path.join(app.getPath('userData'), 'smoke-launcher', lang);
  fs.mkdirSync(path.join(dir, 'folder'), { recursive: true });
  const fileA = path.join(dir, 'tool.exe');
  const fileB = path.join(dir, 'readme.txt');
  fs.writeFileSync(fileA, 'x');
  fs.writeFileSync(fileB, 'x');
  for (const it of ctx.launcher.list()) ctx.launcher.remove(it.id);
  const seeded = ctx.launcher.add([fileA, fileB, path.join(dir, 'folder')]);
  if (seeded.added.length !== 3) throw new Error(`launcher store: ${JSON.stringify(seeded)}`);
  sendStateNow();
  await waitFor('three launcher tiles', async () => (await grid()).tiles === 3, 3000);
  const removed = await testHook(`(() => { const x = document.querySelectorAll('#launcherGrid .ltile:not(.ltile--add) [data-role="remove"]')[1]; if (!x) return false; x.click(); return true; })()`);
  if (!removed) throw new Error('launcher store: no remove button on the second tile');
  await waitFor('two launcher entries', () => buildState().launcher.items.length === 2, 3000);
  const left = buildState().launcher.items;
  if (left.some((it) => it.path === fileB)) throw new Error('launcher store: the wrong entry was removed');
  ctx.launcher.move(left[1].id, 0);
  sendStateNow();
  await waitFor('the moved tile first', async () => (await grid()).names[0] === left[1].name, 3000);
  const pick = await testHook(`window.vortex.launcherPick('file').then((r) => JSON.stringify(r))`);
  if (!JSON.parse(pick).smoke) throw new Error(`launcher pick opened something in smoke: ${pick}`);
  for (const it of ctx.launcher.list()) ctx.launcher.remove(it.id);
  delete ctx.fake.launcher;
  console.log(`[vortex-smoke] launcher (${lang}): 7 tiles with 5 icons, ten-tab dock in Compact and Large, menu ${compactMenu.up ? 'above' : 'below'} the + tile, empty state; store remove/move/pick ok`);
}

// Drawer drag-and-drop: the drop highlight over a full Drawer, the "added" line and the launcher routing.
// Real drags cannot carry real paths in smoke, so the visuals use the renderer hooks and the data the store.
async function smokeDrop(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  if (!ctx.drawer) throw new Error('the drawer store did not start');
  ctx.drawer.clear();
  smokeDrawerFiles(lang);
  await setView('expanded');
  await smokeTab('drawer');
  await delay(300); // the tiles ask main for their Windows file icons
  const dragOver = async (on) => JSON.parse(await testHook(`JSON.stringify(window.__vortexTest.dragOver(${on ? 'true' : 'false'}))`));
  const islandDrag = () => testHook("document.getElementById('island').classList.contains('is-dragover')");

  // 1. Files held over the open Drawer, in Compact and Large.
  const over = await dragOver(true);
  if (!over.active || over.launcher || over.view !== 'drawer' || !(await islandDrag())) throw new Error(`drawer-dropping: ${JSON.stringify(over)}`);
  await capture('drawer-dropping', lang, written);
  setSettings({ islandSize: 'large' });
  await capture('drawer-dropping-large', lang, written);
  setSettings({ islandSize: 'classic' });
  await dragOver(false);
  if (await islandDrag()) throw new Error('drawer-dropping: the highlight stayed after the drag left');

  // 2. What a drop of three files says (the store adds them, the line is not a warning).
  ctx.drawer.clear();
  const dir = path.join(app.getPath('userData'), 'smoke-drop', lang);
  fs.mkdirSync(dir, { recursive: true });
  const names = lang === 'tr' ? ['not.txt', 'tablo.xlsx', 'foto.jpg'] : ['note.txt', 'sheet.xlsx', 'photo.jpg'];
  const res = ctx.drawer.add(names.map((n) => { const p = path.join(dir, n); fs.writeFileSync(p, Buffer.alloc(4096, 32)); return p; }));
  if (res.added.length !== 3 || res.evicted !== 0) throw new Error(`drawer-added store: ${JSON.stringify(res)}`);
  sendStateNow();
  await delay(300);
  const line = JSON.parse(await testHook(`JSON.stringify(window.__vortexTest.flashDrawer('drawer.added', { n: 3 }, { ok: true }))`));
  const want = ctx.i18n.t(lang, 'drawer.added', { n: 3 });
  if (line.text !== want || line.warn) throw new Error(`drawer-added: ${JSON.stringify(line)} (want ${JSON.stringify(want)})`);
  await capture('drawer-added', lang, written);

  // Not pictured: on the open Launcher tab a drag keeps the tab and lights the launcher instead.
  await smokeTab('launcher');
  const onLauncher = await dragOver(true);
  if (!onLauncher.active || !onLauncher.launcher || onLauncher.view !== 'launcher') throw new Error(`launcher drop routing: ${JSON.stringify(onLauncher)}`);
  const cleared = await dragOver(false);
  if (cleared.active || cleared.launcher) throw new Error(`launcher drop cleared: ${JSON.stringify(cleared)}`);
  ctx.drawer.clear();
  sendStateNow();
  console.log(`[vortex-smoke] drop (${lang}): drawer highlight in Compact and Large, "${want}" line, launcher tab keeps the drop`);
}

// update: the real updater driven once with a fake GitHub answer (not pictured), then the Home
// card, Settings > About while downloading and when ready (pictures use ctx.fake.update).
async function smokeUpdate(lang, written) {
  await resetPipeline();
  ctx.fake = smokeBaseline(lang);
  sendStateNow();
  await smokeTestHook('setNow', SMOKE_NOW);
  await smokeTestHook('clearPeek');
  await setView('compact');
  await smokeTestHook('setStrip', 'idle');
  const tt = (key, vars) => ctx.i18n.t(lang, key, vars);
  const SIZE = 2 * 1024 * 1024;
  const fixture = {
    tag_name: 'v0.6.1', draft: false, prerelease: false, published_at: '2026-11-13T09:00:00Z',
    html_url: 'https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/tag/v0.6.1',
    assets: [{ name: 'Vortex-Setup-0.6.1.exe', size: SIZE, browser_download_url: RELEASE_DOWNLOAD_PREFIX + 'v0.6.1/Vortex-Setup-0.6.1.exe' }]
  };
  const fakeFetch = async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(fixture));
    let done = false;
    return {
      status: 200,
      headers: { get: (k) => (String(k).toLowerCase() === 'etag' ? '"smoke"' : null) },
      body: { getReader: () => ({ read: async () => { if (done) return { done: true }; done = true; return { done: false, value: bytes }; }, cancel: async () => {} }) }
    };
  };
  if (ctx.updater) ctx.updater.stop();
  ctx.updater = createUpdater({
    currentVersion: '0.6.0', fetch: fakeFetch, dir: null, tmpDir: path.join(app.getPath('userData'), 'smoke-update'), packaged: false,
    isEnabled: () => true, onChange: scheduleBroadcast,
    onAvailable: (latest) => signalRenderer({ type: 'update', phase: 'available', version: latest.version })
  });
  await ctx.updater.check({ manual: true });
  sendStateNow();
  const real = buildState().update;
  if (!real.available || real.latest.version !== '0.6.1') throw new Error(`update check: ${JSON.stringify(real)}`);
  await waitFor('the blue update strip', async () => (await testHook('window.__vortexTest.getStrip()')) === 'blue');
  const label = String(await testHook(`document.getElementById('pill').getAttribute('aria-label')`));
  if (!label.includes(tt('strip.update'))) throw new Error(`update strip: the label does not name the update: ${label}`);
  const download = await ctx.updater.download();
  if (!download || download.error !== 'invalid') throw new Error(`update download unpackaged: ${JSON.stringify(download)}`);
  await smokeTestHook('setStrip', 'idle');

  const base = {
    enabled: true, current: '0.6.0', packaged: true, phase: 'available',
    latest: { version: '0.6.1', pageUrl: fixture.html_url, publishedAt: fixture.published_at },
    available: true, dismissed: false, lastCheckAt: SMOKE_NOW - 120000, progress: null, installing: false, error: null
  };
  const show = async (update) => {
    ctx.fake.update = { ...base, ...update };
    sendStateNow();
    await delay(120);
  };
  const read = (id) => testHook(`(() => { const n = document.getElementById(${JSON.stringify(id)}); return n ? JSON.stringify({ hidden: n.hidden || n.offsetParent === null, text: n.textContent, disabled: Boolean(n.disabled) }) : 'null'; })()`).then((r) => JSON.parse(r));

  // 1. Home: the calm card with Download and Later (also in Large). looks (Vortex2): the card
  // lives on the Classic Home style; Dials and Colours leave it to Settings › About.
  setSettings({ homeStyle: 'classic' });
  await setView('expanded');
  await smokeTab('home');
  await show({});
  const card = await read('homeUpdate');
  const homeBtn = await read('homeUpdateAction');
  if (card.hidden || !card.text.includes(tt('update.available', { version: '0.6.1' })) || homeBtn.hidden || homeBtn.text !== tt('update.download')) {
    throw new Error(`update-home: ${JSON.stringify({ card, homeBtn })}`);
  }
  await captureSizes('update-home', lang, written);
  setSettings({ homeStyle: 'dials' });

  // 2. Settings > About while downloading: the bar and the percent.
  await setView('settings');
  await show({ phase: 'downloading', progress: { received: 52000000, total: 121565657 } });
  await smokeScrollSettings('about');
  const bar = await read('updateBar');
  const status = await read('updateStatus');
  const pct = lang === 'tr' ? '%43' : '43%';
  if (bar.hidden || !status.text.includes(pct)) throw new Error(`settings-about: ${JSON.stringify({ bar, status })}`);
  await capture('settings-about', lang, written);

  // 3. Ready: Restart and install, with the unsigned hint.
  await show({ phase: 'ready' });
  const ready = await read('btnUpdateAction');
  const readyStatus = await read('updateStatus');
  if (ready.text !== tt('update.install') || !readyStatus.text.includes(tt('update.unsignedHint'))) throw new Error(`settings-about-ready: ${JSON.stringify({ ready, readyStatus })}`);
  await capture('settings-about-ready', lang, written);

  // Not pictured: unpackaged, blocked, installing and up to date.
  await show({ packaged: false });
  if ((await read('btnUpdateAction')).text !== tt('update.openPage')) throw new Error('update: unpackaged does not offer the release page');
  await show({ phase: 'ready', error: 'blocked' });
  if ((await read('btnUpdateAction')).text !== tt('update.showFile') || (await read('updateStatus')).text !== tt('update.errorBlocked')) throw new Error('update: blocked state');
  await show({ phase: 'ready', installing: true });
  if (!(await read('btnUpdateAction')).disabled) throw new Error('update: the install button is not disabled while installing');
  await show({ phase: 'idle', available: false, lastCheckAt: SMOKE_NOW });
  const upPrefix = tt('update.upToDate', { time: '|' }).split('|')[0];
  if (!(await read('updateStatus')).text.startsWith(upPrefix)) throw new Error('update: up-to-date text');

  delete ctx.fake.update;
  ctx.updater.stop();
  ctx.updater = null;
  sendStateNow();
  await setView('compact');
  console.log(`[vortex-smoke] update (${lang}): check found 0.6.1, blue strip, Home card, About downloading and ready`);
}

async function runSmoke() {
  const deadline = setTimeout(() => failSmoke(new Error(`smoke run timed out after ${SMOKE_TIMEOUT_MS / 1000} s`)), SMOKE_TIMEOUT_MS);
  fs.mkdirSync(SMOKE_DIR, { recursive: true });
  ctx.win.webContents.on('console-message', (event) => {
    console.log(`[renderer:${event.level}] ${event.message}`);
  });
  ctx.win.webContents.on('did-fail-load', (_e, code, desc) => failSmoke(new Error(`island UI failed to load: ${code} ${desc}`)));
  if (!ctx.win.isVisible()) ctx.win.showInactive();

  await waitForRenderer();
  const hook = await testHook('window.__vortexTest ? Object.keys(window.__vortexTest).join(",") || typeof window.__vortexTest : "absent"');
  console.log(`[vortex-smoke] userData=${app.getPath('userData')} port=${serverPort()} __vortexTest=${JSON.stringify(hook)}`);

  const written = [];
  // VORTEX_SMOKE_ONLY=smokeLimitsUi,smokeLooks runs only those steps (a quick look while working;
  // the screenshot count is not checked then).
  const only = String(process.env.VORTEX_SMOKE_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
  const steps = [smokeLanguage, smokeV2, smokeCodex, smokeLimits, smokeLimitsUi, smokeFocusKeys, smokePace,
    smokeStrip, smokeTimer, smokeClipboard, smokeNotes, smokeAsk /* ask (Vortex2) */, smokeTabs, smokeScreenshot,
    smokePhone, smokeBattery, smokeLauncher, smokeDrop, smokeUpdate /* update: */, smokeLooks /* looks (Vortex2) */];
  for (const lang of SMOKE_LANGS) {
    for (const step of steps) {
      if (only.length && !only.includes(step.name)) continue;
      await step(lang, written);
    }
  }
  if (only.length) {
    clearTimeout(deadline);
    console.log(`[vortex-smoke] OK (only ${only.join(', ')}): ${written.length} screenshots in ${SMOKE_DIR}\n  ${written.join('\n  ')}`);
    shutdown();
    app.exit(0);
    return;
  }
  // 37 scenes per language (7 of them the pill date shots), 12 also in the Large size, the
  // 2 Codex scenes, the 7 limits scenes, the 4 summary / focus / keys scenes (focus-on is two),
  // the 4 theme scenes (settings-theme and the Calm home, agents and compact views), the
  // 2 renewal reminder scenes (the reminder on the pill and Settings > Limits at the reminder
  // choices), the 2 pace scenes (the Limits page with the 7-day chart, fits and runs out),
  // the 2 renewal scenes (the countdown pill and the renewed card), the 1 launch summary scene,
  // the 5 non-default theme scenes (the Vivid pill, Home, Limits and Settings, and the Rose accent) and
  // the 4 strip scenes (the blue line after a PC notification, the dashed red line in focus mode,
  // green and red in Vivid) and the 5 timer scenes (the idle tab, also in Large, the countdown on
  // the pill, after a working agent's line, and the "Time's up" card) and the 4 clipboard scenes
  // (the history tab, also in Large, its empty state and Settings › Clipboard) and the 3 notes scenes
  // (the tab, also in Large, and its empty state) and the 2 tab scenes (Settings › Hide tabs and the
  // dock without two hidden tabs) and the 2 screenshot scenes (the "Screenshot saved" pill and
  // Settings › General › Screenshot key) and the 5 phone scenes (the share panel, also in Large, an
  // upload in progress, no network, and the closed pill with the phone glyph) and the 5 battery /
  // start with Windows scenes (the pill glyph, the low-battery strip, the Home chip, also in Large,
  // and Settings › General › Start with Windows) and the 4 launcher scenes (the grid, also in Large,
  // the + menu and the empty state) and the 3 drop scenes (files held over the Drawer, also in Large,
  // and the "added" line) and the 4 update scenes (the Home card, also in Large, Settings › About
  // while downloading and when ready).
  const expected = (37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5 + 4 + 5 + 4 + 3 + 2 + 2 + 5 + 5 + 4 + 3 + 4 + 4 /* Vortex2: ask x2, reply-card, tour */ + 14 /* looks (Vortex2): Limits gauges x2, Home styles x5, Settings x2, lux x5 */ + 2 /* tuck (Vortex2): the line, the green line */) * SMOKE_LANGS.length;
  if (written.length !== expected) throw new Error(`expected ${expected} screenshots, wrote ${written.length}`);
  clearTimeout(deadline);
  console.log(`[vortex-smoke] OK: ${written.length} screenshots in ${SMOKE_DIR}\n  ${written.join('\n  ')}`);
  shutdown();
  app.exit(0);
}

// ---------- Demo mode (--demo): the pieces of the smoke run that src/main/demo.js drives ----------

function demoApi() {
  return {
    ctx, app, fs, path, delay, feed, postHook, waitForPending, resetPipeline, waitForRenderer, testHook,
    setView, smokeTab, smokeTestHook, smokeScrollSettings, setSettings, sendStateNow, signalRenderer,
    sendArt, smokeBaseline, smokeTrack, smokeArt, smokeNotifications, smokeSearchResults, smokeDrawerFiles,
    serverPort, shutdown, dir: SMOKE_DIR,
    // v0.4 / v0.5 scenes: fake limits, history and the launch card, judged at the fixed SMOKE_NOW clock
    smokeUsage, smokeHistory, showLaunchSummary, SMOKE_NOW
  };
}
