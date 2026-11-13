'use strict';

// launcher: the quick launcher store. Keeps apps, shortcuts, folders and files the user pinned
// (references only: absolute path, display name, kind, time added) in the user's own order.
// Electron-free: main passes app.getPath('userData'), or null to keep everything in memory.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizePath } = require('./drawer');
const { createDebouncedSaver } = require('./json-store');

const FILE_NAME = 'launcher.json';
const MAX_ENTRIES = 24;
const MAX_ADD = 24; // paths accepted per call
const MAX_NAME = 60;
const STAT_TIMEOUT_MS = 4000; // a stat on an unreachable network share can hang for much longer
const APP_EXT = ['exe', 'appref-ms'];
const SHORTCUT_EXT = ['lnk', 'url'];
const KINDS = ['app', 'shortcut', 'folder', 'file'];
const UNKNOWN = Symbol('unknown'); // a stat that timed out: keep the entry's last known state

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function keyOf(p, platform) {
  return platform === 'win32' ? p.toLowerCase() : p;
}

function extOf(p) {
  const base = String(p).split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

// launcher: st = { kind: 'file' | 'dir' } (a stat result); without one the path decides.
function kindOf(p, st) {
  if (st && st.kind === 'dir') return 'folder';
  const ext = extOf(p);
  if (APP_EXT.includes(ext)) return 'app';
  if (SHORTCUT_EXT.includes(ext)) return 'shortcut';
  return 'file';
}

// The tile name: the base name, without the extension for apps and shortcuts.
function displayName(p, kind) {
  let name = String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
  if (kind === 'app' || kind === 'shortcut') {
    const ext = extOf(name);
    if (ext && (APP_EXT.includes(ext) || SHORTCUT_EXT.includes(ext))) name = name.slice(0, -(ext.length + 1)) || name;
  }
  return name.length > MAX_NAME ? name.slice(0, MAX_NAME - 1) + '…' : name;
}

function statOf(p) {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return { kind: 'file' };
    if (st.isDirectory()) return { kind: 'dir' };
    return null;
  } catch {
    return null;
  }
}

function statOfAsync(p) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(UNKNOWN), STAT_TIMEOUT_MS);
  });
  const look = fs.promises.stat(p).then(
    (st) => (st.isFile() ? { kind: 'file' } : st.isDirectory() ? { kind: 'dir' } : null),
    () => null
  );
  return Promise.race([look, timeout]).finally(() => clearTimeout(timer));
}

function cleanItem(raw, platform) {
  if (!isObj(raw)) return null;
  const p = normalizePath(raw.path, platform);
  if (!p) return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : kindOf(p, null);
  return {
    id: typeof raw.id === 'string' && /^[0-9a-f]{6,32}$/.test(raw.id) ? raw.id : newId(),
    path: p,
    name: displayName(p, kind),
    kind,
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : 0
  };
}

function createLauncher(opts = {}) {
  const dir = opts.dir || null;
  const platform = opts.platform || process.platform;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const stat = typeof opts.stat === 'function' ? opts.stat : statOf;
  const statAsync = typeof opts.statAsync === 'function' ? opts.statAsync : stat === statOf ? statOfAsync : (p) => Promise.resolve(stat(p));
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
  const file = dir ? path.join(dir, FILE_NAME) : null;
  let items = [];
  const missing = new Set();
  let checking = null;

  const saver = createDebouncedSaver({
    file,
    delayMs: 500,
    getData: () => ({ version: 1, items: items.map(({ id, path: p, name, kind, addedAt }) => ({ id, path: p, name, kind, addedAt })) })
  });

  function backupCorrupt() {
    for (let n = 1; n < 100; n += 1) {
      const target = `${file}.corrupt-${n}`;
      if (fs.existsSync(target)) continue;
      try {
        fs.copyFileSync(file, target);
      } catch {
        // ignore
      }
      return;
    }
  }

  function load() {
    if (!file) return;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return; // missing or unreadable: start empty
    }
    let data;
    try {
      data = JSON.parse(raw.replace(/^﻿/, ''));
    } catch {
      backupCorrupt();
      return;
    }
    const list = isObj(data) && Array.isArray(data.items) ? data.items : [];
    const seen = new Set();
    const ids = new Set();
    for (const entry of list) {
      const item = cleanItem(entry, platform);
      if (!item) continue;
      const key = keyOf(item.path, platform);
      if (seen.has(key)) continue;
      if (ids.has(item.id)) item.id = newId();
      seen.add(key);
      ids.add(item.id);
      items.push(item);
      if (items.length >= MAX_ENTRIES) break;
    }
  }

  function view(item) {
    return { id: item.id, name: item.name, path: item.path, kind: item.kind, missing: missing.has(item.id) };
  }

  function changed() {
    saver.schedule();
    onChange();
  }

  function apply(item, st) {
    if (st === UNKNOWN) return false;
    const gone = !st;
    if (gone === missing.has(item.id)) return false;
    if (gone) missing.add(item.id);
    else missing.delete(item.id);
    return true;
  }

  // Adds paths at the end, in the order given. Existing paths stay where they are.
  function add(paths) {
    const added = [];
    const skipped = [];
    if (!Array.isArray(paths)) return { added, skipped: [{ path: null, reason: 'invalid' }] };
    for (const p of paths.slice(MAX_ADD)) skipped.push({ path: typeof p === 'string' ? p : null, reason: 'too-many' });
    const at = now();
    for (const raw of paths.slice(0, MAX_ADD)) {
      const p = normalizePath(raw, platform);
      if (!p) {
        skipped.push({ path: typeof raw === 'string' ? raw : null, reason: 'invalid' });
        continue;
      }
      const st = stat(p);
      if (!st) {
        skipped.push({ path: p, reason: 'not-found' });
        continue;
      }
      const key = keyOf(p, platform);
      if (items.some((it) => keyOf(it.path, platform) === key)) {
        skipped.push({ path: p, reason: 'duplicate' });
        continue;
      }
      if (items.length >= MAX_ENTRIES) {
        skipped.push({ path: p, reason: 'full' });
        continue;
      }
      const kind = kindOf(p, st);
      const item = { id: newId(), path: p, name: displayName(p, kind), kind, addedAt: at };
      items.push(item);
      added.push(item.id);
    }
    if (added.length) changed();
    return { added, skipped };
  }

  function remove(id) {
    const at = items.findIndex((it) => it.id === id);
    if (at < 0) return false;
    items.splice(at, 1);
    missing.delete(id);
    changed();
    return true;
  }

  function move(id, index) {
    if (!Number.isInteger(index)) return false;
    const from = items.findIndex((it) => it.id === id);
    if (from < 0) return false;
    const to = Math.max(0, Math.min(items.length - 1, index));
    if (to === from) return false;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    changed();
    return true;
  }

  // Re-checks every entry off the main thread; true when a missing flag changed. A call while
  // one is running joins it.
  function refreshAsync() {
    if (checking) return checking;
    const list = items.slice();
    checking = Promise.all(list.map((item) => Promise.resolve().then(() => statAsync(item.path)).catch(() => UNKNOWN)))
      .then((results) => {
        let any = false;
        list.forEach((item, i) => {
          if (items.includes(item) && apply(item, results[i])) any = true;
        });
        return any;
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  async function checkAsync(id) {
    const item = items.find((it) => it.id === id);
    if (!item) return null;
    const st = await Promise.resolve().then(() => statAsync(item.path)).catch(() => UNKNOWN);
    if (!items.includes(item)) return null;
    if (apply(item, st)) onChange();
    return view(item);
  }

  load();

  return {
    path: file,
    list: () => items.map(view),
    getState: () => ({ available: true, max: MAX_ENTRIES, items: items.map(view) }),
    get: (id) => {
      const item = items.find((it) => it.id === id);
      return item ? view(item) : null;
    },
    add,
    remove,
    move,
    refreshAsync,
    checkAsync,
    flush: () => saver.flush()
  };
}

module.exports = { createLauncher, kindOf, displayName, MAX_ENTRIES, MAX_ADD, FILE_NAME };
