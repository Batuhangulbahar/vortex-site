'use strict';

// Merges / removes Vortex HTTP hooks in Claude Code's settings.json without touching anything else.
// Electron-free: require-able from plain Node.

const os = require('os');
const path = require('path');
const { readSettings, serialize, writeAtomic, makeBackup, isPlainObject, MAX_BACKUPS } = require('./json-file');

const HOOK_PATH = '/vortex2-hook';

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

// reply (Vortex2): an asyncRewake Stop hook (bash + curl) that waits for a message typed in the
// island and hands it to Claude (exit 2 + stderr wakes the model). Linux / macOS shells only.
const REPLY_PATH = HOOK_PATH + '/reply';
const REPLY_TIMEOUT = 600;
const REPLY_SUPPORTED = process.platform !== 'win32';
// VORTEX2_REPLY_HOOK=0 leaves the reply hook out (the older installer tests check the HTTP hooks alone).
function replyOn() {
  return REPLY_SUPPORTED && process.env.VORTEX2_REPLY_HOOK !== '0';
}

function replyCommand(port, token) {
  return `r=$(curl -sf --noproxy '*' --connect-timeout 2 -m 590 -H 'X-Vortex-Token: ${token}' ` +
    `-H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:${port}${REPLY_PATH}) && ` +
    `[ -n "$r" ] && { printf '%s\n' "$r" >&2; exit 2; }; exit 0`;
}

function isReplyHook(hook) {
  return !!hook && typeof hook === 'object' && typeof hook.command === 'string' && hook.command.includes(REPLY_PATH);
}

function buildReplyGroup(port, token) {
  return {
    hooks: [{
      type: 'command',
      command: replyCommand(port, token),
      asyncRewake: true,
      rewakeSummary: 'Vortex2 reply',
      rewakeMessage: 'The user replied from the Vortex2 island:',
      timeout: REPLY_TIMEOUT
    }]
  };
}

// quiet hooks (Vortex2): on Linux / macOS each hook is a curl command instead of an http hook.
// When Vortex2 is closed, Claude Code reports a failed http hook as an error on every step
// ("connect ECONNREFUSED"); the command swallows that and exits 0, so a closed island is silent.
// curl prints Vortex2's answer (e.g. a PermissionRequest decision) on stdout, which Claude Code
// reads exactly like an http hook's response body. Windows keeps the http hooks.
// VORTEX2_HTTP_HOOKS=1 forces the http form (the older installer tests check that form).
function commandHooksOn() {
  return process.platform !== 'win32' && process.env.VORTEX2_HTTP_HOOKS !== '1';
}

function hookCommand(port, token, timeout) {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('Vortex: hook token has unsupported characters');
  const maxTime = Math.max(1, timeout - 1);
  return `curl -sf --noproxy '*' --connect-timeout 1 -m ${maxTime} -H 'X-Vortex-Token: ${token}' ` +
    `-H 'Content-Type: application/json' --data-binary @- ${hookUrl(port)} 2>/dev/null; exit 0`;
}

function isCommandHook(hook) {
  return !!hook && typeof hook === 'object' && typeof hook.command === 'string' &&
    hook.command.includes(HOOK_PATH) && !isReplyHook(hook);
}

function isVortexHook(hook) {
  if (isReplyHook(hook) || isCommandHook(hook)) return true;
  return !!hook && typeof hook === 'object' && typeof hook.url === 'string' && hook.url.includes(HOOK_PATH);
}

function buildHook(timeout, port, token) {
  if (commandHooksOn()) return { type: 'command', command: hookCommand(port, token, timeout), timeout };
  return {
    type: 'http',
    url: hookUrl(port),
    headers: { 'X-Vortex-Token': token },
    timeout
  };
}

function buildGroup(event, timeout, port, token) {
  const group = {};
  if (!NO_MATCHER.has(event)) group.matcher = '';
  group.hooks = [buildHook(timeout, port, token)];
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
  if (replyOn()) hooks.Stop.push(buildReplyGroup(port, token));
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
  if (commandHooksOn()) {
    if (hook.type !== 'command' || !isCommandHook(hook)) return false;
    const known = port !== undefined && port !== null && token !== undefined && token !== null;
    if (known && hook.command !== hookCommand(port, token, timeout)) return false;
    if (port !== undefined && port !== null && !hook.command.includes(hookUrl(port) + ' ')) return false;
  } else {
    if (hook.type !== 'http') return false;
    if (port !== undefined && port !== null && hook.url !== hookUrl(port)) return false;
    if (token !== undefined && token !== null) {
      if (!isPlainObject(hook.headers) || hook.headers['X-Vortex-Token'] !== token) return false;
    }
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
  const replyFound = []; // reply (Vortex2)
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
      for (const hook of group.hooks) {
        if (!isVortexHook(hook)) continue;
        if (isReplyHook(hook)) {
          replyFound.push({ event, group, hook });
          continue;
        }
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
  if (upToDate && replyOn()) {
    upToDate = replyFound.length === 1 && replyFound[0].event === 'Stop' && replyFound[0].group.hooks.length === 1 &&
      replyFound[0].hook.asyncRewake === true &&
      (port === undefined || port === null || token === undefined || token === null || replyFound[0].hook.command === replyCommand(port, token));
  } else if (upToDate && replyFound.length > 0) upToDate = false;
  return { installed, upToDate, events };
}

module.exports = {
  install,
  uninstall,
  status,
  defaultSettingsPath,
  isVortexHook,
  isReplyHook,
  isCommandHook,
  commandHooksOn,
  hookCommand,
  replyCommand,
  REPLY_SUPPORTED,
  EVENTS,
  EVENT_NAMES,
  HOOK_PATH,
  MAX_BACKUPS
};
