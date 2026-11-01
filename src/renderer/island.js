'use strict';
// Vortex island renderer: compact pill, expanded panel, settings. All dynamic text goes through
// textContent; markup is only ever built with DOM APIs.

(function () {
  const I18n = window.VortexI18n;
  const Lumo = window.Lumo;
  const Sound = window.VortexSound;
  const api = window.vortex || createStubApi();
  const SMOKE = /smoke/i.test(location.search);

  const DONE_FLASH_MS = 6000;
  const HISTORY_LIMIT = 10;
  const RECENT_LIMIT = 4;
  const PILL_MIN = 200;
  const PILL_MAX = 340;
  // Allow/Deny ignore clicks for a moment after a card or the panel appears, so a click aimed at
  // the app underneath cannot approve a command the user has not read.
  const ARM_MS = SMOKE ? 0 : 700;
  const KINDS = ['read', 'edit', 'write', 'run', 'search', 'web', 'agent', 'think', 'tool'];
  const TONE_RANK = { idle: 0, done: 1, error: 2, working: 3, waiting: 4 };
  const LUMO_MOOD = { idle: 'idle', working: 'working', waiting: 'waiting', done: 'happy', error: 'error' };

  const $ = (id) => document.getElementById(id);
  const dom = {
    island: $('island'),
    pill: $('pill'),
    pillBody: $('pillBody'),
    pillTitle: $('pillTitle'),
    pillSub: $('pillSub'),
    pillBadge: $('pillBadge'),
    panel: $('panel'),
    panelHeader: $('panelHeader'),
    headerSub: $('headerSub'),
    btnBack: $('btnBack'),
    btnSettings: $('btnSettings'),
    btnCollapse: $('btnCollapse'),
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
    langSeg: $('langSeg'),
    connStatus: $('connStatus'),
    connText: $('connText'),
    connError: $('connError'),
    btnConn: $('btnConn'),
    btnConnUpdate: $('btnConnUpdate'),
    shortcutKey: $('shortcutKey'),
    shortcutHint: $('shortcutHint')
  };

  const lumos = {
    pill: Lumo.create($('pillLumo'), { size: 26 }),
    header: Lumo.create($('headerLumo'), { size: 34 }),
    empty: Lumo.create($('emptyLumo'), { size: 76 })
  };

  let i18n = I18n.createI18n({});
  let lang = 'en';
  let state = normalizeState({});
  let expanded = false;
  let autoExpanded = false; // opened itself for a permission request, untouched by the user since
  let panelArmedAt = 0;
  let armTimer = null;
  let panelView = 'main';
  let lastMainExpanded = null;
  let connBusy = false;
  let historySig = '';
  let tickTimer = null;
  let doneTimer = null;
  let hoverTimer = null;
  let interactive = false;

  const knownPending = new Set();
  const decisions = new Map(); // pending id -> 'sending' | 'failed'
  const prevStatus = new Map(); // session id -> last seen status
  const doneAt = new Map(); // session id -> local time it turned done
  const permCards = new Map(); // pending id -> card refs
  const sessionCards = new Map(); // session id -> card refs
  const hover = { pill: false, panel: false };

  // ---------- helpers ----------

  function t(key, params) {
    return i18n.t(lang, key, params);
  }

  function createStubApi() {
    const noop = () => {};
    const resolved = (v) => () => Promise.resolve(v);
    return {
      onState: noop, onSignal: noop, onCommand: noop,
      decide: resolved(false), setSettings: (p) => Promise.resolve(p || {}),
      connect: resolved({ installed: false }), disconnect: resolved({ installed: false }),
      setInteractive: noop, setExpanded: noop, ready: noop
    };
  }

  function normalizeState(s) {
    const src = s && typeof s === 'object' ? s : {};
    const settings = Object.assign({
      language: null, sound: true, notifications: true, answerPermissions: true,
      launchAtLogin: false, shortcut: 'Control+Alt+V'
    }, src.settings || {});
    const connection = Object.assign({ installed: false, upToDate: false, port: null, error: null }, src.connection || {});
    return {
      sessions: Array.isArray(src.sessions) ? src.sessions.filter(Boolean) : [],
      pending: Array.isArray(src.pending) ? src.pending.filter(Boolean) : [],
      history: Array.isArray(src.history) ? src.history.filter(Boolean) : [],
      settings,
      connection,
      expanded: src.expanded,
      locale: typeof src.locale === 'string' ? src.locale : null,
      shortcutError: src.shortcutError === 'taken' || src.shortcutError === 'invalid' ? src.shortcutError : null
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

  function clock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function shortcutLabel(accel) {
    return String(accel || '')
      .split('+')
      .map((k) => ({ Control: 'Ctrl', CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Super: 'Win' }[k] || k))
      .join('+');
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

  // Small stroke icons per activity kind (static paths only).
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

  function icon(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'act__icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[kind] || ICONS.tool);
    if (kind === 'think') path.setAttribute('stroke-width', '2.4');
    svg.appendChild(path);
    return svg;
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
  }

  async function loadDictionaries() {
    const load = (code) => fetch('../shared/locales/' + code + '.json')
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    const [en, tr] = await Promise.all([load('en'), load('tr')]);
    return { en, tr };
  }

  // ---------- state ----------

  function applyState(raw) {
    const next = normalizeState(raw);
    const dicts = raw && (raw.dictionaries || raw.locales);
    const haveDicts = i18n.dictionaries.en && Object.keys(i18n.dictionaries.en).length > 0;
    if (!haveDicts && dicts && typeof dicts === 'object' && dicts.en && Object.keys(dicts.en).length) {
      i18n = I18n.createI18n(dicts);
      render.didStatic = false;
    }
    trackDone(next.sessions);
    state = next;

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
      if (!expanded) setExpanded(true, { auto: true });
      else if (panelView !== 'main') showView('main');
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
      if (s.status !== 'done') doneAt.delete(s.id);
      prevStatus.set(s.id, s.status);
    }
    for (const id of prevStatus.keys()) {
      if (!seen.has(id)) {
        prevStatus.delete(id);
        doneAt.delete(id);
      }
    }
  }

  function toneOf(session, waitingIds, now) {
    if (waitingIds.has(session.id) || session.status === 'waiting') return 'waiting';
    if (session.status === 'working') return 'working';
    if (session.status === 'error') return 'error';
    if (session.status === 'done') {
      const at = doneAt.has(session.id) ? doneAt.get(session.id) : Number(session.updatedAt) || 0;
      return now - at < DONE_FLASH_MS ? 'done' : 'idle';
    }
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
    if (!best && state.pending.length) {
      const p = state.pending[0];
      return { session: { id: p.sessionId, project: p.project }, tone: 'waiting', rank: TONE_RANK.waiting };
    }
    return best;
  }

  function scheduleDoneExpiry() {
    clearTimeout(doneTimer);
    const now = Date.now();
    let soonest = Infinity;
    for (const at of doneAt.values()) {
      const left = at + DONE_FLASH_MS - now;
      if (left > 0 && left < soonest) soonest = left;
    }
    if (soonest !== Infinity) doneTimer = setTimeout(render, soonest + 30);
  }

  // ---------- render: pill ----------

  function render() {
    const nextLang = computeLang();
    if (nextLang !== lang || !render.didStatic) {
      lang = nextLang;
      render.didStatic = true;
      applyStaticText();
      historySig = '';
    }
    const top = primary();
    const tone = top ? top.tone : 'idle';
    dom.island.dataset.tone = tone;
    renderPill(top, tone);
    renderHeader(tone);
    if (expanded) renderPanel();
    scheduleDoneExpiry();
  }

  function renderPill(top, tone) {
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
    dom.pill.setAttribute('aria-label', [title, sub].filter(Boolean).join(' — '));
    sizePill();
  }

  function sizePill() {
    const natural = dom.pillBody.offsetWidth;
    const width = Math.round(Math.min(PILL_MAX, Math.max(PILL_MIN, natural)));
    dom.island.style.setProperty('--pill-w', width + 'px');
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

  function renderPanel() {
    const settings = panelView === 'settings';
    dom.viewMain.hidden = settings;
    dom.viewSettings.hidden = !settings;
    dom.btnSettings.hidden = settings;
    dom.btnBack.hidden = !settings;
    if (settings) renderSettings();
    else renderMain();
  }

  function renderMain() {
    renderPermissions();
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

  // ---------- render: settings ----------

  function renderSettings() {
    const s = state.settings;
    const current = s.language === 'en' || s.language === 'tr' ? s.language : 'auto';
    for (const b of dom.langSeg.querySelectorAll('button')) {
      const checked = b.dataset.lang === current;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1; // roving tabindex: one Tab stop, arrow keys move the choice
    }
    for (const sw of dom.viewSettings.querySelectorAll('.switch')) {
      sw.setAttribute('aria-checked', String(!!s[sw.dataset.setting]));
    }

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
      panelArmedAt = performance.now() + ARM_MS;
      panelView = options.view || 'main';
      dom.island.classList.add('is-expanded');
      dom.panel.setAttribute('aria-hidden', 'false');
      dom.pill.setAttribute('aria-expanded', 'true');
      renderHeader(dom.island.dataset.tone);
      renderPanel();
      startTick();
      // Keyboard users land in the panel, not on the hidden pill (and never directly on Allow).
      if (!autoExpanded) dom.panel.focus({ preventScroll: true });
    } else {
      dom.island.classList.remove('is-expanded');
      dom.panel.setAttribute('aria-hidden', 'true');
      dom.pill.setAttribute('aria-expanded', 'false');
      stopTick();
      if (focusInside) dom.pill.focus({ preventScroll: true });
      // Return to the main view once the collapse animation is over.
      setTimeout(() => {
        if (!expanded) {
          panelView = 'main';
          renderHeader(dom.island.dataset.tone);
        }
      }, 300);
    }
    dom.island.dataset.view = expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
    if (options.notify !== false) api.setExpanded(expanded);
    recheckHover();
  }

  function showView(view) {
    const next = view === 'settings' ? 'settings' : 'main';
    if (next !== panelView) {
      panelView = next;
      const node = next === 'settings' ? dom.viewSettings : dom.viewMain;
      node.classList.remove('is-entering');
      void node.offsetWidth; // restart the enter animation
      node.classList.add('is-entering');
    }
    dom.island.dataset.view = expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
    renderHeader(dom.island.dataset.tone);
    if (expanded) renderPanel();
  }

  function toggle() {
    setExpanded(!expanded);
  }

  function startTick() {
    stopTick();
    tickTimer = setInterval(() => {
      if (!expanded) return;
      if (panelView === 'main') renderMain();
      else renderSettings();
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
      toggle();
    });
    dom.pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    dom.panelHeader.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) setExpanded(false);
    });
    dom.pill.addEventListener('animationend', () => dom.pill.classList.remove('is-bump'));

    dom.btnSettings.addEventListener('click', () => showView('settings'));
    dom.btnBack.addEventListener('click', () => showView('main'));
    dom.btnCollapse.addEventListener('click', () => setExpanded(false));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && expanded) {
        e.preventDefault();
        setExpanded(false);
      }
    });
    document.addEventListener('pointerdown', () => Sound.unlock(), { once: true });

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
    for (const sw of dom.viewSettings.querySelectorAll('.switch')) {
      sw.addEventListener('click', () => {
        const key = sw.dataset.setting;
        changeSetting({ [key]: !state.settings[key] });
      });
    }
    dom.btnConn.addEventListener('click', () => runConnection(state.connection.installed ? 'disconnect' : 'connect'));
    dom.btnConnUpdate.addEventListener('click', () => runConnection('connect'));
    dom.emptyConnect.addEventListener('click', () => runConnection('connect'));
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

  // ---------- smoke / screenshot hooks ----------

  function installTestHooks() {
    document.documentElement.classList.add('no-anim');
    window.__vortexTest = {
      // view: 'compact' | 'expanded' | 'settings'
      setView(view) {
        if (view === 'compact') setExpanded(false, { notify: false });
        else if (view === 'settings') {
          if (expanded) showView('settings');
          else setExpanded(true, { view: 'settings', notify: false });
        } else if (expanded) showView('main');
        else setExpanded(true, { notify: false });
        return this.getView();
      },
      getView() {
        return expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
      },
      applyState,
      getLanguage: () => lang,
      getTone: () => dom.island.dataset.tone,
      ready: readyPromise,
      settle: () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))))
    };
  }

  // ---------- boot ----------

  bindEvents();
  render();

  const readyPromise = loadDictionaries().then((dicts) => {
    if (!state || !i18n.dictionaries.en || !Object.keys(i18n.dictionaries.en).length) i18n = I18n.createI18n(dicts);
    render.didStatic = false;
    render();
  });

  if (SMOKE) installTestHooks();

  api.onState((s) => applyState(s));
  api.onSignal(onSignal);
  api.onCommand(onCommand);
  readyPromise.then(() => api.ready(), () => api.ready());
})();
