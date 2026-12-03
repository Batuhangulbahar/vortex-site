'use strict';
// looks (Vortex2): the TwoCode-style pieces shared by Home and Limits.
//  - gauge(): a rev-counter dial, lit ticks over 270 degrees, open at the bottom (an SVG).
//  - dial(): a round, clickable dial: a soft coloured light behind it, the gauge, and whatever
//    content the caller puts in the middle.
//  - play(root): the "fill" motion when a page opens: the lit ticks come on one after another and
//    the numbers count up. Never in smoke runs (stable screenshots) or under reduced motion.
// Colours are light, not paint: the gauge ticks carry the colour, the disc behind them only glows.

(function () {
  const SMOKE = /smoke/i.test(location.search);
  const NS = 'http://www.w3.org/2000/svg';

  // The agents' own colours (calm, never neon): Claude a warm apricot, Codex a soft sky blue.
  const AGENT = {
    claude: { tick: '#f2a77e', glow: '239,123,55' },
    codex: { tick: '#a6c4f7', glow: '59,130,246' }
  };
  const FOCUS = { tick: '#c9a8ff', glow: '122,75,224' };
  const MUSIC = { tick: '#ffffff', glow: '224,31,76' };

  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // size: px; part: 0..1 (how much is lit); opts.ticks: how many steps (one more line is drawn);
  // a major tick every opts.major steps. Lit lines get class "on" and their index as --i.
  function gauge(size, part, opts) {
    const o = opts || {};
    const n = o.ticks || 40;
    const major = o.major || 6;
    const p = Math.max(0, Math.min(1, Number(part) || 0));
    const c = size / 2;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'lk-gauge');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('aria-hidden', 'true');
    const long = o.long || Math.max(7, Math.round(size * 0.075));
    const short = o.short || Math.max(5, Math.round(size * 0.05));
    let lit = 0;
    for (let k = 0; k <= n; k++) {
      const a = (135 + 270 * k / n) * Math.PI / 180;
      const isMajor = k % major === 0;
      const r1 = c - 2;
      const r2 = c - (isMajor ? long : short);
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', (c + r1 * Math.cos(a)).toFixed(1));
      line.setAttribute('y1', (c + r1 * Math.sin(a)).toFixed(1));
      line.setAttribute('x2', (c + r2 * Math.cos(a)).toFixed(1));
      line.setAttribute('y2', (c + r2 * Math.sin(a)).toFixed(1));
      if (isMajor) line.setAttribute('class', 'mj');
      if (p > 0 && k / n <= p) {
        line.classList.add('on');
        line.style.setProperty('--i', String(lit++));
      }
      svg.appendChild(line);
    }
    return svg;
  }

  // A round dial: { size, part, tone: 'claude'|'codex'|'focus'|'music'|{tick,glow}, ticks, live,
  // go, label } and the middle content (nodes). Returns the element.
  function dial(o, content) {
    const tone = typeof o.tone === 'object' ? o.tone : o.tone === 'focus' ? FOCUS : o.tone === 'music' ? MUSIC : AGENT[o.tone] || AGENT.claude;
    // A div, not a button: a dial may hold its own button (play / pause). With `go` it acts as one
    // (role, focus, and the page's click / Enter handler reads data-go).
    const el = document.createElement('div');
    el.className = 'lk-dial' + (o.live ? ' is-live' : '') + (o.className ? ' ' + o.className : '');
    if (o.go) {
      el.dataset.go = o.go;
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
    }
    if (o.label) el.setAttribute('aria-label', o.label);
    el.style.width = o.size + 'px';
    el.style.height = o.size + 'px';
    el.style.setProperty('--g-tick', o.tick || tone.tick);
    el.style.setProperty('--g-glow', tone.glow);
    const glow = document.createElement('span');
    glow.className = 'lk-dial__glow';
    glow.setAttribute('aria-hidden', 'true');
    el.append(glow, gauge(o.size, o.part, { ticks: o.ticks }));
    const mid = document.createElement('span');
    mid.className = 'lk-dial__mid';
    for (const node of content || []) if (node) mid.append(node);
    el.append(mid);
    return el;
  }

  // A number that counts up when the page opens: <span class="lk-count" data-to="64" data-fmt="%{n}">.
  function count(value, fmt, className) {
    const span = document.createElement('span');
    span.className = 'lk-count' + (className ? ' ' + className : '');
    span.dataset.to = String(Math.round(Number(value) || 0));
    span.dataset.fmt = fmt || '{n}';
    span.textContent = span.dataset.fmt.replace('{n}', span.dataset.to);
    return span;
  }

  const timers = new WeakMap();
  function play(root) {
    if (!root || SMOKE || reducedMotion()) return;
    const gauges = root.querySelectorAll('.lk-gauge');
    for (const g of gauges) {
      g.classList.remove('is-play');
      void g.getBoundingClientRect(); // restart
      g.classList.add('is-play');
    }
    const counters = [...root.querySelectorAll('.lk-count')];
    const start = performance.now();
    const DUR = 720;
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    const step = (now) => {
      const k = Math.min(1, (now - start) / DUR);
      for (const c of counters) {
        if (!c.isConnected) continue;
        const to = Number(c.dataset.to) || 0;
        c.textContent = c.dataset.fmt.replace('{n}', String(Math.round(to * ease(k))));
      }
      if (k < 1) requestAnimationFrame(step);
    };
    if (counters.length) requestAnimationFrame(step);
    clearTimeout(timers.get(root));
    timers.set(root, setTimeout(() => {
      for (const g of root.querySelectorAll('.lk-gauge.is-play')) g.classList.remove('is-play');
    }, 1400));
  }

  window.VortexLooks = { gauge, dial, count, play, AGENT, FOCUS, MUSIC };
})();
