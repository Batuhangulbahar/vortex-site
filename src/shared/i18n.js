'use strict';
// Tiny i18n helper shared by main (require) and renderer (<script>, exposes window.VortexI18n).
// Dictionaries are flat: { "tray.show": "Show island", ... } per language.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexI18n = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const LANGUAGES = ['en', 'tr'];
  const FALLBACK = 'en';

  function interpolate(text, params) {
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name) => {
      if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
      const value = params[name];
      return value == null ? '' : String(value);
    });
  }

  function lookup(dict, key) {
    if (!dict || typeof dict !== 'object') return undefined;
    const value = dict[key];
    return typeof value === 'string' ? value : undefined;
  }

  // 'tr' when explicitly chosen, or when on auto (null/undefined/'auto') and the OS locale is Turkish.
  function resolveLanguage(setting, osLocale) {
    if (setting === 'tr') return 'tr';
    if (setting === 'en') return 'en';
    const locale = String(osLocale || '').toLowerCase();
    return locale.startsWith('tr') ? 'tr' : 'en';
  }

  function createI18n(dict) {
    const dicts = dict && typeof dict === 'object' ? dict : {};
    function t(lang, key, params) {
      const text = lookup(dicts[lang], key) ?? lookup(dicts[FALLBACK], key) ?? String(key);
      return interpolate(text, params);
    }
    return {
      t,
      has: (lang, key) => lookup(dicts[lang], key) !== undefined,
      languages: LANGUAGES.slice(),
      dictionaries: dicts
    };
  }

  // Node only: read the bundled locale files.
  function loadLocales() {
    if (typeof require !== 'function') return {};
    const path = require('node:path');
    const fs = require('node:fs');
    const out = {};
    for (const lang of LANGUAGES) {
      try {
        out[lang] = JSON.parse(fs.readFileSync(path.join(__dirname, 'locales', lang + '.json'), 'utf8'));
      } catch {
        out[lang] = {};
      }
    }
    return out;
  }

  // Node convenience: an i18n instance with the bundled dictionaries.
  function createDefault() {
    return createI18n(loadLocales());
  }

  return { LANGUAGES, createI18n, resolveLanguage, interpolate, loadLocales, createDefault };
});
