import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('aviator-bot smoke test', () => {
  assert.ok(true);
});

test('entry point exports CLI helpers without starting a browser', () => {
  const bot = require('../index.js');
  for (const name of [
    'selectStrategy',
    'customStrategyFromEnv',
    'validateStrategy',
    'initializeBrowser',
    'navigateInitialPages',
    'handleNewTab',
    'main'
  ]) {
    assert.equal(typeof bot[name], 'function', `${name} should be exported`);
  }
});
