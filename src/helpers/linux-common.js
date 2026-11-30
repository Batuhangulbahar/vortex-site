'use strict';

// Shared plumbing for the Linux helper twins (media.linux.js, audio.linux.js, notify.linux.js).
// Same contract as the .ps1 helpers: one JSON object per stdout line, one JSON command per stdin line,
// exit when the parent process is gone or stdin closes. Runs on plain Node (ELECTRON_RUN_AS_NODE).

const { execFile } = require('node:child_process');

// "-Parent 123 -IntervalMs 500" and "--parent 123" both work: the .ps1 argument style is kept.
function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--?([A-Za-z][\w-]*)$/.exec(argv[i]);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const next = argv[i + 1];
    if (next !== undefined && !/^--?[A-Za-z]/.test(next)) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function writeLine(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {
    process.exit(0);
  }
}

process.stdout.on('error', () => process.exit(0)); // EPIPE: the parent is gone

function watchParent(parentPid, intervalMs = 2000) {
  const pid = Number(parentPid);
  if (!Number.isInteger(pid) || pid <= 0) return;
  const t = setInterval(() => {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') process.exit(0);
    }
  }, intervalMs);
  t.unref();
}

function readCommands(onCommand) {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line || line.length > 4096) continue;
      let cmd;
      try { cmd = JSON.parse(line); } catch { continue; }
      if (cmd && typeof cmd === 'object' && typeof cmd.cmd === 'string') {
        try { onCommand(cmd); } catch { /* one bad command must not kill the helper */ }
      }
    }
    if (buffer.length > 65536) buffer = '';
  });
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('error', () => process.exit(0));
}

// execFile as a promise that never rejects: { ok, stdout, code }.
function run(cmd, args, { timeout = 3000, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer, encoding: 'utf8' }, (err, stdout) => {
      resolve({ ok: !err, stdout: stdout || '', code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, missing: !!(err && err.code === 'ENOENT') });
    });
  });
}

function limit(s, max) {
  const t = typeof s === 'string' ? s : (s === null || s === undefined ? '' : String(s));
  return t.length > max ? t.slice(0, max) : t;
}

module.exports = { parseArgs, num, writeLine, watchParent, readCommands, run, limit };
