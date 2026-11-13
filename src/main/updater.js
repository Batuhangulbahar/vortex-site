'use strict';

// update: asks GitHub for the latest Vortex release, compares it with the running version and,
// in a packaged build, downloads the installer into a temp folder and verifies its size and
// SHA-256. Electron-free: fetch, timers and fs are injected so the tests never touch the network.
// Never logs URLs or response bodies: log() receives a short code only.

const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readJsonObject, writeJsonAtomic } = require('./json-store');

const RELEASES_API = 'https://api.github.com/repos/batuhangulbahar2011-cpu/vortex-site/releases/latest';
const RELEASES_PAGE_PATH = '/batuhangulbahar2011-cpu/vortex-site/releases/';
const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/download/';
const FIRST_CHECK_MS = 30000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;
const MANUAL_MIN_MS = 60000;
const TIMEOUT_MS = 15000; // the API check only; never used for the installer download
const STALL_MS = 30000; // download: aborted when no byte arrives for 30 s (no total-duration limit)
const MAX_JSON_BYTES = 512 * 1024;
const MAX_HOPS = 5;
const PROGRESS_MS = 250;
const MIN_ASSET_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 400 * 1024 * 1024;
const ASSET_RE = /^Vortex-Setup-(\d{1,4})\.(\d{1,4})\.(\d{1,4})\.exe$/;
const FILE_NAME = 'update.json';
const VERSION_RE = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-([0-9A-Za-z.-]{1,24}))?$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ERRORS = ['offline', 'rate-limited', 'no-release', 'bad-release', 'download', 'verify', 'blocked'];

function parseVersion(s) {
  if (typeof s !== 'string') return null;
  const m = VERSION_RE.exec(s.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || null };
}

function versionString(v) {
  return `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ''}`;
}

function comparePre(a, b) {
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d) return d > 0 ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa[i] !== pb[i]) {
      return pa[i] > pb[i] ? 1 : -1;
    }
  }
  return 0;
}

function compareVersions(a, b) {
  const va = typeof a === 'string' ? parseVersion(a) : null;
  const vb = typeof b === 'string' ? parseVersion(b) : null;
  if (!va || !vb) return null;
  for (const k of ['major', 'minor', 'patch']) {
    if (va[k] !== vb[k]) return va[k] > vb[k] ? 1 : -1;
  }
  if (va.pre === vb.pre) return 0;
  if (va.pre === null) return 1; // a pre-release sorts below the release
  if (vb.pre === null) return -1;
  return comparePre(va.pre, vb.pre);
}

function safeUrl(u) {
  if (typeof u !== 'string') return null;
  try {
    return new URL(u);
  } catch {
    return null;
  }
}

// Redirect hops of the installer download: HTTPS on github.com or *.githubusercontent.com only.
function isAllowedDownloadUrl(u) {
  const url = safeUrl(u);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port !== '') return false;
  return url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com');
}

function isReleasePageUrl(u) {
  const url = safeUrl(u);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port !== '') return false;
  return url.hostname === 'github.com' && url.pathname.startsWith(RELEASES_PAGE_PATH);
}

function parseRelease(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (json.draft === true || json.prerelease === true) return null;
  const tagVersion = parseVersion(json.tag_name);
  if (!tagVersion || tagVersion.pre) return null;
  const version = versionString(tagVersion);
  if (!isReleasePageUrl(json.html_url)) return null;
  const assets = Array.isArray(json.assets) ? json.assets : [];
  let found = null;
  for (const a of assets) {
    if (!a || typeof a.name !== 'string') continue;
    const m = ASSET_RE.exec(a.name);
    if (!m) continue;
    if (`${Number(m[1])}.${Number(m[2])}.${Number(m[3])}` !== version) continue;
    found = a;
    break;
  }
  if (!found) return null;
  const size = found.size;
  if (!Number.isInteger(size) || size < MIN_ASSET_BYTES || size > MAX_ASSET_BYTES) return null;
  const url = found.browser_download_url;
  if (!isAllowedDownloadUrl(url) || !url.startsWith(RELEASE_DOWNLOAD_PREFIX)) return null;
  const digest = typeof found.digest === 'string' && DIGEST_RE.test(found.digest) ? found.digest : null;
  const publishedAt = typeof json.published_at === 'string' && json.published_at.length <= 40 ? json.published_at : null;
  return {
    version,
    tag: String(json.tag_name),
    pageUrl: json.html_url,
    publishedAt,
    asset: { name: found.name, size, url, digest }
  };
}

function codeError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

async function followRedirects(fetch, url, init = {}) {
  let current = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status === 0 || res.type === 'opaqueredirect') {
      // The runtime hid the Location: retry once following redirects, then check where it ended.
      const followed = await fetch(current, { ...init, redirect: 'follow' });
      if (!isAllowedDownloadUrl(followed.url || '')) throw codeError('redirect');
      return followed;
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null;
      if (!loc) throw codeError('redirect');
      let next;
      try {
        next = new URL(loc, current).toString();
      } catch {
        throw codeError('redirect');
      }
      if (!isAllowedDownloadUrl(next)) throw codeError('redirect');
      try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {}); } catch { /* ignore */ }
      current = next;
      continue;
    }
    return res;
  }
  throw codeError('redirect');
}

function header(res, name) {
  try {
    return res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) : null;
  } catch {
    return null;
  }
}

// Reads at most `limit` bytes; cancels the reader (and aborts) once the count passes it.
async function readLimited(res, limit, abort) {
  if (!res.body || typeof res.body.getReader !== 'function') throw codeError('bad-release');
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch { /* ignore */ }
      if (abort) abort();
      throw codeError('bad-release');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}

function createUpdater({
  currentVersion,
  fetch,
  dir = null,
  tmpDir,
  packaged = false,
  now = Date.now,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  fs = nodeFs,
  isEnabled = () => true,
  onChange = () => {},
  onAvailable = () => {},
  log = () => {}
} = {}) {
  const file = dir ? path.join(dir, FILE_NAME) : null;
  const saved = readJsonObject(file) || {};
  const persisted = {
    lastCheckAt: Number.isFinite(saved.lastCheckAt) ? saved.lastCheckAt : null,
    etag: typeof saved.etag === 'string' && saved.etag.length <= 200 ? saved.etag : null,
    latest: saved.latest ? parseStored(saved.latest) : null,
    notifiedVersion: typeof saved.notifiedVersion === 'string' ? saved.notifiedVersion : null,
    dismissedVersion: typeof saved.dismissedVersion === 'string' ? saved.dismissedVersion : null
  };
  let phase = 'idle';
  let error = null;
  let progress = null;
  let ready = null;
  let running = null;
  let notBefore = 0;
  let firstTimer = null;
  let intervalTimer = null;
  let downloadCtl = null;

  function parseStored(latest) {
    // Re-validate what was stored, through the same rules as a fresh API answer.
    if (!latest || typeof latest !== 'object' || !latest.asset) return null;
    return parseRelease({
      tag_name: latest.tag,
      html_url: latest.pageUrl,
      published_at: latest.publishedAt,
      assets: [{ name: latest.asset.name, size: latest.asset.size, browser_download_url: latest.asset.url, digest: latest.asset.digest }]
    });
  }

  function save() {
    if (!file) return;
    try {
      writeJsonAtomic(file, { version: 1, ...persisted });
    } catch {
      log('save');
    }
  }

  function isAvailable() {
    return Boolean(persisted.latest) && compareVersions(persisted.latest.version, currentVersion) === 1;
  }

  function changed() {
    try { onChange(); } catch { /* ignore */ }
  }

  function removeFile(f) {
    try {
      fs.unlinkSync(f);
    } catch {
      // EBUSY / EPERM / ENOENT (the installer may still hold its file): removed on a later start.
    }
  }

  function cleanTmp() {
    if (!tmpDir) return;
    let names = [];
    try {
      names = fs.readdirSync(tmpDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.endsWith('.part') || /^Vortex-Setup-.*\.exe$/.test(name)) removeFile(path.join(tmpDir, name));
    }
  }

  function tick() {
    if (!isEnabled()) return;
    if (now() < notBefore) return;
    check({ manual: false }).catch(() => {});
  }

  function start() {
    cleanTmp();
    stopTimers();
    firstTimer = timers.setTimeout(tick, FIRST_CHECK_MS);
    intervalTimer = timers.setInterval(tick, INTERVAL_MS);
    if (firstTimer && typeof firstTimer.unref === 'function') firstTimer.unref();
    if (intervalTimer && typeof intervalTimer.unref === 'function') intervalTimer.unref();
  }

  function stopTimers() {
    if (firstTimer) timers.clearTimeout(firstTimer);
    if (intervalTimer) timers.clearInterval(intervalTimer);
    firstTimer = null;
    intervalTimer = null;
  }

  function stop() {
    stopTimers();
    if (downloadCtl) downloadCtl.abort();
  }

  function wake() {
    if (!isEnabled()) return;
    if (persisted.lastCheckAt !== null && now() - persisted.lastCheckAt < INTERVAL_MS) return;
    if (now() < notBefore) return;
    check({ manual: false }).catch(() => {});
  }

  function settlePhase() {
    if (phase === 'downloading' || phase === 'ready') return;
    phase = error ? 'error' : isAvailable() ? 'available' : 'idle';
  }

  async function doCheck() {
    phase = 'checking';
    changed();
    let res;
    const ctl = new AbortController();
    try {
      const headers = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': `Vortex/${currentVersion}`,
        ...(persisted.etag ? { 'If-None-Match': persisted.etag } : {})
      };
      const signal = AbortSignal.any ? AbortSignal.any([ctl.signal, AbortSignal.timeout(TIMEOUT_MS)]) : ctl.signal;
      res = await fetch(RELEASES_API, { headers, signal, redirect: 'follow' });
    } catch {
      return finish('offline');
    }
    persisted.lastCheckAt = now();
    const status = res && res.status;
    if (status === 304) return finish(null);
    if (status === 404) {
      persisted.latest = null;
      return finish('no-release');
    }
    if (status === 403 || status === 429) {
      const reset = Number(header(res, 'x-ratelimit-reset'));
      notBefore = Math.max(now() + INTERVAL_MS, Number.isFinite(reset) ? reset * 1000 : 0);
      return finish('rate-limited');
    }
    if (status !== 200) return finish('offline');
    const len = Number(header(res, 'content-length'));
    if (Number.isFinite(len) && len > MAX_JSON_BYTES) {
      ctl.abort();
      return finish('bad-release');
    }
    let release;
    try {
      const buf = await readLimited(res, MAX_JSON_BYTES, () => ctl.abort());
      release = parseRelease(JSON.parse(new TextDecoder().decode(buf)));
    } catch {
      return finish('bad-release');
    }
    if (!release) return finish('bad-release');
    persisted.latest = release;
    const etag = header(res, 'etag');
    persisted.etag = typeof etag === 'string' && etag.length <= 200 ? etag : null;
    return finish(null);

    function finish(code) {
      error = code;
      if (code) log(code);
      if (ready && (!persisted.latest || ready.version !== persisted.latest.version)) {
        removeFile(ready.file);
        ready = null;
        if (phase === 'ready') phase = 'idle';
      }
      phase = ready ? 'ready' : 'idle';
      settlePhase();
      if (isAvailable() && persisted.notifiedVersion !== persisted.latest.version) {
        persisted.notifiedVersion = persisted.latest.version;
        save();
        try { onAvailable({ ...publicLatest() }); } catch { /* ignore */ }
      } else {
        save();
      }
      changed();
      return getState();
    }
  }

  function check({ manual = false } = {}) {
    if (running) return running;
    if (manual && persisted.lastCheckAt !== null && now() - persisted.lastCheckAt < MANUAL_MIN_MS) {
      return Promise.resolve(getState());
    }
    running = doCheck().finally(() => {
      running = null;
    });
    return running;
  }

  async function download() {
    if (!packaged || !isAvailable() || phase === 'downloading') return { error: 'invalid' };
    const latest = persisted.latest;
    const { asset } = latest;
    if (!ASSET_RE.test(asset.name)) return { error: 'invalid' };
    try {
      fs.mkdirSync(tmpDir, { recursive: true });
    } catch {
      return failDownload('download');
    }
    const finalFile = path.join(tmpDir, asset.name);
    const part = path.join(tmpDir, `${asset.name}.${crypto.randomBytes(4).toString('hex')}.part`);
    const ctl = new AbortController();
    downloadCtl = ctl;
    let stallTimer = null;
    let stalled = false;
    const arm = () => {
      if (stallTimer) timers.clearTimeout(stallTimer);
      stallTimer = timers.setTimeout(() => {
        stalled = true;
        ctl.abort();
      }, STALL_MS);
    };
    phase = 'downloading';
    error = null;
    progress = { received: 0, total: asset.size };
    changed();
    let fd = null;
    let lastProgress = 0;
    try {
      arm();
      const res = await followRedirects(fetch, asset.url, {
        headers: { Accept: 'application/octet-stream', 'User-Agent': `Vortex/${currentVersion}` },
        signal: ctl.signal
      });
      if (!res || res.status !== 200 || !res.body || typeof res.body.getReader !== 'function') throw codeError('download');
      const len = header(res, 'content-length');
      if (len !== null && len !== undefined && Number(len) !== asset.size) throw codeError('verify');
      const hash = asset.digest ? crypto.createHash('sha256') : null;
      fd = fs.openSync(part, 'w');
      const reader = res.body.getReader();
      let received = 0;
      const onAbort = () => { try { reader.cancel(); } catch { /* ignore */ } };
      ctl.signal.addEventListener('abort', onAbort, { once: true });
      for (;;) {
        const { done, value } = await reader.read();
        if (ctl.signal.aborted) throw codeError(stalled ? 'download' : 'aborted');
        if (done) break;
        arm();
        received += value.byteLength;
        if (received > asset.size) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw codeError('verify');
        }
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        fs.writeSync(fd, buf);
        if (hash) hash.update(buf);
        progress = { received, total: asset.size };
        if (now() - lastProgress >= PROGRESS_MS) {
          lastProgress = now();
          changed();
        }
      }
      fs.closeSync(fd);
      fd = null;
      if (received !== asset.size) throw codeError('verify');
      if (hash && `sha256:${hash.digest('hex')}` !== asset.digest) throw codeError('verify');
      removeFile(finalFile);
      fs.renameSync(part, finalFile);
      if (stallTimer) timers.clearTimeout(stallTimer);
      downloadCtl = null;
      ready = { version: latest.version, file: finalFile, size: asset.size };
      phase = 'ready';
      progress = null;
      changed();
      return { ok: true };
    } catch (err) {
      if (stallTimer) timers.clearTimeout(stallTimer);
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
      removeFile(part);
      downloadCtl = null;
      if (ctl.signal.aborted && !stalled) {
        // stop(): no error.
        phase = 'idle';
        progress = null;
        settlePhase();
        changed();
        return { error: 'aborted' };
      }
      const code = err && err.code === 'verify' ? 'verify' : 'download';
      return failDownload(code);
    }
  }

  function failDownload(code) {
    log(code);
    error = code;
    progress = null;
    phase = 'error';
    changed();
    return { error: code };
  }

  function installable() {
    if (!ready) return null;
    try {
      const st = fs.statSync(ready.file);
      if (st.isFile() && st.size === ready.size) return { file: ready.file, version: ready.version, size: ready.size };
    } catch { /* fall through */ }
    ready = null;
    if (phase === 'ready') {
      phase = 'idle';
      error = null;
      settlePhase();
    }
    return null;
  }

  function markBlocked() {
    error = 'blocked';
    changed();
  }

  function dismiss(version) {
    if (typeof version !== 'string' || !persisted.latest || version !== persisted.latest.version) return false;
    persisted.dismissedVersion = version;
    save();
    changed();
    return true;
  }

  function publicLatest() {
    const l = persisted.latest;
    return l ? { version: l.version, pageUrl: l.pageUrl, publishedAt: l.publishedAt } : null;
  }

  function getState() {
    const available = isAvailable();
    return {
      enabled: Boolean(isEnabled()),
      current: currentVersion,
      packaged: Boolean(packaged),
      phase,
      lastCheckAt: persisted.lastCheckAt,
      latest: publicLatest(),
      available,
      dismissed: Boolean(persisted.latest) && persisted.latest.version === persisted.dismissedVersion,
      progress: progress ? { received: progress.received, total: progress.total } : null,
      installing: false,
      error: ERRORS.includes(error) ? error : null
    };
  }

  // The latest page URL for main's "Open the release page" (already validated by parseRelease).
  function pageUrl() {
    return persisted.latest ? persisted.latest.pageUrl : null;
  }

  function flush() {
    save();
  }

  if (isAvailable()) phase = 'available';

  return { start, stop, check, download, installable, markBlocked, dismiss, wake, getState, pageUrl, flush };
}

module.exports = {
  createUpdater,
  parseVersion,
  compareVersions,
  parseRelease,
  isAllowedDownloadUrl,
  isReleasePageUrl,
  followRedirects,
  RELEASES_API,
  RELEASE_DOWNLOAD_PREFIX,
  FIRST_CHECK_MS,
  INTERVAL_MS,
  MANUAL_MIN_MS,
  STALL_MS,
  TIMEOUT_MS,
  MAX_JSON_BYTES,
  ASSET_RE
};
