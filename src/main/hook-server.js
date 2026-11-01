'use strict';

// Local HTTP endpoint for Claude Code http hooks. Binds 127.0.0.1 only. Electron-free.

const http = require('node:http');
const crypto = require('node:crypto');

const HOST = '127.0.0.1';
const HOOK_PATH = '/vortex-hook';
const HEALTH_PATH = '/vortex-health';
const BODY_LIMIT = 1024 * 1024;
const PORT_TRIES = 20;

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

function decisionBody(behavior) {
  const decision = { behavior };
  if (behavior === 'deny') decision.message = 'Denied from Vortex';
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

function createHookServer({ store, getConfig, onDecisionNeeded } = {}) {
  const held = new Map(); // pending id -> { res, timer }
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

  function holdPermission(body, res) {
    const cfg = config();
    const seconds = Number(cfg.permissionWaitSeconds);
    const waitMs = Math.max(0, Number.isFinite(seconds) ? seconds : 120) * 1000;
    const pending = store.addPending(body, waitMs);
    const timer = setTimeout(() => {
      // Timeout: empty 200 lets Claude Code fall back to its terminal prompt.
      if (!settle(pending.id)) return;
      store.resolvePending(pending.id, { keepWaiting: true });
      sendEmpty(res, 200);
    }, waitMs);
    held.set(pending.id, { res, timer });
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

  function processBody(body, res) {
    const isPermission = body.hook_event_name === 'PermissionRequest';
    try {
      store.handle(body);
    } catch {
      // A store bug must not block Claude Code; answer with "no decision".
      sendEmpty(res, 200);
      return;
    }
    if (!isPermission || !config().answerPermissions || !body.session_id) {
      sendEmpty(res, 200);
      return;
    }
    holdPermission(body, res);
  }

  function readBody(req, res) {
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
      processBody(body, res);
    });
    req.on('error', () => sendEmpty(res, 400));
  }

  function onRequest(req, res) {
    const url = (req.url || '').split('?')[0];
    if (req.method === 'GET' && url === HEALTH_PATH) {
      sendJson(res, 200, { ok: true, app: 'vortex', version: VERSION });
      return;
    }
    if (req.method !== 'POST' || url !== HOOK_PATH) {
      sendEmpty(res, 404);
      req.resume();
      return;
    }
    if (!tokenMatches(req.headers['x-vortex-token'], config().token)) {
      sendEmpty(res, 401);
      req.resume();
      return;
    }
    readBody(req, res);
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
    sendJson(entry.res, 200, decisionBody(behavior));
    return true;
  }

  return {
    start,
    stop,
    decide,
    get port() {
      return port;
    }
  };
}

module.exports = { createHookServer, tokenMatches, decisionBody, HOOK_PATH, HEALTH_PATH, BODY_LIMIT };
