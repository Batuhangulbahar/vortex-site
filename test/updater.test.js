'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const U = require('../src/main/updater.js');
const { createUpdater, parseVersion, compareVersions, parseRelease, isAllowedDownloadUrl, isReleasePageUrl, RELEASE_DOWNLOAD_PREFIX, RELEASES_API, FIRST_CHECK_MS, INTERVAL_MS, STALL_MS } = U;

const SIZE = 2 * 1024 * 1024;

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-upd-'));
}

function release(over = {}, assetOver = {}) {
  return {
    tag_name: 'v0.6.1',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/tag/v0.6.1',
    published_at: '2026-11-13T10:00:00Z',
    assets: [
      { name: 'Vortex-Setup-0.6.1.exe.blockmap', size: 5000, browser_download_url: RELEASE_DOWNLOAD_PREFIX + 'v0.6.1/Vortex-Setup-0.6.1.exe.blockmap' },
      { name: 'Vortex-Setup-0.6.1.exe', size: SIZE, browser_download_url: RELEASE_DOWNLOAD_PREFIX + 'v0.6.1/Vortex-Setup-0.6.1.exe', ...assetOver }
    ],
    ...over
  };
}

function headers(map = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(map)) lower[k.toLowerCase()] = String(v);
  return { get: (k) => (k.toLowerCase() in lower ? lower[k.toLowerCase()] : null) };
}

// A fake streamed body from a list of chunks; `cancelled` records a cancel.
function body(chunks, opts = {}) {
  const state = { cancelled: false, reads: 0 };
  let i = 0;
  const b = {
    state,
    getReader() {
      return {
        read: async () => {
          state.reads++;
          if (state.cancelled) return { done: true };
          if (opts.wait) await opts.wait(i);
          if (state.cancelled) return { done: true };
          if (i >= chunks.length) return { done: true };
          return { done: false, value: chunks[i++] };
        },
        cancel: async () => { state.cancelled = true; }
      };
    },
    cancel: async () => { state.cancelled = true; }
  };
  return b;
}

function jsonRes(obj, hdrs = {}) {
  const buf = Buffer.from(JSON.stringify(obj));
  return { status: 200, headers: headers({ etag: '"abc"', ...hdrs }), body: body([new Uint8Array(buf)]) };
}

function fakeTimers() {
  let t = 0;
  let id = 0;
  const list = new Map();
  const timers = {
    setTimeout(fn, ms) { const k = ++id; list.set(k, { fn, at: t + ms }); return k; },
    clearTimeout(k) { list.delete(k); },
    setInterval(fn, ms) { const k = ++id; list.set(k, { fn, at: t + ms, every: ms }); return k; },
    clearInterval(k) { list.delete(k); }
  };
  return {
    timers,
    now: () => t,
    pending: () => [...list.values()],
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        let key = null;
        for (const [k, v] of list) if (v.at <= end && (!next || v.at < next.at)) { next = v; key = k; }
        if (!next) break;
        t = next.at;
        if (next.every) next.at += next.every; else list.delete(key);
        next.fn();
      }
      t = end;
    }
  };
}

test('parseVersion / compareVersions', () => {
  assert.deepEqual(parseVersion('v0.6.1'), { major: 0, minor: 6, patch: 1, pre: null });
  assert.equal(compareVersions('v0.6.1', '0.6.0'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.7.0-beta.1', '0.7.0'), -1);
  assert.equal(compareVersions('0.6.0', 'v0.6.0'), 0);
  for (const bad of ['latest', '1.2', '', null]) {
    assert.equal(parseVersion(bad), null);
    assert.equal(compareVersions(bad, '0.6.0'), null);
  }
});

test('isAllowedDownloadUrl / isReleasePageUrl', () => {
  assert.equal(isAllowedDownloadUrl('https://github.com/x'), true);
  assert.equal(isAllowedDownloadUrl('https://objects.githubusercontent.com/x'), true);
  assert.equal(isAllowedDownloadUrl('https://release-assets.githubusercontent.com/x'), true);
  for (const bad of ['http://github.com/x', 'https://github.com.evil.com/x', 'https://evil.com/githubusercontent.com',
    'https://user:pw@github.com/x', 'https://github.com:8443/x', 'file:///C:/x', 'nope', null]) {
    assert.equal(isAllowedDownloadUrl(bad), false, String(bad));
  }
  assert.equal(isReleasePageUrl('https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/tag/v0.6.1'), true);
  assert.equal(isReleasePageUrl('https://github.com/someone/else/releases/tag/v0.6.1'), false);
  assert.equal(isReleasePageUrl('http://github.com/batuhangulbahar2011-cpu/vortex-site/releases/'), false);
});

test('parseRelease', () => {
  const r = parseRelease(release());
  assert.equal(r.version, '0.6.1');
  assert.equal(r.asset.name, 'Vortex-Setup-0.6.1.exe');
  assert.equal(r.asset.size, SIZE);
  assert.equal(r.asset.digest, null);
  assert.equal(parseRelease(release({ draft: true })), null);
  assert.equal(parseRelease(release({ prerelease: true })), null);
  assert.equal(parseRelease(release({ tag_name: 'v0.6.2' })), null, 'tag/asset version mismatch');
  assert.equal(parseRelease(release({ tag_name: 'latest' })), null);
  assert.equal(parseRelease(release({}, { name: 'Vortex.exe' })), null);
  assert.equal(parseRelease(release({}, { size: 0 })), null);
  assert.equal(parseRelease(release({}, { size: 1024 * 1024 * 1024 })), null);
  assert.equal(parseRelease(release({}, { browser_download_url: 'https://objects.githubusercontent.com/x/Vortex-Setup-0.6.1.exe' })), null);
  assert.equal(parseRelease(release({}, { browser_download_url: 'https://github.com/evil/repo/releases/download/v0.6.1/Vortex-Setup-0.6.1.exe' })), null);
  assert.equal(parseRelease(release({ html_url: 'https://evil.com/x' })), null);
  const hex = 'a'.repeat(64);
  assert.equal(parseRelease(release({}, { digest: `sha256:${hex}` })).asset.digest, `sha256:${hex}`);
  assert.equal(parseRelease(release({}, { digest: 'md5:abc' })).asset.digest, null);
});

test('check: available once per version, 304 keeps it, persisted across instances', async () => {
  const dir = tmp();
  const calls = [];
  let mode = 'fresh';
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (mode === 'fresh') return jsonRes(release());
    return { status: 304, headers: headers({}) };
  };
  const ft = fakeTimers();
  let notified = 0;
  const up = createUpdater({ currentVersion: '0.6.0', fetch, dir, tmpDir: tmp(), now: ft.now, timers: ft.timers, onAvailable: () => notified++ });
  const s1 = await up.check({ manual: true });
  assert.equal(calls[0].url, RELEASES_API);
  assert.equal(s1.available, true);
  assert.equal(s1.phase, 'available');
  assert.equal(s1.latest.version, '0.6.1');
  assert.equal(notified, 1);
  mode = '304';
  ft.advance(61000);
  const s2 = await up.check({ manual: true });
  assert.equal(calls[1].init.headers['If-None-Match'], '"abc"');
  assert.equal(s2.available, true);
  assert.equal(notified, 1);
  const json = JSON.stringify(s2);
  for (const k of ['"url"', 'etag', '"file"', 'digest']) assert.ok(!json.includes(k), k);

  let notified2 = 0;
  mode = 'fresh';
  const up2 = createUpdater({ currentVersion: '0.6.0', fetch, dir, tmpDir: tmp(), now: () => 10 ** 9, onAvailable: () => notified2++ });
  assert.equal(up2.getState().available, true);
  await up2.check({ manual: true });
  assert.equal(notified2, 0);
});

test('check: same version, 404, 403, offline, oversized bodies, manual throttle', async () => {
  const ft = fakeTimers();
  const mk = (fetch, extra = {}) => createUpdater({ currentVersion: '0.6.1', fetch, dir: null, tmpDir: tmp(), now: ft.now, timers: ft.timers, ...extra });
  assert.equal((await mk(async () => jsonRes(release())).check({ manual: true })).available, false);
  const s404 = await mk(async () => ({ status: 404, headers: headers({}) })).check({ manual: true });
  assert.equal(s404.error, 'no-release');
  assert.equal((await mk(async () => { throw new Error('net'); }).check({ manual: true })).error, 'offline');

  let n = 0;
  const reset = Math.floor((ft.now() + INTERVAL_MS * 2) / 1000);
  const limited = mk(async () => { n++; return { status: 403, headers: headers({ 'x-ratelimit-reset': reset }) }; });
  assert.equal((await limited.check({ manual: true })).error, 'rate-limited');
  limited.start();
  ft.advance(FIRST_CHECK_MS + INTERVAL_MS + 1000);
  await new Promise((r) => setImmediate(r));
  assert.equal(n, 1, 'automatic checks wait for the reset time');
  limited.stop();

  const big = body([]);
  let bigRead = false;
  big.getReader = () => { bigRead = true; return { read: async () => ({ done: true }), cancel: async () => {} }; };
  const s1 = await mk(async () => ({ status: 200, headers: headers({ 'content-length': 600 * 1024 }), body: big })).check({ manual: true });
  assert.equal(s1.error, 'bad-release');
  assert.equal(bigRead, false);

  const chunk = new Uint8Array(64 * 1024);
  const endless = body(Array.from({ length: 100 }, () => chunk));
  const s2 = await mk(async () => ({ status: 200, headers: headers({}), body: endless })).check({ manual: true });
  assert.equal(s2.error, 'bad-release');
  assert.equal(endless.state.cancelled, true);
  assert.ok(endless.state.reads <= 10, 'cancelled just past 512 KB, not drained');

  let m = 0;
  const throttled = mk(async () => { m++; return jsonRes(release()); });
  await throttled.check({ manual: true });
  await throttled.check({ manual: true });
  assert.equal(m, 1);
});

test('scheduling: start arms 30 s then 6 h; disabled skips ticks and wake but not manual', async () => {
  const ft = fakeTimers();
  let n = 0;
  let enabled = true;
  const up = createUpdater({ currentVersion: '0.6.0', fetch: async () => { n++; return jsonRes(release()); }, dir: null, tmpDir: tmp(), now: ft.now, timers: ft.timers, isEnabled: () => enabled });
  up.start();
  ft.advance(FIRST_CHECK_MS - 1);
  assert.equal(n, 0);
  ft.advance(1);
  await new Promise((r) => setImmediate(r));
  assert.equal(n, 1);
  up.wake();
  assert.equal(n, 1, 'wake within 6 h does nothing');
  ft.advance(INTERVAL_MS - FIRST_CHECK_MS);
  await new Promise((r) => setImmediate(r));
  assert.equal(n, 2);
  enabled = false;
  ft.advance(INTERVAL_MS * 2);
  up.wake();
  await new Promise((r) => setImmediate(r));
  assert.equal(n, 2);
  await up.check({ manual: true });
  assert.equal(n, 3);
  enabled = true;
  ft.advance(INTERVAL_MS - 1000);
  up.wake();
  await new Promise((r) => setImmediate(r));
  assert.equal(n, 3, 'wake only after 6 h');
  up.stop();
  assert.equal(ft.pending().length, 0);
});

function payload() {
  const buf = crypto.randomBytes(SIZE);
  return { buf, digest: `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}` };
}

function chunksOf(buf, n = 4) {
  const out = [];
  const step = Math.ceil(buf.length / n);
  for (let i = 0; i < buf.length; i += step) out.push(new Uint8Array(buf.subarray(i, i + step)));
  return out;
}

async function readyUpdater({ assetOver = {}, download, packaged = true, timers } = {}) {
  const tmpDir = tmp();
  const ft = timers || fakeTimers();
  const fetch = async (url, init) => {
    if (url === RELEASES_API) return jsonRes(release({}, assetOver));
    return download(url, init);
  };
  const up = createUpdater({ currentVersion: '0.6.0', fetch, dir: null, tmpDir, packaged, now: ft.now, timers: ft.timers });
  await up.check({ manual: true });
  return { up, tmpDir, ft };
}

test('download: refused unpackaged; exact bytes with matching digest → ready', async () => {
  const { buf, digest } = payload();
  const unpackaged = await readyUpdater({ packaged: false, download: async () => { throw new Error('no'); } });
  assert.deepEqual(await unpackaged.up.download(), { error: 'invalid' });

  const { up, tmpDir } = await readyUpdater({
    assetOver: { digest },
    download: async (url) => {
      if (url.startsWith(RELEASE_DOWNLOAD_PREFIX)) return { status: 302, headers: headers({ location: 'https://objects.githubusercontent.com/blob' }) };
      return { status: 200, headers: headers({ 'content-length': SIZE }), body: body(chunksOf(buf)) };
    }
  });
  assert.deepEqual(await up.download(), { ok: true });
  assert.equal(up.getState().phase, 'ready');
  const files = fs.readdirSync(tmpDir);
  assert.deepEqual(files, ['Vortex-Setup-0.6.1.exe']);
  const plan = up.installable();
  assert.equal(plan.size, SIZE);
  assert.ok(!JSON.stringify(up.getState()).includes(tmpDir.replace(/\\/g, '\\\\')));
  fs.truncateSync(plan.file, 10);
  assert.equal(up.installable(), null);
  assert.equal(up.getState().phase, 'available');
});

test('download: short, long, wrong digest → verify; nothing left', async () => {
  const { buf, digest } = payload();
  const cases = [
    { data: buf.subarray(0, SIZE - 1), d: null },
    { data: Buffer.concat([buf, Buffer.from([1])]), d: null },
    { data: buf, d: `sha256:${'0'.repeat(64)}` }
  ];
  for (const c of cases) {
    const { up, tmpDir } = await readyUpdater({
      assetOver: c.d ? { digest: c.d } : { digest },
      download: async () => ({ status: 200, headers: headers({}), body: body(chunksOf(c.data)) })
    });
    assert.deepEqual(await up.download(), { error: 'verify' });
    assert.deepEqual(fs.readdirSync(tmpDir), []);
    assert.equal(up.getState().error, 'verify');
  }
});

test('download: bad redirect and too many hops → download, no body read', async () => {
  const { up, tmpDir } = await readyUpdater({ download: async () => ({ status: 302, headers: headers({ location: 'https://example.com/' }) }) });
  assert.deepEqual(await up.download(), { error: 'download' });
  assert.deepEqual(fs.readdirSync(tmpDir), []);
  let hops = 0;
  const many = await readyUpdater({ download: async () => { hops++; return { status: 302, headers: headers({ location: `https://github.com/hop${hops}` }) }; } });
  assert.deepEqual(await many.up.download(), { error: 'download' });
  assert.equal(hops, 6);
});

test('download: a stalled body → download; a slow body with no total limit completes; stop() aborts quietly', async () => {
  const { buf } = payload();
  // Stalled: the second read never resolves until the fake stall timer fires.
  const stallFt = fakeTimers();
  let release1;
  const stalled = await readyUpdater({
    timers: stallFt,
    download: async () => ({
      status: 200, headers: headers({}),
      body: body(chunksOf(buf), { wait: (i) => (i === 1 ? new Promise((r) => { release1 = r; }) : null) })
    })
  });
  const p = stalled.up.download();
  await new Promise((r) => setImmediate(r));
  stallFt.advance(STALL_MS);
  release1();
  assert.deepEqual(await p, { error: 'download' });
  assert.deepEqual(fs.readdirSync(stalled.tmpDir), []);

  // Slow: a chunk every 20 s, 80 s in total (longer than the 15 s API timeout).
  const slowFt = fakeTimers();
  const slow = await readyUpdater({
    timers: slowFt,
    download: async () => ({ status: 200, headers: headers({}), body: body(chunksOf(buf), { wait: async () => { slowFt.advance(20000); } }) })
  });
  assert.deepEqual(await slow.up.download(), { ok: true });

  // stop() during a download.
  let releaseStop;
  const st = await readyUpdater({
    download: async () => ({ status: 200, headers: headers({}), body: body(chunksOf(buf), { wait: (i) => (i === 1 ? new Promise((r) => { releaseStop = r; }) : null) }) })
  });
  const p2 = st.up.download();
  await new Promise((r) => setImmediate(r));
  st.up.stop();
  releaseStop();
  await p2;
  assert.deepEqual(fs.readdirSync(st.tmpDir), []);
  assert.equal(st.up.getState().error, null);
});

test('start(): removes stale files, survives EBUSY/EPERM, still arms timers', () => {
  const tmpDir = tmp();
  for (const n of ['a.part', 'Vortex-Setup-0.6.0.exe', 'Vortex-Setup-0.5.0.exe', 'keep.txt']) fs.writeFileSync(path.join(tmpDir, n), 'x');
  const ft = fakeTimers();
  const realFs = { ...fs, unlinkSync: (f) => {
    if (f.endsWith('Vortex-Setup-0.5.0.exe')) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    if (f.endsWith('a.part')) { const e = new Error('perm'); e.code = 'EPERM'; throw e; }
    return fs.unlinkSync(f);
  } };
  const up = createUpdater({ currentVersion: '0.6.0', fetch: async () => { throw new Error('x'); }, dir: null, tmpDir, fs: realFs, now: ft.now, timers: ft.timers });
  up.start();
  assert.deepEqual(fs.readdirSync(tmpDir).sort(), ['Vortex-Setup-0.5.0.exe', 'a.part', 'keep.txt']);
  assert.equal(ft.pending().length, 2);
  up.stop();
});

test('updater.js source: one API timeout, a stall timer, no console', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'updater.js'), 'utf8');
  assert.equal(src.split('AbortSignal.timeout(').length - 1, 1);
  assert.ok(src.includes('STALL_MS'));
  assert.ok(!src.includes('console.'));
});
