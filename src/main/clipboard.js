'use strict';

// clipboard: history of what was copied while Vortex runs. Two parts, both Electron-free:
//  - createClipboardHistory: the store (userData/clipboard.json + PNGs under userData/clipboard/),
//    with dedupe by hash, pin, caps, copy-back marker and the auto-clear policy.
//  - createClipboardPoller: the ~700 ms tick that asks an injected read() for the clipboard and
//    hands new text/images to the store. Main injects the Electron clipboard as read().
// Clipboard contents are never logged; previews (<= PREVIEW_CHARS) and 32 px thumbnails are the
// only pieces that reach the renderer, and thumbnails only on request (thumb(id)).

const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJsonAtomic } = require('./json-store');

const FILE_NAME = 'clipboard.json';
const IMAGES_DIR = 'clipboard';
const MAX_ITEMS = 100;
const MAX_IMAGES = 20;
const MAX_TEXT_BYTES = 100 * 1024;
const PREVIEW_CHARS = 200;
const PREVIEW_LINES = 2;
const POLL_MS = 700;
const OWN_WRITE_MS = 3000;
const THUMB_MAX_CHARS = 6 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40e6;
const SAVE_DELAY_MS = 500;
const SENSITIVE_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
  'Clipboard Viewer Ignore'
];
const AUTO_CLEAR = { never: null, '1h': 3600000, '24h': 86400000, exit: 'exit' };
const KINDS = ['text', 'image'];
const SOURCES = ['clipboard', 'screenshot'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

// sha1 hex over any number of string/Buffer parts (main uses it for the cheap image key).
function sha1(...parts) {
  const h = crypto.createHash('sha1');
  for (const part of parts) h.update(Buffer.isBuffer(part) ? part : String(part));
  return h.digest('hex');
}

function hashText(text) {
  return sha1(String(text));
}

function hashImage(png) {
  return sha1(Buffer.isBuffer(png) ? png : Buffer.from(String(png)));
}

// The first PREVIEW_LINES non-empty lines, whitespace collapsed, at most PREVIEW_CHARS
// characters; an ellipsis marks anything that was cut.
function previewOf(text) {
  if (typeof text !== 'string') return '';
  const lines = text.split(/\r?\n|\r/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 0);
  let cut = lines.length > PREVIEW_LINES;
  let out = lines.slice(0, PREVIEW_LINES).join('\n');
  const chars = Array.from(out);
  if (chars.length > PREVIEW_CHARS) {
    out = chars.slice(0, PREVIEW_CHARS - 1).join('').trimEnd();
    cut = true;
  }
  return cut ? out + '…' : out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const key = body.toLowerCase();
    return key in ENTITIES ? ENTITIES[key] : m;
  });
}

// Plain text out of an HTML clipboard payload: scripts/styles dropped, block ends become line
// breaks, tags stripped, entities decoded, blank runs collapsed.
function htmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  let s = html.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|section|article|header|footer|ul|ol|table)\s*>/gi, '\n');
  s = s.replace(/<\/t[dh]\s*>/gi, '\t');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// Width x height from a PNG header, or null for anything else.
function pngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function isThumb(v) {
  return typeof v === 'string' && v.startsWith('data:image/') && v.length <= THUMB_MAX_CHARS;
}

function writeAtomicWith(fsx, file, data) {
  if (fsx === nodeFs) {
    writeJsonAtomic(file, data);
    return;
  }
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fsx.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  try {
    fsx.renameSync(tmp, file);
  } catch (err) {
    try {
      fsx.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function createClipboardHistory(opts = {}) {
  const dir = typeof opts.dir === 'string' && opts.dir ? opts.dir : null;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const fsx = opts.fs || nodeFs;
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
  const timers = opts.timers || { setTimeout, clearTimeout };
  const available = opts.available !== false;
  const file = dir ? path.join(dir, FILE_NAME) : null;
  const imagesDir = dir ? path.join(dir, IMAGES_DIR) : null;

  let items = []; // newest first; pinned items are sorted to the top only in the views
  let paused = null; // null = follow the clipboardPaused setting
  let saveTimer = null;
  let lastError = null;
  let unreadable = false; // clipboard.json exists but could not be read: never overwrite it blindly
  const ownWrites = new Map(); // hash -> expiry (ms)

  function cfg() {
    const c = getConfig();
    return isObj(c) ? c : {};
  }

  function isPaused() {
    return paused === null ? cfg().clipboardPaused === true : paused;
  }

  function imagePathOf(item) {
    return imagesDir ? path.join(dir, item.imageFile.split('/').join(path.sep)) : null;
  }

  function unlinkImage(item) {
    if (item.kind !== 'image' || !item.imageFile || !dir) return;
    try {
      fsx.unlinkSync(imagePathOf(item));
    } catch {
      // already gone
    }
  }

  function cleanItem(raw) {
    if (!isObj(raw)) return null;
    if (!KINDS.includes(raw.kind)) return null;
    if (typeof raw.hash !== 'string' || !/^[0-9a-f]{8,64}$/.test(raw.hash)) return null;
    const item = {
      id: typeof raw.id === 'string' && /^[0-9a-f]{6,32}$/.test(raw.id) ? raw.id : newId(),
      kind: raw.kind,
      hash: raw.hash,
      preview: typeof raw.preview === 'string' ? raw.preview.slice(0, PREVIEW_CHARS + 1) : '',
      size: Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
      pinned: raw.pinned === true,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
      source: SOURCES.includes(raw.source) ? raw.source : 'clipboard'
    };
    if (item.kind === 'text') {
      if (typeof raw.text !== 'string' || !raw.text.trim() || Buffer.byteLength(raw.text, 'utf8') > MAX_TEXT_BYTES) return null;
      item.text = raw.text;
      if (!item.preview) item.preview = previewOf(raw.text);
      item.size = Buffer.byteLength(raw.text, 'utf8');
    } else {
      if (!dir) return null; // memory-only stores never load image items
      if (typeof raw.imageFile !== 'string' || !/^clipboard\/[0-9a-f]{6,32}\.png$/.test(raw.imageFile)) return null;
      item.imageFile = raw.imageFile;
      try {
        if (!fsx.statSync(imagePathOf(item)).isFile()) return null;
      } catch {
        return null; // the PNG is gone: the entry goes with it
      }
      if (isThumb(raw.thumb)) item.thumb = raw.thumb;
    }
    return item;
  }

  // Items from clipboard.json ([] when missing or corrupt), or null when it could not be read.
  function readItems() {
    let raw;
    try {
      raw = fsx.readFileSync(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      lastError = err;
      return null;
    }
    let data;
    try {
      data = JSON.parse(raw.replace(/^﻿/, ''));
    } catch {
      try {
        fsx.copyFileSync(file, file + '.corrupt');
      } catch {
        // ignore
      }
      return [];
    }
    const list = isObj(data) && Array.isArray(data.items) ? data.items : [];
    const out = [];
    const seen = new Set();
    for (const entry of list) {
      const item = cleanItem(entry);
      if (!item || seen.has(item.hash)) continue;
      seen.add(item.hash);
      out.push(item);
    }
    return out;
  }

  // PNGs under userData/clipboard that no item references are leftovers from a crash or a hand
  // edit: delete them.
  function sweepOrphans() {
    if (!imagesDir) return;
    let names;
    try {
      names = fsx.readdirSync(imagesDir);
    } catch {
      return;
    }
    const used = new Set(items.filter((it) => it.kind === 'image').map((it) => path.basename(it.imageFile)));
    for (const name of names) {
      if (!/\.png$/i.test(name) || used.has(name)) continue;
      try {
        fsx.unlinkSync(path.join(imagesDir, name));
      } catch {
        // ignore
      }
    }
  }

  function load() {
    if (!file) return;
    const read = readItems();
    if (read) {
      items = read;
      enforceCaps();
      sweepOrphans();
    } else {
      unreadable = true;
    }
  }

  function mergeUnread() {
    const read = readItems();
    if (!read) return false;
    unreadable = false;
    const have = new Set(items.map((it) => it.hash));
    for (const item of read) {
      if (have.has(item.hash)) continue;
      items.push(item);
    }
    enforceCaps();
    return true;
  }

  function toDisk(item) {
    const out = { id: item.id, kind: item.kind, hash: item.hash };
    if (item.kind === 'text') out.text = item.text;
    else {
      out.imageFile = item.imageFile;
      if (item.thumb) out.thumb = item.thumb;
    }
    out.preview = item.preview;
    out.size = item.size;
    out.pinned = item.pinned;
    out.createdAt = item.createdAt;
    out.source = item.source;
    return out;
  }

  function save() {
    saveTimer = null;
    if (!file) return true;
    if (unreadable && !mergeUnread()) return false;
    try {
      // Memory-only images never exist here (dir is set), so every image item has a file.
      writeAtomicWith(fsx, file, { version: 1, items: items.map(toDisk) });
      lastError = null;
      return true;
    } catch (err) {
      lastError = err;
      return false;
    }
  }

  function scheduleSave() {
    if (!file || saveTimer) return;
    saveTimer = timers.setTimeout(save, SAVE_DELAY_MS);
    if (saveTimer && typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  function flush() {
    if (!saveTimer) return;
    timers.clearTimeout(saveTimer);
    save();
  }

  function changed() {
    scheduleSave();
    onChange();
  }

  // Unpinned items beyond MAX_ITEMS and unpinned images beyond MAX_IMAGES are dropped, oldest
  // first (items is newest-first). Pinned items never count. True when something was dropped.
  function enforceCaps() {
    let dropped = false;
    let unpinned = 0;
    let images = 0;
    const keep = [];
    for (const item of items) {
      if (item.pinned) {
        keep.push(item);
        continue;
      }
      unpinned += 1;
      if (item.kind === 'image') images += 1;
      if (unpinned > MAX_ITEMS || (item.kind === 'image' && images > MAX_IMAGES)) {
        unlinkImage(item);
        dropped = true;
        continue;
      }
      keep.push(item);
    }
    items = keep;
    return dropped;
  }

  function view(item) {
    return {
      id: item.id,
      kind: item.kind,
      preview: item.preview,
      size: item.size,
      pinned: item.pinned,
      createdAt: item.createdAt,
      hasThumb: typeof item.thumb === 'string' && item.thumb.length > 0,
      source: item.source
    };
  }

  function sorted() {
    const pinned = items.filter((it) => it.pinned);
    const rest = items.filter((it) => !it.pinned);
    return pinned.concat(rest);
  }

  function find(id) {
    return typeof id === 'string' ? items.find((it) => it.id === id) || null : null;
  }

  // A hash already in the list moves to the top with a fresh time; returns the item or null.
  function bump(hash) {
    const at = items.findIndex((it) => it.hash === hash);
    if (at < 0) return null;
    const item = items.splice(at, 1)[0];
    item.createdAt = now();
    items.unshift(item);
    changed();
    return item;
  }

  function addText(text, extra = {}) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const size = Buffer.byteLength(text, 'utf8');
    if (size > MAX_TEXT_BYTES) return null;
    const hash = hashText(text);
    const existing = bump(hash);
    if (existing) return view(existing);
    const item = {
      id: newId(),
      kind: 'text',
      hash,
      text,
      preview: previewOf(text),
      size,
      pinned: false,
      createdAt: now(),
      source: SOURCES.includes(extra.source) ? extra.source : 'clipboard'
    };
    items.unshift(item);
    enforceCaps();
    changed();
    return view(item);
  }

  function addImage(png, extra = {}) {
    if (!Buffer.isBuffer(png) || png.length === 0 || png.length > MAX_IMAGE_BYTES) return null;
    const hash = hashImage(png);
    const existing = bump(hash);
    if (existing) return view(existing);
    const id = newId();
    const dims = pngSize(png);
    const item = {
      id,
      kind: 'image',
      hash,
      preview: dims ? `${dims.width}×${dims.height}` : '',
      size: png.length,
      pinned: false,
      createdAt: now(),
      source: SOURCES.includes(extra.source) ? extra.source : 'clipboard'
    };
    if (isThumb(extra.thumb)) item.thumb = extra.thumb;
    if (dir) {
      item.imageFile = `${IMAGES_DIR}/${id}.png`;
      try {
        fsx.mkdirSync(imagesDir, { recursive: true });
        fsx.writeFileSync(imagePathOf(item), png);
      } catch (err) {
        lastError = err;
        return null; // the bytes could not be kept: no item without its file
      }
    } else {
      item.png = png; // memory only (smoke / tests without a dir)
    }
    items.unshift(item);
    enforceCaps();
    changed();
    return view(item);
  }

  function pruneOwnWrites() {
    const at = now();
    for (const [hash, until] of ownWrites) if (at >= until) ownWrites.delete(hash);
  }

  // Marks a hash Vortex itself is about to put on the clipboard; the poller skips that read.
  function markOwnWrite(hash) {
    if (typeof hash !== 'string' || !hash) return;
    pruneOwnWrites();
    ownWrites.set(hash, now() + OWN_WRITE_MS);
  }

  // True once for a marked hash that has not expired (the marker is consumed).
  function isOwnWrite(hash) {
    pruneOwnWrites();
    if (typeof hash !== 'string' || !ownWrites.has(hash)) return false;
    ownWrites.delete(hash);
    return true;
  }

  // The full item for copy-back: text, or the PNG bytes (read from disk on demand).
  function get(id) {
    const item = find(id);
    if (!item) return null;
    const out = { ...view(item), hash: item.hash };
    if (item.kind === 'text') out.text = item.text;
    else {
      out.imageFile = item.imageFile || null;
      if (item.png) out.png = item.png;
      else {
        try {
          out.png = fsx.readFileSync(imagePathOf(item));
        } catch (err) {
          lastError = err;
          out.png = null;
        }
      }
    }
    return out;
  }

  function thumb(id) {
    const item = find(id);
    return item && typeof item.thumb === 'string' && item.thumb ? item.thumb : null;
  }

  function remove(id) {
    const at = items.findIndex((it) => it.id === id);
    if (at < 0) return false;
    unlinkImage(items.splice(at, 1)[0]);
    changed();
    return true;
  }

  function pin(id, on) {
    const item = find(id);
    if (!item) return false;
    const next = on !== false;
    if (item.pinned !== next) {
      item.pinned = next;
      enforceCaps(); // unpinning may push the list over a cap
      changed();
    }
    return true;
  }

  // Removes every item (keepPinned false) or every unpinned item (default). True when something went.
  function clear(o = {}) {
    const keepPinned = !isObj(o) || o.keepPinned !== false;
    const keep = [];
    let gone = 0;
    for (const item of items) {
      if (keepPinned && item.pinned) keep.push(item);
      else {
        unlinkImage(item);
        gone += 1;
      }
    }
    if (!gone) return false;
    items = keep;
    changed();
    return true;
  }

  // Applies the clipboardAutoClear setting ('1h' / '24h'): unpinned items older than the window go.
  function autoClear(at) {
    const limit = AUTO_CLEAR[cfg().clipboardAutoClear];
    if (typeof limit !== 'number') return false;
    const t = Number.isFinite(at) ? at : now();
    const keep = [];
    let gone = 0;
    for (const item of items) {
      if (!item.pinned && t - item.createdAt >= limit) {
        unlinkImage(item);
        gone += 1;
      } else keep.push(item);
    }
    if (!gone) return false;
    items = keep;
    changed();
    return true;
  }

  // Shutdown: with the 'exit' policy every unpinned item is removed; the file is written now.
  function onExit() {
    let went = false;
    if (cfg().clipboardAutoClear === 'exit') went = clear({ keepPinned: true });
    flush();
    return went;
  }

  function setPaused(on) {
    paused = on === true;
    onChange();
  }

  function getState() {
    return { available, paused: isPaused(), items: sorted().map(view) };
  }

  load();

  return {
    path: file,
    getState,
    list: () => sorted().map(view),
    addText,
    addImage,
    markOwnWrite,
    isOwnWrite,
    get,
    thumb,
    remove,
    pin,
    clear,
    autoClear,
    onExit,
    setPaused,
    flush,
    get lastError() {
      return lastError;
    }
  };
}

const EMPTY_READ = Object.freeze({ text: null, image: null, sensitive: false });

// read() -> { text, image: { key, bytes, pixels, png(), thumb() } | null, sensitive }. The tick
// records a change of text hash or image key, skips Vortex's own writes and anything a password
// manager flagged, and primes (records nothing) on the first tick after a pause or at start.
function createClipboardPoller(opts = {}) {
  const read = typeof opts.read === 'function' ? opts.read : () => EMPTY_READ;
  const history = opts.history;
  const intervalMs = Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : POLL_MS;
  const timers = opts.timers || { setInterval, clearInterval };
  const isPaused = typeof opts.isPaused === 'function' ? opts.isPaused : () => false;
  if (!history || typeof history.addText !== 'function') throw new TypeError('createClipboardPoller needs a history');

  let handle = null;
  let lastHash = null;
  let lastImageKey = null;
  // At start the clipboard holds whatever was copied before Vortex ran: prime, do not record.
  let wasPaused = opts.primeOnStart !== false;

  function safeRead() {
    try {
      const r = read();
      return isObj(r) ? r : EMPTY_READ;
    } catch {
      return EMPTY_READ; // another app holds the clipboard open
    }
  }

  function textOf(r) {
    return typeof r.text === 'string' && r.text.trim() ? r.text : null;
  }

  function imageOf(r) {
    return isObj(r.image) && typeof r.image.key === 'string' && r.image.key ? r.image : null;
  }

  function poll() {
    if (isPaused()) {
      wasPaused = true;
      return;
    }
    const r = safeRead();
    const text = textOf(r);
    const image = text ? null : imageOf(r);
    if (wasPaused) {
      // prime only: what sat on the clipboard under Pause (a password, say) is never recorded
      wasPaused = false;
      lastHash = text ? hashText(text) : null;
      lastImageKey = image ? image.key : null;
      return;
    }
    if (r.sensitive === true) {
      lastHash = null;
      lastImageKey = null;
      return;
    }
    if (text) {
      lastImageKey = null;
      const hash = hashText(text);
      if (hash === lastHash) return;
      lastHash = hash;
      if (history.isOwnWrite(hash)) return;
      history.addText(text, { source: 'clipboard' });
      return;
    }
    lastHash = null;
    if (!image) {
      lastImageKey = null;
      return;
    }
    if (image.key === lastImageKey) return;
    lastImageKey = image.key;
    if (image.bytes > MAX_IMAGE_BYTES || image.pixels > MAX_IMAGE_PIXELS) return; // too big: key remembered
    const png = typeof image.png === 'function' ? image.png() : null;
    if (!Buffer.isBuffer(png) || !png.length) return;
    const hash = hashImage(png);
    if (history.isOwnWrite(hash)) return;
    const thumb = typeof image.thumb === 'function' ? image.thumb() : null;
    history.addImage(png, { thumb, source: 'clipboard' });
  }

  function tick() {
    try {
      poll();
    } catch {
      // a bad read must never stop the poller
    }
  }

  function start() {
    if (handle) return;
    handle = timers.setInterval(tick, intervalMs);
    if (handle && typeof handle.unref === 'function') handle.unref();
  }

  function stop() {
    if (!handle) return;
    timers.clearInterval(handle);
    handle = null;
  }

  return {
    start,
    stop,
    tick,
    get running() {
      return handle !== null;
    }
  };
}

module.exports = {
  createClipboardHistory,
  createClipboardPoller,
  hashText,
  hashImage,
  sha1,
  previewOf,
  htmlToText,
  FILE_NAME,
  IMAGES_DIR,
  MAX_ITEMS,
  MAX_IMAGES,
  MAX_TEXT_BYTES,
  PREVIEW_CHARS,
  PREVIEW_LINES,
  POLL_MS,
  OWN_WRITE_MS,
  THUMB_MAX_CHARS,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PIXELS,
  SENSITIVE_FORMATS,
  AUTO_CLEAR
};
