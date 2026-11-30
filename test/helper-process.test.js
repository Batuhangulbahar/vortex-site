'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createHelper, BACKOFF_MS } = require('../src/main/helper-process');

function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.written = [];
  child.stdin = new Writable({
    write(chunk, enc, cb) { child.written.push(chunk.toString()); cb(); }
  });
  child.killed = false;
  child.kill = () => {
    if (child.killed) return true;
    child.killed = true;
    setImmediate(() => child.emit('exit', null, 'SIGTERM'));
    return true;
  };
  child.crash = (code = 1) => child.emit('exit', code, null);
  return child;
}

function fakeSpawn() {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const child = fakeChild(1000 + calls.length);
    calls.push({ command, args, options, child });
    return child;
  };
  return { calls, spawnImpl };
}

// Manual clock and timers.
function fakeTimers() {
  let t = 0;
  let id = 0;
  const pending = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { id += 1; pending.set(id, { fn, at: t + ms }); return id; },
    clearTimeout: (h) => { pending.delete(h); },
    pendingDelays: () => [...pending.values()].map((p) => p.at - t),
    advance(ms) {
      t += ms;
      for (const [k, p] of [...pending]) {
        if (p.at <= t) { pending.delete(k); p.fn(); }
      }
    }
  };
}

const tick = () => new Promise((r) => setImmediate(r));

test('spawns powershell with the helper script and parent pid', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const h = createHelper({ name: 'media', script: 'C:\\x\\media.ps1', args: ['-IntervalMs', 500], spawnImpl, parentPid: 4242, platform: 'win32' });
  h.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'powershell.exe');
  assert.deepEqual(calls[0].args, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\x\\media.ps1',
    '-Parent', '4242', '-IntervalMs', '500'
  ]);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(h.running, true);
  h.stop();
});

test('parses JSON lines split across chunks and ignores non-JSON lines', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const got = [];
  const h = createHelper({ script: 's.ps1', spawnImpl, onMessage: (m) => got.push(m) });
  h.start();
  const out = calls[0].child.stdout;
  out.write('{"type":"me');
  out.write('dia","n":1}\r\nWARNING: something\n');
  out.write('not json at all\n{broken json\n\n');
  // multibyte character split in the middle of its bytes
  const bytes = Buffer.from('{"title":"Şarkı ğ"}\n', 'utf8');
  const cut = bytes.indexOf(0xc5) + 1;
  out.write(bytes.subarray(0, cut));
  out.write(bytes.subarray(cut));
  out.write('\uFEFF{"type":"bom"}\n');
  out.write('"just a string"\n42\n');
  out.write('{"type":"last-without-newline"}');
  out.end();
  await tick();
  assert.deepEqual(got, [
    { type: 'media', n: 1 },
    { title: 'Şarkı ğ' },
    { type: 'bom' },
    { type: 'last-without-newline' }
  ]);
  h.stop();
});

test('send writes one JSON line to stdin, false when not running', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const h = createHelper({ script: 's.ps1', spawnImpl });
  assert.equal(h.send({ cmd: 'x' }), false);
  h.start();
  assert.equal(h.send({ cmd: 'toggle', id: 'Spotify.exe' }), true);
  assert.deepEqual(calls[0].child.written, ['{"cmd":"toggle","id":"Spotify.exe"}\n']);
  h.stop();
  assert.equal(h.send({ cmd: 'x' }), false);
});

test('keeps only the last 20 stderr lines', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const h = createHelper({ script: 's.ps1', spawnImpl });
  h.start();
  for (let i = 0; i < 30; i += 1) calls[0].child.stderr.write(`err ${i}\n`);
  await tick();
  const tail = h.stderrTail();
  assert.equal(tail.length, 20);
  assert.equal(tail[0], 'err 10');
  assert.equal(tail[19], 'err 29');
  h.stop();
});

test('restarts with backoff 1s, 2s, 5s, 10s, 30s and gives up after 6 crashes in 2 min', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const timers = fakeTimers();
  const statuses = [];
  const h = createHelper({ script: 's.ps1', spawnImpl, timers, onStatus: (s, info) => statuses.push([s, info.delayMs]) });
  h.start();
  const delays = [];
  for (let i = 0; i < 5; i += 1) {
    calls[calls.length - 1].child.crash(1);
    assert.equal(h.running, false);
    assert.equal(h.status, 'restarting');
    const [d] = timers.pendingDelays();
    delays.push(d);
    timers.advance(d);
    assert.equal(calls.length, i + 2);
    assert.equal(h.running, true);
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 10000, 30000]);
  assert.deepEqual(BACKOFF_MS, [1000, 2000, 5000, 10000, 30000]);
  // sixth crash within two minutes: give up
  calls[calls.length - 1].child.crash(1);
  assert.equal(h.status, 'failed');
  assert.equal(timers.pendingDelays().length, 0);
  assert.equal(calls.length, 6);
  assert.equal(statuses[statuses.length - 1][0], 'failed');
});

test('crashes spread over more than 2 min never give up and backoff resets', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const timers = fakeTimers();
  const h = createHelper({ script: 's.ps1', spawnImpl, timers });
  h.start();
  for (let i = 0; i < 10; i += 1) {
    timers.advance(3 * 60 * 1000); // ran for 3 minutes
    calls[calls.length - 1].child.crash(1);
    assert.equal(h.status, 'restarting');
    assert.deepEqual(timers.pendingDelays(), [1000]);
    timers.advance(1000);
  }
  assert.equal(calls.length, 11);
  h.stop();
});

test('spawn errors count as crashes', () => {
  const timers = fakeTimers();
  let n = 0;
  const spawnImpl = () => { n += 1; throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
  const h = createHelper({ script: 's.ps1', spawnImpl, timers });
  h.start();
  for (let i = 0; i < 10 && h.status !== 'failed'; i += 1) timers.advance(timers.pendingDelays()[0]);
  assert.equal(h.status, 'failed');
  assert.equal(n, 6);
});

test('noRestartCodes stop without restarting', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const timers = fakeTimers();
  const statuses = [];
  const h = createHelper({ script: 's.ps1', spawnImpl, timers, noRestartCodes: [2], onStatus: (s, i) => statuses.push([s, i.code]) });
  h.start();
  calls[0].child.crash(2);
  assert.equal(h.status, 'exited');
  assert.deepEqual(statuses[statuses.length - 1], ['exited', 2]);
  assert.equal(timers.pendingDelays().length, 0);
});

test('stop kills the child, cancels a pending restart and never restarts', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const timers = fakeTimers();
  const h = createHelper({ script: 's.ps1', spawnImpl, timers });
  h.start();
  const first = calls[0].child;
  h.stop();
  assert.equal(first.killed, true);
  assert.equal(h.running, false);
  assert.equal(h.status, 'stopped');
  await tick(); // the exit event of the killed child must not schedule a restart
  assert.equal(timers.pendingDelays().length, 0);

  h.start();
  calls[1].child.crash(1);
  assert.equal(timers.pendingDelays().length, 1);
  h.stop();
  assert.equal(timers.pendingDelays().length, 0);
  timers.advance(60000);
  assert.equal(calls.length, 2);
});

test('start is idempotent while running', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const h = createHelper({ script: 's.ps1', spawnImpl });
  h.start();
  h.start();
  assert.equal(calls.length, 1);
  h.stop();
});

test('a throwing onMessage listener does not break parsing', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const got = [];
  const h = createHelper({
    script: 's.ps1',
    spawnImpl,
    onMessage: (m) => { got.push(m.n); if (m.n === 1) throw new Error('listener'); }
  });
  h.start();
  calls[0].child.stdout.write('{"n":1}\n{"n":2}\n');
  await tick();
  assert.deepEqual(got, [1, 2]);
  h.stop();
});

test('packaged builds hand PowerShell the unpacked copy of a helper script', () => {
  const { unpackedPath } = require('../src/main/helper-process');
  const sep = String.fromCharCode(92);
  const win = ['C:', 'Vortex', 'resources', 'app.asar', 'src', 'helpers', 'media.ps1'].join(sep);
  assert.equal(unpackedPath(win), ['C:', 'Vortex', 'resources', 'app.asar.unpacked', 'src', 'helpers', 'media.ps1'].join(sep));
  assert.equal(unpackedPath('/opt/vortex/app.asar/src/helpers/a.ps1'), '/opt/vortex/app.asar.unpacked/src/helpers/a.ps1');
  const dev = ['C:', 'Vortex', 'src', 'helpers', 'media.ps1'].join(sep);
  assert.equal(unpackedPath(dev), dev);
  const already = ['C:', 'r', 'app.asar.unpacked', 'x.ps1'].join(sep);
  assert.equal(unpackedPath(already), already);
});

test('on Linux a .ps1 helper runs its .linux.js twin on this executable as Node', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const h = createHelper({ name: 'media', script: '/opt/Vortex/resources/app.asar/src/helpers/media.ps1', args: ['-IntervalMs', 500], spawnImpl, parentPid: 4242, platform: 'linux' });
  h.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, [
    '/opt/Vortex/resources/app.asar.unpacked/src/helpers/media.linux.js', '--parent', '4242', '-IntervalMs', '500'
  ]);
  assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, '1');
  h.stop();
});
