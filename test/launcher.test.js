'use strict';

// launcher: the quick launcher store (src/main/launcher.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLauncher, kindOf, displayName, MAX_ENTRIES, MAX_ADD, FILE_NAME } = require('../src/main/launcher');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-launcher-'));
}

// A fake win32 file system: paths (any case) -> 'file' | 'dir'.
function fakeFs(entries) {
  const map = new Map(Object.entries(entries).map(([p, k]) => [p.toLowerCase(), k]));
  return {
    map,
    stat: (p) => (map.has(p.toLowerCase()) ? { kind: map.get(p.toLowerCase()) } : null)
  };
}

function memLauncher(entries, extra = {}) {
  const f = fakeFs(entries);
  const launcher = createLauncher({ dir: null, platform: 'win32', stat: f.stat, ...extra });
  return { launcher, fs: f };
}

test('kindOf and displayName', () => {
  assert.equal(kindOf('C:\\a\\Discord.exe', { kind: 'file' }), 'app');
  assert.equal(kindOf('C:\\a\\TOOL.EXE', { kind: 'file' }), 'app');
  assert.equal(kindOf('C:\\a\\App.appref-ms', { kind: 'file' }), 'app');
  assert.equal(kindOf('C:\\a\\Discord.lnk', { kind: 'file' }), 'shortcut');
  assert.equal(kindOf('C:\\a\\Site.url', { kind: 'file' }), 'shortcut');
  assert.equal(kindOf('C:\\a\\Projects', { kind: 'dir' }), 'folder');
  assert.equal(kindOf('C:\\a\\Timetable.pdf', { kind: 'file' }), 'file');
  assert.equal(displayName('C:\\a\\Discord.lnk', 'shortcut'), 'Discord');
  assert.equal(displayName('C:\\a\\Code.exe', 'app'), 'Code');
  assert.equal(displayName('C:\\a\\Timetable.pdf', 'file'), 'Timetable.pdf');
  const long = 'x'.repeat(80) + '.pdf';
  const name = displayName('C:\\a\\' + long, 'file');
  assert.equal(name.length, 60);
  assert.ok(name.endsWith('…'));
  assert.equal(MAX_ENTRIES, 24);
  assert.equal(MAX_ADD, 24);
  assert.equal(FILE_NAME, 'launcher.json');
});

test('add appends in drop order and reports what it skipped', () => {
  const { launcher } = memLauncher({ 'C:\\a\\One.lnk': 'file', 'C:\\a\\Two.exe': 'file', 'C:\\a\\Dir': 'dir', 'C:\\a\\doc.pdf': 'file' });
  const r = launcher.add(['C:\\a\\One.lnk', 'C:\\a\\Two.exe', 'C:\\a\\Dir']);
  assert.equal(r.added.length, 3);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(launcher.list().map((it) => [it.name, it.kind]), [['One', 'shortcut'], ['Two', 'app'], ['Dir', 'folder']]);
  const r2 = launcher.add(['relative\\x.exe', '\\\\?\\C:\\a\\doc.pdf', 'C:foo.exe', 'C:\\', 'C:\\a\\gone.exe', 'c:\\A\\one.LNK', 'C:\\a\\doc.pdf']);
  assert.deepEqual(r2.skipped.map((s) => s.reason), ['invalid', 'invalid', 'invalid', 'invalid', 'not-found', 'duplicate']);
  assert.equal(r2.added.length, 1);
  assert.deepEqual(launcher.list().map((it) => it.name), ['One', 'Two', 'Dir', 'doc.pdf'], 'the duplicate kept its place');
  assert.deepEqual(launcher.add('C:\\a\\One.lnk'), { added: [], skipped: [{ path: null, reason: 'invalid' }] });
});

test('the 25th entry is refused as full and more than 24 in one call as too-many', () => {
  const entries = {};
  for (let i = 0; i < 30; i += 1) entries[`C:\\apps\\a${i}.exe`] = 'file';
  const { launcher } = memLauncher(entries);
  const paths = Object.keys(entries);
  const r = launcher.add(paths.slice(0, 26));
  assert.equal(r.added.length, 24);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['too-many', 'too-many']);
  const r2 = launcher.add([paths[27]]);
  assert.deepEqual(r2.skipped.map((s) => s.reason), ['full']);
  assert.equal(launcher.getState().items.length, 24);
});

test('remove and move', () => {
  const { launcher } = memLauncher({ 'C:\\a\\A.exe': 'file', 'C:\\a\\B.exe': 'file', 'C:\\a\\C.exe': 'file' });
  const [a, b, c] = launcher.add(['C:\\a\\A.exe', 'C:\\a\\B.exe', 'C:\\a\\C.exe']).added;
  const names = () => launcher.list().map((it) => it.name);
  assert.equal(launcher.move(c, 0), true);
  assert.deepEqual(names(), ['C', 'A', 'B']);
  assert.equal(launcher.move(c, 99), true, 'a clamped index');
  assert.deepEqual(names(), ['A', 'B', 'C']);
  assert.equal(launcher.move(a, 0), false, 'no-op');
  assert.equal(launcher.move('ffffff', 0), false, 'unknown id');
  assert.equal(launcher.move(a, 1.5), false);
  assert.equal(launcher.remove(b), true);
  assert.equal(launcher.remove(b), false);
  assert.deepEqual(names(), ['A', 'C']);
});

test('persistence round-trip, a corrupt file and bad entries', () => {
  const dir = tempDir();
  const files = ['one.txt', 'two.txt'].map((n) => {
    const p = path.join(dir, n);
    fs.writeFileSync(p, 'x');
    return p;
  });
  const first = createLauncher({ dir });
  const { added } = first.add([...files, dir + path.sep + 'sub-missing']);
  assert.equal(added.length, 2);
  first.move(added[1], 0);
  first.flush();
  const file = path.join(dir, FILE_NAME);
  assert.ok(fs.existsSync(file));
  const second = createLauncher({ dir });
  assert.deepEqual(second.list().map((it) => it.id), [added[1], added[0]]);
  // A corrupt file is copied aside and the list starts empty.
  fs.writeFileSync(file, '{ not json');
  const third = createLauncher({ dir });
  assert.equal(third.list().length, 0);
  assert.ok(fs.existsSync(file + '.corrupt-1'));
  // Bad ids are regenerated, bad items dropped.
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [{ id: 'NOT-HEX', path: files[0], kind: 'file' }, { id: 'abcdef', path: 'relative.txt' }, null, 7] }));
  const fourth = createLauncher({ dir });
  const items = fourth.list();
  assert.equal(items.length, 1);
  assert.match(items[0].id, /^[0-9a-f]{12}$/);
  assert.equal(items[0].path, files[0]);
});

test('refreshAsync marks a deleted file missing; a stat timeout keeps the last state', async () => {
  let timeout = false;
  const f = fakeFs({ 'C:\\a\\A.exe': 'file' });
  const UNKNOWN_LATER = () => new Promise(() => {});
  const launcher = createLauncher({
    dir: null,
    platform: 'win32',
    stat: f.stat,
    statAsync: (p) => (timeout ? Promise.race([UNKNOWN_LATER(), Promise.reject(new Error('t'))]) : Promise.resolve(f.stat(p)))
  });
  const [id] = launcher.add(['C:\\a\\A.exe']).added;
  assert.equal(await launcher.refreshAsync(), false);
  f.map.delete('c:\\a\\a.exe');
  assert.equal(await launcher.refreshAsync(), true);
  assert.equal(launcher.get(id).missing, true);
  f.map.set('c:\\a\\a.exe', 'file');
  timeout = true;
  assert.equal(await launcher.refreshAsync(), false, 'a failed look keeps the state');
  assert.equal(launcher.get(id).missing, true);
  timeout = false;
  const item = await launcher.checkAsync(id);
  assert.equal(item.missing, false);
  assert.equal(await launcher.checkAsync('ffffff'), null);
});

test('getState carries only id, name, path, kind and missing; dir null never writes', () => {
  const changes = [];
  const { launcher } = memLauncher({ 'C:\\a\\A.lnk': 'file' }, { onChange: () => changes.push(1) });
  launcher.add(['C:\\a\\A.lnk']);
  const st = launcher.getState();
  assert.equal(st.available, true);
  assert.equal(st.max, 24);
  assert.deepEqual(Object.keys(st.items[0]).sort(), ['id', 'kind', 'missing', 'name', 'path']);
  assert.equal(launcher.path, null);
  launcher.flush();
  assert.ok(changes.length >= 1, 'a change is reported');
});
