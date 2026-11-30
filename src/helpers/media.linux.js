'use strict';

// Vortex media helper for Linux: the twin of media.ps1. Reads every MPRIS player (Spotify, YouTube Music,
// browsers, ...) through playerctl and controls them. Same stdout/stdin protocol as media.ps1:
//   {type:'media', sessions:[...], current}   at start and whenever something changed (position alone: max 1/s)
//   {type:'art', id, dataUrl}                 album art (PNG/JPEG data URL, max 300 KB), once per track
//   {type:'result', cmd, id, ok, seq}         answer to a command
//   {type:'error', where}                     a poll or command failed (no details)
// stdin: {cmd:'play'|'pause'|'toggle'|'next'|'prev', id, seq?}   {cmd:'seek', id, position, seq?}
// Exit 3 = playerctl is not installed (permanent, do not restart).

const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const { parseArgs, num, writeLine, watchParent, readCommands, run, limit } = require('./linux-common');

const args = parseArgs();
const INTERVAL_MS = Math.max(250, num(args.intervalms, 700));
const MAX_SECONDS = num(args.maxseconds, 0);
const ART_LIMIT = 300 * 1024;
const SEP = '\u001f';
const FIELDS = ['playerInstance', 'playerName', 'status', 'xesam:title', 'xesam:artist', 'xesam:album',
  'mpris:length', 'position', 'mpris:artUrl', 'xesam:url'];
const FORMAT = FIELDS.map((f) => `{{${f}}}`).join(SEP);

watchParent(args.parent);
if (MAX_SECONDS > 0) setTimeout(() => process.exit(0), MAX_SECONDS * 1000).unref();

const lastStatus = new Map();
const artKey = new Map();   // id -> track key whose art was sent (or given up)
const artWant = new Map();  // id -> { key, until }
const instanceOf = new Map(); // session id -> playerctl instance name
const lastActive = new Map(); // id -> ms it was last seen playing
let lastSig = null;
let lastTimeSig = null;
let lastEmit = 0;
let pendingTimeline = false;
let errors = 0;
let polling = false;

function statusName(raw, id) {
  const s = String(raw || '').toLowerCase();
  if (s === 'playing') return 'playing';
  if (s === 'paused') return 'paused';
  if (!s && lastStatus.has(id)) return lastStatus.get(id);
  return 'stopped';
}

// A browser tab playing music.youtube.com gets an id the main process recognises as YouTube Music.
function sessionId(instance, url) {
  if (/^https?:\/\/music\.youtube\.com\//i.test(url || '') && !/youtube-?music/i.test(instance)) {
    return `${instance}#youtube-music`;
  }
  return instance;
}

async function artDataUrl(artUrl) {
  if (!artUrl) return '';
  let buf = null;
  let type = '';
  if (/^file:\/\//i.test(artUrl)) {
    const file = fileURLToPath(artUrl);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > ART_LIMIT) return '';
    buf = fs.readFileSync(file);
  } else if (/^https:\/\//i.test(artUrl)) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(artUrl, { signal: ctrl.signal });
      if (!res.ok) return '';
      type = String(res.headers.get('content-type') || '');
      const ab = await res.arrayBuffer();
      if (ab.byteLength > ART_LIMIT) return '';
      buf = Buffer.from(ab);
    } finally {
      clearTimeout(t);
    }
  } else {
    return '';
  }
  if (!buf || !buf.length) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50) type = 'image/png';
  else if (buf[0] === 0xff && buf[1] === 0xd8) type = 'image/jpeg';
  else return ''; // webp/svg: the renderer only accepts PNG/JPEG art
  return `data:${type};base64,${buf.toString('base64')}`;
}

async function poll() {
  const res = await run('playerctl', ['-a', 'metadata', '--format', FORMAT]);
  if (res.missing) process.exit(3);
  // "No players found" exits non-zero with empty stdout: that is simply an empty list.
  const lines = res.stdout.split('\n').filter((l) => l.includes(SEP));
  const now = Date.now();
  const sessions = [];
  const seen = new Set();
  const pendingArt = [];
  let sig = '';
  let timeSig = '';
  for (const line of lines) {
    const p = line.split(SEP);
    if (p.length < FIELDS.length) continue;
    const [instance, , rawStatus, title, artist, album, lengthUs, positionUs, artUrl, url] = p;
    if (!instance) continue;
    let id = sessionId(instance, url);
    if (seen.has(id)) continue;
    seen.add(id);
    instanceOf.set(id, instance);
    const status = statusName(rawStatus, id);
    lastStatus.set(id, status);
    if (status === 'playing') lastActive.set(id, now);
    const duration = Math.max(0, num(lengthUs, 0) / 1e6);
    let position = Math.max(0, num(positionUs, 0) / 1e6);
    if (duration > 0 && position > duration) position = duration;
    const session = {
      id: limit(id, 300),
      app: limit(instance.split('.')[0], 80),
      title: limit(title, 300),
      artist: limit(artist, 300),
      album: limit(album, 300),
      status,
      position: Math.round(position * 100) / 100,
      duration: Math.round(duration * 100) / 100,
      canPrev: true,
      canNext: true,
      canPlayPause: true,
      canSeek: duration > 0,
      updatedAt: now
    };
    sessions.push(session);
    sig += `${id}|${title}|${artist}|${album}|${status}|${Math.round(duration)};`;
    timeSig += `${id}|${Math.round(position)};`;

    const key = `${title}|${artist}|${album}`;
    if (artKey.get(id) !== key && !(artWant.has(id) && artWant.get(id).key === key)) {
      artWant.set(id, { key, until: now + 6000 });
    }
    if (artWant.has(id) && (title || artist)) {
      const want = artWant.get(id);
      let dataUrl = '';
      try { dataUrl = await artDataUrl(artUrl); } catch { dataUrl = ''; }
      if (dataUrl) {
        artKey.set(id, want.key);
        artWant.delete(id);
        pendingArt.push({ type: 'art', id: session.id, dataUrl });
      } else if (Date.now() > want.until) {
        artKey.set(id, want.key);
        artWant.delete(id);
      }
    }
  }
  for (const m of [lastStatus, artKey, artWant, instanceOf, lastActive]) {
    for (const k of [...m.keys()]) if (!seen.has(k)) m.delete(k);
  }

  // "current": the player that was playing most recently, else the first one playerctl lists.
  let current = null;
  let best = -1;
  for (const s of sessions) {
    const t = lastActive.get(s.id) || 0;
    if (t > best) { best = t; current = s.id; }
  }
  sig += `current=${current}`;

  let emit = false;
  if (sig !== lastSig) emit = true;
  else if (timeSig !== lastTimeSig || pendingTimeline) {
    if (now - lastEmit >= 1000) emit = true; else pendingTimeline = true;
  }
  if (emit) {
    lastSig = sig;
    lastTimeSig = timeSig;
    lastEmit = now;
    pendingTimeline = false;
    writeLine({ type: 'media', sessions, current });
  }
  for (const a of pendingArt) writeLine(a);
}

let timer = null;
function schedule(ms) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, ms);
}

async function tick() {
  timer = null;
  if (polling) { schedule(INTERVAL_MS); return; }
  polling = true;
  try {
    await poll();
    errors = 0;
  } catch {
    writeLine({ type: 'error', where: 'poll' });
    if (++errors >= 20) process.exit(3);
  } finally {
    polling = false;
  }
  if (!timer) schedule(INTERVAL_MS);
}

const VERBS = { play: 'play', pause: 'pause', toggle: 'play-pause', next: 'next', prev: 'previous' };

readCommands(async (cmd) => {
  const name = cmd.cmd;
  const id = String(cmd.id || '');
  let ok = false;
  try {
    const instance = instanceOf.get(id);
    if (instance) {
      let argv = null;
      if (VERBS[name]) argv = ['-p', instance, VERBS[name]];
      else if (name === 'seek') {
        const pos = Number(cmd.position);
        if (Number.isFinite(pos) && pos >= 0 && pos < 1e6) argv = ['-p', instance, 'position', String(pos)];
      }
      if (argv) ok = (await run('playerctl', argv)).ok;
    }
  } catch {
    writeLine({ type: 'error', where: 'command' });
  }
  const res = { type: 'result', cmd: name, id, ok };
  if (cmd.seq !== undefined && cmd.seq !== null) res.seq = cmd.seq;
  writeLine(res);
  schedule(150); // show the effect of a command quickly
});

tick();
