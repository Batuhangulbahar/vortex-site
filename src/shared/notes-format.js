'use strict';
// notes: checkbox lines inside a quick note. Shared by the renderer (<script>, exposes
// window.VortexNotesFormat) and main/tests (require). No Electron, no DOM.
//
// A line that starts with "[ ]" or "[x]" (optionally indented, "[X]" counts as checked) is a
// checkbox; the marker must be followed by a space or the end of the line, so "[]" and "[x]y"
// are plain text. toggleLine() rewrites exactly one line and leaves every other byte alone.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexNotesFormat = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  // 1: indentation, 2: the mark (" ", "x" or "X").
  const CHECK_RE = /^([ \t]*)\[( |x|X)\](?=\s|$)/;

  function isCheckbox(line) {
    return typeof line === 'string' && CHECK_RE.test(line);
  }

  // [{ text, check: null | false | true, body }] per line; body is the text after the marker
  // (leading blanks dropped) or the whole line for a plain line.
  function parseLines(text) {
    if (typeof text !== 'string') return [];
    return text.split('\n').map((line) => {
      const m = CHECK_RE.exec(line);
      if (!m) return { text: line, check: null, body: line };
      return { text: line, check: m[2] !== ' ', body: line.slice(m[0].length).replace(/^[ \t]+/, '') };
    });
  }

  // Flips "[ ]" <-> "[x]" on line `index`; the text comes back unchanged when the index is out of
  // range or the line is not a checkbox.
  function toggleLine(text, index) {
    if (typeof text !== 'string' || !Number.isInteger(index) || index < 0) return text;
    const lines = text.split('\n');
    if (index >= lines.length) return text;
    const m = CHECK_RE.exec(lines[index]);
    if (!m) return text;
    lines[index] = m[1] + (m[2] === ' ' ? '[x]' : '[ ]') + lines[index].slice(m[0].length);
    return lines.join('\n');
  }

  // Display order: pinned notes first, then the most recently edited; a tie keeps the newer note
  // first. Pure: returns a new array, the input is not touched.
  function sortNotes(items) {
    if (!Array.isArray(items)) return [];
    const num = (v) => (Number.isFinite(v) ? v : 0);
    return items.slice().sort((a, b) => {
      const pa = a && a.pinned === true ? 1 : 0;
      const pb = b && b.pinned === true ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ua = num(a && a.updatedAt);
      const ub = num(b && b.updatedAt);
      if (ua !== ub) return ub - ua;
      return num(b && b.createdAt) - num(a && a.createdAt);
    });
  }

  return { parseLines, toggleLine, isCheckbox, sortNotes };
});
