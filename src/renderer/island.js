'use strict';
// Vortex island renderer: compact pill (Claude, clock + weather, music, notification peek, volume
// OSD), the tabbed expanded panel and settings. All dynamic text goes through textContent; markup
// is only ever built with DOM APIs, and images only take validated data:image/ URLs.

(function () {
  const I18n = window.VortexI18n;
  const Lumo = window.Lumo;
  const Sound = window.VortexSound;
  const Weather = window.VortexWeather;
  const api = window.vortex || createStubApi();
  const SMOKE = /smoke/i.test(location.search);

  const DONE_FLASH_MS = 6000;
  const HISTORY_LIMIT = 10;
  const RECENT_LIMIT = 4;
  const PILL_MIN = 200;
  const PILL_MAX = 340;
  const PILL_H = 36;
  const PEEK_W = 380;
  const ART_CLICK_DELAY_MS = 260;
  const PEEK_MS = 5000;
  const PEEK_NEXT_MS = 3200;
  const PEEK_QUEUE_MAX = 9;
  const PEEK_CHECK_MS = 1000; // how often a waiting peek checks whether it can be shown
  const PEEK_WAIT_MAX_MS = 60000; // a toast that could not be shown for this long no longer peeks
  const OSD_MS = 1500;
  const MUSIC_LINGER_MS = 30000;
  const WHEEL_STEP = 2;
  const WHEEL_THRESHOLD = 40;
  const HOME_NOTIFS = 3;
  const MAX_IMAGE_URL = 2 * 1024 * 1024;
  // Allow/Deny ignore clicks for a moment after a card or the panel appears, so a click aimed at
  // the app underneath cannot approve a command the user has not read.
  const ARM_MS = SMOKE ? 0 : 700;
  const KINDS = ['read', 'edit', 'write', 'run', 'search', 'web', 'agent', 'think', 'tool'];
  const TONE_RANK = { idle: 0, done: 1, error: 2, working: 3, waiting: 4 };
  const LUMO_MOOD = { idle: 'idle', working: 'working', waiting: 'waiting', done: 'happy', error: 'error' };
  const TABS = ['home', 'music', 'notifications', 'claude'];
  const YTM_STATUSES = ['connected', 'not-running', 'unauthorized', 'api-disabled', 'unknown'];
  const WEATHER_STATUSES = ['ok', 'loading', 'no-location', 'error'];
  const IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=\s]+$/i;

  const $ = (id) => document.getElementById(id);
  const dom = {
    island: $('island'),
    pill: $('pill'),
    pillBody: $('pillBody'),
    pillTitle: $('pillTitle'),
    pillSub: $('pillSub'),
    pillBadge: $('pillBadge'),
    pillClock: $('pillClock'),
    pillWeather: $('pillWeather'),
    pillWxIcon: $('pillWxIcon'),
    pillWxTemp: $('pillWxTemp'),
    pillArtBtn: $('pillArtBtn'),
    pillArt: $('pillArt'),
    pillMarquee: $('pillMarquee'),
    pillSong: $('pillSong'),
    osdIcon: $('osdIcon'),
    osdFill: $('osdFill'),
    osdValue: $('osdValue'),
    peek: $('peek'),
    peekCard: $('peekCard'),
    peekIcon: $('peekIcon'),
    peekApp: $('peekApp'),
    peekTime: $('peekTime'),
    peekMore: $('peekMore'),
    peekTitle: $('peekTitle'),
    peekBody: $('peekBody'),
    panel: $('panel'),
    panelHeader: $('panelHeader'),
    headerSub: $('headerSub'),
    btnBack: $('btnBack'),
    btnSettings: $('btnSettings'),
    btnCollapse: $('btnCollapse'),
    tabBar: $('tabBar'),
    tabBadge: $('tabBadge'),
    viewHome: $('viewHome'),
    viewMusic: $('viewMusic'),
    viewNotifications: $('viewNotifications'),
    viewMain: $('viewMain'),
    viewSettings: $('viewSettings'),
    secPermissions: $('secPermissions'),
    permList: $('permList'),
    secSessions: $('secSessions'),
    sessionList: $('sessionList'),
    historyList: $('historyList'),
    historyEmpty: $('historyEmpty'),
    emptyState: $('emptyState'),
    emptyHint: $('emptyHint'),
    emptyConnect: $('emptyConnect'),
    emptyError: $('emptyError'),
    // home
    homeClock: $('homeClock'),
    homeDate: $('homeDate'),
    homeWx: $('homeWx'),
    homeWxIcon: $('homeWxIcon'),
    homeWxTemp: $('homeWxTemp'),
    homeWxCond: $('homeWxCond'),
    homeWxMeta: $('homeWxMeta'),
    homeWxNote: $('homeWxNote'),
    homeWxNoteText: $('homeWxNoteText'),
    homeWxAction: $('homeWxAction'),
    homeForecast: $('homeForecast'),
    homeNow: $('homeNow'),
    homeNowArt: $('homeNowArt'),
    homeNowOpen: $('homeNowOpen'),
    homeNowTitle: $('homeNowTitle'),
    homeNowArtist: $('homeNowArtist'),
    homeNowToggle: $('homeNowToggle'),
    homeNowNext: $('homeNowNext'),
    homeNotifAll: $('homeNotifAll'),
    homeNotifList: $('homeNotifList'),
    homeNotifEmpty: $('homeNotifEmpty'),
    homeClaude: $('homeClaude'),
    homeClaudeDot: $('homeClaudeDot'),
    homeClaudeText: $('homeClaudeText'),
    // music
    npCard: $('npCard'),
    npArt: $('npArt'),
    npSource: $('npSource'),
    npTitle: $('npTitle'),
    npArtist: $('npArtist'),
    npPos: $('npPos'),
    npSeek: $('npSeek'),
    npDur: $('npDur'),
    npPrev: $('npPrev'),
    npToggle: $('npToggle'),
    npNext: $('npNext'),
    npEmpty: $('npEmpty'),
    srcSeg: $('srcSeg'),
    searchForm: $('searchForm'),
    searchInput: $('searchInput'),
    searchGo: $('searchGo'),
    searchStatus: $('searchStatus'),
    searchResults: $('searchResults'),
    ytmDot: $('ytmDot'),
    ytmStatus: $('ytmStatus'),
    ytmConnect: $('ytmConnect'),
    ytmGuide: $('ytmGuide'),
    spDot: $('spDot'),
    spStatus: $('spStatus'),
    spConnect: $('spConnect'),
    spGuide: $('spGuide'),
    spError: $('spError'),
    // notifications
    btnClearAll: $('btnClearAll'),
    notifDenied: $('notifDenied'),
    notifOff: $('notifOff'),
    notifTurnOn: $('notifTurnOn'),
    notifUnavailable: $('notifUnavailable'),
    notifList: $('notifList'),
    notifEmpty: $('notifEmpty'),
    // settings
    langSeg: $('langSeg'),
    connStatus: $('connStatus'),
    connText: $('connText'),
    connError: $('connError'),
    btnConn: $('btnConn'),
    btnConnUpdate: $('btnConnUpdate'),
    shortcutKey: $('shortcutKey'),
    shortcutHint: $('shortcutHint'),
    setWeather: $('setWeather'),
    cityCurrent: $('cityCurrent'),
    cityClear: $('cityClear'),
    cityForm: $('cityForm'),
    cityInput: $('cityInput'),
    cityStatus: $('cityStatus'),
    cityResults: $('cityResults'),
    mutedRow: $('mutedRow'),
    mutedList: $('mutedList'),
    setYtmStatus: $('setYtmStatus'),
    setYtmText: $('setYtmText'),
    setYtmConnect: $('setYtmConnect'),
    setSpStatus: $('setSpStatus'),
    setSpText: $('setSpText'),
    setSpConnect: $('setSpConnect'),
    spIdForm: $('spIdForm'),
    spIdInput: $('spIdInput'),
    spIdHint: $('spIdHint')
  };

  const lumos = {
    pill: Lumo.create($('pillLumo'), { size: 26 }),
    header: Lumo.create($('headerLumo'), { size: 34 }),
    empty: Lumo.create($('emptyLumo'), { size: 76 })
  };

  const VIEWS = {
    home: dom.viewHome,
    music: dom.viewMusic,
    notifications: dom.viewNotifications,
    claude: dom.viewMain,
    settings: dom.viewSettings
  };

  let i18n = I18n.createI18n({});
  let lang = 'en';
  let state = normalizeState({});
  let lastRaw = {};
  let expanded = false;
  let autoExpanded = false; // opened itself for a permission request, untouched by the user since
  let panelArmedAt = 0;
  let armTimer = null;
  let panelView = 'home';
  let lastTab = 'home';
  let lastMainExpanded = null;
  let connBusy = false;
  let historySig = '';
  let tickTimer = null;
  let doneTimer = null;
  let hoverTimer = null;
  let minuteTimer = null;
  let interactive = false;
  let pillMode = 'idle';

  const knownPending = new Set();
  const decisions = new Map(); // pending id -> 'sending' | 'failed'
  const prevStatus = new Map(); // session id -> last seen status
  const doneAt = new Map(); // session id -> local time it turned done
  const errorAt = new Map(); // session id -> local time it turned error
  const permCards = new Map(); // pending id -> card refs
  const sessionCards = new Map(); // session id -> card refs
  const hover = { pill: false, panel: false };

  // media
  const artById = new Map(); // media session id -> validated data URL
  const mediaClock = { key: '', pos: 0, at: 0 };
  let musicLingerUntil = 0;
  let musicTimer = null;
  let prevFeaturedStatus = null;
  let seekDragging = false;
  let songSig = '';

  // volume
  let prevVolume = null;
  let volLocal = null; // optimistic {level, muted, until}
  let volDragging = false;
  let osdUntil = 0;
  let osdUser = false;
  let osdTimer = null;
  let wheelAcc = 0;
  let lastWheelAt = 0;

  // notifications
  const seenNotif = new Set();
  let notifPrimed = false;
  const hiddenNotif = new Set(); // dismissed/opened locally, waiting for main to drop them
  const appNames = new Map(); // appId -> last seen app name
  const appIcons = new Map(); // appId -> validated icon data URL
  let peekQueue = [];
  let peekCurrent = null;
  let peekTimer = null;
  let peekShownId = null; // the peek whose display clock is running (it has been drawn)
  let peekOpenedAt = 0;
  let artClickTimer = null; // a single click on the pill art waits briefly so a double-click only expands
  let notifSig = '';
  let homeNotifSig = '';
  let openMenu = null; // { id, node }
  let lastMarkRead = 0;

  // music search
  let searchSource = null; // 'ytm' | 'spotify' (null: pick from connection state)
  let searchBusy = false;
  let searchResults = [];
  let searchMessage = null; // { key, params, warn }
  let searchToken = 0;
  let playBusyKey = null; // the search result whose play request is running (no second request meanwhile)

  // settings
  let cityResults = [];
  let cityMessage = null;
  let cityToken = 0;
  let spIdMessage = null;

  // smoke/test
  let testOverlay = null;
  let testForcedMode = null;
  let testHold = false;
  let clockOverride = null;
  let sceneActive = false;

  // ---------- helpers ----------

  function t(key, params) {
    return i18n.t(lang, key, params);
  }

  function createStubApi() {
    const noop = () => {};
    const resolved = (v) => () => Promise.resolve(v);
    return {
      onState: noop, onSignal: noop, onCommand: noop, onArt: noop,
      decide: resolved(false), setSettings: (p) => Promise.resolve(p || {}),
      connect: resolved({ installed: false }), disconnect: resolved({ installed: false }),
      setInteractive: noop, setExpanded: noop, ready: noop
    };
  }

  // Calls an optional bridge method; a missing one resolves to {error:'unavailable'}.
  function call(name, ...args) {
    const fn = api && api[name];
    if (typeof fn !== 'function') return Promise.resolve({ error: 'unavailable' });
    try {
      return Promise.resolve(fn(...args));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  // Function declarations (hoisted): normalizeState runs while the state variables are set up.
  function isObj(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
  }
  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function num(v, d = 0) {
    return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d;
  }
  function str(v) {
    return v == null ? '' : String(v);
  }
  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function normalizeState(s) {
    const src = isObj(s) ? s : {};
    const settings = Object.assign({
      language: null, sound: true, notifications: true, answerPermissions: true,
      launchAtLogin: false, shortcut: 'Control+Alt+V',
      weatherCity: null, weatherAutoLocation: true, pcNotifications: true, notificationContent: true,
      doNotDisturb: false, mutedApps: [], spotifyClientId: ''
    }, src.settings || {});
    if (!Array.isArray(settings.mutedApps)) settings.mutedApps = [];
    const connection = Object.assign({ installed: false, upToDate: false, port: null, error: null }, src.connection || {});
    return {
      sessions: Array.isArray(src.sessions) ? src.sessions.filter(Boolean) : [],
      pending: Array.isArray(src.pending) ? src.pending.filter(Boolean) : [],
      history: Array.isArray(src.history) ? src.history.filter(Boolean) : [],
      settings,
      connection,
      expanded: src.expanded,
      locale: typeof src.locale === 'string' ? src.locale : null,
      shortcutError: src.shortcutError === 'taken' || src.shortcutError === 'invalid' ? src.shortcutError : null,
      media: normMedia(src.media),
      volume: normVolume(src.volume),
      weather: normWeather(src.weather),
      notifications: normNotifications(src.notifications),
      ytmusic: { status: YTM_STATUSES.includes(src.ytmusic && src.ytmusic.status) ? src.ytmusic.status : 'unknown' },
      spotify: normSpotify(src.spotify)
    };
  }

  function normMedia(m) {
    const src = isObj(m) ? m : {};
    const sessions = arr(src.sessions).filter(isObj);
    const featured = isObj(src.featured) && (src.featured.title || src.featured.id) ? src.featured : null;
    return { available: Boolean(src.available) || Boolean(featured), featured, sessions };
  }

  function normVolume(v) {
    const src = isObj(v) ? v : {};
    return {
      available: Boolean(src.available),
      level: clamp(Math.round(num(src.level)), 0, 100),
      muted: Boolean(src.muted),
      device: str(src.device)
    };
  }

  function normWeather(w) {
    const src = isObj(w) ? w : {};
    const current = isObj(src.current) && Number.isFinite(Number(src.current.temp)) ? src.current : null;
    return {
      status: WEATHER_STATUSES.includes(src.status) ? src.status : current ? 'ok' : 'loading',
      updatedAt: num(src.updatedAt, 0),
      stale: Boolean(src.stale),
      location: isObj(src.location) ? src.location : null,
      current,
      daily: arr(src.daily).filter(isObj)
    };
  }

  function normNotifications(n) {
    const src = isObj(n) ? n : {};
    const items = arr(src.items).filter((x) => isObj(x) && x.id != null);
    return {
      available: Boolean(src.available),
      access: typeof src.access === 'string' ? src.access : null,
      failed: src.failed === true, // the helper gave up after repeated crashes
      items,
      unread: Math.max(0, Math.round(num(src.unread)))
    };
  }

  function normSpotify(sp) {
    const src = isObj(sp) ? sp : {};
    return {
      configured: Boolean(src.configured),
      connected: Boolean(src.connected),
      user: src.user ? str(src.user) : null,
      error: src.error ? str(src.error) : null
    };
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function setText(node, text) {
    const value = text == null ? '' : String(text);
    if (node.textContent !== value) node.textContent = value;
  }

  function oneLine(text, max) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function projectName(x) {
    return (x && x.project) || '—';
  }

  function relTime(ts) {
    const diff = Math.max(0, Date.now() - (Number(ts) || 0));
    const min = Math.floor(diff / 60000);
    if (min < 1) return t('time.justNow');
    if (min < 60) return t('time.minutes', { n: min });
    const h = Math.floor(min / 60);
    if (h < 24) return t('time.hours', { n: h });
    return t('time.days', { n: Math.floor(h / 24) });
  }

  function toMs(ts) {
    if (typeof ts === 'string' && ts && !/^\d+(\.\d+)?$/.test(ts)) {
      const parsed = Date.parse(ts);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    const n = num(ts, 0);
    return n > 0 && n < 1e11 ? n * 1000 : n;
  }

  function clock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function duration(sec) {
    const total = Math.max(0, Math.floor(num(sec)));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') : m + ':' + String(s).padStart(2, '0');
  }

  function clockNow() {
    return clockOverride ? new Date(clockOverride.getTime()) : new Date();
  }

  function hhmm(date) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  }

  function intlLocale() {
    return lang === 'tr' ? 'tr-TR' : 'en-GB';
  }

  function fullDate(date) {
    try {
      return new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
    } catch {
      return date.toDateString();
    }
  }

  function shortDay(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(dateStr));
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    try {
      return new Intl.DateTimeFormat(intlLocale(), { weekday: 'short' }).format(d).replace(/\.$/, '');
    } catch {
      return m[3];
    }
  }

  function localDateStr(date) {
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }

  function temp(v) {
    const n = Math.round(num(v));
    return (Object.is(n, -0) ? 0 : n) + '°';
  }

  function validImage(url) {
    return typeof url === 'string' && url.length <= MAX_IMAGE_URL && IMAGE_RE.test(url);
  }

  function setImage(img, url) {
    if (validImage(url)) {
      if (img.getAttribute('src') !== url) img.src = url;
      img.hidden = false;
    } else {
      if (img.hasAttribute('src')) img.removeAttribute('src');
      img.hidden = true;
    }
  }

  function shortcutLabel(accel) {
    return String(accel || '')
      .split('+')
      .map((k) => ({ Control: 'Ctrl', CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Super: 'Win' }[k] || k))
      .join('+');
  }

  function hookPort() {
    const p = state.connection.port || state.settings.port || 47931;
    return String(p);
  }

  function activityText(a, waiting) {
    if (!a) return '';
    const kind = KINDS.includes(a.kind) ? a.kind : 'tool';
    const target = oneLine(a.target, 80);
    // While waiting, the tool has not been approved yet, so it must not read as running.
    if (waiting) return target && kind !== 'think' ? waitingActivity(kind, target) : t('activityWaiting.bare');
    if (kind === 'think') return t('activity.think');
    if (!target) return bareActivity(kind);
    switch (kind) {
      case 'read': return t('activity.read', { target });
      case 'edit': return t('activity.edit', { target });
      case 'write': return t('activity.write', { target });
      case 'run': return t('activity.run', { target });
      case 'search': return t('activity.search', { target });
      case 'web': return t('activity.web', { target });
      case 'agent': return t('activity.agent', { target });
      default: return t('activity.tool', { target });
    }
  }

  function waitingActivity(kind, target) {
    switch (kind) {
      case 'read': return t('activityWaiting.read', { target });
      case 'edit': return t('activityWaiting.edit', { target });
      case 'write': return t('activityWaiting.write', { target });
      case 'run': return t('activityWaiting.run', { target });
      case 'search': return t('activityWaiting.search', { target });
      case 'web': return t('activityWaiting.web', { target });
      case 'agent': return t('activityWaiting.agent', { target });
      default: return t('activityWaiting.tool', { target });
    }
  }

  function bareActivity(kind) {
    switch (kind) {
      case 'read': return t('activityBare.read');
      case 'edit': return t('activityBare.edit');
      case 'write': return t('activityBare.write');
      case 'run': return t('activityBare.run');
      case 'search': return t('activityBare.search');
      case 'web': return t('activityBare.web');
      case 'agent': return t('activityBare.agent');
      case 'think': return t('activityBare.think');
      default: return t('activityBare.tool');
    }
  }

  function permKindText(kind) {
    switch (kind) {
      case 'read': return t('perm.kind.read');
      case 'edit': return t('perm.kind.edit');
      case 'write': return t('perm.kind.write');
      case 'run': return t('perm.kind.run');
      case 'search': return t('perm.kind.search');
      case 'web': return t('perm.kind.web');
      case 'agent': return t('perm.kind.agent');
      case 'think': return t('perm.kind.think');
      default: return t('perm.kind.tool');
    }
  }

  function statusText(status) {
    switch (status) {
      case 'working': return t('status.working');
      case 'waiting': return t('status.waiting');
      case 'done': return t('status.done');
      case 'error': return t('status.error');
      default: return t('status.idle');
    }
  }

  // ---------- icons (static paths only) ----------

  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    read: 'M3 3.5h6.5L13 7v6.5H3zM9.5 3.5V7H13',
    edit: 'M10.5 3.2l2.3 2.3-6.9 6.9H3.6V10.1zM9.2 4.5l2.3 2.3',
    write: 'M3 3.5h6.5L13 7v6.5H3zM8 8.2v3.6M6.2 10h3.6',
    run: 'M3.5 4.5l3.5 3.5-3.5 3.5M8.5 12h4',
    search: 'M7 3.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7zM9.6 10.1l3 3',
    web: 'M8 2.8a5.2 5.2 0 1 1 0 10.4a5.2 5.2 0 1 1 0-10.4zM2.8 8h10.4M8 2.8c-2.2 2.7-2.2 7.7 0 10.4M8 2.8c2.2 2.7 2.2 7.7 0 10.4',
    agent: 'M8 3.2l1.3 3.1 3.2.3-2.5 2.1.8 3.2L8 10.2l-2.8 1.7.8-3.2-2.5-2.1 3.2-.3z',
    think: 'M4.5 8h.01M8 8h.01M11.5 8h.01',
    tool: 'M10.8 3.4a2.6 2.6 0 0 0-3.2 3.4L3.4 11a1.2 1.2 0 0 0 1.7 1.7l4.2-4.2a2.6 2.6 0 0 0 3.4-3.2l-1.6 1.6-1.6-.4-.4-1.6z'
  };

  function svgIcon(paths, className, viewBox) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', viewBox || '0 0 16 16');
    if (className) svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    for (const p of paths) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', p.d || p);
      if (p.cls) path.setAttribute('class', p.cls);
      svg.appendChild(path);
    }
    return svg;
  }

  function icon(kind) {
    const svg = svgIcon([ICONS[kind] || ICONS.tool], 'act__icon');
    if (kind === 'think') svg.firstChild.setAttribute('stroke-width', '2.4');
    return svg;
  }

  const SPEAKER = 'M3 6.4h2.4L8.6 3.6v8.8L5.4 9.6H3z';
  function speakerIcon(level, muted) {
    const paths = [{ d: SPEAKER, cls: 'fill' }];
    if (muted) paths.push('M11 6.2l3.4 3.6M14.4 6.2 11 9.8');
    else if (level > 0) {
      paths.push('M10.6 6.2a2.6 2.6 0 0 1 0 3.6');
      if (level >= 34) paths.push('M12.2 4.6a4.9 4.9 0 0 1 0 6.8');
      if (level >= 67) paths.push('M13.8 3a7.2 7.2 0 0 1 0 10');
    }
    return svgIcon(paths, 'vol-icon');
  }

  function playIcon(playing) {
    return svgIcon([{ d: playing ? 'M6.2 4.4h2.5v11.2H6.2zM11.3 4.4h2.5v11.2h-2.5z' : 'M6.8 4.2v11.6L15.4 10z', cls: 'fill' }], null, '0 0 20 20');
  }

  // Replace a node's single icon child only when its signature changes.
  function setIcon(host, sig, build) {
    if (host.dataset.icon === sig) return;
    host.dataset.icon = sig;
    clear(host);
    host.appendChild(build());
  }

  function weatherIconInto(host, key, size) {
    setIcon(host, key + '@' + size, () => Weather.create(key, size));
  }

  // Colored letter avatar for apps without an icon (color derived from the name).
  function avatar(name, className) {
    const node = make('span', className || 'app-avatar', (str(name).trim()[0] || '?').toUpperCase());
    let h = 0;
    for (const ch of str(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    node.style.setProperty('--hue', String(h % 360));
    return node;
  }

  function appIconNode(item, className) {
    const url = appIcons.get(str(item.appId)) || (validImage(item.icon) ? item.icon : null);
    if (url) {
      const img = make('img', className || 'app-icon');
      img.alt = '';
      img.src = url;
      return img;
    }
    return avatar(item.app || item.appId, (className || 'app-icon') + ' app-avatar');
  }

  // ---------- language ----------

  function computeLang() {
    const setting = state.settings.language;
    return I18n.resolveLanguage(setting === 'auto' ? null : setting, state.locale || navigator.language);
  }

  function applyStaticText() {
    document.documentElement.lang = lang;
    for (const node of document.querySelectorAll('[data-i18n]')) setText(node, t(node.dataset.i18n));
    for (const node of document.querySelectorAll('[data-i18n-label]')) {
      const label = t(node.dataset.i18nLabel);
      node.setAttribute('aria-label', label);
      node.title = label;
    }
    for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
    dom.searchInput.placeholder = t('music.searchPlaceholder');
    dom.cityInput.placeholder = t('settings.cityPlaceholder');
    dom.spIdInput.placeholder = t('settings.spotifyClientIdPlaceholder');
  }

  async function loadDictionaries() {
    const load = (code) => fetch('../shared/locales/' + code + '.json')
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    const [en, tr] = await Promise.all([load('en'), load('tr')]);
    return { en, tr };
  }

  // ---------- state ----------

  function mergeOverlay(raw, overlay) {
    const out = Object.assign({}, raw);
    for (const [key, value] of Object.entries(overlay)) {
      if ((key === 'settings' || key === 'connection') && isObj(value) && isObj(raw[key])) out[key] = Object.assign({}, raw[key], value);
      else out[key] = value;
    }
    return out;
  }

  function applyState(raw) {
    lastRaw = isObj(raw) ? raw : {};
    const effective = testOverlay ? mergeOverlay(lastRaw, testOverlay) : lastRaw;
    const next = normalizeState(effective);
    const dicts = effective && (effective.dictionaries || effective.locales);
    const haveDicts = i18n.dictionaries.en && Object.keys(i18n.dictionaries.en).length > 0;
    if (!haveDicts && dicts && typeof dicts === 'object' && dicts.en && Object.keys(dicts.en).length) {
      i18n = I18n.createI18n(dicts);
      render.didStatic = false;
    }
    trackDone(next.sessions);
    const before = state;
    state = next;

    ingestMedia(before.media, state.media);
    ingestVolume(state.volume);
    ingestNotifications(state.notifications);

    // Drop decision markers for requests that are gone.
    const ids = new Set(state.pending.map((p) => p.id));
    for (const id of decisions.keys()) if (!ids.has(id)) decisions.delete(id);

    // A new permission request opens the island so Allow / Deny is one click away.
    let fresh = false;
    for (const p of state.pending) {
      if (!knownPending.has(p.id)) {
        knownPending.add(p.id);
        fresh = true;
      }
    }
    for (const id of knownPending) if (!ids.has(id)) knownPending.delete(id);

    if (typeof state.expanded === 'boolean' && state.expanded !== lastMainExpanded) {
      lastMainExpanded = state.expanded;
      if (state.expanded !== expanded) setExpanded(state.expanded, { notify: false });
    }
    if (fresh) {
      dropPeeks();
      if (!expanded) setExpanded(true, { auto: true });
      else {
        if (panelView === 'settings') showView(lastTab);
        const view = VIEWS[panelView];
        if (view) view.scrollTop = 0;
      }
    }
    // The request that opened the island is gone (answered, timed out or answered in the terminal).
    if (autoExpanded && expanded && state.pending.length === 0) setExpanded(false);
    render();
  }

  function trackDone(sessions) {
    const now = Date.now();
    const seen = new Set();
    for (const s of sessions) {
      seen.add(s.id);
      const before = prevStatus.get(s.id);
      if (s.status === 'done' && before !== 'done') {
        // A session first seen already done only flashes if it finished moments ago.
        doneAt.set(s.id, before === undefined ? Math.min(now, Number(s.updatedAt) || 0) : now);
      }
      if (s.status === 'error' && before !== 'error') {
        errorAt.set(s.id, before === undefined ? Math.min(now, Number(s.updatedAt) || 0) : now);
      }
      if (s.status !== 'done') doneAt.delete(s.id);
      if (s.status !== 'error') errorAt.delete(s.id);
      prevStatus.set(s.id, s.status);
    }
    for (const id of prevStatus.keys()) {
      if (!seen.has(id)) {
        prevStatus.delete(id);
        doneAt.delete(id);
        errorAt.delete(id);
      }
    }
  }

  function flashing(map, session, now) {
    const at = map.has(session.id) ? map.get(session.id) : Number(session.updatedAt) || 0;
    return now - at < DONE_FLASH_MS;
  }

  // Done and error flash on the pill; afterwards the clock or music take the pill back (an old
  // error still shows as a dizzy Lumo next to the clock).
  function toneOf(session, waitingIds, now) {
    if (waitingIds.has(session.id) || session.status === 'waiting') return 'waiting';
    if (session.status === 'working') return 'working';
    if (session.status === 'error') return flashing(errorAt, session, now) ? 'error' : 'idle';
    if (session.status === 'done') return flashing(doneAt, session, now) ? 'done' : 'idle';
    return 'idle';
  }

  function primary() {
    const now = Date.now();
    const waitingIds = new Set(state.pending.map((p) => p.sessionId));
    let best = null;
    for (const s of state.sessions) {
      const tone = toneOf(s, waitingIds, now);
      const rank = TONE_RANK[tone];
      const newer = best && (Number(s.updatedAt) || 0) > (Number(best.session.updatedAt) || 0);
      if (!best || rank > best.rank || (rank === best.rank && newer)) best = { session: s, tone, rank };
    }
    if (state.pending.length && (!best || best.tone !== 'waiting')) {
      const p = state.pending[0];
      const s = state.sessions.find((x) => x.id === p.sessionId) || { id: p.sessionId, project: p.project };
      return { session: s, tone: 'waiting', rank: TONE_RANK.waiting };
    }
    return best;
  }

  function scheduleDoneExpiry() {
    clearTimeout(doneTimer);
    const now = Date.now();
    let soonest = Infinity;
    for (const map of [doneAt, errorAt]) {
      for (const at of map.values()) {
        const left = at + DONE_FLASH_MS - now;
        if (left > 0 && left < soonest) soonest = left;
      }
    }
    if (soonest !== Infinity) doneTimer = setTimeout(render, soonest + 30);
  }

  // ---------- media ----------

  function featured() {
    return state.media.featured;
  }

  function artFor(f) {
    if (!f) return null;
    if (validImage(f.artDataUrl)) return f.artDataUrl;
    // The session id stays the same across tracks: while main says the current track has no art
    // (yet), the cached cover belongs to the previous track and must not be shown.
    if (f.hasArt === false) return null;
    return artById.get(str(f.id)) || null;
  }

  function ingestMedia(prev, media) {
    const f = media.featured;
    if (f && validImage(f.artDataUrl)) artById.set(str(f.id), f.artDataUrl);
    const status = f ? f.status : null;
    // Pausing keeps the music pill for a while so the track can be resumed from the pill.
    if (prevFeaturedStatus === 'playing' && status === 'paused') lingerMusic();
    prevFeaturedStatus = status;
    if (f) {
      const updatedAt = toMs(f.updatedAt);
      const key = [f.id, f.title, f.position, updatedAt, f.status].join('|');
      if (key !== mediaClock.key) {
        mediaClock.key = key;
        mediaClock.pos = Math.max(0, num(f.position));
        mediaClock.at = updatedAt > 0 ? Math.min(Date.now(), updatedAt) : Date.now();
      }
    }
  }

  function lingerMusic() {
    musicLingerUntil = Date.now() + MUSIC_LINGER_MS;
    clearTimeout(musicTimer);
    musicTimer = setTimeout(render, MUSIC_LINGER_MS + 30);
  }

  function mediaPosition(f) {
    if (!f) return 0;
    let p = mediaClock.pos;
    if (f.status === 'playing') p += (Date.now() - mediaClock.at) / 1000;
    const dur = num(f.duration);
    if (dur > 0) p = Math.min(p, dur);
    return Math.max(0, p);
  }

  function musicVisible(now) {
    const f = featured();
    if (!f || !(f.title || f.artist)) return false;
    if (f.status === 'playing') return true;
    return f.status === 'paused' && now < musicLingerUntil;
  }

  function mediaCommand(cmd) {
    const f = featured();
    if (!f) return;
    if (cmd === 'toggle') {
      // Optimistic flip so the button answers at once; the next state confirms it.
      f.status = f.status === 'playing' ? 'paused' : 'playing';
      if (f.status === 'paused') lingerMusic();
      mediaClock.pos = mediaPosition(Object.assign({}, f, { status: f.status === 'paused' ? 'playing' : 'paused' }));
      mediaClock.at = Date.now();
      render();
    }
    call('media', cmd, f.id).catch(() => {});
  }

  function onArt(payload) {
    if (!isObj(payload) || payload.id == null) return;
    const id = str(payload.id);
    if (validImage(payload.dataUrl)) artById.set(id, payload.dataUrl);
    else artById.delete(id);
    render();
  }

  // ---------- volume ----------

  function volume() {
    if (volLocal && Date.now() < volLocal.until) return Object.assign({}, state.volume, { level: volLocal.level, muted: volLocal.muted });
    return state.volume;
  }

  function ingestVolume(v) {
    if (prevVolume && prevVolume.available && v.available && (prevVolume.level !== v.level || prevVolume.muted !== v.muted)) {
      if (!volDragging) showOsd(Date.now() - lastWheelAt < 900);
    }
    prevVolume = { available: v.available, level: v.level, muted: v.muted };
  }

  function showOsd(user) {
    if (expanded) return;
    osdUntil = Date.now() + OSD_MS;
    osdUser = osdUser || Boolean(user);
    clearTimeout(osdTimer);
    if (testHold) return;
    osdTimer = setTimeout(() => {
      osdUser = false;
      render();
    }, OSD_MS + 20);
  }

  function setVolumeLocal(level, muted) {
    volLocal = { level: clamp(Math.round(level), 0, 100), muted: Boolean(muted), until: Date.now() + 1200 };
  }

  function onWheel(e) {
    if (expanded) return;
    e.preventDefault();
    if (!state.volume.available) return;
    // A permission request or a waiting agent outranks the volume OSD, so a wheel step there would
    // change the volume with no visible feedback: ignore the wheel instead.
    if (state.pending.length > 0 || (pillMode === 'claude' && dom.island.dataset.tone === 'waiting')) {
      wheelAcc = 0;
      return;
    }
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
    wheelAcc += e.deltaY * unit;
    if (Math.abs(wheelAcc) < WHEEL_THRESHOLD) return;
    const delta = wheelAcc < 0 ? WHEEL_STEP : -WHEEL_STEP;
    wheelAcc = 0;
    const v = volume();
    // audio.ps1 'step' unmutes when turning up, like the Windows volume keys.
    setVolumeLocal(v.level + delta, delta > 0 ? false : v.muted);
    lastWheelAt = Date.now();
    showOsd(true);
    render();
    call('stepVolume', delta).catch(() => {});
  }

  // ---------- notifications ----------

  function isMuted(appId) {
    return state.settings.mutedApps.includes(str(appId));
  }

  function visibleNotifications() {
    return state.notifications.items.filter((n) => !hiddenNotif.has(str(n.id)) && !isMuted(n.appId));
  }

  function ingestNotifications(n) {
    const ids = new Set();
    for (const item of n.items) {
      const id = str(item.id);
      ids.add(id);
      if (item.appId != null && item.app) appNames.set(str(item.appId), str(item.app));
      if (item.appId != null && validImage(item.icon)) appIcons.set(str(item.appId), item.icon);
    }
    for (const id of hiddenNotif) if (!ids.has(id)) hiddenNotif.delete(id);

    // Toasts present at start (or before Vortex saw any state) never peek.
    if (!notifPrimed) {
      for (const id of ids) seenNotif.add(id);
      notifPrimed = true;
      return;
    }
    const fresh = [];
    for (const item of n.items) {
      const id = str(item.id);
      if (seenNotif.has(id)) continue;
      seenNotif.add(id);
      fresh.push(item);
    }
    if (seenNotif.size > 400) {
      for (const id of seenNotif) if (!ids.has(id)) seenNotif.delete(id);
    }
    // Drop a peek whose notification is gone.
    if (peekCurrent && !ids.has(str(peekCurrent.id))) advancePeek();
    peekQueue = peekQueue.filter((x) => ids.has(str(x.id)));
    if (!fresh.length || !canPeek()) return;
    // Newest last; main lists newest first.
    fresh.sort((a, b) => toMs(a.time) - toMs(b.time));
    const queuedAt = Date.now();
    for (const item of fresh) if (!isMuted(item.appId)) peekQueue.push(Object.assign({}, item, { queuedAt }));
    if (peekQueue.length > PEEK_QUEUE_MAX) peekQueue = peekQueue.slice(-PEEK_QUEUE_MAX);
    if (!peekCurrent) advancePeek();
  }

  function canPeek() {
    const s = state.settings;
    return !expanded && !s.doNotDisturb && s.pcNotifications !== false && state.pending.length === 0;
  }

  function peekAge(item) {
    return Date.now() - (num(item && item.queuedAt) || Date.now());
  }

  // The display clock of a peek starts only once it is drawn (renderPeekPill). While a higher-priority
  // pill (permission, waiting/working agent, volume OSD) hides it, it waits, up to PEEK_WAIT_MAX_MS.
  function advancePeek() {
    clearTimeout(peekTimer);
    peekTimer = null;
    peekShownId = null;
    peekQueue = peekQueue.filter((x) => peekAge(x) < PEEK_WAIT_MAX_MS);
    peekCurrent = peekQueue.shift() || null;
    if (peekCurrent) armPeekTimer(PEEK_CHECK_MS);
  }

  function armPeekTimer(ms) {
    clearTimeout(peekTimer);
    if (testHold) return;
    peekTimer = setTimeout(onPeekTimer, ms);
  }

  function onPeekTimer() {
    peekTimer = null;
    if (!peekCurrent) return;
    const shown = peekShownId === str(peekCurrent.id);
    if (shown && pillMode === 'peek') {
      if (hover.pill) return armPeekTimer(1500);
      advancePeek();
      render();
      return;
    }
    // Not visible (yet, or any more): keep waiting, unless it has waited too long.
    if (peekAge(peekCurrent) >= PEEK_WAIT_MAX_MS) {
      advancePeek();
      render();
      return;
    }
    peekShownId = null; // when it shows again it gets its full time
    const top = primary();
    if (pillMode !== 'peek' && computeMode(top ? top.tone : 'idle') === 'peek') render();
    if (!peekTimer) armPeekTimer(PEEK_CHECK_MS);
  }

  function dropPeeks() {
    clearTimeout(peekTimer);
    peekTimer = null;
    peekShownId = null;
    peekQueue = [];
    peekCurrent = null;
  }

  function notifTitle(item) {
    const title = oneLine(item.title, 140);
    const body = oneLine(item.body, 400);
    if (!title && !body) return { title: t('notif.hiddenContent'), body: '' };
    return { title: title || body, body: title ? body : '' };
  }

  function openNotification(id) {
    hiddenNotif.add(str(id));
    render();
    call('notificationOpen', id).catch(() => {});
  }

  function dismissNotification(id) {
    hiddenNotif.add(str(id));
    closeMenu();
    render();
    call('notificationDismiss', id).catch(() => {});
  }

  function clearNotifications() {
    for (const n of state.notifications.items) hiddenNotif.add(str(n.id));
    dropPeeks();
    render();
    call('notificationsClear').catch(() => {});
  }

  function toggleMute(appId) {
    const id = str(appId);
    const list = state.settings.mutedApps.slice();
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
    closeMenu();
    changeSetting({ mutedApps: list });
  }

  function appLabel(appId) {
    const id = str(appId);
    if (appNames.has(id)) return appNames.get(id);
    const tail = id.split(/[!\\/]/).pop() || id;
    return oneLine(tail.replace(/\.exe$/i, ''), 40);
  }

  function markReadIfVisible() {
    if (!expanded || panelView !== 'notifications' || state.notifications.unread <= 0) return;
    const now = Date.now();
    if (now - lastMarkRead < 1000) return;
    lastMarkRead = now;
    call('notificationsMarkRead').catch(() => {});
  }

  // ---------- render: pill ----------

  function render() {
    const nextLang = computeLang();
    if (nextLang !== lang || !render.didStatic) {
      lang = nextLang;
      render.didStatic = true;
      applyStaticText();
      historySig = '';
      notifSig = '';
      homeNotifSig = '';
      songSig = '';
    }
    const top = primary();
    const tone = top ? top.tone : 'idle';
    const mode = computeMode(tone);
    pillMode = mode;
    dom.island.dataset.mode = mode;
    dom.island.dataset.tone = mode === 'claude' ? tone : 'idle';
    renderPill(top, tone, mode);
    renderHeader(tone);
    renderTabs();
    if (expanded) renderPanel();
    scheduleDoneExpiry();
  }

  // Pill priority: permission > agent waiting > agent working > notification peek > volume OSD >
  // done/error flash > music > idle. A volume change the user makes with the wheel on the pill
  // shows above a working agent (but never above a permission), so the wheel always has feedback.
  function computeMode(tone) {
    if (testForcedMode) return testForcedMode;
    const now = Date.now();
    if (state.pending.length || tone === 'waiting') return 'claude';
    const osd = state.volume.available && now < osdUntil;
    if (osd && osdUser) return 'osd';
    if (tone === 'working') return 'claude';
    if (peekCurrent) return 'peek';
    if (osd) return 'osd';
    if (tone === 'done' || tone === 'error') return 'claude';
    if (musicVisible(now)) return 'music';
    return 'idle';
  }

  function renderPill(top, tone, mode) {
    dom.pillBadge.hidden = true;
    let label = '';
    if (mode === 'claude') label = renderClaudePill(top, tone);
    else if (mode === 'music') label = renderMusicPill();
    else if (mode === 'osd') label = renderOsdPill();
    else if (mode === 'peek') label = renderPeekPill();
    else label = renderIdlePill();
    dom.pill.setAttribute('aria-label', label);
    sizePill(mode);
  }

  function renderClaudePill(top, tone) {
    const s = top && top.session;
    let title = t('pill.idle');
    let sub = '';
    if (tone === 'working') {
      title = projectName(s);
      sub = activityText(s.activity) || t('pill.working');
    } else if (tone === 'waiting') {
      title = t('pill.waiting');
      const p = state.pending.find((x) => x.sessionId === (s && s.id));
      sub = p && p.tool ? projectName(s) + ' · ' + p.tool : projectName(s);
    } else if (tone === 'done') {
      title = t('pill.done');
      sub = projectName(s);
    } else if (tone === 'error') {
      title = t('pill.error');
      sub = projectName(s);
    }
    setText(dom.pillTitle, title);
    setText(dom.pillSub, sub);

    const others = Math.max(0, state.sessions.length - 1);
    dom.pillBadge.hidden = others === 0;
    if (others) {
      setText(dom.pillBadge, t('pill.more', { n: others }));
      dom.pillBadge.title = others === 1 ? t('pill.moreLabelOne') : t('pill.moreLabel', { n: others });
    }
    lumos.pill.setMood(LUMO_MOOD[tone]);
    return [title, sub].filter(Boolean).join(' — ');
  }

  function weatherShown() {
    const w = state.weather;
    return w.status === 'ok' && w.current ? w : null;
  }

  function renderIdlePill() {
    const now = clockNow();
    const time = hhmm(now);
    setText(dom.pillClock, time);
    const w = weatherShown();
    dom.pillWeather.hidden = !w;
    dom.pillWeather.classList.toggle('is-stale', Boolean(w && w.stale));
    let wxLabel = '';
    if (w) {
      const key = Weather.iconKey(w.current.icon, w.current.isDay, w.current.code);
      weatherIconInto(dom.pillWxIcon, key, 18);
      setText(dom.pillWxTemp, temp(w.current.temp));
      wxLabel = temp(w.current.temp) + ' ' + t(Weather.conditionKey(w.current.code, key));
      // Old data (over 2 h) is dimmed on the pill and says so to screen readers.
      if (w.stale && toMs(w.updatedAt) > 0) wxLabel += ' (' + t('weather.stale', { time: relTime(toMs(w.updatedAt)) }) + ')';
    }
    // A session that ended in an error stays visible as a dizzy Lumo next to the clock.
    const hasError = state.sessions.some((s) => s.status === 'error');
    lumos.pill.setMood(hasError ? 'error' : 'idle');
    return [time, wxLabel].filter(Boolean).join(' · ');
  }

  function renderMusicPill() {
    const f = featured();
    const playing = f && f.status === 'playing';
    dom.island.dataset.playing = String(Boolean(playing));
    setImage(dom.pillArt, artFor(f));
    const title = oneLine(f && (f.title || f.artist), 160);
    dom.pillArtBtn.title = playing ? t('music.pause') : t('music.play');
    const sig = lang + '|' + title;
    if (sig !== songSig) {
      songSig = sig;
      setText(dom.pillSong, title);
      dom.pillMarquee.classList.remove('is-marquee');
      dom.pillMarquee.style.removeProperty('--marquee-dist');
      // Scroll only when the title does not fit.
      const overflow = Math.ceil(dom.pillSong.scrollWidth - dom.pillMarquee.clientWidth);
      if (overflow > 2) {
        dom.pillMarquee.style.setProperty('--marquee-dist', -overflow + 'px');
        dom.pillMarquee.style.setProperty('--marquee-dur', (4 + overflow / 28).toFixed(1) + 's');
        dom.pillMarquee.classList.add('is-marquee');
      }
    }
    const artist = oneLine(f && f.artist, 80);
    return [title, artist, playing ? t('music.playing') : t('music.paused')].filter(Boolean).join(' — ');
  }

  function renderOsdPill() {
    const v = volume();
    const level = v.muted ? 0 : v.level;
    setIcon(dom.osdIcon, 'v' + (v.muted ? 'm' : level === 0 ? 0 : level < 34 ? 1 : level < 67 ? 2 : 3), () => speakerIcon(level, v.muted));
    dom.osdFill.style.transform = 'scaleX(' + (level / 100).toFixed(3) + ')';
    setText(dom.osdValue, v.muted ? t('volume.muted') : String(v.level));
    dom.island.dataset.muted = String(v.muted);
    return v.muted ? t('volume.muted') : t('volume.level', { n: v.level });
  }

  function renderPeekPill() {
    const item = peekCurrent;
    if (!item) return '';
    if (peekShownId !== str(item.id)) {
      // First time this peek is on screen: now its 5 s (3.2 s with more queued) start.
      peekShownId = str(item.id);
      armPeekTimer(peekQueue.length ? PEEK_NEXT_MS : PEEK_MS);
    }
    const sig = str(item.id) + '|' + lang;
    if (dom.peekCard.dataset.sig !== sig) {
      dom.peekCard.dataset.sig = sig;
      clear(dom.peekIcon);
      dom.peekIcon.appendChild(appIconNode(item, 'peek__img'));
    }
    const text = notifTitle(item);
    setText(dom.peekApp, oneLine(item.app || appLabel(item.appId), 40));
    setText(dom.peekTime, relTime(toMs(item.time) || Date.now()));
    setText(dom.peekTitle, text.title);
    setText(dom.peekBody, text.body);
    dom.peekBody.hidden = !text.body;
    const more = peekQueue.length;
    dom.peekMore.hidden = more === 0;
    if (more) setText(dom.peekMore, t('pill.more', { n: more }));
    return t('notif.peekLabel', { app: oneLine(item.app || appLabel(item.appId), 40), title: text.title });
  }

  function sizePill(mode) {
    if (mode === 'peek') {
      dom.island.style.setProperty('--pill-w', PEEK_W + 'px');
      const h = Math.max(56, Math.min(120, Math.ceil(dom.peekCard.offsetHeight)));
      dom.island.style.setProperty('--pill-cur-h', h + 'px');
      return;
    }
    dom.island.style.setProperty('--pill-cur-h', PILL_H + 'px');
    const natural = dom.pillBody.offsetWidth;
    const min = mode === 'idle' ? 168 : PILL_MIN;
    const width = Math.round(Math.min(PILL_MAX, Math.max(min, natural)));
    dom.island.style.setProperty('--pill-w', width + 'px');
  }

  function scheduleMinuteTick() {
    clearTimeout(minuteTimer);
    const now = new Date();
    const wait = 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50;
    minuteTimer = setTimeout(() => {
      render();
      scheduleMinuteTick();
    }, wait);
  }

  // ---------- render: panel ----------

  function renderHeader(tone) {
    lumos.header.setMood(LUMO_MOOD[tone]);
    const n = state.sessions.length;
    const p = state.pending.length;
    let sub;
    if (panelView === 'settings') sub = t('settings.title');
    else if (p) sub = p === 1 ? t('header.pendingOne') : t('header.pendingMany', { n: p });
    else if (n) sub = n === 1 ? t('header.sessionsOne') : t('header.sessionsMany', { n });
    else sub = t('header.none');
    setText(dom.headerSub, sub);
  }

  function renderTabs() {
    const active = panelView === 'settings' ? null : panelView;
    for (const b of dom.tabBar.querySelectorAll('[data-tab]')) {
      const on = b.dataset.tab === active;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on || (!active && b.dataset.tab === lastTab) ? 0 : -1;
    }
    const onTab = expanded && panelView === 'notifications';
    const unread = onTab ? 0 : state.notifications.unread;
    dom.tabBadge.hidden = unread <= 0;
    if (unread > 0) {
      setText(dom.tabBadge, unread > 99 ? '99+' : String(unread));
      dom.tabBadge.setAttribute('aria-label', unread === 1 ? t('notif.unreadOne') : t('notif.unreadMany', { n: unread }));
    }
  }

  function renderPanel() {
    const settings = panelView === 'settings';
    for (const [name, node] of Object.entries(VIEWS)) node.hidden = name !== panelView;
    dom.tabBar.hidden = settings;
    dom.btnSettings.hidden = settings;
    dom.btnBack.hidden = !settings;
    if (settings) {
      renderSettings();
      return;
    }
    const view = VIEWS[panelView];
    if (view.firstElementChild !== dom.secPermissions) view.insertBefore(dom.secPermissions, view.firstChild);
    renderPermissions();
    if (panelView === 'home') renderHome();
    else if (panelView === 'music') renderMusic();
    else if (panelView === 'notifications') renderNotifications();
    else renderClaude();
  }

  function renderClaude() {
    renderSessions();
    renderHistory();
    const empty = state.sessions.length === 0 && state.pending.length === 0;
    dom.emptyState.hidden = !empty;
    if (empty) {
      const connected = !!state.connection.installed;
      setText(dom.emptyHint, connected ? t('empty.connected') : t('empty.notConnected'));
      dom.emptyConnect.hidden = connected;
      dom.emptyConnect.disabled = connBusy;
      lumos.empty.setMood(connected ? 'idle' : 'waiting');
      const error = state.connection.error;
      dom.emptyError.hidden = !error || connBusy;
      setText(dom.emptyError, error ? t('settings.error', { error: oneLine(error, 200) }) : '');
    }
  }

  // Permission cards are keyed so buttons stay put while the state stream updates.
  function renderPermissions() {
    const list = state.pending;
    dom.secPermissions.hidden = list.length === 0;
    const ids = new Set(list.map((p) => p.id));
    for (const [id, refs] of permCards) {
      if (!ids.has(id)) {
        refs.root.remove();
        permCards.delete(id);
      }
    }
    list.forEach((p, index) => {
      let refs = permCards.get(p.id);
      if (!refs) {
        refs = buildPermCard(p);
        permCards.set(p.id, refs);
      }
      if (dom.permList.children[index] !== refs.root) dom.permList.insertBefore(refs.root, dom.permList.children[index] || null);
      updatePermCard(refs, p);
    });
  }

  function buildPermCard(p) {
    const root = make('article', 'card card--perm');
    const head = make('div', 'card__row');
    head.append(make('span', 'dot dot--waiting'));
    const project = make('span', 'card__project');
    const tool = make('span', 'chip');
    head.append(project, tool);
    const kind = make('div', 'perm__kind');
    const code = make('pre', 'code');
    const note = make('p', 'perm__note');
    note.hidden = true;
    const footer = make('div', 'perm__footer');
    const time = make('span', 'perm__time');
    const deny = make('button', 'btn btn--deny');
    deny.type = 'button';
    const allow = make('button', 'btn btn--allow');
    allow.type = 'button';
    footer.append(time, deny, allow);
    const bar = make('div', 'perm__bar');
    const fill = make('span');
    bar.append(fill);

    const total = Math.max(1, (Number(p.expiresAt) || 0) - (Number(p.createdAt) || 0));
    const elapsed = Math.max(0, Date.now() - (Number(p.createdAt) || Date.now()));
    fill.style.animationDuration = total + 'ms';
    fill.style.animationDelay = -Math.min(elapsed, total) + 'ms';

    root.append(head, kind, code, note, footer, bar);
    const refs = {
      root, project, tool, kind, code, note, time, deny, allow, bar,
      armedAt: performance.now() + ARM_MS,
      downAt: -Infinity
    };
    root.addEventListener('pointerdown', () => {
      refs.downAt = performance.now();
    }, true);
    deny.addEventListener('click', (e) => {
      if (isArmed(refs, e)) decide(p.id, 'deny');
    });
    allow.addEventListener('click', (e) => {
      if (isArmed(refs, e)) decide(p.id, 'allow');
    });
    return refs;
  }

  function armedAt(refs) {
    return Math.max(refs.armedAt, panelArmedAt);
  }

  // A pointer click also needs its press to start after arming (keyboard clicks have detail 0).
  function isArmed(refs, e) {
    const at = armedAt(refs);
    if (performance.now() < at) return false;
    return !(e && e.detail > 0 && refs.downAt < at);
  }

  function scheduleArmRender(ms) {
    clearTimeout(armTimer);
    armTimer = setTimeout(() => {
      armTimer = null;
      if (expanded) renderPermissions();
    }, Math.max(0, ms) + 20);
  }

  function updatePermCard(refs, p) {
    setText(refs.project, projectName(p));
    setText(refs.tool, p.tool || '');
    refs.tool.hidden = !p.tool;
    refs.tool.title = p.tool || '';
    setText(refs.kind, permKindText(p.kind));
    setText(refs.code, p.input || p.target || '');
    // The card cannot show exactly what Allow would approve: only the terminal may allow it.
    const unsafe = p.truncated === true || p.suspicious === true;
    refs.note.hidden = !unsafe;
    setText(refs.note, p.suspicious ? t('perm.suspicious') : p.truncated ? t('perm.truncated') : '');
    setText(refs.deny, t('perm.deny'));
    setText(refs.allow, t('perm.allow'));

    const left = (Number(p.expiresAt) || 0) - Date.now();
    const status = decisions.get(p.id);
    const expired = p.expiresAt != null && left <= 0;
    let label;
    if (status === 'sending') label = t('perm.sending');
    else if (status === 'failed') label = t('perm.failed');
    else if (expired) label = t('perm.expired');
    else label = p.expiresAt != null ? t('perm.timeLeft', { time: clock(left) }) : '';
    setText(refs.time, label);
    refs.time.title = label;
    refs.time.classList.toggle('is-warn', status === 'failed' || expired || (left > 0 && left < 15000));
    const locked = status === 'sending' || status === 'failed' || expired;
    refs.allow.disabled = locked || unsafe;
    refs.deny.disabled = locked;
    const wait = armedAt(refs) - performance.now();
    refs.allow.classList.toggle('is-arming', wait > 0);
    refs.deny.classList.toggle('is-arming', wait > 0);
    if (wait > 0) scheduleArmRender(wait);
    refs.bar.hidden = p.expiresAt == null;
  }

  function decide(id, behavior) {
    if (decisions.get(id) === 'sending') return;
    decisions.set(id, 'sending');
    renderPermissions();
    Promise.resolve()
      .then(() => api.decide(id, behavior))
      .then((ok) => {
        if (!ok) decisions.set(id, 'failed');
      })
      .catch(() => decisions.set(id, 'failed'))
      .then(() => {
        if (expanded) renderPermissions();
      });
  }

  function renderSessions() {
    const list = state.sessions;
    dom.secSessions.hidden = list.length === 0;
    const ids = new Set(list.map((s) => s.id));
    for (const [id, refs] of sessionCards) {
      if (!ids.has(id)) {
        refs.root.remove();
        sessionCards.delete(id);
      }
    }
    list.forEach((s, index) => {
      let refs = sessionCards.get(s.id);
      if (!refs) {
        refs = buildSessionCard();
        sessionCards.set(s.id, refs);
      }
      if (dom.sessionList.children[index] !== refs.root) dom.sessionList.insertBefore(refs.root, dom.sessionList.children[index] || null);
      updateSessionCard(refs, s);
    });
  }

  function buildSessionCard() {
    const root = make('article', 'card card--session');
    const head = make('div', 'card__row');
    const dot = make('span', 'dot');
    const project = make('span', 'card__project');
    const chip = make('span', 'status-chip');
    head.append(dot, project, chip);
    const prompt = make('p', 'session__prompt');
    const activity = make('div', 'session__activity');
    const message = make('p', 'session__message');
    const recent = make('ul', 'recent');
    const footer = make('div', 'session__footer');
    root.append(head, prompt, activity, message, recent, footer);
    return { root, dot, project, chip, prompt, activity, message, recent, footer, sig: '' };
  }

  function updateSessionCard(refs, s) {
    const status = ['idle', 'working', 'waiting', 'done', 'error'].includes(s.status) ? s.status : 'idle';
    refs.dot.className = 'dot dot--' + status;
    setText(refs.project, projectName(s));
    refs.project.title = s.cwd || '';
    refs.chip.className = 'status-chip status-chip--' + status;
    setText(refs.chip, statusText(status));

    const prompt = oneLine(s.prompt, 300);
    setText(refs.prompt, prompt ? '“' + prompt + '”' : t('session.noPrompt'));
    refs.prompt.classList.toggle('is-empty', !prompt);

    const showActivity = (status === 'working' || status === 'waiting') && s.activity;
    refs.activity.hidden = !showActivity;
    if (showActivity) {
      const kind = KINDS.includes(s.activity.kind) ? s.activity.kind : 'tool';
      const text = activityText(s.activity, status === 'waiting');
      const sig = lang + '|' + status + '|' + kind + '|' + text;
      if (refs.actSig !== sig) {
        refs.actSig = sig;
        clear(refs.activity);
        refs.activity.append(icon(kind), make('span', 'act__text', text));
      }
    }

    const text = status === 'error' ? s.error || s.lastMessage : status === 'done' ? s.lastMessage : '';
    refs.message.hidden = !text;
    refs.message.classList.toggle('session__message--error', status === 'error');
    setText(refs.message, oneLine(text, 600));
    refs.message.title = text ? oneLine(text, 600) : '';

    const recent = Array.isArray(s.recent) ? s.recent.slice(0, RECENT_LIMIT) : [];
    // Skip the entry already shown as the live activity.
    const list = showActivity && recent.length && recent[0] && recent[0].at === s.activity.at ? recent.slice(1) : recent;
    const recentSig = lang + JSON.stringify(list.map((a) => [a && a.kind, a && a.target, a && a.failed]));
    if (refs.recentSig !== recentSig) {
      refs.recentSig = recentSig;
      clear(refs.recent);
      for (const a of list) {
        if (!a) continue;
        const kind = KINDS.includes(a.kind) ? a.kind : 'tool';
        const li = make('li');
        if (a.failed) li.classList.add('is-failed');
        li.append(icon(kind), make('span', 'act__text', activityText(a)));
        if (a.failed) li.append(make('span', 'act__flag', t('session.failed')));
        refs.recent.append(li);
      }
    }
    refs.recent.hidden = refs.recent.childElementCount === 0;

    clear(refs.footer);
    const tools = Number(s.toolCount) || 0;
    const agents = Number(s.subagents) || 0;
    refs.footer.append(make('span', null, tools === 1 ? t('session.toolsOne') : t('session.toolsMany', { n: tools })));
    if (agents) refs.footer.append(make('span', null, agents === 1 ? t('session.agentsOne') : t('session.agentsMany', { n: agents })));
    refs.footer.append(make('span', null, relTime(s.updatedAt)));
  }

  function renderHistory() {
    const list = state.history.slice(0, HISTORY_LIMIT);
    const minute = Math.floor(Date.now() / 30000);
    const sig = lang + '|' + minute + '|' + JSON.stringify(list.map((h) => [h.id, h.endedAt, h.status, h.prompt]));
    dom.historyEmpty.hidden = list.length > 0;
    if (sig === historySig) return;
    historySig = sig;
    clear(dom.historyList);
    for (const h of list) {
      const li = make('li');
      li.append(make('span', 'dot ' + (h.status === 'error' ? 'dot--error' : 'dot--done')));
      const main = make('div', 'history__main');
      main.append(make('span', 'history__project', projectName(h)));
      const prompt = oneLine(h.prompt, 160);
      const promptNode = make('span', 'history__prompt', prompt || t('session.noPrompt'));
      if (h.lastMessage) promptNode.title = oneLine(h.lastMessage, 600);
      main.append(promptNode);
      const meta = make('div', 'history__meta');
      const tools = Number(h.toolCount) || 0;
      meta.append(make('div', null, relTime(h.endedAt || h.startedAt)));
      meta.append(make('div', null, tools === 1 ? t('history.toolsOne') : t('history.toolsMany', { n: tools })));
      li.append(main, meta);
      dom.historyList.append(li);
    }
  }

  // ---------- render: home ----------

  function renderHome() {
    const now = clockNow();
    setText(dom.homeClock, hhmm(now));
    setText(dom.homeDate, fullDate(now));
    renderHomeWeather(now);
    renderNowMini();
    renderVolumeCards();
    renderHomeNotifications();
    renderClaudeSummary();
  }

  function forecastDays(w, now) {
    const today = localDateStr(now);
    const daily = w.daily;
    const dated = daily.every((d) => /^\d{4}-\d{2}-\d{2}/.test(str(d.date)));
    const future = dated ? daily.filter((d) => str(d.date).slice(0, 10) > today) : daily.slice(1);
    const todayEntry = dated ? daily.find((d) => str(d.date).slice(0, 10) === today) : daily[0];
    return { today: todayEntry || null, next: future.slice(0, 3) };
  }

  function renderHomeWeather(now) {
    const w = state.weather;
    const ok = w.status === 'ok' && w.current;
    dom.homeWx.hidden = !ok;
    let note = null;
    let action = null;
    if (ok) {
      const c = w.current;
      const key = Weather.iconKey(c.icon, c.isDay, c.code);
      weatherIconInto(dom.homeWxIcon, key, 46);
      setText(dom.homeWxTemp, temp(c.temp));
      const place = w.location && w.location.name ? oneLine(w.location.name, 40) : '';
      setText(dom.homeWxCond, [t(Weather.conditionKey(c.code, key)), place].filter(Boolean).join(' · '));
      const days = forecastDays(w, now);
      const meta = [];
      if (c.feels != null && Number.isFinite(Number(c.feels))) meta.push(t('weather.feels', { t: temp(c.feels) }));
      if (days.today) meta.push('↑' + temp(days.today.max) + ' ↓' + temp(days.today.min));
      if (c.wind != null && Number.isFinite(Number(c.wind))) meta.push(t('weather.wind', { v: Math.round(num(c.wind)) }));
      if (c.humidity != null && Number.isFinite(Number(c.humidity))) meta.push(t('weather.humidity', { v: Math.round(num(c.humidity)) }));
      setText(dom.homeWxMeta, meta.join(' · '));
      dom.homeWxMeta.hidden = meta.length === 0;
      renderForecast(days.next);
      if (w.stale) {
        note = t('weather.stale', { time: relTime(w.updatedAt) });
        action = 'refresh';
      }
    } else {
      dom.homeWxMeta.hidden = true;
      renderForecast([]);
      if (w.status === 'no-location') {
        note = t('weather.noLocation');
        action = 'city';
      } else if (w.status === 'error') {
        note = t('weather.error');
        action = 'refresh';
      } else {
        note = t('weather.loading');
      }
    }
    dom.homeWxNote.hidden = !note;
    dom.homeWxNote.classList.toggle('is-warn', Boolean(w.stale && ok) || w.status === 'error');
    setText(dom.homeWxNoteText, note || '');
    dom.homeWxAction.hidden = !action;
    dom.homeWxAction.dataset.action = action || '';
    setText(dom.homeWxAction, action === 'city' ? t('weather.chooseCity') : action === 'refresh' ? t('weather.refresh') : '');
  }

  function renderForecast(days) {
    const sig = lang + JSON.stringify(days.map((d) => [d.date, d.icon, d.code, d.max, d.min]));
    if (dom.homeForecast.dataset.sig === sig) return;
    dom.homeForecast.dataset.sig = sig;
    clear(dom.homeForecast);
    dom.homeForecast.hidden = days.length === 0;
    for (const d of days) {
      const cell = make('div', 'forecast__day');
      const key = Weather.iconKey(d.icon, true, d.code);
      cell.append(make('span', 'forecast__name', shortDay(d.date)));
      const ic = make('span', 'forecast__icon');
      ic.append(Weather.create(key, 26));
      cell.append(ic);
      const range = make('span', 'forecast__temps');
      range.append(make('span', 'forecast__max', temp(d.max)), make('span', 'forecast__min', temp(d.min)));
      cell.append(range);
      cell.title = t(Weather.conditionKey(d.code, key));
      dom.homeForecast.append(cell);
    }
  }

  function renderNowMini() {
    const f = featured();
    dom.homeNow.hidden = !f;
    if (!f) return;
    setImage(dom.homeNowArt, artFor(f));
    setText(dom.homeNowTitle, oneLine(f.title, 120) || t('music.unknownTitle'));
    setText(dom.homeNowArtist, [oneLine(f.artist, 80), oneLine(f.app, 30)].filter(Boolean).join(' · '));
    const playing = f.status === 'playing';
    setIcon(dom.homeNowToggle, playing ? 'pause' : 'play', () => playIcon(playing));
    const label = playing ? t('music.pause') : t('music.play');
    dom.homeNowToggle.setAttribute('aria-label', label);
    dom.homeNowToggle.title = label;
    dom.homeNowToggle.disabled = f.canPlayPause === false;
    dom.homeNowNext.disabled = f.canNext === false;
  }

  function renderVolumeCards() {
    const v = volume();
    for (const card of document.querySelectorAll('[data-volume]')) {
      card.classList.toggle('is-off', !v.available);
      card.classList.toggle('is-muted', v.muted);
      const range = card.querySelector('[data-volume-range]');
      const mute = card.querySelector('[data-volume-mute]');
      const value = card.querySelector('[data-volume-value]');
      range.disabled = !v.available;
      if (!(volDragging && document.activeElement === range)) range.value = String(v.level);
      range.setAttribute('aria-valuetext', !v.available ? '—' : v.muted ? t('volume.muted') : t('volume.level', { n: v.level }));
      range.style.setProperty('--pct', (v.muted ? 0 : v.level) + '%');
      const sig = 'v' + (v.muted ? 'm' : v.level === 0 ? 0 : v.level < 34 ? 1 : v.level < 67 ? 2 : 3);
      setIcon(mute, sig, () => speakerIcon(v.level, v.muted));
      const label = v.muted ? t('volume.unmute') : t('volume.mute');
      mute.setAttribute('aria-label', label);
      mute.title = label;
      mute.disabled = !v.available;
      setText(value, !v.available ? '—' : v.muted ? t('volume.mutedShort') : String(v.level));
      card.title = v.available ? (v.device ? t('volume.device', { device: oneLine(v.device, 60) }) : '') : t('volume.unavailable');
    }
  }

  function notifEmptyText() {
    const n = state.notifications;
    if (state.settings.pcNotifications === false) return t('notif.offTitle');
    if (isDenied(n.access)) return t('notif.deniedTitle');
    if (notifUnavailable(n)) return t('notif.unavailable');
    return t('notif.empty');
  }

  // 'unknown' (or no access yet) means the helper is still starting: not a problem to report.
  // A helper that gave up, or an access value other than Allowed/Denied, is.
  function notifUnavailable(n) {
    if (state.settings.pcNotifications === false || isDenied(n.access)) return false;
    if (n.failed) return true;
    const access = str(n.access);
    if (!access || /^unknown$/i.test(access)) return false;
    if (/^allowed$/i.test(access)) return !n.available;
    return true;
  }

  // List rebuilds keep keyboard focus: remember the focused control by item id and role, and focus
  // the same control (or the one at the same position, if the item left) after the rebuild.
  function captureListFocus(list) {
    const el = document.activeElement;
    if (!el || el === document.body || !list.contains(el)) return null;
    const li = el.closest('li[data-id]');
    if (!li) return null;
    return { id: li.dataset.id, role: el.dataset.role || 'hit', index: Array.prototype.indexOf.call(list.children, li) };
  }

  function restoreListFocus(list, saved) {
    if (!saved || !list.children.length) return;
    const items = Array.from(list.children);
    const same = items.find((x) => x.dataset.id === saved.id);
    const li = same || items[Math.min(Math.max(0, saved.index), items.length - 1)];
    let role = saved.role;
    // A closed menu hands focus back to the '...' button that opened it.
    if (role === 'menu' && !(same && li.querySelector('[data-role="menu"]'))) role = 'more';
    const target = li.querySelector('[data-role="' + role + '"]') || li.querySelector('[data-role="hit"]');
    if (target) target.focus({ preventScroll: true });
  }

  // Relative times change every minute; they are updated in place instead of rebuilding the list.
  function refreshListTimes(list) {
    for (const el of list.querySelectorAll('.nitem__time[data-ts]')) setText(el, relTime(Number(el.dataset.ts)));
  }

  function timeNode(item) {
    const ts = toMs(item.time);
    const span = make('span', 'nitem__time', relTime(ts));
    span.dataset.ts = String(ts);
    return span;
  }

  function isDenied(access) {
    return /^(denied|unspecified)$/i.test(str(access));
  }

  function renderHomeNotifications() {
    const items = state.settings.pcNotifications === false ? [] : visibleNotifications().slice(0, HOME_NOTIFS);
    const sig = lang + '|' + JSON.stringify(items.map((n) => [n.id, n.title, n.body, n.app, n.time]));
    dom.homeNotifEmpty.hidden = items.length > 0;
    setText(dom.homeNotifEmpty, notifEmptyText());
    if (sig === homeNotifSig) {
      refreshListTimes(dom.homeNotifList);
      return;
    }
    homeNotifSig = sig;
    const focus = captureListFocus(dom.homeNotifList);
    clear(dom.homeNotifList);
    for (const item of items) {
      const li = make('li', 'nitem nitem--compact');
      li.dataset.id = str(item.id);
      const button = make('button', 'nitem__hit');
      button.type = 'button';
      button.dataset.role = 'hit';
      const text = notifTitle(item);
      button.append(appIconNode(item, 'nitem__icon'));
      const main = make('span', 'nitem__main');
      const head = make('span', 'nitem__head');
      head.append(make('span', 'nitem__app', oneLine(item.app || appLabel(item.appId), 40)), timeNode(item));
      main.append(head, make('span', 'nitem__title', text.title));
      button.append(main);
      button.addEventListener('click', () => openNotification(item.id));
      li.append(button);
      dom.homeNotifList.append(li);
    }
    restoreListFocus(dom.homeNotifList, focus);
  }

  function renderClaudeSummary() {
    const working = state.sessions.filter((s) => s.status === 'working').length;
    const waiting = state.pending.length || state.sessions.filter((s) => s.status === 'waiting').length;
    const total = state.sessions.length;
    let text;
    let dot = 'dot';
    if (waiting) {
      text = waiting === 1 ? t('header.pendingOne') : t('header.pendingMany', { n: waiting });
      dot += ' dot--waiting';
    } else if (working) {
      text = working === 1 ? t('home.claudeWorkingOne') : t('home.claudeWorkingMany', { n: working });
      dot += ' dot--working';
    } else if (total) {
      text = total === 1 ? t('home.claudeOpenOne') : t('home.claudeOpenMany', { n: total });
      dot += ' dot--done';
    } else {
      text = state.connection.installed ? t('home.claudeNone') : t('home.claudeNotConnected');
    }
    dom.homeClaudeDot.className = dot;
    setText(dom.homeClaudeText, text);
  }

  // ---------- render: music ----------

  function renderMusic() {
    const f = featured();
    dom.npCard.hidden = !f;
    dom.npEmpty.hidden = Boolean(f);
    if (f) {
      setImage(dom.npArt, artFor(f));
      setText(dom.npSource, oneLine(f.app || t('music.player'), 30));
      setText(dom.npTitle, oneLine(f.title, 160) || t('music.unknownTitle'));
      setText(dom.npArtist, [oneLine(f.artist, 100), oneLine(f.album, 80)].filter(Boolean).join(' — '));
      const dur = num(f.duration);
      const pos = mediaPosition(f);
      const seekable = f.canSeek === true && dur > 0;
      dom.npSeek.disabled = !seekable;
      dom.npSeek.max = String(Math.max(1, Math.round(dur)));
      if (!seekDragging) dom.npSeek.value = String(Math.round(pos));
      const shown = seekDragging ? num(dom.npSeek.value) : pos;
      dom.npSeek.style.setProperty('--pct', (dur > 0 ? clamp((shown / dur) * 100, 0, 100) : 0).toFixed(2) + '%');
      setText(dom.npPos, dur > 0 ? duration(shown) : '');
      setText(dom.npDur, dur > 0 ? duration(dur) : '');
      if (dur > 0) dom.npSeek.setAttribute('aria-valuetext', duration(shown) + ' / ' + duration(dur));
      else dom.npSeek.removeAttribute('aria-valuetext');
      dom.npCard.classList.toggle('is-live', !(dur > 0));
      const playing = f.status === 'playing';
      dom.npCard.classList.toggle('is-playing', playing);
      setIcon(dom.npToggle, playing ? 'pause' : 'play', () => playIcon(playing));
      const label = playing ? t('music.pause') : t('music.play');
      dom.npToggle.setAttribute('aria-label', label);
      dom.npToggle.title = label;
      dom.npToggle.disabled = f.canPlayPause === false;
      dom.npPrev.disabled = f.canPrev === false;
      dom.npNext.disabled = f.canNext === false;
    }
    renderVolumeCards();
    renderSearch();
    renderServices();
  }

  function currentSource() {
    if (searchSource) return searchSource;
    if (state.ytmusic.status === 'connected') return 'ytm';
    if (state.spotify.connected) return 'spotify';
    return 'ytm';
  }

  function renderSearch() {
    const source = currentSource();
    for (const b of dom.srcSeg.querySelectorAll('button[data-source]')) {
      const on = b.dataset.source === source;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    dom.searchGo.disabled = searchBusy;
    let message = searchMessage;
    if (!message && !searchResults.length) {
      const blocked = sourceBlocker(source);
      if (blocked) message = { key: blocked, warn: false };
    }
    dom.searchStatus.hidden = !message;
    dom.searchStatus.classList.toggle('is-warn', Boolean(message && message.warn));
    setText(dom.searchStatus, message ? t(message.key, message.params) : '');
    const sig = lang + '|' + source + '|' + JSON.stringify(searchResults.map((r) => [r.key, r.title]));
    if (dom.searchResults.dataset.sig === sig) {
      applyPlayBusy();
      return;
    }
    dom.searchResults.dataset.sig = sig;
    clear(dom.searchResults);
    for (const r of searchResults) {
      const li = make('li');
      const button = make('button', 'result');
      button.type = 'button';
      const thumb = make('span', 'result__thumb');
      if (validImage(r.thumbnail)) {
        const img = make('img');
        img.alt = '';
        img.src = r.thumbnail;
        thumb.append(img);
      } else {
        thumb.append(svgIcon(['M6 11.5V4l6-1.5V10', 'M3 11.6a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0', 'M9 10.1a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0']));
      }
      const main = make('span', 'result__main');
      main.append(make('span', 'result__title', r.title), make('span', 'result__artist', r.artist));
      button.append(thumb, main, make('span', 'result__dur', r.duration));
      const playGlyph = make('span', 'result__play');
      playGlyph.append(playIcon(false));
      button.append(playGlyph);
      button.title = t('music.playResult', { title: r.title });
      button.dataset.key = r.key;
      button.addEventListener('click', (e) => {
        if (e.detail > 1) return; // the second click of a double-click must not play it again
        playResult(r);
      });
      li.append(button);
      dom.searchResults.append(li);
    }
    applyPlayBusy();
  }

  // While a play request runs, every result reads as busy (aria-disabled keeps keyboard focus).
  function applyPlayBusy() {
    for (const b of dom.searchResults.querySelectorAll('button.result')) {
      b.classList.toggle('is-busy', playBusyKey !== null && b.dataset.key === playBusyKey);
      if (playBusyKey !== null) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    }
  }

  // Why search cannot run for a source yet (i18n key), or null.
  function sourceBlocker(source) {
    if (source === 'ytm') {
      const s = state.ytmusic.status;
      if (s === 'connected') return null;
      return 'music.searchNeedsYtm';
    }
    if (!state.spotify.configured) return 'music.searchNeedsSpotifySetup';
    if (!state.spotify.connected) return 'music.searchNeedsSpotify';
    return null;
  }

  function resultDuration(v) {
    if (typeof v === 'string') return oneLine(v, 9);
    const n = num(v);
    if (!(n > 0)) return '';
    return duration(n >= 36000 ? n / 1000 : n);
  }

  function normalizeResults(list, source) {
    return arr(list).filter(isObj).slice(0, 10).map((r, i) => {
      const artists = Array.isArray(r.artists) ? r.artists.map((a) => (isObj(a) ? a.name : a)).filter(Boolean).join(', ') : '';
      return {
        key: source + ':' + str(r.videoId || r.uri || r.id || i),
        source,
        videoId: r.videoId ? str(r.videoId) : null,
        uri: r.uri ? str(r.uri) : null,
        title: oneLine(r.title || r.name, 120) || t('music.unknownTitle'),
        artist: oneLine(r.artist || artists, 80),
        duration: resultDuration(r.duration != null ? r.duration : r.durationMs),
        thumbnail: r.thumbnail || r.image || null
      };
    }).filter((r) => (source === 'ytm' ? r.videoId : r.uri));
  }

  const ERROR_KEYS = {
    'not-running': 'music.err.notRunning',
    unauthorized: 'music.err.unauthorized',
    'api-disabled': 'music.err.apiDisabled',
    'premium-required': 'music.err.premium',
    'no-device': 'music.err.noDevice',
    'not-configured': 'music.err.notConfigured',
    'not-connected': 'music.err.notConnected',
    'no-client-id': 'music.err.notConfigured',
    'auth-expired': 'music.err.authExpired',
    denied: 'music.err.denied',
    forbidden: 'music.err.forbidden',
    'rate-limited': 'music.err.rateLimited',
    network: 'music.err.network',
    'no-server': 'music.err.unavailable',
    unavailable: 'music.err.unavailable',
    failed: 'music.err.failed'
  };

  function errorKey(err) {
    return ERROR_KEYS[str(err)] || 'music.err.failed';
  }

  function runSearch() {
    const q = dom.searchInput.value.trim();
    if (!q || searchBusy) return;
    const source = currentSource();
    const token = ++searchToken;
    searchBusy = true;
    searchMessage = { key: 'music.searching' };
    renderSearch();
    call(source === 'ytm' ? 'ytmSearch' : 'spotifySearch', q)
      .then((res) => {
        if (token !== searchToken) return;
        if (isObj(res) && res.error) {
          searchResults = [];
          searchMessage = { key: errorKey(res.error), warn: true };
          return;
        }
        const list = Array.isArray(res) ? res : isObj(res) ? res.results || res.items || res.tracks : [];
        searchResults = normalizeResults(list, source);
        searchMessage = searchResults.length ? null : { key: 'music.noResults', params: { q: oneLine(q, 40) } };
      })
      .catch(() => {
        if (token !== searchToken) return;
        searchResults = [];
        searchMessage = { key: 'music.err.failed', warn: true };
      })
      .then(() => {
        if (token !== searchToken) return;
        searchBusy = false;
        if (expanded) renderSearch();
      });
  }

  function playResult(r) {
    if (playBusyKey !== null) return;
    playBusyKey = r.key;
    searchMessage = { key: 'music.starting', params: { title: r.title } };
    renderSearch();
    const p = r.source === 'ytm' ? call('ytmPlay', r.videoId) : call('spotifyPlay', r.uri);
    p.then((res) => {
      searchMessage = isObj(res) && res.error
        ? { key: errorKey(res.error), warn: true }
        : { key: 'music.started', params: { title: r.title } };
    })
      .catch(() => {
        searchMessage = { key: 'music.err.failed', warn: true };
      })
      .then(() => {
        playBusyKey = null;
        if (expanded) renderSearch();
      });
  }

  const YTM_TEXT = {
    connected: 'music.ytmConnected',
    'not-running': 'music.ytmNotRunning',
    unauthorized: 'music.ytmUnauthorized',
    'api-disabled': 'music.ytmApiDisabled',
    unknown: 'music.ytmUnknown'
  };

  function connClass(node, kind) {
    node.classList.remove('is-ok', 'is-warn', 'is-off');
    node.classList.add(kind);
  }

  function ytmView() {
    const s = state.ytmusic.status;
    return {
      text: t(YTM_TEXT[s] || YTM_TEXT.unknown),
      kind: s === 'connected' ? 'is-ok' : s === 'unauthorized' || s === 'api-disabled' ? 'is-warn' : 'is-off',
      connected: s === 'connected'
    };
  }

  function spotifyView() {
    const sp = state.spotify;
    if (!sp.configured) return { text: t('music.spNotSetUp'), kind: 'is-off', button: t('music.spSetUp'), action: 'setup' };
    if (sp.connected) {
      return {
        text: sp.user ? t('music.spConnectedAs', { user: oneLine(sp.user, 40) }) : t('music.spConnected'),
        kind: 'is-ok',
        button: t('music.disconnect'),
        action: 'disconnect'
      };
    }
    return { text: t('music.spNotConnected'), kind: sp.error ? 'is-warn' : 'is-off', button: t('music.connect'), action: 'connect' };
  }

  function spotifyErrorText() {
    const err = state.spotify.error;
    if (!err) return '';
    return ERROR_KEYS[err] ? t(ERROR_KEYS[err]) : t('music.spError', { error: oneLine(err, 120) });
  }

  function renderServices() {
    const y = ytmView();
    connClass(dom.ytmDot.parentNode, y.kind);
    dom.ytmDot.className = 'conn__dot';
    setText(dom.ytmStatus, y.text);
    dom.ytmConnect.hidden = y.connected;
    setText(dom.ytmGuide, y.connected ? t('music.ytmReady') : t('music.ytmGuide'));

    const sp = spotifyView();
    connClass(dom.spDot.parentNode, sp.kind);
    setText(dom.spStatus, sp.text);
    setText(dom.spConnect, sp.button);
    dom.spConnect.dataset.action = sp.action;
    dom.spConnect.classList.toggle('btn--primary', sp.action === 'connect');
    const steps = state.spotify.configured
      ? (state.spotify.connected ? ['music.spReady'] : ['music.spConnectHint'])
      : ['music.spStep1', 'music.spStep2', 'music.spStep3'];
    const sig = lang + steps.join() + hookPort();
    if (dom.spGuide.dataset.sig !== sig) {
      dom.spGuide.dataset.sig = sig;
      clear(dom.spGuide);
      dom.spGuide.classList.toggle('is-plain', steps.length === 1);
      for (const key of steps) {
        const li = make('li');
        if (key === 'music.spStep2') {
          li.append(document.createTextNode(t('music.spStep2')));
          li.append(make('code', 'inline-code', redirectUri()));
        } else li.textContent = t(key);
        dom.spGuide.append(li);
      }
    }
    const err = spotifyErrorText();
    dom.spError.hidden = !err;
    setText(dom.spError, err);
  }

  function redirectUri() {
    return 'http://127.0.0.1:' + hookPort() + '/spotify-callback';
  }

  function spotifyAction(action) {
    if (action === 'setup') {
      openSettingsAt(dom.spIdForm);
      return;
    }
    const p = action === 'disconnect' ? call('spotifyDisconnect') : call('spotifyConnect');
    p.then((res) => {
      if (isObj(res) && res.error) {
        state.spotify = Object.assign({}, state.spotify, { error: str(res.error) });
        render();
      }
    }).catch(() => {});
  }

  function ytmConnect() {
    call('ytmConnect').then((res) => {
      if (isObj(res) && res.status && YTM_STATUSES.includes(res.status)) state.ytmusic = { status: res.status };
      else if (isObj(res) && res.error && YTM_STATUSES.includes(res.error)) state.ytmusic = { status: res.error };
      render();
    }).catch(() => {});
  }

  // ---------- render: notifications tab ----------

  function renderNotifications() {
    const n = state.notifications;
    const off = state.settings.pcNotifications === false;
    const denied = !off && isDenied(n.access);
    const unavailable = notifUnavailable(n);
    dom.notifOff.hidden = !off;
    dom.notifDenied.hidden = !denied;
    dom.notifUnavailable.hidden = !unavailable;
    const items = off ? [] : visibleNotifications();
    dom.btnClearAll.disabled = items.length === 0;
    dom.notifEmpty.hidden = items.length > 0 || off || denied || unavailable;
    markReadIfVisible();

    const sig = lang + '|' + (openMenu ? openMenu.id : '') + '|' + state.settings.mutedApps.join(',') +
      JSON.stringify(items.map((x) => [x.id, x.title, x.body, x.app, x.appId, x.time]));
    if (sig === notifSig) {
      refreshListTimes(dom.notifList);
      return;
    }
    notifSig = sig;
    const focus = captureListFocus(dom.notifList);
    clear(dom.notifList);
    for (const item of items) dom.notifList.append(buildNotifItem(item));
    restoreListFocus(dom.notifList, focus);
  }

  function buildNotifItem(item) {
    const id = str(item.id);
    const li = make('li', 'nitem');
    li.dataset.id = id;
    const hit = make('button', 'nitem__hit');
    hit.type = 'button';
    hit.dataset.role = 'hit';
    hit.title = t('notif.open');
    const text = notifTitle(item);
    hit.append(appIconNode(item, 'nitem__icon'));
    const main = make('span', 'nitem__main');
    const head = make('span', 'nitem__head');
    head.append(make('span', 'nitem__app', oneLine(item.app || appLabel(item.appId), 40)), timeNode(item));
    main.append(head, make('span', 'nitem__title', text.title));
    if (text.body) main.append(make('span', 'nitem__body', text.body));
    hit.append(main);
    hit.addEventListener('click', () => openNotification(item.id));

    const tools = make('span', 'nitem__tools');
    const more = make('button', 'icon-btn icon-btn--xs');
    more.type = 'button';
    more.dataset.role = 'more';
    more.setAttribute('aria-expanded', String(Boolean(openMenu && openMenu.id === id)));
    more.setAttribute('aria-label', t('notif.appMenu', { app: oneLine(item.app || appLabel(item.appId), 40) }));
    more.title = t('notif.more');
    more.setAttribute('aria-haspopup', 'menu');
    more.append(svgIcon(['M4 8h.01M8 8h.01M12 8h.01'], 'dots'));
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openMenu && openMenu.id === id) closeMenu();
      else showMenu(id);
    });
    const dismiss = make('button', 'icon-btn icon-btn--xs');
    dismiss.type = 'button';
    dismiss.dataset.role = 'dismiss';
    dismiss.setAttribute('aria-label', t('notif.dismiss'));
    dismiss.title = t('notif.dismiss');
    dismiss.append(svgIcon(['M4.5 4.5l7 7M11.5 4.5l-7 7']));
    dismiss.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissNotification(item.id);
    });
    tools.append(more, dismiss);
    li.append(hit, tools);
    if (openMenu && openMenu.id === id) {
      openMenu.node = buildMenu(item);
      li.append(openMenu.node);
    }
    return li;
  }

  function buildMenu(item) {
    const menu = make('div', 'menu');
    menu.setAttribute('role', 'menu');
    const muted = isMuted(item.appId);
    const app = oneLine(item.app || appLabel(item.appId), 40);
    const b = make('button', 'menu__item', muted ? t('notif.unmuteApp', { app }) : t('notif.muteApp', { app }));
    b.type = 'button';
    b.dataset.role = 'menu';
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMute(item.appId);
    });
    menu.append(b);
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    return menu;
  }

  function showMenu(id) {
    openMenu = { id, node: null };
    notifSig = '';
    renderNotifications();
    if (openMenu && openMenu.node) openMenu.node.querySelector('button').focus({ preventScroll: true });
  }

  function closeMenu() {
    if (!openMenu) return false;
    openMenu = null;
    notifSig = '';
    if (expanded && panelView === 'notifications') renderNotifications();
    return true;
  }

  // ---------- render: settings ----------

  function renderSwitches() {
    const s = state.settings;
    for (const sw of document.querySelectorAll('.switch[data-setting]')) {
      sw.setAttribute('aria-checked', String(!!s[sw.dataset.setting]));
    }
  }

  function renderSettings() {
    const s = state.settings;
    const current = s.language === 'en' || s.language === 'tr' ? s.language : 'auto';
    for (const b of dom.langSeg.querySelectorAll('button')) {
      const checked = b.dataset.lang === current;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1; // roving tabindex: one Tab stop, arrow keys move the choice
    }
    renderSwitches();

    const c = state.connection;
    dom.connStatus.classList.remove('is-ok', 'is-warn', 'is-off');
    let text;
    if (connBusy) {
      text = t('settings.busy');
      dom.connStatus.classList.add('is-warn');
    } else if (c.installed && c.upToDate === false) {
      text = t('settings.outdated');
      dom.connStatus.classList.add('is-warn');
    } else if (c.installed) {
      text = t('settings.connected', { port: c.port == null ? '—' : c.port });
      dom.connStatus.classList.add('is-ok');
    } else {
      text = t('settings.disconnected');
      dom.connStatus.classList.add('is-off');
    }
    setText(dom.connText, text);
    dom.connError.hidden = !c.error;
    setText(dom.connError, c.error ? t('settings.error', { error: oneLine(c.error, 200) }) : '');
    setText(dom.btnConn, c.installed ? t('settings.disconnect') : t('settings.connect'));
    dom.btnConn.classList.toggle('btn--primary', !c.installed);
    dom.btnConn.disabled = connBusy;
    dom.btnConnUpdate.hidden = !(c.installed && c.upToDate === false);
    dom.btnConnUpdate.disabled = connBusy;

    const key = shortcutLabel(s.shortcut);
    setText(dom.shortcutKey, key);
    dom.shortcutKey.hidden = !key;
    const shortcutError = key ? state.shortcutError : null;
    let hintKey = 'settings.shortcutHint';
    if (shortcutError === 'taken') hintKey = 'settings.shortcutTaken';
    else if (shortcutError === 'invalid') hintKey = 'settings.shortcutInvalid';
    setText(dom.shortcutHint, t(hintKey, { key: key || '—' }));
    dom.shortcutKey.classList.toggle('is-warn', Boolean(shortcutError));
    dom.shortcutHint.classList.toggle('is-warn', Boolean(shortcutError));

    renderCitySettings();
    renderMutedApps();
    renderMusicSettings();
  }

  function placeLabel(p) {
    return [oneLine(p.name, 50), oneLine(p.admin1, 40), oneLine(p.country, 40)].filter(Boolean).join(', ');
  }

  function renderCitySettings() {
    const s = state.settings;
    const city = isObj(s.weatherCity) ? s.weatherCity : null;
    let current;
    if (city) current = t('settings.cityChosen', { city: placeLabel(city) });
    else if (s.weatherAutoLocation !== false) {
      const loc = state.weather.location;
      current = loc && loc.name ? t('settings.cityAutoFound', { city: placeLabel(loc) }) : t('settings.cityAuto');
    } else current = t('settings.cityNone');
    setText(dom.cityCurrent, current);
    dom.cityClear.hidden = !city;
    dom.cityStatus.hidden = !cityMessage;
    dom.cityStatus.classList.toggle('is-warn', Boolean(cityMessage && cityMessage.warn));
    setText(dom.cityStatus, cityMessage ? t(cityMessage.key, cityMessage.params) : '');
    const sig = lang + JSON.stringify(cityResults.map((p) => [p.name, p.latitude, p.longitude]));
    if (dom.cityResults.dataset.sig === sig) return;
    dom.cityResults.dataset.sig = sig;
    clear(dom.cityResults);
    for (const p of cityResults) {
      const li = make('li');
      const b = make('button', 'place');
      b.type = 'button';
      b.append(svgIcon(['M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 9.8 8 14 8 14z', 'M8 5.2a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8z'], 'place__icon'));
      b.append(make('span', 'place__name', oneLine(p.name, 50)));
      b.append(make('span', 'place__where', [oneLine(p.admin1, 40), oneLine(p.country, 40)].filter(Boolean).join(', ')));
      b.addEventListener('click', () => chooseCity(p));
      li.append(b);
      dom.cityResults.append(li);
    }
  }

  function runCitySearch() {
    const q = dom.cityInput.value.trim();
    if (q.length < 2) return;
    const token = ++cityToken;
    cityMessage = { key: 'settings.citySearching' };
    renderCitySettings();
    call('weatherSearch', q)
      .then((res) => {
        if (token !== cityToken) return;
        if (isObj(res) && res.error) {
          cityResults = [];
          cityMessage = { key: 'settings.cityError', warn: true };
          return;
        }
        const list = Array.isArray(res) ? res : isObj(res) ? res.results || res.places : [];
        cityResults = arr(list).filter((p) => isObj(p) && p.name && Number.isFinite(Number(p.latitude)) && Number.isFinite(Number(p.longitude))).slice(0, 5);
        cityMessage = cityResults.length ? null : { key: 'settings.cityNoResults', params: { q: oneLine(q, 40) } };
      })
      .catch(() => {
        if (token !== cityToken) return;
        cityResults = [];
        cityMessage = { key: 'settings.cityError', warn: true };
      })
      .then(() => {
        if (token === cityToken && expanded) renderCitySettings();
      });
  }

  function chooseCity(p) {
    const city = { name: str(p.name), country: str(p.country), latitude: Number(p.latitude), longitude: Number(p.longitude) };
    cityResults = [];
    cityMessage = null;
    dom.cityInput.value = '';
    changeSetting({ weatherCity: city });
    call('weatherRefresh').catch(() => {});
  }

  function renderMutedApps() {
    const list = state.settings.mutedApps;
    dom.mutedRow.hidden = list.length === 0;
    const sig = lang + list.join('|');
    if (dom.mutedList.dataset.sig === sig) return;
    dom.mutedList.dataset.sig = sig;
    clear(dom.mutedList);
    for (const appId of list) {
      const chip = make('button', 'chip chip--removable');
      chip.type = 'button';
      const label = appLabel(appId);
      chip.append(make('span', null, label), svgIcon(['M5 5l6 6M11 5l-6 6'], 'chip__x'));
      chip.setAttribute('aria-label', t('notif.unmuteApp', { app: label }));
      chip.title = t('notif.unmuteApp', { app: label });
      chip.addEventListener('click', () => toggleMute(appId));
      dom.mutedList.append(chip);
    }
  }

  const SPOTIFY_ID_RE = /^[0-9a-f]{32}$/i;

  function renderMusicSettings() {
    const y = ytmView();
    connClass(dom.setYtmStatus, y.kind);
    setText(dom.setYtmText, y.text);
    dom.setYtmConnect.hidden = y.connected;

    const sp = spotifyView();
    connClass(dom.setSpStatus, sp.kind);
    setText(dom.setSpText, sp.text);
    dom.setSpConnect.hidden = !state.spotify.configured;
    setText(dom.setSpConnect, sp.button);
    dom.setSpConnect.dataset.action = sp.action;
    dom.setSpConnect.classList.toggle('btn--primary', sp.action === 'connect');
    if (document.activeElement !== dom.spIdInput) {
      const saved = str(state.settings.spotifyClientId);
      if (dom.spIdInput.value !== saved) dom.spIdInput.value = saved;
    }
    let hint;
    if (spIdMessage) hint = t(spIdMessage.key, spIdMessage.params);
    else hint = t('settings.spotifyClientIdHint', { uri: redirectUri() });
    setText(dom.spIdHint, hint);
    dom.spIdHint.classList.toggle('is-warn', Boolean(spIdMessage && spIdMessage.warn));
  }

  function saveSpotifyId() {
    const value = dom.spIdInput.value.trim();
    if (value && !SPOTIFY_ID_RE.test(value)) {
      spIdMessage = { key: 'settings.spotifyClientIdInvalid', warn: true };
      renderMusicSettings();
      return;
    }
    spIdMessage = { key: value ? 'settings.spotifyClientIdSaved' : 'settings.spotifyClientIdCleared' };
    dom.spIdInput.blur();
    changeSetting({ spotifyClientId: value });
  }

  function changeSetting(partial) {
    state.settings = Object.assign({}, state.settings, partial);
    render();
    Promise.resolve()
      .then(() => api.setSettings(partial))
      .then((next) => {
        if (next && typeof next === 'object' && !next.error) {
          state.settings = Object.assign({}, state.settings, next);
          render();
        }
      })
      .catch(() => {});
  }

  function runConnection(action) {
    if (connBusy) return;
    connBusy = true;
    render();
    Promise.resolve()
      .then(() => (action === 'disconnect' ? api.disconnect() : api.connect()))
      .then((result) => {
        if (result && typeof result === 'object') {
          state.connection = Object.assign({}, state.connection, result.error ? { error: result.error } : result);
        }
      })
      .catch((err) => {
        state.connection = Object.assign({}, state.connection, { error: String((err && err.message) || err) });
      })
      .then(() => {
        connBusy = false;
        render();
      });
  }

  // ---------- views ----------

  function normalizeView(view) {
    if (view === 'settings') return 'settings';
    if (view === 'main' || view === 'expanded') return 'claude';
    return TABS.includes(view) ? view : null;
  }

  // The panel opens on whatever the pill was showing.
  function contextTab() {
    if (pillMode === 'claude') return 'claude';
    if (pillMode === 'music') return 'music';
    if (pillMode === 'peek') return 'notifications';
    return lastTab;
  }

  function setExpanded(next, opts) {
    const options = opts || {};
    const value = !!next;
    if (value === expanded) {
      // An explicit open of an already open island hands it over to the user.
      if (value && !options.auto) autoExpanded = false;
      if (value && options.view) showView(options.view);
      return;
    }
    expanded = value;
    autoExpanded = value && options.auto === true;
    const focusInside = dom.panel.contains(document.activeElement);
    dom.pill.tabIndex = value ? -1 : 0;
    if (value) {
      dropPeeks();
      osdUntil = 0;
      panelArmedAt = performance.now() + ARM_MS;
      panelView = normalizeView(options.view) || contextTab();
      if (panelView !== 'settings') lastTab = panelView;
      dom.island.classList.add('is-expanded');
      dom.panel.setAttribute('aria-hidden', 'false');
      dom.pill.setAttribute('aria-expanded', 'true');
      const view = VIEWS[panelView];
      if (view) view.scrollTop = 0;
      render();
      // A hidden view ignores the scrollTop write above and restores its old offset when it shows
      // again, so reset once more after the view attributes make it visible.
      syncViewAttr();
      if (view) view.scrollTop = 0;
      startTick();
      // Keyboard users land in the panel, not on the hidden pill (and never directly on Allow).
      if (!autoExpanded) dom.panel.focus({ preventScroll: true });
    } else {
      closeMenu();
      dom.island.classList.remove('is-expanded');
      dom.panel.setAttribute('aria-hidden', 'true');
      dom.pill.setAttribute('aria-expanded', 'false');
      stopTick();
      if (focusInside) dom.pill.focus({ preventScroll: true });
      // Leave settings once the collapse animation is over.
      setTimeout(() => {
        if (!expanded && panelView === 'settings') {
          panelView = lastTab;
          renderHeader(dom.island.dataset.tone);
        }
      }, 300);
      render();
    }
    syncViewAttr();
    if (options.notify !== false) api.setExpanded(expanded);
    recheckHover();
  }

  function syncViewAttr() {
    dom.island.dataset.view = expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
    dom.island.dataset.tab = panelView;
  }

  function showView(view) {
    const next = normalizeView(view) || lastTab;
    if (next !== panelView) {
      closeMenu();
      panelView = next;
      if (next !== 'settings') lastTab = next;
      const node = VIEWS[next];
      node.classList.remove('is-entering');
      void node.offsetWidth; // restart the enter animation
      node.classList.add('is-entering');
    }
    syncViewAttr();
    renderHeader(primary() ? primary().tone : 'idle');
    renderTabs();
    if (expanded) renderPanel();
  }

  function openTab(tab) {
    if (expanded) showView(tab);
    else setExpanded(true, { view: tab });
  }

  function openSettingsAt(node) {
    autoExpanded = false;
    if (expanded) showView('settings');
    else setExpanded(true, { view: 'settings' });
    requestAnimationFrame(() => {
      const top = node.getBoundingClientRect().top - dom.viewSettings.getBoundingClientRect().top + dom.viewSettings.scrollTop;
      dom.viewSettings.scrollTop = Math.max(0, top - 40);
    });
  }

  function toggle() {
    setExpanded(!expanded);
  }

  function startTick() {
    stopTick();
    tickTimer = setInterval(() => {
      if (!expanded) return;
      if (panelView === 'settings') renderSettings();
      else renderPanel();
    }, 1000);
  }

  function stopTick() {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  // ---------- interactivity (click-through) ----------

  function syncInteractive() {
    const want = (hover.pill && !expanded) || (hover.panel && expanded);
    if (want === interactive) return;
    interactive = want;
    api.setInteractive(want);
  }

  function recheckHover() {
    clearTimeout(hoverTimer);
    syncInteractive();
    hoverTimer = setTimeout(() => {
      hover.pill = dom.pill.matches(':hover');
      hover.panel = dom.panel.matches(':hover');
      syncInteractive();
    }, 300);
  }

  function bindPointer(node, key) {
    node.addEventListener('pointerenter', () => {
      hover[key] = true;
      syncInteractive();
    });
    node.addEventListener('pointerleave', () => {
      hover[key] = false;
      syncInteractive();
    });
  }

  // ---------- events ----------

  function bindRange(range, onInput, onCommit, setDragging) {
    range.addEventListener('pointerdown', () => setDragging(true));
    range.addEventListener('input', () => onInput(Number(range.value)));
    range.addEventListener('change', () => {
      onCommit(Number(range.value));
      setDragging(false);
    });
    range.addEventListener('pointerup', () => setDragging(false));
    range.addEventListener('blur', () => setDragging(false));
  }

  function bindEvents() {
    bindPointer(dom.pill, 'pill');
    bindPointer(dom.panel, 'panel');

    // Real use of the panel keeps it open. Answering a request does not: an island that opened
    // itself for that request closes again once nothing is pending.
    const claim = (e) => {
      if (e && e.target && e.target.closest && e.target.closest('.btn--allow, .btn--deny')) return;
      autoExpanded = false;
    };
    dom.panel.addEventListener('pointerdown', claim, true);
    dom.panel.addEventListener('wheel', claim, { capture: true, passive: true });
    dom.panel.addEventListener('keydown', claim, true);

    dom.pill.addEventListener('dblclick', (e) => {
      e.preventDefault();
      clearTimeout(artClickTimer);
      artClickTimer = null;
      // The click that opened Notifications from a peek is part of this double-click.
      if (Date.now() - peekOpenedAt < 600) return;
      toggle();
    });
    dom.pill.addEventListener('click', (e) => {
      if (pillMode === 'peek' && e.detail <= 1) {
        peekOpenedAt = Date.now();
        openTab('notifications');
        return;
      }
      if (e.detail > 1) {
        // Second click of a double-click: the dblclick handler expands; nothing is toggled.
        clearTimeout(artClickTimer);
        artClickTimer = null;
        return;
      }
      const f = featured();
      if (pillMode === 'music' && f && f.canPlayPause !== false && e.target.closest('#pillArtBtn')) {
        clearTimeout(artClickTimer);
        artClickTimer = setTimeout(() => {
          artClickTimer = null;
          if (pillMode === 'music') mediaCommand('toggle');
        }, ART_CLICK_DELAY_MS);
      }
    });
    dom.pill.addEventListener('wheel', onWheel, { passive: false });
    dom.pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    dom.panelHeader.addEventListener('dblclick', (e) => {
      if (Date.now() - peekOpenedAt < 600) return;
      if (!e.target.closest('button')) setExpanded(false);
    });
    dom.pill.addEventListener('animationend', () => dom.pill.classList.remove('is-bump'));

    dom.btnSettings.addEventListener('click', () => showView('settings'));
    dom.btnBack.addEventListener('click', () => showView(lastTab));
    dom.btnCollapse.addEventListener('click', () => setExpanded(false));

    // Tabs: click or arrow keys (roving tabindex).
    dom.tabBar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) showView(b.dataset.tab);
    });
    dom.tabBar.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const at = Math.max(0, TABS.indexOf(panelView));
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (at + step + TABS.length) % TABS.length;
      showView(TABS[next]);
      const b = dom.tabBar.querySelector('[data-tab="' + TABS[next] + '"]');
      if (b) b.focus();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !expanded) return;
      e.preventDefault();
      if (closeMenu()) return;
      const el = document.activeElement;
      if (el && el.tagName === 'INPUT' && el.type !== 'range' && el.value) {
        el.value = '';
        return;
      }
      setExpanded(false);
    });
    document.addEventListener('pointerdown', () => Sound.unlock(), { once: true });
    document.addEventListener('pointerdown', (e) => {
      if (openMenu && !e.target.closest('.menu')) {
        if (!e.target.closest('.nitem__tools')) closeMenu();
      }
    });

    dom.langSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-lang]');
      if (!b) return;
      changeSetting({ language: b.dataset.lang === 'auto' ? null : b.dataset.lang });
    });
    dom.langSeg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const buttons = [...dom.langSeg.querySelectorAll('button[data-lang]')];
      const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const next = buttons[(current + step + buttons.length) % buttons.length];
      changeSetting({ language: next.dataset.lang === 'auto' ? null : next.dataset.lang });
      next.focus();
    });
    for (const sw of document.querySelectorAll('.switch[data-setting]')) {
      sw.addEventListener('click', () => {
        const key = sw.dataset.setting;
        changeSetting({ [key]: !state.settings[key] });
      });
    }
    dom.btnConn.addEventListener('click', () => runConnection(state.connection.installed ? 'disconnect' : 'connect'));
    dom.btnConnUpdate.addEventListener('click', () => runConnection('connect'));
    dom.emptyConnect.addEventListener('click', () => runConnection('connect'));

    // Home
    dom.homeWxAction.addEventListener('click', () => {
      if (dom.homeWxAction.dataset.action === 'city') openSettingsAt(dom.setWeather);
      else call('weatherRefresh').catch(() => {});
    });
    dom.homeNowOpen.addEventListener('click', () => showView('music'));
    dom.homeNowToggle.addEventListener('click', () => mediaCommand('toggle'));
    dom.homeNowNext.addEventListener('click', () => mediaCommand('next'));
    dom.homeNotifAll.addEventListener('click', () => showView('notifications'));
    dom.homeClaude.addEventListener('click', () => showView('claude'));

    // Music
    dom.npPrev.addEventListener('click', () => mediaCommand('prev'));
    dom.npNext.addEventListener('click', () => mediaCommand('next'));
    dom.npToggle.addEventListener('click', () => mediaCommand('toggle'));
    bindRange(dom.npSeek, () => {
      if (expanded && panelView === 'music') renderMusic();
    }, (value) => {
      const f = featured();
      if (!f || f.canSeek !== true) return;
      mediaClock.pos = value;
      mediaClock.at = Date.now();
      call('seek', f.id, value).catch(() => {});
    }, (on) => {
      seekDragging = on;
    });
    for (const card of document.querySelectorAll('[data-volume]')) {
      const range = card.querySelector('[data-volume-range]');
      // Setting the level never changes mute (audio.ps1 'set'), so the local preview keeps it too.
      bindRange(range, (value) => {
        setVolumeLocal(value, volume().muted);
        renderVolumeCards();
        call('setVolume', value).catch(() => {});
      }, (value) => {
        setVolumeLocal(value, volume().muted);
        call('setVolume', value).catch(() => {});
      }, (on) => {
        volDragging = on;
      });
      card.querySelector('[data-volume-mute]').addEventListener('click', () => {
        const v = volume();
        setVolumeLocal(v.level, !v.muted);
        renderVolumeCards();
        call('mute', !v.muted).catch(() => {});
      });
    }
    dom.srcSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-source]');
      if (!b) return;
      if (b.dataset.source !== currentSource()) {
        searchSource = b.dataset.source;
        searchResults = [];
        searchMessage = null;
        searchToken++;
        searchBusy = false;
      }
      renderSearch();
    });
    dom.srcSeg.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const next = currentSource() === 'ytm' ? 'spotify' : 'ytm';
      dom.srcSeg.querySelector('[data-source="' + next + '"]').click();
      dom.srcSeg.querySelector('[data-source="' + next + '"]').focus();
    });
    dom.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      runSearch();
    });
    dom.ytmConnect.addEventListener('click', ytmConnect);
    dom.setYtmConnect.addEventListener('click', ytmConnect);
    dom.spConnect.addEventListener('click', () => spotifyAction(dom.spConnect.dataset.action));
    dom.setSpConnect.addEventListener('click', () => spotifyAction(dom.setSpConnect.dataset.action));

    // Notifications
    dom.btnClearAll.addEventListener('click', clearNotifications);
    dom.notifTurnOn.addEventListener('click', () => changeSetting({ pcNotifications: true }));

    // Settings
    dom.cityForm.addEventListener('submit', (e) => {
      e.preventDefault();
      runCitySearch();
    });
    dom.cityClear.addEventListener('click', () => {
      changeSetting({ weatherCity: null });
      call('weatherRefresh').catch(() => {});
    });
    dom.spIdForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveSpotifyId();
    });
    dom.spIdInput.addEventListener('input', () => {
      if (spIdMessage) {
        spIdMessage = null;
        renderMusicSettings();
      }
    });
  }

  function onSignal(sig) {
    if (!sig || typeof sig !== 'object') return;
    if (sig.type === 'done' && sig.sessionId) {
      doneAt.set(sig.sessionId, Date.now());
      render();
    }
    if (sig.type === 'done' || sig.type === 'permission' || sig.type === 'error') {
      if (state.settings.sound !== false) Sound.play(sig.type);
      if (!expanded) {
        dom.pill.classList.remove('is-bump');
        void dom.pill.offsetWidth;
        dom.pill.classList.add('is-bump');
      }
    }
  }

  function onCommand(cmd) {
    const name = cmd && typeof cmd === 'object' ? cmd.name : cmd;
    if (name === 'toggle') toggle();
    else if (name === 'expand') setExpanded(true, { auto: Boolean(cmd && cmd.auto === true) });
    else if (name === 'collapse') setExpanded(false);
    else if (name === 'settings') {
      autoExpanded = false;
      if (expanded) showView('settings');
      else setExpanded(true, { view: 'settings' });
    }
  }

  // ---------- smoke / screenshot hooks (fake data only) ----------

  function canvasImage(size, paint) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    paint(g, size);
    return canvas.toDataURL('image/png');
  }

  function fakeArt() {
    return canvasImage(160, (g, s) => {
      const bg = g.createLinearGradient(0, 0, s, s);
      bg.addColorStop(0, '#2b1055');
      bg.addColorStop(0.55, '#7c3aed');
      bg.addColorStop(1, '#22d3ee');
      g.fillStyle = bg;
      g.fillRect(0, 0, s, s);
      g.fillStyle = 'rgba(253, 230, 138, 0.92)';
      g.beginPath();
      g.arc(s * 0.62, s * 0.38, s * 0.16, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(11, 11, 16, 0.55)';
      g.beginPath();
      g.moveTo(0, s * 0.78);
      g.quadraticCurveTo(s * 0.3, s * 0.6, s * 0.55, s * 0.74);
      g.quadraticCurveTo(s * 0.8, s * 0.88, s, s * 0.7);
      g.lineTo(s, s);
      g.lineTo(0, s);
      g.fill();
    });
  }

  function fakeIcon(letter, color) {
    return canvasImage(64, (g, s) => {
      g.fillStyle = color;
      const r = 14;
      g.beginPath();
      g.moveTo(r, 0);
      g.arcTo(s, 0, s, s, r);
      g.arcTo(s, s, 0, s, r);
      g.arcTo(0, s, 0, 0, r);
      g.arcTo(0, 0, s, 0, r);
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = '600 34px "Segoe UI", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(letter, s / 2, s / 2 + 2);
    });
  }

  const FAKE_NOW = new Date(2026, 10, 1, 14, 35, 0);
  const FAKE_TEXT = {
    en: {
      city: 'Istanbul',
      country: 'Türkiye',
      n: [
        ['Ayşe', "We're meeting at 8 tonight, don't forget!"],
        ['#general · Efe', 'The new build is ready, can you test it?'],
        ['Project meeting', 'Tomorrow 10:00 · Meeting room 2'],
        ['Selim', 'I sent you the photos'],
        ['Scan complete', 'No threats found.']
      ],
      query: 'lofi study',
      results: [['Quiet Rooftop Rain', 'Lumen Drift', '3:12'], ['Paper Lanterns', 'Mori & the Tide', '2:48'], ['Late Train Home', 'Velvet Static', '4:05']]
    },
    tr: {
      city: 'İstanbul',
      country: 'Türkiye',
      n: [
        ['Ayşe', "Akşam 8'de buluşuyoruz, unutma!"],
        ['#genel · Efe', 'Yeni sürüm hazır, test edebilir misin?'],
        ['Proje toplantısı', 'Yarın 10:00 · Toplantı odası 2'],
        ['Selim', 'Fotoğrafları gönderdim'],
        ['Tarama tamamlandı', 'Herhangi bir tehdit bulunamadı.']
      ],
      query: 'lofi ders',
      results: [['Quiet Rooftop Rain', 'Lumen Drift', '3:12'], ['Paper Lanterns', 'Mori & the Tide', '2:48'], ['Late Train Home', 'Velvet Static', '4:05']]
    }
  };

  function fakeBase() {
    const text = FAKE_TEXT[lang] || FAKE_TEXT.en;
    const now = Date.now();
    const day = (n) => localDateStr(new Date(FAKE_NOW.getFullYear(), FAKE_NOW.getMonth(), FAKE_NOW.getDate() + n));
    const apps = [
      ['WhatsApp.Desktop', 'WhatsApp', 'W', '#25a35a'],
      ['com.squirrel.Discord.Discord', 'Discord', 'D', '#5865f2'],
      ['Microsoft.OutlookForWindows', 'Outlook', 'O', '#0f6cbd'],
      ['TelegramDesktop', 'Telegram', 'T', '#2aa3e0'],
      ['Windows.SystemToast.SecurityAndMaintenance', lang === 'tr' ? 'Windows Güvenliği' : 'Windows Security', 'S', '#3b4a63']
    ];
    const items = apps.map(([appId, app, letter, color], i) => ({
      id: 'fake-n' + i,
      appId,
      app,
      title: text.n[i][0],
      body: text.n[i][1],
      time: now - [1, 4, 26, 75, 190][i] * 60000,
      icon: fakeIcon(letter, color)
    }));
    const art = fakeArt();
    artById.set('fake-spotify', art);
    return {
      overlay: {
        sessions: [],
        pending: [],
        media: {
          available: true,
          featured: {
            id: 'fake-spotify', app: 'Spotify', title: 'Neon Tides Over the Harbor (Extended Mix)', artist: 'Lumen Drift',
            album: 'Afterglow Sessions', status: 'playing', position: 83, duration: 227, updatedAt: now,
            canPrev: true, canNext: true, canPlayPause: true, canSeek: true, artDataUrl: art
          },
          sessions: []
        },
        volume: { available: true, level: 64, muted: false, device: 'Speakers (Realtek Audio)' },
        weather: {
          status: 'ok', updatedAt: now - 6 * 60000, stale: false,
          location: { name: text.city, country: text.country },
          current: { temp: 14.2, feels: 12.6, code: 2, icon: 'partly', isDay: true, wind: 12, humidity: 68 },
          daily: [
            { date: day(0), icon: 'partly', code: 2, max: 16.4, min: 9.1 },
            { date: day(1), icon: 'rain', code: 61, max: 15, min: 10 },
            { date: day(2), icon: 'clear', code: 0, max: 18, min: 9 },
            { date: day(3), icon: 'storm', code: 95, max: 13, min: 8 }
          ]
        },
        notifications: { available: true, access: 'Allowed', items: [], unread: 0 },
        ytmusic: { status: 'connected' },
        spotify: { configured: false, connected: false, user: null, error: null }
      },
      items
    };
  }

  // Each scene: overlay data + where the island should be.
  function scene(name) {
    const base = fakeBase();
    const o = base.overlay;
    const items = base.items;
    switch (name) {
      case 'idle-clock':
        o.media = { available: true, featured: null, sessions: [] };
        return { overlay: o, view: 'compact', mode: 'idle' };
      case 'music-pill':
        return { overlay: o, view: 'compact', mode: 'music' };
      case 'notification-peek':
        o.notifications = { available: true, access: 'Allowed', items: items.slice(0, 3), unread: 3 };
        return { overlay: o, view: 'compact', mode: 'peek', peek: items.slice(0, 3) };
      case 'volume-osd':
        return { overlay: o, view: 'compact', mode: 'osd' };
      case 'home-tab':
        o.notifications = { available: true, access: 'Allowed', items, unread: 2 };
        o.sessions = [{
          id: 'fake-s1', project: 'vortex-demo', cwd: '', status: 'working', prompt: '', updatedAt: Date.now(),
          activity: { kind: 'edit', tool: 'Edit', target: 'island.css', at: Date.now() }, recent: [], toolCount: 6, subagents: 0
        }];
        return { overlay: o, view: 'home' };
      case 'music-tab':
        o.notifications = { available: true, access: 'Allowed', items, unread: 2 };
        return {
          overlay: o,
          view: 'music',
          search: { query: (FAKE_TEXT[lang] || FAKE_TEXT.en).query, results: (FAKE_TEXT[lang] || FAKE_TEXT.en).results }
        };
      case 'notifications-tab':
        o.notifications = { available: true, access: 'Allowed', items, unread: 0 };
        return { overlay: o, view: 'notifications' };
      case 'settings-v2': {
        const text = FAKE_TEXT[lang] || FAKE_TEXT.en;
        o.ytmusic = { status: 'not-running' };
        o.spotify = { configured: true, connected: true, user: 'Batu', error: null };
        o.settings = {
          weatherCity: { name: text.city, country: text.country, latitude: 41.01, longitude: 28.95 },
          weatherAutoLocation: false,
          mutedApps: ['TelegramDesktop'],
          spotifyClientId: '3f9c2e7a1b8d4c6e9f0a5b7c2d4e6f81'
        };
        o.notifications = { available: true, access: 'Allowed', items, unread: 0 };
        return { overlay: o, view: 'settings', scrollTo: 'setWeather' };
      }
      default:
        return null;
    }
  }

  const SCENES = ['idle-clock', 'music-pill', 'notification-peek', 'volume-osd', 'home-tab', 'music-tab', 'notifications-tab', 'settings-v2'];

  function resetTest() {
    sceneActive = false;
    testOverlay = null;
    testForcedMode = null;
    testHold = false;
    clockOverride = null;
    dropPeeks();
    osdUntil = 0;
    osdUser = false;
    searchResults = [];
    searchMessage = null;
    searchSource = null;
    dom.searchInput.value = '';
  }

  function forceView(view) {
    if (view === 'compact') setExpanded(false, { notify: false });
    else if (expanded) showView(view);
    else setExpanded(true, { view, notify: false });
  }

  function playScene(name) {
    const sc = scene(name);
    if (!sc) return false;
    resetTest();
    sceneActive = true;
    testHold = true;
    clockOverride = FAKE_NOW;
    testOverlay = sc.overlay;
    for (const item of arr(sc.overlay.notifications && sc.overlay.notifications.items)) seenNotif.add(str(item.id));
    if (sc.view === 'compact') setExpanded(false, { notify: false });
    applyState(lastRaw);
    if (sc.peek) {
      peekCurrent = sc.peek[0];
      peekQueue = sc.peek.slice(1);
    }
    if (sc.mode === 'osd') {
      osdUntil = Date.now() + 3600000;
      osdUser = false;
    }
    testForcedMode = sc.mode || null;
    if (sc.search) {
      searchSource = 'ytm';
      dom.searchInput.value = sc.search.query;
      searchResults = sc.search.results.map(([title, artist, dur], i) => ({
        key: 'ytm:fake' + i, source: 'ytm', videoId: 'fake' + i, uri: null, title, artist, duration: dur,
        thumbnail: i === 0 ? artById.get('fake-spotify') : null
      }));
      searchMessage = null;
    }
    if (sc.view !== 'compact') forceView(sc.view);
    render();
    if (sc.scrollTo) {
      const target = $(sc.scrollTo);
      const top = target.getBoundingClientRect().top - dom.viewSettings.getBoundingClientRect().top + dom.viewSettings.scrollTop;
      dom.viewSettings.scrollTop = Math.max(0, top - 4);
    }
    return true;
  }

  function installTestHooks() {
    document.documentElement.classList.add('no-anim');
    window.__vortexTest = {
      scenes: SCENES.slice(),
      // view: 'compact' | 'expanded' | 'settings' (v0.1), a tab name, or a v0.2 smoke scene name
      // (idle-clock, music-pill, notification-peek, volume-osd, home-tab, music-tab,
      // notifications-tab, settings-v2) which also loads its fake data.
      setView(view) {
        if (SCENES.includes(view)) return playScene(view) && this.getView();
        // Leaving a scene for a v0.1 view drops that scene's fake data.
        if (sceneActive) {
          resetTest();
          applyState(lastRaw);
        }
        if (view === 'compact') setExpanded(false, { notify: false });
        else if (view === 'settings') forceView('settings');
        else forceView(normalizeView(view) || 'claude');
        return this.getView();
      },
      getView() {
        return expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
      },
      getTab: () => panelView,
      getMode: () => pillMode,
      // Merges fake data over every later state from main (sticky until reset()).
      applyState(fake) {
        if (isObj(fake)) testOverlay = mergeOverlay(testOverlay || {}, fake);
        applyState(lastRaw);
      },
      replaceState(raw) {
        testOverlay = null;
        applyState(raw);
      },
      forcePill(mode) {
        testForcedMode = ['claude', 'idle', 'music', 'osd', 'peek'].includes(mode) ? mode : null;
        render();
      },
      setClock(value) {
        clockOverride = value == null ? null : new Date(value);
        render();
      },
      // Names main's smoke run uses (main.js smokeV2).
      setNow(value) {
        this.setClock(value);
      },
      setTab(tab) {
        openTab(tab);
        return panelView;
      },
      clearPeek() {
        dropPeeks();
        osdUntil = 0;
        render();
      },
      // Scrolls only the settings view (scrollIntoView would also move the panel itself).
      scrollSettings(which) {
        const target = $(which === 'music' ? 'setMusic' : which === 'notifications' ? 'setNotifications' : 'setWeather');
        if (!target) return false;
        const box = dom.viewSettings;
        const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
        box.scrollTop = Math.max(0, top - 4);
        return true;
      },
      reset() {
        resetTest();
        applyState(lastRaw);
      },
      getLanguage: () => lang,
      getTone: () => dom.island.dataset.tone,
      ready: readyPromise,
      settle: () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))))
    };
  }

  // ---------- boot ----------

  bindEvents();
  syncViewAttr();
  render();
  scheduleMinuteTick();

  const readyPromise = loadDictionaries().then((dicts) => {
    if (!state || !i18n.dictionaries.en || !Object.keys(i18n.dictionaries.en).length) i18n = I18n.createI18n(dicts);
    render.didStatic = false;
    render();
  });

  if (SMOKE) installTestHooks();

  api.onState((s) => applyState(s));
  api.onSignal(onSignal);
  api.onCommand(onCommand);
  if (typeof api.onArt === 'function') api.onArt(onArt);
  readyPromise.then(() => api.ready(), () => api.ready());
})();
