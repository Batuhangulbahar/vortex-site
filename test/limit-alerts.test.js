'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluate, emptyState, normalizeState, shouldDeliver, validThresholds, windowKey } = require('../src/main/limit-alerts');
const { emptyUsage, makeWindow } = require('../src/main/usage');
const { readJsonObject, writeJsonAtomic } = require('../src/main/json-store');

const T0 = Date.UTC(2026, 10, 4, 12, 0, 0);
const HOUR = 3600e3;
const RESET = T0 + 3 * HOUR;

function claude5h(pct, resetsAt = RESET) {
  const u = emptyUsage();
  u.claude.fiveHour = makeWindow('fiveHour', pct, resetsAt == null ? null : resetsAt / 1000, 300);
  return u;
}

// Feeds a series of values through the engine and returns the alerts' thresholds.
function run(values, { state = emptyState(), thresholds, now = T0, resetsAt = RESET } = {}) {
  const fired = [];
  let s = state;
  values.forEach((pct, i) => {
    const r = evaluate(claude5h(pct, resetsAt), s, { thresholds, now: now + i * 1000 });
    s = r.state;
    for (const a of r.alerts) fired.push(a.threshold);
  });
  return { fired, state: s };
}

test('each threshold fires once per window, in order, with its level', () => {
  const alerts = [];
  let s = emptyState();
  for (const pct of [10, 59, 60, 61, 75, 80, 85, 89, 90, 99, 100]) {
    const r = evaluate(claude5h(pct), s, { now: T0 });
    s = r.state;
    alerts.push(...r.alerts);
  }
  assert.deepEqual(alerts.map((a) => [a.threshold, a.level, a.usedPct]), [[60, 1, 60], [80, 2, 80], [90, 3, 90]]);
  assert.deepEqual(alerts[0], { agent: 'claude', kind: 'fiveHour', windowMins: 300, level: 1, threshold: 60, usedPct: 60, resetsAt: RESET });
  assert.deepEqual(s.windows['claude:fiveHour:300'], { resetsAt: RESET, fired: [60, 80, 90], peak: 100 });
});

test('a jump fires only the highest crossed level, and never the skipped lower ones later', () => {
  assert.deepEqual(run([50, 85, 70, 86, 89]).fired, [80]);
  assert.deepEqual(run([95]).fired, [90]);
  assert.deepEqual(run([50, 85, 91]).fired, [80, 90]);
});

test('starting up above the thresholds with no stored state fires only the highest', () => {
  const r = evaluate(claude5h(93), emptyState(), { now: T0 });
  assert.deepEqual(r.alerts.map((a) => a.level), [3]);
});

test('a new window (reset) re-arms every threshold', () => {
  const first = run([65, 82]);
  assert.deepEqual(first.fired, [60, 80]);
  // Same window with a slightly jittered reset time: still armed out.
  const jitter = run([83], { state: first.state, resetsAt: RESET + 30 * 1000 });
  assert.deepEqual(jitter.fired, []);
  // The window reset: a new resets_at re-arms.
  const next = run([61], { state: first.state, resetsAt: RESET + 5 * HOUR, now: RESET + 1000 });
  assert.deepEqual(next.fired, [60]);
  assert.deepEqual(next.state.windows['claude:fiveHour:300'].fired, [60]);
});

test('a stored window whose reset has passed re-arms even with an equal reset time', () => {
  const first = run([70], { resetsAt: null });
  assert.deepEqual(first.fired, [60]);
  const state = normalizeState(first.state);
  state.windows['claude:fiveHour:300'].resetsAt = T0 - 1000; // as if saved before a reset
  const again = evaluate(claude5h(70, null), state, { now: T0 });
  assert.deepEqual(again.alerts.map((a) => a.threshold), [60]);
});

test('without reset times, a 20-point drop below the fired thresholds re-arms', () => {
  const r = run([62, 81, 85, 64, 60], { resetsAt: null });
  assert.deepEqual(r.fired, [60, 80], 'a small drop does not re-arm');
  const drop = run([62, 81, 85, 40, 61], { resetsAt: null });
  assert.deepEqual(drop.fired, [60, 80, 60]);
});

test('custom thresholds [50, 75, 85]', () => {
  assert.deepEqual(run([49, 50, 74, 75, 84, 85], { thresholds: [50, 75, 85] }).fired, [50, 75, 85]);
  const levels = [];
  let s = emptyState();
  for (const pct of [55, 80, 88]) {
    const r = evaluate(claude5h(pct), s, { thresholds: [50, 75, 85], now: T0 });
    s = r.state;
    levels.push(...r.alerts.map((a) => a.level));
  }
  assert.deepEqual(levels, [1, 2, 3]);
});

test('bad thresholds fall back to the defaults', () => {
  assert.equal(validThresholds([60, 80, 90]), true);
  assert.equal(validThresholds([80, 60, 90]), false);
  assert.equal(validThresholds([60, 60, 90]), false);
  assert.equal(validThresholds([0, 60, 90]), false);
  assert.equal(validThresholds([60, 80]), false);
  assert.deepEqual(run([61], { thresholds: [99, 2, 'x'] }).fired, [60]);
});

test('changed thresholds keep the fired values; a new, already-crossed value fires next time', () => {
  const first = run([72]);
  assert.deepEqual(first.fired, [60]);
  const r = evaluate(claude5h(72), first.state, { thresholds: [50, 70, 90], now: T0 + 5000 });
  assert.deepEqual(r.alerts.map((a) => [a.threshold, a.level]), [[70, 2]]);
});

test('the state survives a reload from disk, so nothing fires twice across restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-alerts-'));
  try {
    const file = path.join(dir, 'limit-alerts.json');
    const first = run([65, 81]);
    writeJsonAtomic(file, first.state);
    const loaded = normalizeState(readJsonObject(file));
    assert.deepEqual(loaded, first.state);
    assert.deepEqual(run([82, 84], { state: loaded }).fired, []);
    assert.deepEqual(run([90], { state: loaded }).fired, [90]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every agent and window has its own entry; past windows and the other agent stay separate', () => {
  const u = emptyUsage();
  u.claude.fiveHour = makeWindow('fiveHour', 61, RESET / 1000, 300);
  u.claude.weekly = makeWindow('weekly', 82, (T0 + 50 * HOUR) / 1000, 10080);
  u.codex.other = [makeWindow('days', 91, (T0 + 400 * HOUR) / 1000, 43200)];
  u.codex.fiveHour = makeWindow('fiveHour', 99, (T0 - HOUR) / 1000, 300); // reset already: ignored
  const r = evaluate(u, emptyState(), { now: T0 });
  assert.deepEqual(r.alerts.map((a) => `${a.agent}:${a.kind}:${a.threshold}`), ['claude:fiveHour:60', 'claude:weekly:80', 'codex:days:90']);
  assert.deepEqual(Object.keys(r.state.windows).sort(), ['claude:fiveHour:300', 'claude:weekly:10080', 'codex:days:43200']);
  assert.equal(windowKey('claude', { kind: 'spend', windowMins: null }), 'claude:spend:none');
});

test('entries of windows that are gone and already reset are dropped', () => {
  const first = run([65]);
  const r = evaluate(emptyUsage(), first.state, { now: RESET + 1 });
  assert.deepEqual(r.state.windows, {});
  const kept = evaluate(emptyUsage(), first.state, { now: T0 + 1000 });
  assert.ok(kept.state.windows['claude:fiveHour:300'], 'a window that is only missing from this read stays');
});

test('evaluate does not change the state it was given', () => {
  const s = emptyState();
  const r = evaluate(claude5h(70), s, { now: T0 });
  assert.deepEqual(s, emptyState());
  assert.notEqual(r.state, s);
});

test('normalizeState repairs a damaged file', () => {
  assert.deepEqual(normalizeState(null), emptyState());
  assert.deepEqual(normalizeState({ windows: [] }), emptyState());
  const n = normalizeState({ windows: { 'claude:fiveHour:300': { resetsAt: 'x', fired: [90, 'a', 60, 60], peak: null } } });
  assert.deepEqual(n.windows['claude:fiveHour:300'], { resetsAt: null, fired: [60, 90], peak: 0 });
});

test('shouldDeliver: warnings off pass nothing; focus mode passes only the last level', () => {
  const a = (level) => ({ level });
  assert.equal(shouldDeliver(a(1), { limitAlerts: true }), true);
  assert.equal(shouldDeliver(a(3), { limitAlerts: false }), false);
  assert.equal(shouldDeliver(a(1), { limitAlerts: true, focusMode: true }), false);
  assert.equal(shouldDeliver(a(2), { limitAlerts: true, focusMode: true }), false);
  assert.equal(shouldDeliver(a(3), { limitAlerts: true, focusMode: true }), true);
  assert.equal(shouldDeliver(null, {}), false);
});
