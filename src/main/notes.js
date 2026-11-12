'use strict';

// notes: quick plain-text notes kept in userData/notes.json. Every note rides in every state
// message, so the store is small by design (MAX_NOTES x MAX_TEXT). Text is validated here
// (trimmed, line endings normalised, control characters removed) so the renderer and the file
// only ever see clean strings. Electron-free: main passes app.getPath('userData'); tests pass a
// temp folder or null (memory only). The store keeps insertion order newest-first; the display
// order (pinned first, then last edited) is notes-format.sortNotes, the renderer's job.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createDebouncedSaver } = require('./json-store');
const NotesFormat = require('../shared/notes-format');

const FILE_NAME = 'notes.json';
const MAX_NOTES = 200;
const MAX_TEXT = 4 * 1024; // characters; quick notes, not documents
const SAVE_DELAY_MS = 500;
const FUTURE_SLACK_MS = 86400000; // a stored time may run a day ahead of this clock (zone/clock drift)
const ID_RE = /^[0-9a-f]{12}$/;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

// CR/LF -> LF, C0 controls except \n and \t removed (and DEL), trimmed. null when the result is
// empty or longer than MAX_TEXT.
function normalizeText(text) {
  if (typeof text !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const out = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!out || out.length > MAX_TEXT) return null;
  return out;
}

function createNotes({ dir = null, now = Date.now, onChange = null, timers } = {}) {
  const file = dir ? path.join(dir, FILE_NAME) : null;
  let items = [];
  let lastError = null;
  // notes.json exists but could not be read (EBUSY/EPERM while antivirus or a sync tool holds
  // it): nothing is written over it until a read succeeds, so saved notes are never lost.
  let unreadable = false;

  function copy(item) {
    return { id: item.id, text: item.text, pinned: item.pinned, createdAt: item.createdAt, updatedAt: item.updatedAt };
  }

  const saver = createDebouncedSaver({
    file,
    getData: () => ({ version: 1, items: items.map(copy) }),
    delayMs: SAVE_DELAY_MS,
    timers: timers || { setTimeout, clearTimeout }
  });

  // A finite integer time within [0, now + a day], or null.
  function cleanTime(v) {
    const limit = now() + FUTURE_SLACK_MS;
    return Number.isInteger(v) && v >= 0 && v <= limit ? v : null;
  }

  function cleanItem(raw) {
    if (!isObj(raw)) return null;
    const text = normalizeText(raw.text);
    if (!text) return null;
    const at = now();
    return {
      id: typeof raw.id === 'string' && ID_RE.test(raw.id) ? raw.id : newId(),
      text,
      pinned: raw.pinned === true,
      createdAt: cleanTime(raw.createdAt) ?? at,
      updatedAt: cleanTime(raw.updatedAt) ?? at
    };
  }

  // Items from notes.json ([] when there is none or it is corrupt), or null when it could not be read.
  function readItems() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      lastError = err;
      return null;
    }
    lastError = null;
    let data;
    try {
      data = JSON.parse(raw.replace(/^﻿/, ''));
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
      const item = cleanItem(entry);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
      if (out.length >= MAX_NOTES) break;
    }
    return out;
  }

  function load() {
    if (!file) return;
    const read = readItems();
    if (read) items = read;
    else unreadable = true;
  }

  // A notes.json that could not be read at start is read again before the first write; the notes
  // it holds go after the ones added since.
  function mergeUnread() {
    const read = readItems();
    if (!read) return false;
    unreadable = false;
    const have = new Set(items.map((it) => it.id));
    for (const item of read) {
      if (items.length >= MAX_NOTES) break;
      if (have.has(item.id)) continue;
      items.push(item);
    }
    return true;
  }

  function changed() {
    if (file && (!unreadable || mergeUnread())) saver.schedule();
    if (typeof onChange === 'function') onChange();
  }

  function find(id) {
    return items.find((it) => it.id === id) || null;
  }

  // A later edit must never share updatedAt with the previous one: the renderer uses it as the
  // "did this note change since I rendered it" token (toggleLine).
  function bumpTime(item) {
    return Math.max(now(), item.updatedAt + 1);
  }

  // Adds a note in front. The extras are for undo-restore only: `id` must be an unused 12-hex id
  // (refused otherwise), `pinned` a boolean and the times finite integers not far in the future;
  // anything else falls back to false / now().
  function add(text, extras = {}) {
    const clean = normalizeText(text);
    if (!clean) return null;
    if (items.length >= MAX_NOTES) return null;
    const ex = isObj(extras) ? extras : {};
    let id;
    if (ex.id !== undefined) {
      if (typeof ex.id !== 'string' || !ID_RE.test(ex.id) || find(ex.id)) return null;
      id = ex.id;
    } else {
      do id = newId(); while (find(id));
    }
    const at = now();
    const item = {
      id,
      text: clean,
      pinned: ex.pinned === true,
      createdAt: cleanTime(ex.createdAt) ?? at,
      updatedAt: cleanTime(ex.updatedAt) ?? at
    };
    items.unshift(item);
    changed();
    return copy(item);
  }

  function update(id, text) {
    const item = find(id);
    if (!item) return null;
    const clean = normalizeText(text);
    if (!clean) return null;
    if (clean === item.text) return copy(item); // nothing to save
    item.text = clean;
    item.updatedAt = bumpTime(item);
    changed();
    return copy(item);
  }

  // Returns the removed note so the renderer can offer undo (add(text, item) puts it back).
  function remove(id) {
    const at = items.findIndex((it) => it.id === id);
    if (at < 0) return null;
    const item = items.splice(at, 1)[0];
    changed();
    return copy(item);
  }

  function pin(id, on) {
    const item = find(id);
    if (!item) return null;
    const want = on === true;
    if (item.pinned === want) return copy(item);
    item.pinned = want;
    changed();
    return copy(item);
  }

  // Flips the "[ ]"/"[x]" marker on one line. `expectedUpdatedAt` is the updatedAt the renderer
  // rendered: when the note changed meanwhile (an edit saved on blur a moment earlier) the index
  // may point at another line, so the call answers { error: 'stale' } and changes nothing.
  function toggleLine(id, lineIndex, expectedUpdatedAt) {
    const item = find(id);
    if (!item) return null;
    if (!Number.isInteger(lineIndex) || lineIndex < 0) return null;
    if (item.updatedAt !== expectedUpdatedAt) return { error: 'stale' };
    const next = NotesFormat.toggleLine(item.text, lineIndex);
    if (next === item.text) return copy(item); // not a checkbox line / out of range
    item.text = next;
    item.updatedAt = bumpTime(item);
    changed();
    return copy(item);
  }

  load();

  return {
    path: file,
    getState: () => ({ items: items.map(copy) }),
    list: () => items.map(copy),
    get: (id) => {
      const item = find(id);
      return item ? copy(item) : null;
    },
    add,
    update,
    remove,
    pin,
    toggleLine,
    flush: () => saver.flush(),
    get lastError() {
      return saver.lastError || lastError;
    }
  };
}

module.exports = { createNotes, normalizeText, FILE_NAME, MAX_NOTES, MAX_TEXT, SAVE_DELAY_MS };
