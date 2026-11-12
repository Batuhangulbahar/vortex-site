'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseLines, toggleLine, isCheckbox, sortNotes } = require('../src/shared/notes-format.js');

test('parseLines recognises [ ], [x] and [X] lines and keeps indentation', () => {
  const lines = parseLines('Shopping\n[ ] buy milk\n[x] bread\n[X] eggs\n  [ ] indented\n\tdone\n');
  assert.deepEqual(lines.map((l) => l.check), [null, false, true, true, false, null, null]);
  assert.deepEqual(lines.map((l) => l.body), ['Shopping', 'buy milk', 'bread', 'eggs', 'indented', '\tdone', '']);
  assert.equal(lines[4].text, '  [ ] indented', 'the raw line keeps its indentation');
  assert.equal(lines[0].body, lines[0].text, 'a plain line is its own body');
});

test('parseLines refuses no-space variants and markers that are not at the start', () => {
  const lines = parseLines('[] empty\n[x]glued\n[ ]\n[x]\nsee [ ] later\n[-] other');
  assert.deepEqual(lines.map((l) => l.check), [null, null, false, true, null, null]);
  assert.equal(lines[2].body, '', 'an empty checkbox line has an empty body');
  assert.deepEqual(parseLines(''), [{ text: '', check: null, body: '' }]);
  assert.deepEqual(parseLines(null), []);
  assert.deepEqual(parseLines(42), []);
});

test('isCheckbox', () => {
  assert.equal(isCheckbox('[ ] a'), true);
  assert.equal(isCheckbox('[x] a'), true);
  assert.equal(isCheckbox('[X]'), true);
  assert.equal(isCheckbox('   [ ] a'), true);
  assert.equal(isCheckbox('[] a'), false);
  assert.equal(isCheckbox('[x]a'), false);
  assert.equal(isCheckbox('a [ ] b'), false);
  assert.equal(isCheckbox(''), false);
  assert.equal(isCheckbox(undefined), false);
});

test('toggleLine flips one line and leaves every other line byte-identical', () => {
  const text = 'Title  \n[ ] buy milk\r\n  [x]  bread\t\n[X] eggs\n\nplain';
  const on = toggleLine(text, 1);
  assert.equal(on, 'Title  \n[x] buy milk\r\n  [x]  bread\t\n[X] eggs\n\nplain');
  assert.equal(toggleLine(on, 1), text, 'flipping back restores the exact text');
  assert.equal(toggleLine(text, 2), 'Title  \n[ ] buy milk\r\n  [ ]  bread\t\n[X] eggs\n\nplain', 'indentation and inner spacing stay');
  assert.equal(toggleLine(text, 3), 'Title  \n[ ] buy milk\r\n  [x]  bread\t\n[ ] eggs\n\nplain', '[X] becomes [ ]');
  const lines = text.split('\n');
  const changed = toggleLine(text, 1).split('\n');
  for (let i = 0; i < lines.length; i += 1) if (i !== 1) assert.equal(changed[i], lines[i]);
});

test('toggleLine leaves non-checkbox lines and out-of-range indices unchanged', () => {
  const text = 'plain\n[ ] a\n[] not\n';
  assert.equal(toggleLine(text, 0), text);
  assert.equal(toggleLine(text, 2), text);
  assert.equal(toggleLine(text, 3), text, 'the trailing empty line');
  assert.equal(toggleLine(text, 4), text);
  assert.equal(toggleLine(text, -1), text);
  assert.equal(toggleLine(text, 1.5), text);
  assert.equal(toggleLine(text, '1'), text);
  assert.equal(toggleLine(null, 0), null);
  assert.equal(toggleLine(undefined, 0), undefined);
});

test('sortNotes puts pinned notes first, then the most recently edited', () => {
  const items = [
    { id: 'a', pinned: false, updatedAt: 10, createdAt: 1 },
    { id: 'b', pinned: true, updatedAt: 5, createdAt: 2 },
    { id: 'c', pinned: false, updatedAt: 20, createdAt: 3 },
    { id: 'd', pinned: true, updatedAt: 7, createdAt: 4 },
    { id: 'e', pinned: false, updatedAt: 20, createdAt: 9 }
  ];
  const before = JSON.stringify(items);
  assert.deepEqual(sortNotes(items).map((it) => it.id), ['d', 'b', 'e', 'c', 'a']);
  assert.equal(JSON.stringify(items), before, 'the input is not mutated');
  assert.deepEqual(sortNotes(null), []);
  assert.deepEqual(sortNotes([{ id: 'x' }, null, { id: 'y', pinned: true }]).map((it) => (it ? it.id : null)), ['y', 'x', null]);
});
