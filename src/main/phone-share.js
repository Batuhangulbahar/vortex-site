'use strict';

// phone: the LAN share behind the Drawer's Phone button. A plain Node http server bound to one LAN
// IPv4 address on a random port, reachable only under a random 128-bit token path. It serves the
// phone page, streams drawer-referenced files for download and takes multipart uploads into
// Downloads\Vortex. Electron-free: main hands in the drawer list, the downloads folder and the
// callbacks. The URL and the token are never written to the console, the journal or any file.

const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const nodeHttp = require('node:http');
const { parseContentType, createMultipartParser } = require('./multipart');
const { renderPage, pickLang } = require('./phone-page');

const IDLE_MS = 10 * 60 * 1000;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 10;
const DOWNLOADS_DIR = 'Vortex2';
const PROGRESS_EVERY_MS = 250;
const BODY_SLACK = 64 * 1024; // headers and boundaries around the files
const MAX_NAME = 120;
const CLAIM_TRIES = 1000;
// Explorer runs these on view/open; an uploaded one becomes plain text.
const SHELL_EXEC_EXT = ['lnk', 'url', 'scf', 'library-ms', 'settingcontent-ms', 'pif', 'website', 'desklink', 'hta'];
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const ID_RE = /^[0-9a-f]{6,32}$/;
const MOTW = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet\r\n';

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'"
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Non-internal IPv4 addresses, link-local (169.254.*) excluded, in a stable order.
function lanAddresses(interfaces = os.networkInterfaces()) {
  const out = [];
  if (!isObj(interfaces)) return out;
  for (const [name, list] of Object.entries(interfaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!isObj(info) || info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      const address = typeof info.address === 'string' ? info.address : '';
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address) || address.startsWith('169.254.')) continue;
      out.push({ name, address });
    }
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  return out;
}

// Hash both sides so timingSafeEqual never sees different lengths.
function tokenMatches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// Splits 'photo.jpg' into ['photo', '.jpg']; names without a usable extension keep it all as base.
function splitExt(name) {
  const at = name.lastIndexOf('.');
  if (at <= 0 || at === name.length - 1 || name.length - at > 24) return [name, ''];
  return [name.slice(0, at), name.slice(at)];
}

// A file name that is safe to create under Downloads\Vortex and to show in the Drawer.
function sanitizeName(name) {
  let s = typeof name === 'string' ? name : '';
  s = s.split(/[\\/]/).pop();
  s = s.normalize('NFC');
  // C0/C1 controls and the invisible / bidi characters that can disguise an extension.
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  s = s.replace(/[<>:"/\\|?*]/g, '');
  s = s.replace(/\s+/g, ' ');
  s = s.replace(/^[. ]+|[. ]+$/g, '');
  if (RESERVED.test(s)) s = '_' + s;
  const [, ext] = splitExt(s);
  if (ext && SHELL_EXEC_EXT.includes(ext.slice(1).toLowerCase())) s += '.txt';
  if (Array.from(s).length > MAX_NAME) {
    const [base, ext2] = splitExt(s);
    const extChars = Array.from(ext2);
    const room = Math.max(1, MAX_NAME - extChars.length);
    s = Array.from(base).slice(0, room).join('').replace(/[. ]+$/g, '') + ext2;
  }
  return s || 'dosya';
}

// The n-th candidate for a name: 'photo.jpg', 'photo (2).jpg', 'photo (3).jpg', …
function nthName(name, n) {
  if (n <= 1) return name;
  const [base, ext] = splitExt(name);
  return `${base} (${n})${ext}`;
}

// The first candidate for which exists(fullPath) is false.
function uniqueName(dir, name, exists) {
  const probe = typeof exists === 'function' ? exists : (p) => nodeFs.existsSync(p);
  for (let n = 1; n <= CLAIM_TRIES; n += 1) {
    const candidate = nthName(name, n);
    if (!probe(path.join(dir, candidate))) return candidate;
  }
  return `${splitExt(name)[0]} (${crypto.randomBytes(4).toString('hex')})${splitExt(name)[1]}`;
}

// The ASCII part of Content-Disposition: nothing outside 0x20-0x7E and no quote, backslash or
// semicolon, so no header injection is possible.
function asciiName(name) {
  let out = '';
  for (const ch of name) {
    const code = ch.codePointAt(0);
    out += code < 0x20 || code > 0x7e || ch === '"' || ch === '\\' || ch === ';' ? '_' : ch;
  }
  return out || 'file';
}

function contentDisposition(name) {
  return `attachment; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// The QR modules for the renderer (it draws them with DOM APIs; no HTML string crosses).
function qrModules(url) {
  const qrcode = require('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount();
  const rows = Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => (qr.isDark(r, c) ? '1' : '0')).join(''));
  return { size, rows };
}

// Callbacks: onUpload(finalPath) per saved file; onProgress({ name, received, total }) at most every
// 250 ms; onEvict({ done, error }) once per upload batch, after its response (main counts Drawer
// evictions in onUpload and reports them here); onStop(reason) when the share has stopped.
function createPhoneServer({
  getFiles,
  downloadsDir,
  onUpload,
  onProgress,
  onStop,
  onEvict,
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  randomBytes = crypto.randomBytes,
  idleMs = IDLE_MS,
  http = nodeHttp,
  fs = nodeFs,
  maxFileBytes = MAX_FILE_BYTES,
  maxFiles = MAX_FILES,
  hostname = null
} = {}) {
  const files = typeof getFiles === 'function' ? getFiles : () => [];
  let server = null;
  let host = null;
  let port = null;
  let token = null;
  let url = null;
  let running = false;
  let requests = 0;
  let lastActivity = 0;
  let idleTimer = null;
  let upload = null; // { active, name, received, total }
  let stopPending = null;
  let stopping = null; // the Promise of a stop in progress

  function call(fn, ...args) {
    if (typeof fn !== 'function') return;
    try {
      fn(...args);
    } catch {
      // callbacks never break the server
    }
  }

  function clearIdle() {
    if (idleTimer) timers.clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdle(ms) {
    idleTimer = timers.setTimeout(onIdle, ms);
    if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
  }

  // The timer is armed once; when it fires it looks at the last activity and either re-arms for
  // the remainder or stops, so a download streaming thousands of chunks never churns timers.
  function onIdle() {
    idleTimer = null;
    if (!running) return;
    const left = lastActivity + idleMs - now();
    if (left > 0) armIdle(left);
    else stop('idle');
  }

  // Every request, upload chunk and progress tick restarts the idle clock.
  function touch() {
    if (!running) return;
    lastActivity = now();
    if (!idleTimer) armIdle(idleMs);
  }

  function headers(extra) {
    return Object.assign({}, BASE_HEADERS, extra || {});
  }

  function sendEmpty(res, status, extra) {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(status, headers(Object.assign({ 'Content-Length': '0' }, extra || {})));
    res.end();
  }

  function sendHtml(res, status, html, headOnly) {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(status, headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(Buffer.byteLength(html)) }));
    res.end(headOnly ? undefined : html);
  }

  function redirect(res, query) {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(303, headers({ Location: `/s/${token}/${query}`, 'Content-Length': '0' }));
    res.end();
  }

  function servePage(req, res, headOnly) {
    let query = null;
    try {
      query = new URL(req.url, 'http://x').search;
    } catch {
      query = null;
    }
    let list;
    try {
      list = files();
    } catch {
      list = [];
    }
    const html = renderPage({
      lang: pickLang(req.headers['accept-language']),
      files: list,
      status: { hostname: hostname || os.hostname() },
      maxFiles,
      maxMb: Math.round(maxFileBytes / (1024 * 1024)),
      query
    });
    sendHtml(res, 200, html, headOnly);
  }

  // Size and type come from the open descriptor, never from the drawer snapshot.
  function serveDownload(req, res, id, headOnly) {
    if (!ID_RE.test(id)) return sendEmpty(res, 404);
    let list;
    try {
      list = files();
    } catch {
      list = [];
    }
    const f = Array.isArray(list) ? list.find((it) => it && it.id === id && it.kind === 'file' && typeof it.path === 'string') : null;
    if (!f) return sendEmpty(res, 404);
    let fd;
    try {
      fd = fs.openSync(f.path, 'r');
    } catch {
      return sendEmpty(res, 404);
    }
    let st;
    try {
      st = fs.fstatSync(fd);
    } catch {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      return sendEmpty(res, 404);
    }
    if (!st.isFile()) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      return sendEmpty(res, 404);
    }
    const name = typeof f.name === 'string' && f.name ? f.name : path.basename(f.path);
    res.writeHead(200, headers({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(st.size),
      'Accept-Ranges': 'none',
      'Content-Disposition': contentDisposition(name)
    }));
    if (headOnly) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      res.end();
      return undefined;
    }
    if (st.size === 0) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      res.end();
      return undefined;
    }
    const stream = fs.createReadStream(null, { fd, autoClose: true });
    let sent = 0;
    stream.on('data', (chunk) => {
      sent += chunk.length;
      touch();
    });
    stream.on('error', () => res.destroy());
    stream.on('end', () => {
      if (sent !== st.size) res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return undefined;
  }

  function wantsHtml(req) {
    const accept = req.headers.accept;
    return typeof accept === 'string' && accept.includes('text/html');
  }

  // Claims a final name next to the .part with O_EXCL, so two uploads of the same name never
  // overwrite each other, then moves the part there and marks it as coming from the network.
  function finalizePart(partPath, name) {
    let final = null;
    for (let n = 1; n <= CLAIM_TRIES && !final; n += 1) {
      const candidate = path.join(downloadsDir, nthName(name, n));
      try {
        const fd = fs.openSync(candidate, 'wx');
        fs.closeSync(fd);
        final = candidate;
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;
      }
    }
    if (!final) throw new Error('no free name');
    fs.renameSync(partPath, final);
    // Mark-of-the-web is an NTFS stream: elsewhere "x:Zone.Identifier" would be a stray second file.
    if (process.platform === 'win32') try {
      fs.writeFileSync(final + ':Zone.Identifier', MOTW);
    } catch {
      // not NTFS (EINVAL/ENOENT): SmartScreen then treats it like a browser download anyway
    }
    return final;
  }

  function handleUpload(req, res) {
    const ct = parseContentType(req.headers['content-type']);
    if (!ct || ct.type !== 'multipart/form-data' || !ct.boundary) return sendEmpty(res, 415, { Connection: 'close' });
    const lenHeader = req.headers['content-length'];
    if (lenHeader === undefined || !/^\d+$/.test(String(lenHeader))) return sendEmpty(res, 411, { Connection: 'close' });
    const total = Number(lenHeader);
    if (total > maxFiles * maxFileBytes + BODY_SLACK) return sendEmpty(res, 413, { Connection: 'close' });
    if (upload && upload.active) {
      if (wantsHtml(req)) return redirect(res, '?error=busy');
      return sendEmpty(res, 503, { 'Retry-After': '5', Connection: 'close' });
    }

    upload = { active: true, name: '', received: 0, total };
    let error = null;
    let done = 0;
    let aborted = false;
    let started = false;
    let lastProgress = 0;
    let current = null; // { stream, partPath, dropped }
    const pending = [];

    const progress = (force) => {
      const at = now();
      if (!force && at - lastProgress < PROGRESS_EVERY_MS) return;
      lastProgress = at;
      touch();
      call(onProgress, { name: upload.name, received: upload.received, total });
    };

    // Windows refuses to unlink an open file, so the .part goes once the stream has closed.
    const dropPart = (part) => {
      if (!part || part.dropped) return;
      part.dropped = true;
      const unlink = () => {
        try { fs.unlinkSync(part.partPath); } catch { /* ignore */ }
      };
      if (part.stream.closed) unlink();
      else {
        part.stream.once('close', unlink);
        try { part.stream.destroy(); } catch { /* ignore */ }
      }
    };

    const parser = createMultipartParser({
      boundary: ct.boundary,
      maxParts: maxFiles,
      maxFileBytes,
      onPart(info) {
        // A form sent with no file chosen still carries one part with filename="" and no bytes:
        // nothing to save (it must not become an empty 'dosya' in Downloads and the Drawer).
        if (!info.filename || aborted) return null;
        const name = sanitizeName(info.filename);
        upload.name = name;
        if (!started) {
          started = true;
          touch();
          call(onProgress, { name, received: 0, total });
          lastProgress = now();
        }
        try {
          fs.mkdirSync(downloadsDir, { recursive: true });
        } catch {
          // the write stream below reports it
        }
        const partPath = path.join(downloadsDir, `.vortex-${randomBytes(4).toString('hex')}.part`);
        let stream;
        try {
          stream = fs.createWriteStream(partPath, { flags: 'wx' });
        } catch {
          error = error || 'failed';
          return null;
        }
        const part = { stream, partPath, dropped: false };
        current = part;
        pending.push(new Promise((resolve) => {
          stream.on('error', () => {
            error = error || 'failed';
          });
          // The descriptor is closed at 'close', not at 'finish'; renaming an open file fails on Windows.
          stream.on('close', () => {
            if (aborted || part.dropped || stream.errored || !stream.writableFinished) {
              dropPart(part);
              return resolve();
            }
            try {
              const final = finalizePart(partPath, name);
              done += 1;
              call(onUpload, final);
            } catch {
              error = error || 'failed';
              dropPart(part);
            }
            return resolve();
          });
        }));
        return stream;
      },
      onError(code) {
        error = error || code;
        // Only the part still being written is dropped; parts the parser already ended are kept.
        if (current && !current.stream.writableEnded) dropPart(current);
      },
      onDone() {
        // the response goes out once the request body has fully arrived (parser 'finish')
      }
    });

    const settle = () => {
      Promise.allSettled(pending).then(() => {
        if (!aborted) {
          if (error) redirect(res, `?error=${encodeURIComponent(error)}`);
          else redirect(res, `?done=${done}`);
        }
        upload = null;
        // The batch is over (after the 303): main reports, once, the Drawer entries it had to
        // evict while adding this batch's files in onUpload.
        call(onEvict, { done, error: aborted ? 'aborted' : error });
        if (stopPending) {
          const reason = stopPending;
          stopPending = null;
          stop(reason);
        }
      });
    };

    req.on('data', (chunk) => {
      upload.received += chunk.length;
      touch();
      if (started) progress(false);
    });
    req.on('aborted', () => {
      aborted = true;
      dropPart(current);
    });
    req.on('error', () => {
      aborted = true;
      dropPart(current);
    });
    parser.on('error', () => {
      error = error || 'failed';
    });
    parser.on('finish', settle);
    res.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
        dropPart(current);
        if (!parser.writableEnded) parser.end();
      }
    });
    req.pipe(parser);
    return undefined;
  }

  function onRequest(req, res) {
    try {
      route(req, res);
    } catch {
      sendEmpty(res, 404);
    }
  }

  function route(req, res) {
    if (!running || !token) return sendEmpty(res, 404);
    if (req.headers.host !== `${host}:${port}`) return sendEmpty(res, 404);
    let pathname;
    try {
      pathname = new URL(req.url, 'http://x').pathname;
    } catch {
      return sendEmpty(res, 404);
    }
    const parts = pathname.split('/');
    // '/s/<token>/' → ['', 's', token, '']; the trailing slash of the page URL is kept as an empty part.
    if (parts.length < 3 || parts[0] !== '' || parts[1] !== 's' || !tokenMatches(parts[2], token)) return sendEmpty(res, 404);
    requests += 1;
    touch();
    const rest = parts.slice(3);
    const method = req.method;
    const headOnly = method === 'HEAD';
    if (rest.length === 1 && rest[0] === '' && (method === 'GET' || headOnly)) return servePage(req, res, headOnly);
    if (rest.length === 2 && rest[0] === 'f' && rest[1] && (method === 'GET' || headOnly)) return serveDownload(req, res, rest[1], headOnly);
    if (rest.length === 1 && rest[0] === 'u' && method === 'POST') return handleUpload(req, res);
    return sendEmpty(res, 404);
  }

  function start({ host: wanted } = {}) {
    if (running) return Promise.reject(new Error('already running'));
    if (stopping) return stopping.then(() => start({ host: wanted }));
    if (typeof wanted !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(wanted)) return Promise.reject(new Error('host required'));
    return new Promise((resolve, reject) => {
      const srv = http.createServer(onRequest);
      srv.on('error', (err) => {
        if (running) return;
        srv.removeAllListeners();
        try { srv.close(); } catch { /* ignore */ }
        reject(err);
      });
      srv.listen(0, wanted, () => {
        const addr = srv.address();
        server = srv;
        host = wanted;
        port = addr && typeof addr === 'object' ? addr.port : null;
        token = randomBytes(16).toString('hex');
        url = `http://${host}:${port}/s/${token}/`;
        running = true;
        requests = 0;
        stopPending = null;
        touch();
        resolve({ url, host, port, token, expiresAt: lastActivity + idleMs });
      });
    });
  }

  // Stops the share. During an upload the stop waits for the upload to finish, then completes.
  function stop(reason = 'user') {
    if (!running) return Promise.resolve(false);
    if (upload && upload.active) {
      stopPending = reason;
      return Promise.resolve(false);
    }
    running = false;
    clearIdle();
    const srv = server;
    server = null;
    token = null;
    url = null;
    stopping = new Promise((resolve) => {
      let finished = false;
      const end = () => {
        if (finished) return;
        finished = true;
        stopping = null;
        resolve(true);
      };
      try {
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
        srv.close(end);
      } catch {
        end();
      }
      // close() waits for the listening socket only once connections are gone; never hang on it.
      const guard = timers.setTimeout(end, 2000);
      if (guard && typeof guard.unref === 'function') guard.unref();
    });
    call(onStop, reason);
    return stopping;
  }

  function getState() {
    return {
      running,
      url,
      host: running ? host : null,
      port: running ? port : null,
      expiresAt: running ? lastActivity + idleMs : null,
      requests,
      upload: upload ? { active: upload.active, name: upload.name, received: upload.received, total: upload.total } : null
    };
  }

  return {
    start,
    stop,
    touch,
    getState,
    get running() {
      return running;
    }
  };
}

module.exports = {
  createPhoneServer,
  lanAddresses,
  sanitizeName,
  uniqueName,
  qrModules,
  tokenMatches,
  contentDisposition,
  IDLE_MS,
  MAX_FILE_BYTES,
  MAX_FILES,
  DOWNLOADS_DIR,
  SHELL_EXEC_EXT
};
