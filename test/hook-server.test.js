'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { createSessionStore } = require('../src/main/sessions');
const { createHookServer } = require('../src/main/hook-server');

const TOKEN = 'a'.repeat(48);

function request(port, { method = 'POST', path = '/vortex2-hook', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, method, path, agent: false,
      headers: { 'Content-Type': 'application/json', ...headers }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

const auth = { 'X-Vortex-Token': TOKEN };

async function setup(overrides = {}) {
  const store = createSessionStore();
  const cfg = { token: TOKEN, answerPermissions: true, permissionWaitSeconds: 0.2, ...overrides };
  const needed = [];
  const server = createHookServer({ store, getConfig: () => cfg, onDecisionNeeded: (p) => needed.push(p) });
  const port = await server.start(0);
  return { store, cfg, server, port, needed };
}

function waitFor(fn, ms = 2000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = fn();
      if (v) return resolve(v);
      if (Date.now() - start > ms) return reject(new Error('timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

const permBody = {
  session_id: 's1', cwd: '/w/alpha', hook_event_name: 'PermissionRequest',
  tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, tool_use_id: 't1'
};

test('binds 127.0.0.1 and serves /vortex-health without a token', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  assert.equal(server.port, port);
  const res = await request(port, { method: 'GET', path: '/vortex-health' });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.ok, true);
  assert.equal(data.app, 'vortex');
  assert.equal(typeof data.version, 'string');
  assert.ok(!res.body.includes(TOKEN));
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('401 without or with a wrong token', async (t) => {
  const { server, port, store } = await setup();
  t.after(() => server.stop());
  const body = { session_id: 's1', hook_event_name: 'SessionStart' };
  assert.equal((await request(port, { body })).status, 401);
  assert.equal((await request(port, { body, headers: { 'X-Vortex-Token': 'nope' } })).status, 401);
  assert.equal((await request(port, { body, headers: { 'X-Vortex-Token': TOKEN.slice(1) + 'b' } })).status, 401);
  assert.equal(store.getState().sessions.length, 0);
});

test('404 for other paths and methods', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  assert.equal((await request(port, { path: '/other', headers: auth, body: {} })).status, 404);
  assert.equal((await request(port, { method: 'GET', headers: auth })).status, 404);
  assert.equal((await request(port, { method: 'PUT', headers: auth, body: {} })).status, 404);
  assert.equal((await request(port, { method: 'POST', path: '/vortex-health' })).status, 404);
});

test('413 for bodies over 1 MB', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  const big = JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(1024 * 1024 + 10) });
  const res = await request(port, { headers: auth, body: big });
  assert.equal(res.status, 413);
});

test('413 for chunked bodies over 1 MB without content-length', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  const res = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/vortex2-hook', agent: false,
      headers: { ...auth, 'Transfer-Encoding': 'chunked' }
    }, (r) => { r.resume(); r.on('end', () => resolve(r)); });
    req.on('error', reject);
    const chunk = 'y'.repeat(64 * 1024);
    for (let i = 0; i < 20; i += 1) req.write(chunk);
    req.end();
  });
  assert.equal(res.statusCode, 413);
});

test('400 for invalid JSON or non-object bodies', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  assert.equal((await request(port, { headers: auth, body: '{bad' })).status, 400);
  assert.equal((await request(port, { headers: auth, body: '[1,2]' })).status, 400);
  assert.equal((await request(port, { headers: auth, body: 'null' })).status, 400);
});

test('normal events answer 200 empty immediately and reach the store', async (t) => {
  const { server, port, store } = await setup();
  t.after(() => server.stop());
  const started = Date.now();
  const res = await request(port, { headers: auth, body: { session_id: 's1', cwd: '/w/alpha', hook_event_name: 'UserPromptSubmit', prompt: 'hi' } });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.ok(Date.now() - started < 150);
  assert.equal(store.getState().sessions[0].status, 'working');
  const unknown = await request(port, { headers: auth, body: { session_id: 's1', hook_event_name: 'Mystery' } });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body, '');
});

test('PermissionRequest is held until decide(allow)', async (t) => {
  const { server, port, store, needed } = await setup({ permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const pendingRes = request(port, { headers: auth, body: permBody });
  const req = await waitFor(() => store.getState().pending[0]);
  assert.equal(store.getState().sessions[0].status, 'waiting');
  assert.equal(needed.length, 1);
  assert.equal(needed[0].id, req.id);
  assert.equal(req.input, 'rm -rf build');
  assert.equal(server.decide(req.id, 'allow'), true);
  const res = await pendingRes;
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), {
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }
  });
  assert.equal(store.getState().pending.length, 0);
  assert.equal(store.getState().sessions[0].status, 'working');
  assert.equal(server.decide(req.id, 'allow'), false);
});

test('PermissionRequest decide(deny) returns deny with message', async (t) => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const pendingRes = request(port, { headers: auth, body: permBody });
  const req = await waitFor(() => store.getState().pending[0]);
  assert.equal(server.decide(req.id, 'maybe'), false);
  assert.equal(server.decide('unknown', 'deny'), false);
  assert.equal(server.decide(req.id, 'deny'), true);
  const res = await pendingRes;
  assert.deepEqual(JSON.parse(res.body), {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'deny', message: 'Denied from Vortex' }
    }
  });
});

test('timeout returns empty 200 and clears pending', async (t) => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 0.2 });
  t.after(() => server.stop());
  const started = Date.now();
  const res = await request(port, { headers: auth, body: permBody });
  const elapsed = Date.now() - started;
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.ok(elapsed >= 180, `elapsed ${elapsed}`);
  assert.equal(store.getState().pending.length, 0);
  // The terminal prompt takes over, so the session still waits on the user.
  assert.equal(store.getState().sessions[0].status, 'waiting');
});

test('answerPermissions=false returns empty 200 immediately but shows waiting', async (t) => {
  const { server, port, store, needed } = await setup({ answerPermissions: false, permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const started = Date.now();
  const res = await request(port, { headers: auth, body: permBody });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.ok(Date.now() - started < 150);
  assert.equal(store.getState().pending.length, 0);
  assert.equal(store.getState().sessions[0].status, 'waiting');
  assert.equal(needed.length, 0);
});

test('client disconnect drops the pending request', async (t) => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const req = http.request({
    host: '127.0.0.1', port, method: 'POST', path: '/vortex2-hook', agent: false,
    headers: { ...auth, 'Content-Type': 'application/json' }
  });
  req.on('error', () => {});
  req.end(JSON.stringify(permBody));
  const pending = await waitFor(() => store.getState().pending[0]);
  req.destroy();
  await waitFor(() => store.getState().pending.length === 0);
  assert.equal(server.decide(pending.id, 'allow'), false);
  // An aborted hook means the user interrupted Claude Code; no Stop follows, so the turn is over.
  assert.equal(store.getState().sessions[0].status, 'idle');
});

test('EADDRINUSE falls back to the next port', async (t) => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const busy = blocker.address().port;
  t.after(() => blocker.close());
  const store = createSessionStore();
  const server = createHookServer({ store, getConfig: () => ({ token: TOKEN }) });
  t.after(() => server.stop());
  const port = await server.start(busy);
  assert.ok(port > busy && port <= busy + 20, `got ${port}`);
  assert.equal(server.port, port);
  const res = await request(port, { method: 'GET', path: '/vortex-health' });
  assert.equal(res.status, 200);
});

test('stop releases held requests with empty 200', async () => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 5 });
  const pendingRes = request(port, { headers: auth, body: permBody });
  await waitFor(() => store.getState().pending[0]);
  await server.stop();
  const res = await pendingRes;
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(server.port, null);
});

// ---------- v0.2: Spotify OAuth callback route ----------

async function setupCallback(handler) {
  const store = createSessionStore();
  const calls = [];
  const server = createHookServer({
    store,
    getConfig: () => ({ token: TOKEN, answerPermissions: true }),
    onSpotifyCallback: handler ? (reqUrl) => { calls.push(reqUrl); return handler(reqUrl); } : undefined
  });
  const port = await server.start(0);
  return { server, port, calls };
}

const stateOf = (u) => new URL(u, 'http://127.0.0.1').searchParams.get('state');

test('GET /spotify-callback passes req.url without a token and serves the handler page', async (t) => {
  const { server, port, calls } = await setupCallback(async (u) => ({
    status: stateOf(u) === 'good' ? 200 : 400,
    html: '<!doctype html><p>handled</p>',
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'public', 'X-Extra': 'yes', 'Bad\nName': 'x' }
  }));
  t.after(() => server.stop());
  const res = await request(port, { method: 'GET', path: '/spotify-callback?code=abc123&state=good' });
  assert.equal(res.status, 200);
  assert.equal(res.body, '<!doctype html><p>handled</p>');
  assert.match(res.headers['content-type'], /^text\/html; charset=utf-8/, 'our security headers win');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(res.headers['x-extra'], 'yes');
  assert.deepEqual(calls, ['/spotify-callback?code=abc123&state=good']);
  const bad = await request(port, { method: 'GET', path: '/spotify-callback?code=abc123&state=evil' });
  assert.equal(bad.status, 400);
});

test('GET /spotify-callback without a state never reaches the handler', async (t) => {
  const { server, port, calls } = await setupCallback(() => ({ ok: true }));
  t.after(() => server.stop());
  const none = await request(port, { method: 'GET', path: '/spotify-callback?code=x' });
  assert.equal(none.status, 400);
  assert.match(none.body, /Spotify/);
  const empty = await request(port, { method: 'GET', path: '/spotify-callback?code=x&state=' });
  assert.equal(empty.status, 400);
  assert.equal(calls.length, 0);
});

test('GET /spotify-callback fallback pages never echo request data', async (t) => {
  const plain = await setupCallback(() => ({ ok: true }));
  t.after(() => plain.server.stop());
  const ok = await request(plain.port, { method: 'GET', path: '/spotify-callback?code=SECRETCODE&state=s<script>' });
  assert.equal(ok.status, 200);
  assert.ok(!ok.body.includes('SECRETCODE') && !ok.body.includes('<script>'));
  const failing = await setupCallback(() => ({ error: 'state' }));
  t.after(() => failing.server.stop());
  assert.equal((await request(failing.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 400);
  const status400 = await setupCallback(() => ({ status: 400 }));
  t.after(() => status400.server.stop());
  assert.equal((await request(status400.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 400);
});

test('GET /spotify-callback fails safely when the handler throws or is missing', async (t) => {
  const thrower = await setupCallback(() => { throw new Error('boom'); });
  t.after(() => thrower.server.stop());
  assert.equal((await request(thrower.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 400);
  const rejecter = await setupCallback(() => Promise.reject(new Error('nope')));
  t.after(() => rejecter.server.stop());
  assert.equal((await request(rejecter.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 400);
  const missing = await setupCallback(null);
  t.after(() => missing.server.stop());
  assert.equal((await request(missing.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 400);
  const truthy = await setupCallback(() => true);
  t.after(() => truthy.server.stop());
  assert.equal((await request(truthy.port, { method: 'GET', path: '/spotify-callback?code=a&state=s' })).status, 200);
});

test('only the exact GET /spotify-callback path is served', async (t) => {
  const { server, port, calls } = await setupCallback(() => ({ ok: true }));
  t.after(() => server.stop());
  assert.equal((await request(port, { method: 'POST', path: '/spotify-callback?code=a&state=s', body: {} })).status, 404);
  assert.equal((await request(port, { method: 'GET', path: '/spotify-callback/x?code=a&state=s' })).status, 404);
  assert.equal((await request(port, { method: 'GET', path: '/Spotify-Callback?code=a&state=s' })).status, 404);
  assert.equal(calls.length, 0);
});

test('the real spotify module plugs into the callback route', async (t) => {
  let spotifyMod;
  try {
    spotifyMod = require('../src/main/spotify');
  } catch {
    return t.skip('spotify module not written yet');
  }
  const sp = spotifyMod.createSpotify({ getConfig: () => ({ spotifyClientId: '0123456789abcdef0123456789abcdef' }) });
  const { server, port } = await setupCallback((u) => sp.handleCallback(u));
  t.after(() => server.stop());
  // No login is pending, so any state is rejected by the module itself.
  const res = await request(port, { method: 'GET', path: '/spotify-callback?code=a&state=guess' });
  assert.equal(res.status, 400);
  assert.match(res.headers['content-type'], /text\/html/);
});

// ---------- Codex route ----------

const CODEX = '/vortex2-hook/codex';
const codexPerm = {
  session_id: 'cx1', cwd: 'C:\\code\\beta', hook_event_name: 'PermissionRequest', turn_id: 'turn-1',
  transcript_path: 'C:\\x.jsonl', permission_mode: 'default', tool_name: 'Bash',
  tool_input: { command: 'git push origin main' }, tool_use_id: 'call_1'
};

test('health lists the hook routes', async (t) => {
  const { server, port } = await setup();
  t.after(() => server.stop());
  const data = JSON.parse((await request(port, { method: 'GET', path: '/vortex-health' })).body);
  assert.deepEqual(data.routes, ['claude', 'codex']);
});

test('/vortex2-hook/codex: 401 on a bad token, empty 200 for status events tagged codex', async (t) => {
  const { server, port, store } = await setup();
  t.after(() => server.stop());
  const body = { session_id: 'cx1', cwd: 'C:\\code\\beta', hook_event_name: 'UserPromptSubmit', prompt: 'hi', turn_id: 't' };
  assert.equal((await request(port, { path: CODEX, body })).status, 401);
  assert.equal((await request(port, { path: CODEX, body, headers: { 'X-Vortex-Token': 'nope' } })).status, 401);
  assert.equal(store.getState().sessions.length, 0);
  const res = await request(port, { path: CODEX, body, headers: auth });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  const s = store.getState().sessions[0];
  assert.equal(s.agent, 'codex');
  assert.equal(s.status, 'working');
  // A Claude payload cannot claim to be Codex.
  await request(port, { headers: auth, body: { session_id: 'cl1', hook_event_name: 'SessionStart', agent: 'codex' } });
  assert.equal(store.getState().sessions.find((x) => x.id === 'cl1').agent, 'claude');
});

test('a Codex PermissionRequest is held and decide() answers with the exact JSON', async (t) => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const allowRes = request(port, { path: CODEX, headers: auth, body: codexPerm });
  const req = await waitFor(() => store.getState().pending[0]);
  assert.equal(req.agent, 'codex');
  assert.equal(req.input, 'git push origin main');
  assert.equal(server.decide(req.id, 'allow'), true);
  assert.equal((await allowRes).body, '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}');

  const denyRes = request(port, { path: CODEX, headers: auth, body: { ...codexPerm, tool_use_id: 'call_2' } });
  const req2 = await waitFor(() => store.getState().pending[0]);
  assert.equal(server.decide(req2.id, 'deny'), true);
  assert.equal((await denyRes).body,
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied in Vortex"}}}');
});

test('Codex permission waits are capped at 50 s, Claude ones are not', async () => {
  const waits = [];
  const real = createSessionStore();
  const store = {
    handle: (b) => real.handle(b),
    addPending: (b, waitMs) => {
      waits.push([b.agent, waitMs]);
      return real.addPending(b, waitMs);
    },
    resolvePending: (id, o) => real.resolvePending(id, o)
  };
  const server = createHookServer({ store, getConfig: () => ({ token: TOKEN, answerPermissions: true, permissionWaitSeconds: 120 }) });
  const port = await server.start(0);
  try {
    const a = request(port, { path: CODEX, headers: auth, body: codexPerm });
    const b = request(port, { headers: auth, body: permBody });
    await waitFor(() => waits.length === 2);
    assert.deepEqual(waits.sort(), [['claude', 120000], ['codex', 50000]]);
    for (const p of real.getState().pending) server.decide(p.id, 'deny');
    await Promise.all([a, b]);
  } finally {
    await server.stop();
  }
});

test('answerPermissions=false gives Codex an empty 200 at once', async (t) => {
  const { server, port, store } = await setup({ answerPermissions: false, permissionWaitSeconds: 5 });
  t.after(() => server.stop());
  const started = Date.now();
  const res = await request(port, { path: CODEX, headers: auth, body: codexPerm });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.ok(Date.now() - started < 150);
  assert.equal(store.getState().pending.length, 0);
});

test('a Codex permission timeout sends an empty 200 and Codex shows its own prompt', async (t) => {
  const { server, port, store } = await setup({ permissionWaitSeconds: 0.2 });
  t.after(() => server.stop());
  const res = await request(port, { path: CODEX, headers: auth, body: codexPerm });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(store.getState().sessions[0].status, 'waiting');
});

// ---------- limits: /vortex-statusline ----------

async function statuslineSetup() {
  const store = createSessionStore();
  const cfg = { token: TOKEN, answerPermissions: true, permissionWaitSeconds: 0.2 };
  const got = [];
  const events = [];
  const server = createHookServer({
    store, getConfig: () => cfg, onStatusline: (body, raw) => got.push({ body, raw }), onHookEvent: (e) => events.push(e)
  });
  const port = await server.start(0);
  return { server, port, got, events, store };
}

test('/vortex-statusline answers 204 and hands the parsed body (and raw text) to onStatusline', async (t) => {
  const { server, port, got } = await statuslineSetup();
  t.after(() => server.stop());
  const body = { session_id: 's1', context_window: { used_percentage: 41 }, rate_limits: { five_hour: { used_percentage: 64, resets_at: 1795807982 } } };
  const raw = JSON.stringify(body);
  const res = await request(port, { path: '/vortex-statusline', headers: auth, body: raw });
  assert.equal(res.status, 204);
  assert.equal(res.body, '');
  await waitFor(() => got.length === 1);
  assert.deepEqual(got[0].body, body);
  assert.equal(got[0].raw, raw);
});

test('/vortex-statusline: 401 without the token, 413 over 256 KB, bad JSON dropped quietly', async (t) => {
  const { server, port, got, store } = await statuslineSetup();
  t.after(() => server.stop());
  assert.equal((await request(port, { path: '/vortex-statusline', body: { a: 1 } })).status, 401);
  assert.equal((await request(port, { path: '/vortex-statusline', headers: { 'X-Vortex-Token': 'x' }, body: { a: 1 } })).status, 401);
  const big = JSON.stringify({ pad: 'x'.repeat(256 * 1024) });
  assert.equal((await request(port, { path: '/vortex-statusline', headers: auth, body: big })).status, 413);
  assert.equal((await request(port, { path: '/vortex-statusline', headers: auth, body: '{nope' })).status, 204);
  assert.equal((await request(port, { path: '/vortex-statusline', headers: auth, body: '[1,2]' })).status, 204);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(got.length, 0);
  // GET is not a status-line route, and status lines never become sessions.
  assert.equal((await request(port, { method: 'GET', path: '/vortex-statusline', headers: auth })).status, 404);
  assert.equal(store.getState().sessions.length, 0);
});

test('/vortex-statusline: a throwing consumer never reaches the tap', async (t) => {
  const store = createSessionStore();
  const server = createHookServer({ store, getConfig: () => ({ token: TOKEN }), onStatusline: () => { throw new Error('bug'); } });
  const port = await server.start(0);
  t.after(() => server.stop());
  assert.equal((await request(port, { path: '/vortex-statusline', headers: auth, body: { a: 1 } })).status, 204);
  assert.equal((await request(port, { path: '/vortex-statusline', headers: auth, body: { a: 2 } })).status, 204);
});

test('onHookEvent sees every hook event after the store, Codex ones normalized', async (t) => {
  const { server, port, events } = await statuslineSetup();
  t.after(() => server.stop());
  await request(port, { headers: auth, body: { session_id: 'c1', hook_event_name: 'Stop', last_assistant_message: 'ok' } });
  await request(port, { path: CODEX, headers: auth, body: { session_id: 'x1', hook_event_name: 'Interrupt', turn_id: 't' } });
  await request(port, { path: CODEX, headers: auth, body: { session_id: 'x1', hook_event_name: 'SessionEnd' } });
  assert.deepEqual(events.map((e) => [e.agent, e.hook_event_name]), [['claude', 'Stop'], ['codex', 'Stop'], ['codex', 'SessionEnd']]);
});

test('onDecision reports answers given in Vortex, never timeouts', async (t) => {
  const store = createSessionStore();
  const cfg = { token: TOKEN, answerPermissions: true, permissionWaitSeconds: 5 };
  const decisions = [];
  const server = createHookServer({ store, getConfig: () => cfg, onDecision: (agent, behavior) => decisions.push([agent, behavior]) });
  const port = await server.start(0);
  t.after(() => server.stop());
  const first = request(port, { headers: auth, body: permBody });
  const a = await waitFor(() => store.getState().pending[0]);
  server.decide(a.id, 'deny');
  await first;
  const second = request(port, { path: '/vortex2-hook/codex', headers: auth, body: { ...permBody, session_id: 'c1', turn_id: 'x' } });
  const b = await waitFor(() => store.getState().pending[0]);
  server.decide(b.id, 'allow');
  await second;
  assert.deepEqual(decisions, [['claude', 'deny'], ['codex', 'allow']]);
  cfg.permissionWaitSeconds = 0.1;
  await request(port, { headers: auth, body: { ...permBody, session_id: 's2' } });
  assert.equal(decisions.length, 2);
});
