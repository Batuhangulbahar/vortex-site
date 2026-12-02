'use strict';

// Merges / removes Vortex command hooks in Codex's hooks.json without touching anything else.
// Codex has no http hook handler, so every Vortex hook runs Windows' own curl.exe, which reads the
// event JSON from stdin and posts it to Vortex. The port and the token live in a curl config file
// (-K) next to Vortex's config, never in the hook command: Codex asks the user to trust a hook once
// per exact definition, so the command text must not change when the port or token does.
// Electron-free: require-able from plain Node.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readSettings, serialize, writeAtomic, makeBackup, isPlainObject, MAX_BACKUPS } = require('./json-file');

const LABEL = 'Codex hooks';
const ROUTE = '/vortex2-hook/codex';
// The user agent doubles as the marker that tells Vortex's hooks apart from everyone else's.
const MARKER = 'vortex2-codex-hook';
const CURL = '%SystemRoot%\\System32\\curl.exe';

// What each kind of hook does with curl's output and how long it may take.
//   STATUS: fire-and-forget event, prints nothing (Codex turns hook stdout into model context).
//   END:    same, with the short limit Codex allows for SessionEnd / Interrupt.
//   PERMIT: waits for Vortex's decision and prints it; any failure prints nothing ("no decision").
const KINDS = {
  STATUS: '-sf -o NUL --noproxy * --connect-timeout 1 -m 3',
  END: '-sf -o NUL --noproxy * --connect-timeout 1 -m 2',
  PERMIT: '-sf --noproxy * --connect-timeout 1 -m 55'
};

// Event -> [async, timeout seconds, kind]. Order here is the order groups are appended.
const EVENTS = [
  ['SessionStart', true, 5, 'STATUS'],
  ['UserPromptSubmit', true, 5, 'STATUS'],
  ['PreToolUse', true, 5, 'STATUS'],
  ['PostToolUse', true, 5, 'STATUS'],
  ['PermissionRequest', false, 60, 'PERMIT'],
  ['Stop', true, 5, 'STATUS'],
  ['SubagentStart', true, 5, 'STATUS'],
  ['SubagentStop', true, 5, 'STATUS'],
  ['Interrupt', true, 3, 'END'],
  // Codex always runs SessionEnd hooks synchronously and warns about async:true, so ours says false.
  ['SessionEnd', false, 3, 'END']
];
const EVENT_NAMES = EVENTS.map(([name]) => name);

function codexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function defaultHooksPath() {
  return process.env.VORTEX_CODEX_HOOKS || path.join(codexHome(), 'hooks.json');
}

function resolvePath(hooksPath) {
  return hooksPath || defaultHooksPath();
}

function checkCurlConfigPath(curlConfigPath) {
  if (typeof curlConfigPath !== 'string' || !path.isAbsolute(curlConfigPath)) {
    throw new Error('Vortex: the Codex hook needs an absolute curl config path');
  }
  // The path is quoted inside a cmd.exe command line: these characters would break out of it.
  if (/["'\r\n%]/.test(curlConfigPath)) {
    throw new Error(`Vortex: unsupported characters in the curl config path: ${curlConfigPath}`);
  }
}

// POSIX (Linux/macOS): the same hook through sh. Single quotes keep * and the path literal.
const KINDS_POSIX = {
  STATUS: "-sf -o /dev/null --noproxy '*' --connect-timeout 1 -m 3",
  END: "-sf -o /dev/null --noproxy '*' --connect-timeout 1 -m 2",
  PERMIT: "-sf --noproxy '*' --connect-timeout 1 -m 55"
};

function buildCommand(kind, curlConfigPath, platform = process.platform) {
  if (platform !== 'win32') {
    return `curl ${KINDS_POSIX[kind]} -A ${MARKER} -K '${curlConfigPath}' --data-binary @- || true`;
  }
  return `${CURL} ${KINDS[kind]} -A ${MARKER} -K "${curlConfigPath}" --data-binary @- || exit /b 0`;
}

function commandsFor(curlConfigPath, platform = process.platform) {
  return {
    STATUS: buildCommand('STATUS', curlConfigPath, platform),
    END: buildCommand('END', curlConfigPath, platform),
    PERMIT: buildCommand('PERMIT', curlConfigPath, platform)
  };
}

function buildGroup(asyncHook, timeout, command) {
  return {
    hooks: [{
      type: 'command',
      command,
      commandWindows: command,
      timeout,
      async: asyncHook
    }]
  };
}

function isVortexHook(hook) {
  if (!isPlainObject(hook) || hook.type !== 'command') return false;
  return [hook.command, hook.commandWindows].some((c) => typeof c === 'string' && c.includes(MARKER));
}

function curlConfigText(port, token) {
  return [
    `url = "http://127.0.0.1:${port}${ROUTE}"`,
    `header = "X-Vortex-Token: ${token}"`,
    'header = "Content-Type: application/json"',
    'header = "Expect:"',
    ''
  ].join('\n');
}

function validatePortToken(port, token) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Vortex: invalid hook port: ${port}`);
  }
  // Written inside a quoted curl config value: keep it to plain token characters.
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(token)) {
    throw new Error('Vortex: hook token must be a non-empty string of letters and digits');
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// (Re)writes the curl config with the current port and token. hooks.json is never touched here.
function writeCurlConfig({ curlConfigPath, port, token } = {}) {
  validatePortToken(port, token);
  checkCurlConfigPath(curlConfigPath);
  const text = curlConfigText(port, token);
  if (readText(curlConfigPath) === text) return { changed: false };
  writeAtomic(curlConfigPath, text, { label: 'Codex hook curl config' });
  return { changed: true };
}

function removeCurlConfig(curlConfigPath) {
  if (!curlConfigPath) return false;
  try {
    fs.unlinkSync(curlConfigPath);
    return true;
  } catch {
    return false;
  }
}

// Removes every Vortex hook in place; groups emptied by that are dropped. Returns touched events.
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

function install({ hooksPath, curlConfigPath, port, token, now = Date.now } = {}) {
  validatePortToken(port, token);
  checkCurlConfigPath(curlConfigPath);
  const file = resolvePath(hooksPath);
  const cur = readSettings(file, { label: LABEL });
  const data = cur.data;
  if (data.hooks === undefined) data.hooks = {};
  const hooks = data.hooks;
  const commands = commandsFor(curlConfigPath);

  // Strip in place (event keys keep their position), then append ours LAST in every event: Codex
  // stores trust per position, so other hooks must keep their indexes.
  const touched = stripVortex(hooks);
  for (const [event, asyncHook, timeout, kind] of EVENTS) {
    if (!Array.isArray(hooks[event])) hooks[event] = [];
    hooks[event].push(buildGroup(asyncHook, timeout, commands[kind]));
  }
  for (const event of touched) {
    if (!EVENT_NAMES.includes(event) && hooks[event].length === 0) delete hooks[event];
  }

  writeCurlConfig({ curlConfigPath, port, token });
  const text = serialize(data, cur.format);
  if (cur.exists && text === cur.raw) {
    return { changed: false, backup: null, path: file, events: EVENT_NAMES.slice() };
  }
  const backup = cur.exists ? makeBackup(file, cur.bytes, now) : null;
  writeAtomic(file, text, { label: LABEL });
  return { changed: true, backup, path: file, events: EVENT_NAMES.slice() };
}

function uninstall({ hooksPath, curlConfigPath, now = Date.now } = {}) {
  const file = resolvePath(hooksPath);
  const cur = readSettings(file, { label: LABEL });
  removeCurlConfig(curlConfigPath);
  const data = cur.data;
  if (!cur.exists || !isPlainObject(data.hooks)) {
    return { changed: false, backup: null, path: file, removed: [] };
  }
  const hooks = data.hooks;
  const touched = stripVortex(hooks);
  if (touched.size === 0) {
    return { changed: false, backup: null, path: file, removed: [] };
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
  const backup = makeBackup(file, cur.bytes, now);
  writeAtomic(file, text, { label: LABEL });
  return { changed: true, backup, path: file, removed: [...touched] };
}

function hookMatches(group, hook, asyncHook, timeout, command) {
  const groupKeys = Object.keys(group).sort().join(',');
  const hookKeys = Object.keys(hook).sort().join(',');
  return groupKeys === 'hooks' &&
    hookKeys === 'async,command,commandWindows,timeout,type' &&
    hook.command === command && hook.commandWindows === command &&
    hook.timeout === timeout && hook.async === asyncHook;
}

// Reports whether Vortex hooks are present and exactly what install() would write now (last group
// of each event, exact definition, curl config matching the port and token). Never throws.
function status({ hooksPath, curlConfigPath, port, token } = {}) {
  const file = resolvePath(hooksPath);
  let cur;
  try {
    cur = readSettings(file, { label: LABEL });
  } catch (err) {
    return { installed: false, upToDate: false, events: [], error: err.message };
  }
  const hooks = isPlainObject(cur.data.hooks) ? cur.data.hooks : {};
  const found = new Map(); // event -> [{ group, hook, index }]
  for (const [event, groups] of Object.entries(hooks)) {
    groups.forEach((group, index) => {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) return;
      for (const hook of group.hooks) {
        if (!isVortexHook(hook)) continue;
        if (!found.has(event)) found.set(event, []);
        found.get(event).push({ group, hook, index });
      }
    });
  }
  const events = [...found.keys()];
  const installed = events.length > 0;
  let upToDate = installed && events.every((e) => EVENT_NAMES.includes(e));
  let commands = null;
  try {
    checkCurlConfigPath(curlConfigPath);
    commands = commandsFor(curlConfigPath);
  } catch {
    upToDate = false;
  }
  for (const [event, asyncHook, timeout, kind] of EVENTS) {
    if (!upToDate) break;
    const list = found.get(event) || [];
    upToDate = list.length === 1 && list[0].index === hooks[event].length - 1 &&
      list[0].group.hooks.length === 1 &&
      hookMatches(list[0].group, list[0].hook, asyncHook, timeout, commands[kind]);
  }
  if (upToDate && port != null && token != null) {
    upToDate = readText(curlConfigPath) === curlConfigText(port, token);
  }
  return { installed, upToDate, events };
}

// True when some event has another hook group AFTER a Vortex group. Moving ours back to the end
// would shift that group's position, and Codex would ask the user to trust it again, so the
// automatic repair leaves such a file alone. Never throws.
function hasForeignAfterOurs({ hooksPath } = {}) {
  let cur;
  try {
    cur = readSettings(resolvePath(hooksPath), { label: LABEL });
  } catch {
    return false;
  }
  const hooks = isPlainObject(cur.data.hooks) ? cur.data.hooks : {};
  return Object.values(hooks).some((groups) => {
    const ours = (g) => isPlainObject(g) && Array.isArray(g.hooks) && g.hooks.some(isVortexHook);
    const first = groups.findIndex(ours);
    return first !== -1 && groups.slice(first + 1).some((g) => !ours(g));
  });
}

// True when the curl config is the only thing out of date (a port or token change): main then
// rewrites just that file and leaves hooks.json, and so Codex's trust, alone.
function onlyCurlConfigStale({ hooksPath, curlConfigPath, port, token } = {}) {
  const full = status({ hooksPath, curlConfigPath, port, token });
  if (!full.installed || full.upToDate || full.error) return false;
  return status({ hooksPath, curlConfigPath }).upToDate === true;
}

module.exports = {
  install,
  uninstall,
  status,
  writeCurlConfig,
  onlyCurlConfigStale,
  hasForeignAfterOurs,
  defaultHooksPath,
  codexHome,
  commandsFor,
  curlConfigText,
  isVortexHook,
  EVENTS,
  EVENT_NAMES,
  ROUTE,
  MARKER,
  MAX_BACKUPS
};
