'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { collectFiles, lintWithNode } = require('../scripts/lint');

const ROOT = join(__dirname, '..');

test('lint covers CommonJS, ESM and config files', () => {
  const files = collectFiles();
  const names = files.map(file => file.replace(`${ROOT}/`, ''));

  assert.ok(names.includes('index.js'));
  assert.ok(names.includes('eslint.config.mjs'));
  assert.ok(names.includes('test/aviator-bot.test.mjs'));
  assert.ok(names.every(name => !name.startsWith('node_modules/')));
});

test('lint entry point has a node --check fallback', () => {
  const script = readFileSync(join(ROOT, 'scripts', 'lint.js'), 'utf8');
  assert.match(script, /--check/);
  assert.match(script, /require\('eslint'\)/);
});

test('eslint is a declared dev dependency so CI does not silently downgrade lint', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.devDependencies.eslint, /^9\./);
});

test('all collected JavaScript files pass syntax checking', () => {
  const files = collectFiles();
  assert.deepEqual(lintWithNode(files), { errors: 0, warnings: 0 });
});
