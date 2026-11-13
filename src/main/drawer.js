'use strict';

// File drawer store: remembers files the user dropped on the island so they can be opened or
// dragged out again later. Only references are kept (absolute path, name, size, time added);
// file contents are never read or copied. Electron-free: main passes app.getPath('userData').

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'drawer.json';
const MAX_ITEMS = 30;
const MAX_ADD = 50; // paths accepted per drop
const MAX_PATH = 1024;
const STAT_TIMEOUT_MS = 4000; // a stat on an unreachable network share can hang for much longer
const UNKNOWN = Symbol('unknown'); // a stat that timed out: keep the item's last known state

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

// Windows paths compare case-insensitively.
function keyOf(p, platform) {
  return platform === 'win32' ? p.toLowerCase() : p;
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

// Shape check only (no file system): a normalized absolute path or null.
function normalizePath(p, platform = process.platform) {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH) return null;
  if (p.includes('\0')) return null;
  const mod = platform === 'win32' ? path.win32 : path.posix;
  if (!mod.isAbsolute(p)) return null;
  if (platform === 'win32') {
    // Device and raw namespace paths (\\?\, \\.\) and drive-relative forms (C:foo) are refused.
    if (/^[\\/]{2}[?.][\\/]/.test(p)) return null;
    if (!/^([A-Za-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)/.test(p)) return null;
  }
  const out = mod.normalize(p);
  // A bare root ("C:\", "/") is not something to keep in a drawer.
  if (mod.parse(out).root === out) return null;
  return out.length > 1 && /[\\/]$/.test(out) ? out.slice(0, -1) : out;
}

function statOf(p) {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return { kind: 'file', size: st.size };
    if (st.isDirectory()) return { kind: 'dir', size: null };
    return null; // sockets, devices, ...
  } catch {
    return null;
  }
}

// The same check without blocking the main thread. A path on a sleeping or unreachable network
// drive can make a stat wait for the SMB timeout (tens of seconds); after STAT_TIMEOUT_MS the
// answer is UNKNOWN and the item keeps its last state.
function statOfAsync(p) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(UNKNOWN), STAT_TIMEOUT_MS);
  });
  const look = fs.promises.stat(p).then(
    (st) => {
      if (st.isFile()) return { kind: 'file', size: st.size };
      if (st.isDirectory()) return { kind: 'dir', size: null };
      return null;
    },
    () => null
  );
  return Promise.race([look, timeout]).finally(() => clearTimeout(timer));
}

function cleanItem(raw, platform) {
  if (!isObj(raw)) return null;
  const p = normalizePath(raw.path, platform);
  if (!p) return null;
  const mod = platform === 'win32' ? path.win32 : path.posix;
  return {
    id: typeof raw.id === 'string' && /^[0-9a-f]{6,32}$/.test(raw.id) ? raw.id : newId(),
    path: p,
    name: mod.basename(p),
    size: Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : null,
    kind: raw.kind === 'dir' ? 'dir' : 'file',
    addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : 0
  };
}

function createDrawer(dir, opts = {}) {
  const platform = opts.platform || process.platform;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const stat = typeof opts.stat === 'function' ? opts.stat : statOf;
  // Tests that pass a sync stat get the same answers through the async path.
  const statAsync = typeof opts.statAsync === 'function' ? opts.statAsync : stat === statOf ? statOfAsync : (p) => Promise.resolve(stat(p));
  const file = dir ? path.join(dir, FILE_NAME) : null;
  let items = [];
  const missing = new Set(); // item ids whose file is gone (checked on load, refresh, open, drag)
  let lastError = null;
  // drawer.json exists but could not be read (EBUSY/EPERM/EACCES while antivirus or a sync tool
  // holds it): it is not overwritten until a read succeeds, so saved references are never lost.
  let unreadable = false;
  let checking = null; // the running refreshAsync()

  // Items from drawer.json ([] when there is none or it is corrupt), or null when it could not be read.
  function readItems() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      lastError = err;
      return null;
    }
    let data;
    try {
      data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      try {
        fs.copyFileSync(file, file + '.corrupt');
      } catch {
        // ignore
      }
      return [];
    }
    const list = isObj(data) && Array.isArray(data.items) ? data.items : [];
    const out = [];
    const seen = new Set();
    for (const entry of list) {
      const item = cleanItem(entry, platform);
      if (!item) continue;
      const key = keyOf(item.path, platform);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= MAX_ITEMS) break;
    }
    return out;
  }

  function load() {
    if (!file) return;
    const read = readItems();
    if (read) items = read;
    else unreadable = true;
  }

  // A drawer.json that could not be read at start is read again before the first write; the
  // references it holds go after the ones added since.
  function mergeUnread() {
    const read = readItems();
    if (!read) return false;
    unreadable = false;
    const have = new Set(items.map((it) => keyOf(it.path, platform)));
    for (const item of read) {
      if (items.length >= MAX_ITEMS) break;
      if (have.has(keyOf(item.path, platform))) continue;
      items.push(item);
    }
    return true;
  }

  function save() {
    if (!file) return true;
    if (unreadable && !mergeUnread()) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const data = { version: 1, items: items.map(({ id, path: p, name, size, kind, addedAt }) => ({ id, path: p, name, size, kind, addedAt })) };
      writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
      lastError = null;
      return true;
    } catch (err) {
      lastError = err;
      return false;
    }
  }

  function view(item) {
    return { ...item, missing: missing.has(item.id) };
  }

  // Records one stat result; true when the missing flag, size or kind changed.
  function apply(item, st) {
    if (st === UNKNOWN) return false;
    let changed = false;
    const gone = !st;
    if (gone !== missing.has(item.id)) {
      changed = true;
      if (gone) missing.add(item.id);
      else missing.delete(item.id);
    }
    if (st && (st.size !== item.size || st.kind !== item.kind)) {
      item.size = st.size;
      item.kind = st.kind;
      changed = true;
    }
    return changed;
  }

  // Re-checks every file; true when a missing flag or size changed.
  function refresh() {
    let changed = false;
    for (const item of items) if (apply(item, stat(item.path))) changed = true;
    return changed;
  }

  // refresh() off the main thread (what main uses). A call while one is still running joins it,
  // so slow drives cannot pile checks up.
  function refreshAsync() {
    if (checking) return checking;
    const list = items.slice();
    checking = Promise.all(list.map((item) => Promise.resolve().then(() => statAsync(item.path)).catch(() => UNKNOWN)))
      .then((results) => {
        let changed = false;
        list.forEach((item, i) => {
          if (items.includes(item) && apply(item, results[i])) changed = true;
        });
        return changed;
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  // Adds dropped paths. Each must be absolute and exist (a file or a folder). A path already in
  // the drawer moves to the front instead of showing twice. The newest item is first.
  function add(paths) {
    const added = [];
    const skipped = [];
    if (!Array.isArray(paths)) return { added, skipped: [{ path: null, reason: 'invalid' }], evicted: 0 };
    const before = new Set(items.map((it) => it.id)); // what was there before this call
    const batch = paths.slice(0, MAX_ADD);
    for (const p of paths.slice(MAX_ADD)) skipped.push({ path: typeof p === 'string' ? p : null, reason: 'too-many' });
    const at = now();
    // Walk backwards so the first dropped file ends up first.
    for (let i = batch.length - 1; i >= 0; i -= 1) {
      const raw = batch[i];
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
      const at0 = items.findIndex((it) => keyOf(it.path, platform) === key);
      let item;
      if (at0 >= 0) {
        item = items.splice(at0, 1)[0];
        item.addedAt = at;
        item.size = st.size;
        item.kind = st.kind;
      } else {
        const mod = platform === 'win32' ? path.win32 : path.posix;
        item = { id: newId(), path: p, name: mod.basename(p), size: st.size, kind: st.kind, addedAt: at };
      }
      missing.delete(item.id);
      items.unshift(item);
      added.unshift(item.id);
    }
    // evicted: older references dropped by the cap (a new path that did not fit is not one).
    let evicted = 0;
    while (items.length > MAX_ITEMS) {
      const gone = items.pop();
      missing.delete(gone.id);
      if (before.has(gone.id)) evicted += 1;
    }
    const kept = new Set(items.map((it) => it.id));
    if (added.length) save();
    return { added: added.filter((id) => kept.has(id)), skipped, evicted };
  }

  function remove(id) {
    const at = items.findIndex((it) => it.id === id);
    if (at < 0) return false;
    items.splice(at, 1);
    missing.delete(id);
    save();
    return true;
  }

  function clear() {
    if (!items.length) return false;
    items = [];
    missing.clear();
    save();
    return true;
  }

  // The item with a live existence check.
  function check(id) {
    const item = items.find((it) => it.id === id);
    if (!item) return null;
    apply(item, stat(item.path));
    return view(item);
  }

  // check() without blocking the main thread (main uses it before opening a file); a look that
  // times out keeps the last known state.
  async function checkAsync(id) {
    const item = items.find((it) => it.id === id);
    if (!item) return null;
    const st = await Promise.resolve().then(() => statAsync(item.path)).catch(() => UNKNOWN);
    if (!items.includes(item)) return null;
    apply(item, st);
    return view(item);
  }

  load();
  // Main passes checkOnLoad: false and runs refreshAsync() instead (no blocking stat at start).
  if (opts.checkOnLoad !== false) refresh();

  return {
    path: file,
    list: () => items.map(view),
    get: (id) => {
      const item = items.find((it) => it.id === id);
      return item ? view(item) : null;
    },
    check,
    checkAsync,
    add,
    remove,
    clear,
    refresh,
    refreshAsync,
    get lastError() {
      return lastError;
    }
  };
}

module.exports = { createDrawer, normalizePath, MAX_ITEMS, MAX_ADD, FILE_NAME, STAT_TIMEOUT_MS };
