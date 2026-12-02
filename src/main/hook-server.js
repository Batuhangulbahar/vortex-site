'use strict';

// Local HTTP endpoint for Claude Code http hooks and Codex command hooks (curl). Binds 127.0.0.1
// only. Electron-free.

const http = require('node:http');
const crypto = require('node:crypto');
const { normalizeCodexEvent } = require('./codex-events');

const HOST = '127.0.0.1';
const HOOK_PATH = '/vortex2-hook';
const CODEX_HOOK_PATH = '/vortex2-hook/codex';
// reply (Vortex2): Claude Code's asyncRewake Stop hook (curl) waits here for a message typed in the
// island. The answer text wakes Claude in the same terminal session; an empty answer means "none".
const REPLY_PATH = '/vortex2-hook/reply';
const REPLY_WAIT_MS = 580 * 1000; // the hook's curl gives up at 590 s
const REPLY_MAX = 8000;
const HEALTH_PATH = '/vortex-health';
// limits: the statusline tap posts Claude Code's status-line JSON here.
const STATUSLINE_PATH = '/vortex-statusline';
const STATUSLINE_BODY_LIMIT = 256 * 1024;
const SPOTIFY_CALLBACK_PATH = '/spotify-callback';
const CALLBACK_TIMEOUT_MS = 15000;
const BODY_LIMIT = 1024 * 1024;
const PORT_TRIES = 20;
// Codex: while Vortex holds a PermissionRequest, Codex's own prompt stays hidden, and its hook
// times out at 60 s (curl gives up at 55 s), so Vortex never holds a Codex request longer.
const CODEX_MAX_WAIT_S = 50;
const ROUTES = ['claude', 'codex'];
const DENY_MESSAGE = { claude: 'Denied from Vortex', codex: 'Denied in Vortex' };

function readVersion() {
  try {
    return require('../../package.json').version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = readVersion();

// Hash both sides so timingSafeEqual never sees different lengths.
function tokenMatches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function sendEmpty(res, status) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { 'Content-Length': '0' });
  res.end();
}

function sendJson(res, status, data) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

// The Spotify OAuth redirect lands here in the user's browser. spotify.handleCallback(req.url) answers
// with its own localized page ({status, html, headers}); these pages are only the fallback.
// No page ever echoes request data.
const CALLBACK_PAGES = {
  ok: ['Spotify connected', 'Spotify is connected to Vortex. You can close this tab.', "Spotify Vortex'a bağlandı. Bu sekmeyi kapatabilirsin."],
  fail: ['Spotify not connected', 'Vortex could not finish connecting Spotify. Try again from Vortex settings.',
    'Vortex, Spotify bağlantısını tamamlayamadı. Vortex ayarlarından yeniden dene.']
};

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
};

function sendHtml(res, status, html, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const headers = {};
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(k) && !/[\r\n]/.test(v)) headers[k] = v;
    }
  }
  // Our security headers always win over anything the handler returned.
  Object.assign(headers, PAGE_HEADERS, { 'Content-Length': String(Buffer.byteLength(html)) });
  res.writeHead(status, headers);
  res.end(html);
}

function sendCallbackPage(res, status, kind) {
  const [title, en, tr] = CALLBACK_PAGES[kind];
  const body = `<!doctype html><html><head><meta charset="utf-8"><title>Vortex - ${title}</title>` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{font:16px system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;' +
    'min-height:90vh;margin:0}main{max-width:28rem;padding:1.5rem;text-align:center}p{opacity:.85}</style></head>' +
    `<body><main><h1>Vortex</h1><p>${en}</p><p>${tr}</p></main></body></html>`;
  sendHtml(res, status, body);
}

function hasState(rawUrl) {
  try {
    const state = new URL(rawUrl || '/', 'http://127.0.0.1').searchParams.get('state');
    return typeof state === 'string' && state.length > 0 && state.length <= 4096;
  } catch {
    return false;
  }
}

// Serves the handler's answer: a {status, html} page, or a plain ok/error result.
function sendCallbackResult(res, result) {
  if (result && typeof result === 'object' && typeof result.html === 'string' && result.html &&
      Number.isInteger(result.status) && result.status >= 200 && result.status < 600) {
    sendHtml(res, result.status, result.html, result.headers);
    return;
  }
  const ok = result === true || (Boolean(result) && typeof result === 'object' && !result.error && result.ok !== false &&
    !(Number.isInteger(result.status) && result.status >= 400));
  sendCallbackPage(res, ok ? 200 : 400, ok ? 'ok' : 'fail');
}

// The same JSON answers both Claude Code and Codex (Codex reads the identical shape).
function decisionBody(behavior, agent = 'claude') {
  const decision = { behavior };
  if (behavior === 'deny') decision.message = DENY_MESSAGE[agent] || DENY_MESSAGE.claude;
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

// onStatusline(body, raw): a status-line payload (called after the 204 has gone out).
// onHookEvent(event): every hook event after the store saw it (Codex events already normalized).
// onDecision(agent, behavior): an Allow or Deny given in Vortex reached the agent (timeouts and
// answers given in the terminal never call it).
function createHookServer({ store, getConfig, onDecisionNeeded, onSpotifyCallback, onStatusline, onHookEvent, onDecision, onReplyChange } = {}) {
  const held = new Map(); // pending id -> { res, timer, agent }
  const replies = new Map(); // reply (Vortex2): session id -> { res, timer, since }
  let server = null;
  let port = null;

  function config() {
    try {
      return getConfig() || {};
    } catch {
      return {};
    }
  }

  function settle(id) {
    const entry = held.get(id);
    if (!entry) return null;
    held.delete(id);
    clearTimeout(entry.timer);
    return entry;
  }

  function holdPermission(body, res, { agent = 'claude' } = {}) {
    const cfg = config();
    const value = Number(cfg.permissionWaitSeconds);
    let seconds = Math.max(0, Number.isFinite(value) ? value : 120);
    if (agent === 'codex') seconds = Math.min(seconds, CODEX_MAX_WAIT_S);
    const waitMs = seconds * 1000;
    const pending = store.addPending(body, waitMs);
    const timer = setTimeout(() => {
      // Timeout: empty 200 lets the agent fall back to its own prompt.
      if (!settle(pending.id)) return;
      store.resolvePending(pending.id, { keepWaiting: true });
      sendEmpty(res, 200);
    }, waitMs);
    held.set(pending.id, { res, timer, agent });
    res.on('close', () => {
      if (res.writableFinished) return;
      // The client gave up (user interrupted Claude Code); no Stop follows, so the turn is over.
      if (settle(pending.id)) store.resolvePending(pending.id, { toStatus: 'idle' });
    });
    if (typeof onDecisionNeeded === 'function') {
      try {
        onDecisionNeeded(pending);
      } catch {
        // UI callback errors must never break the hook response.
      }
    }
  }

  // ---- reply (Vortex2) ----
  function replyChanged() {
    if (typeof onReplyChange === 'function') {
      try { onReplyChange(); } catch { /* observers never break the answer */ }
    }
  }

  function releaseReply(sessionId, text) {
    const entry = replies.get(sessionId);
    if (!entry) return false;
    replies.delete(sessionId);
    clearTimeout(entry.timer);
    if (!entry.res.writableEnded) {
      const body = Buffer.from(text || '', 'utf8');
      entry.res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
      entry.res.end(body);
    }
    replyChanged();
    return true;
  }

  function holdReply(req, res) {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= BODY_LIMIT) chunks.push(c); });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      const sid = body && typeof body.session_id === 'string' ? body.session_id.slice(0, 200) : '';
      if (!sid || size > BODY_LIMIT) { sendEmpty(res, 400); return; }
      releaseReply(sid, ''); // an older wait for this session gives way
      const entry = { res, since: Date.now(), timer: setTimeout(() => releaseReply(sid, ''), REPLY_WAIT_MS) };
      replies.set(sid, entry);
      res.on('close', () => {
        if (replies.get(sid) === entry) {
          replies.delete(sid);
          clearTimeout(entry.timer);
          replyChanged();
        }
      });
      replyChanged();
    });
    req.on('error', () => sendEmpty(res, 400));
  }

  // Sends text typed in the island to the waiting session. false: nobody waits for that session.
  function reply(sessionId, text) {
    const t = String(text || '').trim().slice(0, REPLY_MAX);
    if (!t || !replies.has(sessionId)) return false;
    return releaseReply(sessionId, t);
  }

  function waitingReplies() {
    return [...replies.keys()];
  }

  function processBody(raw, res, agent) {
    const body = agent === 'codex' ? normalizeCodexEvent(raw) : { ...raw, agent: 'claude' };
    const isPermission = body.hook_event_name === 'PermissionRequest';
    // reply (Vortex2): the user typed in the terminal or the session ended: the island reply is moot.
    if (body.session_id && (body.hook_event_name === 'UserPromptSubmit' || body.hook_event_name === 'SessionEnd')) {
      releaseReply(body.session_id, '');
    }
    try {
      store.handle(body);
    } catch {
      // A store bug must not block Claude Code; answer with "no decision".
      sendEmpty(res, 200);
      return;
    }
    if (typeof onHookEvent === 'function') {
      try {
        onHookEvent(body);
      } catch {
        // observers never break the hook response
      }
    }
    if (!isPermission || !config().answerPermissions || !body.session_id) {
      sendEmpty(res, 200);
      return;
    }
    holdPermission(body, res, { agent });
  }

  function readBody(req, res, agent) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > BODY_LIMIT) {
      res.setHeader('Connection', 'close');
      sendEmpty(res, 413);
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        tooLarge = true;
        chunks.length = 0;
        res.setHeader('Connection', 'close');
        sendEmpty(res, 413);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, ''));
      } catch {
        sendEmpty(res, 400);
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendEmpty(res, 400);
        return;
      }
      processBody(body, res, agent);
    });
    req.on('error', () => sendEmpty(res, 400));
  }

  // limits: answers 204 at once (the tap must never slow the status line down), then hands the
  // parsed payload to main. Invalid JSON is dropped quietly.
  function readStatusline(req, res) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > STATUSLINE_BODY_LIMIT) {
      res.setHeader('Connection', 'close');
      sendEmpty(res, 413);
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > STATUSLINE_BODY_LIMIT) {
        tooLarge = true;
        chunks.length = 0;
        res.setHeader('Connection', 'close');
        sendEmpty(res, 413);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      sendEmpty(res, 204);
      const raw = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
      setImmediate(() => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          return;
        }
        if (!body || typeof body !== 'object' || Array.isArray(body) || typeof onStatusline !== 'function') return;
        try {
          onStatusline(body, raw);
        } catch {
          // a consumer bug must never reach the tap
        }
      });
    });
    req.on('error', () => sendEmpty(res, 400));
  }

  // GET /spotify-callback?code=..&state=.. (no token: the browser cannot send one). The Spotify
  // module checks `state` against its own pending PKCE login; a request without a state never
  // reaches it.
  async function spotifyCallback(req, res) {
    req.resume();
    if (!hasState(req.url) || typeof onSpotifyCallback !== 'function') {
      sendCallbackPage(res, 400, 'fail');
      return;
    }
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => onSpotifyCallback(req.url)),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ error: 'timeout' }), CALLBACK_TIMEOUT_MS);
        })
      ]);
      sendCallbackResult(res, result);
    } catch {
      sendCallbackPage(res, 400, 'fail');
    } finally {
      clearTimeout(timer);
    }
  }

  function onRequest(req, res) {
    const url = (req.url || '').split('?')[0];
    if (req.method === 'GET' && url === HEALTH_PATH) {
      sendJson(res, 200, { ok: true, app: 'vortex', version: VERSION, routes: ROUTES.slice() });
      return;
    }
    if (req.method === 'GET' && url === SPOTIFY_CALLBACK_PATH) {
      spotifyCallback(req, res);
      return;
    }
    if (req.method === 'POST' && url === STATUSLINE_PATH) {
      if (!tokenMatches(req.headers['x-vortex-token'], config().token)) {
        sendEmpty(res, 401);
        req.resume();
        return;
      }
      readStatusline(req, res);
      return;
    }
    if (req.method === 'POST' && url === REPLY_PATH) {
      if (!tokenMatches(req.headers['x-vortex-token'], config().token)) {
        sendEmpty(res, 401);
        req.resume();
        return;
      }
      holdReply(req, res);
      return;
    }
    const agent = url === HOOK_PATH ? 'claude' : url === CODEX_HOOK_PATH ? 'codex' : null;
    if (req.method !== 'POST' || !agent) {
      sendEmpty(res, 404);
      req.resume();
      return;
    }
    if (!tokenMatches(req.headers['x-vortex-token'], config().token)) {
      sendEmpty(res, 401);
      req.resume();
      return;
    }
    readBody(req, res, agent);
  }

  function listenOnce(srv, p) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        srv.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.removeListener('error', onError);
        resolve(srv.address().port);
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(p, HOST);
    });
  }

  async function start(startPort) {
    if (server) return port;
    const base = Number(startPort) || 0;
    const srv = http.createServer(onRequest);
    srv.on('clientError', (err, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
      else socket.destroy();
    });
    const tries = base === 0 ? 0 : PORT_TRIES;
    let lastError = null;
    for (let i = 0; i <= tries; i += 1) {
      try {
        port = await listenOnce(srv, base + i);
        server = srv;
        srv.on('error', () => {});
        return port;
      } catch (err) {
        lastError = err;
        if (err.code !== 'EADDRINUSE') break;
      }
    }
    throw lastError;
  }

  function stop() {
    for (const sid of [...replies.keys()]) releaseReply(sid, '');
    for (const id of [...held.keys()]) {
      const entry = settle(id);
      store.resolvePending(id, { keepWaiting: true });
      sendEmpty(entry.res, 200);
    }
    const srv = server;
    server = null;
    port = null;
    if (!srv) return Promise.resolve();
    return new Promise((resolve) => {
      srv.close(() => resolve());
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    });
  }

  function decide(id, behavior) {
    if (behavior !== 'allow' && behavior !== 'deny') return false;
    const entry = settle(id);
    if (!entry) return false;
    store.resolvePending(id);
    sendJson(entry.res, 200, decisionBody(behavior, entry.agent));
    if (typeof onDecision === 'function') {
      try {
        onDecision(entry.agent, behavior);
      } catch {
        // observers never break the answer
      }
    }
    return true;
  }

  return {
    start,
    stop,
    decide,
    reply,
    waitingReplies,
    get port() {
      return port;
    }
  };
}

module.exports = {
  createHookServer,
  tokenMatches,
  decisionBody,
  HOOK_PATH,
  CODEX_HOOK_PATH,
  REPLY_PATH,
  CODEX_MAX_WAIT_S,
  HEALTH_PATH,
  STATUSLINE_PATH,
  STATUSLINE_BODY_LIMIT,
  SPOTIFY_CALLBACK_PATH,
  BODY_LIMIT
};
