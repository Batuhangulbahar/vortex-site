'use strict';

// renew: the renewal reminders. Pure: evaluateRenew() takes the usage store's data, the saved
// alert state (limit-alerts.json, its `renew` block) and the reminder settings, and returns the
// new state plus the reminders to deliver. Each step ("2 days before", "1 day before", "1 hour
// before") fires at most once per limit window, also across restarts, and re-arms when the window
// changes. Electron-free.

const { AGENTS, SAME_WINDOW_MS, isFresh } = require('./usage');
const { normalizeState, windowKey } = require('./limit-alerts');

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const RENEW_DAYS_DEFAULT = [2, 1];
// renew: a reminder missed by more than this (Vortex was closed) is marked silently.
const CATCH_UP_MS = 6 * HOUR_MS;
const MAX_ENTRIES = 32;

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// renew: an array of 1..3 unique integers, each 1..3 (the days before the weekly renewal).
function isLimitRenewDays(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 3 &&
    value.every((n) => Number.isInteger(n) && n >= 1 && n <= 3) &&
    new Set(value).size === value.length;
}

// renew: a sorted (descending) copy, or the default when the value is not valid.
function normalizeRenewDays(value) {
  if (!isLimitRenewDays(value)) return RENEW_DAYS_DEFAULT.slice();
  return value.slice().sort((a, b) => b - a);
}

function stepsFor(w, days) {
  if (w.kind === 'weekly') return days.map((n) => ({ id: 'd' + n, ms: n * DAY_MS }));
  if (w.kind === 'fiveHour') return [{ id: 'h1', ms: HOUR_MS }];
  return [];
}

// evaluateRenew(usage, state, { days, hourAlert, now }) -> { state, alerts }
// alerts: [{ kind: 'renew', agent, windowKind, windowMins, usedPct, resetsAt, left: 'd3'|'d2'|'d1'|'h1' }]
function evaluateRenew(usage, state, { days = RENEW_DAYS_DEFAULT, hourAlert = false, now = Date.now() } = {}) {
  const list = normalizeRenewDays(days);
  const next = normalizeState(state);
  const alerts = [];
  const seen = new Set();
  for (const agent of AGENTS) {
    const au = usage && usage[agent];
    if (!au || typeof au !== 'object') continue;
    const candidates = [au.weekly];
    if (hourAlert === true) candidates.push(au.fiveHour);
    for (const w of candidates) {
      if (!w || typeof w !== 'object' || !finite(w.resetsAt) || !isFresh(w, now)) continue;
      const key = windowKey(agent, w);
      seen.add(key);
      let entry = next.renew[key];
      let created = false;
      // 1. A new window (or one whose reset moved): re-arm every step.
      if (!entry || Math.abs(entry.resetsAt - w.resetsAt) > SAME_WINDOW_MS) {
        entry = { resetsAt: w.resetsAt, fired: [] };
        created = true;
      }
      const left = w.resetsAt - now;
      const fired = new Set(entry.fired);
      // 2. The due and unfired steps, the smallest remaining time first.
      const due = stepsFor(w, list)
        .filter((s) => left <= s.ms && !fired.has(s.id))
        .sort((a, b) => a.ms - b.ms);
      let fire = null;
      for (const s of due) {
        // 3. Catch-up: on first sight, a reminder long overdue is marked without firing.
        if (created && s.ms - left > CATCH_UP_MS) {
          fired.add(s.id);
          continue;
        }
        // 4. Only the nearest step fires; the larger due ones are covered by it.
        if (!fire) fire = s;
        fired.add(s.id);
      }
      entry = { resetsAt: entry.resetsAt, fired: [...fired].sort() };
      if (fire) {
        alerts.push({
          kind: 'renew', agent, windowKind: w.kind, windowMins: w.windowMins == null ? null : w.windowMins,
          usedPct: finite(w.usedPct) ? w.usedPct : 0, resetsAt: w.resetsAt, left: fire.id
        });
      }
      next.renew[key] = entry;
    }
  }
  // 5. Forget windows that are gone and already renewed; keep the file small.
  for (const [key, entry] of Object.entries(next.renew)) {
    if (!seen.has(key) && entry.resetsAt <= now) delete next.renew[key];
  }
  const keys = Object.keys(next.renew);
  if (keys.length > MAX_ENTRIES) {
    for (const key of keys.filter((k) => !seen.has(k)).slice(0, keys.length - MAX_ENTRIES)) delete next.renew[key];
  }
  return { state: next, alerts };
}

module.exports = {
  evaluateRenew, isLimitRenewDays, normalizeRenewDays, RENEW_DAYS_DEFAULT, CATCH_UP_MS, DAY_MS, HOUR_MS
};
