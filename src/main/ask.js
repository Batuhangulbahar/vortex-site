'use strict';

// ask (Vortex2): a quick question to Claude Code from the island, optionally about a screenshot
// (Lumo dropped on a window). Runs the user's own `claude` CLI in print mode:
//   claude -p <prompt> --output-format json --settings {"disableAllHooks":true} --allowedTools Read
// disableAllHooks keeps this call out of Vortex/Vortex2 and other hooks (no island echo, no Beyin
// memory work). The working folder is a private temp folder that holds only the screenshot.
// Electron-free: spawn and fs are injected so tests never start the real CLI.

const nodeFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn: nodeSpawn } = require('node:child_process');

const TIMEOUT_MS = 180000;
const MAX_PROMPT = 4000;
const MAX_ANSWER = 20000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_HISTORY = 20;
// The claude CLI's model aliases the Ask tab offers ('default' or anything else: no --model).
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];

function modelArgs(model) {
  return MODELS.includes(model) ? ['--model', model] : [];
}

// Where the CLI may live when the island was started from the desktop (PATH can be short there).
function candidates(env = process.env) {
  const home = env.HOME || os.homedir();
  const list = [];
  for (const dir of String(env.PATH || '').split(path.delimiter)) if (dir) list.push(path.join(dir, 'claude'));
  list.push(path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/usr/bin/claude', '/usr/local/bin/claude');
  return list;
}

function findClaude({ env = process.env, fs = nodeFs } = {}) {
  for (const p of candidates(env)) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* next */
    }
  }
  return null;
}

// The prompt the CLI receives. lang: 'tr' | 'en'. image: absolute path or null.
function buildPrompt(question, { lang = 'en', image = null, point = null } = {}) {
  const q = String(question || '').trim().slice(0, MAX_PROMPT);
  const parts = [];
  parts.push(lang === 'tr'
    ? 'Masaüstü adasından kısa bir soru geliyor. Kısa ve net cevap ver (en çok birkaç paragraf), Türkçe yaz. Dosya değiştirme, komut çalıştırma.'
    : 'A quick question from a desktop island. Answer briefly and clearly (a few paragraphs at most). Do not change files or run commands.');
  if (image) {
    parts.push(lang === 'tr'
      ? `Kullanıcı bir pencerenin ekran görüntüsünü ekledi: ${image} — önce Read aracıyla bu görüntüyü aç, soruyu ona göre cevapla.`
      : `The user attached a screenshot of a window: ${image} — open it first with the Read tool and answer about it.`);
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      parts.push(lang === 'tr'
        ? `Görüntü tüm ekranı gösteriyor (${point.width}×${point.height} piksel). Kullanıcı Lumo'yu (${point.x}, ${point.y}) noktasına bıraktı: o noktadaki pencereye odaklan, ekranın kalanını yalnız gerekirse an.`
        : `The image shows the whole screen (${point.width}×${point.height} px). The user dropped Lumo at (${point.x}, ${point.y}): focus on the window under that point and mention the rest only if needed.`);
    }
  }
  parts.push((lang === 'tr' ? 'Soru: ' : 'Question: ') + (q || (lang === 'tr' ? 'Bu pencerede ne görüyorsun? Kısaca açıkla.' : 'What do you see in this window? Explain briefly.')));
  return parts.join('\n\n');
}

// Reads the JSON the CLI prints with --output-format json. Returns { ok, text } or { ok:false, error }.
function parseOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { ok: false, error: 'empty' };
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // Some versions print one JSON object per line; take the last result line.
    const lines = raw.split('\n').reverse();
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj && obj.type === 'result') { data = obj; break; }
      } catch { /* next */ }
    }
  }
  if (!data || typeof data !== 'object') return { ok: false, error: 'bad-output' };
  if (data.is_error || data.subtype && data.subtype !== 'success') {
    return { ok: false, error: 'claude-error', text: typeof data.result === 'string' ? data.result.slice(0, 500) : '' };
  }
  if (typeof data.result !== 'string' || !data.result.trim()) return { ok: false, error: 'empty' };
  return { ok: true, text: data.result.trim().slice(0, MAX_ANSWER) };
}

function createAsk({ spawn = nodeSpawn, fs = nodeFs, env = process.env, tmpRoot = os.tmpdir(), now = Date.now, onChange = () => {} } = {}) {
  let busy = null; // { id, question, image, startedAt, child }
  const history = []; // newest first: { id, question, answer, error, image, at }
  let seq = 0;

  function state() {
    return {
      busy: busy ? { id: busy.id, question: busy.question, hasImage: Boolean(busy.image), startedAt: busy.startedAt, model: busy.model || null } : null,
      history: history.map((h) => ({ id: h.id, question: h.question, answer: h.answer, error: h.error, hasImage: Boolean(h.image), at: h.at, model: h.model || null }))
    };
  }

  function finish(entry) {
    history.unshift(entry);
    while (history.length > MAX_HISTORY) history.pop();
    busy = null;
    onChange();
  }

  // A private folder for one screenshot; the caller writes the PNG there.
  function makeShotDir() {
    return fs.mkdtempSync(path.join(tmpRoot, 'vortex2-ask-'));
  }

  function ask(question, { lang = 'en', image = null, point = null, model = 'default' } = {}) {
    const used = MODELS.includes(model) ? model : null;
    if (busy) return Promise.resolve({ ok: false, error: 'busy' });
    const bin = findClaude({ env, fs });
    const id = `a${now()}-${++seq}`;
    const q = String(question || '').trim().slice(0, MAX_PROMPT);
    if (!bin) {
      finish({ id, question: q, answer: '', error: 'no-claude', image, at: now(), model: used });
      return Promise.resolve({ ok: false, error: 'no-claude' });
    }
    const cwd = image ? path.dirname(image) : makeShotDir();
    const args = [
      '-p', buildPrompt(q, { lang, image, point }),
      '--output-format', 'json',
      '--settings', JSON.stringify({ disableAllHooks: true }),
      '--allowedTools', 'Read',
      '--max-turns', '4',
      ...modelArgs(model)
    ];
    return new Promise((resolve) => {
      let out = '';
      let done = false;
      let child;
      const end = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        finish({ id, question: q, answer: result.ok ? result.text : '', error: result.ok ? null : result.error, image, at: now(), model: used });
        resolve(result);
      };
      try {
        child = spawn(bin, args, { cwd, env: Object.assign({}, env, { CLAUDE_CODE_ENTRYPOINT: 'vortex2-ask' }), stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        end({ ok: false, error: 'spawn' });
        return;
      }
      busy = { id, question: q, image, startedAt: now(), child, model: used };
      onChange();
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* gone */ }
        end({ ok: false, error: 'timeout' });
      }, TIMEOUT_MS);
      child.stdout.on('data', (chunk) => {
        if (out.length < MAX_OUTPUT_BYTES) out += chunk.toString('utf8');
      });
      child.stderr.on('data', () => {});
      child.on('error', () => end({ ok: false, error: 'spawn' }));
      child.on('close', () => end(parseOutput(out)));
    });
  }

  function cancel() {
    if (!busy) return false;
    try { busy.child.kill('SIGTERM'); } catch { /* gone */ }
    return true;
  }

  function clear() {
    history.length = 0;
    onChange();
  }

  return { ask, cancel, clear, state, makeShotDir };
}

module.exports = { createAsk, buildPrompt, parseOutput, findClaude, modelArgs, MODELS, MAX_PROMPT };
