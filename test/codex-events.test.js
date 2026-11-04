'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCodexEvent, patchTarget } = require('../src/main/codex-events');
const { createSessionStore } = require('../src/main/sessions');

const PATCH = [
  '*** Begin Patch',
  '*** Update File: src/main/window.js',
  '@@',
  '-const WIDTH = 760;',
  '+const WIDTH = 780;',
  '*** End Patch'
].join('\n');

function codexStore() {
  let t = 1000;
  const store = createSessionStore({ now: () => (t += 1) });
  const signals = [];
  store.on('signal', (s) => signals.push(s));
  const send = (name, extra = {}) => store.handle(normalizeCodexEvent({
    session_id: 'cx1', cwd: 'C:\\code\\beta', hook_event_name: name, turn_id: 'turn-1',
    transcript_path: 'C:\\t.jsonl', permission_mode: 'default', ...extra
  }));
  const session = () => store.getState().sessions.find((s) => s.id === 'cx1');
  return { store, send, session, signals };
}

test('tags the agent and drops Codex-only fields', () => {
  const e = normalizeCodexEvent({ session_id: 'a', hook_event_name: 'Stop', turn_id: 't', transcript_path: 'x', permission_mode: 'default' });
  assert.equal(e.agent, 'codex');
  assert.ok(!('turn_id' in e) && !('transcript_path' in e) && !('permission_mode' in e));
  // The input object is not changed.
  const body = { session_id: 'a', hook_event_name: 'Interrupt' };
  normalizeCodexEvent(body);
  assert.equal(body.hook_event_name, 'Interrupt');
  assert.equal(normalizeCodexEvent(null).agent, 'codex');
});

test('apply_patch maps to an edit with the patched file as target', () => {
  for (const tool_input of [{ input: PATCH }, { patch: PATCH }, { command: ['apply_patch', PATCH] }]) {
    const e = normalizeCodexEvent({ session_id: 'a', hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input });
    assert.equal(e.tool_name, 'Edit');
    assert.equal(e.tool_input.file_path, 'src/main/window.js');
    assert.equal(e.tool_input.patch, PATCH);
  }
  assert.equal(patchTarget('*** Begin Patch\n*** Add File: docs/new.md\n+hi'), 'docs/new.md');
  assert.equal(patchTarget('*** Begin Patch\n*** Delete File: old.txt\n'), 'old.txt');
  assert.equal(patchTarget('nothing here'), '');

  const { send, session } = codexStore();
  send('UserPromptSubmit', { prompt: 'Widen the window' });
  send('PreToolUse', { tool_name: 'apply_patch', tool_input: { input: PATCH }, tool_use_id: 'c1' });
  const s = session();
  assert.equal(s.activity.kind, 'edit');
  assert.equal(s.activity.target, 'window.js');
});

test('an apply_patch permission card shows the whole patch', () => {
  const { store } = codexStore();
  const body = normalizeCodexEvent({
    session_id: 'cx1', hook_event_name: 'PermissionRequest', tool_name: 'apply_patch', tool_input: { input: PATCH }
  });
  store.handle(body);
  const p = store.addPending(body, 1000);
  assert.equal(p.tool, 'Edit');
  assert.equal(p.input, PATCH);
  assert.equal(p.target, 'window.js');
});

test('shell tools read as a Bash run, argv arrays joined', () => {
  const e = normalizeCodexEvent({ session_id: 'a', hook_event_name: 'PreToolUse', tool_name: 'shell', tool_input: { command: ['npm', 'test'] } });
  assert.equal(e.tool_name, 'Bash');
  assert.equal(e.tool_input.command, 'npm test');
  const same = normalizeCodexEvent({ session_id: 'a', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.deepEqual(same.tool_input, { command: 'ls' });
});

test('Stop sets lastMessage; Interrupt makes the session idle, not done', () => {
  const { store, send, session, signals } = codexStore();
  send('SessionStart', { source: 'startup', model: 'gpt-6.1-sol' });
  assert.equal(session().agent, 'codex');
  assert.equal(session().model, 'gpt-6.1-sol');
  send('UserPromptSubmit', { prompt: 'Fix the login tests' });
  assert.equal(session().status, 'working');
  send('Stop', { last_assistant_message: 'Login tests fixed.\nAll 12 pass.' });
  assert.equal(session().status, 'done');
  assert.equal(session().lastMessage, 'Login tests fixed.\nAll 12 pass.');
  assert.equal(signals.at(-1).type, 'done');
  assert.equal(signals.at(-1).agent, 'codex');
  assert.equal(store.getState().history[0].agent, 'codex');

  send('UserPromptSubmit', { prompt: 'Now deploy' });
  send('Interrupt');
  assert.equal(session().status, 'idle');
  assert.equal(signals.filter((s) => s.type === 'done').length, 1);
  assert.equal(session().activity, null);
});

test('compact SessionStart keeps the running status; SessionEnd removes the session', () => {
  const { store, send, session } = codexStore();
  send('UserPromptSubmit', { prompt: 'p' });
  send('SessionStart', { source: 'compact' });
  assert.equal(session().status, 'working');
  send('SessionEnd', { reason: 'exit' });
  assert.equal(store.getState().sessions.length, 0);
});

test('Codex subagent events only move the subagent counter', () => {
  const { send, session } = codexStore();
  send('UserPromptSubmit', { prompt: 'p' });
  send('SubagentStart', { agent_id: 'sub1', agent_type: 'explorer' });
  assert.equal(session().subagents, 1);
  send('SubagentStop', { agent_id: 'sub1', agent_type: 'explorer' });
  assert.equal(session().subagents, 0);
  assert.equal(session().status, 'working');
});
