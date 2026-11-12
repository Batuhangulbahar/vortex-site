'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createTimer, MAX_MS, PRESETS_DEFAULT, SAFETY_TICK_MS } = require('../src/main/timer.js');

const FILE_NAME = 'timer.json';
const T0 = Date.UTC(2026, 10, 9, 12, 0, 0);
const MIN = 60000;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-timer-test-'));
}

// Manual clock plus timeouts and intervals that only run when the clock is advanced.
function fakeTimers(start = T0) {
  let t = start;
  let seq = 0;
  const pending = new Map();
  const api = {
    now: () => t,
    setTimeout(fn, ms) {
      seq += 1;
      pending.set(seq, { fn, at: t + ms, every: null });
      return seq;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    setInterval(fn, ms) {
      seq += 1;
      pending.set(seq, { fn, at: t + ms, every: ms });
      return seq;
    },
    clearInterval(id) {
      pending.delete(id);
    },
    // Moves the clock without running anything (a sleep: timers stall, the wall clock does not).
    jump(ms) {
      t += ms;
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, e]) => e.at <= target).sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, entry] = due[0];
        t = Math.max(t, entry.at);
        if (entry.every) entry.at += entry.every;
        else pending.delete(id);
        entry.fn();
      }
      t = target;
    },
    get timeouts() {
      return [...pending.values()].filter((e) => !e.every).length;
    },
    get intervals() {
      return [...pending.values()].filter((e) => e.every).length;
    },
    intervalDelays: () => [...pending.values()].filter((e) => e.every).map((e) => e.every),
    timeoutDelays: () => [...pending.values()].filter((e) => !e.every).map((e) => e.at - t)
  };
  return api;
}

function setup(opts = {}) {
  const ft = opts.timers || fakeTimers();
  const changes = [];
  const finishes = [];
  const timer = createTimer({
    dir: opts.dir === undefined ? null : opts.dir,
    now: ft.now,
    timers: ft,
    onChange: () => changes.push(timer ? timer.getState().status : 'init'),
    onFinish: (info) => finishes.push(info)
  });
  return { timer, ft, changes, finishes };
}

test('exports MAX_MS, PRESETS_DEFAULT and SAFETY_TICK_MS', () => {
  assert.equal(MAX_MS, 12 * 3600000 + 59 * 60000);
  assert.deepEqual(PRESETS_DEFAULT, [5, 15, 25, 50]);
  assert.equal(SAFETY_TICK_MS, 30000);
});

test('starts idle with the 25 minute default and the default presets', () => {
  const { timer } = setup();
  assert.deepEqual(timer.getState(), {
    status: 'idle',
    durationMs: 25 * MIN,
    endAt: null,
    remainingMs: 25 * MIN,
    presets: [5, 15, 25, 50],
    finishedAt: null,
    focusRestore: null
  });
  assert.equal(timer.path, null);
});

test('start/pause/resume/reset transitions with a fake clock and fake timers', () => {
  const { timer, ft, changes } = setup();
  assert.equal(timer.start(10 * MIN), true);
  let s = timer.getState();
  assert.equal(s.status, 'running');
  assert.equal(s.durationMs, 10 * MIN);
  assert.equal(s.endAt, T0 + 10 * MIN);
  assert.equal(s.remainingMs, 10 * MIN);
  assert.equal(s.finishedAt, null);
  assert.equal(timer.start(5 * MIN), false, 'no restart while running');

  ft.advance(3 * MIN);
  assert.equal(timer.getState().remainingMs, 7 * MIN);
  assert.equal(timer.pause(), true);
  assert.equal(timer.pause(), false, 'already paused');
  s = timer.getState();
  assert.equal(s.status, 'paused');
  assert.equal(s.remainingMs, 7 * MIN);
  assert.equal(s.endAt, null);

  ft.advance(60 * MIN); // a paused timer does not move
  assert.equal(timer.getState().remainingMs, 7 * MIN);
  assert.equal(timer.resume(), true);
  assert.equal(timer.resume(), false);
  s = timer.getState();
  assert.equal(s.status, 'running');
  assert.equal(s.endAt, ft.now() + 7 * MIN);

  ft.advance(MIN);
  assert.equal(timer.reset(), true);
  s = timer.getState();
  assert.equal(s.status, 'idle');
  assert.equal(s.remainingMs, 10 * MIN, 'the duration stays as the wheel value');
  assert.equal(s.endAt, null);
  assert.equal(ft.timeouts + ft.intervals, 0, 'nothing left armed');
  assert.deepEqual(changes, ['running', 'paused', 'running', 'idle'], 'onChange after every transition');

  // Start is allowed again from paused with a new duration.
  timer.start(6 * MIN);
  timer.pause();
  assert.equal(timer.start(8 * MIN), true);
  assert.equal(timer.getState().durationMs, 8 * MIN);
});

test('remaining while running is live and never negative', () => {
  const { timer, ft } = setup();
  timer.start(2 * MIN);
  ft.advance(30000);
  assert.equal(timer.getState().remainingMs, 90000);
  ft.jump(45000);
  assert.equal(timer.getState().remainingMs, 45000);
  // The clock passes endAt while no timer has fired yet (sleep): still running, clamped to 0.
  ft.jump(2 * MIN);
  const s = timer.getState();
  assert.equal(s.status, 'running');
  assert.equal(s.remainingMs, 0);
});

test('start refuses 4 s, 13 h and non-integers', () => {
  const { timer, changes } = setup();
  for (const bad of [4000, 4999, 13 * 3600000, MAX_MS + 1, 1500000.5, '1500000', NaN, Infinity, -5000, 0, null, undefined, {}]) {
    assert.equal(timer.start(bad), false, `should refuse ${String(bad)}`);
  }
  assert.equal(timer.getState().status, 'idle');
  assert.deepEqual(changes, []);
  assert.equal(timer.start(5000), true);
  timer.reset();
  assert.equal(timer.start(MAX_MS), true);
});

test('finished fires onFinish once and only once', () => {
  const { timer, ft, finishes, changes } = setup();
  timer.start(25 * MIN);
  ft.advance(24 * MIN + 59000);
  assert.equal(finishes.length, 0);
  ft.advance(1000);
  assert.deepEqual(finishes, [{ durationMs: 25 * MIN, late: false }]);
  const s = timer.getState();
  assert.equal(s.status, 'finished');
  assert.equal(s.remainingMs, 0);
  assert.equal(s.endAt, null);
  assert.equal(s.finishedAt, T0 + 25 * MIN);
  // The safety interval would fire again; the timeout has gone: neither finishes twice.
  ft.advance(10 * MIN);
  assert.equal(timer.check(), false);
  assert.equal(finishes.length, 1);
  assert.equal(changes.filter((c) => c === 'finished').length, 1);
});

test('the clock jumps past endAt without the timeout firing: check() finishes once, late per the 60 s rule', () => {
  // 30 s past the end: not late (a normal alarm).
  let { timer, ft, finishes } = setup();
  timer.start(5 * MIN);
  ft.jump(5 * MIN + 30000);
  assert.equal(timer.getState().remainingMs, 0);
  assert.equal(timer.check(), true);
  assert.deepEqual(finishes, [{ durationMs: 5 * MIN, late: false }]);
  assert.equal(timer.getState().finishedAt, T0 + 5 * MIN, 'finishedAt is the planned end, not the check time');
  assert.equal(timer.check(), false, 'a second check is a no-op');
  assert.equal(finishes.length, 1);

  // Exactly 60 s past: still not late; 60.001 s: late.
  ({ timer, ft, finishes } = setup());
  timer.start(5 * MIN);
  ft.jump(5 * MIN + 60000);
  timer.check();
  assert.equal(finishes[0].late, false);

  ({ timer, ft, finishes } = setup());
  timer.start(5 * MIN);
  ft.jump(5 * MIN + 60001);
  assert.equal(timer.check(), true);
  assert.deepEqual(finishes, [{ durationMs: 5 * MIN, late: true }]);
  assert.equal(timer.check(), false);

  // The safety interval does the same after a sleep: the clock moved, then the interval fires.
  ({ timer, ft, finishes } = setup());
  timer.start(5 * MIN);
  ft.jump(20 * MIN);
  ft.advance(SAFETY_TICK_MS);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].late, true);

  // Before the end, check() does nothing.
  ({ timer, ft, finishes } = setup());
  timer.start(5 * MIN);
  ft.jump(4 * MIN);
  assert.equal(timer.check(), false);
  assert.equal(timer.getState().status, 'running');
  assert.equal(timer.check(), false, 'idle/paused/finished too');
  timer.reset();
  assert.equal(timer.check(), false);
});

test('pause() at exactly endAt takes the finished path (no negative remainingMs)', () => {
  const { timer, ft, finishes } = setup();
  timer.start(5 * MIN);
  ft.jump(5 * MIN);
  assert.equal(timer.pause(), true);
  const s = timer.getState();
  assert.equal(s.status, 'finished');
  assert.equal(s.remainingMs, 0);
  assert.deepEqual(finishes, [{ durationMs: 5 * MIN, late: false }]);

  const b = setup();
  b.timer.start(5 * MIN);
  b.ft.jump(5 * MIN + 2 * MIN);
  b.timer.pause();
  assert.equal(b.timer.getState().status, 'finished');
  assert.equal(b.timer.getState().remainingMs, 0);
  assert.equal(b.finishes[0].late, true);
});

test('the safety interval is armed on start and cleared on pause/reset/finish', () => {
  const { timer, ft } = setup();
  assert.equal(ft.intervals, 0);
  timer.start(10 * MIN);
  assert.equal(ft.intervals, 1);
  assert.deepEqual(ft.intervalDelays(), [SAFETY_TICK_MS]);
  assert.equal(ft.timeouts, 1);
  assert.deepEqual(ft.timeoutDelays(), [10 * MIN]);

  timer.pause();
  assert.equal(ft.intervals, 0);
  assert.equal(ft.timeouts, 0);
  timer.resume();
  assert.equal(ft.intervals, 1);
  assert.equal(ft.timeouts, 1);
  timer.reset();
  assert.equal(ft.intervals + ft.timeouts, 0);

  timer.start(MIN);
  ft.advance(MIN);
  assert.equal(timer.getState().status, 'finished');
  assert.equal(ft.intervals + ft.timeouts, 0, 'finish clears both');

  // A new start while one set is armed never leaves a stray pair behind.
  timer.ack();
  timer.start(MIN);
  timer.pause();
  timer.start(2 * MIN);
  assert.equal(ft.intervals, 1);
  assert.equal(ft.timeouts, 1);
});

test('ack returns to idle keeping durationMs', () => {
  const { timer, ft, changes } = setup();
  assert.equal(timer.ack(), false, 'only from finished');
  timer.start(7 * MIN);
  assert.equal(timer.ack(), false);
  ft.advance(7 * MIN);
  assert.equal(timer.getState().status, 'finished');
  assert.equal(timer.ack(), true);
  const s = timer.getState();
  assert.equal(s.status, 'idle');
  assert.equal(s.durationMs, 7 * MIN);
  assert.equal(s.remainingMs, 7 * MIN);
  assert.equal(s.finishedAt, null);
  assert.equal(changes.at(-1), 'idle');
});

test('a wait longer than setTimeout allows is re-armed in slices', () => {
  const dir = tmpDir();
  const ft = fakeTimers();
  const far = ft.now() + 2 ** 31 - 1 + 5000; // the wall clock moved back after the file was written
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    version: 1, status: 'running', durationMs: 25 * MIN, endAt: far, remainingMs: 0, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: null
  }));
  const finishes = [];
  const timer = createTimer({ dir, now: ft.now, timers: ft, onFinish: (i) => finishes.push(i) });
  assert.equal(timer.getState().status, 'running');
  assert.deepEqual(ft.timeoutDelays(), [2 ** 31 - 1]);
  ft.advance(2 ** 31 - 1);
  assert.equal(timer.getState().status, 'running');
  assert.deepEqual(ft.timeoutDelays(), [5000], 're-armed for the rest');
  ft.advance(5000);
  assert.equal(timer.getState().status, 'finished');
  assert.equal(finishes.length, 1);
});

test('persistence round-trip: start, flush, a new instance shows running with the same endAt', () => {
  const dir = tmpDir();
  const ft = fakeTimers();
  const first = createTimer({ dir, now: ft.now, timers: ft });
  assert.equal(first.path, path.join(dir, FILE_NAME));
  first.start(25 * MIN);
  first.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
  assert.deepEqual(saved, {
    version: 1,
    status: 'running',
    durationMs: 25 * MIN,
    endAt: T0 + 25 * MIN,
    remainingMs: 0,
    presets: [5, 15, 25, 50],
    finishedAt: null,
    focusRestore: null
  });

  // "Restart" 3 minutes later: still running, same end, timers re-armed.
  const ft2 = fakeTimers(T0 + 3 * MIN);
  const finishes = [];
  const second = createTimer({ dir, now: ft2.now, timers: ft2, onFinish: (i) => finishes.push(i) });
  const s = second.getState();
  assert.equal(s.status, 'running');
  assert.equal(s.endAt, T0 + 25 * MIN);
  assert.equal(s.remainingMs, 22 * MIN);
  assert.equal(ft2.intervals, 1);
  assert.deepEqual(ft2.timeoutDelays(), [22 * MIN]);
  ft2.advance(22 * MIN);
  assert.deepEqual(finishes, [{ durationMs: 25 * MIN, late: false }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'finished', 'finish flushes');

  // Paused survives too, with its remaining time.
  const ft3 = fakeTimers();
  const third = createTimer({ dir, now: ft3.now, timers: ft3 });
  third.ack();
  third.start(10 * MIN);
  ft3.advance(4 * MIN);
  third.pause();
  const fourth = createTimer({ dir, now: ft3.now, timers: ft3 });
  assert.equal(fourth.getState().status, 'paused');
  assert.equal(fourth.getState().remainingMs, 6 * MIN);
  assert.equal(ft3.intervals + ft3.timeouts, 0, 'a paused load arms nothing');
  fourth.resume();
  assert.equal(fourth.getState().endAt, ft3.now() + 6 * MIN);
  assert.equal(ft3.intervals, 1);
  assert.equal(ft3.timeouts, 1);
});

test('debounced saves: ack and presets write 500 ms later, not at once', () => {
  const dir = tmpDir();
  const ft = fakeTimers();
  const timer = createTimer({ dir, now: ft.now, timers: ft });
  timer.start(MIN);
  ft.advance(MIN);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'finished');
  timer.ack();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'finished', 'not yet');
  ft.advance(499);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'finished');
  ft.advance(1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'idle');
  timer.setPresets([10, 20]);
  timer.flush();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).presets, [10, 20]);
  assert.equal(timer.lastError, null);
});

test('a file with endAt in the past loads as finished and calls onFinish({late:true}) once', () => {
  // Older than 10 minutes: no toast.
  let dir = tmpDir();
  let ft = fakeTimers();
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    version: 1, status: 'running', durationMs: 25 * MIN, endAt: ft.now() - 11 * MIN, remainingMs: 0, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: null
  }));
  let finishes = [];
  let changes = 0;
  let timer = createTimer({ dir, now: ft.now, timers: ft, onFinish: (i) => finishes.push(i), onChange: () => { changes += 1; } });
  let s = timer.getState();
  assert.equal(s.status, 'finished');
  assert.equal(s.finishedAt, ft.now() - 11 * MIN);
  assert.equal(s.remainingMs, 0);
  assert.equal(s.endAt, null);
  assert.deepEqual(finishes, [], 'not during the constructor: main has not subscribed yet');
  assert.equal(ft.intervals, 0, 'no safety interval for a finished timer');
  ft.advance(0);
  assert.deepEqual(finishes, [{ durationMs: 25 * MIN, late: true, toast: false }]);
  assert.equal(changes, 1);
  ft.advance(SAFETY_TICK_MS * 3);
  assert.equal(timer.check(), false);
  assert.equal(finishes.length, 1, 'once');
  ft.advance(500);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).status, 'finished', 'the conversion is saved');

  // Within 10 minutes: toast true. Exactly 10 minutes counts as within.
  dir = tmpDir();
  ft = fakeTimers();
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    version: 1, status: 'running', durationMs: 5 * MIN, endAt: ft.now() - 10 * MIN, remainingMs: 0, presets: [5, 15, 25, 50], finishedAt: null, focusRestore: false
  }));
  finishes = [];
  timer = createTimer({ dir, now: ft.now, timers: ft, onFinish: (i) => finishes.push(i) });
  ft.advance(0);
  assert.deepEqual(finishes, [{ durationMs: 5 * MIN, late: true, toast: true }]);
  assert.equal(timer.getState().focusRestore, false, 'main still gets to restore focus mode');

  // A reset or ack before the tick cancels the deferred report.
  dir = tmpDir();
  ft = fakeTimers();
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    version: 1, status: 'running', durationMs: 5 * MIN, endAt: ft.now() - MIN, remainingMs: 0, presets: [5], finishedAt: null, focusRestore: null
  }));
  finishes = [];
  timer = createTimer({ dir, now: ft.now, timers: ft, onFinish: (i) => finishes.push(i) });
  timer.ack();
  ft.advance(0);
  assert.deepEqual(finishes, []);
  assert.equal(timer.getState().status, 'idle');
});

test('a corrupt or hand-edited timer.json falls back to the defaults and keeps a .corrupt copy', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  fs.writeFileSync(file, '{not json');
  const ft = fakeTimers();
  const timer = createTimer({ dir, now: ft.now, timers: ft });
  assert.equal(timer.getState().status, 'idle');
  assert.equal(timer.getState().durationMs, 25 * MIN);
  assert.ok(fs.existsSync(file + '.corrupt'));
  assert.equal(fs.readFileSync(file + '.corrupt', 'utf8'), '{not json');

  // Garbage fields are cleaned; a running entry without an endAt cannot resume and goes idle.
  fs.writeFileSync(file, JSON.stringify({
    version: 1, status: 'running', durationMs: 'long', endAt: 'soon', remainingMs: -4, presets: [0, 5, 5], finishedAt: 'x', focusRestore: 'yes'
  }));
  const t2 = createTimer({ dir, now: ft.now, timers: ft });
  assert.deepEqual(t2.getState(), {
    status: 'idle',
    durationMs: 25 * MIN,
    endAt: null,
    remainingMs: 25 * MIN,
    presets: [5, 15, 25, 50],
    finishedAt: null,
    focusRestore: null
  });
  assert.equal(ft.intervals + ft.timeouts, 0);

  // A BOM, an unknown status and a finished entry.
  fs.writeFileSync(file, '﻿' + JSON.stringify({ status: 'finished', durationMs: 10 * MIN, finishedAt: 1234, presets: [1, 779] }));
  const t3 = createTimer({ dir, now: ft.now, timers: ft });
  const s = t3.getState();
  assert.equal(s.status, 'finished');
  assert.equal(s.finishedAt, 1234);
  assert.equal(s.remainingMs, 0);
  assert.deepEqual(s.presets, [1, 779]);
  fs.writeFileSync(file, JSON.stringify({ status: 'whatever', durationMs: 10 * MIN }));
  assert.equal(createTimer({ dir, now: ft.now, timers: ft }).getState().status, 'idle');
  fs.writeFileSync(file, JSON.stringify([1, 2, 3]));
  assert.equal(createTimer({ dir, now: ft.now, timers: ft }).getState().status, 'idle');
});

test('dir: null never writes', () => {
  const ft = fakeTimers();
  const timer = createTimer({ dir: null, now: ft.now, timers: ft });
  const realWrite = fs.writeFileSync;
  let writes = 0;
  fs.writeFileSync = (...args) => {
    writes += 1;
    return realWrite(...args);
  };
  timer.start(MIN);
  timer.flush();
  ft.advance(MIN);
  timer.ack();
  ft.advance(1000);
  timer.setFocusRestore(false);
  timer.flush();
  fs.writeFileSync = realWrite;
  assert.equal(timer.path, null);
  assert.equal(timer.lastError, null);
  assert.equal(writes, 0);
  assert.equal(timer.getState().focusRestore, false, 'the state still works in memory');
});

test('focusRestore persists', () => {
  const dir = tmpDir();
  const ft = fakeTimers();
  const changes = [];
  const timer = createTimer({ dir, now: ft.now, timers: ft, onChange: () => changes.push(1) });
  assert.equal(timer.getState().focusRestore, null);
  assert.equal(timer.setFocusRestore('yes'), false);
  assert.equal(timer.setFocusRestore(1), false);
  assert.equal(timer.setFocusRestore(undefined), false);
  assert.equal(changes.length, 0);
  assert.equal(timer.setFocusRestore(false), true);
  assert.equal(changes.length, 1);
  assert.equal(timer.setFocusRestore(false), true, 'same value: no change event');
  assert.equal(changes.length, 1);
  timer.start(5 * MIN);
  timer.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).focusRestore, false);
  assert.equal(createTimer({ dir, now: ft.now, timers: ft }).getState().focusRestore, false);
  assert.equal(timer.setFocusRestore(null), true);
  timer.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8')).focusRestore, null);
  assert.equal(createTimer({ dir, now: ft.now, timers: ft }).getState().focusRestore, null);
  assert.equal(timer.setFocusRestore(true), true);
  assert.equal(timer.getState().focusRestore, true);
});

test('setPresets takes 1–6 unique integers 1..779 and the state hands out copies', () => {
  const { timer, changes } = setup();
  for (const bad of [[], [0], [780], [5, 5], [1, 2, 3, 4, 5, 6, 7], [2.5], ['5'], null, 'x', [5, null]]) {
    assert.equal(timer.setPresets(bad), false, `should refuse ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(timer.getState().presets, [5, 15, 25, 50]);
  assert.equal(changes.length, 0);
  const list = [1, 2, 3, 4, 5, 779];
  assert.equal(timer.setPresets(list), true);
  list.push(9);
  assert.deepEqual(timer.getState().presets, [1, 2, 3, 4, 5, 779], 'the caller cannot mutate the stored list');
  timer.getState().presets.push(42);
  assert.deepEqual(timer.getState().presets, [1, 2, 3, 4, 5, 779]);
  assert.equal(changes.length, 1);
});

test('works with the real clock and timers when nothing is injected', async () => {
  const finishes = [];
  const timer = createTimer({ onFinish: (i) => finishes.push(i) });
  assert.equal(timer.getState().status, 'idle');
  assert.equal(timer.start(5000), true);
  assert.equal(timer.getState().status, 'running');
  assert.ok(timer.getState().remainingMs <= 5000 && timer.getState().remainingMs > 4000);
  assert.equal(timer.pause(), true);
  assert.equal(timer.reset(), true);
  assert.equal(timer.check(), false);
  assert.deepEqual(finishes, []);
});
