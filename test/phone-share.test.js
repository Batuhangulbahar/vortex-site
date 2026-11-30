'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const {
  createPhoneServer, lanAddresses, sanitizeName, uniqueName, qrModules, contentDisposition,
  IDLE_MS, MAX_FILE_BYTES, MAX_FILES, SHELL_EXEC_EXT
} = require('../src/main/phone-share.js');

const HOST = '127.0.0.1';

function tmpDir(tag = 'phone') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `vortex-${tag}-test-`));
}

function touch(dir, name, content = 'x') {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

// Manual timers: callbacks fire only when the test says so.
function fakeTimers() {
  const list = [];
  let seq = 0;
  return {
    setTimeout(fn, ms) {
      const id = { id: ++seq, fn, ms, unref() {} };
      list.push(id);
      return id;
    },
    clearTimeout(id) {
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1);
    },
    pending: () => list.slice(),
    fire() {
      const t = list.shift();
      if (t) t.fn();
      return t;
    }
  };
}

function request(url, { method = 'GET', headers = {}, body = null, hostHeader } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts = { method, host: u.hostname, port: u.port, path: u.pathname + u.search, headers: Object.assign({}, headers) };
    if (hostHeader !== undefined) opts.headers.Host = hostHeader;
    if (body !== null && !('content-length' in opts.headers) && !('Transfer-Encoding' in opts.headers)) opts.headers['content-length'] = String(Buffer.byteLength(body));
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

const BOUNDARY = 'VortexTestBoundary9f3a';

function multipart(files, { boundary = BOUNDARY } = {}) {
  const parts = [];
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="${f.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    parts.push(Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

const MP_HEADERS = { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` };

// A server over a real drawer-like list and a temp downloads folder.
function makeServer(t, extra = {}) {
  const files = [];
  const downloads = path.join(tmpDir('dl'), 'Vortex');
  const events = { uploads: [], progress: [], stops: [] };
  let clock = 1_000_000;
  const timers = fakeTimers();
  const server = createPhoneServer(Object.assign({
    getFiles: () => files.slice(),
    downloadsDir: downloads,
    onUpload: (f) => events.uploads.push(f),
    onProgress: (p) => events.progress.push(p),
    onStop: (r) => events.stops.push(r),
    now: () => clock,
    timers,
    hostname: 'TEST-PC'
  }, extra));
  // A failing assertion must not leave the server listening (the runner would never exit).
  if (t) t.after(() => server.stop('test'));
  return {
    server, files, downloads, events, timers,
    get clock() {
      return clock;
    },
    set clock(v) {
      clock = v;
    },
    addFile(file, kind = 'file') {
      const id = (files.length + 1).toString(16).padStart(12, 'a');
      const st = kind === 'file' ? fs.statSync(file) : null;
      const item = { id, path: file, name: path.basename(file), size: st ? st.size : null, kind, addedAt: 1, missing: false };
      files.unshift(item);
      return item;
    }
  };
}

test('lanAddresses keeps non-internal IPv4 addresses, drops link-local and IPv6, stable order', () => {
  const ifaces = {
    'Wi-Fi': [
      { address: 'fe80::1', family: 'IPv6', internal: false },
      { address: '192.168.1.24', family: 'IPv4', internal: false }
    ],
    'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    'Ethernet': [{ address: '10.0.0.5', family: 4, internal: false }, { address: '10.0.0.4', family: 'IPv4', internal: false }],
    'vEthernet (Default Switch)': [{ address: '169.254.12.7', family: 'IPv4', internal: false }],
    broken: 'nope'
  };
  assert.deepEqual(lanAddresses(ifaces), [
    { name: 'Ethernet', address: '10.0.0.4' },
    { name: 'Ethernet', address: '10.0.0.5' },
    { name: 'Wi-Fi', address: '192.168.1.24' }
  ]);
  assert.deepEqual(lanAddresses(null), []);
  assert.deepEqual(lanAddresses({}), []);
  assert.ok(Array.isArray(lanAddresses()), 'the real interfaces work too');
});

test('sanitizeName: path parts, controls, bidi, forbidden chars, reserved names, shortcuts, length, empty', () => {
  assert.equal(sanitizeName('C:\\Users\\x\\photo.jpg'), 'photo.jpg');
  assert.equal(sanitizeName('/tmp/../etc/passwd'), 'passwd');
  assert.equal(sanitizeName('..\\..\\evil.txt'), 'evil.txt');
  assert.equal(sanitizeName('inv\u0000oice\u001f.pdf'), 'invoice.pdf');
  assert.equal(sanitizeName('invoice.pdf\u202eexe.lnk'), 'invoice.pdfexe.lnk.txt', 'U+202E removed, .lnk neutralised');
  assert.equal(sanitizeName('a\u200bb\ufeffc.txt'), 'abc.txt');
  assert.equal(sanitizeName('what<is>this:"a|b?c*.txt'), 'whatisthisabc.txt');
  assert.equal(sanitizeName('  spaced   out  .txt'), 'spaced out .txt');
  assert.equal(sanitizeName('...dots...'), 'dots');
  assert.equal(sanitizeName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeName('con'), '_con');
  assert.equal(sanitizeName('LPT9.pdf'), '_LPT9.pdf');
  assert.equal(sanitizeName('console.log'), 'console.log', 'only exact reserved stems');
  assert.equal(sanitizeName('run.lnk'), 'run.lnk.txt');
  assert.equal(sanitizeName('run.LNK'), 'run.LNK.txt');
  assert.equal(sanitizeName('run.lnk.'), 'run.lnk.txt', 'trailing dot stripped first');
  for (const ext of SHELL_EXEC_EXT) assert.ok(sanitizeName('x.' + ext).endsWith('.txt'), ext);
  assert.equal(sanitizeName('safe.exe'), 'safe.exe', 'exe is not in the shell list');
  const long = 'a'.repeat(200) + '.jpeg';
  const cut = sanitizeName(long);
  assert.ok(cut.length <= 120);
  assert.ok(cut.endsWith('.jpeg'));
  assert.equal(sanitizeName(''), 'dosya');
  assert.equal(sanitizeName('   '), 'dosya');
  assert.equal(sanitizeName(null), 'dosya');
  assert.equal(sanitizeName('\u202e\u200b'), 'dosya');
  assert.equal(sanitizeName('çay ☕.txt'), 'çay ☕.txt', 'unicode letters stay');
  assert.equal(sanitizeName('e\u0301.txt'), '\u00e9.txt', 'NFC');
});

test('uniqueName counts up until a free candidate', () => {
  const taken = new Set(['/d/photo.jpg', '/d/photo (2).jpg']);
  const exists = (p) => taken.has(p.replace(/\\/g, '/'));
  assert.equal(uniqueName('/d', 'photo.jpg', exists), 'photo (3).jpg');
  assert.equal(uniqueName('/d', 'fresh.png', exists), 'fresh.png');
  assert.equal(uniqueName('/d', 'noext', (p) => p.endsWith('noext')), 'noext (2)');
  assert.equal(uniqueName('/d', '.hidden', () => false), '.hidden');
});

test('contentDisposition keeps CR, LF, quotes and semicolons out of the ASCII part', () => {
  const cd = contentDisposition('a"b;c\r\n.txt');
  assert.ok(cd.startsWith('attachment; filename="a_b_c__.txt"; filename*=UTF-8\'\''));
  assert.ok(!/[\r\n]/.test(cd));
  assert.ok(cd.endsWith(encodeURIComponent('a"b;c\r\n.txt')));
  assert.equal(contentDisposition('çay.txt'), "attachment; filename=\"_ay.txt\"; filename*=UTF-8''%C3%A7ay.txt");
});

test('qrModules returns a square module matrix for the share URL', () => {
  const q = qrModules('http://192.168.1.24:51234/s/0123456789abcdef0123456789abcdef/');
  assert.ok(q.size >= 21 && q.size % 4 === 1);
  assert.equal(q.rows.length, q.size);
  assert.ok(q.rows.every((r) => r.length === q.size && /^[01]+$/.test(r)));
  assert.equal(q.rows[0].slice(0, 7), '1111111', 'finder pattern');
});

test('constants', () => {
  assert.equal(IDLE_MS, 600000);
  assert.equal(MAX_FILE_BYTES, 200 * 1024 * 1024);
  assert.equal(MAX_FILES, 10);
});

test('start returns a 32-hex token and URL; wrong token → 404 empty; right token → the page', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  assert.match(info.token, /^[0-9a-f]{32}$/);
  assert.equal(info.host, HOST);
  assert.ok(Number.isInteger(info.port) && info.port > 0);
  assert.equal(info.url, `http://${HOST}:${info.port}/s/${info.token}/`);
  assert.equal(info.expiresAt, ctx.clock + IDLE_MS);
  assert.equal(ctx.server.running, true);
  const state = ctx.server.getState();
  assert.equal(state.running, true);
  assert.equal(state.url, info.url);
  assert.equal(state.requests, 0);
  assert.equal(state.upload, null);

  const wrong = await request(`http://${HOST}:${info.port}/s/${'0'.repeat(32)}/`);
  assert.equal(wrong.status, 404);
  assert.equal(wrong.body.length, 0);
  assert.equal(ctx.server.getState().requests, 0, 'a refused request does not count');
  for (const p of ['/', '/s/', '/s', `/s/${info.token}`, `/s/${info.token}/x`, `/s/${info.token}/f/`, '/vortex-health']) {
    const r = await request(`http://${HOST}:${info.port}${p}`);
    assert.equal(r.status, 404, p);
    assert.equal(r.body.length, 0, p);
  }

  const page = await request(info.url);
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html; charset=utf-8$/);
  assert.ok(page.headers['content-security-policy'].includes("default-src 'none'"));
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  assert.ok(!Object.keys(page.headers).some((h) => h.startsWith('access-control-')));
  assert.ok(page.body.toString().includes('<title>Vortex · TEST-PC</title>'));
  assert.ok(page.body.toString().includes('Files on the PC'));
  // Three of the 404 paths above carried the right token, so they counted; the page is the fourth.
  assert.equal(ctx.server.getState().requests, 4);

  const trPage = await request(info.url, { headers: { 'accept-language': 'tr-TR,tr;q=0.9' } });
  assert.ok(trPage.body.toString().includes('Bilgisayardaki dosyalar'));
  assert.ok(trPage.body.toString().includes('<html lang="tr">'));

  const head = await request(info.url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-length'], page.headers['content-length']);

  const post = await request(info.url, { method: 'POST', body: 'x' });
  assert.equal(post.status, 404, 'the page only answers GET/HEAD');
  await ctx.server.stop('user');
  assert.deepEqual(ctx.events.stops, ['user']);
});

test('a wrong Host header → 404 empty (DNS rebinding)', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  const r = await request(info.url, { hostHeader: `evil.example:${info.port}` });
  assert.equal(r.status, 404);
  assert.equal(r.body.length, 0);
  const r2 = await request(info.url, { hostHeader: 'localhost:' + info.port });
  assert.equal(r2.status, 404);
  const ok = await request(info.url, { hostHeader: `${HOST}:${info.port}` });
  assert.equal(ok.status, 200);
  await ctx.server.stop();
});

test('download streams a referenced file with attachment and UTF-8 names; dir, missing, unknown and traversal ids → 404', async (t) => {
  const ctx = makeServer(t);
  const dir = tmpDir('files');
  const a = touch(dir, 'çay raporu.pdf', 'PDF-BYTES-'.repeat(1000));
  const sub = path.join(dir, 'folder');
  fs.mkdirSync(sub);
  const gone = touch(dir, 'gone.txt', 'bye');
  const itemA = ctx.addFile(a);
  const itemDir = ctx.addFile(sub, 'dir');
  const itemGone = ctx.addFile(gone);
  fs.unlinkSync(gone);
  const info = await ctx.server.start({ host: HOST });

  const r = await request(info.url + 'f/' + itemA.id);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/octet-stream');
  assert.equal(r.headers['content-length'], String(10 * 1000));
  assert.equal(r.headers['accept-ranges'], 'none');
  assert.equal(r.headers['content-disposition'], "attachment; filename=\"_ay raporu.pdf\"; filename*=UTF-8''%C3%A7ay%20raporu.pdf");
  assert.equal(r.body.toString(), 'PDF-BYTES-'.repeat(1000));
  assert.equal(r.headers['x-content-type-options'], 'nosniff');

  const head = await request(info.url + 'f/' + itemA.id, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(10 * 1000));
  assert.equal(head.body.length, 0);

  for (const id of [itemDir.id, itemGone.id, 'ffffffffffff', '../../etc/passwd', '..%2F..%2Fx', 'ABCDEF', '<script>', '']) {
    const bad = await request(info.url + 'f/' + id);
    assert.equal(bad.status, 404, id);
    assert.equal(bad.body.length, 0, id);
  }
  const deep = await request(info.url + 'f/' + itemA.id + '/more');
  assert.equal(deep.status, 404);
  await ctx.server.stop();
});

test('download uses the live size and type, not the drawer snapshot', async (t) => {
  const ctx = makeServer(t);
  const dir = tmpDir('files');
  const grow = touch(dir, 'grow.log', 'small');
  const swap = touch(dir, 'swap.txt', 'file now');
  const empty = touch(dir, 'empty.bin', '');
  const itemGrow = ctx.addFile(grow);
  const itemSwap = ctx.addFile(swap);
  const itemEmpty = ctx.addFile(empty);
  const info = await ctx.server.start({ host: HOST });

  fs.writeFileSync(grow, 'much much larger than before');
  const r = await request(info.url + 'f/' + itemGrow.id);
  assert.equal(itemGrow.size, 5, 'the snapshot is stale');
  assert.equal(r.headers['content-length'], String('much much larger than before'.length));
  assert.equal(r.body.toString(), 'much much larger than before');

  fs.unlinkSync(swap);
  fs.mkdirSync(swap);
  const d = await request(info.url + 'f/' + itemSwap.id);
  assert.equal(d.status, 404, 'a path that became a directory');
  assert.equal(d.body.length, 0);

  const e = await request(info.url + 'f/' + itemEmpty.id);
  assert.equal(e.status, 200);
  assert.equal(e.headers['content-length'], '0');
  assert.equal(e.body.length, 0);
  await ctx.server.stop();
});

test('a tricky drawer name yields a safe Content-Disposition header', async (t) => {
  const ctx = makeServer(t);
  const dir = tmpDir('files');
  const f = touch(dir, 'plain.txt', 'data');
  const item = ctx.addFile(f);
  item.name = 'a"b;c\r\n.txt'; // what a drawer entry could claim
  const info = await ctx.server.start({ host: HOST });
  const r = await request(info.url + 'f/' + item.id);
  assert.equal(r.status, 200);
  const cd = r.headers['content-disposition'];
  const asciiPart = /filename="([^"]*)"/.exec(cd)[1];
  assert.ok(!/["\r\n;]/.test(asciiPart));
  assert.ok(cd.endsWith("filename*=UTF-8''" + encodeURIComponent('a"b;c\r\n.txt')));
  await ctx.server.stop();
});

test('upload of two files lands in the downloads dir with unique sanitized names and a 303 ?done=2', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  const body = multipart([
    { name: 'holiday photo.jpg', data: Buffer.alloc(70000, 7) },
    { name: '../../run.lnk', data: 'shortcut' }
  ]);
  const r = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body });
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, `/s/${info.token}/?done=2`);
  assert.equal(ctx.events.uploads.length, 2);
  const names = ctx.events.uploads.map((p) => path.basename(p)).sort();
  assert.deepEqual(names, ['holiday photo.jpg', 'run.lnk.txt']);
  assert.ok(ctx.events.uploads.every((p) => path.dirname(p) === ctx.downloads), 'only inside Downloads\\Vortex');
  assert.ok(fs.readFileSync(path.join(ctx.downloads, 'holiday photo.jpg')).equals(Buffer.alloc(70000, 7)));
  assert.equal(fs.readFileSync(path.join(ctx.downloads, 'run.lnk.txt'), 'utf8'), 'shortcut');
  assert.deepEqual(fs.readdirSync(ctx.downloads).filter((n) => n.endsWith('.part')), [], 'no temp files left');
  assert.ok(ctx.events.progress.length >= 1);
  assert.equal(ctx.events.progress[0].received, 0, 'the first progress call marks the start');
  assert.equal(ctx.events.progress[0].name, 'holiday photo.jpg');
  assert.equal(ctx.events.progress[0].total, body.length);
  assert.equal(ctx.server.getState().upload, null);

  // Mark-of-the-Web, where the volume supports alternate data streams.
  const probe = path.join(ctx.downloads, 'probe.txt');
  fs.writeFileSync(probe, 'p');
  let ads = process.platform === 'win32'; // elsewhere a ':' name is just another file, never MOTW
  if (ads) try {
    fs.writeFileSync(probe + ':Zone.Identifier', '');
  } catch {
    ads = false;
  }
  if (ads) {
    const zone = fs.readFileSync(path.join(ctx.downloads, 'holiday photo.jpg') + ':Zone.Identifier', 'utf8');
    assert.ok(zone.includes('ZoneId=3'));
  }
  await ctx.server.stop();
});

test('two sequential uploads of photo.jpg land as photo.jpg and photo (2).jpg', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  for (const n of [1, 2]) {
    const r = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart([{ name: 'photo.jpg', data: 'img' + n }]) });
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, `/s/${info.token}/?done=1`);
  }
  assert.deepEqual(ctx.events.uploads.map((p) => path.basename(p)), ['photo.jpg', 'photo (2).jpg']);
  assert.equal(fs.readFileSync(path.join(ctx.downloads, 'photo (2).jpg'), 'utf8'), 'img2');
  await ctx.server.stop();
});

test('onEvict fires once per batch after the response; a form sent with no file saves nothing; a ; in a name survives', async (t) => {
  const batches = [];
  const ctx = makeServer(t, { onEvict: (b) => batches.push(b) });
  const info = await ctx.server.start({ host: HOST });
  const two = await request(info.url + 'u', {
    method: 'POST', headers: MP_HEADERS,
    body: multipart([{ name: 'a;b.txt', data: 'one' }, { name: 'c.txt', data: 'two' }])
  });
  assert.equal(two.status, 303);
  assert.deepEqual(batches, [{ done: 2, error: null }]);
  assert.deepEqual(ctx.events.uploads.map((p) => path.basename(p)).sort(), ['a;b.txt', 'c.txt']);

  // A browser form submitted with nothing chosen: one part, filename="", no bytes.
  const empty = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart([{ name: '', data: '' }]) });
  assert.equal(empty.status, 303);
  assert.equal(empty.headers.location, `/s/${info.token}/?done=0`);
  assert.equal(ctx.events.uploads.length, 2, 'no file for an empty part');
  assert.deepEqual(fs.readdirSync(ctx.downloads).sort(), ['a;b.txt', 'c.txt'], 'no "dosya", no .part');
  assert.deepEqual(batches[1], { done: 0, error: null });
  await ctx.server.stop();
});

test('upload errors: wrong content type 415, chunked body 411, too large by header 413, over the per-file limit → .part removed and ?error=too-large', async (t) => {
  const ctx = makeServer(t, { maxFileBytes: 1000 });
  const info = await ctx.server.start({ host: HOST });

  const plain = await request(info.url + 'u', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });
  assert.equal(plain.status, 415);

  const chunked = await request(info.url + 'u', { method: 'POST', headers: Object.assign({ 'Transfer-Encoding': 'chunked' }, MP_HEADERS), body: multipart([{ name: 'a.txt', data: 'x' }]) });
  assert.equal(chunked.status, 411);

  const big = await request(info.url + 'u', { method: 'POST', headers: Object.assign({ 'content-length': String(MAX_FILES * 1000 + 64 * 1024 + 1) }, MP_HEADERS), body: null });
  assert.equal(big.status, 413);

  const over = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart([{ name: 'big.bin', data: Buffer.alloc(5000, 1) }]) });
  assert.equal(over.status, 303);
  assert.equal(over.headers.location, `/s/${info.token}/?error=too-large`);
  assert.equal(ctx.events.uploads.length, 0);
  assert.deepEqual(fs.readdirSync(ctx.downloads), [], 'the .part is gone and nothing was kept');

  const many = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart(Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }))) });
  assert.equal(many.headers.location, `/s/${info.token}/?error=too-many`);
  assert.equal(ctx.events.uploads.length, MAX_FILES, 'the first ten were kept');

  const malformed = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="f"; filename="m.txt"\r\n\r\nno closing boundary`) });
  assert.equal(malformed.headers.location, `/s/${info.token}/?error=malformed`);
  assert.deepEqual(fs.readdirSync(ctx.downloads).filter((n) => n.endsWith('.part')), []);
  await ctx.server.stop();
});

test('two parallel POSTs → one 503 with Retry-After (303 ?error=busy for a browser)', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  // The first upload is held open: the body is sent slowly.
  const u = new URL(info.url + 'u');
  const bodyA = multipart([{ name: 'slow.bin', data: Buffer.alloc(200000, 2) }]);
  const first = new Promise((resolve, reject) => {
    const req = http.request({ method: 'POST', host: u.hostname, port: u.port, path: u.pathname, headers: Object.assign({ 'content-length': String(bodyA.length) }, MP_HEADERS) }, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    });
    req.on('error', reject);
    req.write(bodyA.subarray(0, 1000));
    setTimeout(() => req.end(bodyA.subarray(1000)), 150);
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.server.getState().upload.active, true);
  assert.equal(ctx.server.getState().upload.name, 'slow.bin');
  const second = await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart([{ name: 'b.txt', data: 'b' }]) });
  assert.equal(second.status, 503);
  assert.equal(second.headers['retry-after'], '5');
  const browser = await request(info.url + 'u', { method: 'POST', headers: Object.assign({ accept: 'text/html,*/*' }, MP_HEADERS), body: multipart([{ name: 'c.txt', data: 'c' }]) });
  assert.equal(browser.status, 303);
  assert.equal(browser.headers.location, `/s/${info.token}/?error=busy`);
  const res = await first;
  assert.equal(res.statusCode, 303);
  assert.deepEqual(ctx.events.uploads.map((p) => path.basename(p)), ['slow.bin']);
  await ctx.server.stop();
});

test('a request restarts the idle timer and idle expiry calls onStop(idle)', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  assert.equal(ctx.timers.pending().length, 1);
  assert.equal(ctx.timers.pending()[0].ms, IDLE_MS);
  ctx.clock += 5 * 60000;
  await request(info.url);
  assert.equal(ctx.server.getState().expiresAt, ctx.clock + IDLE_MS, 'expiresAt follows the last request');
  ctx.clock += 5 * 60000 + 1;
  ctx.timers.fire(); // the original 10 min timer: activity happened, so it re-arms for the remainder
  assert.equal(ctx.server.running, true);
  assert.equal(ctx.timers.pending().length, 1);
  assert.equal(ctx.timers.pending()[0].ms, IDLE_MS - (5 * 60000 + 1));
  ctx.clock += IDLE_MS;
  ctx.timers.fire();
  assert.equal(ctx.server.running, false);
  assert.deepEqual(ctx.events.stops, ['idle']);
  assert.equal(ctx.server.getState().url, null);
  await assert.rejects(request(info.url), 'the port is closed');
});

test('stop() during an active upload completes the upload first, then stops; afterwards the URL is unreachable', async (t) => {
  const ctx = makeServer(t);
  const info = await ctx.server.start({ host: HOST });
  const u = new URL(info.url + 'u');
  const body = multipart([{ name: 'late.bin', data: Buffer.alloc(50000, 3) }]);
  const upload = new Promise((resolve, reject) => {
    const req = http.request({ method: 'POST', host: u.hostname, port: u.port, path: u.pathname, headers: Object.assign({ 'content-length': String(body.length) }, MP_HEADERS) }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(body.subarray(0, 500));
    setTimeout(() => req.end(body.subarray(500)), 120);
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.server.getState().upload.active, true);
  const stopped = ctx.server.stop('user');
  assert.equal(await stopped, false, 'deferred');
  assert.equal(ctx.server.running, true, 'still running while the upload finishes');
  assert.deepEqual(ctx.events.stops, []);
  assert.equal(await upload, 303);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ctx.events.uploads.map((p) => path.basename(p)), ['late.bin']);
  assert.deepEqual(ctx.events.stops, ['user']);
  assert.equal(ctx.server.running, false);
  assert.equal(ctx.server.getState().running, false);
  await assert.rejects(request(info.url));
});

test('stop makes the URL unreachable and a new start gets a fresh token', async (t) => {
  const ctx = makeServer(t);
  const a = await ctx.server.start({ host: HOST });
  await assert.rejects(ctx.server.start({ host: HOST }), /already running/);
  assert.equal(await ctx.server.stop('restart'), true);
  await assert.rejects(request(a.url));
  const b = await ctx.server.start({ host: HOST });
  assert.notEqual(a.token, b.token);
  assert.equal((await request(b.url)).status, 200);
  assert.equal((await request(`http://${HOST}:${b.port}/s/${a.token}/`)).status, 404, 'the old token is dead');
  await ctx.server.stop();
  assert.equal(await ctx.server.stop(), false, 'a second stop is a no-op');
  assert.deepEqual(ctx.events.stops, ['restart', 'user']);
});

test('start refuses a bad host and surfaces listen errors', async (t) => {
  const ctx = makeServer(t);
  await assert.rejects(ctx.server.start({ host: 'nope' }), /host required/);
  await assert.rejects(ctx.server.start({}), /host required/);
  const failing = createPhoneServer({
    getFiles: () => [],
    downloadsDir: ctx.downloads,
    http: {
      createServer() {
        const { EventEmitter } = require('node:events');
        const s = new EventEmitter();
        s.listen = () => setImmediate(() => s.emit('error', Object.assign(new Error('EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' })));
        s.close = () => {};
        return s;
      }
    }
  });
  await assert.rejects(failing.start({ host: '10.9.8.7' }), /EADDRNOTAVAIL/);
  assert.equal(failing.running, false);
});

test('no console output ever contains the token or the URL', async (t) => {
  const seen = [];
  const spy = (...args) => seen.push(args.map(String).join(' '));
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = spy;
  console.warn = spy;
  console.error = spy;
  console.info = spy;
  try {
    const ctx = makeServer(t);
    const info = await ctx.server.start({ host: HOST });
    await request(info.url);
    await request(info.url + 'f/zzzzzz');
    await request(info.url + 'u', { method: 'POST', headers: MP_HEADERS, body: multipart([{ name: 'q.txt', data: 'q' }]) });
    await request(`http://${HOST}:${info.port}/s/${'1'.repeat(32)}/`);
    await ctx.server.stop();
    const all = seen.join('\n');
    assert.ok(!all.includes(info.token), 'token logged');
    assert.ok(!all.includes(info.url), 'url logged');
  } finally {
    Object.assign(console, orig);
  }
});
