'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Weather = require('../src/renderer/weather-icons.js');

test('familyForCode maps WMO codes to icon families', () => {
  const cases = {
    0: 'clear', 1: 'partly', 2: 'partly', 3: 'cloudy', 45: 'fog', 48: 'fog', 51: 'drizzle', 57: 'drizzle',
    61: 'rain', 65: 'rain', 67: 'rain', 80: 'rain', 82: 'rain', 71: 'snow', 77: 'snow', 85: 'snow', 86: 'snow',
    95: 'storm', 96: 'storm', 99: 'storm'
  };
  for (const [code, family] of Object.entries(cases)) assert.equal(Weather.familyForCode(Number(code)), family, 'code ' + code);
  assert.equal(Weather.familyForCode(42), null);
  assert.equal(Weather.familyForCode('x'), null);
  assert.equal(Weather.familyForCode(null), null);
});

test('iconKey adds day/night variants only to clear and partly', () => {
  assert.equal(Weather.iconKey('clear', true), 'clear-day');
  assert.equal(Weather.iconKey('clear', false), 'clear-night');
  assert.equal(Weather.iconKey('partly', 0), 'partly-night');
  assert.equal(Weather.iconKey('partly', 1), 'partly-day');
  assert.equal(Weather.iconKey('rain', false), 'rain');
  assert.equal(Weather.iconKey('storm', true), 'storm');
  assert.equal(Weather.iconKey('clear-night', true), 'clear-night', 'already suffixed keys pass through');
  assert.equal(Weather.iconKey('partly_day', false), 'partly-day');
  assert.equal(Weather.iconKey('CLOUDY'), 'cloudy');
});

test('iconKey falls back to the weather code, then to cloudy', () => {
  assert.equal(Weather.iconKey(undefined, false, 0), 'clear-night');
  assert.equal(Weather.iconKey('', true, 63), 'rain');
  assert.equal(Weather.iconKey('<img>', true, 73), 'snow');
  assert.equal(Weather.iconKey(null, true, null), 'cloudy');
  for (const key of Weather.KEYS) assert.ok(/^[a-z-]+$/.test(key));
  assert.equal(Weather.KEYS.length, 10);
});

test('conditionKey prefers the exact code, then the icon family', () => {
  assert.equal(Weather.conditionKey(0), 'weather.cond.clear');
  assert.equal(Weather.conditionKey(65), 'weather.cond.heavyRain');
  assert.equal(Weather.conditionKey(99), 'weather.cond.thunderstormHail');
  assert.equal(Weather.conditionKey(null, 'snow'), 'weather.cond.snow');
  assert.equal(Weather.conditionKey(1234, 'partly-night'), 'weather.cond.partlyCloudy');
  assert.equal(Weather.conditionKey(undefined, undefined), 'weather.cond.unknown');
});
