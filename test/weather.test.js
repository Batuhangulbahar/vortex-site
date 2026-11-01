'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createWeather, iconFor, iconGroup, parseForecast, parseGeocode, parseIpLocation,
  geocodeUrl, forecastUrl, ICON_KEYS, REFRESH_MS, STALE_MS
} = require('../src/main/weather');

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);

// Canned answers in the real API shapes (values made up).
const FORECAST = {
  latitude: 10.25,
  longitude: 20.5,
  timezone: 'Etc/GMT',
  current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h', relative_humidity_2m: '%' },
  current: {
    time: '2026-11-01T12:00',
    interval: 900,
    temperature_2m: 14.4,
    apparent_temperature: 12.6,
    weather_code: 3,
    is_day: 1,
    wind_speed_10m: 11.5,
    relative_humidity_2m: 81
  },
  daily: {
    time: ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'],
    weather_code: [61, 0, 2, 95],
    temperature_2m_max: [15.2, 17.6, 16.4, 12.5],
    temperature_2m_min: [9.1, 8.4, 10.5, 7.49]
  }
};

const IPWHO = {
  ip: '192.0.2.1', success: true, type: 'IPv4', country: 'Testland', country_code: 'TL',
  region: 'Test Region', city: 'Sample City', latitude: 10.25, longitude: 20.5
};

const GEOCODE = {
  results: [
    { id: 1, name: 'Sample City', latitude: 10.25, longitude: 20.5, country: 'Testland', admin1: 'North' },
    { id: 2, name: 'Sample City', latitude: -33.5, longitude: 151.25, country: 'Otherland', admin1: 'South' },
    { id: 3, name: 'Broken', latitude: 'x', longitude: 2 },
    { id: 4, name: 'Out of range', latitude: 95, longitude: 2, country: 'Nowhere' }
  ],
  generationtime_ms: 0.5
};

function response(body, { ok = true, status = 200, url, badJson = false } = {}) {
  return {
    ok,
    status,
    url,
    async json() {
      if (badJson) throw new SyntaxError('Unexpected token');
      return JSON.parse(JSON.stringify(body));
    }
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-weather-'));
}

function fakeTimers() {
  let t = T0;
  const intervals = [];
  return {
    now: () => t,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval(fn, ms) { const h = { fn, ms, cleared: false }; intervals.push(h); return h; },
    clearInterval(h) { if (h) h.cleared = true; },
    advance(ms) { t += ms; },
    intervals
  };
}

// routes: { ip, forecast, geocode } each a function(url) -> response | throws
function setup({ cfg = {}, lang = 'en', routes = {}, dir = tempDir() } = {}) {
  const config = { weatherCity: null, weatherAutoLocation: true, ...cfg };
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith('https://ipwho.is/')) return (routes.ip || (() => response(IPWHO)))(url);
    if (url.startsWith('https://api.open-meteo.com/v1/forecast')) return (routes.forecast || (() => response(FORECAST)))(url);
    if (url.startsWith('https://geocoding-api.open-meteo.com/v1/search')) return (routes.geocode || (() => response(GEOCODE)))(url);
    throw new Error('unexpected url ' + url);
  };
  const timers = fakeTimers();
  let language = lang;
  const w = createWeather({
    getConfig: () => config,
    getLanguage: () => language,
    dataDir: dir,
    fetch,
    timers
  });
  let changes = 0;
  w.on('change', () => { changes += 1; });
  return {
    w, config, calls, timers, dir,
    setLang(l) { language = l; },
    changes: () => changes,
    count: (prefix) => calls.filter((c) => c.url.startsWith(prefix)).length
  };
}

const CITY = { name: 'Sample City', country: 'Testland', latitude: 10.25, longitude: 20.5 };

test('every WMO code group maps to an icon key, with day/night for clear and partly', () => {
  const groups = {
    clear: [0], partly: [1, 2], cloudy: [3], fog: [45, 48],
    drizzle: [51, 53, 55, 56, 57],
    rain: [61, 63, 65, 66, 67, 80, 81, 82],
    snow: [71, 73, 75, 77, 85, 86],
    storm: [95, 96, 99]
  };
  for (const [group, codes] of Object.entries(groups)) {
    for (const code of codes) {
      assert.equal(iconGroup(code), group, `code ${code}`);
      if (group === 'clear' || group === 'partly') {
        assert.equal(iconFor(code, true), `${group}-day`);
        assert.equal(iconFor(code, false), `${group}-night`);
      } else {
        assert.equal(iconFor(code, true), group);
        assert.equal(iconFor(code, false), group, 'no night variant');
      }
    }
  }
  assert.equal(iconFor(42, true), 'cloudy', 'unknown codes fall back to cloudy');
  assert.equal(iconFor(0), 'clear-day', 'default is day');
  const produced = new Set();
  for (let code = 0; code < 100; code += 1) { produced.add(iconFor(code, true)); produced.add(iconFor(code, false)); }
  assert.deepEqual([...produced].sort(), [...ICON_KEYS].sort());
});

test('parseForecast rounds values, keeps units and maps day/night', () => {
  const { current, daily } = parseForecast(FORECAST);
  assert.deepEqual(current, { temp: 14, feels: 13, code: 3, icon: 'cloudy', isDay: true, wind: 12, humidity: 81 });
  assert.deepEqual(daily, [
    { date: '2026-11-01', icon: 'rain', code: 61, max: 15, min: 9 },
    { date: '2026-11-02', icon: 'clear-day', code: 0, max: 18, min: 8 },
    { date: '2026-11-03', icon: 'partly-day', code: 2, max: 16, min: 11 },
    { date: '2026-11-04', icon: 'storm', code: 95, max: 13, min: 7 }
  ]);
  const night = parseForecast({ ...FORECAST, current: { ...FORECAST.current, weather_code: 0, is_day: 0 } });
  assert.equal(night.current.icon, 'clear-night');
  assert.equal(night.current.isDay, false);
  const partlyNight = parseForecast({ ...FORECAST, current: { ...FORECAST.current, weather_code: 2, is_day: 0 } });
  assert.equal(partlyNight.current.icon, 'partly-night');
});

test('parseForecast rejects missing data and skips broken days', () => {
  assert.throws(() => parseForecast({}), { code: 'parse' });
  assert.throws(() => parseForecast({ current: { temperature_2m: 'warm', weather_code: 1 } }), { code: 'parse' });
  const partial = parseForecast({
    current: { temperature_2m: 1, weather_code: 71, is_day: 1 },
    daily: { time: ['2026-11-01', 'bad', '2026-11-03'], weather_code: [71, 71, null], temperature_2m_max: [2, 2, 2], temperature_2m_min: [0, 0, 0] }
  });
  assert.equal(partial.current.icon, 'snow');
  assert.equal(partial.current.feels, null);
  assert.equal(partial.daily.length, 1);
});

test('URLs use HTTPS, the spec fields and the language parameter', () => {
  assert.equal(
    forecastUrl(CITY),
    'https://api.open-meteo.com/v1/forecast?latitude=10.25&longitude=20.5'
      + '&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=4'
  );
  assert.equal(geocodeUrl('İzmir & co', 'tr'),
    'https://geocoding-api.open-meteo.com/v1/search?name=%C4%B0zmir%20%26%20co&count=5&language=tr&format=json');
  assert.match(geocodeUrl('Paris', 'en'), /&language=en&/);
  assert.match(geocodeUrl('Paris', 'de'), /&language=en&/, 'only tr or en');
});

test('parseGeocode keeps valid places only; parseIpLocation needs success and coordinates', () => {
  assert.deepEqual(parseGeocode(GEOCODE), [
    { name: 'Sample City', country: 'Testland', latitude: 10.25, longitude: 20.5, admin1: 'North' },
    { name: 'Sample City', country: 'Otherland', latitude: -33.5, longitude: 151.25, admin1: 'South' }
  ]);
  assert.deepEqual(parseGeocode({}), []);
  assert.deepEqual(parseIpLocation(IPWHO), { name: 'Sample City', country: 'Testland', latitude: 10.25, longitude: 20.5 });
  assert.equal(parseIpLocation({ ...IPWHO, city: '' }).name, 'Test Region');
  assert.throws(() => parseIpLocation({ success: false, message: 'Reserved range' }), { code: 'location' });
  assert.throws(() => parseIpLocation({ success: true, city: 'X' }), { code: 'location' });
});

test('a configured city is fetched, reported and cached', async () => {
  const s = setup({ cfg: { weatherCity: CITY } });
  s.w.start();
  const state = await s.w.refresh();
  assert.equal(s.count('https://ipwho.is/'), 0, 'no IP lookup when a city is set');
  assert.equal(s.count('https://api.open-meteo.com/'), 1, 'start and refresh share one request');
  assert.equal(state.status, 'ok');
  assert.equal(state.stale, false);
  assert.equal(state.updatedAt, T0);
  assert.deepEqual(state.location, { name: 'Sample City', country: 'Testland' });
  assert.equal(state.current.temp, 14);
  assert.equal(state.daily.length, 4);
  assert.equal(state.error, null);
  for (const c of s.calls) assert.match(c.url, /^https:\/\//);
  const cache = JSON.parse(fs.readFileSync(path.join(s.dir, 'weather.json'), 'utf8'));
  assert.equal(cache.source, 'city');
  assert.equal(cache.updatedAt, T0);
  assert.ok(s.changes() >= 2);
  s.w.stop();
});

test('auto location uses ipwho.is once per app start', async () => {
  const s = setup();
  s.w.start();
  const state = await s.w.refresh();
  assert.equal(state.status, 'ok');
  assert.deepEqual(state.location, { name: 'Sample City', country: 'Testland' });
  await s.w.refresh();
  await s.w.refresh();
  assert.equal(s.count('https://ipwho.is/'), 1);
  assert.equal(s.count('https://api.open-meteo.com/'), 3);
  const forecastCall = s.calls.find((c) => c.url.startsWith('https://api.open-meteo.com/'));
  assert.match(forecastCall.url, /latitude=10\.25&longitude=20\.5/);
  s.w.stop();
});

test('no city and auto location off gives no-location without any request', async () => {
  const s = setup({ cfg: { weatherAutoLocation: false } });
  s.w.start();
  const state = await s.w.refresh();
  assert.deepEqual(state, { status: 'no-location', updatedAt: null, stale: false, location: null, current: null, daily: [], error: null });
  assert.equal(s.calls.length, 0);
  s.w.stop();
});

test('errors without data report status error with a code', async () => {
  const cases = [
    [{ forecast: () => { throw new Error('ECONNRESET'); } }, 'network'],
    [{ forecast: () => response({}, { ok: false, status: 500 }) }, 'http'],
    [{ forecast: () => response(null, { badJson: true }) }, 'parse'],
    [{ forecast: () => response({ nope: 1 }) }, 'parse'],
    [{ forecast: () => response(FORECAST, { url: 'http://api.open-meteo.com/v1/forecast' }) }, 'insecure']
  ];
  for (const [routes, code] of cases) {
    const s = setup({ cfg: { weatherCity: CITY }, routes });
    s.w.start();
    const state = await s.w.refresh();
    assert.equal(state.status, 'error', code);
    assert.equal(state.error, code);
    assert.equal(state.current, null);
    assert.deepEqual(state.location, { name: 'Sample City', country: 'Testland' });
    s.w.stop();
  }
  const ipFail = setup({ routes: { ip: () => response({ success: false, message: 'Reserved range' }) } });
  ipFail.w.start();
  const state = await ipFail.w.refresh();
  assert.equal(state.status, 'error');
  assert.equal(state.error, 'location');
  assert.equal(ipFail.count('https://api.open-meteo.com/'), 0);
  ipFail.w.stop();
});

test('the state is loading while the first request is in flight', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ cfg: { weatherCity: CITY }, routes: { forecast: async () => { await gate; return response(FORECAST); } } });
  assert.equal(s.w.getState().status, 'loading');
  s.w.start();
  assert.equal(s.w.getState().status, 'loading');
  release();
  assert.equal((await s.w.refresh()).status, 'ok');
  s.w.stop();
});

test('a cached result shows at once and turns stale after 2 hours', async () => {
  const dir = tempDir();
  const first = setup({ cfg: { weatherCity: CITY }, dir });
  first.w.start();
  await first.w.refresh();
  first.w.stop();

  // Next app start: the network is down.
  const second = setup({ cfg: { weatherCity: CITY }, dir, routes: { forecast: () => { throw new Error('offline'); } } });
  second.timers.advance(STALE_MS - 1000);
  second.w.start();
  let state = second.w.getState();
  assert.equal(state.status, 'ok');
  assert.equal(state.updatedAt, T0);
  assert.equal(state.stale, false);
  state = await second.w.refresh();
  assert.equal(state.status, 'ok', 'old data stays visible after a failed refresh');
  assert.equal(state.error, 'network');
  second.timers.advance(2000);
  state = second.w.getState();
  assert.equal(state.stale, true);
  assert.equal(state.current.temp, 14);
  second.w.stop();
});

test('a cache for another city or a corrupt cache is not shown', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'weather.json'), JSON.stringify({
    source: 'city', updatedAt: T0, location: { name: 'Elsewhere', country: 'X', latitude: 1, longitude: 2 },
    current: { temp: 30, code: 0, isDay: true }, daily: []
  }));
  const pending = new Promise(() => {});
  const s = setup({ cfg: { weatherCity: CITY }, dir, routes: { forecast: () => pending } });
  s.w.start();
  assert.equal(s.w.getState().status, 'loading');
  assert.deepEqual(s.w.getState().location, { name: 'Sample City', country: 'Testland' });
  s.w.stop();

  const dir2 = tempDir();
  fs.writeFileSync(path.join(dir2, 'weather.json'), '{ not json');
  const s2 = setup({ cfg: { weatherCity: CITY }, dir: dir2, routes: { forecast: () => pending } });
  assert.doesNotThrow(() => s2.w.start());
  assert.equal(s2.w.getState().status, 'loading');
  s2.w.stop();

  const dir3 = tempDir();
  fs.writeFileSync(path.join(dir3, 'weather.json'), JSON.stringify({
    source: 'city', updatedAt: T0, location: CITY, current: { temp: '<img>', code: 0 }, daily: []
  }));
  const s3 = setup({ cfg: { weatherCity: CITY }, dir: dir3, routes: { forecast: () => pending } });
  s3.w.start();
  assert.equal(s3.w.getState().current, null, 'tampered values are rejected');
  s3.w.stop();
});

test('when ipwho.is is unreachable the last auto location from the cache is used', async () => {
  const dir = tempDir();
  const first = setup({ dir });
  first.w.start();
  await first.w.refresh();
  first.w.stop();
  const second = setup({ dir, routes: { ip: () => { throw new Error('offline'); } } });
  second.timers.advance(HOUR);
  second.w.start();
  const state = await second.w.refresh();
  assert.equal(state.status, 'ok');
  assert.equal(state.updatedAt, T0 + HOUR, 'fresh forecast for the cached place');
  assert.equal(second.count('https://api.open-meteo.com/'), 1);
  second.w.stop();
});

test('refreshes every 15 minutes and stop clears the timer', async () => {
  const s = setup({ cfg: { weatherCity: CITY } });
  s.w.start();
  await s.w.refresh();
  assert.equal(s.timers.intervals.length, 1);
  assert.equal(s.timers.intervals[0].ms, REFRESH_MS);
  assert.equal(REFRESH_MS, 15 * 60 * 1000);
  s.timers.advance(REFRESH_MS);
  s.timers.intervals[0].fn();
  const state = await s.w.refresh();
  assert.equal(s.count('https://api.open-meteo.com/'), 2);
  assert.equal(state.updatedAt, T0 + REFRESH_MS);
  s.w.start(); // no second timer
  assert.equal(s.timers.intervals.length, 1);
  s.w.stop();
  assert.equal(s.timers.intervals[0].cleared, true);
});

test('changing the city refreshes; a change during a request re-runs it', async () => {
  let release;
  let gate = new Promise((r) => { release = r; });
  const s = setup({ cfg: { weatherCity: CITY }, routes: { forecast: async () => { await gate; return response(FORECAST); } } });
  s.w.start();
  const other = { name: 'Other', country: 'Otherland', latitude: -33.5, longitude: 151.25 };
  s.config.weatherCity = other;
  s.w.applyConfig();
  release();
  const state = await s.w.refresh();
  assert.equal(state.status, 'ok');
  assert.deepEqual(state.location, { name: 'Other', country: 'Otherland' });
  const urls = s.calls.map((c) => c.url);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /latitude=-33\.5&longitude=151\.25/);

  gate = Promise.resolve();
  s.config.weatherCity = null;
  s.config.weatherAutoLocation = false;
  s.w.applyConfig();
  assert.equal(s.w.getState().status, 'no-location');
  s.config.weatherAutoLocation = true;
  s.w.applyConfig();
  const auto = await s.w.refresh();
  assert.equal(auto.status, 'ok');
  assert.equal(s.count('https://ipwho.is/'), 1);
  s.w.stop();
});

test('search uses the UI language, validates the query and never throws', async () => {
  const s = setup({ lang: 'tr' });
  const places = await s.w.search('  Sample City ');
  assert.equal(places.length, 2);
  assert.match(s.calls[0].url, /^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?name=Sample%20City&count=5&language=tr&format=json$/);
  s.setLang('en');
  await s.w.search('Sample');
  assert.match(s.calls[1].url, /&language=en&/);
  assert.deepEqual(await s.w.search('a'), []);
  assert.deepEqual(await s.w.search(42), []);
  assert.deepEqual(await s.w.search('x'.repeat(101)), []);
  assert.equal(s.calls.length, 2);

  const broken = setup({ routes: { geocode: () => { throw new Error('offline'); } } });
  assert.deepEqual(await broken.w.search('Sample'), []);
  const empty = setup({ routes: { geocode: () => response({ generationtime_ms: 1 }) } });
  assert.deepEqual(await empty.w.search('Zzzz'), []);

  const explicit = setup({ lang: 'en' });
  await explicit.w.search('Sample', 'tr');
  assert.match(explicit.calls[0].url, /&language=tr&/, 'an explicit lang argument wins');
  await explicit.w.search('Sample', 'xx');
  assert.match(explicit.calls[1].url, /&language=en&/);
});

test('main.js option and method names are accepted (getLang, onConfigChange)', async () => {
  const calls = [];
  const config = { weatherCity: null, weatherAutoLocation: false };
  const w = createWeather({
    getConfig: () => config,
    getLang: () => 'tr',
    fetch: async (url) => { calls.push(url); return response(url.includes('geocoding') ? GEOCODE : FORECAST); },
    timers: fakeTimers()
  });
  await w.search('Sample');
  assert.match(calls[0], /&language=tr&/);
  w.start();
  assert.equal(w.getState().status, 'no-location');
  config.weatherCity = CITY;
  w.onConfigChange();
  assert.equal((await w.refresh()).status, 'ok');
  w.stop();
});

test('requests carry an abort signal for the timeout', async () => {
  const s = setup({ cfg: { weatherCity: CITY } });
  await s.w.refresh();
  assert.ok(s.calls[0].init.signal, 'signal passed');
  assert.equal(s.calls[0].init.method, 'GET');
});

test('setData shows fake data for smoke mode without any request', async () => {
  const s = setup({ cfg: { weatherAutoLocation: false } });
  s.w.setData({
    location: { name: 'İstanbul', country: 'Türkiye' },
    current: { temp: 14, feels: 12, code: 2, isDay: false, wind: 9, humidity: 70 },
    daily: [{ date: '2026-11-01', code: 61, max: 15, min: 9 }, { date: '2026-11-02', code: 0, max: 17, min: 8 }]
  });
  const state = s.w.getState();
  assert.equal(state.status, 'ok');
  assert.deepEqual(state.location, { name: 'İstanbul', country: 'Türkiye' });
  assert.equal(state.current.icon, 'partly-night');
  assert.deepEqual(state.daily.map((d) => d.icon), ['rain', 'clear-day']);
  await s.w.refresh();
  assert.equal(s.calls.length, 0);
  assert.ok(!fs.existsSync(path.join(s.dir, 'weather.json')), 'fake data is not cached');
});

test('a failed refresh is retried after 30 s, 1 min, 2 min, 5 min; success and stop clear the retry', async () => {
  const { RETRY_MS } = require('../src/main/weather');
  assert.deepEqual(RETRY_MS, [30000, 60000, 120000, 300000]);
  let online = false;
  const timeouts = [];
  const timers = fakeTimers();
  timers.setTimeout = (fn, ms) => { const h = { fn, ms, cleared: false }; timeouts.push(h); return h; };
  timers.clearTimeout = (h) => { if (h) h.cleared = true; };
  const config = { weatherCity: CITY, weatherAutoLocation: true };
  const w = createWeather({
    getConfig: () => config,
    getLanguage: () => 'en',
    fetch: async (url) => {
      if (!online) throw new TypeError('fetch failed');
      return response(url.includes('geocoding') ? GEOCODE : FORECAST);
    },
    timers
  });
  const retries = () => timeouts.filter((h) => RETRY_MS.includes(h.ms));
  const pending = () => retries().filter((h) => !h.cleared && !h.fired);
  const fire = async () => {
    const [h] = pending();
    h.fired = true;
    h.fn();
    await w.refresh();
  };

  w.start();
  await w.refresh();
  assert.equal(w.getState().status, 'error');
  assert.deepEqual(pending().map((h) => h.ms), [30000]);
  await fire();
  assert.deepEqual(pending().map((h) => h.ms), [60000]);
  await fire();
  await fire();
  assert.deepEqual(pending().map((h) => h.ms), [300000]);
  await fire();
  assert.equal(pending().length, 0, 'after 5 min only the normal 15 min timer is left');

  online = true;
  timers.intervals[0].fn();
  assert.equal((await w.refresh()).status, 'ok');
  online = false;
  timers.advance(REFRESH_MS);
  timers.intervals[0].fn();
  await w.refresh();
  assert.deepEqual(pending().map((h) => h.ms), [30000], 'a new failure starts the backoff again');
  online = true;
  await fire();
  assert.equal(w.getState().status, 'ok');
  assert.equal(pending().length, 0);

  online = false;
  timers.advance(REFRESH_MS);
  timers.intervals[0].fn();
  await w.refresh();
  assert.equal(pending().length, 1);
  w.stop();
  assert.equal(pending().length, 0, 'stop clears the retry');
});

test('wake refreshes after sleep but not when the data is fresh', async () => {
  const s = setup({ cfg: { weatherCity: CITY } });
  s.w.start();
  await s.w.refresh();
  assert.equal(s.count('https://api.open-meteo.com/'), 1);
  await s.w.wake();
  assert.equal(s.count('https://api.open-meteo.com/'), 1, 'a quick lock/unlock makes no request');
  s.timers.advance(HOUR);
  const state = await s.w.wake();
  assert.equal(s.count('https://api.open-meteo.com/'), 2);
  assert.equal(state.updatedAt, T0 + HOUR);
  s.w.stop();
});
