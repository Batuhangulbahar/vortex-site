'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PillDate = require('../src/shared/pill-date.js');
const { PILL_DATES, DEFAULT_PILL_DATE } = require('../src/main/config');

const WED = new Date(2026, 10, 4, 15, 50); // Wednesday 4 November 2026
const SAT = new Date(2026, 10, 7, 9, 5); // Saturday: "Cumartesi" is the longest Turkish day name

test('formats match the config choices', () => {
  assert.deepEqual(PillDate.FORMATS, PILL_DATES);
  assert.equal(PillDate.DEFAULT_FORMAT, DEFAULT_PILL_DATE);
});

test('each format in English', () => {
  assert.equal(PillDate.format(WED, 'short', 'en'), '4 Nov');
  assert.equal(PillDate.format(WED, 'weekday', 'en'), 'Wed 4 Nov');
  assert.equal(PillDate.format(WED, 'numeric', 'en'), '04/11');
  assert.equal(PillDate.format(WED, 'weekdayOnly', 'en'), 'Wednesday');
  assert.equal(PillDate.format(WED, 'weather', 'en'), '');
  assert.equal(PillDate.format(WED, 'countdown', 'en'), ''); // countdown: limits-format.js fills it in
});

test('each format in Turkish', () => {
  assert.equal(PillDate.format(WED, 'short', 'tr'), '4 Kas');
  assert.equal(PillDate.format(WED, 'weekday', 'tr'), '4 Kas Çar');
  assert.equal(PillDate.format(WED, 'numeric', 'tr'), '04.11');
  assert.equal(PillDate.format(WED, 'weekdayOnly', 'tr'), 'Çarşamba');
  assert.equal(PillDate.format(SAT, 'weekdayOnly', 'tr'), 'Cumartesi');
  assert.equal(PillDate.format(WED, 'weather', 'tr'), '');
});

test('no commas, trailing dots or double spaces reach the pill', () => {
  for (let day = 1; day <= 14; day += 1) {
    const d = new Date(2026, 8, day);
    for (const lang of ['en', 'tr']) {
      for (const f of PillDate.FORMATS) {
        const text = PillDate.format(d, f, lang);
        assert.doesNotMatch(text, /,|\.$|\s{2}|^\s|\s$/, `${lang} ${f} ${text}`);
      }
    }
  }
});

test('the date changes at midnight', () => {
  const before = new Date(2026, 10, 3, 23, 59, 59);
  const after = new Date(2026, 10, 4, 0, 0, 0);
  assert.equal(PillDate.format(before, 'weekday', 'en'), 'Tue 3 Nov');
  assert.equal(PillDate.format(after, 'weekday', 'en'), 'Wed 4 Nov');
});

test('unknown formats fall back to short; bad dates give an empty string', () => {
  assert.equal(PillDate.format(WED, 'iso', 'en'), '4 Nov');
  assert.equal(PillDate.format(WED, undefined, 'tr'), '4 Kas');
  assert.equal(PillDate.format(new Date(NaN), 'short', 'en'), '');
  assert.equal(PillDate.format(null, 'short', 'en'), '');
  assert.equal(PillDate.normalizeFormat('weather'), 'weather');
  assert.equal(PillDate.normalizeFormat('nope'), 'short');
});

test('countdown is a known format that shows no date of its own', () => {
  assert.ok(PillDate.FORMATS.includes('countdown'));
  assert.equal(PillDate.FORMATS[PillDate.FORMATS.length - 1], 'countdown');
  assert.equal(PillDate.format(WED, 'countdown', 'tr'), '');
  assert.equal(PillDate.normalizeFormat('countdown'), 'countdown');
});

test('spoken date is the full date for screen readers', () => {
  assert.equal(PillDate.spoken(WED, 'en'), 'Wednesday 4 November');
  assert.equal(PillDate.spoken(WED, 'tr'), '4 Kasım Çarşamba');
});
