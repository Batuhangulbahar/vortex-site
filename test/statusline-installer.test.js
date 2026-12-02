'use strict';
// The status-line tap installer, always against temp folders (never the real ~/.claude).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../src/main/statusline-installer');
const { listBackups, MAX_BACKUPS } = require('../src/main/json-file');

const TOKEN = 'c'.repeat(48);
const NODE = 'C:/Program Files/nodejs/node.exe';
const BASH = 'C:/Program Files/Git/usr/bin/bash.exe';
// Batu's status line, exactly as it is in his settings.json.
const BATU_STATUSLINE = {
  type: 'command',
  command: '"C:\\Program Files\\Git\\usr\\bin\\bash.exe" ~/.claude/statusline.sh',
  refreshInterval: 3
};

const NONE = Symbol('no status line');
function fixture(statusLine = BATU_STATUSLINE) {
  const data = {
    model: 'opus',
    hooks: {
      Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47941/vortex2-hook', headers: { 'X-Vortex-Token': TOKEN }, timeout: 5 }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }]
    }
  };
  if (statusLine !== NONE) data.statusLine = statusLine;
  data.modelSettings = { thinking: true };
  data.theme = 'dark';
  return JSON.stringify(data, null, 2) + '\n'; // canonical: 2 spaces, LF, trailing newline
}

function setup(text = fixture()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-statusline-'));
  const settingsPath = path.join(dir, 'settings.json');
  if (text !== null) fs.writeFileSync(settingsPath, text);
  let clock = Date.UTC(2026, 10, 4, 9, 0, 0);
  const now = () => (clock += 1000);
  const opts = (extra = {}) => ({ settingsPath, port: 47941, token: TOKEN, nodePath: NODE, bashPath: BASH, now, ...extra });
  const read = () => fs.readFileSync(settingsPath, 'utf8');
  const json = () => JSON.parse(read());
  return { dir, settingsPath, opts, read, json, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('install then uninstall gives byte-identical settings for Batu\'s status line', (t) => {
  const env = setup();
  t.after(env.done);
  const before = env.read();
  const res = S.install(env.opts());
  assert.equal(res.state, 'installed');
  assert.equal(res.changed, true);
  assert.ok(res.backup && fs.existsSync(res.backup));
  const sl = env.json().statusLine;
  assert.deepEqual(Object.keys(sl), ['type', 'command', 'refreshInterval'], 'key order kept, no custom keys');
  assert.equal(sl.refreshInterval, 3);
  assert.ok(S.isTapCommand(sl.command));
  const parsed = S.parseTapCommand(sl.command);
  assert.equal(parsed.original, BATU_STATUSLINE.command);
  assert.equal(parsed.port, 47941);
  assert.equal(parsed.token, TOKEN);
  assert.equal(parsed.bashPath, BASH);
  assert.ok(sl.command.startsWith(`"${NODE}" "`));
  assert.ok(!sl.command.includes('\\'), 'forward slashes only');
  // Everything else is untouched.
  const { statusLine: _a, ...restAfter } = env.json();
  const { statusLine: _b, ...restBefore } = JSON.parse(before);
  assert.deepEqual(restAfter, restBefore);
  // The tap is copied next to settings.json, and the record says what was there.
  const tap = path.join(env.dir, S.TAP_NAME);
  assert.equal(fs.readFileSync(tap, 'utf8'), fs.readFileSync(S.TAP_SOURCE, 'utf8'));
  const sidecar = JSON.parse(fs.readFileSync(path.join(env.dir, S.SIDECAR_NAME), 'utf8'));
  assert.deepEqual(sidecar.original, BATU_STATUSLINE);
  assert.equal(sidecar.hadStatusLine, true);
  assert.equal(sidecar.addedRefreshInterval, false);
  assert.equal(sidecar.tapCommand, sl.command);

  const off = S.uninstall({ settingsPath: env.settingsPath, now: () => Date.now() });
  assert.equal(off.state, 'restored');
  assert.equal(off.changed, true);
  assert.equal(env.read(), before, 'identical bytes');
  assert.ok(!fs.existsSync(path.join(env.dir, S.SIDECAR_NAME)));
  assert.ok(!fs.existsSync(tap));
});

test('no status line: refused without allowNew; with it, added and removed byte-identically', (t) => {
  const env = setup(fixture(NONE));
  t.after(env.done);
  const before = env.read();
  assert.deepEqual(S.install(env.opts()), { changed: false, state: 'refused-no-statusline' });
  assert.equal(env.read(), before, 'nothing written');
  assert.ok(!fs.existsSync(path.join(env.dir, S.SIDECAR_NAME)));
  const res = S.install(env.opts({ allowNew: true }));
  assert.equal(res.state, 'installed');
  const sl = env.json().statusLine;
  assert.deepEqual(Object.keys(sl), ['type', 'command', 'refreshInterval']);
  assert.equal(S.parseTapCommand(sl.command).encoded, '-');
  const sidecar = JSON.parse(fs.readFileSync(path.join(env.dir, S.SIDECAR_NAME), 'utf8'));
  assert.equal(sidecar.hadStatusLine, false);
  assert.equal(sidecar.addedRefreshInterval, true);
  assert.equal(S.status({ settingsPath: env.settingsPath }).hadOriginal, false);
  assert.equal(S.uninstall({ settingsPath: env.settingsPath }).state, 'removed');
  assert.equal(env.read(), before);
});

test('a status line that is not a command is refused and left alone', (t) => {
  for (const sl of [{ type: 'static', text: 'hi' }, 'echo hi', { type: 'command', command: 5 }]) {
    const env = setup(fixture(sl));
    const before = env.read();
    assert.deepEqual(S.install(env.opts({ allowNew: true })), { changed: false, state: 'refused-not-command' });
    assert.equal(env.read(), before);
    env.done();
  }
});

test('a second install is idempotent and writes nothing', (t) => {
  const env = setup();
  t.after(env.done);
  S.install(env.opts());
  const after = env.read();
  const backups = listBackups(env.settingsPath).length;
  const tap = path.join(env.dir, S.TAP_NAME);
  const tapTime = fs.statSync(tap).mtimeMs;
  assert.deepEqual(S.install(env.opts()), { changed: false, state: 'already-installed' });
  assert.equal(env.read(), after);
  assert.equal(listBackups(env.settingsPath).length, backups);
  assert.equal(fs.statSync(tap).mtimeMs, tapTime);
  assert.deepEqual(S.status(env.opts()), { installed: true, upToDate: true, hadOriginal: true });
});

test('a new port, token or Node path is updated in place and keeps the original', (t) => {
  const env = setup();
  t.after(env.done);
  const before = env.read();
  S.install(env.opts());
  assert.equal(S.status(env.opts({ port: 50000 })).upToDate, false);
  assert.equal(S.status(env.opts({ token: 'd'.repeat(48) })).upToDate, false);
  assert.equal(S.status(env.opts({ nodePath: 'C:/other/node.exe' })).upToDate, false);
  const res = S.install(env.opts({ port: 50000, token: 'd'.repeat(48) }));
  assert.equal(res.state, 'installed');
  const parsed = S.parseTapCommand(env.json().statusLine.command);
  assert.equal(parsed.port, 50000);
  assert.equal(parsed.original, BATU_STATUSLINE.command, 'the original is never replaced by our own command');
  assert.equal(S.status(env.opts({ port: 50000, token: 'd'.repeat(48) })).upToDate, true);
  // An outdated tap copy is not up to date either, and install refreshes it.
  fs.writeFileSync(path.join(env.dir, S.TAP_NAME), '// old tap\n');
  assert.equal(S.status(env.opts({ port: 50000, token: 'd'.repeat(48) })).upToDate, false);
  assert.equal(S.install(env.opts({ port: 50000, token: 'd'.repeat(48) })).state, 'already-installed');
  assert.equal(S.status(env.opts({ port: 50000, token: 'd'.repeat(48) })).upToDate, true);
  S.uninstall({ settingsPath: env.settingsPath });
  assert.equal(env.read(), before);
});

test('a lost sidecar: the original is recovered from the tap command', (t) => {
  const env = setup();
  t.after(env.done);
  const before = env.read();
  S.install(env.opts());
  fs.unlinkSync(path.join(env.dir, S.SIDECAR_NAME));
  assert.equal(S.status(env.opts()).hadOriginal, true);
  const off = S.uninstall({ settingsPath: env.settingsPath });
  assert.equal(off.state, 'restored');
  assert.equal(env.read(), before);

  const env2 = setup(fixture(NONE));
  t.after(env2.done);
  const before2 = env2.read();
  S.install(env2.opts({ allowNew: true }));
  fs.unlinkSync(path.join(env2.dir, S.SIDECAR_NAME));
  assert.equal(S.uninstall({ settingsPath: env2.settingsPath }).state, 'removed');
  assert.equal(env2.read(), before2);
});

test('the user replaced the command since: it is left untouched, only the record goes', (t) => {
  const env = setup();
  t.after(env.done);
  S.install(env.opts());
  const mine = env.json();
  mine.statusLine.command = 'echo my own line';
  fs.writeFileSync(env.settingsPath, JSON.stringify(mine, null, 2) + '\n');
  const before = env.read();
  const off = S.uninstall({ settingsPath: env.settingsPath });
  assert.deepEqual(off, { changed: false, state: 'left-user-command' });
  assert.equal(env.read(), before);
  assert.ok(!fs.existsSync(path.join(env.dir, S.SIDECAR_NAME)));
  assert.deepEqual(S.uninstall({ settingsPath: env.settingsPath }), { changed: false, state: 'not-installed' });
  assert.equal(S.status(env.opts()).installed, false);
});

test('backups are exact copies and rotate', (t) => {
  const env = setup();
  t.after(env.done);
  const original = env.read();
  const first = S.install(env.opts());
  assert.equal(fs.readFileSync(first.backup, 'utf8'), original);
  for (let i = 0; i < MAX_BACKUPS + 3; i++) {
    S.install(env.opts({ port: 40000 + i }));
  }
  assert.equal(listBackups(env.settingsPath).length, MAX_BACKUPS);
});

test('key order of the whole file and unknown statusLine keys are preserved', (t) => {
  const custom = { type: 'command', padding: 2, command: 'echo "a b"', refreshInterval: 7, future: { x: 1 } };
  const env = setup(fixture(custom));
  t.after(env.done);
  const before = env.read();
  S.install(env.opts());
  const after = env.json();
  assert.deepEqual(Object.keys(after), ['model', 'hooks', 'statusLine', 'modelSettings', 'theme']);
  assert.deepEqual(Object.keys(after.statusLine), ['type', 'padding', 'command', 'refreshInterval', 'future']);
  assert.equal(after.statusLine.refreshInterval, 7);
  assert.deepEqual(after.statusLine.future, { x: 1 });
  S.uninstall({ settingsPath: env.settingsPath });
  assert.equal(env.read(), before);
});

test('CRLF files keep their line endings', (t) => {
  const env = setup(fixture().replace(/\n/g, '\r\n'));
  t.after(env.done);
  const before = env.read();
  S.install(env.opts());
  assert.ok(env.read().includes('\r\n'));
  S.uninstall({ settingsPath: env.settingsPath });
  assert.equal(env.read(), before);
});

test('bad input: invalid port/token, broken JSON, missing Node path', (t) => {
  const env = setup();
  t.after(env.done);
  assert.throws(() => S.install(env.opts({ port: 0 })), /invalid port/);
  assert.throws(() => S.install(env.opts({ token: 'a b' })), /invalid token/);
  assert.throws(() => S.install(env.opts({ nodePath: '' })), /Node/);
  fs.writeFileSync(env.settingsPath, '{ broken');
  assert.throws(() => S.install(env.opts()), /not valid JSON/);
  assert.equal(fs.readFileSync(env.settingsPath, 'utf8'), '{ broken');
  assert.match(S.status(env.opts()).error, /not valid JSON/);
});

test('electron fallback: the bash-only prefix runs Electron as Node', () => {
  const cmd = S.buildTapCommand({ nodePath: 'C:\\Apps\\Vortex\\electron.exe', nodeIsElectron: true, tapPath: 'C:\\x\\vortex2-statusline-tap.js', port: 1, token: TOKEN, original: 'echo hi', bashPath: 'bash' });
  assert.ok(cmd.startsWith('ELECTRON_RUN_AS_NODE=1 "C:/Apps/Vortex/electron.exe"'));
  assert.equal(S.parseTapCommand(cmd).original, 'echo hi');
  assert.deepEqual(S.findNode({ where: () => [], execPath: 'C:\\Apps\\Vortex\\electron.exe', existsImpl: () => false, platform: 'win32' }),
    { nodePath: 'C:/Apps/Vortex/electron.exe', nodeIsElectron: true });
  assert.deepEqual(S.findNode({ where: () => ['C:\\nvm\\node.exe'], existsImpl: () => true, platform: 'win32' }), { nodePath: 'C:/nvm/node.exe', nodeIsElectron: false });
  assert.equal(S.findBash({ env: { CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe' }, existsImpl: () => true, platform: 'win32' }), 'D:/Git/bin/bash.exe');
  assert.equal(S.findBash({ env: {}, existsImpl: () => false, platform: 'win32' }), 'bash');
  // Linux: node from PATH (no .exe), bash from /bin.
  assert.deepEqual(S.findNode({ where: () => ['/usr/bin/node'], existsImpl: () => true, platform: 'linux' }), { nodePath: '/usr/bin/node', nodeIsElectron: false });
  assert.equal(S.findBash({ env: {}, existsImpl: (p) => p === '/bin/bash', platform: 'linux' }), '/bin/bash');
});
