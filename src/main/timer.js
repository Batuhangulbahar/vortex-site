'use strict';

// timer: the focus timer's store. Keeps one countdown (idle → running ⇄ paused → finished → idle)
// in memory and in userData/timer.json so a restart or a sleep resumes it. Electron-free: main
// passes app.getPath('userData'); the clock and the timer functions are injected so tests can
// drive them. The alarm sound, the celebration and the toast live in the renderer and in main;
// this module only reports the end through onFinish({ durationMs, late }).

const fs = require('node:fs');
const path = require('node:path');
const { createDebouncedSaver } = require('./json-store');

const FILE_NAME = 'timer.json';
const PRESETS_DEFAULT = [5, 15, 25, 50];
const MIN_MS = 5000;
const MAX_MS = 12 * 60 * 60 * 1000 + 59 * 60 * 1000; // 12:59
const DEFAULT_MS = 25 * 60 * 1000; // the wheel's first value
const RESUME_LATE_TOAST_MS = 10 * 60 * 1000;
const SAFETY_TICK_MS = 30000; // re-check while running (timers stall during sleep)
const LATE_MS = 60000; // an end that passed more than a minute ago gets no alarm
const SAVE_DELAY_MS = 500;
const MAX_TIMEOUT_MS = 2 ** 31 - 1; // setTimeout's ceiling; longer waits are re-armed
const STATUSES = ['idle', 'running', 'paused', 'finished'];
const PRESET_MAX_MIN = 779; // 12:59 in minutes
const PRESET_MAX_COUNT = 6;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isDuration(ms) {
  return Number.isInteger(ms) && ms >= MIN_MS && ms <= MAX_MS;
}

// 1–6 unique integers 1..779 (minutes), or null.
function normalizePresets(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > PRESET_MAX_COUNT) return null;
  const out = [];
  for (const v of list) {
    if (!Number.isInteger(v) || v < 1 || v > PRESET_MAX_MIN) return null;
    if (out.includes(v)) return null;
    out.push(v);
  }
  return out;
}

function createTimer({ dir = null, now = Date.now, timers = null, onChange = null, onFinish = null } = {}) {
  const clock = typeof now === 'function' ? now : Date.now;
  const tm = {
    setTimeout: timers && timers.setTimeout ? timers.setTimeout : setTimeout,
    clearTimeout: timers && timers.clearTimeout ? timers.clearTimeout : clearTimeout,
    setInterval: timers && timers.setInterval ? timers.setInterval : setInterval,
    clearInterval: timers && timers.clearInterval ? timers.clearInterval : clearInterval
  };
  const changed = typeof onChange === 'function' ? onChange : () => {};
  const finished = typeof onFinish === 'function' ? onFinish : () => {};
  const file = dir ? path.join(dir, FILE_NAME) : null;

  let status = 'idle';
  let durationMs = DEFAULT_MS;
  let endAt = null;
  let remainingMs = DEFAULT_MS;
  let presets = PRESETS_DEFAULT.slice();
  let finishedAt = null;
  let focusRestore = null;

  let timeout = null; // fires check() at endAt
  let interval = null; // the safety re-check while running
  let lateTick = null; // the deferred onFinish of an end that passed while Vortex was closed
  let lateInfo = null;

  function fileData() {
    return {
      version: 1,
      status,
      durationMs,
      endAt,
      remainingMs: status === 'running' ? 0 : remainingMs,
      presets: presets.slice(),
      finishedAt,
      focusRestore
    };
  }

  const saver = createDebouncedSaver({ file, getData: fileData, delayMs: SAVE_DELAY_MS, timers: tm });

  function saveNow() {
    saver.schedule();
    saver.flush();
  }

  function liveRemaining() {
    return status === 'running' ? Math.max(0, endAt - clock()) : remainingMs;
  }

  function clearTimers() {
    if (timeout !== null) tm.clearTimeout(timeout);
    if (interval !== null) tm.clearInterval(interval);
    timeout = null;
    interval = null;
  }

  function cancelLate() {
    if (lateTick !== null) tm.clearTimeout(lateTick);
    lateTick = null;
    lateInfo = null;
  }

  // One timeout for the end (re-armed in MAX_TIMEOUT_MS slices when the wait is longer than
  // setTimeout allows) plus a 30 s interval: Chromium/Node timers do not advance while Windows
  // sleeps, so the timeout alone can fire long after a lid-close.
  function armTimeout() {
    const wait = Math.max(0, endAt - clock());
    if (wait > MAX_TIMEOUT_MS) {
      timeout = tm.setTimeout(armTimeout, MAX_TIMEOUT_MS);
    } else {
      timeout = tm.setTimeout(check, wait);
    }
  }

  function arm() {
    clearTimers();
    armTimeout();
    interval = tm.setInterval(check, SAFETY_TICK_MS);
  }

  function finish() {
    const t = clock();
    const late = t - endAt > LATE_MS;
    status = 'finished';
    finishedAt = Math.min(t, endAt);
    remainingMs = 0;
    endAt = null;
    clearTimers();
    changed();
    saveNow();
    finished({ durationMs, late });
  }

  // Reads timer.json: defaults when it is missing or corrupt (a corrupt file is kept as .corrupt).
  function load() {
    if (!file) return;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return; // ENOENT or unreadable: start from the defaults
    }
    let data;
    try {
      data = JSON.parse(raw.replace(/^﻿/, ''));
    } catch {
      try {
        fs.copyFileSync(file, file + '.corrupt');
      } catch {
        // ignore
      }
      return;
    }
    if (!isObj(data)) return;
    if (isDuration(data.durationMs)) durationMs = data.durationMs;
    remainingMs = durationMs;
    const p = normalizePresets(data.presets);
    if (p) presets = p;
    if (typeof data.focusRestore === 'boolean') focusRestore = data.focusRestore;
    const savedStatus = STATUSES.includes(data.status) ? data.status : 'idle';
    const savedEnd = Number.isFinite(data.endAt) ? data.endAt : null;
    const savedRemaining = Number.isFinite(data.remainingMs) && data.remainingMs > 0 ? Math.min(Math.round(data.remainingMs), MAX_MS) : null;
    const savedFinishedAt = Number.isFinite(data.finishedAt) ? data.finishedAt : null;
    if (savedStatus === 'running' && savedEnd !== null) {
      if (savedEnd <= clock()) {
        // The end passed while Vortex was closed: fire the finished state once on the next tick,
        // so main has its ctx.timer by then.
        status = 'finished';
        finishedAt = savedEnd;
        remainingMs = 0;
        lateInfo = { durationMs, late: true, toast: clock() - savedEnd <= RESUME_LATE_TOAST_MS };
        lateTick = tm.setTimeout(() => {
          lateTick = null;
          const info = lateInfo;
          lateInfo = null;
          if (!info) return;
          changed();
          finished(info);
        }, 0);
        saver.schedule();
      } else {
        status = 'running';
        endAt = savedEnd;
        arm();
      }
    } else if (savedStatus === 'paused' && savedRemaining !== null) {
      status = 'paused';
      remainingMs = savedRemaining;
    } else if (savedStatus === 'finished') {
      status = 'finished';
      remainingMs = 0;
      finishedAt = savedFinishedAt;
    }
  }

  function getState() {
    return {
      status,
      durationMs,
      endAt,
      remainingMs: liveRemaining(),
      presets: presets.slice(),
      finishedAt,
      focusRestore
    };
  }

  // idle/finished/paused → running with a fresh duration. False for a bad duration or while running.
  function start(ms) {
    if (!isDuration(ms) || status === 'running') return false;
    cancelLate();
    status = 'running';
    durationMs = ms;
    endAt = clock() + ms;
    remainingMs = ms;
    finishedAt = null;
    arm();
    changed();
    saveNow();
    return true;
  }

  // running → paused. A pause that races the end with nothing left finishes instead.
  function pause() {
    if (status !== 'running') return false;
    const left = Math.max(0, endAt - clock());
    if (left <= 0) {
      finish();
      return true;
    }
    status = 'paused';
    remainingMs = left;
    endAt = null;
    clearTimers();
    changed();
    saveNow();
    return true;
  }

  function resume() {
    if (status !== 'paused') return false;
    status = 'running';
    endAt = clock() + remainingMs;
    arm();
    changed();
    saveNow();
    return true;
  }

  // Any state → idle; the duration stays as the wheel value.
  function reset() {
    cancelLate();
    clearTimers();
    status = 'idle';
    endAt = null;
    remainingMs = durationMs;
    finishedAt = null;
    changed();
    saveNow();
    return true;
  }

  // The alarm was acknowledged: finished → idle.
  function ack() {
    if (status !== 'finished') return false;
    cancelLate();
    status = 'idle';
    endAt = null;
    remainingMs = durationMs;
    finishedAt = null;
    changed();
    saver.schedule();
    return true;
  }

  // While running and past the end → finished (once). The timeout, the safety interval and
  // main's powerMonitor hooks all land here.
  function check() {
    if (status !== 'running') return false;
    if (clock() < endAt) return false;
    finish();
    return true;
  }

  // false = main turned focus mode on for this timer and turns it off again at the end;
  // null = nothing to restore (the user toggled focus mode by hand meanwhile).
  function setFocusRestore(v) {
    if (v !== null && typeof v !== 'boolean') return false;
    if (focusRestore === v) return true;
    focusRestore = v;
    changed();
    saver.schedule();
    return true;
  }

  function setPresets(list) {
    const p = normalizePresets(list);
    if (!p) return false;
    presets = p;
    changed();
    saver.schedule();
    return true;
  }

  load();

  return {
    path: file,
    getState,
    start,
    pause,
    resume,
    reset,
    ack,
    check,
    setFocusRestore,
    setPresets,
    flush: () => saver.flush(),
    get lastError() {
      return saver.lastError;
    }
  };
}

module.exports = { createTimer, MAX_MS, PRESETS_DEFAULT, SAFETY_TICK_MS };
