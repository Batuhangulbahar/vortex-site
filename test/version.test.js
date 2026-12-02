'use strict';

// The release number: package.json is the single source (the health endpoint and the Codex
// clientInfo read it from there).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('package.json carries the 0.5.0 release as a plain semver', () => {
  assert.equal(pkg.name, 'vortex2');
  assert.equal(pkg.version, '0.5.0');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});
