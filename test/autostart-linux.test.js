'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAutostart, desktopEntry } = require('../src/main/autostart-linux');

test('autostart writes, reads and removes ~/.config/autostart/vortex2.desktop', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-autostart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = createAutostart({ command: ['/opt/Vortex.AppImage', '--ozone-platform=x11'], env: { XDG_CONFIG_HOME: dir } });
  assert.equal(a.file, path.join(dir, 'autostart', 'vortex2.desktop'));
  assert.equal(a.read().on, false);
  a.set(true);
  assert.equal(a.read().on, true);
  assert.match(fs.readFileSync(a.file, 'utf8'), /^Exec="\/opt\/Vortex.AppImage" "--ozone-platform=x11"$/m);
  a.set(false);
  assert.equal(a.read().on, false);
  a.set(false); // already gone: no throw
});

test('desktop entry quotes $, ` and " in paths', () => {
  const text = desktopEntry(['/home/u/My $dir/"x"/vortex']);
  assert.match(text, /^Exec="\/home\/u\/My \\\$dir\/\\"x\\"\/vortex"$/m);
});
