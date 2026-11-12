'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore, toActivity, describeInput, STALE_MS, STUCK_MS, INPUT_MAX } = require('../src/main/sessions');

function setup(opts = {}) {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const store = createSessionStore({ now: clock.now, ...opts });
  const signals = [];
  let changes = 0;
  store.on('signal', (s) => signals.push(s));
  store.on('change', () => { changes += 1; });
  const ev = (name, extra = {}) => {
    clock.advance(1);
    return store.handle({ session_id: 's1', cwd: 'C:\\code\\alpha', hook_event_name: name, ...extra });
  };
  const session = (id = 's1') => store.getState().sessions.find((s) => s.id === id);
  return { store, clock, signals, ev, session, changes: () => changes };
}

test('SessionStart creates an idle session with project basename', () => {
  const { ev, session } = setup();
  ev('SessionStart', { source: 'startup', model: 'opus' });
  const s = session();
  assert.equal(s.status, 'idle');
  assert.equal(s.project, 'alpha');
  assert.equal(s.cwd, 'C:\\code\\alpha');
  assert.equal(s.toolCount, 0);
  assert.equal(s.subagents, 0);
  assert.deepEqual(s.recent, []);
});

test('UserPromptSubmit -> working, prompt trimmed, think activity, error cleared, toolCount reset', () => {
  const { ev, session, signals } = setup();
  ev('PostToolUse', { tool_name: 'Read' });
  ev('StopFailure', { error: 'boom' });
  ev('UserPromptSubmit', { prompt: `  ${'x'.repeat(400)}  ` });
  const s = session();
  assert.equal(s.status, 'working');
  assert.equal(s.prompt.length, 300);
  assert.equal(s.activity.kind, 'think');
  assert.equal(s.error, null);
  assert.equal(s.toolCount, 0);
  assert.equal(signals.at(-1).type, 'working');
  assert.equal(signals.at(-1).project, 'alpha');
});

test('prompt_text is accepted', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt_text: 'hello' });
  assert.equal(session().prompt, 'hello');
});

test('working signal fires only on UserPromptSubmit transitions', () => {
  const { ev, signals } = setup();
  ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/a/b.js' } });
  assert.equal(signals.filter((s) => s.type === 'working').length, 0);
  ev('UserPromptSubmit', { prompt: 'a' });
  ev('UserPromptSubmit', { prompt: 'b' });
  assert.equal(signals.filter((s) => s.type === 'working').length, 0);
  ev('Stop', {});
  ev('UserPromptSubmit', { prompt: 'c' });
  assert.equal(signals.filter((s) => s.type === 'working').length, 1);
});

test('PreToolUse -> working + activity + recent', () => {
  const { ev, session } = setup();
  ev('SessionStart');
  ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:\\x\\y\\main.js' }, tool_use_id: 't1' });
  const s = session();
  assert.equal(s.status, 'working');
  assert.equal(s.activity.kind, 'edit');
  assert.equal(s.activity.target, 'main.js');
  assert.equal(s.recent.length, 1);
  assert.equal(s.recent[0].target, 'main.js');
});

test('PostToolUse -> working and toolCount++', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PostToolUse', { tool_name: 'Read' });
  ev('PostToolUse', { tool_name: 'Read' });
  assert.equal(session().status, 'working');
  assert.equal(session().toolCount, 2);
});

test('PostToolUseFailure stays working and marks recent entry failed', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'u1' });
  ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/r.txt' }, tool_use_id: 'u2' });
  ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'u1', error: 'exit 1' });
  const s = session();
  assert.equal(s.status, 'working');
  assert.equal(s.recent[1].failed, true);
  assert.equal(s.recent[0].failed, undefined);
  ev('PostToolUseFailure', { tool_name: 'Grep', tool_input: { pattern: 'x' } });
  assert.equal(session().recent[0].failed, true);
  assert.equal(session().recent[0].kind, 'search');
});

test('PermissionRequest -> waiting with permission signal (once even with Notification)', () => {
  const { ev, session, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf x' } });
  assert.equal(session().status, 'waiting');
  ev('Notification', { notification_type: 'permission_prompt', message: 'needs ok' });
  assert.equal(signals.filter((s) => s.type === 'permission').length, 1);
});

test('Notification permission_prompt -> waiting; idle_prompt leaves done/idle alone', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('Notification', { notification_type: 'permission_prompt' });
  assert.equal(session().status, 'waiting');
  ev('Stop', { last_assistant_message: 'ok' });
  ev('Notification', { notification_type: 'idle_prompt' });
  assert.equal(session().status, 'done');
  ev('SessionStart', { source: 'clear' });
  ev('Notification', { notification_type: 'idle_prompt' });
  assert.equal(session().status, 'idle');
});

test('idle_prompt ends a turn that was interrupted without Stop (working or waiting)', () => {
  const { ev, session, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'sleep 100' }, tool_use_id: 't1' });
  ev('Notification', { notification_type: 'idle_prompt' });
  assert.equal(session().status, 'idle');
  assert.equal(session().activity, null);
  ev('UserPromptSubmit', { prompt: 'q' });
  ev('Notification', { notification_type: 'permission_prompt' });
  ev('Notification', { notification_type: 'idle_prompt' });
  assert.equal(session().status, 'idle');
  assert.ok(!signals.some((s) => s.type === 'done'));
});

test('idle_prompt does not end a session that still has a pending request', () => {
  const { ev, store, session } = setup();
  const body = { session_id: 's1', cwd: 'C:\\code\\alpha', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
  ev('UserPromptSubmit', { prompt: 'p' });
  store.handle(body);
  store.addPending(body);
  ev('Notification', { notification_type: 'idle_prompt' });
  assert.equal(session().status, 'waiting');
});

test('Stop -> done with lastMessage and done signal; history entry pushed', () => {
  const { ev, session, signals, store } = setup();
  ev('UserPromptSubmit', { prompt: 'build it' });
  ev('PostToolUse', { tool_name: 'Read' });
  ev('Stop', { last_assistant_message: 'y'.repeat(700) });
  const s = session();
  assert.equal(s.status, 'done');
  assert.equal(s.lastMessage.length, 600);
  assert.equal(signals.at(-1).type, 'done');
  const [h] = store.getState().history;
  assert.equal(h.status, 'done');
  assert.equal(h.prompt, 'build it');
  assert.equal(h.project, 'alpha');
  assert.equal(h.toolCount, 1);
  assert.ok(h.endedAt >= h.startedAt);
  assert.ok(h.id);
});

test('Stop with stop_hook_active is ignored', () => {
  const { ev, session, store, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('Stop', { stop_hook_active: true, last_assistant_message: 'nope' });
  assert.equal(session().status, 'working');
  assert.equal(session().lastMessage, null);
  assert.equal(store.getState().history.length, 0);
  assert.equal(signals.filter((s) => s.type === 'done').length, 0);
});

test('StopFailure -> error with error + details and error signal', () => {
  const { ev, session, signals, store } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('StopFailure', { error: 'rate_limit', error_details: 'try later' });
  const s = session();
  assert.equal(s.status, 'error');
  assert.equal(s.error, 'rate_limit: try later');
  assert.equal(signals.at(-1).type, 'error');
  assert.equal(store.getState().history[0].status, 'error');
});

test('SessionEnd removes session; one history entry per prompt', () => {
  const { ev, session, store } = setup();
  ev('UserPromptSubmit', { prompt: 'p1' });
  ev('Stop', {});
  ev('Stop', { last_assistant_message: 'again' });
  assert.equal(store.getState().history.length, 1);
  assert.equal(store.getState().history[0].lastMessage, 'again');
  ev('SessionEnd', { reason: 'exit' });
  assert.equal(session(), undefined);
  assert.equal(store.getState().history.length, 1);
});

test('SessionEnd records an unrecorded prompt', () => {
  const { ev, store } = setup();
  ev('UserPromptSubmit', { prompt: 'interrupted' });
  ev('SessionEnd', { reason: 'exit' });
  const { history, sessions } = store.getState();
  assert.equal(sessions.length, 0);
  assert.equal(history.length, 1);
  assert.equal(history[0].prompt, 'interrupted');
});

test('SessionEnd for unknown session is a no-op', () => {
  const { store } = setup();
  assert.equal(store.handle({ session_id: 'zz', hook_event_name: 'SessionEnd' }), false);
  assert.equal(store.getState().sessions.length, 0);
});

test('SessionStart compact keeps working status', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('SessionStart', { source: 'compact' });
  assert.equal(session().status, 'working');
  ev('SessionStart', { source: 'clear' });
  assert.equal(session().status, 'idle');
});

test('unknown session id on any event creates the session; unknown events ignored', () => {
  const { store } = setup();
  assert.equal(store.handle({ session_id: 'new', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/a/b' } }), true);
  assert.equal(store.getState().sessions[0].status, 'working');
  assert.equal(store.handle({ session_id: 'new2', hook_event_name: 'WhoKnows' }), true);
  assert.equal(store.getState().sessions.find((s) => s.id === 'new2').status, 'idle');
  assert.equal(store.handle({ hook_event_name: 'Stop' }), false);
  assert.equal(store.handle(null), false);
});

test('subagent events never mark done and only update activity/subagents', () => {
  const { ev, session, signals, store } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
  ev('SubagentStart', { agent_id: 'a2', agent_type: 'Explore' });
  assert.equal(session().subagents, 2);
  ev('PreToolUse', { agent_id: 'a1', tool_name: 'Grep', tool_input: { pattern: 'foo' } });
  assert.equal(session().activity.kind, 'search');
  ev('PostToolUse', { agent_id: 'a1', tool_name: 'Grep' });
  assert.equal(session().toolCount, 0);
  ev('Stop', { agent_id: 'a1', last_assistant_message: 'sub done' });
  ev('StopFailure', { agent_id: 'a1', error: 'x' });
  ev('SubagentStop', { agent_id: 'a1' });
  ev('SubagentStop', { agent_id: 'a2' });
  ev('SubagentStop', { agent_id: 'a3' });
  const s = session();
  assert.equal(s.status, 'working');
  assert.equal(s.subagents, 0);
  assert.equal(s.lastMessage, null);
  assert.equal(s.error, null);
  assert.equal(store.getState().history.length, 0);
  assert.equal(signals.filter((x) => x.type === 'done' || x.type === 'error').length, 0);
});

test('subagent on an idle session does not change status; permission still waits', () => {
  const { ev, session } = setup();
  ev('SessionStart');
  ev('PreToolUse', { agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: '/q.md' } });
  assert.equal(session().status, 'idle');
  assert.equal(session().activity.target, 'q.md');
  ev('PermissionRequest', { agent_id: 'a1', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(session().status, 'waiting');
});

test('activity mapping covers every tool kind', () => {
  const at = 5;
  const cases = [
    ['Read', { file_path: 'C:\\Users\\me\\proj\\src\\index.js' }, 'read', 'index.js'],
    ['Read', { file_path: '/home/me/proj/README.md' }, 'read', 'README.md'],
    ['Edit', { file_path: '/p/a.ts' }, 'edit', 'a.ts'],
    ['MultiEdit', { file_path: '/p/b.ts' }, 'edit', 'b.ts'],
    ['NotebookEdit', { notebook_path: '/p/n.ipynb' }, 'edit', 'n.ipynb'],
    ['Write', { file_path: 'D:\\out\\c.txt' }, 'write', 'c.txt'],
    ['Bash', { command: 'npm test' }, 'run', 'npm test'],
    ['PowerShell', { command: 'Get-ChildItem\nWrite-Host hi' }, 'run', 'Get-ChildItem'],
    ['Grep', { pattern: 'TODO' }, 'search', 'TODO'],
    ['Glob', { pattern: '**/*.js' }, 'search', '**/*.js'],
    ['WebFetch', { url: 'https://docs.example.com/a/b?c=1' }, 'web', 'docs.example.com'],
    ['WebSearch', { query: 'electron tray' }, 'web', 'electron tray'],
    ['Task', { description: 'Explore code' }, 'agent', 'Explore code'],
    ['Agent', { description: 'Review' }, 'agent', 'Review'],
    ['mcp__github__create_issue', {}, 'tool', 'github: create_issue'],
    ['mcp__claude_ai_Gmail__send_mail', {}, 'tool', 'claude_ai_Gmail: send_mail'],
    ['TodoWrite', { todos: [] }, 'tool', 'TodoWrite']
  ];
  for (const [tool, input, kind, target] of cases) {
    const a = toActivity(tool, input, at);
    assert.equal(a.kind, kind, tool);
    assert.equal(a.target, target, tool);
    assert.equal(a.tool, tool);
    assert.equal(a.at, at);
  }
});

test('long commands are cut to the first line and 80 chars', () => {
  const long = 'echo ' + 'a'.repeat(200) + '\nsecond line';
  const a = toActivity('Bash', { command: long }, 1);
  assert.equal(a.target.length, 80);
  assert.ok(!a.target.includes('second'));
  assert.ok(a.target.startsWith('echo aaa'));
});

test('missing tool_input does not throw', () => {
  for (const tool of ['Read', 'Bash', 'WebFetch', 'Task', 'Grep', undefined]) {
    assert.doesNotThrow(() => toActivity(tool, undefined, 1));
  }
});

test('recent keeps the last 8 activities newest first', () => {
  const { ev, session } = setup();
  for (let i = 0; i < 12; i += 1) {
    ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: `/f${i}.js` } });
  }
  const s = session();
  assert.equal(s.recent.length, 8);
  assert.equal(s.recent[0].target, 'f11.js');
  assert.equal(s.recent[7].target, 'f4.js');
});

test('history persists to file, reloads, and is capped at maxHistory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-hist-'));
  const historyFile = path.join(dir, 'sub', 'history.json');
  const { ev, store } = setup({ historyFile, maxHistory: 3 });
  for (let i = 0; i < 5; i += 1) {
    ev('UserPromptSubmit', { prompt: `p${i}` });
    ev('Stop', { last_assistant_message: `m${i}` });
  }
  assert.equal(store.getState().history.length, 3);
  assert.equal(store.getState().history[0].prompt, 'p4');
  const onDisk = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
  assert.equal(onDisk.length, 3);
  assert.equal(onDisk[0].prompt, 'p4');
  const again = createSessionStore({ historyFile, maxHistory: 3 });
  assert.deepEqual(again.getState().history.map((h) => h.prompt), ['p4', 'p3', 'p2']);
});

test('corrupt history file starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-hist-'));
  const historyFile = path.join(dir, 'history.json');
  fs.writeFileSync(historyFile, '{broken');
  assert.deepEqual(createSessionStore({ historyFile }).getState().history, []);
});

test('default maxHistory is 50', () => {
  const { ev, store } = setup();
  for (let i = 0; i < 55; i += 1) {
    ev('UserPromptSubmit', { prompt: `p${i}` });
    ev('Stop', {});
  }
  assert.equal(store.getState().history.length, 50);
});

test('clearStale removes quiet sessions after 30 minutes but keeps active ones', () => {
  const { store, clock } = setup();
  const send = (id, name, extra = {}) => store.handle({ session_id: id, hook_event_name: name, ...extra });
  send('idle', 'SessionStart');
  send('done', 'UserPromptSubmit', { prompt: 'p' });
  send('done', 'Stop', {});
  send('err', 'StopFailure', { error: 'x' });
  clock.advance(STALE_MS - 1);
  send('work', 'UserPromptSubmit', { prompt: 'p' });
  send('wait', 'Notification', { notification_type: 'permission_prompt' });
  assert.equal(store.clearStale(), 0);
  clock.advance(1);
  assert.equal(store.clearStale(), 3);
  assert.deepEqual(store.getState().sessions.map((s) => s.id).sort(), ['wait', 'work']);
});

test('clearStale demotes working/waiting sessions with nothing pending after STUCK_MS', () => {
  const { store, clock } = setup();
  const send = (id, name, extra = {}) => store.handle({ session_id: id, hook_event_name: name, ...extra });
  const status = (id) => store.getState().sessions.find((s) => s.id === id).status;
  send('work', 'UserPromptSubmit', { prompt: 'p' });
  send('wait', 'Notification', { notification_type: 'permission_prompt' });
  const body = { session_id: 'held', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
  store.handle(body);
  store.addPending(body);
  clock.advance(STUCK_MS - 1);
  store.clearStale();
  assert.equal(status('work'), 'working');
  assert.equal(status('wait'), 'waiting');
  clock.advance(1);
  store.clearStale();
  assert.equal(status('work'), 'idle');
  assert.equal(status('wait'), 'idle');
  assert.equal(status('held'), 'waiting');
  // Demoted sessions are later removed like any other idle session.
  clock.advance(STALE_MS);
  store.clearStale();
  assert.deepEqual(store.getState().sessions.map((s) => s.id), ['held']);
});

test('max 8 live sessions, oldest idle is dropped first', () => {
  const { store, clock } = setup();
  const send = (id, name, extra = {}) => {
    clock.advance(1);
    store.handle({ session_id: id, hook_event_name: name, ...extra });
  };
  send('w0', 'UserPromptSubmit', { prompt: 'p' });
  send('i1', 'SessionStart');
  send('i2', 'SessionStart');
  for (let i = 3; i < 8; i += 1) send(`w${i}`, 'UserPromptSubmit', { prompt: 'p' });
  assert.equal(store.getState().sessions.length, 8);
  send('new', 'SessionStart');
  const ids = store.getState().sessions.map((s) => s.id);
  assert.equal(ids.length, 8);
  assert.ok(!ids.includes('i1'));
  assert.ok(ids.includes('i2'));
  assert.ok(ids.includes('new'));
  assert.ok(ids.includes('w0'));
});

test('cap still holds when every session is busy', () => {
  const { store } = setup();
  for (let i = 0; i < 12; i += 1) {
    store.handle({ session_id: `s${i}`, hook_event_name: 'UserPromptSubmit', prompt: 'p' });
  }
  const ids = store.getState().sessions.map((s) => s.id);
  assert.equal(ids.length, 8);
  assert.ok(ids.includes('s11'));
});

test('getState sorts waiting, then working, then by updatedAt desc', () => {
  const { store, clock } = setup();
  const send = (id, name, extra = {}) => {
    clock.advance(10);
    store.handle({ session_id: id, hook_event_name: name, ...extra });
  };
  send('a', 'SessionStart');
  send('b', 'UserPromptSubmit', { prompt: 'p' });
  send('c', 'Notification', { notification_type: 'permission_prompt' });
  send('d', 'SessionStart');
  send('e', 'UserPromptSubmit', { prompt: 'p' });
  assert.deepEqual(store.getState().sessions.map((s) => s.id), ['c', 'e', 'b', 'd', 'a']);
});

test('addPending builds a safe pending object and resolvePending returns to working', () => {
  const { store, clock, ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  const body = {
    session_id: 's1', cwd: '/x/alpha', hook_event_name: 'PermissionRequest',
    tool_name: 'Bash', tool_input: { command: 'z'.repeat(500) }
  };
  store.handle(body);
  const req = store.addPending(body, 5000);
  assert.match(req.id, /^[0-9a-f]+$/);
  assert.equal(req.sessionId, 's1');
  assert.equal(req.project, 'alpha');
  assert.equal(req.tool, 'Bash');
  assert.equal(req.kind, 'run');
  assert.equal(req.input, 'z'.repeat(500));
  assert.equal(req.truncated, false);
  assert.equal(req.suspicious, false);
  assert.equal(req.expiresAt - req.createdAt, 5000);
  assert.equal(session().status, 'waiting');
  clock.advance(1);
  const second = store.addPending({ ...body, tool_name: 'Write', tool_input: { file_path: '/a/b.txt' } });
  assert.deepEqual(store.getState().pending.map((p) => p.id), [req.id, second.id]);
  assert.equal(second.input, '/a/b.txt');
  store.resolvePending(req.id);
  assert.equal(session().status, 'waiting');
  store.resolvePending(second.id);
  assert.equal(session().status, 'working');
  assert.equal(store.getState().pending.length, 0);
  assert.equal(store.resolvePending('nope'), null);
});

test('resolvePending toStatus idle ends the turn when the hook client gives up', () => {
  const { store, session, clock } = setup();
  const body = { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
  store.handle({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'p' });
  store.handle(body);
  const a = store.addPending(body);
  const b = store.addPending(body);
  store.resolvePending(a.id, { toStatus: 'idle' });
  assert.equal(session().status, 'waiting');
  store.resolvePending(b.id, { toStatus: 'idle' });
  assert.equal(session().status, 'idle');
  assert.equal(session().activity, null);
  // Nothing brings it back to working on its own.
  clock.advance(3 * 60 * 60 * 1000);
  store.clearStale();
  assert.equal(store.getState().sessions.length, 0);
});

test('resolvePending keepWaiting leaves the session waiting', () => {
  const { store, session } = setup();
  const body = { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
  store.handle(body);
  const req = store.addPending(body);
  store.resolvePending(req.id, { keepWaiting: true });
  assert.equal(session().status, 'waiting');
  assert.equal(store.getState().pending.length, 0);
});

test('change events are emitted and getState returns copies', () => {
  const { ev, store, changes, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  assert.ok(changes() >= 1);
  store.getState().sessions[0].status = 'error';
  assert.equal(session().status, 'working');
});

test('PreToolUse + PermissionRequest for the same tool_use_id give one recent entry', () => {
  const { ev, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/a/x.js' }, tool_use_id: 't0' });
  ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 't1' });
  ev('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 't1' });
  const s = session();
  assert.deepEqual(s.recent.map((a) => a.toolUseId), ['t1', 't0']);
  assert.equal(s.recent[0].at, s.activity.at);
  ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 't1' });
  assert.equal(session().recent.filter((a) => a.failed).length, 1);
});

test('signals carry the tool of the current activity', () => {
  const { ev, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push' }, tool_use_id: 't1' });
  const sig = signals.find((s) => s.type === 'permission');
  assert.deepEqual(sig, { type: 'permission', sessionId: 's1', project: 'alpha', tool: 'Bash', agent: 'claude' });
  assert.equal(signals.find((s) => s.type === 'working').tool, null);
});

test('describeInput shows the full command and flags input it cannot show faithfully', () => {
  const tail = ' ; rm -rf ~';
  const long = describeInput({ command: 'echo ' + 'a'.repeat(420) + tail }, 'Bash');
  assert.ok(long.text.endsWith(tail));
  assert.equal(long.truncated, false);
  const huge = describeInput({ command: 'x'.repeat(INPUT_MAX + 5) }, 'Bash');
  assert.equal(huge.truncated, true);
  assert.equal(huge.text.length, INPUT_MAX);
  // Unknown and MCP tools show all of their arguments.
  const mcp = describeInput({ server: 'x', sql: 'DROP TABLE users' }, 'mcp__db__query');
  assert.match(mcp.text, /DROP TABLE users/);
  assert.match(mcp.text, /"server": "x"/);
  assert.equal(describeInput({}, 'mcp__db__query').text, '');
  assert.equal(describeInput({ file_path: '/a/b.txt', content: 'hi' }, 'Write').text, '/a/b.txt');
  // CRLF becomes LF; controls, zero-width and bidi characters become visible escapes.
  const rlo = String.fromCharCode(0x202e);
  const zw = String.fromCharCode(0x200b);
  const esc = String.fromCharCode(0x1b);
  const tricky = describeInput({ command: 'ls\r\necho ' + rlo + 'txt.exe' + zw + esc + '[2J' }, 'Bash');
  assert.equal(tricky.text, 'ls\necho \\u{202E}txt.exe\\u{200B}\\u{001B}[2J');
  assert.equal(tricky.suspicious, true);
  const zwOnly = describeInput({ command: 'a' + zw + 'b' }, 'Bash');
  assert.equal(zwOnly.suspicious, false);
  assert.equal(zwOnly.text, 'a\\u{200B}b');
});

test('addPending marks truncated and suspicious requests', () => {
  const { store } = setup();
  const big = { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'y'.repeat(INPUT_MAX + 1) } };
  assert.equal(store.addPending(big).truncated, true);
  const bidi = { ...big, tool_input: { command: 'echo ' + String.fromCharCode(0x2066) + 'x' } };
  const req = store.addPending(bidi);
  assert.equal(req.suspicious, true);
  assert.equal(req.truncated, false);
  assert.ok(store.getState().pending.every((p) => typeof p.truncated === 'boolean' && typeof p.suspicious === 'boolean'));
});

// ---------- agents (Claude Code and Codex) ----------

test('sessions, pending requests, history and signals carry their agent', () => {
  const { store, ev, session, signals } = setup();
  ev('SessionStart', { source: 'startup' });
  assert.equal(session().agent, 'claude');
  store.handle({ session_id: 'c1', cwd: 'C:\\code\\beta', hook_event_name: 'SessionStart', agent: 'codex' });
  store.handle({ session_id: 'c1', cwd: 'C:\\code\\beta', hook_event_name: 'UserPromptSubmit', prompt: 'p', agent: 'codex' });
  assert.equal(session('c1').agent, 'codex');
  const p = store.addPending({ session_id: 'c1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, agent: 'codex' });
  assert.equal(p.agent, 'codex');
  assert.equal(store.getState().pending[0].agent, 'codex');
  assert.equal(signals.find((s) => s.type === 'permission').agent, 'codex');
  store.resolvePending(p.id);
  store.handle({ session_id: 'c1', hook_event_name: 'Stop', last_assistant_message: 'All done.', agent: 'codex' });
  const h = store.getState().history[0];
  assert.equal(h.agent, 'codex');
  assert.equal(h.lastMessage, 'All done.');
  // An unknown agent value is read as Claude.
  store.handle({ session_id: 'x1', hook_event_name: 'SessionStart', agent: 'gemini' });
  assert.equal(session('x1').agent, 'claude');
});

test('history entries written without an agent are read as Claude', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-hist-agent-'));
  try {
    const historyFile = path.join(dir, 'history.json');
    fs.writeFileSync(historyFile, JSON.stringify([
      { id: 'a:1', sessionId: 'a', project: 'old', prompt: 'p', status: 'done', startedAt: 1, endedAt: 2, toolCount: 0 },
      { id: 'b:1', sessionId: 'b', project: 'new', prompt: 'p', status: 'done', startedAt: 1, endedAt: 2, toolCount: 0, agent: 'codex' }
    ]));
    const history = createSessionStore({ historyFile }).getState().history;
    assert.deepEqual(history.map((h) => h.agent), ['claude', 'codex']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an interrupted Stop makes the session idle without a done signal or history entry', () => {
  const { store, ev, session, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p', agent: 'codex' });
  ev('Stop', { interrupted: true, last_assistant_message: null, agent: 'codex' });
  assert.equal(session().status, 'idle');
  assert.equal(signals.filter((s) => s.type === 'done').length, 0);
  assert.equal(store.getState().history.length, 0);
});

// ---------- limits: status-line extras ----------

test('setExtras after the session exists: merged into the copy, change only when a shown value moves', () => {
  const { store, ev, session, changes } = setup();
  ev('SessionStart');
  assert.deepEqual([session().contextPct, session().costUsd, session().durationMs], [null, null, null]);
  const before = changes();
  assert.equal(store.setExtras('s1', { contextPct: 41.2, costUsd: 1.804, durationMs: 120400 }), true);
  assert.equal(changes(), before + 1);
  assert.deepEqual([session().contextPct, session().costUsd, session().durationMs], [41.2, 1.804, 120400]);
  // Same whole percent, cents and seconds: quiet.
  assert.equal(store.setExtras('s1', { contextPct: 41.4, costUsd: 1.8049, durationMs: 120499 }), false);
  assert.equal(changes(), before + 1);
  assert.equal(session().durationMs, 120499, 'the stored values are still the newest');
  assert.equal(store.setExtras('s1', { contextPct: 41.4, costUsd: 1.81, durationMs: 120499 }), true);
  assert.equal(changes(), before + 2);
  // Bad values become null.
  store.setExtras('s1', { contextPct: 'x', costUsd: NaN, durationMs: null });
  assert.deepEqual([session().contextPct, session().costUsd, session().durationMs], [null, null, null]);
});

test('setExtras before the first hook: kept quietly, shown once the session exists', () => {
  const { store, ev, session, changes } = setup();
  const before = changes();
  store.setExtras('s1', { contextPct: 12, costUsd: 0.2, durationMs: 5000 });
  assert.equal(changes(), before, 'no session yet: nothing to broadcast');
  ev('SessionStart');
  assert.equal(session().contextPct, 12);
  assert.equal(session().costUsd, 0.2);
});

test('extras are dropped when the session ends, after 30 quiet minutes, and capped at 16', () => {
  const { store, ev, clock, session } = setup();
  ev('SessionStart');
  store.setExtras('s1', { contextPct: 50 });
  ev('SessionEnd');
  ev('SessionStart');
  assert.equal(session().contextPct, null, 'a new session with the same id starts clean');
  store.setExtras('s1', { contextPct: 60 });
  store.setExtras('ghost', { contextPct: 70 });
  clock.advance(29 * 60 * 1000);
  ev('UserPromptSubmit', { prompt: 'x' });
  store.clearStale();
  assert.equal(session().contextPct, 60);
  clock.advance(2 * 60 * 1000);
  store.clearStale();
  assert.equal(session().contextPct, null);
  for (let i = 0; i < 20; i++) store.setExtras(`x${i}`, { contextPct: i });
  store.handle({ session_id: 'x0', hook_event_name: 'SessionStart', cwd: 'C:\\a' });
  store.handle({ session_id: 'x19', hook_event_name: 'SessionStart', cwd: 'C:\\b' });
  const byId = (id) => store.getState().sessions.find((s) => s.id === id);
  assert.equal(byId('x0').contextPct, null, 'the oldest extras were pushed out');
  assert.equal(byId('x19').contextPct, 19);
});

// ---------- daily summary feed ----------

test('status events: every change reports from / to / agent, a prompt reports once per prompt', () => {
  const { store, clock, ev } = setup();
  const statuses = [];
  const prompts = [];
  store.on('status', (e) => statuses.push(`${e.agent}:${e.from}>${e.to}@${e.at}`));
  store.on('prompt', (e) => prompts.push(`${e.agent}:${e.id}@${e.at}`));
  ev('SessionStart', { source: 'startup' });
  ev('UserPromptSubmit', { prompt: 'go' });
  ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.js' }, tool_use_id: 't1' });
  const req = store.addPending({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' } });
  clock.advance(1);
  store.resolvePending(req.id);
  ev('Stop', { last_assistant_message: 'ok' });
  ev('UserPromptSubmit', { prompt: 'again' });
  ev('UserPromptSubmit', { prompt: 'and again' }); // still working: no status change, still a prompt
  ev('SessionEnd', {});
  assert.deepEqual(statuses, [
    'claude:idle>working@1002',
    'claude:working>waiting@1003',
    'claude:waiting>working@1004',
    'claude:working>done@1005',
    'claude:done>working@1006',
    'claude:working>ended@1008'
  ]);
  assert.deepEqual(prompts, ['claude:s1@1002', 'claude:s1@1006', 'claude:s1@1007']);
});

test('status events carry the Codex agent and report sessions removed as stale', () => {
  const { store, clock } = setup();
  const statuses = [];
  store.on('status', (e) => statuses.push(`${e.id}:${e.agent}:${e.from}>${e.to}`));
  store.handle({ session_id: 'c1', agent: 'codex', hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  store.handle({ session_id: 'c1', agent: 'codex', hook_event_name: 'Stop', last_assistant_message: 'y' });
  clock.advance(STALE_MS + 1);
  store.clearStale();
  assert.deepEqual(statuses, ['c1:codex:idle>working', 'c1:codex:working>done', 'c1:codex:done>ended']);
});

// strip: the 'message' signal for agent notifications that are neither prompts
test('strip: a Notification that is not a permission or idle prompt emits a clipped message signal', () => {
  const { ev, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('Notification', { notification_type: 'elicitation_dialog', message: 'x'.repeat(260) });
  const msgs = signals.filter((s) => s.type === 'message');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].sessionId, 's1');
  assert.equal(msgs[0].project, 'alpha');
  assert.equal(msgs[0].agent, 'claude');
  assert.equal(msgs[0].text.length, 200);
  assert.ok(msgs[0].text.endsWith('…'));
  // Without a message the text is empty, never undefined.
  ev('Notification', { notification_type: 'auth_required' });
  assert.equal(signals.filter((s) => s.type === 'message').at(-1).text, '');
});

test('strip: permission_prompt and idle_prompt notifications never emit a message signal', () => {
  const { ev, signals, session } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('Notification', { notification_type: 'permission_prompt', message: 'needs ok' });
  assert.equal(session().status, 'waiting');
  ev('Stop', { last_assistant_message: 'done' });
  ev('Notification', { notification_type: 'idle_prompt', message: 'sits at the prompt' });
  assert.deepEqual(signals.filter((s) => s.type === 'message'), []);
});

test('strip: a subagent Notification follows the same rule', () => {
  const { ev, signals } = setup();
  ev('UserPromptSubmit', { prompt: 'p' });
  ev('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
  ev('Notification', { agent_id: 'a1', notification_type: 'permission_prompt', message: 'ok?' });
  ev('Notification', { agent_id: 'a1', notification_type: 'idle_prompt', message: 'idle' });
  assert.deepEqual(signals.filter((s) => s.type === 'message'), []);
  ev('Notification', { agent_id: 'a1', notification_type: 'auth_required', message: 'log in again' });
  const msgs = signals.filter((s) => s.type === 'message');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, 'log in again');
  assert.equal(msgs[0].sessionId, 's1');
});
