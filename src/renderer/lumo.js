'use strict';
// Lumo: Vortex's mascot, a small glowing light-wisp with two eyes and a flame-like tail.
// Built from static SVG nodes (no data ever reaches markup). Moods are pure CSS classes:
// idle | working | waiting | happy | error | sleeping (limits: a usage limit is near its end).
// theme: in the Formal theme Lumo keeps one white palette and a small dot shows the mood instead.

(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const MOODS = ['idle', 'working', 'waiting', 'happy', 'error', 'sleeping'];
  const EXPRESSIONS = ['wink', 'love', 'dizzy'];
  let counter = 0;

  function el(name, attrs, parent) {
    const node = document.createElementNS(NS, name);
    for (const key of Object.keys(attrs || {})) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function gradient(defs, id, stops, attrs) {
    const g = el('radialGradient', Object.assign({ id }, attrs), defs);
    for (const [offset, color, opacity] of stops) {
      const style = 'stop-color:' + color + (opacity == null ? '' : ';stop-opacity:' + opacity);
      el('stop', { offset, style }, g);
    }
    return g;
  }

  // Four-point sparkle centred on (x, y).
  function sparklePath(x, y, r) {
    const k = r * 0.28;
    return `M${x} ${y - r} Q${x + k} ${y - k} ${x + r} ${y} Q${x + k} ${y + k} ${x} ${y + r} ` +
      `Q${x - k} ${y + k} ${x - r} ${y} Q${x - k} ${y - k} ${x} ${y - r}Z`;
  }

  function build(size) {
    const uid = 'lumo' + (++counter);
    const svg = el('svg', {
      class: 'lumo lumo--idle',
      viewBox: '0 0 48 48',
      width: String(size),
      height: String(size),
      'aria-hidden': 'true',
      focusable: 'false'
    });
    const defs = el('defs', {}, svg);
    gradient(defs, uid + '-body', [
      ['0%', '#ffffff'],
      ['38%', 'var(--lumo-core)'],
      ['100%', 'var(--lumo-edge)']
    ], { cx: '42%', cy: '36%', r: '70%' });
    gradient(defs, uid + '-halo', [
      ['0%', 'var(--lumo-glow)', 0.55],
      ['55%', 'var(--lumo-glow)', 0.16],
      ['100%', 'var(--lumo-glow)', 0]
    ]);
    gradient(defs, uid + '-flame', [
      ['0%', '#ffffff', 0.95],
      ['45%', 'var(--lumo-core)', 0.9],
      ['100%', 'var(--lumo-edge)', 0.75]
    ], { cx: '50%', cy: '85%', r: '80%' });

    el('circle', { class: 'lumo__halo', cx: '24', cy: '27', r: '22', fill: `url(#${uid}-halo)` }, svg);

    // Everything that moves with the body (tilt, bob, hop) lives in this group.
    const rig = el('g', { class: 'lumo__rig' }, svg);
    el('circle', {
      class: 'lumo__trail', cx: '24', cy: '28', r: '16.5', fill: 'none',
      'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-dasharray': '16 88'
    }, rig);
    el('circle', {
      class: 'lumo__trail lumo__trail--b', cx: '24', cy: '28', r: '16.5', fill: 'none',
      'stroke-width': '1.1', 'stroke-linecap': 'round', 'stroke-dasharray': '7 97'
    }, rig);

    const flame = el('g', { class: 'lumo__flame' }, rig);
    el('path', {
      d: 'M17.6 21.5C17.2 15.6 21.6 13.8 23.3 9.6C23.8 8.4 24.1 6.9 24.0 5.2' +
        'C27.6 8.3 31.6 12.4 30.6 18.2C30.4 19.6 30.0 20.7 29.6 21.5Z',
      fill: `url(#${uid}-flame)`
    }, flame);

    el('ellipse', { class: 'lumo__body', cx: '24', cy: '28.5', rx: '12.6', ry: '12', fill: `url(#${uid}-body)` }, rig);
    el('ellipse', { class: 'lumo__shine', cx: '19.2', cy: '22.6', rx: '3.2', ry: '1.9', fill: '#ffffff', opacity: '0.55' }, rig);

    const face = el('g', { class: 'lumo__face' }, rig);
    el('ellipse', { class: 'lumo__cheek', cx: '15.8', cy: '31.6', rx: '2.1', ry: '1.2' }, face);
    el('ellipse', { class: 'lumo__cheek', cx: '32.2', cy: '31.6', rx: '2.1', ry: '1.2' }, face);

    // Round eyes: squash (mood) > blink > look (pupil travel).
    const eyes = el('g', { class: 'lumo__eyes' }, face);
    const blink = el('g', { class: 'lumo__blink' }, eyes);
    const look = el('g', { class: 'lumo__look' }, blink);
    for (const x of [19.6, 28.4]) {
      el('ellipse', { class: 'lumo__eye', cx: String(x), cy: '27.6', rx: '2.05', ry: '2.85' }, look);
      el('circle', { cx: String(x + 0.75), cy: '26.6', r: '0.75', fill: '#ffffff' }, look);
    }

    // Happy squint ^ ^
    const happy = el('g', { class: 'lumo__happy' }, face);
    for (const x of [19.6, 28.4]) {
      el('path', { d: `M${x - 2.3} 28.6Q${x} 25.3 ${x + 2.3} 28.6`, class: 'lumo__line' }, happy);
    }

    // Dizzy spirals for errors.
    const dizzy = el('g', { class: 'lumo__dizzy' }, face);
    for (const x of [19.6, 28.4]) {
      const g = el('g', { class: 'lumo__spiral', style: `transform-origin:${x}px 27.6px` }, dizzy);
      el('path', {
        d: `M${x} 27.6m0.4 0a0.5 0.5 0 1 1 -0.9 -0.3a1.25 1.25 0 1 1 2.2 1.1a2.15 2.15 0 1 1 -3.6 -2.6`,
        class: 'lumo__line lumo__line--thin'
      }, g);
    }

    // Vortex2 expressions (poke): a wink (right eye closed) and heart eyes.
    const wink = el('g', { class: 'lumo__wink' }, face);
    el('ellipse', { class: 'lumo__eye', cx: '19.6', cy: '27.6', rx: '2.05', ry: '2.85' }, wink);
    el('path', { d: 'M26.2 28.2Q28.4 26.4 30.6 28.2', class: 'lumo__line' }, wink);
    const love = el('g', { class: 'lumo__love' }, face);
    for (const x of [19.6, 28.4]) {
      el('path', {
        class: 'lumo__heart',
        d: `M${x} 30.2C${x - 3.4} 27.6 ${x - 2.6} 24.6 ${x - 1.2} 24.9C${x - 0.5} 25.0 ${x} 25.6 ${x} 26.1` +
          `C${x} 25.6 ${x + 0.5} 25.0 ${x + 1.2} 24.9C${x + 2.6} 24.6 ${x + 3.4} 27.6 ${x} 30.2Z`
      }, love);
    }

    // Mouths, one per mood family.
    el('path', { class: 'lumo__mouth lumo__mouth--soft lumo__line', d: 'M22.5 32.6Q24 33.7 25.5 32.6' }, face);
    el('path', { class: 'lumo__mouth lumo__mouth--focus lumo__line', d: 'M22.8 33H25.2' }, face);
    el('ellipse', { class: 'lumo__mouth lumo__mouth--o', cx: '24', cy: '33.1', rx: '1.05', ry: '1.25' }, face);
    el('path', { class: 'lumo__mouth lumo__mouth--smile lumo__line', d: 'M21.4 32.3Q24 35.6 26.6 32.3' }, face);
    el('path', { class: 'lumo__mouth lumo__mouth--wave lumo__line lumo__line--thin', d: 'M21.2 33.4q0.9 -1 1.85 0t1.85 0t1.85 0' }, face);

    // Mood props outside the rig so they do not tilt with it.
    const q = el('text', { class: 'lumo__q', x: '37.5', y: '13', 'text-anchor': 'middle' }, svg);
    q.textContent = '?';
    const sparkles = el('g', { class: 'lumo__sparkles' }, svg);
    el('path', { class: 'lumo__sparkle', d: sparklePath(8, 14, 3.2) }, sparkles);
    el('path', { class: 'lumo__sparkle', d: sparklePath(40.5, 11, 2.6) }, sparkles);
    el('path', { class: 'lumo__sparkle', d: sparklePath(41, 36, 2.1) }, sparkles);
    // limits: two small "z" glyphs that drift up while Lumo sleeps.
    const zz = el('g', { class: 'lumo__zz' }, svg);
    const z1 = el('text', { class: 'lumo__z', x: '36.5', y: '16', 'text-anchor': 'middle' }, zz);
    z1.textContent = 'z';
    const z2 = el('text', { class: 'lumo__z lumo__z--b', x: '41.5', y: '9.5', 'text-anchor': 'middle' }, zz);
    z2.textContent = 'z';
    // theme: a small state dot beside Lumo. Only the Formal theme shows it (waiting, error, happy),
    // in place of recolouring Lumo; island.css draws it.
    el('circle', { class: 'lumo__dot', cx: '41', cy: '37', r: '3.4' }, svg);

    return svg;
  }

  // Poke rhythm (Vortex2): one poke winks, a few quick pokes show hearts, too many make Lumo dizzy.
  // times: poke timestamps (ms), newest last. Pure, so tests can call it.
  function pokeReaction(times, now) {
    const recent = times.filter((t) => now - t <= 4000);
    if (recent.length >= 6) return { expr: 'dizzy', ms: 3200 };
    if (recent.filter((t) => now - t <= 2000).length >= 3) return { expr: 'love', ms: 1800 };
    return { expr: 'wink', ms: 900 };
  }

  // Creates a Lumo inside `container`. Returns { el, setMood, mood }.
  function create(container, opts) {
    const options = opts || {};
    const svg = build(options.size || 28);
    if (options.className) svg.classList.add(options.className);
    if (container) container.appendChild(svg);
    let mood = 'idle';
    const api = {
      el: svg,
      get mood() { return mood; },
      setMood(next) {
        const m = MOODS.includes(next) ? next : 'idle';
        if (m === mood) return;
        svg.classList.remove('lumo--' + mood);
        svg.classList.add('lumo--' + m);
        mood = m;
      }
    };
    // Vortex2: a short expression on top of the mood (wink | love | dizzy), then back to the mood.
    let exprTimer = null;
    let expr = null;
    api.express = function (name, ms) {
      if (!EXPRESSIONS.includes(name)) return;
      if (expr) svg.classList.remove('lumo--x-' + expr);
      clearTimeout(exprTimer);
      expr = name;
      svg.classList.add('lumo--x', 'lumo--x-' + name);
      exprTimer = setTimeout(() => {
        svg.classList.remove('lumo--x', 'lumo--x-' + name);
        expr = null;
      }, ms || 1400);
    };
    if (options.mood) api.setMood(options.mood);
    return api;
  }

  window.Lumo = { create, MOODS, EXPRESSIONS, pokeReaction };
})();
