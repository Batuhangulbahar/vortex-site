'use strict';

process.env.VORTEX2_REPLY_HOOK = '0'; // reply (Vortex2): covered in reply.test.js
process.env.VORTEX2_HTTP_HOOKS = '1'; // quiet hooks (Vortex2): command form covered in quiet-hooks.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../src/main/hook-installer');
const { install, uninstall, status, EVENTS, EVENT_NAMES } = installer;

const PORT = 47941;
const TOKEN = 'a'.repeat(48);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-installer-'));
}

function setup(content) {
  const dir = tmpDir();
  const file = path.join(dir, 'settings.json');
  if (content !== undefined) fs.writeFileSync(file, content, 'utf8');
  return { dir, file };
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function backups(dir) {
  return fs.readdirSync(dir).filter((n) => n.startsWith('settings.json.vortex-backup-')).sort();
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

// Distinct timestamps for each call so backups get unique names.
function clock(start = new Date(2026, 10, 1, 12, 0, 0).getTime()) {
  let t = start;
  return () => { t += 1000; return t; };
}

const FOREIGN = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test)'], deny: [] },
  hooks: {
    SessionStart: [
      { matcher: 'startup', hooks: [{ type: 'command', command: 'echo hello', timeout: 3 }] }
    ],
    Stop: [
      { hooks: [{ type: 'http', url: 'http://127.0.0.1:9999/other-app', headers: { A: 'b' } }] }
    ],
    PermissionRequest: [
      { matcher: 'Bash', hooks: [{ type: 'http', url: 'http://localhost:5555/approve', timeout: 60 }] }
    ]
  },
  someUnknownKey: { nested: [1, 2, { x: null }] },
  statusLine: { type: 'command', command: 'node status.js' }
};

function json(obj) {
  return JSON.stringify(obj, null, 2) + '\n';
}

function vortexHooksIn(data) {
  const out = [];
  for (const [event, groups] of Object.entries(data.hooks || {})) {
    for (const g of groups) {
      for (const h of g.hooks || []) if (installer.isVortexHook(h)) out.push({ event, group: g, hook: h });
    }
  }
  return out;
}

function foreignOnly(data) {
  const copy = JSON.parse(JSON.stringify(data));
  for (const [event, groups] of Object.entries(copy.hooks || {})) {
    copy.hooks[event] = groups
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !installer.isVortexHook(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (copy.hooks[event].length === 0) delete copy.hooks[event];
  }
  return copy;
}

test('install on missing file creates settings with all events', () => {
  const { dir, file } = setup();
  try {
    const res = install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    assert.equal(res.changed, true);
    assert.equal(res.backupPath, null);
    assert.deepEqual(backups(dir), []);
    const text = read(file);
    assert.ok(text.endsWith('}\n'));
    const data = JSON.parse(text);
    assert.deepEqual(Object.keys(data.hooks), EVENT_NAMES);
    for (const [event, timeout] of EVENTS) {
      assert.equal(data.hooks[event].length, 1);
      const hook = data.hooks[event][0].hooks[0];
      assert.deepEqual(hook, {
        type: 'http',
        url: `http://127.0.0.1:${PORT}/vortex2-hook`,
        headers: { 'X-Vortex-Token': TOKEN },
        timeout
      });
    }
    assert.equal(data.hooks.PermissionRequest[0].hooks[0].timeout, 130);
  } finally { cleanup(dir); }
});

test('install creates the parent directory when missing', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'nested', '.claude', 'settings.json');
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN });
    assert.ok(fs.existsSync(file));
  } finally { cleanup(dir); }
});

test('matcher is omitted for UserPromptSubmit and Stop, empty string elsewhere', () => {
  const { dir, file } = setup('{}');
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const data = JSON.parse(read(file));
    for (const event of EVENT_NAMES) {
      const group = data.hooks[event][0];
      if (event === 'UserPromptSubmit' || event === 'Stop') {
        assert.equal('matcher' in group, false, event);
      } else {
        assert.equal(group.matcher, '', event);
      }
      assert.deepEqual(Object.keys(group).filter((k) => k !== 'matcher'), ['hooks']);
    }
  } finally { cleanup(dir); }
});

test('install on empty object, then uninstall restores {}', () => {
  const { dir, file } = setup('{}\n');
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const res = uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    assert.equal(res.changed, true);
    assert.equal(read(file), '{}\n');
  } finally { cleanup(dir); }
});

test('empty (0-byte) file is treated as {}', () => {
  const { dir, file } = setup('');
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const data = JSON.parse(read(file));
    assert.deepEqual(Object.keys(data), ['hooks']);
  } finally { cleanup(dir); }
});

test("other people's hooks and unknown keys are preserved byte-for-byte and in order", () => {
  const original = json(FOREIGN);
  const { dir, file } = setup(original);
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const text = read(file);
    const data = JSON.parse(text);
    // Top-level key order unchanged.
    assert.deepEqual(Object.keys(data), Object.keys(FOREIGN));
    assert.deepEqual(data.model, FOREIGN.model);
    assert.deepEqual(data.permissions, FOREIGN.permissions);
    assert.deepEqual(data.someUnknownKey, FOREIGN.someUnknownKey);
    assert.deepEqual(data.statusLine, FOREIGN.statusLine);
    // Foreign groups stay first in each array, unchanged.
    for (const event of Object.keys(FOREIGN.hooks)) {
      const n = FOREIGN.hooks[event].length;
      assert.deepEqual(data.hooks[event].slice(0, n), FOREIGN.hooks[event], event);
      assert.equal(data.hooks[event].length, n + 1);
    }
    // Existing event keys keep their position at the start of the hooks object.
    assert.deepEqual(Object.keys(data.hooks).slice(0, 3), Object.keys(FOREIGN.hooks));
    // Serialized foreign blocks appear verbatim in the new file.
    for (const key of ['permissions', 'someUnknownKey', 'statusLine']) {
      const block = JSON.stringify({ [key]: FOREIGN[key] }, null, 2).slice(2, -2);
      assert.ok(text.includes(block), key);
    }
    for (const group of [FOREIGN.hooks.SessionStart[0], FOREIGN.hooks.Stop[0], FOREIGN.hooks.PermissionRequest[0]]) {
      const block = JSON.stringify(group, null, 2).split('\n').map((l) => '      ' + l).join('\n');
      assert.ok(text.includes(block));
    }
    // Removing our entries yields exactly the original structure.
    assert.deepEqual(foreignOnly(data), FOREIGN);

    uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    assert.equal(read(file), original);
  } finally { cleanup(dir); }
});

test('install is idempotent and does not create extra backups', () => {
  const { dir, file } = setup(json(FOREIGN));
  const now = clock();
  try {
    const first = install({ settingsPath: file, port: PORT, token: TOKEN, now });
    assert.equal(first.changed, true);
    assert.ok(first.backupPath);
    const after1 = read(file);
    const second = install({ settingsPath: file, port: PORT, token: TOKEN, now });
    assert.equal(second.changed, false);
    assert.equal(read(file), after1);
    assert.equal(backups(dir).length, 1);
    assert.equal(vortexHooksIn(JSON.parse(after1)).length, EVENT_NAMES.length);
  } finally { cleanup(dir); }
});

test('reinstall with a new port/token replaces our entries only', () => {
  const { dir, file } = setup(json(FOREIGN));
  const now = clock();
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    const res = install({ settingsPath: file, port: 50000, token: 'newtoken', now });
    assert.equal(res.changed, true);
    const data = JSON.parse(read(file));
    const ours = vortexHooksIn(data);
    assert.equal(ours.length, EVENT_NAMES.length);
    for (const { hook } of ours) {
      assert.equal(hook.url, 'http://127.0.0.1:50000/vortex2-hook');
      assert.equal(hook.headers['X-Vortex-Token'], 'newtoken');
    }
    assert.deepEqual(foreignOnly(data), FOREIGN);
    assert.equal(status({ settingsPath: file, port: 50000, token: 'newtoken' }).upToDate, true);
    assert.equal(status({ settingsPath: file, port: PORT, token: TOKEN }).upToDate, false);
  } finally { cleanup(dir); }
});

test('our hook mixed into a foreign group: only our hook is removed', () => {
  const settings = {
    hooks: {
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [
          { type: 'command', command: 'lint' },
          { type: 'http', url: 'http://127.0.0.1:1/vortex2-hook', timeout: 5 }
        ]
      }]
    }
  };
  const { dir, file } = setup(json(settings));
  try {
    uninstall({ settingsPath: file, now: clock() });
    assert.deepEqual(JSON.parse(read(file)), {
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'lint' }] }] }
    });
  } finally { cleanup(dir); }
});

test('uninstall removes only ours and keeps foreign/empty structures', () => {
  const settings = {
    hooks: {
      Notification: [],
      Stop: [{ hooks: [] }]
    },
    env: { A: '1' }
  };
  const original = json(settings);
  const { dir, file } = setup(original);
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const data = JSON.parse(read(file));
    assert.equal(data.hooks.Notification.length, 1);
    assert.deepEqual(data.hooks.Stop[0], { hooks: [] });
    uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    // A pre-existing empty array is indistinguishable from one that only held our entries,
    // so it is dropped; everything else is restored exactly.
    const expected = JSON.parse(original);
    delete expected.hooks.Notification;
    assert.equal(read(file), json(expected));
  } finally { cleanup(dir); }
});

test('uninstall on file without Vortex entries or missing file is a no-op', () => {
  const original = json(FOREIGN);
  const { dir, file } = setup(original);
  try {
    const res = uninstall({ settingsPath: file, now: clock() });
    assert.equal(res.changed, false);
    assert.equal(read(file), original);
    assert.deepEqual(backups(dir), []);
    const missing = path.join(dir, 'nope.json');
    assert.equal(uninstall({ settingsPath: missing }).changed, false);
    assert.equal(fs.existsSync(missing), false);
  } finally { cleanup(dir); }
});

test('uninstall creates a backup before writing', () => {
  const { dir, file } = setup('{}\n');
  const now = clock();
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    const installed = read(file);
    const res = uninstall({ settingsPath: file, now });
    assert.ok(res.backupPath);
    assert.equal(read(res.backupPath), installed);
  } finally { cleanup(dir); }
});

test('invalid JSON throws a clear error and leaves the file untouched', () => {
  const bad = '{ "model": "opus", \n "hooks": { ';
  const { dir, file } = setup(bad);
  try {
    assert.throws(() => install({ settingsPath: file, port: PORT, token: TOKEN }), /not valid JSON/);
    assert.throws(() => uninstall({ settingsPath: file }), /not valid JSON/);
    assert.equal(read(file), bad);
    assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
    const st = status({ settingsPath: file, port: PORT, token: TOKEN });
    assert.equal(st.installed, false);
    assert.equal(st.upToDate, false);
    assert.match(st.error, /not valid JSON/);
  } finally { cleanup(dir); }
});

test('non-object JSON or malformed hooks throws and writes nothing', () => {
  for (const content of ['[]', 'null', '"x"', '{"hooks": []}', '{"hooks": {"Stop": {}}}']) {
    const { dir, file } = setup(content);
    try {
      assert.throws(() => install({ settingsPath: file, port: PORT, token: TOKEN }), /Vortex/);
      assert.equal(read(file), content);
      assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
    } finally { cleanup(dir); }
  }
});

test('invalid port or token is rejected', () => {
  const { dir, file } = setup('{}');
  try {
    assert.throws(() => install({ settingsPath: file, port: 0, token: TOKEN }), /port/);
    assert.throws(() => install({ settingsPath: file, port: PORT, token: '' }), /token/);
    assert.equal(read(file), '{}');
  } finally { cleanup(dir); }
});

test('backup holds the original content and backups are pruned to 5 newest', () => {
  const { dir, file } = setup('{"a":1}\n');
  const now = clock();
  try {
    const first = install({ settingsPath: file, port: PORT, token: TOKEN, now });
    assert.equal(read(first.backupPath), '{"a":1}\n');
    assert.match(path.basename(first.backupPath), /^settings\.json\.vortex-backup-\d{8}-\d{6}$/);
    const made = [first.backupPath];
    for (let i = 0; i < 7; i++) {
      // Alternate the port so each install actually changes the file.
      made.push(install({ settingsPath: file, port: 40000 + i, token: TOKEN, now }).backupPath);
    }
    const left = backups(dir);
    assert.equal(left.length, 5);
    assert.deepEqual(left, made.slice(-5).map((p) => path.basename(p)).sort());
    // Unrelated files in the directory are never pruned.
    fs.writeFileSync(path.join(dir, 'settings.json.bak'), 'x');
    fs.writeFileSync(path.join(dir, 'other.json.vortex-backup-20200101-000000'), 'x');
    install({ settingsPath: file, port: 41000, token: TOKEN, now });
    assert.ok(fs.existsSync(path.join(dir, 'settings.json.bak')));
    assert.ok(fs.existsSync(path.join(dir, 'other.json.vortex-backup-20200101-000000')));
    assert.equal(backups(dir).length, 5);
  } finally { cleanup(dir); }
});

test('backups in the same second get unique names', () => {
  const { dir, file } = setup('{}\n');
  const fixed = () => new Date(2026, 0, 2, 3, 4, 5);
  try {
    const a = install({ settingsPath: file, port: 40001, token: TOKEN, now: fixed }).backupPath;
    const b = install({ settingsPath: file, port: 40002, token: TOKEN, now: fixed }).backupPath;
    assert.notEqual(a, b);
    assert.ok(a.endsWith('vortex-backup-20260102-030405'));
    assert.ok(b.endsWith('vortex-backup-20260102-030405-2'));
  } finally { cleanup(dir); }
});

test('trailing newline is kept when present and not added when absent', () => {
  const withNl = setup('{\n  "a": 1\n}\n');
  const without = setup('{\n  "a": 1\n}');
  try {
    install({ settingsPath: withNl.file, port: PORT, token: TOKEN, now: clock() });
    install({ settingsPath: without.file, port: PORT, token: TOKEN, now: clock() });
    assert.ok(read(withNl.file).endsWith('}\n'));
    assert.ok(read(without.file).endsWith('}'));
    assert.ok(!read(without.file).endsWith('\n'));
    uninstall({ settingsPath: withNl.file, now: clock(Date.now() + 1e7) });
    uninstall({ settingsPath: without.file, now: clock(Date.now() + 1e7) });
    assert.equal(read(withNl.file), '{\n  "a": 1\n}\n');
    assert.equal(read(without.file), '{\n  "a": 1\n}');
  } finally { cleanup(withNl.dir); cleanup(without.dir); }
});

test('CRLF input is parsed and CRLF line endings are kept', () => {
  const original = json(FOREIGN).replace(/\n/g, '\r\n');
  const { dir, file } = setup(original);
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const text = read(file);
    assert.ok(text.endsWith('}\r\n'));
    assert.equal(/[^\r]\n/.test(text), false, 'no bare LF');
    assert.deepEqual(foreignOnly(JSON.parse(text)), FOREIGN);
    uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    assert.equal(read(file), original);
  } finally { cleanup(dir); }
});

test('UTF-8 BOM is tolerated and preserved', () => {
  const original = '﻿' + json({ a: 'ç' });
  const { dir, file } = setup(original);
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    assert.equal(read(file).charCodeAt(0), 0xfeff);
    uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    assert.equal(read(file), original);
  } finally { cleanup(dir); }
});

test('status reports installed/upToDate correctly', () => {
  const { dir, file } = setup(json(FOREIGN));
  const now = clock();
  try {
    assert.deepEqual(status({ settingsPath: path.join(dir, 'missing.json'), port: PORT, token: TOKEN }),
      { installed: false, upToDate: false, events: [] });
    assert.deepEqual(status({ settingsPath: file, port: PORT, token: TOKEN }),
      { installed: false, upToDate: false, events: [] });

    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    let st = status({ settingsPath: file, port: PORT, token: TOKEN });
    assert.equal(st.installed, true);
    assert.equal(st.upToDate, true);
    assert.deepEqual([...st.events].sort(), [...EVENT_NAMES].sort());
    // Port/token omitted: only shape is checked.
    assert.equal(status({ settingsPath: file }).upToDate, true);
    assert.equal(status({ settingsPath: file, port: PORT + 1, token: TOKEN }).upToDate, false);
    assert.equal(status({ settingsPath: file, port: PORT, token: 'other' }).upToDate, false);

    // Partially removed (one event missing) => installed but not up to date.
    const data = JSON.parse(read(file));
    data.hooks.SessionEnd = data.hooks.SessionEnd.filter((g) => !g.hooks.some(installer.isVortexHook));
    fs.writeFileSync(file, json(data));
    st = status({ settingsPath: file, port: PORT, token: TOKEN });
    assert.equal(st.installed, true);
    assert.equal(st.upToDate, false);
    assert.ok(!st.events.includes('SessionEnd'));

    // Wrong timeout => not up to date; reinstall fixes it.
    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    const d2 = JSON.parse(read(file));
    d2.hooks.PermissionRequest.at(-1).hooks[0].timeout = 5;
    fs.writeFileSync(file, json(d2));
    assert.equal(status({ settingsPath: file, port: PORT, token: TOKEN }).upToDate, false);
    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    assert.equal(status({ settingsPath: file, port: PORT, token: TOKEN }).upToDate, true);

    // Duplicate Vortex entry => not up to date.
    const d3 = JSON.parse(read(file));
    d3.hooks.Stop.push(JSON.parse(JSON.stringify(d3.hooks.Stop.at(-1))));
    fs.writeFileSync(file, json(d3));
    assert.equal(status({ settingsPath: file, port: PORT, token: TOKEN }).upToDate, false);
    install({ settingsPath: file, port: PORT, token: TOKEN, now });
    assert.equal(JSON.parse(read(file)).hooks.Stop.filter((g) => g.hooks.some(installer.isVortexHook)).length, 1);

    uninstall({ settingsPath: file, now });
    assert.deepEqual(status({ settingsPath: file, port: PORT, token: TOKEN }),
      { installed: false, upToDate: false, events: [] });
  } finally { cleanup(dir); }
});

test('Vortex entry under an event we no longer use is removed on install', () => {
  const settings = {
    hooks: {
      PreCompact: [{ matcher: '', hooks: [{ type: 'http', url: 'http://127.0.0.1:1/vortex2-hook' }] }],
      Other: [{ hooks: [{ type: 'command', command: 'x' }] }]
    }
  };
  const { dir, file } = setup(json(settings));
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    const data = JSON.parse(read(file));
    assert.equal('PreCompact' in data.hooks, false);
    assert.deepEqual(data.hooks.Other, settings.hooks.Other);
    assert.equal(status({ settingsPath: file, port: PORT, token: TOKEN }).upToDate, true);
  } finally { cleanup(dir); }
});

test('VORTEX_CLAUDE_SETTINGS env overrides the default path', () => {
  const { dir, file } = setup('{}');
  const prev = process.env.VORTEX_CLAUDE_SETTINGS;
  process.env.VORTEX_CLAUDE_SETTINGS = file;
  try {
    assert.equal(installer.defaultSettingsPath(), file);
    install({ port: PORT, token: TOKEN, now: clock() });
    assert.equal(status({ port: PORT, token: TOKEN }).upToDate, true);
    uninstall({ now: clock(Date.now() + 1e7) });
    assert.equal(read(file), '{}');
  } finally {
    if (prev === undefined) delete process.env.VORTEX_CLAUDE_SETTINGS;
    else process.env.VORTEX_CLAUDE_SETTINGS = prev;
    cleanup(dir);
  }
});

test('no temp files are left behind', () => {
  const { dir, file } = setup(json(FOREIGN));
  try {
    install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    uninstall({ settingsPath: file, now: clock(Date.now() + 1e7) });
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('vortex-tmp')), []);
  } finally { cleanup(dir); }
});

test('non-UTF-8 (ANSI) settings are refused, not rewritten with replacement characters', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'settings.json');
  // "Batuş" in Windows-1254: the final 0xFE byte is not valid UTF-8.
  const bytes = Buffer.concat([Buffer.from('{"env":{"NAME":"Batu', 'latin1'), Buffer.from([0xfe]), Buffer.from('"}}\n', 'latin1')]);
  fs.writeFileSync(file, bytes);
  try {
    assert.throws(() => install({ settingsPath: file, port: PORT, token: TOKEN }), /not valid UTF-8/);
    assert.throws(() => uninstall({ settingsPath: file }), /not valid UTF-8/);
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
    assert.match(status({ settingsPath: file, port: PORT, token: TOKEN }).error, /UTF-8/);
  } finally { cleanup(dir); }
});

test('UTF-16 settings are refused with a clear message', () => {
  for (const bom of [[0xff, 0xfe], [0xfe, 0xff]]) {
    const dir = tmpDir();
    const file = path.join(dir, 'settings.json');
    const bytes = Buffer.concat([Buffer.from(bom), Buffer.from('{}', 'utf16le')]);
    fs.writeFileSync(file, bytes);
    try {
      assert.throws(() => install({ settingsPath: file, port: PORT, token: TOKEN }), /UTF-16/);
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
    } finally { cleanup(dir); }
  }
});

test('backup is a byte-exact copy of the original file', () => {
  const original = Buffer.from('﻿' + json({ env: { NAME: 'Batuş', CITY: 'İzmir' } }), 'utf8');
  const dir = tmpDir();
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, original);
  try {
    const { backupPath } = install({ settingsPath: file, port: PORT, token: TOKEN, now: clock() });
    assert.deepEqual(fs.readFileSync(backupPath), original);
    assert.equal(JSON.parse(read(file).slice(1)).env.NAME, 'Batuş');
  } finally { cleanup(dir); }
});
