'use strict';

// Long-lived PowerShell helper processes (media.ps1, audio.ps1, notify.ps1). Electron-free.
//
// Protocol: every stdout line is one JSON object, every stdin line is one JSON command.
// Lines that are not JSON are ignored. The helper is restarted with backoff when it exits on its own;
// after too many fast crashes it gives up and reports status 'failed'. stop() and process exit kill it,
// so no helper is ever left behind. The last stderr lines are kept for diagnostics only.

const childProcess = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];
const CRASH_WINDOW_MS = 2 * 60 * 1000;
const MAX_CRASHES = 6;
const STDERR_LINES = 20;
const MAX_LINE = 8 * 1024 * 1024; // album art and icons are data URLs; anything bigger is garbage

// Every helper that may own a child process. Killed when the Node/Electron process exits.
const live = new Set();
let exitHookInstalled = false;

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const helper of live) {
      try { helper.kill(); } catch { /* best effort */ }
    }
  });
}

function stopAll() {
  for (const helper of [...live]) {
    try { helper.stop(); } catch { /* best effort */ }
  }
}

// In a packaged build the sources live inside app.asar, which only Electron can read. The .ps1
// helpers are unpacked next to it (package.json build.asarUnpack), so PowerShell gets that copy.
function unpackedPath(file) {
  return typeof file === 'string'
    ? file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
    : file;
}

// Linux: every foo.ps1 has a foo.linux.js twin that speaks the same JSON-line protocol. It runs on the
// Electron binary itself (ELECTRON_RUN_AS_NODE), or on plain Node when tests run under Node.
function linuxScript(script) {
  return unpackedPath(String(script).replace(/\.ps1$/i, '.linux.js'));
}

function launchSpec(platform, command, script, parentPid, args) {
  if (platform === 'linux' && /\.ps1$/i.test(String(script))) {
    return {
      command: process.execPath,
      args: [linuxScript(script), '--parent', String(parentPid), ...args.map(String)],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    };
  }
  return { command, args: powershellArgs(script, parentPid, args), env: undefined };
}

function powershellArgs(script, parentPid, args) {
  return [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', unpackedPath(script),
    '-Parent', String(parentPid),
    ...args.map(String)
  ];
}

/**
 * createHelper({ name, script, args, onMessage, onStatus, spawnImpl, ... })
 *   -> { start(), stop(), send(obj), running, status, stderrTail() }
 *
 * Extra options (all optional):
 *   command        executable, default 'powershell.exe'
 *   parentPid      passed as -Parent, default process.pid
 *   noRestartCodes exit codes that mean "done, do not restart" (status 'exited', e.g. access denied)
 *   timers         { setTimeout, clearTimeout, now } for tests
 *
 * onStatus(status, info): 'starting' | 'running' | 'restarting' | 'exited' | 'failed' | 'stopped'.
 *   info = { code, signal, delayMs, crashes } where relevant. Never contains stderr text.
 */
function createHelper({
  name = 'helper',
  script,
  args = [],
  onMessage = () => {},
  onStatus = () => {},
  spawnImpl = childProcess.spawn,
  command = 'powershell.exe',
  parentPid = process.pid,
  platform = process.platform,
  noRestartCodes = [],
  timers = {}
} = {}) {
  if (!script) throw new Error('createHelper: script is required');
  const setTimer = timers.setTimeout || setTimeout;
  const clearTimer = timers.clearTimeout || clearTimeout;
  const now = timers.now || Date.now;

  let child = null;
  let wanted = false; // start() called and stop() not yet
  let restartTimer = null;
  let status = 'stopped';
  let crashes = []; // timestamps of unexpected exits
  const stderrRing = [];

  function setStatus(next, info = {}) {
    status = next;
    try { onStatus(next, { name, ...info }); } catch { /* listener errors must not kill the helper */ }
  }

  function deliver(line) {
    let text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    text = text.trim();
    if (!text || (text[0] !== '{' && text[0] !== '[')) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg === null || typeof msg !== 'object') return;
    try { onMessage(msg); } catch { /* a bad listener must not break parsing */ }
  }

  function lineReader(onLine) {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let dropping = false; // inside an over-long line: skip until its newline
    function push(text) {
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl === -1) break;
        const piece = text.slice(start, nl);
        if (dropping) {
          dropping = false;
        } else {
          onLine(buffer + piece);
        }
        buffer = '';
        start = nl + 1;
      }
      if (!dropping) {
        buffer += text.slice(start);
        if (buffer.length > MAX_LINE) {
          buffer = '';
          dropping = true;
        }
      }
    }
    return {
      write(chunk) { push(typeof chunk === 'string' ? chunk : decoder.write(chunk)); },
      end() {
        push(decoder.end());
        if (buffer && !dropping) onLine(buffer);
        buffer = '';
        dropping = false;
      }
    };
  }

  function rememberStderr(line) {
    const text = line.replace(/\r$/, '');
    if (!text) return;
    stderrRing.push(text.length > 500 ? text.slice(0, 500) : text);
    while (stderrRing.length > STDERR_LINES) stderrRing.shift();
  }

  function kill() {
    const c = child;
    if (!c) return;
    try { if (c.stdin && !c.stdin.destroyed) c.stdin.end(); } catch { /* ignore */ }
    try { c.kill(); } catch { /* already gone */ }
  }

  const handle = { kill, stop };

  function spawnChild() {
    restartTimer = null;
    if (!wanted) return;
    setStatus('starting');
    let c;
    try {
      const spec = launchSpec(platform, command, script, parentPid, args);
      const spawnOpts = { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
      if (spec.env) spawnOpts.env = spec.env;
      c = spawnImpl(spec.command, spec.args, spawnOpts);
    } catch (err) {
      onExit(null, { code: null, signal: null, spawnError: err && err.code });
      return;
    }
    child = c;
    live.add(handle);
    installExitHook();
    let finished = false;

    const out = lineReader(deliver);
    const errReader = lineReader(rememberStderr);
    if (c.stdout) {
      c.stdout.on('data', (chunk) => out.write(chunk));
      c.stdout.on('end', () => out.end());
      c.stdout.on('error', () => {});
    }
    if (c.stderr) {
      c.stderr.on('data', (chunk) => errReader.write(chunk));
      c.stderr.on('end', () => errReader.end());
      c.stderr.on('error', () => {});
    }
    if (c.stdin) c.stdin.on('error', () => {}); // EPIPE when the helper already exited

    const done = (info) => {
      if (finished) return;
      finished = true;
      onExit(c, info);
    };
    c.on('error', (err) => done({ code: null, signal: null, spawnError: err && err.code }));
    c.on('exit', (code, signal) => done({ code, signal }));
    if (wanted) setStatus('running');
  }

  function onExit(c, info) {
    if (c && child === c) child = null;
    if (!child) live.delete(handle);
    if (!wanted) {
      return; // stop() already reported 'stopped'
    }
    if (info.code !== null && info.code !== undefined && noRestartCodes.includes(info.code)) {
      wanted = false;
      setStatus('exited', { code: info.code });
      return;
    }
    const t = now();
    crashes = crashes.filter((at) => t - at < CRASH_WINDOW_MS);
    crashes.push(t);
    if (crashes.length >= MAX_CRASHES) {
      wanted = false;
      setStatus('failed', { code: info.code, signal: info.signal, crashes: crashes.length });
      return;
    }
    const delayMs = BACKOFF_MS[Math.min(crashes.length - 1, BACKOFF_MS.length - 1)];
    setStatus('restarting', { code: info.code, signal: info.signal, delayMs, crashes: crashes.length });
    restartTimer = setTimer(spawnChild, delayMs);
    if (restartTimer && typeof restartTimer.unref === 'function') restartTimer.unref();
  }

  function start() {
    if (wanted && (child || restartTimer)) return;
    wanted = true;
    crashes = [];
    spawnChild();
  }

  function stop() {
    const wasActive = wanted || child;
    wanted = false;
    if (restartTimer) {
      clearTimer(restartTimer);
      restartTimer = null;
    }
    kill();
    child = null;
    live.delete(handle);
    if (wasActive) setStatus('stopped');
  }

  function send(obj) {
    const c = child;
    if (!c || !c.stdin || c.stdin.destroyed || c.stdin.writableEnded) return false;
    let line;
    try {
      line = JSON.stringify(obj);
    } catch {
      return false;
    }
    if (typeof line !== 'string') return false;
    try {
      c.stdin.write(line + '\n');
      return true;
    } catch {
      return false;
    }
  }

  return {
    start,
    stop,
    send,
    get running() { return Boolean(child); },
    get status() { return status; },
    get pid() { return child ? child.pid : null; },
    // Diagnostics only. Never show this next to message or media content.
    stderrTail() { return stderrRing.slice(); }
  };
}

module.exports = { createHelper, stopAll, unpackedPath, BACKOFF_MS, CRASH_WINDOW_MS, MAX_CRASHES };
