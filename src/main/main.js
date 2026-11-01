'use strict';
// Vortex main process: lifecycle, wiring between the hook server, session store, island window,
// tray, notifications and the Claude Code hook installer. Also hosts the VORTEX_SMOKE screenshot mode.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const electron = require('electron');

const { app, ipcMain, Notification, globalShortcut, screen } = electron;

const ROOT = path.join(__dirname, '..', '..');
const ICON_PATH = path.join(ROOT, 'assets', 'icon.png');
const LOCALES_DIR = path.join(ROOT, 'src', 'shared', 'locales');
const BROADCAST_MS = 30;
const CLEAR_STALE_MS = 60 * 1000;
const NOTIFY_TYPES = new Set(['done', 'permission', 'error']);

// ---------- Mode / data directory (must run before app 'ready') ----------

function resolveSmokeDir() {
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

app.setAppUserModelId('com.batu.vortex');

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
  connection: { installed: false, upToDate: false, port: null, error: null },
  shortcut: null,
  shortcutError: null, // 'taken' | 'invalid' | null (the renderer localizes it)
  quitting: false,
  timers: [],
  notifications: new Set(),
  readyResolve: null,
  ready: null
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
  'notify.doneTitle': 'Done',
  'notify.doneBody': '{project} finished.',
  'notify.permissionTitle': 'Needs your OK',
  'notify.permissionBody': '{project} wants to use {tool}.',
  'notify.errorTitle': 'Something went wrong',
  'notify.errorBody': '{project} stopped with an error.'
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

// ---------- State broadcast ----------

function publicSettings() {
  const { token, ...rest } = ctx.config.get();
  return rest;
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
    // Extras (not required by the contract) so the renderer needs no file access:
    lang: currentLang(),
    locale: osLocale(),
    locales: ctx.i18n.dicts,
    shortcutError: ctx.shortcutError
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
  ctx.visible = true;
  updateTray();
}

function hideIsland() {
  if (!winAlive()) return;
  sendCommand('collapse');
  ctx.win.hide();
  ctx.visible = false;
  updateTray();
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

function toggleIsland() {
  if (ctx.expanded && ctx.visible) {
    sendCommand('collapse');
  } else {
    expandIsland();
  }
}

function openSettings() {
  showIsland();
  sendCommand('settings');
  focusIsland();
}

// ---------- Notifications ----------

function notifyFor(sig) {
  if (SMOKE || !sig || !NOTIFY_TYPES.has(sig.type)) return;
  const cfg = ctx.config.get();
  // An expanded island only counts as "seen" while it has focus: it may have opened itself for a
  // permission request while the user is away.
  if (!cfg.notifications) return;
  if (ctx.expanded && winAlive() && ctx.win.isFocused()) return;
  if (!Notification.isSupported()) return;
  const project = sig.project || 'Claude Code';
  let title;
  let body;
  if (sig.type === 'done') {
    title = t('notify.doneTitle');
    body = t('notify.doneBody', { project });
  } else if (sig.type === 'error') {
    title = t('notify.errorTitle');
    body = t('notify.errorBody', { project });
  } else {
    const pending = (buildState().pending || []).find((p) => p.sessionId === sig.sessionId);
    title = t('notify.permissionTitle');
    const tool = (pending && pending.tool) || sig.tool || 'Claude Code';
    body = t('notify.permissionBody', { project, tool });
  }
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
  const server = createHookServer({
    store,
    getConfig: () => ctx.config.get(),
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
          await ctx.installer.install({ settingsPath: claudeSettingsPath(), port, token: cfg.token });
          ctx.hookError = null;
        } catch (err) {
          ctx.hookError = `Could not update Claude Code hooks for port ${port}: ${errMessage(err)}`;
        }
      }
    }
  } catch (err) {
    ctx.serverError = `Hook server failed to start: ${errMessage(err)}`;
    console.error('[vortex]', ctx.serverError);
  }
}

function serverPort() {
  return (ctx.server && ctx.server.port) || null;
}

async function refreshConnection(extraError = null) {
  const cfg = ctx.config.get();
  const port = serverPort() || cfg.port;
  const next = { installed: false, upToDate: false, port, error: extraError || ctx.serverError || ctx.hookError || null };
  try {
    const st = await ctx.installer.status({ settingsPath: claudeSettingsPath(), port, token: cfg.token });
    next.installed = Boolean(st && st.installed);
    next.upToDate = Boolean(st && st.upToDate);
    if (st && st.error) next.error = next.error || errMessage(st.error);
  } catch (err) {
    next.error = next.error || errMessage(err);
  }
  ctx.connection = next;
  updateTray();
  scheduleBroadcast();
  return { ...next };
}

async function connectClaude() {
  try {
    const port = serverPort();
    if (!port) throw new Error(ctx.serverError || 'Hook server is not running.');
    await ctx.installer.install({ settingsPath: claudeSettingsPath(), port, token: ctx.config.get().token });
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
    await ctx.installer.uninstall({ settingsPath: claudeSettingsPath() });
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
    await ctx.installer.install({ settingsPath: claudeSettingsPath(), port: serverPort(), token: cfg.token });
    if (!cfg.hooksInstalled) ctx.config.set({ hooksInstalled: true });
    ctx.hookError = null;
    await refreshConnection();
  } catch (err) {
    ctx.hookError = `Could not update Claude Code hooks: ${errMessage(err)}`;
    await refreshConnection();
  }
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
  shortcut: (v) => typeof v === 'string' && v.length <= 64
};

function applyLoginItem(on) {
  if (SMOKE) return;
  try {
    const opts = { openAtLogin: Boolean(on) };
    if (!app.isPackaged) {
      opts.path = process.execPath;
      opts.args = [path.resolve(app.getAppPath())];
    }
    app.setLoginItemSettings(opts);
  } catch (err) {
    console.warn('[vortex] could not change launch-at-login:', errMessage(err));
  }
}

function registerShortcut() {
  if (SMOKE) return;
  if (ctx.shortcut) {
    try {
      globalShortcut.unregister(ctx.shortcut);
    } catch {
      // ignore
    }
    ctx.shortcut = null;
  }
  ctx.shortcutError = null;
  const accel = ctx.config.get().shortcut;
  if (!accel) return;
  try {
    if (globalShortcut.register(accel, toggleIsland)) {
      ctx.shortcut = accel;
    } else {
      ctx.shortcutError = 'taken';
      console.warn(`[vortex] shortcut ${accel} is already used by another app`);
    }
  } catch (err) {
    ctx.shortcutError = 'invalid';
    console.warn(`[vortex] invalid shortcut ${accel}: ${errMessage(err)}`);
  }
}

function setSettings(partial) {
  const patch = {};
  if (partial && typeof partial === 'object') {
    for (const [key, value] of Object.entries(partial)) {
      if (Object.prototype.hasOwnProperty.call(SETTABLE, key) && SETTABLE[key](value)) patch[key] = value;
    }
  }
  if (Object.keys(patch).length) {
    ctx.config.set(patch);
    if ('launchAtLogin' in patch) applyLoginItem(patch.launchAtLogin);
    if ('shortcut' in patch) registerShortcut();
    if ('language' in patch) updateTray();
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
    ctx.readyResolve();
  });
  ipcMain.on('vortex:interactive', (event, on) => {
    if (!fromIsland(event)) return;
    if (on) ctx.win.setIgnoreMouseEvents(false);
    else ctx.win.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('vortex:expanded', (event, on) => {
    if (!fromIsland(event)) return;
    ctx.expanded = Boolean(on);
    scheduleBroadcast();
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
}

// ---------- Window + tray ----------

function createWindow() {
  const { createIslandWindow, positionWindow } = require('./window');
  const win = createIslandWindow({
    search: SMOKE ? 'smoke' : undefined,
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
    if (!SMOKE && ctx.expanded) sendCommand('collapse');
  });
  // A (re)loaded page starts compact and not interactive; the window must match, or a renderer
  // that died while the pointer was on the island leaves the whole window swallowing clicks.
  const resetInteraction = () => {
    if (!winAlive()) return;
    ctx.win.setIgnoreMouseEvents(true, { forward: true });
    ctx.expanded = false;
  };
  win.webContents.on('did-finish-load', () => {
    resetInteraction();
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
    recenterTimer = setTimeout(() => positionWindow(ctx.win), 150);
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
  ctx.config = createConfig(app.getPath('userData'));
  if (SMOKE) {
    ctx.config.set({ sound: false, notifications: false, hooksInstalled: false, launchAtLogin: false });
  }

  const historyFile = SMOKE ? null : path.join(app.getPath('userData'), 'history.json');
  Object.assign(ctx, createPipeline(historyFile));

  registerIpc();
  createWindow();
  createAppTray();
  registerShortcut();
  if (ctx.config.get().launchAtLogin) applyLoginItem(true);

  await startServer();
  await refreshConnection();
  await healHooks();

  ctx.timers.push(
    setInterval(() => {
      try {
        ctx.store.clearStale();
      } catch (err) {
        console.warn('[vortex] clearStale failed:', errMessage(err));
      }
    }, CLEAR_STALE_MS)
  );

  if (SMOKE) runSmoke().catch(failSmoke);
}

function shutdown() {
  ctx.quitting = true;
  for (const timer of ctx.timers) clearInterval(timer);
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

if (!app.requestSingleInstanceLock()) {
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
  app.whenReady().then(start).catch((err) => {
    if (SMOKE) return failSmoke(err);
    console.error('[vortex] startup failed:', err);
    app.exit(1);
  });
}

// ---------- Smoke / screenshot mode ----------

const SMOKE_LANGS = ['en', 'tr'];
const SMOKE_TIMEOUT_MS = 180 * 1000;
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

function postHook(body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: serverPort(),
        path: '/vortex-hook',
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
  ctx.config.set({ language: lang });
  updateTray();
  sendStateNow();
  const text = SCENE[lang];
  const A = `smoke-a-${lang}`;
  const B = `smoke-b-${lang}`;
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdB = 'C:\\dev\\api-server';

  await setView('compact');
  await setView('expanded');
  await capture('empty-expanded', lang, written);
  await setView('compact');

  feed({ hook_event_name: 'SessionStart', session_id: A, cwd: cwdA, source: 'startup', model: 'claude-opus-5-5' });
  await capture('idle', lang, written);

  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: text.promptA });
  const readInput = { file_path: `${cwdA}\\src\\settings.js` };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_use_id: 'a1' });
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_response: {}, tool_use_id: 'a1' });
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a2' });
  await capture('working', lang, written);

  feed({ hook_event_name: 'SessionStart', session_id: B, cwd: cwdB, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: B, cwd: cwdB, prompt: text.promptB });
  const bash = { command: 'npm test -- login', description: 'Run login tests' };
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_use_id: 'b1' });
  feed({ hook_event_name: 'PostToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_response: {}, tool_use_id: 'b1' });
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Grep', tool_input: { pattern: 'refreshToken' }, tool_use_id: 'b2' });
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_response: {}, tool_use_id: 'a2' });
  await setView('expanded');
  await capture('expanded-sessions', lang, written);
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
  await setView('expanded');
  await capture('waiting-expanded', lang, written);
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
  await capture('settings', lang, written);
  await setView('compact');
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
  for (const lang of SMOKE_LANGS) await smokeLanguage(lang, written);
  const expected = 8 * SMOKE_LANGS.length;
  if (written.length !== expected) throw new Error(`expected ${expected} screenshots, wrote ${written.length}`);
  clearTimeout(deadline);
  console.log(`[vortex-smoke] OK: ${written.length} screenshots in ${SMOKE_DIR}\n  ${written.join('\n  ')}`);
  shutdown();
  app.exit(0);
}
