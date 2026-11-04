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
  assert.equal((html.match(/role="spinbutton"/g) || []).length, 4);
  const css = read('island.css');
  for (const v of ['--c-lim-1: #dcc583', '--c-lim-2: #e2a067', '--c-lim-3: #e5877e']) assert.ok(css.includes(v), v);
});
