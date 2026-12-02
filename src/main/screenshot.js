'use strict';

// shot: screenshot service. Captures the display under the cursor and saves it as
// Pictures\Vortex\Ekran-YYYY-MM-DD-HHMMSS.png (the file name is the same in both languages).
// Electron-free: `screen` and `desktopCapturer` are injected by main (createCapture) or replaced
// by a fake in smoke and tests; the pure helpers below are exported for tests.

const nodeFs = require('node:fs');
const path = require('node:path');

const DIR_NAME = 'Vortex2'; // folder under the Pictures directory
const PREFIX = 'Ekran-';
const EXT = '.png';
const MAX_UNIQUE = 1000; // ' (2)' … ' (1000)': beyond that the clock has moved on anyway

// Error codes returned (never thrown) by take():
//   no-source        desktopCapturer returned no screen source at all
//   display-mismatch no source carries the picked display's id (multi-monitor only; never guess)
//   capture-failed   the capture threw, returned nothing usable or produced no PNG bytes
//   save-failed      Pictures\Vortex could not be created or the PNG could not be written
const ERRORS = ['no-source', 'display-mismatch', 'capture-failed', 'save-failed'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

// 'Ekran-2026-11-09-153042.png' in local time; a missing or invalid date means "now".
function screenshotFileName(date) {
  let d = date instanceof Date ? date : new Date(Number.isFinite(date) ? date : Date.now());
  if (!Number.isFinite(d.getTime())) d = new Date();
  return (
    PREFIX +
    `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` +
    EXT
  );
}

// dir + name, or dir + 'name (2).png', 'name (3).png' … for the first path `exists` denies.
function uniqueFile(dir, name, exists) {
  const has = typeof exists === 'function' ? exists : () => false;
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = path.join(dir, name);
  for (let n = 2; has(candidate) && n <= MAX_UNIQUE; n += 1) {
    candidate = path.join(dir, `${stem} (${n})${ext}`);
  }
  return candidate;
}

function contains(bounds, point) {
  if (!isObj(bounds) || !isObj(point)) return false;
  const { x, y, width, height } = bounds;
  if (![x, y, width, height, point.x, point.y].every(Number.isFinite)) return false;
  return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;
}

// The display whose bounds contain the point; otherwise the primary one (displays[0]); null when
// there is no display at all.
function pickDisplay(displays, point) {
  if (!Array.isArray(displays) || displays.length === 0) return null;
  const hit = displays.find((d) => isObj(d) && contains(d.bounds, point));
  return hit || displays[0] || null;
}

// The desktopCapturer source for the display: matched by display_id. With a single display the
// single source is accepted even without an id; with several displays nothing is guessed (null →
// 'display-mismatch'), so the wrong screen is never saved as "the screenshot".
function matchSource(sources, display, displayCount) {
  if (!Array.isArray(sources) || sources.length === 0 || !isObj(display)) return null;
  const id = display.id === undefined || display.id === null ? null : String(display.id);
  if (id !== null) {
    const byId = sources.find((s) => isObj(s) && s.display_id !== undefined && s.display_id !== null && String(s.display_id) === id);
    if (byId) return byId;
  }
  if (displayCount === 1 && sources.length === 1 && isObj(sources[0])) return sources[0];
  return null;
}

// The thumbnail size that gives the display's physical pixel size (desktopCapturer renders every
// screen source at this size; the cost is accepted for a deliberate key press).
function physicalSize(display) {
  const scale = Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1;
  const size = isObj(display.size) ? display.size : display.bounds || {};
  return {
    width: Math.max(1, Math.round((Number(size.width) || 1) * scale)),
    height: Math.max(1, Math.round((Number(size.height) || 1) * scale))
  };
}

// Builds the capture() function main injects into the service from Electron's `screen` and
// `desktopCapturer` (passed in, so this file never requires Electron). Resolves to
// { png: Buffer, width, height } or { error }; it never rejects on its own.
function createCapture({ screen, desktopCapturer } = {}) {
  return async function captureUnderCursor() {
    if (!screen || !desktopCapturer || typeof desktopCapturer.getSources !== 'function') return { error: 'capture-failed' };
    const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
    const point = typeof screen.getCursorScreenPoint === 'function' ? screen.getCursorScreenPoint() : null;
    const display = pickDisplay(displays, point);
    if (!display) return { error: 'no-source' };
    const size = physicalSize(display);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    if (!Array.isArray(sources) || sources.length === 0) return { error: 'no-source' };
    const source = matchSource(sources, display, displays.length);
    if (!source) return { error: 'display-mismatch' };
    const thumb = source.thumbnail;
    if (!thumb || typeof thumb.toPNG !== 'function') return { error: 'capture-failed' };
    const png = thumb.toPNG();
    if (!Buffer.isBuffer(png) || png.length === 0) return { error: 'capture-failed' };
    const dims = typeof thumb.getSize === 'function' ? thumb.getSize() : size;
    return { png, width: dims.width, height: dims.height };
  };
}

// Linux (Wayland or X11): the desktop's own screenshot tool writes a PNG of the screen under the cursor
// without asking. KDE spectacle first, then grim (wlroots), gnome-screenshot, scrot (X11).
const LINUX_TOOLS = [
  ['spectacle', (f) => ['-b', '-n', '-m', '-o', f]],
  ['grim', (f) => [f]],
  ['gnome-screenshot', (f) => ['-f', f]],
  ['scrot', (f) => ['-o', f]]
];

function createLinuxCapture({ execFile = require('node:child_process').execFile, fs = nodeFs, os = require('node:os') } = {}) {
  return async function captureWithTool() {
    const tmp = path.join(os.tmpdir(), `vortex-shot-${process.pid}-${Date.now()}.png`);
    try {
      for (const [cmd, argv] of LINUX_TOOLS) {
        const res = await new Promise((resolve) => {
          execFile(cmd, argv(tmp), { timeout: 15000 }, (err) => resolve(err ? (err.code === 'ENOENT' ? 'missing' : 'failed') : 'ok'));
        });
        if (res === 'missing') continue;
        if (res !== 'ok' || !fs.existsSync(tmp)) return { error: 'capture-failed' };
        const png = fs.readFileSync(tmp);
        if (!png.length || png[0] !== 0x89) return { error: 'capture-failed' };
        return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
      }
      return { error: 'no-source' };
    } catch {
      return { error: 'capture-failed' };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* not written */ }
    }
  };
}

function createScreenshotService({ picturesDir, capture, now = Date.now, fs = nodeFs, onSaved } = {}) {
  const folder = typeof picturesDir === 'string' && picturesDir ? path.join(picturesDir, DIR_NAME) : null;
  let lastError = null;

  function fail(error, err) {
    if (err) lastError = err;
    return { error };
  }

  // Takes one screenshot: capture → Pictures\Vortex\Ekran-….png (atomic: .tmp + rename) → onSaved.
  // Resolves to { file, name, png } or { error } and never rejects.
  async function take() {
    if (!folder) return fail('save-failed', new Error('no pictures directory'));
    if (typeof capture !== 'function') return fail('capture-failed', new Error('no capture function'));
    let shot;
    try {
      shot = await capture();
    } catch (err) {
      return fail('capture-failed', err);
    }
    if (!isObj(shot)) return fail('capture-failed');
    if (typeof shot.error === 'string' && shot.error) return fail(ERRORS.includes(shot.error) ? shot.error : 'capture-failed');
    const png = shot.png;
    if (!Buffer.isBuffer(png) || png.length === 0) return fail('capture-failed');

    let file;
    let tmp = null;
    try {
      fs.mkdirSync(folder, { recursive: true });
      const at = now();
      const name = screenshotFileName(new Date(Number.isFinite(at) ? at : Date.now()));
      file = uniqueFile(folder, name, (p) => fs.existsSync(p));
      tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, png);
      fs.renameSync(tmp, file);
      tmp = null;
      lastError = null;
    } catch (err) {
      if (tmp) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
      }
      return fail('save-failed', err);
    }

    const out = { file, name: path.basename(file), png };
    if (typeof onSaved === 'function') {
      try {
        onSaved(out);
      } catch (err) {
        lastError = err; // the file is saved; a listener fault must not turn it into a failure
      }
    }
    return out;
  }

  return {
    take,
    folder,
    get lastError() {
      return lastError;
    }
  };
}

module.exports = {
  createScreenshotService,
  createCapture,
  screenshotFileName,
  createLinuxCapture,
  uniqueFile,
  pickDisplay,
  matchSource,
  physicalSize,
  DIR_NAME,
  PREFIX,
  ERRORS
};
