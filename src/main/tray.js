'use strict';
// Tray icon + localized context menu.

const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');

const ASSETS = path.join(__dirname, '..', '..', 'assets');

// Pure: builds a Menu template from the current view of the app.
// view: { lang, visible, installed, codexInstalled, focus, language /* setting: null|'en'|'tr' */ }
// t: (lang, key, params) => string
function buildMenuTemplate(view, t, actions) {
  const lang = view.lang;
  const tr = (key) => t(lang, key);
  const pick = (setting) => () => actions.setLanguage(setting);
  return [
    { label: tr(view.visible ? 'tray.hide' : 'tray.show'), click: () => actions.toggleVisible() },
    { label: tr('tray.expand'), click: () => actions.expand() },
    { label: tr('tray.settings'), click: () => actions.openSettings() },
    // focus: the same switch as Settings > General and the Home header chip.
    { label: tr('tray.focus'), type: 'checkbox', checked: Boolean(view.focus), click: () => actions.toggleFocus() },
    // Vortex2: software rendering for GPUs that draw the island wrong (restarts Vortex2).
    ...(actions.toggleSafeGraphics ? [{ label: tr('tray.safeGraphics'), type: 'checkbox', checked: Boolean(view.safeGraphics), click: () => actions.toggleSafeGraphics() }] : []),
    { type: 'separator' },
    view.installed
      ? { label: tr('tray.disconnect'), click: () => actions.disconnect() }
      : { label: tr('tray.connect'), click: () => actions.connect() },
    view.codexInstalled
      ? { label: tr('tray.codexDisconnect'), click: () => actions.codexDisconnect() }
      : { label: tr('tray.codexConnect'), click: () => actions.codexConnect() },
    {
      label: tr('tray.language'),
      submenu: [
        { label: tr('tray.languageAuto'), type: 'radio', checked: view.language == null, click: pick(null) },
        { label: 'English', type: 'radio', checked: view.language === 'en', click: pick('en') },
        { label: 'Türkçe', type: 'radio', checked: view.language === 'tr', click: pick('tr') }
      ]
    },
    { type: 'separator' },
    { label: tr('tray.quit'), click: () => actions.quit() }
  ];
}

function loadTrayImage() {
  const { nativeImage } = electron;
  const ico = path.join(ASSETS, 'icon.ico');
  // An .ico carries every size, so Windows picks the right one at any DPI.
  if (process.platform === 'win32' && fs.existsSync(ico)) {
    const img = nativeImage.createFromPath(ico);
    if (!img.isEmpty()) return img;
  }
  const img = nativeImage.createFromPath(path.join(ASSETS, 'tray-16.png'));
  const x2 = path.join(ASSETS, 'tray-32.png');
  if (!img.isEmpty() && fs.existsSync(x2)) {
    img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(x2) });
  }
  return img;
}

// getView(): see buildMenuTemplate. actions: toggleVisible, expand, openSettings,
// connect, disconnect, codexConnect, codexDisconnect, toggleFocus, setLanguage(setting), quit, click.
function createTray({ getView, t, actions }) {
  const { Tray, Menu } = electron;
  const tray = new Tray(loadTrayImage());
  tray.setToolTip('Vortex');
  tray.on('click', () => actions.click());

  function update() {
    if (tray.isDestroyed()) return;
    tray.setContextMenu(Menu.buildFromTemplate(buildMenuTemplate(getView(), t, actions)));
  }

  update();
  return {
    update,
    destroy() {
      if (!tray.isDestroyed()) tray.destroy();
    }
  };
}

module.exports = { buildMenuTemplate, createTray, loadTrayImage };
