'use strict';

// Merges / removes Vortex HTTP hooks in Claude Code's settings.json without touching anything else.
// Electron-free: require-able from plain Node.

const os = require('os');
const path = require('path');
const { readSettings, serialize, writeAtomic, makeBackup, isPlainObject, MAX_BACKUPS } = require('./json-file');

const HOOK_PATH = '/vortex-hook';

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
