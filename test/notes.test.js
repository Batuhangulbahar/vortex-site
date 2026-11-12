'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createNotes, normalizeText, FILE_NAME, MAX_NOTES, MAX_TEXT, SAVE_DELAY_MS } = require('../src/main/notes.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-notes-test-'));
}

const ID = /^[0-9a-f]{12}$/;

test('constants match the spec', () => {
  assert.equal(FILE_NAME, 'notes.json');
  assert.equal(MAX_NOTES, 200);
  assert.equal(MAX_TEXT, 4096);
  assert.equal(SAVE_DELAY_MS, 500);
});

test('add keeps notes newest-first with ids and times; getState mirrors list', () => {
  let clock = 1000;
  let changes = 0;
  const notes = createNotes({ dir: null, now: () => clock, onChange: () => { changes += 1; } });
  assert.equal(notes.path, null);
  const a = notes.add('first');
  clock = 2000;
  const b = notes.add('second');
  assert.ok(ID.test(a.id) && ID.test(b.id) && a.id !== b.id);
  assert.deepEqual(a, { id: a.id, text: 'first', pinned: false, createdAt: 1000, updatedAt: 1000 });
  assert.deepEqual(notes.list().map((it) => it.text), ['second', 'first']);
  assert.deepEqual(notes.getState(), { items: notes.list() });
  assert.deepEqual(Object.keys(notes.list()[0]).sort(), ['createdAt', 'id', 'pinned', 'text', 'updatedAt']);
  assert.equal(changes, 2);
  assert.deepEqual(notes.get(a.id), a);
  assert.equal(notes.get('000000000000'), null);
  // list() hands out copies: mutating them does not touch the store.
  notes.list()[0].text = 'hacked';
  assert.equal(notes.list()[0].text, 'second');
});

test('text is trimmed and normalised; empty, non-string and oversized text is refused', () => {
  const notes = createNotes({ dir: null });
  assert.equal(normalizeText('  a\r\nb\rc\u0000\u0007\u001B[31m\u007F\td  '), 'a\nb\nc[31m\td');
  const n = notes.add('  \r\n  hello\r\nworld\u0000  \n\n');
  assert.equal(n.text, 'hello\nworld');
  for (const bad of ['', '   ', '\n\t\r', '\u0000\u0001', null, undefined, 42, {}, ['x'], 'x'.repeat(MAX_TEXT + 1)]) {
    assert.equal(notes.add(bad), null, 'should refuse ' + String(bad).slice(0, 30));
  }
  assert.ok(notes.add('x'.repeat(MAX_TEXT)), 'exactly MAX_TEXT is fine');
  assert.ok(notes.add(' ' + 'x'.repeat(MAX_TEXT) + ' '), 'the limit applies after trimming');
  assert.equal(notes.list().length, 3);
});

test('add refuses the 201st note instead of dropping an old one', () => {
  const notes = createNotes({ dir: null });
  for (let i = 0; i < MAX_NOTES; i += 1) assert.ok(notes.add('note ' + i));
  assert.equal(notes.add('one too many'), null);
  assert.equal(notes.list().length, MAX_NOTES);
  assert.equal(notes.list()[0].text, 'note ' + (MAX_NOTES - 1), 'the oldest note was not dropped');
  assert.equal(notes.list()[MAX_NOTES - 1].text, 'note 0');
});

test('update changes the text and bumps updatedAt; unchanged text saves nothing', () => {
  let clock = 1000;
  let changes = 0;
  const notes = createNotes({ dir: null, now: () => clock, onChange: () => { changes += 1; } });
  const a = notes.add('draft');
  clock = 5000;
  const up = notes.update(a.id, '  final\r\n  ');
  assert.deepEqual(up, { id: a.id, text: 'final', pinned: false, createdAt: 1000, updatedAt: 5000 });
  assert.equal(changes, 2);
  assert.deepEqual(notes.update(a.id, 'final'), up, 'same text: same item back');
  assert.equal(changes, 2, 'no change event');
  assert.equal(notes.update(a.id, '   '), null);
  assert.equal(notes.update(a.id, 'x'.repeat(MAX_TEXT + 1)), null);
  assert.equal(notes.update('000000000000', 'x'), null);
  assert.equal(notes.list()[0].text, 'final');
  // Two edits in the same millisecond still get distinct updatedAt values.
  const again = notes.update(a.id, 'final 2');
  assert.equal(again.updatedAt, 5001);
});

test('remove returns the note for undo and add(text, item) restores it with the same id', () => {
  let clock = 1000;
  const notes = createNotes({ dir: null, now: () => clock });
  notes.add('older');
  clock = 2000;
  const b = notes.add('to delete');
  notes.pin(b.id, true);
  clock = 3000;
  const removed = notes.remove(b.id);
  assert.deepEqual(removed, { id: b.id, text: 'to delete', pinned: true, createdAt: 2000, updatedAt: 2000 });
  assert.deepEqual(notes.list().map((it) => it.text), ['older']);
  assert.equal(notes.remove(b.id), null, 'already gone');
  assert.equal(notes.remove('000000000000'), null);

  clock = 9000;
  const back = notes.add(removed.text, removed);
  assert.deepEqual(back, removed, 'id, pin and both times come back');
  assert.deepEqual(notes.list().map((it) => it.text), ['to delete', 'older']);
  assert.equal(notes.add('dup', { id: removed.id }), null, 'an id in use is refused');
  for (const bad of ['abc', 'ABCDEFABCDEF', 'abcdefabcdef1', 12, null]) {
    assert.equal(notes.add('bad id', { id: bad }), null, 'malformed id ' + String(bad));
  }
  assert.equal(notes.list().length, 2);
});

test('restore sanitises a non-boolean pinned and bad or far-future times', () => {
  const clock = 10000;
  const notes = createNotes({ dir: null, now: () => clock });
  const a = notes.add('a', { id: 'aaaaaaaaaaaa', pinned: 'yes', createdAt: 'x', updatedAt: NaN });
  assert.deepEqual(a, { id: 'aaaaaaaaaaaa', text: 'a', pinned: false, createdAt: clock, updatedAt: clock });
  const b = notes.add('b', { id: 'bbbbbbbbbbbb', pinned: true, createdAt: -5, updatedAt: clock + 86400000 + 1 });
  assert.deepEqual(b, { id: 'bbbbbbbbbbbb', text: 'b', pinned: true, createdAt: clock, updatedAt: clock });
  const c = notes.add('c', { id: 'cccccccccccc', pinned: 1, createdAt: 1.5, updatedAt: clock + 86400000 });
  assert.deepEqual(c, { id: 'cccccccccccc', text: 'c', pinned: false, createdAt: clock, updatedAt: clock + 86400000 });
  assert.ok(notes.add('d', 'not an object'), 'junk extras are ignored, not fatal');
  assert.ok(notes.add('e', null));
});

test('pin toggles the flag without touching updatedAt', () => {
  let changes = 0;
  const notes = createNotes({ dir: null, now: () => 100, onChange: () => { changes += 1; } });
  const a = notes.add('a');
  assert.deepEqual(notes.pin(a.id, true), { ...a, pinned: true });
  assert.equal(changes, 2);
  assert.deepEqual(notes.pin(a.id, true), { ...a, pinned: true }, 'idempotent');
  assert.equal(changes, 2);
  assert.deepEqual(notes.pin(a.id, 'truthy'), a, 'anything but true unpins');
  assert.deepEqual(notes.pin(a.id, false), a, 'already unpinned: same item back');
  assert.equal(notes.pin('000000000000', true), null);
  assert.equal(notes.list()[0].updatedAt, 100);
});

test('toggleLine flips a checkbox line and refuses a stale expectedUpdatedAt', () => {
  let clock = 1000;
  let changes = 0;
  const notes = createNotes({ dir: null, now: () => clock, onChange: () => { changes += 1; } });
  const a = notes.add('Shopping\n[ ] milk\n[x] bread\nplain');
  clock = 2000;
  const t1 = notes.toggleLine(a.id, 1, a.updatedAt);
  assert.equal(t1.text, 'Shopping\n[x] milk\n[x] bread\nplain');
  assert.equal(t1.updatedAt, 2000);
  assert.equal(changes, 2);

  // The renderer still holds the old updatedAt: nothing happens.
  const stale = notes.toggleLine(a.id, 2, a.updatedAt);
  assert.deepEqual(stale, { error: 'stale' });
  assert.equal(notes.list()[0].text, t1.text);
  assert.equal(changes, 2);

  const t2 = notes.toggleLine(a.id, 2, t1.updatedAt);
  assert.equal(t2.text, 'Shopping\n[x] milk\n[ ] bread\nplain');
  assert.equal(t2.updatedAt, 2001, 'same millisecond, still a new token');

  // Not a checkbox line / out of range: unchanged, no bump, no change event.
  const before = changes;
  assert.deepEqual(notes.toggleLine(a.id, 0, t2.updatedAt), t2);
  assert.deepEqual(notes.toggleLine(a.id, 3, t2.updatedAt), t2);
  assert.deepEqual(notes.toggleLine(a.id, 40, t2.updatedAt), t2);
  assert.equal(changes, before);
  assert.equal(notes.toggleLine(a.id, -1, t2.updatedAt), null);
  assert.equal(notes.toggleLine(a.id, 1.5, t2.updatedAt), null);
  assert.equal(notes.toggleLine('000000000000', 0, t2.updatedAt), null);
  assert.deepEqual(notes.toggleLine(a.id, 1, undefined), { error: 'stale' });
});

test('notes persist across restarts with a debounced atomic write and flush', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  let pending = null;
  const timers = {
    setTimeout: (fn, ms) => { pending = { fn, ms }; return 1; },
    clearTimeout: () => { pending = null; }
  };
  let clock = 1000;
  const first = createNotes({ dir, now: () => clock, timers });
  assert.equal(first.path, file);
  const a = first.add('[ ] milk\n[x] bread');
  assert.equal(pending.ms, SAVE_DELAY_MS, 'one debounced write scheduled');
  assert.ok(!fs.existsSync(file), 'nothing written yet');
  clock = 2000;
  first.add('second');
  first.pin(a.id, true);
  first.flush();
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.tmp')).length, 0, 'no temp file left behind');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.items.map((it) => it.text), ['second', '[ ] milk\n[x] bread']);
  assert.deepEqual(Object.keys(saved.items[0]).sort(), ['createdAt', 'id', 'pinned', 'text', 'updatedAt']);

  const second = createNotes({ dir, now: () => 5000 });
  assert.deepEqual(second.list(), first.list());
  assert.equal(second.list()[1].pinned, true);
  assert.equal(second.list()[1].createdAt, 1000);

  // Removing and restoring round-trips through the file too.
  const removed = second.remove(a.id);
  second.flush();
  assert.equal(createNotes({ dir }).list().length, 1);
  second.add(removed.text, removed);
  second.flush();
  const third = createNotes({ dir });
  assert.deepEqual(third.list().map((it) => it.id), [a.id, second.list()[1].id]);
  assert.equal(third.flush(), undefined, 'flush with nothing pending is a no-op');
});

test('a corrupt or hand-edited notes.json is tolerated and sanitised', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  fs.writeFileSync(file, '{not json');
  const notes = createNotes({ dir });
  assert.deepEqual(notes.list(), []);
  assert.ok(fs.existsSync(file + '.corrupt'));

  const clock = 50000;
  fs.writeFileSync(file, '﻿' + JSON.stringify({
    version: 1,
    items: [
      { id: 'abcdefabcdef', text: ' keep me \r\n', pinned: 'yes', createdAt: 3, updatedAt: 4 },
      { id: 'abcdefabcdef', text: 'duplicate id', createdAt: 1, updatedAt: 1 },
      { id: '<script>', text: 'bad id gets a new one', pinned: true, createdAt: -1, updatedAt: clock + 86400001 },
      { id: 'ffffffffffff', text: '   ' },
      { id: 'eeeeeeeeeeee', text: 'x'.repeat(MAX_TEXT + 1) },
      { id: 'dddddddddddd' },
      'nonsense',
      null,
      42
    ]
  }));
  const list = createNotes({ dir, now: () => clock }).list();
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { id: 'abcdefabcdef', text: 'keep me', pinned: false, createdAt: 3, updatedAt: 4 });
  assert.ok(ID.test(list[1].id) && list[1].id !== 'abcdefabcdef');
  assert.deepEqual([list[1].text, list[1].pinned, list[1].createdAt, list[1].updatedAt], ['bad id gets a new one', true, clock, clock]);

  // A file with more than MAX_NOTES keeps the first MAX_NOTES.
  const many = Array.from({ length: MAX_NOTES + 10 }, (_, i) => ({ id: i.toString(16).padStart(12, '0'), text: 'n' + i, createdAt: i, updatedAt: i }));
  fs.writeFileSync(file, JSON.stringify({ items: many }));
  assert.equal(createNotes({ dir }).list().length, MAX_NOTES);
  // Not an object at the top level: treated as empty, not corrupt.
  fs.writeFileSync(file, '[1,2,3]');
  assert.deepEqual(createNotes({ dir }).list(), []);
});

test('dir: null keeps everything in memory and never writes', () => {
  let scheduled = 0;
  const timers = { setTimeout: () => { scheduled += 1; return 1; }, clearTimeout: () => {} };
  const notes = createNotes({ dir: null, timers });
  const a = notes.add('memory only');
  notes.update(a.id, 'still memory');
  notes.flush();
  assert.equal(scheduled, 0);
  assert.equal(notes.path, null);
  assert.equal(notes.lastError, null);
  assert.equal(notes.list()[0].text, 'still memory');
  assert.ok(createNotes().add('defaults work'), 'no options at all');
});

test('a notes.json that cannot be read is never overwritten until it can be', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  fs.mkdirSync(file); // reading a folder fails with something other than ENOENT
  const notes = createNotes({ dir });
  const a = notes.add('new while locked');
  notes.flush();
  assert.equal(notes.list().length, 1, 'kept in memory');
  assert.ok(fs.statSync(file).isDirectory(), 'not replaced');
  assert.ok(notes.lastError, 'the read error is reported');

  // The stored notes become readable again: the next write keeps them after the new ones.
  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'abcdefabcdef', text: 'old saved note', createdAt: 1, updatedAt: 1 }] }));
  notes.add('after unlock');
  notes.flush();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).items.map((it) => it.text);
  assert.deepEqual(saved, ['after unlock', 'new while locked', 'old saved note']);
  assert.equal(notes.lastError, null);
  assert.equal(notes.get(a.id).text, 'new while locked');
});
