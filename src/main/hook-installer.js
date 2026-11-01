'use strict';

// Merges / removes Vortex HTTP hooks in Claude Code's settings.json without touching anything else.
// Electron-free: require-able from plain Node.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOOK_PATH = '/vortex-hook';
const MAX_BACKUPS = 5;

// Event name -> timeout (seconds). Order here is the order entries are appended.
const EVENTS = [
  ['SessionStart', 5],
  ['UserPromptSubmit', 5],
  ['PreToolUse', 5],
  ['PostToolUse', 5],
  ['PostToolUseFailure', 5],
  ['PermissionRequest', 130],
  ['Notification', 5],
  ['Stop', 5],
  ['StopFailure', 5],
  ['SubagentStart', 5],
  ['SubagentStop', 5],
  ['SessionEnd', 5]
];
const EVENT_NAMES = EVENTS.map(([name]) => name);
// These events do not support matchers, so the key is omitted entirely.
const NO_MATCHER = new Set(['UserPromptSubmit', 'Stop']);

function defaultSettingsPath() {
  return process.env.VORTEX_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
}

function resolvePath(settingsPath) {
  return settingsPath || defaultSettingsPath();
}

function hookUrl(port) {
  return `http://127.0.0.1:${port}${HOOK_PATH}`;
}

function isVortexHook(hook) {
  return !!hook && typeof hook === 'object' && typeof hook.url === 'string' && hook.url.includes(HOOK_PATH);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function buildGroup(event, timeout, port, token) {
  const group = {};
  if (!NO_MATCHER.has(event)) group.matcher = '';
  group.hooks = [{
    type: 'http',
    url: hookUrl(port),
    headers: { 'X-Vortex-Token': token },
    timeout
  }];
  return group;
}

// Reads and parses the settings file. Returns null data when the file does not exist.
function readSettings(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, raw: null, bytes: null, data: {}, format: defaultFormat() };
    throw new Error(`Vortex: cannot read Claude Code settings at ${file}: ${err.message}`);
  }
  const raw = decodeUtf8(bytes, file);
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
    throw new Error(`Vortex: Claude Code settings file is not valid JSON (${file}): ${err.message}. ` +
      'Fix the file by hand; Vortex did not change it.');
  }
  if (!isPlainObject(data)) {
    throw new Error(`Vortex: Claude Code settings file must contain a JSON object (${file}). Vortex did not change it.`);
  }
  validateHooksShape(data, file);
  return { exists: true, raw, bytes, data, format };
}

// Strict UTF-8 only: a lenient decode would silently turn ANSI (e.g. cp1254) characters into U+FFFD
// and the rewrite would destroy them. The BOM, if any, stays in the returned string.
function decodeUtf8(bytes, file) {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    throw new Error(`Vortex: Claude Code settings file is UTF-16 encoded (${file}). Save it as UTF-8; Vortex did not change it.`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`Vortex: Claude Code settings file is not valid UTF-8 (${file}). Save it as UTF-8; Vortex did not change it.`);
  }
}

function defaultFormat() {
  return { bom: false, eol: '\n', trailingNewline: true };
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

function serialize(data, format) {
  let text = JSON.stringify(data, null, 2);
  if (format.trailingNewline) text += '\n';
  if (format.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
  return (format.bom ? '﻿' : '') + text;
}

// Removes every Vortex hook from the hooks object in place. Groups that end up with no hooks
// because of us are dropped. Returns the events whose arrays we changed.
function stripVortex(hooks) {
  const touched = new Set();
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = [];
    for (const group of groups) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isVortexHook)) {
        kept.push(group);
        continue;
      }
      touched.add(event);
      const others = group.hooks.filter((h) => !isVortexHook(h));
      if (others.length > 0) kept.push({ ...group, hooks: others });
    }
    if (touched.has(event)) hooks[event] = kept;
  }
  return touched;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeAtomic(file, text) {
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
      throw new Error(`Vortex: cannot write Claude Code settings at ${file}: ${err.message}`);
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

// Sort oldest first: by timestamp, then by numeric collision suffix.
function compareBackupNames(a, b) {
  const pa = a.match(/(\d{8}-\d{6})(?:-(\d+))?$/);
  const pb = b.match(/(\d{8}-\d{6})(?:-(\d+))?$/);
  if (pa[1] !== pb[1]) return pa[1] < pb[1] ? -1 : 1;
  return Number(pa[2] || 1) - Number(pb[2] || 1);
}

// `content` is the original file's bytes, so the backup is an exact copy.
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

function validatePortToken(port, token) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Vortex: invalid hook port: ${port}`);
  }
  if (typeof token !== 'string' || token === '') {
    throw new Error('Vortex: hook token must be a non-empty string');
  }
}

function install({ settingsPath, port, token, now = Date.now } = {}) {
  validatePortToken(port, token);
  const file = resolvePath(settingsPath);
  const cur = readSettings(file);
  const data = cur.data;
  if (data.hooks === undefined) data.hooks = {};
  const hooks = data.hooks;

  // Strip in place (keeping event keys so their position in the object is stable), then append.
  const touched = stripVortex(hooks);
  for (const [event, timeout] of EVENTS) {
    if (!Array.isArray(hooks[event])) hooks[event] = [];
    hooks[event].push(buildGroup(event, timeout, port, token));
  }
  for (const event of touched) {
    if (!EVENT_NAMES.includes(event) && hooks[event].length === 0) delete hooks[event];
  }

  const text = serialize(data, cur.format);
  if (cur.exists && text === cur.raw) {
    return { changed: false, settingsPath: file, backupPath: null, events: EVENT_NAMES.slice() };
  }
  const backupPath = cur.exists ? makeBackup(file, cur.bytes, now) : null;
  writeAtomic(file, text);
  return { changed: true, settingsPath: file, backupPath, events: EVENT_NAMES.slice() };
}

function uninstall({ settingsPath, now = Date.now } = {}) {
  const file = resolvePath(settingsPath);
  const cur = readSettings(file);
  const data = cur.data;
  if (!cur.exists || !isPlainObject(data.hooks)) {
    return { changed: false, settingsPath: file, backupPath: null, removed: [] };
  }
  const hooks = data.hooks;
  const touched = stripVortex(hooks);
  if (touched.size === 0) {
    return { changed: false, settingsPath: file, backupPath: null, removed: [] };
  }
  // An emptied array only ever held Vortex groups (others' groups are always kept).
  let droppedKey = false;
  for (const event of touched) {
    if (hooks[event].length === 0) {
      delete hooks[event];
      droppedKey = true;
    }
  }
  if (droppedKey && Object.keys(hooks).length === 0) delete data.hooks;

  const text = serialize(data, cur.format);
  const backupPath = makeBackup(file, cur.bytes, now);
  writeAtomic(file, text);
  return { changed: true, settingsPath: file, backupPath, removed: [...touched] };
}

function hookMatches(event, group, hook, timeout, port, token) {
  if (hook.type !== 'http') return false;
  if (port !== undefined && port !== null && hook.url !== hookUrl(port)) return false;
  if (token !== undefined && token !== null) {
    if (!isPlainObject(hook.headers) || hook.headers['X-Vortex-Token'] !== token) return false;
  }
  if (hook.timeout !== timeout) return false;
  if (NO_MATCHER.has(event)) return !('matcher' in group);
  return group.matcher === '';
}

// Reports whether Vortex hooks are present and match what install() would write now.
// Never throws: read/parse problems come back as `error`.
function status({ settingsPath, port, token } = {}) {
  const file = resolvePath(settingsPath);
  let cur;
  try {
    cur = readSettings(file);
  } catch (err) {
    return { installed: false, upToDate: false, events: [], error: err.message };
  }
  const hooks = isPlainObject(cur.data.hooks) ? cur.data.hooks : {};
  const found = new Map(); // event -> list of { group, hook }
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
      for (const hook of group.hooks) {
        if (!isVortexHook(hook)) continue;
        if (!found.has(event)) found.set(event, []);
        found.get(event).push({ group, hook });
      }
    }
  }
  const events = [...found.keys()];
  const installed = events.length > 0;
  let upToDate = installed && events.every((e) => EVENT_NAMES.includes(e));
  for (const [event, timeout] of EVENTS) {
    if (!upToDate) break;
    const list = found.get(event) || [];
    upToDate = list.length === 1 && list[0].group.hooks.length === 1 &&
      hookMatches(event, list[0].group, list[0].hook, timeout, port, token);
  }
  return { installed, upToDate, events };
}

module.exports = {
  install,
  uninstall,
  status,
  defaultSettingsPath,
  isVortexHook,
  EVENTS,
  EVENT_NAMES,
  HOOK_PATH,
  MAX_BACKUPS
};
