'use strict';
// pace: the "at this pace" estimate and the per-day consumption of the 7-day chart.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/shared/pace');

const MIN = 60 * 1000;
const H = 60 * MIN;
const DAY = 24 * H;
// Sunday 1 Nov 2026, 14:32 local time (the smoke clock).
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0, 0).getTime();
const NOW = at(1, 14, 32);

// A weekly window that started `ago` ms before NOW.
function weekly(ago, usedPct = 30) {
  return { kind: 'weekly', usedPct, resetsAt: NOW - ago + 7 * DAY, windowMins: 10080 };
}

function line(w, from, to, steps, startPct, endPct) {
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = from + (to - from) * i / steps;
    out.push({ t, usedPct: startPct + (endPct - startPct) * i / steps, resetsAt: w.resetsAt });
  }
  return out;
}

test('unknown with one sample, with two samples inside the first 6 h, and without a window', () => {
  const w = weekly(3 * DAY);
  assert.equal(P.estimatePace([{ t: NOW, usedPct: 30, resetsAt: w.resetsAt }], w, NOW).verdict, 'unknown');
  const young = weekly(3 * H);
  const two = [{ t: NOW - 2 * H, usedPct: 1, resetsAt: young.resetsAt }, { t: NOW, usedPct: 5, resetsAt: young.resetsAt }];
  const p = P.estimatePace(two, young, NOW);
  assert.equal(p.verdict, 'unknown');
  assert.equal(p.kind, 'weekly');
  assert.equal(p.resetsAt, young.resetsAt);
  assert.equal(p.ratePerDay, null);
  assert.equal(P.estimatePace(two, null, NOW).verdict, 'unknown');
  assert.equal(P.estimatePace(two, { kind: 'spend', usedPct: 3, resetsAt: null, windowMins: null }, NOW).verdict, 'unknown');
  // A window that has already reset says nothing.
  assert.equal(P.estimatePace(two, { ...w, resetsAt: NOW - 1 }, NOW).verdict, 'unknown');
  // Samples of another window are ignored.
  const other = two.map((s) => ({ ...s, resetsAt: w.resetsAt - 7 * DAY }));
  assert.equal(P.estimatePace(other, w, NOW).verdict, 'unknown');
});

test('fits: a steady 10 %/day over 3 days of a 7-day window leaves 30 % to spare', () => {
  const w = weekly(3 * DAY, 30);
  const start = w.resetsAt - 7 * DAY;
  const p = P.estimatePace(line(w, start, NOW, 12, 0, 30), w, NOW);
  assert.equal(p.verdict, 'fits');
  assert.ok(Math.abs(p.ratePerDay - 10) < 1e-6, String(p.ratePerDay));
  assert.equal(p.sparePct, 30);
  assert.equal(p.runsOutAt, null);
  // A pace near the smoke scene: 31 % after 3 d 19 h, 3 d 5 h to go -> about 43 % to spare.
  const smoke = { kind: 'weekly', usedPct: 31, resetsAt: NOW + 3 * DAY + 5 * H, windowMins: 10080 };
  const s = P.estimatePace(line(smoke, smoke.resetsAt - 7 * DAY, NOW, 15, 0, 31), smoke, NOW);
  assert.equal(s.verdict, 'fits');
  assert.equal(s.sparePct, 43);
  // Flat or falling usage always fits with what is left today.
  const flat = [{ t: NOW - DAY, usedPct: 40, resetsAt: w.resetsAt }, { t: NOW, usedPct: 40, resetsAt: w.resetsAt }];
  const f = P.estimatePace(flat, w, NOW);
  assert.equal(f.verdict, 'fits');
  assert.equal(f.sparePct, 60);
  assert.equal(f.ratePerDay, 0);
});

test('runsOut: the projected moment lies inside [now, resetsAt] and lands on the right day', () => {
  // 70 % after 3 d 19 h at 18.5 %/day: 30 % more takes about 1.6 days -> Tuesday morning.
  const w = { kind: 'weekly', usedPct: 70, resetsAt: NOW + 3 * DAY + 5 * H, windowMins: 10080 };
  const p = P.estimatePace(line(w, w.resetsAt - 7 * DAY, NOW, 15, 0, 70), w, NOW);
  assert.equal(p.verdict, 'runsOut');
  assert.equal(p.sparePct, null);
  assert.ok(p.runsOutAt >= NOW && p.runsOutAt <= w.resetsAt);
  const d = new Date(p.runsOutAt);
  assert.equal(d.getDay(), 2, 'Tuesday');
  assert.ok(d.getHours() >= 5 && d.getHours() <= 11, 'morning: ' + d.getHours());
  // Already at 100 %: it runs out now, never in the past.
  const full = { ...w, usedPct: 100 };
  const q = P.estimatePace(line(full, full.resetsAt - 7 * DAY, NOW, 15, 0, 100), full, NOW);
  assert.equal(q.verdict, 'runsOut');
  assert.equal(q.runsOutAt, NOW);
});

test('fallback: two samples 10 min apart in a 3-day-old window use the window average', () => {
  const w = weekly(3 * DAY, 30);
  const S = [{ t: NOW - 10 * MIN, usedPct: 29.6, resetsAt: w.resetsAt }, { t: NOW, usedPct: 30, resetsAt: w.resetsAt }];
  const p = P.estimatePace(S, w, NOW);
  assert.equal(p.verdict, 'fits');
  assert.ok(Math.abs(p.ratePerDay - 10) < 1e-6, String(p.ratePerDay));
  assert.equal(p.sparePct, 30);
  // The same two samples would read 57.6 %/day; the fallback ignores their slope.
  const steep = [{ t: NOW - 10 * MIN, usedPct: 29.6, resetsAt: w.resetsAt }, { t: NOW, usedPct: 70, resetsAt: w.resetsAt }];
  const q = P.estimatePace(steep, { ...w, usedPct: 70 }, NOW);
  assert.ok(Math.abs(q.ratePerDay - 70 / 3) < 1e-6, String(q.ratePerDay));
  assert.equal(q.verdict, 'runsOut');
  assert.ok(Math.abs(q.runsOutAt - (NOW + 30 / (70 / 3) * DAY)) < 1000, String(q.runsOutAt - NOW));
});

test('dailyUsage: seven local days, empty flags, max minus min, the post-reset part of a reset day', () => {
  const oct = (d, h, m = 0) => new Date(2026, 9, d, h, m, 0, 0).getTime();
  const reset = at(1, 9, 0); // the window reset this morning
  const prev = reset - 7 * DAY;
  const next = reset + 7 * DAY;
  const S = [
    // Thursday: 40 -> 46
    { t: oct(29, 8), usedPct: 40, resetsAt: reset }, { t: oct(29, 20), usedPct: 46, resetsAt: reset },
    // Friday: one sample reads 0
    { t: oct(30, 12), usedPct: 50, resetsAt: reset },
    // Saturday: a dip never goes below 0 (max - min, not last - first)
    { t: oct(31, 8), usedPct: 55, resetsAt: reset }, { t: oct(31, 12), usedPct: 53, resetsAt: reset }, { t: oct(31, 22), usedPct: 60, resetsAt: reset },
    // Sunday (today): 60 -> 64 before the reset, then 0 -> 7 after it; only the new window counts
    { t: at(1, 7), usedPct: 62, resetsAt: reset }, { t: at(1, 8, 50), usedPct: 64, resetsAt: reset },
    { t: at(1, 9, 30), usedPct: 0, resetsAt: next }, { t: at(1, 14), usedPct: 7.25, resetsAt: next },
    // Way back: outside the seven days
    { t: oct(20, 8), usedPct: 10, resetsAt: prev }
  ];
  const days = P.dailyUsage(S, NOW);
  assert.equal(days.length, 7);
  assert.deepEqual(days.map((d) => d.day), ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
  assert.deepEqual(days.map((d) => d.empty), [true, true, true, false, false, false, false]);
  assert.deepEqual(days.map((d) => d.pct), [0, 0, 0, 6, 0, 7, 7.3]);
  assert.deepEqual(P.dailyUsage([], NOW).map((d) => d.empty), [true, true, true, true, true, true, true]);
  assert.equal(P.dailyUsage(null, NOW, 3).length, 3);
  // Samples without a reset time still count as one group.
  const none = [{ t: at(1, 10), usedPct: 1, resetsAt: null }, { t: at(1, 12), usedPct: 4, resetsAt: null }];
  assert.equal(P.dailyUsage(none, NOW)[6].pct, 3);
});

test('primarySeriesKind: weekly first, then the first N-day window, then 5-hour', () => {
  const five = { kind: 'fiveHour', usedPct: 10, resetsAt: NOW + H, windowMins: 300 };
  const week = { kind: 'weekly', usedPct: 10, resetsAt: NOW + DAY, windowMins: 10080 };
  const days = { kind: 'days', usedPct: 8, resetsAt: NOW + 21 * DAY, windowMins: 43200 };
  const spend = { kind: 'spend', usedPct: 3, resetsAt: null, windowMins: null };
  assert.equal(P.primarySeriesKind({ fiveHour: five, weekly: week, other: [days] }), 'weekly');
  assert.equal(P.primarySeriesKind({ fiveHour: five, weekly: null, other: [spend, days] }), 'days');
  assert.equal(P.primaryWindow({ fiveHour: five, weekly: null, other: [spend, days] }), days);
  assert.equal(P.primarySeriesKind({ fiveHour: five, weekly: null, other: [spend] }), 'fiveHour');
  assert.equal(P.primarySeriesKind({ fiveHour: null, weekly: null, other: [spend] }), null);
  assert.equal(P.primarySeriesKind(null), null);
  assert.equal(P.primaryWindow({ weekly: { kind: 'weekly', usedPct: 'x' } }), null);
});
