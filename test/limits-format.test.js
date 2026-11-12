'use strict';
// limits: the shared text and level helpers of the Limits page, pill badge and session cards.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../src/shared/limits-format');
const { createI18n } = require('../src/shared/i18n');

const en = require('../src/shared/locales/en.json');
const tr = require('../src/shared/locales/tr.json');
const i18n = createI18n({ en, tr });
const tEn = (key, params) => i18n.t('en', key, params);
const tTr = (key, params) => i18n.t('tr', key, params);

const MIN = 60 * 1000;
const H = 60 * MIN;
// Sunday 1 Nov 2026, 14:32 local time (the smoke clock).
const NOW = new Date(2026, 10, 1, 14, 32, 0).getTime();

test('percent text puts the sign after the number in English and before it in Turkish', () => {
  assert.equal(F.pctText(64, 'en'), '64%');
  assert.equal(F.pctText(64, 'tr'), '%64');
  assert.equal(F.pctText(63.6, 'en'), '64%');
  assert.equal(F.pctText(-3, 'tr'), '%0');
  assert.equal(F.pctText(140, 'en'), '100%');
  assert.equal(F.pctText(NaN, 'en'), '0%');
  // The locale strings agree with the helper.
  assert.equal(tEn('pill.pct', { pct: 64 }), '64%');
  assert.equal(tTr('pill.pct', { pct: 64 }), '%64');
  assert.equal(tTr('limits.used', { pct: 64 }), '%64 kullanıldı');
});

test('levels follow the thresholds and are judged on the shown (rounded) value', () => {
  const th = [60, 80, 90];
  assert.equal(F.levelFor(0, th), 0);
  assert.equal(F.levelFor(59, th), 0);
  assert.equal(F.levelFor(59.5, th), 1); // shows as 60%
  assert.equal(F.levelFor(60, th), 1);
  assert.equal(F.levelFor(79, th), 1);
  assert.equal(F.levelFor(80, th), 2);
  assert.equal(F.levelFor(90, th), 3);
  assert.equal(F.levelFor(100, th), 3);
  assert.equal(F.levelFor(76, [50, 75, 85]), 2);
  assert.equal(F.levelFor(84, [50, 75, 85]), 2);
  assert.equal(F.levelFor(85, [50, 75, 85]), 3);
  // Bad thresholds fall back to 60 / 80 / 90.
  assert.equal(F.levelFor(70, [90, 80, 60]), 1);
  assert.equal(F.levelFor(70, null), 1);
});

test('thresholds must be three ascending integers from 5 to 100', () => {
  assert.equal(F.validThresholds([60, 80, 90]), true);
  assert.equal(F.validThresholds([5, 10, 100]), true);
  assert.equal(F.validThresholds([60, 60, 90]), false);
  assert.equal(F.validThresholds([60, 85, 80]), false);
  assert.equal(F.validThresholds([0, 80, 90]), false);
  assert.equal(F.validThresholds([60, 80, 105]), false);
  assert.equal(F.validThresholds([60, 80.5, 90]), false);
  assert.equal(F.validThresholds([60, 80]), false);
});

test('window labels', () => {
  assert.equal(F.windowLabel(tEn, 'fiveHour', 300), '5-hour');
  assert.equal(F.windowLabel(tEn, 'weekly', 10080), 'Weekly');
  assert.equal(F.windowLabel(tEn, 'days', 43200), '30-day');
  assert.equal(F.windowLabel(tTr, 'days', 43200), '30 günlük');
  assert.equal(F.windowLabel(tEn, 'spend', null), 'Spend limit');
  assert.equal(F.windowLabel(tTr, 'fiveHour', 300), '5 saatlik');
  assert.equal(F.windowLabel(tEn, 'days', null), '1-day');
});

test('reset text: a countdown under 24 h, weekday and time after, "reset" once past', () => {
  assert.equal(F.resetText(tEn, NOW + 2 * H + 18 * MIN, NOW, 'en'), 'resets in 2 h 18 min');
  assert.equal(F.resetText(tTr, NOW + 2 * H + 18 * MIN, NOW, 'tr'), '2 sa 18 dk sonra sıfırlanır');
  assert.equal(F.resetText(tEn, NOW + 42 * MIN, NOW, 'en'), 'resets in 42 min');
  // A running minute counts as a whole one: 30 s left reads "1 min", never "0 min".
  assert.equal(F.resetText(tEn, NOW + 30 * 1000, NOW, 'en'), 'resets in 1 min');
  // The 24 h switch.
  assert.equal(F.resetText(tEn, NOW + 24 * H - MIN, NOW, 'en'), 'resets in 23 h 59 min');
  const wed = NOW + 3 * 24 * H + 5 * H; // Wednesday 4 Nov, 19:32
  assert.equal(F.resetText(tEn, wed, NOW, 'en'), 'resets Wed 19:32');
  assert.equal(F.resetText(tTr, wed, NOW, 'tr'), 'Çar 19:32 sıfırlanır');
  // Six days or more ahead the date replaces the weekday (a 30-day window never reads as this week).
  assert.equal(F.resetText(tEn, NOW + 21 * 24 * H, NOW, 'en'), 'resets 22 Nov 14:32');
  assert.equal(F.resetText(tTr, NOW + 21 * 24 * H, NOW, 'tr'), '22 Kas 14:32 sıfırlanır');
  assert.equal(F.resetText(tEn, NOW - 1, NOW, 'en'), 'Reset, waiting for new data');
  assert.equal(F.resetText(tEn, NOW, NOW, 'en'), 'Reset, waiting for new data');
  assert.equal(F.resetText(tEn, null, NOW, 'en'), '');
});

test('short reset and clock text for the pill', () => {
  assert.equal(F.resetShort(tEn, NOW + 2 * H + 18 * MIN, NOW, 'en'), '2 h 18 min');
  assert.equal(F.resetShort(tEn, NOW - 5, NOW, 'en'), '');
  assert.equal(F.clockText(NOW + 2 * H + 18 * MIN, NOW, 'en'), '16:50');
  assert.equal(F.clockText(NOW + 3 * 24 * H, NOW, 'tr'), 'Çar 14:32');
  assert.equal(F.clockText(null, NOW, 'en'), '');
  assert.equal(tTr('pill.sleeping', { time: '16:50' }), 'Uyuyor · 16:50 uyanır');
});

test('durations: whole minutes, then hours and minutes', () => {
  assert.equal(F.durationText(tEn, 42 * MIN + 59 * 1000), '42 min');
  assert.equal(F.durationText(tEn, 0), '0 min');
  assert.equal(F.durationText(tEn, 2 * H + 5 * MIN), '2 h 5 min');
  assert.equal(F.durationText(tTr, 2 * H + 5 * MIN), '2 sa 5 dk');
  assert.equal(F.durationText(tEn, 59.5 * MIN, { ceil: true }), '1 h 0 min');
});

test('age text', () => {
  assert.equal(F.ageText(tEn, NOW - 20 * 1000, NOW), 'just now');
  assert.equal(F.ageText(tEn, NOW - 42 * MIN, NOW), '42 min ago');
  assert.equal(F.ageText(tTr, NOW - 42 * MIN, NOW), '42 dk önce');
  assert.equal(F.ageText(tEn, NOW - 3 * H - 5 * MIN, NOW), '3 h ago');
  assert.equal(F.ageText(tEn, null, NOW), '');
  assert.equal(tTr('limits.updated', { ago: '4 dk önce' }), '4 dk önce güncellendi');
});

test('cost text: two decimals, marked as an estimate, decimal comma in Turkish', () => {
  assert.equal(F.costText(tEn, 1.8, 'en'), '≈ $1.80');
  assert.equal(F.costText(tTr, 1.8, 'tr'), '≈ 1,80 $');
  assert.equal(F.costText(tEn, 0.004, 'en'), '≈ $0.00');
  assert.equal(F.costText(tEn, null, 'en'), '');
  assert.equal(F.costText(tEn, -1, 'en'), '');
});

test('windows are listed 5-hour, weekly, N-day, spend; past windows are recognised', () => {
  const usage = {
    fiveHour: { kind: 'fiveHour', usedPct: 10, resetsAt: NOW + H, windowMins: 300 },
    weekly: null,
    other: [
      { kind: 'spend', usedPct: 5, resetsAt: null, windowMins: null },
      { kind: 'days', usedPct: 8, resetsAt: NOW - 1, windowMins: 43200 }
    ]
  };
  assert.deepEqual(F.orderedWindows(usage).map((w) => w.kind), ['fiveHour', 'days', 'spend']);
  assert.equal(F.isPast(usage.other[1], NOW), true);
  assert.equal(F.isPast(usage.fiveHour, NOW), false);
  assert.equal(F.isPast(usage.other[0], NOW), false);
  assert.deepEqual(F.orderedWindows(null), []);
  assert.equal(F.windowKey('claude', 'fiveHour', 300), 'claude:fiveHour:300');
  assert.equal(F.windowKey('codex', 'days', null), 'codex:days:none');
});

test('last message preview: first non-empty lines, no Markdown marks, at most 160 characters', () => {
  const md = '## Summary\n\n- Moved the store to `settings-store.js`\n- **All 58 tests pass**\n> quoted\n1. numbered';
  assert.equal(F.previewText(md, 160), 'Summary Moved the store to settings-store.js All 58 tests pass quoted numbered');
  assert.equal(F.previewText('\n\n   \nDone.', 160), 'Done.');
  const long = 'word '.repeat(80);
  const cut = F.previewText(long, 160);
  assert.ok(cut.length <= 160, String(cut.length));
  assert.ok(cut.endsWith('…'));
  assert.equal(F.previewText(null), '');
  assert.equal(F.previewText('```js\ncode()\n```'), 'js code()');
});

test('the renderer loads the helper before island.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const helper = html.indexOf('../shared/limits-format.js');
  assert.ok(helper > 0, 'limits-format.js is not loaded');
  assert.ok(helper < html.indexOf('island.js"'), 'limits-format.js must load before island.js');
});

test('limits: renderer pieces exist (warning sounds, sleeping Lumo, pill badge, Settings group)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
  const sound = read('sound.js');
  for (const name of ['limit1', 'limit2', 'limit3']) assert.ok(sound.includes('    ' + name + '(t) {'), name);
  assert.match(sound, /limit3[\s\S]*880[\s\S]*740[\s\S]*587/);
  assert.match(read('lumo.js'), /MOODS = \[[^\]]*'sleeping'/);
  const html = read('index.html');
  assert.ok(html.indexOf('id="pillPct"') > html.indexOf('id="pillWeather"'), '#pillPct follows #pillWeather');
  assert.ok(html.indexOf('id="pillPct"') < html.indexOf('id="pillArtBtn"'), '#pillPct comes before #pillArtBtn');
  assert.match(html, /class="snav__item" data-group="limits"/);
  assert.match(html, /section class="sgroup" data-group="limits"/);
  assert.equal((html.match(/class="stepper__value" role="spinbutton"/g) || []).length, 4); // timer: the wheel has its own two
  const css = read('island.css');
  for (const v of ['--c-lim-1: #dcc583', '--c-lim-2: #e2a067', '--c-lim-3: #e5877e']) assert.ok(css.includes(v), v);
});

// ---------- renew: renewal times ----------

const D = 24 * H;

test('relativeText: rounded up to the minute; minutes, hours (and minutes), days (and hours)', () => {
  assert.equal(F.relativeText(tEn, 0), '');
  assert.equal(F.relativeText(tEn, -5), '');
  assert.equal(F.relativeText(tEn, NaN), '');
  assert.equal(F.relativeText(tEn, 59 * 1000), '1 min');
  assert.equal(F.relativeText(tEn, 12 * MIN), '12 min');
  assert.equal(F.relativeText(tTr, 12 * MIN), '12 dk');
  assert.equal(F.relativeText(tEn, 2 * H + 18 * MIN), '2 h 18 min');
  assert.equal(F.relativeText(tTr, 2 * H + 18 * MIN), '2 sa 18 dk');
  assert.equal(F.relativeText(tEn, 2 * H), '2 h');
  assert.equal(F.relativeText(tTr, 2 * H), '2 sa');
  assert.equal(F.relativeText(tEn, 2 * D + 4 * H), '2 d 4 h');
  assert.equal(F.relativeText(tTr, 2 * D + 4 * H), '2 g 4 sa');
  assert.equal(F.relativeText(tEn, 2 * D), '2 d');
  assert.equal(F.relativeText(tTr, 2 * D), '2 g');
  // 23 h 59 min 30 s rounds up to a whole day.
  assert.equal(F.relativeText(tEn, D - 30 * 1000), '1 d');
});

test('renewText: absolute and relative, "reset" once past, nothing without a time', () => {
  assert.equal(F.renewText(tEn, NOW - 1, NOW, 'en'), 'Reset, waiting for new data');
  assert.equal(F.renewText(tEn, NOW + 2 * H + 18 * MIN, NOW, 'en'), 'Renews 16:50 · in 2 h 18 min');
  assert.equal(F.renewText(tTr, NOW + 2 * H + 18 * MIN, NOW, 'tr'), 'Yenilenir 16:50 · 2 sa 18 dk sonra');
  const mon = NOW + 2 * D + 4 * H; // Tuesday 3 Nov 18:32
  assert.equal(F.renewText(tEn, mon, NOW, 'en'), 'Renews Tue 18:32 · in 2 d 4 h');
  assert.equal(F.renewText(tTr, mon, NOW, 'tr'), 'Yenilenir Sal 18:32 · 2 g 4 sa sonra');
  assert.equal(F.renewText(tEn, null, NOW, 'en'), '');
  assert.equal(F.windowPhrase(tEn, 'weekly', 10080), 'Weekly');
  assert.equal(tTr('pill.renew', { time: tTr('dur.days', { n: 2 }) }), '2 gün sonra yenilenir');
  assert.equal(tEn('limits.left', { pct: 38 }), '38% left');
  assert.equal(tTr('limits.left', { pct: 38 }), '%38 kaldı');
});

test('nearestRenewal: the soonest fresh window across agents; null times and past windows are ignored', () => {
  const usage = {
    claude: {
      fiveHour: { kind: 'fiveHour', usedPct: 64, resetsAt: NOW + 2 * H, windowMins: 300 },
      weekly: { kind: 'weekly', usedPct: 31, resetsAt: NOW + 3 * D, windowMins: 10080 },
      other: [{ kind: 'spend', usedPct: 5, resetsAt: null, windowMins: null }]
    },
    codex: { fiveHour: null, weekly: null, other: [{ kind: 'days', usedPct: 8, resetsAt: NOW + 21 * D, windowMins: 43200 }] }
  };
  assert.deepEqual(F.nearestRenewal(usage, NOW), { agent: 'claude', window: usage.claude.fiveHour });
  usage.claude.fiveHour = null;
  usage.codex.other[0].resetsAt = NOW + H;
  assert.equal(F.nearestRenewal(usage, NOW).agent, 'codex');
  // A past window is skipped; a tie goes to Claude.
  usage.codex.other[0].resetsAt = NOW - 1;
  assert.equal(F.nearestRenewal(usage, NOW).window.kind, 'weekly');
  usage.codex.other[0].resetsAt = NOW + 3 * D;
  assert.equal(F.nearestRenewal(usage, NOW).agent, 'claude');
  assert.equal(F.nearestRenewal({ claude: { other: [{ kind: 'spend', usedPct: 1, resetsAt: null }] } }, NOW), null);
  assert.equal(F.nearestRenewal(null, NOW), null);
});

test('renew: renderer pieces exist (day choice, 1-day switch, 5-hour switch, sound, CSS)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
  const html = read('index.html');
  assert.equal((html.match(/class="stepper__value" role="spinbutton"/g) || []).length, 4); // timer: the wheel has its own two
  const seg = html.slice(html.indexOf('id="renewDaysSeg"'));
  assert.ok(seg.length > 10, '#renewDaysSeg is missing');
  const values = [...seg.slice(0, seg.indexOf('</div>')).matchAll(/data-renew-days="(\d)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ['1', '2', '3']);
  assert.match(html, /id="renewDayOne"[^>]*class="switch"/);
  assert.ok(!/id="renewDayOne"[^>]*data-setting=/.test(html), 'the 1-day switch must not be a data-setting switch');
  assert.match(html, /data-setting="limitRenewHourAlert"/);
  assert.ok(html.indexOf('id="renewDaysSeg"') > html.indexOf('data-stepper="sleepAt"'), 'the renew rows follow the sleep stepper');
  const sound = read('sound.js');
  assert.ok(sound.includes('    renew(t) {'), 'sound.js has a renew pattern');
  assert.match(sound, /renew\(t\) \{[\s\S]*587\.33[\s\S]*659\.25/);
  const css = read('island.css');
  assert.ok(css.includes('.segmented--3 {'), '.segmented--3');
  assert.ok(css.includes('.island[data-alert="renew"]'), 'renew ring colour');
  assert.ok(css.indexOf('.island[data-alert="renew"]') < css.indexOf('/* ===== Theme: Formal ===== */'));
  const js = read('island.js');
  assert.ok(js.includes("sig.type === 'renew'"), 'island.js routes the renew signal');
  assert.ok(js.includes("Limits.renewText("), 'the Limits page uses renewText');
});

test('pace and chart: the renderer loads pace.js before island.js and has the chart pieces', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
  const html = read('index.html');
  const pace = html.indexOf('../shared/pace.js');
  assert.ok(pace > 0, 'pace.js is not loaded');
  assert.ok(pace < html.indexOf('island.js"'), 'pace.js must load before island.js');
  const css = read('island.css');
  assert.ok(css.includes('/* ===== Usage chart ===== */'), 'the Usage chart section exists');
  assert.ok(css.indexOf('/* ===== Usage chart ===== */') < css.indexOf('/* ===== Theme: Formal ===== */'), 'the chart section comes before Formal');
  for (const sel of ['.uchart', '.uchart__bar[data-empty]', '.uchart__bar.is-today', '.uchart__label', '.urow__pace']) assert.ok(css.includes(sel), sel);
  assert.match(css, /\.uchart__bar \{[^}]*var\(--chart-bar, var\(--c-accent\)\)/);
  assert.match(css, /\.island\[data-theme="formal"\] \.uchart__bar \{ fill: #e6e6e6; \}/);
  const js = read('island.js');
  assert.ok(!/\binnerHTML\b/.test(js), 'island.js never uses innerHTML');
  for (const name of ['function normPace', 'function normChart', 'function paceText', 'function buildChart', "scrollUsage(which)"]) assert.ok(js.includes(name), name);
  assert.ok(js.includes("which === 'chart'"), 'scrollUsage knows the chart');
  // The pace strings exist in both languages with the same placeholders, and the Turkish percent
  // sign comes before the number.
  assert.equal(tEn('pace.fits', { pct: 22 }), 'At this pace it lasts until renewal, ~22% to spare');
  assert.equal(tTr('pace.fits', { pct: 22 }), 'Bu hızla yenilenmeye kadar yeter, ~%22 artar');
  assert.equal(tEn('pace.runsOut', { when: 'Sat evening', renew: 'Mon 09:00' }), 'At this pace it runs out Sat evening, renews Mon 09:00');
  assert.equal(tTr('pace.dayEvening', { day: 'Cmt' }), 'Cmt akşamı');
  assert.equal(tTr('chart.bar', { day: 'Cumartesi 31 Ekim', pct: '7,3' }), 'Cumartesi 31 Ekim: %7,3');
  assert.equal(tEn('chart.empty', { day: 'Monday 26 October' }), 'Monday 26 October: no data');
});

// countdown: the closed pill's renewal countdown.
function cdUsage(opts) {
  const o = opts || {};
  return {
    claude: {
      fiveHour: o.five === undefined ? { kind: 'fiveHour', usedPct: 64, resetsAt: NOW + H + 12 * MIN, windowMins: 300 } : o.five,
      weekly: o.weekly === undefined ? { kind: 'weekly', usedPct: 31, resetsAt: NOW + 2 * 24 * H + 4 * H, windowMins: 10080 } : o.weekly,
      other: []
    },
    codex: { fiveHour: null, weekly: null, other: o.codex || [] }
  };
}

test('compact durations: days and hours, hours and minutes, minutes only, rounded up', () => {
  assert.equal(F.compactDuration(tEn, 2 * 24 * H + 4 * H), '2d 4h');
  assert.equal(F.compactDuration(tTr, 2 * 24 * H + 4 * H), '2g 4sa');
  assert.equal(F.compactDuration(tEn, 2 * 24 * H), '2d');
  assert.equal(F.compactDuration(tTr, 2 * 24 * H), '2g');
  assert.equal(F.compactDuration(tEn, H + 12 * MIN), '1h 12m');
  assert.equal(F.compactDuration(tTr, H + 12 * MIN), '1sa 12dk');
  assert.equal(F.compactDuration(tEn, 12 * MIN), '12m');
  assert.equal(F.compactDuration(tTr, 12 * MIN), '12dk');
  assert.equal(F.compactDuration(tEn, 11 * MIN + 1000), '12m'); // a running minute counts
  assert.equal(F.compactDuration(tEn, 0), '1m');
  assert.equal(F.compactDuration(tEn, 23 * H + 59 * MIN + 30 * 1000), '1d');
});

test('countdown text: the 5-hour window first, then weekly, then the nearest other, else nothing', () => {
  assert.equal(F.countdownText(tEn, cdUsage(), NOW, 'en'), '5h 1h 12m');
  assert.equal(F.countdownText(tTr, cdUsage(), NOW, 'tr'), '5s 1sa 12dk');
  assert.equal(F.countdownText(tEn, cdUsage({ five: null }), NOW, 'en'), '7d 2d 4h');
  assert.equal(F.countdownText(tTr, cdUsage({ five: null }), NOW, 'tr'), '7g 2g 4sa');
  // A 5-hour window whose reset has passed does not count; the weekly one takes over.
  const past = { kind: 'fiveHour', usedPct: 64, resetsAt: NOW - 1, windowMins: 300 };
  assert.equal(F.countdownText(tEn, cdUsage({ five: past }), NOW, 'en'), '7d 2d 4h');
  // Codex 30-day only.
  const codex = [{ kind: 'days', usedPct: 8, resetsAt: NOW + 20 * 24 * H + 3 * H, windowMins: 43200 }];
  assert.equal(F.countdownText(tEn, cdUsage({ five: null, weekly: null, codex }), NOW, 'en'), '30d 20d 3h');
  assert.equal(F.countdownText(tTr, cdUsage({ five: null, weekly: null, codex }), NOW, 'tr'), '30g 20g 3sa');
  // Nothing with a reset time.
  const spend = [{ kind: 'spend', usedPct: 5, resetsAt: null, windowMins: null }];
  assert.equal(F.countdownText(tEn, cdUsage({ five: null, weekly: null, codex: spend }), NOW, 'en'), '');
  assert.equal(F.countdownText(tEn, null, NOW, 'en'), '');
  // The spoken label names the window.
  assert.equal(F.countdownLabel(tEn, cdUsage(), NOW), '5-hour limit renews in 1 h 12 min');
  assert.equal(F.countdownLabel(tTr, cdUsage({ five: null }), NOW), 'Haftalık limit 2g 4sa sonra yenilenir');
  assert.equal(F.countdownLabel(tEn, null, NOW), '');
});

test('nearest renewal: the soonest finite reset across both agents, Claude first on ties', () => {
  const codex = [{ kind: 'days', usedPct: 8, resetsAt: NOW + 30 * MIN, windowMins: 43200 }];
  const hit = F.nearestRenewal(cdUsage({ codex }), NOW);
  assert.equal(hit.agent, 'codex');
  assert.equal(hit.window.kind, 'days');
  const tie = [{ kind: 'days', usedPct: 8, resetsAt: NOW + H + 12 * MIN, windowMins: 43200 }];
  assert.equal(F.nearestRenewal(cdUsage({ codex: tie }), NOW).agent, 'claude');
  assert.equal(F.nearestRenewal(cdUsage({ five: null, weekly: null }), NOW), null);
  assert.equal(F.nearestRenewal({ claude: { fiveHour: { kind: 'fiveHour', usedPct: 1, resetsAt: null, windowMins: 300 } } }, NOW), null);
});

test('celebrate / countdown: renderer pieces exist (cheer sound, sixth tile, hop animation)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
  const sound = read('sound.js');
  assert.ok(sound.includes('    renewed(t) {'), 'sound.js has no renewed pattern');
  assert.match(sound, /renewed\(t\) \{[\s\S]*523\.25[\s\S]*659\.25[\s\S]*783\.99/);
  const html = read('index.html');
  const tiles = [...html.matchAll(/data-pill-date="([a-zA-Z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['short', 'weekday', 'numeric', 'weekdayOnly', 'weather', 'countdown']);
  assert.match(html, /id="pillDateSeg" class="segmented segmented--6 segmented--preview"/);
  const css = read('island.css');
  assert.ok(css.includes('@keyframes lumo-cheer'), 'lumo-cheer keyframes');
  assert.ok(css.includes('.island.is-celebrating .lumo__rig { animation: lumo-cheer'), 'is-celebrating rule');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.island\.is-celebrating \.lumo__rig \{ animation: none; \}/);
  assert.ok(css.includes('html.no-anim .island.is-celebrating .lumo__rig { animation: none !important; }'));
  assert.ok(css.includes('.island[data-alert="renewed"] .pill__ring'), 'renewed ring');
  assert.ok(css.includes('.segmented--6 { grid-template-columns: repeat(6, minmax(0, 1fr)); }'));
  const js = read('island.js');
  assert.ok(js.includes("sig.type === 'renewed'"), 'island.js routes the renewed signal');
  assert.ok(js.includes("Sound.play(renewed ? 'renewed'"), 'island.js plays the cheer');
});

test('launch: the summary card pieces exist in the renderer (markup, CSS mode, Settings switch)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');
  const html = read('index.html');
  assert.ok(html.indexOf('id="pillSummary"') > html.indexOf('id="pillPct"'), '#pillSummary follows #pillPct');
  assert.match(html, /id="pillSummaryTitle"/);
  assert.match(html, /id="pillSummaryLine"/);
  assert.match(html, /data-setting="launchSummary"/);
  const css = read('island.css');
  assert.ok(css.includes('[data-mode="summary"]'), 'island.css styles the summary mode');
  assert.ok(css.includes('/* ===== Launch summary ===== */'), 'island.css has the Launch summary section');
  const js = read('island.js');
  assert.match(js, /sig.type === 'launch'/);
  assert.match(js, /launchSummary: true/);
});
