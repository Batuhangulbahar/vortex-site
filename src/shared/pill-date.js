'use strict';
// Date next to the clock on the closed pill. Shared by the renderer (<script>, exposes
// window.VortexPillDate) and the tests (require). No Electron, no DOM.
//
// Formats (config key "pillDate"):
//   short        "3 Nov"       / "3 Kas"
//   weekday      "Tue 3 Nov"   / "3 Kas Sal"
//   numeric      "03/11"       / "03.11"  (day first in both)
//   weekdayOnly  "Tuesday"     / "Salı"
//   weather      no date: the pill shows the weather instead (the pre-v0.5 look)
//   countdown    no date: the nearest limit renewal counts down instead (limits-format.js)
// English uses en-GB (day before month), like the date in the panel's top strip.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexPillDate = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const FORMATS = ['short', 'weekday', 'numeric', 'weekdayOnly', 'weather', 'countdown'];
  const DEFAULT_FORMAT = 'short';

  const OPTIONS = {
    short: { day: 'numeric', month: 'short' },
    weekday: { weekday: 'short', day: 'numeric', month: 'short' },
    weekdayOnly: { weekday: 'long' },
    // For screen readers: the whole date, whatever the visible format.
    spoken: { weekday: 'long', day: 'numeric', month: 'long' }
  };

  // Intl.DateTimeFormat objects are slow to build; one per language + format + time zone is
  // enough. Each one keeps the time zone it was built in, so the zone is part of the key: after
  // the OS zone changes (travel, a manual change) the date follows the clock again. The zone is
  // looked up at most once a minute (the pill is re-rendered on the minute).
  const cache = new Map();
  let zone = '';
  let zoneAt = -Infinity;

  function currentZone() {
    const now = Date.now();
    if (now - zoneAt >= 60000 || now < zoneAt) {
      zoneAt = now;
      try {
        zone = new Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {
        zone = '';
      }
    }
    return zone;
  }

  function locale(lang) {
    return lang === 'tr' ? 'tr-TR' : 'en-GB';
  }

  function formatter(lang, format) {
    const key = locale(lang) + '|' + format + '|' + currentZone();
    let f = cache.get(key);
    if (!f) {
      f = new Intl.DateTimeFormat(locale(lang), OPTIONS[format]);
      cache.set(key, f);
    }
    return f;
  }

  function normalizeFormat(format) {
    return FORMATS.includes(format) ? format : DEFAULT_FORMAT;
  }

  // Built by hand: ICU writes Turkish "dd/MM" for this pattern, but "04.11" is the usual form.
  function numeric(date, lang) {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return dd + (lang === 'tr' ? '.' : '/') + mm;
  }

  // The text the pill shows, or '' for 'weather' and 'countdown' (and for an invalid date).
  function format(date, fmt, lang) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
    const f = normalizeFormat(fmt);
    if (f === 'weather' || f === 'countdown') return ''; // countdown: the renderer asks limits-format.js
    if (f === 'numeric') return numeric(date, lang);
    try {
      // "Tue, 3 Nov" -> "Tue 3 Nov"; "Sal." style trailing dots are dropped. Single spaces only.
      return formatter(lang, f).format(date).replace(/,/g, '').replace(/\.$/, '').replace(/\s+/g, ' ').trim();
    } catch {
      return numeric(date, lang);
    }
  }

  // "Tuesday 3 November" / "3 Kasım Salı" (for aria-label).
  function spoken(date, lang) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
    try {
      return formatter(lang, 'spoken').format(date).replace(/,/g, '');
    } catch {
      return date.toDateString();
    }
  }

  return { FORMATS, DEFAULT_FORMAT, format, spoken, normalizeFormat };
});
