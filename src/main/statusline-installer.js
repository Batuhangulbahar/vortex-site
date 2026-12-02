'use strict';

// limits: puts Vortex's statusline tap in front of the user's Claude Code status line, and takes
// it out again. Only statusLine.command is ever replaced (in place, so key order, refreshInterval,
// padding and unknown keys stay as they were); the original value is kept in a sidecar file and
// also, base64-encoded, inside the tap command itself. Electron-free.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readSettings, serialize, writeAtomic, makeBackup, isPlainObject } = require('./json-file');

const TAP_NAME = 'vortex2-statusline-tap.js';
const SIDECAR_NAME = 'vortex2-statusline.json';
const TAP_SOURCE = path.join(__dirname, '..', 'helpers', 'statusline-tap.js');
const ELECTRON_PREFIX = 'ELECTRON_RUN_AS_NODE=1 ';
const LABEL = 'Claude Code settings';

function defaultSettingsPath() {
  return process.env.VORTEX_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
}

function resolvePath(settingsPath) {
  return settingsPath || defaultSettingsPath();
}

function slash(p) {
  return String(p).replace(/\\/g, '/');
}

function tapPathFor(file) {
  return path.join(path.dirname(file), TAP_NAME);
}

function sidecarPathFor(file) {
  return path.join(path.dirname(file), SIDECAR_NAME);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function fileHash(file) {
  try {
    return sha256(fs.readFileSync(file));
  } catch {
    return null;
  }
}

function isCommandStatusLine(v) {
  return isPlainObject(v) && v.type === 'command' && typeof v.command === 'string';
}

function isTapCommand(command) {
  return typeof command === 'string' && command.includes(TAP_NAME);
}

// "<node>" "<tap>" <port> <token> <base64 | -> "<bash>", with forward slashes everywhere.
function buildTapCommand({ nodePath, nodeIsElectron = false, tapPath, port, token, original, bashPath }) {
  const encoded = typeof original === 'string' && original ? Buffer.from(original, 'utf8').toString('base64') : '-';
  const prefix = nodeIsElectron ? ELECTRON_PREFIX : '';
  return `${prefix}"${slash(nodePath)}" "${slash(tapPath)}" ${port} ${token} ${encoded} "${slash(bashPath)}"`;
}

// Reads the parts back out of a tap command: {nodePath, port, token, encoded, original, bashPath}.
function parseTapCommand(command) {
  if (!isTapCommand(command)) return null;
  const m = /^(?:ELECTRON_RUN_AS_NODE=1 )?"([^"]+)" "?[^"]*?vortex2-statusline-tap\.js"? (\d+) (\S+) (\S+)(?: "([^"]*)")?\s*$/.exec(command);
  if (!m) return null;
  let original = null;
  if (m[4] !== '-') {
    try {
      original = Buffer.from(m[4], 'base64').toString('utf8');
    } catch {
      original = null;
    }
  }
  return { nodePath: m[1], port: Number(m[2]), token: m[3], encoded: m[4], original, bashPath: m[5] || null };
}

function readSidecar(file) {
  try {
    const data = JSON.parse(fs.readFileSync(sidecarPathFor(file), 'utf8'));
    return isPlainObject(data) && data.v === 1 ? data : null;
  } catch {
    return null;
  }
}

function writeSidecar(file, data) {
  writeAtomic(sidecarPathFor(file), JSON.stringify(data, null, 2) + '\n', { label: 'Vortex status line record' });
}

function removeQuietly(p) {
  try {
    fs.unlinkSync(p);
  } catch {
    // already gone
  }
}

// Copies the tap next to settings.json (a stable path that does not move with the repo) when the
// copy is missing or differs.
function syncTap(file, source = TAP_SOURCE) {
  const target = tapPathFor(file);
  const bytes = fs.readFileSync(source);
  if (fileHash(target) === sha256(bytes)) return false;
  writeAtomic(target, bytes.toString('utf8'), { label: 'Vortex statusline tap' });
  return true;
}

function validate(port, token) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Vortex: invalid port: ${port}`);
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(token)) throw new Error('Vortex: invalid token');
}

function exists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Node for the tap: `where node`, then the default install folder; as a last resort Electron itself
// (run as Node). Returns {nodePath, nodeIsElectron}.
function findNode({ where = whereNode, execPath = process.execPath, existsImpl = exists, platform = process.platform } = {}) {
  const hit = where().find((p) => (platform !== 'win32' || /\.exe$/i.test(p)) && existsImpl(p));
  if (hit) return { nodePath: slash(hit), nodeIsElectron: false };
  const defs = platform === 'win32' ? ['C:/Program Files/nodejs/node.exe'] : ['/usr/bin/node', '/usr/local/bin/node'];
  const def = defs.find((p) => existsImpl(p));
  if (def) return { nodePath: def, nodeIsElectron: false };
  return { nodePath: slash(execPath), nodeIsElectron: !/[\\/]node(\.exe)?$/i.test(execPath) };
}

function whereNode() {
  if (process.platform !== 'win32') {
    try {
      return [execFileSync('which', ['node'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()].filter(Boolean);
    } catch {
      return [];
    }
  }
  try {
    const out = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// Claude Code runs status lines through Git Bash when it is installed.
function findBash({ env = process.env, existsImpl = exists, platform = process.platform } = {}) {
  const candidates = platform === 'win32'
    ? [env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/usr/bin/bash.exe', 'C:/Program Files/Git/bin/bash.exe']
    : ['/bin/bash', '/usr/bin/bash'];
  const hit = candidates.find((p) => p && existsImpl(p));
  return hit ? slash(hit) : 'bash';
}

function writeSettings(file, cur, data, now) {
  const text = serialize(data, cur.format);
  if (cur.exists && text === cur.raw) return null;
  const backup = cur.exists ? makeBackup(file, cur.bytes, now) : null;
  writeAtomic(file, text, { label: LABEL });
  return backup;
}

// install -> { changed, state: 'installed'|'already-installed'|'refused-not-command'|'refused-no-statusline', backup? }
function install({ settingsPath, port, token, nodePath, nodeIsElectron = false, bashPath, allowNew = false,
  now = Date.now, tapSource = TAP_SOURCE } = {}) {
  validate(port, token);
  if (typeof nodePath !== 'string' || !nodePath) throw new Error('Vortex: no Node.js path for the status line tap');
  const file = resolvePath(settingsPath);
  const bash = bashPath || findBash();
  const cur = readSettings(file, { label: LABEL });
  const data = cur.data;
  const current = data.statusLine;

  if (current !== undefined && !isCommandStatusLine(current)) return { changed: false, state: 'refused-not-command' };
  if (current === undefined && !allowNew) return { changed: false, state: 'refused-no-statusline' };

  const tapPath = tapPathFor(file);
  let original;
  if (current !== undefined && isTapCommand(current.command)) {
    // Already ours: keep the recorded original, only bring port/token/paths up to date.
    const sidecar = readSidecar(file);
    const parsed = parseTapCommand(current.command);
    if (sidecar) original = sidecar.hadStatusLine && isCommandStatusLine(sidecar.original) ? sidecar.original.command : null;
    else original = parsed ? parsed.original : null;
  } else {
    original = current === undefined ? null : current.command;
    const command = buildTapCommand({ nodePath, nodeIsElectron, tapPath, port, token, original, bashPath: bash });
    // The record is written before settings.json, so an interrupted install can always be undone.
    writeSidecar(file, {
      v: 1,
      hadStatusLine: current !== undefined,
      original: current === undefined ? null : JSON.parse(JSON.stringify(current)),
      addedRefreshInterval: current === undefined,
      tapCommand: command,
      installedAt: (typeof now === 'function' ? now() : now) || Date.now()
    });
  }

  const command = buildTapCommand({ nodePath, nodeIsElectron, tapPath, port, token, original, bashPath: bash });
  syncTap(file, tapSource);
  if (current !== undefined && current.command === command) return { changed: false, state: 'already-installed' };

  if (current === undefined) data.statusLine = { type: 'command', command, refreshInterval: 3 };
  else current.command = command; // in place: key order and every other key stay
  const backup = writeSettings(file, cur, data, now);
  const sidecar = readSidecar(file);
  if (sidecar && sidecar.tapCommand !== command) writeSidecar(file, { ...sidecar, tapCommand: command });
  return { changed: true, state: 'installed', ...(backup ? { backup } : {}) };
}

// uninstall -> { changed, state: 'restored'|'removed'|'left-user-command'|'not-installed', backup? }
function uninstall({ settingsPath, now = Date.now } = {}) {
  const file = resolvePath(settingsPath);
  const sidecar = readSidecar(file);
  const cur = readSettings(file, { label: LABEL });
  const data = cur.data;
  const current = data.statusLine;
  const ours = isCommandStatusLine(current) && isTapCommand(current.command);

  if (!ours) {
    // The user has put another status line in since: leave it (and the tap copy) alone.
    const hadRecord = Boolean(sidecar);
    removeQuietly(sidecarPathFor(file));
    return { changed: false, state: hadRecord && current !== undefined ? 'left-user-command' : 'not-installed' };
  }

  let hadStatusLine;
  let originalCommand;
  if (sidecar) {
    hadStatusLine = sidecar.hadStatusLine === true && isCommandStatusLine(sidecar.original);
    originalCommand = hadStatusLine ? sidecar.original.command : null;
  } else {
    // The record is lost: the tap command carries the original command too.
    const parsed = parseTapCommand(current.command);
    originalCommand = parsed ? parsed.original : null;
    hadStatusLine = Boolean(originalCommand);
  }

  let state;
  if (hadStatusLine) {
    current.command = originalCommand; // the rest of statusLine was never touched
    state = 'restored';
  } else {
    delete data.statusLine; // it was added by Vortex (with its refreshInterval)
    state = 'removed';
  }
  const backup = writeSettings(file, cur, data, now);
  removeQuietly(sidecarPathFor(file));
  removeQuietly(tapPathFor(file));
  return { changed: true, state, ...(backup ? { backup } : {}) };
}

// status -> { installed, upToDate, hadOriginal, error? }. Never throws.
function status({ settingsPath, port, token, nodePath, tapSource = TAP_SOURCE } = {}) {
  const file = resolvePath(settingsPath);
  let cur;
  try {
    cur = readSettings(file, { label: LABEL });
  } catch (err) {
    return { installed: false, upToDate: false, hadOriginal: false, error: err.message };
  }
  const current = cur.data.statusLine;
  if (!isCommandStatusLine(current) || !isTapCommand(current.command)) {
    return { installed: false, upToDate: false, hadOriginal: isCommandStatusLine(current) };
  }
  const parsed = parseTapCommand(current.command);
  const sidecar = readSidecar(file);
  const hadOriginal = sidecar ? sidecar.hadStatusLine === true : Boolean(parsed && parsed.original);
  let upToDate = Boolean(parsed);
  if (parsed && port !== undefined && port !== null && parsed.port !== port) upToDate = false;
  if (parsed && token !== undefined && token !== null && parsed.token !== token) upToDate = false;
  if (parsed && nodePath && slash(parsed.nodePath).toLowerCase() !== slash(nodePath).toLowerCase()) upToDate = false;
  let tapOk = false;
  try {
    tapOk = fileHash(tapPathFor(file)) === sha256(fs.readFileSync(tapSource));
  } catch {
    tapOk = false;
  }
  return { installed: true, upToDate: upToDate && tapOk, hadOriginal };
}

module.exports = {
  install,
  uninstall,
  status,
  buildTapCommand,
  parseTapCommand,
  findNode,
  findBash,
  defaultSettingsPath,
  isTapCommand,
  TAP_NAME,
  SIDECAR_NAME,
  TAP_SOURCE
};
