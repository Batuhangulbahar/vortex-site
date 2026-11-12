'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');

const { parseContentType, parsePartHeaders, createMultipartParser, MAX_HEADER_BYTES } = require('../src/main/multipart.js');

const B = 'XyZboundary123';

// Builds a multipart body. parts: [{ name, filename, type, data, lf }]
function body(parts, { lf = false, close = true } = {}) {
  const nl = lf ? '\n' : '\r\n';
  let out = '';
  for (const p of parts) {
    out += `--${B}${nl}`;
    out += `Content-Disposition: form-data; name="${p.name}"` + (p.filename !== undefined ? `; filename="${p.filename}"` : '') + nl;
    if (p.type) out += `Content-Type: ${p.type}${nl}`;
    out += nl + p.data + nl;
  }
  if (close) out += `--${B}--${nl}`;
  return Buffer.from(out, 'utf8');
}

// Runs the parser over `buf`, fed in `chunk` byte slices. Resolves to the collected result.
function run(buf, { chunk = buf.length, maxParts, maxFileBytes, sinkAbort } = {}) {
  return new Promise((resolve) => {
    const files = [];
    const errors = [];
    let done = false;
    const parser = createMultipartParser({
      boundary: B,
      maxParts,
      maxFileBytes,
      onPart(info) {
        const chunks = [];
        const rec = { info, data: null, destroyed: false };
        files.push(rec);
        const sink = new Writable({
          write(c, enc, cb) {
            chunks.push(Buffer.from(c));
            cb();
          }
        });
        sink.on('finish', () => {
          rec.data = Buffer.concat(chunks).toString('utf8');
        });
        sink.on('close', () => {
          if (rec.data === null) {
            rec.destroyed = true;
            rec.partial = Buffer.concat(chunks).toString('utf8');
          }
        });
        sink.on('error', () => {});
        if (sinkAbort) sinkAbort(sink);
        return sink;
      },
      onError: (code) => errors.push(code),
      onDone: () => {
        done = true;
      }
    });
    parser.on('finish', () => setImmediate(() => resolve({ files, errors, done })));
    let i = 0;
    const feed = () => {
      if (i >= buf.length) return parser.end();
      const next = buf.subarray(i, Math.min(buf.length, i + chunk));
      i += chunk;
      if (!parser.write(next)) parser.once('drain', feed);
      else setImmediate(feed);
      return undefined;
    };
    feed();
  });
}

test('parseContentType reads quoted and unquoted boundaries and ignores charset', () => {
  assert.deepEqual(parseContentType('multipart/form-data; boundary=----abc'), { type: 'multipart/form-data', boundary: '----abc' });
  assert.deepEqual(parseContentType('multipart/form-data; boundary="----a b c"'), { type: 'multipart/form-data', boundary: '----a b c' });
  assert.deepEqual(parseContentType('Multipart/Form-Data; charset=utf-8; boundary=zz'), { type: 'multipart/form-data', boundary: 'zz' });
  assert.deepEqual(parseContentType('text/plain; charset=utf-8'), { type: 'text/plain', boundary: null });
  assert.deepEqual(parseContentType('multipart/form-data; boundary='), { type: 'multipart/form-data', boundary: null });
  assert.equal(parseContentType(undefined), null);
  assert.equal(parseContentType(''), null);
  assert.equal(parseContentType(42), null);
});

test('parsePartHeaders picks name, filename and content type', () => {
  const h = parsePartHeaders('Content-Disposition: form-data; name="f"; filename="a b.txt"\r\nContent-Type: text/plain; charset=x');
  assert.deepEqual(h, { name: 'f', filename: 'a b.txt', contentType: 'text/plain' });
  assert.deepEqual(parsePartHeaders('Content-Disposition: form-data; name="field"'), { name: 'field', filename: null, contentType: 'application/octet-stream' });
  const star = parsePartHeaders("Content-Disposition: form-data; name=\"f\"; filename=\"x.bin\"; filename*=UTF-8''%C3%A7ay.txt");
  assert.equal(star.filename, 'çay.txt');
});

test('one file part is streamed to the sink', async () => {
  const res = await run(body([{ name: 'f', filename: 'hello.txt', type: 'text/plain', data: 'hello world' }]));
  assert.equal(res.errors.length, 0);
  assert.equal(res.done, true);
  assert.equal(res.files.length, 1);
  assert.deepEqual(res.files[0].info, { name: 'f', filename: 'hello.txt', contentType: 'text/plain' });
  assert.equal(res.files[0].data, 'hello world');
});

test('two files and a field: the field is ignored, both files arrive intact', async () => {
  const res = await run(body([
    { name: 'note', data: 'just a field' },
    { name: 'f', filename: 'a.txt', data: 'AAA' },
    { name: 'f', filename: 'b.txt', data: 'BBBB\r\nline two\r\n' }
  ]));
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.files.map((f) => f.info.filename), ['a.txt', 'b.txt']);
  assert.deepEqual(res.files.map((f) => f.data), ['AAA', 'BBBB\r\nline two\r\n']);
  assert.equal(res.done, true);
});

test('LF-only bodies parse like CRLF ones', async () => {
  const res = await run(body([{ name: 'f', filename: 'lf.txt', data: 'line1\nline2' }], { lf: true }));
  assert.deepEqual(res.errors, []);
  assert.equal(res.files[0].data, 'line1\nline2');
  assert.equal(res.done, true);
});

test('a boundary split across chunks (fed byte by byte) is still found', async () => {
  const data = 'x'.repeat(100) + '\r\n--not-the-boundary\r\n' + 'y'.repeat(50);
  const buf = body([{ name: 'f', filename: 'one.bin', data }, { name: 'f', filename: 'two.bin', data: 'Z' }]);
  for (const chunk of [1, 2, 3, 7, 13]) {
    const res = await run(buf, { chunk });
    assert.deepEqual(res.errors, [], 'chunk ' + chunk);
    assert.equal(res.files.length, 2);
    assert.equal(res.files[0].data, data);
    assert.equal(res.files[1].data, 'Z');
    assert.equal(res.done, true);
  }
});

test('binary data that contains CR, LF and dashes survives', async () => {
  const bytes = Buffer.alloc(3000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256;
  const nl = '\r\n';
  const buf = Buffer.concat([
    Buffer.from(`--${B}${nl}Content-Disposition: form-data; name="f"; filename="bin.dat"${nl}${nl}`),
    bytes,
    Buffer.from(`${nl}--${B}--${nl}`)
  ]);
  const chunks = [];
  await new Promise((resolve) => {
    const parser = createMultipartParser({
      boundary: B,
      onPart: () => new Writable({ write(c, e, cb) { chunks.push(Buffer.from(c)); cb(); } }),
      onError: () => assert.fail('no error expected'),
      onDone: () => {}
    });
    parser.on('finish', resolve);
    for (let i = 0; i < buf.length; i += 11) parser.write(buf.subarray(i, i + 11));
    parser.end();
  });
  assert.ok(Buffer.concat(chunks).equals(bytes));
});

test('more file parts than maxParts → too-many; earlier parts were delivered', async () => {
  const res = await run(body([
    { name: 'f', filename: 'a.txt', data: 'A' },
    { name: 'f', filename: 'b.txt', data: 'B' },
    { name: 'f', filename: 'c.txt', data: 'C' }
  ]), { maxParts: 2 });
  assert.deepEqual(res.errors, ['too-many']);
  assert.equal(res.done, false);
  assert.deepEqual(res.files.map((f) => f.data), ['A', 'B']);
});

test('a file over maxFileBytes → too-large and the sink is aborted', async () => {
  const res = await run(body([{ name: 'f', filename: 'big.bin', data: 'x'.repeat(500) }]), { maxFileBytes: 100, chunk: 64 });
  assert.deepEqual(res.errors, ['too-large']);
  assert.equal(res.done, false);
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].data, null, 'never finished');
  assert.equal(res.files[0].destroyed, true);
});

test('a missing closing boundary → malformed', async () => {
  const res = await run(body([{ name: 'f', filename: 'a.txt', data: 'AAA' }], { close: false }));
  assert.deepEqual(res.errors, ['malformed']);
  assert.equal(res.done, false);
});

test('an oversized header block → malformed', async () => {
  const huge = `--${B}\r\nX-Junk: ${'j'.repeat(MAX_HEADER_BYTES + 10)}\r\n\r\ndata\r\n--${B}--\r\n`;
  const res = await run(Buffer.from(huge));
  assert.deepEqual(res.errors, ['malformed']);
});

test('garbage after a boundary line → malformed, and errors fire only once', async () => {
  const bad = `--${B}xx\r\nContent-Disposition: form-data; name="f"\r\n\r\ndata\r\n--${B}--\r\n`;
  const res = await run(Buffer.from(bad));
  assert.deepEqual(res.errors, ['malformed']);
});

test('the parser requires a boundary', () => {
  assert.throws(() => createMultipartParser({}), TypeError);
});
