'use strict';
// The island BrowserWindow: frameless, transparent, always on top, click-through by default.

const path = require('node:path');
const electron = require('electron');

// The open panel is 476 x 194 (Classic) or 560 x 218 (Large), and Settings opens at 700 x 420 in
// both sizes; the extra room is for its shadow and the notch flares. The window never resizes:
// everything outside the pill/panel is transparent and click-through (see island.js syncInteractive).
const WIDTH = 780;
const HEIGHT = 480;

// Pure: top-center of a work area, in DIP. On a small or high-scale screen (e.g. 1280 x 720 at
// 150% = 853 x 448 DIP) the window is cut to the work area, so it never covers the taskbar or
// hangs off the side; the Settings frame shrinks with it (island.css, Settings section).
function computeBounds(workArea, width = WIDTH, height = HEIGHT) {
  const wa = workArea || { x: 0, y: 0, width, height };
  const w = Math.max(1, Math.min(width, Math.floor(wa.width)));
  const h = Math.max(1, Math.min(height, Math.floor(wa.height)));
  return {
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y),
    width: w,
    height: h
  };
}

function primaryWorkArea() {
  try {
    return electron.screen.getPrimaryDisplay().workArea;
  } catch {
    return null;
  }
}

// scale: the window grows with the zoom so the panel keeps the same room around it.
function scaledBounds(scale = 1) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return computeBounds(primaryWorkArea(), Math.round(WIDTH * s), Math.round(HEIGHT * s));
}

function positionWindow(win, scale = 1) {
  if (!win || win.isDestroyed()) return;
  win.setBounds(scaledBounds(scale));
}

function createIslandWindow({ preload, html, search, onLoadError, scale = 1 } = {}) {
  const { BrowserWindow } = electron;
  const bounds = scaledBounds(scale);
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: 'Vortex',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: preload || path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      // Chimes must play even before the user has clicked the island.
      autoplayPolicy: 'no-user-gesture-required',
      devTools: !electron.app || !electron.app.isPackaged
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setMenu(null);

  // The island never navigates anywhere or opens windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const file = html || path.join(__dirname, '..', 'renderer', 'index.html');
  win.loadFile(file, search ? { search } : undefined).catch((err) => {
    if (onLoadError) onLoadError(err);
    else console.error('[vortex] failed to load island UI:', err && err.message);
  });

  return win;
}

module.exports = { WIDTH, HEIGHT, computeBounds, positionWindow, createIslandWindow };
