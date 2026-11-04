'use strict';
// Codex limits reader and poller with a fake app-server child and fake timers: no Codex process
// is ever started here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { readCodexLimits, createCodexPoller, errorStatus } = require('../src/main/codex-usage');

// A fake `codex app-server`: answers initialize, then account/rateLimits/read with `answer`.
function fakeSpawn(answer, log = []) {
  return (bin, args, opts) => {
    log.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.exitCode = null;
    child.kill = () => {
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
        const reply = (obj) => child.stdout.write(JSON.stringify(obj) + '\n');
        if (msg.method === 'initialize') reply({ id: msg.id, result: { userAgent: 'codex' } });
        else if (msg.method === 'account/rateLimits/read') answer(msg, reply);
      }
    });
    child.stdin.on('finish', () => {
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

const FREE = {
  ordinaryUsageAllowed: true,
  rateLimits: { limitId: 'codex', primary: { usedPercent: 8, windowDurationMins: 43200, resetsAt: 1795807982 }, secondary: null, planType: 'free', rateLimitReachedType: null },
  rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 8, windowDurationMins: 43200, resetsAt: 1795807982 }, secondary: null, planType: 'free', rateLimitReachedType: null } }
};

test('readCodexLimits: sends the read with excludeResetCreditDetails and parses the free plan', async () => {
  const log = [];
  const res = await readCodexLimits({ bin: 'codex.exe', spawnImpl: fakeSpawn((msg, reply) => reply({ id: msg.id, result: FREE }), log) });
  assert.deepEqual(res, {
    ok: true, plan: 'free', blocked: false, fiveHour: null, weekly: null,
    other: [{ kind: 'days', usedPct: 8, resetsAt: 1795807982000, windowMins: 43200 }]
  });
  const sent = log.filter((l) => l.sent).map((l) => l.sent);
  assert.deepEqual(sent.map((m) => m.method), ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.deepEqual(sent[2].params, { excludeResetCreditDetails: true });
  assert.ok(sent.every((m) => !('jsonrpc' in m)));
  assert.deepEqual(log[0].args, ['app-server']);
  assert.equal(log[0].opts.shell, false);
  assert.equal(log[0].opts.windowsHide, true);
});

test('readCodexLimits: the two auth errors map to their own statuses', async () => {
  const err = (message) => fakeSpawn((msg, reply) => reply({ id: msg.id, error: { code: -32600, message } }));
  assert.deepEqual(await readCodexLimits({ bin: 'codex.exe', spawnImpl: err('codex account authentication required to read rate limits') }),
    { ok: false, status: 'not-logged-in' });
  assert.deepEqual(await readCodexLimits({ bin: 'codex.exe', spawnImpl: err('chatgpt authentication required to read rate limits') }),
    { ok: false, status: 'api-key-auth' });
  assert.deepEqual(await readCodexLimits({ bin: 'codex.exe', spawnImpl: fakeSpawn((msg, reply) => reply({ id: msg.id, error: { code: -32603, message: 'boom' } })) }),
    { ok: false, status: 'error' });
  assert.equal(errorStatus({ code: -32601, message: 'authentication required' }), 'error');
});

test('readCodexLimits: a missing codex.exe (ENOENT) and no answer (timeout)', async () => {
  const enoent = () => {
    const e = new Error('spawn codex.exe ENOENT');
    e.code = 'ENOENT';
    throw e;
  };
  assert.deepEqual(await readCodexLimits({ bin: 'codex.exe', spawnImpl: enoent }), { ok: false, status: 'codex-missing' });
  assert.deepEqual(await readCodexLimits({ bin: null }), { ok: false, status: 'codex-missing' });
  const silent = fakeSpawn(() => {});
  const started = Date.now();
  assert.deepEqual(await readCodexLimits({ bin: 'codex.exe', spawnImpl: silent, timeoutMs: 80 }), { ok: false, status: 'timeout' });
  assert.ok(Date.now() - started < 2000);
});

// Fake timers: tick(ms) runs every timer that comes due, in order.
function fakeClock(start = 1_000_000) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    timers: {
      setTimeout(fn, ms) {
        const id = ++seq;
        timers.set(id, { fn, at: now + Math.max(0, ms) });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      }
    },
    async tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
      }
      now = end;
    },
    pending: () => [...timers.values()].map((t) => t.at - now).sort((a, b) => a - b)
  };
}

function poller(clock, results, extra = {}) {
  const reads = [];
  const got = [];
  let i = 0;
  const p = createCodexPoller({
    now: clock.now,
    timers: clock.timers,
    read: () => {
      reads.push(clock.now());
      const r = results[Math.min(i++, results.length - 1)];
      return typeof r === 'function' ? r() : Promise.resolve(r);
    },
    onResult: (r) => got.push(r),
    ...extra
  });
  return { p, reads, got };
}

const OK = { ok: true, plan: 'free', blocked: false, fiveHour: null, weekly: null, other: [] };

test('schedule: first read 20 s after start, then every 10 minutes; stop() ends it', async () => {
  const clock = fakeClock();
  const { p, reads, got } = poller(clock, [OK]);
  p.start();
  await clock.tick(19_999);
  assert.equal(reads.length, 0);
  await clock.tick(1);
  assert.equal(reads.length, 1);
  assert.equal(got.length, 1);
  await clock.tick(10 * 60e3);
  assert.equal(reads.length, 2);
  await clock.tick(20 * 60e3);
  assert.equal(reads.length, 4);
  p.stop();
  await clock.tick(60 * 60e3);
  assert.equal(reads.length, 4);
  assert.deepEqual(clock.pending(), []);
});

test('backoff: an auth problem waits an hour; codex-missing stops until resume()', async () => {
  const clock = fakeClock();
  const auth = poller(clock, [{ ok: false, status: 'not-logged-in' }]);
  auth.p.start();
  await clock.tick(20_000);
  assert.equal(auth.reads.length, 1);
  await clock.tick(59 * 60e3);
  assert.equal(auth.reads.length, 1);
  await clock.tick(60e3);
  assert.equal(auth.reads.length, 2);
  auth.p.stop();

  const clock2 = fakeClock();
  const missing = poller(clock2, [{ ok: false, status: 'codex-missing' }, OK]);
  missing.p.start();
  await clock2.tick(20_000);
  assert.equal(missing.reads.length, 1);
  assert.equal(missing.p.stopped, true);
  await clock2.tick(5 * 60 * 60e3);
  assert.equal(missing.reads.length, 1, 'no reads once Codex is missing');
  assert.equal(await missing.p.refresh(), null, 'refresh does nothing either');
  missing.p.onHookEvent('Stop');
  await clock2.tick(60e3);
  assert.equal(missing.reads.length, 1);
  missing.p.resume(); // Codex connected / installed
  await clock2.tick(0);
  assert.equal(missing.reads.length, 2);
  assert.equal(missing.p.stopped, false);
});

test('single flight: overlapping refreshes share one read', async () => {
  const clock = fakeClock();
  let release;
  const slow = () => new Promise((r) => { release = () => r(OK); });
  const { p, reads } = poller(clock, [slow]);
  p.start();
  const a = p.refresh();
  const b = p.refresh();
  await new Promise((r) => setImmediate(r));
  assert.equal(reads.length, 1);
  assert.equal(p.busy, true);
  release();
  assert.deepEqual(await a, OK);
  assert.deepEqual(await b, OK);
  assert.equal(p.busy, false);
});

test('refresh is throttled to once a minute and does nothing while stopped', async () => {
  const clock = fakeClock();
  const { p, reads } = poller(clock, [OK]);
  assert.equal(await p.refresh(), null, 'not started (codexUsage off)');
  p.start();
  await p.refresh();
  assert.equal(reads.length, 1);
  await clock.tick(30_000);
  assert.equal(await p.refresh(), null);
  assert.equal(reads.length, 1);
  await clock.tick(30_000);
  await p.refresh();
  assert.equal(reads.length, 2);
});

test('hook events: a read 5 s after Stop / SessionEnd, debounced, never inside the 60 s gap', async () => {
  const clock = fakeClock();
  const { p, reads } = poller(clock, [OK]);
  p.start();
  await clock.tick(20_000); // the first scheduled read
  assert.equal(reads.length, 1);
  p.onHookEvent('PreToolUse'); // ignored
  p.onHookEvent('Stop');
  await clock.tick(2_000);
  p.onHookEvent('SessionEnd'); // debounced: the 5 s start again
  await clock.tick(4_999);
  assert.equal(reads.length, 1);
  await clock.tick(1);
  // 7 s after the last read: deferred to the end of the 60 s gap (53 s from now), not dropped.
  assert.equal(reads.length, 1);
  await clock.tick(52_999);
  assert.equal(reads.length, 1);
  await clock.tick(1);
  assert.equal(reads.length, 2);
  assert.equal(reads[1], reads[0] + 60_000);
  // Far from the last read, the hook read happens right after the 5 s.
  await clock.tick(3 * 60e3);
  p.onHookEvent('Stop');
  await clock.tick(5_000);
  assert.equal(reads.length, 3);
  // The regular 10-minute read is counted from that last read.
  const last = reads[2];
  await clock.tick(10 * 60e3);
  assert.equal(reads[3], last + 10 * 60e3);
});

test('a read that throws or a consumer that throws does not break the poller', async () => {
  const clock = fakeClock();
  const { p, reads, got } = poller(clock, [() => Promise.reject(new Error('x')), OK], {
    onResult: () => {
      throw new Error('consumer bug');
    }
  });
  p.start();
  await clock.tick(20_000);
  assert.equal(p.lastStatus, 'error');
  await clock.tick(10 * 60e3);
  assert.equal(reads.length, 2);
  assert.equal(p.lastStatus, 'ok');
  assert.equal(got.length, 0);
});
