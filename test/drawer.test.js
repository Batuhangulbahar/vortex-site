'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDrawer, normalizePath, MAX_ITEMS, MAX_ADD, FILE_NAME } = require('../src/main/drawer.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-drawer-test-'));
}

function touch(dir, name, content = 'x') {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

test('normalizePath accepts absolute Windows paths and refuses everything else', () => {
  const w = (p) => normalizePath(p, 'win32');
  assert.equal(w('C:\\Users\\Batu\\Desktop\\a.txt'), 'C:\\Users\\Batu\\Desktop\\a.txt');
  assert.equal(w('C:/Users/Batu/a.txt'), 'C:\\Users\\Batu\\a.txt');
  assert.equal(w('C:\\Users\\Batu\\..\\Batu\\folder\\'), 'C:\\Users\\Batu\\folder');
  assert.equal(w('\\\\server\\share\\file.pdf'), '\\\\server\\share\\file.pdf');
  for (const bad of [
    '', 'a.txt', '.\\a.txt', '..\\a.txt', 'C:a.txt', '\\a.txt', 'C:\\', 'C:/',
    '\\\\?\\C:\\a.txt', '\\\\.\\PhysicalDrive0', '\\\\server\\share', 'C:\\a\0b.txt',
    'C:\\' + 'x'.repeat(2000), null, undefined, 42, {}, ['C:\\a.txt']
  ]) {
    assert.equal(w(bad), null, `should refuse ${JSON.stringify(bad)}`);
  }
});

test('normalizePath on POSIX', () => {
  const p = (v) => normalizePath(v, 'linux');
  assert.equal(p('/home/batu/a.txt'), '/home/batu/a.txt');
  assert.equal(p('/home/batu/../batu/dir/'), '/home/batu/dir');
  assert.equal(p('relative/a.txt'), null);
  assert.equal(p('/'), null);
});

test('add keeps references to existing files only, newest first', () => {
  const dir = tmpDir();
  const files = tmpDir();
  const a = touch(files, 'a.txt', 'hello');
  const b = touch(files, 'b.pdf', 'pdfpdf');
  const sub = path.join(files, 'folder');
  fs.mkdirSync(sub);
  let clock = 1000;
  const drawer = createDrawer(dir, { now: () => clock });

  const res = drawer.add([a, b, sub, path.join(files, 'nope.txt'), 'relative.txt', 7]);
  assert.equal(res.added.length, 3);
  assert.deepEqual(res.skipped.map((s) => s.reason).sort(), ['invalid', 'invalid', 'not-found']);

  const list = drawer.list();
  assert.deepEqual(list.map((it) => it.name), ['a.txt', 'b.pdf', 'folder']);
  assert.deepEqual(list.map((it) => it.kind), ['file', 'file', 'dir']);
  assert.equal(list[0].size, 5);
  assert.equal(list[2].size, null);
  assert.equal(list[0].addedAt, 1000);
  assert.ok(list.every((it) => it.missing === false));
  assert.ok(list.every((it) => /^[0-9a-f]{12}$/.test(it.id)));
  assert.equal(new Set(list.map((it) => it.id)).size, 3);

  // A later drop goes in front.
  clock = 2000;
  const c = touch(files, 'c.png');
  drawer.add([c]);
  assert.deepEqual(drawer.list().map((it) => it.name), ['c.png', 'a.txt', 'b.pdf', 'folder']);
});

test('add refuses a non-array and caps one drop', () => {
  const drawer = createDrawer(tmpDir());
  assert.deepEqual(drawer.add('C:\\a.txt').added, []);
  const files = tmpDir();
  const many = Array.from({ length: MAX_ADD + 5 }, (_, i) => touch(files, `f${i}.txt`));
  const res = drawer.add(many);
  assert.equal(res.added.length, Math.min(MAX_ADD, MAX_ITEMS));
  assert.equal(res.skipped.filter((s) => s.reason === 'too-many').length, 5);
  assert.equal(drawer.list().length, MAX_ITEMS);
  // The first dropped files are the ones kept.
  assert.equal(drawer.list()[0].name, 'f0.txt');
});

test('dropping the same file again does not duplicate it but moves it to the front', () => {
  const dir = tmpDir();
  const files = tmpDir();
  const a = touch(files, 'a.txt');
  const b = touch(files, 'b.txt');
  let clock = 1;
  const drawer = createDrawer(dir, { now: () => clock });
  drawer.add([a, b]);
  const idA = drawer.list()[0].id;
  clock = 5;
  const res = drawer.add([a, a]);
  assert.equal(drawer.list().length, 2);
  assert.deepEqual(drawer.list().map((it) => it.name), ['a.txt', 'b.txt']);
  assert.equal(drawer.list()[0].id, idA, 'the item keeps its id');
  assert.equal(drawer.list()[0].addedAt, 5);
  assert.ok(res.added.every((id) => id === idA));
});

test('dedupe ignores letter case on Windows', () => {
  const stat = () => ({ kind: 'file', size: 1 });
  const drawer = createDrawer(null, { platform: 'win32', stat });
  drawer.add(['C:\\Docs\\Report.PDF']);
  drawer.add(['c:\\docs\\report.pdf']);
  assert.equal(drawer.list().length, 1);
  const posix = createDrawer(null, { platform: 'linux', stat });
  posix.add(['/docs/Report.pdf', '/docs/report.pdf']);
  assert.equal(posix.list().length, 2);
});

test('items persist across restarts and only references are stored', () => {
  const dir = tmpDir();
  const files = tmpDir();
  const a = touch(files, 'secret.txt', 'TOP SECRET CONTENT');
  const first = createDrawer(dir, { now: () => 42 });
  first.add([a]);
  const raw = fs.readFileSync(path.join(dir, FILE_NAME), 'utf8');
  assert.ok(!raw.includes('TOP SECRET CONTENT'), 'file contents are never written');
  const saved = JSON.parse(raw);
  assert.equal(saved.items.length, 1);
  assert.deepEqual(Object.keys(saved.items[0]).sort(), ['addedAt', 'id', 'kind', 'name', 'path', 'size']);

  const second = createDrawer(dir);
  const list = second.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].path, path.normalize(a));
  assert.equal(list[0].id, first.list()[0].id);
  assert.equal(list[0].addedAt, 42);

  assert.equal(second.remove(list[0].id), true);
  assert.equal(second.remove('ffffffffffff'), false);
  assert.equal(createDrawer(dir).list().length, 0);
});

test('clear empties the drawer and persists', () => {
  const dir = tmpDir();
  const files = tmpDir();
  const drawer = createDrawer(dir);
  drawer.add([touch(files, 'a.txt'), touch(files, 'b.txt')]);
  assert.equal(drawer.clear(), true);
  assert.equal(drawer.clear(), false);
  assert.equal(createDrawer(dir).list().length, 0);
});

test('a file that disappears is flagged missing, not dropped', () => {
  const dir = tmpDir();
  const files = tmpDir();
  const a = touch(files, 'a.txt');
  const b = touch(files, 'b.txt');
  const drawer = createDrawer(dir);
  drawer.add([a, b]);
  fs.unlinkSync(a);
  assert.equal(drawer.list().find((it) => it.name === 'a.txt').missing, false, 'not checked yet');
  assert.equal(drawer.refresh(), true);
  assert.equal(drawer.refresh(), false, 'no change the second time');
  const list = drawer.list();
  assert.equal(list.find((it) => it.name === 'a.txt').missing, true);
  assert.equal(list.find((it) => it.name === 'b.txt').missing, false);

  // A fresh start sees it too.
  assert.equal(createDrawer(dir).list().find((it) => it.name === 'a.txt').missing, true);

  // check() is a live look right before opening or dragging.
  const idB = list.find((it) => it.name === 'b.txt').id;
  fs.unlinkSync(b);
  assert.equal(drawer.check(idB).missing, true);
  fs.writeFileSync(b, 'back');
  assert.equal(drawer.check(idB).missing, false);
  assert.equal(drawer.check('000000000000'), null);

  // Dropping the file again after it came back clears the flag.
  fs.writeFileSync(a, 'back');
  drawer.add([a]);
  assert.equal(drawer.list()[0].missing, false);
});

test('a corrupt or hand-edited drawer.json is tolerated', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, FILE_NAME), '{not json');
  assert.deepEqual(createDrawer(dir).list(), []);
  assert.ok(fs.existsSync(path.join(dir, FILE_NAME + '.corrupt')));

  const files = tmpDir();
  const a = touch(files, 'a.txt');
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    items: [
      { id: 'abcdef123456', path: a, size: 1, addedAt: 3 },
      { id: 'abcdef123457', path: a, size: 1, addedAt: 2 }, // duplicate
      { id: '<script>', path: 'relative.txt' }, // invalid path
      'nonsense',
      null
    ]
  }));
  const list = createDrawer(dir).list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'abcdef123456');
  assert.equal(list[0].name, 'a.txt');
});

test('get returns a copy-like view without touching the disk', () => {
  let calls = 0;
  const stat = () => {
    calls += 1;
    return { kind: 'file', size: 9 };
  };
  const drawer = createDrawer(null, { platform: 'linux', stat });
  drawer.add(['/x/a.txt']);
  const before = calls;
  const id = drawer.list()[0].id;
  assert.equal(drawer.get(id).name, 'a.txt');
  assert.equal(drawer.get('nope'), null);
  assert.equal(calls, before);
});

test('refreshAsync and checkAsync look without blocking, join a running check and keep the state on a timeout', async () => {
  const files = tmpDir();
  const a = touch(files, 'a.txt');
  const b = touch(files, 'b.txt');
  const drawer = createDrawer(tmpDir(), { checkOnLoad: false });
  drawer.add([a, b]);
  fs.unlinkSync(a);
  const first = drawer.refreshAsync();
  assert.equal(drawer.refreshAsync(), first, 'a second call joins the running check');
  assert.equal(await first, true);
  assert.equal(await drawer.refreshAsync(), false);
  const byName = (n) => drawer.list().find((it) => it.name === n);
  assert.equal(byName('a.txt').missing, true);
  assert.equal(byName('b.txt').missing, false);
  fs.unlinkSync(b);
  assert.equal((await drawer.checkAsync(byName('b.txt').id)).missing, true);
  assert.equal(await drawer.checkAsync('000000000000'), null);

  // A stat that never answers (a sleeping network share) is UNKNOWN: nothing flips.
  let slow = false;
  const hang = createDrawer(null, {
    platform: 'linux',
    stat: () => ({ kind: 'file', size: 1 }),
    statAsync: () => (slow ? new Promise(() => {}) : Promise.resolve(null))
  });
  hang.add(['/x/a.txt']);
  assert.equal(await hang.refreshAsync(), true, 'gone');
  slow = true;
  const race = await Promise.race([hang.refreshAsync(), new Promise((r) => setTimeout(() => r('pending'), 50))]);
  assert.equal(race, 'pending', 'the custom stat hangs; the built-in one times out instead');
});

test('a drawer.json that cannot be read is never overwritten until it can be', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  fs.mkdirSync(file); // reading a folder fails with something other than ENOENT
  const files = tmpDir();
  const a = touch(files, 'a.txt');
  const b = touch(files, 'b.txt');
  const drawer = createDrawer(dir);
  drawer.add([a]);
  assert.equal(drawer.list().length, 1, 'kept in memory');
  assert.ok(fs.statSync(file).isDirectory(), 'not replaced');

  // The stored references become readable again: the next write keeps them.
  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'abcdef123456', path: b, size: 1, addedAt: 1 }] }));
  drawer.add([a]);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).items.map((it) => path.basename(it.path)).sort();
  assert.deepEqual(saved, ['a.txt', 'b.txt']);
});

test('add counts only older references that the cap pushed out as evicted', () => {
  const files = tmpDir();
  const mk = (prefix, n) => Array.from({ length: n }, (_, i) => touch(files, `${prefix}${i}.txt`));

  // Below the cap nothing leaves.
  const small = createDrawer(tmpDir());
  assert.equal(small.add(mk('s', 3)).evicted, 0);

  // A full drawer plus three new paths: the three oldest leave.
  const full = createDrawer(tmpDir());
  const first = mk('a', MAX_ITEMS);
  assert.equal(full.add(first).evicted, 0);
  assert.equal(full.list().length, MAX_ITEMS);
  const res = full.add(mk('b', 3));
  assert.equal(res.added.length, 3);
  assert.equal(res.evicted, 3);
  assert.equal(full.list().length, MAX_ITEMS);

  // Re-adding a path that is already there at the cap moves it; nothing leaves.
  assert.equal(full.add([first[0]]).evicted, 0);
  assert.equal(full.list().length, MAX_ITEMS);

  // 35 new paths into an empty drawer: the overflow was new, so it is not an eviction.
  const empty = createDrawer(tmpDir());
  const over = empty.add(mk('c', MAX_ITEMS + 5));
  assert.equal(over.evicted, 0);
  assert.equal(empty.list().length, MAX_ITEMS);

  // A non-array is refused with a zero count.
  assert.equal(createDrawer(tmpDir()).add('nope').evicted, 0);
});
