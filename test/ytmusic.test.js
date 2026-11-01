'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createYtMusic, parseSearch, parseDuration, SONGS_FILTER } = require('../src/main/ytmusic');

const ID1 = 'aaaaaaaaaa1';
const ID2 = 'bbbbbbbbbb2';
const NEW = 'cccccccccc3';

function row(videoId, title, sub) {
  return {
    musicResponsiveListItemRenderer: {
      playlistItemData: { videoId },
      flexColumns: [
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: sub.split('|').map((text) => ({ text })) } } }
      ],
      thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
        { url: 'https://i.ytimg.com/small.jpg', width: 60 },
        { url: 'https://i.ytimg.com/mid.jpg', width: 120 },
        { url: 'https://i.ytimg.com/big.jpg', width: 544 }
      ] } } }
    }
  };
}

function searchResponse(rows) {
  return {
    contents: { tabbedSearchResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: {
      contents: [{ musicShelfRenderer: { contents: rows } }]
    } } } }] } }
  };
}

function queueItem(videoId, selected = false, wrapped = false) {
  const r = { playlistPanelVideoRenderer: { videoId, selected } };
  return wrapped ? { playlistPanelVideoWrapperRenderer: { primaryRenderer: r } } : r;
}

// A small fake of Pear's API Server plugin.
function fakePear({ allow = true, queue = [], selected = -1, insertDelayMs = 0 } = {}) {
  const state = { authCalls: 0, tokens: new Set(), log: [], queue: queue.slice(), selected, allow, hang: false, seenAuthHeaders: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (status, data) => {
        const text = data === undefined ? '' : JSON.stringify(data);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(text);
      };
      state.log.push(`${req.method} ${req.url}`);
      if (state.hang) return; // never answers
      const m = /^\/auth\/([^/]+)$/.exec(req.url);
      if (req.method === 'POST' && m) {
        state.authCalls += 1;
        state.authId = decodeURIComponent(m[1]);
        if (!state.allow) return send(403, { error: 'denied' });
        const token = 'tok-' + state.authCalls;
        state.tokens.add(token);
        return send(200, { accessToken: token });
      }
      if (!req.url.startsWith('/api/v1/')) return send(404, {});
      const auth = (req.headers.authorization || '').replace(/^Bearer /, '');
      state.seenAuthHeaders.push(auth);
      if (!state.tokens.has(auth)) return send(401, { error: 'unauthorized' });
      const route = req.url.slice('/api/v1'.length);
      const json = body ? JSON.parse(body) : null;
      if (req.method === 'GET' && route === '/queue') {
        return send(200, { items: state.queue.map((id, i) => queueItem(id, i === state.selected, i % 2 === 1)) });
      }
      if (req.method === 'POST' && route === '/queue') {
        state.lastInsert = json;
        const at = state.selected >= 0 ? state.selected + 1 : state.queue.length;
        setTimeout(() => state.queue.splice(at, 0, json.videoId), insertDelayMs).unref();
        return send(204);
      }
      if (req.method === 'PATCH' && route === '/queue') {
        state.selected = json.index;
        return send(204);
      }
      if (req.method === 'POST' && route === '/search') {
        state.lastSearch = json;
        return send(200, searchResponse([
          row(ID1, 'Şımarık', 'Şarkı| • |Tarkan| • |Ölürüm Sana| • |3:54'),
          row(ID2, 'Kuzu Kuzu', 'Tarkan| • |Karma| • |4:21'),
          row('bad', 'Broken id', 'X')
        ]));
      }
      if (req.method === 'POST' && (route === '/like' || route === '/play')) return send(204);
      return send(404, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function memoryConfig(initial = {}) {
  const data = { ...initial };
  return { data, getConfig: () => ({ ...data }), setConfig: (p) => Object.assign(data, p) };
}

const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('enc:' + s),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return s.slice(4); }
};

async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const fastSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));

test('parseSearch reads song rows, skips bad ids, parses durations', () => {
  const items = parseSearch(searchResponse([
    row(ID1, 'Şımarık', 'Şarkı| • |Tarkan| • |Ölürüm Sana| • |3:54'),
    row('short', 'X', 'Y'),
    row(ID2, 'Kuzu Kuzu', 'Tarkan| • |Karma| • |1:04:21')
  ]));
  assert.deepEqual(items, [
    { videoId: ID1, title: 'Şımarık', artist: 'Tarkan', duration: 234, thumbnail: 'https://i.ytimg.com/mid.jpg' },
    { videoId: ID2, title: 'Kuzu Kuzu', artist: 'Tarkan', duration: 3861, thumbnail: 'https://i.ytimg.com/mid.jpg' }
  ]);
  assert.equal(parseDuration('nope'), null);
  const many = searchResponse(Array.from({ length: 15 }, (_, i) => row(`vid${String(i).padStart(8, '0')}`, `t${i}`, 'a| • |1:00')));
  assert.equal(parseSearch(many).length, 10);
});

test('connect authorizes once with a stable vortex client id and stores the token encrypted', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const cfg = memoryConfig();
  const changes = [];
  const ytm = createYtMusic({ ...cfg, safeStorage: fakeSafe, baseUrl: pear.url, onChange: (s) => changes.push(s.status) });
  assert.deepEqual(ytm.getStatus(), { status: 'unknown' });
  const r = await ytm.connect();
  assert.deepEqual(r, { ok: true, status: 'connected' });
  assert.match(cfg.data.ytmusicClientId, /^vortex-[0-9a-f]{16}$/);
  assert.equal(pear.state.authId, cfg.data.ytmusicClientId);
  assert.equal(cfg.data.ytmusicToken, 'safe:' + Buffer.from('enc:tok-1').toString('base64'));
  assert.ok(!JSON.stringify(cfg.data).includes('"tok-1"'), 'token must not be stored in plain text');
  assert.deepEqual(changes, ['connected']);

  // a new instance reuses the saved client id and token without asking again
  const again = createYtMusic({ ...cfg, safeStorage: fakeSafe, baseUrl: pear.url });
  assert.deepEqual(await again.status(), { status: 'connected' });
  assert.equal(pear.state.authCalls, 1);
});

test('without safeStorage the token stays in memory only', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const cfg = memoryConfig();
  const ytm = createYtMusic({ ...cfg, safeStorage: null, baseUrl: pear.url });
  assert.equal((await ytm.connect()).ok, true);
  assert.equal(cfg.data.ytmusicToken, null);
  assert.equal((await ytm.search('tarkan')).items.length, 2);
});

test('status is read-only: it never asks for authorization', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url });
  assert.deepEqual(await ytm.status(), { status: 'unauthorized' });
  assert.equal(pear.state.authCalls, 0);
});

test('denied authorization maps to unauthorized and is not asked again for a while', async (t) => {
  const pear = await fakePear({ allow: false });
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url });
  assert.deepEqual(await ytm.connect(), { error: 'unauthorized' });
  assert.deepEqual(await ytm.search('x'), { error: 'unauthorized' });
  assert.equal(pear.state.authCalls, 1, 'no second dialog right after a denial');
  pear.state.allow = true;
  assert.equal((await ytm.connect()).ok, true, 'an explicit connect asks again');
});

test('search sends the songs filter and returns the top songs', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url });
  await ytm.connect();
  const r = await ytm.search('  tarkan  ');
  assert.deepEqual(pear.state.lastSearch, { query: 'tarkan', params: SONGS_FILTER });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].title, 'Şımarık');
  assert.deepEqual(await ytm.search('   '), { items: [] });
});

test('an expired token is replaced once on 401', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const cfg = memoryConfig();
  const ytm = createYtMusic({ ...cfg, safeStorage: fakeSafe, baseUrl: pear.url });
  await ytm.connect();
  pear.state.tokens.clear(); // Pear forgot the token
  const r = await ytm.search('x');
  assert.equal(r.items.length, 2);
  assert.equal(pear.state.authCalls, 2);
});

test('play inserts after the current song and jumps to it', async (t) => {
  const pear = await fakePear({ queue: [ID1, ID2], selected: 0, insertDelayMs: 200 });
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, sleep: fastSleep });
  await ytm.connect();
  const r = await ytm.play(NEW);
  assert.deepEqual(r, { ok: true, index: 1 });
  assert.deepEqual(pear.state.lastInsert, { videoId: NEW, insertPosition: 'INSERT_AFTER_CURRENT_VIDEO' });
  assert.deepEqual(pear.state.queue, [ID1, NEW, ID2]);
  assert.equal(pear.state.selected, 1);
  assert.ok(pear.state.log.includes('POST /api/v1/play'));
});

test('play works with an empty queue', async (t) => {
  const pear = await fakePear({ queue: [], selected: -1 });
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, sleep: fastSleep });
  await ytm.connect();
  assert.deepEqual(await ytm.play(NEW), { ok: true, index: 0 });
  assert.deepEqual(pear.state.queue, [NEW]);
  assert.equal(pear.state.selected, 0);
});

test('play validates the video id and fails when the song never shows up', async (t) => {
  const pear = await fakePear({ queue: [ID1], selected: 0, insertDelayMs: 10_000 });
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, sleep: fastSleep, queueWaitMs: 300 });
  await ytm.connect();
  assert.deepEqual(await ytm.play('../../etc'), { error: 'failed' });
  assert.deepEqual(await ytm.play(NEW), { error: 'failed' });
});

test('like posts to /like', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url });
  await ytm.connect();
  assert.deepEqual(await ytm.like(), { ok: true });
  assert.ok(pear.state.log.includes('POST /api/v1/like'));
});

test('closed port maps to not-running', async () => {
  const port = await freePort();
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: `http://127.0.0.1:${port}` });
  assert.deepEqual(await ytm.search('x'), { error: 'not-running' });
  assert.deepEqual(await ytm.status(), { status: 'not-running' });
});

test('timeouts map to failed (status unknown)', async (t) => {
  const pear = await fakePear();
  t.after(() => { pear.server.closeAllConnections(); pear.server.close(); });
  pear.state.hang = true;
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, timeoutMs: 150, authTimeoutMs: 150 });
  const started = Date.now();
  assert.deepEqual(await ytm.search('x'), { error: 'failed' });
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(await ytm.status(), { status: 'unknown' });
});

test('reads host/port from the app config and reports api-disabled', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-ytm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const port = Number(new URL(pear.url).port);

  fs.writeFileSync(file, JSON.stringify({ plugins: { 'api-server': { enabled: true, hostname: '0.0.0.0', port, authStrategy: 'AUTH_AT_FIRST' } } }));
  const ytm = createYtMusic({ ...memoryConfig(), appConfigPath: file });
  assert.equal((await ytm.connect()).ok, true, 'uses the port from the app config');

  const closed = await freePort();
  fs.writeFileSync(file, JSON.stringify({ plugins: { 'api-server': { enabled: false, hostname: '127.0.0.1', port: closed } } }));
  const off = createYtMusic({ ...memoryConfig(), appConfigPath: file });
  assert.deepEqual(await off.status(), { status: 'api-disabled' });
  assert.deepEqual(await off.search('x'), { error: 'api-disabled' });

  // a non-local hostname is never used: the token must not leave this PC
  let asked = null;
  fs.writeFileSync(file, JSON.stringify({ plugins: { 'api-server': { enabled: true, hostname: 'evil.example', port: closed } } }));
  const safe = createYtMusic({ ...memoryConfig(), appConfigPath: file, fetchImpl: async (url) => { asked = url; throw new TypeError('fetch failed'); } });
  await safe.status();
  assert.equal(asked, `http://127.0.0.1:${closed}/api/v1/queue`);
});

test('errors never include the token', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url });
  await ytm.connect();
  pear.state.hang = true;
  const r = await createYtMusic({ ...memoryConfig(), baseUrl: pear.url, timeoutMs: 100, authTimeoutMs: 100 }).search('x');
  assert.ok(!JSON.stringify(r).includes('tok-'));
  pear.server.closeAllConnections();
});

test('search, play and like without a token fail fast and never open the allow dialog', async (t) => {
  const pear = await fakePear();
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, sleep: fastSleep });
  const started = Date.now();
  assert.deepEqual(await ytm.search('x'), { error: 'unauthorized' });
  assert.deepEqual(await ytm.play(NEW), { error: 'unauthorized' });
  assert.deepEqual(await ytm.like(), { error: 'unauthorized' });
  assert.ok(Date.now() - started < 2000);
  assert.equal(pear.state.authCalls, 0, 'only connect() may ask Pear for access');
  assert.equal(pear.state.lastSearch, undefined);
  assert.deepEqual(ytm.getStatus(), { status: 'unauthorized' });
  assert.equal((await ytm.connect()).ok, true);
  assert.equal((await ytm.search('x')).items.length, 2);
});

test('re-authorizing an expired token uses the short limit, not the 60 s dialog wait', async (t) => {
  const pear = await fakePear();
  t.after(() => { pear.server.closeAllConnections(); pear.server.close(); });
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, timeoutMs: 150, authTimeoutMs: 60000 });
  await ytm.connect();
  pear.state.tokens.clear();
  const server = pear.server;
  // Pear now waits for the user on /auth (its dialog): the search gives up after the normal limit.
  const original = server.listeners('request')[0];
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/auth/')) return; // never answers
    original(req, res);
  });
  const started = Date.now();
  assert.deepEqual(await ytm.search('x'), { error: 'unauthorized' });
  assert.ok(Date.now() - started < 2000);
});

test('a double play request for the same song inserts it only once', async (t) => {
  const pear = await fakePear({ queue: [ID1, ID2], selected: 0, insertDelayMs: 50 });
  t.after(() => pear.server.close());
  const ytm = createYtMusic({ ...memoryConfig(), baseUrl: pear.url, sleep: fastSleep });
  await ytm.connect();
  const [a, b] = await Promise.all([ytm.play(NEW), ytm.play(NEW)]);
  assert.deepEqual(a, { ok: true, index: 1 });
  assert.deepEqual(b, a);
  assert.deepEqual(pear.state.queue, [ID1, NEW, ID2]);
  assert.equal(pear.state.log.filter((l) => l === 'POST /api/v1/queue').length, 1);
});
