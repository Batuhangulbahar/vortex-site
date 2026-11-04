'use strict';

// Turns a Codex hook payload into the event shape the session store already understands (Claude
// Code's). Codex uses the same field names for almost everything; what differs is mapped here.
// Pure and Electron-free.

const DROPPED = ['permission_mode', 'turn_id', 'transcript_path'];
// Codex's shell tools, whatever the CLI version calls them, read as a Bash run.
const SHELL_TOOLS = new Set(['shell', 'local_shell', 'exec_command', 'unified_exec', 'container.exec']);
const PATCH_FILE = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$/m;

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function commandText(command) {
  if (typeof command === 'string') return command;
  if (Array.isArray(command)) return command.map((part) => String(part)).join(' ');
  return '';
}

// The patch text of an apply_patch call, wherever this Codex version put it.
function patchText(input) {
  if (typeof input === 'string') return input;
  if (!isObj(input)) return '';
  for (const key of ['input', 'patch']) {
    if (typeof input[key] === 'string' && input[key]) return input[key];
  }
  // argv form (['apply_patch', '<patch>']): the patch is the argument that holds it.
  const parts = Array.isArray(input.command) ? input.command.map(String) : [commandText(input.command)];
  const hit = parts.find((p) => p.includes('*** Begin Patch'));
  if (!hit) return '';
  return hit.slice(hit.indexOf('*** Begin Patch'));
}

function patchTarget(patch) {
  const m = PATCH_FILE.exec(patch || '');
  return m ? m[1] : '';
}

function mapTool(event) {
  const tool = typeof event.tool_name === 'string' ? event.tool_name : '';
  if (!tool) return;
  if (tool === 'apply_patch') {
    const patch = patchText(event.tool_input);
    event.tool_name = 'Edit';
    // file_path names the edit on the card; patch is what a permission card shows in full.
    event.tool_input = { file_path: patchTarget(patch), patch };
    return;
  }
  if (SHELL_TOOLS.has(tool)) {
    const input = isObj(event.tool_input) ? event.tool_input : {};
    event.tool_name = 'Bash';
    event.tool_input = { ...input, command: commandText(input.command) };
  }
}

function normalizeCodexEvent(body) {
  const event = isObj(body) ? { ...body } : {};
  for (const key of DROPPED) delete event[key];
  event.agent = 'codex';
  if (event.hook_event_name === 'Interrupt') {
    // The user stopped the turn: the session goes back to idle, it did not finish.
    event.hook_event_name = 'Stop';
    event.last_assistant_message = null;
    event.interrupted = true;
  }
  mapTool(event);
  return event;
}

module.exports = { normalizeCodexEvent, patchTarget, patchText };
