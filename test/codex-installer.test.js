'use strict';
// Codex hooks.json installer. Temp folders only: never the real ~/.codex.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const installer = require('../src/main/codex-installer');

const { install, uninstall, status, writeCurlConfig, onlyCurlConfigStale, EVENTS, EVENT_NAMES, MAX_BACKUPS } = installer;
const PORT = 47941;
const TOKEN = 'f'.repeat(48);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-codex-inst-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    hooksPath: path.join(dir, 'codex', 'hooks.json'),
    curlConfigPath: path.join(dir, 'userData', 'codex-hook.curl')
  };
}

function opts(p, extra = {}) {
  return { hooksPath: p.hooksPath, curlConfigPath: p.curlConfigPath, port: PORT, token: TOKEN, ...extra };
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const isOurs = (group) => group.hooks.some(installer.isVortexHook);

test('the default path honours VORTEX_CODEX_HOOKS, then CODEX_HOME', () => {
  const saved = { a: process.env.VORTEX_CODEX_HOOKS, b: process.env.CODEX_HOME };
  try {
    process.env.VORTEX_CODEX_HOOKS = 'X:\\smoke\\codex-hooks.smoke.json';
    assert.equal(installer.defaultHooksPath(), 'X:\\smoke\\codex-hooks.smoke.json');
    delete process.env.VORTEX_CODEX_HOOKS;
    process.env.CODEX_HOME = path.join(os.tmpdir(), 'codex-home');
    assert.equal(installer.defaultHooksPath(), path.join(os.tmpdir(), 'codex-home', 'hooks.json'));
    delete process.env.CODEX_HOME;
    assert.equal(installer.defaultHooksPath(), path.join(os.homedir(), '.codex', 'hooks.json'));
  } finally {
    for (const [k, v] of [['VORTEX_CODEX_HOOKS', saved.a], ['CODEX_HOME', saved.b]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('the hook commands are exact and never contain the port or the token', (t) => {
  const p = tmp(t);
  const c = installer.commandsFor(p.curlConfigPath, 'win32');
  const curl = '%SystemRoot%\\System32\\curl.exe';
  assert.equal(c.STATUS, `${curl} -sf -o NUL --noproxy * --connect-timeout 1 -m 3 -A vortex2-codex-hook -K "${p.curlConfigPath}" --data-binary @- || exit /b 0`);
  assert.equal(c.END, `${curl} -sf -o NUL --noproxy * --connect-timeout 1 -m 2 -A vortex2-codex-hook -K "${p.curlConfigPath}" --data-binary @- || exit /b 0`);
  assert.equal(c.PERMIT, `${curl} -sf --noproxy * --connect-timeout 1 -m 55 -A vortex2-codex-hook -K "${p.curlConfigPath}" --data-binary @- || exit /b 0`);
  for (const cmd of Object.values(c)) {
    assert.ok(!cmd.includes(String(PORT)));
    assert.ok(!cmd.includes(TOKEN));
  }
  assert.throws(() => installer.commandsFor('relative\\path.curl') && install(opts(p, { curlConfigPath: 'rel.curl' })), /absolute/);
  assert.throws(() => install(opts(p, { curlConfigPath: path.join(p.dir, 'a"b.curl') })), /unsupported/);
  assert.throws(() => install(opts(p, { curlConfigPath: path.join(p.dir, '100%x.curl') })), /unsupported/);
});

test('install into {} appends one group per event with the exact shape', (t) => {
  const p = tmp(t);
  write(p.hooksPath, '{}');
  const res = install(opts(p));
  assert.equal(res.changed, true);
  assert.equal(res.path, p.hooksPath);
  assert.ok(res.backup && fs.existsSync(res.backup));
  assert.equal(fs.readFileSync(res.backup, 'utf8'), '{}');
  const data = read(p.hooksPath);
  assert.deepEqual(Object.keys(data.hooks), EVENT_NAMES);
  const c = installer.commandsFor(p.curlConfigPath);
  for (const [event, asyncHook, timeout, kind] of EVENTS) {
    assert.deepEqual(data.hooks[event], [{
      hooks: [{ type: 'command', command: c[kind], commandWindows: c[kind], timeout, async: asyncHook }]
    }]);
  }
  assert.equal(data.hooks.PermissionRequest[0].hooks[0].async, false);
  assert.equal(data.hooks.PermissionRequest[0].hooks[0].timeout, 60);
  assert.equal(data.hooks.SessionEnd[0].hooks[0].timeout, 3);
  // The curl config carries the port and token.
  assert.equal(fs.readFileSync(p.curlConfigPath, 'utf8'),
    `url = "http://127.0.0.1:${PORT}/vortex2-hook/codex"\nheader = "X-Vortex-Token: ${TOKEN}"\n` +
    'header = "Content-Type: application/json"\nheader = "Expect:"\n');
});

test('install into a missing file creates it without a backup', (t) => {
  const p = tmp(t);
  const res = install(opts(p));
  assert.equal(res.changed, true);
  assert.equal(res.backup, null);
  assert.ok(read(p.hooksPath).hooks.Stop);
});

test('foreign hooks are untouched and Vortex groups always end up last', (t) => {
  const p = tmp(t);
  const foreign = {
    model: 'x',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }],
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.exe' }] },
        { hooks: [{ type: 'prompt', prompt: 'check it' }] }
      ],
      Custom: [{ hooks: [{ type: 'command', command: 'other' }] }]
    }
  };
  write(p.hooksPath, JSON.stringify(foreign, null, 2) + '\n');
  install(opts(p));
  const data = read(p.hooksPath);
  assert.equal(data.model, 'x');
  assert.deepEqual(data.hooks.Custom, foreign.hooks.Custom);
  assert.deepEqual(data.hooks.Stop.slice(0, 1), foreign.hooks.Stop);
  assert.deepEqual(data.hooks.PreToolUse.slice(0, 2), foreign.hooks.PreToolUse);
  for (const event of EVENT_NAMES) {
    const groups = data.hooks[event];
    assert.ok(isOurs(groups[groups.length - 1]), `${event}: ours last`);
    assert.equal(groups.filter(isOurs).length, 1);
  }
  assert.equal(status(opts(p)).upToDate, true);

  // A foreign group added after ours: no longer up to date; reinstall moves ours back to the end.
  data.hooks.Stop.push({ hooks: [{ type: 'command', command: 'late.exe' }] });
  fs.writeFileSync(p.hooksPath, JSON.stringify(data, null, 2) + '\n');
  assert.equal(status(opts(p)).upToDate, false);
  install(opts(p));
  const again = read(p.hooksPath);
  assert.deepEqual(again.hooks.Stop.map((g) => g.hooks[0].command).slice(0, 2), ['echo done', 'late.exe']);
  assert.ok(isOurs(again.hooks.Stop[2]));

  // Uninstall leaves exactly the foreign hooks.
  uninstall(opts(p));
  const after = read(p.hooksPath);
  assert.deepEqual(after.hooks.PreToolUse, foreign.hooks.PreToolUse);
  assert.deepEqual(after.hooks.Custom, foreign.hooks.Custom);
  assert.deepEqual(after.hooks.Stop.map((g) => g.hooks[0].command), ['echo done', 'late.exe']);
  assert.equal(after.hooks.SessionStart, undefined);
});

test('a foreign hook inside the same group as ours survives install and uninstall', (t) => {
  const p = tmp(t);
  install(opts(p));
  const data = read(p.hooksPath);
  data.hooks.Stop[0].hooks.push({ type: 'command', command: 'mine.exe' });
  fs.writeFileSync(p.hooksPath, JSON.stringify(data, null, 2));
  assert.equal(status(opts(p)).upToDate, false);
  uninstall(opts(p));
  assert.deepEqual(read(p.hooksPath).hooks.Stop, [{ hooks: [{ type: 'command', command: 'mine.exe' }] }]);
});

test('install is idempotent', (t) => {
  const p = tmp(t);
  write(p.hooksPath, '{}');
  install(opts(p));
  const before = fs.readFileSync(p.hooksPath);
  const res = install(opts(p, { now: () => new Date(2026, 10, 4, 12, 0, 0) }));
  assert.equal(res.changed, false);
  assert.equal(res.backup, null);
  assert.deepEqual(fs.readFileSync(p.hooksPath), before);
});

test('uninstall restores {} with no newline byte for byte and removes the curl config', (t) => {
  const p = tmp(t);
  write(p.hooksPath, '{}');
  install(opts(p));
  assert.ok(fs.existsSync(p.curlConfigPath));
  const res = uninstall(opts(p));
  assert.equal(res.changed, true);
  assert.deepEqual(res.removed.sort(), EVENT_NAMES.slice().sort());
  assert.equal(fs.readFileSync(p.hooksPath, 'utf8'), '{}');
  assert.equal(fs.existsSync(p.curlConfigPath), false);
  // Nothing left to remove.
  assert.equal(uninstall(opts(p)).changed, false);
});

test('uninstall restores a pretty CRLF file with a BOM exactly', (t) => {
  const p = tmp(t);
  const original = '\uFEFF{\r\n  "hooks": {\r\n    "Stop": [\r\n      {\r\n        "hooks": [\r\n          {\r\n' +
    '            "type": "command",\r\n            "command": "echo hi"\r\n          }\r\n        ]\r\n      }\r\n' +
    '    ]\r\n  },\r\n  "x": 1\r\n}\r\n';
  write(p.hooksPath, original);
  install(opts(p));
  const mid = fs.readFileSync(p.hooksPath, 'utf8');
  assert.ok(mid.startsWith('\uFEFF') && mid.includes('\r\n') && !/[^\r]\n/.test(mid));
  uninstall(opts(p));
  assert.equal(fs.readFileSync(p.hooksPath, 'utf8'), original);
});

test('backups rotate: at most five are kept', (t) => {
  const p = tmp(t);
  write(p.hooksPath, '{}');
  let clock = new Date(2026, 10, 4, 10, 0, 0).getTime();
  const now = () => new Date((clock += 1000));
  for (let i = 0; i < 4; i += 1) {
    install(opts(p, { now }));
    uninstall(opts(p, { now }));
  }
  const backups = fs.readdirSync(path.dirname(p.hooksPath)).filter((n) => n.startsWith('hooks.json.vortex-backup-'));
  assert.equal(backups.length, MAX_BACKUPS);
  assert.ok(backups.every((n) => /^hooks\.json\.vortex-backup-\d{8}-\d{6}$/.test(n)));
});

test('invalid JSON or UTF-16 is refused and the file stays unchanged', (t) => {
  const p = tmp(t);
  write(p.hooksPath, '{ "hooks": ');
  assert.throws(() => install(opts(p)), /Codex hooks file is not valid JSON/);
  assert.throws(() => uninstall(opts(p)), /not valid JSON/);
  assert.equal(fs.readFileSync(p.hooksPath, 'utf8'), '{ "hooks": ');
  assert.equal(fs.existsSync(p.curlConfigPath), false);
  const st = status(opts(p));
  assert.equal(st.installed, false);
  assert.match(st.error, /not valid JSON/);

  fs.writeFileSync(p.hooksPath, Buffer.from([0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00]));
  assert.throws(() => install(opts(p)), /UTF-16/);
  write(p.hooksPath, '{"hooks": []}');
  assert.throws(() => install(opts(p)), /not an object/);
  assert.equal(fs.readFileSync(p.hooksPath, 'utf8'), '{"hooks": []}');
});

test('a port change rewrites only the curl config; hooks.json stays byte for byte', (t) => {
  const p = tmp(t);
  install(opts(p));
  const hooksBefore = fs.readFileSync(p.hooksPath);
  assert.equal(status(opts(p)).upToDate, true);
  assert.equal(status(opts(p, { port: PORT + 1 })).upToDate, false);
  assert.equal(onlyCurlConfigStale(opts(p, { port: PORT + 1 })), true);
  assert.deepEqual(writeCurlConfig(opts(p, { port: PORT + 1 })), { changed: true });
  assert.deepEqual(writeCurlConfig(opts(p, { port: PORT + 1 })), { changed: false });
  assert.match(fs.readFileSync(p.curlConfigPath, 'utf8'), /127\.0\.0\.1:47942\/vortex2-hook\/codex/);
  assert.deepEqual(fs.readFileSync(p.hooksPath), hooksBefore);
  assert.equal(status(opts(p, { port: PORT + 1 })).upToDate, true);
  // A new token likewise.
  const token2 = 'e'.repeat(48);
  assert.equal(status(opts(p, { port: PORT + 1, token: token2 })).upToDate, false);
  writeCurlConfig(opts(p, { port: PORT + 1, token: token2 }));
  assert.equal(status(opts(p, { port: PORT + 1, token: token2 })).upToDate, true);
  assert.deepEqual(fs.readFileSync(p.hooksPath), hooksBefore);
});

test('status: upToDate turns false when a field was edited or the curl config is missing', (t) => {
  const p = tmp(t);
  assert.deepEqual(status(opts(p)), { installed: false, upToDate: false, events: [] });
  install(opts(p));
  const st = status(opts(p));
  assert.equal(st.installed, true);
  assert.equal(st.upToDate, true);
  assert.deepEqual(st.events.sort(), EVENT_NAMES.slice().sort());

  const good = fs.readFileSync(p.hooksPath, 'utf8');
  const edits = [
    (d) => { d.hooks.Stop[0].hooks[0].timeout = 9; },
    (d) => { d.hooks.PermissionRequest[0].hooks[0].async = true; },
    (d) => { d.hooks.Stop[0].matcher = 'x'; },
    (d) => { d.hooks.Stop[0].hooks[0].statusMessage = 'hi'; },
    (d) => { d.hooks.PreToolUse[0].hooks[0].commandWindows += ' '; },
    (d) => { delete d.hooks.SessionEnd; },
    (d) => { d.hooks.Stop.push(JSON.parse(JSON.stringify(d.hooks.Stop[0]))); },
    (d) => { d.hooks.Elsewhere = [JSON.parse(JSON.stringify(d.hooks.Stop[0]))]; }
  ];
  for (const edit of edits) {
    const d = JSON.parse(good);
    edit(d);
    fs.writeFileSync(p.hooksPath, JSON.stringify(d));
    assert.equal(status(opts(p)).upToDate, false, String(edit));
    assert.equal(status(opts(p)).installed, true);
  }
  fs.writeFileSync(p.hooksPath, good);
  fs.unlinkSync(p.curlConfigPath);
  assert.equal(status(opts(p)).upToDate, false);
  assert.equal(onlyCurlConfigStale(opts(p)), true);
});

test('hasForeignAfterOurs spots a group added after a Vortex group', (t) => {
  const p = tmp(t);
  assert.equal(installer.hasForeignAfterOurs(opts(p)), false);
  install(opts(p));
  assert.equal(installer.hasForeignAfterOurs(opts(p)), false);
  const data = read(p.hooksPath);
  data.hooks.Stop.push({ hooks: [{ type: 'command', command: 'late.exe' }] });
  fs.writeFileSync(p.hooksPath, JSON.stringify(data));
  assert.equal(installer.hasForeignAfterOurs(opts(p)), true);
});

test('POSIX hook commands go through sh with single quotes and /dev/null', (t) => {
  const p = tmp(t);
  const c = installer.commandsFor(p.curlConfigPath, 'linux');
  assert.equal(c.STATUS, `curl -sf -o /dev/null --noproxy '*' --connect-timeout 1 -m 3 -A vortex2-codex-hook -K '${p.curlConfigPath}' --data-binary @- || true`);
  assert.equal(c.PERMIT, `curl -sf --noproxy '*' --connect-timeout 1 -m 55 -A vortex2-codex-hook -K '${p.curlConfigPath}' --data-binary @- || true`);
  assert.throws(() => install(opts(p, { curlConfigPath: path.join(p.dir, "a'b.curl") })), /unsupported/);
});
