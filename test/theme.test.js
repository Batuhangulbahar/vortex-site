'use strict';

// theme: static checks on the Formal theme (island.css), the shader hook and the Settings choice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'src/renderer/island.css'), 'utf8');
const shader = fs.readFileSync(path.join(ROOT, 'src/renderer/shader.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');

const MARK = '/* ===== Theme: Formal ===== */';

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

test('index.html has the theme choice with both values as the first row of Settings › General', () => {
  const seg = html.match(/<div id="themeSeg"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(seg, '#themeSeg');
  assert.match(seg[0], /role="radiogroup"/);
  assert.match(seg[0], /segmented--preview/);
  const values = [...seg[1].matchAll(/data-theme-choice="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ['formal', 'calm']);
  const general = html.indexOf('<section class="sgroup" data-group="general">');
  assert.ok(general >= 0);
  const firstRow = html.indexOf('class="setting', html.indexOf('sgroup__card', general));
  const nextRow = html.indexOf('class="setting setting--column"', firstRow + 1);
  const theme = html.indexOf('id="themeSeg"');
  assert.ok(theme > firstRow && theme < nextRow, 'the theme choice is the first row');
});
