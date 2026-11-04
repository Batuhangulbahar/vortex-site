'use strict';

// Careful JSON config-file helpers shared by the hook installers (Claude Code settings.json,
// Codex hooks.json): strict UTF-8 reads that remember BOM / line endings / trailing newline,
// atomic writes, and rotated byte-exact backups. Electron-free.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BACKUPS = 5;
const DEFAULT_LABEL = 'Claude Code settings';

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function defaultFormat() {
  return { bom: false, eol: '\n', trailingNewline: true };
}

// Strict UTF-8 only: a lenient decode would silently turn ANSI (e.g. cp1254) characters into U+FFFD
// and the rewrite would destroy them. The BOM, if any, stays in the returned string.
function decodeUtf8(bytes, file, label = DEFAULT_LABEL) {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    throw new Error(`Vortex: ${label} file is UTF-16 encoded (${file}). Save it as UTF-8; Vortex did not change it.`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`Vortex: ${label} file is not valid UTF-8 (${file}). Save it as UTF-8; Vortex did not change it.`);
  }
}

function validateHooksShape(data, file) {
  if (data.hooks === undefined) return;
  if (!isPlainObject(data.hooks)) {
    throw new Error(`Vortex: "hooks" in ${file} is not an object. Vortex did not change the file.`);
  }
  for (const [event, groups] of Object.entries(data.hooks)) {
    if (!Array.isArray(groups)) {
      throw new Error(`Vortex: "hooks.${event}" in ${file} is not an array. Vortex did not change the file.`);
    }
  }
}

// Reads and parses a JSON object file. A missing file reads as {} with exists:false; an empty
// file reads as {}. `label` names the file in error messages.
function readSettings(file, { label = DEFAULT_LABEL } = {}) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, raw: null, bytes: null, data: {}, format: defaultFormat() };
    throw new Error(`Vortex: cannot read ${label} at ${file}: ${err.message}`);
  }
  const raw = decodeUtf8(bytes, file, label);
  const bom = raw.charCodeAt(0) === 0xfeff;
  const text = bom ? raw.slice(1) : raw;
  const format = {
    bom,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    trailingNewline: /\r?\n$/.test(text)
  };
  if (text.trim() === '') return { exists: true, raw, bytes, data: {}, format: { ...format, trailingNewline: true } };
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`Vortex: ${label} file is not valid JSON (${file}): ${err.message}. ` +
      'Fix the file by hand; Vortex did not change it.');
  }
  if (!isPlainObject(data)) {
    throw new Error(`Vortex: ${label} file must contain a JSON object (${file}). Vortex did not change it.`);
  }
  validateHooksShape(data, file);
  return { exists: true, raw, bytes, data, format };
}

function serialize(data, format) {
  let text = JSON.stringify(data, null, 2);
  if (format.trailingNewline) text += '\n';
  if (format.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
  return (format.bom ? '﻿' : '') + text;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeAtomic(file, text, { label = DEFAULT_LABEL } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.vortex-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, 'utf8');
  // Windows can briefly refuse the rename while another process reads the file.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (attempt < 4 && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
        sleepSync(40);
        continue;
      }
      try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
      throw new Error(`Vortex: cannot write ${label} at ${file}: ${err.message}`);
    }
  }
}

function toDate(now) {
  const v = typeof now === 'function' ? now() : now;
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v);
  return new Date();
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function backupPrefix(file) {
  return `${path.basename(file)}.vortex-backup-`;
}

// Sort oldest first: by timestamp, then by numeric collision suffix.
function compareBackupNames(a, b) {
  const pa = a.match(/(\d{8}-\d{6})(?:-(\d+))?$/);
  const pb = b.match(/(\d{8}-\d{6})(?:-(\d+))?$/);
  if (pa[1] !== pb[1]) return pa[1] < pb[1] ? -1 : 1;
  return Number(pa[2] || 1) - Number(pb[2] || 1);
}

function listBackups(file) {
  const dir = path.dirname(file);
  const prefix = backupPrefix(file);
  const re = /^\d{8}-\d{6}(-\d+)?$/;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  return names
    .filter((n) => n.startsWith(prefix) && re.test(n.slice(prefix.length)))
    .sort(compareBackupNames)
    .map((n) => path.join(dir, n));
}

// `content` is the original file's bytes, so the backup is an exact copy. Keeps MAX_BACKUPS.
function makeBackup(file, content, now) {
  const base = `${file}.vortex-backup-${stamp(toDate(now))}`;
  let target = base;
  for (let i = 2; fs.existsSync(target); i++) target = `${base}-${i}`;
  fs.writeFileSync(target, content);
  const all = listBackups(file);
  for (const old of all.slice(0, Math.max(0, all.length - MAX_BACKUPS))) {
    try { fs.unlinkSync(old); } catch (_) { /* best effort */ }
  }
  return target;
}

module.exports = {
  readSettings,
  serialize,
  writeAtomic,
  makeBackup,
  listBackups,
  isPlainObject,
  MAX_BACKUPS
};
