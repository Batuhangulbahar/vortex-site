'use strict';

// Spotify Web API with Authorization Code + PKCE and a Client ID the user provides. Electron-free:
// fetch, safeStorage, openExternal and the hook-server port are injected.
//
// Redirect URI: http://127.0.0.1:<hook server port>/spotify-callback. The hook server mounts
// handleCallback(reqUrl) for that one GET path; it needs no Vortex token and accepts only the `state`
// of the login that is in progress. The refresh token is stored encrypted with safeStorage (memory only
// when encryption is unavailable). Tokens never go to logs, errors or the renderer.
//
// Playback state and controls still come from media.ps1, which works without any account.

const crypto = require('node:crypto');

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';
const CALLBACK_PATH = '/spotify-callback';
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';
const LOGIN_TTL_MS = 10 * 60 * 1000;
const PROFILE_WAIT_MS = 1500; // how long the callback page waits for the profile name
const CLIENT_ID_RE = /^[A-Za-z0-9]{16,64}$/;
const TRACK_URI_RE = /^spotify:track:[A-Za-z0-9]{22}$/;

function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// RFC 7636: verifier of 43..128 unreserved characters; S256 challenge = BASE64URL(SHA256(verifier)).
function createVerifier() {
  return base64url(crypto.randomBytes(48)); // 64 characters
}

function challengeFor(verifier) {
  return base64url(crypto.createHash('sha256').update(String(verifier), 'ascii').digest());
}

function sameString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y) && a.length === b.length;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const PAGE_TEXT = {
  tr: {
    ok: ['Spotify bağlandı', 'Vortex artık Spotify hesabına bağlı. Bu sekmeyi kapatabilirsin.'],
    denied: ['Bağlantı iptal edildi', 'Spotify izni verilmedi. İstersen Vortex ayarlarından yeniden deneyebilirsin.'],
    invalid: ['Geçersiz istek', 'Bu bağlantı süresi dolmuş ya da Vortex tarafından başlatılmamış. Vortex ayarlarından yeniden bağlan.'],
    failed: ['Bağlanılamadı', 'Spotify ile bağlantı kurulamadı. Vortex ayarlarından yeniden dene.']
  },
  en: {
    ok: ['Spotify connected', 'Vortex is now connected to your Spotify account. You can close this tab.'],
    denied: ['Connection cancelled', 'Spotify access was not granted. You can try again from Vortex settings.'],
    invalid: ['Invalid request', 'This link has expired or was not started by Vortex. Connect again from Vortex settings.'],
    failed: ['Could not connect', 'Vortex could not connect to Spotify. Try again from Vortex settings.']
  }
};

function page(kind, lang) {
  const t = (PAGE_TEXT[lang] || PAGE_TEXT.en)[kind];
  return '<!doctype html><html lang="' + (lang === 'tr' ? 'tr' : 'en') + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Vortex</title>' +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0d10;color:#eee;' +
    'font:16px/1.5 system-ui,"Segoe UI",sans-serif}main{max-width:420px;padding:32px;text-align:center}' +
    'h1{font-size:22px;margin:0 0 8px}p{margin:0;color:#aaa}</style></head><body><main>' +
    '<h1>' + escapeHtml(t[0]) + '</h1><p>' + escapeHtml(t[1]) + '</p></main></body></html>';
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
};

class SpotifyError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * createSpotify({ getConfig, setConfig, safeStorage, fetchImpl, openExternal, getPort, getLanguage, onChange })
 *   -> { getState(), connect(), handleCallback(reqUrl), search(q), play(uri), disconnect(), refreshProfile() }
 *
 * getState() -> { configured, connected, user, error }
 * handleCallback(reqUrl) -> Promise<{ status, html, headers }>  (reqUrl: req.url, e.g. '/spotify-callback?code=..&state=..')
 */
function createSpotify({
  getConfig = () => ({}),
  setConfig = () => {},
  safeStorage = null,
  fetchImpl = (...a) => globalThis.fetch(...a),
  openExternal = async () => {},
  getPort = () => 47931,
  getLanguage = () => 'en',
  onChange = () => {},
  timeoutMs = 8000,
  now = Date.now
} = {}) {
  let access = null; // { token, expiresAt }
  let refreshToken = null;
  let refreshLoaded = false;
  let refreshing = null;
  let user = null;
  let error = null;
  let login = null; // { state, verifier, redirectUri, clientId, createdAt }

  function cfg() {
    try { return getConfig() || {}; } catch { return {}; }
  }

  function clientId() {
    const id = cfg().spotifyClientId;
    return typeof id === 'string' && CLIENT_ID_RE.test(id.trim()) ? id.trim() : '';
  }

  function lang() {
    try { return getLanguage() === 'tr' ? 'tr' : 'en'; } catch { return 'en'; }
  }

  function redirectUri() {
    return `http://127.0.0.1:${Number(getPort())}${CALLBACK_PATH}`;
  }

  function changed() {
    try { onChange(getState()); } catch { /* ignore */ }
  }

  function canEncrypt() {
    try { return Boolean(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; }
  }

  function loadRefresh() {
    if (refreshLoaded) return refreshToken;
    refreshLoaded = true;
    const saved = cfg().spotifyRefresh;
    if (typeof saved === 'string' && saved.startsWith('safe:') && canEncrypt()) {
      try {
        const t = safeStorage.decryptString(Buffer.from(saved.slice(5), 'base64'));
        if (typeof t === 'string' && t) refreshToken = t;
      } catch { /* cannot decrypt: connect again */ }
    }
    return refreshToken;
  }

  function storeRefresh(t) {
    refreshToken = t || null;
    refreshLoaded = true;
    let value = null;
    if (refreshToken && canEncrypt()) {
      try { value = 'safe:' + Buffer.from(safeStorage.encryptString(refreshToken)).toString('base64'); } catch { value = null; }
    }
    try { setConfig({ spotifyRefresh: value }); } catch { /* memory only */ }
  }

  function getState() {
    loadRefresh();
    return {
      configured: Boolean(clientId()),
      connected: Boolean(refreshToken || (access && access.token)),
      user,
      error
    };
  }

  async function send(url, init) {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new SpotifyError('network'); // never pass the original error on: it may echo the request
    }
  }

  async function json(res) {
    try {
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  async function tokenRequest(params) {
    const res = await send(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString()
    });
    const data = await json(res);
    if (!res.ok) {
      const code = data && data.error;
      if (code === 'invalid_grant' || code === 'invalid_client' || res.status === 400 || res.status === 401) {
        throw new SpotifyError('auth-expired');
      }
      throw new SpotifyError(res.status === 429 ? 'rate-limited' : 'failed');
    }
    if (!data || typeof data.access_token !== 'string') throw new SpotifyError('failed');
    const seconds = Number(data.expires_in);
    access = { token: data.access_token, expiresAt: now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
    if (typeof data.refresh_token === 'string' && data.refresh_token) storeRefresh(data.refresh_token);
    return access.token;
  }

  function refreshAccess() {
    if (refreshing) return refreshing;
    const id = clientId();
    const rt = loadRefresh();
    if (!id) return Promise.reject(new SpotifyError('no-client-id'));
    if (!rt) return Promise.reject(new SpotifyError('not-connected'));
    refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, client_id: id })
      .catch((err) => {
        if (err.code === 'auth-expired') {
          access = null;
          user = null;
          storeRefresh(null);
          error = 'auth-expired';
          changed();
        }
        throw err;
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function accessToken({ force = false } = {}) {
    if (!force && access && access.token && access.expiresAt - now() > 60 * 1000) return access.token;
    return refreshAccess();
  }

  // Calls the Web API; refreshes once on 401. Maps errors to short codes.
  async function api(method, route, { body, kind } = {}) {
    if (!clientId()) throw new SpotifyError('no-client-id');
    let token = await accessToken();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const headers = { Authorization: 'Bearer ' + token };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await send(API + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (res.status === 401 && attempt === 0) {
        token = await accessToken({ force: true });
        continue;
      }
      if (res.ok) return res.status === 204 || res.status === 202 ? null : json(res);
      const data = await json(res);
      const reason = data && data.error && typeof data.error === 'object' ? data.error.reason : null;
      if (res.status === 401) throw new SpotifyError('unauthorized');
      if (res.status === 403) {
        if (reason === 'PREMIUM_REQUIRED' || kind === 'player') throw new SpotifyError('premium-required');
        throw new SpotifyError('forbidden');
      }
      if (res.status === 404) {
        if (reason === 'NO_ACTIVE_DEVICE' || kind === 'player') throw new SpotifyError('no-device');
        throw new SpotifyError('failed');
      }
      if (res.status === 429) throw new SpotifyError('rate-limited');
      throw new SpotifyError('failed');
    }
    throw new SpotifyError('unauthorized');
  }

  function failure(err) {
    return { error: err instanceof SpotifyError ? err.code : 'failed' };
  }

  async function refreshProfile() {
    try {
      const me = await api('GET', '/me');
      user = me ? String(me.display_name || me.id || '').slice(0, 120) || null : null;
      error = null;
      changed();
      return { ok: true, user };
    } catch (err) {
      const out = failure(err);
      if (out.error !== 'network') { error = out.error; changed(); }
      return out;
    }
  }

  // ---- login ----

  async function connect() {
    const id = clientId();
    if (!id) return { error: 'no-client-id' };
    const verifier = createVerifier();
    const state = base64url(crypto.randomBytes(16));
    login = { state, verifier, redirectUri: redirectUri(), clientId: id, createdAt: now() };
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: id,
      response_type: 'code',
      redirect_uri: login.redirectUri,
      code_challenge_method: 'S256',
      code_challenge: challengeFor(verifier),
      state,
      scope: SCOPES
    }).toString();
    try {
      await openExternal(url.toString());
    } catch {
      login = null;
      return { error: 'failed' };
    }
    error = null;
    changed();
    return { ok: true };
  }

  function result(status, kind) {
    return { status, html: page(kind, lang()), headers: { ...PAGE_HEADERS } };
  }

  async function handleCallback(reqUrl) {
    let url;
    try {
      url = new URL(String(reqUrl || ''), 'http://127.0.0.1');
    } catch {
      return result(400, 'invalid');
    }
    if (url.pathname !== CALLBACK_PATH) return { status: 404, html: '', headers: { 'Cache-Control': 'no-store' } };
    const state = url.searchParams.get('state');
    const pending = login;
    if (!pending || now() - pending.createdAt > LOGIN_TTL_MS || !sameString(state || '', pending.state)) {
      return result(400, 'invalid');
    }
    login = null; // single use
    const err = url.searchParams.get('error');
    if (err) {
      error = err === 'access_denied' ? 'denied' : 'failed';
      changed();
      return result(200, 'denied');
    }
    const code = url.searchParams.get('code');
    if (!code || code.length > 2048) {
      error = 'failed';
      changed();
      return result(400, 'failed');
    }
    try {
      await tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: pending.redirectUri,
        client_id: pending.clientId,
        code_verifier: pending.verifier
      });
    } catch (e) {
      error = e instanceof SpotifyError ? e.code : 'failed';
      changed();
      return result(200, 'failed');
    }
    error = null;
    changed();
    // The login is done once the token is stored. The profile name is fetched in the background; the
    // browser page waits for it only briefly, so a slow /me never turns a success into the hook
    // server's 15 s "failed" page (refreshProfile never rejects and reports through changed()).
    const profile = refreshProfile();
    let timer = null;
    await Promise.race([profile, new Promise((resolve) => {
      timer = setTimeout(resolve, PROFILE_WAIT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
    })]);
    clearTimeout(timer);
    return result(200, 'ok');
  }

  // ---- features ----

  async function search(query) {
    const q = typeof query === 'string' ? query.trim().slice(0, 200) : '';
    if (!q) return { items: [] };
    try {
      const params = new URLSearchParams({ q, type: 'track', limit: '10' });
      const data = await api('GET', '/search?' + params.toString());
      const tracks = data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
      const items = tracks.filter((t) => t && typeof t.uri === 'string' && TRACK_URI_RE.test(t.uri)).slice(0, 10).map((t) => {
        const images = t.album && Array.isArray(t.album.images) ? t.album.images : [];
        const thumb = images.filter((i) => i && typeof i.url === 'string' && /^https:\/\//.test(i.url))
          .sort((a, b) => Math.abs((a.width || 0) - 120) - Math.abs((b.width || 0) - 120))[0];
        return {
          uri: t.uri,
          title: String(t.name || '').slice(0, 300),
          artist: (Array.isArray(t.artists) ? t.artists.map((a) => a && a.name).filter(Boolean).join(', ') : '').slice(0, 300),
          album: String((t.album && t.album.name) || '').slice(0, 300),
          duration: Number.isFinite(t.duration_ms) ? Math.round(t.duration_ms / 1000) : null,
          thumbnail: thumb ? thumb.url : ''
        };
      });
      return { items };
    } catch (err) {
      return failure(err);
    }
  }

  async function play(uri) {
    if (typeof uri !== 'string' || !TRACK_URI_RE.test(uri)) return { error: 'failed' };
    try {
      await api('PUT', '/me/player/play', { body: { uris: [uri] }, kind: 'player' });
      return { ok: true };
    } catch (err) {
      return failure(err);
    }
  }

  function disconnect() {
    access = null;
    user = null;
    error = null;
    login = null;
    storeRefresh(null);
    changed();
    return { ok: true };
  }

  return { getState, connect, handleCallback, search, play, disconnect, refreshProfile, redirectUri, CALLBACK_PATH };
}

module.exports = { createSpotify, createVerifier, challengeFor, base64url, CALLBACK_PATH, SCOPES };
