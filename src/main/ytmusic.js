'use strict';

// YouTube Music desktop app ("Pear", th-ch/youtube-music) through its local API Server plugin.
// Electron-free: safeStorage, fetch and config access are injected.
//
// Auth: POST /auth/<clientId>. Pear may show a one-time "allow" dialog for a new client id, so the id is
// random per install (`vortex-<hex>`, config `ytmusicClientId`) and the token is kept in memory and, when
// safeStorage can encrypt, in config `ytmusicToken`. Tokens never go to logs or errors.
//
// Every call has a 4 s timeout. Only connect() (the user pressed Connect) may open Pear's allow dialog
// and wait for the answer (authTimeoutMs, 60 s). search/play/like without a token never ask: they fail
// fast with 'unauthorized' (or 'not-running'/'api-disabled' when Pear is not reachable). An expired token
// is replaced once with the normal 4 s limit (Pear re-approves a known client id without a dialog).
// Errors: {error:'not-running'|'unauthorized'|'api-disabled'|'failed'}.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 26538;
const SONGS_FILTER = 'EgWKAQIIAWoMEA4QChADEAQQCRAF'; // YouTube Music "Songs" search filter
const CLIENT_RE = /^vortex-[0-9a-f]{16}$/;
const VIDEO_RE = /^[A-Za-z0-9_-]{11}$/;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::1', '::']);
const DENY_PAUSE_MS = 5 * 60 * 1000;
const CONFIG_CACHE_MS = 10 * 1000;
const STATUSES = new Set(['connected', 'not-running', 'unauthorized', 'api-disabled', 'unknown']);

function defaultAppConfigPath() {
  // Windows: %APPDATA%; Linux: $XDG_CONFIG_HOME or ~/.config (where Electron keeps userData).
  const appData = process.platform === 'win32'
    ? (process.env.APPDATA || '')
    : (process.env.XDG_CONFIG_HOME || (process.env.HOME ? path.join(process.env.HOME, '.config') : ''));
  return appData ? path.join(appData, 'YouTube Music', 'config.json') : '';
}

class YtmError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// ---- parsing YouTube Music responses (raw innertube JSON, as Pear forwards it) ----

function runsText(col) {
  const runs = col && col.musicResponsiveListItemFlexColumnRenderer
    && col.musicResponsiveListItemFlexColumnRenderer.text
    && col.musicResponsiveListItemFlexColumnRenderer.text.runs;
  return Array.isArray(runs) ? runs.map((r) => (r && typeof r.text === 'string' ? r.text : '')).join('') : '';
}

function parseDuration(text) {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$/.exec(String(text || ''));
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2]) * 60) + Number(m[3]);
}

function pickThumb(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const ok = list.filter((t) => t && typeof t.url === 'string' && /^https:\/\//.test(t.url));
  if (!ok.length) return '';
  // about 120 px wide: sharp in a small row, not wastefully big
  const sorted = ok.slice().sort((a, b) => Math.abs((a.width || 0) - 120) - Math.abs((b.width || 0) - 120));
  return sorted[0].url;
}

function videoIdOf(item) {
  if (item.playlistItemData && typeof item.playlistItemData.videoId === 'string') return item.playlistItemData.videoId;
  const ov = item.overlay && item.overlay.musicItemThumbnailOverlayRenderer;
  const ep = ov && ov.content && ov.content.musicPlayButtonRenderer
    && ov.content.musicPlayButtonRenderer.playNavigationEndpoint
    && ov.content.musicPlayButtonRenderer.playNavigationEndpoint.watchEndpoint;
  return ep && typeof ep.videoId === 'string' ? ep.videoId : '';
}

function songFrom(item) {
  const videoId = videoIdOf(item);
  if (!VIDEO_RE.test(videoId)) return null;
  const cols = Array.isArray(item.flexColumns) ? item.flexColumns : [];
  const title = runsText(cols[0]).trim();
  let parts = runsText(cols[1]).split('•').map((p) => p.trim()).filter(Boolean);
  if (parts.length > 2 && /^(song|songs|şarkı|şarkılar|video)$/i.test(parts[0])) parts = parts.slice(1);
  let duration = null;
  if (parts.length && parseDuration(parts[parts.length - 1]) !== null) {
    duration = parseDuration(parts[parts.length - 1]);
    parts = parts.slice(0, -1);
  }
  const thumbs = item.thumbnail && item.thumbnail.musicThumbnailRenderer
    && item.thumbnail.musicThumbnailRenderer.thumbnail && item.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails;
  return {
    videoId,
    title: title.slice(0, 300),
    artist: (parts[0] || '').slice(0, 300),
    duration,
    thumbnail: pickThumb(thumbs)
  };
}

// Walk the response and collect every song row, in order. Robust to wrapper changes.
function parseSearch(data, max = 10) {
  const out = [];
  const seen = new Set();
  // depth-first, left to right
  function visit(node, depth) {
    if (out.length >= max || depth > 40 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (node.musicResponsiveListItemRenderer) {
      const song = songFrom(node.musicResponsiveListItemRenderer);
      if (song && !seen.has(song.videoId)) {
        seen.add(song.videoId);
        out.push(song);
      }
      return;
    }
    for (const key of Object.keys(node)) visit(node[key], depth + 1);
  }
  visit(data, 0);
  return out;
}

function panelOf(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.playlistPanelVideoRenderer) return item.playlistPanelVideoRenderer;
  const w = item.playlistPanelVideoWrapperRenderer;
  return w && w.primaryRenderer && w.primaryRenderer.playlistPanelVideoRenderer || null;
}

function parseQueue(data) {
  const items = data && Array.isArray(data.items) ? data.items : [];
  return items.map((it) => {
    const r = panelOf(it);
    return r ? { videoId: String(r.videoId || ''), selected: r.selected === true } : null;
  }).filter(Boolean);
}

/**
 * createYtMusic({ getConfig, setConfig, safeStorage, fetchImpl, appConfigPath, baseUrl, onChange, ... })
 *   -> { getStatus(), status(), connect(), search(q), play(videoId), like() }
 */
function createYtMusic({
  getConfig = () => ({}),
  setConfig = () => {},
  safeStorage = null,
  fetchImpl = (...a) => globalThis.fetch(...a),
  appConfigPath = defaultAppConfigPath(),
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  baseUrl = null, // tests: fixed base URL, skips the app config
  timeoutMs = 4000,
  authTimeoutMs = 60000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  queueWaitMs = 5000,
  onChange = () => {},
  now = Date.now
} = {}) {
  let token = null;
  let tokenLoaded = false;
  let clientId = null;
  let authorizing = null;
  let deniedUntil = 0;
  let status = 'unknown';
  let appCfg = null;
  let appCfgAt = -Infinity;

  function cfg() {
    try { return getConfig() || {}; } catch { return {}; }
  }

  function setStatus(next) {
    if (!STATUSES.has(next) || next === status) return;
    status = next;
    try { onChange({ status }); } catch { /* ignore */ }
  }

  // ---- app config: host/port/enabled of the API Server plugin ----
  function readAppConfig() {
    if (now() - appCfgAt < CONFIG_CACHE_MS && appCfg) return appCfg;
    appCfgAt = now();
    let result = { known: false, enabled: true, host: DEFAULT_HOST, port: DEFAULT_PORT, https: false, noAuth: false };
    if (appConfigPath) {
      try {
        const data = JSON.parse(String(readFile(appConfigPath)).replace(/^﻿/, ''));
        const p = data && data.plugins && data.plugins['api-server'];
        if (p && typeof p === 'object') {
          result.known = true;
          result.enabled = p.enabled === true;
          if (typeof p.hostname === 'string' && LOCAL_HOSTS.has(p.hostname)) {
            result.host = p.hostname === 'localhost' || p.hostname === '127.0.0.1' ? p.hostname : DEFAULT_HOST;
          }
          const port = Number(p.port);
          if (Number.isInteger(port) && port > 0 && port < 65536) result.port = port;
          result.https = p.useHttps === true;
          result.noAuth = p.authStrategy === 'NONE';
        } else if (data && typeof data === 'object') {
          result.known = true;
          result.enabled = false; // file readable, plugin never configured: not enabled
        }
      } catch { /* not installed or unreadable: defaults */ }
    }
    appCfg = result;
    return result;
  }

  function base() {
    if (baseUrl) return baseUrl.replace(/\/+$/, '');
    const c = readAppConfig();
    return `${c.https ? 'https' : 'http'}://${c.host}:${c.port}`;
  }

  function offlineCode() {
    if (baseUrl) return 'not-running';
    const c = readAppConfig();
    return c.known && !c.enabled ? 'api-disabled' : 'not-running';
  }

  // ---- token storage ----
  function ensureClient() {
    if (clientId) return clientId;
    const saved = cfg().ytmusicClientId;
    if (typeof saved === 'string' && CLIENT_RE.test(saved)) {
      clientId = saved;
    } else {
      clientId = 'vortex-' + crypto.randomBytes(8).toString('hex');
      try { setConfig({ ytmusicClientId: clientId }); } catch { /* memory only */ }
    }
    return clientId;
  }

  function canEncrypt() {
    try { return Boolean(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; }
  }

  function loadToken() {
    if (tokenLoaded) return token;
    tokenLoaded = true;
    const saved = cfg().ytmusicToken;
    if (typeof saved === 'string' && saved.startsWith('safe:') && canEncrypt()) {
      try {
        const t = safeStorage.decryptString(Buffer.from(saved.slice(5), 'base64'));
        if (typeof t === 'string' && t) token = t;
      } catch { /* other user / machine: ask again */ }
    }
    return token;
  }

  function storeToken(t) {
    token = t || null;
    tokenLoaded = true;
    let value = null;
    if (token && canEncrypt()) {
      try { value = 'safe:' + Buffer.from(safeStorage.encryptString(token)).toString('base64'); } catch { value = null; }
    }
    try { setConfig({ ytmusicToken: value }); } catch { /* memory only */ }
  }

  // ---- HTTP ----
  async function request(method, route, body, { auth = true, timeout = timeoutMs } = {}) {
    const headers = {};
    if (auth && token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetchImpl(base() + route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout)
      });
    } catch (err) {
      const name = err && (err.name || (err.cause && err.cause.name));
      if (name === 'TimeoutError' || name === 'AbortError') throw new YtmError('failed');
      throw new YtmError(offlineCode());
    }
    return res;
  }

  async function readJson(res) {
    try {
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  function authorize({ force = false, timeout = authTimeoutMs } = {}) {
    if (force) deniedUntil = 0;
    if (now() < deniedUntil) return Promise.reject(new YtmError('unauthorized'));
    if (authorizing) return authorizing;
    authorizing = (async () => {
      const id = ensureClient();
      const res = await request('POST', '/auth/' + encodeURIComponent(id), undefined, { auth: false, timeout });
      if (res.status === 401 || res.status === 403) {
        deniedUntil = now() + DENY_PAUSE_MS;
        throw new YtmError('unauthorized');
      }
      if (res.status === 404) throw new YtmError('failed');
      if (!res.ok) throw new YtmError('failed');
      const data = await readJson(res);
      const t = data && typeof data.accessToken === 'string' ? data.accessToken : null;
      if (!t) throw new YtmError('failed');
      storeToken(t);
      return t;
    })().finally(() => { authorizing = null; });
    return authorizing;
  }

  // No token yet: a read-only probe tells "Pear not reachable" from "not connected" without ever
  // opening Pear's allow dialog. Returns true when Pear answers without needing a token.
  async function probeWithoutToken() {
    const res = await request('GET', '/api/v1/queue', undefined, { auth: false });
    try { await res.text(); } catch { /* drain */ }
    if (res.ok) return true;
    throw new YtmError('unauthorized');
  }

  async function call(method, route, body, { retry = true } = {}) {
    const noAuth = !baseUrl && readAppConfig().noAuth;
    if (!noAuth && !loadToken() && !(await probeWithoutToken())) throw new YtmError('unauthorized');
    const res = await request(method, '/api/v1' + route, body);
    if ((res.status === 401 || res.status === 403) && !noAuth) {
      const hadToken = Boolean(token);
      if (!retry || !hadToken) throw new YtmError('unauthorized');
      storeToken(null);
      try {
        await authorize({ timeout: timeoutMs });
      } catch (err) {
        // Not answered within the normal limit (a dialog may be waiting): the user reconnects.
        throw new YtmError(err instanceof YtmError && err.code !== 'failed' ? err.code : 'unauthorized');
      }
      return call(method, route, body, { retry: false });
    }
    if (res.status === 404) throw new YtmError('failed');
    if (!res.ok) throw new YtmError('failed');
    if (res.status === 204) return null;
    return readJson(res);
  }

  function fail(err) {
    const code = err instanceof YtmError ? err.code : 'failed';
    if (code === 'not-running' || code === 'api-disabled' || code === 'unauthorized') setStatus(code);
    return { error: code };
  }

  // ---- public API ----

  function getStatus() {
    return { status };
  }

  // Read-only check: never triggers Pear's allow dialog.
  async function checkStatus() {
    loadToken();
    let res;
    try {
      res = await request('GET', '/api/v1/queue', undefined, { timeout: timeoutMs });
    } catch (err) {
      setStatus(err instanceof YtmError && err.code !== 'failed' ? err.code : 'unknown');
      return { status };
    }
    try { await res.text(); } catch { /* drain */ }
    if (res.ok) setStatus('connected');
    else if (res.status === 401 || res.status === 403) setStatus('unauthorized');
    else setStatus('unknown');
    return { status };
  }

  async function connect() {
    try {
      await authorize({ force: true });
    } catch (err) {
      return fail(err);
    }
    await checkStatus();
    return status === 'connected' ? { ok: true, status } : { error: status === 'unknown' ? 'failed' : status };
  }

  async function search(query) {
    const q = typeof query === 'string' ? query.trim().slice(0, 200) : '';
    if (!q) return { items: [] };
    try {
      const data = await call('POST', '/search', { query: q, params: SONGS_FILTER });
      setStatus('connected');
      return { items: parseSearch(data, 10) };
    } catch (err) {
      return fail(err);
    }
  }

  async function readQueue() {
    return parseQueue(await call('GET', '/queue'));
  }

  // Pear has no "play this id" call: insert after the current song, wait until it shows up in the
  // queue, then jump to it. With an empty queue the song lands at index 0 and the jump starts it.
  let playing = null; // { videoId, promise } while a play request runs

  function play(videoId) {
    if (typeof videoId !== 'string' || !VIDEO_RE.test(videoId)) return Promise.resolve({ error: 'failed' });
    if (playing) {
      // The same song again (double click) joins the running request; another song waits for it.
      if (playing.videoId === videoId) return playing.promise;
      return playing.promise.then(() => play(videoId));
    }
    const promise = playNow(videoId).finally(() => { if (playing && playing.promise === promise) playing = null; });
    playing = { videoId, promise };
    return promise;
  }

  async function playNow(videoId) {
    try {
      const before = await readQueue();
      const selected = before.findIndex((x) => x.selected);
      await call('POST', '/queue', { videoId, insertPosition: 'INSERT_AFTER_CURRENT_VIDEO' });
      const expected = selected >= 0 ? selected + 1 : before.length;
      const deadline = now() + queueWaitMs;
      let first = true;
      while (first || now() < deadline) {
        await sleep(first ? 150 : 250);
        first = false;
        const q = await readQueue();
        if (q.length <= before.length) continue;
        let index = q[expected] && q[expected].videoId === videoId ? expected : -1;
        if (index < 0) index = q.map((x) => x.videoId).lastIndexOf(videoId);
        if (index < 0) continue;
        await call('PATCH', '/queue', { index });
        try { await call('POST', '/play'); } catch { /* jumping usually starts playback already */ }
        setStatus('connected');
        return { ok: true, index };
      }
      return { error: 'failed' };
    } catch (err) {
      return fail(err);
    }
  }

  async function like() {
    try {
      await call('POST', '/like');
      setStatus('connected');
      return { ok: true };
    } catch (err) {
      return fail(err);
    }
  }

  return { getStatus, status: checkStatus, connect, search, play, like };
}

module.exports = { createYtMusic, parseSearch, parseQueue, parseDuration, SONGS_FILTER };
