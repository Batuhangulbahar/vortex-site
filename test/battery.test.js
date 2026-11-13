'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// battery: the module needs no DOM (required straight from Node).
const Battery = require('../src/shared/battery.js');
const { LOW_PCT, CRITICAL_PCT, REARM_PCT, readBattery, batteryAlert, batteryLevelClass } = Battery;

const ARMED = { low: true, critical: true };
const r = (pct, charging = false) => ({ pct, charging });

// Feeds readings one after another and returns the colour each one fired.
function run(readings, start = ARMED) {
  let armed = start;
  const colors = [];
  for (const reading of readings) {
    const out = batteryAlert(armed, reading);
    armed = out.armed;
    colors.push(out.color);
  }
  return { colors, armed };
}

test('constants', () => {
  assert.equal(LOW_PCT, 20);
  assert.equal(CRITICAL_PCT, 10);
  assert.equal(REARM_PCT, 3);
});

test('readBattery: a normal reading', () => {
  assert.deepEqual(readBattery({ level: 0.84, charging: false, chargingTime: Infinity, dischargingTime: 9000 }), { pct: 84, charging: false });
  assert.deepEqual(readBattery({ level: 0.456, charging: true, chargingTime: 1200, dischargingTime: Infinity }), { pct: 46, charging: true });
  assert.deepEqual(readBattery({ level: 0, charging: false, chargingTime: Infinity, dischargingTime: 60 }), { pct: 0, charging: false });
});

test('readBattery: no battery, or a full laptop on AC, shows nothing', () => {
  const tuple = { level: 1, charging: true, chargingTime: 0, dischargingTime: Infinity };
  assert.equal(readBattery(tuple), null, 'a desktop');
  assert.equal(readBattery({ ...tuple }), null, 'a full laptop on AC reports the same tuple');
  assert.equal(readBattery({ level: 0.995, charging: true, chargingTime: 0, dischargingTime: Infinity }), null);
  // Not the tuple: a full laptop on battery, or one still charging, shows.
  assert.deepEqual(readBattery({ level: 1, charging: false, chargingTime: Infinity, dischargingTime: 20000 }), { pct: 100, charging: false });
  assert.deepEqual(readBattery({ level: 0.99, charging: true, chargingTime: 300, dischargingTime: Infinity }), { pct: 99, charging: true });
});

test('readBattery: bad input gives null', () => {
  for (const level of [NaN, -0.1, 1.2, Infinity, '0.5', null, undefined]) {
    assert.equal(readBattery({ level, charging: false, chargingTime: Infinity, dischargingTime: 100 }), null, String(level));
  }
  assert.equal(readBattery(null), null);
  assert.equal(readBattery(undefined), null);
  assert.equal(readBattery(42), null);
});

test('batteryAlert: 25 → 20 fires amber once, 20 → 19 nothing, 19 → 10 red once, 10 → 9 nothing', () => {
  assert.deepEqual(run([r(25), r(20), r(19), r(10), r(9)]).colors, [null, 'amber', null, 'red', null]);
});

test('batteryAlert: charging re-arms both thresholds', () => {
  const { armed } = run([r(18), r(9)]);
  assert.deepEqual(armed, { low: false, critical: false });
  const charged = batteryAlert(armed, r(9, true));
  assert.deepEqual(charged, { armed: { low: true, critical: true }, color: null });
  // Unplugged again below both: red fires once more.
  assert.equal(batteryAlert(charged.armed, r(9)).color, 'red');
});

test('batteryAlert: rising 3 points above a threshold re-arms it (23 does not, 24 does)', () => {
  const after = run([r(20)]).armed;
  assert.equal(after.low, false);
  const at23 = batteryAlert(after, r(23));
  assert.equal(at23.armed.low, false, '23 does not re-arm');
  assert.equal(batteryAlert(at23.armed, r(20)).color, null);
  const at24 = batteryAlert(after, r(24));
  assert.equal(at24.armed.low, true, '24 re-arms');
  assert.equal(batteryAlert(at24.armed, r(20)).color, 'amber');
  // The critical threshold re-arms above 13.
  const crit = run([r(10)]).armed;
  assert.equal(batteryAlert(crit, r(13)).armed.critical, false);
  assert.equal(batteryAlert(crit, r(14)).armed.critical, true);
});

test('batteryAlert: a drop from 25 straight to 9 fires red only, once', () => {
  assert.deepEqual(run([r(25), r(9), r(8), r(15), r(12)]).colors, [null, 'red', null, null, null]);
});

test('batteryAlert: a start below a threshold counts as a crossing', () => {
  assert.deepEqual(run([r(15), r(15), r(14)]).colors, ['amber', null, null]);
  assert.deepEqual(run([r(8), r(8)]).colors, ['red', null]);
});

test('batteryAlert: a null reading re-arms; a missing armed state counts as armed', () => {
  const spent = run([r(9)]).armed;
  assert.deepEqual(batteryAlert(spent, null), { armed: { low: true, critical: true }, color: null });
  assert.equal(batteryAlert(undefined, r(18)).color, 'amber');
  assert.equal(batteryAlert(null, r(5)).color, 'red');
});

test('batteryLevelClass: ok, low, critical; ok while charging', () => {
  assert.equal(batteryLevelClass(r(50)), 'ok');
  assert.equal(batteryLevelClass(r(21)), 'ok');
  assert.equal(batteryLevelClass(r(20)), 'low');
  assert.equal(batteryLevelClass(r(11)), 'low');
  assert.equal(batteryLevelClass(r(10)), 'critical');
  assert.equal(batteryLevelClass(r(4, true)), 'ok');
  assert.equal(batteryLevelClass(null), 'ok');
});
