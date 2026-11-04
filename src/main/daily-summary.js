'use strict';

// Today's summary per agent: sessions that got a prompt, permissions answered in Vortex, and the
// time sessions spent working or waiting. Days are LOCAL dates ('YYYY-MM-DD'); a new day is simply
// a new key, and at most 7 days are kept. Electron-free: main feeds it the session store's
// 'prompt' / 'status' events and the hook server's decisions.
//
// createDailySummary({ file, now, onChange, saveDelayMs, timers }) returns
//   onEvent(type, data)        'prompt' {id, agent, at} or 'status' {id, agent, from, to, at}
//   onDecision(agent, behavior) an Allow / Deny given in Vortex
//   tick()                     adds up open intervals (main calls it every minute)
//   today()                    { claude:{sessions, allowed, denied, activeMs}, codex:{...} } incl. open time
//   days()                     every kept day, newest first: [{ date, claude, codex }]
//   flush()                    writes a pending change now (on quit)
//
// userData/daily-summary.json: { version: 1, days: { 'YYYY-MM-DD': { claude: {...}, codex: {...} } } }

const { readJsonObject, createDebouncedSaver } = require('./json-store');

const AGENTS = ['claude', 'codex'];
const MAX_DAYS = 7;
const MAX_SEEN = 200; // session ids remembered per process (memory only)
const ACTIVE = new Set(['working', 'waiting']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// One day can hold at most 24 h of active time per open session; anything far larger is corrupt.
const MAX_COUNT = 1e6;
const MAX_ACTIVE_MS = 8 * 24 * 60 * 60 * 1000;

function pad(n) {
  return String(n).padStart(2, '0');
}

// The local calendar date of a moment, never the UTC one.
function localDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The next local midnight after `ms` (DST-safe: built from the calendar, not by adding 24 h).
function nextLocalMidnight(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

function emptyAgent() {
  return { sessions: 0, allowed: 0, denied: 0, activeMs: 0 };
}

function emptyDay() {
  return { claude: emptyAgent(), codex: emptyAgent() };
}

function agentOf(value) {
  return value === 'codex' ? 'codex' : 'claude';
}

function count(v, max) {
  return Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : 0;
}

function normalizeAgent(a) {
  const src = a && typeof a === 'object' ? a : {};
  return {
    sessions: count(src.sessions, MAX_COUNT),
    allowed: count(src.allowed, MAX_COUNT),
    denied: count(src.denied, MAX_COUNT),
    activeMs: count(src.activeMs, MAX_ACTIVE_MS)
  };
}

// Keeps the newest MAX_DAYS valid days.
function normalizeDays(data) {
  const src = data && typeof data === 'object' && data.days && typeof data.days === 'object' ? data.days : {};
  const out = {};
  for (const date of Object.keys(src).filter((k) => DATE_RE.test(k)).sort().reverse().slice(0, MAX_DAYS)) {
    out[date] = { claude: normalizeAgent(src[date] && src[date].claude), codex: normalizeAgent(src[date] && src[date].codex) };
  }
  return out;
}

function copyDay(day) {
  return { claude: { ...day.claude }, codex: { ...day.codex } };
}

function createDailySummary({ file = null, now = Date.now, onChange = null, saveDelayMs = 5000, timers } = {}) {
  const days = normalizeDays(file ? readJsonObject(file) : null);
  const seen = new Set(); // `${date}|${agent}|${id}`, oldest first
  const open = new Map(); // session id -> { agent, start } while working or waiting
  const saver = createDebouncedSaver({
    file,
    delayMs: saveDelayMs,
    getData: () => ({ version: 1, days: normalizeDays({ days }) }),
    ...(timers ? { timers } : {})
  });

  function changed() {
    saver.schedule();
    if (typeof onChange === 'function') {
      try {
        onChange();
      } catch {
        // observers never break counting
      }
    }
  }

  function prune() {
    const keys = Object.keys(days).sort().reverse();
    for (const date of keys.slice(MAX_DAYS)) delete days[date];
  }

  function dayOf(date) {
    if (!days[date]) {
      days[date] = emptyDay();
      prune();
    }
    return days[date];
  }

  // Adds [start, end) to the agent's active time, split at every local midnight it crosses.
  function addSpan(agent, start, end) {
    let from = start;
    while (from < end) {
      const cut = Math.min(end, nextLocalMidnight(from));
      const date = localDateKey(from);
      const day = dayOf(date);
      if (days[date]) day[agent].activeMs = Math.min(MAX_ACTIVE_MS, day[agent].activeMs + (cut - from));
      from = cut;
    }
  }

  function timeOf(data) {
    const at = data && Number(data.at);
    return Number.isFinite(at) ? at : now();
  }

  function onPrompt(data) {
    const id = data && typeof data.id === 'string' ? data.id : '';
    if (!id) return false;
    const agent = agentOf(data.agent);
    const date = localDateKey(timeOf(data));
    const key = `${date}|${agent}|${id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    while (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
    dayOf(date)[agent].sessions += 1;
    return true;
  }

  function onStatus(data) {
    const id = data && typeof data.id === 'string' ? data.id : '';
    if (!id) return false;
    const at = timeOf(data);
    const active = ACTIVE.has(data.to);
    const current = open.get(id);
    if (active) {
      if (!current) open.set(id, { agent: agentOf(data.agent), start: at });
      return false;
    }
    if (!current) return false;
    open.delete(id);
    if (at > current.start) {
      addSpan(current.agent, current.start, at);
      return true;
    }
    return false;
  }

  function onEvent(type, data) {
    let didChange = false;
    if (type === 'prompt') didChange = onPrompt(data);
    else if (type === 'status') didChange = onStatus(data);
    if (didChange) changed();
    return didChange;
  }

  function onDecision(agent, behavior) {
    if (behavior !== 'allow' && behavior !== 'deny') return false;
    const day = dayOf(localDateKey(now()))[agentOf(agent)];
    if (behavior === 'allow') day.allowed += 1;
    else day.denied += 1;
    changed();
    return true;
  }

  // Moves the open intervals' time into the days so far (a long session counts on the current day).
  function tick() {
    const t = now();
    let any = false;
    for (const entry of open.values()) {
      if (t > entry.start) {
        addSpan(entry.agent, entry.start, t);
        entry.start = t;
        any = true;
      }
    }
    if (any) changed();
    return any;
  }

  // Today's numbers, with the part of each open interval that falls today added on top.
  function today() {
    const t = now();
    const date = localDateKey(t);
    const out = days[date] ? copyDay(days[date]) : emptyDay();
    const dayStart = new Date(t);
    dayStart.setHours(0, 0, 0, 0);
    for (const entry of open.values()) {
      const from = Math.max(entry.start, dayStart.getTime());
      if (t > from) out[entry.agent].activeMs += t - from;
    }
    return out;
  }

  function list() {
    return Object.keys(days).sort().reverse().map((date) => ({ date, ...copyDay(days[date]) }));
  }

  return {
    onEvent,
    onDecision,
    tick,
    today,
    days: list,
    flush: () => saver.flush(),
    get openCount() {
      return open.size;
    },
    get lastError() {
      return saver.lastError;
    }
  };
}

module.exports = { createDailySummary, localDateKey, nextLocalMidnight, normalizeDays, AGENTS, MAX_DAYS };
