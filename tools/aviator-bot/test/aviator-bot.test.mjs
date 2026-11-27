import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const bot = require('../index.js');

test('aviator-bot smoke test', () => {
  assert.ok(true);
});

test('entry point exports CLI helpers without starting a browser', () => {
  for (const name of [
    'selectStrategy',
    'customStrategyFromEnv',
    'validateStrategy',
    'initializeBrowser',
    'navigateInitialPages',
    'handleNewTab',
    'registerGameTabListener',
    'waitForGamePageUrl',
    'main'
  ]) {
    assert.equal(typeof bot[name], 'function', `${name} should be exported`);
  }
});

test('game tab listener can be registered before navigation and unregistered', async () => {
  const browser = new EventEmitter();
  const seen = [];
  const unregister = bot.registerGameTabListener(browser, {}, async (target) => {
    seen.push(target.id);
  });

  browser.emit('targetcreated', { type: () => 'page', id: 'game' });
  browser.emit('targetcreated', { type: () => 'background_page', id: 'ignored' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['game']);

  unregister();
  browser.emit('targetcreated', { type: () => 'page', id: 'after-unregister' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['game']);
});

test('waitForGamePageUrl accepts a page that navigated before the listener ran', async () => {
  const started = Date.now();
  const url = await bot.waitForGamePageUrl({
    url: () => 'https://example.test/game?token=secret'
  });

  assert.equal(url, 'https://example.test/game?token=secret');
  assert.ok(Date.now() - started < 1000, 'should not wait for a new navigation event');
});
