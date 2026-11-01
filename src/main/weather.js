'use strict';

// Weather for the island from Open-Meteo (no API key). Electron-free so plain Node can test it.
//
// createWeather({ getConfig, getLanguage? (or getLang), dataDir?, fetch?, timers?, refreshMs?, staleMs?, timeoutMs? })
// returns an EventEmitter with:
//   start() / stop()       load the cache, refresh now and then every 15 min / stop the timers
//                          (a failed refresh is retried after 30 s, 1 min, 2 min and 5 min)
//   refresh()              Promise<state>; concurrent calls share one request
//   wake()                 after resume / unlock: restart the retry backoff and refresh now
//   search(query, lang?)   Promise<[{name, country, admin1, latitude, longitude}]>, [] on any error
//   applyConfig()          call after weatherCity / weatherAutoLocation change (alias onConfigChange)
//   setData(data)          smoke mode: show fake data, no network
//   getState()             { status, updatedAt, stale, location, current, daily, error }
//   events: 'change' (no payload)
//
// Location: config.weatherCity {name, country, latitude, longitude}; when unset and
// weatherAutoLocation is not false, an approximate location from https://ipwho.is/ (once per app
// start; a failed lookup is retried on the next refresh, and the last auto location in the cache is
// used meanwhile). HTTPS only.
//
// Icons: WMO weather codes map to clear, partly, cloudy, fog, drizzle, rain, snow, storm. clear and
// partly carry the day/night variant in the key itself: 'clear-day', 'clear-night', 'partly-day',
// 'partly-night'. Daily forecast icons always use the day variant. Units: degrees C, km/h, %.

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const REFRESH_MS = 15 * 60 * 1000;
// After a failed refresh (no network yet at login, Wi-Fi still reconnecting after sleep) try again
// sooner than the 15 min timer: 30 s, 1 min, 2 min, 5 min, then only the normal timer.
const RETRY_MS = [30 * 1000, 60 * 1000, 2 * 60 * 1000, 5 * 60 * 1000];
const WAKE_FRESH_MS = 5 * 60 * 1000;
const STALE_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;
const CACHE_FILE = 'weather.json';
const NAME_MAX = 80;

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const IP_URL = 'https://ipwho.is/';
const CURRENT_FIELDS = 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m';
const DAILY_FIELDS = 'weather_code,temperature_2m_max,temperature_2m_min';

const ICON_KEYS = [
  'clear-day', 'clear-night', 'partly-day', 'partly-night',
  'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'
];

// WMO 4677 subset used by Open-Meteo.
function iconGroup(code) {
  switch (code) {
    case 0:
      return 'clear';
    case 1: // mainly clear
    case 2:
      return 'partly';
    case 3:
      return 'cloudy';
    case 45:
    case 48:
      return 'fog';
    case 51: case 53: case 55: case 56: case 57:
      return 'drizzle';
    case 61: case 63: case 65: case 66: case 67:
    case 80: case 81: case 82:
      return 'rain';
    case 71: case 73: case 75: case 77:
    case 85: case 86:
      return 'snow';
    case 95: case 96: case 99:
      return 'storm';
    default:
      return 'cloudy';
  }
}

function iconFor(code, isDay = true) {
  const group = iconGroup(code);
  if (group === 'clear' || group === 'partly') return `${group}-${isDay ? 'day' : 'night'}`;
  return group;
}

function errorWithCode(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function cleanName(value) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').trim();
  return s.length > NAME_MAX ? s.slice(0, NAME_MAX) : s;
}

// {name, country, latitude, longitude} or null.
function normalizePlace(place) {
  if (!place || typeof place !== 'object') return null;
  const latitude = num(place.latitude);
  const longitude = num(place.longitude);
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  const name = cleanName(place.name);
  if (!name) return null;
  return { name, country: cleanName(place.country), latitude, longitude };
}

function placeKey(place) {
  return place ? `${place.latitude.toFixed(3)},${place.longitude.toFixed(3)}` : '';
}

function langParam(lang) {
  return lang === 'tr' ? 'tr' : 'en';
}

function geocodeUrl(query, lang) {
  return `${GEOCODE_URL}?name=${encodeURIComponent(query)}&count=5&language=${langParam(lang)}&format=json`;
}

function forecastUrl(place) {
  return `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}`
    + `&current=${CURRENT_FIELDS}&daily=${DAILY_FIELDS}&timezone=auto&forecast_days=4`;
}

function parseGeocode(json) {
  const results = json && Array.isArray(json.results) ? json.results : [];
  const places = [];
  for (const r of results) {
    const place = normalizePlace(r);
    if (!place) continue;
    places.push({ ...place, admin1: cleanName(r.admin1) });
    if (places.length >= 5) break;
  }
  return places;
}

function parseIpLocation(json) {
  if (!json || typeof json !== 'object' || json.success === false) throw errorWithCode('location');
  const place = normalizePlace({
    name: json.city || json.region,
    country: json.country,
    latitude: json.latitude,
    longitude: json.longitude
  });
  if (!place) throw errorWithCode('location');
  return place;
}

function round(value) {
  const n = num(value);
  return n === null ? null : Math.round(n);
}

function parseForecast(json) {
  const c = json && json.current;
  if (!c || typeof c !== 'object') throw errorWithCode('parse');
  const temp = round(c.temperature_2m);
  const code = num(c.weather_code);
  if (temp === null || code === null) throw errorWithCode('parse');
  const isDay = c.is_day !== 0 && c.is_day !== false;
  const current = {
    temp,
    feels: round(c.apparent_temperature),
    code,
    icon: iconFor(code, isDay),
    isDay,
    wind: round(c.wind_speed_10m),
    humidity: round(c.relative_humidity_2m)
  };
  const d = json.daily || {};
  const daily = [];
  const times = Array.isArray(d.time) ? d.time : [];
  for (let i = 0; i < times.length && daily.length < 4; i += 1) {
    const date = typeof times[i] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(times[i]) ? times[i] : null;
    const dayCode = num(Array.isArray(d.weather_code) ? d.weather_code[i] : null);
    const max = round(Array.isArray(d.temperature_2m_max) ? d.temperature_2m_max[i] : null);
    const min = round(Array.isArray(d.temperature_2m_min) ? d.temperature_2m_min[i] : null);
    if (!date || dayCode === null || max === null || min === null) continue;
    daily.push({ date, icon: iconFor(dayCode, true), code: dayCode, max, min });
  }
  return { current, daily };
}

// Our own stored shape ({current:{temp, feels, code, isDay, wind, humidity}, daily:[{date, code, max,
// min}]}) re-parsed through parseForecast, so a tampered cache file cannot inject odd values.
function parseStored(current, daily) {
  const c = current && typeof current === 'object' ? current : {};
  const days = Array.isArray(daily) ? daily : [];
  return parseForecast({
    current: {
      temperature_2m: c.temp,
      apparent_temperature: c.feels,
      weather_code: c.code,
      is_day: c.isDay === false ? 0 : 1,
      wind_speed_10m: c.wind,
      relative_humidity_2m: c.humidity
    },
    daily: {
      time: days.map((d) => d && d.date),
      weather_code: days.map((d) => d && d.code),
      temperature_2m_max: days.map((d) => d && d.max),
      temperature_2m_min: days.map((d) => d && d.min)
    }
  });
}

function defaultFetch() {
  // In the Electron main process use net.fetch (system certificates); elsewhere the global fetch.
  if (process.versions && process.versions.electron && process.type === 'browser') {
    try {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    } catch { /* fall through */ }
  }
  return globalThis.fetch;
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

function createWeather(options = {}) {
  const {
    getConfig = () => ({}),
    getLanguage = options.getLang || (() => 'en'),
    dataDir = null,
    fetch: injectedFetch = null,
    timers = {},
    refreshMs = REFRESH_MS,
    staleMs = STALE_MS,
    timeoutMs = TIMEOUT_MS
  } = options;
  const setTimer = timers.setTimeout || setTimeout;
  const clearTimer = timers.clearTimeout || clearTimeout;
  const setRepeat = timers.setInterval || setInterval;
  const clearRepeat = timers.clearInterval || clearInterval;
  const now = timers.now || Date.now;
  const cacheFile = dataDir ? path.join(dataDir, CACHE_FILE) : null;

  const emitter = new EventEmitter();
  let data = null; // { location, current, daily, updatedAt, source: 'city'|'auto' }
  let cachedAuto = null; // last auto location from the cache file, used while ipwho.is is unreachable
  let autoLocation = null; // looked up this run
  let loading = false;
  let error = null;
  let inflight = null;
  let rerun = false;
  let interval = null;
  let retryTimer = null;
  let retryCount = 0;
  let started = false;
  let lastSignature = '';
  let smoke = false;

  function config() {
    try { return getConfig() || {}; } catch { return {}; }
  }

  function language() {
    try { return langParam(getLanguage()); } catch { return 'en'; }
  }

  // { mode: 'city'|'auto'|'none', place }
  function wantedLocation() {
    const cfg = config();
    const city = normalizePlace(cfg.weatherCity);
    if (city) return { mode: 'city', place: city };
    if (cfg.weatherAutoLocation === false) return { mode: 'none', place: null };
    return { mode: 'auto', place: autoLocation || cachedAuto };
  }

  function dataMatches(wanted) {
    if (!data) return false;
    if (wanted.mode === 'none') return false;
    if (wanted.mode === 'city') return data.source === 'city' && placeKey(data.location) === placeKey(wanted.place);
    // Auto: any auto result is fine until a fresh lookup says otherwise.
    return data.source === 'auto' && (!autoLocation || placeKey(data.location) === placeKey(autoLocation));
  }

  function snapshot() {
    const wanted = smoke ? { mode: 'city', place: null } : wantedLocation();
    if (wanted.mode === 'none') {
      return { status: 'no-location', updatedAt: null, stale: false, location: null, current: null, daily: [], error: null };
    }
    if (data && (smoke || dataMatches(wanted))) {
      return {
        status: 'ok',
        updatedAt: data.updatedAt,
        stale: now() - data.updatedAt > staleMs,
        location: { name: data.location.name, country: data.location.country },
        current: { ...data.current },
        daily: data.daily.map((d) => ({ ...d })),
        error
      };
    }
    const place = wanted.place;
    return {
      status: loading || (!error && !started) ? 'loading' : 'error',
      updatedAt: null,
      stale: false,
      location: place ? { name: place.name, country: place.country } : null,
      current: null,
      daily: [],
      error
    };
  }

  function notify() {
    const s = snapshot();
    const sig = JSON.stringify(s);
    if (sig === lastSignature) return;
    lastSignature = sig;
    emitter.emit('change');
  }

  function fetchImpl() {
    return injectedFetch || defaultFetch();
  }

  async function getJson(url) {
    if (!/^https:\/\//.test(url)) throw errorWithCode('insecure');
    const f = fetchImpl();
    if (typeof f !== 'function') throw errorWithCode('network');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimer(() => { if (controller) controller.abort(); }, timeoutMs);
    let res;
    try {
      res = await f(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch {
      throw errorWithCode('network');
    } finally {
      clearTimer(timer);
    }
    if (!res || typeof res !== 'object') throw errorWithCode('network');
    if (typeof res.url === 'string' && res.url && !/^https:\/\//.test(res.url)) throw errorWithCode('insecure');
    if (!res.ok) throw errorWithCode('http');
    try {
      return await res.json();
    } catch {
      throw errorWithCode('parse');
    }
  }

  function loadCache() {
    if (!cacheFile) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch {
      return;
    }
    if (!raw || typeof raw !== 'object') return;
    const location = normalizePlace(raw.location);
    const updatedAt = num(raw.updatedAt);
    const source = raw.source === 'city' || raw.source === 'auto' ? raw.source : null;
    if (!location || updatedAt === null || !source || !raw.current || !Array.isArray(raw.daily)) return;
    try {
      const parsed = parseStored(raw.current, raw.daily);
      data = { location, updatedAt, source, current: parsed.current, daily: parsed.daily };
      if (source === 'auto') cachedAuto = location;
    } catch {
      data = null;
    }
  }

  function saveCache() {
    if (!cacheFile || !data || smoke) return;
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      writeAtomic(cacheFile, JSON.stringify(data) + '\n');
    } catch { /* the cache is a convenience */ }
  }

  async function resolvePlace() {
    const wanted = wantedLocation();
    if (wanted.mode !== 'auto') return wanted;
    if (autoLocation) return { mode: 'auto', place: autoLocation };
    try {
      autoLocation = parseIpLocation(await getJson(IP_URL));
      return { mode: 'auto', place: autoLocation };
    } catch (err) {
      // Fall back to the last auto location we know, if any.
      if (cachedAuto) return { mode: 'auto', place: cachedAuto };
      throw err;
    }
  }

  function clearRetry() {
    if (retryTimer !== null) {
      clearTimer(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry() {
    if (!started || smoke || retryTimer !== null || retryCount >= RETRY_MS.length) return;
    const delay = RETRY_MS[retryCount];
    retryCount += 1;
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (started) refresh();
    }, delay);
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  async function runRefresh() {
    const wanted = wantedLocation();
    if (wanted.mode === 'none') {
      clearRetry();
      error = null;
      notify();
      return;
    }
    loading = true;
    notify();
    try {
      const target = await resolvePlace();
      if (target.mode === 'none' || !target.place) return;
      const parsed = parseForecast(await getJson(forecastUrl(target.place)));
      // Ignore the answer if the location changed while we were waiting.
      const after = wantedLocation();
      if (after.mode !== target.mode || (after.mode === 'city' && placeKey(after.place) !== placeKey(target.place))) {
        rerun = true;
        return;
      }
      data = { location: target.place, updatedAt: now(), source: target.mode, ...parsed };
      if (target.mode === 'auto') cachedAuto = target.place;
      error = null;
      retryCount = 0;
      clearRetry();
      saveCache();
    } catch (err) {
      error = (err && typeof err.code === 'string') ? err.code : 'failed';
      scheduleRetry();
    } finally {
      loading = false;
      notify();
    }
  }

  function refresh() {
    if (smoke) return Promise.resolve(snapshot());
    if (inflight) {
      return inflight;
    }
    inflight = (async () => {
      do {
        rerun = false;
        await runRefresh();
      } while (rerun);
      inflight = null;
      return snapshot();
    })();
    return inflight;
  }

  // lang is optional; the configured UI language is used otherwise.
  async function search(query, lang) {
    if (typeof query !== 'string') return [];
    const q = query.trim();
    if (q.length < 2 || q.length > 100) return [];
    try {
      return parseGeocode(await getJson(geocodeUrl(q, lang === 'tr' || lang === 'en' ? lang : language())));
    } catch {
      return [];
    }
  }

  function start() {
    if (started) return;
    started = true;
    loadCache();
    notify();
    refresh();
    interval = setRepeat(() => { refresh(); }, refreshMs);
    if (interval && typeof interval.unref === 'function') interval.unref();
  }

  function stop() {
    started = false;
    clearRetry();
    retryCount = 0;
    if (interval) {
      clearRepeat(interval);
      interval = null;
    }
  }

  // The PC woke up or was unlocked: the data may be hours old and the network may still be coming
  // back, so refresh now with a fresh retry backoff.
  function wake() {
    if (!started || smoke) return Promise.resolve(snapshot());
    // A quick lock/unlock while the data is fresh needs no request.
    if (!error && data && dataMatches(wantedLocation()) && now() - data.updatedAt < WAKE_FRESH_MS) {
      return Promise.resolve(snapshot());
    }
    retryCount = 0;
    clearRetry();
    return refresh();
  }

  function applyConfig() {
    const wanted = wantedLocation();
    error = null;
    notify();
    if (started && !smoke && wanted.mode !== 'none' && !dataMatches(wanted)) {
      // A request already running was started for the old settings: run once more afterwards.
      if (inflight) rerun = true;
      else refresh();
    }
  }

  // fake: { location: {name, country}, current: {temp, feels, code, isDay, wind, humidity},
  //         daily: [{date, code, max, min}], updatedAt? }. Icons are derived from the codes.
  function setData(fake) {
    smoke = true;
    const f = fake || {};
    const loc = f.location || {};
    const location = { name: cleanName(loc.name) || 'Vortex', country: cleanName(loc.country), latitude: 0, longitude: 0 };
    const parsed = parseStored(f.current, f.daily);
    data = { location, updatedAt: num(fake && fake.updatedAt) || now(), source: 'city', ...parsed };
    error = null;
    notify();
  }

  emitter.start = start;
  emitter.stop = stop;
  emitter.refresh = refresh;
  emitter.wake = wake;
  emitter.search = search;
  emitter.applyConfig = applyConfig;
  emitter.onConfigChange = applyConfig; // the name main.js looks for first
  emitter.setData = setData;
  emitter.getState = snapshot;
  return emitter;
}

module.exports = {
  createWeather,
  parseStored,
  iconFor,
  iconGroup,
  parseForecast,
  parseGeocode,
  parseIpLocation,
  geocodeUrl,
  forecastUrl,
  ICON_KEYS,
  REFRESH_MS,
  RETRY_MS,
  STALE_MS
};
