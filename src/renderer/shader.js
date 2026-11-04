'use strict';
// Vortex light: a small WebGL fragment shader behind the open panel (slow aurora rising from the
// bottom edge plus a thin travelling edge glow) and a thinner version of it inside the compact
// pill. The tint follows the island's state (working lavender, waiting amber, done green, error red,
// idle periwinkle, soft lilac while a song plays) mixed, on the panel, with the one calm accent.
// All tints are soft and desaturated and the light stays low: a quiet glow, not a neon one.
//
// It reads everything it needs from #island (data-fx, data-theme, data-tone, data-mode, data-playing,
// data-tab, .is-expanded), so island.js only has to set data-fx from the "effects" setting and
// data-theme from the theme. The Formal theme keeps the light off whatever "effects" says.
// Cost control: at most ~30 frames a second; nothing runs while the panel is closed (panel layer)
// or open (pill layer), while the page is hidden, after IDLE_MS without input or a state change,
// under prefers-reduced-motion (one still frame instead), or in smoke mode (one frame at a fixed
// time, so screenshots are stable). backgroundThrottling is off for this window, so the loop
// pauses itself. Without WebGL the island gets .fx-static and CSS draws a still gradient.

(function () {
  const SMOKE = /smoke/i.test(location.search);
  const FRAME_MS = 1000 / 30;
  const IDLE_MS = 45000;
  const STILL_TIME = 7.5; // shader time for still frames (reduced motion, smoke)
  const EASE = 0.06; // colour easing per frame

  // Calm palette (matches --c-* in island.css): soft, desaturated tones.
  const STATE = {
    idle: [0.55, 0.60, 0.84],
    working: [0.60, 0.55, 0.85],
    waiting: [0.85, 0.65, 0.38],
    done: [0.47, 0.74, 0.58],
    error: [0.84, 0.50, 0.46],
    music: [0.66, 0.61, 0.83]
  };
  // Every tab shares one calm periwinkle accent (--c-accent).
  const ACCENT = [0.60, 0.64, 0.86];

  const VERT = [
    'attribute vec2 a_pos;',
    'void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }'
  ].join('\n');

  // u_res: canvas pixels, u_dpr: device pixels per CSS px, u_r: bottom corner radius (CSS px),
  // u_amt: aurora strength, u_edge: edge glow strength, u_rise: how far up the light reaches.
  const FRAG = [
    'precision mediump float;',
    'uniform vec2 u_res;',
    'uniform float u_time;',
    'uniform float u_dpr;',
    'uniform float u_r;',
    'uniform float u_amt;',
    'uniform float u_edge;',
    'uniform float u_rise;',
    'uniform vec3 u_a;',
    'uniform vec3 u_b;',
    'float hash(vec2 p) {',
    '  p = fract(p * vec2(123.34, 456.21));',
    '  p += dot(p, p + 45.32);',
    '  return fract(p.x * p.y);',
    '}',
    'float noise(vec2 p) {',
    '  vec2 i = floor(p);',
    '  vec2 f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),',
    '             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);',
    '}',
    'float fbm(vec2 p) {',
    '  float v = 0.0;',
    '  float a = 0.5;',
    '  for (int i = 0; i < 4; i++) {',
    '    v += a * noise(p);',
    '    p = p * 2.03 + vec2(1.7, 9.2);',
    '    a *= 0.5;',
    '  }',
    '  return v;',
    '}',
    // Distance to a box that hangs from the top edge: flat top (off-canvas), round bottom corners.
    'float edgeDist(vec2 px, vec2 size, float r) {',
    '  vec2 c = vec2(size.x * 0.5, (size.y + 2.0 * r) * 0.5);',
    '  vec2 q = abs(px - c) - c + r;',
    '  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;',
    '}',
    'void main() {',
    '  vec2 px = gl_FragCoord.xy / u_dpr;',
    '  vec2 size = u_res / u_dpr;',
    '  vec2 uv = gl_FragCoord.xy / u_res;',
    '  float t = u_time;',
    '  vec2 p = vec2(px.x / 150.0, px.y / 150.0);',
    // Domain-warped noise: slow liquid ribbons.
    '  vec2 q = vec2(fbm(p * 1.3 + vec2(0.0, t * 0.045)), fbm(p * 1.3 + vec2(5.2, -t * 0.038)));',
    '  float n = fbm(p * 1.9 + 2.2 * q + vec2(t * 0.03, -t * 0.012));',
    '  float ribbon = smoothstep(0.42, 0.9, n);',
    // Light rises from the bottom edge and fades out before the text in the upper half.
    '  float low = 1.0 - uv.y;',
    '  float rise = pow(clamp(1.0 - uv.y / u_rise, 0.0, 1.0), 2.4);',
    '  float sides = pow(abs(uv.x - 0.5) * 2.0, 4.0) * 0.16 * smoothstep(max(0.2, 1.0 - 1.6 * u_rise), 1.0, low);',
    '  float glow = ribbon * (0.18 + 0.82 * rise) + 0.4 * rise * rise + sides;',
    '  float mixer = smoothstep(0.25, 0.75, q.x + 0.25 * sin(t * 0.11 + p.x * 1.7));',
    '  vec3 tint = mix(u_a, u_b, mixer);',
    '  vec3 col = vec3(0.010, 0.010, 0.016) + tint * glow * u_amt;',
    // Edge glow: a 1px rim with a soft inner halo and two slow bright spots travelling round it.
    '  float d = edgeDist(px, size, u_r);',
    '  float rim = exp(-abs(d + 0.6) * 1.6);',
    '  float halo = exp(d / 9.0) * 0.35;',
    '  float ang = atan(px.y - size.y * 0.5, px.x - size.x * 0.5);',
    '  float run = pow(0.5 + 0.5 * sin(ang * 2.0 - t * 0.7), 6.0);',
    '  float edgeLight = (rim * (0.35 + 0.9 * run) + halo * (0.4 + 0.6 * run)) * (0.35 + 0.65 * smoothstep(0.0, 0.9, low));',
    '  col += mix(tint, vec3(1.0), 0.1 * rim * run) * edgeLight * u_edge;',
    // Dither: no banding in the dark gradients.
    '  col += (hash(gl_FragCoord.xy + fract(t)) - 0.5) / 255.0;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  const island = document.getElementById('island');
  if (!island) return;

  const reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let lastActivity = performance.now();
  let snapshot = '';
  let raf = 0;
  let lastFrame = 0;
  let failed = false;

  function hasClass(name) {
    return island.classList.contains(name);
  }

  function effectsOn() {
    // theme: Formal is pure black, so the light stays off there.
    return island.dataset.fx !== 'off' && island.dataset.theme !== 'formal';
  }

  // Target colours for a layer: state first; only an idle island gives way to music pink (a done
  // flash keeps its green while a song plays).
  function stateColour() {
    const tone = island.dataset.tone || 'idle';
    if (tone === 'idle' && island.dataset.playing === 'true') return STATE.music;
    return STATE[tone] || STATE.idle;
  }

  // The window can be hidden from the tray. backgroundThrottling is off, which also keeps
  // document.hidden false, so main tells the page (#island data-visible) instead.
  function windowShown() {
    return !document.hidden && island.dataset.visible !== 'false';
  }

  function tabColour() {
    return ACCENT;
  }

  function createLayer(canvas, opts) {
    if (!canvas) return null;
    let gl = null;
    try {
      const attrs = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: SMOKE, powerPreference: 'low-power' };
      gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
    } catch {
      gl = null;
    }
    if (!gl) return null;
    const u = setupGl(gl);
    if (!u) return null;
    const layer = {
      canvas,
      gl,
      u,
      opts,
      time: STILL_TIME,
      a: opts.colourA().slice(),
      b: opts.colourB().slice(),
      w: 0,
      h: 0,
      dpr: 1,
      radius: 0,
      lost: false
    };
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); // tells the browser the page will restore it (below)
      layer.lost = true;
      fallback();
    });
    // After a GPU reset, sleep/resume or a driver update the context comes back empty: rebuild it
    // and leave the still CSS gradient once every layer works again.
    canvas.addEventListener('webglcontextrestored', () => {
      const restored = setupGl(gl);
      if (!restored) return;
      layer.u = restored;
      layer.w = 0; // the drawing buffer must be sized again
      layer.h = 0;
      layer.lost = false;
      recover();
    });
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        layer.radius = opts.radius();
        if (fit(layer)) draw(layer, true);
      }).observe(canvas);
    }
    layer.radius = opts.radius();
    fit(layer);
    return layer;
  }

  // Program, full-screen triangle and uniform locations; null when the shader does not build.
  function setupGl(gl) {
    const prog = buildProgram(gl);
    if (!prog) return null;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    const u = {};
    for (const name of ['u_res', 'u_time', 'u_dpr', 'u_r', 'u_amt', 'u_edge', 'u_rise', 'u_a', 'u_b']) {
      u[name] = gl.getUniformLocation(prog, name);
    }
    return u;
  }

  function buildProgram(gl) {
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[vortex] effects shader did not link:', gl.getProgramInfoLog(prog));
      return null;
    }
    return prog;
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('[vortex] effects shader did not compile:', gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  // Sizes the drawing buffer to the canvas; true when it changed (the old frame is then gone).
  // While the panel glides to a new frame (.is-resizing, about 320 ms) the buffer is left as it is
  // and simply stretched with the canvas: setting canvas.width/height reallocates and clears it,
  // which would happen on every frame of the glide. The observer below refits once it ends.
  function fit(layer) {
    if (hasClass('is-resizing')) return false;
    const rect = layer.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // getBoundingClientRect includes transforms (the pill scales while it opens); offset* do not.
    const cssW = layer.canvas.offsetWidth || rect.width;
    const cssH = layer.canvas.offsetHeight || rect.height;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (w === layer.w && h === layer.h && dpr === layer.dpr) return false;
    layer.w = w;
    layer.h = h;
    layer.dpr = dpr;
    layer.canvas.width = w;
    layer.canvas.height = h;
    return true;
  }

  function draw(layer, jump) {
    if (!layer || layer.lost || !effectsOn()) return;
    const { gl, u, opts } = layer;
    const ta = opts.colourA();
    const tb = opts.colourB();
    const k = jump ? 1 : EASE;
    for (let i = 0; i < 3; i += 1) {
      layer.a[i] += (ta[i] - layer.a[i]) * k;
      layer.b[i] += (tb[i] - layer.b[i]) * k;
    }
    gl.viewport(0, 0, layer.w, layer.h);
    gl.uniform2f(u.u_res, layer.w, layer.h);
    gl.uniform1f(u.u_time, layer.time);
    gl.uniform1f(u.u_dpr, layer.dpr);
    gl.uniform1f(u.u_r, layer.radius);
    gl.uniform1f(u.u_amt, opts.amount());
    gl.uniform1f(u.u_edge, opts.edge());
    gl.uniform1f(u.u_rise, typeof opts.rise === 'function' ? opts.rise(layer) : opts.rise);
    gl.uniform3f(u.u_a, layer.a[0], layer.a[1], layer.a[2]);
    gl.uniform3f(u.u_b, layer.b[0], layer.b[1], layer.b[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function radiusOf(el, fallbackPx) {
    const v = parseFloat(getComputedStyle(el).borderBottomRightRadius);
    return Number.isFinite(v) && v > 0 ? v : fallbackPx;
  }

  const panelCanvas = document.getElementById('fxPanel');
  const pillCanvas = document.getElementById('fxPill');
  const panelBox = document.getElementById('panel');
  const pillFace = pillCanvas ? pillCanvas.parentElement : null;

  const panel = createLayer(panelCanvas, {
    // The light reaches about 110px up (half of a short panel), so the tall Settings frame is not
    // flooded with it.
    rise: (layer) => Math.min(0.5, 110 / Math.max(1, layer.h / layer.dpr)),
    colourA: stateColour,
    colourB: tabColour,
    radius: () => radiusOf(panelBox, 28),
    amount: () => 0.3,
    edge: () => 0.45,
    // The panel animates only while it is open.
    live: () => hasClass('is-expanded')
  });

  const pill = createLayer(pillCanvas, {
    rise: 1.0,
    colourA: stateColour,
    colourB: stateColour,
    radius: () => (pillFace ? radiusOf(pillFace, 17) : 17),
    // Idle: barely there. Busy or playing: a little more light.
    amount: () => (busyPill() ? 0.24 : 0.1),
    edge: () => (busyPill() ? 0.55 : 0.28),
    // The pill moves only while something is happening (an agent at work or waiting, music).
    live: () => !hasClass('is-expanded') && busyPill()
  });

  function busyPill() {
    const tone = island.dataset.tone;
    return tone === 'working' || tone === 'waiting' || island.dataset.playing === 'true';
  }

  const layers = [panel, pill].filter(Boolean);

  function fallback() {
    failed = true;
    stop();
    island.classList.remove('fx-gl');
    island.classList.add('fx-static');
  }

  // A lost context came back: once no layer is lost, the shader takes over from CSS again.
  function recover() {
    if (layers.some((l) => l.lost)) return;
    failed = false;
    island.classList.remove('fx-static');
    island.classList.add('fx-gl');
    refresh(true);
  }

  if (!layers.length) {
    fallback();
    return;
  }
  island.classList.add('fx-gl');

  function still() {
    return SMOKE || (reduced && reduced.matches);
  }

  function canRun() {
    return !failed && effectsOn() && !still() && windowShown() && performance.now() - lastActivity < IDLE_MS;
  }

  function anyLive() {
    return layers.some((l) => !l.lost && l.opts.live());
  }

  function loop(now) {
    raf = 0;
    if (!canRun() || !anyLive()) return;
    raf = requestAnimationFrame(loop);
    if (now - lastFrame < FRAME_MS - 2) return;
    const dt = lastFrame ? Math.min(now - lastFrame, 100) : FRAME_MS;
    lastFrame = now;
    for (const l of layers) {
      if (!l.opts.live()) continue;
      l.time += dt / 1000;
      draw(l, false);
    }
  }

  function start() {
    if (raf || !canRun() || !anyLive()) return;
    lastFrame = 0;
    raf = requestAnimationFrame(loop);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  // Redraws every layer once (new colours / size / still frame) and starts or stops the loop.
  function refresh(jump) {
    if (failed) return;
    for (const l of layers) {
      fit(l);
      l.radius = l.opts.radius(); // read here, not per frame: getComputedStyle is not free
      if (still()) l.time = STILL_TIME;
      draw(l, jump || still());
    }
    if (canRun() && anyLive()) start();
    else stop();
  }

  function poke() {
    lastActivity = performance.now();
    start();
  }

  // Only a real change of what the island shows counts as activity; island.js rewrites the same
  // attribute values on every render.
  let wasResizing = false;
  new MutationObserver(() => {
    const resizing = hasClass('is-resizing');
    if (wasResizing && !resizing) {
      // The glide is over: size the buffers for the final frame once.
      for (const l of layers) {
        l.radius = l.opts.radius();
        if (fit(l)) draw(l, still());
      }
    }
    wasResizing = resizing;
    const next = [
      island.dataset.fx, island.dataset.tone, island.dataset.mode, island.dataset.playing,
      island.dataset.tab, hasClass('is-expanded'), hasClass('is-dragover'), island.dataset.visible,
      island.dataset.theme
    ].join('|');
    if (next === snapshot) return;
    const wasOpen = snapshot.split('|')[5] === 'true';
    snapshot = next;
    lastActivity = performance.now();
    // Opening shows the right tint at once; later changes ease over.
    refresh(hasClass('is-expanded') && !wasOpen);
  }).observe(island, { attributes: true, attributeFilter: ['class', 'data-fx', 'data-theme', 'data-tone', 'data-mode', 'data-playing', 'data-tab', 'data-visible'] });

  for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown']) {
    window.addEventListener(type, poke, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else poke();
  });
  if (reduced) {
    const onChange = () => refresh(true);
    if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', onChange);
    else if (typeof reduced.addListener === 'function') reduced.addListener(onChange);
  }

  refresh(true);
})();
