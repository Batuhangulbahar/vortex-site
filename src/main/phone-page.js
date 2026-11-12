'use strict';

// phone: the page the phone sees. Inline HTML and CSS only, no scripts, no external resources,
// mobile-first, EN/TR by Accept-Language. Pure: every dynamic value is HTML-escaped here and the
// server only streams the string. The strings live in the locale files under the built key
// 'phone.page.' + name; a small EN table covers a missing row.

const os = require('node:os');
const i18n = require('../shared/i18n');

const DICTS = i18n.loadLocales();
const KEY_PREFIX = 'phone.page.';

const FALLBACK = {
  title: 'Vortex · {host}',
  files: 'Files on the PC',
  noFiles: 'The Drawer is empty.',
  download: 'Download',
  send: 'Send to the PC',
  choose: 'Choose files',
  upload: 'Upload',
  limits: 'Up to {files} files, {mb} MB each',
  done: '{n} file(s) sent. They are in the Drawer.',
  errorTooLarge: 'A file was too large.',
  errorTooMany: 'Too many files at once.',
  errorFailed: 'The upload failed. Try again.',
  errorBusy: 'Another upload is running. Try again in a moment.',
  footer: 'This page works only on your network and only while sharing is on in Vortex.'
};

const ERROR_NAMES = { 'too-large': 'errorTooLarge', 'too-many': 'errorTooMany', busy: 'errorBusy' };

function str(lang, name, params) {
  const key = KEY_PREFIX + name;
  const pick = (dict) => (dict && typeof dict[key] === 'string' ? dict[key] : undefined);
  const text = pick(DICTS[lang]) ?? pick(DICTS.en) ?? FALLBACK[name] ?? name;
  return i18n.interpolate(text, params);
}

// 'tr' when the first Accept-Language tag starts with tr, else 'en'.
function pickLang(acceptLanguage) {
  if (typeof acceptLanguage !== 'string') return 'en';
  const first = acceptLanguage.split(',')[0].trim().toLowerCase();
  return first.startsWith('tr') ? 'tr' : 'en';
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function humanSize(bytes, lang) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const text = i === 0 ? String(Math.round(v)) : v.toFixed(v >= 10 ? 0 : 1);
  return (lang === 'tr' ? text.replace('.', ',') : text) + ' ' + units[i];
}

// `query` may be the raw search string ('?done=2'), a URLSearchParams or a plain object.
function readQuery(query) {
  if (!query) return { done: null, error: null };
  let params;
  if (typeof query === 'string') params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  else if (query instanceof URLSearchParams) params = query;
  else if (typeof query === 'object') params = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
  else return { done: null, error: null };
  const done = params.get('done');
  const error = params.get('error');
  return {
    done: done !== null && /^\d{1,3}$/.test(done) ? Number(done) : null,
    error: error !== null && /^[a-z-]{1,32}$/.test(error) ? error : null
  };
}

const CSS = [
  '*{box-sizing:border-box}',
  'html{background:#000}',
  'body{margin:0;padding:16px;font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e6e6e6;background:#000;min-height:100vh}',
  'main{max-width:34rem;margin:0 auto}',
  'h1{font-size:22px;margin:4px 0 2px;letter-spacing:.2px}',
  '.host{margin:0 0 16px;color:#9a9a9a;font-size:14px;word-break:break-word}',
  '.card{background:#141414;border:1px solid #262626;border-radius:14px;padding:14px 16px;margin:0 0 14px}',
  'h2{font-size:15px;margin:0 0 10px;color:#bdbdbd;font-weight:600}',
  'ul{list-style:none;margin:0;padding:0}',
  'li{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid #262626}',
  'li:first-child{border-top:0;padding-top:2px}',
  '.name{flex:1;min-width:0;overflow-wrap:anywhere}',
  '.size{color:#9a9a9a;font-size:13px;white-space:nowrap}',
  '.dl,button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border-radius:12px;border:1px solid #3a3a3a;background:#1f1f1f;color:#e6e6e6;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}',
  'button{width:100%;margin-top:12px;background:#e6e6e6;color:#000;border-color:#e6e6e6}',
  'input[type=file]{display:block;width:100%;min-height:44px;padding:10px;border-radius:12px;border:1px dashed #3a3a3a;background:#0d0d0d;color:#e6e6e6;font:inherit}',
  'label{display:block;margin-bottom:8px;color:#bdbdbd;font-size:14px}',
  '.limits{margin:8px 0 0;color:#9a9a9a;font-size:13px}',
  '.empty{margin:0;color:#9a9a9a}',
  '.status{border-radius:12px;padding:12px 14px;margin:0 0 14px;font-weight:600}',
  '.status.ok{background:#12301c;color:#b7f0c6}',
  '.status.err{background:#3a1414;color:#ffb3b3}',
  'footer{margin:18px 0 8px;color:#6f6f6f;font-size:13px;text-align:center}'
].join('');

// renderPage({ lang, files, status, maxFiles, maxMb, query }) → HTML. `files` are drawer items
// ({ id, name, size, kind }); only regular files are listed. `status` may carry { hostname } (the
// PC name shown under the title; os.hostname() otherwise).
function renderPage({ lang = 'en', files = [], status = null, maxFiles = 10, maxMb = 200, query = null } = {}) {
  const L = lang === 'tr' ? 'tr' : 'en';
  const hostname = status && typeof status.hostname === 'string' && status.hostname ? status.hostname : os.hostname();
  const q = readQuery(query);
  const list = Array.isArray(files) ? files.filter((f) => f && typeof f === 'object' && f.kind === 'file' && typeof f.id === 'string' && /^[0-9a-f]{6,32}$/.test(f.id)) : [];

  let statusLine = '';
  if (q.done !== null) statusLine = `<p class="status ok">${escapeHtml(str(L, 'done', { n: q.done }))}</p>`;
  else if (q.error !== null) statusLine = `<p class="status err">${escapeHtml(str(L, ERROR_NAMES[q.error] || 'errorFailed'))}</p>`;

  const rows = list.length
    ? '<ul>' + list.map((f) => {
      const size = humanSize(f.size, L);
      return `<li><span class="name">${escapeHtml(f.name)}</span>` +
        (size ? `<span class="size">${escapeHtml(size)}</span>` : '') +
        `<a class="dl" href="f/${encodeURIComponent(f.id)}">${escapeHtml(str(L, 'download'))}</a></li>`;
    }).join('') + '</ul>'
    : `<p class="empty">${escapeHtml(str(L, 'noFiles'))}</p>`;

  const title = str(L, 'title', { host: hostname });
  return '<!doctype html><html lang="' + L + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer">' +
    `<title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main>` +
    `<h1>Vortex</h1><p class="host">${escapeHtml(hostname)}</p>` +
    statusLine +
    `<section class="card"><h2>${escapeHtml(str(L, 'files'))}</h2>${rows}</section>` +
    `<section class="card"><h2>${escapeHtml(str(L, 'send'))}</h2>` +
    '<form method="post" enctype="multipart/form-data" action="u">' +
    `<label for="f">${escapeHtml(str(L, 'choose'))}</label><input id="f" type="file" name="f" multiple>` +
    `<p class="limits">${escapeHtml(str(L, 'limits', { files: maxFiles, mb: maxMb }))}</p>` +
    `<button type="submit">${escapeHtml(str(L, 'upload'))}</button></form></section>` +
    `<footer>${escapeHtml(str(L, 'footer'))}</footer></main></body></html>`;
}

module.exports = { renderPage, escapeHtml, pickLang, humanSize, readQuery, str, FALLBACK };
