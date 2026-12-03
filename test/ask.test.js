'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createAsk, buildPrompt, parseOutput, modelArgs } = require('../src/main/ask');
const config = require('../src/main/config');

function fakeChild(stdout, { delay = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
  setTimeout(() => {
    if (child.killed) return;
    if (stdout != null) child.stdout.emit('data', Buffer.from(stdout));
    child.emit('close', 0);
  }, delay);
  return child;
}

const fakeFs = {
  constants: { X_OK: 1 },
  accessSync: (p) => { if (p !== '/bin/claude') throw new Error('no'); },
  mkdtempSync: (prefix) => prefix + 'X'
};

test('buildPrompt: language, the screenshot instruction and a default window question', () => {
  const tr = buildPrompt('', { lang: 'tr', image: '/tmp/a/pencere.png' });
  assert.match(tr, /Türkçe/);
  assert.match(tr, /\/tmp\/a\/pencere\.png/);
  assert.match(tr, /Bu pencerede ne görüyorsun/);
  const en = buildPrompt('What is 2+2?', { lang: 'en' });
  assert.match(en, /Question: What is 2\+2\?/);
  assert.doesNotMatch(en, /screenshot/);
});

test('parseOutput reads the result, errors and junk', () => {
  assert.deepEqual(parseOutput(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: ' 4 ' })), { ok: true, text: '4' });
  assert.equal(parseOutput(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true })).error, 'claude-error');
  assert.equal(parseOutput('').error, 'empty');
  assert.equal(parseOutput('not json').error, 'bad-output');
  const lines = 'noise\n' + JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' });
  assert.deepEqual(parseOutput(lines), { ok: true, text: 'ok' });
});

test('ask runs claude -p with hooks disabled, keeps history and refuses a second question while busy', async () => {
  const calls = [];
  const ask = createAsk({
    fs: fakeFs,
    env: { PATH: '/bin', HOME: '/home/x' },
    tmpRoot: '/tmp',
    spawn: (bin, args, opts) => { calls.push({ bin, args, opts }); return fakeChild(JSON.stringify({ type: 'result', subtype: 'success', result: 'Merhaba' }), { delay: 10 }); }
  });
  const p = ask.ask('selam', { lang: 'tr' });
  assert.equal(ask.state().busy.question, 'selam');
  assert.deepEqual(await ask.ask('ikinci'), { ok: false, error: 'busy' });
  assert.deepEqual(await p, { ok: true, text: 'Merhaba' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, '/bin/claude');
  const a = calls[0].args;
  assert.equal(a[0], '-p');
  assert.equal(a[a.indexOf('--settings') + 1], '{"disableAllHooks":true}');
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'Read');
  const st = ask.state();
  assert.equal(st.busy, null);
  assert.equal(st.history[0].answer, 'Merhaba');
  ask.clear();
  assert.equal(ask.state().history.length, 0);
});

test('ask with a screenshot runs in the screenshot folder; no CLI is a clear error', async () => {
  let cwd = null;
  const ask = createAsk({
    fs: fakeFs,
    env: { PATH: '/bin' },
    spawn: (bin, args, opts) => { cwd = opts.cwd; return fakeChild(JSON.stringify({ result: 'A terminal.' })); }
  });
  const res = await ask.ask('', { image: '/tmp/vortex2-ask-1/pencere.png' });
  assert.equal(res.ok, true);
  assert.equal(cwd, '/tmp/vortex2-ask-1');
  assert.equal(ask.state().history[0].hasImage, true);

  const none = createAsk({ fs: { ...fakeFs, accessSync: () => { throw new Error('no'); } }, env: { PATH: '/nope', HOME: '/h' } });
  assert.deepEqual(await none.ask('x'), { ok: false, error: 'no-claude' });
  assert.equal(none.state().history[0].error, 'no-claude');
});

test('ask model: a known alias adds --model, default or junk adds nothing, history keeps it', async () => {
  assert.deepEqual(modelArgs('sonnet'), ['--model', 'sonnet']);
  assert.deepEqual(modelArgs('fable'), ['--model', 'fable']);
  assert.deepEqual(modelArgs('default'), []);
  assert.deepEqual(modelArgs('sonnet --dangerously'), []);
  assert.deepEqual(modelArgs(undefined), []);
  assert.equal(config.isAskModel('haiku'), true);
  assert.equal(config.isAskModel('gpt'), false);
  const calls = [];
  const a = createAsk({
    env: { PATH: '/fake' },
    fs: { accessSync: () => {}, constants: { X_OK: 1 }, mkdtempSync: () => '/tmp/x' },
    spawn: (bin, args) => { calls.push(args); return fakeChild(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' })); }
  });
  await a.ask('hi', { model: 'sonnet' });
  await a.ask('hi again', { model: 'default' });
  const i = calls[0].indexOf('--model');
  assert.equal(calls[0][i + 1], 'sonnet');
  assert.equal(calls[1].includes('--model'), false);
  const h = a.state().history;
  assert.equal(h[1].model, 'sonnet');
  assert.equal(h[0].model, null);
});

test('Lumo poke rhythm: wink, then hearts, then dizzy', () => {
  global.window = {};
  global.document = { createElementNS: () => ({}) };
  delete require.cache[require.resolve('../src/renderer/lumo.js')];
  require('../src/renderer/lumo.js');
  const { pokeReaction } = global.window.Lumo;
  assert.equal(pokeReaction([1000], 1000).expr, 'wink');
  assert.equal(pokeReaction([0, 500, 1000], 1000).expr, 'love');
  assert.equal(pokeReaction([0, 500, 1000, 1500, 2000, 2500], 2500).expr, 'dizzy');
  assert.equal(pokeReaction([0, 100, 200], 9000).expr, 'wink');
  delete global.window;
  delete global.document;
});
