'use strict';

// limits: the warning engine. Pure: evaluate() takes the usage store's data, the saved alert state
// and the thresholds, and returns the new state plus the alerts to deliver. Each threshold fires
// at most once per limit window (also across restarts, because main saves the state) and re-arms
// when the window resets. Electron-free.

const { windowsOf, isFresh, AGENTS, SAME_WINDOW_MS } = require('./usage');

const DEFAULT_THRESHOLDS = [60, 80, 90];
// Without a reset time, a drop this far below the peak (and below every fired threshold) means
// a new window.
const FALLBACK_DROP = 20;
const MAX_ENTRIES = 32;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// renew: the step ids a renewal reminder entry may have fired.
const RENEW_STEPS = ['d1', 'd2', 'd3', 'h1'];

function emptyState() {
  return { version: 1, windows: {}, renew: {}, celebrated: {} };
}

function goodKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= 80;
}

function normalizeState(data) {
  const out = emptyState();
  if (!isObj(data)) return out;
  if (isObj(data.windows)) {
    for (const [key, entry] of Object.entries(data.windows).slice(0, MAX_ENTRIES)) {
      if (!isObj(entry) || !goodKey(key)) continue;
      const resetsAt = Number.isFinite(entry.resetsAt) ? entry.resetsAt : null;
      const fired = Array.isArray(entry.fired) ? [...new Set(entry.fired.filter((n) => Number.isFinite(n)))].sort((a, b) => a - b) : [];
      const peak = Number.isFinite(entry.peak) ? entry.peak : 0;
      out.windows[key] = { resetsAt, fired, peak };
    }
  }
  // renew: { resetsAt, fired: ['d2', ...] } per window; an entry without a time is useless.
  if (isObj(data.renew)) {
    for (const [key, entry] of Object.entries(data.renew).slice(0, MAX_ENTRIES)) {
      if (!isObj(entry) || !goodKey(key) || !Number.isFinite(entry.resetsAt)) continue;
      const fired = Array.isArray(entry.fired) ? [...new Set(entry.fired.filter((s) => RENEW_STEPS.includes(s)))].sort() : [];
      out.renew[key] = { resetsAt: entry.resetsAt, fired };
    }
  }
  // celebrate: the resetsAt of the last window cheered for, per window.
  if (isObj(data.celebrated)) {
    for (const [key, value] of Object.entries(data.celebrated).slice(0, MAX_ENTRIES)) {
      if (!goodKey(key) || !Number.isFinite(value)) continue;
      out.celebrated[key] = value;
    }
  }
  return out;
}

function validThresholds(list) {
  return Array.isArray(list) && list.length === 3 &&
    list.every((n, i) => Number.isInteger(n) && n >= 5 && n <= 100 && (i === 0 || n > list[i - 1]));
}

function windowKey(agent, w) {
  return `${agent}:${w.kind}:${w.windowMins == null ? 'none' : w.windowMins}`;
}

function sameReset(a, b) {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) <= SAME_WINDOW_MS;
}

// evaluate(usage, state, {thresholds, now}) -> { state, alerts:[{agent, kind, windowMins, level, threshold, usedPct, resetsAt}] }
function evaluate(usage, state, { thresholds = DEFAULT_THRESHOLDS, now = Date.now() } = {}) {
  const list = validThresholds(thresholds) ? thresholds : DEFAULT_THRESHOLDS;
  const next = normalizeState(state);
  const alerts = [];
  const seen = new Set();
  for (const agent of AGENTS) {
    for (const w of windowsOf(usage && usage[agent])) {
      if (!isFresh(w, now)) continue;
      const key = windowKey(agent, w);
      seen.add(key);
      let entry = next.windows[key];
      // 1. A new window (or a reset one): re-arm.
      if (!entry || !sameReset(entry.resetsAt, w.resetsAt) || (entry.resetsAt != null && entry.resetsAt <= now)) {
        entry = { resetsAt: w.resetsAt, fired: [], peak: 0 };
      }
      // 2. Fallback for sources without reset times: a big drop below everything that fired.
      if (w.resetsAt == null && entry.fired.length && w.usedPct <= entry.peak - FALLBACK_DROP &&
          w.usedPct < Math.min(...entry.fired)) {
        entry = { ...entry, fired: [], peak: w.usedPct };
      }
      // 3. Track the peak.
      entry = { ...entry, peak: Math.max(entry.peak, w.usedPct) };
      // 4. The highest crossed threshold that has not fired yet: one alert, and it covers the
      //    lower ones too (50 -> 85 gives one 80 alert, never a 60 one afterwards).
      let hit = -1;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (w.usedPct >= list[i] && !entry.fired.includes(list[i])) {
          hit = i;
          break;
        }
      }
      if (hit !== -1) {
        const fired = new Set(entry.fired);
        for (let i = 0; i <= hit; i += 1) fired.add(list[i]);
        entry = { ...entry, fired: [...fired].sort((a, b) => a - b) };
        alerts.push({
          agent, kind: w.kind, windowMins: w.windowMins, level: hit + 1, threshold: list[hit],
          usedPct: w.usedPct, resetsAt: w.resetsAt
        });
      }
      next.windows[key] = entry;
    }
  }
  // Forget windows that are gone and already reset; keep the file small.
  for (const [key, entry] of Object.entries(next.windows)) {
    if (!seen.has(key) && entry.resetsAt != null && entry.resetsAt <= now) delete next.windows[key];
  }
  const keys = Object.keys(next.windows);
  if (keys.length > MAX_ENTRIES) {
    for (const key of keys.filter((k) => !seen.has(k)).slice(0, keys.length - MAX_ENTRIES)) delete next.windows[key];
  }
  return { state: next, alerts };
}

// Main-side gate: warnings off -> nothing; focus mode -> only the last level gets through.
// renew: a renewal reminder is never urgent, so focus mode skips it (it stays marked as fired).
function shouldDeliver(alert, cfg) {
  const c = isObj(cfg) ? cfg : {};
  if (!alert || c.limitAlerts === false) return false;
  if (alert.kind === 'renew') return c.focusMode !== true;
  if (c.focusMode === true) return alert.level === 3;
  return true;
}

module.exports = { evaluate, emptyState, normalizeState, shouldDeliver, validThresholds, windowKey, DEFAULT_THRESHOLDS, RENEW_STEPS };
