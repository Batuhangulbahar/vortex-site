'use strict';

// One-shot client for `codex app-server` over stdio (newline-delimited JSON-RPC without a
// "jsonrpc" field). Vortex only ever calls methods that make no model request (hooks/list,
// account/rateLimits/read), so it never spends the user's Codex quota. Electron-free.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const DEFAULT_TIMEOUT_MS = 15000;
const KILL_AFTER_MS = 3000;
const MARKER = 'vortex2-codex-hook';

function readVersion() {
  try {
    return require('../../package.json').version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

let cachedBin; // undefined = not looked up yet; null = not found

// Finds codex: VORTEX_CODEX_BIN, then `where codex.exe` (Windows) / PATH (Linux, macOS), then the
// default install folders.
function resolveCodexBin({ refresh = false, env = process.env, where = whereCodex, exists = fs.existsSync, platform = process.platform } = {}) {
  if (!refresh && cachedBin !== undefined) return cachedBin;
  let found = null;
  if (env.VORTEX_CODEX_BIN && exists(env.VORTEX_CODEX_BIN)) found = env.VORTEX_CODEX_BIN;
  if (!found) {
    const hit = where().find((p) => (platform !== 'win32' || /\.exe$/i.test(p)) && exists(p));
    if (hit) found = hit;
  }
  if (!found && platform === 'win32' && env.LOCALAPPDATA) {
    const def = path.win32.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    if (exists(def)) found = def;
  }
  if (!found && platform !== 'win32' && env.HOME) {
    for (const def of [path.join(env.HOME, '.local', 'bin', 'codex'), path.join(env.HOME, '.npm-global', 'bin', 'codex'), '/usr/local/bin/codex', '/usr/bin/codex']) {
      if (exists(def)) { found = def; break; }
    }
  }
  cachedBin = found;
  return found;
}

function whereCodex() {
  if (process.platform !== 'win32') {
    const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
    return dirs.map((d) => path.join(d, 'codex'));
  }
  try {
    const out = execFileSync('where.exe', ['codex.exe'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// Runs `initialize`, `initialized`, then each call in order, then closes stdin.
// calls: [{method, params}]. Resolves (never rejects) with
//   { ok: true, results: [{result} | {error:{code, message}}] }
//   { ok: false, status: 'codex-missing' | 'timeout' | 'error', error }
function runCodexRpc(calls, { bin, timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn, env } = {}) {
  const exe = bin === undefined ? resolveCodexBin() : bin;
  if (!exe) return Promise.resolve({ ok: false, status: 'codex-missing', error: 'codex.exe not found' });
  return new Promise((resolve) => {
    let child;
    let settled = false;
    let buffer = '';
    let nextId = 1;
    const waiting = new Map(); // id -> resolve
    const results = [];
    let killTimer = null;

    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const fn of waiting.values()) fn(null);
      waiting.clear();
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      // Give Codex a moment to exit on its own once stdin closes; then make sure it is gone.
      killTimer = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill();
        } catch {
          // ignore
        }
      }, KILL_AFTER_MS);
      if (killTimer.unref) killTimer.unref();
      resolve(value);
    }

    const timer = setTimeout(() => finish({ ok: false, status: 'timeout', error: `no answer within ${timeoutMs} ms` }), timeoutMs);

    try {
      child = spawnImpl(exe, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false, env });
    } catch (err) {
      clearTimeout(timer);
      resolve({ ok: false, status: err && err.code === 'ENOENT' ? 'codex-missing' : 'error', error: String((err && err.message) || err) });
      return;
    }

    child.on('error', (err) => {
      finish({ ok: false, status: err && err.code === 'ENOENT' ? 'codex-missing' : 'error', error: String((err && err.message) || err) });
    });
    child.on('close', () => {
      clearTimeout(killTimer);
      finish({ ok: false, status: 'error', error: 'codex app-server exited early' });
    });
    if (child.stdin && typeof child.stdin.on === 'function') child.stdin.on('error', () => {});

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        // Answers carry our id; notifications and server requests are ignored.
        if (msg && msg.id != null && waiting.has(msg.id) && !msg.method) {
          const fn = waiting.get(msg.id);
          waiting.delete(msg.id);
          fn(msg);
        }
      }
    });

    function send(obj) {
      child.stdin.write(JSON.stringify(obj) + '\n');
    }

    function request(method, params) {
      const id = nextId++;
      return new Promise((done) => {
        waiting.set(id, done);
        try {
          send({ id, method, params });
        } catch (err) {
          waiting.delete(id);
          done({ error: { code: -1, message: String((err && err.message) || err) } });
        }
      });
    }

    (async () => {
      const init = await request('initialize', {
        clientInfo: { name: 'vortex', title: 'Vortex', version: readVersion() },
        capabilities: { experimentalApi: false, requestAttestation: false }
      });
      if (settled) return;
      if (!init || init.error) {
        finish({ ok: false, status: 'error', error: (init && init.error && init.error.message) || 'initialize failed' });
        return;
      }
      send({ method: 'initialized' });
      for (const call of calls) {
        const answer = await request(call.method, call.params);
        if (settled) return;
        results.push(answer && answer.error ? { error: answer.error } : { result: answer ? answer.result : null });
      }
      finish({ ok: true, results });
    })().catch((err) => finish({ ok: false, status: 'error', error: String((err && err.message) || err) }));
  });
}

// Trust of Vortex's hooks as Codex sees them, from a hooks/list answer:
// 'trusted' | 'untrusted' | 'modified' | 'managed' | 'unknown' (no Vortex hook listed).
function trustFromHooksList(result, { hooksPath } = {}) {
  const entries = result && Array.isArray(result.data) ? result.data : [];
  const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
  const ours = [];
  for (const entry of entries) {
    for (const hook of Array.isArray(entry && entry.hooks) ? entry.hooks : []) {
      if (!hook || hook.handlerType !== 'command' || typeof hook.command !== 'string') continue;
      if (!hook.command.includes(MARKER)) continue;
      if (hooksPath && hook.sourcePath && norm(hook.sourcePath) !== norm(hooksPath)) continue;
      ours.push(hook);
    }
  }
  if (!ours.length) return 'unknown';
  const states = ours.map((h) => (h.isManaged ? 'managed' : h.trustStatus));
  if (states.includes('modified')) return 'modified';
  if (states.includes('untrusted')) return 'untrusted';
  if (states.every((s) => s === 'managed')) return 'managed';
  if (states.every((s) => s === 'trusted' || s === 'managed')) return 'trusted';
  return 'unknown';
}

// Asks Codex whether the user has trusted Vortex's hooks. Returns a trust value, or
// 'codex-missing' when Codex is not installed.
async function codexHookTrust({ hooksPath, cwd, ...opts } = {}) {
  const params = cwd ? { cwds: [cwd] } : {};
  const res = await runCodexRpc([{ method: 'hooks/list', params }], opts);
  if (!res.ok) return res.status === 'codex-missing' ? 'codex-missing' : 'unknown';
  const first = res.results[0];
  if (!first || first.error) return 'unknown';
  return trustFromHooksList(first.result, { hooksPath });
}

function resetBinCache() {
  cachedBin = undefined;
}

module.exports = { runCodexRpc, resolveCodexBin, codexHookTrust, trustFromHooksList, resetBinCache };
