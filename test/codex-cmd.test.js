'use strict';
// Runs the exact Codex hook commands through cmd.exe and Windows' own curl.exe against a local test
// server, the way Codex runs them (event JSON on stdin). Windows only. This is what proves the
// curl config file (-K) form works, so the port and token can stay out of hooks.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createSessionStore } = require('../src/main/sessions');
const { createHookServer } = require('../src/main/hook-server');
const installer = require('../src/main/codex-installer');

const WIN = process.platform === 'win32';
const CURL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
const skip = !WIN ? 'Windows only' : !fs.existsSync(CURL) ? 'no System32 curl.exe' : false;
const TOKEN = 'c'.repeat(48);

// cmd.exe /d /s /c "<command>": /s strips exactly the outer quotes, so <command> runs as written.
function runCmd(command, stdin) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
      windowsVerbatimArguments: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('close', (code) => resolve({
      code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ms: Date.now() - started
    }));
    child.stdin.end(stdin);
  });
}

async function setup(t, token = TOKEN) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex codex cmd-'));
  const store = createSessionStore();
  const server = createHookServer({ store, getConfig: () => ({ token, answerPermissions: true, permissionWaitSeconds: 10 }) });
  const port = await server.start(0);
  const curlConfigPath = path.join(dir, 'codex-hook.curl');
  installer.writeCurlConfig({ curlConfigPath, port, token: TOKEN });
  t.after(async () => {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, server, port, curlConfigPath, commands: installer.commandsFor(curlConfigPath) };
}

function waitFor(fn, ms = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = fn();
      if (v) return resolve(v);
      if (Date.now() - start > ms) return reject(new Error('timeout'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

const event = (name, extra = {}) => JSON.stringify({
  session_id: 'cmd-1', cwd: 'C:\\code\\beta', hook_event_name: name, turn_id: 't1', ...extra
});

test('STATUS command posts the event through the curl config and prints nothing', { skip }, async (t) => {
  const { store, commands } = await setup(t);
  // Non-ASCII text survives the trip (stdin is raw bytes).
  const res = await runCmd(commands.STATUS, event('UserPromptSubmit', { prompt: 'Giriş testlerini düzelt' }));
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '');
  const s = store.getState().sessions[0];
  assert.equal(s.agent, 'codex');
  assert.equal(s.prompt, 'Giriş testlerini düzelt');
  const end = await runCmd(commands.END, event('SessionEnd'));
  assert.equal(end.code, 0);
  assert.equal(end.stdout, '');
  assert.equal(store.getState().sessions.length, 0);
});

test('PERMIT command prints the decision JSON byte for byte', { skip }, async (t) => {
  const { store, server, commands } = await setup(t);
  const body = event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push' }, tool_use_id: 'c1' });
  const run = runCmd(commands.PERMIT, body);
  const p = await waitFor(() => store.getState().pending[0]);
  assert.equal(p.agent, 'codex');
  server.decide(p.id, 'allow');
  const res = await run;
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}');

  const run2 = runCmd(commands.PERMIT, body);
  const p2 = await waitFor(() => store.getState().pending[0]);
  server.decide(p2.id, 'deny');
  assert.equal((await run2).stdout,
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied in Vortex"}}}');
});

test('a wrong token (401) gives exit 0 and empty stdout', { skip }, async (t) => {
  const { store, commands } = await setup(t, 'd'.repeat(48));
  const res = await runCmd(commands.PERMIT, event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }));
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
  assert.equal(store.getState().sessions.length, 0);
});

test('with Vortex closed: exit 0, empty stdout, in under 2 s', { skip }, async (t) => {
  const { server, commands } = await setup(t);
  await server.stop();
  for (const cmd of [commands.PERMIT, commands.STATUS, commands.END]) {
    const res = await runCmd(cmd, event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }));
    assert.equal(res.code, 0);
    assert.equal(res.stdout, '');
    assert.ok(res.ms < 2000, `took ${res.ms} ms`);
  }
});
