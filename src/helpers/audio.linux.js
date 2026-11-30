'use strict';

// Vortex audio helper for Linux: the twin of audio.ps1. Master volume of the default sink through
// PipeWire's wpctl (falls back to pactl on PulseAudio-only systems). Same protocol:
//   out: {"type":"volume","level":0-100,"muted":bool,"device":"name"}
//        {"type":"audio-error","reason":"no-device|failed","message":"..."}
//   in:  {"cmd":"set","level":n} {"cmd":"mute","muted":bool} {"cmd":"step","delta":n} {"cmd":"get"}
// Exit 3 = neither wpctl nor pactl is available (permanent, do not restart).
// Changes made elsewhere (keyboard keys, the panel) arrive through `pactl subscribe` when it exists,
// with a slow poll as the safety net.

const { spawn } = require('node:child_process');
const { parseArgs, num, writeLine, watchParent, readCommands, run } = require('./linux-common');

const args = parseArgs();
const POLL_MS = Math.max(300, num(args.pollms, 1500));
const SINK = '@DEFAULT_AUDIO_SINK@';
watchParent(args.parent);

let backend = null; // 'wpctl' | 'pactl'
let lastSent = null;
let device = '';
let deviceAt = 0;

async function detect() {
  if ((await run('wpctl', ['get-volume', SINK])).ok) return 'wpctl';
  const p = await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
  if (p.ok) return 'pactl';
  return null;
}

async function readDevice() {
  if (Date.now() - deviceAt < 10000) return device;
  deviceAt = Date.now();
  if (backend === 'wpctl') {
    const r = await run('wpctl', ['inspect', SINK]);
    const m = /node\.description = "([^"]*)"/.exec(r.stdout) || /node\.nick = "([^"]*)"/.exec(r.stdout);
    device = m ? m[1] : '';
  } else {
    const name = (await run('pactl', ['get-default-sink'])).stdout.trim();
    const list = (await run('pactl', ['list', 'sinks'])).stdout;
    const block = list.split(/\n(?=Sink #)/).find((b) => b.includes(`Name: ${name}`)) || '';
    const m = /Description: (.*)/.exec(block);
    device = m ? m[1].trim() : name;
  }
  return device.slice(0, 120);
}

async function readState() {
  if (backend === 'wpctl') {
    const r = await run('wpctl', ['get-volume', SINK]);
    const m = /Volume:\s*([\d.]+)/.exec(r.stdout);
    if (!m) return null;
    return { level: Math.round(Math.min(1.5, Number(m[1])) * 100), muted: /\[MUTED\]/.test(r.stdout) };
  }
  const v = await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
  const mu = await run('pactl', ['get-sink-mute', '@DEFAULT_SINK@']);
  const m = /(\d+)%/.exec(v.stdout);
  if (!m) return null;
  return { level: Number(m[1]), muted: /yes/i.test(mu.stdout) };
}

async function emit(force) {
  let s;
  try {
    s = await readState();
  } catch {
    s = null;
  }
  if (!s) {
    writeLine({ type: 'audio-error', reason: 'no-device', message: 'no default sink' });
    return;
  }
  const level = Math.max(0, Math.min(100, s.level));
  const msg = { type: 'volume', level, muted: s.muted, device: await readDevice() };
  const line = JSON.stringify(msg);
  if (force || line !== lastSent) {
    lastSent = line;
    writeLine(msg);
  }
}

async function setLevel(n) {
  const l = Math.max(0, Math.min(100, Math.round(n)));
  if (backend === 'wpctl') return run('wpctl', ['set-volume', SINK, (l / 100).toFixed(2)]);
  return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${l}%`]);
}

async function setMute(m) {
  if (backend === 'wpctl') return run('wpctl', ['set-mute', SINK, m ? '1' : '0']);
  return run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', m ? '1' : '0']);
}

function toNumber(v) {
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

let chain = Promise.resolve();
function queue(fn) {
  chain = chain.then(fn, fn);
  return chain;
}

function watchEvents() {
  let child;
  try {
    child = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return;
  }
  child.on('error', () => {});
  let buf = '';
  let pending = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    if (!/'change' on (sink|server)/.test(buf)) {
      if (buf.length > 4096) buf = '';
      return;
    }
    buf = '';
    if (pending) return;
    pending = setTimeout(() => { pending = null; queue(() => emit(false)); }, 60);
  });
  process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
}

(async () => {
  backend = await detect();
  if (!backend) {
    writeLine({ type: 'audio-error', reason: 'failed', message: 'wpctl/pactl not found' });
    process.exit(3);
  }
  await emit(true);
  watchEvents();
  setInterval(() => queue(() => emit(false)), POLL_MS);
  readCommands((msg) => queue(async () => {
    try {
      switch (msg.cmd) {
        case 'set': {
          const n = toNumber(msg.level);
          if (n === null) return;
          await setLevel(n);
          break;
        }
        case 'mute':
          if (typeof msg.muted !== 'boolean') return;
          await setMute(msg.muted);
          break;
        case 'step': {
          const d = toNumber(msg.delta);
          if (d === null) return;
          const s = await readState();
          if (s) await setLevel(s.level + Math.max(-100, Math.min(100, d)));
          break;
        }
        case 'get':
          break;
        default:
          return;
      }
    } catch {
      writeLine({ type: 'audio-error', reason: 'failed', message: 'command failed' });
    }
    await emit(true);
  }));
})();
