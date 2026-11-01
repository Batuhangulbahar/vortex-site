'use strict';

// Persisted settings for Vortex. Electron-free: main passes app.getPath('userData').

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'config.json';

function defaultConfig() {
  return {
    language: null, // null = auto from OS locale
    sound: true,
    notifications: true,
    answerPermissions: true,
    permissionWaitSeconds: 120,
    port: 47931,
    token: generateToken(),
    hooksInstalled: false,
    launchAtLogin: false,
    shortcut: 'Control+Alt+V'
  };
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

function backupCorrupt(file) {
  for (let n = 1; n < 1000; n += 1) {
    const target = `${file}.corrupt-${n}`;
    if (!fs.existsSync(target)) {
      fs.copyFileSync(file, target);
      return target;
    }
  }
  return null;
}

function readFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { data: null, corrupt: false };
    throw err;
  }
  try {
    const data = JSON.parse(raw.replace(/^﻿/, ''));
    if (!isPlainObject(data)) return { data: null, corrupt: true };
    return { data, corrupt: false };
  } catch {
    return { data: null, corrupt: true };
  }
}

function createConfig(dir) {
  const file = path.join(dir, FILE_NAME);
  let current = defaultConfig();
  let lastError = null;
  let dirty = true;

  try {
    fs.mkdirSync(dir, { recursive: true });
    const { data, corrupt } = readFile(file);
    if (corrupt) {
      backupCorrupt(file);
    } else if (data) {
      // Unknown keys are preserved; known keys fall back to defaults when missing.
      const hasToken = typeof data.token === 'string' && data.token.length >= 16;
      current = { ...current, ...data };
      if (!hasToken) current.token = generateToken();
      dirty = !hasToken;
    }
  } catch (err) {
    lastError = err;
  }

  function save() {
    try {
      writeAtomic(file, JSON.stringify(current, null, 2) + '\n');
      lastError = null;
      return true;
    } catch (err) {
      lastError = err;
      return false;
    }
  }

  if (dirty) save();

  return {
    path: file,
    get() {
      return { ...current };
    },
    set(partial) {
      if (isPlainObject(partial)) {
        for (const [key, value] of Object.entries(partial)) {
          if (value !== undefined) current[key] = value;
        }
        save();
      }
      return { ...current };
    },
    get lastError() {
      return lastError;
    }
  };
}

module.exports = { createConfig, defaultConfig, generateToken };
