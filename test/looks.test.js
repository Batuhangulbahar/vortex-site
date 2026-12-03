'use strict';

// looks (Vortex2): the stored choices for the TwoCode-style gauges and Home styles, and static
// checks that the pieces are wired into the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfig } = require('../src/main/config');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
const en = require('../src/shared/locales/en.json');
const tr = require('../src/shared/locales/tr.json');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-looks-'));
}

function choice(key, def, good, bad) {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.get()[key], def);
  for (const ok of good) assert.equal(cfg.set({ [key]: ok })[key], ok);
  const last = good[good.length - 1];
  for (const b of bad) assert.equal(cfg.set({ [key]: b })[key], last);
  assert.equal(createConfig(dir).get()[key], last);
  const broken = tempDir();
  fs.writeFileSync(path.join(broken, 'config.json'), JSON.stringify({ [key]: 'neon', token: 'e'.repeat(48) }));
  assert.equal(createConfig(broken).get()[key], def);
}

test('looks: limitStyle defaults to gauge, keeps gauge/bars and refuses anything else', () => {
  choice('limitStyle', 'gauge', ['bars', 'gauge'], ['dial', '', null, 1, { a: 1 }]);
});

test('looks: homeStyle defaults to dials, keeps dials/colours/classic and refuses anything else', () => {
  choice('homeStyle', 'dials', ['colours', 'classic', 'dials'], ['clock', '', null, 1, { a: 1 }]);
});

test('looks: lux defaults to on and stores a boolean', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  assert.equal(cfg.get().lux, true);
  assert.equal(cfg.set({ lux: false }).lux, false);
  assert.equal(createConfig(dir).get().lux, false);
});

test('looks: the lux layers sit in the pill face and the panel', () => {
  assert.match(html, /class="pill__face"[^]*?<span class="lux lux--pill">/);
  assert.match(html, /id="fxPanel"[^]*?<div class="lux lux--panel"/);
  assert.match(html, /data-setting="lux"/);
});

test('looks: looks.css and looks.js load around island.js', () => {
  const css = html.indexOf('href="island.css"');
  const looksCss = html.indexOf('href="looks.css"');
  assert.ok(css > 0 && looksCss > css, 'looks.css comes after island.css');
  const looksJs = html.indexOf('src="looks.js"');
  const islandJs = html.indexOf('src="island.js"');
  assert.ok(looksJs > 0 && looksJs < islandJs, 'looks.js comes before island.js');
});

test('looks: every looks text exists in English and Turkish', () => {
  const keys = Object.keys(en).filter((k) => k.startsWith('looks.') || k === 'settings.limitStyle' || k === 'settings.homeStyle' || k.startsWith('settings.lux'));
  assert.ok(keys.length >= 14);
  for (const k of keys) assert.ok(typeof tr[k] === 'string' && tr[k].length > 0, k);
});
