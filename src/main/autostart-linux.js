'use strict';

// Launch at login on Linux. Electron's setLoginItemSettings is a no-op there, so Vortex writes the
// freedesktop autostart entry itself: ~/.config/autostart/vortex.desktop (KDE, GNOME, XFCE, ...).
// Electron-free so plain Node can test it.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE_NAME = 'vortex2.desktop';

function autostartDir(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  return path.join(base, 'autostart');
}

// Desktop-entry Exec quoting: every argument in double quotes, with \ " ` $ escaped.
function quoteArg(a) {
  return `"${String(a).replace(/[\\"`$]/g, (c) => `\\${c}`)}"`;
}

// command: [executable, ...args]. The X11 flag is passed up front so Vortex does not restart itself.
function desktopEntry(command) {
  const exec = command.map(quoteArg).join(' ');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Vortex2',
    'Comment=Dynamic island for AI coding agents',
    `Exec=${exec}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'X-KDE-autostart-after=panel',
    ''
  ].join('\n');
}

function createAutostart({ command, env = process.env, fsImpl = fs } = {}) {
  const file = path.join(autostartDir(env), FILE_NAME);
  return {
    file,
    read() {
      try {
        const text = fsImpl.readFileSync(file, 'utf8');
        return { on: !/^\s*(Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/im.test(text) };
      } catch {
        return { on: false };
      }
    },
    set(on) {
      if (on) {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fsImpl.writeFileSync(tmp, desktopEntry(command));
        fsImpl.renameSync(tmp, file);
      } else {
        try {
          fsImpl.unlinkSync(file);
        } catch (err) {
          if (!err || err.code !== 'ENOENT') throw err;
        }
      }
    }
  };
}

module.exports = { createAutostart, desktopEntry, autostartDir, quoteArg };
