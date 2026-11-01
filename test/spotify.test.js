'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSpotify, createVerifier, challengeFor, CALLBACK_PATH, SCOPES } = require('../src/main/spotify');

const CLIENT = '0123456789abcdef0123456789abcdef';
const TRACK = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';

const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('enc:' + s),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return s.slice(4); }
};

function memoryConfig(initial = {}) {
  const data = { spotifyClientId: CLIENT, ...initial };
  return { data, getConfig: () => ({ ...data }), setConfig: (p) => Object.assign(data, p) };
}

function jsonResponse(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Scripted fetch: handlers are matched by "METHOD url-prefix".
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url: String(url), headers: init.headers || {}, body: init.body });
    for (const [key, handler] of Object.entries(routes)) {
      const [m, prefix] = key.split(' ');
      if (m === method && String(url).startsWith(prefix)) return handler({ url: String(url), init, calls });
    }
    return jsonResponse(500, { error: 'unexpected ' + method + ' ' + url });
  };
  return { fetchImpl, calls };
}

const TOKEN_OK = () => jsonResponse(200, { access_token: 'AT-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'RT-1', scope: SCOPES });
const ME_OK = () => jsonResponse(200, { id: 'batu', display_name: 'Batu' });

async function connected(routes = {}, extra = {}) {
  const cfg = memoryConfig();
  let opened = null;
  const f = fakeFetch({ 'POST https://accounts.spotify.com/api/token': TOKEN_OK, 'GET https://api.spotify.com/v1/me': ME_OK, ...routes });
  const sp = createSpotify({
    ...cfg, safeStorage: fakeSafe, fetchImpl: f.fetchImpl, getPort: () => 47931,
    openExternal: async (u) => { opened = u; }, ...extra
  });
  await sp.connect();
  const state = new URL(opened).searchParams.get('state');
  const r = await sp.handleCallback(`${CALLBACK_PATH}?code=CODE-1&state=${encodeURIComponent(state)}`);
  assert.equal(r.status, 200);
  return { sp, cfg, f, opened };
}

test('PKCE: RFC 7636 appendix B test vector and verifier format', () => {
  assert.equal(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const v = createVerifier();
  assert.match(v, /^[A-Za-z0-9\-._~]{43,128}$/);
  assert.notEqual(createVerifier(), v);
});

test('not configured without a client id', async () => {
  const sp = createSpotify({ ...memoryConfig({ spotifyClientId: '' }) });
  assert.deepEqual(sp.getState(), { configured: false, connected: false, user: null, error: null });
  assert.deepEqual(await sp.connect(), { error: 'no-client-id' });
  assert.deepEqual(await sp.search('x'), { error: 'no-client-id' });
});

test('connect opens the authorize URL with PKCE S256, state, scopes and the loopback redirect', async () => {
  let opened = null;
  const sp = createSpotify({ ...memoryConfig(), getPort: () => 47999, openExternal: async (u) => { opened = u; } });
  assert.deepEqual(await sp.connect(), { ok: true });
  const u = new URL(opened);
  assert.equal(u.origin + u.pathname, 'https://accounts.spotify.com/authorize');
  const p = u.searchParams;
  assert.equal(p.get('client_id'), CLIENT);
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:47999/spotify-callback');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.match(p.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(p.get('state'), /^[A-Za-z0-9_-]{22}$/);
  assert.equal(p.get('scope'), 'user-read-playback-state user-modify-playback-state user-read-currently-playing');
});

test('callback exchanges the code with the matching verifier and stores the refresh token encrypted', async () => {
  const { sp, cfg, f, opened } = await connected();
  const tokenCall = f.calls.find((c) => c.url === 'https://accounts.spotify.com/api/token');
  const body = new URLSearchParams(tokenCall.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'CODE-1');
  assert.equal(body.get('client_id'), CLIENT);
  assert.equal(body.get('redirect_uri'), 'http://127.0.0.1:47931/spotify-callback');
  assert.equal(challengeFor(body.get('code_verifier')), new URL(opened).searchParams.get('code_challenge'));
  assert.equal(tokenCall.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(cfg.data.spotifyRefresh, 'safe:' + Buffer.from('enc:RT-1').toString('base64'));
  assert.ok(!JSON.stringify(cfg.data).includes('"RT-1"'));
  assert.deepEqual(sp.getState(), { configured: true, connected: true, user: 'Batu', error: null });
  const me = f.calls.find((c) => c.url === 'https://api.spotify.com/v1/me');
  assert.equal(me.headers.Authorization, 'Bearer AT-1');
});

test('callback rejects a wrong or missing state and is single use', async () => {
  const cfg = memoryConfig();
  let opened = null;
  const f = fakeFetch({ 'POST https://accounts.spotify.com/api/token': TOKEN_OK, 'GET https://api.spotify.com/v1/me': ME_OK });
  const sp = createSpotify({ ...cfg, safeStorage: fakeSafe, fetchImpl: f.fetchImpl, openExternal: async (u) => { opened = u; } });

  // nothing in progress
  assert.equal((await sp.handleCallback(`${CALLBACK_PATH}?code=x&state=abc`)).status, 400);
  await sp.connect();
  const state = new URL(opened).searchParams.get('state');
  const wrong = await sp.handleCallback(`${CALLBACK_PATH}?code=x&state=${state}x`);
  assert.equal(wrong.status, 400);
  assert.equal((await sp.handleCallback(`${CALLBACK_PATH}?code=x`)).status, 400);
  assert.equal(f.calls.length, 0, 'no token exchange for a bad state');

  const ok = await sp.handleCallback(`${CALLBACK_PATH}?code=x&state=${state}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.match(ok.headers['Content-Security-Policy'], /default-src 'none'/);
  assert.equal((await sp.handleCallback(`${CALLBACK_PATH}?code=x&state=${state}`)).status, 400, 'state is single use');
  assert.equal((await sp.handleCallback('/other?state=' + state)).status, 404);
});

test('callback: an expired login is refused', async () => {
  let t = 0;
  let opened = null;
  const sp = createSpotify({ ...memoryConfig(), openExternal: async (u) => { opened = u; }, now: () => t });
  await sp.connect();
  t = 11 * 60 * 1000;
  const state = new URL(opened).searchParams.get('state');
  assert.equal((await sp.handleCallback(`${CALLBACK_PATH}?code=x&state=${state}`)).status, 400);
});

test('callback: user cancel and failed exchange are reported, pages are localized and escaped', async () => {
  let opened = null;
  const f = fakeFetch({ 'POST https://accounts.spotify.com/api/token': () => jsonResponse(400, { error: 'invalid_grant' }) });
  const sp = createSpotify({ ...memoryConfig(), fetchImpl: f.fetchImpl, getLanguage: () => 'tr', openExternal: async (u) => { opened = u; } });
  await sp.connect();
  let state = new URL(opened).searchParams.get('state');
  const denied = await sp.handleCallback(`${CALLBACK_PATH}?error=access_denied&state=${state}`);
  assert.equal(denied.status, 200);
  assert.match(denied.html, /Bağlantı iptal edildi/);
  assert.equal(sp.getState().error, 'denied');

  await sp.connect();
  state = new URL(opened).searchParams.get('state');
  const failed = await sp.handleCallback(`${CALLBACK_PATH}?code=<script>&state=${state}`);
  assert.match(failed.html, /Bağlanılamadı/);
  assert.ok(!failed.html.includes('<script>'));
  assert.equal(sp.getState().connected, false);
});

test('search maps the top 10 tracks', async () => {
  const tracks = Array.from({ length: 12 }, (_, i) => ({
    uri: `spotify:track:${String(i).padStart(22, 'a')}`,
    name: `Song ${i}`,
    duration_ms: 201500,
    artists: [{ name: 'Tarkan' }, { name: 'Sezen Aksu' }],
    album: { name: 'Album', images: [{ url: 'https://i.scdn.co/640', width: 640 }, { url: 'https://i.scdn.co/64', width: 64 }, { url: 'https://i.scdn.co/300', width: 300 }] }
  }));
  const { sp, f } = await connected({ 'GET https://api.spotify.com/v1/search': () => jsonResponse(200, { tracks: { items: tracks } }) });
  const r = await sp.search('şımarık tarkan');
  assert.equal(r.items.length, 10);
  assert.deepEqual(r.items[0], {
    uri: tracks[0].uri, title: 'Song 0', artist: 'Tarkan, Sezen Aksu', album: 'Album', duration: 202, thumbnail: 'https://i.scdn.co/64'
  });
  const call = f.calls.find((c) => c.url.startsWith('https://api.spotify.com/v1/search'));
  const p = new URL(call.url).searchParams;
  assert.equal(p.get('q'), 'şımarık tarkan');
  assert.equal(p.get('type'), 'track');
  assert.equal(p.get('limit'), '10');
});

test('play: success, premium required (403), no device (404)', async () => {
  let answer = () => new Response(null, { status: 204 });
  const { sp, f } = await connected({ 'PUT https://api.spotify.com/v1/me/player/play': () => answer() });
  assert.deepEqual(await sp.play(TRACK), { ok: true });
  const call = f.calls.find((c) => c.method === 'PUT');
  assert.deepEqual(JSON.parse(call.body), { uris: [TRACK] });

  answer = () => jsonResponse(403, { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } });
  assert.deepEqual(await sp.play(TRACK), { error: 'premium-required' });
  answer = () => jsonResponse(404, { error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' } });
  assert.deepEqual(await sp.play(TRACK), { error: 'no-device' });
  answer = () => jsonResponse(429, {});
  assert.deepEqual(await sp.play(TRACK), { error: 'rate-limited' });
  assert.deepEqual(await sp.play('spotify:track:short'), { error: 'failed' });
  assert.deepEqual(await sp.play('https://evil.example'), { error: 'failed' });
});

test('403 outside the player is forbidden, not premium', async () => {
  const { sp } = await connected({ 'GET https://api.spotify.com/v1/search': () => jsonResponse(403, { error: { status: 403, message: 'User not registered' } }) });
  assert.deepEqual(await sp.search('x'), { error: 'forbidden' });
});

test('401 refreshes the access token once and retries; rotated refresh tokens are saved', async () => {
  let searchCalls = 0;
  let tokenCalls = 0;
  const { sp, cfg, f } = await connected({
    'POST https://accounts.spotify.com/api/token': ({ init }) => {
      tokenCalls += 1;
      const p = new URLSearchParams(init.body);
      if (p.get('grant_type') === 'refresh_token') {
        assert.equal(p.get('refresh_token'), 'RT-1');
        assert.equal(p.get('client_id'), CLIENT);
        return jsonResponse(200, { access_token: 'AT-2', expires_in: 3600, refresh_token: 'RT-2' });
      }
      return TOKEN_OK();
    },
    'GET https://api.spotify.com/v1/search': ({ init }) => {
      searchCalls += 1;
      if (init.headers.Authorization === 'Bearer AT-1') return jsonResponse(401, { error: { status: 401, message: 'The access token expired' } });
      return jsonResponse(200, { tracks: { items: [] } });
    }
  });
  assert.deepEqual(await sp.search('x'), { items: [] });
  assert.equal(searchCalls, 2);
  assert.equal(tokenCalls, 2);
  assert.equal(cfg.data.spotifyRefresh, 'safe:' + Buffer.from('enc:RT-2').toString('base64'));
  assert.equal(f.calls.filter((c) => c.url.includes('/search'))[1].headers.Authorization, 'Bearer AT-2');
});

test('an expired access token is refreshed before the call', async () => {
  let t = 1_000_000;
  let refreshes = 0;
  const { sp } = await connected({
    'POST https://accounts.spotify.com/api/token': ({ init }) => {
      if (new URLSearchParams(init.body).get('grant_type') === 'refresh_token') {
        refreshes += 1;
        return jsonResponse(200, { access_token: 'AT-3', expires_in: 3600 });
      }
      return TOKEN_OK();
    },
    'GET https://api.spotify.com/v1/search': () => jsonResponse(200, { tracks: { items: [] } })
  }, { now: () => t });
  await sp.search('x');
  assert.equal(refreshes, 0);
  t += 3600 * 1000;
  await sp.search('x');
  assert.equal(refreshes, 1);
});

test('a revoked refresh token disconnects with auth-expired', async () => {
  const { sp, cfg } = await connected({
    'POST https://accounts.spotify.com/api/token': ({ init }) => (new URLSearchParams(init.body).get('grant_type') === 'refresh_token'
      ? jsonResponse(400, { error: 'invalid_grant', error_description: 'Refresh token revoked' })
      : TOKEN_OK()),
    'GET https://api.spotify.com/v1/search': () => jsonResponse(401, {})
  });
  assert.deepEqual(await sp.search('x'), { error: 'auth-expired' });
  assert.equal(cfg.data.spotifyRefresh, null);
  assert.deepEqual(sp.getState(), { configured: true, connected: false, user: null, error: 'auth-expired' });
});

test('saved refresh token is restored on start; disconnect clears it', async () => {
  const cfg = memoryConfig({ spotifyRefresh: 'safe:' + Buffer.from('enc:RT-9').toString('base64') });
  const f = fakeFetch({
    'POST https://accounts.spotify.com/api/token': ({ init }) => {
      assert.equal(new URLSearchParams(init.body).get('refresh_token'), 'RT-9');
      return jsonResponse(200, { access_token: 'AT-9', expires_in: 3600 });
    },
    'GET https://api.spotify.com/v1/me': ME_OK
  });
  const sp = createSpotify({ ...cfg, safeStorage: fakeSafe, fetchImpl: f.fetchImpl });
  assert.equal(sp.getState().connected, true);
  assert.deepEqual(await sp.refreshProfile(), { ok: true, user: 'Batu' });
  assert.deepEqual(sp.disconnect(), { ok: true });
  assert.equal(cfg.data.spotifyRefresh, null);
  assert.equal(cfg.data.spotifyClientId, CLIENT, 'the client id stays');
  assert.deepEqual(sp.getState(), { configured: true, connected: false, user: null, error: null });
  assert.deepEqual(await sp.search('x'), { error: 'not-connected' });
});

test('network failures map to network and never leak tokens', async () => {
  const { sp } = await connected({
    'GET https://api.spotify.com/v1/search': () => { throw new TypeError('fetch failed: Bearer AT-1'); }
  });
  const r = await sp.search('x');
  assert.deepEqual(r, { error: 'network' });
  assert.ok(!JSON.stringify(sp.getState()).includes('AT-1'));
  assert.ok(!JSON.stringify(sp.getState()).includes('RT-1'));
});

test('a slow profile fetch does not hold the callback page past the hook server limit', async () => {
  const cfg = memoryConfig();
  let opened = null;
  let release = null;
  const f = fakeFetch({
    'POST https://accounts.spotify.com/api/token': TOKEN_OK,
    'GET https://api.spotify.com/v1/me': () => new Promise((resolve) => { release = () => resolve(ME_OK()); })
  });
  const sp = createSpotify({
    ...cfg, safeStorage: fakeSafe, fetchImpl: f.fetchImpl, getPort: () => 47931,
    openExternal: async (u) => { opened = u; }
  });
  await sp.connect();
  const state = new URL(opened).searchParams.get('state');
  const started = Date.now();
  const r = await sp.handleCallback(`${CALLBACK_PATH}?code=CODE-1&state=${encodeURIComponent(state)}`);
  const took = Date.now() - started;
  assert.equal(r.status, 200);
  assert.ok(r.html.length > 0);
  assert.ok(took < 5000, `answered after ${took} ms`);
  assert.equal(sp.getState().connected, true, 'the refresh token is stored before the page answers');
  assert.equal(sp.getState().user, null, 'the name is still loading');
  release();
  for (let i = 0; i < 20 && sp.getState().user !== 'Batu'; i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(sp.getState().user, 'Batu', 'the name arrives in the background');
});
