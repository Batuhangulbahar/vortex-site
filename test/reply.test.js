'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const installer = require('../src/main/hook-installer');
const { createHookServer, REPLY_PATH } = require('../src/main/hook-server');

const TOKEN = 'tok_reply_1234567890';

test('install adds one asyncRewake reply hook under Stop; status and uninstall see it', { skip: !installer.REPLY_SUPPORTED }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex2-reply-'));
  const file = path.join(dir, 'settings.json');
  try {
    installer.install({ settingsPath: file, port: 47941, token: TOKEN });
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const replies = data.hooks.Stop.flatMap((g) => g.hooks).filter(installer.isReplyHook);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].asyncRewake, true);
    assert.equal(replies[0].command, installer.replyCommand(47941, TOKEN));
    assert.match(replies[0].command, /vortex2-hook\/reply/);
    assert.equal(installer.status({ settingsPath: file, port: 47941, token: TOKEN }).upToDate, true);
    assert.equal(installer.status({ settingsPath: file, port: 47942, token: TOKEN }).upToDate, false);
    installer.install({ settingsPath: file, port: 47941, token: TOKEN });
    const again = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(again.hooks.Stop.flatMap((g) => g.hooks).filter(installer.isReplyHook).length, 1);
    installer.uninstall({ settingsPath: file });
    const gone = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(gone.hooks, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function post(port, p, body, token = TOKEN) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, agent: false,
      headers: { 'Content-Type': 'application/json', 'X-Vortex-Token': token } }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: out }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

test('reply: the waiting hook gets the island text; a terminal prompt releases it empty', async () => {
  const store = { handle() {}, resolvePending() {}, getState: () => ({}) };
  let changes = 0;
  const srv = createHookServer({ store, getConfig: () => ({ token: TOKEN }), onReplyChange: () => { changes += 1; } });
  const port = await srv.start(0);
  try {
    assert.equal((await post(port, REPLY_PATH, { session_id: 's1' }, 'bad')).status, 401);
    const waiting = post(port, REPLY_PATH, { session_id: 's1', hook_event_name: 'Stop' });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(srv.waitingReplies(), ['s1']);
    assert.equal(srv.reply('nope', 'x'), false);
    assert.equal(srv.reply('s1', '  devam et  '), true);
    assert.deepEqual(await waiting, { status: 200, body: 'devam et' });
    assert.deepEqual(srv.waitingReplies(), []);

    const second = post(port, REPLY_PATH, { session_id: 's2' });
    await new Promise((r) => setTimeout(r, 50));
    await post(port, '/vortex2-hook', { session_id: 's2', hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
    assert.deepEqual(await second, { status: 200, body: '' });
    assert.ok(changes >= 4);
  } finally {
    await srv.stop();
  }
});
