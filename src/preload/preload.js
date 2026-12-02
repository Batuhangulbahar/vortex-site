'use strict';
// Exposes the small, typed `window.vortex` bridge. No Node APIs leak into the page.
// Main validates every argument again; the coercions here only keep payloads small and typed.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const str = (v) => (v == null ? '' : String(v));
const num = (v) => Number(v);

// Paths of dropped files. A File the page built itself has no path ('') and is skipped, so only
// files the user really dropped on the island can reach the drawer.
function droppedPaths(files) {
  const out = [];
  for (const file of Array.from(files || []).slice(0, 200)) {
    let p = '';
    try {
      p = webUtils.getPathForFile(file);
    } catch {
      p = '';
    }
    if (typeof p === 'string' && p) out.push(p);
  }
  return out;
}

contextBridge.exposeInMainWorld('vortex', {
  // v0.1
  onState: (cb) => subscribe('vortex:state', cb),
  onSignal: (cb) => subscribe('vortex:signal', cb),
  onCommand: (cb) => subscribe('vortex:command', cb),
  decide: (id, behavior) => ipcRenderer.invoke('vortex:decide', String(id), String(behavior)),
  setSettings: (partial) => ipcRenderer.invoke('vortex:set-settings', partial || {}),
  connect: () => ipcRenderer.invoke('vortex:connect'),
  disconnect: () => ipcRenderer.invoke('vortex:disconnect'),
  setInteractive: (on) => ipcRenderer.send('vortex:interactive', Boolean(on)),
  // Linux: X11 click-through forwards no mouse moves, so main hit-tests the cursor against these.
  setHitRects: (rects) => ipcRenderer.send('vortex:hit-rects', Array.isArray(rects) ? rects : []),
  setExpanded: (on) => ipcRenderer.send('vortex:expanded', Boolean(on)),
  ready: () => ipcRenderer.send('vortex:ready'),

  // v0.2: album art arrives once per track as {id, dataUrl}
  onArt: (cb) => subscribe('vortex:art', cb),

  // media + volume
  media: (cmd, id) => ipcRenderer.invoke('vortex:media', str(cmd), id == null ? null : String(id)),
  seek: (id, position) => ipcRenderer.invoke('vortex:seek', str(id), num(position)),
  setVolume: (level) => ipcRenderer.invoke('vortex:set-volume', num(level)),
  mute: (muted) => ipcRenderer.invoke('vortex:mute', Boolean(muted)),
  stepVolume: (delta) => ipcRenderer.invoke('vortex:step-volume', num(delta)),

  // weather
  weatherSearch: (query) => ipcRenderer.invoke('vortex:weather-search', str(query)),
  weatherRefresh: () => ipcRenderer.invoke('vortex:weather-refresh'),

  // PC notifications
  notificationOpen: (id) => ipcRenderer.invoke('vortex:notification-open', str(id)),
  notificationDismiss: (id) => ipcRenderer.invoke('vortex:notification-dismiss', str(id)),
  notificationsClear: () => ipcRenderer.invoke('vortex:notifications-clear'),
  notificationsMarkRead: () => ipcRenderer.invoke('vortex:notifications-mark-read'),

  // YouTube Music
  ytmSearch: (q) => ipcRenderer.invoke('vortex:ytm-search', str(q)),
  ytmPlay: (videoId) => ipcRenderer.invoke('vortex:ytm-play', str(videoId)),
  ytmConnect: () => ipcRenderer.invoke('vortex:ytm-connect'),

  // Spotify
  spotifyConnect: () => ipcRenderer.invoke('vortex:spotify-connect'),
  spotifyDisconnect: () => ipcRenderer.invoke('vortex:spotify-disconnect'),
  spotifySearch: (q) => ipcRenderer.invoke('vortex:spotify-search', str(q)),
  spotifyPlay: (uri) => ipcRenderer.invoke('vortex:spotify-play', str(uri)),

  // File drawer: the page hands over the dropped File objects, never paths.
  drawerAdd: (files) => {
    const paths = droppedPaths(files);
    return paths.length ? ipcRenderer.invoke('vortex:drawer-add', paths) : Promise.resolve({ added: 0, skipped: 0 });
  },
  drawerRemove: (id) => ipcRenderer.invoke('vortex:drawer-remove', str(id)),
  drawerClear: () => ipcRenderer.invoke('vortex:drawer-clear'),
  drawerOpen: (id) => ipcRenderer.invoke('vortex:drawer-open', str(id)),
  drawerIcon: (id) => ipcRenderer.invoke('vortex:drawer-icon', str(id)),
  drawerStartDrag: (id) => ipcRenderer.send('vortex:drawer-drag', str(id)),
  // launcher: dropped File objects become paths here (as for the drawer); everything else is ids.
  launcherAdd: (files) => {
    const paths = droppedPaths(files);
    return paths.length ? ipcRenderer.invoke('vortex:launcher-add', paths) : Promise.resolve({ added: 0, skipped: 0 });
  },
  launcherPick: (kind) => ipcRenderer.invoke('vortex:launcher-pick', str(kind)),
  launcherOpen: (id) => ipcRenderer.invoke('vortex:launcher-open', str(id)),
  launcherRemove: (id) => ipcRenderer.invoke('vortex:launcher-remove', str(id)),
  launcherMove: (id, index) => ipcRenderer.invoke('vortex:launcher-move', str(id), num(index)),
  launcherIcon: (id) => ipcRenderer.invoke('vortex:launcher-icon', str(id)),
  // update: check, download, install, open the release page / the downloaded file, hide the Home card
  updateCheckNow: () => ipcRenderer.invoke('vortex:update-check'),
  updateDownload: () => ipcRenderer.invoke('vortex:update-download'),
  updateInstall: () => ipcRenderer.invoke('vortex:update-install'),
  updateOpenPage: (target) => ipcRenderer.invoke('vortex:update-open', target === 'file' ? 'file' : 'page'),
  updateDismiss: (version) => ipcRenderer.invoke('vortex:update-dismiss', str(version)),

  // timer: the focus timer (main validates the duration: an integer, 5 s .. 12:59)
  timerStart: (ms) => ipcRenderer.invoke('vortex:timer-start', num(ms)),
  timerPause: () => ipcRenderer.invoke('vortex:timer-pause'),
  timerResume: () => ipcRenderer.invoke('vortex:timer-resume'),
  timerReset: () => ipcRenderer.invoke('vortex:timer-reset'),
  timerAck: () => ipcRenderer.invoke('vortex:timer-ack'),

  // clipboard: the history (ids only; the full text and image bytes stay in main)
  clipboardCopy: (id) => ipcRenderer.invoke('vortex:clipboard-copy', str(id)),
  clipboardRemove: (id) => ipcRenderer.invoke('vortex:clipboard-remove', str(id)),
  clipboardPin: (id, on) => ipcRenderer.invoke('vortex:clipboard-pin', str(id), on === true),
  clipboardClear: () => ipcRenderer.invoke('vortex:clipboard-clear'),
  clipboardThumb: (id) => ipcRenderer.invoke('vortex:clipboard-thumb', str(id)),

  // ask (Vortex2): quick question to Claude Code, optionally about a window screenshot
  ask: (question, useImage) => ipcRenderer.invoke('vortex:ask', str(question), useImage === true),
  askCancel: () => ipcRenderer.invoke('vortex:ask-cancel'),
  askClear: () => ipcRenderer.invoke('vortex:ask-clear'),
  askDropImage: () => ipcRenderer.invoke('vortex:ask-drop-image'),
  reply: (sessionId, text) => ipcRenderer.invoke('vortex:reply', str(sessionId), str(text)), // reply (Vortex2)
  askWindow: (x, y) => ipcRenderer.invoke('vortex:ask-window', num(x), num(y)),
  // notes: quick notes (main checks ids, text length, the line index and the updatedAt token)
  notesAdd: (text) => ipcRenderer.invoke('vortex:notes-add', str(text)),
  notesUpdate: (id, text) => ipcRenderer.invoke('vortex:notes-update', str(id), str(text)),
  notesRemove: (id) => ipcRenderer.invoke('vortex:notes-remove', str(id)),
  notesRestore: (item) => {
    const it = item && typeof item === 'object' ? item : {};
    return ipcRenderer.invoke('vortex:notes-restore', {
      id: str(it.id), text: str(it.text), pinned: it.pinned === true, createdAt: num(it.createdAt), updatedAt: num(it.updatedAt)
    });
  },
  notesPin: (id, on) => ipcRenderer.invoke('vortex:notes-pin', str(id), on === true),
  notesToggle: (id, line, expectedUpdatedAt) => ipcRenderer.invoke('vortex:notes-toggle', str(id), num(line), num(expectedUpdatedAt)),

  // shot: the Drawer's camera button (main hides the island, captures the screen under the cursor)
  screenshot: () => ipcRenderer.invoke('vortex:screenshot'),

  // phone: the LAN share behind the Drawer's Phone button (main checks the address against the PC's
  // own Wi-Fi / Ethernet addresses; null picks the remembered or first one)
  phoneStart: (address) => ipcRenderer.invoke('vortex:phone-start', typeof address === 'string' ? address : null),
  phoneStop: () => ipcRenderer.invoke('vortex:phone-stop'),
  phoneAdapters: () => ipcRenderer.invoke('vortex:phone-adapters'),

  // Codex: install / remove Vortex's hooks in Codex's hooks.json
  codexConnect: () => ipcRenderer.invoke('vortex:codex-connect'),
  codexDisconnect: () => ipcRenderer.invoke('vortex:codex-disconnect'),

  // limits: Claude limits through the status-line tap (allowNew adds a status line when there is
  // none), and a fresh read of the limits (Codex is re-read at most once a minute)
  statuslineConnect: (allowNew) => ipcRenderer.invoke('vortex:statusline-connect', allowNew === true),
  statuslineDisconnect: () => ipcRenderer.invoke('vortex:statusline-disconnect'),
  usageRefresh: () => ipcRenderer.invoke('vortex:usage-refresh')
});
