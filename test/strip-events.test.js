'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Strip = require('../src/shared/strip-events.js');
const { STRIP_HOLD_MS, COLORS, stripEventFor, reduceStrip, expireStrip } = Strip;

test('constants: 30 s hold and the colour list', () => {
  assert.equal(STRIP_HOLD_MS, 30000);
  assert.deepEqual(COLORS, ['idle', 'green', 'red', 'blue', 'amber', 'accent']);
});

test('stripEventFor: agent signals', () => {
  assert.deepEqual(stripEventFor({ type: 'done', sessionId: 'a' }), { color: 'green', source: 'agent-done' });
  assert.deepEqual(stripEventFor({ type: 'error', sessionId: 'a' }), { color: 'red', source: 'agent-error' });
  assert.deepEqual(stripEventFor({ type: 'message', sessionId: 'a', text: 'hi' }), { color: 'blue', source: 'agent-message' });
  // permission paints amber live from the pending state; it is never stored.
  assert.equal(stripEventFor({ type: 'permission', sessionId: 'a' }), null);
  assert.equal(stripEventFor({ type: 'working', sessionId: 'a' }), null);
});

test('stripEventFor: notification peek is null, explicit strip signals pass', () => {
  assert.equal(stripEventFor({ type: 'notification', title: 'WhatsApp', body: 'x' }), null);
  assert.deepEqual(stripEventFor({ type: 'strip', color: 'blue', source: 'pc-notification' }), { color: 'blue', source: 'pc-notification' });
  assert.deepEqual(stripEventFor({ type: 'strip', color: 'red', source: 'screenshot-failed' }), { color: 'red', source: 'screenshot-failed' });
  assert.deepEqual(stripEventFor({ type: 'strip', color: 'amber', source: 'x' }), { color: 'amber', source: 'x' });
  assert.deepEqual(stripEventFor({ type: 'strip', color: 'accent', source: 'x' }), { color: 'accent', source: 'x' });
  assert.deepEqual(stripEventFor({ type: 'strip', color: 'green' }), { color: 'green', source: 'strip' }, 'a missing source gets a default');
});

test('stripEventFor: a strip signal with a bad colour is null', () => {
  assert.equal(stripEventFor({ type: 'strip', color: 'purple', source: 'x' }), null);
  assert.equal(stripEventFor({ type: 'strip', color: 'idle', source: 'x' }), null, 'idle is not an event');
  assert.equal(stripEventFor({ type: 'strip', color: '', source: 'x' }), null);
  assert.equal(stripEventFor({ type: 'strip', color: 3, source: 'x' }), null);
  assert.equal(stripEventFor({ type: 'strip' }), null);
});

test('stripEventFor: timer finished is accent, late or not', () => {
  assert.deepEqual(stripEventFor({ type: 'timer', phase: 'finished', durationMs: 1500000, late: false }), { color: 'accent', source: 'timer' });
  assert.deepEqual(stripEventFor({ type: 'timer', phase: 'finished', durationMs: 1500000, late: true }), { color: 'accent', source: 'timer' });
  assert.deepEqual(stripEventFor({ type: 'timer', phase: 'finished', durationMs: 60000 }), { color: 'accent', source: 'timer' });
  assert.equal(stripEventFor({ type: 'timer', phase: 'started' }), null);
  assert.equal(stripEventFor({ type: 'timer' }), null);
});

test('stripEventFor: screenshot and phone', () => {
  assert.deepEqual(stripEventFor({ type: 'screenshot', name: 'shot.png', file: 'C:\\x\\shot.png' }), { color: 'blue', source: 'screenshot' });
  assert.deepEqual(stripEventFor({ type: 'phone', phase: 'upload-done', name: 'a.pdf' }), { color: 'blue', source: 'phone' });
  assert.equal(stripEventFor({ type: 'phone', phase: 'upload-start', name: 'a.pdf' }), null);
  assert.equal(stripEventFor({ type: 'phone', phase: 'upload-progress', received: 1, total: 2 }), null);
  assert.equal(stripEventFor({ type: 'phone', phase: 'stopped' }), null);
  assert.equal(stripEventFor({ type: 'phone' }), null);
});

test('stripEventFor: signals that never colour the strip', () => {
  for (const type of ['working', 'volume', 'limit', 'renew', 'renewed', 'launch', 'nonsense']) {
    assert.equal(stripEventFor({ type }), null, type);
  }
});

test('stripEventFor: null-safe inputs', () => {
  for (const bad of [null, undefined, 0, '', 'done', 42, true, [], ['done'], {}, { type: 7 }, { type: null }]) {
    assert.equal(stripEventFor(bad), null, `should be null for ${JSON.stringify(bad)}`);
  }
});

test('reduceStrip: a first event starts the hold', () => {
  const s = reduceStrip(null, { color: 'green', source: 'agent-done' }, 1000);
  assert.deepEqual(s, { color: 'green', source: 'agent-done', since: 1000 });
});

test('reduceStrip: a newer event wins and restarts since', () => {
  let s = reduceStrip(null, { color: 'green', source: 'agent-done' }, 1000);
  s = reduceStrip(s, { color: 'red', source: 'agent-error' }, 5000);
  assert.deepEqual(s, { color: 'red', source: 'agent-error', since: 5000 });
  // The same colour again also restarts the hold.
  s = reduceStrip(s, { color: 'red', source: 'agent-error' }, 20000);
  assert.equal(s.since, 20000);
  assert.equal(expireStrip(s, 20000 + STRIP_HOLD_MS - 1), s, 'the hold counts from the newest event');
  // Every colour is accepted and overrides.
  for (const color of ['blue', 'amber', 'accent', 'green']) {
    s = reduceStrip(s, { color, source: 'x' }, 30000);
    assert.equal(s.color, color);
  }
});

test('reduceStrip: does not mutate the previous state', () => {
  const first = reduceStrip(null, { color: 'green', source: 'agent-done' }, 1000);
  const copy = { ...first };
  const second = reduceStrip(first, { color: 'blue', source: 'x' }, 2000);
  assert.deepEqual(first, copy);
  assert.notEqual(second, first);
});

test('reduceStrip: invalid events keep the state, invalid states are dropped', () => {
  const s = reduceStrip(null, { color: 'green', source: 'agent-done' }, 1000);
  for (const bad of [null, undefined, {}, { color: 'purple' }, { color: 'idle', source: 'x' }, 'green', 7, []]) {
    assert.equal(reduceStrip(s, bad, 2000), s, `invalid event ${JSON.stringify(bad)} keeps the state`);
    assert.equal(reduceStrip(null, bad, 2000), null);
  }
  // A corrupt previous state is treated as empty.
  assert.equal(reduceStrip({ color: 'nope', since: 1 }, {}, 2000), null);
  assert.equal(reduceStrip('junk', null, 2000), null);
  // A missing source becomes ''.
  assert.equal(reduceStrip(null, { color: 'blue' }, 1).source, '');
});

test('reduceStrip: a missing now falls back to the clock', () => {
  const before = Date.now();
  const s = reduceStrip(null, { color: 'green', source: 'x' });
  assert.ok(s.since >= before && s.since <= Date.now());
  assert.ok(Number.isFinite(reduceStrip(null, { color: 'green', source: 'x' }, NaN).since));
});

test('expireStrip: keeps at 29 999 ms, clears at STRIP_HOLD_MS', () => {
  const s = reduceStrip(null, { color: 'green', source: 'agent-done' }, 10000);
  assert.equal(expireStrip(s, 10000), s);
  assert.equal(expireStrip(s, 10000 + 29999), s);
  assert.equal(expireStrip(s, 10000 + STRIP_HOLD_MS), null);
  assert.equal(expireStrip(s, 10000 + STRIP_HOLD_MS + 1), null);
  assert.equal(expireStrip(s, 10000 + 10 * STRIP_HOLD_MS), null);
});

test('expireStrip: a clock that went backwards keeps the colour', () => {
  const s = reduceStrip(null, { color: 'blue', source: 'x' }, 50000);
  assert.equal(expireStrip(s, 1000), s);
});

test('expireStrip: null-safe inputs', () => {
  for (const bad of [null, undefined, {}, { color: 'green' }, { color: 'green', since: 'x' }, { color: 'purple', since: 1 }, 'green', 7, []]) {
    assert.equal(expireStrip(bad, 1000), null, `should be null for ${JSON.stringify(bad)}`);
  }
  const s = reduceStrip(null, { color: 'green', source: 'x' }, Date.now());
  assert.equal(expireStrip(s), s, 'a missing now falls back to the clock');
});

test('UMD: exposes the api on a global when there is no module', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'strip-events.js'), 'utf8');
  const sandbox = { self: {} };
  sandbox.self.self = sandbox.self;
  vm.runInNewContext(src, sandbox);
  const api = sandbox.self.VortexStripEvents;
  assert.ok(api, 'window.VortexStripEvents is set');
  assert.equal(api.STRIP_HOLD_MS, STRIP_HOLD_MS);
  // Objects from another realm have a different Object prototype; compare fields.
  const ev = api.stripEventFor({ type: 'done' });
  assert.equal(ev.color, 'green');
  assert.equal(ev.source, 'agent-done');
  assert.equal(api.expireStrip(api.reduceStrip(null, ev, 0), api.STRIP_HOLD_MS), null);
});

test('stripEventFor: update available is blue, other update phases are null', () => {
  assert.deepEqual(stripEventFor({ type: 'update', phase: 'available', version: '0.6.1' }), { color: 'blue', source: 'update' });
  assert.equal(stripEventFor({ type: 'update', phase: 'checking' }), null);
  assert.equal(stripEventFor({ type: 'update' }), null);
});
