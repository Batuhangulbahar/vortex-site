'use strict';

// limits: reads Codex's plan limits through `codex app-server` (account/rateLimits/read, which
// makes no model call and spends no quota) and polls them in the background. Fails soft when Codex
// is missing or not signed in. Electron-free.

const { runCodexRpc } = require('./codex-rpc');
const { parseCodexLimits } = require('./usage');

const INITIAL_DELAY_MS = 20 * 1000;
const INTERVAL_MS = 10 * 60 * 1000;
const AUTH_BACKOFF_MS = 60 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
const AFTER_HOOK_MS = 5 * 1000;
const READ_TIMEOUT_MS = 15 * 1000;

// Maps a JSON-RPC error of account/rateLimits/read to a usage status.
function errorStatus(error) {
  const code = error && error.code;
  const message = String((error && error.message) || '').toLowerCase();
  if (code === -32600 && message.includes('chatgpt authentication')) return 'api-key-auth';
  if (code === -32600 && message.includes('authentication required')) return 'not-logged-in';
  return 'error';
}

// Resolves (never rejects) with {ok:true, plan, blocked, fiveHour, weekly, other} or
// {ok:false, status:'not-logged-in'|'api-key-auth'|'codex-missing'|'timeout'|'error'}.
async function readCodexLimits({ rpc = runCodexRpc, ...opts } = {}) {
  let res;
  try {
    res = await rpc([{ method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }],
      { timeoutMs: READ_TIMEOUT_MS, ...opts });
  } catch (err) {
    return { ok: false, status: err && err.code === 'ENOENT' ? 'codex-missing' : 'error' };
  }
  if (!res || !res.ok) {
    const status = res && ['codex-missing', 'timeout'].includes(res.status) ? res.status : 'error';
    return { ok: false, status };
  }
  const first = Array.isArray(res.results) ? res.results[0] : null;
  if (!first) return { ok: false, status: 'error' };
  if (first.error) return { ok: false, status: errorStatus(first.error) };
  return { ok: true, ...parseCodexLimits(first.result) };
}

// Schedule: once INITIAL_DELAY_MS after start(), then every INTERVAL_MS; AFTER_HOOK_MS after a Codex
// Stop / SessionEnd (debounced); refresh() at most once per MIN_GAP_MS. After an auth problem it
// backs off to AUTH_BACKOFF_MS; once Codex is missing it stops until resume(). One read at a time.
function createCodexPoller({
  read = () => readCodexLimits(),
  onResult = () => {},
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  initialDelayMs = INITIAL_DELAY_MS,
  intervalMs = INTERVAL_MS,
  authBackoffMs = AUTH_BACKOFF_MS,
  minGapMs = MIN_GAP_MS,
  afterHookMs = AFTER_HOOK_MS
} = {}) {
  let running = false;
  let stopped = false; // codex-missing: no more reads until resume()
  let timer = null;
  let hookTimer = null;
  let inflight = null;
  let lastReadAt = null;
  let lastStatus = null;

  function clear(t) {
    if (t) timers.clearTimeout(t);
    return null;
  }

  function schedule(ms) {
    timer = clear(timer);
    if (!running || stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      readNow();
    }, Math.max(0, ms));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function nextDelay(status) {
    if (status === 'not-logged-in' || status === 'api-key-auth') return authBackoffMs;
    return intervalMs;
  }

  function readNow() {
    if (inflight) return inflight;
    if (stopped) return Promise.resolve(null);
    lastReadAt = now();
    inflight = Promise.resolve()
      .then(() => read())
      .catch(() => ({ ok: false, status: 'error' }))
      .then((result) => {
        inflight = null;
        const res = result && typeof result === 'object' ? result : { ok: false, status: 'error' };
        lastStatus = res.ok ? 'ok' : res.status;
        if (lastStatus === 'codex-missing') {
          stopped = true;
          timer = clear(timer);
        }
        try {
          onResult(res);
        } catch {
          // a consumer bug must not stop the poller
        }
        if (running && !stopped) schedule(nextDelay(lastStatus));
        return res;
      });
    return inflight;
  }

  return {
    start() {
      if (running) return;
      running = true;
      schedule(initialDelayMs);
    },
    stop() {
      running = false;
      timer = clear(timer);
      hookTimer = clear(hookTimer);
    },
    // Codex was (re)connected or installed: read again even after codex-missing.
    resume() {
      stopped = false;
      if (running) schedule(0);
    },
    // The Limits page opened, or the user pressed Refresh. Throttled; returns the read or null.
    refresh() {
      if (!running || stopped) return Promise.resolve(null);
      if (inflight) return inflight;
      if (lastReadAt != null && now() - lastReadAt < minGapMs) return Promise.resolve(null);
      return readNow();
    },
    // A Codex hook event; only Stop and SessionEnd matter (the turn's usage is now counted).
    onHookEvent(name) {
      if (!running || stopped || (name !== 'Stop' && name !== 'SessionEnd')) return;
      hookTimer = clear(hookTimer);
      hookTimer = timers.setTimeout(() => {
        hookTimer = null;
        // Too soon after the last read: read once the gap is over instead of dropping it.
        const wait = lastReadAt == null ? 0 : lastReadAt + minGapMs - now();
        if (wait > 0) schedule(Math.min(wait, timerDue()));
        else readNow();
      }, afterHookMs);
      if (hookTimer && typeof hookTimer.unref === 'function') hookTimer.unref();
    },
    get running() {
      return running;
    },
    get stopped() {
      return stopped;
    },
    get busy() {
      return Boolean(inflight);
    },
    get lastStatus() {
      return lastStatus;
    }
  };

  // How long until the regular read (so a hook never postpones it).
  function timerDue() {
    if (lastReadAt == null) return 0;
    return Math.max(0, lastReadAt + nextDelay(lastStatus) - now());
  }
}

module.exports = {
  readCodexLimits,
  createCodexPoller,
  errorStatus,
  INITIAL_DELAY_MS,
  INTERVAL_MS,
  AUTH_BACKOFF_MS,
  MIN_GAP_MS,
  AFTER_HOOK_MS
};
