'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { keyDecision, blockedAllow, keyIntent } = require('../src/shared/perm-keys');

// A focused island with one armed, answerable card and the key pressed on the page itself.
const base = {
  key: 'y', repeat: false, ctrl: false, alt: false, meta: false, shift: false, targetTag: 'BODY',
  targetEditable: false, armed: true, allowDisabled: false, hasPending: true, focused: true, locked: false
};
const k = (over) => keyDecision({ ...base, ...over });

test('Y allows and N denies, in either case', () => {
  assert.equal(k({ key: 'y' }), 'allow');
  assert.equal(k({ key: 'Y', shift: true }), 'allow');
  assert.equal(k({ key: 'n' }), 'deny');
  assert.equal(k({ key: 'N' }), 'deny');
  for (const key of ['a', 'Enter', ' ', 'Escape', 'ı', 'İ', 'yy', '', undefined, 5]) assert.equal(k({ key }), null, String(key));
  assert.equal(keyIntent('Y'), 'allow');
  assert.equal(keyIntent('x'), null);
});

test('auto-repeat and Ctrl / Alt / Meta never answer', () => {
  for (const over of [{ repeat: true }, { ctrl: true }, { alt: true }, { meta: true }]) {
    assert.equal(k({ key: 'y', ...over }), null, JSON.stringify(over));
    assert.equal(k({ key: 'n', ...over }), null, JSON.stringify(over));
  }
});

test('keys typed into an input, textarea, select or contenteditable are left alone', () => {
  for (const tag of ['INPUT', 'input', 'TEXTAREA', 'SELECT']) assert.equal(k({ targetTag: tag }), null, tag);
  assert.equal(k({ targetTag: 'DIV', targetEditable: true }), null);
  assert.equal(k({ targetTag: 'BUTTON' }), 'allow'); // a focused button is not a text field
});

test('nothing pending, no window focus, or a card still arming: no answer', () => {
  assert.equal(k({ hasPending: false }), null);
  assert.equal(k({ focused: false }), null);
  assert.equal(k({ armed: false }), null);
  assert.equal(k({ key: 'n', armed: false }), null);
});

test('a card that is sending or expired takes no key', () => {
  assert.equal(k({ locked: true }), null);
  assert.equal(k({ key: 'n', locked: true }), null);
});

test('Allow locked (cut off or suspicious input): Y shakes the card, N still denies', () => {
  assert.equal(k({ key: 'y', allowDisabled: true }), null);
  assert.equal(blockedAllow({ ...base, key: 'y', allowDisabled: true }), true);
  assert.equal(k({ key: 'n', allowDisabled: true }), 'deny');
  assert.equal(blockedAllow({ ...base, key: 'n', allowDisabled: true }), false);
  // No shake when the key would not have counted anyway.
  assert.equal(blockedAllow({ ...base, key: 'y', allowDisabled: true, focused: false }), false);
  assert.equal(blockedAllow({ ...base, key: 'y', allowDisabled: true, targetTag: 'INPUT' }), false);
  assert.equal(blockedAllow({ ...base, key: 'y', allowDisabled: false }), false);
});

test('bad input never throws', () => {
  assert.equal(keyDecision(null), null);
  assert.equal(keyDecision({}), null);
  assert.equal(blockedAllow(undefined), false);
});

test('no global shortcut for Y or N: main registers only the configured island shortcut', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const registers = [...main.matchAll(/globalShortcut\.register\(([^,]+),/g)].map((m) => m[1].trim());
  assert.deepEqual(registers, ['accel']);
});
