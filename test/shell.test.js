'use strict';
// Tests for the SHELL modules that can run without Electron: window geometry, tray menu template,
// the preload bridge (with a mocked electron module) and the generated icon assets.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const icons = require('../tools/make-icons');

function withMockElectron(mock, fn) {
  const id = require.resolve('electron');
  const saved = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports: mock };
  try {
    return fn();
  } finally {
    if (saved) require.cache[id] = saved;
    else delete require.cache[id];
  }
}

function decodePng(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let off = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  const types = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    const crc = buf.readUInt32BE(off + 8 + len);
    assert.equal(crc, icons.crc32(buf.subarray(off + 4, off + 8 + len)), `bad CRC in ${type}`);
    types.push(type);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      assert.equal(data[9], 6);
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  assert.equal(types[0], 'IHDR');
  assert.equal(types[types.length - 1], 'IEND');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, (width * 4 + 1) * height);
  const alpha = (x, y) => raw[y * (width * 4 + 1) + 1 + x * 4 + 3];
  return { width, height, alpha };
}

test('computeBounds centers the 780x480 island window at the top of the work area', () => {
  const { computeBounds, WIDTH, HEIGHT } = require('../src/main/window');
  // Room for the largest panel (Settings, 700 x 420) plus its shadow and the notch flares.
  assert.equal(WIDTH, 780);
  assert.equal(HEIGHT, 480);
  assert.deepEqual(computeBounds({ x: 0, y: 0, width: 1536, height: 824 }), { x: 378, y: 0, width: 780, height: 480 });
  // Secondary layout / taskbar on top: honor the work area origin.
  assert.deepEqual(computeBounds({ x: -1920, y: 40, width: 1920, height: 1040 }), { x: -1350, y: 40, width: 780, height: 480 });
  // Small or high-scale screens: the window stays inside the work area.
  assert.deepEqual(computeBounds({ x: 0, y: 0, width: 853, height: 448 }), { x: 37, y: 0, width: 780, height: 448 });
  assert.deepEqual(computeBounds({ x: 0, y: 0, width: 720, height: 1232 }), { x: 0, y: 0, width: 720, height: 480 });
});

test('tray menu template is localized and reflects state', () => {
  const { buildMenuTemplate } = require('../src/main/tray');
  const calls = [];
  const actions = new Proxy({}, { get: (_t, name) => (...args) => calls.push([name, ...args]) });
  const t = (lang, key) => `${lang}:${key}`;

  const tpl = buildMenuTemplate({ lang: 'tr', visible: true, installed: false, codexInstalled: false, language: 'tr' }, t, actions);
  const labels = tpl.filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ['tr:tray.hide', 'tr:tray.expand', 'tr:tray.settings', 'tr:tray.focus', 'tr:tray.safeGraphics', 'tr:tray.connect',
    'tr:tray.codexConnect', 'tr:tray.language', 'tr:tray.quit']);
  // focus: a checkbox that mirrors the setting and toggles it.
  const focus = tpl.find((i) => i.label === 'tr:tray.focus');
  assert.equal(focus.type, 'checkbox');
  assert.equal(focus.checked, false);
  focus.click();
  assert.deepEqual(calls.pop(), ['toggleFocus']);
  const on = buildMenuTemplate({ lang: 'en', visible: true, installed: false, codexInstalled: false, focus: true, language: null }, t, actions);
  assert.equal(on.find((i) => i.label === 'en:tray.focus').checked, true);
  const langMenu = tpl.find((i) => i.submenu).submenu;
  assert.deepEqual(langMenu.map((i) => i.checked), [false, false, true]);
  assert.equal(langMenu[2].label, 'Türkçe');
  langMenu[0].click();
  tpl.find((i) => i.label === 'tr:tray.connect').click();
  tpl.find((i) => i.label === 'tr:tray.codexConnect').click();
  tpl.find((i) => i.label === 'tr:tray.quit').click();
  assert.deepEqual(calls, [['setLanguage', null], ['connect'], ['codexConnect'], ['quit']]);

  const tpl2 = buildMenuTemplate({ lang: 'en', visible: false, installed: true, codexInstalled: true, language: null }, t, actions);
  assert.equal(tpl2[0].label, 'en:tray.show');
  assert.ok(tpl2.some((i) => i.label === 'en:tray.disconnect'));
  // The Codex item sits right under the Claude Code one.
  const i = tpl2.findIndex((x) => x.label === 'en:tray.disconnect');
  assert.equal(tpl2[i + 1].label, 'en:tray.codexDisconnect');
  tpl2[i + 1].click();
  assert.deepEqual(calls.at(-1), ['codexDisconnect']);
  assert.equal(tpl2.find((i) => i.submenu).submenu[0].checked, true);
});

test('tray keys exist in both locales when the locale files are present', (t) => {
  const en = path.join(ROOT, 'src', 'shared', 'locales', 'en.json');
  const tr = path.join(ROOT, 'src', 'shared', 'locales', 'tr.json');
  if (!fs.existsSync(en) || !fs.existsSync(tr)) return t.skip('locales not written yet');
  const keys = ['tray.show', 'tray.hide', 'tray.expand', 'tray.settings', 'tray.connect', 'tray.disconnect', 'tray.codexConnect',
    'tray.codexDisconnect', 'tray.focus', 'agent.claude', 'agent.codex', 'tray.language',
    'tray.languageAuto', 'tray.quit', 'notify.doneTitle', 'notify.doneBody', 'notify.permissionTitle',
    'notify.permissionBody', 'notify.errorTitle', 'notify.errorBody'];
  for (const file of [en, tr]) {
    const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of keys) assert.equal(typeof dict[key], 'string', `${path.basename(file)} missing ${key}`);
  }
});

const V01_BRIDGE = ['connect', 'decide', 'disconnect', 'onCommand', 'onSignal', 'onState', 'ready', 'setExpanded',
  'setInteractive', 'setHitRects', 'setSettings'];
const V02_BRIDGE = ['onArt', 'media', 'seek', 'setVolume', 'mute', 'stepVolume', 'weatherSearch', 'weatherRefresh',
  'notificationOpen', 'notificationDismiss', 'notificationsClear', 'notificationsMarkRead', 'ytmSearch', 'ytmPlay',
  'ytmConnect', 'spotifyConnect', 'spotifyDisconnect', 'spotifySearch', 'spotifyPlay'];
const DRAWER_BRIDGE = ['drawerAdd', 'drawerRemove', 'drawerClear', 'drawerOpen', 'drawerIcon', 'drawerStartDrag'];
const CODEX_BRIDGE = ['codexConnect', 'codexDisconnect'];
const LIMITS_BRIDGE = ['statuslineConnect', 'statuslineDisconnect', 'usageRefresh'];
const TIMER_BRIDGE = ['timerStart', 'timerPause', 'timerResume', 'timerReset', 'timerAck'];
const CLIPBOARD_BRIDGE = ['clipboardCopy', 'clipboardRemove', 'clipboardPin', 'clipboardClear', 'clipboardThumb'];
const NOTES_BRIDGE = ['notesAdd', 'notesUpdate', 'notesRemove', 'notesRestore', 'notesPin', 'notesToggle'];
const ASK_BRIDGE = ['ask', 'askCancel', 'askClear', 'askDropImage', 'askWindow', 'reply']; // ask (Vortex2)
const SHOT_BRIDGE = ['screenshot'];
const PHONE_BRIDGE = ['phoneStart', 'phoneStop', 'phoneAdapters'];
const LAUNCHER_BRIDGE = ['launcherAdd', 'launcherPick', 'launcherOpen', 'launcherRemove', 'launcherMove', 'launcherIcon'];
const UPDATE_BRIDGE = ['updateCheckNow', 'updateDownload', 'updateInstall', 'updateOpenPage', 'updateDismiss'];

function loadPreload(extra) {
  const sent = [];
  const invoked = [];
  const listeners = new Map();
  let exposed = null;
  const mock = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed = { name, api }; } },
    ipcRenderer: {
      send: (ch, ...args) => sent.push([ch, ...args]),
      invoke: async (ch, ...args) => { invoked.push([ch, ...args]); return true; },
      on: (ch, fn) => listeners.set(ch, fn),
      removeListener: (ch, fn) => { if (listeners.get(ch) === fn) listeners.delete(ch); }
    },
    ...extra
  };
  const file = require.resolve('../src/preload/preload');
  delete require.cache[file];
  withMockElectron(mock, () => require(file));
  return { api: exposed.api, name: exposed.name, sent, invoked, listeners };
}

test('preload exposes exactly the spec bridge over the spec channels', async () => {
  const sent = [];
  const invoked = [];
  const listeners = new Map();
  let exposed = null;
  const mock = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed = { name, api }; } },
    ipcRenderer: {
      send: (ch, ...args) => sent.push([ch, ...args]),
      invoke: async (ch, ...args) => { invoked.push([ch, ...args]); return true; },
      on: (ch, fn) => listeners.set(ch, fn),
      removeListener: (ch, fn) => { if (listeners.get(ch) === fn) listeners.delete(ch); }
    }
  };
  const file = require.resolve('../src/preload/preload');
  delete require.cache[file];
  withMockElectron(mock, () => require(file));
  assert.equal(exposed.name, 'vortex');
  const api = exposed.api;
  assert.deepEqual(Object.keys(api).sort(), [...V01_BRIDGE, ...V02_BRIDGE, ...DRAWER_BRIDGE, ...CODEX_BRIDGE, ...LIMITS_BRIDGE, ...TIMER_BRIDGE, ...CLIPBOARD_BRIDGE, ...NOTES_BRIDGE, ...ASK_BRIDGE, ...SHOT_BRIDGE, ...PHONE_BRIDGE, ...LAUNCHER_BRIDGE, ...UPDATE_BRIDGE].sort());

  const got = [];
  const off = api.onState((s) => got.push(s));
  listeners.get('vortex:state')({ sender: 'x' }, { sessions: [] });
  assert.deepEqual(got, [{ sessions: [] }]);
  off();
  assert.equal(listeners.has('vortex:state'), false);
  api.onSignal(() => {});
  api.onCommand(() => {});
  assert.ok(listeners.has('vortex:signal') && listeners.has('vortex:command'));

  await api.decide('abc', 'allow');
  await api.setSettings({ sound: false });
  await api.connect();
  await api.disconnect();
  assert.deepEqual(invoked, [['vortex:decide', 'abc', 'allow'], ['vortex:set-settings', { sound: false }],
    ['vortex:connect'], ['vortex:disconnect']]);
  api.setInteractive(1);
  api.setExpanded(0);
  api.ready();
  assert.deepEqual(sent, [['vortex:interactive', true], ['vortex:expanded', false], ['vortex:ready']]);
});

test('preload v0.2 bridge: art listener and typed invokes', async () => {
  const { api, invoked, listeners } = loadPreload();
  const art = [];
  const off = api.onArt((a) => art.push(a));
  listeners.get('vortex:art')({}, { id: 'Spotify.exe', dataUrl: 'data:image/png;base64,AA' });
  assert.deepEqual(art, [{ id: 'Spotify.exe', dataUrl: 'data:image/png;base64,AA' }]);
  off();
  assert.equal(listeners.has('vortex:art'), false);

  await api.media('toggle', 'Spotify.exe');
  await api.media('next');
  await api.seek('Spotify.exe', '42.5');
  await api.setVolume(55);
  await api.mute(1);
  await api.stepVolume(-2);
  await api.weatherSearch('Ankara');
  await api.weatherRefresh();
  await api.notificationOpen(7);
  await api.notificationDismiss('n1');
  await api.notificationsClear();
  await api.notificationsMarkRead();
  await api.ytmSearch('lofi');
  await api.ytmPlay('dQw4w9WgXcQ');
  await api.ytmConnect();
  await api.spotifyConnect();
  await api.spotifyDisconnect();
  await api.spotifySearch(null);
  await api.spotifyPlay('spotify:track:abc');
  assert.deepEqual(invoked, [
    ['vortex:media', 'toggle', 'Spotify.exe'],
    ['vortex:media', 'next', null],
    ['vortex:seek', 'Spotify.exe', 42.5],
    ['vortex:set-volume', 55],
    ['vortex:mute', true],
    ['vortex:step-volume', -2],
    ['vortex:weather-search', 'Ankara'],
    ['vortex:weather-refresh'],
    ['vortex:notification-open', '7'],
    ['vortex:notification-dismiss', 'n1'],
    ['vortex:notifications-clear'],
    ['vortex:notifications-mark-read'],
    ['vortex:ytm-search', 'lofi'],
    ['vortex:ytm-play', 'dQw4w9WgXcQ'],
    ['vortex:ytm-connect'],
    ['vortex:spotify-connect'],
    ['vortex:spotify-disconnect'],
    ['vortex:spotify-search', ''],
    ['vortex:spotify-play', 'spotify:track:abc']
  ]);
});

test('preload drawer bridge: only paths of really dropped files reach main', async () => {
  const webUtils = {
    getPathForFile: (f) => {
      if (f && f.boom) throw new Error('not a file');
      return f && f.realPath ? f.realPath : '';
    }
  };
  const { api, invoked, sent } = loadPreload({ webUtils });
  // A File the page made itself has no path; it is skipped. Nothing left means no call at all.
  assert.deepEqual(await api.drawerAdd([{ name: 'fake.txt' }, { boom: true }]), { added: 0, skipped: 0 });
  assert.deepEqual(invoked, []);
  await api.drawerAdd([{ realPath: 'C:\\Users\\Batu\\a.pdf' }, { name: 'made-up' }, { realPath: 'D:\\b.png' }]);
  await api.drawerRemove(12);
  await api.drawerClear();
  await api.drawerOpen('abc123');
  await api.drawerIcon(null);
  api.drawerStartDrag('abc123');
  assert.deepEqual(invoked, [
    ['vortex:drawer-add', ['C:\\Users\\Batu\\a.pdf', 'D:\\b.png']],
    ['vortex:drawer-remove', '12'],
    ['vortex:drawer-clear'],
    ['vortex:drawer-open', 'abc123'],
    ['vortex:drawer-icon', '']
  ]);
  assert.deepEqual(sent, [['vortex:drawer-drag', 'abc123']]);
});

test('main registers a fromIsland-checked handler for every preload invoke channel', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const invokes = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
  assert.equal(new Set(invokes).size, 69);
  for (const ch of new Set(invokes)) {
    assert.ok(main.includes(`'${ch}'`), `main.js has no handler for ${ch}`);
  }
  const sends = [...preload.matchAll(/ipcRenderer\.send\('([^']+)'/g)].map((m) => m[1]);
  for (const ch of new Set(sends)) assert.ok(main.includes(`ipcMain.on('${ch}'`), `main.js does not listen on ${ch}`);
});

test('make-icons writes valid PNG and ICO assets with a transparent background', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-icons-'));
  try {
    icons.main(dir);
    for (const [name, size] of [['icon.png', 256], ['tray-16.png', 16], ['tray-32.png', 32]]) {
      const png = decodePng(fs.readFileSync(path.join(dir, name)));
      assert.equal(png.width, size);
      assert.equal(png.height, size);
      assert.equal(png.alpha(0, 0), 0, `${name} corner should be transparent`);
      let opaque = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (png.alpha(x, y) > 200) opaque++;
      assert.ok(opaque > size * size * 0.1, `${name} should have a visible logo`);
    }
    const ico = fs.readFileSync(path.join(dir, 'icon.ico'));
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    const count = ico.readUInt16LE(4);
    const sizes = [];
    for (let i = 0; i < count; i++) {
      const e = 6 + i * 16;
      const size = ico[e] || 256;
      const len = ico.readUInt32LE(e + 8);
      const off = ico.readUInt32LE(e + 12);
      assert.equal(ico.readUInt16LE(e + 6), 32);
      const png = decodePng(ico.subarray(off, off + len));
      assert.equal(png.width, size);
      sizes.push(size);
    }
    for (const s of [16, 32, 48, 256]) assert.ok(sizes.includes(s), `ico has ${s}px`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('committed assets exist and match their declared sizes', () => {
  for (const [name, size] of [['icon.png', 256], ['tray-16.png', 16], ['tray-32.png', 32]]) {
    const png = decodePng(fs.readFileSync(path.join(ROOT, 'assets', name)));
    assert.equal(png.width, size);
  }
  const ico = fs.readFileSync(path.join(ROOT, 'assets', 'icon.ico'));
  assert.equal(ico.readUInt16LE(2), 1);
});

test('preload Codex bridge invokes the Codex connect channels', async () => {
  const { api, invoked } = loadPreload();
  await api.codexConnect('ignored');
  await api.codexDisconnect();
  assert.deepEqual(invoked, [['vortex:codex-connect'], ['vortex:codex-disconnect']]);
});

test('preload limits bridge: status-line connect (allowNew only when exactly true), disconnect, refresh', async () => {
  const { api, invoked } = loadPreload();
  await api.statuslineConnect();
  await api.statuslineConnect(true);
  await api.statuslineConnect('yes');
  await api.statuslineDisconnect('ignored');
  await api.usageRefresh('ignored');
  assert.deepEqual(invoked, [
    ['vortex:statusline-connect', false],
    ['vortex:statusline-connect', true],
    ['vortex:statusline-connect', false],
    ['vortex:statusline-disconnect'],
    ['vortex:usage-refresh']
  ]);
});

test('limits: the Limits tab has its top-strip title in both locales and sits after Agents in the dock', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['head.usageA', 'head.usageB', 'tab.usage']) {
      assert.equal(typeof dict[key], 'string', `${lang}.json missing ${key}`);
      assert.ok(dict[key].trim(), `${lang}.json empty ${key}`);
    }
  }
  const order = [...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]);
  // tabs: the ten-tab dock order (launcher: before the Drawer)
  assert.deepEqual(order, ['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer']);
  assert.ok(html.indexOf('id="viewUsage"') < html.indexOf('id="viewSettings"'), '#viewUsage comes before #viewSettings');
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /usage: \['head\.usageA', 'head\.usageB'\]/);
});

// strip: the status line on the closed pill and the right-click toggle (static renderer checks)
test('strip: the pill strip markup, the right-click handler, the CSS rules and the strings are in place', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const pillOpen = html.indexOf('<div id="pill"');
  const pillBody = html.indexOf('<span id="pillBody"', pillOpen);
  const stripAt = html.indexOf('<span id="pillStrip" class="pill__strip" aria-hidden="true"></span>', pillOpen);
  assert.ok(pillOpen >= 0 && pillBody > pillOpen, '#pill and #pillBody');
  assert.ok(stripAt > pillOpen && stripAt < pillBody, '#pillStrip sits in #pill, next to the face, before the body');
  // Direct child: no element is still open between the face and the strip.
  const between = html.slice(html.indexOf('</span>', html.indexOf('class="pill__face"')) + 7, stripAt);
  assert.ok(!/<(?!!--)[a-z]/i.test(between), 'nothing opens between .pill__face and #pillStrip: ' + JSON.stringify(between));
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf('../shared/strip-events.js') >= 0, 'strip-events.js is loaded');
  assert.ok(scripts.indexOf('../shared/strip-events.js') < scripts.indexOf('island.js'), 'strip-events.js loads before island.js');

  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /dom\.island\.addEventListener\('contextmenu'/, 'the island has a contextmenu listener');
  assert.match(js, /window\.addEventListener\('contextmenu'/, 'the transparent area suppresses the menu too');
  assert.match(js, /popoverClosedAt/);
  assert.match(js, /dataset\.strip|data-strip/);
  assert.match(js, /window\.VortexStripEvents/);
  assert.match(js, /closest\('input, textarea, \[contenteditable\]'\)/, 'text fields keep their native menu');

  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  for (const color of ['green', 'red', 'blue', 'amber', 'accent']) {
    assert.ok(css.includes(`.island[data-strip="${color}"] `) || css.includes(`.island[data-strip="${color}"]  `), `data-strip="${color}" rule`);
  }
  assert.match(css, /\.island\[data-mode="peek"\] \.pill__strip, \.island\.is-expanded \.pill__strip \{ opacity: 0; \}/);
  const title = css.indexOf('/* ===== Status strip ===== */');
  const vivid = css.indexOf('/* ===== Theme: vivid ===== */');
  const formal = css.indexOf('/* ===== Theme: Formal ===== */');
  assert.ok(title > 0 && vivid > title && formal > vivid, 'the Status strip section sits before the Vivid and Formal theme blocks');
  assert.match(css, /\.island\[data-theme="formal"\] \.pill__strip \{ bottom: 4px; \}/);

  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['strip.label', 'strip.idle', 'strip.green', 'strip.red', 'strip.blue', 'strip.amber', 'strip.accent']) {
      assert.equal(typeof dict[key], 'string', `${lang}.json missing ${key}`);
      assert.ok(dict[key].trim(), `${lang}.json empty ${key}`);
    }
    assert.ok(dict['strip.label'].includes('{state}'), `${lang}.json strip.label carries {state}`);
  }
});

test('strip: main subscribes to the arrive event and sends the strip signal for PC notifications', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /arrive: onNotificationArrive/);
  assert.match(main, /signalRenderer\(\{ type: 'strip', color: 'blue', source: 'pc-notification' \}\)/);
  const notifications = fs.readFileSync(path.join(ROOT, 'src', 'main', 'notifications.js'), 'utf8');
  assert.ok(notifications.indexOf("emitter.emit('arrive'") < notifications.indexOf("emitter.emit('peek'"), 'arrive fires before the peek check');
});

test('theme: Classic (formal) is the theme label, Compact the size label, and the first frame paints the stored theme', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'en.json'), 'utf8'));
  const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'tr.json'), 'utf8'));
  assert.equal(en['theme.formal'], 'Classic');
  assert.equal(tr['theme.formal'], 'Classic');
  assert.equal(en['settings.sizeClassic'], 'Compact');
  assert.equal(tr['settings.sizeClassic'], 'Kompakt');

  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const start = main.indexOf('function createWindow()');
  assert.ok(start >= 0, 'createWindow');
  const body = main.slice(start, main.indexOf('\n}\n', start));
  assert.match(body, /URLSearchParams/);
  assert.match(body, /'theme'/);
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /const BOOT_THEME = new URLSearchParams\(location\.search\)\.get\('theme'\)/);
});

// timer: the focus timer tab, its dock button, the alarm, the late path and the focus-mode restore
test('timer: the tab markup, the dock order, the alarm, the ring property and the main wiring are in place', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['viewFocus', 'timerBox', 'timerWheel', 'timerHours', 'timerMinutes', 'timerStart', 'timerReset', 'timerPresets', 'timerEnd']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  }
  assert.match(html, /<button id="tabFocus"[^>]*data-tab="focus"[^>]*aria-controls="viewFocus"/);
  assert.match(html, /id="viewFocus" class="view view--focus" role="tabpanel" aria-labelledby="tabFocus"/);
  assert.match(html, /data-setting="timerFocus"/);
  assert.ok(html.indexOf('id="tabUsage"') < html.indexOf('id="tabFocus"') && html.indexOf('id="tabFocus"') < html.indexOf('id="tabDrawer"'), 'Timer sits between Limits and Drawer');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['tab.focus', 'head.focusA', 'head.focusB', 'timer.start', 'timer.pause', 'timer.resume', 'timer.reset', 'timer.done',
      'timer.end', 'timer.finishedAt', 'timer.pillLabel', 'settings.timerFocus', 'notify.timerTitle', 'notify.timerBody']) {
      assert.equal(typeof dict[key], 'string', `${lang}.json missing ${key}`);
      assert.ok(dict[key].trim(), `${lang}.json empty ${key}`);
    }
  }
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /const TABS = \['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer'\]/);
  assert.match(js, /focus: \['head\.focusA', 'head\.focusB'\]/);
  assert.match(js, /sig\.late === true/, 'the late end path');
  assert.match(js, /if \(musicVisible\(now\)\) return 'music';\n    if \(timerActive\(\)\) return 'idle';/, 'music takes the pill, the timer stays as a ring');
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8'), /\.island\[data-timer\]\[data-mode="music"\] \.pill__art::after/, 'the timer ring around the cover art');
  const sound = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'sound.js'), 'utf8');
  assert.match(sound, /\n    alarm\(t\) \{/);
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  assert.match(css, /@property --timer-pct \{/);
  const title = css.indexOf('/* ===== Focus timer ===== */');
  assert.ok(title > css.indexOf('/* ===== Status strip ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Focus timer section sits after the strip, before the themes');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const at = main.indexOf('function setSettings(');
  const body = main.slice(at, main.indexOf('\n}\n', at));
  assert.match(body, /setFocusRestore\(null\)/, 'a manual focus toggle cancels the timer restore');
  assert.match(body, /opts\.fromTimer === true/);
  assert.match(main, /const \{ createTimer, MAX_MS \} = require\('\.\/timer'\)/);
  assert.match(main, /timerFocus: isBool/);
});

// clipboard: the history tab, its header chips, Settings › Clipboard and the main wiring
test('clipboard: the tab markup, the dock order, the header chips and the main wiring are in place', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['viewClipboard', 'clipSearch', 'clipSearchInput', 'clipPaused', 'clipList', 'clipEmpty', 'clipStatus',
    'chipClipPause', 'btnClipClear', 'tabClipboard', 'setClipboard', 'clipAutoSeg', 'clipAutoLabel']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  }
  assert.match(html, /<button id="tabClipboard"[^>]*data-tab="clipboard"[^>]*aria-controls="viewClipboard"/);
  assert.match(html, /id="viewClipboard" class="view view--clipboard" role="tabpanel" aria-labelledby="tabClipboard"/);
  assert.match(html, /id="chipClipPause"[^>]*data-for="clipboard"/);
  assert.match(html, /id="btnClipClear"[^>]*data-for="clipboard"/);
  assert.match(html, /class="snav__item" data-group="clipboard"/);
  assert.match(html, /<section class="sgroup" data-group="clipboard">/);
  for (const v of ['never', '1h', '24h', 'exit']) assert.match(html, new RegExp(`role="radio" data-clip-auto="${v}"`));
  assert.ok(html.indexOf('id="tabFocus"') < html.indexOf('id="tabClipboard"') && html.indexOf('id="tabClipboard"') < html.indexOf('id="tabDrawer"'), 'Clipboard sits between Timer and Drawer');
  assert.ok(html.indexOf('data-group="notifications"') < html.indexOf('data-group="clipboard"') && html.indexOf('data-group="clipboard"') < html.indexOf('data-group="music"'), 'Settings › Clipboard sits after PC notifications');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['tab.clipboard', 'head.clipboardA', 'head.clipboardB', 'settings.clipboard', 'settings.clipAuto', 'settings.clipAutoHint',
      'settings.clipAutoNever', 'settings.clipAuto1h', 'settings.clipAuto24h', 'settings.clipAutoExit', 'clip.search', 'clip.pause', 'clip.resume',
      'clip.pausedNote', 'clip.clearAll', 'clip.clearConfirm', 'clip.copy', 'clip.copied', 'clip.copyFailed', 'clip.pin', 'clip.unpin',
      'clip.pinned', 'clip.delete', 'clip.image', 'clip.screenshot', 'clip.empty', 'clip.emptyHint', 'clip.emptyPrivacy', 'clip.noResults']) {
      assert.equal(typeof dict[key], 'string', `${lang}.json missing ${key}`);
      assert.ok(dict[key].trim(), `${lang}.json empty ${key}`);
    }
  }
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /clipboard: \['head\.clipboardA', 'head\.clipboardB'\]/);
  assert.match(js, /clipboard: dom\.viewClipboard/);
  assert.match(js, /else if \(panelView === 'clipboard'\) renderClipboard\(\);/);
  assert.match(js, /which === 'clipboard' \? \$\('setClipboard'\)/);
  assert.match(js, /call\('clipboardThumb', item\.id\)/, 'thumbnails are fetched on demand');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  assert.match(css, /\.island\[data-tab="clipboard"\] \.hd__end \[data-for~="clipboard"\]/, 'the data-for rule shows the clipboard chips');
  const title = css.indexOf('/* ===== Clipboard ===== */');
  assert.ok(title > css.indexOf('/* ===== Focus timer ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Clipboard section sits after the timer, before the themes');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const destructures = main.match(/^const \{[^}]*\bclipboard\b[^}]*\} = electron;$/gm) || [];
  assert.equal(destructures.length, 1, 'main.js destructures clipboard from electron exactly once');
  assert.match(destructures[0], /\bnativeImage, clipboard, desktopCapturer\b/);
  assert.match(main, /SENSITIVE_FORMATS\.some\(/, 'password-manager copies are never recorded');
  assert.match(main, /clipboardPaused: isBool/);
  assert.match(main, /clipboardAutoClear: \(v\) => require\('\.\/config'\)\.isClipboardAutoClear\(v\)/);
  assert.match(main, /clipboard: ctx\.fake && ctx\.fake\.clipboard \? ctx\.fake\.clipboard : clipboardState\(\)/);
  assert.match(main, /if \(!SMOKE\) ctx\.clipboardPoller\.start\(\);/, 'the poller never runs in smoke');
});

// notes: the notes tab, its keyboard rules, the IPC wiring; tabs: the dock gear and Hide tabs
test('notes: the tab markup, the keyboard rules and the main wiring are in place', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['viewNotes', 'noteNew', 'noteSearch', 'noteSearchInput', 'noteList', 'noteEmpty', 'noteEmptyTitle', 'noteEmptyHint',
    'noteStatus', 'noteUndo', 'tabNotes']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  }
  assert.match(html, /<button id="tabNotes"[^>]*data-tab="notes"[^>]*aria-controls="viewNotes"/);
  assert.match(html, /id="viewNotes" class="view view--notes" role="tabpanel" aria-labelledby="tabNotes"/);
  assert.match(html, /<textarea id="noteNew" class="input note__new" rows="1" maxlength="4096"/);
  assert.match(html, /id="noteList" class="nlist notelist"/);
  assert.ok(html.indexOf('id="tabClipboard"') < html.indexOf('id="tabNotes"') && html.indexOf('id="tabNotes"') < html.indexOf('id="tabDrawer"'), 'Notes sits between Clipboard and Drawer');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf('../shared/notes-format.js') >= 0, 'notes-format.js is loaded');
  assert.ok(scripts.indexOf('../shared/notes-format.js') < scripts.indexOf('island.js'), 'notes-format.js loads before island.js');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['tab.notes', 'head.notesA', 'head.notesB', 'notes.placeholder', 'notes.search', 'notes.empty', 'notes.emptyHint',
      'notes.edit', 'notes.editHint', 'notes.pin', 'notes.unpin', 'notes.delete', 'notes.deleted', 'notes.undo', 'notes.check',
      'notes.uncheck', 'notes.updated', 'notes.noResults']) {
      assert.equal(typeof dict[key], 'string', `${lang}.json missing ${key}`);
      assert.ok(dict[key].trim(), `${lang}.json empty ${key}`);
    }
  }
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /notes: \['head\.notesA', 'head\.notesB'\]/);
  assert.match(js, /notes: dom\.viewNotes/);
  assert.match(js, /else if \(panelView === 'notes'\) renderNotes\(\);/);
  const start = js.indexOf('// ---------- notes: quick notes ----------');
  const end = js.indexOf('// ---------- tabs: hidden tabs and the dock gear ----------');
  assert.ok(start > 0 && end > start, 'the notes section exists');
  const notes = js.slice(start, end);
  assert.match(notes, /e\.isComposing \|\| e\.keyCode === 229/, 'Enter never saves while an IME composes');
  assert.match(notes, /e\.stopPropagation\(\)/, 'Esc in a note box never reaches the document handler');
  assert.match(notes, /call\('notesToggle', id, index, expected\)/, 'the toggle sends the rendered updatedAt');
  assert.match(js, /el\.tagName === 'TEXTAREA' && el\.value/, 'the global Esc treats a textarea like an input');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Notes ===== */');
  assert.ok(title > css.indexOf('/* ===== Clipboard ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Notes section sits after the clipboard, before the themes');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  for (const ch of ['notes-add', 'notes-update', 'notes-remove', 'notes-restore', 'notes-pin', 'notes-toggle']) {
    assert.ok(main.includes(`handleIsland('vortex:${ch}'`), `main handles vortex:${ch} through handleIsland`);
  }
  assert.match(main, /notes: ctx\.fake && ctx\.fake\.notes \? ctx\.fake\.notes : notesState\(\)/);
  assert.match(main, /createNotes\(\{ dir: SMOKE \? null : app\.getPath\('userData'\)/, 'smoke keeps notes in memory only');
  assert.match(main, /flush\(\(\) => ctx\.notes && ctx\.notes\.flush\(\)\);/, 'notes are flushed at shutdown (flushStores)');
});

test('tabs: the dock gear, Hide tabs and the hidden-tab rules are in place', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<button id="dockSettings" class="icon-btn dock__gear"[^>]*data-i18n-label="header\.settings"/);
  assert.ok(html.indexOf('id="dockSettings"') < html.indexOf('id="tabBar"'), 'the gear sits at the left end of the dock');
  assert.match(html, /<div id="hideTabs" class="chips hide-tabs" role="group" aria-labelledby="hideTabsLabel">/);
  assert.ok(html.indexOf('id="sizeSeg"') < html.indexOf('id="hideTabs"') && html.indexOf('id="hideTabs"') < html.indexOf('id="pillDateSeg"'), 'Hide tabs follows the island size row');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['settings.hideTabs', 'settings.hideTabsHint', 'settings.tabHidden', 'settings.tabShown']) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim(), `${lang}.json ${key}`);
    }
    assert.match(dict['settings.tabHidden'], /\{tab\}/);
    assert.match(dict['settings.tabShown'], /\{tab\}/);
  }
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /chip\.className|make\('button', 'pchip hide-tabs__chip'\)/, 'the Hide tabs chips are .pchip buttons');
  assert.match(js, /chip\.setAttribute\('role', 'checkbox'\)/);
  assert.match(js, /b\.hidden = !shown\.includes\(b\.dataset\.tab\)/, 'hidden tabs leave the dock');
  assert.match(js, /which === 'tabs' \? rowOf\('#hideTabs'\)/);
  assert.match(js, /const list = dockTabs\(\);/, 'the arrow keys skip hidden tabs');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Nine tabs ===== */');
  assert.ok(title > css.indexOf('/* ===== Notes ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Nine tabs section sits after Notes, before the themes');
  assert.match(css, /\.dock__gear \{ position: absolute; left: -2px;/);
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /hiddenTabs: \(v\) => require\('\.\/config'\)\.isHiddenTabs\(v\)/);
});

// shot: the camera chip, the capture-key row, the bridge and the one extra global shortcut
test('shot: the camera chip, the capture-key row and the screenshot shortcut wiring are in place', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['chipShot', 'captureKey', 'captureHint', 'btnCaptureOff']) assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  assert.match(html, /<button id="chipShot" class="hchip hchip--icon" type="button" data-for="drawer" data-i18n-label="shot\.button">/);
  assert.ok(html.indexOf('id="chipShot"') < html.indexOf('id="chipPhone"'), 'the camera chip sits before the phone chip');
  assert.match(html, /<kbd id="captureKey" class="kbd capture__key" role="button" tabindex="0"/);
  assert.match(html, /<button id="btnCaptureOff" type="button" class="btn btn--small" data-i18n="settings\.captureOffBtn">/);
  assert.match(html, /<div class="setting setting--capture">/);
  assert.ok(html.indexOf('id="shortcutKey"') < html.indexOf('id="captureKey"'), 'the Shortcut row precedes the Screenshot key row');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf('../shared/accel.js') >= 0 && scripts.indexOf('../shared/accel.js') < scripts.indexOf('island.js'), 'accel.js loads before island.js');
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['shot.button', 'shot.saved', 'shot.failed', 'shot.errNoSource', 'shot.errDisplay', 'shot.errCapture', 'shot.errSave',
      'settings.captureKey', 'settings.captureKeyHint', 'settings.captureOff', 'settings.captureOffKey', 'settings.captureRecording',
      'settings.captureRecordingHint', 'settings.captureOffBtn', 'settings.captureTaken', 'settings.captureInvalid', 'settings.captureFailed',
      'settings.captureAltGr']) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim(), `${lang}.json ${key}`);
    }
    assert.match(dict['settings.captureAltGr'], /\{key\}/);
    assert.match(dict['settings.captureFailed'], /\{error\}/);
  }
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /Accel\.accelFromEvent\(e\)/, 'the recorder builds the key from the event (e.code)');
  assert.match(js, /which === 'capture' \? rowOf\('#captureKey'\)/);
  assert.match(js, /if \(sig\.type === 'screenshot'\) \{/);
  assert.match(js, /e\.stopPropagation\(\); \/\/ never the island's Esc or Y \/ N handlers/);
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Screenshot ===== */');
  assert.ok(title > css.indexOf('/* ===== Nine tabs ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Screenshot section sits after Nine tabs, before the themes');
  assert.match(css, /\.kbd\.is-recording \{[^}]*outline: 2px solid var\(--c-accent\)/);
  assert.match(css, /\.no-anim \.kbd\.is-recording \{ animation: none; \}/);
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /screenshotShortcut: \(v\) => typeof v === 'string' && v\.length <= 64/);
  assert.match(main, /handleIsland\('vortex:screenshot'/);
  assert.match(main, /\{ key: 'screenshotShortcut', registered: 'shotShortcut', errorField: 'screenshotShortcutError', action: \(\) => takeScreenshot\('key'\) \}/);
  assert.match(main, /shortcutErrors: \{ toggle: ctx\.shortcutError, screenshot: ctx\.screenshotShortcutError \}/);
  // Exactly one globalShortcut.register call, inside registerShortcuts, over the two-entry list.
  const registers = [...main.matchAll(/globalShortcut\.register\(/g)];
  assert.equal(registers.length, 1, 'one globalShortcut.register call');
  const fnStart = main.indexOf('function registerShortcuts() {');
  const fnEnd = main.indexOf('\n}\n', fnStart);
  assert.ok(fnStart > 0 && registers[0].index > fnStart && registers[0].index < fnEnd, 'the register call is inside registerShortcuts');
  const list = main.slice(main.indexOf('const SHORTCUTS = ['), main.indexOf('];', main.indexOf('const SHORTCUTS = [')));
  assert.equal((list.match(/\{ key: '/g) || []).length, 2, 'two global shortcuts: the toggle and the screenshot key');
  assert.match(main, /if \(img && !SMOKE\) \{/, 'smoke never writes the real system clipboard');
  assert.match(main, /picturesDir: SMOKE \? path\.join\(app\.getPath\('userData'\), 'pictures'\) : app\.getPath\('pictures'\)/);
  // The bridge sends no arguments.
  const { api, invoked } = loadPreload();
  await api.screenshot('ignored');
  assert.deepEqual(invoked, [['vortex:screenshot']]);
});

// phone: the share panel, the pill glyph, the bridge, no "coming soon" left, and the one dependency
test('phone: the share panel, the pill glyph and the bridge are in place, and nothing says "soon" any more', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['phonePanel', 'phoneQr', 'phoneUrl', 'phoneStatus', 'phoneStop', 'pillPhone']) assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  assert.ok(html.includes('<button id="chipPhone" class="hchip hchip--phone" type="button" data-for="drawer" aria-pressed="false" data-i18n-title="phone.hint">'));
  assert.ok(html.includes('<button id="drawerPhone" class="drawer__phone" type="button" data-i18n-title="phone.hint">'));
  assert.ok(html.includes('<button id="drawerPhoneMini" class="drawer__phone drawer__phone--mini" type="button" data-i18n-title="phone.hint">'));
  assert.ok(html.indexOf('id="phonePanel"') > html.indexOf('id="viewDrawer"') && html.indexOf('id="phonePanel"') < html.indexOf('id="viewUsage"'), 'the panel sits inside the Drawer view');
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.ok(!js.includes('phoneSoon'), 'phoneSoon is gone from island.js');
  assert.ok(js.includes("if (state.phone.running) return 'drawer';"), 'a double-click on the pill opens the Drawer while sharing');
  assert.ok(js.includes("if (sig.type === 'phone') {"));
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(js.slice(js.indexOf('// ---------- phone:'), js.indexOf('function bindShotEvents'))), 'the QR is built with DOM calls only');
  // No "coming soon" key anywhere under src/ (and none left in the locales).
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(path.join(ROOT, 'src'))) {
    if (!/\.(js|html|css|json)$/.test(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(!text.includes('chip.phoneSoon') && !text.includes('"chip.soon"') && !text.includes("'chip.soon'"), `no soon key in ${path.relative(ROOT, f)}`);
  }
  for (const lang of ['en', 'tr']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['phone.hint', 'phone.stop', 'phone.close', 'phone.stopsIn', 'phone.noLan', 'phone.listenFailed', 'phone.addressLost',
      'phone.noRequestYet', 'phone.pillLabel', 'phone.uploading', 'phone.received', 'phone.receivedCount', 'notify.phoneTitle', 'notify.phoneBody', 'drawer.evicted']) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim(), `${lang}.json ${key}`);
    }
  }
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Phone share ===== */');
  assert.ok(title > css.indexOf('/* ===== Screenshot ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Phone share section sits after Screenshot, before the themes');
  assert.ok(!css.includes('is-soon'), 'the "soon" styles are gone');
  assert.match(css, /\.phone__qr \{[^}]*background: #fff;/, 'the QR box is white in every theme');
  // Main: the share is never stopped by the island collapsing; one dependency only.
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.ok(!main.includes('!ctx.expanded && ctx.phone'), 'no vortex:expanded → phone.stop coupling');
  const expandedHandler = main.slice(main.indexOf("ipcMain.on('vortex:expanded'"), main.indexOf("ipcMain.handle('vortex:decide'"));
  assert.ok(!expandedHandler.includes('phone'), 'the expanded handler leaves the share alone');
  for (const ch of ['vortex:phone-start', 'vortex:phone-stop', 'vortex:phone-adapters']) assert.ok(main.includes(`handleIsland('${ch}'`), ch);
  assert.ok(main.includes("phoneAdapter: (v) => v === null || (typeof v === 'string' && /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(v))"), 'SETTABLE.phoneAdapter');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, { 'qrcode-generator': '1.4.4' });
  // The bridge: an address string or null, nothing else.
  const { api, invoked } = loadPreload();
  await api.phoneStart('192.168.1.24');
  await api.phoneStart({ evil: true });
  await api.phoneStop('ignored');
  await api.phoneAdapters('ignored');
  assert.deepEqual(invoked, [['vortex:phone-start', '192.168.1.24'], ['vortex:phone-start', null], ['vortex:phone-stop'], ['vortex:phone-adapters']]);
});

// battery / startup: the glyph, the Home chip, the low-battery strip hooks and Start with Windows
test('battery and Start with Windows: markup, renderer hooks, main login item and strings', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const bodyStart = html.indexOf('id="pillBody"');
  const bodyEnd = html.indexOf('id="peek"');
  const battery = html.indexOf('id="pillBattery"');
  assert.ok(battery > bodyStart && battery < bodyEnd, '#pillBattery is inside #pillBody');
  assert.ok(battery > html.indexOf('id="pillFocus"') && battery < html.indexOf('id="pillPct"'), '#pillBattery sits after #pillFocus, before #pillPct');
  assert.ok(html.includes('<div id="chipBattery" class="hchip hchip--static hchip--icon hchip--battery" data-for="home"'), '#chipBattery is a Home chip');
  assert.ok(html.includes('id="launchAtLoginHint"'), 'the Start with Windows hint has an id');
  assert.ok(html.includes('data-setting="batteryIndicator"'), 'the Show battery switch');
  assert.ok(html.indexOf('data-setting="batteryIndicator"') > html.indexOf('data-setting="launchAtLogin"'), 'Show battery comes right after Start with Windows');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf('../shared/battery.js') >= 0 && scripts.indexOf('../shared/battery.js') < scripts.indexOf('island.js'), 'battery.js loads before island.js');

  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.ok(js.includes('navigator.getBattery'), 'the renderer reads the Battery Status API');
  assert.ok(js.includes('batteryAlert'), 'the crossings come from batteryAlert');
  const init = js.slice(js.indexOf('function initBattery() {'), js.indexOf('function onBattery('));
  assert.ok(init.includes('if (SMOKE || DEMO) return;'), 'initBattery returns early in smoke and demo');
  const setStrip = js.slice(js.indexOf('function setStrip(ev) {'), js.indexOf('function clearStrip() {'));
  assert.ok(setStrip.includes('if (expanded) return false;') && setStrip.includes('return true;'), 'setStrip says whether it applied the event');
  assert.ok(js.includes("const STRIP_SOURCE_KEYS = { 'battery-low': 'strip.batteryLow', 'battery-critical': 'strip.batteryCritical', update: 'strip.update' };"));
  assert.ok(js.includes("key === 'launchAtLogin' ? !(state.loginItem"), 'the switch flips what it shows');
  assert.ok(!/CPU|RAM|cpuUsage|memoryUsage/.test(js.slice(js.indexOf('// ---------- battery:'), js.indexOf('// ---------- timer:'))), 'battery only, no CPU or RAM');

  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Battery ===== */');
  assert.ok(title > css.indexOf('/* ===== Phone share ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'the Battery section sits after Phone share, before the themes');
  assert.ok(css.includes('.pill__battery.is-tight .pill__battery-text { display: none; }'));

  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  assert.ok(main.includes('getLoginItemSettings(loginItemOptions())'), 'the state is read with the same options');
  assert.ok(main.includes('setLoginItemSettings({ ...loginItemOptions(),'), 'and written with them');
  const apply = main.slice(main.indexOf('function applyLoginItem(on) {'), main.indexOf('\n}\n', main.indexOf('function applyLoginItem(on) {')));
  assert.ok(apply.includes('if (SMOKE) { readLoginItem(); return; }'), 'smoke never writes the registry');
  const start = main.slice(main.indexOf('async function start('), main.indexOf('await startServer();', main.indexOf('async function start(')));
  assert.ok(start.includes('!login.on) applyLoginItem(true)'), 'start re-creates only a missing entry');
  assert.ok(!start.includes('if (ctx.config.get().launchAtLogin) applyLoginItem(true);'), 'no blind re-apply at start');
  assert.ok(main.includes('loginItem: ctx.loginItem || readLoginItem()'), 'the state carries the real login item');
  assert.match(main, /batteryIndicator: isBool/);

  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'en.json'), 'utf8'));
  const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'tr.json'), 'utf8'));
  assert.equal(en['settings.launchAtLogin'], 'Start with Windows');
  assert.equal(tr['settings.launchAtLogin'], 'Windows ile başlat');
  for (const key of ['settings.launchAtLoginBlocked', 'settings.launchAtLoginFailed', 'settings.battery', 'settings.batteryHint',
    'battery.pct', 'battery.label', 'battery.charging', 'strip.batteryLow', 'strip.batteryCritical']) {
    assert.ok(en[key] && tr[key], key);
  }
});

// launcher: the tenth tab, its view, the bridge and the main wiring
test('launcher: markup, dock, renderer hooks, main wiring, bridge channels and strings', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['viewLauncher', 'launcherGrid', 'launcherEmpty', 'launcherMenu', 'launcherStatus', 'launcherEmptyAdd']) {
    assert.ok(html.includes(`id="${id}"`), `#${id}`);
  }
  assert.match(html, /id="tabLauncher"[^>]*data-tab="launcher"/);
  assert.ok(html.indexOf('id="tabLauncher"') > html.indexOf('id="tabNotes"') && html.indexOf('id="tabLauncher"') < html.indexOf('id="tabDrawer"'));
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  assert.match(js, /const TABS = \[[^\]]*'launcher', 'drawer'\]/);
  assert.match(js, /launcher: \['head\.launcherA', 'head\.launcherB'\]/);
  const dragging = js.slice(js.indexOf('function draggingFiles(e) {'), js.indexOf('function overIsland('));
  assert.ok(dragging.includes('LAUNCHER_DRAG_TYPE'), 'a tile reorder is never a file drop');
  assert.ok(js.includes("const LAUNCHER_DRAG_TYPE = 'application/x-vortex-launcher';"));
  assert.ok(js.includes('img.draggable = false; // an <img> drag'), 'tile images are not draggable');
  // The Hide tabs chips come from TABS, so the launcher gets one.
  const hide = js.slice(js.indexOf('function renderHideTabs() {'), js.indexOf('function renderHideTabs() {') + 900);
  assert.ok(hide.includes('for (const tab of TABS)'));

  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const blur = main.slice(main.indexOf("win.on('blur'"), main.indexOf("win.on('blur'") + 200);
  assert.ok(blur.includes('!ctx.modalOpen'), 'the native dialog does not collapse the island');
  assert.equal((main.match(/\bdialog\b[^\n]*= electron;/g) || []).length, 1, 'dialog is destructured from electron once');
  for (const ch of ['add', 'pick', 'open', 'remove', 'move', 'icon']) assert.ok(main.includes(`handleIsland('vortex:launcher-${ch}'`), ch);
  assert.ok(main.includes('if (SMOKE) return { added: 0, smoke: true };'), 'smoke never opens a dialog');

  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const title = css.indexOf('/* ===== Launcher ===== */');
  assert.ok(title > css.indexOf('/* ===== Battery ===== */') && title < css.indexOf('/* ===== Theme: vivid ===== */'), 'Launcher after Battery, before the themes');
  const section = css.slice(title, css.indexOf('/* ===== Theme: vivid ===== */'));
  assert.ok(!section.includes('.section--perm'), 'no dead .section--perm rule');
  assert.ok(css.includes('.island[data-size="classic"]:not([data-tab="settings"]) .dock .tabs__tab { min-width: 24px; padding: 0 4px; }'), 'eleven tabs fit the Compact dock');

  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'en.json'), 'utf8'));
  const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'tr.json'), 'utf8'));
  assert.equal(en['tab.launcher'], 'Launcher');
  assert.equal(tr['tab.launcher'], 'Başlatıcı');
  for (const key of ['head.launcherA', 'head.launcherB', 'launcher.add', 'launcher.addApp', 'launcher.addFolder', 'launcher.pickTitle',
    'launcher.filterApps', 'launcher.filterAll', 'launcher.empty', 'launcher.emptyHint', 'launcher.added', 'launcher.full',
    'launcher.duplicate', 'launcher.addFailed', 'launcher.open', 'launcher.remove', 'launcher.missing', 'launcher.openFailed']) {
    assert.ok(en[key] && tr[key], key);
  }

  // The bridge: ids and an index; dropped files go through droppedPaths.
  const { api, invoked } = loadPreload({ webUtils: { getPathForFile: () => '' } });
  await api.launcherMove('ab12cd', '3');
  await api.launcherPick('folder');
  await api.launcherOpen('ab12cd');
  await api.launcherRemove('ab12cd');
  await api.launcherIcon('ab12cd');
  const none = await api.launcherAdd([{}]);
  assert.deepEqual(none, { added: 0, skipped: 0 }, 'a page-built File has no path');
  assert.deepEqual(invoked, [
    ['vortex:launcher-move', 'ab12cd', 3],
    ['vortex:launcher-pick', 'folder'],
    ['vortex:launcher-open', 'ab12cd'],
    ['vortex:launcher-remove', 'ab12cd'],
    ['vortex:launcher-icon', 'ab12cd']
  ]);
});

test('drawer drop: launcher routing, success lines and the Classic pill highlight', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'island.css'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');

  const drop = js.slice(js.indexOf('  function onDrop(e) {'), js.indexOf('  function islandSize() {'));
  assert.ok(drop.includes("call('launcherAdd', files)"), 'a drop on the open Launcher tab adds to the launcher');
  assert.ok(drop.includes("target === 'launcher'"), 'the drop is routed by target');
  assert.ok(drop.includes("call('drawerAdd', files)"), 'everything else goes to the drawer');
  assert.ok(js.includes("return expanded && panelView === 'launcher' ? 'launcher' : 'drawer';"), 'collapsed pill always means the drawer');
  for (const key of ["'drawer.addedOne'", "'drawer.added'", "'drawer.partial'", "'drawer.evicted'"]) {
    assert.ok(js.includes(key), key);
  }
  assert.ok(js.includes("dom.drawerStatus.classList.toggle('is-warn', Boolean(drawerMessage && !drawerMessage.ok));"), 'success lines are not warnings');
  assert.ok(main.includes('evicted: evicted || 0'), 'main returns the eviction count');

  const formal = css.slice(css.indexOf('[data-theme="formal"]'));
  assert.ok(formal.includes('.island[data-theme="formal"].is-dragover:not(.is-expanded) .pill { box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.6); }'), 'Classic pill drop ring');

  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'en.json'), 'utf8'));
  const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'locales', 'tr.json'), 'utf8'));
  for (const key of ['drawer.addedOne', 'drawer.added', 'drawer.partial', 'drawer.evicted', 'drawer.addFailed', 'launcher.dropActive']) {
    assert.ok(en[key] && tr[key], key);
  }
  assert.equal(tr['drawer.added'], '{n} öğe Çekmece\'ye eklendi');
  assert.equal(tr['drawer.partial'], '{added} eklendi, {skipped} atlandı');
});

test('update: About markup, Home card, main wiring and the preload channel', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const upd = fs.readFileSync(path.join(ROOT, 'src', 'main', 'updater.js'), 'utf8');
  for (const id of ['setAbout', 'updateStatus', 'btnUpdateCheck', 'btnUpdateAction', 'homeUpdate']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes('class="snav__item" data-group="about"'));
  assert.ok(html.includes('data-setting="autoUpdateCheck"'));
  assert.ok(!main.includes('releases/latest'), 'the release URL lives only in updater.js');
  assert.ok(upd.includes('releases/latest'));
  assert.ok(main.includes("spawn(plan.file, ['/S', '--force-run']"));
  assert.ok(main.includes('INSTALL_WATCH_MS'));
  assert.ok(main.includes("child.once('exit'"));
  assert.ok(main.includes('isReleasePageUrl('));
  const install = main.slice(main.indexOf('function installUpdate()'), main.indexOf('function registerIpcUpdate()'));
  assert.ok(install.includes('flushStores()'), 'installUpdate saves first');
  const shut = main.slice(main.indexOf('function shutdown()'), main.indexOf('function shutdown()') + 2500);
  assert.ok(shut.includes('flushStores()'), 'shutdown saves through flushStores');

  const { api, invoked } = loadPreload({ webUtils: { getPathForFile: () => '' } });
  await api.updateOpenPage('x');
  await api.updateOpenPage('file');
  await api.updateDismiss('0.6.1');
  assert.deepEqual(invoked, [
    ['vortex:update-open', 'page'],
    ['vortex:update-open', 'file'],
    ['vortex:update-dismiss', '0.6.1']
  ]);
});
