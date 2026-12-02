'use strict';
// codex-rpc with a fake app-server child: no Codex process is ever started here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const rpc = require('../src/main/codex-rpc');

// A fake child process. `answer(msg, reply)` is called for every line the client writes.
function fakeSpawn(answer, log = []) {
  return (bin, args, opts) => {
    log.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.exitCode = null;
    child.kill = () => {
      child.killed = true;
      child.exitCode = 1;
      child.stdout.end();
      setImmediate(() => child.emit('close', 1));
    };
    let buf = '';
    child.stdin.on('data', (c) => {
      buf += c;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        log.push({ sent: msg });
        answer(msg, (obj) => child.stdout.write(JSON.stringify(obj) + '\n'));
      }
    });
    child.stdin.on('finish', () => {
      log.push({ stdinClosed: true });
      setImmediate(() => {
        if (child.exitCode !== null) return;
        child.exitCode = 0;
        child.stdout.end();
        child.emit('close', 0);
      });
    });
    return child;
  };
}

const HOOKS_PATH = 'C:\\Users\\me\\.codex\\hooks.json';
const ourHook = (event, trustStatus, extra = {}) => ({
  key: `${HOOKS_PATH}:${event}:0:0`, eventName: event, handlerType: 'command',
  command: '%SystemRoot%\\System32\\curl.exe -sf -A vortex2-codex-hook -K "x" --data-binary @- || exit /b 0',
  async: true, sourcePath: HOOKS_PATH, source: 'user', isManaged: false, trustStatus, ...extra
});

function hooksListAnswer(hooks) {
  return (msg, reply) => {
    if (msg.method === 'initialize') reply({ id: msg.id, result: { userAgent: 'codex' } });
    else if (msg.method === 'hooks/list') {
      reply({ method: 'some/notification', params: {} }); // ignored
      reply({ id: msg.id, result: { data: [{ cwd: 'C:\\', hooks, warnings: [], errors: [] }] } });
    }
  };
}

test('runCodexRpc: initialize, initialized, then the calls, then stdin closes', async () => {
  const log = [];
  const res = await rpc.runCodexRpc([{ method: 'hooks/list', params: {} }],
    { bin: 'C:\\codex.exe', spawnImpl: fakeSpawn(hooksListAnswer([]), log) });
  assert.equal(res.ok, true);
  assert.deepEqual(res.results, [{ result: { data: [{ cwd: 'C:\\', hooks: [], warnings: [], errors: [] }] } }]);
  assert.deepEqual(log[0].args, ['app-server']);
  assert.equal(log[0].opts.windowsHide, true);
  assert.equal(log[0].opts.shell, false);
  assert.deepEqual(log[0].opts.stdio, ['pipe', 'pipe', 'ignore']);
  const sent = log.filter((e) => e.sent).map((e) => e.sent);
  assert.equal(sent[0].method, 'initialize');
  assert.equal(sent[0].params.clientInfo.name, 'vortex');
  assert.deepEqual(sent[0].params.capabilities, { experimentalApi: false, requestAttestation: false });
  assert.ok(!('jsonrpc' in sent[0]));
  assert.deepEqual(sent[1], { method: 'initialized' });
  assert.equal(sent[2].method, 'hooks/list');
  await new Promise((r) => setImmediate(r));
  assert.ok(log.some((e) => e.stdinClosed));
});

test('hooks/list is parsed into the trust of the Vortex hooks', async () => {
  const cases = [
    [[ourHook('stop', 'trusted'), ourHook('permissionRequest', 'trusted')], 'trusted'],
    [[ourHook('stop', 'trusted'), ourHook('permissionRequest', 'untrusted')], 'untrusted'],
    [[ourHook('stop', 'untrusted'), ourHook('permissionRequest', 'modified')], 'modified'],
    [[ourHook('stop', 'trusted', { isManaged: true })], 'managed'],
    [[ourHook('stop', 'trusted', { command: 'guard.exe' })], 'unknown'], // someone else's hook
    [[ourHook('stop', 'trusted', { sourcePath: 'D:\\other\\hooks.json' })], 'unknown'],
    [[], 'unknown']
  ];
  for (const [hooks, want] of cases) {
    const got = await rpc.codexHookTrust({ hooksPath: HOOKS_PATH, bin: 'codex.exe', spawnImpl: fakeSpawn(hooksListAnswer(hooks)) });
    assert.equal(got, want, JSON.stringify(hooks.map((h) => h.trustStatus)));
  }
  // Paths compare case- and slash-insensitively.
  assert.equal(rpc.trustFromHooksList({ data: [{ hooks: [ourHook('stop', 'trusted', { sourcePath: 'c:/users/me/.codex/hooks.json' })] }] },
    { hooksPath: HOOKS_PATH }), 'trusted');
  assert.equal(rpc.trustFromHooksList(null), 'unknown');
});

test('a spawn ENOENT is reported as codex-missing', async () => {
  const enoent = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.exitCode = null;
    child.kill = () => {};
    setImmediate(() => child.emit('error', Object.assign(new Error('spawn codex.exe ENOENT'), { code: 'ENOENT' })));
    return child;
  };
  const res = await rpc.runCodexRpc([{ method: 'hooks/list' }], { bin: 'codex.exe', spawnImpl: enoent });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'codex-missing');
  const thrown = () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
  assert.equal((await rpc.runCodexRpc([], { bin: 'codex.exe', spawnImpl: thrown })).status, 'codex-missing');
  assert.equal(await rpc.codexHookTrust({ bin: null }), 'codex-missing');
});

test('no answer within the time limit is a timeout, and the child is killed', async () => {
  const log = [];
  let child;
  const silent = (bin, args, opts) => {
    child = fakeSpawn(() => {}, log)(bin, args, opts);
    // This child ignores stdin closing: only kill() ends it.
    child.stdin.removeAllListeners('finish');
    return child;
  };
  const started = Date.now();
  const res = await rpc.runCodexRpc([{ method: 'hooks/list' }], { bin: 'codex.exe', spawnImpl: silent, timeoutMs: 80 });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'timeout');
  assert.ok(Date.now() - started < 1000);
  await new Promise((r) => setTimeout(r, 3200));
  assert.equal(child.killed, true);
});

test('an error answer is returned per call, not as a failure', async () => {
  const answer = (msg, reply) => {
    if (msg.method === 'initialize') reply({ id: msg.id, result: {} });
    else reply({ id: msg.id, error: { code: -32600, message: 'authentication required' } });
  };
  const res = await rpc.runCodexRpc([{ method: 'account/rateLimits/read', params: {} }], { bin: 'codex.exe', spawnImpl: fakeSpawn(answer) });
  assert.equal(res.ok, true);
  assert.deepEqual(res.results, [{ error: { code: -32600, message: 'authentication required' } }]);
});

test('an app-server that exits early is an error', async () => {
  const dies = (bin, args, opts) => {
    const child = fakeSpawn(() => {})(bin, args, opts);
    setImmediate(() => {
      child.exitCode = 1;
      child.stdout.end();
      child.emit('close', 1);
    });
    return child;
  };
  const res = await rpc.runCodexRpc([{ method: 'hooks/list' }], { bin: 'codex.exe', spawnImpl: dies, timeoutMs: 2000 });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'error');
});

test('resolveCodexBin: env override, then where, then the default install folder; cached', () => {
  const exists = (p) => ['C:\\env\\codex.exe', 'C:\\where\\codex.exe', 'C:\\L\\Programs\\OpenAI\\Codex\\bin\\codex.exe'].includes(p);
  const where = () => ['C:\\where\\codex', 'C:\\where\\codex.exe'];
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: { VORTEX_CODEX_BIN: 'C:\\env\\codex.exe' }, where, exists, platform: 'win32' }), 'C:\\env\\codex.exe');
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: {}, where, exists, platform: 'win32' }), 'C:\\where\\codex.exe');
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: { LOCALAPPDATA: 'C:\\L' }, where: () => [], exists, platform: 'win32' }),
    'C:\\L\\Programs\\OpenAI\\Codex\\bin\\codex.exe');
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: {}, where: () => [], exists, platform: 'win32' }), null);
  // Cached until refreshed.
  assert.equal(rpc.resolveCodexBin({ env: { VORTEX_CODEX_BIN: 'C:\\env\\codex.exe' }, where, exists, platform: 'win32' }), null);
  rpc.resetBinCache();
});

test('resolveCodexBin on Linux: PATH hits without .exe, then ~/.local/bin', () => {
  const exists = (p) => ['/opt/x/codex', '/home/u/.local/bin/codex'].includes(p);
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: {}, where: () => ['/usr/bin/codex', '/opt/x/codex'], exists, platform: 'linux' }), '/opt/x/codex');
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: { HOME: '/home/u' }, where: () => [], exists, platform: 'linux' }), '/home/u/.local/bin/codex');
  assert.equal(rpc.resolveCodexBin({ refresh: true, env: {}, where: () => [], exists, platform: 'linux' }), null);
  rpc.resetBinCache();
});
