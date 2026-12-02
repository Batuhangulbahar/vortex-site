'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfig, THEMES, DEFAULT_THEME } = require('../src/main/config');

const TOKEN = 'e'.repeat(48);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-config-'));
}

test('creates defaults with a generated token and writes the file', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  const value = cfg.get();
  assert.equal(cfg.path, path.join(dir, 'config.json'));
  assert.equal(value.language, null);
  assert.equal(value.sound, true);
  assert.equal(value.notifications, true);
  assert.equal(value.answerPermissions, true);
  assert.equal(value.permissionWaitSeconds, 120);
  assert.equal(value.port, 47941);
  assert.equal(value.hooksInstalled, false);
  assert.equal(value.codexHooksInstalled, false);
  assert.equal(value.launchAtLogin, false);
  assert.equal(value.batteryIndicator, true); // battery:
  assert.equal(value.autoUpdateCheck, false); // update:
  assert.equal(value.shortcut, 'Control+Alt+V');
  assert.equal(value.screenshotShortcut, 'Control+Alt+S'); // shot:
  assert.match(value.token, /^[0-9a-f]{48}$/);
  const onDisk = JSON.parse(fs.readFileSync(cfg.path, 'utf8'));
  assert.equal(onDisk.token, value.token);
});

test('token is generated once and survives reloads', () => {
  const dir = tempDir();
  const first = createConfig(dir).get().token;
  const second = createConfig(dir).get().token;
  assert.equal(first, second);
});

test('set merges, persists atomically and preserves unknown keys', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ custom: { a: 1 }, sound: false, token: 'f'.repeat(48) }));
  const cfg = createConfig(dir);
  assert.equal(cfg.get().sound, false);
  assert.deepEqual(cfg.get().custom, { a: 1 });
  const next = cfg.set({ language: 'tr', port: 50000 });
  assert.equal(next.language, 'tr');
  assert.equal(next.port, 50000);
  assert.ok(!fs.existsSync(cfg.path + '.tmp'));
  const reloaded = createConfig(dir).get();
  assert.equal(reloaded.language, 'tr');
  assert.equal(reloaded.port, 50000);
  assert.deepEqual(reloaded.custom, { a: 1 });
  assert.equal(reloaded.token, 'f'.repeat(48));
});

test('get returns a copy', () => {
  const cfg = createConfig(tempDir());
  cfg.get().sound = false;
  assert.equal(cfg.get().sound, true);
});

test('corrupt file is backed up and defaults are used', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{ not json');
  const cfg = createConfig(dir);
  assert.equal(cfg.get().sound, true);
  assert.equal(fs.readFileSync(file + '.corrupt-1', 'utf8'), '{ not json');
  fs.writeFileSync(file, '[1,2]');
  createConfig(dir);
  assert.equal(fs.readFileSync(file + '.corrupt-2', 'utf8'), '[1,2]');
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
});

test('missing token in an existing file is generated and saved', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false }));
  const cfg = createConfig(dir);
  assert.match(cfg.get().token, /^[0-9a-f]{48}$/);
  assert.equal(JSON.parse(fs.readFileSync(cfg.path, 'utf8')).token, cfg.get().token);
});

// ---------- v0.2 ----------

const { publicView, defaultConfig, SECRET_KEYS } = require('../src/main/config');

test('v0.2 defaults are present', () => {
  const value = createConfig(tempDir()).get();
  assert.equal(value.weatherCity, null);
  assert.equal(value.weatherAutoLocation, true);
  assert.equal(value.pcNotifications, true);
  assert.equal(value.notificationContent, true);
  assert.equal(value.focusMode, false);
  assert.equal('doNotDisturb' in value, false);
  assert.deepEqual(value.mutedApps, []);
  assert.equal(value.ytmusicClientId, null);
  assert.equal(value.ytmusicToken, null);
  assert.equal(value.spotifyClientId, '');
  assert.equal(value.spotifyRefresh, null);
});

test('timer: timerFocus defaults to false, also for an older file', () => {
  assert.equal(createConfig(tempDir()).get().timerFocus, false);
  assert.equal(defaultConfig().timerFocus, false);
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false, token: 'e'.repeat(48) }));
  assert.equal(createConfig(dir).get().timerFocus, false);
});

test('clipboard: clipboardPaused and clipboardAutoClear defaults, and a bad auto-clear value is rewritten', () => {
  assert.equal(defaultConfig().clipboardPaused, false);
  assert.equal(defaultConfig().clipboardAutoClear, 'never');
  const fresh = createConfig(tempDir()).get();
  assert.equal(fresh.clipboardPaused, false);
  assert.equal(fresh.clipboardAutoClear, 'never');
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ token: 'e'.repeat(48), clipboardAutoClear: 'weekly', clipboardPaused: true }));
  const cfg = createConfig(dir);
  assert.equal(cfg.get().clipboardAutoClear, 'never');
  assert.equal(cfg.get().clipboardPaused, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  assert.equal(onDisk.clipboardAutoClear, 'never', 'the bad value is rewritten on disk');
  const { isClipboardAutoClear, CLIPBOARD_AUTO_CLEAR } = require('../src/main/config');
  for (const v of ['never', '1h', '24h', 'exit']) assert.ok(isClipboardAutoClear(v), v);
  for (const v of ['', 'weekly', null, 1]) assert.ok(!isClipboardAutoClear(v), String(v));
  assert.deepEqual(CLIPBOARD_AUTO_CLEAR, ['never', '1h', '24h', 'exit']);
});

test('tabs: hiddenTabs defaults to [], drops Home, unknown ids and duplicates, and keeps the dock order', () => {
  const { TAB_IDS, HIDEABLE_TABS, isHiddenTabs, normalizeHiddenTabs } = require('../src/main/config');
  assert.deepEqual(TAB_IDS, ['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer']);
  assert.deepEqual(HIDEABLE_TABS, TAB_IDS.slice(1));
  assert.deepEqual(defaultConfig().hiddenTabs, []);
  assert.deepEqual(createConfig(tempDir()).get().hiddenTabs, []);
  assert.deepEqual(normalizeHiddenTabs(['home']), []);
  assert.deepEqual(normalizeHiddenTabs(['drawer', 'nope', 'music', 'music', 'settings']), ['music', 'drawer']);
  assert.deepEqual(normalizeHiddenTabs(null), []);
  for (const v of [[], ['music'], ['home', 'x']]) assert.ok(isHiddenTabs(v), JSON.stringify(v));
  for (const v of [null, 'music', [1], new Array(40).fill('music')]) assert.ok(!isHiddenTabs(v), JSON.stringify(v));
  // set() normalises; a bad value is refused and the old one kept
  const cfg = createConfig(tempDir());
  assert.deepEqual(cfg.set({ hiddenTabs: ['usage', 'home', 'music', 'usage'] }).hiddenTabs, ['music', 'usage']);
  assert.deepEqual(cfg.set({ hiddenTabs: 'music' }).hiddenTabs, ['music', 'usage']);
  // launcher: the tenth tab can be hidden too
  assert.deepEqual(cfg.set({ hiddenTabs: ['launcher'] }).hiddenTabs, ['launcher']);
  assert.deepEqual(normalizeHiddenTabs(['drawer', 'launcher']), ['launcher', 'drawer']);
  // a hand-edited file is cleaned and rewritten on load
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ token: TOKEN, themeMigratedClassic: true, hiddenTabs: ['home', 'notes', 'zzz', 'notes'] }));
  assert.deepEqual(createConfig(dir).get().hiddenTabs, ['notes']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).hiddenTabs, ['notes']);
  const bad = tempDir();
  fs.writeFileSync(path.join(bad, 'config.json'), JSON.stringify({ token: TOKEN, themeMigratedClassic: true, hiddenTabs: 'music' }));
  assert.deepEqual(createConfig(bad).get().hiddenTabs, []);
});

test('v0.1 files gain the v0.2 defaults on load', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false, token: 'e'.repeat(48) }));
  const value = createConfig(dir).get();
  assert.equal(value.sound, false);
  assert.equal(value.pcNotifications, true);
  assert.deepEqual(value.mutedApps, []);
});

test('nested values are deep copies both ways', () => {
  const cfg = createConfig(tempDir());
  const muted = ['App.A'];
  cfg.set({ mutedApps: muted, weatherCity: { name: 'Ankara', country: 'TR', latitude: 39.9, longitude: 32.8 } });
  muted.push('App.B');
  cfg.get().mutedApps.push('App.C');
  cfg.get().weatherCity.name = 'X';
  assert.deepEqual(cfg.get().mutedApps, ['App.A']);
  assert.equal(cfg.get().weatherCity.name, 'Ankara');
  assert.notEqual(defaultConfig().mutedApps, defaultConfig().mutedApps);
});

test('publicView strips every secret', () => {
  const view = publicView({ token: 't', ytmusicToken: 'y', spotifyRefresh: 's', sound: true, spotifyClientId: 'id' });
  assert.deepEqual(view, { sound: true, spotifyClientId: 'id' });
  assert.deepEqual(SECRET_KEYS.sort(), ['spotifyRefresh', 'token', 'ytmusicToken']);
});

test('effects default on and an off switch survives reloads', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.get().effects, true);
  cfg.set({ effects: false });
  assert.equal(createConfig(dir).get().effects, false);
});

test('an older config without the effects key gets it switched on', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false, token: 'e'.repeat(48) }));
  const value = createConfig(dir).get();
  assert.equal(value.effects, true);
  assert.equal(value.sound, false);
});

test('islandSize defaults to classic for new and existing configs', () => {
  assert.equal(createConfig(tempDir()).get().islandSize, 'classic');
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false, token: 'e'.repeat(48) }));
  assert.equal(createConfig(dir).get().islandSize, 'classic');
});

test('islandSize persists a valid choice and rejects anything else', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.set({ islandSize: 'large' }).islandSize, 'large');
  assert.equal(createConfig(dir).get().islandSize, 'large');
  for (const bad of ['huge', '', null, 3, { a: 1 }]) {
    assert.equal(cfg.set({ islandSize: bad }).islandSize, 'large');
  }
  assert.equal(cfg.set({ islandSize: 'classic' }).islandSize, 'classic');
});

test('an invalid islandSize on disk falls back to classic and is rewritten', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ islandSize: 'gigantic', token: 'd'.repeat(48) }));
  assert.equal(createConfig(dir).get().islandSize, 'classic');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).islandSize, 'classic');
});

test('isIslandSize accepts only the known sizes', () => {
  const { isIslandSize, ISLAND_SIZES, DEFAULT_ISLAND_SIZE } = require('../src/main/config');
  assert.deepEqual(ISLAND_SIZES, ['classic', 'large']);
  assert.equal(DEFAULT_ISLAND_SIZE, 'classic');
  assert.ok(isIslandSize('classic'));
  assert.ok(isIslandSize('large'));
  assert.ok(!isIslandSize('Large'));
  assert.ok(!isIslandSize(undefined));
});

test('pillDate defaults to short for new and existing configs', () => {
  assert.equal(createConfig(tempDir()).get().pillDate, 'short');
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ islandSize: 'large', token: 'f'.repeat(48) }));
  const value = createConfig(dir).get();
  assert.equal(value.pillDate, 'short');
  assert.equal(value.islandSize, 'large');
});

test('pillDate persists every known format and rejects anything else', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  for (const format of ['weekday', 'numeric', 'weekdayOnly', 'weather', 'countdown', 'short']) {
    assert.equal(cfg.set({ pillDate: format }).pillDate, format);
    assert.equal(createConfig(dir).get().pillDate, format);
  }
  cfg.set({ pillDate: 'weather' });
  for (const bad of ['long', 'Weather', '', null, 0, ['short'], { a: 1 }]) {
    assert.equal(cfg.set({ pillDate: bad }).pillDate, 'weather');
  }
  // A bad value in the same patch does not block the valid keys next to it.
  const next = cfg.set({ pillDate: 'nope', sound: false });
  assert.equal(next.pillDate, 'weather');
  assert.equal(next.sound, false);
});

test('set() does not trip over keys that exist on Object.prototype', () => {
  const cfg = createConfig(tempDir());
  assert.doesNotThrow(() => cfg.set({ toString: 'x', sound: false }));
  assert.equal(cfg.get().sound, false);
});

test('an invalid pillDate on disk falls back to short and is rewritten', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ pillDate: 'iso', islandSize: 'large', token: 'd'.repeat(48) }));
  const value = createConfig(dir).get();
  assert.equal(value.pillDate, 'short');
  assert.equal(value.islandSize, 'large');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.pillDate, 'short');
  assert.equal(saved.islandSize, 'large');
});

test('isPillDate accepts only the known formats', () => {
  const { isPillDate, PILL_DATES, DEFAULT_PILL_DATE } = require('../src/main/config');
  assert.deepEqual(PILL_DATES, ['short', 'weekday', 'numeric', 'weekdayOnly', 'weather', 'countdown']);
  assert.equal(DEFAULT_PILL_DATE, 'short');
  for (const f of PILL_DATES) assert.ok(isPillDate(f));
  assert.ok(!isPillDate('Short'));
  assert.ok(!isPillDate(undefined));
  assert.ok(!isPillDate('toString'));
});

// ---------- limits ----------

test('limits keys have their defaults', () => {
  const value = createConfig(tempDir()).get();
  assert.equal(value.limitAlerts, true);
  assert.deepEqual(value.limitThresholds, [60, 80, 90]);
  assert.equal(value.lumoSleepAt, 90);
  assert.equal(value.codexUsage, true);
  assert.equal(value.statuslineTapInstalled, false);
});

test('limitThresholds: three ascending integers 5..100; anything else is refused', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.deepEqual(cfg.set({ limitThresholds: [50, 75, 85] }).limitThresholds, [50, 75, 85]);
  assert.deepEqual(createConfig(dir).get().limitThresholds, [50, 75, 85]);
  for (const bad of [[80, 60, 90], [60, 60, 90], [4, 60, 90], [60, 80, 101], [60, 80], [60, 80, 90, 95], [60.5, 80, 90], '60,80,90', null]) {
    assert.deepEqual(cfg.set({ limitThresholds: bad }).limitThresholds, [50, 75, 85], JSON.stringify(bad));
  }
  const { isLimitThresholds } = require('../src/main/config');
  assert.ok(isLimitThresholds([5, 6, 100]));
});

test('lumoSleepAt: an integer 50..100', () => {
  const cfg = createConfig(tempDir());
  assert.equal(cfg.set({ lumoSleepAt: 80 }).lumoSleepAt, 80);
  for (const bad of [49, 101, 85.5, '90', null]) assert.equal(cfg.set({ lumoSleepAt: bad }).lumoSleepAt, 80);
});

test('bad limit values on disk fall back to their defaults and are rewritten', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ limitThresholds: [90, 80, 60], lumoSleepAt: 10, codexUsage: false, token: 'd'.repeat(48) }));
  const value = createConfig(dir).get();
  assert.deepEqual(value.limitThresholds, [60, 80, 90]);
  assert.equal(value.lumoSleepAt, 90);
  assert.equal(value.codexUsage, false);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.limitThresholds, [60, 80, 90]);
  // The fallback is a copy: changing the value never changes the default.
  createConfig(dir).set({ limitThresholds: [10, 20, 30] });
  assert.deepEqual(require('../src/main/config').DEFAULT_LIMIT_THRESHOLDS, [60, 80, 90]);
});

// ---------- focus mode ----------

function writeConfig(dir, data) {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ token: 'f'.repeat(48), ...data }));
}

function readDisk(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
}

test('focus: doNotDisturb=true on disk becomes focusMode=true and the old key is removed', () => {
  const dir = tempDir();
  writeConfig(dir, { doNotDisturb: true, sound: false });
  const value = createConfig(dir).get();
  assert.equal(value.focusMode, true);
  assert.equal('doNotDisturb' in value, false);
  const disk = readDisk(dir);
  assert.equal(disk.focusMode, true);
  assert.equal('doNotDisturb' in disk, false);
  assert.equal(disk.sound, false);
});

test('focus: doNotDisturb=false migrates to focusMode=false; an explicit focusMode wins', () => {
  const a = tempDir();
  writeConfig(a, { doNotDisturb: false });
  assert.equal(createConfig(a).get().focusMode, false);
  assert.equal('doNotDisturb' in readDisk(a), false);
  const b = tempDir();
  writeConfig(b, { doNotDisturb: true, focusMode: false });
  assert.equal(createConfig(b).get().focusMode, false);
  assert.equal('doNotDisturb' in readDisk(b), false);
});

test('focus: a config without either key gets focusMode=false; a non-boolean is repaired', () => {
  const a = tempDir();
  writeConfig(a, {});
  assert.equal(createConfig(a).get().focusMode, false);
  const b = tempDir();
  writeConfig(b, { focusMode: 'yes' });
  assert.equal(createConfig(b).get().focusMode, false);
  assert.equal(readDisk(b).focusMode, false);
});

test('focus: set({doNotDisturb}) is an alias for focusMode and never stores the old key', () => {
  const dir = tempDir();
  const config = createConfig(dir);
  config.set({ doNotDisturb: true });
  assert.equal(config.get().focusMode, true);
  assert.equal('doNotDisturb' in config.get(), false);
  assert.equal('doNotDisturb' in readDisk(dir), false);
  config.set({ doNotDisturb: 'nope' });
  assert.equal(config.get().focusMode, true);
  config.set({ focusMode: false });
  assert.equal(createConfig(dir).get().focusMode, false);
});

test('theme: a new config starts on Classic (formal) with both migration flags set', () => {
  const dir = tempDir();
  const fresh = createConfig(dir).get();
  assert.equal(fresh.theme, 'formal');
  assert.equal(fresh.themeMigratedVivid, true);
  assert.equal(fresh.themeMigratedClassic, true);
  assert.equal(fresh.themeAccent, 'azure');
  const disk = readDisk(dir);
  assert.equal(disk.theme, 'formal');
  assert.equal(disk.themeMigratedVivid, true);
  assert.equal(disk.themeMigratedClassic, true);
  assert.equal(disk.themeAccent, 'azure');
});

test('theme: every older file moves to Classic once, whatever theme it had', () => {
  const cases = [
    { theme: 'vivid', themeMigratedVivid: true }, // 0.5, on the Vivid default
    { theme: 'formal' }, // before 0.5, no flags: Classic, not Vivid
    { theme: 'calm', themeMigratedVivid: true }
  ];
  for (const file of cases) {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ...file, token: TOKEN }));
    assert.equal(createConfig(dir).get().theme, 'formal', JSON.stringify(file));
    const disk = readDisk(dir);
    assert.equal(disk.theme, 'formal', JSON.stringify(file));
    assert.equal(disk.themeMigratedVivid, true);
    assert.equal(disk.themeMigratedClassic, true);
  }
});

test('theme: a file without a theme moves to Classic and keeps its Effects choice', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false, effects: false, token: TOKEN }));
  const value = createConfig(dir).get();
  assert.equal(value.theme, 'formal');
  assert.equal(value.effects, false);
  const disk = readDisk(dir);
  assert.equal(disk.theme, 'formal');
  assert.equal(disk.effects, false);
  assert.equal(disk.themeMigratedClassic, true);
});

test('theme: a choice made after the move is kept across restarts', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ theme: 'vivid', themeMigratedVivid: true, token: TOKEN }));
  const cfg = createConfig(dir);
  assert.equal(cfg.get().theme, 'formal');
  for (const choice of ['vivid', 'calm', 'formal']) {
    assert.equal(cfg.set({ theme: choice }).theme, choice);
    assert.equal(createConfig(dir).get().theme, choice);
    assert.equal(createConfig(dir).get().theme, choice); // and again: the move never runs twice
    assert.equal(readDisk(dir).theme, choice);
  }
});

test('theme: a file already moved keeps its theme; a removed Vivid flag is written back', () => {
  const both = tempDir();
  fs.writeFileSync(path.join(both, 'config.json'), JSON.stringify({ theme: 'vivid', themeMigratedVivid: true, themeMigratedClassic: true, token: TOKEN }));
  assert.equal(createConfig(both).get().theme, 'vivid');
  assert.equal(readDisk(both).theme, 'vivid');

  const noVivid = tempDir();
  fs.writeFileSync(path.join(noVivid, 'config.json'), JSON.stringify({ theme: 'vivid', themeMigratedClassic: true, token: TOKEN }));
  assert.equal(createConfig(noVivid).get().theme, 'vivid');
  const disk = readDisk(noVivid);
  assert.equal(disk.theme, 'vivid');
  assert.equal(disk.themeMigratedVivid, true);
  assert.equal(disk.themeMigratedClassic, true);
});

test('theme: a bad stored value falls back to Classic and set() refuses anything else', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ theme: 'neon', themeMigratedClassic: true, token: TOKEN }));
  const cfg = createConfig(dir);
  assert.equal(cfg.get().theme, 'formal');
  assert.equal(readDisk(dir).theme, 'formal');
  for (const bad of ['dark', '', null, 1, {}, 'Formal', 'Classic']) {
    assert.equal(cfg.set({ theme: bad }).theme, 'formal');
  }
});

test('theme: THEMES lists Classic (formal) first and it is the default', () => {
  assert.deepEqual(THEMES, ['formal', 'vivid', 'calm']);
  assert.equal(DEFAULT_THEME, 'formal');
});

test('theme: themeAccent defaults to azure, keeps the four choices and refuses anything else', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.get().themeAccent, 'azure');
  for (const ok of ['violet', 'teal', 'rose', 'azure']) {
    assert.equal(cfg.set({ themeAccent: ok }).themeAccent, ok);
    assert.equal(readDisk(dir).themeAccent, ok);
  }
  cfg.set({ themeAccent: 'rose' });
  for (const bad of ['neon', '', null, 'Azure', 1, { a: 1 }]) {
    assert.equal(cfg.set({ themeAccent: bad }).themeAccent, 'rose');
  }
  assert.equal(createConfig(dir).get().themeAccent, 'rose');

  const bad = tempDir();
  fs.writeFileSync(path.join(bad, 'config.json'), JSON.stringify({ themeAccent: 'neon', token: 'e'.repeat(48) }));
  assert.equal(createConfig(bad).get().themeAccent, 'azure');
  assert.equal(readDisk(bad).themeAccent, 'azure');
  // themeMigratedVivid is not a secret: the renderer sees it.
  assert.equal(publicView(createConfig(tempDir()).get()).themeMigratedVivid, true);
});

// ---------- renew ----------

test('renew keys have their defaults', () => {
  const value = createConfig(tempDir()).get();
  assert.deepEqual(value.limitRenewDays, [2, 1]);
  assert.equal(value.limitRenewHourAlert, false);
});

test('limitRenewDays: 1..3 unique integers in 1..3, stored descending; anything else is refused', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.deepEqual(cfg.set({ limitRenewDays: [3] }).limitRenewDays, [3]);
  assert.deepEqual(cfg.set({ limitRenewDays: [1, 3] }).limitRenewDays, [3, 1]);
  assert.deepEqual(createConfig(dir).get().limitRenewDays, [3, 1]);
  for (const bad of [[], [4], [2, 2], [1.5], '2', null, 2]) {
    assert.deepEqual(cfg.set({ limitRenewDays: bad }).limitRenewDays, [3, 1], JSON.stringify(bad));
  }
  assert.equal(cfg.set({ limitRenewHourAlert: true }).limitRenewHourAlert, true);
});

test('bad limitRenewDays on disk falls back to [2, 1] and is rewritten; an unsorted one is reordered', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ limitRenewDays: [5, 1], token: 'd'.repeat(48) }));
  assert.deepEqual(createConfig(dir).get().limitRenewDays, [2, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).limitRenewDays, [2, 1]);
  fs.writeFileSync(file, JSON.stringify({ limitRenewDays: [1, 2, 3], token: 'd'.repeat(48) }));
  assert.deepEqual(createConfig(dir).get().limitRenewDays, [3, 2, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).limitRenewDays, [3, 2, 1]);
});

// ---------- launch ----------

test('launchSummary: on by default; only a boolean is accepted by main (config stores it as given)', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.get().launchSummary, true);
  assert.equal(require('../src/main/config').defaultConfig().launchSummary, true);
  assert.equal(cfg.set({ launchSummary: false }).launchSummary, false);
  assert.equal(createConfig(dir).get().launchSummary, false);
  // main.js SETTABLE gates the renderer: launchSummary takes a boolean only.
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /launchSummary: isBool/);
});
