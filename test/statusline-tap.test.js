'use strict';
// The real statusline tap script, run from a temp copy against a fake original status line
// (`node fake-orig.js` through Git Bash). Skipped when Git Bash is not installed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { findBash, TAP_SOURCE } = require('../src/main/statusline-installer');

const BASH = findBash();
const HAS_BASH = BASH !== 'bash' && fs.existsSync(BASH);
const TOKEN = 'e'.repeat(48);
const slash = (p) => p.replace(/\\/g, '/');

// Prints a fixed two-line status (with Turkish characters and an ANSI colour), then a digest of
// what it read on stdin, and exits with code 3.
const FAKE_ORIG = `
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const input = Buffer.concat(chunks);
  const sum = require('crypto').createHash('sha1').update(input).digest('hex').slice(0, 12);
  process.stdout.write('\\u001b[36mʕ•ᴥ•ʔ\\u001b[0m Opus · çalışıyor ğüşöİı 5h 64%\\n' + 'ctx ' + input.length + ' ' + sum + '\\n');
  process.exitCode = 3;
});
`;

const INPUT = Buffer.from(JSON.stringify({
  session_id: 'tap-test',
  model: { id: 'claude-opus-5-5', display_name: 'Opus' },
  workspace: { current_dir: 'C:/dev/proje-çalışma' },
  context_window: { used_percentage: 41.6 },
  cost: { total_cost_usd: 1.8, total_duration_ms: 2520000 },
  rate_limits: { five_hour: { used_percentage: 64, resets_at: 1795807982 } }
}), 'utf8');

let dir;
let tap;
let original;

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-tap-'));
  tap = path.join(dir, 'vortex2-statusline-tap.js');
  fs.copyFileSync(TAP_SOURCE, tap);
  const fake = path.join(dir, 'fake-orig.js');
  fs.writeFileSync(fake, FAKE_ORIG);
  original = `"${slash(process.execPath)}" "${slash(fake)}"`;
});

test.after(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

// Runs a command line with `input` on stdin (closeStdin false keeps stdin open).
function run(file, args, { input = INPUT, closeStdin = true } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', () => {});
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), ms: Date.now() - started }));
    child.stdin.on('error', () => {});
    if (closeStdin) child.stdin.end(input);
    else child.stdin.write(input);
  });
}

function runTap(port, encoded, opts) {
  return run(process.execPath, [tap, String(port), TOKEN, encoded, BASH], opts);
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function closedPort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

test('stdout is byte-exact (Turkish text, colours) and the exit code is kept', { skip: !HAS_BASH && 'Git Bash not found' }, async () => {
  const direct = await run(BASH, ['-c', original]);
  assert.equal(direct.code, 3);
  assert.ok(direct.stdout.toString('utf8').includes('çalışıyor ğüşöİı'));
  const port = await closedPort();
  const tapped = await runTap(port, b64(original));
  assert.equal(tapped.code, 3);
  assert.ok(tapped.stdout.equals(direct.stdout), `different output:\n${tapped.stdout}\nvs\n${direct.stdout}`);
});

test('the POST reaches Vortex with the token and the very same bytes', { skip: !HAS_BASH && 'Git Bash not found' }, async () => {
  const got = [];
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, token: req.headers['x-vortex-token'], type: req.headers['content-type'], body: Buffer.concat(chunks) });
      res.writeHead(204);
      res.end();
    });
  });
  try {
    const direct = await run(BASH, ['-c', original]);
    const tapped = await runTap(server.address().port, b64(original));
    assert.ok(tapped.stdout.equals(direct.stdout));
    assert.equal(got.length, 1);
    assert.equal(got[0].method, 'POST');
    assert.equal(got[0].url, '/vortex-statusline');
    assert.equal(got[0].token, TOKEN);
    assert.equal(got[0].type, 'application/json');
    assert.ok(got[0].body.equals(INPUT));
  } finally {
    server.close();
  }
});

test('Vortex not running, or hanging: same output, and well under a second extra', { skip: !HAS_BASH && 'Git Bash not found' }, async () => {
  const direct = await run(BASH, ['-c', original]);
  const refused = await runTap(await closedPort(), b64(original));
  assert.ok(refused.stdout.equals(direct.stdout));
  assert.equal(refused.code, 3);
  assert.ok(refused.ms < 1000 + direct.ms, `took ${refused.ms} ms (direct ${direct.ms} ms)`);

  const sockets = new Set();
  const hanging = await listen(() => {}); // accepts, reads, never answers
  hanging.on('connection', (s) => sockets.add(s));
  try {
    const slow = await runTap(hanging.address().port, b64(original));
    assert.ok(slow.stdout.equals(direct.stdout));
    assert.equal(slow.code, 3);
    assert.ok(slow.ms < 1000 + direct.ms, `took ${slow.ms} ms (direct ${direct.ms} ms)`);
  } finally {
    for (const s of sockets) s.destroy();
    hanging.close();
  }
});

test('without an original command it prints the short line', async () => {
  const res = await runTap(await closedPort(), '-');
  assert.equal(res.code, 0);
  assert.equal(res.stdout.toString('utf8'), 'Opus · ctx 42%\n');
  const bare = await runTap(await closedPort(), '-', { input: Buffer.from('{}') });
  assert.equal(bare.stdout.toString('utf8'), 'Claude\n');
});

test('a stdin that never closes still ends the run at about 1.6 s', async () => {
  const res = await runTap(await closedPort(), '-', { closeStdin: false });
  assert.equal(res.stdout.toString('utf8'), 'Opus · ctx 42%\n');
  assert.ok(res.ms >= 1400 && res.ms < 3000, `took ${res.ms} ms`);
});
