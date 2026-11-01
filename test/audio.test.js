'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAudio, clampLevel, SCRIPT, EXIT_UNAVAILABLE } = require('../src/main/audio');

function fakeTimers() {
  let t = 1000;
  let seq = 0;
  const pending = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      seq += 1;
      pending.set(seq, { fn, at: t + ms });
      return seq;
    },
    clearTimeout(id) { pending.delete(id); },
    advance(ms) {
      t += ms;
      for (const [id, entry] of [...pending.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (entry.at <= t && pending.has(id)) {
          pending.delete(id);
          entry.fn();
        }
      }
    },
    get pendingCount() { return pending.size; }
  };
}

function setup(options = {}) {
  const timers = fakeTimers();
  const helpers = [];
  const createHelper = (opts) => {
    const h = {
      opts,
      sent: [],
      running: false,
      sendWorks: true,
      start() { this.running = true; },
      stop() { this.running = false; },
      send(obj) { if (!this.running || !this.sendWorks) return false; this.sent.push(obj); return true; }
    };
    helpers.push(h);
    return h;
  };
  const audio = createAudio({ createHelper, timers, ...options });
  let changes = 0;
  audio.on('change', () => { changes += 1; });
  const helper = () => helpers[0];
  const vol = (level, muted = false, device = 'Speakers (Realtek(R) Audio)') =>
    helper().opts.onMessage({ type: 'volume', level, muted, device });
  return { audio, timers, helpers, helper, vol, changes: () => changes };
}

test('start creates the audio helper with the spec script and no-restart exit code', () => {
  const { audio, helper } = setup();
  audio.start();
  assert.equal(helper().opts.name, 'audio');
  assert.equal(helper().opts.script, SCRIPT);
  assert.deepEqual(helper().opts.args, []);
  assert.deepEqual(helper().opts.noRestartCodes, [EXIT_UNAVAILABLE]);
  assert.equal(helper().running, true);
  assert.ok(fs.existsSync(SCRIPT));
  assert.equal(path.basename(SCRIPT), 'audio.ps1');
  audio.start(); // second start reuses the same helper
  assert.equal(audio.listenerCount('change'), 1);
});

test('initial state is unavailable until the helper reports a volume', () => {
  const { audio } = setup();
  assert.deepEqual(audio.getState(), { available: false, level: 0, muted: false, device: null });
});

test('volume messages update the state and emit change only when something changed', () => {
  const { audio, vol, changes } = setup();
  audio.start();
  vol(30, false, 'Hoparlör (Realtek(R) Audio)');
  assert.deepEqual(audio.getState(), { available: true, level: 30, muted: false, device: 'Hoparlör (Realtek(R) Audio)' });
  assert.equal(changes(), 1);
  vol(30, false, 'Hoparlör (Realtek(R) Audio)');
  assert.equal(changes(), 1);
  vol(31, true, 'Hoparlör (Realtek(R) Audio)');
  assert.equal(changes(), 2);
  assert.equal(audio.getState().muted, true);
});

test('invalid helper messages are ignored and values are cleaned', () => {
  const { audio, helper, vol } = setup();
  audio.start();
  const on = helper().opts.onMessage;
  on(null);
  on({ type: 'volume', level: 'loud' });
  on({ type: 'volume', level: NaN });
  on({ type: 'something' });
  assert.equal(audio.getState().available, false);
  vol(250, 'yes', 'Spk\u0000‮  ');
  assert.deepEqual(audio.getState(), { available: true, level: 100, muted: false, device: 'Spk' });
  vol(-5, false, 42);
  assert.equal(audio.getState().level, 0);
  assert.equal(audio.getState().device, null);
  vol(10, false, 'x'.repeat(500));
  assert.equal(audio.getState().device.length, 120);
});

test('clampLevel rounds and clamps', () => {
  assert.equal(clampLevel(49.6), 50);
  assert.equal(clampLevel(101), 100);
  assert.equal(clampLevel(-1), 0);
  assert.equal(clampLevel('5'), null);
  assert.equal(clampLevel(Infinity), null);
});

test('slider writes are debounced by 40 ms and only the last value is sent', () => {
  const { audio, helper, vol, timers } = setup();
  audio.start();
  vol(30);
  assert.equal(audio.set(31), true);
  assert.equal(audio.set(35), true);
  assert.equal(audio.set(42), true);
  assert.deepEqual(helper().sent, []);
  assert.equal(audio.getState().level, 42); // the slider does not jump back while waiting
  timers.advance(39);
  assert.deepEqual(helper().sent, []);
  timers.advance(1);
  assert.deepEqual(helper().sent, [{ cmd: 'set', level: 42 }]);
  audio.set(43);
  timers.advance(40);
  assert.deepEqual(helper().sent[1], { cmd: 'set', level: 43 });
});

test('a requested level wins over stale polls until confirmed or settled', () => {
  const { audio, vol, timers } = setup();
  audio.start();
  vol(30);
  audio.set(60);
  timers.advance(40);
  vol(30); // a poll from before the write landed
  assert.equal(audio.getState().level, 60);
  vol(60); // confirmed
  assert.equal(audio.getState().level, 60);
  vol(55); // changed elsewhere afterwards: shown at once
  assert.equal(audio.getState().level, 55);

  audio.set(70);
  timers.advance(40);
  timers.advance(700); // never confirmed: the helper reading wins again
  vol(55);
  assert.equal(audio.getState().level, 55);
});

test('set validates its argument and needs an available device', () => {
  const { audio, helper, vol, timers } = setup();
  audio.start();
  assert.equal(audio.set(50), false); // nothing reported yet
  vol(30);
  assert.equal(audio.set('50'), false);
  assert.equal(audio.set(NaN), false);
  assert.equal(audio.set(undefined), false);
  assert.equal(audio.set(150), true);
  timers.advance(40);
  assert.deepEqual(helper().sent, [{ cmd: 'set', level: 100 }]);
});

test('mute sends immediately, validates a boolean and flushes a pending slider write first', () => {
  const { audio, helper, vol } = setup();
  audio.start();
  vol(30);
  assert.equal(audio.mute('true'), false);
  assert.equal(audio.mute(1), false);
  audio.set(33);
  assert.equal(audio.mute(true), true);
  assert.deepEqual(helper().sent, [{ cmd: 'set', level: 33 }, { cmd: 'mute', muted: true }]);
  assert.equal(audio.getState().muted, true);
  vol(33, false); // stale poll
  assert.equal(audio.getState().muted, true);
  vol(33, true);
  assert.equal(audio.getState().muted, true);
});

test('step changes from the shown level, clamps, adds up fast wheel ticks and unmutes going up', () => {
  const { audio, helper, vol } = setup();
  audio.start();
  vol(50, true);
  assert.equal(audio.step(2), true);
  assert.equal(audio.step(2), true); // before the helper confirmed the first tick
  assert.deepEqual(helper().sent, [
    { cmd: 'set', level: 52 }, { cmd: 'mute', muted: false },
    { cmd: 'set', level: 54 }
  ]);
  assert.deepEqual(audio.getState(), { available: true, level: 54, muted: false, device: 'Speakers (Realtek(R) Audio)' });
  vol(54, false);
  assert.equal(audio.step(-2), true);
  assert.deepEqual(helper().sent.at(-1), { cmd: 'set', level: 52 });
  vol(52, false); // confirmed, so the next external reading counts
  vol(99, false);
  audio.step(5);
  assert.deepEqual(helper().sent.at(-1), { cmd: 'set', level: 100 });
  vol(100, false);
  vol(1, true);
  audio.step(-2); // going down keeps mute as it is
  assert.deepEqual(helper().sent.at(-1), { cmd: 'set', level: 0 });
  assert.equal(audio.getState().muted, true);
  assert.equal(audio.step(0), false);
  assert.equal(audio.step(NaN), false);
  assert.equal(audio.step('2'), false);
});

test('step cancels a pending slider write and continues from it', () => {
  const { audio, helper, vol, timers } = setup();
  audio.start();
  vol(30);
  audio.set(40);
  audio.step(2);
  timers.advance(100);
  assert.deepEqual(helper().sent, [{ cmd: 'set', level: 42 }]);
});

test('audio-error and helper failure make the volume unavailable', () => {
  const { audio, helper, vol } = setup();
  audio.start();
  vol(30);
  helper().opts.onMessage({ type: 'audio-error', reason: 'no-device', message: '' });
  assert.equal(audio.getState().available, false);
  assert.equal(audio.lastError, 'no-device');
  assert.equal(audio.set(10), false);
  vol(30);
  assert.equal(audio.getState().available, true);
  helper().opts.onStatus('restarting', {});
  assert.equal(audio.getState().available, true); // a quick restart keeps the last value
  helper().opts.onStatus('failed', {});
  assert.equal(audio.getState().available, false);
  vol(30);
  helper().opts.onStatus('exited', { code: EXIT_UNAVAILABLE });
  assert.equal(audio.getState().available, false);
});

test('when the helper cannot take a write the slider falls back to the real level', () => {
  const { audio, helper, vol, timers } = setup();
  audio.start();
  vol(30);
  helper().sendWorks = false;
  audio.set(80);
  timers.advance(40);
  assert.equal(audio.getState().level, 30);
  assert.equal(audio.step(2), false);
  assert.equal(audio.mute(true), false);
});

test('stop drops a pending write and stops the helper', () => {
  const { audio, helper, vol, timers } = setup();
  audio.start();
  vol(30);
  audio.set(70);
  audio.stop();
  timers.advance(100);
  assert.deepEqual(helper().sent, []);
  assert.equal(helper().running, false);
  assert.equal(audio.getState().available, false);
});

test('audio.ps1 follows the helper script rules', () => {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(/^[\x00-\x7f]*$/.test(text), 'helper scripts must be ASCII-only');
  assert.match(text, /\[int\]\$Parent/);
  assert.match(text, /OutputEncoding/);
  assert.match(text, /UTF8Encoding\(\$false\)/);
  assert.match(text, /IAudioEndpointVolume/);
  assert.match(text, /GetProcessById\(\$Parent\)/);
  assert.match(text, /exit 3/);
  for (const cmd of ["'set'", "'mute'", "'step'"]) assert.ok(text.includes(cmd), cmd);
});

// Live, read-only check on a real Windows PC: VORTEX_LIVE_AUDIO=1 npm test
test('live: audio.ps1 starts and reports the default device (read-only)', {
  skip: process.platform !== 'win32' || process.env.VORTEX_LIVE_AUDIO !== '1'
}, async () => {
  const { spawn } = require('node:child_process');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', SCRIPT, '-Parent', String(process.pid)], { windowsHide: true });
  try {
    const first = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('no output in 15 s')), 15000);
      child.stdout.on('data', (d) => {
        buf += d;
        const nl = buf.indexOf('\n');
        if (nl >= 0) {
          clearTimeout(timer);
          resolve(JSON.parse(buf.slice(0, nl)));
        }
      });
    });
    assert.ok(first.type === 'volume' || first.type === 'audio-error');
    if (first.type === 'volume') {
      assert.ok(Number.isInteger(first.level) && first.level >= 0 && first.level <= 100);
      assert.equal(typeof first.muted, 'boolean');
    }
  } finally {
    child.stdin.end();
    child.kill();
  }
});
