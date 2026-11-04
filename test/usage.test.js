'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const U = require('../src/main/usage');

const T0 = Date.UTC(2026, 10, 4, 12, 0, 0);
const MIN = 60 * 1000;
const sec = (ms) => Math.round(ms / 1000);

function payload({ five, seven, spend, ctx = 40, cost = 1.2, session = 's1' } = {}) {
  const body = {
    session_id: session,
    model: { id: 'claude-opus-5-5', display_name: 'Opus' },
    context_window: { used_percentage: ctx },
    cost: { total_cost_usd: cost, total_duration_ms: 120000, total_api_duration_ms: cost ? 40000 : 0 }
  };
  if (five || seven || spend) {
    body.rate_limits = {};
    if (five) body.rate_limits.five_hour = { used_percentage: five[0], resets_at: sec(five[1]) };
    if (seven) body.rate_limits.seven_day = { used_percentage: seven[0], resets_at: sec(seven[1]) };
    if (spend) body.rate_limits.spend_limit = { used_percentage: spend[0], resets_at: sec(spend[1]) };
  }
  return body;
}

function store(opts = {}) {
  let now = T0;
  const s = U.createUsageStore({ now: () => now, ...opts });
  return { s, at: (t) => { now = t; } };
}

test('classifyWindow uses the window length, never the slot', () => {
  assert.equal(U.classifyWindow(300), 'fiveHour');
  assert.equal(U.classifyWindow(240), 'fiveHour');
  assert.equal(U.classifyWindow(360), 'fiveHour');
  assert.equal(U.classifyWindow(10080), 'weekly');
  assert.equal(U.classifyWindow(10020), 'weekly');
  assert.equal(U.classifyWindow(10140), 'weekly');
  assert.equal(U.classifyWindow(43200), 'days');
  assert.equal(U.classifyWindow(1440), 'days');
  assert.equal(U.classifyWindow(null), 'days');
});

test('toMs reads unix seconds, milliseconds and ISO strings', () => {
  assert.equal(U.toMs(1795807982), 1795807982000);
  assert.equal(U.toMs(1795807982000), 1795807982000);
  assert.equal(U.toMs('1795807982'), 1795807982000);
  assert.equal(U.toMs('2026-11-04T12:00:00Z'), T0);
  assert.equal(U.toMs(null), null);
  assert.equal(U.toMs('soon'), null);
  assert.equal(U.toMs(0), null);
});

test('Claude: a first payload fills both windows, spend goes to other, status ok', () => {
  const { s } = store();
  const changed = s.ingestClaude(payload({ five: [64, T0 + 2 * 3600e3], seven: [31, T0 + 3 * 86400e3], spend: [12, T0 + 20 * 86400e3] }), T0);
  assert.equal(changed, true);
  const c = s.get().claude;
  assert.equal(c.status, 'ok');
  assert.equal(c.source, 'statusline');
  assert.deepEqual(c.fiveHour, { kind: 'fiveHour', usedPct: 64, resetsAt: T0 + 2 * 3600e3, windowMins: 300 });
  assert.deepEqual(c.weekly, { kind: 'weekly', usedPct: 31, resetsAt: T0 + 3 * 86400e3, windowMins: 10080 });
  assert.deepEqual(c.other, [{ kind: 'spend', usedPct: 12, resetsAt: T0 + 20 * 86400e3, windowMins: null }]);
  assert.equal(c.updatedAt, T0);
  assert.equal(c.checkedAt, T0);
});

test('Claude merge: an already-past incoming window is ignored', () => {
  const { s } = store();
  s.ingestClaude(payload({ five: [40, T0 + 3600e3] }), T0);
  s.ingestClaude(payload({ five: [95, T0 - MIN] }), T0 + 1000);
  assert.equal(s.get().claude.fiveHour.usedPct, 40);
});

test('Claude merge: the newest window wins and an idle session cannot bring an old one back', () => {
  const { s } = store();
  const oldReset = T0 + 10 * MIN;
  const newReset = T0 + 5 * 3600e3;
  s.ingestClaude(payload({ five: [88, oldReset] }), T0);
  s.ingestClaude(payload({ five: [3, newReset], session: 'new' }), T0 + 1000);
  assert.deepEqual([s.get().claude.fiveHour.usedPct, s.get().claude.fiveHour.resetsAt], [3, newReset]);
  // The idle session still re-sends its old snapshot.
  s.ingestClaude(payload({ five: [88, oldReset], session: 'idle' }), T0 + 2000);
  assert.deepEqual([s.get().claude.fiveHour.usedPct, s.get().claude.fiveHour.resetsAt], [3, newReset]);
});

test('Claude merge: inside one window the highest value is kept, with 60 s jitter', () => {
  const { s } = store();
  const reset = T0 + 3 * 3600e3;
  s.ingestClaude(payload({ five: [50, reset] }), T0);
  s.ingestClaude(payload({ five: [47, reset + 30 * 1000], session: 'idle' }), T0 + 1000);
  assert.equal(s.get().claude.fiveHour.usedPct, 50);
  s.ingestClaude(payload({ five: [57, reset - 45 * 1000] }), T0 + 2000);
  assert.equal(s.get().claude.fiveHour.usedPct, 57);
  assert.equal(s.get().claude.fiveHour.resetsAt, reset, 'the stored reset stays');
  // More than 60 s later is a new window, even with a lower number.
  s.ingestClaude(payload({ five: [2, reset + 61 * 1000] }), T0 + 3000);
  assert.equal(s.get().claude.fiveHour.usedPct, 2);
});

test('Claude merge: a stored window whose reset passed is replaced', () => {
  const { s } = store();
  s.ingestClaude(payload({ five: [90, T0 + MIN] }), T0);
  const later = T0 + 2 * MIN;
  s.ingestClaude(payload({ five: [1, later + 5 * 3600e3] }), later);
  assert.equal(s.get().claude.fiveHour.usedPct, 1);
});

test('Claude: a payload without rate_limits keeps the stored data', () => {
  const { s } = store();
  s.ingestClaude(payload({ five: [64, T0 + 3600e3] }), T0);
  s.ingestClaude(payload({}), T0 + 5000);
  const c = s.get().claude;
  assert.equal(c.fiveHour.usedPct, 64);
  assert.equal(c.updatedAt, T0);
  assert.equal(c.checkedAt, T0 + 5000);
  assert.equal(c.status, 'ok');
});

test('Claude status: no-data until limits arrive; no-limits after more than 3 API payloads without them', () => {
  const { s } = store();
  assert.equal(s.get().claude.status, 'no-data');
  // Before the first API response (cost 0) nothing counts.
  for (let i = 0; i < 6; i++) s.ingestClaude(payload({ cost: 0, session: 'fresh' }), T0 + i * 1000);
  assert.equal(s.get().claude.status, 'no-data');
  for (let i = 0; i < 3; i++) s.ingestClaude(payload({ cost: 0.5 + i }), T0 + 10000 + i * 1000);
  assert.equal(s.get().claude.status, 'no-data', 'three is not more than three');
  s.ingestClaude(payload({ cost: 4 }), T0 + 20000);
  assert.equal(s.get().claude.status, 'no-limits');
  // Limits showing up again switch it back.
  s.ingestClaude(payload({ five: [5, T0 + 3600e3] }), T0 + 30000);
  assert.equal(s.get().claude.status, 'ok');
});

test('Claude status: hits spread over more than 10 minutes do not add up', () => {
  const { s } = store();
  for (let i = 0; i < 6; i++) s.ingestClaude(payload({ cost: 1 + i }), T0 + i * 4 * MIN);
  assert.equal(s.get().claude.status, 'no-data');
});

test('Claude status: off while the tap is not installed and nothing arrived', () => {
  const { s } = store();
  assert.equal(s.setClaudeTap(false), true);
  assert.equal(s.get().claude.status, 'off');
  s.setClaudeTap(true);
  assert.equal(s.get().claude.status, 'no-data');
  s.setClaudeTap(false);
  s.ingestClaude(payload({ five: [10, T0 + 3600e3] }), T0);
  assert.equal(s.get().claude.status, 'ok', 'data that arrives proves a tap is running');
});

test('the 3 s heartbeat only counts as a change once a minute when nothing moved', () => {
  const { s } = store();
  const p = payload({ five: [20, T0 + 3600e3] });
  assert.equal(s.ingestClaude(p, T0), true);
  assert.equal(s.ingestClaude(p, T0 + 3000), false);
  assert.equal(s.ingestClaude(p, T0 + 30000), false);
  assert.equal(s.ingestClaude(p, T0 + 61000), true);
  assert.equal(s.get().claude.updatedAt, T0 + 61000);
  assert.equal(s.ingestClaude(payload({ five: [21, T0 + 3600e3] }), T0 + 64000), true);
});

test('staleness: Claude after 10 minutes, Codex after 30', () => {
  const claude = { agent: 'claude', updatedAt: T0 };
  const codex = { agent: 'codex', updatedAt: T0 };
  assert.equal(U.isStale(claude, T0 + 10 * MIN), false);
  assert.equal(U.isStale(claude, T0 + 10 * MIN + 1), true);
  assert.equal(U.isStale(codex, T0 + 29 * MIN), false);
  assert.equal(U.isStale(codex, T0 + 31 * MIN), true);
  assert.equal(U.isStale({ agent: 'codex', updatedAt: null }, T0), false, 'no data is not stale data');
});

test('Codex: a good read replaces the record; a failed one keeps the numbers', () => {
  const { s } = store();
  const ok = { ok: true, plan: 'free', blocked: false, fiveHour: null, weekly: null, other: [U.makeWindow('days', 8, 1795807982, 43200)] };
  s.ingestCodex(ok, T0);
  let c = s.get().codex;
  assert.equal(c.status, 'ok');
  assert.equal(c.plan, 'free');
  assert.equal(c.source, 'app-server');
  assert.equal(c.other[0].resetsAt, 1795807982000);
  assert.equal(c.updatedAt, T0);
  s.ingestCodex({ ok: false, status: 'timeout' }, T0 + 10 * MIN);
  c = s.get().codex;
  assert.equal(c.status, 'timeout');
  assert.equal(c.other[0].usedPct, 8);
  assert.equal(c.updatedAt, T0, 'updatedAt only moves on a confirmed read');
  assert.equal(c.checkedAt, T0 + 10 * MIN);
  s.ingestCodex({ ok: false, status: 'weird' }, T0 + 11 * MIN);
  assert.equal(s.get().codex.status, 'error');
});

test('Codex: switched off shows off and ignores late results', () => {
  const { s } = store();
  s.setCodexEnabled(false);
  assert.equal(s.get().codex.status, 'off');
  assert.equal(s.ingestCodex({ ok: true, plan: 'plus', fiveHour: U.makeWindow('fiveHour', 50, null, 300) }, T0), false);
  assert.equal(s.get().codex.fiveHour, null);
});

test('peak() is the highest fresh window across both agents', () => {
  const usage = U.emptyUsage();
  usage.claude.fiveHour = U.makeWindow('fiveHour', 64, sec(T0 + 3600e3), 300);
  usage.claude.weekly = U.makeWindow('weekly', 97, sec(T0 - MIN), 10080); // reset already: counts as 0
  usage.codex.other = [U.makeWindow('days', 70, sec(T0 + 86400e3), 43200)];
  const p = U.peak(usage, T0);
  assert.equal(p.agent, 'codex');
  assert.equal(p.usedPct, 70);
  assert.equal(p.window.kind, 'days');
  assert.equal(U.peak(U.emptyUsage(), T0), null);
  assert.equal(U.effectivePct(usage.claude.weekly, T0), 0);
});

test('persistence: the file round-trips with the last numbers and their age', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'usage.json');
  const { s } = store({ file, saveDelayMs: 5 });
  s.ingestClaude(payload({ five: [64, T0 + 3600e3], seven: [31, T0 + 86400e3] }), T0);
  s.ingestCodex({ ok: true, plan: 'free', blocked: false, fiveHour: null, weekly: null, other: [U.makeWindow('days', 8, sec(T0 + 86400e3), 43200)] }, T0);
  s.flush();
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.version, 1);
  assert.equal(onDisk.claude.fiveHour.usedPct, 64);
  const again = U.createUsageStore({ file }).get();
  assert.deepEqual(again, s.get());
  assert.equal(again.claude.updatedAt, T0);
  // Debounced writes land on their own as well.
  s.ingestClaude(payload({ five: [70, T0 + 3600e3] }), T0 + 1000);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).claude.fiveHour.usedPct, 70);
});

test('persistence: a broken or foreign file starts empty, and no file means no writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-usage-'));
  try {
    const file = path.join(dir, 'usage.json');
    fs.writeFileSync(file, '{ not json');
    assert.deepEqual(U.createUsageStore({ file }).get(), U.emptyUsage());
    fs.writeFileSync(file, JSON.stringify({ claude: { status: 'hacked', fiveHour: { kind: 'x', usedPct: 'a' } } }));
    const u = U.createUsageStore({ file }).get();
    assert.equal(u.claude.status, 'no-data');
    assert.equal(u.claude.fiveHour, null);
    const mem = U.createUsageStore({ file: null, saveDelayMs: 1 });
    mem.ingestClaude(payload({ five: [5, T0 + 3600e3] }), T0);
    mem.flush();
    assert.deepEqual(fs.readdirSync(dir), ['usage.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sleepState: default 90 sleeps at 92, wakes at that window reset', () => {
  const usage = U.emptyUsage();
  usage.claude.fiveHour = U.makeWindow('fiveHour', 92, sec(T0 + 2 * 3600e3), 300);
  usage.claude.weekly = U.makeWindow('weekly', 40, sec(T0 + 3 * 86400e3), 10080);
  const s = U.sleepState(usage, { sleepAt: 90, now: T0 });
  assert.equal(s.sleeping, true);
  assert.equal(s.wakeAt, T0 + 2 * 3600e3);
  assert.deepEqual(s.reason, { agent: 'claude', kind: 'fiveHour', windowMins: 300, usedPct: 92, blocked: false });
  // After the reset the window counts as 0: awake.
  assert.equal(U.sleepState(usage, { sleepAt: 90, now: T0 + 2 * 3600e3 + 1 }).sleeping, false);
});

test('sleepState: a custom 80 threshold, and the wake time is the latest reset of every cause', () => {
  const usage = U.emptyUsage();
  usage.claude.fiveHour = U.makeWindow('fiveHour', 84, sec(T0 + 2 * 3600e3), 300);
  usage.claude.weekly = U.makeWindow('weekly', 81, sec(T0 + 2 * 86400e3), 10080);
  assert.equal(U.sleepState(usage, { sleepAt: 90, now: T0 }).sleeping, false);
  const s = U.sleepState(usage, { sleepAt: 80, now: T0 });
  assert.equal(s.sleeping, true);
  assert.equal(s.wakeAt, T0 + 2 * 86400e3);
  assert.equal(s.reason.kind, 'fiveHour', 'the reason is the highest window');
});

test('sleepState: Codex blocked sleeps until the latest Codex reset', () => {
  const usage = U.emptyUsage();
  usage.codex.blocked = true;
  usage.codex.fiveHour = U.makeWindow('fiveHour', 40, sec(T0 + 3600e3), 300);
  usage.codex.weekly = U.makeWindow('weekly', 55, sec(T0 + 4 * 86400e3), 10080);
  const s = U.sleepState(usage, { sleepAt: 90, now: T0 });
  assert.equal(s.sleeping, true);
  assert.equal(s.wakeAt, T0 + 4 * 86400e3);
  assert.equal(s.reason.agent, 'codex');
  assert.equal(s.reason.blocked, true);
  // Blocked but every window has reset since that read: old news.
  assert.equal(U.sleepState(usage, { sleepAt: 90, now: T0 + 5 * 86400e3 }).sleeping, false);
  // Blocked with no window at all: asleep with no known wake time.
  const bare = U.emptyUsage();
  bare.codex.blocked = true;
  assert.deepEqual(U.sleepState(bare, { now: T0 }), {
    sleeping: true, wakeAt: null, reason: { agent: 'codex', kind: null, windowMins: null, usedPct: null, blocked: true }
  });
});

test('parseCodexLimits: the free plan (one 30-day window, the real app-server answer)', () => {
  const real = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex', primary: { usedPercent: 8, windowDurationMins: 43200, resetsAt: 1795807982 }, secondary: null,
      planType: 'free', rateLimitReachedType: null
    },
    rateLimitsByLimitId: {
      codex: {
        limitId: 'codex', primary: { usedPercent: 8, windowDurationMins: 43200, resetsAt: 1795807982 }, secondary: null,
        credits: { hasCredits: false, unlimited: false, balance: null }, spendControlReached: false,
        planType: 'free', rateLimitReachedType: null
      }
    }
  };
  assert.deepEqual(U.parseCodexLimits(real), {
    plan: 'free', blocked: false, fiveHour: null, weekly: null,
    other: [{ kind: 'days', usedPct: 8, resetsAt: 1795807982000, windowMins: 43200 }]
  });
});

test('parseCodexLimits: Plus (300 + 10080), swapped slots, null windows, blocked flags', () => {
  const plus = {
    rateLimits: {
      primary: { usedPercent: 42.5, windowDurationMins: 300, resetsAt: 1795000000 },
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1795500000 },
      planType: 'plus', rateLimitReachedType: null
    }
  };
  const p = U.parseCodexLimits(plus);
  assert.equal(p.plan, 'plus');
  assert.equal(p.fiveHour.usedPct, 42.5);
  assert.equal(p.weekly.usedPct, 12);
  assert.deepEqual(p.other, []);
  const swapped = U.parseCodexLimits({ rateLimits: { primary: plus.rateLimits.secondary, secondary: plus.rateLimits.primary } });
  assert.equal(swapped.fiveHour.usedPct, 42.5);
  assert.equal(swapped.weekly.usedPct, 12);
  const empty = U.parseCodexLimits({ rateLimits: { primary: null, secondary: null } });
  assert.deepEqual(empty, { plan: null, blocked: false, fiveHour: null, weekly: null, other: [] });
  assert.equal(U.parseCodexLimits({ ordinaryUsageAllowed: false, rateLimits: {} }).blocked, true);
  assert.equal(U.parseCodexLimits({ rateLimits: { rateLimitReachedType: 'primary' } }).blocked, true);
  // rateLimitsByLimitId.codex wins over rateLimits.
  const both = U.parseCodexLimits({ rateLimits: { planType: 'x' }, rateLimitsByLimitId: { codex: { planType: 'pro' } } });
  assert.equal(both.plan, 'pro');
});
