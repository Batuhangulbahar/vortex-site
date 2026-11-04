'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDailySummary, localDateKey, nextLocalMidnight, normalizeDays, MAX_DAYS } = require('../src/main/daily-summary');

const MIN = 60 * 1000;
// Local times (never UTC), so the tests mean the same thing in every timezone.
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0, 0).getTime();

function clock(start) {
  let t = start;
  return { now: () => t, set: (v) => { t = v; }, add: (ms) => { t += ms; } };
}

function tempFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-summary-')), 'daily-summary.json');
}

function fakeTimers() {
  const pending = [];
  return {
    timers: {
      setTimeout: (fn) => { pending.push(fn); return { unref() {} }; },
      clearTimeout: () => { pending.length = 0; }
    },
    run: () => { while (pending.length) pending.shift()(); }
  };
}

test('the day key is the local calendar date, not the UTC one', () => {
  const justAfterMidnight = at(4, 0, 30);
  assert.equal(localDateKey(justAfterMidnight), '2026-11-04');
  assert.equal(localDateKey(at(4, 23, 59)), '2026-11-04');
  assert.equal(localDateKey(at(5, 0, 0)), '2026-11-05');
  const d = new Date(justAfterMidnight);
  if (d.getTimezoneOffset() < 0) {
    // East of UTC (Batu's Istanbul is UTC+3): UTC still says the previous day.
    assert.notEqual(localDateKey(justAfterMidnight), d.toISOString().slice(0, 10));
  }
  assert.equal(nextLocalMidnight(at(4, 15, 50)), at(5, 0, 0));
  assert.equal(nextLocalMidnight(at(30, 23, 59)), new Date(2026, 11, 1).getTime());
});

test('sessions count distinct ids with a prompt that day, per agent; a repeated prompt counts once', () => {
  const c = clock(at(4, 10));
  const s = createDailySummary({ now: c.now });
  s.onEvent('prompt', { id: 'a', agent: 'claude', at: c.now() });
  s.onEvent('prompt', { id: 'a', agent: 'claude', at: c.now() + MIN });
  s.onEvent('prompt', { id: 'b', agent: 'claude', at: c.now() });
  s.onEvent('prompt', { id: 'x', agent: 'codex', at: c.now() });
  s.onEvent('prompt', { id: 'a', agent: 'codex', at: c.now() }); // same id, other agent
  s.onEvent('prompt', { id: '', agent: 'claude' });
  s.onEvent('prompt', null);
  const today = s.today();
  assert.equal(today.claude.sessions, 2);
  assert.equal(today.codex.sessions, 2);
  // The next day the same session counts again.
  c.set(at(5, 9));
  s.onEvent('prompt', { id: 'a', agent: 'claude', at: c.now() });
  assert.equal(s.today().claude.sessions, 1);
  assert.equal(s.days().find((d) => d.date === '2026-11-04').claude.sessions, 2);
});

test('decisions made in Vortex count per agent; anything else is ignored', () => {
  const c = clock(at(4, 10));
  const s = createDailySummary({ now: c.now });
  s.onDecision('claude', 'allow');
  s.onDecision('claude', 'allow');
  s.onDecision('claude', 'deny');
  s.onDecision('codex', 'allow');
  assert.equal(s.onDecision('claude', 'maybe'), false);
  const today = s.today();
  assert.deepEqual([today.claude.allowed, today.claude.denied, today.codex.allowed, today.codex.denied], [2, 1, 1, 0]);
});

test('active time adds up working and waiting intervals, not idle or done', () => {
  const c = clock(at(4, 10));
  const s = createDailySummary({ now: c.now });
  const ev = (to, from, t) => s.onEvent('status', { id: 'a', agent: 'claude', from, to, at: t });
  ev('working', 'idle', at(4, 10, 0));
  ev('waiting', 'working', at(4, 10, 5)); // still active
  ev('working', 'waiting', at(4, 10, 7));
  ev('done', 'working', at(4, 10, 12));
  ev('working', 'done', at(4, 11, 0));
  ev('ended', 'working', at(4, 11, 3));
  s.onEvent('status', { id: 'z', agent: 'codex', from: 'idle', to: 'done', at: at(4, 11) }); // never active
  c.set(at(4, 12));
  assert.equal(s.today().claude.activeMs, 15 * MIN);
  assert.equal(s.today().codex.activeMs, 0);
  assert.equal(s.openCount, 0);
});

test('an interval that crosses local midnight is split between the two days', () => {
  const c = clock(at(4, 23, 30));
  const s = createDailySummary({ now: c.now });
  s.onEvent('status', { id: 'a', agent: 'codex', from: 'idle', to: 'working', at: at(4, 23, 30) });
  c.set(at(5, 0, 45));
  s.onEvent('status', { id: 'a', agent: 'codex', from: 'working', to: 'done', at: at(5, 0, 45) });
  const days = Object.fromEntries(s.days().map((d) => [d.date, d]));
  assert.equal(days['2026-11-04'].codex.activeMs, 30 * MIN);
  assert.equal(days['2026-11-05'].codex.activeMs, 45 * MIN);
  assert.equal(s.today().codex.activeMs, 45 * MIN);
});

test('the tick adds up open intervals, so a long session counts on the current day', () => {
  const c = clock(at(4, 23, 0));
  const changes = [];
  const s = createDailySummary({ now: c.now, onChange: () => changes.push(c.now()) });
  s.onEvent('status', { id: 'a', agent: 'claude', from: 'idle', to: 'working', at: c.now() });
  c.add(20 * MIN);
  // today() already includes the open part without a tick.
  assert.equal(s.today().claude.activeMs, 20 * MIN);
  assert.equal(s.tick(), true);
  assert.equal(s.days()[0].claude.activeMs, 20 * MIN);
  c.set(at(5, 0, 30)); // the session is still working after midnight
  s.tick();
  const days = Object.fromEntries(s.days().map((d) => [d.date, d]));
  assert.equal(days['2026-11-04'].claude.activeMs, 60 * MIN);
  assert.equal(days['2026-11-05'].claude.activeMs, 30 * MIN);
  assert.equal(s.today().claude.activeMs, 30 * MIN);
  assert.equal(s.openCount, 1);
  // Nothing open: the tick changes nothing.
  s.onEvent('status', { id: 'a', agent: 'claude', from: 'working', to: 'idle', at: c.now() });
  assert.equal(s.tick(), false);
  assert.ok(changes.length >= 2);
});

test('at most 7 days are kept; older ones are pruned', () => {
  const c = clock(at(1, 12));
  const s = createDailySummary({ now: c.now });
  for (let d = 1; d <= 10; d += 1) {
    c.set(at(d, 12));
    s.onDecision('claude', 'allow');
  }
  const dates = s.days().map((d) => d.date);
  assert.equal(dates.length, MAX_DAYS);
  assert.equal(dates[0], '2026-11-10');
  assert.equal(dates.at(-1), '2026-11-04');
  // A load also keeps only the newest seven valid days.
  const raw = { days: {} };
  for (let d = 1; d <= 9; d += 1) raw.days[`2026-11-0${d}`] = { claude: { sessions: d } };
  raw.days['not-a-date'] = { claude: { sessions: 1 } };
  const kept = normalizeDays(raw);
  assert.deepEqual(Object.keys(kept).sort(), ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09']);
});

test('persistence round-trip: debounced atomic write, flush, and a fresh load', () => {
  const file = tempFile();
  const c = clock(at(4, 10));
  const ft = fakeTimers();
  const s = createDailySummary({ file, now: c.now, timers: ft.timers });
  s.onEvent('prompt', { id: 'a', agent: 'claude', at: c.now() });
  s.onDecision('claude', 'allow');
  s.onDecision('codex', 'deny');
  s.onEvent('status', { id: 'a', agent: 'claude', from: 'idle', to: 'working', at: c.now() });
  c.add(12 * MIN);
  s.onEvent('status', { id: 'a', agent: 'claude', from: 'working', to: 'done', at: c.now() });
  assert.equal(fs.existsSync(file), false, 'nothing written before the debounce fires');
  ft.run();
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.version, 1);
  assert.deepEqual(disk.days['2026-11-04'], {
    claude: { sessions: 1, allowed: 1, denied: 0, activeMs: 12 * MIN },
    codex: { sessions: 0, allowed: 0, denied: 1, activeMs: 0 }
  });
  s.onDecision('claude', 'deny');
  s.flush();
  const again = createDailySummary({ file, now: c.now });
  assert.equal(again.today().claude.denied, 1);
  assert.equal(again.today().claude.activeMs, 12 * MIN);
  // A damaged file starts empty instead of failing.
  fs.writeFileSync(file, '{ not json');
  assert.deepEqual(createDailySummary({ file, now: c.now }).today().claude, { sessions: 0, allowed: 0, denied: 0, activeMs: 0 });
});

test('bad values on disk are repaired; without a file nothing is ever written', () => {
  const file = tempFile();
  fs.writeFileSync(file, JSON.stringify({ version: 1, days: { '2026-11-04': { claude: { sessions: -3, allowed: 'x', denied: 2.4, activeMs: 1e15 } } } }));
  const s = createDailySummary({ file, now: () => at(4, 9) });
  const today = s.today();
  assert.equal(today.claude.sessions, 0);
  assert.equal(today.claude.allowed, 0);
  assert.equal(today.claude.denied, 2);
  assert.ok(today.claude.activeMs <= 8 * 24 * 60 * MIN);
  assert.deepEqual(today.codex, { sessions: 0, allowed: 0, denied: 0, activeMs: 0 });
  const mem = createDailySummary({ now: () => at(4, 9) });
  mem.onDecision('claude', 'allow');
  mem.flush();
  assert.equal(mem.lastError, null);
});
