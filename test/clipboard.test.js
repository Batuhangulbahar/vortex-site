'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const clip = require('../src/main/clipboard.js');
const {
  createClipboardHistory, createClipboardPoller, hashText, hashImage, sha1, previewOf, htmlToText,
  FILE_NAME, IMAGES_DIR, MAX_ITEMS, MAX_IMAGES, MAX_TEXT_BYTES, PREVIEW_CHARS, OWN_WRITE_MS,
  THUMB_MAX_CHARS, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, SENSITIVE_FORMATS, AUTO_CLEAR
} = clip;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-clip-test-'));
}

// A buffer that starts like a PNG (signature + IHDR) and differs per seed.
function fakePng(seed, width = 4, height = 3) {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const ihdr = Buffer.alloc(8);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([head, ihdr, Buffer.from(`png-${seed}`)]);
}

const THUMB = 'data:image/jpeg;base64,/9j/AAAA';

function fakeClock(start = 1000) {
  let t = start;
  const now = () => t;
  now.set = (v) => {
    t = v;
  };
  now.add = (d) => {
    t += d;
  };
  return now;
}

function mem(extra = {}) {
  return createClipboardHistory({ dir: null, now: fakeClock(), ...extra });
}

test('previewOf keeps two non-empty lines, collapses whitespace and marks a cut', () => {
  assert.equal(previewOf('hello   world\n\n  second\tline  \nthird'), 'hello world\nsecond line…');
  assert.equal(previewOf('one'), 'one');
  assert.equal(previewOf('  \n\n '), '');
  assert.equal(previewOf(42), '');
  const long = previewOf('x'.repeat(PREVIEW_CHARS + 50));
  assert.ok(long.endsWith('…'));
  assert.equal(Array.from(long).length, PREVIEW_CHARS);
  // multi-byte characters are cut on code points, not UTF-16 halves
  const emoji = previewOf('😀'.repeat(PREVIEW_CHARS + 1));
  assert.equal(Array.from(emoji).length, PREVIEW_CHARS);
  assert.ok(!emoji.includes('�'));
});

test('hashText and hashImage are stable sha1 hex; sha1 joins parts', () => {
  assert.equal(hashText('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(hashText('abc'), hashText('abc'));
  assert.notEqual(hashText('abc'), hashText('abd'));
  assert.equal(hashImage(Buffer.from('abc')), hashText('abc'));
  assert.equal(sha1('4x3', Buffer.from('zz')), sha1('4x3zz'));
  assert.match(sha1('a'), /^[0-9a-f]{40}$/);
});

test('htmlToText strips tags, decodes entities and keeps line structure', () => {
  const html = '<html><head><style>p{}</style><title>T</title></head><body><p>Tom &amp; Jerry &lt;3</p>' +
    '<div>&quot;quoted&quot; &#39;x&#39;&nbsp;y &#x41;&#66;</div><script>alert(1)</script>line<br>break</body></html>';
  assert.equal(htmlToText(html), 'Tom & Jerry <3\n"quoted" \'x\' y AB\nline\nbreak');
  assert.equal(htmlToText(''), '');
  assert.equal(htmlToText(null), '');
  assert.equal(htmlToText('plain'), 'plain');
  assert.equal(htmlToText('<b>&unknown;</b>'), '&unknown;');
});

test('constants match the spec', () => {
  assert.equal(FILE_NAME, 'clipboard.json');
  assert.equal(IMAGES_DIR, 'clipboard');
  assert.equal(MAX_ITEMS, 100);
  assert.equal(MAX_IMAGES, 20);
  assert.equal(MAX_TEXT_BYTES, 100 * 1024);
  assert.equal(THUMB_MAX_CHARS, 6 * 1024);
  assert.equal(clip.POLL_MS, 700);
  assert.equal(OWN_WRITE_MS, 3000);
  assert.deepEqual(SENSITIVE_FORMATS, ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard', 'Clipboard Viewer Ignore']);
  assert.deepEqual(AUTO_CLEAR, { never: null, '1h': 3600000, '24h': 86400000, exit: 'exit' });
});

test('addText records newest first and a repeated hash moves to the top with a new createdAt', () => {
  const now = fakeClock(1000);
  let changes = 0;
  const h = createClipboardHistory({ dir: null, now, onChange: () => { changes += 1; } });
  const a = h.addText('alpha');
  now.set(2000);
  const b = h.addText('beta');
  assert.equal(h.list().map((it) => it.preview).join(','), 'beta,alpha');
  assert.equal(a.kind, 'text');
  assert.equal(a.size, 5);
  assert.equal(a.createdAt, 1000);
  assert.equal(b.createdAt, 2000);
  assert.match(a.id, /^[0-9a-f]{12}$/);
  assert.equal(changes, 2);

  now.set(3000);
  const again = h.addText('alpha');
  assert.equal(again.id, a.id, 'same item, not a copy');
  assert.equal(again.createdAt, 3000);
  assert.equal(h.list().length, 2);
  assert.equal(h.list()[0].id, a.id);
  assert.equal(changes, 3);
});

test('addText refuses empty, whitespace, non-string and oversized text', () => {
  const h = mem();
  assert.equal(h.addText(''), null);
  assert.equal(h.addText('   \n\t'), null);
  assert.equal(h.addText(42), null);
  assert.equal(h.addText(null), null);
  assert.equal(h.addText('x'.repeat(MAX_TEXT_BYTES + 1)), null);
  // a multi-byte text is measured in bytes
  assert.equal(h.addText('ş'.repeat(MAX_TEXT_BYTES / 2 + 1)), null);
  assert.ok(h.addText('x'.repeat(MAX_TEXT_BYTES)));
  assert.equal(h.list().length, 1);
});

test('MAX_ITEMS drops the oldest unpinned item and never a pinned one', () => {
  const now = fakeClock(1);
  const h = createClipboardHistory({ dir: null, now });
  const first = h.addText('keep me');
  assert.equal(h.pin(first.id, true), true);
  for (let i = 0; i < MAX_ITEMS + 5; i += 1) {
    now.add(1);
    h.addText(`item ${i}`);
  }
  const list = h.list();
  assert.equal(list.length, MAX_ITEMS + 1, 'MAX_ITEMS unpinned plus the pinned one');
  assert.equal(list[0].id, first.id, 'pinned floats to the top');
  assert.equal(list[0].pinned, true);
  assert.ok(!list.some((it) => it.preview === 'item 0'), 'the oldest unpinned is gone');
  assert.ok(!list.some((it) => it.preview === 'item 4'));
  assert.ok(list.some((it) => it.preview === 'item 5'));
  assert.equal(list[1].preview, `item ${MAX_ITEMS + 4}`, 'newest unpinned first');
  // state and list agree
  assert.deepEqual(h.getState().items, list);
});

test('MAX_IMAGES unlinks the PNG of the dropped image; pinned images do not count', () => {
  const dir = tmpDir();
  const now = fakeClock(1);
  const h = createClipboardHistory({ dir, now });
  const pinnedImg = h.addImage(fakePng('pinned'), { thumb: THUMB });
  h.pin(pinnedImg.id, true);
  const ids = [];
  for (let i = 0; i < MAX_IMAGES + 2; i += 1) {
    now.add(1);
    ids.push(h.addImage(fakePng(`img${i}`)).id);
  }
  const imgDir = path.join(dir, IMAGES_DIR);
  const files = fs.readdirSync(imgDir).sort();
  assert.equal(files.length, MAX_IMAGES + 1);
  assert.ok(!files.includes(`${ids[0]}.png`), 'oldest dropped and unlinked');
  assert.ok(!files.includes(`${ids[1]}.png`));
  assert.ok(files.includes(`${ids[2]}.png`));
  assert.ok(files.includes(`${pinnedImg.id}.png`), 'pinned image kept');
  assert.equal(h.list().filter((it) => it.kind === 'image').length, MAX_IMAGES + 1);
  // text items do not count against the image cap and vice versa
  h.addText('some text');
  assert.equal(h.list().length, MAX_IMAGES + 2);
});

test('addImage stores the PNG under userData/clipboard, previews its size and dedupes by hash', () => {
  const dir = tmpDir();
  const now = fakeClock(10);
  const h = createClipboardHistory({ dir, now });
  const png = fakePng('one', 640, 480);
  const a = h.addImage(png, { thumb: THUMB, source: 'screenshot' });
  assert.equal(a.kind, 'image');
  assert.equal(a.preview, '640×480');
  assert.equal(a.size, png.length);
  assert.equal(a.hasThumb, true);
  assert.equal(a.source, 'screenshot');
  const file = path.join(dir, IMAGES_DIR, `${a.id}.png`);
  assert.ok(fs.existsSync(file));
  assert.ok(fs.readFileSync(file).equals(png));

  now.set(20);
  const b = h.addImage(Buffer.from(png));
  assert.equal(b.id, a.id, 'same bytes, same item');
  assert.equal(b.createdAt, 20);
  assert.equal(fs.readdirSync(path.join(dir, IMAGES_DIR)).length, 1);

  assert.equal(h.addImage(Buffer.alloc(0)), null);
  assert.equal(h.addImage('not a buffer'), null);
  assert.equal(h.addImage(fakePng('x'), { thumb: 'x'.repeat(THUMB_MAX_CHARS + 1) }).hasThumb, false, 'an oversized thumb is dropped');
  assert.equal(h.addImage(fakePng('y'), { thumb: 'javascript:alert(1)' }).hasThumb, false, 'a non-image data URL is dropped');

  const full = h.get(a.id);
  assert.ok(Buffer.isBuffer(full.png) && full.png.equals(png), 'get() reads the PNG back for copy-back');
  assert.equal(full.hash, hashImage(png));
  assert.equal(full.imageFile, `${IMAGES_DIR}/${a.id}.png`);
  assert.equal(h.thumb(a.id), THUMB);
  assert.equal(h.thumb(h.list().find((it) => !it.hasThumb).id), null);
  assert.equal(h.thumb('nope'), null);
});

test('memory-only store keeps image bytes on the item and never in state', () => {
  const h = mem();
  const png = fakePng('m');
  const it = h.addImage(png, { thumb: THUMB });
  assert.equal(h.path, null);
  assert.ok(h.get(it.id).png.equals(png));
  const json = JSON.stringify(h.getState());
  assert.ok(!json.includes('png-m'));
  assert.ok(!json.includes('data:image'));
  assert.ok(!json.includes('"hash"'));
});

test('getState never contains text, hash, png or thumb, only hasThumb; paused follows the setting', () => {
  let cfg = { clipboardPaused: false };
  const h = createClipboardHistory({ dir: tmpDir(), getConfig: () => cfg });
  h.addText('visible first line\n' + 'filler '.repeat(60) + '\nSECRET-TEXT-VALUE on line three');
  h.addImage(fakePng('s'), { thumb: THUMB });
  const state = h.getState();
  assert.equal(state.available, true);
  assert.equal(state.paused, false);
  assert.equal(state.items.length, 2);
  for (const it of state.items) {
    assert.deepEqual(Object.keys(it).sort(), ['createdAt', 'hasThumb', 'id', 'kind', 'pinned', 'preview', 'size', 'source']);
  }
  const json = JSON.stringify(state);
  assert.ok(!json.includes('SECRET-TEXT-VALUE'), 'full text is not in state, only the two-line preview');
  assert.ok(json.includes('visible first line'));
  assert.ok(!json.includes('data:image'));
  assert.ok(!/"(text|hash|png|thumb)":/.test(json), 'no such keys in state');
  assert.equal(state.items.find((it) => it.kind === 'image').hasThumb, true);
  assert.equal(state.items.find((it) => it.kind === 'text').hasThumb, false);

  cfg = { clipboardPaused: true };
  assert.equal(h.getState().paused, true);
  h.setPaused(false);
  assert.equal(h.getState().paused, false, 'setPaused overrides the setting once called');
  h.setPaused(true);
  assert.equal(h.getState().paused, true);
  assert.equal(createClipboardHistory({ dir: null, available: false }).getState().available, false);
});

test('get returns the full text item and null for unknown ids', () => {
  const h = mem();
  const it = h.addText('full text here\nline 2');
  const full = h.get(it.id);
  assert.equal(full.text, 'full text here\nline 2');
  assert.equal(full.hash, hashText('full text here\nline 2'));
  assert.equal(full.kind, 'text');
  assert.equal(h.get('000000000000'), null);
  assert.equal(h.get(null), null);
});

test('markOwnWrite makes the poller skip the copied-back item once and not record it', () => {
  const now = fakeClock(1000);
  const h = createClipboardHistory({ dir: null, now });
  const it = h.addText('copied before');
  const full = h.get(it.id);
  let current = { text: 'something else', image: null, sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: h, primeOnStart: false });
  poller.tick();
  assert.equal(h.list().length, 2);
  const before = h.list()[0].createdAt;

  // copy-back: main marks the hash and writes the text to the clipboard
  now.set(5000);
  h.markOwnWrite(full.hash);
  current = { text: 'copied before', image: null, sensitive: false };
  poller.tick();
  assert.equal(h.list().length, 2, 'nothing new');
  assert.equal(h.list().find((x) => x.id === it.id).createdAt, 1000, 'not bumped either');
  assert.equal(h.list()[0].createdAt, before);
  // the same read again is simply unchanged
  poller.tick();
  assert.equal(h.list().find((x) => x.id === it.id).createdAt, 1000);
  // the marker was consumed: a later genuine copy of the same text bumps it
  current = { text: 'x', image: null, sensitive: false };
  now.set(6000);
  poller.tick();
  current = { text: 'copied before', image: null, sensitive: false };
  now.set(7000);
  poller.tick();
  assert.equal(h.list()[0].id, it.id);
  assert.equal(h.list()[0].createdAt, 7000);
});

test('an own-write marker expires after OWN_WRITE_MS', () => {
  const now = fakeClock(0);
  const h = createClipboardHistory({ dir: null, now });
  h.markOwnWrite('abc');
  now.set(OWN_WRITE_MS);
  assert.equal(h.isOwnWrite('abc'), false);
  h.markOwnWrite('abc');
  now.add(OWN_WRITE_MS - 1);
  assert.equal(h.isOwnWrite('abc'), true);
  assert.equal(h.isOwnWrite('abc'), false, 'consumed');
  assert.equal(h.isOwnWrite(null), false);
  h.markOwnWrite(null);
  h.markOwnWrite('');
});

test('the poller ignores reads while paused and primes on resume (unchanged contents add nothing)', () => {
  const h = mem();
  let paused = false;
  let reads = 0;
  let current = { text: 'before pause', image: null, sensitive: false };
  const poller = createClipboardPoller({ read: () => { reads += 1; return current; }, history: h, isPaused: () => paused, primeOnStart: false });
  poller.tick();
  assert.equal(h.list().length, 1);

  paused = true;
  current = { text: 'hunter2-password', image: null, sensitive: false };
  poller.tick();
  poller.tick();
  assert.equal(reads, 1, 'no read while paused');
  assert.equal(h.list().length, 1);

  paused = false;
  poller.tick(); // prime only
  assert.equal(reads, 2);
  assert.equal(h.list().length, 1, 'the password copied under Pause is not recorded');
  poller.tick(); // unchanged
  assert.equal(h.list().length, 1);

  current = { text: 'after resume', image: null, sensitive: false };
  poller.tick();
  assert.equal(h.list().length, 2, 'the next real change is recorded');
  assert.equal(h.list()[0].preview, 'after resume');
  assert.ok(!JSON.stringify(h.getState()).includes('hunter2'));
});

test('the first tick at start primes too (what was on the clipboard before Vortex ran is not recorded)', () => {
  const h = mem();
  let current = { text: 'old content', image: null, sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: h });
  poller.tick();
  assert.equal(h.list().length, 0);
  current = { text: 'new content', image: null, sensitive: false };
  poller.tick();
  assert.equal(h.list().length, 1);
  assert.equal(h.list()[0].preview, 'new content');
});

test('a sensitive read never calls addText/addImage and resets lastHash', () => {
  const h = mem();
  const calls = { text: 0, image: 0 };
  const spy = {
    ...h,
    addText: (...a) => { calls.text += 1; return h.addText(...a); },
    addImage: (...a) => { calls.image += 1; return h.addImage(...a); }
  };
  let current = { text: 'plain', image: null, sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: spy, primeOnStart: false });
  poller.tick();
  assert.equal(calls.text, 1);
  current = { text: 'from a password manager', image: { key: 'k', bytes: 1, pixels: 1, png: () => fakePng('p'), thumb: () => null }, sensitive: true };
  poller.tick();
  poller.tick();
  assert.equal(calls.text, 1);
  assert.equal(calls.image, 0);
  assert.equal(h.list().length, 1);
  // lastHash was reset: the earlier plain text counts as a fresh copy afterwards
  current = { text: 'plain', image: null, sensitive: false };
  const before = h.list()[0].createdAt;
  poller.tick();
  assert.equal(calls.text, 2, 'addText called again (collapses onto the existing item)');
  assert.equal(h.list().length, 1);
  assert.ok(h.list()[0].createdAt >= before);
});

test('three ticks with the same image key call png() exactly once; a new key encodes again', () => {
  const h = mem();
  let encodes = 0;
  let thumbs = 0;
  const image = (key, seed) => ({ key, bytes: 1000, pixels: 100, png: () => { encodes += 1; return fakePng(seed); }, thumb: () => { thumbs += 1; return THUMB; } });
  let current = { text: null, image: image('A', 'a'), sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: h, primeOnStart: false });
  poller.tick();
  poller.tick();
  poller.tick();
  assert.equal(encodes, 1);
  assert.equal(thumbs, 1);
  assert.equal(h.list().length, 1);
  assert.equal(h.list()[0].kind, 'image');
  assert.equal(h.list()[0].hasThumb, true);
  assert.equal(h.list()[0].source, 'clipboard');
  current = { text: null, image: image('B', 'b'), sensitive: false };
  poller.tick();
  assert.equal(encodes, 2);
  assert.equal(h.list().length, 2);
  // text wins over an image in the same read
  current = { text: 'words', image: image('C', 'c'), sensitive: false };
  poller.tick();
  assert.equal(encodes, 2);
  assert.equal(h.list()[0].kind, 'text');
});

test('an image over MAX_IMAGE_BYTES or MAX_IMAGE_PIXELS is skipped but its key is remembered', () => {
  const h = mem();
  let encodes = 0;
  const big = { key: 'BIG', bytes: MAX_IMAGE_BYTES + 1, pixels: 10, png: () => { encodes += 1; return fakePng('big'); }, thumb: () => THUMB };
  let current = { text: null, image: big, sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: h, primeOnStart: false });
  poller.tick();
  poller.tick();
  assert.equal(encodes, 0);
  assert.equal(h.list().length, 0);
  const wide = { ...big, key: 'WIDE', bytes: 10, pixels: MAX_IMAGE_PIXELS + 1 };
  current = { text: null, image: wide, sensitive: false };
  poller.tick();
  assert.equal(encodes, 0);
  assert.equal(h.list().length, 0);
  const ok = { ...big, key: 'OK', bytes: 10, pixels: 10 };
  current = { text: null, image: ok, sensitive: false };
  poller.tick();
  assert.equal(encodes, 1);
  assert.equal(h.list().length, 1);
});

test('the poller skips an image Vortex just wrote itself (screenshot path)', () => {
  const h = mem();
  const png = fakePng('shot');
  const it = h.addImage(png, { thumb: THUMB, source: 'screenshot' });
  h.markOwnWrite(hashImage(png));
  const current = { text: null, image: { key: 'S', bytes: 1, pixels: 1, png: () => png, thumb: () => THUMB }, sensitive: false };
  const poller = createClipboardPoller({ read: () => current, history: h, primeOnStart: false });
  poller.tick();
  assert.equal(h.list().length, 1);
  assert.equal(h.list()[0].id, it.id);
  assert.equal(h.list()[0].source, 'screenshot');
});

test('read() throwing or returning junk is swallowed by the poller, which keeps running', () => {
  const h = mem();
  let mode = 'throw';
  const read = () => {
    if (mode === 'throw') throw new Error('clipboard busy');
    if (mode === 'junk') return 'nonsense';
    return { text: 'fine', image: null, sensitive: false };
  };
  const poller = createClipboardPoller({ read, history: h, primeOnStart: false });
  assert.doesNotThrow(() => poller.tick());
  mode = 'junk';
  assert.doesNotThrow(() => poller.tick());
  mode = 'ok';
  poller.tick();
  assert.equal(h.list().length, 1);
  // a history method throwing is swallowed too
  const broken = createClipboardPoller({ read, history: { ...h, addText: () => { throw new Error('disk'); }, isOwnWrite: () => false }, primeOnStart: false });
  assert.doesNotThrow(() => broken.tick());
  assert.throws(() => createClipboardPoller({ read }), TypeError);
});

test('start/stop drive an injected interval and never double-start', () => {
  const h = mem();
  const calls = [];
  const timers = {
    setInterval: (fn, ms) => { calls.push(['set', ms]); return { fn, id: calls.length }; },
    clearInterval: (handle) => { calls.push(['clear', handle.id]); }
  };
  const poller = createClipboardPoller({ read: () => ({ text: 'a', image: null, sensitive: false }), history: h, timers, intervalMs: 250 });
  assert.equal(poller.running, false);
  poller.start();
  poller.start();
  assert.equal(poller.running, true);
  assert.deepEqual(calls, [['set', 250]]);
  calls[0].push(calls.length);
  poller.stop();
  poller.stop();
  assert.equal(poller.running, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 'clear');
  // default interval is POLL_MS
  const p2 = createClipboardPoller({ read: () => null, history: h, timers });
  p2.start();
  assert.equal(calls[2][1], clip.POLL_MS);
});

test('autoClear with 1h removes only unpinned items older than an hour', () => {
  let cfg = { clipboardAutoClear: 'never' };
  const now = fakeClock(0);
  const dir = tmpDir();
  const h = createClipboardHistory({ dir, now, getConfig: () => cfg });
  const old = h.addText('old');
  const oldImg = h.addImage(fakePng('oldimg'));
  const oldPinned = h.addText('old pinned');
  h.pin(oldPinned.id, true);
  now.set(AUTO_CLEAR['1h'] - 1);
  const fresh = h.addText('fresh');
  now.set(AUTO_CLEAR['1h']);
  assert.equal(h.autoClear(now()), false, 'never: nothing happens');
  assert.equal(h.list().length, 4);

  cfg = { clipboardAutoClear: '1h' };
  assert.equal(h.autoClear(now()), true);
  const ids = h.list().map((it) => it.id);
  assert.deepEqual(ids.sort(), [oldPinned.id, fresh.id].sort());
  assert.ok(!ids.includes(old.id));
  assert.ok(!fs.existsSync(path.join(dir, IMAGES_DIR, `${oldImg.id}.png`)), 'the PNG went with the item');
  assert.equal(h.autoClear(now()), false, 'nothing left to clear');

  cfg = { clipboardAutoClear: '24h' };
  now.set(AUTO_CLEAR['24h'] + AUTO_CLEAR['1h']);
  assert.equal(h.autoClear(), true, 'defaults to now()');
  assert.deepEqual(h.list().map((it) => it.id), [oldPinned.id]);

  cfg = { clipboardAutoClear: 'garbage' };
  h.addText('x');
  assert.equal(h.autoClear(now() + 1e12), false);
  cfg = { clipboardAutoClear: 'exit' };
  assert.equal(h.autoClear(now() + 1e12), false, 'exit is not a time window');
});

test('onExit removes unpinned items only when the policy is exit, and flushes the file', () => {
  const dir = tmpDir();
  let cfg = { clipboardAutoClear: 'never' };
  const h = createClipboardHistory({ dir, getConfig: () => cfg });
  const pinned = h.addText('pinned');
  h.pin(pinned.id, true);
  h.addText('loose');
  h.addImage(fakePng('loose-img'));
  assert.equal(h.onExit(), false);
  assert.equal(h.list().length, 3);
  assert.ok(fs.existsSync(path.join(dir, FILE_NAME)), 'flushed');

  cfg = { clipboardAutoClear: 'exit' };
  assert.equal(h.onExit(), true);
  assert.deepEqual(h.list().map((it) => it.id), [pinned.id]);
  assert.equal(fs.readdirSync(path.join(dir, IMAGES_DIR)).length, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].text, 'pinned');
});

test('pin, remove and clear', () => {
  const dir = tmpDir();
  const h = createClipboardHistory({ dir });
  const a = h.addText('a');
  const b = h.addText('b');
  const img = h.addImage(fakePng('c'));
  assert.equal(h.pin(a.id, true), true);
  assert.equal(h.pin('nope', true), false);
  assert.equal(h.list()[0].id, a.id);
  assert.equal(h.list()[0].pinned, true);
  assert.equal(h.remove(img.id), true);
  assert.equal(h.remove(img.id), false);
  assert.ok(!fs.existsSync(path.join(dir, IMAGES_DIR, `${img.id}.png`)), 'deleting an item unlinks its PNG');
  assert.equal(h.clear(), true, 'clears unpinned');
  assert.deepEqual(h.list().map((it) => it.id), [a.id]);
  assert.equal(h.clear(), false);
  assert.ok(!h.list().some((it) => it.id === b.id));
  assert.equal(h.clear({ keepPinned: false }), true);
  assert.equal(h.list().length, 0);
  // unpinning past a cap trims
  const m = mem();
  const extra = m.addText('extra');
  m.pin(extra.id, true);
  const kept = [];
  for (let i = 0; i < MAX_ITEMS; i += 1) kept.push(m.addText(`t${i}`));
  assert.equal(m.list().length, MAX_ITEMS + 1);
  m.pin(extra.id, false);
  assert.equal(m.list().length, MAX_ITEMS);
  assert.ok(!m.list().some((it) => it.id === extra.id), 'unpinned, it is now the oldest and goes');
  assert.ok(m.list().some((it) => it.id === kept[0].id));
});

test('persistence round-trip for text and image items, debounced then flushed', () => {
  const dir = tmpDir();
  const now = fakeClock(500);
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { pending.push([fn, ms]); return pending.length; }, clearTimeout: () => {} };
  const first = createClipboardHistory({ dir, now, timers });
  const t = first.addText('hello\nworld');
  const png = fakePng('persist', 8, 8);
  const i = first.addImage(png, { thumb: THUMB, source: 'screenshot' });
  first.pin(i.id, true);
  assert.equal(pending.length, 1, 'one debounced write per burst');
  assert.equal(pending[0][1], 500);
  assert.ok(!fs.existsSync(path.join(dir, FILE_NAME)), 'not written yet');
  first.flush();
  assert.ok(fs.existsSync(path.join(dir, FILE_NAME)));
  const raw = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
  assert.equal(raw.version, 1);
  assert.equal(raw.items.length, 2);
  const img = raw.items.find((x) => x.kind === 'image');
  assert.deepEqual(Object.keys(img).sort(), ['createdAt', 'hash', 'id', 'imageFile', 'kind', 'pinned', 'preview', 'size', 'source', 'thumb']);
  assert.equal(img.imageFile, `clipboard/${i.id}.png`);
  assert.ok(!('png' in img));
  const txt = raw.items.find((x) => x.kind === 'text');
  assert.deepEqual(Object.keys(txt).sort(), ['createdAt', 'hash', 'id', 'kind', 'pinned', 'preview', 'size', 'source', 'text']);

  const second = createClipboardHistory({ dir });
  assert.deepEqual(second.getState().items, first.getState().items);
  assert.equal(second.get(t.id).text, 'hello\nworld');
  assert.ok(second.get(i.id).png.equals(png));
  assert.equal(second.thumb(i.id), THUMB);
  assert.equal(second.list()[0].id, i.id, 'pinned first');
  assert.equal(second.path, path.join(dir, FILE_NAME));

  // a real debounce timer also writes (default timers)
  const third = createClipboardHistory({ dir });
  third.addText('late write');
  return new Promise((resolve) => setTimeout(resolve, 700)).then(() => {
    const again = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
    assert.ok(again.items.some((x) => x.text === 'late write'));
  });
});

test('a corrupt or hand-edited clipboard.json is tolerated and orphan PNGs are removed on load', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, FILE_NAME), '{not json');
  assert.deepEqual(createClipboardHistory({ dir }).list(), []);
  assert.ok(fs.existsSync(path.join(dir, FILE_NAME + '.corrupt')));

  const imgDir = path.join(dir, IMAGES_DIR);
  fs.mkdirSync(imgDir, { recursive: true });
  fs.writeFileSync(path.join(imgDir, 'aaaaaaaaaaaa.png'), fakePng('kept'));
  fs.writeFileSync(path.join(imgDir, 'bbbbbbbbbbbb.png'), fakePng('orphan'));
  fs.writeFileSync(path.join(imgDir, 'notes.txt'), 'leave me');
  const h1 = hashText('ok text');
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({
    version: 1,
    items: [
      { id: 'abcdef123456', kind: 'text', hash: h1, text: 'ok text', size: 7, pinned: 'yes', createdAt: 3, source: 'weird' },
      { id: 'abcdef123457', kind: 'text', hash: h1, text: 'ok text', createdAt: 2 }, // duplicate hash
      { id: 'aaaaaaaaaaaa', kind: 'image', hash: 'ab'.repeat(20), imageFile: 'clipboard/aaaaaaaaaaaa.png', thumb: THUMB, preview: '4×3', size: 5, pinned: true, createdAt: 1, source: 'screenshot' },
      { id: 'cccccccccccc', kind: 'image', hash: 'cd'.repeat(20), imageFile: 'clipboard/cccccccccccc.png', createdAt: 1 }, // file missing
      { id: 'dddddddddddd', kind: 'image', hash: 'ef'.repeat(20), imageFile: '../../etc/passwd.png', createdAt: 1 }, // path outside
      { id: '<script>', kind: 'text', hash: 'zz', text: 'bad hash' },
      { kind: 'text', hash: hashText(' '), text: '   ' }, // empty text
      { kind: 'video', hash: 'ab'.repeat(20) },
      'nonsense',
      null
    ]
  }));
  const h = createClipboardHistory({ dir });
  const list = h.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'aaaaaaaaaaaa', 'pinned image first');
  assert.equal(list[0].source, 'screenshot');
  assert.equal(list[1].id, 'abcdef123456');
  assert.equal(list[1].pinned, false, 'a non-boolean pinned is false');
  assert.equal(list[1].source, 'clipboard', 'unknown source falls back');
  assert.equal(list[1].preview, 'ok text', 'preview recomputed when missing');
  assert.ok(fs.existsSync(path.join(imgDir, 'aaaaaaaaaaaa.png')));
  assert.ok(!fs.existsSync(path.join(imgDir, 'bbbbbbbbbbbb.png')), 'orphan removed');
  assert.ok(fs.existsSync(path.join(imgDir, 'notes.txt')), 'only PNGs are swept');
  assert.equal(h.thumb('aaaaaaaaaaaa'), THUMB);
  // a BOM is fine
  fs.writeFileSync(path.join(dir, FILE_NAME), '﻿' + JSON.stringify({ items: [{ id: 'abcdef123456', kind: 'text', hash: h1, text: 'ok text', createdAt: 3 }] }));
  assert.equal(createClipboardHistory({ dir }).list().length, 1);
});

test('a clipboard.json that cannot be read is never overwritten until it can be', () => {
  const dir = tmpDir();
  const file = path.join(dir, FILE_NAME);
  fs.mkdirSync(file); // reading a folder fails with something other than ENOENT
  const h = createClipboardHistory({ dir });
  h.addText('in memory');
  h.flush();
  assert.equal(h.list().length, 1);
  assert.ok(fs.statSync(file).isDirectory(), 'not replaced');
  assert.ok(h.lastError);

  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'abcdef123456', kind: 'text', hash: hashText('stored'), text: 'stored', createdAt: 1 }] }));
  h.addText('second');
  h.flush();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).items.map((it) => it.text).sort();
  assert.deepEqual(saved, ['in memory', 'second', 'stored']);
  assert.equal(h.lastError, null);
});

test('a failing image write keeps no item and reports lastError', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, IMAGES_DIR), 'a file where the folder should be');
  const h = createClipboardHistory({ dir });
  assert.equal(h.addImage(fakePng('fail')), null);
  assert.equal(h.list().length, 0);
  assert.ok(h.lastError);
});

test('the module loads without Electron and exports the documented API', () => {
  assert.deepEqual(Object.keys(clip).sort(), [
    'AUTO_CLEAR', 'FILE_NAME', 'IMAGES_DIR', 'MAX_IMAGES', 'MAX_IMAGE_BYTES', 'MAX_IMAGE_PIXELS', 'MAX_ITEMS', 'MAX_TEXT_BYTES',
    'OWN_WRITE_MS', 'POLL_MS', 'PREVIEW_CHARS', 'PREVIEW_LINES', 'SENSITIVE_FORMATS', 'THUMB_MAX_CHARS',
    'createClipboardHistory', 'createClipboardPoller', 'hashImage', 'hashText', 'htmlToText', 'previewOf', 'sha1'
  ]);
  const h = mem();
  for (const k of ['getState', 'list', 'addText', 'addImage', 'markOwnWrite', 'isOwnWrite', 'get', 'thumb', 'remove', 'pin', 'clear', 'autoClear', 'onExit', 'setPaused', 'flush']) {
    assert.equal(typeof h[k], 'function', k);
  }
  assert.equal(h.path, null);
});
