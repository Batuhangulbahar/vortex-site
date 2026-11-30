'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  createNotifications, isSafeAppId, openAppArgs, MAX_ITEMS, OWN_APP_ID, SCRIPT
} = require('../src/main/notifications');

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function setup(cfg = {}, extra = {}) {
  const config = { pcNotifications: true, notificationContent: true, focusMode: false, mutedApps: [], ...cfg };
  const helpers = [];
  const spawned = [];
  const fakeCreateHelper = (opts) => {
    const h = {
      opts,
      running: false,
      starts: 0,
      stops: 0,
      start() { this.running = true; this.starts += 1; },
      stop() { this.running = false; this.stops += 1; },
      sent: [],
      send(obj) { this.sent.push(obj); return true; }
    };
    helpers.push(h);
    return h;
  };
  const spawnImpl = (file, args, opts) => {
    const child = new EventEmitter();
    child.unref = () => {};
    spawned.push({ file, args, opts });
    setImmediate(() => (extra.spawnFails ? child.emit('error', new Error('ENOENT')) : child.emit('spawn')));
    return child;
  };
  const n = createNotifications({
    getConfig: () => config,
    createHelper: fakeCreateHelper,
    spawnImpl,
    now: () => 5000,
    ...extra.options
  });
  const peeks = [];
  let changes = 0;
  n.on('peek', (p) => peeks.push(p));
  n.on('change', () => { changes += 1; });
  const toast = (id, more = {}) => n.handleMessage({
    type: 'notification', id, appId: 'Discord.App', app: 'Discord', title: `t${id}`, body: `b${id}`, time: 1000 + id, icon: null, ...more
  });
  return { n, config, helpers, spawned, peeks, toast, changes: () => changes };
}

test('a notification is stored newest first and peeks', () => {
  const { n, toast, peeks } = setup();
  n.handleMessage({ type: 'status', access: 'Allowed' });
  toast(1);
  toast(2);
  const s = n.getState();
  assert.equal(s.available, true);
  assert.equal(s.access, 'Allowed');
  assert.deepEqual(s.items.map((i) => i.id), [2, 1]);
  assert.equal(s.items[0].title, 't2');
  assert.equal(s.items[0].body, 'b2');
  assert.equal(s.items[0].app, 'Discord');
  assert.equal(s.unread, 2);
  assert.equal(peeks.length, 2);
  assert.equal(peeks[1].title, 't2');
});

test('dedupes by id, also after dismiss and clear', () => {
  const { n, toast, peeks } = setup();
  toast(7);
  toast(7, { title: 'again' });
  assert.equal(n.getState().items.length, 1);
  assert.equal(n.getState().items[0].title, 't7');
  assert.equal(n.dismiss(7), true);
  toast(7);
  assert.equal(n.getState().items.length, 0);
  toast(8);
  n.clear();
  toast(8);
  assert.equal(n.getState().items.length, 0);
  assert.equal(peeks.length, 2);
  // numeric and string ids are the same key
  toast(9);
  toast('9');
  assert.equal(n.getState().items.length, 1);
});

test('keeps at most 50 items, dropping the oldest', () => {
  const { n, toast } = setup();
  for (let i = 1; i <= 60; i += 1) toast(i);
  const s = n.getState();
  assert.equal(MAX_ITEMS, 50);
  assert.equal(s.items.length, 50);
  assert.equal(s.items[0].id, 60);
  assert.equal(s.items.at(-1).id, 11);
  assert.equal(s.unread, 50);
});

test('notificationContent=false: title and body never leave main', () => {
  const { n, toast, peeks, config } = setup({ notificationContent: false });
  const secret = 'SECRET-MESSAGE-TEXT';
  toast(1, { title: secret, body: `${secret} body` });
  const state = n.getState();
  assert.equal(state.items[0].title, '');
  assert.equal(state.items[0].body, '');
  assert.equal(state.items[0].contentHidden, true);
  assert.equal(state.items[0].app, 'Discord');
  assert.ok(!JSON.stringify(state).includes(secret));
  assert.equal(peeks.length, 1);
  assert.ok(!JSON.stringify(peeks).includes(secret));
  // switching content back on shows the text again (it only ever lived in memory)
  config.notificationContent = true;
  assert.equal(n.getState().items[0].title, secret);
  assert.equal(n.getState().items[0].contentHidden, false);
});

test('focus mode collects silently: no peek, still listed and unread', () => {
  const { n, toast, peeks, config } = setup({ focusMode: true });
  toast(1);
  assert.equal(peeks.length, 0);
  assert.equal(n.getState().items.length, 1);
  assert.equal(n.getState().unread, 1);
  config.focusMode = false;
  toast(2);
  assert.equal(peeks.length, 1);
  assert.equal(n.getState().items.length, 2);
});

test('the retired doNotDisturb key no longer silences peeks on its own', () => {
  const { toast, peeks } = setup({ doNotDisturb: true });
  toast(1);
  assert.equal(peeks.length, 1);
});

test('muted apps: new toasts are dropped, existing ones hidden', () => {
  const { n, toast, peeks, config } = setup();
  toast(1, { appId: 'WhatsApp.App' });
  toast(2);
  config.mutedApps = ['Discord.App'];
  let s = n.getState();
  assert.deepEqual(s.items.map((i) => i.appId), ['WhatsApp.App']);
  assert.equal(s.unread, 1);
  toast(3);
  assert.equal(peeks.length, 2);
  s = n.getState();
  assert.equal(s.items.length, 1);
  config.mutedApps = [];
  assert.equal(n.getState().items.length, 2); // toast 3 was never collected
});

test('removed events take the card away; unknown ids are ignored', () => {
  const { n, toast, changes } = setup();
  toast(1);
  toast(2);
  const before = changes();
  n.handleMessage({ type: 'removed', id: 1 });
  assert.deepEqual(n.getState().items.map((i) => i.id), [2]);
  assert.equal(changes(), before + 1);
  n.handleMessage({ type: 'removed', id: 999 });
  n.handleMessage({ type: 'removed', id: 'bogus' });
  assert.equal(changes(), before + 1);
});

test('access denied is reported and not available', () => {
  const { n } = setup();
  assert.equal(n.getState().access, 'unknown');
  assert.equal(n.getState().available, false);
  n.handleMessage({ type: 'status', access: 'Denied' });
  const s = n.getState();
  assert.equal(s.access, 'Denied');
  assert.equal(s.available, false);
  n.handleMessage({ type: 'status', access: 'something-odd' });
  assert.equal(n.getState().access, 'Unspecified');
  n.handleMessage({ type: 'status', access: 'Allowed' });
  assert.equal(n.getState().available, true);
});

test('helper failure makes notifications unavailable', () => {
  const { n, helpers } = setup();
  n.start();
  n.handleMessage({ type: 'status', access: 'Allowed' });
  assert.equal(n.getState().failed, false);
  helpers[0].opts.onStatus({ status: 'failed' });
  assert.equal(n.getState().available, false);
  assert.equal(n.getState().failed, true, 'the renderer can tell a dead helper from "no notifications yet"');
  assert.equal(n.getState().access, 'Allowed');
  helpers[0].opts.onStatus('running');
  assert.equal(n.getState().available, true);
  assert.equal(n.getState().failed, false);
});

test('start/stop/applyConfig follow pcNotifications', () => {
  const { n, helpers, config, toast } = setup();
  assert.equal(n.start(), true);
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].opts.script, SCRIPT);
  assert.equal(helpers[0].opts.name, 'notify');
  assert.equal(typeof helpers[0].opts.onMessage, 'function');
  assert.equal(n.running, true);
  toast(1);
  config.pcNotifications = false;
  n.applyConfig();
  assert.equal(helpers[0].running, false);
  assert.deepEqual(n.getState(), { available: false, access: 'unknown', failed: false, items: [], unread: 0 });
  toast(2);
  assert.equal(n.getState().items.length, 0);
  assert.equal(n.start(), false);
  config.pcNotifications = true;
  n.applyConfig();
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].running, true);
  assert.equal(helpers[0].starts, 2);
  n.stop();
  assert.equal(n.running, false);
});

test("Vortex's own toasts and malformed messages are ignored", () => {
  const { n, toast } = setup();
  toast(1, { appId: OWN_APP_ID });
  toast(-1);
  toast(1.5);
  toast(2, { appId: 42 });
  n.handleMessage(null);
  n.handleMessage('text');
  n.handleMessage({ type: 'error' });
  n.handleMessage({ type: 'notification' });
  assert.equal(n.getState().items.length, 0);
});

test('text is cleaned and capped; icons are kept once per app and validated', () => {
  const { n, toast } = setup();
  toast(1, {
    title: `a\u202eb\u0000c\nd ${'x'.repeat(400)}`,
    body: `line1\r\nline2\u200b ${'y'.repeat(700)}`,
    app: '',
    icon: PNG,
    time: 0
  });
  toast(2, { icon: null });
  toast(3, { appId: 'Other.App', icon: 'javascript:alert(1)' });
  const [three, two, one] = n.getState().items;
  assert.ok(one.title.startsWith('abc d '));
  assert.equal(one.title.length, 300);
  assert.ok(one.body.startsWith('line1\nline2 '));
  assert.equal(one.body.length, 600);
  assert.equal(one.app, 'Discord.App'); // falls back to the app id
  assert.equal(one.time, 5000); // falls back to now()
  assert.equal(one.icon, PNG);
  assert.equal(two.icon, PNG); // same app reuses the cached icon
  assert.equal(three.icon, null);
});

test('clear, markRead and the unread count', () => {
  const { n, toast, changes } = setup();
  toast(1);
  toast(2);
  assert.equal(n.getState().unread, 2);
  n.markRead();
  assert.equal(n.getState().unread, 0);
  assert.ok(n.getState().items.every((i) => i.read));
  const c = changes();
  n.markRead();
  assert.equal(changes(), c); // nothing changed, no event
  toast(3);
  assert.equal(n.getState().unread, 1);
  n.clear();
  assert.deepEqual(n.getState().items, []);
  assert.equal(n.getState().unread, 0);
  assert.equal(n.dismiss(3), false);
});

test('open launches explorer with the app id as a single argv entry, no shell', async () => {
  const { n, toast, spawned } = setup({}, { options: { platform: 'win32' } });
  toast(1, { appId: 'Microsoft.YourPhone_8wekyb3d8bbwe!App' });
  toast(2);
  assert.equal(await n.open(1), true);
  assert.equal(spawned.length, 1);
  assert.ok(/explorer\.exe$/i.test(spawned[0].file));
  assert.ok(path.win32.isAbsolute(spawned[0].file));
  assert.deepEqual(spawned[0].args, ['shell:AppsFolder\\Microsoft.YourPhone_8wekyb3d8bbwe!App']);
  assert.equal(spawned[0].opts.shell, false);
  assert.deepEqual(n.getState().items.map((i) => i.id), [2]); // the clicked card is gone
  assert.equal(await n.open(12345), false);
  assert.equal(spawned.length, 1);
});

test('open with an unsafe app id spawns nothing and removes the card', async () => {
  const bad = [
    'x" & calc.exe', 'a,b', '/select,C:\\Windows', '-flag', '..\\..\\Windows\\System32\\cmd.exe',
    'C:\\Tools\\..\\cmd.exe', 'a|b', 'a;b', 'a%PATH%', 'a\nb', 'a ', ''
  ];
  const { n, toast, spawned } = setup();
  bad.forEach((appId, i) => toast(i + 1, { appId }));
  const ids = n.getState().items.map((i) => i.id);
  for (const id of ids) assert.equal(await n.open(id), false);
  assert.equal(spawned.length, 0);
  assert.equal(n.getState().items.length, 0);
});

test('open removes the card when explorer cannot be started', async () => {
  const { n, toast } = setup({}, { spawnFails: true });
  toast(1);
  assert.equal(await n.open(1), false);
  assert.equal(n.getState().items.length, 0);
});

test('isSafeAppId and openAppArgs accept real AUMID shapes only', () => {
  const good = [
    'Microsoft.YourPhone_8wekyb3d8bbwe!App',
    'com.squirrel.Discord.Discord',
    'Chrome',
    '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App',
    '{6D809377-6AF0-444B-8957-A3773F02200E}\\Google\\Chrome\\Application\\chrome.exe',
    '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:\\Program Files\\Some App\\app.exe'
  ];
  for (const id of good) assert.equal(isSafeAppId(id), true, id);
  assert.deepEqual(openAppArgs('Chrome'), ['shell:AppsFolder\\Chrome']);
  for (const id of ['', 'a"b', 'a b"', 'x'.repeat(301), '\\\\server\\share', 'a/b', 'a<b', 'a>b', 'a^b', 'a*b', 'a?b', 'a\tb', 'C:x', 123, null]) {
    assert.equal(isSafeAppId(id), false, String(id));
    assert.equal(openAppArgs(id), null);
  }
});

test('notify.ps1 is ASCII-only and skips Vortex toasts', () => {
  const src = fs.readFileSync(SCRIPT);
  assert.ok(src.every((b) => b < 0x80), 'notify.ps1 must be ASCII');
  const text = src.toString('ascii');
  assert.ok(text.includes(`'${OWN_APP_ID}'`));
  assert.ok(text.includes('UTF8Encoding $false'));
  assert.ok(/param\(\s*\[int\]\$Parent/.test(text));
});

test('pause/resume tell the helper to stop polling while the session is locked', () => {
  const { n, helpers } = setup();
  n.pause(); // before start: nothing to send yet, but remembered
  n.start();
  const h = helpers[0];
  h.opts.onStatus('running');
  assert.deepEqual(h.sent, [{ cmd: 'pause' }], 'a (re)started helper is paused again');
  n.resume();
  assert.deepEqual(h.sent.at(-1), { cmd: 'resume' });
  h.opts.onStatus('running');
  assert.equal(h.sent.length, 2, 'no pause after resume');
  n.pause();
  assert.deepEqual(h.sent.at(-1), { cmd: 'pause' });
});

test('notify.ps1 polls slowly when idle, fast after activity, and accepts pause/resume', () => {
  const text = fs.readFileSync(SCRIPT, 'ascii');
  assert.match(text, /\[int\]\$IntervalMs = 2000/);
  assert.match(text, /\[int\]\$FastMs = 700/);
  assert.match(text, /\[int\]\$FastSeconds = 10/);
  assert.ok(text.includes("$cmd.cmd -eq 'pause'"));
  assert.ok(text.includes("$cmd.cmd -eq 'resume'"));
  assert.ok(text.includes('ReadLineAsync'));
});

// strip: 'arrive' is the always-on sibling of 'peek' (the strip must colour in focus mode too)
test('strip: arrive fires for every kept notification, also in focus mode where peek stays silent', () => {
  const { n, toast, peeks, config } = setup({ focusMode: true });
  const arrived = [];
  n.on('arrive', (a) => arrived.push(a));
  toast(1);
  assert.equal(peeks.length, 0);
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].title, 't1');
  assert.equal(arrived[0].appId, 'Discord.App');
  config.focusMode = false;
  toast(2);
  assert.equal(peeks.length, 1);
  assert.equal(arrived.length, 2);
  // Dedupe and muting still apply before arrive: a repeated id and a muted app arrive nowhere.
  toast(2);
  config.mutedApps = ['Discord.App'];
  toast(3);
  assert.equal(arrived.length, 2);
});

test('strip: the arrive payload hides title and body when notificationContent is off', () => {
  const { n, toast } = setup({ notificationContent: false });
  const arrived = [];
  n.on('arrive', (a) => arrived.push(a));
  toast(7, { title: 'secret title', body: 'secret body' });
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].title, '');
  assert.equal(arrived[0].body, '');
  assert.equal(arrived[0].contentHidden, true);
  assert.ok(!JSON.stringify(arrived).includes('secret'));
});

test('on Linux open runs gtk-launch with the desktop-file id, no shell', async () => {
  const { n, toast, spawned } = setup({}, { options: { platform: 'linux' } });
  toast(1, { appId: 'org.telegram.desktop' });
  assert.equal(await n.open(1), true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].file, 'gtk-launch');
  assert.deepEqual(spawned[0].args, ['org.telegram.desktop']);
  assert.equal(spawned[0].opts.shell, false);
});
