'use strict';

// limits: usage store for both agents. Claude's numbers come from Claude Code's status line (posted
// by the statusline tap), Codex's from `codex app-server` (codex-usage.js). Keeps the last known
// windows with their age, persists them to userData/usage.json, and derives the peak window and
// Lumo's sleep state. Electron-free.

const { EventEmitter } = require('node:events');
const { readJsonObject, createDebouncedSaver } = require('./json-store');

const AGENTS = ['claude', 'codex'];
const STALE_MS = { claude: 10 * 60 * 1000, codex: 30 * 60 * 1000 };
// Two resets_at values this close belong to the same window (sources jitter by a few seconds).
const SAME_WINDOW_MS = 60 * 1000;
// Claude: this many payloads that show API use but carry no rate_limits within NO_LIMITS_SPAN_MS
// mean the account gets no limits in the status line (API key, or not a Pro/Max plan).
const NO_LIMITS_HITS = 3;
const NO_LIMITS_SPAN_MS = 10 * 60 * 1000;
// A heartbeat that only confirms the same numbers is saved / broadcast at most this often.
const CONFIRM_EVERY_MS = 60 * 1000;
const KINDS = ['fiveHour', 'weekly', 'days', 'spend'];
const CLAUDE_STATUSES = ['ok', 'no-data', 'off', 'no-limits'];
const CODEX_STATUSES = ['ok', 'off', 'not-logged-in', 'api-key-auth', 'codex-missing', 'timeout', 'error'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function finite(v) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// Classifies a window by its length, never by its slot (a free Codex plan has only a 30-day one).
function classifyWindow(windowMins) {
  const mins = finite(windowMins);
  if (mins === null) return 'days';
  if (mins >= 240 && mins <= 360) return 'fiveHour';
  if (mins >= 10020 && mins <= 10140) return 'weekly';
  return 'days';
}

// Sources give unix seconds; milliseconds and ISO strings are accepted too.
function toMs(value) {
  if (typeof value === 'string' && value.trim() !== '' && !/^\d+(\.\d+)?$/.test(value.trim())) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  const n = finite(value);
  if (n === null || n <= 0) return null;
  return n > 1e12 ? Math.round(n) : Math.round(n * 1000);
}

function clampPct(v) {
  const n = finite(v);
  if (n === null) return null;
  return Math.min(100, Math.max(0, n));
}

function makeWindow(kind, usedPct, resetsAt, windowMins) {
  const pct = clampPct(usedPct);
  if (pct === null || !KINDS.includes(kind)) return null;
  const mins = finite(windowMins);
  return { kind, usedPct: pct, resetsAt: toMs(resetsAt), windowMins: mins === null ? null : Math.round(mins) };
}

function emptyAgent(agent) {
  return {
    agent,
    source: agent === 'claude' ? 'statusline' : 'app-server',
    status: agent === 'claude' ? 'no-data' : 'off',
    plan: null,
    blocked: false,
    fiveHour: null,
    weekly: null,
    other: [],
    updatedAt: null,
    checkedAt: null
  };
}

function emptyUsage() {
  return { claude: emptyAgent('claude'), codex: emptyAgent('codex') };
}

function cloneWindow(w) {
  return w ? { ...w } : null;
}

function cloneAgent(a) {
  return { ...a, fiveHour: cloneWindow(a.fiveHour), weekly: cloneWindow(a.weekly), other: a.other.map(cloneWindow) };
}

function cloneUsage(u) {
  return { claude: cloneAgent(u.claude), codex: cloneAgent(u.codex) };
}

// A stored window as it was saved; anything malformed is dropped.
function normWindow(w) {
  if (!isObj(w)) return null;
  const out = makeWindow(w.kind, w.usedPct, w.resetsAt, w.windowMins);
  if (out && finite(w.resetsAt) !== null) out.resetsAt = finite(w.resetsAt); // already ms on disk
  return out;
}

function normAgent(agent, src) {
  const base = emptyAgent(agent);
  if (!isObj(src)) return base;
  const statuses = agent === 'claude' ? CLAUDE_STATUSES : CODEX_STATUSES;
  return {
    ...base,
    status: statuses.includes(src.status) ? src.status : base.status,
    plan: typeof src.plan === 'string' && src.plan ? src.plan.slice(0, 40) : null,
    blocked: src.blocked === true,
    fiveHour: normWindow(src.fiveHour),
    weekly: normWindow(src.weekly),
    other: Array.isArray(src.other) ? src.other.map(normWindow).filter(Boolean).slice(0, 8) : [],
    updatedAt: finite(src.updatedAt),
    checkedAt: finite(src.checkedAt)
  };
}

function normalizeUsage(data) {
  const src = isObj(data) ? data : {};
  return { claude: normAgent('claude', src.claude), codex: normAgent('codex', src.codex) };
}

function windowsOf(agentUsage) {
  if (!isObj(agentUsage)) return [];
  return [agentUsage.fiveHour, agentUsage.weekly, ...(Array.isArray(agentUsage.other) ? agentUsage.other : [])].filter(Boolean);
}

// Fresh: still inside its window. A window whose reset time has passed counts as 0 %.
function isFresh(w, now) {
  return Boolean(w) && (w.resetsAt == null || w.resetsAt > now);
}

function effectivePct(w, now) {
  return isFresh(w, now) ? w.usedPct : 0;
}

function isStale(agentUsage, now) {
  if (!isObj(agentUsage) || agentUsage.updatedAt == null) return false;
  return now - agentUsage.updatedAt > (STALE_MS[agentUsage.agent] || STALE_MS.codex);
}

// The highest fresh window across both agents: {agent, window, usedPct} or null.
function peak(usage, now) {
  let best = null;
  for (const agent of AGENTS) {
    for (const w of windowsOf(usage && usage[agent])) {
      if (!isFresh(w, now)) continue;
      if (!best || w.usedPct > best.usedPct) best = { agent, window: { ...w }, usedPct: w.usedPct };
    }
  }
  return best;
}

// limits: Lumo sleeps while any fresh window is at or above sleepAt, or while Codex says its limit
// is reached. It wakes at the latest reset among the windows that put it to sleep.
function sleepState(usage, { sleepAt = 90, now = Date.now() } = {}) {
  const causes = [];
  for (const agent of AGENTS) {
    for (const w of windowsOf(usage && usage[agent])) {
      if (isFresh(w, now) && w.usedPct >= sleepAt) causes.push({ agent, w });
    }
  }
  const codex = usage && usage.codex;
  if (codex && codex.blocked) {
    const all = windowsOf(codex);
    const fresh = all.filter((w) => isFresh(w, now));
    // Blocked with only past windows is old news: the limit has reset since that read.
    if (fresh.length || !all.length) {
      const latest = fresh.slice().sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0] || null;
      if (!causes.some((c) => c.w === latest && latest)) causes.push({ agent: 'codex', w: latest, blocked: true });
    }
  }
  if (!causes.length) return { sleeping: false, wakeAt: null, reason: null };
  const resets = causes.map((c) => c.w && c.w.resetsAt).filter((v) => v != null);
  const top = causes.slice().sort((a, b) => ((b.w ? b.w.usedPct : -1) - (a.w ? a.w.usedPct : -1)))[0];
  return {
    sleeping: true,
    wakeAt: resets.length ? Math.max(...resets) : null,
    reason: {
      agent: top.agent,
      kind: top.w ? top.w.kind : null,
      windowMins: top.w ? top.w.windowMins : null,
      usedPct: top.w ? top.w.usedPct : null,
      blocked: Boolean(top.blocked)
    }
  };
}

function sameWindow(a, b) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.usedPct === b.usedPct && a.resetsAt === b.resetsAt && a.windowMins === b.windowMins;
}

// Claude Code merge rule: idle sessions keep re-sending old snapshots, so "last received" never
// simply wins. Returns the window to keep.
function mergeWindow(stored, incoming, now) {
  if (!incoming) return stored;
  if (incoming.resetsAt != null && incoming.resetsAt <= now) return stored; // already past
  if (!stored) return incoming;
  if (stored.resetsAt != null && stored.resetsAt <= now) return incoming;
  // Without reset times the windows cannot be told apart: the latest reading wins.
  if (stored.resetsAt == null || incoming.resetsAt == null) return incoming;
  const diff = incoming.resetsAt - stored.resetsAt;
  if (diff > SAME_WINDOW_MS) return incoming; // a newer window
  if (Math.abs(diff) <= SAME_WINDOW_MS) {
    return incoming.usedPct > stored.usedPct ? { ...stored, usedPct: incoming.usedPct } : stored;
  }
  return stored; // an older window from an idle session
}

function claudeWindow(src, kind, windowMins) {
  if (!isObj(src)) return null;
  const pct = src.used_percentage !== undefined ? src.used_percentage : src.utilization;
  return makeWindow(kind, pct, src.resets_at, windowMins);
}

// True when the payload shows that an API response happened (only then would rate_limits be sent).
function showsApiUse(payload) {
  const cost = isObj(payload) && isObj(payload.cost) ? payload.cost : null;
  if (!cost) return false;
  return (finite(cost.total_cost_usd) || 0) > 0 || (finite(cost.total_api_duration_ms) || 0) > 0;
}

// Codex: one app-server snapshot -> {plan, blocked, fiveHour, weekly, other}.
function parseCodexLimits(result) {
  const res = isObj(result) ? result : {};
  const byId = isObj(res.rateLimitsByLimitId) ? res.rateLimitsByLimitId : null;
  const snap = (byId && isObj(byId.codex) ? byId.codex : null) || (isObj(res.rateLimits) ? res.rateLimits : {});
  const out = { plan: null, blocked: false, fiveHour: null, weekly: null, other: [] };
  for (const slot of ['primary', 'secondary']) {
    const w = snap[slot];
    if (!isObj(w)) continue;
    const kind = classifyWindow(w.windowDurationMins);
    const win = makeWindow(kind, w.usedPercent, w.resetsAt, w.windowDurationMins);
    if (!win) continue;
    if ((kind === 'fiveHour' || kind === 'weekly') && !out[kind]) out[kind] = win;
    else out.other.push(win);
  }
  const plan = snap.planType !== undefined ? snap.planType : res.planType;
  out.plan = typeof plan === 'string' && plan ? plan.slice(0, 40) : null;
  const reached = snap.rateLimitReachedType !== undefined ? snap.rateLimitReachedType : res.rateLimitReachedType;
  out.blocked = res.ordinaryUsageAllowed === false || snap.ordinaryUsageAllowed === false || reached != null;
  return out;
}

function createUsageStore({ file = null, now = Date.now, saveDelayMs = 2000, timers } = {}) {
  const emitter = new EventEmitter();
  let usage = file ? normalizeUsage(readJsonObject(file)) : emptyUsage();
  let tapInstalled = null; // null = not known yet
  let payloadSeen = false; // a status-line payload arrived in this run
  let noLimitsHits = [];
  let codexEnabled = true;
  let confirmedAt = 0;
  const saver = createDebouncedSaver({
    file,
    delayMs: saveDelayMs,
    timers,
    getData: () => ({ version: 1, ...cloneUsage(usage) })
  });

  function changed() {
    saver.schedule();
    emitter.emit('change', cloneUsage(usage));
  }

  function claudeStatus(t) {
    const c = usage.claude;
    if (tapInstalled === false && !payloadSeen) return 'off';
    const noLimits = noLimitsHits.length > NO_LIMITS_HITS && (c.updatedAt == null || t - c.updatedAt > STALE_MS.claude);
    if (noLimits) return 'no-limits';
    if (c.updatedAt != null) return 'ok';
    if (c.status === 'no-limits') return 'no-limits'; // remembered from an earlier run
    return 'no-data';
  }

  // Returns true when something worth a broadcast changed.
  function ingestClaude(payload, t = now()) {
    if (!isObj(payload)) return false;
    const c = usage.claude;
    payloadSeen = true;
    c.checkedAt = t;
    let dirty = false;
    const rl = payload.rate_limits;
    if (isObj(rl)) {
      const five = mergeWindow(c.fiveHour, claudeWindow(rl.five_hour, 'fiveHour', 300), t);
      const week = mergeWindow(c.weekly, claudeWindow(rl.seven_day, 'weekly', 10080), t);
      const oldSpend = c.other.find((w) => w.kind === 'spend') || null;
      const spend = mergeWindow(oldSpend, claudeWindow(rl.spend_limit, 'spend', null), t);
      if (!sameWindow(five, c.fiveHour) || !sameWindow(week, c.weekly) || !sameWindow(spend, oldSpend)) dirty = true;
      c.fiveHour = five;
      c.weekly = week;
      c.other = [...c.other.filter((w) => w.kind !== 'spend'), ...(spend ? [spend] : [])];
      if (c.updatedAt == null || t - confirmedAt >= CONFIRM_EVERY_MS) dirty = true;
      c.updatedAt = t;
      noLimitsHits = [];
    } else if (showsApiUse(payload)) {
      noLimitsHits = [...noLimitsHits.filter((at) => t - at <= NO_LIMITS_SPAN_MS), t].slice(-20);
    }
    const status = claudeStatus(t);
    if (status !== c.status) {
      c.status = status;
      dirty = true;
    }
    if (dirty) {
      confirmedAt = t;
      changed();
    }
    return dirty;
  }

  // result: {ok:true, plan, blocked, fiveHour, weekly, other} or {ok:false, status}.
  function ingestCodex(result, t = now()) {
    if (!isObj(result) || !codexEnabled) return false;
    const prev = cloneAgent(usage.codex);
    if (result.ok) {
      usage.codex = {
        ...emptyAgent('codex'),
        status: 'ok',
        plan: typeof result.plan === 'string' && result.plan ? result.plan : null,
        blocked: result.blocked === true,
        fiveHour: cloneWindow(result.fiveHour),
        weekly: cloneWindow(result.weekly),
        other: Array.isArray(result.other) ? result.other.filter(Boolean).map(cloneWindow) : [],
        updatedAt: t,
        checkedAt: t
      };
    } else {
      // A failed read keeps the last good numbers (with their age) and records why.
      const status = CODEX_STATUSES.includes(result.status) && result.status !== 'ok' ? result.status : 'error';
      usage.codex = { ...usage.codex, status, checkedAt: t };
    }
    changed();
    return JSON.stringify(prev) !== JSON.stringify(usage.codex);
  }

  function setClaudeTap(installed) {
    tapInstalled = Boolean(installed);
    const status = claudeStatus(now());
    if (status === usage.claude.status) return false;
    usage.claude.status = status;
    changed();
    return true;
  }

  function setCodexEnabled(enabled) {
    codexEnabled = Boolean(enabled);
    if (codexEnabled || usage.codex.status === 'off') return false;
    usage.codex = { ...usage.codex, status: 'off' };
    changed();
    return true;
  }

  return {
    ingestClaude,
    ingestCodex,
    setClaudeTap,
    setCodexEnabled,
    get: () => cloneUsage(usage),
    peak: (t = now()) => peak(usage, t),
    sleepState: (opts = {}) => sleepState(usage, { now: now(), ...opts }),
    isStale: (agent, t = now()) => isStale(usage[agent], t),
    flush: () => saver.flush(),
    // smoke: forget everything (never touches the file)
    clear() {
      saver.cancel();
      usage = emptyUsage();
      payloadSeen = false;
      noLimitsHits = [];
      if (tapInstalled === false) usage.claude.status = 'off';
    },
    on(name, fn) {
      emitter.on(name, fn);
      return this;
    },
    get lastError() {
      return saver.lastError;
    }
  };
}

module.exports = {
  createUsageStore,
  classifyWindow,
  toMs,
  makeWindow,
  mergeWindow,
  parseCodexLimits,
  normalizeUsage,
  emptyUsage,
  windowsOf,
  isFresh,
  effectivePct,
  isStale,
  peak,
  sleepState,
  AGENTS,
  STALE_MS,
  SAME_WINDOW_MS
};
