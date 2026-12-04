'use strict';

// quiet hooks (Vortex2): on Linux / macOS the Claude Code hooks are curl commands that stay silent
// (exit 0, no output) when Vortex2 is closed, instead of http hooks that error on every step.

process.env.VORTEX2_REPLY_HOOK = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const installer = require('../src/main/hook-installer');

const TOKEN = 'quiet_' + 'b'.repeat(40);
const skip = !installer.commandHooksOn();

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex2-quiet-'));
  return { dir, file: path.join(dir, 'settings.json') };
}

function runHook(command, input) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

function freePort() {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('install writes command hooks for every event; status sees them up to date', { skip }, () => {
  const { dir, file } = tmpFile();
  try {
    installer.install({ settingsPath: file, port: 47941, token: TOKEN });
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [event, timeout] of installer.EVENTS) {
      const hooks = data.hooks[event].flatMap((g) => g.hooks);
      assert.equal(hooks.length, 1, event);
      assert.equal(hooks[0].type, 'command');
      assert.equal(hooks[0].timeout, timeout);
      assert.equal(hooks[0].command, installer.hookCommand(47941, TOKEN, timeout));
      assert.match(hooks[0].command, /exit 0$/);
    }
    assert.equal(installer.status({ settingsPath: file, port: 47941, token: TOKEN }).upToDate, true);
    assert.equal(installer.status({ settingsPath: file, port: 47942, token: TOKEN }).upToDate, false);
    assert.equal(installer.status({ settingsPath: file, port: 47941, token: 'other_token' }).upToDate, false);
    installer.uninstall({ settingsPath: file });
    assert.equal(fs.existsSync(file), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old http hooks are seen as out of date and replaced, other hooks kept', { skip }, () => {
  const { dir, file } = tmpFile();
  try {
    const hooks = {};
    for (const [event, timeout] of installer.EVENTS) {
      const group = { hooks: [{ type: 'http', url: 'http://127.0.0.1:47941/vortex2-hook', headers: { 'X-Vortex-Token': TOKEN }, timeout }] };
      if (event !== 'UserPromptSubmit' && event !== 'Stop') group.matcher = '';
      hooks[event] = [group];
    }
    hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] });
    fs.writeFileSync(file, JSON.stringify({ model: 'opus', hooks }, null, 2));
    const before = installer.status({ settingsPath: file, port: 47941, token: TOKEN });
    assert.equal(before.installed, true);
    assert.equal(before.upToDate, false);
    installer.install({ settingsPath: file, port: 47941, token: TOKEN });
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(data.model, 'opus');
    const all = Object.values(data.hooks).flat().flatMap((g) => g.hooks);
    assert.equal(all.filter((h) => h.type === 'http').length, 0);
    assert.equal(all.filter((h) => h.command === 'echo mine').length, 1);
    assert.equal(installer.status({ settingsPath: file, port: 47941, token: TOKEN }).upToDate, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a token that is not shell-safe is refused', { skip }, () => {
  assert.throws(() => installer.hookCommand(47941, "x'; rm -rf ~", 5), /token/);
});

test('with Vortex2 closed the hook exits 0 and prints nothing', { skip }, async () => {
  const port = await freePort();
  const res = await runHook(installer.hookCommand(port, TOKEN, 5), '{"hook_event_name":"PreToolUse"}');
  assert.equal(res.code, 0);
  assert.equal(res.out, '');
  assert.equal(res.err, '');
});

test('with Vortex2 open the hook posts the event and prints the answer for Claude Code', { skip }, async () => {
  let seen = null;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen = { url: req.url, token: req.headers['x-vortex-token'], type: req.headers['content-type'], body };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const input = '{"hook_event_name":"PermissionRequest","tool_name":"Bash"}';
    const res = await runHook(installer.hookCommand(port, TOKEN, 130), input);
    assert.equal(res.code, 0);
    assert.match(res.out, /"behavior":"allow"/);
    assert.deepEqual(seen, { url: '/vortex2-hook', token: TOKEN, type: 'application/json', body: input });
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('a rejected token (401) also stays silent', { skip }, async () => {
  const srv = http.createServer((req, res) => { req.resume(); res.writeHead(401); res.end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await runHook(installer.hookCommand(srv.address().port, TOKEN, 5), '{}');
    assert.equal(res.code, 0);
    assert.equal(res.out, '');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
