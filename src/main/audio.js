'use strict';

// System master volume through src/helpers/audio.ps1 (Core Audio COM interop). Electron-free so plain
// Node can test it.
//
// createAudio({ createHelper?, spawnImpl?, script?, debounceMs?, settleMs?, timers? }) returns an
// EventEmitter with:
//   start() / stop()       run or stop the helper
//   handleMessage(msg)     one helper JSON message (also usable by smoke mode with fake data)
//   getState()             { available, level, muted, device } - safe to send to the renderer
//   set(level)             0..100; slider writes are debounced (40 ms, trailing) -> boolean accepted
//   mute(bool)             -> boolean accepted
//   step(delta)            relative change, e.g. +-2 from the mouse wheel -> boolean accepted
//   events: 'change' (no payload) whenever getState() would return something different.
//
// While a write is in flight the state shows the requested level, so the helper's 300 ms poll cannot
// make the slider jump back to the old value.

const EventEmitter = require('node:events');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'helpers', 'audio.ps1');
const DEBOUNCE_MS = 40;
const SETTLE_MS = 600; // how long a requested level wins over helper readings that disagree
const EXIT_UNAVAILABLE = 3; // audio.ps1: Add-Type/COM blocked, do not restart
const DEVICE_MAX = 120;

function defaultCreateHelper(opts) {
  // Lazy so tests can inject a fake without spawning anything.
  return require('./helper-process').createHelper(opts);
}

function clampLevel(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function cleanDevice(value) {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').trim();
  if (!s) return null;
  return s.length > DEVICE_MAX ? s.slice(0, DEVICE_MAX) : s;
}

function createAudio(options = {}) {
  const {
    createHelper = defaultCreateHelper,
    spawnImpl,
    script = SCRIPT,
    debounceMs = DEBOUNCE_MS,
    settleMs = SETTLE_MS,
    timers = {}
  } = options;
  const setTimer = timers.setTimeout || setTimeout;
  const clearTimer = timers.clearTimeout || clearTimeout;
  const now = timers.now || Date.now;

  const emitter = new EventEmitter();
  let helper = null;
  let available = false;
  let level = 0;
  let muted = false;
  let device = null;
  let lastError = null;

  let debounceTimer = null;
  let queuedLevel = null; // waiting for the debounce
  let requested = null; // { level, until } sent, not yet confirmed by the helper
  let requestedMute = null; // { muted, until }

  let lastSignature = '';

  function snapshot() {
    let shownLevel = level;
    if (queuedLevel !== null) shownLevel = queuedLevel;
    else if (requested) shownLevel = requested.level;
    const shownMuted = requestedMute ? requestedMute.muted : muted;
    return { available, level: shownLevel, muted: shownMuted, device };
  }

  function notify() {
    const s = snapshot();
    const sig = `${s.available}|${s.level}|${s.muted}|${s.device}`;
    if (sig === lastSignature) return;
    lastSignature = sig;
    emitter.emit('change');
  }

  function expire() {
    const t = now();
    if (requested && t >= requested.until) requested = null;
    if (requestedMute && t >= requestedMute.until) requestedMute = null;
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'volume') {
      const l = clampLevel(msg.level);
      if (l === null) return;
      expire();
      level = l;
      muted = msg.muted === true;
      device = cleanDevice(msg.device);
      available = true;
      lastError = null;
      // The helper confirmed what we asked for: stop overriding.
      if (requested && requested.level === l) requested = null;
      if (requestedMute && requestedMute.muted === muted) requestedMute = null;
      notify();
    } else if (msg.type === 'audio-error') {
      lastError = typeof msg.reason === 'string' ? msg.reason.slice(0, 40) : 'failed';
      available = false;
      requested = null;
      requestedMute = null;
      notify();
    }
  }

  function onStatus(status) {
    if (status === 'failed' || status === 'exited' || status === 'stopped') {
      available = false;
      requested = null;
      requestedMute = null;
      notify();
    }
  }

  function send(obj) {
    return Boolean(helper && helper.send(obj));
  }

  function flush() {
    if (debounceTimer) {
      clearTimer(debounceTimer);
      debounceTimer = null;
    }
    if (queuedLevel === null) return;
    const target = queuedLevel;
    queuedLevel = null;
    if (send({ cmd: 'set', level: target })) {
      requested = { level: target, until: now() + settleMs };
    }
    notify();
  }

  function set(value) {
    const target = clampLevel(value);
    if (target === null || !available) return false;
    queuedLevel = target;
    if (!debounceTimer) {
      debounceTimer = setTimer(() => {
        debounceTimer = null;
        flush();
      }, debounceMs);
    }
    notify();
    return true;
  }

  function mute(value) {
    if (typeof value !== 'boolean' || !available) return false;
    flush();
    if (!send({ cmd: 'mute', muted: value })) return false;
    requestedMute = { muted: value, until: now() + settleMs };
    notify();
    return true;
  }

  function step(delta) {
    if (typeof delta !== 'number' || !Number.isFinite(delta) || !available) return false;
    const d = Math.max(-100, Math.min(100, Math.round(delta)));
    if (d === 0) return false;
    expire();
    // Step from what the user currently sees, so fast wheel ticks add up.
    const base = queuedLevel !== null ? queuedLevel : (requested ? requested.level : level);
    if (debounceTimer) {
      clearTimer(debounceTimer);
      debounceTimer = null;
    }
    queuedLevel = null;
    const target = Math.min(100, Math.max(0, base + d));
    if (!send({ cmd: 'set', level: target })) return false;
    requested = { level: target, until: now() + settleMs };
    // Like the Windows volume keys: turning it up unmutes.
    const shownMuted = requestedMute ? requestedMute.muted : muted;
    if (d > 0 && shownMuted) {
      if (send({ cmd: 'mute', muted: false })) requestedMute = { muted: false, until: now() + settleMs };
    }
    notify();
    return true;
  }

  function start() {
    if (!helper) {
      helper = createHelper({
        name: 'audio',
        script,
        args: [],
        noRestartCodes: [EXIT_UNAVAILABLE],
        onMessage: handleMessage,
        onStatus,
        ...(spawnImpl ? { spawnImpl } : {})
      });
    }
    helper.start();
  }

  function stop() {
    if (debounceTimer) {
      clearTimer(debounceTimer);
      debounceTimer = null;
    }
    queuedLevel = null;
    requested = null;
    requestedMute = null;
    if (helper) helper.stop();
    available = false;
    notify();
  }

  emitter.start = start;
  emitter.stop = stop;
  emitter.handleMessage = handleMessage;
  emitter.getState = () => {
    expire();
    return snapshot();
  };
  emitter.set = set;
  emitter.mute = mute;
  emitter.step = step;
  Object.defineProperty(emitter, 'lastError', { get: () => lastError });
  return emitter;
}

module.exports = { createAudio, clampLevel, SCRIPT, EXIT_UNAVAILABLE };
