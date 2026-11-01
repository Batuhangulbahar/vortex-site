'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfig } = require('../src/main/config');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-config-'));
}

test('creates defaults with a generated token and writes the file', () => {
  const dir = tempDir();
  const cfg = createConfig(dir);
  const value = cfg.get();
  assert.equal(cfg.path, path.join(dir, 'config.json'));
  assert.equal(value.language, null);
  assert.equal(value.sound, true);
  assert.equal(value.notifications, true);
  assert.equal(value.answerPermissions, true);
  assert.equal(value.permissionWaitSeconds, 120);
  assert.equal(value.port, 47931);
  assert.equal(value.hooksInstalled, false);
  assert.equal(value.launchAtLogin, false);
  assert.equal(value.shortcut, 'Control+Alt+V');
  assert.match(value.token, /^[0-9a-f]{48}$/);
  const onDisk = JSON.parse(fs.readFileSync(cfg.path, 'utf8'));
  assert.equal(onDisk.token, value.token);
});

test('token is generated once and survives reloads', () => {
  const dir = tempDir();
  const first = createConfig(dir).get().token;
  const second = createConfig(dir).get().token;
  assert.equal(first, second);
});

test('set merges, persists atomically and preserves unknown keys', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ custom: { a: 1 }, sound: false, token: 'f'.repeat(48) }));
  const cfg = createConfig(dir);
  assert.equal(cfg.get().sound, false);
  assert.deepEqual(cfg.get().custom, { a: 1 });
  const next = cfg.set({ language: 'tr', port: 50000 });
  assert.equal(next.language, 'tr');
  assert.equal(next.port, 50000);
  assert.ok(!fs.existsSync(cfg.path + '.tmp'));
  const reloaded = createConfig(dir).get();
  assert.equal(reloaded.language, 'tr');
  assert.equal(reloaded.port, 50000);
  assert.deepEqual(reloaded.custom, { a: 1 });
  assert.equal(reloaded.token, 'f'.repeat(48));
});

test('get returns a copy', () => {
  const cfg = createConfig(tempDir());
  cfg.get().sound = false;
  assert.equal(cfg.get().sound, true);
});

test('corrupt file is backed up and defaults are used', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{ not json');
  const cfg = createConfig(dir);
  assert.equal(cfg.get().sound, true);
  assert.equal(fs.readFileSync(file + '.corrupt-1', 'utf8'), '{ not json');
  fs.writeFileSync(file, '[1,2]');
  createConfig(dir);
  assert.equal(fs.readFileSync(file + '.corrupt-2', 'utf8'), '[1,2]');
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
});

test('missing token in an existing file is generated and saved', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sound: false }));
  const cfg = createConfig(dir);
  assert.match(cfg.get().token, /^[0-9a-f]{48}$/);
  assert.equal(JSON.parse(fs.readFileSync(cfg.path, 'utf8')).token, cfg.get().token);
});
