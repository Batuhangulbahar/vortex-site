'use strict';

// history: samples of the usage limits over time, per agent and window, so the Limits page can
// estimate the pace of the weekly window and draw the last seven days. A sample is taken on every
// visible change (a whole percent, a new reset time) and at least once an hour while the window is
// fresh. Kept for 14 days in userData/usage-history.json. Electron-free: main feeds it the usage
// store's data on every ingest and on the minute tick.
//
// createUsageHistory({ file, now, saveDelayMs, timers, onChange }) returns
//   record(usage, t)                      samples every fresh window of both agents; true when one was added
//   series(agent, kind, windowMins)       the samples of one window, oldest first (copies)
//   all()                                 { '<agent>:<kind>:<mins>': [samples] } (copies)
//   prune(t)                              drops samples older than 14 days and empty series
//   flush()                               writes a pending change now (on quit)
//
// userData/usage-history.json: { version: 1, series: { key: [ { t, usedPct, resetsAt }, … ] } }

const { readJsonObject, createDebouncedSaver } = require('./json-store');
const { windowsOf, isFresh, AGENTS, SAME_WINDOW_MS } = require('./usage');
const { windowKey } = require('./limit-alerts');
const { localDateKey } = require('./daily-summary');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 14 * DAY_MS;
const MAX_SAMPLES = 800;
const MAX_SERIES = 16;
const MAX_KEY = 80;
const SAMPLE_EVERY_MS = 60 * 60 * 1000;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function sameReset(a, b) {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) <= SAME_WINDOW_MS;
}

function normalizeSample(s) {
  if (!isObj(s) || !Number.isFinite(s.t) || !Number.isFinite(s.usedPct)) return null;
  return {
    t: Math.round(s.t),
    usedPct: round1(Math.min(100, Math.max(0, s.usedPct))),
    resetsAt: Number.isFinite(s.resetsAt) ? Math.round(s.resetsAt) : null
  };
}

function pruneList(list, now) {
  const oldest = now - MAX_AGE_MS;
  let out = list.filter((s) => s.t >= oldest);
  if (out.length > MAX_SAMPLES) out = out.slice(out.length - MAX_SAMPLES);
  return out;
}

// A forgiving load: bad keys, samples and anything beyond the caps are dropped.
function normalizeHistory(data, now = Date.now()) {
  const out = {};
  const src = isObj(data) && isObj(data.series) ? data.series : {};
  for (const [key, list] of Object.entries(src)) {
    if (typeof key !== 'string' || !key || key.length > MAX_KEY || !Array.isArray(list)) continue;
    if (Object.keys(out).length >= MAX_SERIES) break;
    const samples = pruneList(list.map(normalizeSample).filter(Boolean).sort((a, b) => a.t - b.t), now);
    if (samples.length) out[key] = samples;
  }
  return out;
}

function createUsageHistory({ file = null, now = Date.now, saveDelayMs = 5000, timers, onChange = null } = {}) {
  const series = normalizeHistory(file ? readJsonObject(file) : null, now());
  const saver = createDebouncedSaver({
    file,
    delayMs: saveDelayMs,
    getData: () => ({ version: 1, series }),
    ...(timers ? { timers } : {})
  });

  function changed() {
    saver.schedule();
    if (typeof onChange === 'function') {
      try {
        onChange();
      } catch {
        // observers never break sampling
      }
    }
  }

  function prune(t = now()) {
    for (const key of Object.keys(series)) {
      const kept = pruneList(series[key], t);
      if (kept.length) series[key] = kept;
      else delete series[key];
    }
  }

  // Worth a new sample: a whole percent moved, the window changed, or an hour went by.
  function shouldSample(list, w, t) {
    if (!list.length) return true;
    const last = list[list.length - 1];
    if (!sameReset(last.resetsAt, w.resetsAt)) return true;
    if (Math.round(last.usedPct) !== Math.round(w.usedPct)) return true;
    return t - last.t >= SAMPLE_EVERY_MS;
  }

  function record(usage, t = now()) {
    let added = false;
    for (const agent of AGENTS) {
      for (const w of windowsOf(usage && usage[agent])) {
        if (!isFresh(w, t) || !Number.isFinite(w.usedPct)) continue;
        const key = windowKey(agent, w);
        const list = series[key] || [];
        if (!series[key] && Object.keys(series).length >= MAX_SERIES) continue;
        if (!shouldSample(list, w, t)) continue;
        list.push({ t: Math.round(t), usedPct: round1(w.usedPct), resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null });
        series[key] = list;
        added = true;
      }
    }
    prune(t);
    if (added) changed();
    return added;
  }

  function get(agent, kind, windowMins) {
    const list = series[windowKey(agent, { kind, windowMins })];
    return list ? list.map((s) => ({ ...s })) : [];
  }

  function all() {
    const out = {};
    for (const [key, list] of Object.entries(series)) out[key] = list.map((s) => ({ ...s }));
    return out;
  }

  return {
    record,
    series: get,
    all,
    prune,
    flush: () => saver.flush(),
    get lastError() {
      return saver.lastError;
    }
  };
}

module.exports = { createUsageHistory, normalizeHistory, localDateKey, MAX_AGE_MS, MAX_SAMPLES, MAX_SERIES, SAMPLE_EVERY_MS };
