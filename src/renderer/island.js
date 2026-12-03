'use strict';
// Vortex island renderer: compact pill (Claude, clock + date or weather, music, notification peek, volume
// OSD), the tabbed expanded panel and settings. All dynamic text goes through textContent; markup
// is only ever built with DOM APIs, and images only take validated data:image/ URLs.

(function () {
  const I18n = window.VortexI18n;
  const Lumo = window.Lumo;
  const Sound = window.VortexSound;
  const Weather = window.VortexWeather;
  const PillDate = window.VortexPillDate;
  const Limits = window.VortexLimitsFormat;
  const Looks = window.VortexLooks; // looks (Vortex2): gauges and dials (looks.js)
  const Pace = window.VortexPace; // pace: verdict whitelist and local day keys for the chart
  const PermKeys = window.VortexPermKeys;
  const StripEvents = window.VortexStripEvents; // strip: which signal colours the closed pill's status line
  const Battery = window.VortexBattery; // battery: readings, the low / critical crossings and the glyph colour
  const NotesFormat = window.VortexNotesFormat; // notes: checkbox lines and the display order
  const Accel = window.VortexAccel; // shot: the capture-key recorder (key part from e.code) and its labels
  const api = window.vortex || createStubApi();
  const SMOKE = /smoke/i.test(location.search);
  const DEMO = /demo/i.test(location.search); // --demo: test hooks, but animations stay on
  // theme: paint the stored theme from the first frame; the state message confirms it
  const BOOT_THEME = new URLSearchParams(location.search).get('theme');
  if (['formal', 'vivid', 'calm'].includes(BOOT_THEME)) {
    document.documentElement.dataset.theme = BOOT_THEME;
    const bootIsland = document.getElementById('island');
    if (bootIsland) bootIsland.dataset.theme = BOOT_THEME;
  }

  const DONE_FLASH_MS = 6000;
  const HISTORY_LIMIT = 10;
  const RECENT_LIMIT = 4;
  const PILL_MIN = 200;
  const PILL_MAX = 340;
  const PILL_H = 36;
  const PEEK_W = 380;
  const SUMMARY_H = 50; // launch: the two-line usage card
  const DAY_MS = 24 * 60 * 60 * 1000; // launch: a renewal a day or more away reads as a weekday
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
  const TABS = ['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'ask', 'launcher', 'drawer'];
  const LIMIT_FLASH_MS = 6000; // limits: how long a warning holds the pill
  const LAUNCH_CARD_MS = 8000; // launch: how long the start-up usage card holds the pill
  const USAGE_PULSE_MS = 1200; // limits: the Limits page row of a fresh warning pulses once
  const CELEBRATE_MS = 1600; // celebrate: how long the island carries is-celebrating (Lumo's hop)
  const STATUS_FLASH_MS = 4000; // a status flash on the pill (timer late end; screenshot and phone later)
  // timer: the focus timer (normalizeState runs before the timer section, so these live up here)
  const TIMER_STATUSES = ['idle', 'running', 'paused', 'finished'];
  const TIMER_PRESETS = [5, 15, 25, 50];
  const TIMER_DEFAULT_MS = 25 * 60000;
  const TIMER_FLASH_MS = 12000; // the "Time's up" card holds the pill while the alarm rings
  const ALARM_GAP_MS = 4000;
  const ALARM_MAX = 3;
  const TIMER_MAX_MIN = 12 * 60 + 59; // 12:59, the store's MAX_MS
  const TIMER_WHEEL_PX = 40; // wheel pixels per step on the picker columns
  // clipboard: the history tab (normalizeState runs before the clipboard section, so these live up here)
  const CLIP_KINDS = ['text', 'image'];
  const CLIP_MAX_ITEMS = 200;
  const CLIP_AUTO_CLEAR = ['never', '1h', '24h', 'exit'];
  const CLIP_COPIED_MS = 1800; // the "Copied" line under the list
  const CLIP_CONFIRM_MS = 4000; // Clear all waits this long for its second click
  // notes: quick notes (normalizeState runs before the notes section, so these live up here)
  const NOTES_MAX = 200;
  const NOTES_MAX_TEXT = 4096;
  const NOTES_SEARCH_FROM = 8; // the search box shows when there are more notes than this
  const NOTES_UNDO_MS = 5000; // the "Note deleted · Undo" line
  // shot: main's capture error codes, read as the reason in "The last screenshot failed: …", and the
  // shortcut registration errors (normalizeState runs before the shot section, so these live up here)
  const SHOT_ERROR_KEYS = {
    'no-source': 'shot.errNoSource',
    'display-mismatch': 'shot.errDisplay',
    'capture-failed': 'shot.errCapture',
    'save-failed': 'shot.errSave'
  };
  const SHORTCUT_ERRORS = ['taken', 'invalid'];
  const LAUNCHER_MAX = 24; // launcher: entries kept (main enforces it too)
  const NOTE_NEW_MAX_PX = 64; // the new-note box grows to about three lines
  // Top strip title per view: two words, the second one in the tab colour.
  const HEAD_NAMES = {
    home: ['head.homeA', 'head.homeB'],
    music: ['head.musicA', 'head.musicB'],
    notifications: ['head.notificationsA', 'head.notificationsB'],
    claude: ['head.claudeA', 'head.claudeB'],
    usage: ['head.usageA', 'head.usageB'],
    focus: ['head.focusA', 'head.focusB'], // timer:
    clipboard: ['head.clipboardA', 'head.clipboardB'], // clipboard:
    notes: ['head.notesA', 'head.notesB'], // notes:
    ask: ['head.askA', 'head.askB'], // ask (Vortex2)
    launcher: ['head.launcherA', 'head.launcherB'], // launcher:
    drawer: ['head.drawerA', 'head.drawerB'],
    settings: ['head.settingsA', 'head.settingsB']
  };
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
    pillPct: $('pillPct'),
    pillSummary: $('pillSummary'),
    pillSummaryTitle: $('pillSummaryTitle'),
    pillSummaryLine: $('pillSummaryLine'),
    pillClock: $('pillClock'),
    pillDate: $('pillDate'),
    pillWeather: $('pillWeather'),
    pillFocus: $('pillFocus'),
    pillBattery: $('pillBattery'), // battery:
    chipBattery: $('chipBattery'),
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
    hdNameA: $('hdNameA'),
    hdNameB: $('hdNameB'),
    hdDate: $('hdDate'),
    hdTime: $('hdTime'),
    btnBack: $('btnBack'),
    btnMore: $('btnMore'),
    hdMenu: $('hdMenu'),
    btnSettings: $('btnSettings'),
    btnCollapse: $('btnCollapse'),
    chipShot: $('chipShot'), // shot:
    chipPhone: $('chipPhone'),
    chipPhoneText: $('chipPhoneText'),
    tabBar: $('tabBar'),
    btnVolume: $('btnVolume'),
    volPop: $('volPop'),
    tabBadge: $('tabBadge'),
    viewHome: $('viewHome'),
    viewMusic: $('viewMusic'),
    viewNotifications: $('viewNotifications'),
    viewMain: $('viewMain'),
    viewDrawer: $('viewDrawer'),
    // limits
    viewUsage: $('viewUsage'),
    usageSleep: $('usageSleep'),
    usageSleepTitle: $('usageSleepTitle'),
    usageSleepReason: $('usageSleepReason'),
    usageClaude: $('usageClaude'),
    usageCodex: $('usageCodex'),
    usageToday: $('usageToday'),
    usageTodayRows: $('usageTodayRows'),
    usageTodayNote: $('usageTodayNote'),
    setLimits: $('setLimits'),
    slStatus: $('slStatus'),
    slText: $('slText'),
    slNew: $('slNew'),
    btnSlAdd: $('btnSlAdd'),
    slError: $('slError'),
    btnSl: $('btnSl'),
    // timer
    viewFocus: $('viewFocus'),
    timerBox: $('timerBox'),
    timerWheel: $('timerWheel'),
    timerHours: $('timerHours'),
    timerMinutes: $('timerMinutes'),
    timerSecs: $('timerSecs'),
    timerReset: $('timerReset'),
    timerStart: $('timerStart'),
    timerPresets: $('timerPresets'),
    timerEnd: $('timerEnd'),
    tabFocus: $('tabFocus'),
    // clipboard
    viewClipboard: $('viewClipboard'),
    clipSearch: $('clipSearch'),
    clipSearchInput: $('clipSearchInput'),
    clipPaused: $('clipPaused'),
    clipList: $('clipList'),
    clipEmpty: $('clipEmpty'),
    clipEmptyTitle: $('clipEmptyTitle'),
    clipEmptyHint: $('clipEmptyHint'),
    clipEmptyPrivacy: $('clipEmptyPrivacy'),
    clipStatus: $('clipStatus'),
    chipClipPause: $('chipClipPause'),
    chipClipPauseText: $('chipClipPauseText'),
    btnClipClear: $('btnClipClear'),
    clipAutoSeg: $('clipAutoSeg'),
    tabClipboard: $('tabClipboard'),
    // notes
    viewNotes: $('viewNotes'),
    // launcher
    viewLauncher: $('viewLauncher'),
    launcherGrid: $('launcherGrid'),
    launcherEmpty: $('launcherEmpty'),
    launcherEmptyAdd: $('launcherEmptyAdd'),
    launcherStatus: $('launcherStatus'),
    launcherMenu: $('launcherMenu'),
    noteNew: $('noteNew'),
    noteSearch: $('noteSearch'),
    noteSearchInput: $('noteSearchInput'),
    noteList: $('noteList'),
    noteEmpty: $('noteEmpty'),
    noteEmptyTitle: $('noteEmptyTitle'),
    noteEmptyHint: $('noteEmptyHint'),
    noteStatus: $('noteStatus'),
    noteUndo: $('noteUndo'),
    tabNotes: $('tabNotes'),
    // ask (Vortex2)
    viewAsk: $('viewAsk'),
    tabAsk: $('tabAsk'),
    askLog: $('askLog'),
    askImage: $('askImage'),
    askImageDrop: $('askImageDrop'),
    askForm: $('askForm'),
    askInput: $('askInput'),
    askSend: $('askSend'),
    askClear: $('askClear'),
    askModels: $('askModels'),
    timerBubble: $('timerBubble'), // bubble (Vortex2)
    timerBubbleTime: $('timerBubbleTime'),
    tuck: $('tuck'), // tuck (Vortex2)
    askLumo: $('askLumo'),
    // tabs
    dockSettings: $('dockSettings'),
    hideTabs: $('hideTabs'),
    drawerTitle: $('drawerTitle'),
    drawerList: $('drawerList'),
    drawerCount: $('drawerCount'),
    drawerStatus: $('drawerStatus'),
    drawerClear: $('drawerClear'),
    drawerPhone: $('drawerPhone'),
    drawerPhoneMini: $('drawerPhoneMini'),
    // phone: the share panel in the Drawer and the glyph on the closed pill
    phonePanel: $('phonePanel'),
    phoneQr: $('phoneQr'),
    phoneUrl: $('phoneUrl'),
    phoneHint: $('phoneHint'),
    phoneAdapterRow: $('phoneAdapterRow'),
    phoneAdapter: $('phoneAdapter'),
    phoneUpload: $('phoneUpload'),
    phoneUploadText: $('phoneUploadText'),
    phoneBar: $('phoneBar'),
    phoneStatus: $('phoneStatus'),
    phoneStop: $('phoneStop'),
    pillPhone: $('pillPhone'),
    viewSettings: $('viewSettings'),
    setNav: $('setNav'),
    claudeStrip: $('claudeStrip'),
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
    homeLooks: $('homeLooks'), // looks (Vortex2)
    homeClaudeDot: $('homeClaudeDot'),
    homeClaudeText: $('homeClaudeText'),
    chipFocus: $('chipFocus'),
    chipFocusText: $('chipFocusText'),
    // music
    npCard: $('npCard'),
    npArt: $('npArt'),
    npSearch: $('npSearch'),
    npSource: $('npSource'),
    npSourceText: $('npSourceText'),
    npOutput: $('npOutput'),
    srcMenu: $('srcMenu'),
    srcYtmText: $('srcYtmText'),
    srcSpText: $('srcSpText'),
    srcSettings: $('srcSettings'),
    npTitle: $('npTitle'),
    npArtist: $('npArtist'),
    npPos: $('npPos'),
    npSeek: $('npSeek'),
    npDur: $('npDur'),
    npPrev: $('npPrev'),
    npToggle: $('npToggle'),
    npNext: $('npNext'),
    srcSeg: $('srcSeg'),
    searchForm: $('searchForm'),
    searchClose: $('searchClose'),
    searchInput: $('searchInput'),
    searchGo: $('searchGo'),
    searchStatus: $('searchStatus'),
    searchStatusText: $('searchStatusText'),
    searchAction: $('searchAction'),
    searchResults: $('searchResults'),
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
    themeSeg: $('themeSeg'),
    accentRow: $('accentRow'), // theme: the Vivid accent row (hidden in the other themes)
    accentSeg: $('accentSeg'),
    effectsHint: $('effectsHint'),
    launchAtLoginHint: $('launchAtLoginHint'), // startup:
    sizeSeg: $('sizeSeg'),
    scaleSeg: $('scaleSeg'),
    pillDateSeg: $('pillDateSeg'),
    // renew
    renewDaysSeg: $('renewDaysSeg'),
    renewDayOne: $('renewDayOne'),
    connStatus: $('connStatus'),
    connText: $('connText'),
    connError: $('connError'),
    btnConn: $('btnConn'),
    btnConnUpdate: $('btnConnUpdate'),
    codexStatus: $('codexStatus'),
    codexText: $('codexText'),
    codexNote: $('codexNote'),
    codexError: $('codexError'),
    btnCodex: $('btnCodex'),
    btnCodexUpdate: $('btnCodexUpdate'),
    shortcutKey: $('shortcutKey'),
    shortcutHint: $('shortcutHint'),
    captureKey: $('captureKey'), // shot:
    captureHint: $('captureHint'),
    btnCaptureOff: $('btnCaptureOff'),
    setWeather: $('setWeather'),
    setMusic: $('setMusic'),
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
    setYtmGuide: $('setYtmGuide'),
    setSpStatus: $('setSpStatus'),
    setSpText: $('setSpText'),
    setSpConnect: $('setSpConnect'),
    spIdForm: $('spIdForm'),
    spIdInput: $('spIdInput'),
    spIdHint: $('spIdHint'),
    setSpGuide: $('setSpGuide'),
    setSpError: $('setSpError')
  };

  const lumos = {
    pill: Lumo.create($('pillLumo'), { size: 26 }),
    header: Lumo.create($('headerLumo'), { size: 22 }),
    empty: Lumo.create($('emptyLumo'), { size: 52 }),
    usage: Lumo.create($('usageSleepLumo'), { size: 22, mood: 'sleeping' }),
    ask: Lumo.create($('askLumo'), { size: 30 }), // ask (Vortex2): drag me onto a window
    tour: Lumo.create($('tourLumo'), { size: 44, mood: 'happy' }) // tour (Vortex2)
  };

  // tour (Vortex2): four steps over the open panel on the first start; Skip or the last step ends it.
  const TOUR_KEYS = [
    ['tour.step1Title', 'tour.step1'],
    ['tour.step2Title', 'tour.step2'],
    ['tour.step3Title', 'tour.step3'],
    ['tour.step4Title', 'tour.step4']
  ];
  const TOUR_STEPS = TOUR_KEYS.length;
  let tourStep = 0;
  let tourClosed = false;
  function renderTour() {
    const box = $('tour');
    const show = !SMOKE_TOUR_OFF() && !tourClosed && expanded && state.settings && state.settings.tourDone === false;
    box.hidden = !show;
    if (!show) return;
    const n = tourStep + 1;
    setText($('tourTitle'), t(TOUR_KEYS[tourStep][0]));
    setText($('tourText'), t(TOUR_KEYS[tourStep][1]));
    setText($('tourNext'), t(n === TOUR_STEPS ? 'tour.done' : 'tour.next'));
    $('tourDots').querySelectorAll('i').forEach((dot, i) => dot.classList.toggle('is-on', i === tourStep));
    lumos.tour.setMood(['happy', 'working', 'waiting', 'happy'][tourStep]);
  }
  function SMOKE_TOUR_OFF() {
    return SMOKE && window.__vortexTourDemo !== true; // smoke shows the tour only in its own scene
  }
  function endTour() {
    tourClosed = true;
    $('tour').hidden = true;
    api.setSettings({ tourDone: true });
  }
  $('tourNext').addEventListener('click', () => {
    if (tourStep >= TOUR_STEPS - 1) { endTour(); return; }
    tourStep += 1;
    lumos.tour.express('wink', 700);
    renderTour();
  });
  $('tourSkip').addEventListener('click', endTour);

  // Vortex2: poke Lumo in the open panel (header or empty state). One poke winks, quick pokes show
  // hearts, too many make Lumo dizzy for a moment.
  const pokeTimes = [];
  function pokeLumo(ev) {
    ev.stopPropagation();
    const now = Date.now();
    pokeTimes.push(now);
    while (pokeTimes.length > 12) pokeTimes.shift();
    const r = Lumo.pokeReaction(pokeTimes, now);
    for (const key of ['header', 'empty', 'pill', 'ask']) lumos[key].express(r.expr, r.ms);
    if (r.expr === 'dizzy') pokeTimes.length = 0;
  }
  for (const id of ['headerLumo', 'emptyLumo']) {
    const host = $(id);
    if (host) { host.classList.add('lumo-pokable'); host.addEventListener('click', pokeLumo); }
  }

  const VIEWS = {
    home: dom.viewHome,
    music: dom.viewMusic,
    notifications: dom.viewNotifications,
    claude: dom.viewMain,
    usage: dom.viewUsage,
    focus: dom.viewFocus, // timer:
    clipboard: dom.viewClipboard, // clipboard:
    notes: dom.viewNotes, // notes:
    ask: dom.viewAsk, // ask (Vortex2)
    launcher: dom.viewLauncher, // launcher:
    drawer: dom.viewDrawer,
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
  let codexBusy = false;
  let historySig = '';
  let tickTimer = null;
  let doneTimer = null;
  let hoverTimer = null;
  let minuteTimer = null;
  let interactive = false;
  let lastHitRects = ''; // Linux window shape (reportHitRects)
  let shapeAnimUntil = 0;
  let pillMode = 'idle';
  // Motion (see "v0.6 motion" in island.css).
  const SIZE_MS = 320; // the panel's glide to a new frame (--size-dur in island.css)
  const LEAVE_MS = 110; // the old view's fade on a tab switch (.view.is-leaving, 100ms)
  const VIEW_ORDER = [...TABS, 'settings']; // left to right, for the slide direction
  let frameKey = null; // 'classic' | 'large' | 'settings': the frame the panel was last given
  let resizeTimer = null;
  let leaving = null; // the view fading out after a tab switch
  let leaveTimer = null;

  const knownPending = new Set();
  const decisions = new Map(); // pending id -> 'sending' | 'failed'
  const prevStatus = new Map(); // session id -> last seen status
  const doneAt = new Map(); // session id -> local time it turned done
  const errorAt = new Map(); // session id -> local time it turned error
  const permCards = new Map(); // pending id -> card refs
  const sessionCards = new Map(); // session id -> card refs
  const hover = { pill: false, panel: false, bubble: false, tuck: false };
  // tuck (Vortex2): a right-click hides the island; a thin line stays at the top of the screen.
  const TUCK_BACK_MS = 450; // pointing at the line this long brings the island back
  let tucked = false;
  let tuckArmed = false; // the pointer has left the line once since tucking (it is often still there)
  let tuckHoverTimer = null;
  let tuckArmTimer = null;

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
  // strip: the status line on the closed pill ({ color, source, since } | null) and its hold timer.
  let strip = null;
  let stripTimer = null;
  // strip: when a popover or menu last closed; a right-click that only dismissed one must not also
  // collapse the island (the document pointerdown listener closes it before contextmenu fires).
  let popoverClosedAt = 0;
  let notifSig = '';
  let homeNotifSig = '';
  let openMenu = null; // { id, node }
  let lastMarkRead = 0;

  // music search
  let searchSource = null; // 'ytm' | 'spotify' (null: pick from connection state)
  let searchOpen = false; // the Music tab shows the search box instead of the cover and progress
  let searchBusy = false;
  let searchResults = [];
  let searchMessage = null; // { key, params, warn }
  let searchToken = 0;
  let playBusyKey = null; // the search result whose play request is running (no second request meanwhile)

  // file drawer
  const drawerIcons = new Map(); // item id -> validated data URL, or null while asked / when there is none
  let drawerSig = '';
  // launcher: tile icons (id -> data URL, or null while asked), the rebuild signature, the short
  // message under the grid, the tile being dragged to reorder and the button that opened the menu.
  const LAUNCHER_DRAG_TYPE = 'application/x-vortex-launcher';
  const launcherIcons = new Map();
  let launcherSig = '';
  let launcherMessage = null;
  let launcherMessageTimer = null;
  let launcherDragId = null;
  let launcherMenuTrigger = null;
  let drawerMessage = null; // { key, params } shown for a moment in the drawer's bottom line
  let drawerMessageTimer = null;
  let dragActive = false; // files from another app are being dragged over the island
  let dragEndTimer = null;
  let dragOutId = null; // a drawer tile being dragged out (its drag over the island is not a drop)
  // phone: whether the share panel is open (a logical state: collapsing the island or leaving the
  // Drawer only hides it), the QR modules of the last start, a start in progress, its error, and the
  // signature of the QR and the adapter choice last drawn
  let phoneOpen = false;
  let phoneQr = null;
  let phoneBusy = false;
  let phoneStartError = null;
  let phoneQrSig = '';
  let phoneAdapterSig = '';

  // limits
  let limitFlash = null; // {type, level, agent, kind, windowMins, usedPct, resetsAt, until}: a warning (or a renewal) on the pill
  let limitTimer = null;
  let celebrating = false; // celebrate: #island.is-celebrating while Lumo hops
  let celebrateTimer = null;
  let usagePulse = null; // {key, until}: the Limits page row of the latest warning
  let launchCard = null; // launch: {sig, until}: the start-up usage card on the pill
  let usageRefreshBusy = false;
  // status flash: { kind, title, sub, mood, until } on the pill in 'status' mode (timer end and later
  // the screenshot and the phone upload); armLimitTimer clears it.
  let statusFlash = null;
  // timer: the picker's value (set by the user, or from the store's duration when that changes), the
  // wheel accumulators per column, the alarm and the 1 s pill tick while the countdown is on the pill
  const wheel = { h: 0, m: 25 };
  const timerWheelAcc = { h: 0, m: 0 };
  let wheelFromMs = null; // the store duration the wheel was last set from
  const alarm = { count: 0, timer: null, active: false };
  let alarmAckAt = 0; // a click that silenced the alarm: a double-click right after opens the timer tab
  let pillTickTimer = null;
  let presetSig = '';
  let slBusy = false; // the status-line tap is being connected or disconnected
  let slOffer = false; // install refused because there is no status line yet: offer to add one
  let slNotCommand = false; // install refused because the status line is not a command
  let thresholdErrorRow = -1; // the threshold row whose last step was refused
  let todaySig = '';

  // keyboard Y / N on the oldest permission card (only while the island window has focus)
  let keysArmedAt = 0; // restarts whenever the window gains focus
  let keysForced = false; // smoke: show the key hints and treat the window as focused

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
      codexConnect: resolved({ error: 'unavailable' }), codexDisconnect: resolved({ error: 'unavailable' }),
      statuslineConnect: resolved({ error: 'unavailable' }), statuslineDisconnect: resolved({ error: 'unavailable' }),
      usageRefresh: resolved(null),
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
      launchAtLogin: false, shortcut: 'Control+Alt+V', screenshotShortcut: 'Control+Alt+S',
      weatherCity: null, weatherAutoLocation: true, pcNotifications: true, notificationContent: true,
      focusMode: false, mutedApps: [], spotifyClientId: '', effects: true, alwaysAnimate: true, islandSize: 'classic', uiScale: 100, askModel: 'default',
      pillDate: 'short', theme: 'formal', themeAccent: 'azure',
      // limits
      limitAlerts: true, limitThresholds: [60, 80, 90], lumoSleepAt: 90, codexUsage: true, statuslineTapInstalled: false,
      // renew
      limitRenewDays: [2, 1], limitRenewHourAlert: false,
      launchSummary: true, // launch:
      timerFocus: false, // timer:
      clipboardPaused: false, clipboardAutoClear: 'never', // clipboard:
      hiddenTabs: [], // tabs:
      batteryIndicator: true, // battery:
      autoUpdateCheck: true // update:
    }, src.settings || {});
    if (!CLIP_AUTO_CLEAR.includes(settings.clipboardAutoClear)) settings.clipboardAutoClear = 'never';
    if (typeof settings.screenshotShortcut !== 'string') settings.screenshotShortcut = ''; // shot:
    // tabs: only real tab ids, never Home
    settings.hiddenTabs = TABS.filter((id) => id !== 'home' && arr(settings.hiddenTabs).includes(id));
    if (!validThresholds(settings.limitThresholds)) settings.limitThresholds = [60, 80, 90];
    if (!validRenewDays(settings.limitRenewDays)) settings.limitRenewDays = [2, 1];
    if (!Number.isInteger(settings.lumoSleepAt) || settings.lumoSleepAt < 50 || settings.lumoSleepAt > 100) settings.lumoSleepAt = 90;
    if (!Array.isArray(settings.mutedApps)) settings.mutedApps = [];
    const connection = Object.assign({ installed: false, upToDate: false, port: null, error: null }, src.connection || {});
    connection.codex = normCodexConnection(connection.codex);
    connection.statusline = normStatuslineConnection(connection.statusline);
    return {
      sessions: Array.isArray(src.sessions) ? src.sessions.filter(Boolean) : [],
      pending: Array.isArray(src.pending) ? src.pending.filter(Boolean) : [],
      history: Array.isArray(src.history) ? src.history.filter(Boolean) : [],
      settings,
      connection,
      expanded: src.expanded,
      locale: typeof src.locale === 'string' ? src.locale : null,
      shortcutError: src.shortcutError === 'taken' || src.shortcutError === 'invalid' ? src.shortcutError : null,
      shortcutErrors: normShortcutErrors(src.shortcutErrors), // shot:
      shotError: Object.hasOwn(SHOT_ERROR_KEYS, src.shotError) ? src.shotError : null, // shot:
      media: normMedia(src.media),
      volume: normVolume(src.volume),
      weather: normWeather(src.weather),
      notifications: normNotifications(src.notifications),
      ytmusic: { status: YTM_STATUSES.includes(src.ytmusic && src.ytmusic.status) ? src.ytmusic.status : 'unknown' },
      spotify: normSpotify(src.spotify),
      drawer: normDrawer(src.drawer),
      limits: normLimits(src.limits, settings),
      timer: normTimer(src.timer), // timer:
      clipboard: normClipboard(src.clipboard), // clipboard:
      notes: normNotes(src.notes), // notes:
      ask: normAsk(src.ask), // ask (Vortex2)
      replyWaiting: (Array.isArray(src.replyWaiting) ? src.replyWaiting : []).filter((x) => typeof x === 'string').slice(0, 50), // reply (Vortex2)
      phone: normPhone(src.phone), // phone:
      launcher: normLauncher(src.launcher), // launcher:
      update: normUpdate(src.update), // update:
      loginItem: normLoginItem(src.loginItem) // startup:
    };
  }

  // startup: Windows' real Run entry state from main (booleans; the error code whitelisted).
  function normLoginItem(x) {
    const l = isObj(x) ? x : {};
    return {
      supported: l.supported !== false,
      on: l.on === true,
      blocked: l.blocked === true,
      error: l.error === 'failed' ? 'failed' : null
    };
  }

  // update: the release check from main (§U.4) with every field whitelisted.
  function updateVersion(v) {
    return typeof v === 'string' && v.length <= 32 && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v) ? v : null;
  }
  function normUpdate(x) {
    const phases = ['idle', 'checking', 'available', 'downloading', 'ready', 'error'];
    const errors = ['offline', 'rate-limited', 'no-release', 'bad-release', 'download', 'verify', 'blocked'];
    const u = isObj(x) ? x : {};
    const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    let latest = null;
    if (isObj(u.latest) && updateVersion(u.latest.version)) {
      latest = {
        version: u.latest.version,
        pageUrl: typeof u.latest.pageUrl === 'string' && u.latest.pageUrl.startsWith('https://github.com/') ? u.latest.pageUrl : null,
        publishedAt: typeof u.latest.publishedAt === 'string' ? u.latest.publishedAt.slice(0, 40) : null
      };
    }
    const p = isObj(u.progress) ? u.progress : null;
    const received = p ? fin(p.received) : null;
    const total = p ? fin(p.total) : null;
    return {
      enabled: u.enabled !== false,
      current: updateVersion(u.current) || '',
      packaged: u.packaged === true,
      phase: phases.includes(u.phase) ? u.phase : 'idle',
      lastCheckAt: fin(u.lastCheckAt),
      latest,
      available: u.available === true && Boolean(latest),
      dismissed: u.dismissed === true,
      progress: received !== null && total > 0 ? { received: Math.max(0, received), total } : null,
      installing: u.installing === true,
      error: errors.includes(u.error) ? u.error : null
    };
  }

  // launcher: the pinned entries with every field checked; at most 24.
  function normLauncher(x) {
    const l = isObj(x) ? x : {};
    const kinds = ['app', 'shortcut', 'folder', 'file'];
    const items = arr(l.items)
      .filter((it) => isObj(it) && typeof it.id === 'string' && /^[0-9a-f]{6,32}$/.test(it.id) && typeof it.name === 'string' && it.name)
      .slice(0, LAUNCHER_MAX)
      .map((it) => ({
        id: it.id,
        name: it.name.slice(0, 60),
        path: str(it.path).slice(0, 1024),
        kind: kinds.includes(it.kind) ? it.kind : 'file',
        missing: it.missing === true
      }));
    return { available: l.available === true, max: LAUNCHER_MAX, items };
  }

  // notes: the notes (§1.2) with every field checked; at most 200, each text at most 4 KB.
  function normNotes(x) {
    const n = isObj(x) ? x : {};
    const items = arr(n.items)
      .filter((it) => isObj(it) && typeof it.id === 'string' && /^[0-9a-f]{6,32}$/.test(it.id) && typeof it.text === 'string' && it.text)
      .slice(0, NOTES_MAX)
      .map((it) => ({
        id: it.id,
        text: it.text.slice(0, NOTES_MAX_TEXT),
        pinned: it.pinned === true,
        createdAt: Number.isFinite(it.createdAt) ? it.createdAt : 0,
        updatedAt: Number.isFinite(it.updatedAt) ? it.updatedAt : 0
      }));
    return { items };
  }

  // phone: the share's state (§1.2) with every field checked. The URL must be the share's own shape
  // (http, an IPv4, a port and the 32-hex token path), or the panel shows none.
  function normPhone(x) {
    const p = isObj(x) ? x : {};
    const ip = (v) => (typeof v === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(v) ? v : null);
    const count = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
    const adapters = arr(p.adapters)
      .filter((a) => isObj(a) && ip(a.address))
      .slice(0, 16)
      .map((a) => ({ name: str(a.name).slice(0, 64) || a.address, address: a.address }));
    const up = isObj(p.upload) && p.upload.active === true
      ? { active: true, name: str(p.upload.name).slice(0, 200), received: count(p.upload.received), total: count(p.upload.total) }
      : null;
    const running = p.running === true;
    const url = running && typeof p.url === 'string' && /^http:\/\/\d{1,3}(\.\d{1,3}){3}:\d{1,5}\/s\/[0-9a-f]{32}\/$/.test(p.url) ? p.url : null;
    return {
      available: p.available === true,
      running,
      url,
      host: ip(p.host),
      port: Number.isInteger(p.port) ? p.port : null,
      adapters,
      chosen: ip(p.chosen),
      expiresAt: Number.isFinite(p.expiresAt) ? p.expiresAt : null,
      upload: up,
      requests: Math.round(count(p.requests)),
      error: ['no-lan', 'listen-failed', 'address-lost'].includes(p.error) ? p.error : null
    };
  }

  // clipboard: the history rows (§1.2) with every field checked; no text or image bytes ever arrive here.
  function normClipboard(x) {
    const c = isObj(x) ? x : {};
    const items = arr(c.items)
      .filter((it) => isObj(it) && typeof it.id === 'string' && /^[0-9a-f]{6,32}$/.test(it.id) && CLIP_KINDS.includes(it.kind))
      .slice(0, CLIP_MAX_ITEMS)
      .map((it) => ({
        id: it.id,
        kind: it.kind,
        preview: str(it.preview).slice(0, 400),
        size: Number.isFinite(it.size) && it.size >= 0 ? it.size : 0,
        pinned: it.pinned === true,
        createdAt: Number.isFinite(it.createdAt) ? it.createdAt : 0,
        hasThumb: it.hasThumb === true,
        source: it.source === 'screenshot' ? 'screenshot' : 'clipboard'
      }));
    return { available: c.available === true, paused: c.paused === true, items };
  }

  // timer: the store's state (§1.2) with every field checked; a running entry without an end is idle.
  function normTimer(x) {
    const s = isObj(x) ? x : {};
    const fin = (v) => (Number.isFinite(v) ? v : null);
    const durationMs = Number.isFinite(s.durationMs) && s.durationMs > 0 ? s.durationMs : TIMER_DEFAULT_MS;
    const endAt = fin(s.endAt);
    let status = TIMER_STATUSES.includes(s.status) ? s.status : 'idle';
    if (status === 'running' && endAt === null) status = 'idle';
    const presets = Array.isArray(s.presets) && s.presets.length >= 1 && s.presets.length <= 6 &&
      s.presets.every((n) => Number.isInteger(n) && n >= 1 && n <= TIMER_MAX_MIN) ? s.presets.slice() : TIMER_PRESETS.slice();
    return {
      available: isObj(x),
      status,
      durationMs,
      endAt,
      remainingMs: Math.max(0, Number.isFinite(s.remainingMs) ? s.remainingMs : durationMs),
      presets,
      finishedAt: fin(s.finishedAt),
      focusRestore: typeof s.focusRestore === 'boolean' ? s.focusRestore : null
    };
  }

  // limits: three integers 5..100, strictly ascending.
  function validThresholds(v) {
    return Array.isArray(v) && v.length === 3 &&
      v.every((n, i) => Number.isInteger(n) && n >= 5 && n <= 100 && (i === 0 || n > v[i - 1]));
  }

  // renew: 1..3 unique integers, each 1..3 (days before the weekly renewal).
  function validRenewDays(v) {
    return Array.isArray(v) && v.length >= 1 && v.length <= 3 && new Set(v).size === v.length &&
      v.every((n) => Number.isInteger(n) && n >= 1 && n <= 3);
  }

  // renew: [3, 1] from the main choice (max) and the "also 1 day" switch; 1 day alone is [1].
  function composeRenewDays(main, dayOne) {
    const top = [1, 2, 3].includes(main) ? main : 2;
    if (top === 1) return [1];
    return dayOne ? [top, 1] : [top];
  }

  // renew: "2 days" / "1 day" / "1 hour" for a reminder step id.
  function renewLeftText(left) {
    if (left === 'd1') return t('dur.dayOne');
    if (left === 'h1') return t('dur.hourOne');
    return t('dur.days', { n: left === 'd3' ? 3 : 2 });
  }

  // limits: the status-line tap block of state.connection.
  function normStatuslineConnection(c) {
    const src = isObj(c) ? c : {};
    return {
      installed: src.installed === true,
      upToDate: src.upToDate !== false,
      hadOriginal: src.hadOriginal === true,
      error: typeof src.error === 'string' && src.error ? src.error : null
    };
  }

  function normLimitWindow(w) {
    if (!isObj(w) || !Number.isFinite(w.usedPct)) return null;
    const kinds = ['fiveHour', 'weekly', 'days', 'spend'];
    return {
      kind: kinds.includes(w.kind) ? w.kind : 'days',
      usedPct: Math.min(100, Math.max(0, w.usedPct)),
      resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null,
      windowMins: Number.isFinite(w.windowMins) ? w.windowMins : null
    };
  }

  function normAgentUsage(agent, a) {
    const src = isObj(a) ? a : {};
    return {
      agent,
      status: typeof src.status === 'string' && src.status ? src.status : (agent === 'claude' ? 'no-data' : 'off'),
      plan: typeof src.plan === 'string' && src.plan ? src.plan : null,
      blocked: src.blocked === true,
      fiveHour: normLimitWindow(src.fiveHour),
      weekly: normLimitWindow(src.weekly),
      other: arr(src.other).map(normLimitWindow).filter(Boolean).slice(0, 8),
      updatedAt: Number.isFinite(src.updatedAt) ? src.updatedAt : null,
      checkedAt: Number.isFinite(src.checkedAt) ? src.checkedAt : null
    };
  }

  // limits: usage per agent, the peak window, Lumo's sleep and the thresholds.
  function normLimits(l, settings) {
    const src = isObj(l) ? l : {};
    const usage = isObj(src.usage) ? src.usage : {};
    const peak = isObj(src.peak) && Number.isFinite(src.peak.usedPct) && normLimitWindow(src.peak.window)
      ? { agent: src.peak.agent === 'codex' ? 'codex' : 'claude', window: normLimitWindow(src.peak.window), usedPct: src.peak.usedPct }
      : null;
    const sleep = isObj(src.sleep) ? src.sleep : {};
    const reason = isObj(sleep.reason) ? sleep.reason : null;
    const stale = isObj(src.stale) ? src.stale : {};
    return {
      usage: { claude: normAgentUsage('claude', usage.claude), codex: normAgentUsage('codex', usage.codex) },
      peak,
      sleep: {
        sleeping: sleep.sleeping === true,
        wakeAt: Number.isFinite(sleep.wakeAt) ? sleep.wakeAt : null,
        reason: reason ? {
          agent: reason.agent === 'codex' ? 'codex' : 'claude',
          kind: typeof reason.kind === 'string' ? reason.kind : null,
          windowMins: Number.isFinite(reason.windowMins) ? reason.windowMins : null,
          usedPct: Number.isFinite(reason.usedPct) ? reason.usedPct : null,
          blocked: reason.blocked === true
        } : null
      },
      thresholds: validThresholds(src.thresholds) ? src.thresholds.slice() : settings.limitThresholds.slice(),
      sleepAt: Number.isInteger(src.sleepAt) ? src.sleepAt : settings.lumoSleepAt,
      stale: { claude: stale.claude === true, codex: stale.codex === true },
      today: normToday(src.today),
      pace: normPace(src.pace),
      chart: normChart(src.chart)
    };
  }

  // pace: per agent, the estimate of the primary window (verdict whitelist, finite numbers) or null.
  function normPace(p) {
    const src = isObj(p) ? p : {};
    const verdicts = Pace ? Pace.VERDICTS : ['fits', 'runsOut', 'unknown'];
    const one = (x) => {
      if (!isObj(x) || !verdicts.includes(x.verdict)) return null;
      return {
        kind: typeof x.kind === 'string' ? x.kind : null,
        windowMins: Number.isFinite(x.windowMins) ? x.windowMins : null,
        resetsAt: Number.isFinite(x.resetsAt) ? x.resetsAt : null,
        verdict: x.verdict,
        ratePerDay: Number.isFinite(x.ratePerDay) ? x.ratePerDay : null,
        sparePct: Number.isFinite(x.sparePct) ? Math.max(0, Math.round(x.sparePct)) : null,
        runsOutAt: Number.isFinite(x.runsOutAt) ? x.runsOutAt : null
      };
    };
    return { claude: one(src.claude), codex: one(src.codex) };
  }

  // chart: per agent, exactly seven local days (oldest first) or null when there is no history.
  function normChart(c) {
    const src = isObj(c) ? c : {};
    const one = (list) => {
      if (!Array.isArray(list) || list.length !== 7) return null;
      const days = list.map((d) => {
        if (!isObj(d) || typeof d.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return null;
        const pct = Number.isFinite(d.pct) ? Math.max(0, Math.round(d.pct * 10) / 10) : 0;
        return { day: d.day, pct, empty: d.empty === true };
      });
      return days.every(Boolean) ? days : null;
    };
    return { claude: one(src.claude), codex: one(src.codex) };
  }

  // The daily summary: per agent, sessions with a prompt, Vortex approvals and active time.
  function normToday(d) {
    const src = isObj(d) ? d : {};
    const one = (a) => {
      const x = isObj(a) ? a : {};
      const n = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
      return { sessions: n(x.sessions), allowed: n(x.allowed), denied: n(x.denied), activeMs: n(x.activeMs) };
    };
    return { claude: one(src.claude), codex: one(src.codex) };
  }

  // Codex: the hook connection block of state.connection.
  function normCodexConnection(c) {
    const src = isObj(c) ? c : {};
    const trusts = ['trusted', 'untrusted', 'modified', 'managed', 'unknown', 'codex-missing'];
    return {
      installed: src.installed === true,
      upToDate: src.upToDate !== false,
      trust: trusts.includes(src.trust) ? src.trust : 'unknown',
      error: typeof src.error === 'string' && src.error ? src.error : null
    };
  }

  function normDrawer(d) {
    const src = isObj(d) ? d : {};
    const items = arr(src.items)
      .filter((x) => isObj(x) && typeof x.id === 'string' && x.id)
      .slice(0, 60)
      .map((x) => ({
        id: x.id,
        name: str(x.name) || '?',
        path: str(x.path),
        size: Number.isFinite(x.size) && x.size >= 0 ? x.size : null,
        kind: x.kind === 'dir' ? 'dir' : 'file',
        addedAt: num(x.addedAt, 0),
        missing: x.missing === true
      }));
    return { available: src.available !== false, items };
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

  // Codex: which agent a session, permission or history entry belongs to.
  function agentOf(x) {
    return x && x.agent === 'codex' ? 'codex' : 'claude';
  }

  function agentName(x) {
    return t(agentOf(x) === 'codex' ? 'agent.codex' : 'agent.claude');
  }

  // Sessions from both agents are open: names on the pill say whose they are.
  function mixedAgents() {
    let claude = false;
    let codex = false;
    for (const s of state.sessions) {
      if (agentOf(s) === 'codex') codex = true;
      else claude = true;
    }
    return claude && codex;
  }

  function pillProject(s) {
    return mixedAgents() && s ? agentName(s) + ' · ' + projectName(s) : projectName(s);
  }

  // The small agent badge on session, permission and history rows.
  function agentChip() {
    return make('span', 'agent-chip');
  }

  function setAgentChip(node, x) {
    const agent = agentOf(x);
    node.className = 'agent-chip agent-chip--' + agent;
    setText(node, agentName(x));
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

  // Top strip date: "Tue 3 Nov 2026" / "3 Kas 2026 Sal".
  // The year is left out when the top strip is short of room (the Classic size), so the tab title
  // keeps its full width.
  function stripDate(date, withYear = true) {
    try {
      const opts = { weekday: 'short', day: 'numeric', month: 'short' };
      if (withYear) opts.year = 'numeric';
      return new Intl.DateTimeFormat(intlLocale(), opts)
        .format(date)
        .replace(/,/g, '');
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
    const p = state.connection.port || state.settings.port || 47941;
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
    dom.clipSearchInput.placeholder = t('clip.search'); // clipboard:
    // notes: the new-note box says how it works (Enter saves, Shift+Enter adds a line)
    dom.noteNew.placeholder = t('notes.placeholder');
    dom.askInput.placeholder = t('ask.placeholder'); // ask (Vortex2)
    dom.askInput.setAttribute('aria-label', t('ask.placeholder'));
    dom.noteNew.setAttribute('aria-label', t('notes.placeholder'));
    dom.noteSearchInput.placeholder = t('notes.search');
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
    // Read by shader.js: a window hidden from the tray stops its effects (main sends visible).
    dom.island.dataset.visible = effective.visible === false ? 'false' : 'true';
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
    // focus: a finished or failed agent does not flash the pill (its dot and lists still update).
    const quiet = state.settings.focusMode === true;
    if (session.status === 'error') return !quiet && flashing(errorAt, session, now) ? 'error' : 'idle';
    if (session.status === 'done') return !quiet && flashing(doneAt, session, now) ? 'done' : 'idle';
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
    return !expanded && !s.focusMode && s.pcNotifications !== false && state.pending.length === 0;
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
      drawerSig = '';
    }
    const top = primary();
    const tone = top ? top.tone : 'idle';
    // tuck (Vortex2): a permission or a waiting agent needs the user: the island comes back by itself.
    if (tucked && (state.pending.length || tone === 'waiting')) {
      setTucked(false);
      return;
    }
    const mode = computeMode(tone);
    pillMode = mode;
    dom.island.dataset.mode = mode;
    dom.island.dataset.tone = mode === 'claude' ? tone : 'idle';
    // limits: the warning ring's colour (CSS draws it only in limit mode).
    // renew: a renewal reminder gets its own (calm) ring colour instead of a level; celebrate: a
    // renewal is "renewed" (a green ring) and the island hops for a moment.
    if (mode === 'limit' && limitFlash) {
      dom.island.dataset.alert = limitFlash.type === 'renew' ? 'renew'
        : limitFlash.type === 'renewed' ? 'renewed' : String(limitFlash.level);
    }
    else delete dom.island.dataset.alert;
    dom.island.classList.toggle('is-celebrating', celebrating);
    dom.island.dataset.fx = state.settings.effects === false ? 'off' : 'on'; // read by shader.js
    syncLux(tone, mode); // lux (Vortex2)
    // theme: on #island (scoped rules, read by shader.js) and on <html> (page-level tokens).
    const theme = themeName();
    dom.island.dataset.theme = theme;
    if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
    // theme: the Vivid accent, on both nodes too (CSS tokens and the shader palette).
    const accent = accentName();
    dom.island.dataset.accent = accent;
    if (document.documentElement.dataset.accent !== accent) document.documentElement.dataset.accent = accent;
    dom.island.dataset.focus = state.settings.focusMode === true ? 'on' : 'off';
    dom.island.dataset.size = islandSize();
    syncFrame();
    // Also for shader.js; set on every render so it never stays 'true' after the music has gone.
    const song = featured();
    dom.island.dataset.playing = String(Boolean(song && song.status === 'playing'));
    renderPill(top, tone, mode);
    renderStrip(tone); // strip: under every compact mode (CSS hides it in peek and while expanded)
    renderHeader(tone);
    renderTabs();
    // The focus switch also sits in the Notifications header: keep every switch in step.
    renderSwitches();
    if (expanded) renderPanel();
    syncKeysLive();
    scheduleDoneExpiry();
    renderTimerBubble(); // bubble (Vortex2)
    syncPillTick(); // timer: the countdown on the closed pill moves every second
  }

  // Pill priority: permission > agent waiting > user volume OSD > limit warning > status flash
  // (timer end) > launch card > agent working > notification peek > volume OSD > done/error flash >
  // running timer > music > idle. A volume change the user makes with the wheel on the pill shows
  // above a working agent (but never above a permission), so the wheel always has feedback.
  function computeMode(tone) {
    if (testForcedMode) return testForcedMode;
    const now = Date.now();
    if (state.pending.length || tone === 'waiting') return 'claude';
    const osd = state.volume.available && now < osdUntil;
    if (osd && osdUser) return 'osd';
    if (limitFlash && now < limitFlash.until) return 'limit';
    if (statusFlash && now < statusFlash.until) return 'status';
    if (launchCard && now < launchCard.until) return 'summary'; // launch:
    if (tone === 'working') return 'claude';
    if (peekCurrent) return 'peek';
    if (osd) return 'osd';
    if (tone === 'done' || tone === 'error') return 'claude';
    // timer: playing music takes the pill; the countdown stays as the ring around the cover art
    if (musicVisible(now)) return 'music';
    if (timerActive()) return 'idle';
    return 'idle';
  }

  function renderPill(top, tone, mode) {
    dom.pillBadge.hidden = true;
    renderTimerRing(); // timer: data-timer and the ring's progress, in every pill mode
    if (mode !== 'claude') dom.pillSub.classList.remove('has-timer'); // timer: only the agent line carries it
    let label = '';
    if (mode === 'claude') label = renderClaudePill(top, tone);
    else if (mode === 'limit') label = renderLimitPill();
    else if (mode === 'status') label = renderStatusPill();
    else if (mode === 'summary') label = renderSummaryPill();
    else if (mode === 'music') label = renderMusicPill();
    else if (mode === 'osd') label = renderOsdPill();
    else if (mode === 'peek') label = renderPeekPill();
    else label = renderIdlePill();
    const pct = renderPillPct(mode);
    // strip: screen readers hear the strip state (the strip itself is aria-hidden).
    dom.pill.setAttribute('aria-label', [label, pct, stripLabel(tone)].filter(Boolean).join(' · '));
    sizePill(mode);
  }

  // ---------- strip: the status line on the closed pill ----------

  // strip: the pill's aria-label suffix per colour (a map, so the i18n test sees every key).
  const STRIP_KEYS = {
    idle: 'strip.idle', green: 'strip.green', red: 'strip.red', blue: 'strip.blue', amber: 'strip.amber', accent: 'strip.accent'
  };

  // strip: the colour the CSS sees. While a permission is pending or the primary tone is waiting the
  // strip is amber regardless of the stored event: the waiting colour follows the live state and is
  // never stored, so answering the request in the terminal removes the amber at once and the stored
  // colour (if any) shows again.
  function stripColor(tone) {
    if (stripWaiting(tone)) return 'amber';
    return strip ? strip.color : 'idle';
  }

  // strip: a pending permission or a waiting agent paints the live amber.
  function stripWaiting(tone) {
    const liveTone = tone === undefined ? (primary() || { tone: 'idle' }).tone : tone;
    return state.pending.length > 0 || liveTone === 'waiting';
  }

  function renderStrip(tone) {
    dom.island.dataset.strip = stripColor(tone);
    renderTuck(tone);
  }

  // ---------- tuck (Vortex2): the thin line left at the top of the screen ----------

  // tuck: what the line shows. A question / permission (amber) first, then the strip's stored event
  // (green done, red error, blue message, accent time's up), then a working agent (orange), then the
  // running timer (purple, filling up), else plain white.
  function tuckColor(tone) {
    const liveTone = tone === undefined ? (primary() || { tone: 'idle' }).tone : tone;
    if (stripWaiting(liveTone)) return 'amber';
    if (strip) return strip.color;
    if (liveTone === 'working') return 'working';
    if (timerActive()) return 'timer';
    return 'idle';
  }

  function renderTuck(tone) {
    const color = tuckColor(tone);
    dom.tuck.dataset.color = color;
    const tm = state.timer;
    const fill = color === 'timer' && tm.durationMs > 0 ? clamp(1 - timerRemaining() / tm.durationMs, 0, 1) : 1;
    dom.tuck.style.setProperty('--tuck-fill', fill.toFixed(3));
  }

  function setTucked(on) {
    const value = Boolean(on);
    if (value === tucked) return;
    if (value && expanded) setExpanded(false);
    tucked = value;
    clearTimeout(tuckHoverTimer);
    tuckHoverTimer = null;
    clearTimeout(tuckArmTimer);
    tuckArmed = false;
    if (value) {
      // No typing into a hidden page.
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      // Right after the right-click the pointer is often on the line: it must leave it once first.
      tuckArmTimer = setTimeout(() => {
        tuckArmTimer = null;
        if (tucked && !hover.tuck) tuckArmed = true;
      }, 400);
    }
    hover.pill = false;
    hover.panel = false;
    hover.bubble = false;
    dom.island.classList.toggle('is-tucked', value);
    document.body.classList.toggle('is-tucked', value);
    shapeAnimUntil = 0; // the shape follows the line (or the pill) at once, never the whole window
    lastHitRects = '';
    syncInteractive();
    render();
    reportHitRects();
  }

  function bindTuckEvents() {
    const back = () => {
      clearTimeout(tuckHoverTimer);
      tuckHoverTimer = null;
      if (!tucked || !tuckArmed) return;
      tuckHoverTimer = setTimeout(() => {
        tuckHoverTimer = null;
        if (tucked && hover.tuck) setTucked(false);
      }, TUCK_BACK_MS);
    };
    dom.tuck.addEventListener('pointerenter', () => {
      hover.tuck = true;
      syncInteractive();
      back();
    });
    dom.tuck.addEventListener('pointermove', () => {
      if (!tuckHoverTimer) back();
    });
    dom.tuck.addEventListener('pointerleave', () => {
      hover.tuck = false;
      clearTimeout(tuckHoverTimer);
      tuckHoverTimer = null;
      if (tucked) tuckArmed = true;
      syncInteractive();
    });
    dom.tuck.addEventListener('click', () => { if (tucked) setTucked(false); });
    dom.tuck.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ---------- bubble (Vortex2): the small timer island next to the closed pill ----------

  function bubbleShown() {
    return timerActive() && !expanded && !tucked;
  }

  function renderTimerBubble() {
    const on = bubbleShown();
    dom.island.classList.toggle('has-bubble', on);
    dom.timerBubble.setAttribute('aria-hidden', on ? 'false' : 'true');
    dom.timerBubble.tabIndex = on ? 0 : -1;
    if (!on) {
      hover.bubble = false;
      return;
    }
    const time = timerText(timerRemaining());
    setText(dom.timerBubbleTime, time);
    dom.timerBubble.dataset.state = state.timer.status;
    dom.timerBubble.setAttribute('aria-label', t(state.timer.status === 'paused' ? 'timer.pausedLabel' : 'timer.pillLabel', { time }));
  }

  // battery: a stored event from one of these sources names itself instead of the colour's default
  // text (a pending permission's amber still reads strip.amber). Written out for the i18n test.
  const STRIP_SOURCE_KEYS = { 'battery-low': 'strip.batteryLow', 'battery-critical': 'strip.batteryCritical', update: 'strip.update' };

  function stripLabel(tone) {
    const color = stripColor(tone);
    const own = strip && !stripWaiting(tone) && strip.color === color && Object.hasOwn(STRIP_SOURCE_KEYS, strip.source)
      ? STRIP_SOURCE_KEYS[strip.source] : null;
    return t('strip.label', { state: t(own || STRIP_KEYS[color] || STRIP_KEYS.idle) });
  }

  // strip: a new event while the island is closed. An open panel already shows the event, so the
  // strip reports only what happened while the island was closed. A newer event always wins and
  // restarts the hold (STRIP_HOLD_MS, 30 s); opening the island clears it.
  // battery: returns false when the event was not applied (the island is open), true otherwise.
  function setStrip(ev) {
    if (expanded) return false;
    strip = StripEvents.reduceStrip(strip, ev, Date.now());
    clearTimeout(stripTimer);
    stripTimer = setTimeout(() => {
      stripTimer = null;
      strip = StripEvents.expireStrip(strip, Date.now());
      renderStrip();
    }, StripEvents.STRIP_HOLD_MS + 30);
    renderStrip();
    return true;
  }

  function clearStrip() {
    strip = null;
    clearTimeout(stripTimer);
    stripTimer = null;
    renderStrip();
  }

  // ---------- battery: the glyph on the closed pill and Home, and the low-battery strip ----------

  let battery = null; // battery: the last reading { pct, charging }, or null (no battery / nothing to show)
  let batteryArmed = { low: true, critical: true }; // battery: which thresholds may still fire
  // battery: undefined = the real API drives the readings; anything else is a smoke / demo value.
  let batteryOverride = (SMOKE || DEMO) ? null : undefined;

  // battery: subscribes to the Battery Status API once. Smoke and demo never do: the PC's live
  // percent would change the auto-sized pill from run to run and could fire a start-up strip.
  function initBattery() {
    if (SMOKE || DEMO) return;
    if (typeof navigator.getBattery !== 'function') return;
    navigator.getBattery().then((m) => {
      const update = () => onBattery(Battery.readBattery(m));
      m.addEventListener('levelchange', update);
      m.addEventListener('chargingchange', update);
      update();
    }).catch(() => onBattery(null));
  }

  function onBattery(reading) {
    if (batteryOverride !== undefined) return;
    battery = reading;
    checkBattery();
    render();
  }

  // battery: a crossing colours the strip through setStrip (30 s hold, closed island only). One that
  // happens while the island is open is not applied, so it stays armed and shows on collapse.
  function checkBattery() {
    const r = Battery.batteryAlert(batteryArmed, battery);
    if (r.color) {
      const applied = setStrip({ color: r.color, source: r.color === 'red' ? 'battery-critical' : 'battery-low' });
      if (applied) batteryArmed = r.armed;
    } else {
      batteryArmed = r.armed;
    }
  }

  function batteryShown() {
    return Boolean(battery) && state.settings.batteryIndicator !== false;
  }

  // battery: writes the glyph (fill, level colour, bolt) into one of the two nodes.
  function paintBattery(node) {
    node.style.setProperty('--bat-fill', (clamp(battery.pct, 0, 100) / 100).toFixed(2));
    node.dataset.level = Battery.batteryLevelClass(battery);
    node.dataset.charging = String(battery.charging === true);
  }

  function batterySpoken() {
    return t(battery.charging ? 'battery.charging' : 'battery.label', { pct: battery.pct });
  }

  // battery: the idle pill's glyph; returns its spoken text ('' when hidden). sizePill may add
  // .is-tight afterwards when the pill is too wide, so every render starts without it.
  function renderBattery() {
    const show = batteryShown();
    dom.pillBattery.hidden = !show;
    dom.pillBattery.classList.remove('is-tight', 'is-out');
    if (!show) return '';
    paintBattery(dom.pillBattery);
    setText(dom.pillBattery.querySelector('.pill__battery-text'), t('battery.pct', { pct: battery.pct }));
    return batterySpoken();
  }

  // battery: the Home header chip (rendered with the header, whatever the pill shows). The glyph
  // only; the percent is in its tooltip and spoken label.
  function renderBatteryChip() {
    const show = batteryShown();
    dom.chipBattery.hidden = !show;
    if (!show) return;
    paintBattery(dom.chipBattery);
    const label = batterySpoken();
    dom.chipBattery.title = label;
    dom.chipBattery.setAttribute('aria-label', label);
  }

  // ---------- timer: the focus timer (tab, countdown on the pill, alarm) ----------

  // timer: running or paused (the countdown owns the clock's place on the pill).
  function timerActive() {
    const s = state.timer.status;
    return s === 'running' || s === 'paused';
  }

  // timer: the time left, live while running (judged by the pill clock, which smoke pins), never < 0.
  function timerRemaining() {
    const tm = state.timer;
    if (tm.status === 'running' && tm.endAt != null) return Math.max(0, tm.endAt - clockNow().getTime());
    return Math.max(0, tm.remainingMs);
  }

  // timer: "17:42", or "1:05:09" from one hour; a running second counts as a whole one, so the
  // display starts at the full duration and shows 00:01 until the very end.
  function timerText(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const two = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + two(m) + ':' + two(s) : two(m) + ':' + two(s);
  }

  // timer: data-timer (running / paused) and the progress the ring around Lumo shows, set in every
  // pill mode so the ring stays in claude mode too.
  function renderTimerRing() {
    if (!timerActive()) {
      delete dom.island.dataset.timer;
      dom.island.style.removeProperty('--timer-pct');
      return;
    }
    const tm = state.timer;
    dom.island.dataset.timer = tm.status;
    const progress = tm.durationMs > 0 ? clamp(1 - timerRemaining() / tm.durationMs, 0, 1) : 0;
    dom.island.style.setProperty('--timer-pct', progress.toFixed(2));
  }

  // timer: the agent line with the time left after it. The activity is ellipsized, never the time.
  function setPillSub(sub, countdown) {
    dom.pillSub.classList.toggle('has-timer', Boolean(countdown));
    if (!countdown) {
      setText(dom.pillSub, sub);
      return;
    }
    const tail = (sub ? ' · ' : '') + countdown;
    const text = dom.pillSub.querySelector('.pill__sub-text');
    const timer = dom.pillSub.querySelector('.pill__timer');
    if (text && timer && text.textContent === sub && dom.pillSub.childElementCount === 2) {
      setText(timer, tail);
      return;
    }
    dom.pillSub.textContent = '';
    dom.pillSub.appendChild(make('span', 'pill__sub-text', sub));
    dom.pillSub.appendChild(make('span', 'pill__timer', tail));
  }

  // status flash: a short card on the pill (title + sub line) with Lumo in the flash's mood.
  function renderStatusPill() {
    const f = statusFlash;
    if (!f) return renderIdlePill();
    setText(dom.pillTitle, f.title);
    setText(dom.pillSub, f.sub);
    lumos.pill.setMood(f.mood === 'idle' ? restMood('idle') : f.mood);
    return [f.title, f.sub].filter(Boolean).join(' — ');
  }

  // timer: the closed pill needs a 1 s tick while the countdown runs on it (the panel has its own).
  function syncPillTick() {
    const want = !expanded && state.timer.status === 'running';
    if (want && !pillTickTimer) {
      pillTickTimer = setInterval(() => {
        if (!expanded) render();
      }, 1000);
    } else if (!want && pillTickTimer) {
      clearInterval(pillTickTimer);
      pillTickTimer = null;
    }
  }

  // timer: the picker's value in minutes, and setting it with hours 0..12, minutes 0..59.
  function wheelMinutes() {
    return wheel.h * 60 + wheel.m;
  }

  function setWheelMinutes(total) {
    const v = clamp(Math.round(total), 0, TIMER_MAX_MIN);
    wheel.h = Math.floor(v / 60);
    wheel.m = v % 60;
  }

  // timer: the store's duration changed (first state, a new start, another window): the wheel shows it.
  function syncWheelFromStore() {
    const ms = state.timer.durationMs;
    if (ms === wheelFromMs) return;
    wheelFromMs = ms;
    setWheelMinutes(Math.round(ms / 60000));
  }

  // timer: one step on a column. Minutes wrap and carry into the hours (0:59 + 1 = 1:00); the whole
  // value stays within 0:00..12:59. Locked while the timer runs or is paused.
  function stepWheel(unit, delta) {
    if (timerActive() || !delta) return;
    syncWheelFromStore();
    if (unit === 'h') wheel.h = clamp(wheel.h + delta, 0, 12);
    else setWheelMinutes(wheelMinutes() + delta);
    renderTimerTab();
  }

  // timer: the mouse wheel on a column, in pixels (lines and pages converted like the volume wheel),
  // one step per 40 px; a flick steps several times, a change of direction starts over.
  function onWheelColumn(e) {
    e.preventDefault();
    const unit = e.currentTarget.dataset.unit;
    if (timerActive()) return;
    const px = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
    const dy = e.deltaY * px;
    if (!dy) return;
    if (timerWheelAcc[unit] && Math.sign(timerWheelAcc[unit]) !== Math.sign(dy)) timerWheelAcc[unit] = 0;
    timerWheelAcc[unit] += dy;
    let steps = 0;
    while (Math.abs(timerWheelAcc[unit]) >= TIMER_WHEEL_PX) {
      const s = timerWheelAcc[unit] < 0 ? 1 : -1; // scrolling up raises the value
      steps += s;
      timerWheelAcc[unit] += s * TIMER_WHEEL_PX;
    }
    if (steps) stepWheel(unit, steps);
  }

  function onWheelKey(e) {
    const unit = e.currentTarget.dataset.unit;
    if (timerActive()) return;
    let delta = 0;
    if (e.key === 'ArrowUp') delta = 1;
    else if (e.key === 'ArrowDown') delta = -1;
    else if (e.key === 'Home') delta = unit === 'h' ? -wheel.h : -wheel.m;
    else if (e.key === 'End') delta = unit === 'h' ? 12 - wheel.h : 59 - wheel.m;
    else return;
    e.preventDefault();
    if (unit === 'm' && (e.key === 'Home' || e.key === 'End')) {
      // Home / End set the minutes alone (no carry into the hours).
      wheel.m = e.key === 'Home' ? 0 : 59;
      renderTimerTab();
      return;
    }
    stepWheel(unit, delta);
  }

  // timer: one picker column. Above the value sits what one step up gives, below what one step down
  // gives (blank at the ends); while the timer runs the column shows the time left instead.
  function writeWheelColumn(col, unit, value, live) {
    const two = (n) => String(n).padStart(2, '0');
    let up = '';
    let down = '';
    if (!live) {
      if (unit === 'h') {
        up = value < 12 ? two(value + 1) : '';
        down = value > 0 ? two(value - 1) : '';
      } else {
        const total = wheelMinutes();
        up = total < TIMER_MAX_MIN ? two((value + 1) % 60) : '';
        down = total > 0 ? two((value + 59) % 60) : '';
      }
    }
    setText(col.querySelector('.wheel__cur'), two(value));
    setText(col.querySelector('.wheel__prev'), up);
    setText(col.querySelector('.wheel__next'), down);
    col.setAttribute('aria-valuenow', String(value));
    col.setAttribute('aria-disabled', String(live));
    col.tabIndex = live ? -1 : 0;
    const name = t(unit === 'h' ? 'timer.hours' : 'timer.minutes');
    const upBtn = col.querySelector('.wheel__arrow--up');
    const downBtn = col.querySelector('.wheel__arrow--down');
    upBtn.disabled = live || !up;
    downBtn.disabled = live || !down;
    const upLabel = t('timer.up', { label: name });
    const downLabel = t('timer.down', { label: name });
    if (upBtn.getAttribute('aria-label') !== upLabel) {
      upBtn.setAttribute('aria-label', upLabel);
      upBtn.title = upLabel;
    }
    if (downBtn.getAttribute('aria-label') !== downLabel) {
      downBtn.setAttribute('aria-label', downLabel);
      downBtn.title = downLabel;
    }
  }

  // timer: the preset chips (built once per language / preset list), pressed when they match the wheel.
  function renderTimerPresets(locked) {
    const presets = state.timer.presets;
    const sig = lang + '|' + presets.join(',');
    if (sig !== presetSig) {
      presetSig = sig;
      clear(dom.timerPresets);
      for (const n of presets) {
        const b = make('button', 'pchip', t('timer.preset', { n }));
        b.type = 'button';
        b.dataset.preset = String(n);
        dom.timerPresets.appendChild(b);
      }
    }
    const total = wheelMinutes();
    for (const b of dom.timerPresets.querySelectorAll('[data-preset]')) {
      b.setAttribute('aria-pressed', String(!locked && Number(b.dataset.preset) === total));
      b.disabled = locked;
    }
  }

  // timer: the whole tab. Called by renderPanel and the panel's 1 s tick.
  function renderTimerTab() {
    const tm = state.timer;
    syncWheelFromStore();
    const live = timerActive();
    dom.timerWheel.classList.toggle('is-locked', live);
    dom.timerWheel.classList.toggle('is-live', live);
    dom.timerWheel.classList.toggle('is-paused', tm.status === 'paused');
    let hours = wheel.h;
    let minutes = wheel.m;
    let secs = null;
    if (live) {
      const left = Math.max(0, Math.ceil(timerRemaining() / 1000));
      hours = Math.floor(left / 3600);
      minutes = Math.floor((left % 3600) / 60);
      secs = left % 60;
    }
    writeWheelColumn(dom.timerHours, 'h', hours, live);
    writeWheelColumn(dom.timerMinutes, 'm', minutes, live);
    dom.timerSecs.hidden = secs === null;
    if (secs !== null) setText(dom.timerSecs, String(secs).padStart(2, '0'));
    setText(dom.timerStart, t(tm.status === 'running' ? 'timer.pause' : tm.status === 'paused' ? 'timer.resume' : 'timer.start'));
    dom.timerStart.disabled = !live && wheelMinutes() === 0;
    dom.timerReset.disabled = tm.status === 'idle';
    renderTimerPresets(live);
    let end;
    if (tm.status === 'finished' && tm.finishedAt != null) end = t('timer.finishedAt', { time: hhmm(new Date(tm.finishedAt)) });
    else if (tm.status === 'running' && tm.endAt != null) end = t('timer.end', { time: hhmm(new Date(tm.endAt)) });
    else if (tm.status === 'paused') end = t('timer.end', { time: hhmm(new Date(clockNow().getTime() + tm.remainingMs)) });
    else end = t('timer.end', { time: '—' });
    setText(dom.timerEnd, end);
    dom.timerEnd.classList.toggle('is-finished', tm.status === 'finished');
  }

  // timer: Start / Pause / Resume, one button.
  function onTimerStart() {
    const status = state.timer.status;
    if (status === 'running') call('timerPause').catch(() => {});
    else if (status === 'paused') call('timerResume').catch(() => {});
    else {
      const ms = wheelMinutes() * 60000;
      if (!ms) return;
      stopAlarm();
      call('timerStart', ms).catch(() => {});
    }
  }

  function onTimerReset() {
    stopAlarm();
    call('timerReset').catch(() => {});
  }

  // timer: the alarm rings up to three times, ALARM_GAP_MS apart, until the island is clicked, a key
  // is pressed or the island opens. The end always sounds, focus mode or not; only the Sound switch
  // mutes it.
  function startAlarm() {
    clearTimeout(alarm.timer);
    alarm.active = true;
    alarm.count = 0;
    ringAlarm();
  }

  function ringAlarm() {
    alarm.timer = null;
    if (!alarm.active || alarm.count >= ALARM_MAX) return;
    alarm.count += 1;
    if (state.settings.sound !== false) Sound.play('alarm');
    if (alarm.count < ALARM_MAX) alarm.timer = setTimeout(ringAlarm, ALARM_GAP_MS);
  }

  // timer: silences the alarm, tells the store (finished -> idle) once and ends the "Time's up" card
  // early. Returns false when no alarm was on.
  function stopAlarm(opts) {
    const o = opts || {};
    if (!alarm.active) return false;
    clearTimeout(alarm.timer);
    alarm.timer = null;
    alarm.active = false;
    alarm.count = 0;
    alarmAckAt = Date.now();
    if (o.ack !== false) call('timerAck').catch(() => {});
    if (statusFlash && statusFlash.kind === 'timer') {
      statusFlash = null;
      armLimitTimer();
    }
    if (o.render !== false) render();
    return true;
  }

  // timer: main reports the end. An end that passed while Vortex was closed or asleep (late) gets a
  // quiet "Finished at 15:40" card: no alarm, no hop. Otherwise "Time's up" with a happy Lumo, a hop
  // and the alarm. (The strip turns to the timer colour through stripEventFor, before this.)
  function onTimerSignal(sig) {
    if (sig.phase !== 'finished') return;
    const now = Date.now();
    const duration = Limits.durationText(t, num(sig.durationMs, state.timer.durationMs), { ceil: true });
    if (sig.late === true) {
      const at = Number.isFinite(sig.finishedAt) ? sig.finishedAt : state.timer.finishedAt;
      statusFlash = {
        kind: 'timer',
        title: t('timer.done'),
        sub: at != null ? t('timer.finishedAt', { time: hhmm(new Date(at)) }) : t('timer.doneSub', { duration }),
        mood: 'idle',
        until: now + STATUS_FLASH_MS
      };
    } else {
      statusFlash = { kind: 'timer', title: t('timer.done'), sub: t('timer.doneSub', { duration }), mood: 'happy', until: now + TIMER_FLASH_MS };
      startCelebration();
      startAlarm();
    }
    armLimitTimer();
    render();
  }

  // timer: the tab's controls, the alarm's "any click or key" and the picker input.
  function bindTimerEvents() {
    dom.timerStart.addEventListener('click', onTimerStart);
    dom.timerReset.addEventListener('click', onTimerReset);
    for (const col of [dom.timerHours, dom.timerMinutes]) {
      col.addEventListener('wheel', onWheelColumn, { passive: false });
      col.addEventListener('keydown', onWheelKey);
      col.addEventListener('click', (e) => {
        const unit = col.dataset.unit;
        if (e.target.closest('.wheel__arrow--up, .wheel__prev')) stepWheel(unit, 1);
        else if (e.target.closest('.wheel__arrow--down, .wheel__next')) stepWheel(unit, -1);
      });
    }
    dom.timerPresets.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-preset]');
      if (!b || b.disabled || timerActive()) return;
      setWheelMinutes(Number(b.dataset.preset));
      renderTimerTab();
    });
    const silence = () => {
      if (alarm.active) stopAlarm();
    };
    dom.pill.addEventListener('pointerdown', silence);
    dom.panel.addEventListener('pointerdown', silence);
    document.addEventListener('keydown', silence);
  }

  // ---------- clipboard: the clipboard history tab ----------

  const clipThumbCache = new Map(); // item id -> validated data URL, or null while asked / when there is none
  let clipSig = '';
  let clipQuery = '';
  let clipMessage = null; // { key, warn } for the status line under the list
  let clipMessageTimer = null;
  let clipConfirmUntil = 0;
  let clipConfirmTimer = null;

  const CLIP_ICON_TEXT = ['M3.5 4.5h9M3.5 7.5h9M3.5 10.5h5.5'];
  const CLIP_ICON_IMAGE = ['M3 3.6h10v8.8H3z', 'M3 10.4l3-3 2.4 2.4 1.9-1.8 2.7 2.6', 'M10.4 5.8h.01'];
  const CLIP_ICON_CAMERA = ['M2.6 5.4h2.2l1-1.5h4.4l1 1.5h2.2v6.8H2.6z', 'M8 6.6a1.9 1.9 0 1 1 0 3.8a1.9 1.9 0 1 1 0-3.8z'];
  const CLIP_ICON_PIN = ['M6 2.8h4M6.8 2.8v3.6L5 8.6h6L9.2 6.4V2.8M8 8.6v4.6'];

  // Paused follows the stored setting (the store reports it too).
  function clipPaused() {
    return state.settings.clipboardPaused === true || state.clipboard.paused === true;
  }

  function clipVisible() {
    return expanded && panelView === 'clipboard';
  }

  // The row's first line: the text preview, or "Image · 1280×720" / "Screenshot · 1920×1080".
  function clipLine(item) {
    if (item.kind === 'text') return item.preview;
    const label = t(item.source === 'screenshot' ? 'clip.screenshot' : 'clip.image');
    return item.preview ? label + ' · ' + item.preview : label;
  }

  function clipMatches(item, q) {
    return !q || item.preview.toLocaleLowerCase(intlLocale()).includes(q);
  }

  function renderClipboard() {
    const c = state.clipboard;
    const paused = clipPaused();
    // Header chips: Pause / Resume and the two-click Clear all.
    dom.chipClipPause.setAttribute('aria-pressed', String(paused));
    dom.chipClipPause.classList.toggle('is-paused', paused);
    const pauseLabel = t(paused ? 'clip.resume' : 'clip.pause');
    setText(dom.chipClipPauseText, pauseLabel);
    dom.chipClipPause.title = pauseLabel;
    // While it waits for the second click the trash chip turns red and the question is written on the
    // status line under the list (the header has no room for it in Compact).
    const confirming = clipConfirmUntil > Date.now();
    const clearLabel = t(confirming ? 'clip.clearConfirm' : 'clip.clearAll');
    dom.btnClipClear.classList.toggle('is-confirm', confirming);
    dom.btnClipClear.setAttribute('aria-label', clearLabel);
    dom.btnClipClear.title = clearLabel;
    dom.btnClipClear.disabled = !confirming && !c.items.some((it) => !it.pinned);

    dom.clipPaused.hidden = !paused;
    const q = clipQuery.trim().toLocaleLowerCase(intlLocale());
    const items = c.items.filter((it) => clipMatches(it, q));
    // No search box over an empty history (nothing to search yet).
    dom.clipSearch.hidden = c.items.length === 0 && !clipQuery;
    dom.clipEmpty.hidden = items.length > 0;
    const noMatch = items.length === 0 && c.items.length > 0;
    setText(dom.clipEmptyTitle, noMatch ? t('clip.noResults', { q: oneLine(clipQuery, 40) }) : t('clip.empty'));
    dom.clipEmptyHint.hidden = noMatch;
    dom.clipEmptyPrivacy.hidden = noMatch;
    const status = confirming ? { key: 'clip.clearConfirm', danger: true } : clipMessage;
    dom.clipStatus.hidden = !status;
    setText(dom.clipStatus, status ? t(status.key) : '');
    dom.clipStatus.classList.toggle('is-warn', Boolean(status && status.warn));
    dom.clipStatus.classList.toggle('is-danger', Boolean(status && status.danger));

    const sig = lang + '|' + (paused ? 1 : 0) + '|' + q + '|' +
      items.map((it) => [it.id, it.pinned ? 1 : 0, it.createdAt, it.preview, it.size, clipThumbCache.get(it.id) ? 1 : 0].join(':')).join('/');
    if (sig === clipSig) {
      for (const el of dom.clipList.querySelectorAll('.citem__time[data-ts]')) setText(el, relTime(Number(el.dataset.ts)));
    } else {
      clipSig = sig;
      const saved = captureListFocus(dom.clipList);
      clear(dom.clipList);
      for (const item of items) dom.clipList.append(buildClipItem(item));
      restoreListFocus(dom.clipList, saved);
    }
    requestClipThumbs(c.items);
  }

  function buildClipItem(item) {
    const li = make('li', 'nitem citem');
    li.dataset.id = item.id;
    li.dataset.kind = item.kind;
    li.classList.toggle('is-pinned', item.pinned);
    const hit = make('button', 'nitem__hit citem__hit');
    hit.type = 'button';
    hit.dataset.role = 'hit';
    hit.title = t('clip.copy');
    const iconBox = make('span', 'citem__icon');
    if (item.kind === 'image') {
      const url = clipThumbCache.get(item.id);
      if (url) {
        const img = make('img', 'citem__thumb');
        img.alt = '';
        img.draggable = false;
        img.src = url;
        iconBox.append(img);
      } else {
        iconBox.append(svgIcon(CLIP_ICON_IMAGE));
      }
      if (item.source === 'screenshot') {
        const flag = make('span', 'citem__flag');
        flag.title = t('clip.screenshot');
        flag.append(svgIcon(CLIP_ICON_CAMERA));
        iconBox.append(flag);
      }
    } else {
      iconBox.append(svgIcon(CLIP_ICON_TEXT));
    }
    const main = make('span', 'citem__main');
    const line = clipLine(item);
    main.append(make('span', 'citem__preview', line));
    const meta = make('span', 'citem__meta');
    if (item.pinned) {
      meta.append(svgIcon(CLIP_ICON_PIN, 'citem__pin'), make('span', 'citem__pinned', t('clip.pinned')), document.createTextNode(' · '));
    }
    const time = make('span', 'citem__time', relTime(item.createdAt));
    time.dataset.ts = String(item.createdAt);
    meta.append(time);
    const size = fileSize(item.size);
    if (size) meta.append(document.createTextNode(' · ' + size));
    main.append(meta);
    hit.append(iconBox, main);
    hit.setAttribute('aria-label', t('clip.copy') + ': ' + oneLine(line, 80));
    hit.addEventListener('click', () => copyClip(item.id));

    const tools = make('span', 'nitem__tools citem__tools');
    const pin = make('button', 'icon-btn icon-btn--xs citem__pinbtn');
    pin.type = 'button';
    pin.dataset.role = 'pin';
    pin.setAttribute('aria-pressed', String(item.pinned));
    const pinLabel = t(item.pinned ? 'clip.unpin' : 'clip.pin');
    pin.setAttribute('aria-label', pinLabel);
    pin.title = pinLabel;
    pin.append(svgIcon(CLIP_ICON_PIN));
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      pinClip(item.id, !item.pinned);
    });
    const del = make('button', 'icon-btn icon-btn--xs');
    del.type = 'button';
    del.dataset.role = 'dismiss';
    del.setAttribute('aria-label', t('clip.delete'));
    del.title = t('clip.delete');
    del.append(svgIcon(['M4.5 4.5l7 7M11.5 4.5l-7 7']));
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removeClip(item.id);
    });
    tools.append(pin, del);
    li.append(hit, tools);
    return li;
  }

  // Thumbnails are not in the state: each image row asks main once (cached like the drawer icons).
  function requestClipThumbs(items) {
    const ids = new Set(items.map((it) => it.id));
    for (const id of clipThumbCache.keys()) if (!ids.has(id)) clipThumbCache.delete(id);
    for (const item of items) {
      if (item.kind !== 'image' || !item.hasThumb || clipThumbCache.has(item.id)) continue;
      clipThumbCache.set(item.id, null);
      call('clipboardThumb', item.id)
        .then((r) => {
          if (!r || !validImage(r.thumb) || !clipThumbCache.has(item.id)) return;
          clipThumbCache.set(item.id, r.thumb);
          if (clipVisible()) renderClipboard();
        })
        .catch(() => {});
    }
  }

  function flashClip(key, warn) {
    clearTimeout(clipMessageTimer);
    clipMessage = { key, warn: Boolean(warn) };
    clipMessageTimer = setTimeout(() => {
      clipMessage = null;
      if (clipVisible()) renderClipboard();
    }, CLIP_COPIED_MS);
    if (clipVisible()) renderClipboard();
  }

  // Copy-back: main writes the full text / image to the system clipboard (the page never sees it).
  function copyClip(id) {
    flashClip('clip.copied');
    call('clipboardCopy', id)
      .then((r) => {
        if (!r || r.error) flashClip('clip.copyFailed', true);
      })
      .catch(() => flashClip('clip.copyFailed', true));
  }

  function pinClip(id, on) {
    const item = state.clipboard.items.find((it) => it.id === id);
    if (item) item.pinned = on;
    // Pinned rows float to the top at once; main's next state confirms the order.
    state.clipboard.items = state.clipboard.items.filter((it) => it.pinned).concat(state.clipboard.items.filter((it) => !it.pinned));
    renderClipboard();
    call('clipboardPin', id, on).catch(() => {});
  }

  function removeClip(id) {
    state.clipboard.items = state.clipboard.items.filter((it) => it.id !== id);
    renderClipboard();
    if (!dom.clipList.contains(document.activeElement)) {
      const first = dom.clipList.querySelector('[data-role="hit"]');
      if (first) first.focus({ preventScroll: true });
      else dom.panel.focus({ preventScroll: true });
    }
    call('clipboardRemove', id).catch(() => {});
  }

  // Clear all: the first click only asks (4 s), the second clears every unpinned item.
  function onClipClear() {
    clearTimeout(clipConfirmTimer);
    if (clipConfirmUntil > Date.now()) {
      clipConfirmUntil = 0;
      state.clipboard.items = state.clipboard.items.filter((it) => it.pinned);
      renderClipboard();
      call('clipboardClear').catch(() => {});
      return;
    }
    clipConfirmUntil = Date.now() + CLIP_CONFIRM_MS;
    clipConfirmTimer = setTimeout(() => {
      clipConfirmUntil = 0;
      if (clipVisible()) renderClipboard();
    }, CLIP_CONFIRM_MS);
    renderClipboard();
  }

  // Smoke: forget the search, the pending Clear all question and the status line.
  function clipReset() {
    clipQuery = '';
    dom.clipSearchInput.value = '';
    clipConfirmUntil = 0;
    clearTimeout(clipConfirmTimer);
    clipMessage = null;
    clearTimeout(clipMessageTimer);
    clipSig = '';
  }

  function bindClipboardEvents() {
    dom.chipClipPause.addEventListener('click', () => changeSetting({ clipboardPaused: !clipPaused() }));
    dom.btnClipClear.addEventListener('click', onClipClear);
    dom.clipSearch.addEventListener('submit', (e) => e.preventDefault());
    dom.clipSearchInput.addEventListener('input', () => {
      clipQuery = dom.clipSearchInput.value;
      renderClipboard(); // the input keeps focus: only the list is rebuilt
    });
    dom.clipAutoSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-clip-auto]');
      if (b) changeSetting({ clipboardAutoClear: b.dataset.clipAuto });
    });
    // Roving tabindex + arrow keys, like the size choice.
    dom.clipAutoSeg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const buttons = [...dom.clipAutoSeg.querySelectorAll('button[data-clip-auto]')];
      const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const next = buttons[(current + step + buttons.length) % buttons.length];
      changeSetting({ clipboardAutoClear: next.dataset.clipAuto });
      next.focus();
    });
  }

  // ---------- notes: quick notes ----------

  let notesSig = '';
  let notesQuery = '';
  let noteEdit = null; // { id, cancelling, done } while one note is edited in place
  let noteUndo = null; // the note the undo line offers back (main's copy once remove answers)
  let noteUndoTimer = null;

  const NOTE_ICON_CHECK = ['M4.6 8.2l2.2 2.2 4.6-4.8'];
  const NOTE_EDIT_MAX_PX = 120; // the inline edit box grows to about six lines, then scrolls

  function notesVisible() {
    return expanded && panelView === 'notes';
  }

  function noteById(id) {
    return state.notes.items.find((it) => it.id === id) || null;
  }

  function noteRow(id) {
    return dom.noteList.querySelector('li[data-id="' + id + '"]'); // ids are hex (normNotes)
  }

  // A textarea grows with its text up to `max` pixels, then scrolls.
  function growArea(area, max) {
    area.style.height = 'auto';
    if (!area.value) {
      area.style.removeProperty('height'); // empty: back to the CSS height
      return;
    }
    area.style.height = Math.min(max, area.scrollHeight) + 'px';
  }

  // ---------- ask (Vortex2): quick question, window question ----------

  function normAsk(src) {
    const o = isObj(src) ? src : {};
    const busy = isObj(o.busy) ? { question: String(o.busy.question || '').slice(0, 4000), hasImage: o.busy.hasImage === true } : null;
    const history = (Array.isArray(o.history) ? o.history : []).slice(0, 20).filter(isObj).map((h) => ({
      id: String(h.id || ''),
      question: String(h.question || '').slice(0, 4000),
      answer: String(h.answer || '').slice(0, 20000),
      error: typeof h.error === 'string' ? h.error.slice(0, 40) : null,
      hasImage: h.hasImage === true
    }));
    return { busy, history, image: isObj(o.image) };
  }

  const ASK_ERROR_KEYS = {
    'no-claude': 'ask.error.no-claude',
    timeout: 'ask.error.timeout',
    busy: 'ask.error.busy',
    spawn: 'ask.error.spawn',
    empty: 'ask.error.empty',
    'bad-output': 'ask.error.bad-output',
    'claude-error': 'ask.error.claude-error'
  };
  let askRendered = '';
  function renderAsk() {
    const a = state.ask || { busy: null, history: [], image: false };
    dom.askImage.hidden = !a.image;
    dom.askSend.disabled = Boolean(a.busy);
    dom.askClear.hidden = a.history.length === 0 || Boolean(a.busy);
    // ask (Vortex2): the model chips; the choice is stored in config and used for the next question
    const chosen = askModel();
    for (const b of dom.askModels.querySelectorAll('[data-ask-model]')) {
      const on = b.dataset.askModel === chosen;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    lumos.ask.setMood(a.busy ? 'working' : restMood('idle'));
    const key = JSON.stringify([a.busy, a.history.map((h) => h.id), currentLangKey()]);
    if (key === askRendered) return;
    askRendered = key;
    dom.askLog.textContent = '';
    const items = a.history.slice().reverse(); // oldest first, newest at the bottom
    for (const h of items) {
      const li = make('li', 'ask__item');
      li.append(make('p', 'ask__q' + (h.hasImage ? ' ask__q--img' : ''), h.question || t('ask.windowDefault')));
      if (h.model) li.append(make('span', 'ask__tag', ASK_MODEL_NAMES[h.model] || h.model));
      if (h.error) li.append(make('p', 'ask__a ask__a--err', t(ASK_ERROR_KEYS[h.error] || 'ask.error.generic')));
      else li.append(make('p', 'ask__a', h.answer));
      dom.askLog.append(li);
    }
    if (a.busy) {
      const li = make('li', 'ask__item');
      li.append(make('p', 'ask__q' + (a.busy.hasImage ? ' ask__q--img' : ''), a.busy.question || t('ask.windowDefault')));
      const wait = make('p', 'ask__a ask__a--wait');
      wait.append(make('span', 'ask__dots'), make('span', null, t('ask.thinking')));
      li.append(wait);
      dom.askLog.append(li);
    }
    if (!items.length && !a.busy) {
      const li = make('li', 'ask__empty');
      li.append(make('p', 'ask__hint', t('ask.hint')), make('p', null, t('ask.empty')));
      dom.askLog.append(li);
    }
    dom.askLog.scrollTop = dom.askLog.scrollHeight;
  }

  // ask (Vortex2): the stored model choice ('default' when unset or unknown).
  const ASK_MODEL_NAMES = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
  function askModel() {
    const v = state.settings && state.settings.askModel;
    return v === 'default' || Object.hasOwn(ASK_MODEL_NAMES, v) ? v : 'default';
  }

  function setAskModel(v) {
    if (v === askModel()) return;
    state.settings = Object.assign({}, state.settings, { askModel: v });
    renderAsk();
    api.setSettings({ askModel: v }).then(() => {}, () => {});
  }

  function currentLangKey() {
    return document.documentElement.lang || '';
  }

  function sendAsk() {
    const q = dom.askInput.value.trim();
    const withImage = Boolean(state.ask && state.ask.image);
    if (!q && !withImage) return;
    dom.askInput.value = '';
    api.ask(q, withImage).then(() => {}, () => {});
  }

  // Drag Lumo (in the Ask tab) out of the island and release it over a window: Vortex2 takes a
  // screenshot of the window under the pointer and attaches it to the next question.
  function bindAskEvents() {
    dom.askForm.addEventListener('submit', (e) => { e.preventDefault(); sendAsk(); });
    dom.askInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAsk(); }
    });
    dom.askImageDrop.addEventListener('click', () => api.askDropImage());
    dom.askClear.addEventListener('click', () => api.askClear());
    dom.askModels.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-ask-model]');
      if (b) setAskModel(b.dataset.askModel);
    });
    dom.askModels.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const all = [...dom.askModels.querySelectorAll('[data-ask-model]')];
      const at = all.findIndex((b) => b.dataset.askModel === askModel());
      const next = all[(at + step + all.length) % all.length];
      setAskModel(next.dataset.askModel);
      next.focus();
    });
    const host = dom.askLumo;
    host.classList.add('lumo-pokable', 'ask__lumo--drag');
    let drag = null;
    host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.screenX, y: e.screenY, moved: false, id: e.pointerId };
      host.setPointerCapture(e.pointerId);
    });
    host.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.screenX - drag.x;
      const dy = e.screenY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 8) {
        drag.moved = true;
        dom.island.classList.add('is-lumo-drag');
      }
      if (drag.moved) host.style.transform = `translate(${dx}px, ${dy}px) scale(1.15)`;
    });
    const end = (e, cancelled) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      try { host.releasePointerCapture(d.id); } catch { /* released */ }
      host.style.transform = '';
      dom.island.classList.remove('is-lumo-drag');
      if (!d.moved) { pokeLumo(e); return; }
      if (cancelled) return;
      // Dropped inside the island: nothing to capture.
      const r = dom.island.querySelector('.panel').getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
      lumos.ask.setMood('working');
      api.askWindow(e.screenX, e.screenY).then((res) => {
        if (res && res.ok) {
          lumos.ask.express('wink', 900);
          dom.askInput.focus();
        } else {
          lumos.ask.express('dizzy', 1600);
        }
      }, () => lumos.ask.express('dizzy', 1600));
    };
    host.addEventListener('pointerup', (e) => end(e, false));
    host.addEventListener('pointercancel', (e) => end(e, true));
  }

  function renderNotes() {
    const items = state.notes.items;
    const loc = intlLocale();
    const q = notesQuery.trim().toLocaleLowerCase(loc);
    // The search box only once the list is long (and while a search is typed).
    dom.noteSearch.hidden = items.length <= NOTES_SEARCH_FROM && !notesQuery;
    const shown = NotesFormat.sortNotes(items).filter((it) => !q || it.text.toLocaleLowerCase(loc).includes(q));
    const noMatch = shown.length === 0 && items.length > 0;
    dom.noteEmpty.hidden = shown.length > 0;
    setText(dom.noteEmptyTitle, noMatch ? t('notes.noResults', { q: oneLine(notesQuery, 40) }) : t('notes.empty'));
    dom.noteEmptyHint.hidden = noMatch;
    dom.noteStatus.hidden = !noteUndo;
    // An open inline edit is never rebuilt away (the panel re-renders every second).
    if (noteEdit) {
      if (noteById(noteEdit.id) && dom.noteList.querySelector('.note__edit')) {
        refreshNoteTimes();
        return;
      }
      noteEdit.done = true;
      noteEdit = null;
    }
    const sig = lang + '|' + q + '|' + shown.map((it) => [it.id, it.pinned ? 1 : 0, it.updatedAt, it.text].join(':')).join('/');
    if (sig === notesSig) {
      refreshNoteTimes();
      return;
    }
    notesSig = sig;
    const saved = captureListFocus(dom.noteList);
    clear(dom.noteList);
    for (const item of shown) dom.noteList.append(buildNoteItem(item));
    restoreListFocus(dom.noteList, saved);
  }

  function refreshNoteTimes() {
    for (const el of dom.noteList.querySelectorAll('.note__time[data-ts]')) {
      setText(el, t('notes.updated', { time: relTime(Number(el.dataset.ts)) }));
    }
  }

  function buildNoteItem(item) {
    const li = make('li', 'nitem note');
    li.dataset.id = item.id;
    li.classList.toggle('is-pinned', item.pinned);
    const main = make('div', 'note__main');
    // The body: one line per text line; "[ ]" / "[x]" lines are checkboxes. A click anywhere else
    // (or Enter while it has focus) edits the note in place.
    const body = make('div', 'note__body is-collapsed');
    body.dataset.role = 'hit';
    body.tabIndex = 0;
    body.title = item.text;
    NotesFormat.parseLines(item.text).forEach((line, index) => {
      const row = make('div', 'note__line');
      if (line.check === null) {
        row.append(make('span', 'note__text', line.text || ' '));
      } else {
        row.classList.add('is-check');
        row.classList.toggle('is-done', line.check);
        const box = make('button', 'note__check');
        box.type = 'button';
        box.dataset.role = 'check' + index; // focus comes back to the same line after a rebuild
        box.setAttribute('role', 'checkbox');
        box.setAttribute('aria-checked', String(line.check));
        const label = t(line.check ? 'notes.uncheck' : 'notes.check');
        box.title = label;
        box.setAttribute('aria-label', label + ': ' + oneLine(line.body, 60));
        box.append(svgIcon(NOTE_ICON_CHECK));
        box.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleNoteLine(item.id, index);
        });
        row.append(box, make('span', 'note__text', line.body || ' '));
      }
      body.append(row);
    });
    body.addEventListener('click', (e) => {
      if (e.target.closest('.note__check')) return;
      startNoteEdit(item.id);
    });
    body.addEventListener('keydown', (e) => {
      if (e.target !== body || (e.key !== 'Enter' && e.key !== 'F2')) return;
      e.preventDefault();
      startNoteEdit(item.id);
    });
    const meta = make('div', 'note__meta');
    const time = make('span', 'note__time', t('notes.updated', { time: relTime(item.updatedAt) }));
    time.dataset.ts = String(item.updatedAt);
    meta.append(time);
    main.append(body, meta);

    const tools = make('span', 'nitem__tools note__tools');
    const pin = make('button', 'icon-btn icon-btn--xs note__pinbtn');
    pin.type = 'button';
    pin.dataset.role = 'pin';
    pin.setAttribute('aria-pressed', String(item.pinned));
    const pinLabel = t(item.pinned ? 'notes.unpin' : 'notes.pin');
    pin.setAttribute('aria-label', pinLabel);
    pin.title = pinLabel;
    pin.append(svgIcon(CLIP_ICON_PIN));
    pin.addEventListener('click', () => pinNote(item.id, !item.pinned));
    const del = make('button', 'icon-btn icon-btn--xs');
    del.type = 'button';
    del.dataset.role = 'dismiss';
    del.setAttribute('aria-label', t('notes.delete'));
    del.title = t('notes.delete');
    del.append(svgIcon(['M4.5 4.5l7 7M11.5 4.5l-7 7']));
    del.addEventListener('click', () => removeNote(item.id));
    tools.append(pin, del);
    li.append(main, tools);
    return li;
  }

  // The state main sent last (after a refused or stale call the optimistic change is dropped).
  function notesFromState() {
    state.notes = normNotes(lastRaw.notes);
    notesSig = '';
    if (notesVisible()) renderNotes();
  }

  // Inline edit: the body becomes a textarea. Esc cancels (the blur that follows is skipped),
  // Ctrl+Enter or leaving the box saves; an unchanged or emptied text saves nothing.
  function startNoteEdit(id) {
    const item = noteById(id);
    const li = noteRow(id);
    if (!item || !li || noteEdit) return;
    const session = { id, cancelling: false, done: false };
    noteEdit = session;
    const body = li.querySelector('.note__body');
    const area = make('textarea', 'input note__edit');
    area.value = item.text;
    area.maxLength = NOTES_MAX_TEXT;
    area.spellcheck = false;
    area.rows = 1;
    area.setAttribute('aria-label', t('notes.edit'));
    body.replaceWith(area);
    li.classList.add('is-editing');
    const time = li.querySelector('.note__time');
    if (time) {
      delete time.dataset.ts;
      setText(time, t('notes.editHint'));
    }
    area.addEventListener('input', () => growArea(area, NOTE_EDIT_MAX_PX));
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        // Never reaches the document handler (that would collapse the island and the blur would save).
        e.preventDefault();
        e.stopPropagation();
        cancelNoteEdit(session);
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        saveNoteEdit(session, area.value, true);
      }
    });
    area.addEventListener('blur', () => {
      if (session.done || session.cancelling) return;
      saveNoteEdit(session, area.value, false);
    });
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    growArea(area, NOTE_EDIT_MAX_PX);
  }

  function endNoteEdit(session, keepFocus) {
    session.done = true;
    if (noteEdit === session) noteEdit = null;
    notesSig = '';
    renderNotes();
    if (keepFocus) {
      const li = noteRow(session.id);
      const body = li && li.querySelector('.note__body');
      if (body) body.focus({ preventScroll: true });
    }
  }

  function cancelNoteEdit(session) {
    session.cancelling = true;
    endNoteEdit(session, true);
  }

  function saveNoteEdit(session, value, keepFocus) {
    if (session.done) return;
    const item = noteById(session.id);
    const text = str(value).replace(/\r\n?/g, '\n').trim();
    const changed = Boolean(item && text && text !== item.text);
    if (changed) item.text = text; // shown at once; main's copy (same rules) replaces it
    endNoteEdit(session, keepFocus);
    if (!changed) return;
    call('notesUpdate', session.id, value)
      .then((r) => {
        if (!r || r.error) notesFromState();
      })
      .catch(notesFromState);
  }

  // A checkbox line flips at once; main checks the note has not changed since this render.
  function toggleNoteLine(id, index) {
    const item = noteById(id);
    if (!item) return;
    const expected = item.updatedAt;
    const next = NotesFormat.toggleLine(item.text, index);
    if (next === item.text) return;
    item.text = next;
    notesSig = '';
    renderNotes();
    call('notesToggle', id, index, expected)
      .then((r) => {
        if (!r || r.error || r.id !== id) {
          notesFromState(); // 'stale': the note changed meanwhile, draw what main has
          return;
        }
        const cur = noteById(id);
        if (cur && Number.isFinite(r.updatedAt)) {
          cur.text = r.text;
          cur.updatedAt = r.updatedAt; // the next click sends the new token
        }
      })
      .catch(notesFromState);
  }

  function pinNote(id, on) {
    const item = noteById(id);
    if (!item) return;
    item.pinned = on;
    renderNotes(); // pinned notes sort first at once
    call('notesPin', id, on)
      .then((r) => {
        if (!r || r.error) notesFromState();
      })
      .catch(notesFromState);
  }

  function removeNote(id) {
    const item = noteById(id);
    if (!item) return;
    state.notes.items = state.notes.items.filter((it) => it.id !== id);
    clearTimeout(noteUndoTimer);
    noteUndo = Object.assign({}, item);
    noteUndoTimer = setTimeout(() => {
      noteUndo = null;
      if (notesVisible()) renderNotes();
    }, NOTES_UNDO_MS);
    renderNotes();
    if (!dom.noteList.contains(document.activeElement)) {
      const first = dom.noteList.querySelector('[data-role="hit"]');
      if (first) first.focus({ preventScroll: true });
      else dom.noteNew.focus({ preventScroll: true });
    }
    call('notesRemove', id)
      .then((r) => {
        // Undo restores main's own copy (same id, times and pin) when it has arrived.
        if (r && r.id === id && noteUndo && noteUndo.id === id) noteUndo = r;
      })
      .catch(() => {});
  }

  function undoNoteRemove() {
    const item = noteUndo;
    if (!item) return;
    noteUndo = null;
    clearTimeout(noteUndoTimer);
    if (!noteById(item.id)) state.notes.items = [item].concat(state.notes.items);
    notesSig = '';
    renderNotes();
    const li = noteRow(item.id);
    const body = li && li.querySelector('.note__body');
    if (body) body.focus({ preventScroll: true });
    call('notesRestore', item)
      .then((r) => {
        if (!r || r.error) notesFromState();
      })
      .catch(notesFromState);
  }

  function addNote() {
    const value = dom.noteNew.value;
    if (!value.trim()) return;
    dom.noteNew.value = '';
    growArea(dom.noteNew, NOTE_NEW_MAX_PX);
    call('notesAdd', value)
      .then((r) => {
        if (r && r.id) return;
        // Refused (200 notes, or too long): the draft comes back unless something new was typed.
        if (!dom.noteNew.value) {
          dom.noteNew.value = value;
          growArea(dom.noteNew, NOTE_NEW_MAX_PX);
        }
      })
      .catch(() => {});
  }

  // Smoke: forget the search, the undo line and any open edit.
  function notesReset() {
    notesQuery = '';
    dom.noteSearchInput.value = '';
    noteUndo = null;
    clearTimeout(noteUndoTimer);
    if (noteEdit) noteEdit.done = true;
    noteEdit = null;
    dom.noteNew.value = '';
    dom.noteNew.style.removeProperty('height');
    notesSig = '';
  }

  function bindNotesEvents() {
    // Enter saves, Shift+Enter adds a line. An IME or dead-key composition (Turkish dead keys,
    // Japanese / Korean input, the emoji picker) commits with Enter and must not save a half word.
    dom.noteNew.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        // Esc leaves the box and keeps the draft; it never reaches the document handler.
        e.preventDefault();
        e.stopPropagation();
        dom.noteNew.blur();
        dom.panel.focus({ preventScroll: true });
        return;
      }
      if (e.key !== 'Enter' || e.shiftKey) return;
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      addNote();
    });
    dom.noteNew.addEventListener('input', () => growArea(dom.noteNew, NOTE_NEW_MAX_PX));
    dom.noteSearch.addEventListener('submit', (e) => e.preventDefault());
    dom.noteSearchInput.addEventListener('input', () => {
      notesQuery = dom.noteSearchInput.value;
      renderNotes();
    });
    dom.noteUndo.addEventListener('click', undoNoteRemove);
  }

  // ---------- tabs: hidden tabs and the dock gear ----------

  let hideTabsSig = '';

  function tabHidden(tab) {
    return state.settings.hiddenTabs.includes(tab);
  }

  // The tabs the dock shows: every tab that is not hidden, plus the open one (a signal or the pill
  // may open a hidden tab; its button shows while it is the active view).
  function dockTabs() {
    return TABS.filter((tab) => !tabHidden(tab) || tab === panelView);
  }

  // Settings › General › Hide tabs: one checkbox chip per tab except Home (checked = hidden), with
  // the tab's own icon and name.
  function renderHideTabs() {
    const hidden = state.settings.hiddenTabs;
    const sig = lang + '|' + hidden.join(',');
    if (sig === hideTabsSig) return;
    hideTabsSig = sig;
    const focused = dom.hideTabs.contains(document.activeElement) ? document.activeElement.dataset.hideTab : null;
    clear(dom.hideTabs);
    for (const tab of TABS) {
      if (tab === 'home') continue;
      const on = hidden.includes(tab);
      // The name and icon come from the tab's own dock button (its data-i18n key and svg).
      const btn = dom.tabBar.querySelector('[data-tab="' + tab + '"]');
      const label = btn && btn.querySelector('[data-i18n]');
      const name = label ? t(label.dataset.i18n) : tab;
      const chip = make('button', 'pchip hide-tabs__chip');
      chip.type = 'button';
      chip.dataset.hideTab = tab;
      chip.setAttribute('role', 'checkbox');
      chip.setAttribute('aria-checked', String(on));
      chip.title = t(on ? 'settings.tabHidden' : 'settings.tabShown', { tab: name });
      const svg = btn && btn.querySelector('svg');
      if (svg) chip.append(svg.cloneNode(true));
      chip.append(make('span', 'hide-tabs__name', name));
      dom.hideTabs.append(chip);
    }
    if (focused) {
      const chip = dom.hideTabs.querySelector('[data-hide-tab="' + focused + '"]');
      if (chip) chip.focus({ preventScroll: true });
    }
  }

  function bindTabsEvents() {
    dom.hideTabs.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-hide-tab]');
      if (!chip) return;
      const tab = chip.dataset.hideTab;
      const hidden = state.settings.hiddenTabs;
      const next = hidden.includes(tab) ? hidden.filter((x) => x !== tab) : hidden.concat(tab);
      changeSetting({ hiddenTabs: TABS.filter((x) => x !== 'home' && next.includes(x)) });
    });
    // The gear opens Settings; in Settings it goes back to the last tab.
    dom.dockSettings.addEventListener('click', () => showView(panelView === 'settings' ? lastTab : 'settings'));
  }

  // ---------- shot: screenshot (the capture key and the Drawer's camera button) ----------

  let captureRecording = false; // the capture-key box waits for a key combination

  function normShortcutErrors(v) {
    const src = isObj(v) ? v : {};
    const pick = (x) => (SHORTCUT_ERRORS.includes(x) ? x : null);
    return { toggle: pick(src.toggle), screenshot: pick(src.screenshot) };
  }

  // shot: main saved a screenshot. The pill says so for a few seconds (the strip turns blue through
  // stripEventFor, before this); the sound follows the sound setting and focus mode.
  function onScreenshotSignal(sig) {
    statusFlash = { kind: 'shot', title: t('shot.saved'), sub: oneLine(str(sig.name), 60), mood: 'happy', until: Date.now() + STATUS_FLASH_MS };
    if (state.settings.sound !== false && state.settings.focusMode !== true) Sound.play('done');
    armLimitTimer();
    render();
  }

  // shot: the Drawer's camera chip. The island closes first so the panel is not in the picture
  // (main also hides the window while it captures).
  function onShotButton() {
    setExpanded(false);
    setTimeout(() => {
      call('screenshot')
        .then((r) => {
          if (r && r.error && r.error !== 'busy') flashDrawer('shot.failed');
        })
        .catch(() => flashDrawer('shot.failed'));
    }, 150);
  }

  // shot: Shift alone with a key that types a character (Shift+S, Shift+5, Shift+Space) would take a
  // screenshot instead of typing that character in every app, so the recorder waits for another key.
  function typesCharacter(accel) {
    const parts = accel.split('+');
    const key = parts[parts.length - 1];
    return parts.length === 2 && parts[0] === 'Shift' && (key.length === 1 || key === 'Space');
  }

  // Settings › General › Screenshot key: the box (the key, "Off" or "Press keys…"), its hint lines
  // (what the key does or why it does not work, the AltGr caution, the last capture failure) and Off.
  function renderCaptureSetting() {
    const accel = str(state.settings.screenshotShortcut);
    const key = shortcutLabel(accel);
    const error = accel ? state.shortcutErrors.screenshot : null;
    dom.captureKey.classList.toggle('is-recording', captureRecording);
    dom.captureKey.classList.toggle('is-off', !captureRecording && !key);
    dom.captureKey.classList.toggle('is-warn', !captureRecording && Boolean(error));
    const shown = captureRecording ? t('settings.captureRecording') : key || t('settings.captureOffKey');
    setText(dom.captureKey, shown);
    dom.captureKey.setAttribute('aria-label', t('settings.captureKey') + ': ' + shown);
    dom.captureKey.setAttribute('aria-pressed', String(captureRecording));
    // An Off button next to "Off" says nothing: it leaves while the key is off.
    dom.btnCaptureOff.disabled = !accel && !captureRecording;
    dom.btnCaptureOff.hidden = dom.btnCaptureOff.disabled;

    const lines = [];
    if (captureRecording) lines.push([t('settings.captureRecordingHint'), false]);
    else if (!accel) lines.push([t('settings.captureOff'), false]);
    else if (error === 'taken') lines.push([t('settings.captureTaken', { key }), true]);
    else if (error === 'invalid') lines.push([t('settings.captureInvalid', { key }), true]);
    else lines.push([t('settings.captureKeyHint', { key }), false]);
    if (!captureRecording && accel && !error && Accel.isAltGrCombo(accel)) {
      const letter = accel.split('+').pop();
      lines.push([t('settings.captureAltGr', { key: letter }), true]);
    }
    if (state.shotError) {
      lines.push([t('settings.captureFailed', { error: t(SHOT_ERROR_KEYS[state.shotError]) }), true]);
    }
    const sig = lines.map(([text, warn]) => (warn ? '!' : '') + text).join('|');
    if (dom.captureHint.dataset.sig === sig) return;
    dom.captureHint.dataset.sig = sig;
    clear(dom.captureHint);
    for (const [text, warn] of lines) dom.captureHint.append(make('span', 'capture__line' + (warn ? ' is-warn' : ''), text));
  }

  function setCaptureRecording(on) {
    if (captureRecording === on) return;
    captureRecording = on;
    renderCaptureSetting();
  }

  // The next keydown with Ctrl, Alt or Shift and a letter, digit, F key or one of the named keys
  // becomes the key (from e.code, so the Turkish Q layout records Ctrl+Alt+I, not "ı"). Esc cancels,
  // Tab leaves; any other key keeps the box waiting.
  function onCaptureKeyDown(e) {
    if (!captureRecording) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setCaptureRecording(true);
      }
      return;
    }
    if (e.key === 'Tab') {
      setCaptureRecording(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation(); // never the island's Esc or Y / N handlers
    if (e.key === 'Escape') {
      setCaptureRecording(false);
      return;
    }
    if (e.repeat) return;
    const accel = Accel.accelFromEvent(e);
    if (!accel || typesCharacter(accel)) return;
    captureRecording = false;
    changeSetting({ screenshotShortcut: accel });
    renderCaptureSetting();
  }

  // ---------- phone: file share with a phone on the same network ----------

  const PHONE_IDLE_MS = 10 * 60 * 1000; // the share stops after this long without a request or byte
  const PHONE_QUIET_MS = 60 * 1000; // no request this long after the start: the firewall hint
  const PHONE_ERROR_KEYS = { 'no-lan': 'phone.noLan', 'listen-failed': 'phone.listenFailed', 'address-lost': 'phone.addressLost' };
  const PHONE_GLYPH = 'M6.2 1.8h3.6c.9 0 1.6.7 1.6 1.6v9.2c0 .9-.7 1.6-1.6 1.6H6.2c-.9 0-1.6-.7-1.6-1.6V3.4c0-.9.7-1.6 1.6-1.6zM7.2 11.9h1.6';

  // phone: the QR modules main sends ({ size, rows of '0'/'1' }), checked; anything else is null.
  function normQr(q) {
    if (!isObj(q) || !Number.isInteger(q.size) || q.size < 21 || q.size > 177 || !Array.isArray(q.rows) || q.rows.length !== q.size) return null;
    const ok = q.rows.every((r) => typeof r === 'string' && r.length === q.size && /^[01]+$/.test(r));
    return ok ? { size: q.size, rows: q.rows.slice() } : null;
  }

  // phone: the QR as an SVG built with DOM calls: one rect per run of dark modules in a row, with a
  // two-module quiet zone inside the white box. No HTML string reaches the page. Without modules
  // the box shows a quiet phone outline instead.
  function buildQr(qr) {
    clear(dom.phoneQr);
    if (!qr) {
      dom.phoneQr.append(svgIcon([PHONE_GLYPH], 'phone__qr-ph'));
      return;
    }
    const q = 2;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `${-q} ${-q} ${qr.size + 2 * q} ${qr.size + 2 * q}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    qr.rows.forEach((row, y) => {
      let x = 0;
      while (x < qr.size) {
        if (row[x] !== '1') {
          x += 1;
          continue;
        }
        let end = x;
        while (end < qr.size && row[end] === '1') end += 1;
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('x', String(x));
        rect.setAttribute('y', String(y));
        rect.setAttribute('width', String(end - x));
        rect.setAttribute('height', '1');
        svg.append(rect);
        x = end;
      }
    });
    dom.phoneQr.append(svg);
  }

  // phone: "9:40" for the idle countdown.
  function phoneClock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  // phone: the glyph on the closed pill while the share runs; answers its spoken text ('' when off).
  function renderPillPhone() {
    const on = state.phone.running;
    dom.pillPhone.hidden = !on;
    return on ? t('phone.pillLabel') : '';
  }

  // phone: the header chip is a toggle while the Drawer is open.
  function renderPhoneChip() {
    dom.chipPhone.setAttribute('aria-pressed', String(phoneOpen));
    dom.chipPhone.classList.toggle('is-on', phoneOpen);
    dom.chipPhone.setAttribute('aria-label', phoneOpen ? t('phone.close') : t('chip.phone'));
    dom.chipPhone.title = phoneOpen ? t('phone.close') : t('phone.hint');
  }

  // phone: the network choice, only with more than one Wi-Fi / Ethernet address: buttons for up to
  // three, a list beyond that. Choosing another restarts the share there (a new link and code).
  function renderPhoneAdapters(live) {
    const list = state.phone.adapters;
    const show = live && list.length > 1;
    dom.phoneAdapterRow.hidden = !show;
    if (!show) return;
    const chosen = state.phone.host || state.phone.chosen;
    const sig = lang + '|' + list.map((a) => a.address + '=' + a.name).join(',') + '|' + chosen + '|' + phoneBusy;
    if (sig === phoneAdapterSig) return;
    phoneAdapterSig = sig;
    clear(dom.phoneAdapter);
    const many = list.length > 3;
    dom.phoneAdapter.classList.toggle('is-select', many);
    if (many) {
      const select = make('select', 'input phone__select');
      select.setAttribute('aria-label', t('phone.adapter'));
      select.disabled = phoneBusy;
      for (const a of list) {
        const opt = make('option', null, a.name + ' · ' + a.address);
        opt.value = a.address;
        opt.selected = a.address === chosen;
        select.append(opt);
      }
      select.addEventListener('change', () => changePhoneAdapter(select.value));
      dom.phoneAdapter.style.removeProperty('grid-template-columns');
      dom.phoneAdapter.append(select);
      return;
    }
    dom.phoneAdapter.style.gridTemplateColumns = `repeat(${list.length}, minmax(0, 1fr))`;
    for (const a of list) {
      const b = make('button', null, a.name);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(a.address === chosen));
      b.title = a.address;
      b.disabled = phoneBusy;
      b.addEventListener('click', () => changePhoneAdapter(a.address));
      dom.phoneAdapter.append(b);
    }
  }

  // phone: the panel inside the Drawer (shown while phoneOpen; the tiles and their footer hide).
  function renderPhone() {
    renderPhoneChip();
    dom.viewDrawer.classList.toggle('is-phone', phoneOpen);
    dom.phonePanel.hidden = !phoneOpen;
    if (!phoneOpen) return;
    const ph = state.phone;
    const live = ph.running && Boolean(ph.url);
    const error = live ? null : phoneStartError || ph.error;
    dom.phonePanel.classList.toggle('is-off', !live);
    const qr = live ? phoneQr : null;
    const qrSig = qr ? qr.rows.join('') : 'none';
    if (qrSig !== phoneQrSig) {
      phoneQrSig = qrSig;
      buildQr(qr);
    }
    dom.phoneQr.classList.toggle('is-empty', !qr);
    setText(dom.phoneUrl, live ? ph.url : '');
    dom.phoneUrl.hidden = !live;
    dom.phoneHint.hidden = !live;
    renderPhoneAdapters(live);
    const up = live ? ph.upload : null;
    dom.phoneUpload.hidden = !up;
    if (up) {
      const pct = up.total > 0 ? clamp(Math.floor((up.received / up.total) * 100), 0, 100) : 0;
      setText(dom.phoneUploadText, t('phone.uploading', { name: oneLine(up.name || '…', 48), pct }));
      dom.phoneBar.style.width = pct + '%';
    }
    let line = '';
    let warn = false;
    let long = false;
    if (phoneBusy && !live) line = t('phone.starting');
    else if (error) {
      line = t(PHONE_ERROR_KEYS[error] || 'phone.listenFailed');
      warn = true;
      long = true;
    } else if (!live) line = t('phone.stopped');
    else if (drawerMessage) {
      // the Drawer's own line (e.g. older entries left) is hidden under the panel: it shows here
      line = t(drawerMessage.key, drawerMessage.params);
      warn = true;
    } else if (!up && ph.expiresAt != null) {
      const now = clockNow().getTime();
      const since = now - (ph.expiresAt - PHONE_IDLE_MS);
      if (ph.requests === 0 && since >= PHONE_QUIET_MS) {
        line = t('phone.noRequestYet');
        long = true;
      } else {
        line = t('phone.stopsIn', { time: phoneClock(ph.expiresAt - now) });
      }
    }
    setText(dom.phoneStatus, line);
    dom.phoneStatus.hidden = !line;
    dom.phoneStatus.classList.toggle('is-warn', warn);
    dom.phoneStatus.classList.toggle('is-long', long);
    // Compact has room for the hint or for a network choice / a long line, not for all of them.
    dom.phonePanel.classList.toggle('is-tight', live && (long || !dom.phoneAdapterRow.hidden));
    setText(dom.phoneStop, t(live ? 'phone.stop' : 'phone.closeBtn'));
  }

  // phone: main's answer to a start (or an adapter change).
  function onPhoneStarted(res) {
    phoneBusy = false;
    if (!phoneOpen) {
      // closed while it was starting: make sure nothing keeps listening
      if (res && !res.error) call('phoneStop').catch(() => {});
      return;
    }
    if (res && res.error === 'busy') phoneStartError = null; // an upload runs: the share stays where it is
    else if (!res || res.error) {
      phoneStartError = PHONE_ERROR_KEYS[res && res.error] ? res.error : 'listen-failed';
      phoneQr = null;
    } else {
      phoneStartError = null;
      phoneQr = normQr(res.qr);
    }
    phoneAdapterSig = '';
    render();
  }

  // phone: the Drawer's Phone buttons (and the header chip) open the panel and start the share.
  function openPhone() {
    if (phoneBusy) return;
    phoneOpen = true;
    phoneStartError = null;
    phoneBusy = true;
    if (!expanded) setExpanded(true, { view: 'drawer' });
    else if (panelView !== 'drawer') showView('drawer');
    render();
    call('phoneStart', null).then(onPhoneStarted, () => onPhoneStarted({ error: 'listen-failed' }));
  }

  // phone: only Stop and the header chip close the panel (collapsing or leaving the Drawer hides it).
  function closePhone() {
    const focusIn = dom.phonePanel.contains(document.activeElement);
    phoneOpen = false;
    phoneQr = null;
    phoneStartError = null;
    render();
    if (focusIn) dom.panel.focus({ preventScroll: true });
    call('phoneStop').catch(() => {});
  }

  function changePhoneAdapter(address) {
    if (phoneBusy || !phoneOpen || address === state.phone.host) return;
    phoneBusy = true;
    phoneAdapterSig = '';
    render();
    call('phoneStart', address).then(onPhoneStarted, () => onPhoneStarted({ error: 'listen-failed' }));
  }

  // phone: signals from main. A file that arrived while the island was closed says so on the pill
  // (a second one within the flash counts up); the sound follows the sound setting and focus mode.
  function onPhoneSignal(sig) {
    const phase = sig.phase;
    if (phase === 'upload-done') {
      if (!expanded) {
        const now = Date.now();
        const n = statusFlash && statusFlash.kind === 'phone' && now < statusFlash.until ? (statusFlash.count || 1) + 1 : 1;
        statusFlash = {
          kind: 'phone', count: n, mood: 'happy', until: now + STATUS_FLASH_MS,
          title: n > 1 ? t('phone.receivedCount', { n }) : t('phone.received'), sub: oneLine(str(sig.name), 60)
        };
        armLimitTimer();
      }
      if (state.settings.sound !== false && state.settings.focusMode !== true) Sound.play('done');
      render();
    } else if (phase === 'upload-start' || phase === 'upload-progress') {
      // the next state carries it too; drawing it now keeps the bar moving with the bytes
      state.phone.upload = { active: true, name: str(sig.name).slice(0, 200), received: Math.max(0, num(sig.received)), total: Math.max(0, num(sig.total)) };
      if (expanded && panelView === 'drawer') renderDrawer();
    } else if (phase === 'evicted') {
      flashDrawer('drawer.evicted', { n: Math.max(1, Math.round(num(sig.n, 1))) });
    } else if (phase === 'stopped') {
      if (sig.reason === 'restart') return;
      phoneQr = null;
      if (sig.reason === 'address-lost' && phoneOpen) phoneStartError = 'address-lost';
      else {
        phoneOpen = false;
        phoneStartError = null;
        if (sig.reason === 'idle') flashDrawer('phone.stopped');
      }
      render();
    }
  }

  function bindPhoneEvents() {
    dom.chipPhone.addEventListener('click', () => (phoneOpen ? closePhone() : openPhone()));
    dom.drawerPhone.addEventListener('click', openPhone);
    dom.drawerPhoneMini.addEventListener('click', openPhone);
    dom.phoneStop.addEventListener('click', closePhone);
  }

  function bindShotEvents() {
    dom.chipShot.addEventListener('click', onShotButton);
    dom.captureKey.addEventListener('click', () => setCaptureRecording(!captureRecording));
    dom.captureKey.addEventListener('keydown', onCaptureKeyDown);
    dom.captureKey.addEventListener('blur', () => setCaptureRecording(false));
    dom.btnCaptureOff.addEventListener('click', () => {
      captureRecording = false;
      changeSetting({ screenshotShortcut: '' });
      renderCaptureSetting();
    });
  }

  // ---------- limits: pill ----------

  // The clock limits are judged by (smoke scenes pin it, like the pill clock).
  function limitsNow() {
    return clockNow().getTime();
  }

  function limitAgentName(agent) {
    return t(agent === 'codex' ? 'agent.codex' : 'agent.claude');
  }

  function limitWindowName(w) {
    return w ? Limits.windowLabel(t, w.kind, w.windowMins) : '';
  }

  function limitLevel(pct) {
    return Limits.levelFor(pct, state.settings.limitThresholds);
  }

  // celebrate: a renewal flash is on the pill (Lumo is awake and happy for its duration).
  function celebratingFlash() {
    return Boolean(limitFlash) && limitFlash.type === 'renewed' && Date.now() < limitFlash.until;
  }

  // Lumo sleeps (a limit is near its end) instead of resting or celebrating; live moods win.
  // celebrate: while a renewal flash is on, a resting Lumo is happy even if another window still
  // says sleep; after the flash the sleep rule applies again.
  function restMood(mood) {
    if (celebratingFlash() && (mood === 'idle' || mood === 'happy' || mood === 'sleeping')) return 'happy';
    return state.limits.sleep.sleeping && (mood === 'idle' || mood === 'happy') ? 'sleeping' : mood;
  }

  // The small "64%" badge: the highest limit in use, once it passes the first warning threshold.
  // Returns its spoken label ('' when hidden).
  function renderPillPct(mode) {
    const peak = state.limits.peak;
    const first = state.settings.limitThresholds[0];
    const show = Boolean(peak) && (mode === 'idle' || mode === 'claude' || mode === 'music') &&
      Limits.roundPct(peak.usedPct) >= first;
    dom.pillPct.hidden = !show;
    if (!show) return '';
    const pct = Limits.roundPct(peak.usedPct);
    dom.pillPct.dataset.level = String(Math.max(1, limitLevel(pct)));
    setText(dom.pillPct.lastElementChild, t('pill.pct', { pct }));
    let label = t('pill.pctLabel', { agent: limitAgentName(peak.agent), window: limitWindowName(peak.window), pct });
    // renew: the tooltip also says when the limit renews (the peak window's own time, else the
    // nearest renewal of any window).
    const now = limitsNow();
    const own = peak.window && Number.isFinite(peak.window.resetsAt) && peak.window.resetsAt > now ? peak.window : null;
    const nearest = own ? { window: own } : Limits.nearestRenewal(state.limits.usage, now);
    if (nearest) label += ' · ' + t('limits.renewsAt', { date: Limits.clockText(nearest.window.resetsAt, now, lang) });
    // pace: the estimate of the peak agent's primary window joins the tooltip when it is known.
    const pace = paceText(peak.agent, now);
    if (pace) label += ' · ' + pace;
    dom.pillPct.title = label;
    dom.pillPct.setAttribute('aria-label', label);
    return label;
  }

  // pace: "At this pace it lasts until renewal, ~22% to spare" / "At this pace it runs out Sat
  // evening, renews Mon"; '' while the verdict is unknown.
  function paceText(agent, now) {
    const p = state.limits.pace && state.limits.pace[agent];
    if (!p) return '';
    if (p.verdict === 'fits' && p.sparePct != null) return t('pace.fits', { pct: p.sparePct });
    if (p.verdict === 'runsOut' && p.runsOutAt != null) {
      return t('pace.runsOut', { when: paceWhenText(p.runsOutAt, now), renew: Limits.clockText(p.resetsAt, now, lang) });
    }
    return '';
  }

  // pace: "this evening" / "tomorrow morning" / "Sat evening" from the local hour and day.
  function paceWhenText(at, now) {
    const d = new Date(at);
    const h = d.getHours();
    const keys = h >= 5 && h <= 11 ? PACE_WHEN.morning : h >= 12 && h <= 16 ? PACE_WHEN.afternoon : h >= 17 && h <= 21 ? PACE_WHEN.evening : PACE_WHEN.night;
    const dayKey = Pace.localDateKey(at);
    const n = new Date(now);
    if (dayKey === Pace.localDateKey(now)) return t(keys[0]);
    const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime();
    if (dayKey === Pace.localDateKey(tomorrow)) return t(keys[1]);
    let day = '';
    try {
      day = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short' }).format(d).replace(/\.$/, '');
    } catch {
      day = dayKey;
    }
    return t(keys[2], { day });
  }

  // pace: the day-part strings as [today, tomorrow, another day].
  const PACE_WHEN = {
    morning: ['pace.todayMorning', 'pace.tomorrowMorning', 'pace.dayMorning'],
    afternoon: ['pace.todayAfternoon', 'pace.tomorrowAfternoon', 'pace.dayAfternoon'],
    evening: ['pace.todayEvening', 'pace.tomorrowEvening', 'pace.dayEvening'],
    night: ['pace.todayNight', 'pace.tomorrowNight', 'pace.dayNight']
  };

  // chart: the view of the 7-day chart (labels and tooltips included, so it is part of the block's
  // signature and only re-renders when a number changes).
  function chartView(agent, now) {
    const days = state.limits.chart && state.limits.chart[agent];
    if (!days) return null;
    const p = state.limits.pace && state.limits.pace[agent];
    const window = p ? Limits.windowLabel(t, p.kind, p.windowMins) : '';
    const todayKey = Pace.localDateKey(now);
    let narrow = null;
    let spoken = null;
    try {
      narrow = new Intl.DateTimeFormat(intlLocale(), { weekday: 'narrow' });
      spoken = new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long' });
    } catch {
      narrow = null;
    }
    return {
      title: t('chart.title', { agent: limitAgentName(agent), window }),
      days: days.map((d) => {
        const [y, m, dd] = d.day.split('-').map(Number);
        const date = new Date(y, m - 1, dd);
        const full = spoken ? spoken.format(date).replace(/,/g, '') : d.day;
        const pct = Math.round(d.pct * 10) / 10;
        return {
          pct,
          empty: d.empty,
          today: d.day === todayKey,
          initial: narrow ? narrow.format(date).charAt(0).toUpperCase() : d.day.slice(-2),
          tip: d.empty ? t('chart.empty', { day: full }) : t('chart.bar', { day: full, pct: lang === 'tr' ? String(pct).replace('.', ',') : pct })
        };
      })
    };
  }

  // chart: an inline SVG bar chart, one bar per day, built with DOM APIs only. Heights scale to the
  // busiest day (at least 10 %); empty days keep a faint 1 px baseline through CSS.
  function buildChart(view) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'uchart');
    svg.setAttribute('viewBox', '0 0 140 44');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', view.title);
    const title = document.createElementNS(NS, 'title');
    title.textContent = view.title;
    svg.appendChild(title);
    const maxPct = Math.max(10, ...view.days.map((d) => d.pct));
    view.days.forEach((d, i) => {
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'uchart__day');
      const tip = document.createElementNS(NS, 'title');
      tip.textContent = d.tip;
      g.appendChild(tip);
      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('class', 'uchart__bar' + (d.today ? ' is-today' : ''));
      const h = d.empty ? 1 : Math.max(1, d.pct / maxPct * 30);
      rect.setAttribute('x', String(i * 20 + 2));
      rect.setAttribute('y', String(Math.round((34 - h) * 100) / 100));
      rect.setAttribute('width', '14');
      rect.setAttribute('height', String(Math.round(h * 100) / 100));
      rect.setAttribute('rx', '1.5');
      if (d.empty) rect.setAttribute('data-empty', 'true');
      g.appendChild(rect);
      const text = document.createElementNS(NS, 'text');
      text.setAttribute('class', 'uchart__label' + (d.today ? ' is-today' : ''));
      text.setAttribute('x', String(i * 20 + 9));
      text.setAttribute('y', '42');
      text.setAttribute('text-anchor', 'middle');
      text.textContent = d.initial;
      g.appendChild(text);
      svg.appendChild(g);
    });
    return svg;
  }

  // A warning that just crossed a threshold: "Limit 80%" / "Claude · 5-hour · 2 h 18 min".
  // celebrate: a renewal: "Weekly limit renewed" / "Claude · 3% used" with a happy Lumo.
  function renderLimitPill() {
    const f = limitFlash;
    if (!f) return renderIdlePill();
    const pct = Limits.roundPct(f.usedPct);
    // renew: "Renews in 2 days" / "Claude · Weekly · 38% left"; Lumo stays calm.
    if (f.type === 'renew') {
      const title = t('pill.renew', { time: renewLeftText(f.left) });
      const sub = [limitAgentName(f.agent), Limits.windowLabel(t, f.kind, f.windowMins), t('limits.left', { pct: 100 - pct })].join(' · ');
      setText(dom.pillTitle, title);
      setText(dom.pillSub, sub);
      lumos.pill.setMood(restMood('idle'));
      return title + ' — ' + sub;
    }
    if (f.type === 'renewed') {
      const title = f.kind === 'weekly' ? t('renewed.weekly')
        : f.kind === 'fiveHour' ? t('renewed.fiveHour')
          : t('renewed.days', { n: Math.max(1, Math.round((f.windowMins || 1440) / 1440)) });
      const sub = limitAgentName(f.agent) + ' · ' + t('limits.used', { pct });
      setText(dom.pillTitle, title);
      setText(dom.pillSub, sub);
      lumos.pill.setMood('happy');
      return title + ' — ' + sub;
    }
    const title = t('pill.limit', { pct });
    const parts = [limitAgentName(f.agent), Limits.windowLabel(t, f.kind, f.windowMins)];
    const left = Limits.resetShort(t, f.resetsAt, limitsNow(), lang);
    if (left) parts.push(left);
    const sub = parts.join(' · ');
    setText(dom.pillTitle, title);
    setText(dom.pillSub, sub);
    lumos.pill.setMood('waiting');
    return title + ' — ' + sub;
  }

  function armLimitTimer() {
    clearTimeout(limitTimer);
    limitTimer = null;
    const now = Date.now();
    const ends = [limitFlash && limitFlash.until, usagePulse && usagePulse.until, launchCard && launchCard.until,
      statusFlash && statusFlash.until].filter((v) => v && v > now);
    if (ends.length) limitTimer = setTimeout(() => {
      if (limitFlash && Date.now() >= limitFlash.until) limitFlash = null;
      if (usagePulse && Date.now() >= usagePulse.until) usagePulse = null;
      if (launchCard && Date.now() >= launchCard.until) launchCard = null; // launch:
      if (statusFlash && Date.now() >= statusFlash.until) statusFlash = null;
      render();
      armLimitTimer();
    }, Math.min(...ends) - now + 30);
  }

  // celebrate: the island carries is-celebrating for CELEBRATE_MS (Lumo's hop), then renders again.
  function startCelebration() {
    clearTimeout(celebrateTimer);
    celebrating = true;
    celebrateTimer = setTimeout(() => {
      celebrating = false;
      celebrateTimer = null;
      render();
    }, CELEBRATE_MS);
  }

  function stopCelebration() {
    clearTimeout(celebrateTimer);
    celebrateTimer = null;
    celebrating = false;
  }


  // ---------- launch: the start-up usage card ----------

  // "Friday" / "Cuma" a day or more ahead, else the clock ("16:40"): the same rule as main's copy.
  function launchDayText(renewsAt, now) {
    if (!Number.isFinite(renewsAt)) return '';
    if (renewsAt - now < DAY_MS) return Limits.clockText(renewsAt, now, lang);
    try {
      return new Intl.DateTimeFormat(intlLocale(), { weekday: 'long' }).format(new Date(renewsAt));
    } catch {
      return Limits.clockText(renewsAt, now, lang);
    }
  }

  // "5-hour 12% · weekly 41% · renews Friday · Codex 30-day 8%" (main prints the same for the toast).
  function launchLine(sig) {
    const c = isObj(sig.claude) ? sig.claude : {};
    const now = limitsNow();
    const parts = [];
    if (Number.isFinite(c.fiveHour)) parts.push(t('launch.fiveHour', { pct: Limits.roundPct(c.fiveHour) }));
    if (Number.isFinite(c.weekly)) parts.push(t('launch.weekly', { pct: Limits.roundPct(c.weekly) }));
    const day = launchDayText(c.renewsAt, now);
    if (day) parts.push(t('launch.renews', { day }));
    const x = sig.codex;
    if (isObj(x) && Number.isFinite(x.usedPct)) {
      parts.push(t('launch.codex', { window: Limits.windowLabel(t, x.kind, x.windowMins), pct: Limits.roundPct(x.usedPct) }));
    }
    return parts.join(' · ');
  }

  // The card itself: "Usage at a glance" over the limits line, Lumo at rest. Returns the spoken text.
  function renderSummaryPill() {
    const card = launchCard;
    if (!card) return renderIdlePill();
    const title = t('launch.title');
    const line = launchLine(card.sig);
    setText(dom.pillSummaryTitle, title);
    // Each part stays on one line, so a wrap falls on a separator and never inside "30-day".
    dom.pillSummaryLine.textContent = '';
    line.split(' · ').forEach((part, i) => {
      if (i) dom.pillSummaryLine.appendChild(document.createTextNode(' · '));
      const span = document.createElement('span');
      span.className = 'pill__summary-part';
      span.textContent = part;
      dom.pillSummaryLine.appendChild(span);
    });
    dom.pillSummary.hidden = false;
    lumos.pill.setMood(restMood('idle'));
    return title + ' — ' + line;
  }

  // Main sent the start-up summary: hold the pill on it for a few seconds (reduced motion keeps
  // the same time; only the slide-in is dropped by CSS).
  function onLaunchSignal(sig) {
    if (!isObj(sig.claude) && !isObj(sig.codex)) return;
    launchCard = { sig, until: Date.now() + LAUNCH_CARD_MS };
    armLimitTimer();
    render();
  }

  // Main delivered a warning (it already applied the on/off switch and focus mode), or
  // (celebrate) a renewal: type 'renewed' plays the cheer and shows the renewed card.
  function onLimitSignal(sig) {
    // renew: a renewal reminder shares the pill with the threshold warnings, with its own sound;
    // celebrate: a renewal plays the cheer.
    const renew = sig.type === 'renew';
    const renewed = sig.type === 'renewed';
    const level = renewed ? 0 : ([1, 2, 3].includes(sig.level) ? sig.level : 1);
    if (state.settings.sound !== false) Sound.play(renewed ? 'renewed' : renew ? 'renew' : 'limit' + level);
    const now = Date.now();
    limitFlash = {
      type: renewed ? 'renewed' : renew ? 'renew' : 'threshold',
      left: renew && ['d1', 'd2', 'd3', 'h1'].includes(sig.left) ? sig.left : 'd2',
      level,
      agent: sig.agent === 'codex' ? 'codex' : 'claude',
      kind: typeof sig.kind === 'string' ? sig.kind : 'days',
      windowMins: Number.isFinite(sig.windowMins) ? sig.windowMins : null,
      usedPct: Number.isFinite(sig.usedPct) ? sig.usedPct : 0,
      resetsAt: Number.isFinite(sig.resetsAt) ? sig.resetsAt : null,
      until: now + LIMIT_FLASH_MS
    };
    // A warning never opens the island or takes focus; an open Limits page pulses the row once.
    usagePulse = { key: Limits.windowKey(limitFlash.agent, limitFlash.kind, limitFlash.windowMins), until: now + USAGE_PULSE_MS };
    if (renewed) startCelebration();
    armLimitTimer();
    render();
  }

  function renderClaudePill(top, tone) {
    const s = top && top.session;
    let title = t('pill.idle');
    let sub = '';
    if (tone === 'working') {
      title = pillProject(s);
      sub = activityText(s.activity) || t('pill.working');
    } else if (tone === 'waiting') {
      title = t('pill.waiting');
      const p = state.pending.find((x) => x.sessionId === (s && s.id));
      sub = p && p.tool ? pillProject(s) + ' · ' + p.tool : pillProject(s);
    } else if (tone === 'done') {
      title = t('pill.done');
      sub = pillProject(s);
    } else if (tone === 'error') {
      title = t('pill.error');
      sub = pillProject(s);
    }
    setText(dom.pillTitle, title);
    // bubble (Vortex2): the countdown lives in its own small island next to the pill, not on this line.
    setPillSub(sub, '');

    const others = Math.max(0, state.sessions.length - 1);
    dom.pillBadge.hidden = others === 0;
    if (others) {
      setText(dom.pillBadge, t('pill.more', { n: others }));
      dom.pillBadge.title = others === 1 ? t('pill.moreLabelOne') : t('pill.moreLabel', { n: others });
    }
    lumos.pill.setMood(restMood(LUMO_MOOD[tone]));
    return [title, sub].filter(Boolean).join(' — ');
  }

  function weatherShown() {
    const w = state.weather;
    return w.status === 'ok' && w.current ? w : null;
  }

  // What the idle pill shows next to the clock (Settings > Next to the clock).
  function pillDateFormat() {
    return PillDate.normalizeFormat(state.settings && state.settings.pillDate);
  }

  // The weather on the pill, as a label for screen readers ('' when there is none).
  function weatherLabel(w) {
    const key = Weather.iconKey(w.current.icon, w.current.isDay, w.current.code);
    let label = temp(w.current.temp) + ' ' + t(Weather.conditionKey(w.current.code, key));
    // Old data (over 2 h) is dimmed on the pill and says so to screen readers.
    if (w.stale && toMs(w.updatedAt) > 0) label += ' (' + t('weather.stale', { time: relTime(toMs(w.updatedAt)) }) + ')';
    return label;
  }

  // Clock + date by default; the date is recomputed on every render and a render runs at the
  // start of every minute (scheduleMinuteTick), so it turns over at midnight.
  function renderIdlePill() {
    // phone: the small phone glyph (and its spoken text) while the share runs.
    const phoneLabel = renderPillPhone();
    // bubble (Vortex2): the clock stays while the timer runs; the countdown is in the small island beside it.
    const now = clockNow();
    const time = hhmm(now);
    setText(dom.pillClock, time);
    const format = pillDateFormat();
    // limits: while Lumo sleeps, its wake time takes the date's place (the clock stays).
    const sleep = state.limits.sleep;
    const sleepText = sleep.sleeping
      ? t('pill.sleeping', { time: sleep.wakeAt != null ? Limits.clockText(sleep.wakeAt, now.getTime(), lang) : '—' })
      : '';
    // countdown: the nearest renewal in the date's place; the short date when no window has a time.
    const countdown = format === 'countdown' && !sleepText ? Limits.countdownText(t, state.limits.usage, now.getTime(), lang) : '';
    const dateText = sleepText || countdown || (format === 'weather' ? '' : PillDate.format(now, format === 'countdown' ? 'short' : format, lang));
    dom.pillDate.hidden = !dateText;
    dom.pillDate.classList.toggle('is-sleep', Boolean(sleepText));
    dom.pillDate.classList.toggle('is-countdown', Boolean(countdown));
    setText(dom.pillDate, dateText);
    const w = format === 'weather' && !sleepText ? weatherShown() : null;
    dom.pillWeather.hidden = !w;
    dom.pillWeather.classList.toggle('is-stale', Boolean(w && w.stale));
    let extra = sleepText || (countdown ? Limits.countdownLabel(t, state.limits.usage, now.getTime()) : (dateText ? PillDate.spoken(now, lang) : ''));
    if (w) {
      const key = Weather.iconKey(w.current.icon, w.current.isDay, w.current.code);
      weatherIconInto(dom.pillWxIcon, key, 18);
      setText(dom.pillWxTemp, temp(w.current.temp));
      extra = weatherLabel(w);
    }
    // focus: a small ring after the clock and date while focus mode is on.
    const focus = state.settings.focusMode === true;
    dom.pillFocus.hidden = !focus;
    if (focus) extra = [extra, t('focus.pill')].filter(Boolean).join(' · ');
    // battery: the glyph and percent after the focus ring
    const batteryLabel = renderBattery();
    if (batteryLabel) extra = [extra, batteryLabel].filter(Boolean).join(' · ');
    if (phoneLabel) extra = [extra, phoneLabel].filter(Boolean).join(' · ');
    // A session that ended in an error stays visible as a dizzy Lumo next to the clock.
    const hasError = state.sessions.some((s) => s.status === 'error');
    lumos.pill.setMood(hasError ? 'error' : restMood('idle'));
    return [time, extra].filter(Boolean).join(' · ');
  }

  function renderMusicPill() {
    const f = featured();
    const playing = f && f.status === 'playing';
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
    if (mode === 'summary') {
      // launch: as wide as a peek; two lines tall, three when the limits line wraps.
      dom.island.style.setProperty('--pill-w', PEEK_W + 'px');
      const h = Math.max(SUMMARY_H, Math.min(72, Math.ceil(dom.pillSummary.offsetHeight) + 14));
      dom.island.style.setProperty('--pill-cur-h', h + 'px');
      return;
    }
    if (mode === 'peek') {
      dom.island.style.setProperty('--pill-w', PEEK_W + 'px');
      const h = Math.max(56, Math.min(120, Math.ceil(dom.peekCard.offsetHeight)));
      dom.island.style.setProperty('--pill-cur-h', h + 'px');
      return;
    }
    dom.island.style.setProperty('--pill-cur-h', PILL_H + 'px');
    const natural = dom.pillBody.offsetWidth;
    const min = mode === 'idle' ? 168 : PILL_MIN;
    // renew: "2 gün sonra yenilenir · Claude · Haftalık · %38 kaldı" needs the peek width.
    const max = mode === 'limit' && limitFlash && limitFlash.type === 'renew' ? PEEK_W : PILL_MAX;
    // battery: in a crowded idle pill the battery gives way first: the percent hides (the spoken
    // label keeps it); if the content still spills past PILL_MAX, the glyph hides too. The body is
    // capped at PILL_MAX by CSS, so the spill shows in scrollWidth, not in offsetWidth.
    let fit = natural;
    if (mode === 'idle' && !dom.pillBattery.hidden && dom.pillBody.scrollWidth > PILL_MAX) {
      dom.pillBattery.classList.add('is-tight');
      if (dom.pillBody.scrollWidth > PILL_MAX) dom.pillBattery.classList.add('is-out');
      fit = dom.pillBody.offsetWidth;
    }
    const width = Math.round(Math.min(max, Math.max(min, fit)));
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
    lumos.header.setMood(restMood(LUMO_MOOD[tone]));
    const [a, b] = HEAD_NAMES[panelView] || HEAD_NAMES.home;
    setText(dom.hdNameA, t(a));
    setText(dom.hdNameB, t(b));
    const now = clockNow();
    setText(dom.hdDate, stripDate(now, frameOf(panelView) !== 'classic'));
    setText(dom.hdTime, hhmm(now));
    renderClaudeSummary();
    renderBatteryChip(); // battery: the Home chip
  }

  function renderTabs() {
    const active = panelView === 'settings' ? null : panelView;
    // tabs: hidden tabs leave the dock, except the open one; in Settings the last tab (or Home,
    // when that one is hidden) keeps the dock's tab stop.
    const shown = dockTabs();
    const stop = active || (shown.includes(lastTab) ? lastTab : 'home');
    for (const b of dom.tabBar.querySelectorAll('[data-tab]')) {
      const on = b.dataset.tab === active;
      b.hidden = !shown.includes(b.dataset.tab);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = b.dataset.tab === stop ? 0 : -1;
    }
    const inSettings = panelView === 'settings';
    dom.dockSettings.setAttribute('aria-pressed', String(inSettings));
    dom.dockSettings.classList.toggle('is-active', inSettings);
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
    for (const [name, node] of Object.entries(VIEWS)) node.hidden = name !== panelView && node !== leaving;
    dom.btnSettings.hidden = settings;
    dom.btnBack.hidden = !settings;
    dom.viewMain.classList.toggle('has-sessions', state.sessions.length > 0);
    // Under a permission card the session cards shrink to one line (name + status).
    dom.viewMain.classList.toggle('has-perm', state.pending.length > 0);
    renderVolumeCards();
    renderTour(); // tour (Vortex2)
    if (settings) {
      renderSettings();
      if (!navPinned) syncSettingsNav();
      return;
    }
    const view = VIEWS[panelView];
    if (view.firstElementChild !== dom.secPermissions) view.insertBefore(dom.secPermissions, view.firstChild);
    renderPermissions();
    // looks (Vortex2): the gauges fill and the numbers count up once each time a page opens.
    const looksKey = panelView + '|' + (panelView === 'home' ? homeStyle() : '');
    const looksPlay = looksKey !== looksShown;
    looksShown = looksKey;
    if (panelView === 'home') renderHome();
    else if (panelView === 'music') renderMusic();
    else if (panelView === 'notifications') renderNotifications();
    else if (panelView === 'claude') renderClaude();
    else if (panelView === 'usage') renderUsage();
    else if (panelView === 'focus') renderTimerTab(); // timer:
    else if (panelView === 'clipboard') renderClipboard(); // clipboard:
    else if (panelView === 'notes') renderNotes(); // notes:
    else if (panelView === 'ask') renderAsk(); // ask (Vortex2)
    else if (panelView === 'launcher') renderLauncher(); // launcher:
    else if (panelView === 'drawer') renderDrawer();
    if (looksPlay) Looks.play(view);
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
      lumos.empty.setMood(connected ? restMood('idle') : 'waiting');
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
      // Y / N always answer the oldest request: the first card.
      refs.root.classList.toggle('is-key-target', index === 0);
    });
    syncKeysLive();
  }

  function buildPermCard(p) {
    const root = make('article', 'card card--perm');
    const head = make('div', 'card__row');
    head.append(make('span', 'dot dot--waiting'));
    const project = make('span', 'card__project');
    const agent = agentChip();
    const tool = make('span', 'chip');
    head.append(project, agent, tool);
    // The kind of request, then (while the window has focus) the Y / N hint on the same line, so the
    // card keeps its height and the session rows under it stay in view.
    const kind = make('div', 'perm__kind');
    const kindText = make('span', 'perm__kind-text');
    const keys = make('span', 'perm__keys');
    kind.append(kindText, keys);
    const code = make('pre', 'code');
    const note = make('p', 'perm__note');
    note.hidden = true;
    const footer = make('div', 'perm__footer');
    const time = make('span', 'perm__time');
    // Each button carries its key (shown only while the window has focus, see syncKeysLive).
    const deny = make('button', 'btn btn--deny');
    deny.type = 'button';
    const denyLabel = make('span', 'btn__label');
    deny.append(denyLabel, make('kbd', 'perm__kbd', 'N'));
    const allow = make('button', 'btn btn--allow');
    allow.type = 'button';
    const allowLabel = make('span', 'btn__label');
    allow.append(allowLabel, make('kbd', 'perm__kbd', 'Y'));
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
      root, project, agent, tool, kind, kindText, code, note, time, deny, allow, denyLabel, allowLabel, keys, bar,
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
    setAgentChip(refs.agent, p);
    setText(refs.tool, p.tool || '');
    refs.tool.hidden = !p.tool;
    refs.tool.title = p.tool || '';
    setText(refs.kindText, permKindText(p.kind));
    setText(refs.code, p.input || p.target || '');
    // The card cannot show exactly what Allow would approve: only the terminal may allow it.
    const unsafe = p.truncated === true || p.suspicious === true;
    refs.note.hidden = !unsafe;
    setText(refs.note, p.suspicious ? t('perm.suspicious') : p.truncated ? t('perm.truncated') : '');
    setText(refs.denyLabel, t('perm.deny'));
    setText(refs.allowLabel, t('perm.allow'));
    setText(refs.keys, t('perm.keysHint'));
    refs.keys.setAttribute('aria-label', t('perm.keysLabel'));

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

  // ---------- keyboard Y / N ----------

  // The key hints, the focus outline on the oldest card and the keys themselves work only while the
  // island window has focus (a click on it, or Ctrl+Alt+V while a request is pending). Vortex never
  // takes Y or N from other apps.
  function keysFocused() {
    return keysForced || document.hasFocus();
  }

  function syncKeysLive() {
    dom.island.classList.toggle('keys-live', expanded && state.pending.length > 0 && keysFocused());
  }

  function onWindowFocus() {
    // A key pressed right as the window takes focus may have been aimed at another app.
    keysArmedAt = performance.now() + ARM_MS;
    syncKeysLive();
  }

  function shakeCard(node) {
    node.classList.remove('is-shake');
    void node.offsetWidth;
    node.classList.add('is-shake');
  }

  function onPermKey(e) {
    if (!expanded || !state.pending.length) return;
    const p = state.pending[0];
    const refs = permCards.get(p.id);
    if (!refs || !refs.root.isConnected) return;
    const target = e.target && e.target.nodeType === 1 ? e.target : null;
    const status = decisions.get(p.id);
    const expired = p.expiresAt != null && (Number(p.expiresAt) || 0) - Date.now() <= 0;
    const input = {
      key: e.key,
      repeat: e.repeat,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      meta: e.metaKey,
      shift: e.shiftKey,
      targetTag: target ? target.tagName : '',
      targetEditable: Boolean(target && target.isContentEditable),
      armed: performance.now() >= Math.max(armedAt(refs), keysArmedAt),
      allowDisabled: p.truncated === true || p.suspicious === true,
      locked: status === 'sending' || status === 'failed' || expired,
      hasPending: true,
      focused: keysFocused()
    };
    const behavior = PermKeys.keyDecision(input);
    if (behavior) {
      e.preventDefault();
      decide(p.id, behavior);
    } else if (PermKeys.blockedAllow(input)) {
      // Allow is locked for this card: only the terminal can approve it.
      e.preventDefault();
      shakeCard(refs.root);
    }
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
    const agent = agentChip();
    const chip = make('span', 'status-chip');
    head.append(dot, project, agent, chip);
    const prompt = make('p', 'session__prompt');
    const activity = make('div', 'session__activity');
    const message = make('p', 'session__message');
    const recent = make('ul', 'recent');
    // limits: context fullness, session time and cost (Claude, from the status line); time only for Codex.
    const meta = make('div', 'session__meta');
    const footer = make('div', 'session__footer');
    // reply (Vortex2): shown while the session's Stop hook waits for a message from the island.
    const reply = make('form', 'session__reply');
    reply.hidden = true;
    reply.autocomplete = 'off';
    const replyInput = make('input', 'input session__reply-input');
    replyInput.type = 'text';
    replyInput.maxLength = 8000;
    replyInput.spellcheck = false;
    const replySend = make('button', 'btn session__reply-send');
    replySend.type = 'submit';
    reply.append(replyInput, replySend);
    const refs = { root, dot, project, agent, chip, prompt, activity, message, recent, meta, footer, reply, replyInput, replySend, sessionId: null, sig: '' };
    reply.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = replyInput.value.trim();
      if (!text || !refs.sessionId) return;
      replySend.disabled = true;
      api.reply(refs.sessionId, text).then((res) => {
        replySend.disabled = false;
        if (res && res.ok) replyInput.value = '';
        else { replyInput.classList.add('is-error'); setTimeout(() => replyInput.classList.remove('is-error'), 1200); }
      }, () => { replySend.disabled = false; });
    });
    root.append(head, prompt, activity, message, recent, meta, reply, footer);
    return refs;
  }

  function updateSessionCard(refs, s) {
    const status = ['idle', 'working', 'waiting', 'done', 'error'].includes(s.status) ? s.status : 'idle';
    // reply (Vortex2)
    refs.sessionId = s.id;
    const canReply = state.replyWaiting.includes(s.id) && status !== 'working' && status !== 'waiting';
    if (refs.reply.hidden === canReply) {
      refs.reply.hidden = !canReply;
      refs.replyInput.placeholder = t('reply.placeholder');
      refs.replySend.textContent = t('reply.send');
    }
    refs.dot.className = 'dot dot--' + status;
    setText(refs.project, projectName(s));
    refs.project.title = s.cwd || '';
    setAgentChip(refs.agent, s);
    refs.chip.className = 'status-chip status-chip--' + status;
    setText(refs.chip, statusText(status));
    refs.dot.title = statusText(status); // the chip is hidden in one-line rows under a permission card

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

    // Feature 7: a finished agent's last message, as a two-line preview without Markdown marks.
    const preview = status === 'done' && s.lastMessage ? Limits.previewText(s.lastMessage, 160) : '';
    const text = status === 'error' ? s.error || s.lastMessage : preview;
    refs.message.hidden = !text;
    refs.message.classList.toggle('session__message--error', status === 'error');
    refs.message.classList.toggle('is-preview', Boolean(preview));
    setText(refs.message, preview || oneLine(text, 600));
    refs.message.title = text ? oneLine(status === 'done' ? s.lastMessage : text, 600) : '';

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

    const codexTime = updateSessionMeta(refs, s);

    clear(refs.footer);
    const tools = Number(s.toolCount) || 0;
    const agents = Number(s.subagents) || 0;
    refs.footer.append(make('span', null, tools === 1 ? t('session.toolsOne') : t('session.toolsMany', { n: tools })));
    if (agents) refs.footer.append(make('span', null, agents === 1 ? t('session.agentsOne') : t('session.agentsMany', { n: agents })));
    if (codexTime) refs.footer.append(make('span', 'session__dur', codexTime));
    refs.footer.append(make('span', null, relTime(s.updatedAt)));
  }

  // limits: "▬ context 41% · 42 min · ≈ $1.80" on Claude cards (from the status line; parts without
  // data are left out), rebuilt only when the shown text changes. Codex has no status line: its card
  // shows only the time since the session started, in the footer row (returned here).
  function updateSessionMeta(refs, s) {
    if (agentOf(s) === 'codex') {
      refs.meta.hidden = true;
      refs.root.classList.remove('has-meta');
      const started = toMs(s.startedAt);
      return started > 0 ? Limits.durationText(t, Math.max(60000, Date.now() - started)) : '';
    }
    const ctx = Number.isFinite(s.contextPct) ? Limits.roundPct(s.contextPct) : null;
    const dur = Number.isFinite(s.durationMs) ? Limits.durationText(t, s.durationMs) : '';
    const cost = Number.isFinite(s.costUsd) ? Limits.costText(t, s.costUsd, lang) : '';
    const sig = [lang, ctx, dur, cost].join('|');
    refs.meta.hidden = ctx == null && !dur && !cost;
    refs.root.classList.toggle('has-meta', !refs.meta.hidden);
    if (refs.metaSig === sig) return '';
    refs.metaSig = sig;
    clear(refs.meta);
    if (ctx != null) {
      const part = make('span', 'ctx');
      const bar = make('span', 'ctx__bar');
      const fill = make('i');
      fill.style.width = ctx + '%';
      bar.append(fill);
      // Context fills up at 80 % (level 2 colour) and is nearly full at 90 % (level 3).
      part.dataset.level = ctx >= 90 ? '3' : ctx >= 80 ? '2' : '0';
      part.append(bar, make('span', null, t('card.context', { pct: ctx })));
      refs.meta.append(part);
    }
    if (dur) refs.meta.append(make('span', 'session__dur', dur));
    if (cost) {
      const node = make('span', 'session__cost', cost);
      node.title = t('card.costHint');
      refs.meta.append(node);
    }
    refs.meta.title = dur && cost ? t('card.thisSession', { duration: dur, cost }) : '';
    return '';
  }

  function renderHistory() {
    const list = state.history.slice(0, HISTORY_LIMIT);
    const minute = Math.floor(Date.now() / 30000);
    const sig = lang + '|' + minute + '|' + JSON.stringify(list.map((h) => [h.id, h.endedAt, h.status, h.prompt, h.lastMessage, agentOf(h)]));
    dom.historyEmpty.hidden = list.length > 0;
    if (sig === historySig) return;
    historySig = sig;
    clear(dom.historyList);
    for (const h of list) {
      const li = make('li');
      li.append(make('span', 'dot ' + (h.status === 'error' ? 'dot--error' : 'dot--done')));
      const main = make('div', 'history__main');
      const top = make('div', 'history__top');
      const chip = agentChip();
      setAgentChip(chip, h);
      top.append(make('span', 'history__project', projectName(h)), chip);
      main.append(top);
      const prompt = oneLine(h.prompt, 160);
      const promptNode = make('span', 'history__prompt', prompt || t('session.noPrompt'));
      if (h.lastMessage) promptNode.title = oneLine(h.lastMessage, 600);
      main.append(promptNode);
      // Feature 7: the agent's last message, one line.
      const preview = h.lastMessage ? Limits.previewText(h.lastMessage, 160) : '';
      if (preview) main.append(make('span', 'history__preview', preview));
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
    // looks (Vortex2): Dials and Colours take the whole page; Classic is the page as it was.
    const style = homeStyle();
    dom.viewHome.dataset.homeStyle = style;
    dom.homeLooks.hidden = style === 'classic';
    if (style !== 'classic') {
      renderHomeLooks(style);
      return;
    }
    renderUpdate(); // update: the Home card
    renderHomeWeather(now);
    renderNowMini();
    renderHomeNotifications();
  }

  // ---------- looks (Vortex2): the Dials and Colours Home styles ----------

  // What the three Home pieces say: the song, Claude (its 5-hour limit and what it is doing) and
  // the focus timer. The same facts feed both styles.
  function homeLooksFacts() {
    const now = limitsNow();
    const f = featured();
    const hasSong = Boolean(f && (f.title || f.artist));
    const playing = Boolean(hasSong && f.status === 'playing');
    const dur = hasSong ? num(f.duration) : 0;
    const song = {
      has: hasSong,
      playing,
      art: hasSong ? artFor(f) : null,
      // rounded to the gauge's steps so the page is rebuilt only when a tick changes
      part: hasSong && dur > 0 ? Math.round(clamp(mediaPosition(f) / dur, 0, 1) * 40) / 40 : 0,
      title: hasSong ? oneLine(f.title, 120) || t('music.unknownTitle') : t('looks.noMusic'),
      artist: hasSong ? oneLine(f.artist, 80) || oneLine(f.app, 30) : t('looks.noMusicSub'),
      canToggle: hasSong && f.canPlayPause !== false,
      toggleLabel: playing ? t('music.pause') : t('music.play')
    };

    const top = primary();
    const tone = top ? top.tone : 'idle';
    const u = state.limits && state.limits.usage ? state.limits.usage.claude : null;
    const five = u ? Limits.orderedWindows(u).find((w) => w.kind === 'fiveHour') : null;
    const fresh = five && !Limits.isPast(five, now);
    const pct = fresh ? Limits.roundPct(five.usedPct) : null;
    const project = top && top.session ? oneLine(top.session.project, 40) : '';
    let line;
    if (tone === 'working') line = [t('status.working'), project].filter(Boolean).join(' · ');
    else if (tone === 'waiting') line = t('status.waiting');
    else if (tone === 'done') line = [t('status.done'), project].filter(Boolean).join(' · ');
    else if (tone === 'error') line = t('status.error');
    else if (pct != null) {
      const left = Number(five.resetsAt) > now ? Limits.compactDuration(t, five.resetsAt - now) : '';
      line = [Limits.windowLabel(t, five.kind, five.windowMins), left].filter(Boolean).join(' · ');
    } else line = t('looks.noLimits');
    const ai = {
      pct,
      level: pct != null ? limitLevel(pct) : 0,
      line,
      tone,
      live: tone === 'working' || tone === 'waiting'
    };

    const active = timerActive();
    const total = num(state.timer.durationMs);
    const left = active ? timerRemaining() : total;
    const focus = {
      on: active,
      running: state.timer.status === 'running',
      time: timerText(left),
      part: active && total > 0 ? Math.round(clamp(1 - left / total, 0, 1) * 36) / 36 : 0,
      sub: state.timer.status === 'paused' ? t('looks.paused')
        : active ? t('looks.left', { time: Limits.compactDuration(t, left) }) : t('looks.ready')
    };
    return { song, ai, focus };
  }

  function renderHomeLooks(style) {
    const d = homeLooksFacts();
    const size = islandSize();
    const sig = JSON.stringify([lang, style, size, d]);
    if (dom.homeLooks.dataset.sig === sig) return;
    dom.homeLooks.dataset.sig = sig;
    const hadFocus = dom.homeLooks.contains(document.activeElement)
      ? (document.activeElement.dataset.go || document.activeElement.dataset.act) : null;
    clear(dom.homeLooks);
    dom.homeLooks.append(style === 'colours' ? homeColours(d) : homeDials(d, size));
    if (hadFocus) {
      const again = dom.homeLooks.querySelector('[data-go="' + hadFocus + '"], [data-act="' + hadFocus + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  }

  function homePlayButton(song, className) {
    if (!song.has) return null;
    const b = make('button', 'hl-play' + (className ? ' ' + className : ''));
    b.type = 'button';
    b.dataset.act = 'music-toggle';
    b.disabled = !song.canToggle;
    b.setAttribute('aria-label', song.toggleLabel);
    b.title = song.toggleLabel;
    b.append(playIcon(song.playing));
    return b;
  }

  function homeArt(song, className) {
    const art = make('span', 'hl-art' + (className ? ' ' + className : ''));
    if (song.art) art.style.backgroundImage = 'url("' + song.art + '")';
    else art.append(svgIcon(['M6 11.5V4l6-1.5V10', 'M4.6 10a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2z', 'M10.6 8.5a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2z'], 'hl-art__ph', '0 0 16 16'));
    return art;
  }

  // Dials: like a car's rev counters. Music on the left (how far the song is), Claude in the middle
  // (how much of the 5-hour limit is used), the focus timer on the right (how far it has run).
  function homeDials(d, size) {
    const big = size === 'large' ? 140 : 120;
    const small = size === 'large' ? 118 : 102;
    const wrap = make('div', 'hl-dials');
    const music = Looks.dial({ size: small, part: d.song.part, tone: 'music', go: 'music', live: d.song.playing, ticks: 36, className: 'hl-dial hl-dial--music', label: t('tab.music') },
      [homeArt(d.song), make('span', 'hl-t1', d.song.title), make('span', 'hl-t2', d.song.artist)]);
    const play = homePlayButton(d.song, 'lk-dial__foot');
    if (play) music.append(play);
    const ai = Looks.dial({
      size: big,
      part: d.ai.pct != null ? d.ai.pct / 100 : 0,
      tone: 'claude',
      tick: d.ai.level > 0 ? 'var(--c-lim-' + d.ai.level + ')' : '',
      go: 'usage',
      live: d.ai.live,
      ticks: 48,
      className: 'hl-dial hl-dial--ai',
      label: t('tab.usage')
    }, [
      make('span', 'hl-lab', 'CLAUDE'),
      d.ai.pct != null ? Looks.count(d.ai.pct, lang === 'tr' ? '%{n}' : '{n}%', 'hl-num') : make('span', 'hl-num', '—'),
      make('span', 'hl-t2', d.ai.line)
    ]);
    ai.dataset.level = String(d.ai.level);
    const focus = Looks.dial({ size: small, part: d.focus.part, tone: 'focus', go: 'focus', live: d.focus.running, ticks: 36, className: 'hl-dial hl-dial--focus', label: t('tab.focus') },
      [make('span', 'hl-lab', t('looks.focusLabel')), make('span', 'hl-num hl-num--time', d.focus.time), make('span', 'hl-t2', d.focus.sub)]);
    wrap.append(music, ai, focus);
    return wrap;
  }

  // Colours: three slabs of light, side by side; the song's cover fills the middle one.
  function homeColours(d) {
    const wrap = make('div', 'hl-slabs');
    const slab = (go, className, label, nodes) => {
      const el = make('div', 'hl-slab ' + className);
      el.dataset.go = go;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', label);
      el.tabIndex = 0;
      el.append(...nodes.filter(Boolean));
      return el;
    };
    const ai = slab('usage', 'hl-slab--ai', t('tab.usage'), [
      make('span', 'hl-lab', 'CLAUDE'),
      make('span', 'hl-slab__foot', '')
    ]);
    ai.dataset.level = String(d.ai.level);
    if (d.ai.live) ai.classList.add('is-live');
    ai.lastChild.append(
      d.ai.pct != null ? Looks.count(d.ai.pct, lang === 'tr' ? '%{n}' : '{n}%', 'hl-num') : make('span', 'hl-num', '—'),
      make('span', 'hl-t2', d.ai.line));
    // the 5-hour limit as a thin bar along the bottom of the Claude slab
    const bar = make('i', 'hl-slab__bar');
    bar.style.setProperty('--p', String(d.ai.pct != null ? d.ai.pct / 100 : 0));
    ai.append(bar);

    const song = slab('music', 'hl-slab--song', t('tab.music'), []);
    if (d.song.art) song.style.backgroundImage = 'url("' + d.song.art + '")';
    const songFoot = make('span', 'hl-slab__song');
    const words = make('span', 'hl-slab__words');
    words.append(make('span', 'hl-title', d.song.title), make('span', 'hl-t2', d.song.artist));
    songFoot.append(words);
    const play = homePlayButton(d.song, 'hl-play--big');
    if (play) songFoot.append(play);
    song.append(songFoot);
    const songBar = make('i', 'hl-slab__bar');
    songBar.style.setProperty('--p', String(d.song.part));
    song.append(songBar);

    const focus = slab('focus', 'hl-slab--focus', t('tab.focus'), [
      make('span', 'hl-lab', t('looks.focusLabel')),
      make('span', 'hl-slab__foot', '')
    ]);
    if (d.focus.running) focus.classList.add('is-live');
    focus.lastChild.append(make('span', 'hl-num hl-num--time', d.focus.time), make('span', 'hl-t2', d.focus.sub));
    const focusBar = make('i', 'hl-slab__bar');
    focusBar.style.setProperty('--p', String(d.focus.part));
    focus.append(focusBar);

    wrap.append(ai, song, focus);
    return wrap;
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
      weatherIconInto(dom.homeWxIcon, key, 40);
      setText(dom.homeWxTemp, temp(c.temp));
      const place = w.location && w.location.name ? oneLine(w.location.name, 40) : '';
      setText(dom.homeWxCond, [t(Weather.conditionKey(c.code, key)), place].filter(Boolean).join(' · '));
      const days = forecastDays(w, now);
      const meta = [];
      if (c.feels != null && Number.isFinite(Number(c.feels))) meta.push(t('weather.feels', { t: temp(c.feels) }));
      if (days.today) meta.push('↑' + temp(days.today.max) + ' ↓' + temp(days.today.min));
      if (c.wind != null && Number.isFinite(Number(c.wind))) meta.push(t('weather.wind', { v: Math.round(num(c.wind)) }));
      if (c.humidity != null && Number.isFinite(Number(c.humidity))) meta.push(t('weather.humidity', { v: Math.round(num(c.humidity)) }));
      // The short home card has room for about three facts (two in the narrower Classic size); the
      // rest would be cut mid-word. The full line stays in the tooltip.
      setText(dom.homeWxMeta, meta.slice(0, islandSize() === 'large' ? 3 : 2).join(' · '));
      dom.homeWxMeta.title = meta.join(' · ');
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
      ic.append(Weather.create(key, 22));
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
    const vsig = 'v' + (v.muted ? 'm' : v.level === 0 ? 0 : v.level < 34 ? 1 : v.level < 67 ? 2 : 3);
    setIcon(dom.btnVolume, vsig, () => speakerIcon(v.level, v.muted));
    dom.btnVolume.classList.toggle('is-muted', v.muted);
    dom.btnVolume.disabled = !v.available;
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
    // The short panel fits three rows, or two under the now-playing card.
    const max = dom.homeNow.hidden ? HOME_NOTIFS : HOME_NOTIFS - 1;
    const items = state.settings.pcNotifications === false ? [] : visibleNotifications().slice(0, max);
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
      // Title and message share the rest of the row, cut with an ellipsis (as on the Notifications tab).
      const line = make('span', 'nitem__line');
      line.append(make('span', 'nitem__title', text.title));
      if (text.body) line.append(make('span', 'nitem__body', text.body));
      main.append(head, line);
      button.append(main);
      button.title = text.body ? text.title + '\n' + text.body : t('notif.open');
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
    // The top-strip chip says it short; the full sentence is its tooltip.
    let text;
    let chip;
    let dot = 'dot';
    if (waiting) {
      text = waiting === 1 ? t('header.pendingOne') : t('header.pendingMany', { n: waiting });
      chip = t('chip.claudeWaiting');
      dot += ' dot--waiting';
    } else if (working) {
      text = working === 1 ? t('home.claudeWorkingOne') : t('home.claudeWorkingMany', { n: working });
      chip = t('chip.claudeWorking', { n: working });
      dot += ' dot--working';
    } else if (total) {
      text = total === 1 ? t('home.claudeOpenOne') : t('home.claudeOpenMany', { n: total });
      chip = t('chip.claudeOpen', { n: total });
      dot += ' dot--done';
    } else {
      text = state.connection.installed ? t('home.claudeNone') : t('home.claudeNotConnected');
      // Codex: either connected agent makes the strip read "Idle" rather than "Not connected".
      const anyConnected = state.connection.installed || state.connection.codex.installed;
      chip = anyConnected ? t('chip.claudeIdle') : t('chip.claudeOff');
    }
    dom.homeClaudeDot.className = dot;
    setText(dom.homeClaudeText, chip);
    dom.homeClaude.title = text;
    dom.homeClaude.setAttribute('aria-label', text);
    renderFocusChip();
  }

  // focus: the Home chip is a small ring while off and "Focus on" while on; a click toggles it.
  function renderFocusChip() {
    const on = state.settings.focusMode === true;
    dom.chipFocus.classList.toggle('is-on', on);
    dom.chipFocus.classList.toggle('hchip--icon', !on);
    dom.chipFocus.setAttribute('aria-pressed', String(on));
    dom.chipFocusText.hidden = !on;
    const label = on ? t('focus.on') : t('focus.off');
    dom.chipFocus.title = label + ' · ' + t('focus.hint');
    dom.chipFocus.setAttribute('aria-label', label);
  }

  // ---------- render: limits page ----------

  const USAGE_STATUS_KEYS = {
    claude: { off: 'limits.tapOff', 'no-data': 'limits.noData', 'no-limits': 'limits.claudeNoLimits' },
    codex: {
      off: 'limits.codexOff',
      'not-logged-in': 'limits.codexNotLoggedIn',
      'api-key-auth': 'limits.codexApiKey',
      'codex-missing': 'limits.codexMissing',
      timeout: 'limits.codexError',
      error: 'limits.codexError'
    }
  };

  function renderUsage() {
    const L = state.limits;
    const now = limitsNow();
    const sleep = L.sleep;
    dom.usageSleep.hidden = !sleep.sleeping;
    // The Classic panel is short: with the sleep banner or a stale note the blocks tighten so the
    // rows still fit without scrolling.
    dom.viewUsage.classList.toggle('is-compact', sleep.sleeping || L.stale.claude || L.stale.codex);
    if (sleep.sleeping) {
      lumos.usage.setMood(celebratingFlash() ? 'happy' : 'sleeping'); // celebrate: awake for the flash
      const time = sleep.wakeAt != null ? Limits.clockText(sleep.wakeAt, now, lang) : '—';
      setText(dom.usageSleepTitle, t('limits.sleeping', { time }));
      const r = sleep.reason;
      let reason = '';
      if (r && r.usedPct != null) {
        reason = t('limits.sleepReason', {
          agent: limitAgentName(r.agent),
          window: Limits.windowLabel(t, r.kind, r.windowMins),
          pct: Limits.roundPct(r.usedPct)
        });
      } else if (r) reason = limitAgentName(r.agent) + ' · ' + t('limits.blocked');
      setText(dom.usageSleepReason, reason);
    }
    renderUsageBlock(dom.usageClaude, 'claude', L.usage.claude, L.stale.claude, now);
    renderUsageBlock(dom.usageCodex, 'codex', L.usage.codex, L.stale.codex, now);
    renderToday(L.today);
  }

  // The Today card: one row per agent (sessions · allowed · denied · active time), the note that
  // only approvals given in Vortex count, or "Nothing yet today".
  function renderToday(today) {
    const agents = ['claude', 'codex'];
    const any = agents.some((a) => {
      const x = today[a];
      return x.sessions || x.allowed || x.denied || x.activeMs >= 60000;
    });
    const view = any ? agents.map((a) => {
      const x = today[a];
      return [
        a,
        x.sessions === 1 ? t('summary.sessionsOne') : t('summary.sessions', { n: x.sessions }),
        t('summary.allowed', { n: x.allowed }),
        t('summary.denied', { n: x.denied }),
        t('summary.active', { time: Limits.durationText(t, x.activeMs) })
      ];
    }) : null;
    const sig = lang + '|' + JSON.stringify(view);
    if (sig === todaySig) return;
    todaySig = sig;
    clear(dom.usageTodayRows);
    dom.usageTodayNote.hidden = !view;
    if (!view) {
      dom.usageTodayRows.append(make('p', 'utoday__empty', t('summary.empty')));
      return;
    }
    for (const [agent, ...parts] of view) {
      const row = make('div', 'utoday__row');
      row.dataset.agent = agent;
      const chip = agentChip();
      setAgentChip(chip, { agent });
      const stats = make('span', 'utoday__stats');
      parts.forEach((text, i) => {
        if (i) stats.append(make('span', 'utoday__sep', '·'));
        stats.append(make('span', 'utoday__stat', text));
      });
      row.append(chip, stats);
      dom.usageTodayRows.append(row);
    }
  }

  // One agent: badge, plan and age on top, then a row per window (or a status line), then the
  // stale note. Rebuilt only when something visible changed (about once a minute for countdowns).
  function renderUsageBlock(host, agent, u, stale, now) {
    const windows = Limits.orderedWindows(u);
    const statusKey = USAGE_STATUS_KEYS[agent][u.status] || null;
    // A failed Codex read keeps its last good numbers: they stay, with the reason under them.
    const showRows = windows.length > 0 && !(agent === 'claude' && u.status === 'off');
    let statusText = '';
    if (statusKey && (!showRows || agent === 'codex')) statusText = t(statusKey);
    else if (!showRows && agent === 'claude') statusText = t('limits.noData');
    const pulse = usagePulse && Date.now() < usagePulse.until ? usagePulse.key : '';
    const rows = showRows ? windows.map((w) => {
      const pct = Limits.roundPct(w.usedPct);
      const past = Limits.isPast(w, now);
      const key = Limits.windowKey(agent, w.kind, w.windowMins);
      return {
        key,
        label: Limits.windowLabel(t, w.kind, w.windowMins),
        pct: past ? 0 : pct,
        used: past ? '' : t('limits.used', { pct }),
        level: past ? 0 : limitLevel(pct),
        // renew: "Renews Mon 09:00 · in 2 d 4 h" (absolute and relative)
        reset: Limits.renewText(t, w.resetsAt, now, lang),
        // looks (Vortex2): the short countdown under a gauge ("2 h 18 min" / "3 d 5 h")
        resetShort: past || !(Number(w.resetsAt) > now) ? '' : Limits.compactDuration(t, w.resetsAt - now),
        pulse: key === pulse
      };
    }) : [];
    const ago = u.updatedAt != null ? Limits.ageText(t, u.updatedAt, now) : '';
    // pace: the estimate sits under the primary row (weekly, else N-day, else 5-hour); chart: the
    // last seven days follow the rows. Both are part of the signature.
    const pace = state.limits.pace && state.limits.pace[agent];
    const paceKey = pace ? Limits.windowKey(agent, pace.kind, pace.windowMins) : '';
    const view = {
      lang,
      plan: u.plan ? t('limits.plan', { plan: u.plan.charAt(0).toUpperCase() + u.plan.slice(1) }) : '',
      blocked: agent === 'codex' && u.blocked,
      age: ago,
      ageFull: ago ? t('limits.updated', { ago }) : '',
      rows,
      pace: showRows ? paceText(agent, now) : '',
      paceKey,
      chart: showRows ? chartView(agent, now) : null,
      statusText,
      settingsLink: (agent === 'claude' && u.status === 'off') || (agent === 'codex' && u.status === 'off'),
      stale: Boolean(stale) && showRows ? t('limits.stale', { agent: limitAgentName(agent) }) : '',
      busy: agent === 'codex' && usageRefreshBusy,
      // looks (Vortex2): gauges or bars, and the gauge size (it follows the island size)
      style: limitStyle(),
      size: islandSize()
    };
    const sig = JSON.stringify(view);
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    const hadFocus = host.contains(document.activeElement) ? document.activeElement.dataset.action : null;
    clear(host);

    const head = make('div', 'ublock__head');
    const chip = agentChip();
    setAgentChip(chip, { agent });
    head.append(chip);
    if (view.plan) head.append(make('span', 'ublock__plan', view.plan));
    if (view.blocked) head.append(make('span', 'ublock__blocked', t('limits.blocked')));
    // "4 min ago" behind a small clock; the whole "Updated 4 min ago" is its tooltip and label.
    if (view.age) {
      const ageNode = make('span', 'ublock__age');
      ageNode.append(svgIcon(['M8 2.8a5.2 5.2 0 1 1 0 10.4a5.2 5.2 0 1 1 0-10.4z', 'M8 5.2V8l1.9 1.3'], 'ublock__age-icon'),
        make('span', 'ublock__age-text', view.age));
      ageNode.title = view.ageFull;
      ageNode.setAttribute('aria-label', view.ageFull);
      head.append(ageNode);
    } else head.append(make('span', 'ublock__age'));
    if (agent === 'codex') {
      const refresh = make('button', 'icon-btn icon-btn--xs ublock__refresh');
      refresh.type = 'button';
      refresh.dataset.action = 'usage-refresh';
      refresh.disabled = view.busy;
      refresh.classList.toggle('is-busy', view.busy);
      refresh.setAttribute('aria-label', t('limits.refresh'));
      refresh.title = t('limits.refresh');
      refresh.append(svgIcon(['M12.6 6.4A4.8 4.8 0 1 0 12.8 9.6', 'M12.9 3.4v3.2H9.7'], 'ublock__refresh-icon'));
      head.append(refresh);
    }
    host.append(head);

    // looks (Vortex2): one rev-counter dial per window, side by side, the countdown under each.
    if (view.style === 'gauge' && rows.length) {
      const strip = make('div', 'ugauges');
      strip.dataset.count = String(rows.length);
      const size = view.size === 'large' ? 92 : 80;
      for (const r of rows) {
        const cell = make('div', 'ug');
        cell.dataset.key = r.key;
        cell.dataset.level = String(r.level);
        if (r.pulse) cell.classList.add('is-pulse');
        const pct = Looks.count(r.pct, lang === 'tr' ? '%{n}' : '{n}%', 'ug__pct');
        const label = make('span', 'ug__label', r.label);
        const d = Looks.dial({
          size,
          part: r.pct / 100,
          tone: agent,
          tick: r.level > 0 ? 'var(--c-lim-' + r.level + ')' : '',
          ticks: 36,
          live: agent === 'claude' && primary() && primary().tone === 'working'
        }, [pct, label]);
        d.title = [r.label, r.used, r.reset].filter(Boolean).join(' · ');
        // the countdown sits in the gauge's open bottom
        if (r.resetShort) d.append(make('span', 'ug__reset lk-dial__foot', r.resetShort));
        cell.append(d);
        strip.append(cell);
      }
      host.append(strip);
      if (view.pace) {
        const p = make('p', 'urow__pace', view.pace);
        p.title = view.pace;
        host.append(p);
      }
    }
    for (const r of view.style === 'gauge' ? [] : rows) {
      const row = make('div', 'urow');
      row.dataset.key = r.key;
      row.dataset.level = String(r.level);
      if (r.pulse) row.classList.add('is-pulse');
      // Two lines: the window and its reset, then the bar and how much is used.
      const top = make('div', 'urow__top');
      top.append(make('span', 'urow__label', r.label));
      if (r.reset) {
        const reset = make('span', 'urow__reset', r.reset);
        reset.title = r.reset;
        top.append(reset);
      }
      const line = make('div', 'urow__line');
      const bar = make('div', 'urow__bar');
      const fill = make('i');
      fill.style.width = r.pct + '%';
      bar.append(fill);
      line.append(bar);
      if (r.used) line.append(make('span', 'urow__pct', r.used));
      row.append(top, line);
      host.append(row);
      if (view.pace && r.key === view.paceKey) {
        const p = make('p', 'urow__pace', view.pace);
        p.title = view.pace;
        host.append(p);
      }
    }
    if (view.chart) host.append(buildChart(view.chart));
    if (view.statusText) {
      const p = make('p', 'ublock__status', view.statusText);
      if (view.settingsLink) {
        const b = make('button', 'link-btn ublock__link', t('limits.openSettings'));
        b.type = 'button';
        b.dataset.action = 'usage-settings';
        p.append(' ', b);
      }
      host.append(p);
    }
    if (view.stale) host.append(make('p', 'ublock__stale', view.stale));
    if (hadFocus) {
      const again = host.querySelector('[data-action="' + hadFocus + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  }

  // Opening the Limits page or pressing Refresh asks main to read Codex again (main throttles it to
  // once a minute); the new numbers arrive with the next state.
  function requestUsageRefresh(manual) {
    if (usageRefreshBusy) return;
    if (manual) usageRefreshBusy = true;
    if (expanded && panelView === 'usage') renderUsage();
    call('usageRefresh')
      .catch(() => {})
      .then(() => {
        usageRefreshBusy = false;
        if (expanded && panelView === 'usage') renderUsage();
      });
  }

  // ---------- render: music ----------

  // One layout whether or not something plays (nothing playing: placeholder cover, hint, 0:00).
  function renderMusic() {
    const f = featured();
    dom.viewMusic.classList.toggle('is-search', searchOpen);
    dom.npSearch.setAttribute('aria-expanded', String(searchOpen));
    dom.npSearch.classList.toggle('is-on', searchOpen);
    dom.npCard.classList.toggle('is-empty', !f);
    setImage(dom.npArt, artFor(f));
    if (f) {
      const title = oneLine(f.title, 160) || t('music.unknownTitle');
      const by = [oneLine(f.artist, 100), oneLine(f.album, 80)].filter(Boolean).join(' — ');
      const app = oneLine(f.app || t('music.player'), 30);
      setText(dom.npTitle, title);
      setText(dom.npArtist, [by, app].filter(Boolean).join(' · '));
      dom.npTitle.title = title;
      dom.npArtist.title = [by, app].filter(Boolean).join('\n');
    } else {
      setText(dom.npTitle, t('music.nothing'));
      setText(dom.npArtist, t('music.nothingHint'));
      dom.npTitle.title = '';
      dom.npArtist.title = t('music.nothingHint');
    }
    const dur = f ? num(f.duration) : 0;
    const pos = f ? mediaPosition(f) : 0;
    const live = Boolean(f) && !(dur > 0);
    const seekable = Boolean(f) && f.canSeek === true && dur > 0;
    dom.npSeek.disabled = !seekable;
    dom.npSeek.max = String(Math.max(1, Math.round(dur)));
    if (!seekDragging) dom.npSeek.value = String(Math.round(pos));
    const shown = seekDragging ? num(dom.npSeek.value) : pos;
    dom.npSeek.style.setProperty('--pct', (dur > 0 ? clamp((shown / dur) * 100, 0, 100) : 0).toFixed(2) + '%');
    setText(dom.npPos, duration(dur > 0 ? shown : 0));
    setText(dom.npDur, duration(dur > 0 ? dur : 0));
    if (dur > 0) dom.npSeek.setAttribute('aria-valuetext', duration(shown) + ' / ' + duration(dur));
    else dom.npSeek.removeAttribute('aria-valuetext');
    dom.npCard.classList.toggle('is-live', live);
    const playing = Boolean(f) && f.status === 'playing';
    dom.npCard.classList.toggle('is-playing', playing);
    setIcon(dom.npToggle, playing ? 'pause' : 'play', () => playIcon(playing));
    const label = playing ? t('music.pause') : t('music.play');
    dom.npToggle.setAttribute('aria-label', label);
    dom.npToggle.title = label;
    dom.npToggle.disabled = !f || f.canPlayPause === false;
    dom.npPrev.disabled = !f || f.canPrev === false;
    dom.npNext.disabled = !f || f.canNext === false;
    const v = volume();
    const out = t('music.outputHint') + (v.device ? ' (' + oneLine(v.device, 60) + ')' : '');
    dom.npOutput.title = out;
    dom.npOutput.setAttribute('aria-label', out);
    renderSearch();
    renderServices();
  }

  // Search box on the Music tab: open (focus the box) or close (back to the player).
  function setMusicSearch(open, opts = {}) {
    searchOpen = Boolean(open);
    closeSrcMenu();
    if (expanded && panelView === 'music') renderMusic();
    if (opts.focus === false) return;
    if (searchOpen) dom.searchInput.focus({ preventScroll: true });
    else if (opts.returnFocus) dom.npSearch.focus({ preventScroll: true });
  }

  function currentSource() {
    if (searchSource) return searchSource;
    // Follow what is playing so the chip never says YouTube Music over a Spotify track.
    const f = featured();
    const app = f ? str(f.app).toLowerCase() : '';
    if (app.includes('spotify')) return 'spotify';
    if (app.includes('youtube')) return 'ytm';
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
    let action = null; // a one-click fix next to the message (connect / set up the source)
    if (!message && !searchResults.length) {
      const blocked = sourceBlocker(source);
      if (blocked) {
        message = { key: blocked, warn: false };
        action = blockerAction(source);
      } else message = { key: 'music.searchHint', warn: false };
    }
    dom.searchStatus.hidden = !message;
    dom.searchStatus.classList.toggle('is-warn', Boolean(message && message.warn));
    setText(dom.searchStatusText, message ? t(message.key, message.params) : '');
    dom.searchAction.hidden = !action;
    if (action) {
      setText(dom.searchAction, action.label);
      dom.searchAction.dataset.action = action.action;
    }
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

  // What the link next to a blocked-search message does: { label, action } or null.
  function blockerAction(source) {
    if (source === 'ytm') return { label: t('music.connect'), action: 'ytm' };
    if (!state.spotify.configured) return { label: t('music.spSetUp'), action: 'setup' };
    if (!state.spotify.connected) return { label: t('music.connect'), action: 'connect' };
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

  // The source chip names the search source with its connection dot; its menu switches the source.
  function renderServices() {
    const source = currentSource();
    const y = ytmView();
    const sp = spotifyView();
    const cur = source === 'ytm' ? y : sp;
    connClass(dom.npSource, cur.kind);
    const name = t(source === 'ytm' ? 'music.ytm' : 'music.spotify');
    setText(dom.npSourceText, name);
    const label = t('music.source') + ': ' + name + ' — ' + cur.text;
    dom.npSource.title = label;
    dom.npSource.setAttribute('aria-label', label);
    setText(dom.srcYtmText, y.text);
    setText(dom.srcSpText, sp.text);
    for (const b of dom.srcMenu.querySelectorAll('[data-source]')) {
      const view = b.dataset.source === 'ytm' ? y : sp;
      connClass(b, view.kind);
      b.setAttribute('aria-checked', String(b.dataset.source === source));
    }
  }

  // Connection guides under Settings › Music (they used to be cards on the Music tab).
  function renderServiceGuides() {
    const y = ytmView();
    setText(dom.setYtmGuide, y.connected ? t('music.ytmReady') : t('music.ytmGuide'));
    const steps = state.spotify.configured
      ? (state.spotify.connected ? ['music.spReady'] : ['music.spConnectHint'])
      : ['music.spStep1', 'music.spStep2', 'music.spStep3'];
    const sig = lang + steps.join() + hookPort();
    if (dom.setSpGuide.dataset.sig !== sig) {
      dom.setSpGuide.dataset.sig = sig;
      clear(dom.setSpGuide);
      dom.setSpGuide.classList.toggle('is-plain', steps.length === 1);
      for (const key of steps) {
        const li = make('li');
        if (key === 'music.spStep2') {
          li.append(document.createTextNode(t('music.spStep2')));
          li.append(make('code', 'inline-code', redirectUri()));
        } else li.textContent = t(key);
        dom.setSpGuide.append(li);
      }
    }
    const err = spotifyErrorText();
    dom.setSpError.hidden = !err;
    setText(dom.setSpError, err);
  }

  function setSearchSource(source) {
    if (source !== currentSource()) {
      searchSource = source;
      searchResults = [];
      searchMessage = null;
      searchToken++;
      searchBusy = false;
    }
    if (expanded && panelView === 'music') renderMusic();
  }

  function toggleSrcMenu() {
    const open = dom.srcMenu.hidden;
    closePopovers();
    setPopover(dom.npSource, dom.srcMenu, open);
    if (open) {
      renderServices();
      placeSrcMenu();
      const items = [...dom.srcMenu.querySelectorAll('button')];
      const on = items.find((b) => b.getAttribute('aria-checked') === 'true') || items[0];
      on.focus({ preventScroll: true });
    }
  }

  // The menu lives outside the scrolling view: open it upward from the chip, inside the panel.
  function placeSrcMenu() {
    const host = dom.srcMenu.offsetParent;
    if (!host) return;
    const hr = host.getBoundingClientRect();
    const cr = dom.npSource.getBoundingClientRect();
    const left = clamp(cr.left - hr.left, 8, Math.max(8, hr.width - dom.srcMenu.offsetWidth - 8));
    const top = Math.max(4, cr.top - hr.top - dom.srcMenu.offsetHeight - 6);
    dom.srcMenu.style.left = Math.round(left) + 'px';
    dom.srcMenu.style.top = Math.round(top) + 'px';
  }

  function closeSrcMenu() {
    if (dom.srcMenu.hidden) return false;
    setPopover(dom.npSource, dom.srcMenu, false);
    return true;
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
    const text = notifTitle(item);
    hit.append(appIconNode(item, 'nitem__icon'));
    const main = make('span', 'nitem__main');
    const head = make('span', 'nitem__head');
    head.append(make('span', 'nitem__app', oneLine(item.app || appLabel(item.appId), 40)), timeNode(item));
    // Title and body share one line so a row stays short; the full text is the tooltip.
    const line = make('span', 'nitem__line');
    line.append(make('span', 'nitem__title', text.title));
    if (text.body) line.append(make('span', 'nitem__body', text.body));
    main.append(head, line);
    hit.append(main);
    hit.title = text.body ? text.title + '\n' + text.body : t('notif.open');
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
      openMenu.node.classList.toggle('menu--up', Boolean(openMenu.up));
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
    openMenu = { id, node: null, up: false };
    notifSig = '';
    renderNotifications();
    if (openMenu && openMenu.node) {
      placeMenu(openMenu);
      openMenu.node.querySelector('button').focus({ preventScroll: true });
    }
  }

  // The short panel fades its view out at the bottom: a menu that would end there opens upward
  // (above its row) instead, and the view scrolls if it still does not fit.
  function placeMenu(menu) {
    const node = menu.node;
    const view = node.closest('.view');
    if (!view) return;
    const FADE = 30; // the view's bottom fade (island.css .view mask)
    const box = view.getBoundingClientRect();
    if (node.getBoundingClientRect().bottom > box.bottom - FADE) {
      menu.up = true;
      node.classList.add('menu--up');
    }
    const r = node.getBoundingClientRect();
    if (r.top < box.top) view.scrollTop -= box.top - r.top + 4;
    else if (r.bottom > box.bottom - FADE) view.scrollTop += r.bottom - (box.bottom - FADE) + 4;
  }

  // Closes the per-notification menu; returnFocus puts the focus back on that row's ··· button.
  function closeMenu(returnFocus) {
    if (!openMenu) return false;
    const id = openMenu.id;
    openMenu = null;
    popoverClosedAt = performance.now(); // strip: see the right-click handler
    notifSig = '';
    if (expanded && panelView === 'notifications') renderNotifications();
    if (returnFocus) {
      const row = [...dom.notifList.children].find((li) => li.dataset.id === id);
      const more = row && row.querySelector('[data-role="more"]');
      if (more) more.focus({ preventScroll: true });
    }
    return true;
  }

  // ---------- top strip menu and volume popover ----------

  function setPopover(button, pop, open) {
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('is-open', open);
  }

  // The button that opened the volume popover: the speaker in the tab bar or the music tab's
  // "This PC" chip.
  let volTrigger = null;

  function toggleHdMenu() {
    const open = dom.hdMenu.hidden;
    closePopovers();
    setPopover(dom.btnMore, dom.hdMenu, open);
    if (open) {
      const first = [...dom.hdMenu.querySelectorAll('button')].find((b) => !b.hidden);
      if (first) first.focus({ preventScroll: true });
    }
  }

  function toggleVolPop(e) {
    const button = e && e.currentTarget === dom.npOutput ? dom.npOutput : dom.btnVolume;
    const open = dom.volPop.hidden || volTrigger !== button;
    closePopovers();
    volTrigger = open ? button : null;
    setPopover(button, dom.volPop, open);
    if (!open) return;
    renderVolumeCards();
    // From the chip the slider is far away in tab order: move the focus into the popover.
    if (button === dom.npOutput) {
      const range = dom.volPop.querySelector('[data-volume-range]');
      if (range && !range.disabled) range.focus({ preventScroll: true });
    }
  }

  // Closes the ··· menu, the volume popover and the music source menu; true when one was open.
  // returnFocus: when the focus was inside the closing popover, it goes back to its button.
  function closePopovers(returnFocus) {
    const was = !dom.hdMenu.hidden || !dom.volPop.hidden || !dom.srcMenu.hidden || !dom.launcherMenu.hidden;
    if (was) popoverClosedAt = performance.now(); // strip: see the right-click handler
    const el = document.activeElement;
    let back = null;
    if (returnFocus && el) {
      if (!dom.hdMenu.hidden && dom.hdMenu.contains(el)) back = dom.btnMore;
      else if (!dom.srcMenu.hidden && dom.srcMenu.contains(el)) back = dom.npSource;
      else if (!dom.volPop.hidden && dom.volPop.contains(el)) back = volTrigger || dom.btnVolume;
      else if (!dom.launcherMenu.hidden && dom.launcherMenu.contains(el)) back = launcherMenuTrigger;
    }
    closeLauncherMenu(); // launcher:
    setPopover(dom.btnMore, dom.hdMenu, false);
    setPopover(dom.btnVolume, dom.volPop, false);
    setPopover(dom.npOutput, dom.volPop, false);
    setPopover(dom.npSource, dom.srcMenu, false);
    volTrigger = null;
    if (back && back.getClientRects().length) back.focus({ preventScroll: true });
    return was;
  }

  // ---------- launcher ----------
  // launcher: a grid of pinned apps, shortcuts, folders and files. The page only ever sends entry
  // ids to main (paths reach main from the native dialog or a real drop through the preload).

  function flashLauncher(key, params, opts) {
    clearTimeout(launcherMessageTimer);
    launcherMessage = { key, params, ok: Boolean(opts && opts.ok) };
    launcherMessageTimer = setTimeout(() => {
      launcherMessage = null;
      if (expanded && panelView === 'launcher') renderLauncher();
    }, 3500);
    if (expanded && panelView === 'launcher') renderLauncher();
  }

  function renderLauncher() {
    const l = state.launcher;
    const items = l.items;
    const full = items.length >= l.max;
    dom.launcherEmpty.hidden = items.length > 0;
    dom.launcherGrid.hidden = items.length === 0;
    const dropping = dom.viewLauncher.classList.contains('is-drop');
    setText(dom.launcherStatus, launcherMessage ? t(launcherMessage.key, launcherMessage.params) : dropping ? t('launcher.dropActive') : '');
    dom.launcherStatus.classList.toggle('is-warn', Boolean(launcherMessage && !launcherMessage.ok));
    const sig = lang + '|' + l.max + '|' + items.map((it) => [it.id, it.name, it.kind, it.missing ? 1 : 0, launcherIcons.get(it.id) ? 1 : 0].join(':')).join('/');
    if (sig !== launcherSig) {
      launcherSig = sig;
      const saved = captureListFocus(dom.launcherGrid);
      const addFocused = document.activeElement && document.activeElement.id === 'launcherAdd';
      const menuOnAdd = launcherMenuTrigger && launcherMenuTrigger.id === 'launcherAdd';
      clear(dom.launcherGrid);
      items.forEach((item) => dom.launcherGrid.appendChild(buildLauncherTile(item)));
      if (!full && items.length) dom.launcherGrid.appendChild(buildLauncherAddTile());
      restoreListFocus(dom.launcherGrid, saved);
      const add = $('launcherAdd');
      if (addFocused && add) add.focus({ preventScroll: true });
      // The rebuilt + tile is a new node: an open menu follows it (or closes when it is gone).
      if (menuOnAdd) {
        if (add) {
          launcherMenuTrigger = add;
          add.setAttribute('aria-expanded', 'true');
          placeLauncherMenu(add);
        } else {
          closeLauncherMenu();
        }
      }
    }
    requestLauncherIcons(items);
  }

  const LAUNCHER_FOLDER_ICON = 'M2 4.6c0-.6.5-1.1 1.1-1.1h3.2l1.4 1.6h5.2c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H3.1c-.6 0-1.1-.5-1.1-1.1z';

  function buildLauncherTile(item) {
    const li = make('li', 'ltile');
    li.dataset.id = item.id;
    li.classList.toggle('is-missing', item.missing);
    const hit = make('button', 'ltile__hit');
    hit.type = 'button';
    hit.dataset.role = 'hit';
    hit.draggable = true;
    hit.title = item.name + '\n' + (item.missing ? t('launcher.missing', { name: item.name }) : item.path || t('launcher.moveHint'));
    hit.setAttribute('aria-label', t('launcher.open', { name: item.name }));
    const iconBox = make('span', 'ltile__icon');
    const url = launcherIcons.get(item.id);
    if (url) {
      const img = make('img', 'ltile__img');
      img.alt = '';
      img.draggable = false; // an <img> drag would carry a Files item and look like a file drop
      img.src = url;
      iconBox.append(img);
    } else if (item.kind === 'folder') {
      iconBox.append(svgIcon([LAUNCHER_FOLDER_ICON]));
      iconBox.title = t('launcher.folder');
    } else {
      iconBox.append(make('span', 'ltile__ext', (fileExt(item.path || item.name) || '?').slice(0, 4).toUpperCase()));
    }
    hit.append(iconBox, make('span', 'ltile__name', item.name));
    hit.addEventListener('click', () => openLauncherItem(item));
    hit.addEventListener('keydown', (e) => onLauncherKey(e, item));
    hit.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      e.dataTransfer.setData(LAUNCHER_DRAG_TYPE, item.id);
      e.dataTransfer.effectAllowed = 'move';
      launcherDragId = item.id;
    });
    hit.addEventListener('dragend', clearLauncherDrag);
    li.addEventListener('dragover', (e) => onLauncherDragOver(e, li));
    li.addEventListener('dragleave', () => li.classList.remove('is-drop-before', 'is-drop-after'));
    li.addEventListener('drop', (e) => onLauncherDrop(e, li));
    const x = make('button', 'ltile__x');
    x.type = 'button';
    x.dataset.role = 'remove';
    x.setAttribute('aria-label', t('launcher.remove') + ': ' + item.name);
    x.title = t('launcher.remove');
    x.append(svgIcon(['M4.5 4.5l7 7M11.5 4.5l-7 7']));
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      removeLauncherItem(item.id);
    });
    li.append(hit, x);
    return li;
  }

  function buildLauncherAddTile() {
    const li = make('li', 'ltile ltile--add');
    const hit = make('button', 'ltile__hit');
    hit.type = 'button';
    hit.id = 'launcherAdd';
    hit.setAttribute('aria-haspopup', 'menu');
    hit.setAttribute('aria-expanded', 'false');
    hit.setAttribute('aria-label', t('launcher.add'));
    const iconBox = make('span', 'ltile__icon');
    iconBox.append(svgIcon(['M8 3.5v9M3.5 8h9']));
    hit.append(iconBox, make('span', 'ltile__name', t('launcher.add')));
    hit.addEventListener('click', () => toggleLauncherMenu(hit));
    hit.addEventListener('keydown', (e) => onLauncherKey(e, null));
    li.append(hit);
    return li;
  }

  // The Windows file icons, asked for once per entry; folders keep Vortex's own folder glyph.
  function requestLauncherIcons(items) {
    const ids = new Set(items.map((it) => it.id));
    for (const id of launcherIcons.keys()) if (!ids.has(id)) launcherIcons.delete(id);
    for (const item of items) {
      if (item.missing) {
        if (launcherIcons.get(item.id) === null) launcherIcons.delete(item.id);
        continue;
      }
      if (item.kind === 'folder' || launcherIcons.has(item.id)) continue;
      launcherIcons.set(item.id, null);
      call('launcherIcon', item.id)
        .then((r) => {
          if (!r || !validImage(r.dataUrl) || !launcherIcons.has(item.id)) return;
          launcherIcons.set(item.id, r.dataUrl);
          if (expanded && panelView === 'launcher') renderLauncher();
        })
        .catch(() => {});
    }
  }

  function openLauncherItem(item) {
    const name = oneLine(item.name, 40);
    if (item.missing) {
      flashLauncher('launcher.missing', { name });
      return;
    }
    call('launcherOpen', item.id)
      .then((r) => {
        if (r && r.ok) setExpanded(false);
        else if (r && r.error === 'missing') flashLauncher('launcher.missing', { name });
        else flashLauncher('launcher.openFailed', { name });
      })
      .catch(() => flashLauncher('launcher.openFailed', { name }));
  }

  function removeLauncherItem(id) {
    // Gone at once; main's next state confirms it.
    state.launcher.items = state.launcher.items.filter((it) => it.id !== id);
    renderLauncher();
    if (!dom.launcherGrid.contains(document.activeElement)) {
      const first = dom.launcherGrid.querySelector('[data-role="hit"]') || $('launcherAdd');
      if (first) first.focus({ preventScroll: true });
      else dom.launcherEmptyAdd.focus({ preventScroll: true });
    }
    call('launcherRemove', id).catch(() => {});
  }

  function moveLauncherItem(id, to) {
    const items = state.launcher.items;
    const from = items.findIndex((it) => it.id === id);
    if (from < 0) return;
    const target = Math.max(0, Math.min(items.length - 1, to));
    if (target === from) return;
    const [item] = items.splice(from, 1);
    items.splice(target, 0, item);
    renderLauncher();
    call('launcherMove', id, target).catch(() => {});
  }

  // Arrow keys move the focus through the grid; Alt+Left/Right moves the tile; Delete removes it.
  function onLauncherKey(e, item) {
    const hits = Array.from(dom.launcherGrid.querySelectorAll('.ltile__hit'));
    const i = hits.indexOf(e.currentTarget);
    if (i < 0) return;
    if (item && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      e.stopPropagation();
      const at = state.launcher.items.findIndex((it) => it.id === item.id);
      moveLauncherItem(item.id, at + (e.key === 'ArrowLeft' ? -1 : 1));
      return;
    }
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 0, ArrowDown: 0 };
    if (e.key in steps && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      const top = hits[0].offsetTop;
      const row = Math.max(1, hits.filter((h) => h.offsetTop === top).length);
      const step = e.key === 'ArrowUp' ? -row : e.key === 'ArrowDown' ? row : steps[e.key];
      const next = hits[i + step];
      if (next) next.focus();
      return;
    }
    if (item && e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      removeLauncherItem(item.id);
    }
  }

  function clearLauncherDrag() {
    launcherDragId = null;
    for (const li of dom.launcherGrid.querySelectorAll('.is-drop-before, .is-drop-after')) li.classList.remove('is-drop-before', 'is-drop-after');
  }

  function launcherReorderDrag(e) {
    const types = e.dataTransfer && e.dataTransfer.types;
    return Boolean(types) && Array.prototype.indexOf.call(types, LAUNCHER_DRAG_TYPE) >= 0;
  }

  // A reorder drag over a tile marks the side it would land on. Files are left to the drop handlers.
  function onLauncherDragOver(e, li) {
    if (!launcherReorderDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = li.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    li.classList.toggle('is-drop-before', !after);
    li.classList.toggle('is-drop-after', after);
  }

  function onLauncherDrop(e, li) {
    if (!launcherReorderDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData(LAUNCHER_DRAG_TYPE) || launcherDragId;
    const after = li.classList.contains('is-drop-after');
    clearLauncherDrag();
    const items = state.launcher.items;
    const from = items.findIndex((it) => it.id === id);
    const over = items.findIndex((it) => it.id === li.dataset.id);
    if (from < 0 || over < 0 || from === over) return;
    let to = after ? over + 1 : over;
    if (from < to) to -= 1;
    moveLauncherItem(id, to);
  }

  function toggleLauncherMenu(button, force) {
    const open = typeof force === 'boolean' ? force : dom.launcherMenu.hidden || launcherMenuTrigger !== button;
    closePopovers();
    if (!open || !button) return;
    launcherMenuTrigger = button;
    dom.launcherMenu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    placeLauncherMenu(button);
    const first = dom.launcherMenu.querySelector('button');
    if (first && !SMOKE) first.focus({ preventScroll: true });
  }

  function closeLauncherMenu() {
    if (dom.launcherMenu.hidden) return;
    dom.launcherMenu.hidden = true;
    dom.launcherMenu.classList.remove('is-up');
    if (launcherMenuTrigger) launcherMenuTrigger.setAttribute('aria-expanded', 'false');
    launcherMenuTrigger = null;
  }

  // Under the + tile and right-aligned to it, kept inside the view; above the tile (.is-up) when
  // there is no room below (the normal case in Compact, where the + tile is on the bottom row).
  function placeLauncherMenu(button) {
    const menu = dom.launcherMenu;
    menu.classList.remove('is-up');
    const v = dom.viewLauncher.getBoundingClientRect();
    const b = button.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const left = Math.max(2, Math.min(b.right - v.left - mw, v.width - mw - 2));
    let top = b.bottom - v.top + 4;
    if (v.bottom - b.bottom < mh + 4) {
      top = b.top - v.top - mh - 4;
      menu.classList.add('is-up');
    }
    top = Math.max(2, Math.min(top, v.height - mh - 2));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function pickLauncher(kind) {
    const back = launcherMenuTrigger;
    closePopovers();
    if (back && back.isConnected) back.focus({ preventScroll: true });
    call('launcherPick', kind)
      .then(launcherAddResult)
      .catch(() => flashLauncher('launcher.addFailed'));
  }

  // What an add did, as a short line under the grid.
  function launcherAddResult(r) {
    if (!r || (r.error && r.error !== 'busy')) {
      flashLauncher('launcher.addFailed');
      return;
    }
    if (r.error || r.smoke) return;
    if (r.added > 0) flashLauncher('launcher.added', { n: r.added }, { ok: true });
    else if (r.full) flashLauncher('launcher.full', { max: state.launcher.max });
    else if (r.duplicate) flashLauncher('launcher.duplicate');
    else if (r.skipped) flashLauncher('launcher.addFailed');
  }

  function bindLauncher() {
    dom.launcherEmptyAdd.addEventListener('click', () => toggleLauncherMenu(dom.launcherEmptyAdd));
    dom.launcherMenu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-launcher-pick]');
      if (b) pickLauncher(b.dataset.launcherPick);
    });
    dom.launcherMenu.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      e.stopPropagation();
      const items = Array.from(dom.launcherMenu.querySelectorAll('button'));
      const i = items.indexOf(document.activeElement);
      const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
      if (next) next.focus({ preventScroll: true });
    });
  }

  // ---------- file drawer ----------

  const FILE_TYPES = [
    ['image', /^(png|jpe?g|gif|webp|bmp|svg|heic|ico|tiff?|avif)$/],
    ['video', /^(mp4|mkv|mov|avi|webm|wmv|m4v)$/],
    ['audio', /^(mp3|wav|flac|ogg|m4a|aac|opus)$/],
    ['doc', /^(pdf|docx?|odt|rtf|txt|md|pptx?|xlsx?|csv|epub)$/],
    ['code', /^(js|cjs|mjs|ts|tsx|jsx|py|cpp|cc|h|hpp|c|cs|java|json|html?|css|go|rs|sh|ps1|ya?ml|xml)$/],
    ['archive', /^(zip|rar|7z|tar|gz|bz2|xz)$/],
    ['app', /^(exe|msi|bat|cmd|lnk|appx|msix)$/]
  ];

  function fileExt(name) {
    const m = /\.([A-Za-z0-9]{1,6})$/.exec(name);
    return m ? m[1].toLowerCase() : '';
  }

  function fileType(item) {
    if (item.kind === 'dir') return 'folder';
    const ext = fileExt(item.name);
    for (const [type, re] of FILE_TYPES) if (re.test(ext)) return type;
    return 'other';
  }

  function fileSize(bytes) {
    if (!Number.isFinite(bytes)) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = bytes;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) {
      v /= 1024;
      u += 1;
    }
    const digits = u === 0 || v >= 10 ? 0 : 1;
    try {
      return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: digits }).format(v) + ' ' + units[u];
    } catch {
      return v.toFixed(digits) + ' ' + units[u];
    }
  }

  function drawerMeta(item) {
    if (item.missing) return t('drawer.missing');
    if (item.kind === 'dir') return t('drawer.folder');
    return fileSize(item.size);
  }

  // A short line under the tiles for a moment (an error, or what a drop did; opts.ok = not a warning).
  function flashDrawer(key, params, opts) {
    clearTimeout(drawerMessageTimer);
    drawerMessage = { key, params, ok: Boolean(opts && opts.ok) };
    drawerMessageTimer = setTimeout(() => {
      drawerMessage = null;
      if (expanded && panelView === 'drawer') renderDrawer();
    }, 3500);
    if (expanded && panelView === 'drawer') renderDrawer();
  }

  function renderDrawer() {
    const items = state.drawer.items;
    const has = items.length > 0;
    dom.viewDrawer.classList.toggle('has-files', has);
    setText(dom.drawerTitle, t(dragActive ? 'drawer.dropActive' : 'drawer.dropTitle'));
    setText(dom.drawerCount, items.length === 1 ? t('drawer.countOne') : t('drawer.countMany', { n: items.length }));
    let line = t('drawer.hintShort');
    if (drawerMessage) line = t(drawerMessage.key, drawerMessage.params);
    else if (dragActive) line = t('drawer.dropActive');
    setText(dom.drawerStatus, line);
    dom.drawerStatus.classList.toggle('is-warn', Boolean(drawerMessage && !drawerMessage.ok));

    const sig = lang + '|' + items.map((it) => [it.id, it.name, it.size, it.missing ? 1 : 0, it.kind, drawerIcons.get(it.id) ? 1 : 0].join(':')).join('/');
    if (sig !== drawerSig) {
      drawerSig = sig;
      const saved = captureListFocus(dom.drawerList);
      clear(dom.drawerList);
      for (const item of items) dom.drawerList.appendChild(buildDrawerTile(item));
      restoreListFocus(dom.drawerList, saved);
    }
    // phone: the share panel takes the tiles' place while it is open (no icon requests meanwhile).
    renderPhone();
    if (!phoneOpen) requestDrawerIcons(items);
  }

  function buildDrawerTile(item) {
    const li = make('li', 'dtile');
    li.dataset.id = item.id;
    li.dataset.type = fileType(item);
    li.classList.toggle('is-missing', item.missing);
    const hit = make('button', 'dtile__hit');
    hit.type = 'button';
    hit.dataset.role = 'hit';
    hit.draggable = !item.missing;
    hit.title = item.missing ? item.name + '\n' + t('drawer.missing') : item.name + (item.path ? '\n' + item.path : '');
    const iconBox = make('span', 'dtile__icon');
    const url = drawerIcons.get(item.id);
    if (url) {
      const img = make('img', 'dtile__img');
      img.alt = '';
      img.draggable = false;
      img.src = url;
      iconBox.append(img);
    } else if (item.kind === 'dir') {
      iconBox.append(svgIcon(['M2 4.6c0-.6.5-1.1 1.1-1.1h3.2l1.4 1.6h5.2c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H3.1c-.6 0-1.1-.5-1.1-1.1z']));
    } else {
      iconBox.append(make('span', 'dtile__ext', (fileExt(item.name) || '?').slice(0, 4).toUpperCase()));
    }
    hit.append(iconBox, make('span', 'dtile__name', item.name), make('span', 'dtile__meta', drawerMeta(item)));
    hit.addEventListener('click', () => openDrawerItem(item));
    // A tile dragged out becomes a real file drag (main calls webContents.startDrag).
    hit.addEventListener('dragstart', (e) => {
      e.preventDefault();
      if (item.missing) return;
      dragOutId = item.id;
      call('drawerStartDrag', item.id).catch(() => {});
    });
    const x = make('button', 'dtile__x');
    x.type = 'button';
    x.dataset.role = 'remove';
    x.setAttribute('aria-label', t('drawer.remove') + ': ' + item.name);
    x.title = t('drawer.remove');
    x.append(svgIcon(['M4.5 4.5l7 7M11.5 4.5l-7 7']));
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      removeDrawerItem(item.id);
    });
    li.append(hit, x);
    return li;
  }

  // The Windows file icons, asked for once per item.
  function requestDrawerIcons(items) {
    const ids = new Set(items.map((it) => it.id));
    for (const id of drawerIcons.keys()) if (!ids.has(id)) drawerIcons.delete(id);
    for (const item of items) {
      if (item.missing) {
        if (drawerIcons.get(item.id) === null) drawerIcons.delete(item.id); // ask again if it comes back
        continue;
      }
      // Folders keep Vortex's own folder icon (the shell's one for a folder path is a drive).
      if (item.kind === 'dir' || drawerIcons.has(item.id)) continue;
      drawerIcons.set(item.id, null);
      call('drawerIcon', item.id)
        .then((r) => {
          if (!r || !validImage(r.dataUrl) || !drawerIcons.has(item.id)) return;
          drawerIcons.set(item.id, r.dataUrl);
          if (expanded && panelView === 'drawer') renderDrawer();
        })
        .catch(() => {});
    }
  }

  function openDrawerItem(item) {
    if (item.missing) {
      flashDrawer('drawer.missing');
      return;
    }
    call('drawerOpen', item.id)
      .then((r) => {
        if (r && r.error === 'missing') flashDrawer('drawer.missing');
        else if (r && r.error) flashDrawer('drawer.openFailed', { name: oneLine(item.name, 40) });
        else if (r && r.revealed) flashDrawer('drawer.revealed');
      })
      .catch(() => flashDrawer('drawer.openFailed', { name: oneLine(item.name, 40) }));
  }

  function removeDrawerItem(id) {
    // Gone at once; main's next state confirms it.
    state.drawer.items = state.drawer.items.filter((it) => it.id !== id);
    renderDrawer();
    const first = dom.drawerList.querySelector('[data-role="hit"]');
    if (first && !dom.drawerList.contains(document.activeElement)) first.focus({ preventScroll: true });
    else if (!first) dom.panel.focus({ preventScroll: true });
    call('drawerRemove', id).catch(() => {});
  }

  function clearDrawer() {
    state.drawer.items = [];
    renderDrawer();
    dom.panel.focus({ preventScroll: true });
    call('drawerClear').catch(() => {});
  }

  function draggingFiles(e) {
    const types = e.dataTransfer && e.dataTransfer.types;
    // launcher: a tile reorder is never a file drop
    if (types && Array.prototype.indexOf.call(types, LAUNCHER_DRAG_TYPE) >= 0) return false;
    return Boolean(types) && Array.prototype.indexOf.call(types, 'Files') >= 0;
  }

  function overIsland(e) {
    return Boolean(e.target && e.target.closest && e.target.closest('#pill, #panel'));
  }

  function setDragActive(on) {
    clearTimeout(dragEndTimer);
    if (on === dragActive) return;
    dragActive = on;
    dom.island.classList.toggle('is-dragover', on);
    if (!on && dom.viewLauncher.classList.contains('is-drop')) {
      dom.viewLauncher.classList.remove('is-drop');
      if (expanded && panelView === 'launcher') renderLauncher();
    }
    syncInteractive();
    if (!on) recheckHover();
    if (expanded && panelView === 'drawer') renderDrawer();
  }

  // Where a drop goes: the open Launcher tab keeps it; everything else (the collapsed pill too) is the Drawer.
  function dropTarget() {
    return expanded && panelView === 'launcher' ? 'launcher' : 'drawer';
  }

  // Launcher drop highlight and its "drop to add" line.
  function setLauncherDrop(on) {
    dom.viewLauncher.classList.toggle('is-drop', Boolean(on));
    if (expanded && panelView === 'launcher') renderLauncher();
  }

  // What a drawer drop did, as one short line under the tiles.
  function drawerAddResult(r) {
    if (!r || r.error || (!r.added && r.skipped)) {
      flashDrawer('drawer.addFailed');
      return;
    }
    const added = Math.max(0, Math.round(num(r.added, 0)));
    const skipped = Math.max(0, Math.round(num(r.skipped, 0)));
    const evicted = Math.max(0, Math.round(num(r.evicted, 0)));
    if (!added) return;
    if (evicted > 0) flashDrawer('drawer.evicted', { n: evicted }, { ok: true });
    else if (skipped > 0) flashDrawer('drawer.partial', { added, skipped }, { ok: true });
    else if (added === 1) flashDrawer('drawer.addedOne', null, { ok: true });
    else flashDrawer('drawer.added', { n: added }, { ok: true });
  }

  // dragover repeats while files are over the island; when it stops, the drag has left.
  function armDragEnd(ms) {
    clearTimeout(dragEndTimer);
    dragEndTimer = setTimeout(() => setDragActive(false), ms);
  }

  // Files dragged onto the pill or the open panel open the drawer and can be dropped anywhere on it.
  function onDragOver(e) {
    if (!draggingFiles(e)) return;
    e.preventDefault(); // the page itself never navigates to a dropped file
    if (dragOutId || !overIsland(e)) {
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    // Copy: the file stays where it is (a "move" would make Explorer delete the original).
    e.dataTransfer.dropEffect = 'copy';
    if (!dragActive) {
      const target = dropTarget();
      setDragActive(true);
      autoExpanded = false;
      if (target === 'launcher') setLauncherDrop(true); // the launcher keeps its tab
      else if (!expanded) setExpanded(true, { view: 'drawer' });
      else if (panelView !== 'drawer') showView('drawer');
    }
    armDragEnd(400);
  }

  function onDrop(e) {
    if (!draggingFiles(e)) return;
    e.preventDefault();
    const target = dropTarget(); // read before the highlight goes
    setDragActive(false);
    if (dragOutId) {
      dragOutId = null; // a tile dropped back on the island: nothing to do
      return;
    }
    if (!overIsland(e)) return;
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (!files.length) return;
    if (target === 'launcher') {
      call('launcherAdd', files)
        .then(launcherAddResult)
        .catch(() => flashLauncher('launcher.addFailed'));
      return;
    }
    if (!expanded) setExpanded(true, { view: 'drawer' });
    else if (panelView !== 'drawer') showView('drawer');
    call('drawerAdd', files)
      .then(drawerAddResult)
      .catch(() => flashDrawer('drawer.addFailed'));
  }

  // Open-panel size: 'classic' (default, smaller and narrower) or 'large' (560 x 218).
  function islandSize() {
    return state.settings && state.settings.islandSize === 'large' ? 'large' : 'classic';
  }

  // theme: 'formal' (Classic, the default), 'vivid' or 'calm'; anything else reads as 'formal'.
  function themeName() {
    const theme = state.settings && state.settings.theme;
    return ['calm', 'vivid'].includes(theme) ? theme : 'formal';
  }

  let looksShown = ''; // looks (Vortex2): the page (and Home style) the fill last played on

  // ---------- lux (Vortex2): Classic's colour-as-light ----------
  // The island stays black; what is going on shows only as soft light inside it: a warm apricot
  // while the agent works, amber (breathing) while it waits for you, a blue ripple once when it is
  // done, violet for a running focus timer, and the song's cover colours drifting while music
  // plays. Moments move the shape: one hop when the agent is done, two knocks every 3.2 s while it
  // waits. The panel gets the same light, quieter, behind its page.
  let luxPrevTone = 'idle';
  let luxHopTimer = null;
  const luxCover = new Map(); // art url -> [r, g, b] (null while it is being read)

  if (SMOKE) document.documentElement.classList.add('lux-still'); // stable screenshots

  function luxOn() {
    return themeName() === 'formal' && !(state.settings && state.settings.lux === false);
  }

  function syncLux(tone, mode) {
    const on = luxOn();
    dom.island.dataset.lux = on ? 'on' : 'off';
    if (!on) {
      luxPrevTone = tone;
      return;
    }
    let light = 'rest';
    if (mode === 'claude' && tone === 'working') light = 'claude';
    else if (mode === 'claude' && tone === 'waiting') light = 'ask';
    else if (mode === 'claude' && tone === 'done') light = 'done';
    else if (mode === 'music') light = 'music';
    else if (state.timer && state.timer.status === 'running') light = 'focus';
    if (expanded && light === 'rest' && featured() && featured().status === 'playing') light = 'music';
    dom.island.dataset.light = light;
    if (tone === 'done' && luxPrevTone !== 'done' && !SMOKE) {
      dom.island.classList.remove('lux-hop');
      void dom.island.offsetWidth; // restart
      dom.island.classList.add('lux-hop');
      clearTimeout(luxHopTimer);
      luxHopTimer = setTimeout(() => dom.island.classList.remove('lux-hop'), 1300);
    }
    luxPrevTone = tone;
    if (light === 'music') {
      const rgb = coverRgb(artFor(featured()));
      const base = rgb || [224, 31, 76];
      dom.island.style.setProperty('--lux-c1', base.join(','));
      dom.island.style.setProperty('--lux-c2', hueShift(base, 48, 0.02).join(','));
      dom.island.style.setProperty('--lux-c3', hueShift(base, -38, 0.1).join(','));
    }
  }

  // The cover's main colour: a 12 x 12 copy, each pixel weighted by how colourful it is (near-black
  // and grey pixels count little). Read once per cover; render() runs again when it is ready.
  function coverRgb(url) {
    if (!url) return null;
    if (luxCover.has(url)) return luxCover.get(url);
    luxCover.set(url, null);
    if (luxCover.size > 24) luxCover.delete(luxCover.keys().next().value);
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 12;
        c.height = 12;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 12, 12);
        const d = g.getImageData(0, 0, 12, 12).data;
        let r = 0, gr = 0, b = 0, w = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          if (mx < 24) continue;
          const sat = (mx - mn) / 255;
          const wt = 0.08 + sat * sat * 3;
          r += d[i] * wt;
          gr += d[i + 1] * wt;
          b += d[i + 2] * wt;
          w += wt;
        }
        luxCover.set(url, w ? [r / w, gr / w, b / w].map(Math.round) : [224, 31, 76]);
        render();
      } catch {
        luxCover.set(url, [224, 31, 76]);
      }
    };
    img.src = url;
    return null;
  }

  // The colour `deg` degrees round the colour wheel, kept colourful and mid-light, so the three
  // pools of a cover never turn grey or white.
  function hueShift(rgb, deg, light) {
    const [r, g, b] = rgb.map((v) => v / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = ((h * 60 + deg) % 360 + 360) % 360;
    const s = Math.max(d ? d / (1 - Math.abs(2 * l - 1)) : 0, 0.55);
    const L = Math.min(0.72, Math.max(0.42, l + (light || 0)));
    const c = (1 - Math.abs(2 * L - 1)) * s;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = L - c / 2;
    const [a, bb, cc] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [a, bb, cc].map((v) => Math.round((v + m) * 255));
  }

  // looks (Vortex2): the Home page style: 'dials' (the default), 'colours' or 'classic' (weather,
  // the mini player and the latest notifications, as before).
  function homeStyle() {
    const v = state.settings && state.settings.homeStyle;
    return v === 'classic' || v === 'colours' ? v : 'dials';
  }

  // looks (Vortex2): the current value of a looks setting, as its segmented control shows it.
  function looksValue(key) {
    if (key === 'limitStyle') return limitStyle();
    if (key === 'homeStyle') return homeStyle();
    return '';
  }

  // looks (Vortex2): the Limits page style, 'gauge' unless 'bars' was chosen.
  function limitStyle() {
    return state.settings && state.settings.limitStyle === 'bars' ? 'bars' : 'gauge';
  }

  // theme: the Vivid accent, 'azure' unless one of the other three was chosen.
  function accentName() {
    const accent = state.settings && state.settings.themeAccent;
    return ['violet', 'teal', 'rose'].includes(accent) ? accent : 'azure';
  }

  // ---------- settings: group list ----------

  // The list on the left of Settings lights the group in view. A click on it scrolls there and
  // keeps that entry lit (pinned) until the user scrolls the view themselves.
  let navPinned = false;
  let navFrame = 0;

  function markSettingsNav(group) {
    for (const b of dom.setNav.querySelectorAll('[data-group]')) {
      if (b.dataset.group === group) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  // The group in view: the last one whose top has reached the middle of the view, or the last group
  // once the view is scrolled to its end (a short last group never reaches the top).
  function syncSettingsNav() {
    navFrame = 0;
    if (panelView !== 'settings' || navPinned) return;
    const box = dom.viewSettings;
    const groups = box.querySelectorAll('.sgroup');
    if (!groups.length) return;
    // A group counts as "in view" once its heading reaches the middle of the view.
    const limit = box.getBoundingClientRect().top + box.clientHeight / 2;
    let current = groups[0];
    for (const g of groups) if (g.getBoundingClientRect().top <= limit) current = g;
    if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) current = groups[groups.length - 1];
    markSettingsNav(current.dataset.group);
  }

  function goToSettingsGroup(group) {
    const box = dom.viewSettings;
    const section = box.querySelector('.sgroup[data-group="' + group + '"]');
    if (!section) return;
    const top = section.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const still = motionOff();
    navPinned = true;
    markSettingsNav(group);
    box.scrollTo({ top: Math.max(0, top - 6), behavior: still ? 'auto' : 'smooth' });
  }

  // ---------- render: settings ----------

  function renderSwitches() {
    const s = state.settings;
    // theme: Formal keeps the light off, so its switch reads off and cannot be changed there; the
    // stored value stays as it was and comes back with Calm.
    const fxLocked = themeName() === 'formal';
    const login = state.loginItem;
    for (const sw of document.querySelectorAll('.switch[data-setting]')) {
      const key = sw.dataset.setting;
      const locked = fxLocked && key === 'effects';
      // startup: the switch shows Windows' real state, not the stored intent
      const checked = key === 'launchAtLogin' ? login.on : locked ? false : !!s[key];
      sw.setAttribute('aria-checked', String(checked));
      sw.disabled = locked || (key === 'launchAtLogin' && login.supported === false);
      sw.closest('.setting')?.classList.toggle('is-locked', locked);
    }
    if (dom.effectsHint) setText(dom.effectsHint, t(fxLocked ? 'settings.effectsFormal' : 'settings.effectsHint'));
    // startup: a warning when Windows has the entry switched off or did not take the change
    if (dom.launchAtLoginHint) {
      const warn = login.blocked ? 'settings.launchAtLoginBlocked' : login.error === 'failed' ? 'settings.launchAtLoginFailed' : null;
      setText(dom.launchAtLoginHint, t(warn || 'settings.launchAtLoginHint'));
      dom.launchAtLoginHint.classList.toggle('is-warn', Boolean(warn));
    }
  }

  // Each choice shows today's date in that format (in the UI language) above its name; the
  // weather choice shows the current temperature, or "No data"; the countdown choice (countdown)
  // shows the live countdown text, or "No data".
  function renderPillDateChoices() {
    const format = pillDateFormat();
    const now = clockNow();
    const w = weatherShown();
    const cd = Limits.countdownText(t, state.limits.usage, now.getTime(), lang);
    for (const b of dom.pillDateSeg.querySelectorAll('button[data-pill-date]')) {
      const f = b.dataset.pillDate;
      const checked = f === format;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1;
      const sample = f === 'weather' ? (w ? temp(w.current.temp) : t('settings.pillDateNoWeather'))
        : f === 'countdown' ? (cd || t('settings.pillDateNoCountdown'))
          : PillDate.format(now, f, lang);
      setText(b.querySelector('.seg__sample'), sample);
    }
  }

  // ---------- update ----------
  // update: the action for an available release, in this order (first match wins): unpackaged ->
  // open the release page; blocked -> show the file (a blocked install keeps phase 'ready');
  // ready -> restart and install; otherwise download.
  function updateAction(u) {
    if (!u.packaged) return { key: 'update.openPage', run: () => call('updateOpenPage', 'page'), disabled: false };
    if (u.error === 'blocked') return { key: 'update.showFile', run: () => call('updateOpenPage', 'file'), disabled: false };
    if (u.phase === 'ready') return { key: 'update.install', run: () => call('updateInstall'), disabled: u.installing };
    return { key: 'update.download', run: () => call('updateDownload'), disabled: u.phase === 'downloading' };
  }

  function updateStatusText(u) {
    if (u.error === 'blocked') return { text: t('update.errorBlocked'), warn: true };
    const v = u.latest ? u.latest.version : '';
    switch (u.phase) {
      case 'checking': return { text: t('update.checking'), warn: false };
      case 'available': return { text: `${t('update.available', { version: v })} · ${t('update.availableSub', { current: u.current })}`, warn: false };
      case 'downloading': {
        const pct = u.progress ? Math.min(100, Math.round((u.progress.received / u.progress.total) * 100)) : 0;
        return { text: t('update.downloading', { pct }), warn: false };
      }
      case 'ready': return { text: `${t('update.ready')} · ${t('update.installHint')} ${t('update.unsignedHint')}`, warn: false };
      case 'error':
        if (u.error === 'rate-limited') return { text: t('update.errorRate'), warn: true };
        if (u.error === 'download') return { text: t('update.errorDownload'), warn: true };
        if (u.error === 'verify') return { text: t('update.errorVerify'), warn: true };
        return { text: t('update.error'), warn: false };
      default: break;
    }
    if (u.lastCheckAt === null) return { text: t('update.never'), warn: false };
    const when = new Date(u.lastCheckAt);
    const time = localDateStr(when) === localDateStr(clockNow())
      ? hhmm(when)
      : when.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' });
    return { text: t('update.upToDate', { time }), warn: false };
  }

  function renderUpdate() {
    const u = state.update;
    const action = u.available ? updateAction(u) : null;
    const status = updateStatusText(u);
    const version = $('aboutVersion');
    if (version) setText(version, t('update.version', { version: u.current }));
    const dev = $('aboutDev');
    if (dev) dev.hidden = u.packaged;
    const st = $('updateStatus');
    if (st) {
      setText(st, status.text);
      st.classList.toggle('is-warn', status.warn);
    }
    const bar = $('updateBar');
    if (bar) {
      const show = u.phase === 'downloading' && Boolean(u.progress);
      bar.hidden = !show;
      if (show) bar.style.setProperty('--update-pct', `${Math.min(100, (u.progress.received / u.progress.total) * 100).toFixed(1)}%`);
    }
    const checkBtn = $('btnUpdateCheck');
    if (checkBtn) checkBtn.disabled = u.phase === 'checking';
    for (const id of ['btnUpdateAction', 'homeUpdateAction']) {
      const b = $(id);
      if (!b) continue;
      b.hidden = !action;
      if (action) {
        setText(b, t(action.key));
        b.disabled = Boolean(action.disabled);
      }
    }
    const notes = $('btnUpdateNotes');
    if (notes) {
      notes.hidden = !u.latest || !u.available;
      setText(notes, t(u.error === 'blocked' ? 'update.openPage' : 'update.whatsNew'));
    }
    const dot = $('aboutDot');
    if (dot) dot.hidden = !u.available;
    const card = $('homeUpdate');
    if (card) {
      card.hidden = !(u.available && !u.dismissed);
      if (!card.hidden) setText($('homeUpdateText'), t('update.available', { version: u.latest.version }));
    }
  }

  function bindUpdateEvents() {
    const runAction = () => {
      const u = state.update;
      if (u.available) updateAction(u).run();
    };
    $('btnUpdateCheck')?.addEventListener('click', () => call('updateCheckNow'));
    $('btnUpdateAction')?.addEventListener('click', runAction);
    $('homeUpdateAction')?.addEventListener('click', runAction);
    $('btnUpdateNotes')?.addEventListener('click', () => call('updateOpenPage', 'page'));
    $('homeUpdateLater')?.addEventListener('click', () => {
      if (state.update.latest) call('updateDismiss', state.update.latest.version);
    });
  }

  function renderSettings() {
    renderUpdate(); // update: Settings > About
    const s = state.settings;
    const current = s.language === 'en' || s.language === 'tr' ? s.language : 'auto';
    for (const b of dom.langSeg.querySelectorAll('button')) {
      const checked = b.dataset.lang === current;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1; // roving tabindex: one Tab stop, arrow keys move the choice
    }
    const theme = themeName();
    for (const b of dom.themeSeg.querySelectorAll('button[data-theme-choice]')) {
      const checked = b.dataset.themeChoice === theme;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1;
    }
    // theme: the accent swatches belong to Vivid only.
    if (dom.accentRow) dom.accentRow.hidden = theme !== 'vivid';
    if (dom.accentSeg) {
      const accent = accentName();
      for (const b of dom.accentSeg.querySelectorAll('button[data-accent-choice]')) {
        const checked = b.dataset.accentChoice === accent;
        b.setAttribute('aria-checked', String(checked));
        b.tabIndex = checked ? 0 : -1;
      }
    }
    // looks (Vortex2): the segmented choices stored under data-looks-key
    for (const seg of document.querySelectorAll('.segmented[data-looks-key]')) {
      const value = looksValue(seg.dataset.looksKey);
      for (const b of seg.querySelectorAll('button[data-looks-value]')) {
        const checked = b.dataset.looksValue === value;
        b.setAttribute('aria-checked', String(checked));
        b.tabIndex = checked ? 0 : -1;
      }
    }
    const size = islandSize();
    for (const b of dom.sizeSeg.querySelectorAll('button')) {
      const checked = b.dataset.size === size;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1;
    }
    // scale: the zoom choice
    const scale = Number(state.settings.uiScale) || 100;
    if (dom.scaleSeg) {
      for (const b of dom.scaleSeg.querySelectorAll('button[data-scale]')) {
        const checked = Number(b.dataset.scale) === scale;
        b.setAttribute('aria-checked', String(checked));
        b.tabIndex = checked ? 0 : -1;
      }
    }
    renderPillDateChoices();
    renderSwitches();
    renderHideTabs(); // tabs:
    // clipboard: the auto-clear choice
    const clipAuto = state.settings.clipboardAutoClear;
    for (const b of dom.clipAutoSeg.querySelectorAll('button[data-clip-auto]')) {
      const checked = b.dataset.clipAuto === clipAuto;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1;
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
    renderCodexSettings();
    renderLimitSettings();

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
    renderCaptureSetting(); // shot:

    renderCitySettings();
    renderMutedApps();
    renderMusicSettings();
  }

  // Codex: connection status, the one-time approval note and the connect / update buttons.
  function renderCodexSettings() {
    const c = state.connection.codex;
    dom.codexStatus.classList.remove('is-ok', 'is-warn', 'is-off');
    let text;
    if (codexBusy) {
      text = t('settings.busy');
      dom.codexStatus.classList.add('is-warn');
    } else if (c.installed && !c.upToDate) {
      text = t('settings.outdated');
      dom.codexStatus.classList.add('is-warn');
    } else if (c.installed && (c.trust === 'trusted' || c.trust === 'managed')) {
      text = t('settings.codexConnected') + ' · ' + t('settings.codexTrusted');
      dom.codexStatus.classList.add('is-ok');
    } else if (c.installed) {
      text = t('settings.codexConnected');
      dom.codexStatus.classList.add('is-warn');
    } else {
      text = t('settings.codexNotConnected');
      dom.codexStatus.classList.add('is-off');
    }
    setText(dom.codexText, text);
    let note = '';
    if (c.trust === 'codex-missing') note = t('settings.codexMissing');
    else if (c.installed && c.trust !== 'trusted' && c.trust !== 'managed') note = t('settings.codexReview');
    dom.codexNote.hidden = !note || codexBusy;
    setText(dom.codexNote, note);
    dom.codexError.hidden = !c.error;
    setText(dom.codexError, c.error ? t('settings.error', { error: oneLine(c.error, 200) }) : '');
    setText(dom.btnCodex, c.installed ? t('settings.codexDisconnect') : t('settings.codexConnect'));
    dom.btnCodex.classList.toggle('btn--primary', !c.installed);
    dom.btnCodex.disabled = codexBusy;
    dom.btnCodexUpdate.hidden = !(c.installed && !c.upToDate);
    dom.btnCodexUpdate.disabled = codexBusy;
  }

  function runCodexConnection(action) {
    if (codexBusy) return;
    codexBusy = true;
    render();
    call(action === 'disconnect' ? 'codexDisconnect' : 'codexConnect')
      .then((result) => {
        if (!isObj(result)) return;
        if (result.error) {
          state.connection = Object.assign({}, state.connection, {
            codex: Object.assign({}, state.connection.codex, { error: String(result.error) })
          });
        } else {
          state.connection = Object.assign({}, state.connection, result);
          state.connection.codex = normCodexConnection(state.connection.codex);
        }
      })
      .catch((err) => {
        state.connection = Object.assign({}, state.connection, {
          codex: Object.assign({}, state.connection.codex, { error: String((err && err.message) || err) })
        });
      })
      .then(() => {
        codexBusy = false;
        render();
      });
  }

  // ---------- limits: Settings › Limits ----------

  function stepperValue(which) {
    const s = state.settings;
    if (which === 'sleepAt') return s.lumoSleepAt;
    const i = Number(which.slice(-1));
    return s.limitThresholds[i];
  }

  function stepperRange(which) {
    return which === 'sleepAt' ? [50, 100] : [5, 100];
  }

  function renderLimitSettings() {
    for (const box of document.querySelectorAll('.stepper[data-stepper]')) {
      const which = box.dataset.stepper;
      const value = stepperValue(which);
      const [lo, hi] = stepperRange(which);
      const out = box.querySelector('.stepper__value');
      const text = Limits.pctText(value, lang);
      setText(out, text);
      out.setAttribute('aria-valuenow', String(value));
      out.setAttribute('aria-valuetext', text);
      const labelId = out.getAttribute('aria-labelledby');
      const label = labelId && $(labelId) ? $(labelId).textContent : '';
      const [down, up] = box.querySelectorAll('.stepper__btn');
      down.disabled = value <= lo;
      up.disabled = value >= hi;
      down.setAttribute('aria-label', t('settings.stepDown', { label }));
      up.setAttribute('aria-label', t('settings.stepUp', { label }));
      down.title = down.getAttribute('aria-label');
      up.title = up.getAttribute('aria-label');
    }
    for (const row of document.querySelectorAll('.setting[data-threshold]')) {
      row.querySelector('.setting__error').hidden = Number(row.dataset.threshold) !== thresholdErrorRow;
    }
    renderRenewSettings();

    const c = state.connection.statusline;
    dom.slStatus.classList.remove('is-ok', 'is-warn', 'is-off');
    let text;
    if (slBusy) {
      text = t('settings.busy');
      dom.slStatus.classList.add('is-warn');
    } else if (c.installed && !c.upToDate) {
      text = t('settings.outdated');
      dom.slStatus.classList.add('is-warn');
    } else if (c.installed) {
      text = t('settings.claudeLimitsConnected');
      dom.slStatus.classList.add('is-ok');
    } else {
      text = t('settings.claudeLimitsOff');
      dom.slStatus.classList.add('is-off');
    }
    setText(dom.slText, text);
    dom.slNew.hidden = !slOffer || c.installed || slBusy;
    dom.btnSlAdd.disabled = slBusy;
    const error = c.error ? t('settings.error', { error: oneLine(c.error, 200) })
      : slNotCommand && !c.installed ? t('settings.claudeLimitsNotCommand') : '';
    dom.slError.hidden = !error || slBusy;
    setText(dom.slError, error);
    setText(dom.btnSl, c.installed ? (c.upToDate ? t('settings.disconnect') : t('settings.update')) : t('settings.connect'));
    dom.btnSl.classList.toggle('btn--primary', !c.installed || !c.upToDate);
    dom.btnSl.disabled = slBusy;
  }

  // renew: the main day choice (the largest day) and the "also 1 day" switch, which is locked on
  // while the main choice is 1 day. The 5-hour switch is a plain data-setting switch.
  function renewMainDay() {
    return Math.max(...state.settings.limitRenewDays);
  }

  function renderRenewSettings() {
    if (!dom.renewDaysSeg || !dom.renewDayOne) return;
    const main = renewMainDay();
    for (const b of dom.renewDaysSeg.querySelectorAll('button[data-renew-days]')) {
      const checked = Number(b.dataset.renewDays) === main;
      b.setAttribute('aria-checked', String(checked));
      b.tabIndex = checked ? 0 : -1;
    }
    const locked = main === 1;
    const on = locked || state.settings.limitRenewDays.includes(1);
    dom.renewDayOne.setAttribute('aria-checked', String(on));
    dom.renewDayOne.disabled = locked;
    dom.renewDayOne.closest('.setting')?.classList.toggle('is-locked', locked);
  }

  function chooseRenewDays(main) {
    const dayOne = state.settings.limitRenewDays.includes(1);
    changeSetting({ limitRenewDays: composeRenewDays(main, dayOne) });
  }

  // One step of a stepper. A threshold change that would break the ascending order is refused
  // with an inline note and nothing is sent.
  function stepLimit(which, delta) {
    const [lo, hi] = stepperRange(which);
    const value = clamp(stepperValue(which) + delta, lo, hi);
    if (value === stepperValue(which)) return;
    if (which === 'sleepAt') {
      changeSetting({ lumoSleepAt: value });
      return;
    }
    const i = Number(which.slice(-1));
    const next = state.settings.limitThresholds.slice();
    next[i] = value;
    if (!Limits.validThresholds(next)) {
      thresholdErrorRow = i;
      renderLimitSettings();
      return;
    }
    thresholdErrorRow = -1;
    changeSetting({ limitThresholds: next });
  }

  function runStatusline(action, allowNew) {
    if (slBusy) return;
    slBusy = true;
    render();
    call(action === 'disconnect' ? 'statuslineDisconnect' : 'statuslineConnect', allowNew === true)
      .then((result) => {
        if (!isObj(result)) return;
        if (result.error) {
          state.connection = Object.assign({}, state.connection, {
            statusline: Object.assign({}, state.connection.statusline, { error: String(result.error) })
          });
          return;
        }
        const st = result.statuslineState;
        slOffer = st === 'refused-no-statusline';
        slNotCommand = st === 'refused-not-command';
        const { statuslineState, ...connection } = result;
        state.connection = Object.assign({}, state.connection, connection);
        state.connection.codex = normCodexConnection(state.connection.codex);
        state.connection.statusline = normStatuslineConnection(state.connection.statusline);
      })
      .catch((err) => {
        state.connection = Object.assign({}, state.connection, {
          statusline: Object.assign({}, state.connection.statusline, { error: String((err && err.message) || err) })
        });
      })
      .then(() => {
        slBusy = false;
        render();
      });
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
    renderServiceGuides();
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
    if (pillMode === 'limit') return 'usage';
    // timer: double-clicking the countdown (or the "Time's up" card, which the first click of the
    // double-click silences) opens the timer tab.
    if (dom.island.dataset.timer) return 'focus';
    if (pillMode === 'status' && statusFlash && statusFlash.kind === 'timer') return 'focus';
    if (pillMode === 'status' && statusFlash && statusFlash.kind === 'shot') return 'drawer'; // shot: the new file
    if (Date.now() - alarmAckAt < 1500) return 'focus';
    // phone: a file from the phone, or the share still running, opens the Drawer (with the panel).
    if (pillMode === 'status' && statusFlash && statusFlash.kind === 'phone') return 'drawer';
    if (state.phone.running) return 'drawer';
    return lastTab;
  }

  function setExpanded(next, opts) {
    if (next && tucked) setTucked(false); // tuck (Vortex2): opening (shortcut, tray, a request) brings it back
    shapeAnimUntil = Date.now() + 700; // Linux window shape: the whole window while it opens / closes
    setTimeout(reportHitRects, 0);
    const options = opts || {};
    const value = !!next;
    if (value === expanded) {
      // An explicit open of an already open island hands it over to the user.
      if (value && !options.auto) autoExpanded = false;
      if (value && options.view) showView(options.view);
      return;
    }
    expanded = value;
    looksShown = ''; // looks (Vortex2): every open plays the fill again
    autoExpanded = value && options.auto === true;
    const focusInside = dom.panel.contains(document.activeElement);
    dom.pill.tabIndex = value ? -1 : 0;
    if (value) {
      dropPeeks();
      clearStrip(); // strip: opening resets the status line to idle (collapsing sets nothing)
      // timer: opening the island acknowledges a ringing alarm. The tab is picked first, so the
      // "Time's up" card still leads to the timer tab.
      const timerTab = contextTab() === 'focus';
      stopAlarm({ render: false });
      if (timerTab && !options.view) options.view = 'focus';
      osdUntil = 0;
      panelArmedAt = performance.now() + ARM_MS;
      panelView = normalizeView(options.view) || contextTab();
      if (panelView !== 'settings') lastTab = panelView;
      else navPinned = false;
      clearLeaving();
      // Opening takes the frame at once: the open morph already grows the panel out of the notch.
      frameKey = frameOf(panelView);
      clearTimeout(resizeTimer);
      dom.island.classList.remove('is-resizing');
      // The content fades in with the panel. A view that was hidden gets no transition when it
      // shows, so it fades in by animation instead (which also replaces a tab-switch slide left on
      // it from before, which would replay and push it sideways).
      for (const node of Object.values(VIEWS)) node.classList.remove('is-entering', 'is-entering-frame');
      if (VIEWS[panelView]) VIEWS[panelView].classList.add('is-entering-open');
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
      dom.claudeStrip.scrollLeft = 0;
      if (panelView === 'usage') requestUsageRefresh(false);
      startTick();
      // Keyboard users land in the panel, not on the hidden pill (and never directly on Allow).
      if (!autoExpanded) dom.panel.focus({ preventScroll: true });
    } else {
      closeMenu();
      closePopovers();
      clearLeaving();
      dom.island.classList.remove('is-expanded');
      dom.panel.setAttribute('aria-hidden', 'true');
      dom.pill.setAttribute('aria-expanded', 'false');
      stopTick();
      if (focusInside) dom.pill.focus({ preventScroll: true });
      // Leave settings once the collapse animation is over.
      setTimeout(() => {
        if (!expanded && panelView === 'settings') {
          panelView = lastTab;
          syncViewAttr(); // data-tab keeps the large Settings frame only while the panel closes
          renderHeader(dom.island.dataset.tone);
        }
      }, 300);
      // battery: a crossing that happened while the island was open shows now
      checkBattery();
      render();
    }
    syncViewAttr();
    if (options.notify !== false) api.setExpanded(expanded);
    recheckHover();
  }

  function syncViewAttr() {
    dom.island.dataset.view = expanded ? (panelView === 'settings' ? 'settings' : 'expanded') : 'compact';
    dom.island.dataset.tab = panelView;
    syncFrame();
  }

  // Smoke screenshots and the OS "reduce motion" setting skip every animation.
  function motionOff() {
    return document.documentElement.classList.contains('no-anim') ||
      Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // Settings has its own large frame; every other view uses the chosen island size.
  function frameOf(view) {
    return view === 'settings' ? 'settings' : islandSize();
  }

  // While the panel is open, a new frame (Settings in or out, Classic <-> Large) glides there:
  // .is-resizing turns on the transition of --island-w / --panel-h for one glide. It stays on
  // until the glide is over, because taking it off early would snap the panel to the end size;
  // a second change during the glide just retargets it. A closed panel takes its frame at once.
  // The window itself never resizes (fixed 780 x 480, see window.js), so nothing can flicker there.
  function syncFrame() {
    const next = frameOf(panelView);
    if (next === frameKey) return;
    const glide = frameKey !== null && expanded && !motionOff();
    frameKey = next;
    clearTimeout(resizeTimer);
    if (!glide) {
      dom.island.classList.remove('is-resizing'); // a closed panel (or reduced motion) just snaps
      if (expanded) recheckHover();
      return;
    }
    dom.island.classList.add('is-resizing');
    resizeTimer = setTimeout(() => {
      dom.island.classList.remove('is-resizing');
      // The panel may have shrunk out from under a cursor that has not moved (Back from Settings):
      // Chromium sends no pointerleave for that, so read :hover again or the transparent window
      // around the smaller panel would keep catching clicks.
      recheckHover();
    }, SIZE_MS + 60);
  }

  // -1 when the new view sits left of the old one in the dock, 1 when right (Settings is last).
  function slideDir(from, to) {
    return Math.sign(VIEW_ORDER.indexOf(to) - VIEW_ORDER.indexOf(from)) || 1;
  }

  // The old view stays where it was (pinned with top / height over the new one) for one short
  // fade, then hides. It takes no clicks or focus meanwhile.
  function leaveView(node, dir) {
    clearLeaving();
    if (!node || node.hidden || motionOff()) return;
    node.style.top = node.offsetTop + 'px';
    node.style.height = node.offsetHeight + 'px';
    node.style.setProperty('--leave-x', -dir * 8 + 'px');
    node.inert = true;
    node.classList.add('is-leaving');
    leaving = node;
    leaveTimer = setTimeout(clearLeaving, LEAVE_MS);
  }

  function clearLeaving() {
    clearTimeout(leaveTimer);
    const node = leaving;
    if (!node) return;
    leaving = null;
    node.classList.remove('is-leaving');
    node.style.removeProperty('top');
    node.style.removeProperty('height');
    node.style.removeProperty('--leave-x');
    node.inert = false;
    node.hidden = node !== VIEWS[panelView];
  }

  // Restarts the enter animation of the new view (and of the title in the top strip): a slide from
  // the side of its tab, or, when the frame changes size too, a late fade while the panel glides.
  function enterView(node, dir, frameChange) {
    const title = dom.hdNameA.parentElement;
    node.classList.remove('is-entering', 'is-entering-frame', 'is-entering-open');
    title.classList.remove('is-swap');
    node.style.setProperty('--enter-x', dir * 12 + 'px');
    void node.offsetWidth; // restart the animations
    node.classList.add(frameChange ? 'is-entering-frame' : 'is-entering');
    title.classList.add('is-swap');
  }

  function showView(view) {
    const next = normalizeView(view) || lastTab;
    closePopovers();
    if (next !== panelView) {
      closeMenu();
      const prev = panelView;
      const frameChange = frameOf(next) !== frameOf(prev);
      const dir = slideDir(prev, next);
      // A frame change has its own motion (the glide); the old view just goes.
      if (expanded && !frameChange) leaveView(VIEWS[prev], dir);
      else clearLeaving();
      panelView = next;
      if (next !== 'settings') lastTab = next;
      else navPinned = false;
      enterView(VIEWS[next], dir, frameChange);
      if (next === 'usage' && expanded) requestUsageRefresh(false);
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
    const want = tucked ? hover.tuck
      : (hover.pill && !expanded) || (hover.bubble && !expanded) || (hover.panel && expanded) || dragActive;
    if (want === interactive) return;
    interactive = want;
    api.setInteractive(want);
  }

  // Linux: the window gets no mouse moves while it lets clicks through, so it can never notice the
  // pointer arriving. Main polls the cursor against the visible pill / panel rects sent from here.
  function reportHitRects() {
    if (typeof api.setHitRects !== 'function') return;
    const rects = [];
    // tuck (Vortex2): only the thin line takes the mouse (no shadow room: clicks right below it go through).
    if (tucked) {
      const r = dom.tuck.getBoundingClientRect();
      rects.push({ x: Math.round(r.left), y: Math.max(0, Math.round(r.top)), width: Math.round(r.width), height: Math.round(r.height), pad: 0 });
      const key = JSON.stringify(rects);
      if (key === lastHitRects) return;
      lastHitRects = key;
      api.setHitRects(rects);
      return;
    }
    const nodes = expanded ? [dom.panel] : [dom.pill];
    if (!expanded && bubbleShown()) nodes.push(dom.timerBubble); // bubble (Vortex2)
    if (Date.now() < shapeAnimUntil) {
      rects.push({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
      nodes.length = 0;
    }
    for (const node of nodes) {
      if (!node) continue;
      const r = node.getBoundingClientRect();
      // lux (Vortex2): the hop and the knock stretch the closed island a few px below its box
      const bump = !expanded && dom.island.dataset.lux === 'on' &&
        (dom.island.dataset.light === 'ask' || dom.island.classList.contains('lux-hop')) ? 4 : 0;
      if (r.width > 0 && r.height > 0) rects.push({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) + bump });
    }
    const key = JSON.stringify(rects);
    if (key === lastHitRects) return;
    lastHitRects = key;
    api.setHitRects(rects);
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
    setInterval(reportHitRects, 80);
    bindPointer(dom.pill, 'pill');
    bindPointer(dom.panel, 'panel');
    bindPointer(dom.timerBubble, 'bubble'); // bubble (Vortex2)
    dom.timerBubble.addEventListener('click', () => { autoExpanded = false; setExpanded(true, { view: 'focus' }); });
    dom.timerBubble.addEventListener('dblclick', (e) => e.preventDefault());
    bindTuckEvents(); // tuck (Vortex2)
    bindTimerEvents(); // timer:
    bindClipboardEvents(); // clipboard:
    bindNotesEvents(); // notes:
    bindTabsEvents(); // tabs:
    bindAskEvents(); // ask (Vortex2)
    bindShotEvents(); // shot:

    // Settings group list: click scrolls to the group; scrolling lights the group in view.
    dom.setNav.addEventListener('click', (e) => {
      const b = e.target.closest('[data-group]');
      if (b) goToSettingsGroup(b.dataset.group);
    });
    dom.viewSettings.addEventListener('scroll', () => {
      if (!navFrame) navFrame = requestAnimationFrame(syncSettingsNav);
    }, { passive: true });
    const unpinNav = (e) => {
      if (e && e.target && dom.setNav.contains(e.target)) return;
      navPinned = false;
    };
    dom.viewSettings.addEventListener('wheel', unpinNav, { passive: true });
    dom.viewSettings.addEventListener('pointerdown', unpinNav);
    dom.viewSettings.addEventListener('keydown', unpinNav);

    // Real use of the panel keeps it open. Answering a request does not: an island that opened
    // itself for that request closes again once nothing is pending.
    const claim = (e) => {
      if (e && e.target && e.target.closest && e.target.closest('.btn--allow, .btn--deny')) return;
      // Y / N answering a request is not "real use" either.
      if (e && e.type === 'keydown' && state.pending.length && PermKeys.keyIntent(e.key)) return;
      autoExpanded = false;
    };
    dom.panel.addEventListener('pointerdown', claim, true);
    dom.panel.addEventListener('wheel', claim, { capture: true, passive: true });
    dom.panel.addEventListener('keydown', claim, true);

    // strip: a right-click toggles the island (expanded -> collapse, compact -> expand) and never
    // shows Chromium's own menu; the existing '···' menu is unaffected. The collapse surface is the
    // whole island (owner's decision); only text fields keep their native menu (paste is useful
    // there) and a right-click that just dismissed a popover does not also collapse.
    const inTextField = (e) => Boolean(e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable]'));
    dom.island.addEventListener('contextmenu', (e) => {
      if (inTextField(e)) return;
      e.preventDefault();
      if (expanded) {
        if (closePopovers(true) || closeMenu(true)) return; // a right-click on an open popover closes just that
        // The document pointerdown listener has usually closed the popover / menu already by the
        // time contextmenu fires; that right-click must not also collapse the island.
        if (performance.now() - popoverClosedAt < 400) return;
      } else {
        clearTimeout(artClickTimer);
        artClickTimer = null;
        autoExpanded = false;
      }
      // tuck (Vortex2, like TwoCode): the island hides and only a thin line stays at the top.
      setTucked(true);
    });
    // strip: the transparent window area never shows a menu either.
    window.addEventListener('contextmenu', (e) => {
      if (!inTextField(e)) e.preventDefault();
    });

    dom.pill.addEventListener('dblclick', (e) => {
      e.preventDefault();
      clearTimeout(artClickTimer);
      artClickTimer = null;
      // The click that opened Notifications from a peek is part of this double-click.
      if (Date.now() - peekOpenedAt < 600) return;
      toggle();
    });
    dom.pill.addEventListener('click', (e) => {
      // launch: the summary card opens the Limits page and goes away.
      if (pillMode === 'summary' && e.detail <= 1) {
        peekOpenedAt = Date.now();
        launchCard = null;
        openTab('usage');
        return;
      }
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

    dom.btnMore.addEventListener('click', toggleHdMenu);
    dom.btnSettings.addEventListener('click', () => showView('settings'));
    dom.btnBack.addEventListener('click', () => showView(lastTab));
    dom.btnCollapse.addEventListener('click', () => setExpanded(false));
    dom.hdMenu.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const items = [...dom.hdMenu.querySelectorAll('button')].filter((b) => !b.hidden);
      const at = items.indexOf(document.activeElement);
      items[(at + step + items.length) % items.length].focus();
    });
    bindPhoneEvents(); // phone:
    dom.drawerClear.addEventListener('click', clearDrawer);
    // File drag and drop (see onDragOver). A tile that was dragged out is done once the mouse
    // moves again with no button held.
    document.addEventListener('dragenter', onDragOver);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', (e) => {
      if (!e.relatedTarget) armDragEnd(120);
    });
    document.addEventListener('drop', onDrop);
    document.addEventListener('pointermove', (e) => {
      if (dragOutId && e.buttons === 0) dragOutId = null;
    });
    // The wheel scrolls the file tiles sideways.
    dom.drawerList.addEventListener('wheel', (e) => {
      const list = dom.drawerList;
      if (list.scrollWidth <= list.clientWidth + 1 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 40 : 1);
    }, { passive: false });
    dom.btnVolume.addEventListener('click', toggleVolPop);
    // The wheel over the speaker steps the volume, like the wheel on the pill.
    dom.btnVolume.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!state.volume.available) return;
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
      wheelAcc += e.deltaY * unit;
      if (Math.abs(wheelAcc) < WHEEL_THRESHOLD) return;
      const delta = wheelAcc < 0 ? WHEEL_STEP : -WHEEL_STEP;
      wheelAcc = 0;
      const v = volume();
      setVolumeLocal(v.level + delta, delta > 0 ? false : v.muted);
      renderVolumeCards();
      call('stepVolume', delta).catch(() => {});
    }, { passive: false });
    // Claude strip: a vertical wheel scrolls the cards sideways (a list that can scroll keeps it).
    dom.claudeStrip.addEventListener('wheel', (e) => {
      const strip = dom.claudeStrip;
      if (strip.scrollWidth <= strip.clientWidth + 1 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const list = e.target.closest && e.target.closest('.history');
      if (list && list.scrollHeight > list.clientHeight + 1) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 40 : 1);
    }, { passive: false });

    // Tabs: click or arrow keys (roving tabindex).
    dom.tabBar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) showView(b.dataset.tab);
    });
    dom.tabBar.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      // tabs: hidden tabs are skipped (the list is taken before the move, so the tab being left stays in it)
      const list = dockTabs();
      const at = Math.max(0, list.indexOf(panelView));
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (at + step + list.length) % list.length;
      showView(list[next]);
      const b = dom.tabBar.querySelector('[data-tab="' + list[next] + '"]');
      if (b) b.focus();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !expanded) return;
      e.preventDefault();
      if (closePopovers(true) || closeMenu(true)) return;
      const el = document.activeElement;
      if (el && el.tagName === 'INPUT' && el.type !== 'range' && el.value) {
        el.value = '';
        return;
      }
      // notes: a text box with text loses focus (the draft is kept) instead of the island closing.
      if (el && el.tagName === 'TEXTAREA' && el.value) {
        el.blur();
        dom.panel.focus({ preventScroll: true });
        return;
      }
      if (searchOpen && panelView === 'music') {
        setMusicSearch(false, { returnFocus: true });
        return;
      }
      setExpanded(false);
    });
    document.addEventListener('keydown', onPermKey);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', syncKeysLive);
    dom.chipFocus.addEventListener('click', () => changeSetting({ focusMode: state.settings.focusMode !== true }));
    bindLauncher(); // launcher:
    bindUpdateEvents(); // update:
    document.addEventListener('pointerdown', () => Sound.unlock(), { once: true });
    document.addEventListener('pointerdown', (e) => {
      if (openMenu && !e.target.closest('.menu')) {
        if (!e.target.closest('.nitem__tools')) closeMenu();
      }
      if (!e.target.closest('#hdMenu, #btnMore, #volPop, #btnVolume, #srcMenu, #npSource, #npOutput, #launcherMenu, #launcherAdd, #launcherEmptyAdd')) closePopovers();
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
    dom.pillDateSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-pill-date]');
      if (b) changeSetting({ pillDate: b.dataset.pillDate });
    });
    dom.pillDateSeg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const buttons = [...dom.pillDateSeg.querySelectorAll('button[data-pill-date]')];
      const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const next = buttons[(current + step + buttons.length) % buttons.length];
      changeSetting({ pillDate: next.dataset.pillDate });
      next.focus();
    });
    dom.themeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-theme-choice]');
      if (b) changeSetting({ theme: b.dataset.themeChoice });
    });
    dom.themeSeg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const buttons = [...dom.themeSeg.querySelectorAll('button[data-theme-choice]')];
      const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const next = buttons[(current + step + buttons.length) % buttons.length];
      changeSetting({ theme: next.dataset.themeChoice });
      next.focus();
    });
    // theme: the Vivid accent swatches (click or arrows).
    if (dom.accentSeg) {
      dom.accentSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-accent-choice]');
        if (b) changeSetting({ themeAccent: b.dataset.accentChoice });
      });
      dom.accentSeg.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = [...dom.accentSeg.querySelectorAll('button[data-accent-choice]')];
        const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
        const next = buttons[(current + step + buttons.length) % buttons.length];
        changeSetting({ themeAccent: next.dataset.accentChoice });
        next.focus();
      });
    }
    if (dom.scaleSeg) {
      dom.scaleSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-scale]');
        if (b) changeSetting({ uiScale: Number(b.dataset.scale) });
      });
      dom.scaleSeg.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = [...dom.scaleSeg.querySelectorAll('button[data-scale]')];
        const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
        const next = buttons[(current + step + buttons.length) % buttons.length];
        changeSetting({ uiScale: Number(next.dataset.scale) });
        next.focus();
      });
    }
    // looks (Vortex2): click or Arrow keys on any data-looks-key choice
    for (const seg of document.querySelectorAll('.segmented[data-looks-key]')) {
      const key = seg.dataset.looksKey;
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-looks-value]');
        if (b) changeSetting({ [key]: b.dataset.looksValue });
      });
      seg.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = [...seg.querySelectorAll('button[data-looks-value]')];
        const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
        const next = buttons[(current + step + buttons.length) % buttons.length];
        changeSetting({ [key]: next.dataset.looksValue });
        next.focus();
      });
    }
    dom.sizeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-size]');
      if (b) changeSetting({ islandSize: b.dataset.size });
    });
    dom.sizeSeg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const buttons = [...dom.sizeSeg.querySelectorAll('button[data-size]')];
      const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const next = buttons[(current + step + buttons.length) % buttons.length];
      changeSetting({ islandSize: next.dataset.size });
      next.focus();
    });
    for (const sw of document.querySelectorAll('.switch[data-setting]')) {
      sw.addEventListener('click', () => {
        const key = sw.dataset.setting;
        // startup: flip what the switch shows (Windows' real state), not the stored intent
        const next = key === 'launchAtLogin' ? !(state.loginItem && state.loginItem.on) : !state.settings[key];
        changeSetting({ [key]: next });
      });
    }
    // renew: the day choice (click, or Arrow keys on the checked one) and the "also 1 day" switch.
    if (dom.renewDaysSeg) {
      dom.renewDaysSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-renew-days]');
        if (b) chooseRenewDays(Number(b.dataset.renewDays));
      });
      dom.renewDaysSeg.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = [...dom.renewDaysSeg.querySelectorAll('button[data-renew-days]')];
        const current = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
        const next = buttons[(current + step + buttons.length) % buttons.length];
        chooseRenewDays(Number(next.dataset.renewDays));
        next.focus();
      });
    }
    if (dom.renewDayOne) {
      dom.renewDayOne.addEventListener('click', () => {
        if (dom.renewDayOne.disabled) return;
        const on = state.settings.limitRenewDays.includes(1);
        changeSetting({ limitRenewDays: composeRenewDays(renewMainDay(), !on) });
      });
    }
    dom.btnConn.addEventListener('click', () => runConnection(state.connection.installed ? 'disconnect' : 'connect'));
    dom.btnConnUpdate.addEventListener('click', () => runConnection('connect'));
    dom.emptyConnect.addEventListener('click', () => runConnection('connect'));
    dom.btnCodex.addEventListener('click', () => runCodexConnection(state.connection.codex.installed ? 'disconnect' : 'connect'));

    // limits: Settings steppers (buttons, or Arrow Up / Down on the focused value) and the status-line tap.
    for (const box of document.querySelectorAll('.stepper[data-stepper]')) {
      box.addEventListener('click', (e) => {
        const b = e.target.closest('.stepper__btn');
        if (b && !b.disabled) stepLimit(box.dataset.stepper, Number(b.dataset.step) || 0);
      });
      box.querySelector('.stepper__value').addEventListener('keydown', (e) => {
        const step = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5 }[e.key];
        if (!step) return;
        e.preventDefault();
        stepLimit(box.dataset.stepper, step);
      });
    }
    dom.btnSl.addEventListener('click', () => {
      const c = state.connection.statusline;
      runStatusline(c.installed && c.upToDate ? 'disconnect' : 'connect', false);
    });
    dom.btnSlAdd.addEventListener('click', () => runStatusline('connect', true));
    // limits: the Limits page (blocks are rebuilt, so clicks are handled here).
    dom.viewUsage.addEventListener('click', (e) => {
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled) return;
      if (b.dataset.action === 'usage-refresh') requestUsageRefresh(true);
      else if (b.dataset.action === 'usage-settings') openSettingsAt(dom.setLimits);
    });
    dom.btnCodexUpdate.addEventListener('click', () => runCodexConnection('connect'));

    // Home
    dom.homeWxAction.addEventListener('click', () => {
      if (dom.homeWxAction.dataset.action === 'city') openSettingsAt(dom.setWeather);
      else call('weatherRefresh').catch(() => {});
    });
    dom.homeNowOpen.addEventListener('click', () => showView('music'));
    dom.homeNowToggle.addEventListener('click', () => mediaCommand('toggle'));
    dom.homeNowNext.addEventListener('click', () => mediaCommand('next'));
    dom.homeNotifAll.addEventListener('click', () => showView('notifications'));
    // looks (Vortex2): the Dials / Colours page: a play button, else the piece opens its tab.
    dom.homeLooks.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (act && act.dataset.act === 'music-toggle') {
        e.stopPropagation();
        if (!act.disabled) mediaCommand('toggle');
        return;
      }
      const go = e.target.closest('[data-go]');
      if (go) showView(go.dataset.go);
    });
    dom.homeLooks.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const go = e.target.closest('[data-go]');
      if (!go || e.target !== go) return;
      e.preventDefault();
      showView(go.dataset.go);
    });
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
      if (b) setSearchSource(b.dataset.source);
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
    dom.npSearch.addEventListener('click', () => setMusicSearch(!searchOpen, { returnFocus: true }));
    dom.searchClose.addEventListener('click', () => setMusicSearch(false, { returnFocus: true }));
    dom.searchAction.addEventListener('click', () => {
      const action = dom.searchAction.dataset.action;
      if (action === 'ytm') ytmConnect();
      else spotifyAction(action);
    });
    dom.npSource.addEventListener('click', toggleSrcMenu);
    dom.srcMenu.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-source]');
      if (!b) return;
      setSearchSource(b.dataset.source);
      closeSrcMenu();
      dom.npSource.focus({ preventScroll: true });
    });
    dom.srcMenu.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const items = [...dom.srcMenu.querySelectorAll('button')];
      const at = items.indexOf(document.activeElement);
      items[(at + step + items.length) % items.length].focus();
    });
    dom.srcSettings.addEventListener('click', () => {
      closeSrcMenu();
      openSettingsAt(dom.setMusic);
    });
    // The output chip: sound plays on this PC; a click opens the volume popover in the bottom strip.
    dom.npOutput.addEventListener('click', toggleVolPop);
    dom.setYtmConnect.addEventListener('click', ytmConnect);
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
    // strip: first, before any focus-mode early return: focus mode mutes sounds and bumps, never the strip.
    const stripEvent = StripEvents.stripEventFor(sig);
    if (stripEvent) setStrip(stripEvent);
    // renew / celebrate: a renewal reminder or a renewal takes the limit pill path.
    if (sig.type === 'limit' || sig.type === 'renew' || sig.type === 'renewed') {
      onLimitSignal(sig);
      return;
    }
    if (sig.type === 'launch') {
      onLaunchSignal(sig);
      return;
    }
    // timer: the end gets through focus mode (sound, card, hop), like a permission request.
    if (sig.type === 'timer') {
      onTimerSignal(sig);
      return;
    }
    // shot: the "Screenshot saved" card on the pill.
    if (sig.type === 'screenshot') {
      onScreenshotSignal(sig);
      return;
    }
    // phone: uploads, the "older entries left" line and the share stopping.
    if (sig.type === 'phone') {
      onPhoneSignal(sig);
      return;
    }
    if (sig.type === 'done' && sig.sessionId) {
      doneAt.set(sig.sessionId, Date.now());
      render();
    }
    if (sig.type === 'done' || sig.type === 'permission' || sig.type === 'error') {
      // focus: only permission requests keep their sound and bump.
      if (state.settings.focusMode === true && sig.type !== 'permission') return;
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
    else if (name === 'drawer-drag-done') dragOutId = null; // a tile drag out of the drawer ended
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
    clearStrip(); // strip:
    osdUntil = 0;
    osdUser = false;
    limitFlash = null;
    usagePulse = null;
    stopCelebration();
    launchCard = null;
    statusFlash = null; // status flash / timer:
    stopAlarm({ ack: false, render: false });
    alarmAckAt = 0;
    searchResults = [];
    searchMessage = null;
    searchSource = null;
    searchOpen = false;
    closeSrcMenu();
    dom.searchInput.value = '';
    clipReset(); // clipboard:
    notesReset(); // notes:
    captureRecording = false; // shot:
    phoneOpen = false; // phone:
    phoneQr = null;
    phoneBusy = false;
    phoneStartError = null;
    batteryOverride = null; // battery: back to the smoke / demo baseline (no battery), re-armed
    battery = null;
    batteryArmed = { low: true, critical: true };
    closeLauncherMenu(); // launcher:
    clearTimeout(launcherMessageTimer);
    launcherMessage = null;
    launcherSig = '';
    dom.viewLauncher.classList.remove('is-drop');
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
    if (!DEMO) document.documentElement.classList.add('no-anim');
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
        testForcedMode = ['claude', 'idle', 'music', 'osd', 'peek', 'limit', 'summary', 'status'].includes(mode) ? mode : null;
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
      // keyboard: shows the Y / N hints and lets keys through as if the window had focus (smoke
      // windows are never focused).
      setKeyHints(on) {
        keysForced = Boolean(on);
        keysArmedAt = 0;
        syncKeysLive();
        return dom.island.classList.contains('keys-live');
      },
      // Sends a real keydown to the document, as a key press on the focused island would.
      pressKey(key, target) {
        const node = target ? document.querySelector(target) : document.body;
        (node || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        return true;
      },
      // Scrolls the Limits page down to the Today card.
      scrollUsage(which) {
        // chart: 'chart' scrolls to the first 7-day chart on the page.
        const node = which === 'today' ? dom.usageToday : which === 'chart' ? dom.viewUsage.querySelector('.uchart') : null;
        if (!node) return false;
        const box = dom.viewUsage;
        // Rects, not offsetTop: an SVG has none.
        box.scrollTop = Math.max(0, box.scrollTop + node.getBoundingClientRect().top - box.getBoundingClientRect().top - 4);
        return box.scrollTop;
      },
      // strip: forces a colour for smoke captures ('idle' or null clears); getStrip reads what the CSS sees.
      setStrip(color) {
        if (color == null || color === 'idle') clearStrip();
        else setStrip({ color, source: 'test' });
        return dom.island.dataset.strip;
      },
      getStrip: () => dom.island.dataset.strip || 'idle',
      // battery: a fake reading ({ pct, charging } or null) through the same crossing path as the real
      // API; undefined puts back the smoke / demo baseline (null). getBattery reads the pill glyph.
      setBattery(reading) {
        const r = reading === undefined ? null
          : isObj(reading) && Number.isFinite(reading.pct) ? { pct: Math.round(clamp(reading.pct, 0, 100)), charging: reading.charging === true } : null;
        batteryOverride = r;
        battery = r;
        checkBattery();
        render();
        return battery;
      },
      getBattery: () => ({
        shown: !dom.pillBattery.hidden,
        text: dom.pillBattery.querySelector('.pill__battery-text').textContent,
        level: dom.pillBattery.dataset.level || null,
        charging: dom.pillBattery.dataset.charging === 'true',
        tight: dom.pillBattery.classList.contains('is-tight'),
        out: dom.pillBattery.classList.contains('is-out'),
        chip: !dom.chipBattery.hidden,
        chipLabel: dom.chipBattery.getAttribute('aria-label') || '',
        chipLevel: dom.chipBattery.dataset.level || null,
        chipCharging: dom.chipBattery.dataset.charging === 'true'
      }),
      // shot: the capture-key row and the status flash, for smoke checks.
      getCapture: () => ({
        recording: captureRecording,
        key: dom.captureKey.textContent,
        hint: [...dom.captureHint.children].map((n) => n.textContent),
        warn: dom.captureHint.querySelectorAll('.is-warn').length,
        offDisabled: dom.btnCaptureOff.disabled && dom.btnCaptureOff.hidden,
        flash: statusFlash ? statusFlash.kind : null,
        title: dom.pillTitle.textContent,
        sub: dom.pillSub.textContent
      }),
      // limits: ends a warning on the pill at once.
      clearLimit() {
        limitFlash = null;
        usagePulse = null;
        stopCelebration();
        launchCard = null; // launch:
        statusFlash = null; // status flash: the timer card (and its alarm) end too
        stopAlarm({ ack: false, render: false });
        armLimitTimer();
        render();
      },
      // timer: what the timer tab and the pill show, for smoke checks.
      getTimer: () => ({
        status: state.timer.status,
        wheel: wheelMinutes(),
        alarm: alarm.active,
        flash: statusFlash ? statusFlash.kind : null,
        start: dom.timerStart.textContent,
        end: dom.timerEnd.textContent,
        clock: dom.pillClock.textContent,
        sub: dom.pillSub.textContent,
        lumo: (dom.island.querySelector('#pillLumo svg') || { getAttribute: () => '' }).getAttribute('class') || '',
        celebrating: dom.island.classList.contains('is-celebrating'),
        attr: dom.island.dataset.timer || null,
        bubble: bubbleShown() ? dom.timerBubbleTime.textContent : null // bubble (Vortex2)
      }),
      // tuck (Vortex2): the hidden island's line
      getTuck: () => ({ tucked, color: dom.tuck.dataset.color, fill: dom.tuck.style.getPropertyValue('--tuck-fill') }),
      setTucked: (on) => { setTucked(on); return tucked; },
      // clipboard: what the history tab shows, for smoke checks; clipSearch types into the search box.
      getClipboard: () => ({
        rows: dom.clipList.children.length,
        thumbs: dom.clipList.querySelectorAll('img.citem__thumb[src]').length,
        paused: clipPaused(),
        pausedNote: !dom.clipPaused.hidden,
        emptyShown: !dom.clipEmpty.hidden,
        empty: dom.clipEmptyTitle.textContent,
        confirm: dom.btnClipClear.classList.contains('is-confirm'),
        status: dom.clipStatus.hidden ? '' : dom.clipStatus.textContent
      }),
      clipReset() {
        clipReset();
        render();
      },
      clipSearch(q) {
        dom.clipSearchInput.value = str(q);
        dom.clipSearchInput.dispatchEvent(new Event('input', { bubbles: true }));
        return dom.clipList.children.length;
      },
      // notes: what the notes tab shows, for smoke checks.
      getNotes: () => ({
        rows: dom.noteList.children.length,
        first: dom.noteList.firstElementChild ? dom.noteList.firstElementChild.dataset.id : null,
        pinnedFirst: Boolean(dom.noteList.firstElementChild && dom.noteList.firstElementChild.classList.contains('is-pinned')),
        checks: dom.noteList.querySelectorAll('.note__check').length,
        checked: dom.noteList.querySelectorAll('.note__check[aria-checked="true"]').length,
        emptyShown: !dom.noteEmpty.hidden,
        searchShown: !dom.noteSearch.hidden,
        undoShown: !dom.noteStatus.hidden,
        editing: Boolean(dom.noteList.querySelector('.note__edit'))
      }),
      // phone: opens (or closes) the share panel with the given QR modules, without asking main.
      phonePanel(open, fakeQr) {
        phoneOpen = Boolean(open);
        phoneQr = phoneOpen ? normQr(fakeQr) : null;
        phoneBusy = false;
        phoneStartError = null;
        render();
        return phoneOpen;
      },
      // phone: what the panel, the chip and the pill glyph show, for smoke checks.
      getPhone: () => ({
        open: phoneOpen,
        shown: !dom.phonePanel.hidden,
        tiles: dom.viewDrawer.classList.contains('is-phone'),
        rects: dom.phoneQr.querySelectorAll('rect').length,
        qrEmpty: dom.phoneQr.classList.contains('is-empty'),
        url: dom.phoneUrl.hidden ? '' : dom.phoneUrl.textContent,
        status: dom.phoneStatus.hidden ? '' : dom.phoneStatus.textContent,
        warn: dom.phoneStatus.classList.contains('is-warn'),
        upload: dom.phoneUpload.hidden ? '' : dom.phoneUploadText.textContent,
        stop: dom.phoneStop.textContent,
        chip: dom.chipPhone.getAttribute('aria-pressed'),
        pill: !dom.pillPhone.hidden && dom.pillPhone.getBoundingClientRect().width > 4,
        flash: statusFlash ? statusFlash.kind : null,
        title: dom.pillTitle.textContent,
        sub: dom.pillSub.textContent
      }),
      contextTab: () => contextTab(),
      // tabs: the dock buttons that show, in order.
      getDock: () => [...dom.tabBar.querySelectorAll('[data-tab]')].filter((b) => !b.hidden).map((b) => b.dataset.tab),
      // Music tab search with canned results (no network): musicSearch(query, results[, source]).
      musicSearch(query, list, source) {
        searchSource = source === 'spotify' ? 'spotify' : 'ytm';
        searchResults = normalizeResults(list, searchSource);
        searchMessage = null;
        dom.searchInput.value = str(query);
        setMusicSearch(true, { focus: false });
        return searchResults.length;
      },
      musicSearchOff() {
        searchResults = [];
        searchMessage = null;
        searchSource = null;
        dom.searchInput.value = '';
        setMusicSearch(false, { focus: false });
      },
      // Shows the island as if files from Explorer were held over it (no real drag in smoke runs).
      drawerDragOver(on) {
        setDragActive(Boolean(on));
        return dragActive;
      },
      // A file drag held over the island (or let go): the drop highlight, the launcher one on the Launcher tab.
      dragOver(on) {
        if (on) {
          setDragActive(true);
          if (dropTarget() === 'launcher') setLauncherDrop(true);
        } else setDragActive(false);
        return { active: dragActive, launcher: dom.viewLauncher.classList.contains('is-drop'), view: expanded ? panelView : 'compact' };
      },
      // The drawer's short line, as a drop would show it.
      flashDrawer(key, params, opts) {
        flashDrawer(String(key), params || null, opts || null);
        return { text: dom.drawerStatus.textContent, warn: dom.drawerStatus.classList.contains('is-warn') };
      },
      // launcher: opens or closes the + menu (placed as a click would place it); true when open.
      launcherMenu(open) {
        if (!open) closeLauncherMenu();
        else toggleLauncherMenu($('launcherAdd') || dom.launcherEmptyAdd, true);
        return { open: !dom.launcherMenu.hidden, up: dom.launcherMenu.classList.contains('is-up') };
      },
      // launcher: the drop highlight on the launcher tab, as if files were held over it.
      launcherDropping(on) {
        dom.viewLauncher.classList.toggle('is-drop', Boolean(on));
        if (expanded && panelView === 'launcher') renderLauncher();
        return dom.viewLauncher.classList.contains('is-drop');
      },
      musicSourceMenu(open) {
        if (Boolean(open) === dom.srcMenu.hidden) toggleSrcMenu();
        return !dom.srcMenu.hidden;
      },
      // Scrolls only the settings view (scrollIntoView would also move the panel itself).
      scrollSettings(which) {
        const rowOf = (sel) => {
          const n = document.querySelector(sel);
          return n && n.closest('.setting');
        };
        const target = which === 'effects' ? rowOf('[data-setting="effects"]')
          : which === 'theme' ? rowOf('#themeSeg')
          : which === 'accent' ? rowOf('#accentSeg')
          : which === 'size' ? rowOf('#sizeSeg')
          : which === 'homeStyle' ? rowOf('#homeStyleSeg') // looks (Vortex2)
          : which === 'limitStyle' ? rowOf('#limitStyleSeg') // looks (Vortex2)
          : which === 'pillDate' ? rowOf('#pillDateSeg')
          : which === 'focus' ? rowOf('.sgroup[data-group="general"] [data-setting="focusMode"]')
          : which === 'timerFocus' ? rowOf('[data-setting="timerFocus"]')
          : which === 'claude' ? rowOf('#btnConn')
          : which === 'codex' ? rowOf('#btnCodex')
          : which === 'limits' ? $('setLimits')
          : which === 'renew' ? rowOf('#renewDaysSeg')
          : which === 'claudeLimits' ? rowOf('#btnSl')
          : which === 'clipboard' ? $('setClipboard')
          : which === 'tabs' ? rowOf('#hideTabs') // tabs:
          : which === 'capture' ? rowOf('#captureKey') // shot:
          : which === 'startup' ? rowOf('[data-setting="launchAtLogin"]') // startup:
          : which === 'about' ? $('setAbout') // update:
            : $(which === 'music' ? 'setMusic' : which === 'notifications' ? 'setNotifications' : 'setWeather');
        if (!target) return false;
        const box = dom.viewSettings;
        const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
        // shot: the capture row is the last of General; with the Shortcut row above it in view, the
        // Limits heading stays below the middle and the group list keeps General lit.
        box.scrollTop = Math.max(0, top - (which === 'capture' ? 84 : 4));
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
  initBattery(); // battery: the real API (never in smoke or demo)
  syncViewAttr();
  render();
  scheduleMinuteTick();

  const readyPromise = loadDictionaries().then((dicts) => {
    if (!state || !i18n.dictionaries.en || !Object.keys(i18n.dictionaries.en).length) i18n = I18n.createI18n(dicts);
    render.didStatic = false;
    render();
  });

  if (SMOKE || DEMO) installTestHooks();

  api.onState((s) => applyState(s));
  api.onSignal(onSignal);
  api.onCommand(onCommand);
  if (typeof api.onArt === 'function') api.onArt(onArt);
  readyPromise.then(() => api.ready(), () => api.ready());
})();
