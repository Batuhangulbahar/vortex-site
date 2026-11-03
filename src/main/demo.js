'use strict';
// Demo mode (electron . --demo): a scripted tour of Vortex with animations on, for a promo video.
// Uses the smoke run's fake data (no network, no real Claude Code, no real music). Every scene start
// is written with its wall-clock time to demo-out/markers.json so captions can be lined up later.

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
  ctx.config.set({ language: lang, islandSize: 'classic', pillDate: 'short', effects: true });
  api.sendStateNow();
  await view('compact');
  await hold(2500); // the recorder is already running; give the first frames a calm start

  // ---------- Intro ----------
  mark('intro');
  await hold(4500);

  // ---------- v0.1: Claude Code on the island ----------
  const A = 'demo-a';
  const B = 'demo-b';
  const cwdA = 'C:\\dev\\vortex-demo';
  const cwdB = 'C:\\dev\\api-server';
  mark('v01');
  feed({ hook_event_name: 'SessionStart', session_id: A, cwd: cwdA, source: 'startup', model: 'claude-opus-5-5' });
  await hold(1200);
  mark('v01-working');
  feed({ hook_event_name: 'UserPromptSubmit', session_id: A, cwd: cwdA, prompt: 'Add a dark mode toggle to the settings page' });
  const readInput = { file_path: `${cwdA}\\src\\settings.js` };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_use_id: 'a1' });
  api.sendStateNow();
  await hold(2200);
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Read', tool_input: readInput, tool_response: {}, tool_use_id: 'a1' });
  const editInput = { file_path: `${cwdA}\\src\\settings.js`, old_string: 'theme', new_string: 'theme, darkMode' };
  feed({ hook_event_name: 'PreToolUse', session_id: A, cwd: cwdA, tool_name: 'Edit', tool_input: editInput, tool_use_id: 'a2' });
  api.sendStateNow();
  await hold(2400);

  mark('v01-sessions');
  feed({ hook_event_name: 'SessionStart', session_id: B, cwd: cwdB, source: 'startup', model: 'claude-opus-5-5' });
  feed({ hook_event_name: 'UserPromptSubmit', session_id: B, cwd: cwdB, prompt: 'Fix the failing login tests' });
  const bash = { command: 'npm test -- login', description: 'Run login tests' };
  feed({ hook_event_name: 'PreToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_use_id: 'b1' });
  api.sendStateNow();
  await view('expanded');
  await api.smokeTab('claude');
  await hold(4200);
  await view('compact');
  await hold(900);

  mark('v01-permission');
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
  await hold(2600);
  await view('expanded');
  await hold(4200);
  mark('v01-allow');
  if (pending) {
    try {
      ctx.server.decide(pending.id, 'allow');
    } catch (err) {
      console.warn('[vortex-demo] allow failed:', err && err.message);
    }
  }
  await Promise.race([reply, delay(3000)]);
  await hold(900);
  await view('compact');
  feed({ hook_event_name: 'PostToolUse', session_id: A, cwd: cwdA, tool_name: 'Bash', tool_input: permission.tool_input, tool_response: {}, tool_use_id: 'a3' });
  feed({ hook_event_name: 'PostToolUse', session_id: B, cwd: cwdB, tool_name: 'Bash', tool_input: bash, tool_response: {}, tool_use_id: 'b1' });
  feed({ hook_event_name: 'Stop', session_id: B, cwd: cwdB, stop_hook_active: false, last_assistant_message: 'Login tests fixed.' });
  feed({ hook_event_name: 'SessionEnd', session_id: B, cwd: cwdB, reason: 'other' });
  mark('v01-done');
  feed({ hook_event_name: 'Stop', session_id: A, cwd: cwdA, stop_hook_active: false, last_assistant_message: 'Dark mode toggle added to Settings; all 42 tests pass.' });
  api.sendStateNow();
  await hold(3600);

  mark('v01-lang');
  await view('expanded');
  await api.smokeTab('claude');
  await hold(1600);
  api.setSettings({ language: 'tr' });
  await hold(2200);
  api.setSettings({ language: 'en' });
  await hold(1400);
  await view('compact');
  await hold(1200);

  // ---------- v0.2: music, volume, clock, weather, PC notifications ----------
  await api.resetPipeline(); // no Claude sessions, so the music pill shows
  ctx.fake = api.smokeBaseline(lang);
  api.sendStateNow();
  await hold(600);
  mark('v02');
  await hold(2600);
  mark('v02-music');
  const track = api.smokeTrack(lang);
  ctx.fake.art = api.smokeArt();
  ctx.fake.media = { available: true, featured: track, sessions: [{ ...track }] };
  api.sendArt(track.id, ctx.fake.art);
  api.sendStateNow();
  await hold(3800);
  mark('v02-volume');
  for (const level of [48, 56, 64]) {
    ctx.fake.volume = { ...ctx.fake.volume, level };
    api.sendStateNow();
    api.signalRenderer({ type: 'volume', level, muted: false });
    await hold(260);
  }
  await hold(2200);
  mark('v02-notify');
  const items = api.smokeNotifications(lang);
  const [latest, second] = items;
  ctx.fake.notifications = { available: true, access: 'Allowed', items: [latest], unread: 1 };
  api.sendStateNow();
  api.signalRenderer({ type: 'notification', ...latest });
  await hold(4200);
  await api.smokeTestHook('clearPeek');
  ctx.fake.notifications = { available: true, access: 'Allowed', items, unread: 2 };
  void second;
  api.sendStateNow();
  await hold(700);

  mark('v02-home');
  await view('expanded');
  await api.smokeTab('home');
  await hold(3800);
  mark('v02-musictab');
  await api.smokeTab('music');
  await hold(3400);
  mark('v02-search');
  await api.smokeTestHook('musicSearch', 'midnight', api.smokeSearchResults(lang));
  await hold(3200);
  await api.smokeTestHook('musicSearchOff');
  await hold(500);
  mark('v02-notifications');
  await api.smokeTab('notifications');
  await hold(3400);

  // ---------- Design rounds: notch look, light effect, file drawer ----------
  mark('design');
  await api.smokeTab('music');
  await hold(3000);
  mark('design-drawer');
  if (ctx.drawer) ctx.drawer.clear();
  await api.smokeTab('drawer');
  await hold(1800);
  await api.smokeTestHook('drawerDragOver', true);
  await hold(2000);
  await api.smokeTestHook('drawerDragOver', false);
  api.smokeDrawerFiles(lang);
  api.sendStateNow();
  await hold(3200);

  // ---------- Round 3: two sizes, big Settings, clock + date, calm colours, smoother motion ----------
  mark('r3');
  await api.smokeTab('music');
  await hold(2600);
  mark('r3-size');
  api.setSettings({ islandSize: 'large' });
  await hold(2600);
  api.setSettings({ islandSize: 'classic' });
  await hold(2400);
  mark('r3-settings');
  await view('settings');
  await hold(3000);
  await api.smokeScrollSettings('size');
  await hold(2600);
  await api.smokeScrollSettings('pillDate');
  await hold(2600);
  await view('expanded');
  await api.smokeTab('music');
  await hold(2200);
  await view('compact');
  await hold(1000);
  mark('r3-date');
  // Back to the clock: the date next to it, in each format.
  ctx.fake.media = { available: true, featured: null, sessions: [] };
  api.sendStateNow();
  await hold(1600);
  for (const format of ['weekday', 'numeric', 'weekdayOnly', 'weather', 'short']) {
    api.setSettings({ pillDate: format });
    await hold(1700);
  }

  // ---------- Outro ----------
  mark('outro');
  await hold(5500);
  mark('end');
  api.shutdown();
  app.exit(0);
}

module.exports = { runDemo };
