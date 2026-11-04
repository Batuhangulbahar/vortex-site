'use strict';

// Small persistence helpers for Vortex's own state files in userData (usage.json,
// limit-alerts.json): a forgiving read, an atomic write, and a debounced saver. Electron-free.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Returns the parsed object, or null when the file is missing, unreadable or not a JSON object.
function readJsonObject(file) {
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

// schedule() writes getData() to `file` once, delayMs after the first call of a burst.
// flush() writes a pending change now. With no file it never writes.
function createDebouncedSaver({ file, getData, delayMs = 2000, timers = { setTimeout, clearTimeout } } = {}) {
  let timer = null;
  let lastError = null;

  function write() {
    timer = null;
    if (!file) return;
    try {
      writeJsonAtomic(file, getData());
      lastError = null;
    } catch (err) {
      lastError = err;
    }
  }

  return {
    schedule() {
      if (!file || timer) return;
      timer = timers.setTimeout(write, delayMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    flush() {
      if (!timer) return;
      timers.clearTimeout(timer);
      write();
    },
    cancel() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
    },
    get pending() {
      return Boolean(timer);
    },
    get lastError() {
      return lastError;
    }
  };
}

module.exports = { readJsonObject, writeJsonAtomic, createDebouncedSaver };
