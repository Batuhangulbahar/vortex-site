'use strict';

// theme: static checks on the Formal and Vivid themes (island.css), the shader hook and the
// Settings choice (theme tiles and the Vivid accent swatches).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'src/renderer/island.css'), 'utf8');
const shader = fs.readFileSync(path.join(ROOT, 'src/renderer/shader.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');

const MARK = '/* ===== Theme: Formal ===== */';
const VIVID_MARK = '/* ===== Theme: vivid ===== */';

// The exact Formal tokens from the spec.
const TOKENS = {
  '--bg': '#000000',
  '--bg-2': '#0a0a0a',
  '--bg-3': '#1f1f1f',
  '--raised': '#141414',
  '--hover': '#1c1c1c',
  '--hover-2': '#262626',
  '--line': 'rgba(255, 255, 255, 0.08)',
  '--line-2': 'rgba(255, 255, 255, 0.12)',
  '--text': '#ffffff',
  '--dim': '#b3b3b3',
  '--faint': '#7a7a7a',
  '--c-accent': '#e6e6e6',
  '--accent': '#e6e6e6',
  '--c-alert': '#3a3a3a',
  '--c-violet': '#e6e6e6',
  '--c-sky': '#e6e6e6',
  '--c-pink': '#e6e6e6',
  '--c-blue': '#e6e6e6',
  '--c-purple': '#e6e6e6',
  '--c-claude': '#e6e6e6',
  '--c-codex': '#e6e6e6',
  '--c-working': '#8ab4f8',
  '--c-amber': '#f2c94c',
  '--c-green': '#6fcf97',
  '--c-red': '#eb5757',
  '--c-yellow': '#f2c94c',
  '--c-lim-1': '#f2c94c',
  '--c-lim-2': '#f2994a',
  '--c-lim-3': '#eb5757',
  '--glass': '#0f0f0f',
  '--glass-hover': '#171717',
  '--glass-edge': 'inset 0 0 0 1px rgba(255, 255, 255, 0.08)',
  '--glass-chip': '#1a1a1a',
  '--glass-pop': 'rgba(10, 10, 10, 0.96)',
  '--fx-tint': '#000000'
};

const TONES = {
  idle: ['#e6e6e6', '#ffffff'],
  working: ['#8ab4f8', '#c6dafc'],
  waiting: ['#f2c94c', '#f7dc8a'],
  done: ['#6fcf97', '#a9e3c1'],
  error: ['#eb5757', '#f39a9a']
};

function formalSection() {
  const at = css.lastIndexOf(MARK);
  assert.ok(at >= 0, 'island.css has a Formal section');
  return css.slice(at);
}

// The Vivid section: from its mark up to the Formal mark.
function vividSection() {
  const at = css.indexOf(VIVID_MARK);
  assert.ok(at >= 0, 'island.css has a Vivid section');
  const end = css.indexOf(MARK, at);
  assert.ok(end > at, 'the Vivid section comes before Formal');
  return css.slice(at, end);
}

// The exact Vivid tokens from the spec.
const VIVID_TOKENS = {
  '--bg': '#0b1020',
  '--bg-2': '#121a33',
  '--bg-3': '#1f2a4d',
  '--raised': '#161f3d',
  '--hover': '#1c2749',
  '--hover-2': '#25335e',
  '--line': 'rgba(170, 190, 255, 0.12)',
  '--line-2': 'rgba(170, 190, 255, 0.20)',
  '--text': '#f3f5ff',
  '--dim': '#b8c0e0',
  '--faint': '#8a93b8',
  '--c-accent': '#6ea8ff',
  '--accent': '#6ea8ff',
  '--c-alert': '#2a3566',
  '--c-violet': '#a78bfa',
  '--c-sky': '#7cc4ff',
  '--c-pink': '#f58fb0',
  '--c-blue': '#6ea8ff',
  '--c-purple': '#a78bfa',
  '--c-claude': '#f0a98a',
  '--c-codex': '#7ad6d0',
  '--c-working': '#7cb3ff',
  '--c-amber': '#f5b84f',
  '--c-green': '#5fd39a',
  '--c-red': '#f2707a',
  '--c-yellow': '#f5d36a',
  '--c-lim-1': '#f5d36a',
  '--c-lim-2': '#f5a35a',
  '--c-lim-3': '#f2707a',
  '--glass': 'linear-gradient(180deg, rgba(120, 140, 255, 0.10), rgba(120, 140, 255, 0.04))',
  '--glass-hover': 'linear-gradient(180deg, rgba(120, 140, 255, 0.16), rgba(120, 140, 255, 0.07))',
  '--glass-edge': 'inset 0 0 0 1px rgba(170, 190, 255, 0.14)',
  '--glass-chip': 'rgba(140, 160, 255, 0.12)',
  '--glass-pop': 'rgba(16, 22, 48, 0.94)',
  '--fx-tint': '#6ea8ff',
  '--chart-bar': 'var(--accent)'
};

const VIVID_ACCENTS = { azure: '#6ea8ff', violet: '#a78bfa', teal: '#4fd1c5', rose: '#f58fb0' };

const VIVID_TONES = {
  idle: ['var(--accent)', '#d6e2ff', 'color-mix(in srgb, var(--accent) 28%, transparent)'],
  working: ['#7cb3ff', '#c9dcff', 'rgba(124, 179, 255, 0.30)'],
  waiting: ['#f5b84f', '#ffdca3', 'rgba(245, 184, 79, 0.30)'],
  done: ['#5fd39a', '#b4ecd0', 'rgba(95, 211, 154, 0.30)'],
  error: ['#f2707a', '#ffb8bd', 'rgba(242, 112, 122, 0.30)']
};

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

// Declarations of the first rule whose selector list is exactly `selector`.
function block(text, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(^|[}\\n])\\s*' + escaped + '\\s*\\{').exec(text);
  assert.ok(m, 'rule exists: ' + selector);
  const open = text.indexOf('{', m.index + m[1].length);
  const close = text.indexOf('}', open);
  const decls = new Map();
  for (const part of stripComments(text.slice(open + 1, close)).split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    decls.set(part.slice(0, i).trim(), part.slice(i + 1).trim().replace(/\s+/g, ' '));
  }
  return decls;
}

test('island.css ends with the Formal section, and there is only one', () => {
  assert.equal(css.indexOf(MARK), css.lastIndexOf(MARK));
  const rest = formalSection().slice(MARK.length);
  assert.ok(!rest.includes('/* ====='), 'no section comes after Formal');
});

test('the Formal section defines every token with exactly the spec values', () => {
  const decls = block(formalSection(), 'html[data-theme="formal"], .island[data-theme="formal"]');
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.equal(decls.get(name), value, name);
  }
});

test('the Formal tone palette matches the spec, with no glow', () => {
  const section = formalSection();
  for (const [tone, [a, b]] of Object.entries(TONES)) {
    const decls = block(section, '.island[data-theme="formal"][data-tone="' + tone + '"]');
    assert.equal(decls.get('--tone'), a, tone);
    assert.equal(decls.get('--tone-2'), b, tone);
    assert.equal(decls.get('--glow'), 'transparent', tone);
  }
});

test('every rule in the Formal section is scoped to the Formal theme', () => {
  const body = stripComments(formalSection());
  let rules = 0;
  for (const m of body.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    rules += 1;
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      assert.match(sel, /^(html|\.island)\[data-theme="formal"\]/, 'unscoped selector: ' + sel);
    }
  }
  assert.ok(rules > 40);
});

test('the Formal theme hides the light canvases and keeps the panel black', () => {
  const section = formalSection();
  assert.equal(block(section, '.island[data-theme="formal"] .fx').get('display'), 'none !important');
  assert.equal(block(section, '.island[data-theme="formal"][data-fx] .panel').get('background'), '#000');
});

test('Calm keeps its own limit and Codex colours', () => {
  const before = css.slice(0, css.indexOf(MARK));
  assert.match(before, /--c-lim-1: #dcc583;/);
  assert.match(before, /--c-lim-2: #e2a067;/);
  assert.match(before, /--c-lim-3: #e5877e;/);
  assert.match(before, /--c-codex: #9fc3c9;/);
});

test('shader.js watches data-theme and keeps the light off in Formal', () => {
  const filter = shader.match(/attributeFilter:\s*\[([^\]]*)\]/);
  assert.ok(filter, 'MutationObserver attributeFilter found');
  assert.match(filter[1], /'data-theme'/);
  assert.match(shader, /island\.dataset\.theme !== 'formal'/);
  // The snapshot that decides whether anything changed includes the theme.
  const snap = shader.match(/const next = \[([\s\S]*?)\]\.join\('\|'\)/);
  assert.ok(snap && /island\.dataset\.theme/.test(snap[1]), 'snapshot includes data-theme');
});

test('island.css has exactly one Vivid section, placed before Formal', () => {
  assert.equal(css.indexOf(VIVID_MARK), css.lastIndexOf(VIVID_MARK));
  assert.ok(css.indexOf(VIVID_MARK) < css.indexOf(MARK));
  assert.ok(!vividSection().slice(VIVID_MARK.length).includes('/* ====='), 'no other section inside Vivid');
});

test('the Vivid section defines every token with exactly the spec values', () => {
  const decls = block(vividSection(), 'html[data-theme="vivid"], .island[data-theme="vivid"]');
  for (const [name, value] of Object.entries(VIVID_TOKENS)) {
    assert.equal(decls.get(name), value, name);
  }
});

test('the Vivid section has the four accent blocks and the state-tinted tone palette', () => {
  const section = vividSection();
  for (const [accent, hex] of Object.entries(VIVID_ACCENTS)) {
    const re = new RegExp('\\.island\\[data-theme="vivid"\\]\\[data-accent="' + accent + '"\\],\\s*html\\[data-theme="vivid"\\]\\[data-accent="' + accent + '"\\]\\s*\\{([^}]*)\\}');
    const m = re.exec(section);
    assert.ok(m, 'accent block: ' + accent);
    assert.match(m[1], new RegExp('--c-accent: ' + hex + ';'));
    assert.match(m[1], new RegExp('--accent: ' + hex + ';'));
    assert.match(m[1], new RegExp('--fx-tint: ' + hex + ';'));
  }
  for (const [tone, [a, b, glow]] of Object.entries(VIVID_TONES)) {
    const decls = block(section, '.island[data-theme="vivid"][data-tone="' + tone + '"]');
    assert.equal(decls.get('--tone'), a, tone);
    assert.equal(decls.get('--tone-2'), b, tone);
    assert.equal(decls.get('--glow'), glow, tone);
  }
});

test('every rule in the Vivid section is scoped to the Vivid theme, and the light stays on', () => {
  const body = stripComments(vividSection());
  let rules = 0;
  for (const m of body.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    rules += 1;
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      assert.match(sel, /^(html|\.island)\[data-theme="vivid"\]/, 'unscoped selector: ' + sel);
    }
  }
  assert.ok(rules > 40);
  assert.ok(!/\.fx\s*\{[^}]*display:\s*none/.test(body), 'Vivid does not hide the light canvases');
});

test('shader.js has the theme palette map with Vivid and watches data-accent', () => {
  assert.match(shader, /const PALETTES = \{/);
  assert.match(shader, /vivid:\s*\{/);
  assert.match(shader, /ACCENTS:\s*\{\s*azure:/);
  const filter = shader.match(/attributeFilter:\s*\[([^\]]*)\]/);
  assert.match(filter[1], /'data-accent'/);
  const snap = shader.match(/const next = \[([\s\S]*?)\]\.join\('\|'\)/);
  assert.ok(snap && /island\.dataset\.accent/.test(snap[1]), 'snapshot includes data-accent');
});

test('index.html has the accent swatches under the theme choice, in the Vivid order', () => {
  const seg = html.match(/<div id="accentSeg"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(seg, '#accentSeg');
  assert.match(seg[0], /role="radiogroup"/);
  assert.match(seg[0], /segmented--4/);
  assert.match(seg[0], /aria-labelledby="accentLabel"/);
  const values = [...seg[1].matchAll(/data-accent-choice="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ['azure', 'violet', 'teal', 'rose']);
  for (const v of values) assert.match(seg[1], new RegExp('seg__dot seg__dot--' + v));
  const row = html.match(/<div id="accentRow"[^>]*>/);
  assert.ok(row && /\bhidden\b/.test(row[0]), 'the accent row starts hidden (shown only in Vivid)');
  assert.ok(html.indexOf('id="accentRow"') > html.indexOf('id="themeSeg"'), 'the accent row follows the theme choice');
  assert.match(css, /\.segmented--4 \{ grid-template-columns: repeat\(4, 1fr\); \}/);
  assert.match(css, /\.seg__swatch--vivid \{/);
});

test('index.html has the theme choice with the three values as the first row of Settings › General', () => {
  const seg = html.match(/<div id="themeSeg"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(seg, '#themeSeg');
  assert.match(seg[0], /role="radiogroup"/);
  assert.match(seg[0], /segmented--preview/);
  assert.match(seg[0], /segmented--3/);
  const values = [...seg[1].matchAll(/data-theme-choice="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ['formal', 'vivid', 'calm']);
  // theme: the page starts on Classic (formal), the default, so there is no Calm-coloured first frame.
  assert.match(html, /<html[^>]*data-theme="formal"/);
  assert.match(html, /id="island"[^>]*data-theme="formal"/);
  const general = html.indexOf('<section class="sgroup" data-group="general">');
  assert.ok(general >= 0);
  const firstRow = html.indexOf('class="setting', html.indexOf('sgroup__card', general));
  const nextRow = html.indexOf('class="setting setting--column"', firstRow + 1);
  const theme = html.indexOf('id="themeSeg"');
  assert.ok(theme > firstRow && theme < nextRow, 'the theme choice is the first row');
});
