'use strict';
// renew: the renewal reminder engine (weekly "N days before", optional 5-hour "1 hour before").
// celebrate: detectRenewals() cheers a renewed window once.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluateRenew, isLimitRenewDays, normalizeRenewDays, CATCH_UP_MS } = require('../src/main/limit-renew');
const { emptyState, normalizeState, shouldDeliver } = require('../src/main/limit-alerts');
const { emptyUsage, makeWindow } = require('../src/main/usage');
const { readJsonObject, writeJsonAtomic } = require('../src/main/json-store');

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 4, 12, 0, 0);
const RESET = T0 + 7 * DAY;

// Claude with a weekly window at `pct` and, optionally, a 5-hour window.
function usage(pct, { resetsAt = RESET, five = null } = {}) {
  const u = emptyUsage();
  u.claude.weekly = makeWindow('weekly', pct, resetsAt / 1000, 10080);
  if (five) u.claude.fiveHour = makeWindow('fiveHour', five.pct, five.resetsAt / 1000, 300);
  return u;
}

function at(now, u, state, opts) {
  return evaluateRenew(u, state, { now, ...(opts || {}) });
}

test('isLimitRenewDays accepts 1..3 unique integers in 1..3 and refuses everything else', () => {
  for (const ok of [[2, 1], [3], [3, 2, 1], [1], [1, 3]]) assert.equal(isLimitRenewDays(ok), true, JSON.stringify(ok));
  for (const bad of [[], [4], [2, 2], [1.5], '2', null, [0], [1, 2, 3, 3], 2]) assert.equal(isLimitRenewDays(bad), false, JSON.stringify(bad));
  assert.deepEqual(normalizeRenewDays([1, 3]), [3, 1]);
  assert.deepEqual(normalizeRenewDays([2, 1]), [2, 1]);
  assert.deepEqual(normalizeRenewDays([4]), [2, 1]);
  assert.deepEqual(normalizeRenewDays(undefined), [2, 1]);
});

test('d2 fires at exactly 2 days left and not before; then d1 at 1 day; nothing repeats', () => {
  const u = usage(62);
  let s = emptyState();
  // Seen from the start of the window: the entry is created long before anything is due.
  let r = at(T0, u, s);
  s = r.state;
  assert.deepEqual(r.alerts, []);
  r = at(RESET - 2 * DAY - MIN, u, s);
  s = r.state;
  assert.deepEqual(r.alerts, []);
  r = at(RESET - 2 * DAY, u, s);
  s = r.state;
  assert.equal(r.alerts.length, 1);
  assert.deepEqual(r.alerts[0], {
    kind: 'renew', agent: 'claude', windowKind: 'weekly', windowMins: 10080, usedPct: 62, resetsAt: RESET, left: 'd2'
  });
  assert.deepEqual(s.renew['claude:weekly:10080'], { resetsAt: RESET, fired: ['d2'] });
  // A minute later: nothing again.
  r = at(RESET - 2 * DAY + MIN, u, s);
  s = r.state;
  assert.deepEqual(r.alerts, []);
  r = at(RESET - DAY - MIN, u, s);
  s = r.state;
  assert.deepEqual(r.alerts, []);
  r = at(RESET - DAY, u, s);
  s = r.state;
  assert.deepEqual(r.alerts.map((a) => a.left), ['d1']);
  assert.deepEqual(s.renew['claude:weekly:10080'].fired, ['d1', 'd2']);
  r = at(RESET - HOUR, u, s);
  assert.deepEqual(r.alerts, []);
  // Past windows never fire.
  r = at(RESET + MIN, u, r.state);
  assert.deepEqual(r.alerts, []);
});

test('a new resetsAt re-arms the steps; the old entry goes once its window is gone and past', () => {
  const u = usage(62);
  let s = at(RESET - 2 * DAY, u, at(T0, u, emptyState()).state).state;
  assert.deepEqual(s.renew['claude:weekly:10080'].fired, ['d2']);
  const next = usage(5, { resetsAt: RESET + 7 * DAY });
  // The new window at its start: nothing due, entry replaced.
  let r = at(RESET + MIN, next, s);
  s = r.state;
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(s.renew['claude:weekly:10080'], { resetsAt: RESET + 7 * DAY, fired: [] });
  r = at(RESET + 7 * DAY - 2 * DAY, next, s);
  assert.deepEqual(r.alerts.map((a) => a.left), ['d2']);
  // An entry whose window is no longer in usage and is past gets pruned.
  const gone = at(RESET + 8 * DAY, emptyUsage(), { ...s, renew: { 'codex:weekly:10080': { resetsAt: RESET, fired: ['d2'] } } });
  assert.deepEqual(gone.state.renew, {});
});

test('catch-up: a long-missed reminder is marked silently on first sight; a slightly late one fires', () => {
  // Vortex starts 30 min before the renewal: both steps are far overdue, nothing fires.
  const late = at(RESET - 30 * MIN, usage(62), emptyState());
  assert.deepEqual(late.alerts, []);
  assert.deepEqual(late.state.renew['claude:weekly:10080'].fired, ['d1', 'd2']);
  // Vortex starts at 1 d 23 h left: d2 is only an hour late, so it fires; d1 is not due yet.
  const slightly = at(RESET - DAY - 23 * HOUR, usage(62), emptyState());
  assert.deepEqual(slightly.alerts.map((a) => a.left), ['d2']);
  assert.deepEqual(slightly.state.renew['claude:weekly:10080'].fired, ['d2']);
  assert.equal(CATCH_UP_MS, 6 * HOUR);
  // Exactly the catch-up limit still fires; one minute more is silent.
  assert.deepEqual(at(RESET - 2 * DAY + CATCH_UP_MS, usage(62), emptyState()).alerts.map((a) => a.left), ['d2']);
  assert.deepEqual(at(RESET - 2 * DAY + CATCH_UP_MS + MIN, usage(62), emptyState()).alerts, []);
});

test('only the nearest due step fires; the larger ones are covered by it', () => {
  // Known entry, then a long sleep: at 1 d left both d2 and d1 are due; only d1 fires.
  const s = at(T0, usage(62), emptyState()).state;
  const r = at(RESET - DAY, usage(62), s);
  assert.deepEqual(r.alerts.map((a) => a.left), ['d1']);
  assert.deepEqual(r.state.renew['claude:weekly:10080'].fired, ['d1', 'd2']);
});

test('days: [3] fires d3 only; the 5-hour h1 fires only with hourAlert', () => {
  let s = at(T0, usage(40), emptyState(), { days: [3] }).state;
  let r = at(RESET - 3 * DAY, usage(40), s, { days: [3] });
  assert.deepEqual(r.alerts.map((a) => a.left), ['d3']);
  s = r.state;
  r = at(RESET - DAY, usage(40), s, { days: [3] });
  assert.deepEqual(r.alerts, []);

  const fiveReset = T0 + 3 * HOUR;
  const u = usage(40, { five: { pct: 70, resetsAt: fiveReset } });
  s = at(T0, u, emptyState()).state;
  assert.equal('claude:fiveHour:300' in s.renew, false);
  assert.deepEqual(at(fiveReset - HOUR, u, s).alerts, []);
  s = at(T0, u, emptyState(), { hourAlert: true }).state;
  assert.deepEqual(s.renew['claude:fiveHour:300'], { resetsAt: fiveReset, fired: [] });
  r = at(fiveReset - HOUR, u, s, { hourAlert: true });
  assert.deepEqual(r.alerts.map((a) => [a.windowKind, a.left, a.usedPct]), [['fiveHour', 'h1', 70]]);
  assert.deepEqual(at(fiveReset - 10 * MIN, u, r.state, { hourAlert: true }).alerts, []);
});

test('a window without a reset time takes part in nothing; the given state is never mutated', () => {
  const u = emptyUsage();
  u.claude.weekly = makeWindow('weekly', 90, null, 10080);
  assert.deepEqual(at(T0, u, emptyState()), { state: emptyState(), alerts: [] });
  const s = { version: 1, windows: {}, renew: { 'claude:weekly:10080': { resetsAt: RESET, fired: [] } }, celebrated: {} };
  const copy = JSON.stringify(s);
  at(RESET - DAY, usage(62), s);
  assert.equal(JSON.stringify(s), copy);
});

test('normalizeState keeps and repairs renew and celebrated; the disk round-trip holds', () => {
  const raw = {
    version: 1,
    windows: { 'claude:fiveHour:300': { resetsAt: RESET, fired: [60], peak: 70 } },
    renew: {
      'claude:weekly:10080': { resetsAt: RESET, fired: ['d2', 'x', 'd2', 'd1'] },
      'bad:no-time': { fired: ['d1'] },
      'codex:weekly:10080': 'nope'
    },
    celebrated: { 'claude:weekly:10080': RESET - 7 * DAY, 'codex:weekly:10080': 'x' }
  };
  const n = normalizeState(raw);
  assert.deepEqual(n.renew, { 'claude:weekly:10080': { resetsAt: RESET, fired: ['d1', 'd2'] } });
  assert.deepEqual(n.celebrated, { 'claude:weekly:10080': RESET - 7 * DAY });
  assert.deepEqual(n.windows, { 'claude:fiveHour:300': { resetsAt: RESET, fired: [60], peak: 70 } });
  assert.deepEqual(normalizeState({ renew: {} }), emptyState());
  // The threshold pass carries the two blocks through untouched.
  const { evaluate } = require('../src/main/limit-alerts');
  const passed = evaluate(usage(10), n, { now: T0 }).state;
  assert.deepEqual(passed.renew, n.renew);
  assert.deepEqual(passed.celebrated, n.celebrated);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-renew-'));
  const file = path.join(dir, 'limit-alerts.json');
  const s = at(RESET - 2 * DAY, usage(62), n).state;
  writeJsonAtomic(file, s);
  const loaded = normalizeState(readJsonObject(file));
  assert.deepEqual(loaded, s);
  assert.deepEqual(loaded.renew['claude:weekly:10080'].fired, ['d1', 'd2']);
});

test('shouldDeliver for a renewal reminder: warnings off -> no, focus mode -> no, else yes', () => {
  const alert = { kind: 'renew', agent: 'claude', windowKind: 'weekly', windowMins: 10080, usedPct: 62, resetsAt: RESET, left: 'd2' };
  assert.equal(shouldDeliver(alert, { limitAlerts: true, focusMode: false }), true);
  assert.equal(shouldDeliver(alert, {}), true);
  assert.equal(shouldDeliver(alert, { limitAlerts: false }), false);
  assert.equal(shouldDeliver(alert, { focusMode: true }), false);
  // Threshold warnings keep their rule (focus mode lets only the last level through).
  assert.equal(shouldDeliver({ level: 3 }, { focusMode: true }), true);
  assert.equal(shouldDeliver({ level: 2 }, { focusMode: true }), false);
});

// ---------- celebrate: detectRenewals ----------
{
const { detectRenewals, windowKey } = require('../src/main/limit-renew');
const { evaluate } = require('../src/main/limit-alerts');
const T0 = Date.UTC(2026, 10, 4, 12, 0, 0);
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const RESET = T0 + 3 * HOUR;
const WEEK_RESET = T0 + 2 * DAY;

function usageWith({ five, fiveReset = RESET, weekly, weeklyReset = WEEK_RESET } = {}) {
  const u = emptyUsage();
  if (five != null) u.claude.fiveHour = makeWindow('fiveHour', five, fiveReset == null ? null : fiveReset / 1000, 300);
  if (weekly != null) u.claude.weekly = makeWindow('weekly', weekly, weeklyReset == null ? null : weeklyReset / 1000, 10080);
  return u;
}

test('a window seen for the first time is never celebrated', () => {
  const r = detectRenewals(null, usageWith({ five: 3 }), emptyState(), T0);
  assert.deepEqual(r.renewed, []);
  assert.deepEqual(r.state.celebrated, {});
  const again = detectRenewals(emptyUsage(), usageWith({ five: 3 }), r.state, T0);
  assert.deepEqual(again.renewed, []);
});

test('a later reset time with less usage celebrates once, and the same reset never again', () => {
  const before = usageWith({ five: 64 });
  const after = usageWith({ five: 3, fiveReset: RESET + 5 * HOUR });
  const r = detectRenewals(before, after, emptyState(), T0 + HOUR);
  assert.deepEqual(r.renewed, [{ agent: 'claude', kind: 'fiveHour', windowMins: 300, usedPct: 3, resetsAt: RESET + 5 * HOUR }]);
  assert.equal(r.state.celebrated['claude:fiveHour:300'], RESET + 5 * HOUR);
  // The next run compares the same numbers: nothing.
  const next = detectRenewals(after, after, r.state, T0 + HOUR + 1000);
  assert.deepEqual(next.renewed, []);
  // Even with the old usage shown again as "previous", the remembered reset blocks a repeat.
  const repeat = detectRenewals(before, after, r.state, T0 + HOUR + 2000);
  assert.deepEqual(repeat.renewed, []);
  assert.equal(repeat.state.celebrated['claude:fiveHour:300'], RESET + 5 * HOUR);
});

test('an old window past its reset with less usage celebrates (the source kept the old time for a while)', () => {
  const before = usageWith({ weekly: 80 });
  const after = usageWith({ weekly: 2, weeklyReset: WEEK_RESET + 7 * DAY });
  const now = WEEK_RESET + 10 * 60 * 1000;
  const r = detectRenewals(before, after, emptyState(), now);
  assert.equal(r.renewed.length, 1);
  assert.equal(r.renewed[0].kind, 'weekly');
  assert.equal(r.renewed[0].usedPct, 2);
  // A reset time within the jitter band (not "later") but a passed old window still counts as
  // renewed, as long as the new window itself is still ahead of the clock.
  const jitter = usageWith({ weekly: 2, weeklyReset: WEEK_RESET + 30 * 1000 });
  const j = detectRenewals(before, jitter, emptyState(), WEEK_RESET + 10 * 1000);
  assert.equal(j.renewed.length, 1);
});

test('a higher percentage with a later reset is a merge artefact, not a renewal', () => {
  const before = usageWith({ five: 40 });
  const after = usageWith({ five: 45, fiveReset: RESET + 5 * HOUR });
  const r = detectRenewals(before, after, emptyState(), T0);
  assert.deepEqual(r.renewed, []);
  assert.deepEqual(r.state.celebrated, {});
  // The same reset time with less usage is a correction, not a renewal either.
  const same = detectRenewals(usageWith({ five: 40 }), usageWith({ five: 30 }), emptyState(), T0);
  assert.deepEqual(same.renewed, []);
  // A window with no reset time takes part in nothing.
  const none = detectRenewals(usageWith({ five: 40, fiveReset: null }), usageWith({ five: 3, fiveReset: null }), emptyState(), T0);
  assert.deepEqual(none.renewed, []);
  // A new window that is already past its own reset is not fresh and is skipped.
  const stale = detectRenewals(usageWith({ five: 40 }), usageWith({ five: 3, fiveReset: T0 - 1 }), emptyState(), T0);
  assert.deepEqual(stale.renewed, []);
});

test('both agents and several windows are judged on their own keys', () => {
  const before = usageWith({ five: 64, weekly: 31 });
  before.codex.other = [makeWindow('days', 50, (T0 + 10 * DAY) / 1000, 43200)];
  const after = usageWith({ five: 3, fiveReset: RESET + 5 * HOUR, weekly: 31 });
  after.codex.other = [makeWindow('days', 1, (T0 + 40 * DAY) / 1000, 43200)];
  const r = detectRenewals(before, after, emptyState(), T0);
  assert.deepEqual(r.renewed.map((x) => windowKey(x.agent, x)), ['claude:fiveHour:300', 'codex:days:43200']);
  assert.deepEqual(Object.keys(r.state.celebrated).sort(), ['claude:fiveHour:300', 'codex:days:43200']);
});

test('the given state is never mutated; entries of windows gone from usage are pruned', () => {
  const state = { version: 1, windows: {}, celebrated: { 'claude:fiveHour:300': RESET, 'codex:days:43200': T0 + DAY } };
  const frozen = JSON.stringify(state);
  const r = detectRenewals(usageWith({ five: 64 }), usageWith({ five: 3, fiveReset: RESET + 5 * HOUR }), state, T0);
  assert.equal(JSON.stringify(state), frozen);
  assert.deepEqual(r.state.celebrated, { 'claude:fiveHour:300': RESET + 5 * HOUR });
  assert.equal(r.state.version, 1);
  assert.deepEqual(r.state.windows, {});
});

test('the threshold engine carries the celebrated block through untouched', () => {
  const state = { version: 1, windows: {}, celebrated: { 'claude:fiveHour:300': RESET } };
  const r = evaluate(usageWith({ five: 65 }), state, { now: T0 });
  assert.deepEqual(r.state.celebrated, { 'claude:fiveHour:300': RESET });
  assert.deepEqual(r.alerts.map((a) => a.threshold), [60]);
});

test('normalizeState repairs the celebrated block and the file round-trips', () => {
  assert.deepEqual(normalizeState({ windows: {}, celebrated: { a: 1, b: 'x', c: null, d: 2.5 } }).celebrated, { a: 1, d: 2.5 });
  assert.deepEqual(normalizeState({ windows: {}, celebrated: [1, 2] }).celebrated, {});
  assert.deepEqual(normalizeState({ celebrated: { a: 1 } }).celebrated, { a: 1 }); // no windows block at all
  assert.deepEqual(emptyState().celebrated, {});

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-renew-'));
  try {
    const file = path.join(dir, 'limit-alerts.json');
    const r = detectRenewals(usageWith({ five: 64 }), usageWith({ five: 3, fiveReset: RESET + 5 * HOUR }), emptyState(), T0);
    writeJsonAtomic(file, r.state);
    const loaded = normalizeState(readJsonObject(file));
    assert.deepEqual(loaded, r.state);
    // After a restart the previous usage is unknown: no cheer, the memory survives.
    const again = detectRenewals(null, usageWith({ five: 3, fiveReset: RESET + 5 * HOUR }), loaded, T0 + 1000);
    assert.deepEqual(again.renewed, []);
    assert.equal(again.state.celebrated['claude:fiveHour:300'], RESET + 5 * HOUR);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
}
