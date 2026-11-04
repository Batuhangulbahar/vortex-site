'use strict';

// Vortex statusline tap. Claude Code runs this as its statusLine command; it forwards a copy of
// the status-line JSON to Vortex (for the usage limits) and runs the user's original status-line
// command with the same input, so what Claude Code shows stays exactly the same.
//
// Usage: node statusline-tap.js <port> <token> <base64 of the original command | -> [<bash path>]
//
// Plain Node, no dependencies. It never prints anything of its own (except the short fallback
// line when there was no original command), and every Vortex error is ignored.

const http = require('node:http');
const { spawn } = require('node:child_process');

const STDIN_GUARD_MS = 1500;
const POST_LIMIT_MS = 250;
const POST_GRACE_MS = 60;

const [portArg, token, encoded, bashArg] = process.argv.slice(2);

let posted = true; // becomes false while a POST is in flight
let postDone = () => {};

function post(input) {
  const port = Number(portArg);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || !input.length) return;
  posted = false;
  const finish = () => {
    if (posted) return;
    posted = true;
    clearTimeout(limit);
    postDone();
  };
  let req;
  try {
    req = http.request({
      host: '127.0.0.1',
      port,
      path: '/vortex-statusline',
      method: 'POST',
      agent: false,
      headers: { 'X-Vortex-Token': token, 'Content-Type': 'application/json', 'Content-Length': input.length }
    }, (res) => {
      res.on('error', finish);
      res.on('end', finish);
      res.resume();
    });
  } catch {
    posted = true;
    return;
  }
  const limit = setTimeout(() => {
    try { req.destroy(); } catch { /* ignore */ }
    finish();
  }, POST_LIMIT_MS);
  req.on('error', finish);
  req.on('close', finish);
  try {
    req.end(input);
  } catch {
    finish();
  }
}

// Waits at most POST_GRACE_MS for the POST, then exits with the original command's code.
function exit(code) {
  if (posted) process.exit(code);
  const timer = setTimeout(() => process.exit(code), POST_GRACE_MS);
  postDone = () => {
    clearTimeout(timer);
    process.exit(code);
  };
}

function shortLine(input) {
  let data = {};
  try {
    data = JSON.parse(input.toString('utf8'));
  } catch {
    // keep the empty fallback
  }
  const model = (data && data.model && data.model.display_name) || 'Claude';
  const pct = data && data.context_window ? Number(data.context_window.used_percentage) : NaN;
  return Number.isFinite(pct) ? `${model} · ctx ${Math.round(pct)}%` : String(model);
}

function runOriginal(input) {
  if (!encoded || encoded === '-') {
    process.stdout.write(shortLine(input) + '\n', () => exit(0));
    return;
  }
  let command = '';
  try {
    command = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    command = '';
  }
  if (!command) {
    exit(0);
    return;
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // only meant for this script when Electron stands in for Node
  const bash = bashArg || process.env.CLAUDE_CODE_GIT_BASH_PATH || 'bash';
  let child;
  try {
    child = spawn(bash, ['-c', command], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true, env });
  } catch {
    exit(1);
    return;
  }
  child.on('error', () => exit(1));
  child.on('close', (code, signal) => exit(Number.isInteger(code) ? code : signal ? 1 : 0));
  child.stdin.on('error', () => {}); // EPIPE: the command did not read its input
  child.stdin.end(input);
}

let started = false;
const chunks = [];

function onInput() {
  if (started) return;
  started = true;
  clearTimeout(guard);
  process.stdin.removeAllListeners('data');
  try { process.stdin.pause(); } catch { /* ignore */ }
  const input = Buffer.concat(chunks);
  post(input);
  runOriginal(input);
}

// A stdin that never closes must not hang the status line.
const guard = setTimeout(onInput, STDIN_GUARD_MS);
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', onInput);
process.stdin.on('error', onInput);
