'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { accelFromEvent, normalizeAccel, accelLabel, sameAccel, isAltGrCombo, keyFromCode, MAX_LENGTH, ALTGR_KEYS } = require('../src/shared/accel.js');

const ev = (code, mods = {}, key = '') => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('accelFromEvent builds Electron accelerators from e.code', () => {
  assert.equal(accelFromEvent(ev('KeyS', { ctrlKey: true, altKey: true }, 's')), 'Control+Alt+S');
  assert.equal(accelFromEvent(ev('F9', { shiftKey: true, altKey: true }, 'F9')), 'Shift+Alt+F9');
  assert.equal(accelFromEvent(ev('PrintScreen', { ctrlKey: true, shiftKey: true }, 'PrintScreen')), 'Control+Shift+PrintScreen');
  assert.equal(accelFromEvent(ev('Digit5', { ctrlKey: true }, '5')), 'Control+5');
  assert.equal(accelFromEvent(ev('Space', { altKey: true }, ' ')), 'Alt+Space');
  assert.equal(accelFromEvent(ev('Backquote', { ctrlKey: true, altKey: true }, '"')), 'Control+Alt+`');
  assert.equal(accelFromEvent(ev('Minus', { ctrlKey: true, shiftKey: true }, '_')), 'Control+Shift+-');
  assert.equal(accelFromEvent(ev('Equal', { ctrlKey: true }, '=')), 'Control+=');
  assert.equal(accelFromEvent(ev('F24', { ctrlKey: true, altKey: true, shiftKey: true }, 'F24')), 'Control+Shift+Alt+F24');
  for (const code of ['Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown']) {
    assert.equal(accelFromEvent(ev(code, { ctrlKey: true, altKey: true })), 'Control+Alt+' + code);
  }
});

test('accelFromEvent ignores e.key: the Turkish Q layout yields ı for KeyI', () => {
  assert.equal(accelFromEvent({ key: 'ı', code: 'KeyI', ctrlKey: true, altKey: true }), 'Control+Alt+I');
  assert.equal(accelFromEvent({ key: 'İ', code: 'KeyI', ctrlKey: true, altKey: true, shiftKey: true }), 'Control+Shift+Alt+I');
  assert.equal(accelFromEvent({ key: 'ğ', code: 'BracketLeft', ctrlKey: true, altKey: true }), null, 'no reliable name for that key');
});

test('accelFromEvent refuses the Win key, unknown codes and bare keys or modifiers', () => {
  assert.equal(accelFromEvent(ev('KeyS', { ctrlKey: true, altKey: true, metaKey: true })), null, 'Win is reserved');
  assert.equal(accelFromEvent(ev('KeyS', { metaKey: true })), null);
  assert.equal(accelFromEvent(ev('IntlBackslash', { ctrlKey: true, altKey: true })), null);
  assert.equal(accelFromEvent(ev('Semicolon', { ctrlKey: true })), null);
  assert.equal(accelFromEvent(ev('KeyS', {}, 's')), null, 'a bare S');
  assert.equal(accelFromEvent(ev('F5', {})), null, 'a bare function key needs a modifier too');
  assert.equal(accelFromEvent(ev('ControlLeft', { ctrlKey: true }, 'Control')), null, 'a bare modifier');
  assert.equal(accelFromEvent(ev('ShiftRight', { shiftKey: true }, 'Shift')), null);
  assert.equal(accelFromEvent(ev('AltLeft', { ctrlKey: true, altKey: true, shiftKey: true }, 'Alt')), null, 'Ctrl+Shift+Alt alone');
  assert.equal(accelFromEvent(ev('F25', { ctrlKey: true })), null);
  assert.equal(accelFromEvent(ev(undefined, { ctrlKey: true })), null);
  assert.equal(accelFromEvent(null), null);
  assert.equal(accelFromEvent('Control+Alt+S'), null);
});

test('keyFromCode maps codes to accelerator key parts', () => {
  assert.equal(keyFromCode('KeyA'), 'A');
  assert.equal(keyFromCode('KeyZ'), 'Z');
  assert.equal(keyFromCode('Digit0'), '0');
  assert.equal(keyFromCode('F1'), 'F1');
  assert.equal(keyFromCode('F12'), 'F12');
  assert.equal(keyFromCode('F24'), 'F24');
  assert.equal(keyFromCode('Backquote'), '`');
  assert.equal(keyFromCode('Numpad1'), null);
  assert.equal(keyFromCode('Escape'), null);
  assert.equal(keyFromCode('toString'), null, 'no prototype leaks');
  assert.equal(keyFromCode(5), null);
});

test('accelLabel mirrors shortcutLabel and makes spellings comparable', () => {
  assert.equal(accelLabel('Control+Alt+S'), 'Ctrl+Alt+S');
  assert.equal(accelLabel('CommandOrControl+Shift+V'), 'Ctrl+Shift+V');
  assert.equal(accelLabel('CmdOrCtrl+X'), 'Ctrl+X');
  assert.equal(accelLabel('Super+Alt+T'), 'Win+Alt+T');
  assert.equal(accelLabel('Ctrl+Alt+V'), accelLabel('Control+Alt+V'));
  assert.equal(accelLabel(''), '');
  assert.equal(accelLabel(null), '');
  assert.equal(accelLabel(undefined), '');
});

test('normalizeAccel validates and canonicalises a stored or typed key', () => {
  assert.equal(normalizeAccel('Control+Alt+S'), 'Control+Alt+S');
  assert.equal(normalizeAccel('ctrl+alt+s'), 'Control+Alt+S');
  assert.equal(normalizeAccel(' Alt + Ctrl + s '), 'Control+Alt+S', 'order and spaces do not matter');
  assert.equal(normalizeAccel('CommandOrControl+Shift+F9'), 'Control+Shift+F9');
  assert.equal(normalizeAccel('shift+alt+f9'), 'Shift+Alt+F9');
  assert.equal(normalizeAccel('Control+Alt+printscreen'), 'Control+Alt+PrintScreen');
  assert.equal(normalizeAccel('Control+Alt+pageup'), 'Control+Alt+PageUp');
  assert.equal(normalizeAccel('Control+`'), 'Control+`');
  assert.equal(normalizeAccel('Control+Alt+V'), 'Control+Alt+V', 'the island shortcut default is valid');
  assert.equal(normalizeAccel(''), '', 'empty = the key is off');
  assert.equal(normalizeAccel('   '), '');
  for (const bad of [
    'S', 'Control', 'Control+Alt', 'Control+Alt+', '+Alt+S', 'Control++S', 'Control+Alt+S+T', 'Control+Control+S',
    'Super+S', 'Meta+Alt+S', 'Command+S', 'Win+S', 'Control+Alt+ı', 'Control+Alt+Escape', 'Control+Alt+Numpad1',
    'Control+Alt+F25', 'Control+Alt+S'.padEnd(MAX_LENGTH + 1, 'x'), null, undefined, 42, {}, ['Control+Alt+S']
  ]) {
    assert.equal(normalizeAccel(bad), null, `should refuse ${JSON.stringify(bad)}`);
  }
  assert.equal(MAX_LENGTH, 64);
});

test('sameAccel compares keys, not spellings', () => {
  assert.equal(sameAccel('Ctrl+Alt+V', 'Control+Alt+V'), true);
  assert.equal(sameAccel('Alt+Control+V', 'Control+Alt+V'), true);
  assert.equal(sameAccel('Control+Alt+S', 'Control+Alt+V'), false);
  assert.equal(sameAccel('Control+Alt+S', 'Control+Shift+S'), false);
  assert.equal(sameAccel('', ''), false, 'two empty keys register nothing');
  assert.equal(sameAccel('', 'Control+Alt+S'), false);
  assert.equal(sameAccel('Super+S', 'Super+S'), true, 'unknown but identical spellings still collide');
});

test('isAltGrCombo flags Ctrl+Alt with the TR-Q AltGr characters', () => {
  assert.deepEqual(ALTGR_KEYS, ['Q', 'E', 'T', 'I']);
  assert.equal(isAltGrCombo('Control+Alt+Q'), true);
  assert.equal(isAltGrCombo('Control+Alt+E'), true);
  assert.equal(isAltGrCombo('Control+Alt+T'), true);
  assert.equal(isAltGrCombo('Control+Alt+I'), true);
  assert.equal(isAltGrCombo('Alt+Control+q'), true, 'any spelling');
  assert.equal(isAltGrCombo('Control+Alt+S'), false, 'the default is safe');
  assert.equal(isAltGrCombo('Control+Shift+Alt+Q'), false, 'Shift breaks the AltGr reading');
  assert.equal(isAltGrCombo('Alt+Q'), false);
  assert.equal(isAltGrCombo('Control+Q'), false);
  assert.equal(isAltGrCombo(''), false);
  assert.equal(isAltGrCombo(null), false);
});
