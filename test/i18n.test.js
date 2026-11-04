'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const i18nModule = require('../src/shared/i18n.js');

const ROOT = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/locales/en.json'), 'utf8'));
const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/locales/tr.json'), 'utf8'));

const SHELL_KEYS = [
  'tray.show', 'tray.hide', 'tray.expand', 'tray.settings', 'tray.connect', 'tray.disconnect',
  'tray.language', 'tray.languageAuto', 'tray.quit',
  'notify.doneTitle', 'notify.doneBody', 'notify.permissionTitle', 'notify.permissionBody',
  'notify.errorTitle', 'notify.errorBody'
];

function listJs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (/\.(js|cjs|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

// Keys referenced in source: t('key'), t(lang, 'key'), i18n.t(x, "key"), data-i18n*="key",
// plus any bare string literal shaped like a key whose namespace exists in the dictionary.
function referencedKeys(files) {
  const namespaces = new Set(Object.keys(en).map((k) => k.split('.')[0]));
  const found = new Map();
  const add = (key, file) => {
    if (!found.has(key)) found.set(key, path.relative(ROOT, file));
  };
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*(?:[^,()'"`]+,\s*)?['"]([A-Za-z][\w.-]*)['"]/g)) add(m[1], file);
    for (const m of src.matchAll(/data-i18n(?:-label|-title)?="([^"]+)"/g)) add(m[1], file);
    for (const m of src.matchAll(/['"]([a-z][A-Za-z]*(?:\.[A-Za-z][A-Za-z]*)+)['"]/g)) {
      const key = m[1];
      if (/\.(js|json|css|html|png|ico|md)$/.test(key)) continue;
      if (namespaces.has(key.split('.')[0])) add(key, file);
    }
  }
  return found;
}

test('en and tr have identical key sets', () => {
  const a = Object.keys(en).sort();
  const b = Object.keys(tr).sort();
  assert.deepEqual(a.filter((k) => !(k in tr)), [], 'keys missing in tr.json');
  assert.deepEqual(b.filter((k) => !(k in en)), [], 'keys missing in en.json');
});

test('every value is a non-empty string and placeholders match across languages', () => {
  for (const key of Object.keys(en)) {
    assert.equal(typeof en[key], 'string', key);
    assert.equal(typeof tr[key], 'string', key);
    assert.ok(en[key].trim().length > 0, 'empty en value: ' + key);
    assert.ok(tr[key].trim().length > 0, 'empty tr value: ' + key);
    assert.deepEqual(placeholders(tr[key]), placeholders(en[key]), 'placeholder mismatch: ' + key);
  }
});

test('SHELL keys exist with the documented placeholders', () => {
  for (const key of SHELL_KEYS) {
    assert.ok(key in en, 'missing en key ' + key);
    assert.ok(key in tr, 'missing tr key ' + key);
  }
  assert.deepEqual(placeholders(en['notify.doneBody']), ['project']);
  assert.deepEqual(placeholders(en['notify.permissionBody']), ['project', 'tool']);
  assert.deepEqual(placeholders(en['notify.errorBody']), ['project']);
});

test('Turkish strings use proper Turkish characters', () => {
  const all = Object.values(tr).join(' ');
  for (const ch of ['ç', 'ğ', 'ı', 'İ', 'ö', 'ş', 'ü']) assert.ok(all.includes(ch), 'no ' + ch + ' in tr.json');
  assert.equal(tr['perm.allow'], 'İzin ver');
  assert.equal(tr['perm.deny'], 'Reddet');
  assert.equal(tr['status.working'], 'Çalışıyor');
});

test('every key used in renderer, main and shared source exists', () => {
  const files = [
    ...listJs(path.join(ROOT, 'src/renderer')),
    ...listJs(path.join(ROOT, 'src/main')),
    ...listJs(path.join(ROOT, 'src/preload')),
    ...listJs(path.join(ROOT, 'src/shared'))
  ];
  const used = referencedKeys(files);
  assert.ok(used.size > 40, 'expected to find renderer keys, found ' + used.size);
  const missing = [...used].filter(([key]) => !(key in en)).map(([key, file]) => key + ' (' + file + ')');
  assert.deepEqual(missing, []);
});

test('activity, status and permission kind families are complete', () => {
  const kinds = ['read', 'edit', 'write', 'run', 'search', 'web', 'agent', 'think', 'tool'];
  for (const kind of kinds) {
    assert.ok('activity.' + kind in en, 'activity.' + kind);
    assert.ok('activityBare.' + kind in en, 'activityBare.' + kind);
    assert.ok('perm.kind.' + kind in en, 'perm.kind.' + kind);
  }
  for (const status of ['idle', 'working', 'waiting', 'done', 'error']) assert.ok('status.' + status in en, status);
});

test('t interpolates params and falls back to en, then the key', () => {
  const { t } = i18nModule.createI18n({
    en: { hello: 'Hello {name}', onlyEn: 'English only', two: '{a} and {b}' },
    tr: { hello: 'Merhaba {name}' }
  });
  assert.equal(t('tr', 'hello', { name: 'Batu' }), 'Merhaba Batu');
  assert.equal(t('en', 'hello', { name: 'Batu' }), 'Hello Batu');
  assert.equal(t('tr', 'onlyEn'), 'English only');
  assert.equal(t('de', 'hello', { name: 'X' }), 'Hello X');
  assert.equal(t('tr', 'missing.key'), 'missing.key');
  assert.equal(t('en', 'two', { a: 1, b: 0 }), '1 and 0');
  assert.equal(t('en', 'two', { a: 'x' }), 'x and {b}', 'unknown params stay visible');
  assert.equal(t('en', 'two', { a: null, b: undefined }), ' and ');
  assert.equal(t('en', 'hello', { name: '{name}' }), 'Hello {name}', 'no re-interpolation');
});

test('createI18n tolerates bad input', () => {
  const { t } = i18nModule.createI18n(null);
  assert.equal(t('en', 'a.b'), 'a.b');
  const inst = i18nModule.createI18n({ en: { x: 5 } });
  assert.equal(inst.t('en', 'x'), 'x', 'non-string values are ignored');
});

test('resolveLanguage', () => {
  const { resolveLanguage } = i18nModule;
  assert.equal(resolveLanguage('tr', 'en-US'), 'tr');
  assert.equal(resolveLanguage('en', 'tr-TR'), 'en');
  assert.equal(resolveLanguage(null, 'tr-TR'), 'tr');
  assert.equal(resolveLanguage(null, 'tr'), 'tr');
  assert.equal(resolveLanguage(undefined, 'TR'), 'tr');
  assert.equal(resolveLanguage(null, 'en-GB'), 'en');
  assert.equal(resolveLanguage(null, 'de-DE'), 'en');
  assert.equal(resolveLanguage(null, undefined), 'en');
  assert.equal(resolveLanguage('auto', 'tr-TR'), 'tr');
  assert.equal(resolveLanguage('fr', 'en-US'), 'en');
});

test('createDefault loads the bundled locales for main-process use', () => {
  const inst = i18nModule.createDefault();
  assert.equal(inst.t('tr', 'tray.quit'), tr['tray.quit']);
  assert.equal(inst.t('en', 'notify.permissionBody', { project: 'app', tool: 'Bash' }), 'app wants to use Bash.');
  assert.equal(inst.t('tr', 'notify.doneBody', { project: 'app' }), 'app hazır, sıra sende.');
});

test('v0.2 UI string families are complete', () => {
  const required = [
    'tab.home', 'tab.music', 'tab.notifications', 'tab.claude',
    'music.spStep1', 'music.spStep2', 'music.spStep3',
    'weather.feels', 'weather.wind', 'weather.humidity', 'weather.stale',
    'notif.muteApp', 'notif.unmuteApp', 'focus.label', 'notif.clearAll', 'notif.deniedHelp',
    'volume.level', 'volume.muted', 'settings.spotifyClientIdHint'
  ];
  for (const key of required) {
    assert.ok(key in en, 'missing en key ' + key);
    assert.ok(key in tr, 'missing tr key ' + key);
  }
  assert.equal(tr['tab.home'], 'Ana sayfa');
  assert.equal(tr['tab.music'], 'Müzik');
  assert.equal(tr['tab.notifications'], 'Bildirimler');
  // Turkish puts the percent sign before the number.
  assert.equal(i18nModule.createI18n({ tr }).t('tr', 'weather.humidity', { v: 68 }), 'Nem %68');
});

test('every weather code and icon family has a localized condition name', () => {
  const Weather = require('../src/renderer/weather-icons.js');
  const codes = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99];
  for (const code of codes) {
    const key = Weather.conditionKey(code);
    assert.ok(key in en && key in tr, 'condition key for code ' + code + ': ' + key);
    assert.notEqual(key, 'weather.cond.unknown', 'code ' + code + ' is mapped');
  }
  for (const icon of ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm', 'bogus']) {
    const key = Weather.conditionKey(null, icon);
    assert.ok(key in en && key in tr, 'condition key for icon ' + icon);
  }
});

test('step 4 strings: summary, keyboard hints and focus mode; the old DND key is gone', () => {
  const keys = ['summary.title', 'summary.sessions', 'summary.sessionsOne', 'summary.allowed', 'summary.denied',
    'summary.active', 'summary.note', 'summary.empty', 'perm.keysHint', 'perm.keysLabel', 'focus.label', 'focus.hint',
    'focus.on', 'focus.off', 'focus.pill', 'tray.focus'];
  for (const key of keys) {
    assert.ok(key in en, 'missing en key ' + key);
    assert.ok(key in tr, 'missing tr key ' + key);
  }
  assert.equal('notif.dnd' in en, false);
  assert.equal('notif.dnd' in tr, false);
  assert.equal(tr['focus.label'], 'Odak modu');
  assert.equal(tr['summary.title'], 'Bugün');
  assert.equal(i18nModule.createI18n({ en, tr }).t('tr', 'summary.active', { time: '1 sa 12 dk' }), '1 sa 12 dk etkin');
});
