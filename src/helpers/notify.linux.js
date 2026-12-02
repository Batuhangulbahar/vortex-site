'use strict';

// Vortex notification helper for Linux: the twin of notify.ps1. Watches the session bus for
// org.freedesktop.Notifications traffic (busctl monitor, JSON output), so every app that shows a desktop
// notification (Discord, Telegram, browsers, KDE apps, ...) is seen whatever daemon draws it
// (plasmashell, mako, dunst, ...). Same stdout protocol as notify.ps1:
//   {type:'status', access}                                        at start ('Allowed' once the monitor runs)
//   {type:'notification', id, appId, app, title, body, time, icon} a notification sent after the helper started
//   {type:'removed', id}                                           the notification was closed
//   {type:'error'}                                                 never with details
// stdin: {cmd:'pause'} (session locked: drop incoming), {cmd:'resume'}.
// Exit 3 = busctl is not available (permanent). Privacy: message text only ever goes to stdout.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { fileURLToPath } = require('node:url');
const { parseArgs, writeLine, watchParent, readCommands, limit } = require('./linux-common');

const args = parseArgs();
watchParent(args.parent);

const TITLE_MAX = 300;
const BODY_MAX = 600;
const APP_MAX = 80;
const ID_MAX = 300;
const ICON_BYTES_MAX = 200 * 1024;
const OWN_NAMES = new Set(['vortex', 'com.batu.vortex2']);

let paused = false;
const pending = new Map(); // `${sender}|${cookie}` -> notification fields waiting for the server's id
const iconCache = new Map(); // appId -> data URL or ''

// ---------------------------------------------------------------- icons

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// image-data hint (iiibiiay): raw RGB(A) rows -> PNG, scaled down (nearest) to at most 64 px.
function imageDataToPng(v) {
  if (!Array.isArray(v) || v.length < 7) return '';
  const [w, h, stride, hasAlpha, bps, channels, bytes] = v;
  if (!(w > 0 && h > 0 && w <= 1024 && h <= 1024 && bps === 8 && (channels === 3 || channels === 4))) return '';
  const src = Buffer.isBuffer(bytes) ? bytes : Buffer.from(Array.isArray(bytes) ? bytes : []);
  if (src.length < stride * (h - 1) + w * channels) return '';
  const scale = Math.max(1, Math.ceil(Math.max(w, h) / 64));
  const ow = Math.max(1, Math.floor(w / scale));
  const oh = Math.max(1, Math.floor(h / scale));
  const raw = Buffer.alloc((ow * 4 + 1) * oh);
  let o = 0;
  for (let y = 0; y < oh; y++) {
    raw[o++] = 0;
    for (let x = 0; x < ow; x++) {
      const i = (y * scale) * stride + (x * scale) * channels;
      raw[o++] = src[i];
      raw[o++] = src[i + 1];
      raw[o++] = src[i + 2];
      raw[o++] = hasAlpha && channels === 4 ? src[i + 3] : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ow, 0);
  ihdr.writeUInt32BE(oh, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

function fileToDataUrl(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > ICON_BYTES_MAX) return '';
    const buf = fs.readFileSync(file);
    if (buf[0] === 0x89 && buf[1] === 0x50) return `data:image/png;base64,${buf.toString('base64')}`;
    if (buf[0] === 0xff && buf[1] === 0xd8) return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch { /* unreadable */ }
  return '';
}

const ICON_ROOTS = [
  path.join(os.homedir(), '.local/share/icons'),
  path.join(os.homedir(), '.local/share/flatpak/exports/share/icons'),
  '/var/lib/flatpak/exports/share/icons',
  '/usr/share/icons'
];
const THEMES = ['hicolor', 'breeze', 'Papirus', 'Adwaita'];
const SIZES = ['64x64', '48x48', '128x128', '96x96', '256x256', '32x32'];

// A themed icon name ("discord", "org.telegram.desktop") -> PNG from the usual icon folders.
function themedIcon(name) {
  if (!name || !/^[A-Za-z0-9._-]{1,120}$/.test(name)) return '';
  for (const root of ICON_ROOTS) {
    for (const theme of THEMES) {
      for (const size of SIZES) {
        const f = path.join(root, theme, size, 'apps', `${name}.png`);
        if (fs.existsSync(f)) return fileToDataUrl(f);
      }
    }
  }
  const pix = path.join('/usr/share/pixmaps', `${name}.png`);
  return fs.existsSync(pix) ? fileToDataUrl(pix) : '';
}

function iconPath(value) {
  if (typeof value !== 'string' || !value) return '';
  if (/^file:\/\//i.test(value)) {
    try { return fileToDataUrl(fileURLToPath(value)); } catch { return ''; }
  }
  if (path.isAbsolute(value)) return fileToDataUrl(value);
  return themedIcon(value);
}

function hint(hints, ...keys) {
  for (const k of keys) {
    const h = hints && hints[k];
    if (h && Object.prototype.hasOwnProperty.call(h, 'data')) return h.data;
  }
  return undefined;
}

function resolveIcon(appId, appIcon, hints) {
  let icon = '';
  try { icon = imageDataToPng(hint(hints, 'image-data', 'image_data', 'icon_data')); } catch { icon = ''; }
  if (!icon) icon = iconPath(hint(hints, 'image-path', 'image_path'));
  if (!icon) icon = iconPath(appIcon);
  if (!icon) {
    if (!iconCache.has(appId)) iconCache.set(appId, themedIcon(appId) || themedIcon(appId.toLowerCase()));
    icon = iconCache.get(appId);
  }
  return icon || '';
}

// ---------------------------------------------------------------- bus traffic

// Plain text: notification bodies may carry a little markup (<b>, <a href>, &amp;).
function stripMarkup(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]{0,200}>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

// Desktop-file ids double as the app id ("discord", "org.telegram.desktop"): Vortex can launch them.
function appIdFor(appName, hints) {
  const entry = hint(hints, 'desktop-entry');
  const raw = typeof entry === 'string' && entry ? entry.replace(/\.desktop$/i, '') : String(appName || '');
  return raw.replace(/[^A-Za-z0-9 ._\-]/g, '').trim().slice(0, ID_MAX);
}

function onNotify(msg) {
  const data = msg.payload && msg.payload.data;
  if (!Array.isArray(data) || data.length < 7) return;
  const [appName, , appIcon, summary, body, , hints] = data;
  if (OWN_NAMES.has(String(appName || '').toLowerCase())) return;
  const appId = appIdFor(appName, hints);
  if (!appId || OWN_NAMES.has(appId.toLowerCase())) return;
  // Sent by a known client and answered with the server's id: wait for the reply to learn it.
  pending.set(`${msg.sender}|${msg.cookie}`, {
    appId,
    app: limit(String(appName || appId), APP_MAX),
    title: limit(stripMarkup(summary), TITLE_MAX),
    body: limit(stripMarkup(body), BODY_MAX),
    time: Math.round(Number(msg['timestamp-realtime']) / 1000) || Date.now(),
    appIcon,
    hints
  });
  if (pending.size > 200) pending.delete(pending.keys().next().value);
}

function onReturn(msg) {
  const key = `${msg.destination}|${msg.reply_cookie}`;
  const n = pending.get(key);
  if (!n) return;
  pending.delete(key);
  const id = msg.payload && Array.isArray(msg.payload.data) ? Number(msg.payload.data[0]) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0 || paused) return;
  writeLine({
    type: 'notification',
    id,
    appId: n.appId,
    app: n.app,
    title: n.title,
    body: n.body,
    time: n.time,
    icon: resolveIcon(n.appId, n.appIcon, n.hints)
  });
}

function onLine(line) {
  if (!line || line[0] !== '{') return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'method_call' && msg.member === 'Notify' && msg.interface === 'org.freedesktop.Notifications') {
    onNotify(msg);
  } else if (msg.type === 'method_return') {
    onReturn(msg);
  } else if (msg.type === 'signal' && msg.member === 'NotificationClosed') {
    const id = msg.payload && Array.isArray(msg.payload.data) ? Number(msg.payload.data[0]) : NaN;
    if (Number.isSafeInteger(id) && id > 0) writeLine({ type: 'removed', id });
  }
}

const child = spawn('busctl', [
  '--user', 'monitor', '--json=short',
  '--match', "type='method_call',interface='org.freedesktop.Notifications',member='Notify'",
  '--match', "type='method_return',sender='org.freedesktop.Notifications'",
  '--match', "type='signal',interface='org.freedesktop.Notifications',member='NotificationClosed'"
], { stdio: ['ignore', 'pipe', 'ignore'] });

let started = false;
child.on('error', (err) => {
  if (err && err.code === 'ENOENT') {
    writeLine({ type: 'status', access: 'Unspecified' });
    process.exit(3);
  }
  process.exit(4);
});
child.on('spawn', () => {
  started = true;
  writeLine({ type: 'status', access: 'Allowed' });
});
child.on('exit', () => process.exit(started ? 4 : 3));
process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });

let buffer = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    try { onLine(line); } catch { writeLine({ type: 'error' }); }
  }
  if (buffer.length > 8 * 1024 * 1024) buffer = '';
});

readCommands((cmd) => {
  if (cmd.cmd === 'pause') paused = true;
  else if (cmd.cmd === 'resume') paused = false;
});
