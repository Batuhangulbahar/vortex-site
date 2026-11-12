'use strict';

// Session state store fed by raw Claude Code hook bodies (and Codex ones, normalized by
// codex-events.js and tagged agent:'codex'). Electron-free.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const MAX_SESSIONS = 8;
const MAX_RECENT = 8;
const STALE_MS = 30 * 60 * 1000;
const PROMPT_MAX = 300;
const MESSAGE_MAX = 600;
const MESSAGE_SIGNAL_MAX = 200; // strip: the text carried by a 'message' signal
const ERROR_MAX = 400;
const COMMAND_MAX = 80;
// Permission cards show the full input (the card scrolls); anything longer locks Allow.
const INPUT_MAX = 8000;
const DEFAULT_WAIT_MS = 120 * 1000;
// Working/waiting sessions with nothing pending and no event for this long are demoted to idle:
// Claude Code fires no Stop after an interrupt (Esc) or a permission rejected in the terminal.
const STUCK_MS = 10 * 60 * 1000;
// limits: status-line extras (context %, cost, duration) per Claude session.
const MAX_EXTRAS = 16;
const EXTRAS_STALE_MS = 30 * 60 * 1000;

function str(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function clip(value, max) {
  const text = str(value).trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + '…';
}

function basename(p) {
  const text = str(p).replace(/[\\/]+$/, '');
  if (!text) return '';
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1];
}

function firstLine(text) {
  return str(text).trim().split(/\r?\n/)[0];
}

function urlHost(url) {
  try {
    return new URL(str(url)).host || str(url);
  } catch {
    return str(url);
  }
}

function input(event) {
  const value = event && event.tool_input;
  return value && typeof value === 'object' ? value : {};
}

// Maps a tool call to a language-neutral activity; the renderer translates `kind`.
function toActivity(toolName, toolInput, at) {
  const tool = str(toolName);
  const inp = toolInput && typeof toolInput === 'object' ? toolInput : {};
  let kind = 'tool';
  let target = tool;
  switch (tool) {
    case 'Read':
      kind = 'read';
      target = basename(inp.file_path || inp.path);
      break;
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      kind = 'edit';
      target = basename(inp.file_path || inp.notebook_path || inp.path);
      break;
    case 'Write':
      kind = 'write';
      target = basename(inp.file_path || inp.path);
      break;
    case 'Bash':
    case 'PowerShell':
      kind = 'run';
      target = clip(firstLine(inp.command), COMMAND_MAX);
      break;
    case 'Grep':
    case 'Glob':
      kind = 'search';
      target = clip(inp.pattern, COMMAND_MAX);
      break;
    case 'WebFetch':
      kind = 'web';
      target = urlHost(inp.url);
      break;
    case 'WebSearch':
      kind = 'web';
      target = clip(inp.query, COMMAND_MAX);
      break;
    case 'Task':
    case 'Agent':
      kind = 'agent';
      target = clip(inp.description, COMMAND_MAX);
      break;
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
      if (mcp) target = `${mcp[1]}: ${mcp[2]}`;
    }
  }
  return { kind, tool: tool || null, target: target || null, at };
}

// Controls, bidi formatting and zero-width characters can make displayed text differ from what
// runs, so they are shown as visible escapes. Tab and newline are kept.
const HIDDEN_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;
const BIDI_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

function escapeHidden(text) {
  return text.replace(HIDDEN_CHARS, (c) => '\\u{' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '}');
}

// The field that says what a known tool will do; other tools show their whole input as JSON.
const INPUT_FIELDS = {
  Bash: ['command'],
  PowerShell: ['command'],
  Read: ['file_path', 'path'],
  Write: ['file_path', 'path'],
  // A Codex apply_patch arrives as an Edit carrying the whole patch, which is what gets approved.
  Edit: ['patch', 'file_path', 'path'],
  MultiEdit: ['file_path', 'path'],
  NotebookEdit: ['notebook_path', 'file_path'],
  WebFetch: ['url'],
  WebSearch: ['query'],
  Grep: ['pattern'],
  Glob: ['pattern']
};

function rawInputText(toolInput, toolName) {
  const inp = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const fields = INPUT_FIELDS[str(toolName)];
  if (fields) {
    for (const key of fields) {
      if (typeof inp[key] === 'string' && inp[key].trim()) return inp[key];
    }
  }
  if (!Object.keys(inp).length) return '';
  try {
    return JSON.stringify(inp, null, 2);
  } catch {
    return '';
  }
}

// Summary of tool input for permission cards. `truncated` / `suspicious` mean the card cannot show
// exactly what Allow would approve, so the island must not offer Allow.
function describeInput(toolInput, toolName) {
  const raw = str(rawInputText(toolInput, toolName)).replace(/\r\n/g, '\n').trim();
  const suspicious = BIDI_CHARS.test(raw);
  const text = escapeHidden(raw);
  const truncated = text.length > INPUT_MAX;
  return { text: truncated ? text.slice(0, INPUT_MAX - 1) + '…' : text, truncated, suspicious };
}

function summarizeInput(toolInput, toolName) {
  return describeInput(toolInput, toolName).text;
}

function errorText(event) {
  const main = str(event.error).trim();
  const details = str(event.error_details).trim();
  if (main && details && details !== main) return clip(`${main}: ${details}`, ERROR_MAX);
  return clip(main || details, ERROR_MAX) || null;
}

const STATUS_ORDER = { waiting: 0, working: 1 };
const AGENTS = ['claude', 'codex'];

function agentOf(value) {
  return AGENTS.includes(value) ? value : 'claude';
}

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// What the UI shows of the extras, rounded to whole percent, cents and whole seconds.
function extrasKey(x) {
  if (!x) return 'none';
  const r = (v, f) => (v == null ? '-' : Math.round(v * f));
  return [r(x.contextPct, 1), r(x.costUsd, 100), r(x.durationMs, 0.001)].join('|');
}

function copySession(s, extras) {
  const x = extras || null;
  return {
    id: s.id,
    agent: s.agent,
    project: s.project,
    cwd: s.cwd,
    status: s.status,
    prompt: s.prompt,
    activity: s.activity ? { ...s.activity } : null,
    recent: s.recent.map((a) => ({ ...a })),
    lastMessage: s.lastMessage,
    error: s.error,
    startedAt: s.startedAt,
    updatedAt: s.updatedAt,
    toolCount: s.toolCount,
    subagents: s.subagents,
    model: s.model,
    contextPct: x ? x.contextPct : null,
    costUsd: x ? x.costUsd : null,
    durationMs: x ? x.durationMs : null
  };
}

function loadHistory(file, max) {
  if (!file) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data)) return [];
    // Entries written before Codex support carry no agent: they were all Claude Code's.
    return data.filter((e) => e && typeof e === 'object').slice(0, max).map((e) => ({ ...e, agent: agentOf(e.agent) }));
  } catch {
    return [];
  }
}

function createSessionStore({ now = Date.now, historyFile = null, maxHistory = 50 } = {}) {
  const emitter = new EventEmitter();
  const sessions = new Map();
  const pending = new Map();
  const extras = new Map(); // limits: session id -> {contextPct, costUsd, durationMs, at}
  const history = loadHistory(historyFile, maxHistory);
  let historyError = null;

  function saveHistory() {
    if (!historyFile) return;
    try {
      fs.mkdirSync(path.dirname(historyFile), { recursive: true });
      const tmp = historyFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(history, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, historyFile);
      historyError = null;
    } catch (err) {
      historyError = err;
    }
  }

  function signal(type, s) {
    const tool = (s.activity && s.activity.tool) || null;
    emitter.emit('signal', { type, sessionId: s.id, project: s.project, tool, agent: s.agent });
  }

  // strip: an agent Notification that is neither the permission prompt (its own signal) nor the
  // idle prompt (sent about a minute after every finished turn; the final message is already the
  // Stop -> done signal) is a message for the user: elicitation, auth, custom hooks. The renderer
  // colours the closed pill's strip blue with it; no Windows toast, no status change.
  function messageSignal(s, event) {
    const kind = event.notification_type;
    if (kind === 'permission_prompt' || kind === 'idle_prompt') return;
    emitter.emit('signal', { type: 'message', sessionId: s.id, project: s.project, agent: s.agent, text: clip(event.message, MESSAGE_SIGNAL_MAX) });
  }

  function changed() {
    emitter.emit('change', getState());
  }

  // Every status change, for the daily summary's active time: {id, agent, from, to, at}. A session
  // that leaves the store reports to:'ended'.
  function statusEvent(s, from, to) {
    if (from === to) return;
    emitter.emit('status', { id: s.id, agent: s.agent, from, to, at: now() });
  }

  // Signals fire only on transitions INTO a state.
  function setStatus(s, status) {
    const prev = s.status;
    s.status = status;
    if (prev === status) return;
    statusEvent(s, prev, status);
    if (status === 'done') signal('done', s);
    else if (status === 'error') signal('error', s);
    else if (status === 'waiting') signal('permission', s);
  }

  function evict(keepId) {
    if (sessions.size <= MAX_SESSIONS) return;
    const others = [...sessions.values()].filter((s) => s.id !== keepId);
    const byAge = (a, b) => a.updatedAt - b.updatedAt;
    const pick = others.filter((s) => s.status === 'idle').sort(byAge)[0] ||
      others.filter((s) => s.status === 'done' || s.status === 'error').sort(byAge)[0] ||
      others.sort(byAge)[0];
    if (!pick) return;
    sessions.delete(pick.id);
    statusEvent(pick, pick.status, 'ended');
    for (const [pid, p] of pending) if (p.sessionId === pick.id) pending.delete(pid);
  }

  function ensure(event, t) {
    const id = str(event.session_id);
    let s = sessions.get(id);
    if (!s) {
      s = {
        id,
        agent: agentOf(event.agent),
        project: '',
        cwd: '',
        status: 'idle',
        prompt: null,
        activity: null,
        recent: [],
        lastMessage: null,
        error: null,
        startedAt: t,
        updatedAt: t,
        toolCount: 0,
        subagents: 0,
        model: null,
        promptAt: null,
        recorded: false
      };
      sessions.set(id, s);
      evict(id);
    }
    if (event.cwd) {
      s.cwd = str(event.cwd);
      s.project = basename(s.cwd);
    }
    if (!s.project) s.project = id.slice(0, 8);
    s.updatedAt = t;
    return s;
  }

  function pushRecent(s, activity) {
    s.recent.unshift(activity);
    if (s.recent.length > MAX_RECENT) s.recent.length = MAX_RECENT;
  }

  // One history entry per prompt: a repeated Stop for the same prompt replaces it.
  function record(s, status, t) {
    const startedAt = s.promptAt || s.startedAt;
    const entry = {
      id: `${s.id}:${startedAt}`,
      sessionId: s.id,
      agent: s.agent,
      project: s.project,
      prompt: s.prompt,
      status,
      lastMessage: s.lastMessage,
      startedAt,
      endedAt: t,
      toolCount: s.toolCount
    };
    const existing = history.findIndex((e) => e.id === entry.id);
    if (existing !== -1) history.splice(existing, 1);
    history.unshift(entry);
    if (history.length > maxHistory) history.length = maxHistory;
    s.recorded = true;
    saveHistory();
  }

  // PermissionRequest repeats the PreToolUse of the same tool_use_id: move it, don't duplicate.
  function onToolStart(s, event, t) {
    const activity = toActivity(event.tool_name, input(event), t);
    if (event.tool_use_id) activity.toolUseId = str(event.tool_use_id);
    s.activity = activity;
    if (activity.toolUseId) {
      const index = s.recent.findIndex((a) => a.toolUseId === activity.toolUseId);
      if (index !== -1) s.recent.splice(index, 1);
    }
    pushRecent(s, { ...activity });
  }

  function onToolFailure(s, event, t) {
    const id = event.tool_use_id ? str(event.tool_use_id) : null;
    const hit = id ? s.recent.find((a) => a.toolUseId === id) : null;
    if (hit) {
      hit.failed = true;
    } else {
      pushRecent(s, { ...toActivity(event.tool_name, input(event), t), failed: true });
    }
    if (s.activity && id && s.activity.toolUseId === id) s.activity.failed = true;
  }

  // Subagent events only touch activity and the subagent counter (plus permission waits).
  function handleSubagent(s, name, event, t) {
    switch (name) {
      case 'SubagentStart':
        s.subagents += 1;
        break;
      case 'SubagentStop':
        s.subagents = Math.max(0, s.subagents - 1);
        break;
      case 'PreToolUse':
      case 'PermissionRequest':
        onToolStart(s, event, t);
        if (name === 'PermissionRequest') setStatus(s, 'waiting');
        break;
      case 'PostToolUseFailure':
        onToolFailure(s, event, t);
        break;
      case 'Notification':
        if (event.notification_type === 'permission_prompt') setStatus(s, 'waiting');
        messageSignal(s, event); // strip: subagent notifications follow the same rule
        break;
      default:
        break;
    }
  }

  function setLastMessage(s, event) {
    if (event.last_assistant_message === undefined) return;
    s.lastMessage = clip(event.last_assistant_message, MESSAGE_MAX) || null;
  }

  function handleMain(s, name, event, t) {
    switch (name) {
      case 'SessionStart':
        if (event.model) s.model = str(event.model);
        // A compact restart happens mid-turn; keep the current status then.
        if (event.source !== 'compact') setStatus(s, 'idle');
        break;
      case 'UserPromptSubmit': {
        const before = s.status;
        const wasWorking = before === 'working';
        s.prompt = clip(event.prompt !== undefined ? event.prompt : event.prompt_text, PROMPT_MAX);
        s.promptAt = t;
        s.recorded = false;
        s.activity = { kind: 'think', tool: null, target: null, at: t };
        s.error = null;
        s.toolCount = 0;
        s.status = 'working';
        if (!wasWorking) {
          statusEvent(s, before, 'working');
          signal('working', s);
        }
        // The daily summary counts the sessions that got a prompt today.
        emitter.emit('prompt', { id: s.id, agent: s.agent, at: t });
        break;
      }
      case 'PreToolUse':
        setStatus(s, 'working');
        onToolStart(s, event, t);
        break;
      case 'PostToolUse':
        setStatus(s, 'working');
        s.toolCount += 1;
        break;
      case 'PostToolUseFailure':
        onToolFailure(s, event, t);
        break;
      case 'PermissionRequest':
        onToolStart(s, event, t);
        setStatus(s, 'waiting');
        break;
      case 'Notification':
        if (event.notification_type === 'permission_prompt') setStatus(s, 'waiting');
        // Claude sits at its input prompt: a turn that ended without Stop (interrupt) is over.
        else if (event.notification_type === 'idle_prompt' && isStuck(s)) toIdle(s);
        messageSignal(s, event); // strip: every other notification type
        break;
      case 'Stop':
        if (event.stop_hook_active) return false;
        // Codex Interrupt (normalized to Stop): the turn was stopped, not finished.
        if (event.interrupted === true) {
          toIdle(s);
          break;
        }
        setLastMessage(s, event);
        s.activity = null;
        setStatus(s, 'done');
        record(s, 'done', t);
        break;
      case 'StopFailure':
        setLastMessage(s, event);
        s.error = errorText(event) || 'error';
        s.activity = null;
        setStatus(s, 'error');
        record(s, 'error', t);
        break;
      default:
        break;
    }
    return true;
  }

  function hasPendingFor(id) {
    for (const p of pending.values()) if (p.sessionId === id) return true;
    return false;
  }

  function isStuck(s) {
    return (s.status === 'working' || s.status === 'waiting') && !hasPendingFor(s.id);
  }

  function toIdle(s) {
    s.activity = null;
    setStatus(s, 'idle');
  }

  function endSession(id, t) {
    const s = sessions.get(id);
    if (!s) return false;
    if (s.prompt && !s.recorded) record(s, s.status === 'error' ? 'error' : 'done', t);
    sessions.delete(s.id);
    statusEvent(s, s.status, 'ended');
    extras.delete(s.id);
    for (const [pid, p] of pending) if (p.sessionId === s.id) pending.delete(pid);
    changed();
    return true;
  }

  // limits: context %, cost and duration from Claude Code's status line. Extras that arrive before
  // the session's first hook are kept and show once the session exists. Emits 'change' only when a
  // shown value changes (whole percent, cents, whole seconds), so the 3 s heartbeat stays quiet.
  function setExtras(sessionId, values) {
    const id = str(sessionId);
    if (!id || !values || typeof values !== 'object') return false;
    const t = now();
    const prev = extras.get(id) || null;
    const next = {
      contextPct: finiteOrNull(values.contextPct),
      costUsd: finiteOrNull(values.costUsd),
      durationMs: finiteOrNull(values.durationMs),
      at: t
    };
    extras.delete(id); // re-insert so the map stays ordered oldest first
    extras.set(id, next);
    while (extras.size > MAX_EXTRAS) extras.delete(extras.keys().next().value);
    const shown = extrasKey(prev) !== extrasKey(next);
    if (shown && sessions.has(id)) changed();
    return shown;
  }

  function pruneExtras(t) {
    for (const [id, x] of extras) if (t - x.at >= EXTRAS_STALE_MS) extras.delete(id);
  }

  function handle(event) {
    if (!event || typeof event !== 'object' || !event.session_id) return false;
    const name = str(event.hook_event_name);
    const t = now();
    if (name === 'SessionEnd') return endSession(str(event.session_id), t);

    const s = ensure(event, t);
    const subagentEvent = name === 'SubagentStart' || name === 'SubagentStop' || Boolean(event.agent_id);
    if (subagentEvent) handleSubagent(s, name, event, t);
    else handleMain(s, name, event, t);
    changed();
    return true;
  }

  function addPending(event, waitMs = DEFAULT_WAIT_MS) {
    const body = event && typeof event === 'object' ? event : {};
    const t = now();
    const s = ensure({ ...body, session_id: body.session_id || 'unknown' }, t);
    const inp = input(body);
    const activity = toActivity(body.tool_name, inp, t);
    const req = {
      id: crypto.randomBytes(8).toString('hex'),
      sessionId: s.id,
      agent: s.agent,
      project: s.project,
      tool: str(body.tool_name) || null,
      kind: activity.kind,
      target: activity.target,
      input: '',
      truncated: false,
      suspicious: false,
      createdAt: t,
      expiresAt: t + waitMs
    };
    const summary = describeInput(inp, body.tool_name);
    req.input = summary.text;
    req.truncated = summary.truncated;
    req.suspicious = summary.suspicious;
    pending.set(req.id, req);
    setStatus(s, 'waiting');
    changed();
    return { ...req };
  }

  // keepWaiting: the terminal prompt took over, so the session still waits on the user.
  // toStatus: where a waiting session goes once nothing is pending ('working' after an answer;
  // 'idle' when the hook client gave up, e.g. the user interrupted Claude Code).
  function resolvePending(id, { keepWaiting = false, toStatus = 'working' } = {}) {
    const req = pending.get(id);
    if (!req) return null;
    pending.delete(id);
    const s = sessions.get(req.sessionId);
    if (s && !keepWaiting && s.status === 'waiting' && !hasPendingFor(s.id)) {
      s.updatedAt = now();
      if (toStatus === 'idle') toIdle(s);
      else {
        s.status = 'working';
        statusEvent(s, 'waiting', 'working');
      }
    }
    changed();
    return { ...req };
  }

  // Removes quiet sessions after STALE_MS and demotes stuck working/waiting ones after STUCK_MS.
  function clearStale() {
    const t = now();
    let count = 0;
    pruneExtras(t);
    for (const s of [...sessions.values()]) {
      const quiet = s.status === 'done' || s.status === 'idle' || s.status === 'error';
      if (quiet && t - s.updatedAt >= STALE_MS) {
        sessions.delete(s.id);
        statusEvent(s, s.status, 'ended');
        extras.delete(s.id);
        count += 1;
      } else if (isStuck(s) && t - s.updatedAt >= STUCK_MS) {
        toIdle(s);
        count += 1;
      }
    }
    if (count) changed();
    return count;
  }

  function getState() {
    const list = [...sessions.values()].sort((a, b) => {
      const oa = STATUS_ORDER[a.status] ?? 2;
      const ob = STATUS_ORDER[b.status] ?? 2;
      if (oa !== ob) return oa - ob;
      return b.updatedAt - a.updatedAt;
    });
    return {
      sessions: list.map((s) => copySession(s, extras.get(s.id))),
      pending: [...pending.values()].sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ ...p })),
      history: history.map((e) => ({ ...e }))
    };
  }

  const store = {
    handle,
    getState,
    addPending,
    resolvePending,
    clearStale,
    setExtras,
    hasPending: (id) => pending.has(id),
    on(name, fn) {
      emitter.on(name, fn);
      return store;
    },
    off(name, fn) {
      emitter.off(name, fn);
      return store;
    },
    get historyError() {
      return historyError;
    }
  };
  return store;
}

module.exports = {
  createSessionStore,
  agentOf,
  AGENTS,
  toActivity,
  summarizeInput,
  describeInput,
  MAX_SESSIONS,
  STALE_MS,
  STUCK_MS,
  INPUT_MAX,
  MAX_EXTRAS,
  EXTRAS_STALE_MS
};
