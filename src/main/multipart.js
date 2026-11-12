'use strict';

// phone: a small streaming multipart/form-data parser for the phone upload form. Pure Node, no
// dependencies. The request is piped into the Writable this module returns; every file part is
// streamed into the Writable that `onPart` hands back, so a 200 MB upload never sits in memory.
// Parts without a filename are form fields and are discarded.

const { Writable } = require('node:stream');

const MAX_HEADER_BYTES = 8 * 1024;
const MAX_PARTS_DEFAULT = 10;

// `multipart/form-data; boundary=----abc` → { type: 'multipart/form-data', boundary: '----abc' }.
// The boundary may be quoted; a charset or other parameters are ignored. null when the header is
// not usable.
function parseContentType(header) {
  if (typeof header !== 'string') return null;
  const parts = header.split(';');
  const type = parts.shift().trim().toLowerCase();
  if (!type) return null;
  let boundary = null;
  for (const raw of parts) {
    const at = raw.indexOf('=');
    if (at < 0) continue;
    const name = raw.slice(0, at).trim().toLowerCase();
    let value = raw.slice(at + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (name === 'boundary') boundary = value;
  }
  if (boundary !== null && (!boundary.length || boundary.length > 200 || /[\r\n]/.test(boundary))) boundary = null;
  return { type, boundary };
}

// The parameters after the disposition type: `; name="f"; filename="a;b.txt"` → [['name', 'f'],
// ['filename', 'a;b.txt']]. Quote-aware, so a `;` inside a quoted file name (browsers send it as is;
// only `"`, CR and LF are percent-encoded) does not cut the name.
function dispositionParams(value) {
  const out = [];
  const re = /;\s*([^=;\s]+)\s*=\s*(?:"([^"]*)"|([^;]*))/g;
  let m;
  while ((m = re.exec(value)) !== null) {
    out.push([m[1].toLowerCase(), m[2] !== undefined ? m[2] : m[3].trim()]);
  }
  return out;
}

// Header block of one part → { name, filename, contentType }. Only Content-Disposition and
// Content-Type matter. Quoted values may hold any character except a quote; `filename*=` (RFC 5987)
// is honoured when present.
function parsePartHeaders(text) {
  const out = { name: '', filename: null, contentType: 'application/octet-stream' };
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === 'content-type') {
      if (value) out.contentType = value.split(';')[0].trim().toLowerCase() || out.contentType;
    } else if (key === 'content-disposition') {
      for (const [pname, pval] of dispositionParams(value)) {
        if (pname === 'filename*') {
          const m = /^utf-8''(.*)$/i.exec(pval);
          if (m) {
            try {
              out.filename = decodeURIComponent(m[1]);
            } catch {
              // keep the plain filename
            }
          }
          continue;
        }
        if (pname === 'name') out.name = pval;
        else if (pname === 'filename' && out.filename === null) out.filename = pval;
      }
    }
  }
  return out;
}

// onPart({ name, filename, contentType }) → Writable | null; onError(code) with code
// 'too-many' | 'too-large' | 'malformed' (at most once; afterwards the rest of the body is swallowed);
// onDone() after the closing boundary. `maxParts` counts file parts only.
function createMultipartParser({ boundary, onPart, onError, onDone, maxParts = MAX_PARTS_DEFAULT, maxFileBytes = Infinity } = {}) {
  if (typeof boundary !== 'string' || !boundary.length) throw new TypeError('boundary required');
  const delim = Buffer.from('\n--' + boundary); // LF-tolerant: a preceding \r is stripped from the data
  // The stream starts as if a newline preceded it, so the first boundary line needs no special case.
  let buf = Buffer.from('\n');
  let state = 'preamble'; // preamble | after-boundary | headers | body | done | dead
  let sink = null; // the current part's Writable, or null for a discarded part
  let partBytes = 0;
  let fileParts = 0;
  let finished = false;
  let needDrain = false;

  function fail(code) {
    if (state === 'dead') return;
    state = 'dead';
    if (sink) {
      try {
        sink.destroy(new Error(code));
      } catch {
        // ignore
      }
      sink = null;
    }
    buf = Buffer.alloc(0);
    if (typeof onError === 'function') onError(code);
  }

  function endPart() {
    if (sink) {
      try {
        sink.end();
      } catch {
        // ignore
      }
    }
    sink = null;
    partBytes = 0;
  }

  function writeData(data) {
    if (!data.length) return true;
    partBytes += data.length;
    if (partBytes > maxFileBytes) {
      fail('too-large');
      return false;
    }
    if (!sink) return true;
    const ok = sink.write(data);
    if (ok === false) needDrain = true;
    return true;
  }

  // Consumes as much of `buf` as possible. Returns false once the stream is dead or finished.
  function consume() {
    for (;;) {
      if (state === 'dead' || state === 'done') {
        buf = Buffer.alloc(0);
        return;
      }
      if (state === 'preamble' || state === 'body') {
        const at = buf.indexOf(delim);
        if (at < 0) {
          const keep = delim.length + 1; // + 1: a CR that belongs to the next CRLF delimiter
          if (buf.length > keep) {
            const data = buf.subarray(0, buf.length - keep);
            if (state === 'body' && !writeData(data)) return;
            buf = Buffer.from(buf.subarray(buf.length - keep));
          }
          return;
        }
        if (state === 'body') {
          let data = buf.subarray(0, at);
          if (data.length && data[data.length - 1] === 0x0d) data = data.subarray(0, data.length - 1);
          if (!writeData(data)) return;
          endPart();
        }
        buf = Buffer.from(buf.subarray(at + delim.length));
        state = 'after-boundary';
        continue;
      }
      if (state === 'after-boundary') {
        if (buf.length < 2) return;
        if (buf[0] === 0x2d && buf[1] === 0x2d) {
          state = 'done';
          finished = true;
          buf = Buffer.alloc(0);
          if (typeof onDone === 'function') onDone();
          return;
        }
        // Transport padding (spaces/tabs) is allowed before the line end.
        let i = 0;
        while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09)) i += 1;
        if (i >= buf.length) return;
        if (buf[i] === 0x0d) {
          if (i + 1 >= buf.length) return;
          if (buf[i + 1] !== 0x0a) return fail('malformed');
          i += 2;
        } else if (buf[i] === 0x0a) {
          i += 1;
        } else {
          return fail('malformed');
        }
        buf = Buffer.from(buf.subarray(i));
        state = 'headers';
        continue;
      }
      if (state === 'headers') {
        let end = buf.indexOf('\r\n\r\n');
        let skip = 4;
        const lf = buf.indexOf('\n\n');
        if (lf >= 0 && (end < 0 || lf < end)) {
          end = lf;
          skip = 2;
        }
        if (end < 0) {
          if (buf.length > MAX_HEADER_BYTES) return fail('malformed');
          return;
        }
        if (end > MAX_HEADER_BYTES) return fail('malformed');
        const info = parsePartHeaders(buf.subarray(0, end).toString('utf8'));
        buf = Buffer.from(buf.subarray(end + skip));
        sink = null;
        partBytes = 0;
        if (info.filename !== null) {
          fileParts += 1;
          if (fileParts > maxParts) return fail('too-many');
          const target = typeof onPart === 'function' ? onPart(info) : null;
          sink = target && typeof target.write === 'function' ? target : null;
        }
        state = 'body';
        continue;
      }
      return;
    }
  }

  const parser = new Writable({
    write(chunk, encoding, cb) {
      if (state === 'dead' || state === 'done') return cb();
      buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
      needDrain = false;
      consume();
      if (needDrain && sink) {
        const s = sink;
        let called = false;
        const go = () => {
          if (called) return;
          called = true;
          s.off('drain', go);
          s.off('close', go);
          s.off('error', go);
          cb();
        };
        s.once('drain', go);
        s.once('close', go);
        s.once('error', go);
        return undefined;
      }
      return cb();
    },
    final(cb) {
      if (state !== 'dead' && !finished) fail('malformed');
      cb();
    }
  });
  Object.defineProperty(parser, 'finished', { get: () => finished });
  return parser;
}

module.exports = { parseContentType, parsePartHeaders, createMultipartParser, MAX_HEADER_BYTES };
