'use strict';
// Original weather icons drawn as inline SVG from static shapes, plus the WMO-code mappings the
// island uses for icon keys and localized condition names. Usable from the renderer (<script>,
// window.VortexWeather) and from plain Node (require) for tests.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VortexWeather = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const NS = 'http://www.w3.org/2000/svg';
  const KEYS = ['clear-day', 'clear-night', 'partly-day', 'partly-night', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'];

  // A WMO code as a number, or NaN when missing (Number(null) would read as 0 = clear sky).
  function codeNumber(code) {
    if (code == null || code === '' || typeof code === 'boolean') return NaN;
    return Number(code);
  }

  // WMO weather interpretation codes -> icon family.
  function familyForCode(code) {
    const c = codeNumber(code);
    if (!Number.isFinite(c)) return null;
    if (c === 0) return 'clear';
    if (c === 1 || c === 2) return 'partly';
    if (c === 3) return 'cloudy';
    if (c === 45 || c === 48) return 'fog';
    if (c >= 51 && c <= 57) return 'drizzle';
    if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
    if (c >= 95 && c <= 99) return 'storm';
    return null;
  }

  // Icon key from what main sends: 'clear' / 'partly' get a day or night variant, already
  // suffixed keys pass through, unknown icons fall back to the code, then to 'cloudy'.
  function iconKey(icon, isDay, code) {
    let base = typeof icon === 'string' ? icon.trim().toLowerCase() : '';
    if (KEYS.includes(base)) return base;
    const m = /^(clear|partly)[-_](day|night)$/.exec(base);
    if (m) return m[1] + '-' + m[2];
    if (!['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'].includes(base)) {
      base = familyForCode(code) || 'cloudy';
    }
    if (base === 'clear' || base === 'partly') return base + (isDay === false || isDay === 0 ? '-night' : '-day');
    return base;
  }

  // WMO code -> i18n key of the condition name. Literal keys so the locale test can see them.
  const COND = {
    0: 'weather.cond.clear',
    1: 'weather.cond.mainlyClear',
    2: 'weather.cond.partlyCloudy',
    3: 'weather.cond.overcast',
    45: 'weather.cond.fog',
    48: 'weather.cond.rimeFog',
    51: 'weather.cond.lightDrizzle',
    53: 'weather.cond.drizzle',
    55: 'weather.cond.denseDrizzle',
    56: 'weather.cond.freezingDrizzle',
    57: 'weather.cond.freezingDrizzle',
    61: 'weather.cond.lightRain',
    63: 'weather.cond.rain',
    65: 'weather.cond.heavyRain',
    66: 'weather.cond.freezingRain',
    67: 'weather.cond.freezingRain',
    71: 'weather.cond.lightSnow',
    73: 'weather.cond.snow',
    75: 'weather.cond.heavySnow',
    77: 'weather.cond.snowGrains',
    80: 'weather.cond.lightShowers',
    81: 'weather.cond.showers',
    82: 'weather.cond.heavyShowers',
    85: 'weather.cond.snowShowers',
    86: 'weather.cond.snowShowers',
    95: 'weather.cond.thunderstorm',
    96: 'weather.cond.thunderstormHail',
    99: 'weather.cond.thunderstormHail'
  };
  const FAMILY_COND = {
    clear: 'weather.cond.clear',
    partly: 'weather.cond.partlyCloudy',
    cloudy: 'weather.cond.overcast',
    fog: 'weather.cond.fog',
    drizzle: 'weather.cond.drizzle',
    rain: 'weather.cond.rain',
    snow: 'weather.cond.snow',
    storm: 'weather.cond.thunderstorm'
  };

  function conditionKey(code, icon) {
    const c = codeNumber(code);
    if (Number.isFinite(c) && COND[c]) return COND[c];
    const family = String(icon || '').split('-')[0];
    return FAMILY_COND[family] || 'weather.cond.unknown';
  }

  // ---------- drawing (browser only) ----------

  const CLOUD = 'M9 25h14.5a5.5 5.5 0 0 0 .9-10.93A7.5 7.5 0 0 0 10.1 12.6 6.2 6.2 0 0 0 9 25z';
  const MOON = 'M19.5 4.6a11 11 0 1 0 8.2 17.6A9 9 0 0 1 19.5 4.6z';
  const BOLT = 'M17.6 18.2h-4.2l-2.2 6.4h3.4l-1.7 5.4 6.6-8h-3.6z';

  const COLORS = {
    sun: '#f2c55c',
    ray: '#f3d382',
    moon: '#e0e7ff',
    star: '#c7d2fe',
    cloud: '#e6eaf3',
    cloudBack: '#8e97ab',
    cloudDark: '#a3abbe',
    rain: '#86b9de',
    snow: '#f1f5ff',
    fog: '#aeb6c8',
    bolt: '#f2c55c'
  };

  function el(name, attrs, parent) {
    const node = document.createElementNS(NS, name);
    for (const key of Object.keys(attrs)) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function sun(parent, cx, cy, r, rays) {
    const g = el('g', {}, parent);
    const inner = r + 2.2;
    const outer = r + 2.2 + rays;
    let d = '';
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI / 4) * i;
      const x1 = cx + Math.cos(a) * inner;
      const y1 = cy + Math.sin(a) * inner;
      const x2 = cx + Math.cos(a) * outer;
      const y2 = cy + Math.sin(a) * outer;
      d += 'M' + x1.toFixed(2) + ' ' + y1.toFixed(2) + 'L' + x2.toFixed(2) + ' ' + y2.toFixed(2);
    }
    el('path', { d, stroke: COLORS.ray, 'stroke-width': '2', 'stroke-linecap': 'round', fill: 'none' }, g);
    el('circle', { cx, cy, r, fill: COLORS.sun }, g);
    return g;
  }

  function moon(parent, transform) {
    const g = el('g', transform ? { transform } : {}, parent);
    el('path', { d: MOON, fill: COLORS.moon }, g);
    return g;
  }

  function cloud(parent, transform, fill) {
    const g = el('g', transform ? { transform } : {}, parent);
    el('path', { d: CLOUD, fill: fill || COLORS.cloud }, g);
    return g;
  }

  function lines(parent, segments, color, width) {
    let d = '';
    for (const [x1, y1, x2, y2] of segments) d += 'M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2;
    el('path', { d, stroke: color, 'stroke-width': String(width), 'stroke-linecap': 'round', fill: 'none' }, parent);
  }

  function draw(svg, key) {
    switch (key) {
      case 'clear-day':
        sun(svg, 16, 16, 6.2, 3.6);
        break;
      case 'clear-night':
        moon(svg, 'translate(-1 1)');
        el('circle', { cx: '25.5', cy: '7', r: '1.2', fill: COLORS.star }, svg);
        el('circle', { cx: '28', cy: '12.5', r: '0.8', fill: COLORS.star }, svg);
        break;
      case 'partly-day':
        sun(svg, 11, 11, 4.6, 2.6);
        cloud(svg, 'translate(5.2 6.4) scale(0.82)');
        break;
      case 'partly-night':
        moon(svg, 'translate(1.6 1.2) scale(0.58)');
        cloud(svg, 'translate(5.2 6.4) scale(0.82)');
        break;
      case 'cloudy':
        cloud(svg, 'translate(-2.2 -3.4) scale(0.78)', COLORS.cloudBack);
        cloud(svg, 'translate(3.6 3.4) scale(0.86)');
        break;
      case 'fog':
        cloud(svg, 'translate(2.2 -3) scale(0.86)');
        lines(svg, [[6, 24.5, 26, 24.5], [9, 28.5, 23, 28.5]], COLORS.fog, 2.2);
        break;
      case 'drizzle':
        cloud(svg, 'translate(1.6 -4) scale(0.9)');
        lines(svg, [[11, 24.5, 10.4, 26.5], [16.5, 24.5, 15.9, 26.5], [22, 24.5, 21.4, 26.5], [13.8, 28.6, 13.2, 30.4], [19.3, 28.6, 18.7, 30.4]], COLORS.rain, 1.8);
        break;
      case 'rain':
        cloud(svg, 'translate(1.6 -4) scale(0.9)');
        lines(svg, [[11.5, 23.8, 9.6, 29.6], [17, 23.8, 15.1, 29.6], [22.5, 23.8, 20.6, 29.6]], COLORS.rain, 2.1);
        break;
      case 'snow': {
        cloud(svg, 'translate(1.6 -4) scale(0.9)');
        for (const [x, y] of [[10.5, 25.4], [16, 27.6], [21.5, 25.4], [13.2, 30], [18.8, 30.4]]) {
          el('circle', { cx: String(x), cy: String(y), r: '1.35', fill: COLORS.snow }, svg);
        }
        break;
      }
      case 'storm':
        cloud(svg, 'translate(1.6 -5) scale(0.9)', COLORS.cloudDark);
        el('path', { d: BOLT, fill: COLORS.bolt }, svg);
        break;
      default:
        cloud(svg, 'translate(1.6 1) scale(0.9)');
    }
  }

  function create(key, size) {
    const svg = el('svg', {
      viewBox: '0 0 32 32',
      class: 'wx-icon wx-icon--' + (KEYS.includes(key) ? key : 'cloudy'),
      'aria-hidden': 'true',
      focusable: 'false'
    });
    if (size) {
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
    }
    draw(svg, KEYS.includes(key) ? key : 'cloudy');
    return svg;
  }

  return { KEYS, familyForCode, iconKey, conditionKey, create, COND };
});
