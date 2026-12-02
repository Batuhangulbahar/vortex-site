'use strict';

// Notifications from every app on the PC (WhatsApp, Discord, Chrome, ...), read through
// src/helpers/notify.ps1. Electron-free so plain Node can test it.
//
// createNotifications({ getConfig, createHelper?, spawnImpl?, script?, now?, max? }) returns an
// EventEmitter with:
//   start() / stop()          run or stop the helper (start is a no-op while pcNotifications is false)
//   applyConfig()             call after settings change: starts/stops the helper, re-emits 'change'
//   handleMessage(msg)        one helper JSON message (also used by smoke mode with fake data)
//   getState()                { available, access, failed, items, unread } - safe to send to the renderer
//   open(id)                  Promise<boolean>: launch the app (explorer.exe shell:AppsFolder\<appId>)
//   dismiss(id) / clear() / markRead()
//   pause() / resume()        stop/restart polling while the session is locked or suspended
//   events: 'change' (no payload), 'peek' (one renderer-safe item; never while focusMode is on)
//
// Privacy: items live in memory only (max 50) and are never written to disk or logged. When
// notificationContent is false, title and body never leave this module.

const EventEmitter = require('node:events');
const path = require('node:path');
const childProcess = require('node:child_process');

const MAX_ITEMS = 50;
const SEEN_LIMIT = 1000;
const ICON_LIMIT = 100;
const ICON_MAX_CHARS = 300 * 1024;
const OWN_APP_ID = 'com.batu.vortex2';
const SCRIPT = path.join(__dirname, '..', 'helpers', 'notify.ps1');
const ACCESS_VALUES = new Set(['Allowed', 'Denied', 'Unspecified']);
const LIMITS = { appId: 300, app: 80, title: 300, body: 600 };

// C0/C1 controls (newline in body is kept), zero-width and bidi formatting characters.
const CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const ICON_RE = /^data:image\/(png|jpeg|gif|bmp|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
// AUMIDs look like "Microsoft.YourPhone_8wekyb3d8bbwe!App", "com.squirrel.Discord.Discord",
// "{6D809377-...}\Google\Chrome\Application\chrome.exe" or "C:\Tools\app.exe".
const APP_ID_RE = /^(?:[A-Za-z]:\\)?[A-Za-z0-9{][A-Za-z0-9 ._\-!{}\\()+~@#]*$/;

function cleanText(value, max, keepNewlines) {
  if (typeof value !== 'string') return '';
  let s = value.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '');
  if (!keepNewlines) s = s.replace(/\n+/g, ' ');
  s = s.trim();
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeId(id) {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) return String(id);
  if (typeof id === 'string' && /^\d{1,20}$/.test(id)) return id;
  return null;
}

// Only ids that cannot be read as an explorer switch, a path escape or a second argument.
function isSafeAppId(appId) {
  return typeof appId === 'string'
    && appId.length > 0
    && appId.length <= LIMITS.appId
    && APP_ID_RE.test(appId)
    && !appId.includes('..')
    && !/\s$/.test(appId);
}

function openAppArgs(appId) {
  if (!isSafeAppId(appId)) return null;
  return [`shell:AppsFolder\\${appId}`];
}

function explorerPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.win32.join(root, 'explorer.exe');
}

function readSettings(getConfig) {
  let cfg = {};
  try { cfg = (getConfig && getConfig()) || {}; } catch { cfg = {}; }
  return {
    enabled: cfg.pcNotifications !== false,
    content: cfg.notificationContent !== false,
    // focus: focus mode collects notifications quietly (listed, never peeked).
    dnd: cfg.focusMode === true,
    muted: new Set(Array.isArray(cfg.mutedApps) ? cfg.mutedApps.filter((a) => typeof a === 'string') : [])
  };
}

function defaultCreateHelper(opts) {
  // Required lazily: helper-process.js is shared and only needed when the real helper runs.
  return require('./helper-process').createHelper(opts);
}

function createNotifications(options = {}) {
  const {
    getConfig = () => ({}),
    createHelper = defaultCreateHelper,
    spawnImpl = childProcess.spawn,
    script = SCRIPT,
    now = Date.now,
    max = MAX_ITEMS,
    platform = process.platform
  } = options;

  const emitter = new EventEmitter();
  let items = []; // newest first: { key, id, appId, app, title, body, time, read }
  const seen = new Set(); // ids already handled, so a dismissed or cleared toast never comes back
  const icons = new Map(); // appId -> data URL (the helper sends each icon once)
  let access = 'unknown';
  let helper = null;
  let helperFailed = false;
  let paused = false; // session locked / suspended: the helper skips its polls

  const changed = () => emitter.emit('change');

  function remember(key) {
    seen.add(key);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
  }

  function rememberIcon(appId, icon) {
    if (typeof icon !== 'string' || icon.length > ICON_MAX_CHARS || !ICON_RE.test(icon)) return;
    icons.delete(appId);
    icons.set(appId, icon);
    if (icons.size > ICON_LIMIT) icons.delete(icons.keys().next().value);
  }

  function toPublic(item, settings) {
    return {
      id: item.id,
      appId: item.appId,
      app: item.app,
      title: settings.content ? item.title : '',
      body: settings.content ? item.body : '',
      contentHidden: !settings.content,
      time: item.time,
      icon: icons.get(item.appId) || null,
      read: item.read
    };
  }

  function onNotification(msg, settings) {
    const key = normalizeId(msg.id);
    // The app id is kept exactly as Windows gave it: open() validates it, cleaning could change it.
    if (key === null || typeof msg.appId !== 'string') return;
    const appId = msg.appId;
    if (!appId || appId.length > LIMITS.appId || appId === OWN_APP_ID) return;
    if (seen.has(key)) return; // dedupe by id
    remember(key);
    rememberIcon(appId, msg.icon);
    if (settings.muted.has(appId)) return;

    const time = Number.isFinite(msg.time) && msg.time > 0 ? msg.time : now();
    const item = {
      key,
      id: typeof msg.id === 'number' ? msg.id : key,
      appId,
      app: cleanText(msg.app, LIMITS.app, false) || appId,
      title: cleanText(msg.title, LIMITS.title, false),
      body: cleanText(msg.body, LIMITS.body, true),
      time,
      read: false
    };
    items.unshift(item);
    if (items.length > max) items.length = max;
    changed();
    // strip: 'arrive' fires for every kept notification, in focus mode too (the peek does not), so
    // the closed pill's strip can report it; the payload hides the content like the peek does.
    emitter.emit('arrive', toPublic(item, settings));
    if (!settings.dnd) emitter.emit('peek', toPublic(item, settings));
  }

  function removeByKey(key) {
    const before = items.length;
    items = items.filter((it) => it.key !== key);
    return items.length !== before;
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const settings = readSettings(getConfig);
    switch (msg.type) {
      case 'status': {
        const next = ACCESS_VALUES.has(msg.access) ? msg.access : 'Unspecified';
        if (next !== access) {
          access = next;
          changed();
        }
        break;
      }
      case 'notification':
        if (settings.enabled) onNotification(msg, settings);
        break;
      case 'removed': {
        const key = normalizeId(msg.id);
        if (key !== null && removeByKey(key)) changed();
        break;
      }
      default:
        break; // 'error' and unknown messages carry nothing to show
    }
  }

  function onHelperStatus(status) {
    const s = typeof status === 'string' ? status : status && status.status;
    // A restarted helper starts polling; tell it again that the session is locked.
    if (s === 'running' && paused && helper) helper.send({ cmd: 'pause' });
    const failed = s === 'failed';
    if (failed !== helperFailed) {
      helperFailed = failed;
      changed();
    }
  }

  function start() {
    if (!readSettings(getConfig).enabled) return false;
    if (!helper) {
      helper = createHelper({
        name: 'notify',
        script,
        args: [],
        onMessage: handleMessage,
        onStatus: onHelperStatus
      });
    }
    helperFailed = false;
    if (!helper.running) helper.start();
    return true;
  }

  function stop() {
    if (helper) {
      try { helper.stop(); } catch { /* already gone */ }
    }
  }

  function pause() {
    paused = true;
    if (helper && helper.running) helper.send({ cmd: 'pause' });
  }

  function resume() {
    paused = false;
    if (helper && helper.running) helper.send({ cmd: 'resume' });
  }

  function applyConfig() {
    const settings = readSettings(getConfig);
    if (settings.enabled) {
      start();
    } else {
      stop();
      items = [];
      access = 'unknown';
    }
    changed();
  }

  function visible(settings) {
    return items.filter((it) => !settings.muted.has(it.appId));
  }

  function getState() {
    const settings = readSettings(getConfig);
    if (!settings.enabled) return { available: false, access, failed: false, items: [], unread: 0 };
    const list = visible(settings);
    return {
      available: access === 'Allowed' && !helperFailed,
      access,
      failed: helperFailed, // the helper crashed repeatedly and gave up: listening has stopped
      items: list.map((it) => toPublic(it, settings)),
      unread: list.filter((it) => !it.read).length
    };
  }

  function find(id) {
    const key = normalizeId(id);
    return key === null ? null : items.find((it) => it.key === key) || null;
  }

  function launch(appId) {
    const args = openAppArgs(appId);
    if (!args) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      try {
        // No shell: the app id is one argv entry, never parsed by cmd.exe / sh.
        // Linux: the app id is the desktop-file id the notification named, gtk-launch starts it.
        const child = platform === 'linux'
          ? spawnImpl('gtk-launch', [appId], { detached: true, stdio: 'ignore', shell: false })
          : spawnImpl(explorerPath(), args, { detached: true, stdio: 'ignore', shell: false });
        child.once('error', () => finish(false));
        child.once('spawn', () => finish(true));
        if (typeof child.unref === 'function') child.unref();
      } catch {
        finish(false);
      }
    });
  }

  // The clicked card leaves the list whether or not the app could be opened.
  async function open(id) {
    const item = find(id);
    if (!item) return false;
    const ok = await launch(item.appId);
    if (removeByKey(item.key)) changed();
    return ok;
  }

  function dismiss(id) {
    const item = find(id);
    if (!item) return false;
    removeByKey(item.key);
    changed();
    return true;
  }

  // Empties Vortex's list only; the Windows notification center is not touched.
  function clear() {
    if (items.length === 0) return;
    items = [];
    changed();
  }

  function markRead() {
    let any = false;
    for (const it of items) {
      if (!it.read) { it.read = true; any = true; }
    }
    if (any) changed();
  }

  Object.assign(emitter, { start, stop, pause, resume, applyConfig, handleMessage, getState, open, dismiss, clear, markRead });
  Object.defineProperty(emitter, 'running', { get: () => Boolean(helper && helper.running) });
  return emitter;
}

module.exports = {
  createNotifications,
  isSafeAppId,
  openAppArgs,
  cleanText,
  MAX_ITEMS,
  OWN_APP_ID,
  SCRIPT
};
