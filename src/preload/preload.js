'use strict';
// Exposes the small, typed `window.vortex` bridge. No Node APIs leak into the page.

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('vortex', {
  onState: (cb) => subscribe('vortex:state', cb),
  onSignal: (cb) => subscribe('vortex:signal', cb),
  onCommand: (cb) => subscribe('vortex:command', cb),
  decide: (id, behavior) => ipcRenderer.invoke('vortex:decide', String(id), String(behavior)),
  setSettings: (partial) => ipcRenderer.invoke('vortex:set-settings', partial || {}),
  connect: () => ipcRenderer.invoke('vortex:connect'),
  disconnect: () => ipcRenderer.invoke('vortex:disconnect'),
  setInteractive: (on) => ipcRenderer.send('vortex:interactive', Boolean(on)),
  setExpanded: (on) => ipcRenderer.send('vortex:expanded', Boolean(on)),
  ready: () => ipcRenderer.send('vortex:ready')
});
