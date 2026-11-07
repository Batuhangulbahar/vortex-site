'use strict';

// launch: the start-up usage card's pure builder and its one-line text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { buildLaunchSignal, launchLine, renewDayText, primaryWindow } = require('../src/main/launch-summary');
const { createDefault } = require('../src/shared/i18n');

const H = 60 * 60 * 1000;
const NOW = new Date(2026, 10, 1, 14, 32, 0).getTime(); // Sunday 14:32 local, the smoke clock
const i18n = createDefault();
const tFor = (lang) => (key, params) => i18n.t(lang, key, params);

function claude(over = {}) {
  return {
    agent: 'claude', source: 'statusline', status: 'ok', plan: null, blocked: false,
    fiveHour: { kind: 'fiveHour', usedPct: 12.4, resetsAt: NOW + 2 * H, windowMins: 300 },
    weekly: { kind: 'weekly', usedPct: 41, resetsAt: NOW + 5 * 24 * H + 3 * H, windowMins: 10080 }, // Friday
    other: [], updatedAt: NOW - 60000, checkedAt: NOW - 3000, ...over
  };
}

function codexFree() {
  return {
    agent: 'codex', source: 'app-server', status: 'ok', plan: 'free', blocked: false,
    fiveHour: null, weekly: null,
    other: [{ kind: 'days', usedPct: 8, resetsAt: NOW + 21 * 24 * H, windowMins: 43200 }],
    updatedAt: NOW - 4 * 60000, checkedAt: NOW - 4 * 60000
  };
}

const emptyCodex = () => ({ agent: 'codex', source: null, status: 'unknown', plan: null, blocked: false, fiveHour: null, weekly: null, other: [], updatedAt: null, checkedAt: null });

test('buildLaunchSignal: both Claude windows, whole percents, weekly reset as renewsAt', () => {
  const sig = buildLaunchSignal({ claude: claude(), codex: emptyCodex() }, NOW);
  assert.deepEqual(sig, {
    type: 'launch',
    claude: { fiveHour: 12, weekly: 41, renewsAt: NOW + 5 * 24 * H + 3 * H },
    codex: null
  });
});

test('buildLaunchSignal: only the weekly window; a past 5-hour window is absent', () => {
  const u = { claude: claude({ fiveHour: { kind: 'fiveHour', usedPct: 50, resetsAt: NOW - 1000, windowMins: 300 } }), codex: emptyCodex() };
  const sig = buildLaunchSignal(u, NOW);
  assert.equal(sig.claude.fiveHour, null);
  assert.equal(sig.claude.weekly, 41);
  assert.equal(sig.claude.renewsAt, NOW + 5 * 24 * H + 3 * H);
});

test('buildLaunchSignal: only the 5-hour window renews at its own reset', () => {
  const u = { claude: claude({ weekly: null }), codex: emptyCodex() };
  const sig = buildLaunchSignal(u, NOW);
  assert.equal(sig.claude.weekly, null);
  assert.equal(sig.claude.renewsAt, NOW + 2 * H);
});

test('buildLaunchSignal: nothing fresh anywhere gives null (nothing is shown)', () => {
  assert.equal(buildLaunchSignal({ claude: claude({ fiveHour: null, weekly: null }), codex: emptyCodex() }, NOW), null);
  assert.equal(buildLaunchSignal(null, NOW), null);
  assert.equal(buildLaunchSignal({}, NOW), null);
  // Past windows count as absent.
  const past = claude({
    fiveHour: { kind: 'fiveHour', usedPct: 50, resetsAt: NOW - 1, windowMins: 300 },
    weekly: { kind: 'weekly', usedPct: 50, resetsAt: NOW - 1, windowMins: 10080 }
  });
  assert.equal(buildLaunchSignal({ claude: past, codex: emptyCodex() }, NOW), null);
});

test('buildLaunchSignal: Codex free plan contributes its 30-day window, alone or with Claude', () => {
  const alone = buildLaunchSignal({ claude: claude({ fiveHour: null, weekly: null }), codex: codexFree() }, NOW);
  assert.deepEqual(alone.claude, { fiveHour: null, weekly: null, renewsAt: null });
  assert.deepEqual(alone.codex, { kind: 'days', windowMins: 43200, usedPct: 8, resetsAt: NOW + 21 * 24 * H });
  const both = buildLaunchSignal({ claude: claude(), codex: codexFree() }, NOW);
  assert.equal(both.claude.weekly, 41);
  assert.equal(both.codex.kind, 'days');
});

test('primaryWindow: weekly first, then the N-day window, then 5-hour; only fresh ones', () => {
  const c = codexFree();
  assert.equal(primaryWindow(c, NOW).kind, 'days');
  c.weekly = { kind: 'weekly', usedPct: 3, resetsAt: NOW + H, windowMins: 10080 };
  assert.equal(primaryWindow(c, NOW).kind, 'weekly');
  const five = { fiveHour: { kind: 'fiveHour', usedPct: 9, resetsAt: NOW + H, windowMins: 300 }, weekly: null, other: [] };
  assert.equal(primaryWindow(five, NOW).kind, 'fiveHour');
  assert.equal(primaryWindow({ fiveHour: { kind: 'fiveHour', usedPct: 9, resetsAt: NOW - 1, windowMins: 300 }, weekly: null, other: [] }, NOW), null);
  assert.equal(primaryWindow(null, NOW), null);
});

test('launchLine: EN and TR text with both windows, the weekday and the Codex line', () => {
  const sig = buildLaunchSignal({ claude: claude(), codex: codexFree() }, NOW);
  assert.equal(launchLine(tFor('en'), sig, 'en', NOW), '5-hour 12% · weekly 41% · renews Friday · Codex 30-day 8%');
  assert.equal(launchLine(tFor('tr'), sig, 'tr', NOW), '5 saat %12 · haftalık %41 · Cuma yenilenir · Codex 30 günlük %8');
});

test('launchLine: a renewal under 24 h reads as a clock, a day or more away as a weekday', () => {
  const soon = buildLaunchSignal({ claude: claude({ weekly: null }), codex: emptyCodex() }, NOW);
  assert.equal(launchLine(tFor('en'), soon, 'en', NOW), '5-hour 12% · renews 16:32');
  assert.equal(launchLine(tFor('tr'), soon, 'tr', NOW), '5 saat %12 · 16:32 yenilenir');
  assert.equal(renewDayText(NOW + 23 * H, NOW, 'en'), '13:32');
  assert.equal(renewDayText(NOW + 24 * H, NOW, 'en'), 'Monday');
  assert.equal(renewDayText(NOW + 24 * H, NOW, 'tr'), 'Pazartesi');
  assert.equal(renewDayText(null, NOW, 'en'), '');
});

test('launchLine: only the weekly window; a fake translator sees the expected keys and placeholders', () => {
  const seen = [];
  const fake = (key, params) => {
    seen.push([key, params]);
    return key;
  };
  const sig = buildLaunchSignal({ claude: claude({ fiveHour: null }), codex: emptyCodex() }, NOW);
  assert.equal(launchLine(fake, sig, 'en', NOW), 'launch.weekly · launch.renews');
  assert.deepEqual(seen, [['launch.weekly', { pct: 41 }], ['launch.renews', { day: 'Friday' }]]);
  assert.equal(launchLine(fake, null, 'en', NOW), '');
});

test('launch: the module loads without Electron and both locales carry every key', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/launch-summary.js'), 'utf8');
  assert.ok(!/require\(['"]electron['"]\)/.test(src));
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/shared/locales/en.json'), 'utf8'));
  const tr = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/shared/locales/tr.json'), 'utf8'));
  for (const key of ['launch.title', 'launch.fiveHour', 'launch.weekly', 'launch.renews', 'launch.codex', 'notify.launchTitle', 'settings.launchSummary', 'settings.launchSummaryHint']) {
    assert.equal(typeof en[key], 'string', key);
    assert.equal(typeof tr[key], 'string', key);
  }
  assert.equal(tr['launch.weekly'], 'haftalık %{pct}');
});
