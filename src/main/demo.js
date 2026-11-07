'use strict';
// Demo mode (electron . --demo): a scripted tour of Vortex with animations on, for a promo video.
// Uses the smoke run's fake data (no network, no real Claude Code, no real music). Every scene start
// is written with its wall-clock time to demo-out/markers.json so captions can be lined up later.

// The promo tour (about 72 s of raw recording), one marker per caption. compose.py zooms and
// captions by these marker ids, so a renamed id must be renamed in compose.py's ZOOM and CAPS too.
// Deterministic: fake data only, the island clock is frozen at SMOKE_NOW, the theme, accent, size
// and date format are set explicitly, and every hold is a fixed delay.
async function runDemo(api) {
  const { ctx, app, fs, path, delay, feed } = api;
  const lang = 'en';
  const markers = [];
  const file = path.join(api.dir, 'markers.json');
  fs.mkdirSync(api.dir, { recursive: true });
  const mark = (id) => {
    markers.push({ id, t: Date.now() });
    fs.writeFileSync(file, JSON.stringify(markers, null, 1));
    console.log(`[vortex-demo] ${id}`);
  };
  const hold = (ms) => delay(ms);
  const view = async (v) => {
    await api.setView(v);
  };

  if (!ctx.win.isVisible()) ctx.win.showInactive();
  await api.waitForRenderer();
  await api.resetPipeline();
  ctx.fake = api.smokeBaseline(lang);
  ctx.config.set({
    language: lang, islandSize: 'classic', pillDate: 'short', effects: true,
    theme: 'vivid', themeAccent: 'azure', focusMode: false
  });
  api.sendStateNow();
  await api.smokeTestHook('setNow', api.SMOKE_NOW);
  await api.smokeTestHook('clearPeek');
  await view('compact');
  await hold(2000); // the recorder is already running; give the first frames a calm start

  // ---------- Intro (title card over the closed island) ----------
  mark('intro');
  await hold(2600);

  // ---------- v0.1: Claude Code on the island ----------
  const A = 'demo-a';
  const B = 'demo-b';
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdB = 'C:\\dev\\api-server';
  mark('claude');
  feed({ hook_event_name: 'SessionStart', session_id: A, cwd: cwdA, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: 'Add a dark mode toggle to the settings page' });
  const readInput = { file_path: `${cwdA}\\src\\settings.js` };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_use_id: 'a1' });
  api.sendStateNow();
  await hold(1500);
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_response: {}, tool_use_id: 'a1' });
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a2' });
  api.sendStateNow();
  await hold(1500);

  mark('sessions');
  feed({ hook_event_name: 'SessionStart', session_id: B, cwd: cwdB, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: B, cwd: cwdB, prompt: 'Fix the failing login tests' });
  const bash = { command: 'npm test -- login', description: 'Run login tests' };
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_use_id: 'b1' });
  api.sendStateNow();
  await view('expanded');
  await api.smokeTab('claude');
  await hold(2600);
  await view('compact');
  await hold(500);

  mark('permission');
  const permission = {
    hook_event_name: 'PermissionRequest', session_id: A, cwd: cwdA, transcript_path: '', permission_mode: 'default',
    tool_name: 'Bash', tool_input: { command: 'git push origin main', description: 'Push to main' },
    tool_use_id: 'a3', permission_suggestions: []
  };
  let reply = Promise.resolve(null);
  let pending = null;
  if (api.serverPort()) {
    reply = api.postHook(permission);
    pending = await api.waitForPending(A, 3000);
  }
  await hold(1400);
  await view('expanded');
  await hold(1800);
  mark('allow');
  if (pending) {
    try {
      ctx.server.decide(pending.id, 'allow');
    } catch (err) {
      console.warn('[vortex-demo] allow failed:', err && err.message);
    }
  }
  await Promise.race([reply, delay(2000)]);
  await hold(1500); // long enough to read the "Allow or deny" caption
  await view('compact');
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Bash', tool_input: permission.tool_input, tool_response: {}, tool_use_id: 'a3' });
  feed({ hook_event_name: 'PostToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_response: {}, tool_use_id: 'b1' });
  feed({ hook_event_name: 'Stop', session_id: B, cwd: cwdB, stop_hook_active: false, last_assistant_message: 'Login tests fixed.' });
  feed({ hook_event_name: 'SessionEnd', session_id: B, cwd: cwdB, reason: 'other' });
  mark('done');
  feed({ hook_event_name: 'Stop', session_id: A, cwd: cwdA, stop_hook_active: false, last_assistant_message: 'Dark mode toggle added to Settings; all 42 tests pass.' });
  api.sendStateNow();
  await hold(2200);

  // ---------- v0.4: Codex next to Claude Code ----------
  const { normalizeCodexEvent } = require('./codex-events');
  const C = 'demo-codex';
  const cwdC = 'C:\\dev\\web-shop';
  const codex = (event) => ctx.store.handle(normalizeCodexEvent({ session_id: C, cwd: cwdC, turn_id: 'turn-1', ...event }));
  mark('codex');
  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: 'Now add a test for the toggle' });
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a4' });
  codex({ hook_event_name: 'SessionStart', source: 'startup', model: 'gpt-6.1-sol' });
  codex({ hook_event_name: 'UserPromptSubmit', prompt: 'Build the shop and deploy it to staging' });
  codex({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: 'c1' });
  api.sendStateNow();
  await hold(900);
  await view('expanded');
  await api.smokeTab('claude');
  await hold(2200);

  mark('lang');
  api.setSettings({ language: 'tr' });
  await hold(1400);
  api.setSettings({ language: 'en' });
  await hold(900);
  await view('compact');
  await hold(400);

  // ---------- v0.2: music, volume, PC notifications, Home ----------
  await api.resetPipeline(); // no agent sessions, so the music pill shows
  ctx.fake = api.smokeBaseline(lang);
  api.sendStateNow();
  await hold(400);
  mark('music');
  const track = api.smokeTrack(lang);
  ctx.fake.art = api.smokeArt();
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  api.sendArt(track.id, ctx.fake.art);
  api.sendStateNow();
  await hold(2200);
  mark('volume');
  for (const level of [48, 56, 64]) {
    ctx.fake.volume = { ...ctx.fake.volume, level };
    api.sendStateNow();
    api.signalRenderer({ type: 'volume', level, muted: false });
    await hold(240);
  }
  await hold(1100);
  mark('notify');
  const items = api.smokeNotifications(lang);
  ctx.fake.notifications = { available: true, access: 'Allowed', items: [items[0]], unread: 1 };
  api.sendStateNow();
  api.signalRenderer({ type: 'notification', ...items[0] });
  await hold(2400);
  await api.smokeTestHook('clearPeek');
  ctx.fake.notifications = { available: true, access: 'Allowed', items, unread: 2 };
  api.sendStateNow();
  await hold(300);

  mark('home');
  await view('expanded');
  await api.smokeTab('home');
  await hold(2200);
  mark('musictab');
  await api.smokeTab('music');
  await hold(1800);
  mark('search');
  await api.smokeTestHook('musicSearch', 'midnight', api.smokeSearchResults(lang));
  await hold(2100);
  await api.smokeTestHook('musicSearchOff');
  await hold(300);

  // ---------- Design update: the file drawer ----------
  mark('drawer');
  if (ctx.drawer) ctx.drawer.clear();
  await api.smokeTab('drawer');
  await hold(500);
  await api.smokeTestHook('drawerDragOver', true);
  await hold(900);
  await api.smokeTestHook('drawerDragOver', false);
  api.smokeDrawerFiles(lang);
  api.sendStateNow();
  await hold(1500);

  // ---------- v0.4 / v0.5: usage limits ----------
  mark('limits');
  ctx.fake.usage = api.smokeUsage();
  ctx.fake.history = api.smokeHistory('fits');
  api.sendStateNow();
  await api.smokeTab('usage');
  await hold(1300);
  await api.testHook("window.__vortexTest.scrollUsage('chart')");
  await hold(1700);
  await view('compact');
  await hold(300);

  mark('alert');
  const alert = api.smokeUsage('alert');
  ctx.fake.usage = alert;
  api.sendStateNow();
  const five = alert.claude.fiveHour;
  api.signalRenderer({ type: 'limit', level: 2, agent: 'claude', kind: five.kind, windowMins: five.windowMins, usedPct: five.usedPct, resetsAt: five.resetsAt });
  await hold(2300);
  await api.smokeTestHook('clearLimit');

  mark('renew');
  const renew = api.smokeUsage('renew');
  ctx.fake.usage = renew;
  api.sendStateNow();
  const week = renew.claude.weekly;
  api.signalRenderer({ type: 'renew', agent: 'claude', kind: week.kind, windowMins: week.windowMins, usedPct: week.usedPct, resetsAt: week.resetsAt, left: 'd2' });
  await hold(2100);
  await api.smokeTestHook('clearLimit');
  ctx.fake.usage = api.smokeUsage();
  api.sendStateNow();
  api.setSettings({ pillDate: 'countdown' });
  await hold(1700);
  api.setSettings({ pillDate: 'short' });

  mark('launch');
  ctx.fake.usage = api.smokeUsage();
  api.sendStateNow();
  api.showLaunchSummary();
  await hold(2500);
  await api.smokeTestHook('clearLimit');
  ctx.fake.usage = api.smokeUsage('quiet');
  ctx.fake.history = null;
  api.sendStateNow();
  await hold(300);

  // ---------- v0.4: focus mode ----------
  mark('focus');
  api.setSettings({ focusMode: true });
  await hold(1300);
  await view('expanded');
  await api.smokeTab('home');
  await hold(1500);
  api.setSettings({ focusMode: false });

  // ---------- v0.4 / v0.5: Formal and Vivid themes ----------
  mark('themes');
  await api.smokeTab('music');
  await hold(500);
  api.setSettings({ theme: 'formal' });
  await hold(1400);
  api.setSettings({ theme: 'vivid', themeAccent: 'rose' });
  await hold(1200);
  api.setSettings({ themeAccent: 'azure' });
  await hold(400);

  // ---------- Design update: sizes, Settings panel, clock and date ----------
  mark('size');
  api.setSettings({ islandSize: 'large' });
  await hold(1300);
  api.setSettings({ islandSize: 'classic' });
  await hold(900);
  mark('settings');
  await view('settings');
  await hold(1400);
  await api.smokeScrollSettings('theme');
  await hold(1300);
  await view('expanded');
  await api.smokeTab('music');
  await hold(300);
  await view('compact');
  ctx.fake.media = { available: true, featured: null, sessions: [] };
  api.sendStateNow();
  await hold(500);
  mark('date');
  for (const format of ['weekday', 'numeric', 'weekdayOnly', 'weather', 'short']) {
    api.setSettings({ pillDate: format });
    await hold(700);
  }

  // ---------- Outro ----------
  mark('outro');
  await hold(3600);
  mark('end');
  api.shutdown();
  app.exit(0);
}

// A short, beat-cut tour for a vertical Instagram reel (electron . --demo=reel). Each scene starts at
// its marker; the editor keeps exactly one bar after each marker, so every hold has a little slack.
async function runReel(api) {
  const { ctx, app, fs, path, delay, feed } = api;
  const lang = 'en';
  const markers = [];
  const file = path.join(api.dir, 'markers.json');
  fs.mkdirSync(api.dir, { recursive: true });
  const mark = (id) => {
    markers.push({ id, t: Date.now() });
    fs.writeFileSync(file, JSON.stringify(markers, null, 1));
    console.log(`[vortex-reel] ${id}`);
  };
  const HOLD = 3000; // one bar is 2.5 s; 0.5 s of slack after each scene
  const hold = (ms = HOLD) => delay(ms);

  if (!ctx.win.isVisible()) ctx.win.showInactive();
  await api.waitForRenderer();
  await api.resetPipeline();
  ctx.fake = api.smokeBaseline(lang);
  ctx.config.set({ language: lang, islandSize: 'classic', pillDate: 'short', effects: true });
  api.sendStateNow();
  await api.setView('compact');
  await hold(2500);

  mark('meet');
  await hold();

  const A = 'reel-a';
  const B = 'reel-b';
  const cwdA = 'C:\\dev\\webshop';
  const cwdB = 'C:\\dev\\api-server';
  feed({ hook_event_name: 'SessionStart', session_id: A, cwd: cwdA, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: 'Add a dark mode toggle to the settings page' });
  mark('claude-pill');
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a1' });
  api.sendStateNow();
  await hold();

  feed({ hook_event_name: 'SessionStart', session_id: B, cwd: cwdB, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: B, cwd: cwdB, prompt: 'Fix the failing login tests' });
  const bash = { command: 'npm test -- login', description: 'Run login tests' };
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_use_id: 'b1' });
  api.sendStateNow();
  mark('claude-panel');
  await api.setView('expanded');
  await api.smokeTab('claude');
  await hold();
  await api.setView('compact');
  await hold(700);

  const permission = {
    hook_event_name: 'PermissionRequest', session_id: A, cwd: cwdA, transcript_path: '', permission_mode: 'default',
    tool_name: 'Bash', tool_input: { command: 'git push origin main', description: 'Push to main' },
    tool_use_id: 'a2', permission_suggestions: []
  };
  mark('permission');
  let reply = Promise.resolve(null);
  let pending = null;
  if (api.serverPort()) {
    reply = api.postHook(permission);
    pending = await api.waitForPending(A, 3000);
  }
  await hold(900);
  await api.setView('expanded');
  await hold(2100);
  if (pending) {
    try {
      ctx.server.decide(pending.id, 'allow');
    } catch (err) {
      console.warn('[vortex-reel] allow failed:', err && err.message);
    }
  }
  await Promise.race([reply, delay(2000)]);
  await api.setView('compact');
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Bash', tool_input: permission.tool_input, tool_response: {}, tool_use_id: 'a2' });
  feed({ hook_event_name: 'PostToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_response: {}, tool_use_id: 'b1' });
  feed({ hook_event_name: 'Stop', session_id: B, cwd: cwdB, stop_hook_active: false, last_assistant_message: 'Login tests fixed.' });
  feed({ hook_event_name: 'SessionEnd', session_id: B, cwd: cwdB, reason: 'other' });
  await hold(700);

  mark('done');
  feed({ hook_event_name: 'Stop', session_id: A, cwd: cwdA, stop_hook_active: false, last_assistant_message: 'Dark mode toggle added; all 42 tests pass.' });
  api.sendStateNow();
  await hold();

  await api.resetPipeline();
  ctx.fake = api.smokeBaseline(lang);
  api.sendStateNow();
  await hold(700);
  const track = api.smokeTrack(lang);
  ctx.fake.art = api.smokeArt();
  mark('music-pill');
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  api.sendArt(track.id, ctx.fake.art);
  api.sendStateNow();
  await hold();

  mark('music-tab');
  await api.setView('expanded');
  await api.smokeTab('music');
  await hold();

  mark('search');
  await api.smokeTestHook('musicSearch', 'midnight', api.smokeSearchResults(lang));
  await hold();
  await api.smokeTestHook('musicSearchOff');
  await api.setView('compact');
  await hold(700);

  const items = api.smokeNotifications(lang);
  mark('notify');
  ctx.fake.notifications = { available: true, access: 'Allowed', items: [items[0]], unread: 1 };
  api.sendStateNow();
  api.signalRenderer({ type: 'notification', ...items[0] });
  await hold();
  await api.smokeTestHook('clearPeek');
  ctx.fake.notifications = { available: true, access: 'Allowed', items, unread: 2 };
  api.sendStateNow();
  if (ctx.drawer) ctx.drawer.clear();
  await hold(700);

  mark('drawer');
  await api.setView('expanded');
  await api.smokeTab('drawer');
  await hold(600);
  await api.smokeTestHook('drawerDragOver', true);
  await hold(900);
  await api.smokeTestHook('drawerDragOver', false);
  api.smokeDrawerFiles(lang);
  api.sendStateNow();
  await hold(1500);

  await api.smokeTab('music');
  await hold(700);
  mark('size');
  await hold(300);
  api.setSettings({ islandSize: 'large' });
  await hold(2700);

  mark('settings');
  await api.setView('settings');
  await hold();
  api.setSettings({ islandSize: 'classic' });
  await api.setView('expanded');
  await api.smokeTab('music');
  await hold(300);
  await api.setView('compact');
  ctx.fake.media = { available: true, featured: null, sessions: [] };
  api.sendStateNow();
  await hold(900);

  mark('date');
  for (const format of ['weekday', 'numeric', 'weekdayOnly', 'short']) {
    await hold(620);
    api.setSettings({ pillDate: format });
  }
  await hold(800);

  mark('outro');
  await hold(3500);
  mark('end');
  api.shutdown();
  app.exit(0);
}

module.exports = { runDemo, runReel };
