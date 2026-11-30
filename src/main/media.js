'use strict';

// Now-playing state from the Windows media sessions (src/helpers/media.ps1). Electron-free.
// Picks the "featured" session for the island and forwards play/pause/next/prev/seek commands.

const path = require('node:path');
const { createHelper } = require('./helper-process');

const SCRIPT = path.join(__dirname, '..', 'helpers', 'media.ps1');
const COMMANDS = new Set(['play', 'pause', 'toggle', 'next', 'prev', 'seek']);
const STATUSES = new Set(['playing', 'paused', 'stopped']);
const ART_MAX = 300 * 1024;
const ART_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const RESULT_TIMEOUT_MS = 4000;

// Friendly app names from the SourceAppUserModelId.
const YTM_PWA = 'cinhimbnkkaeohfgghhklpknlkffjgod'; // YouTube Music installed as a Chrome/Edge app
function friendlyApp(id, fallback) {
  const raw = String(id || '');
  const s = raw.toLowerCase();
  if (s.includes('spotify')) return 'Spotify';
  if (s.includes('youtube-music') || s.includes('youtube music') || s.includes('youtubemusic') || s.includes(YTM_PWA)) {
    return 'YouTube Music';
  }
  if (s.includes('msedge') || /(^|[\\/!._])edge($|[\\/!._])/.test(s)) return 'Edge';
  if (s.includes('opera')) return 'Opera';
  if (s.includes('firefox') || s === '308046b0af4a39cb') return 'Firefox';
  if (s.includes('chrome')) return 'Chrome';
  if (s.includes('chromium')) return 'Chromium';
  if (s.includes('brave')) return 'Brave';
  if (s.includes('vivaldi')) return 'Vivaldi';
  if (/^vlc(\.|$)/.test(s)) return 'VLC';
  let name = raw.replace(/#\d+$/, '');
  if (/[\\/]/.test(name)) name = name.split(/[\\/]/).pop();
  if (name.includes('!')) name = name.split('!').pop();
  name = name.replace(/\.exe$/i, '');
  if (!name) name = String(fallback || '');
  return name.slice(0, 80);
}

function str(value, max = 300) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function trackKey(s) {
  return `${s.title}\u0000${s.artist}\u0000${s.album}`;
}

function normalizeSession(raw, at) {
  if (!raw || typeof raw !== 'object') return null;
  const id = str(raw.id, 300);
  if (!id) return null;
  const status = STATUSES.has(raw.status) ? raw.status : 'stopped';
  const updatedAt = Number(raw.updatedAt);
  return {
    id,
    app: friendlyApp(id, raw.app),
    title: str(raw.title),
    artist: str(raw.artist),
    album: str(raw.album),
    status,
    position: num(raw.position),
    duration: num(raw.duration),
    canPrev: raw.canPrev === true,
    canNext: raw.canNext === true,
    canPlayPause: raw.canPlayPause === true,
    canSeek: raw.canSeek === true,
    // The helper stamps when `position` was measured; the renderer extrapolates from it while playing.
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : at
  };
}

const STATUS_RANK = { playing: 2, paused: 1, stopped: 0 };

function appRank(session, currentId) {
  if (session.app === 'Spotify') return 0;
  if (session.app === 'YouTube Music') return 1;
  if (currentId && session.id === currentId) return 2;
  return 3;
}

// Playing beats paused beats stopped. Among equals: Spotify, YouTube Music, the system's current
// session, then the most recently active one. Empty stopped sessions are never featured.
function pickFeatured(sessions, currentId, activity = new Map()) {
  let best = null;
  for (const s of sessions) {
    if (s.status === 'stopped' && !s.title) continue;
    if (!best) { best = s; continue; }
    const a = STATUS_RANK[s.status] - STATUS_RANK[best.status];
    if (a !== 0) { if (a > 0) best = s; continue; }
    const b = appRank(s, currentId) - appRank(best, currentId);
    if (b !== 0) { if (b < 0) best = s; continue; }
    if ((activity.get(s.id) || 0) > (activity.get(best.id) || 0)) best = s;
  }
  return best;
}

/**
 * createMedia({ onChange, onArt, onStatus, spawnImpl, createHelperImpl, now })
 *   -> { start(), stop(), getState(opts), control(cmd, id?, extra?), seek(id, position), handleMessage(msg) }
 *
 * onChange(state)      after every change of sessions / featured / availability.
 * onArt({id, dataUrl}) once per track when its album art arrives (for the `vortex:art` channel).
 */
function createMedia({
  onChange = () => {},
  onArt = () => {},
  onStatus = () => {},
  spawnImpl,
  createHelperImpl = createHelper,
  script = SCRIPT,
  now = Date.now
} = {}) {
  let helper = null;
  let available = false;
  let sessions = [];
  let currentId = null;
  const tracks = new Map(); // id -> track key
  const activity = new Map(); // id -> last time it started playing or changed track
  const art = new Map(); // id -> dataUrl for the current track
  const waiting = new Map(); // seq -> { resolve, timer }
  let seq = 0;

  function emit() {
    try { onChange(getState()); } catch { /* listener errors are not ours */ }
  }

  function onMedia(msg) {
    const at = now();
    const list = Array.isArray(msg.sessions) ? msg.sessions : [];
    const next = [];
    const seen = new Set();
    for (const raw of list.slice(0, 32)) {
      const s = normalizeSession(raw, at);
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      const prev = sessions.find((p) => p.id === s.id);
      const key = trackKey(s);
      if (tracks.get(s.id) !== key) {
        if (tracks.has(s.id)) art.delete(s.id); // new track: the old art no longer fits
        tracks.set(s.id, key);
        activity.set(s.id, at);
      } else if (!prev || (s.status === 'playing' && prev.status !== 'playing')) {
        activity.set(s.id, at);
      }
      next.push(s);
    }
    for (const id of [...tracks.keys()]) {
      if (!seen.has(id)) { tracks.delete(id); activity.delete(id); art.delete(id); }
    }
    sessions = next;
    currentId = typeof msg.current === 'string' && msg.current ? msg.current : null;
    available = true;
    emit();
  }

  function onArtMessage(msg) {
    const id = str(msg.id, 300);
    const dataUrl = msg.dataUrl;
    if (!id || typeof dataUrl !== 'string' || dataUrl.length > ART_MAX || !ART_RE.test(dataUrl)) return;
    art.set(id, dataUrl);
    try { onArt({ id, dataUrl }); } catch { /* ignore */ }
    const featured = pickFeatured(sessions, currentId, activity);
    if (featured && featured.id === id) emit();
  }

  function onResult(msg) {
    const key = Number(msg.seq);
    const entry = waiting.get(key);
    if (!entry) return;
    waiting.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(msg.ok === true ? { ok: true } : { ok: false, error: 'rejected' });
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'media') onMedia(msg);
    else if (msg.type === 'art') onArtMessage(msg);
    else if (msg.type === 'result') onResult(msg);
  }

  function handleStatus(status, info) {
    if (status === 'failed' || status === 'stopped' || status === 'exited') {
      const changed = available || sessions.length > 0;
      available = false;
      sessions = [];
      currentId = null;
      tracks.clear();
      activity.clear();
      art.clear();
      for (const [key, entry] of waiting) {
        clearTimeout(entry.timer);
        entry.resolve({ ok: false, error: 'unavailable' });
        waiting.delete(key);
      }
      if (changed) emit();
    }
    try { onStatus(status, info); } catch { /* ignore */ }
  }

  function getState({ art: withArt = true } = {}) {
    const f = pickFeatured(sessions, currentId, activity);
    let featured = null;
    if (f) {
      featured = { ...f, hasArt: art.has(f.id) };
      if (withArt) featured.artDataUrl = art.get(f.id) || null;
    }
    return { available, featured, sessions: sessions.map((s) => ({ ...s })) };
  }

  function getArt(id) {
    return art.get(id) || null;
  }

  function control(cmd, id, extra = {}) {
    if (!COMMANDS.has(cmd)) return Promise.resolve({ ok: false, error: 'bad-command' });
    let target = id;
    if (target === undefined || target === null || target === '') {
      const f = pickFeatured(sessions, currentId, activity);
      target = f ? f.id : null;
    }
    if (typeof target !== 'string' || !sessions.some((s) => s.id === target)) {
      return Promise.resolve({ ok: false, error: 'no-session' });
    }
    const message = { cmd, id: target };
    if (cmd === 'seek') {
      const position = Number(extra && extra.position);
      if (!Number.isFinite(position) || position < 0 || position > 1e6) {
        return Promise.resolve({ ok: false, error: 'bad-position' });
      }
      message.position = position;
    }
    if (!helper) return Promise.resolve({ ok: false, error: 'unavailable' });
    seq = (seq + 1) % 1e9;
    message.seq = seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(message.seq);
        resolve({ ok: false, error: 'timeout' });
      }, RESULT_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      waiting.set(message.seq, { resolve, timer });
      if (!helper.send(message)) {
        waiting.delete(message.seq);
        clearTimeout(timer);
        resolve({ ok: false, error: 'unavailable' });
      }
    });
  }

  function seek(id, position) {
    return control('seek', id, { position });
  }

  function start() {
    if (!helper) {
      const opts = { name: 'media', script, onMessage: handleMessage, onStatus: handleStatus };
      if (spawnImpl) opts.spawnImpl = spawnImpl;
      helper = createHelperImpl(opts);
    }
    helper.start();
  }

  function stop() {
    if (helper) helper.stop();
  }

  return { start, stop, getState, getArt, control, seek, handleMessage, get helper() { return helper; } };
}

module.exports = { createMedia, pickFeatured, friendlyApp, normalizeSession, SCRIPT };
