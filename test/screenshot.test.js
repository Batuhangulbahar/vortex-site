'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createScreenshotService,
  createCapture,
  screenshotFileName,
  uniqueFile,
  pickDisplay,
  matchSource,
  physicalSize,
  DIR_NAME,
  PREFIX,
  ERRORS
} = require('../src/main/screenshot.js');

// A tiny valid PNG (1x1 transparent pixel): enough for "bytes were written".
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-shot-test-'));
}

const DISPLAYS = [
  { id: 101, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, size: { width: 1920, height: 1080 }, scaleFactor: 1 },
  { id: 202, bounds: { x: 1920, y: -200, width: 2560, height: 1440 }, size: { width: 2560, height: 1440 }, scaleFactor: 1.5 }
];

test('screenshotFileName uses local time with zero padding and the fixed prefix', () => {
  assert.equal(screenshotFileName(new Date(2026, 10, 9, 15, 30, 42)), 'Ekran-2026-11-09-153042.png');
  assert.equal(screenshotFileName(new Date(2026, 0, 5, 7, 4, 9)), 'Ekran-2026-01-05-070409.png');
  assert.equal(screenshotFileName(new Date(2026, 11, 31, 0, 0, 0)), 'Ekran-2026-12-31-000000.png');
  assert.equal(PREFIX, 'Ekran-');
  assert.equal(DIR_NAME, 'Vortex2');
  // A millisecond number works too; an invalid date falls back to "now" instead of throwing.
  const d = new Date(2026, 5, 1, 12, 0, 0);
  assert.equal(screenshotFileName(d.getTime()), 'Ekran-2026-06-01-120000.png');
  assert.match(screenshotFileName(new Date(NaN)), /^Ekran-\d{4}-\d{2}-\d{2}-\d{6}\.png$/);
  assert.match(screenshotFileName(undefined), /^Ekran-\d{4}-\d{2}-\d{2}-\d{6}\.png$/);
});

test('uniqueFile adds " (2)", " (3)" … before the extension while the name is taken', () => {
  const dir = path.join('C:', 'Pics', 'Vortex2');
  const none = () => false;
  assert.equal(uniqueFile(dir, 'Ekran-2026-11-09-153042.png', none), path.join(dir, 'Ekran-2026-11-09-153042.png'));
  const taken = new Set([path.join(dir, 'a.png'), path.join(dir, 'a (2).png'), path.join(dir, 'a (3).png')]);
  assert.equal(uniqueFile(dir, 'a.png', (p) => taken.has(p)), path.join(dir, 'a (4).png'));
  // No extension: the suffix goes at the end. No exists(): the plain name.
  assert.equal(uniqueFile(dir, 'noext', (p) => p === path.join(dir, 'noext')), path.join(dir, 'noext (2)'));
  assert.equal(uniqueFile(dir, 'b.png'), path.join(dir, 'b.png'));
});

test('pickDisplay returns the display under the point, else the primary one', () => {
  assert.equal(pickDisplay(DISPLAYS, { x: 100, y: 100 }).id, 101);
  assert.equal(pickDisplay(DISPLAYS, { x: 1919, y: 1079 }).id, 101, 'inclusive left/top, exclusive right/bottom');
  assert.equal(pickDisplay(DISPLAYS, { x: 1920, y: 0 }).id, 202);
  assert.equal(pickDisplay(DISPLAYS, { x: 3000, y: -100 }).id, 202, 'negative y on the second display');
  assert.equal(pickDisplay(DISPLAYS, { x: 9000, y: 9000 }).id, 101, 'outside every display → primary');
  assert.equal(pickDisplay(DISPLAYS, { x: -1, y: 0 }).id, 101);
  assert.equal(pickDisplay(DISPLAYS, null).id, 101, 'no point → primary');
  assert.equal(pickDisplay(DISPLAYS, { x: NaN, y: 5 }).id, 101);
  assert.equal(pickDisplay([], { x: 0, y: 0 }), null);
  assert.equal(pickDisplay(null, { x: 0, y: 0 }), null);
  assert.equal(pickDisplay([null, DISPLAYS[1]], { x: 2000, y: 0 }).id, 202, 'a broken entry is skipped');
});

test('matchSource matches by display_id and never guesses on multi-monitor', () => {
  const s1 = { id: 'screen:0:0', display_id: '101', name: 'Screen 1' };
  const s2 = { id: 'screen:1:0', display_id: '202', name: 'Screen 2' };
  assert.equal(matchSource([s1, s2], DISPLAYS[1], 2), s2);
  assert.equal(matchSource([s1, s2], DISPLAYS[0], 2), s1);
  assert.equal(matchSource([s2, s1], DISPLAYS[0], 2), s1, 'order does not matter');
  // A numeric display_id still matches the numeric display id.
  assert.equal(matchSource([{ id: 'x', display_id: 202 }], DISPLAYS[1], 2).id, 'x');
  // Single display, single source without an id: accepted.
  const bare = { id: 'screen:0:0', display_id: '' };
  assert.equal(matchSource([bare], DISPLAYS[0], 1), bare);
  assert.equal(matchSource([{ id: 'y' }], DISPLAYS[0], 1).id, 'y');
  // Two displays and one unmatched source: null (would be the wrong screen half of the time).
  assert.equal(matchSource([bare], DISPLAYS[1], 2), null);
  assert.equal(matchSource([bare], DISPLAYS[0], 2), null);
  // Single display but two id-less sources: ambiguous → null.
  assert.equal(matchSource([bare, { id: 'z' }], DISPLAYS[0], 1), null);
  assert.equal(matchSource([], DISPLAYS[0], 1), null);
  assert.equal(matchSource(null, DISPLAYS[0], 1), null);
  assert.equal(matchSource([s1], null, 1), null);
});

test('physicalSize scales the display size by its scale factor', () => {
  assert.deepEqual(physicalSize(DISPLAYS[0]), { width: 1920, height: 1080 });
  assert.deepEqual(physicalSize(DISPLAYS[1]), { width: 3840, height: 2160 });
  assert.deepEqual(physicalSize({ id: 1, bounds: { x: 0, y: 0, width: 1366, height: 768 }, scaleFactor: 1.25 }), { width: 1708, height: 960 });
  assert.deepEqual(physicalSize({ id: 1, size: { width: 800, height: 600 } }), { width: 800, height: 600 }, 'no scale factor → 1');
});

test('take() writes the PNG into Pictures\\Vortex, calls onSaved and returns the file info', async () => {
  const pictures = tmpDir();
  let saved = null;
  let captures = 0;
  const svc = createScreenshotService({
    picturesDir: pictures,
    capture: async () => {
      captures += 1;
      return { png: PNG, width: 1, height: 1 };
    },
    now: () => new Date(2026, 10, 9, 15, 30, 42).getTime(),
    onSaved: (info) => {
      saved = info;
    }
  });
  const res = await svc.take();
  assert.equal(res.error, undefined);
  assert.equal(res.name, 'Ekran-2026-11-09-153042.png');
  assert.equal(res.file, path.join(pictures, DIR_NAME, 'Ekran-2026-11-09-153042.png'));
  assert.ok(path.isAbsolute(res.file));
  assert.equal(res.png, PNG);
  assert.ok(fs.statSync(path.join(pictures, DIR_NAME)).isDirectory(), 'the Vortex folder was created');
  assert.deepEqual(fs.readFileSync(res.file), PNG, 'the bytes on disk are the capture');
  assert.equal(saved, res, 'onSaved receives the same info');
  assert.equal(captures, 1);
  assert.equal(svc.lastError, null);
  assert.equal(svc.folder, path.join(pictures, DIR_NAME));
  // No stray temp file remains.
  assert.deepEqual(fs.readdirSync(path.join(pictures, DIR_NAME)), ['Ekran-2026-11-09-153042.png']);

  // The same second again: " (2)" instead of overwriting.
  const second = await svc.take();
  assert.equal(second.name, 'Ekran-2026-11-09-153042 (2).png');
  assert.ok(fs.existsSync(second.file));
  assert.deepEqual(fs.readFileSync(res.file), PNG, 'the first file is untouched');
  const third = await svc.take();
  assert.equal(third.name, 'Ekran-2026-11-09-153042 (3).png');
});

test('take() reports capture failures as {error} and writes nothing', async () => {
  const pictures = tmpDir();
  let saved = 0;
  const make = (capture) => createScreenshotService({ picturesDir: pictures, capture, onSaved: () => { saved += 1; } });

  const boom = new Error('boom');
  const rejecting = make(() => Promise.reject(boom));
  assert.deepEqual(await rejecting.take(), { error: 'capture-failed' });
  assert.equal(rejecting.lastError, boom);

  const throwing = make(() => {
    throw new Error('sync');
  });
  assert.deepEqual(await throwing.take(), { error: 'capture-failed' });

  assert.deepEqual(await make(async () => ({ width: 1, height: 1 })).take(), { error: 'capture-failed' }, 'no png');
  assert.deepEqual(await make(async () => ({ png: Buffer.alloc(0) })).take(), { error: 'capture-failed' }, 'empty png');
  assert.deepEqual(await make(async () => ({ png: 'not a buffer' })).take(), { error: 'capture-failed' });
  assert.deepEqual(await make(async () => null).take(), { error: 'capture-failed' });
  assert.deepEqual(await make(async () => ({ error: 'display-mismatch' })).take(), { error: 'display-mismatch' });
  assert.deepEqual(await make(async () => ({ error: 'no-source' })).take(), { error: 'no-source' });
  assert.deepEqual(await make(async () => ({ error: 'weird' })).take(), { error: 'capture-failed' }, 'unknown codes collapse to capture-failed');
  assert.deepEqual(await createScreenshotService({ picturesDir: pictures }).take(), { error: 'capture-failed' }, 'no capture function');

  assert.equal(saved, 0, 'onSaved never fires on failure');
  assert.equal(fs.existsSync(path.join(pictures, DIR_NAME)), false, 'no folder, no file');
  for (const code of ['no-source', 'display-mismatch', 'capture-failed', 'save-failed']) assert.ok(ERRORS.includes(code));
});

test('take() reports a write failure as save-failed and leaves no temp file', async () => {
  const pictures = tmpDir();
  const blocker = path.join(pictures, DIR_NAME);
  fs.writeFileSync(blocker, 'a file where the folder should be');
  const svc = createScreenshotService({ picturesDir: pictures, capture: async () => ({ png: PNG }) });
  const res = await svc.take();
  assert.equal(res.error, 'save-failed');
  assert.ok(svc.lastError instanceof Error);

  // A rename that fails after the temp file was written: the temp file is removed.
  const dir2 = tmpDir();
  const realFs = require('node:fs');
  const fakeFs = {
    mkdirSync: realFs.mkdirSync,
    existsSync: realFs.existsSync,
    writeFileSync: realFs.writeFileSync,
    unlinkSync: realFs.unlinkSync,
    renameSync: () => {
      throw new Error('EBUSY');
    }
  };
  const svc2 = createScreenshotService({ picturesDir: dir2, capture: async () => ({ png: PNG }), fs: fakeFs });
  assert.deepEqual(await svc2.take(), { error: 'save-failed' });
  assert.deepEqual(fs.readdirSync(path.join(dir2, DIR_NAME)), [], 'temp file cleaned up');
  assert.deepEqual(await createScreenshotService({ capture: async () => ({ png: PNG }) }).take(), { error: 'save-failed' }, 'no pictures dir');
});

test('a faulty onSaved does not turn a saved screenshot into a failure', async () => {
  const pictures = tmpDir();
  const svc = createScreenshotService({
    picturesDir: pictures,
    capture: async () => ({ png: PNG }),
    onSaved: () => {
      throw new Error('listener');
    }
  });
  const res = await svc.take();
  assert.equal(res.error, undefined);
  assert.ok(fs.existsSync(res.file));
  assert.equal(svc.lastError.message, 'listener');
});

test('createCapture picks the display under the cursor and asks for its physical size', async () => {
  let asked = null;
  const thumb = { toPNG: () => PNG, getSize: () => ({ width: 3840, height: 2160 }) };
  const sources = [
    { id: 'screen:0:0', display_id: '101', thumbnail: { toPNG: () => Buffer.from('wrong') } },
    { id: 'screen:1:0', display_id: '202', thumbnail: thumb }
  ];
  const capture = createCapture({
    screen: { getCursorScreenPoint: () => ({ x: 2500, y: 300 }), getAllDisplays: () => DISPLAYS },
    desktopCapturer: {
      getSources: async (opts) => {
        asked = opts;
        return sources;
      }
    }
  });
  const res = await capture();
  assert.deepEqual(asked, { types: ['screen'], thumbnailSize: { width: 3840, height: 2160 } });
  assert.equal(res.png, PNG);
  assert.equal(res.width, 3840);
  assert.equal(res.height, 2160);
});

test('createCapture returns error codes instead of throwing', async () => {
  const mk = (sources, point = { x: 10, y: 10 }, displays = DISPLAYS) =>
    createCapture({
      screen: { getCursorScreenPoint: () => point, getAllDisplays: () => displays },
      desktopCapturer: { getSources: async () => sources }
    });
  assert.deepEqual(await mk([])(), { error: 'no-source' });
  assert.deepEqual(await mk([{ id: 'only', thumbnail: { toPNG: () => PNG } }])(), { error: 'display-mismatch' }, 'two displays, no id');
  const single = await mk([{ id: 'only', thumbnail: { toPNG: () => PNG } }], { x: 10, y: 10 }, [DISPLAYS[0]])();
  assert.equal(single.png, PNG, 'one display: the single source is fine');
  assert.deepEqual(await mk([{ id: 'a', display_id: '101', thumbnail: null }])(), { error: 'capture-failed' }, 'no thumbnail');
  assert.deepEqual(await mk([{ id: 'a', display_id: '101', thumbnail: { toPNG: () => Buffer.alloc(0) } }])(), { error: 'capture-failed' }, 'empty png');
  assert.deepEqual(await mk([], { x: 0, y: 0 }, [])(), { error: 'no-source' }, 'no displays');
  assert.deepEqual(await createCapture({})(), { error: 'capture-failed' }, 'nothing injected');
  // The service passes the code through unchanged.
  const svc = createScreenshotService({ picturesDir: tmpDir(), capture: mk([{ id: 'x', thumbnail: { toPNG: () => PNG } }]) });
  assert.deepEqual(await svc.take(), { error: 'display-mismatch' });
});
