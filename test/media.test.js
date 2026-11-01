'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMedia, pickFeatured, friendlyApp } = require('../src/main/media');

function session(over) {
  return {
    id: 'Chrome', app: 'chrome', title: 'T', artist: 'A', album: '', status: 'paused',
    position: 10, duration: 200, canPrev: true, canNext: true, canPlayPause: true, canSeek: true,
    updatedAt: 1000, ...over
  };
}

// A fake helper factory: records sent commands, lets the test answer them.
function setup({ autoAnswer = true } = {}) {
  const sent = [];
  let opts = null;
  const helper = {
    started: false,
    start() { this.started = true; },
    stop() { this.started = false; opts.onStatus('stopped', {}); },
    send(msg) {
      if (!this.started) return false;
      sent.push(msg);
      if (autoAnswer) setImmediate(() => opts.onMessage({ type: 'result', cmd: msg.cmd, id: msg.id, ok: true, seq: msg.seq }));
      return true;
    }
  };
  const changes = [];
  const arts = [];
  let t = 5000;
  const media = createMedia({
    createHelperImpl: (o) => { opts = o; return helper; },
    onChange: (s) => changes.push(s),
    onArt: (a) => arts.push(a),
    now: () => t
  });
  media.start();
  return {
    media, helper, sent, changes, arts,
    push: (msg) => opts.onMessage(msg),
    status: (s) => opts.onStatus(s, {}),
    setNow: (v) => { t = v; },
    opts: () => opts
  };
}

test('friendly app names from the AUMID', () => {
  assert.equal(friendlyApp('Spotify.exe'), 'Spotify');
  assert.equal(friendlyApp('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'), 'Spotify');
  assert.equal(friendlyApp('com.github.th-ch.youtube-music'), 'YouTube Music');
  assert.equal(friendlyApp('Chrome._crx_cinhimbnkkaeohfgghhklpknlkffjgod'), 'YouTube Music');
  assert.equal(friendlyApp('Chrome'), 'Chrome');
  assert.equal(friendlyApp('MSEdge'), 'Edge');
  assert.equal(friendlyApp('308046B0AF4A39CB'), 'Firefox');
  assert.equal(friendlyApp('firefox.exe'), 'Firefox');
  assert.equal(friendlyApp('Opera GXStable'), 'Opera');
  assert.equal(friendlyApp('C:\\Program Files\\VLC\\vlc.exe'), 'vlc');
  assert.equal(friendlyApp('Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'), 'Microsoft.ZuneMusic');
  assert.equal(friendlyApp('foobar2000.exe#2'), 'foobar2000');
});

test('featured: playing beats paused, then Spotify, YouTube Music, current, most recent', () => {
  const s = (id, status, app) => ({ id, status, app, title: 't' });
  const activity = new Map([['a', 1], ['b', 2]]);
  assert.equal(pickFeatured([s('Spotify.exe', 'paused', 'Spotify'), s('Chrome', 'playing', 'Chrome')], null).id, 'Chrome');
  assert.equal(pickFeatured([s('Chrome', 'playing', 'Chrome'), s('Spotify.exe', 'playing', 'Spotify')], 'Chrome').id, 'Spotify.exe');
  assert.equal(pickFeatured([s('Chrome', 'paused', 'Chrome'), s('ytm', 'paused', 'YouTube Music')], 'Chrome').id, 'ytm');
  assert.equal(pickFeatured([s('Spotify.exe', 'paused', 'Spotify'), s('ytm', 'paused', 'YouTube Music')], null).id, 'Spotify.exe');
  assert.equal(pickFeatured([s('a', 'paused', 'Chrome'), s('b', 'paused', 'Edge')], 'a', activity).id, 'a');
  assert.equal(pickFeatured([s('a', 'paused', 'Chrome'), s('b', 'paused', 'Edge')], null, activity).id, 'b');
  assert.equal(pickFeatured([{ id: 'x', status: 'stopped', app: 'Chrome', title: '' }], null), null);
  assert.equal(pickFeatured([], null), null);
});

test('state: unavailable until the first media message, then normalized sessions', () => {
  const { media, push, changes } = setup();
  assert.deepEqual(media.getState(), { available: false, featured: null, sessions: [] });
  push({
    type: 'media',
    current: 'Spotify.exe',
    sessions: [session({ id: 'Spotify.exe', app: 'Spotify', status: 'playing', position: 'x', duration: -5, canSeek: 'yes', extra: 1 })]
  });
  const st = media.getState();
  assert.equal(st.available, true);
  assert.equal(st.sessions.length, 1);
  const f = st.featured;
  assert.equal(f.id, 'Spotify.exe');
  assert.equal(f.app, 'Spotify');
  assert.equal(f.position, 0);
  assert.equal(f.duration, 0);
  assert.equal(f.canSeek, false);
  assert.equal(f.updatedAt, 1000);
  assert.equal(f.artDataUrl, null);
  assert.equal('extra' in f, false);
  assert.equal(changes.length, 1);
});

test('missing updatedAt is stamped with the receive time', () => {
  const { media, push } = setup();
  push({ type: 'media', sessions: [session({ updatedAt: undefined })], current: null });
  assert.equal(media.getState().featured.updatedAt, 5000);
});

test('album art: validated, attached to featured, cleared on track change', () => {
  const { media, push, arts } = setup();
  push({ type: 'media', sessions: [session({ id: 'Chrome', title: 'One' })], current: 'Chrome' });
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  push({ type: 'art', id: 'Chrome', dataUrl: png });
  assert.deepEqual(arts, [{ id: 'Chrome', dataUrl: png }]);
  assert.equal(media.getState().featured.artDataUrl, png);
  assert.equal(media.getState({ art: false }).featured.artDataUrl, undefined);
  assert.equal(media.getState({ art: false }).featured.hasArt, true);

  // invalid art is ignored
  push({ type: 'art', id: 'Chrome', dataUrl: 'javascript:alert(1)' });
  push({ type: 'art', id: 'Chrome', dataUrl: 'data:image/svg+xml;base64,AAAA' });
  push({ type: 'art', id: 'Chrome', dataUrl: 'data:image/png;base64,' + 'A'.repeat(310 * 1024) });
  assert.equal(arts.length, 1);

  // same track, new position: art stays
  push({ type: 'media', sessions: [session({ id: 'Chrome', title: 'One', position: 50 })], current: 'Chrome' });
  assert.equal(media.getState().featured.artDataUrl, png);
  // next track: art cleared until the helper sends the new one
  push({ type: 'media', sessions: [session({ id: 'Chrome', title: 'Two' })], current: 'Chrome' });
  assert.equal(media.getState().featured.artDataUrl, null);
});

test('most recently started session wins among equals', () => {
  const ctx = setup();
  ctx.push({ type: 'media', sessions: [session({ id: 'a', status: 'paused' }), session({ id: 'b', status: 'paused' })], current: null });
  ctx.setNow(9000);
  // a starts playing then pauses again: it is the most recent one
  ctx.push({ type: 'media', sessions: [session({ id: 'a', status: 'playing' }), session({ id: 'b', status: 'paused' })], current: null });
  ctx.push({ type: 'media', sessions: [session({ id: 'a', status: 'paused' }), session({ id: 'b', status: 'paused' })], current: null });
  assert.equal(ctx.media.getState().featured.id, 'a');
  ctx.setNow(12000);
  ctx.push({ type: 'media', sessions: [session({ id: 'a', status: 'paused' }), session({ id: 'b', status: 'paused', title: 'new song' })], current: null });
  assert.equal(ctx.media.getState().featured.id, 'b');
});

test('control: defaults to the featured session and resolves with the helper result', async () => {
  const { media, push, sent } = setup();
  push({ type: 'media', sessions: [session({ id: 'Spotify.exe', app: 'Spotify', status: 'playing' })], current: null });
  assert.deepEqual(await media.control('toggle'), { ok: true });
  assert.equal(sent[0].cmd, 'toggle');
  assert.equal(sent[0].id, 'Spotify.exe');
  assert.equal(typeof sent[0].seq, 'number');
  assert.deepEqual(await media.seek('Spotify.exe', 42.5), { ok: true });
  assert.equal(sent[1].cmd, 'seek');
  assert.equal(sent[1].position, 42.5);
});

test('control validates command, session and position', async () => {
  const { media, push, sent } = setup();
  assert.deepEqual(await media.control('toggle'), { ok: false, error: 'no-session' });
  push({ type: 'media', sessions: [session({ id: 'Chrome' })], current: null });
  assert.deepEqual(await media.control('rm -rf', 'Chrome'), { ok: false, error: 'bad-command' });
  assert.deepEqual(await media.control('play', 'Other'), { ok: false, error: 'no-session' });
  assert.deepEqual(await media.control('play', 42), { ok: false, error: 'no-session' });
  assert.deepEqual(await media.seek('Chrome', -1), { ok: false, error: 'bad-position' });
  assert.deepEqual(await media.seek('Chrome', 'abc'), { ok: false, error: 'bad-position' });
  assert.equal(sent.length, 0);
});

test('a rejected command reports ok:false', async () => {
  const ctx = setup({ autoAnswer: false });
  ctx.push({ type: 'media', sessions: [session({ id: 'Chrome' })], current: null });
  const p = ctx.media.control('next', 'Chrome');
  ctx.push({ type: 'result', cmd: 'next', id: 'Chrome', ok: false, seq: ctx.sent[0].seq });
  assert.deepEqual(await p, { ok: false, error: 'rejected' });
});

test('helper failure makes media unavailable and settles waiting commands', async () => {
  const ctx = setup({ autoAnswer: false });
  ctx.push({ type: 'media', sessions: [session({ id: 'Chrome' })], current: null });
  const p = ctx.media.control('play', 'Chrome');
  ctx.status('failed');
  assert.deepEqual(await p, { ok: false, error: 'unavailable' });
  assert.deepEqual(ctx.media.getState(), { available: false, featured: null, sessions: [] });
});

test('sessions that disappear are dropped', () => {
  const { media, push } = setup();
  push({ type: 'media', sessions: [session({ id: 'a' }), session({ id: 'b' })], current: null });
  push({ type: 'media', sessions: [session({ id: 'b' })], current: null });
  assert.deepEqual(media.getState().sessions.map((s) => s.id), ['b']);
  push({ type: 'media', sessions: [], current: null });
  assert.equal(media.getState().featured, null);
  assert.equal(media.getState().available, true);
});

test('media.ps1 is ASCII-only and follows the helper rules', () => {
  const file = path.join(__dirname, '..', 'src', 'helpers', 'media.ps1');
  const buf = fs.readFileSync(file);
  assert.ok(buf.every((b) => b < 0x80), 'non-ASCII byte in media.ps1');
  const text = buf.toString('ascii');
  assert.match(text, /param\(\[int\]\$Parent/);
  assert.match(text, /\[Console\]::OutputEncoding = New-Object System\.Text\.UTF8Encoding \$false/);
  assert.match(text, /GlobalSystemMediaTransportControlsSessionManager/);
  assert.match(text, /GetProcessById\(\$Parent\)/);
});
