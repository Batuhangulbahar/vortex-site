'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { renderPage, escapeHtml, pickLang, humanSize, readQuery, str, FALLBACK } = require('../src/main/phone-page.js');

const ROOT = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/locales/en.json'), 'utf8'));
const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/locales/tr.json'), 'utf8'));

const FILES = [
  { id: 'abcdef123456', name: 'report <final>.pdf', size: 1536, kind: 'file' },
  { id: 'abcdef123457', name: 'folder', size: null, kind: 'dir' },
  { id: '<script>', name: 'bad id', size: 1, kind: 'file' },
  { id: 'abcdef123458', name: 'photo "a" & b.jpg', size: 2 * 1024 * 1024, kind: 'file' }
];

test('escapeHtml neutralises every HTML-significant character', () => {
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(42), '42');
});

test('pickLang reads the first Accept-Language tag', () => {
  assert.equal(pickLang('tr-TR,tr;q=0.9,en;q=0.8'), 'tr');
  assert.equal(pickLang('TR'), 'tr');
  assert.equal(pickLang('en-US,en;q=0.9,tr;q=0.8'), 'en');
  assert.equal(pickLang('de'), 'en');
  assert.equal(pickLang(undefined), 'en');
});

test('every phone.page.* row exists in both locale files and str() reads them', () => {
  for (const name of Object.keys(FALLBACK)) {
    const key = 'phone.page.' + name;
    assert.ok(key in en, 'en ' + key);
    assert.ok(key in tr, 'tr ' + key);
    assert.equal(str('en', name, { host: 'H', files: 1, mb: 2, n: 3 }), en[key].replace('{host}', 'H').replace('{files}', '1').replace('{mb}', '2').replace('{n}', '3'));
  }
  assert.equal(str('tr', 'download'), tr['phone.page.download']);
  assert.equal(str('en', 'nope.missing'), 'nope.missing', 'unknown names fall back to the name');
});

test('EN and TR pages carry the localized titles, cards and buttons', () => {
  const enPage = renderPage({ lang: 'en', files: FILES, status: { hostname: 'BATU-PC' }, maxFiles: 10, maxMb: 200 });
  const trPage = renderPage({ lang: 'tr', files: FILES, status: { hostname: 'BATU-PC' }, maxFiles: 10, maxMb: 200 });
  assert.ok(enPage.includes('<title>Vortex · BATU-PC</title>'));
  assert.ok(trPage.includes('<title>Vortex · BATU-PC</title>'));
  assert.ok(enPage.includes('<html lang="en">'));
  assert.ok(trPage.includes('<html lang="tr">'));
  assert.ok(enPage.includes(escapeHtml(en['phone.page.files'])));
  assert.ok(trPage.includes(escapeHtml(tr['phone.page.files'])));
  assert.ok(enPage.includes('>' + escapeHtml(en['phone.page.send']) + '<'));
  assert.ok(trPage.includes('>' + escapeHtml(tr['phone.page.send']) + '<'));
  assert.ok(enPage.includes('>' + escapeHtml(en['phone.page.upload']) + '<'));
  assert.ok(trPage.includes('>' + escapeHtml(tr['phone.page.upload']) + '<'));
  assert.ok(enPage.includes('Up to 10 files, 200 MB each'));
  assert.ok(trPage.includes('En çok 10 dosya, her biri 200 MB'));
  assert.ok(enPage.includes(escapeHtml(en['phone.page.footer'])));
  assert.ok(trPage.includes(escapeHtml(tr['phone.page.footer'])));
});

test('the page has no scripts, no absolute URLs and escapes every file name', () => {
  const page = renderPage({ lang: 'en', files: FILES, status: { hostname: 'PC <1>' } });
  assert.ok(!/<script/i.test(page));
  assert.ok(!/https?:\/\//i.test(page), 'no absolute URLs');
  assert.ok(!page.includes('<final>'), 'raw file name must not appear');
  assert.ok(page.includes('report &lt;final&gt;.pdf'));
  assert.ok(page.includes('photo &quot;a&quot; &amp; b.jpg'));
  assert.ok(page.includes('PC &lt;1&gt;'));
  assert.ok(!page.includes('<script>'), 'a bad id is never rendered');
  assert.ok(!page.includes('folder'), 'folders are not offered');
  assert.ok(page.includes('href="f/abcdef123456"'));
  assert.ok(page.includes('href="f/abcdef123458"'));
  assert.ok(page.includes('action="u"'));
  assert.ok(page.includes('method="post"'));
  assert.ok(page.includes('enctype="multipart/form-data"'));
  assert.ok(page.includes('type="file" name="f" multiple'));
  assert.ok(page.includes('1.5 KB') && page.includes('2.0 MB'));
});

test('an empty drawer shows the empty line', () => {
  const page = renderPage({ lang: 'tr', files: [], status: { hostname: 'X' } });
  assert.ok(page.includes(escapeHtml(tr['phone.page.noFiles'])));
  assert.ok(!page.includes('<ul>'));
});

test('the status line follows ?done= and ?error=', () => {
  const h = { hostname: 'X' };
  assert.ok(renderPage({ lang: 'en', query: '?done=2', status: h }).includes('2 file(s) sent. They are in the Drawer.'));
  assert.ok(renderPage({ lang: 'tr', query: '?done=1', status: h }).includes('1 dosya gönderildi'));
  assert.ok(renderPage({ lang: 'en', query: '?error=too-large', status: h }).includes(en['phone.page.errorTooLarge']));
  assert.ok(renderPage({ lang: 'en', query: '?error=too-many', status: h }).includes(en['phone.page.errorTooMany']));
  assert.ok(renderPage({ lang: 'en', query: '?error=busy', status: h }).includes(en['phone.page.errorBusy']));
  assert.ok(renderPage({ lang: 'en', query: '?error=failed', status: h }).includes(en['phone.page.errorFailed']));
  assert.ok(renderPage({ lang: 'en', query: '?error=what-is-this', status: h }).includes(en['phone.page.errorFailed']));
  const injected = renderPage({ lang: 'en', query: '?error=<img src=x>', status: h });
  assert.ok(!injected.includes('<img'));
  assert.ok(!renderPage({ lang: 'en', status: h }).includes('class="status'));
  assert.deepEqual(readQuery('?done=3&error=busy'), { done: 3, error: 'busy' });
  assert.deepEqual(readQuery({ done: 'x' }), { done: null, error: null });
  assert.deepEqual(readQuery(new URLSearchParams('error=too-large')), { done: null, error: 'too-large' });
  assert.deepEqual(readQuery(null), { done: null, error: null });
});

test('humanSize', () => {
  assert.equal(humanSize(0, 'en'), '0 B');
  assert.equal(humanSize(999, 'en'), '999 B');
  assert.equal(humanSize(1536, 'en'), '1.5 KB');
  assert.equal(humanSize(1536, 'tr'), '1,5 KB');
  assert.equal(humanSize(50 * 1024 * 1024, 'en'), '50 MB');
  assert.equal(humanSize(3 * 1024 ** 3, 'en'), '3.0 GB');
  assert.equal(humanSize(null, 'en'), '');
});

test('phone-page requires without Electron and uses os.hostname by default', () => {
  const page = renderPage({});
  assert.ok(page.startsWith('<!doctype html>'));
  assert.ok(page.includes(escapeHtml(require('node:os').hostname())));
});
