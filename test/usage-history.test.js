'use strict';
// history: the usage samples behind the pace estimate and the 7-day chart.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createUsageHistory, normalizeHistory, localDateKey, MAX_AGE_MS, MAX_SAMPLES, MAX_SERIES, SAMPLE_EVERY_MS
} = require('../src/main/usage-history');

const MIN = 60 * 1000;
const H = 60 * MIN;
const DAY = 24 * H;
// Local times (never UTC), so the tests mean the same thing in every timezone.
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0, 0).getTime();
const NOW = at(1, 14, 32);

function clock(start) {
  let t = start;
  return { now: () => t, set: (v) => { t = v; }, add: (ms) => { t += ms; } };
}

function tempFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-history-')), 'usage-history.json');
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

function usage({ five = 64, weekly = 31, weeklyReset = NOW + 3 * DAY + 5 * H, codex = 8 } = {}) {
  return {
    claude: {
      agent: 'claude', status: 'ok',
      fiveHour: five == null ? null : { kind: 'fiveHour', usedPct: five, resetsAt: NOW + 2 * H, windowMins: 300 },
      weekly: weekly == null ? null : { kind: 'weekly', usedPct: weekly, resetsAt: weeklyReset, windowMins: 10080 },
      other: [{ kind: 'spend', usedPct: 12, resetsAt: null, windowMins: null }]
    },
    codex: {
      agent: 'codex', status: 'ok', fiveHour: null, weekly: null,
      other: codex == null ? [] : [{ kind: 'days', usedPct: codex, resetsAt: NOW + 21 * DAY, windowMins: 43200 }]
    }
  };
}

test('the first sample of every fresh window is recorded, including one without a reset time', () => {
  const c = clock(NOW);
  const h = createUsageHistory({ now: c.now });
  assert.equal(h.record(usage()), true);
  const all = h.all();
  assert.deepEqual(Object.keys(all).sort(), ['claude:fiveHour:300', 'claude:spend:none', 'claude:weekly:10080', 'codex:days:43200']);
  assert.deepEqual(h.series('claude', 'weekly', 10080), [{ t: NOW, usedPct: 31, resetsAt: NOW + 3 * DAY + 5 * H }]);
  assert.deepEqual(h.series('claude', 'spend', null), [{ t: NOW, usedPct: 12, resetsAt: null }]);
  // Copies: the caller cannot change the store.
  h.series('claude', 'weekly', 10080)[0].usedPct = 99;
  assert.equal(h.series('claude', 'weekly', 10080)[0].usedPct, 31);
});

test('a change below a whole percent is not a new sample; a whole percent is', () => {
  const c = clock(NOW);
  const h = createUsageHistory({ now: c.now });
  h.record(usage({ weekly: 31 }));
  c.add(5 * MIN);
  assert.equal(h.record(usage({ weekly: 31.4 })), false);
  assert.equal(h.series('claude', 'weekly', 10080).length, 1);
  c.add(5 * MIN);
  assert.equal(h.record(usage({ weekly: 32 })), true);
  const s = h.series('claude', 'weekly', 10080);
  assert.equal(s.length, 2);
  assert.deepEqual(s[1], { t: NOW + 10 * MIN, usedPct: 32, resetsAt: NOW + 3 * DAY + 5 * H });
});

test('an hour without a change still adds a sample; a new reset time adds one at once', () => {
  const c = clock(NOW);
  const h = createUsageHistory({ now: c.now });
  h.record(usage());
  c.add(SAMPLE_EVERY_MS - MIN);
  assert.equal(h.record(usage()), false);
  c.add(MIN);
  assert.equal(h.record(usage()), true);
  assert.equal(h.series('claude', 'weekly', 10080).length, 2);
  // The weekly window reset (a later resetsAt) with a lower number: sampled immediately.
  c.add(MIN);
  assert.equal(h.record(usage({ weekly: 2, weeklyReset: NOW + 10 * DAY + 5 * H })), true);
  const s = h.series('claude', 'weekly', 10080);
  assert.equal(s.length, 3);
  assert.equal(s[2].usedPct, 2);
  assert.equal(s[2].resetsAt, NOW + 10 * DAY + 5 * H);
});

test('stale (past) windows are not sampled; the value keeps one decimal', () => {
  const c = clock(NOW);
  const h = createUsageHistory({ now: c.now });
  const u = usage({ weekly: 31.26 });
  u.claude.fiveHour.resetsAt = NOW - 1; // already reset
  u.codex.other[0].resetsAt = NOW; // not fresh either
  assert.equal(h.record(u), true);
  assert.deepEqual(Object.keys(h.all()).sort(), ['claude:spend:none', 'claude:weekly:10080']);
  assert.equal(h.series('claude', 'weekly', 10080)[0].usedPct, 31.3);
});

test('samples older than 14 days are pruned and a series is capped at 800', () => {
  const c = clock(NOW - 20 * DAY);
  const h = createUsageHistory({ now: c.now });
  for (let i = 0; i < 20 * 24; i += 1) {
    h.record(usage({ weekly: 1 + (i % 50), weeklyReset: NOW + 30 * DAY }), c.now());
    c.add(H);
  }
  const s = h.series('claude', 'weekly', 10080);
  assert.ok(s.length <= MAX_SAMPLES, String(s.length));
  assert.ok(s.every((x) => x.t >= c.now() - H - MAX_AGE_MS), 'nothing older than 14 days at the last record');
  assert.ok(s.length >= 14 * 24 - 1, String(s.length));
  // An explicit prune far in the future empties and removes the series.
  h.prune(c.now() + 30 * DAY);
  assert.deepEqual(h.all(), {});
});

test('the 800 cap keeps the newest samples', () => {
  const c = clock(NOW);
  const h = createUsageHistory({ now: c.now });
  for (let i = 0; i < 900; i += 1) {
    h.record(usage({ weekly: i % 100, five: null, codex: null, weeklyReset: NOW + 30 * DAY }), c.now());
    c.add(MIN);
  }
  const s = h.series('claude', 'weekly', 10080);
  assert.equal(s.length, MAX_SAMPLES);
  assert.equal(s[s.length - 1].t, NOW + 899 * MIN);
  assert.equal(s[0].t, NOW + 100 * MIN);
});

test('round trip: version 1 on disk, flush writes, a fresh load equals all()', () => {
  const file = tempFile();
  const c = clock(NOW);
  const ft = fakeTimers();
  let changes = 0;
  const h = createUsageHistory({ file, now: c.now, timers: ft.timers, onChange: () => { changes += 1; } });
  h.record(usage());
  c.add(2 * H);
  h.record(usage({ weekly: 33 }));
  assert.equal(changes, 2);
  assert.equal(fs.existsSync(file), false, 'debounced: nothing written yet');
  h.flush();
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.version, 1);
  assert.deepEqual(data.series, h.all());
  const again = createUsageHistory({ file, now: c.now });
  assert.deepEqual(again.all(), h.all());
  assert.equal(h.lastError, null);
});

test('a damaged or foreign file starts empty; bad samples and long keys are dropped on load', () => {
  const file = tempFile();
  fs.writeFileSync(file, '{ not json', 'utf8');
  assert.deepEqual(createUsageHistory({ file, now: () => NOW }).all(), {});
  fs.writeFileSync(file, JSON.stringify({ version: 1, series: {
    'claude:weekly:10080': [{ t: NOW, usedPct: 'x' }, { t: NOW - 1, usedPct: 5, resetsAt: 'soon' }, { t: NOW - 20 * DAY, usedPct: 1 }, 7],
    ['k'.repeat(81)]: [{ t: NOW, usedPct: 1 }],
    'codex:days:43200': 'nope',
    'claude:spend:none': [{ t: NOW + 1, usedPct: 150 }, { t: NOW, usedPct: -2 }]
  } }), 'utf8');
  const h = createUsageHistory({ file, now: () => NOW });
  assert.deepEqual(h.all(), {
    'claude:weekly:10080': [{ t: NOW - 1, usedPct: 5, resetsAt: null }],
    'claude:spend:none': [{ t: NOW, usedPct: 0, resetsAt: null }, { t: NOW + 1, usedPct: 100, resetsAt: null }]
  });
  assert.deepEqual(normalizeHistory(null), {});
  assert.deepEqual(normalizeHistory({ series: [] }), {});
  // At most 16 series survive a load.
  const many = {};
  for (let i = 0; i < 20; i += 1) many['k' + i] = [{ t: NOW, usedPct: 1 }];
  assert.equal(Object.keys(normalizeHistory({ series: many }, NOW)).length, MAX_SERIES);
});

test('without a file nothing is ever written (smoke mode)', () => {
  const ft = fakeTimers();
  const h = createUsageHistory({ file: null, now: () => NOW, timers: ft.timers });
  assert.equal(h.record(usage()), true);
  h.flush();
  ft.run();
  assert.equal(h.lastError, null);
  assert.equal(h.series('claude', 'weekly', 10080).length, 1);
});

test('localDateKey is re-exported from the daily summary', () => {
  assert.equal(localDateKey(at(4, 0, 30)), '2026-11-04');
  assert.equal(localDateKey, require('../src/main/daily-summary').localDateKey);
});
